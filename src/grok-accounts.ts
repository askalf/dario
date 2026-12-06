/**
 * Grok subscription accounts: the stored sign-ins behind `dario add grok`.
 *
 * One file per account under ~/.dario/grok-accounts. Requests are served by
 * one account, the first by name; there is no pool yet.
 */
import { readFile, mkdir, unlink, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { durableWriteFile } from './durable-write.js';
import { GrokRefreshError, refreshGrokAccessToken, type GrokTokens } from './grok-oauth.js';

const GROK_ACCOUNTS_DIR = join(homedir(), '.dario', 'grok-accounts');

/** Where a Grok subscription is served from. The OAuth token is sent nowhere else. */
export const GROK_API_BASE_URL = (process.env.DARIO_GROK_BASE_URL || 'https://api.x.ai/v1').replace(/\/+$/, '');

/** A model name the Grok subscription route takes without a prefix. */
export function isGrokModel(model: string): boolean {
  return /^grok-/i.test(model);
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

/** One stored account, or null when the file is missing or is not an account record. */
export async function loadGrokAccount(alias: string): Promise<GrokAccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  try {
    const raw = JSON.parse(await readFile(path, 'utf-8')) as Record<string, unknown> | null;
    if (typeof raw?.accessToken !== 'string' || !raw.accessToken) return null;
    if (typeof raw.refreshToken !== 'string' || !raw.refreshToken) return null;
    if (typeof raw.expiresAt !== 'number' || !Number.isFinite(raw.expiresAt)) return null;
    return { alias, accessToken: raw.accessToken, refreshToken: raw.refreshToken, expiresAt: raw.expiresAt };
  } catch {
    return null;
  }
}

export async function saveGrokAccount(creds: GrokAccountCredentials): Promise<void> {
  const path = safeAliasPath(creds.alias);
  if (!path) throw new Error(`invalid Grok account alias: ${creds.alias}`);
  await mkdir(GROK_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
  await durableWriteFile(path, JSON.stringify(creds, null, 2), 0o600);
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

/** Store the tokens a finished sign-in returned as account `alias`. */
export async function addGrokAccount(alias: string, tokens: GrokTokens): Promise<GrokAccountCredentials> {
  const creds: GrokAccountCredentials = { alias, ...tokens };
  await saveGrokAccount(creds);
  return creds;
}

/**
 * The stored account cannot serve: its refresh was rejected (`status` 400 or
 * 401: sign in again) or could not be made (5xx, or 0 for no response).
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
 * Refresh and store. Null when the account was removed while xAI answered.
 * Every failure is a GrokCredentialsUnavailableError: the status of a refresh
 * xAI answered, 0 for anything else (no response, an answer that is not a
 * token pair, a write that failed).
 */
async function refreshGrokAccount(creds: GrokAccountCredentials): Promise<GrokAccountCredentials | null> {
  try {
    const tokens = await refreshGrokAccessToken(creds.refreshToken);
    // The file may have been removed, or replaced by a new sign-in, while xAI answered. Neither is undone.
    // The check and the write below are not one step: a removal by another process that lands between
    // them is written over.
    const current = await loadGrokAccount(creds.alias);
    if (!current) return null;
    if (current.refreshToken !== creds.refreshToken) return current;
    const updated: GrokAccountCredentials = { alias: creds.alias, ...tokens };
    await saveGrokAccount(updated);
    return updated;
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
  const creds = await loadGrokAccount(alias);
  if (!creds) return null;
  if (now < creds.expiresAt - REFRESH_BUFFER_MS) return creds;
  const rejected = rejectedRefresh.get(alias);
  if (rejected?.refreshToken === creds.refreshToken) throw new GrokCredentialsUnavailableError(alias, rejected.status);
  let pending = refreshing.get(alias);
  if (!pending) {
    pending = refreshGrokAccount(creds).finally(() => { refreshing.delete(alias); });
    refreshing.set(alias, pending);
  }
  return pending;
}
