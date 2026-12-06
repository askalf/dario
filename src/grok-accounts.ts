/**
 * Grok subscription accounts: the stored sign-ins behind `dario add grok`.
 *
 * One file per account under ~/.dario/grok-accounts. Requests are served by
 * one account, the first by name; there is no pool yet.
 *
 * The three writes are each one step against the file system, with no lock:
 * an add creates the file and fails if it exists, a removal unlinks it, and a
 * refresh writes through a handle opened on the existing file (see
 * commitGrokRefresh).
 */
import { open, readFile, mkdir, unlink, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { GrokRefreshError, refreshGrokAccessToken, type GrokTokens } from './grok-oauth.js';

const GROK_ACCOUNTS_DIR = join(homedir(), '.dario', 'grok-accounts');

/** Where a Grok subscription is served from. The OAuth token is sent nowhere else. */
export const GROK_API_BASE_URL = (process.env.DARIO_GROK_BASE_URL || 'https://api.x.ai/v1').replace(/\/+$/, '');

/**
 * A model name bound for the Grok subscription: a `grok:` or `xai:` prefix
 * (`prefixed`, and `model` is whatever follows it, which may be empty), or a
 * bare `grok-*` name. Null for anything else.
 */
export function parseGrokModel(name: string): { model: string; prefixed: boolean } | null {
  const prefixed = /^(?:grok|xai):(.*)$/is.exec(name);
  if (prefixed) return { model: prefixed[1]!, prefixed: true };
  return /^grok-/i.test(name) ? { model: name, prefixed: false } : null;
}

export interface GrokAccountCredentials {
  alias: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

/** Same alias charset and traversal guard as the other account stores. */
function safeAliasPath(alias: string): string | null {
  if (typeof alias !== 'string' || alias.length === 0) return null;
  const leaf = basename(alias);
  if (leaf !== alias) return null;
  if (leaf === '.' || leaf === '..') return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/.test(leaf)) return null;
  return join(GROK_ACCOUNTS_DIR, `${leaf}.json`);
}

export function isValidGrokAlias(alias: string): boolean {
  return safeAliasPath(alias) !== null;
}

/** Stored account names, sorted. */
export async function listGrokAccountAliases(): Promise<string[]> {
  try {
    const entries = await readdir(GROK_ACCOUNTS_DIR);
    return entries.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
  } catch {
    return [];
  }
}

/** The account record in `text`, or null when it is not one. */
function parseRecord(alias: string, text: string): GrokAccountCredentials | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    if (typeof raw?.accessToken !== 'string' || !raw.accessToken) return null;
    if (typeof raw.refreshToken !== 'string' || !raw.refreshToken) return null;
    if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) return null;
    return { alias, accessToken: raw.accessToken, refreshToken: raw.refreshToken, expiresAt: raw.expiresAt };
  } catch {
    return null;
  }
}

