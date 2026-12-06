/**
 * Antigravity accounts: the stored sign-ins behind `dario add antigravity`.
 *
 * One file per account under ~/.dario/antigravity-accounts. Requests are
 * served by one account, the first by name; there is no pool.
 *
 * A record holds the token pair, the Google Cloud project Antigravity
 * assigned the account, and the OAuth client id and secret the user signed in
 * with (a refresh needs them again, and the proxy's environment may differ).
 * The three writes take no lock and lean on the open mode for what they
 * guarantee: an add creates the file and fails if the name exists, so it never
 * overwrites one; a removal unlinks it; a refresh writes through a handle
 * opened on the existing file, so it never recreates one already unlinked. A
 * read in this process, and the refresh that may follow it, is one operation
 * at a time, so none overlaps that write; a reader in another process can
 * still catch a record part-written.
 */
import { open, readFile, mkdir, unlink, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { AntigravityRefreshError, refreshAntigravityAccessToken, type AntigravityTokens } from './antigravity-oauth.js';

const ANTIGRAVITY_ACCOUNTS_DIR = join(homedir(), '.dario', 'antigravity-accounts');

/**
 * The model named after an `antigravity:` prefix (which may be empty), or
 * null for a name without the prefix. Nothing reaches an Antigravity account
 * by a bare model name.
 */
export function parseAntigravityModel(name: string): string | null {
  const prefixed = /^antigravity:(.*)$/is.exec(name);
  return prefixed ? prefixed[1]! : null;
}

export interface AntigravityAccountCredentials extends AntigravityTokens {
  alias: string;
  /** The Google Cloud project every request for this account names. */
  projectId: string;
  /** The OAuth client id and secret the account signed in with. A refresh sends them again. */
  clientId: string;
  clientSecret: string;
}

/** Same alias charset and traversal guard as the other account stores. */
function safeAliasPath(alias: string): string | null {
  if (typeof alias !== 'string' || alias.length === 0) return null;
  const leaf = basename(alias);
  if (leaf !== alias) return null;
  if (leaf === '.' || leaf === '..') return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/.test(leaf)) return null;
  return join(ANTIGRAVITY_ACCOUNTS_DIR, `${leaf}.json`);
}

export function isValidAntigravityAlias(alias: string): boolean {
  return safeAliasPath(alias) !== null;
}

/** Stored account names, sorted. */
export async function listAntigravityAccountAliases(): Promise<string[]> {
  try {
    const entries = await readdir(ANTIGRAVITY_ACCOUNTS_DIR);
    return entries.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
  } catch {
    return [];
  }
}

/** The account record in `text`, or null when it is not one. */
function parseRecord(alias: string, text: string): AntigravityAccountCredentials | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    if (typeof raw?.accessToken !== 'string' || !raw.accessToken) return null;
    if (typeof raw.refreshToken !== 'string' || !raw.refreshToken) return null;
    if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) return null;
    if (typeof raw.projectId !== 'string' || !raw.projectId) return null;
    if (typeof raw.clientSecret !== 'string' || !raw.clientSecret) return null;
    if (typeof raw.clientId !== 'string' || !raw.clientId) return null;
    return { alias, accessToken: raw.accessToken, refreshToken: raw.refreshToken, expiresAt: raw.expiresAt, projectId: raw.projectId, clientId: raw.clientId, clientSecret: raw.clientSecret };
  } catch {
    return null;
  }
}

/** One stored account, or null when the file is missing or is not an account record. */
export async function loadAntigravityAccount(alias: string): Promise<AntigravityAccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  try {
    return parseRecord(alias, await readFile(path, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Store a finished sign-in as a new account `alias`. The file is created,
 * never replaced: when one of that name exists this throws and the existing
 * account stands.
 */
export async function addAntigravityAccount(alias: string, tokens: AntigravityTokens, projectId: string, clientId: string, clientSecret: string): Promise<AntigravityAccountCredentials> {
  const path = safeAliasPath(alias);
  if (!path) throw new Error(`invalid Antigravity account alias: ${alias}`);
  const creds: AntigravityAccountCredentials = { alias, ...tokens, projectId, clientId, clientSecret };
  await mkdir(ANTIGRAVITY_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
  const fh = await open(path, 'wx', 0o600).catch((err: NodeJS.ErrnoException) => {
    throw err.code === 'EEXIST' ? new Error(`Antigravity account "${alias}" already exists`) : err;
  });
  try {
    await fh.writeFile(JSON.stringify(creds, null, 2));
    await fh.sync();
  } finally {
    await fh.close();
  }
  return creds;
}

export async function removeAntigravityAccount(alias: string): Promise<boolean> {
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
 * 401: sign in again) or could not be made or stored (the status Google
 * answered, or 0 for anything else).
 */
export class AntigravityCredentialsUnavailableError extends Error {
  readonly alias: string;
  readonly status: number;
  constructor(alias: string, status: number) {
    super(`Antigravity account "${alias}" could not refresh its sign-in (${status || 'no response'})`);
    this.name = 'AntigravityCredentialsUnavailableError';
    this.alias = alias;
    this.status = status;
  }
}

/** Refresh this long before the access token expires. Google's access tokens last an hour. */
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

/**
 * One read of an account at a time in this process, with the refresh that may
 * follow it: a request that arrives while one is out waits for its result. A
 * refresh writes the file in place, so a read alongside it could catch part
 * of a record.
 */
const serving = new Map<string, Promise<AntigravityAccountCredentials | null>>();
/**
 * The refresh token Google last rejected for an account, and the status it
 * answered. This process does not offer it again; a new sign-in stores another.
 * Held in memory: a restarted proxy offers it once more and is refused again.
 */
const rejectedRefresh = new Map<string, { refreshToken: string; status: number }>();

/**
 * Store what a refresh returned, and answer with what the account holds
 * afterwards: null when it has no file.
 *
 * The file is opened without creating it, then read and written through that
 * one handle, so a removed account is not brought back and a sign-in added
 * under the name since then is not written over (an add only creates a file,
 * so it is a different file from the one this handle is on). When the file no
 * longer holds the sign-in that was refreshed it is left as it is and its
 * record is the answer. Two processes that reach this point for one sign-in
 * at the same moment are not kept apart: their writes and truncates can
 * interleave and leave a file that is not a record, which then needs a new
 * sign-in (dario antigravity list shows it unreadable).
 */
async function commitAntigravityRefresh(before: AntigravityAccountCredentials, tokens: AntigravityTokens): Promise<AntigravityAccountCredentials | null> {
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
    const updated: AntigravityAccountCredentials = { alias: before.alias, ...tokens, projectId: current.projectId, clientId: current.clientId, clientSecret: current.clientSecret };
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
 * Refresh and store. Every failure is an AntigravityCredentialsUnavailableError:
 * the status of a refresh Google answered, 0 for anything else (no response,
 * an answer that is not a token, a write that failed).
 */
async function refreshAntigravityAccount(creds: AntigravityAccountCredentials): Promise<AntigravityAccountCredentials | null> {
  try {
    return await commitAntigravityRefresh(creds, await refreshAntigravityAccessToken(creds.refreshToken, creds.clientSecret, creds.clientId));
  } catch (err) {
    const status = err instanceof AntigravityRefreshError ? err.status : 0;
    if (status === 400 || status === 401) rejectedRefresh.set(creds.alias, { refreshToken: creds.refreshToken, status });
    throw new AntigravityCredentialsUnavailableError(creds.alias, status);
  }
}

/**
 * The account that serves Antigravity requests, with an access token that is
 * not about to expire: null when none is stored. Throws
 * AntigravityCredentialsUnavailableError, and nothing else, when the stored
 * one cannot refresh.
 */
export async function getFreshAntigravityAccount(now: number = Date.now()): Promise<AntigravityAccountCredentials | null> {
  const [alias] = await listAntigravityAccountAliases();
  if (!alias) return null;
  let out = serving.get(alias);
  if (!out) {
    out = readAndRefresh(alias, now).finally(() => { serving.delete(alias); });
    serving.set(alias, out);
  }
  return out;
}

async function readAndRefresh(alias: string, now: number): Promise<AntigravityAccountCredentials | null> {
  const creds = await loadAntigravityAccount(alias);
  if (!creds) return null;
  if (now < creds.expiresAt - REFRESH_BUFFER_MS) return creds;
  const rejected = rejectedRefresh.get(alias);
  if (rejected?.refreshToken === creds.refreshToken) throw new AntigravityCredentialsUnavailableError(alias, rejected.status);
  return refreshAntigravityAccount(creds);
}