/** One stored account, or null when the file is missing or is not an account record. */
export async function loadGrokAccount(alias: string): Promise<GrokAccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  try {
    return parseRecord(alias, await readFile(path, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Store the tokens a finished sign-in returned as a new account `alias`.
 * The file is created, never replaced: when one of that name exists, whoever
 * made it, this throws and the existing account stands.
 */
export async function addGrokAccount(alias: string, tokens: GrokTokens): Promise<GrokAccountCredentials> {
  const path = safeAliasPath(alias);
  if (!path) throw new Error(`invalid Grok account alias: ${alias}`);
  const creds: GrokAccountCredentials = { alias, ...tokens };
  await mkdir(GROK_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
  const fh = await open(path, 'wx', 0o600).catch((err: NodeJS.ErrnoException) => {
    throw err.code === 'EEXIST' ? new Error(`Grok account "${alias}" already exists`) : err;
  });
  try {
    await fh.writeFile(JSON.stringify(creds, null, 2));
    await fh.sync();
  } finally {
    await fh.close();
  }
  return creds;
}

export async function removeGrokAccount(alias: string): Promise<boolean> {
  const path = safeAliasPath(alias);
  if (!path) return false;
  try {
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The stored account cannot serve: its refresh was rejected (`status` 400 or
 * 401: sign in again) or could not be made or stored (the status xAI
 * answered, or 0 for anything else).
 */
export class GrokCredentialsUnavailableError extends Error {
  readonly alias: string;
  readonly status: number;
  constructor(alias: string, status: number) {
    super(`Grok account "${alias}" could not refresh its sign-in (${status || 'no response'})`);
    this.name = 'GrokCredentialsUnavailableError';
    this.alias = alias;
    this.status = status;
  }
}

/** Refresh this long before the access token expires. */
const REFRESH_BUFFER_MS = 30 * 60 * 1000;

/** One refresh at a time per account: a second request waits for the first one's result. */
const refreshing = new Map<string, Promise<GrokAccountCredentials | null>>();
/**
 * The refresh token xAI last rejected for an account, and the status it
 * answered. This process does not offer it again; a new sign-in stores another.
 * Held in memory: a restarted proxy offers it once more and is refused again.
 */
const rejectedRefresh = new Map<string, { refreshToken: string; status: number }>();

/**
 * Store what a refresh returned, and answer with what the account holds
 * afterwards: null when it has no file.
 *
 * The file is opened without creating it, then read and written through that
 * one handle. So a removed account is not brought back: with no file the open
 * fails, and a file unlinked after the open takes the write with it. And a
 * sign-in stored under the name since then is not written over: an add only
 * creates a file, so it is a different file from the one this handle is on.
 * When the file no longer holds the sign-in that was refreshed (another
 * process stored its own refresh before this one opened the file), it is left
 * as it is and its record is the answer. Two processes that reach this point
 * for one sign-in at the same moment are not kept apart: their writes and
 * truncates can cross and leave a file that holds no record (loadGrokAccount
 * answers null for it, and a removal clears it).
 */
async function commitGrokRefresh(before: GrokAccountCredentials, tokens: GrokTokens): Promise<GrokAccountCredentials | null> {
  const path = safeAliasPath(before.alias);
  if (!path) return null;
  const fh = await open(path, 'r+').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (!fh) return null;
  try {
    const current = parseRecord(before.alias, await fh.readFile('utf-8'));
    if (!current || current.refreshToken !== before.refreshToken || current.accessToken !== before.accessToken) return current;
    const updated: GrokAccountCredentials = { alias: before.alias, ...tokens };
    const data = Buffer.from(JSON.stringify(updated, null, 2));
    // A write may take fewer bytes than it was given; the file is cut to length only once all are in.
    for (let done = 0; done < data.length;) {
      done += (await fh.write(data, done, data.length - done, done)).bytesWritten;
    }
    await fh.truncate(data.length);
    await fh.sync();
    return updated;
  } finally {
    await fh.close();
  }
}

/**
 * Refresh and store. Every failure is a GrokCredentialsUnavailableError: the
 * status of a refresh xAI answered, 0 for anything else (no response, an
 * answer that is not a token pair, a write that failed).
 */
async function refreshGrokAccount(creds: GrokAccountCredentials): Promise<GrokAccountCredentials | null> {
  try {
    return await commitGrokRefresh(creds, await refreshGrokAccessToken(creds.refreshToken));
  } catch (err) {
    const status = err instanceof GrokRefreshError ? err.status : 0;
    if (status === 400 || status === 401) rejectedRefresh.set(creds.alias, { refreshToken: creds.refreshToken, status });
    throw new GrokCredentialsUnavailableError(creds.alias, status);
  }
}

/**
 * The account that serves Grok requests, with an access token that is not
 * about to expire: null when none is stored. Throws
 * GrokCredentialsUnavailableError, and nothing else, when the stored one
 * cannot refresh.
 */
export async function getFreshGrokAccount(now: number = Date.now()): Promise<GrokAccountCredentials | null> {
  const [alias] = await listGrokAccountAliases();
  if (!alias) return null;
  // A refresh that is out is joined before the file is read: it writes in place, so a read now
  // could catch part of its record.
  const out = refreshing.get(alias);
  if (out) return out;
  const creds = await loadGrokAccount(alias);
  if (!creds) return null;
  if (now < creds.expiresAt - REFRESH_BUFFER_MS) return creds;
  const rejected = rejectedRefresh.get(alias);
  if (rejected?.refreshToken === creds.refreshToken) throw new GrokCredentialsUnavailableError(alias, rejected.status);
  // The file read above can let another request start a refresh first; that one is joined too.
  let pending = refreshing.get(alias);
  if (!pending) {
    pending = refreshGrokAccount(creds).finally(() => { refreshing.delete(alias); });
    refreshing.set(alias, pending);
  }
  return pending;
}
