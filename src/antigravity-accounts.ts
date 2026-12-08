/**
 * Antigravity accounts: the stored sign-ins behind `dario add antigravity`.
 *
 * One file per account under ~/.dario/antigravity-accounts. Requests are
 * served by one account, the first by name; there is no pool.
 *
 * A record holds the token pair, the Google Cloud project Antigravity
 * assigned the account, and the OAuth client id and secret the user signed in
 * with (a refresh needs them again, and the proxy's environment may differ).
 * An add, a removal and a refresh each run holding the account's lock file
 * (account-lock.ts), so they never overlap, in this process or in another one
 * that shares ~/.dario. A record is published whole, by rename
 * (publishAccountFile), so a reader, which takes no lock, sees the old record
 * or the new one.
 */
import { readFile, mkdir, unlink, readdir, lstat } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { homedir } from 'node:os';
import { AntigravityRefreshError, refreshAntigravityAccessToken, type AntigravityTokens } from './antigravity-oauth.js';
import { AccountLockedError, AccountLockReleaseError, withAccountLock, publishAccountFile, removeLeftoverPublishes } from './account-lock.js';
import { isAccessToken } from './grok-oauth.js';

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

/**
 * Stored account names, sorted: none when the store's directory does not
 * exist. Any other failure to list it is thrown, so a store that cannot be
 * read (no permission, no file descriptor left) is not taken for an empty one.
 */
export async function listAntigravityAccountAliases(): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(ANTIGRAVITY_ACCOUNTS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return entries.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
}

/** The account record in `text`, or null when it is not one. */
function parseRecord(alias: string, text: string): AntigravityAccountCredentials | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    if (typeof raw?.accessToken !== 'string' || !isAccessToken(raw.accessToken)) return null;
    // The refresh token is held to the rule the token endpoint's answer is: form encoding would change
    // one that breaks it (a lone surrogate), so the token sent back would not be the one issued.
    if (typeof raw.refreshToken !== 'string' || !isAccessToken(raw.refreshToken)) return null;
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
 * How long a store operation waits for the account's lock. A refresh in
 * another process holds it for one token request, which gives up after 30
 * seconds (antigravity-oauth.ts).
 */
const LOCK_WAIT_MS = 35_000;

/**
 * Store a finished sign-in as a new account `alias`. The file is created,
 * never replaced: when one of that name exists, whatever it holds, this throws
 * and the existing file stands. Throws AccountLockedError when the account's
 * lock stays held.
 */
export async function addAntigravityAccount(alias: string, tokens: AntigravityTokens, projectId: string, clientId: string, clientSecret: string, lockWaitMs: number = LOCK_WAIT_MS): Promise<AntigravityAccountCredentials> {
  const path = safeAliasPath(alias);
  if (!path) throw new Error(`invalid Antigravity account alias: ${alias}`);
  const creds: AntigravityAccountCredentials = { alias, ...tokens, projectId, clientId, clientSecret };
  await mkdir(ANTIGRAVITY_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
  return withAccountLock(path, lockWaitMs, async () => {
    // lstat, so a link whose target is gone still counts as an entry of that name.
    const exists = await lstat(path).then(() => true, (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return false;
      throw err;
    });
    if (exists) throw new Error(`Antigravity account "${alias}" already exists`);
    await publishAccountFile(path, JSON.stringify(creds, null, 2));
    return creds;
  });
}

/**
 * Delete the account's file, and any temporary file an interrupted write of it
 * left: false when there was no account file under that spelling of the name
 * (the directory's own listing decides, so a volume that ignores case does not
 * delete `Work.json` for `work` and miss the temporary files beside it, which
 * are matched by spelling). A refresh that is out holds the
 * lock, so the removal waits for it and then deletes what it stored. Throws
 * AccountLockedError when the lock stays held, and any file system error other
 * than the file (or the store's directory) not being there.
 */
export async function removeAntigravityAccount(alias: string, lockWaitMs: number = LOCK_WAIT_MS): Promise<boolean> {
  const path = safeAliasPath(alias);
  if (!path) return false;
  const missing = (err: unknown): false => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  };
  // ENOENT from the lock itself: there is no store directory, so no account.
  return withAccountLock(path, lockWaitMs, async () => {
    const stored = (await readdir(dirname(path))).includes(basename(path));
    if (stored) await unlink(path);
    await removeLeftoverPublishes(path);
    return stored;
  }).catch(missing);
}

/**
 * The stored account cannot serve: its refresh was rejected (`rejected`: a 400
 * or 401 with `invalid_grant`, sign in again) or could not be made or stored (the status Google
 * answered, or 0 for anything else). `lockPath` is set when the reason is the
 * account's lock, still held when the wait ran out.
 */
export class AntigravityCredentialsUnavailableError extends Error {
  readonly alias: string;
  readonly status: number;
  readonly lockPath?: string;
  /** Google rejected the grant itself (`invalid_grant`): the sign-in is dead, and only a new one serves. */
  readonly rejected: boolean;
  /**
   * `status` is the token endpoint's answer, 0 when there was none that could
   * be used; it is kept beside `lockPath` when a lock could not be removed
   * after a rejection. `release` is set when the lock named by `lockPath` was
   * this refresh's own and could not be removed: 'stored' when new tokens had
   * been written, 'no refresh' when the lock was had and this call wrote nothing
   * (the record was gone, fresh or unreadable: the message does not say which), 'not stored' when the refresh had failed. Without it, `lockPath` names a
   * lock that was never had. `cause` is 'store' when Google answered and the new record could
   * not be written, 'lock' when the lock file could not be made and so nothing
   * was asked. The message is the one the client is given, so it names the
   * failure that happened and no other.
   */
  constructor(alias: string, status: number, lockPath?: string, cause: 'token' | 'store' | 'lock' = 'token', release?: 'stored' | 'not stored' | 'no refresh', rejected = false) {
    const head = `Antigravity account "${alias}" cannot refresh its sign-in`;
    const lockName = `${alias}.json.lock under ~/.dario/antigravity-accounts`;
    super(lockPath && release === 'stored'
      ? `Antigravity account "${alias}" refreshed its sign-in and stored it, but its lock file (${lockName}) could not be removed afterwards. Requests are served from the stored sign-in until one needs a refresh, and that one waits on the lock: delete that file.`
      : lockPath && release === 'no refresh'
        ? `Antigravity account "${alias}": this request made no refresh, and its lock file (${lockName}) could not be removed afterwards. The next refresh waits on the lock: delete that file.`
      : lockPath && release === 'not stored'
        ? `${head}: the refresh failed, nothing new was stored, and its lock file (${lockName}) could not be removed afterwards. Delete that file.${rejected ? ` Google also rejected the stored sign-in (${status}), so sign in again after that: \`dario antigravity remove ${alias}\`, then \`dario add antigravity ${alias} --accept-risk\`.` : ''}`
      : lockPath
        ? `${head}: its lock file (${lockName}) was still held when the wait for it ran out, so no refresh was tried. Another dario process holds it, or one that stopped during a refresh or could not remove it left it there. If no other dario is running, delete that file.`
      : cause === 'store'
        ? `${head}: the refreshed sign-in could not be written to ~/.dario/antigravity-accounts. The next request tries again.`
        : cause === 'lock'
          ? `${head}: its lock file could not be made in ~/.dario/antigravity-accounts, so no refresh was tried. The next request tries again.`
        : rejected
          ? `${head} (${status} from the Google token endpoint). Sign in again: \`dario antigravity remove ${alias}\`, then \`dario add antigravity ${alias} --accept-risk\`.`
          : `${head} (${status ? `${status} from` : 'no usable answer from'} the Google token endpoint). The next request tries again.`);
    this.name = 'AntigravityCredentialsUnavailableError';
    this.alias = alias;
    this.status = status;
    this.lockPath = lockPath;
    this.rejected = rejected;
  }
}

/** Refresh this long before the access token expires. Google's access tokens last an hour. */
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

/**
 * One read of an account at a time in this process, with the refresh that may
 * follow it: a request that arrives while one is out waits for its result, so
 * a process asks for the lock once however many requests are waiting.
 */
const serving = new Map<string, Promise<AntigravityAccountCredentials | null>>();
/**
 * The refresh token Google last rejected for an account, and the status it
 * answered. This process does not offer it again; a new sign-in stores another.
 * Held in memory: a restarted proxy offers it once more and is refused again.
 */
const rejectedRefresh = new Map<string, { refreshToken: string; status: number }>();

/**
 * Refresh the account and store the result, holding its lock from the read
 * through the token request to the write. When the write fails after Google
 * has answered, the new access token is lost with it and the next request
 * refreshes again with the stored refresh token (Google's answer to a refresh
 * usually carries no new one). The file is read again under the
 * lock: while this process waited, another may have refreshed the sign-in
 * (its record is the answer, and Google is not asked again), removed it (null)
 * or replaced it (the new one is refreshed if it needs it). An add and a
 * removal take the same lock, so neither happens during the token request.
 * The record keeps its project and its client id and secret.
 *
 * Every failure is an AntigravityCredentialsUnavailableError: the status of a
 * refresh Google answered, 0 for anything else (no response, an answer that is
 * not a token, a write that failed, a lock that stayed held).
 */
async function refreshAntigravityAccount(alias: string, now: number, lockWaitMs: number): Promise<AntigravityAccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  // Whether this call stored new tokens: the lock's callback also ends well when it refreshed nothing.
  let published = false;
  try {
    return await withAccountLock(path, lockWaitMs, async () => {
      const creds = await loadAntigravityAccount(alias);
      if (!creds || now < creds.expiresAt - REFRESH_BUFFER_MS) return creds;
      const rejected = rejectedRefresh.get(alias);
      if (rejected?.refreshToken === creds.refreshToken) throw new AntigravityCredentialsUnavailableError(alias, rejected.status, undefined, 'token', undefined, true);
      const tokens = await refreshAntigravityAccessToken(creds.refreshToken, creds.clientSecret, creds.clientId).catch((err: unknown) => {
        // Recorded here, under the lock: a lock that then cannot be removed must not lose it.
        const status = err instanceof AntigravityRefreshError ? err.status : 0;
        // Only a definitive grant rejection marks the token dead. A 400 or 401 whose body is missing,
        // unreadable or names another error may be temporary, and the next request asks again.
        const definitive = (status === 400 || status === 401) && err instanceof AntigravityRefreshError && err.code === 'invalid_grant';
        if (definitive) rejectedRefresh.set(alias, { refreshToken: creds.refreshToken, status });
        throw new AntigravityCredentialsUnavailableError(alias, status, undefined, 'token', undefined, definitive);
      });
      const updated: AntigravityAccountCredentials = { alias, ...tokens, projectId: creds.projectId, clientId: creds.clientId, clientSecret: creds.clientSecret };
      await publishAccountFile(path, JSON.stringify(updated, null, 2)).catch(() => {
        throw new AntigravityCredentialsUnavailableError(alias, 0, undefined, 'store');
      });
      published = true;
      return updated;
    });
  } catch (err) {
    if (err instanceof AntigravityCredentialsUnavailableError) throw err;
    if (err instanceof AccountLockedError) throw new AntigravityCredentialsUnavailableError(alias, 0, err.lockPath);
    if (err instanceof AccountLockReleaseError) {
      // A rejection that came before the lock could not be removed is reported with it: deleting the lock does not bring the sign-in back.
      const failed = err.operation instanceof AntigravityCredentialsUnavailableError ? err.operation : null;
      throw new AntigravityCredentialsUnavailableError(alias, failed?.status ?? 0, err.lockPath, 'token', err.completed ? (published ? 'stored' : 'no refresh') : 'not stored', failed?.rejected ?? false);
    }
    // What is left is a lock that could not be made: nothing was asked of Google.
    throw new AntigravityCredentialsUnavailableError(alias, 0, undefined, 'lock');
  }
}

/**
 * The account that serves Antigravity requests, with an access token that is
 * not about to expire: null when none is stored. Throws
 * AntigravityCredentialsUnavailableError when the stored one cannot refresh,
 * and the listing's own error when the store cannot be read.
 */
export async function getFreshAntigravityAccount(now: number = Date.now(), lockWaitMs: number = LOCK_WAIT_MS): Promise<AntigravityAccountCredentials | null> {
  const [alias] = await listAntigravityAccountAliases();
  if (!alias) return null;
  let out = serving.get(alias);
  if (!out) {
    out = readAndRefresh(alias, now, lockWaitMs).finally(() => { serving.delete(alias); });
    serving.set(alias, out);
  }
  return out;
}

/** The stored record when its token is not about to expire, read without the lock; otherwise a refresh. */
async function readAndRefresh(alias: string, now: number, lockWaitMs: number): Promise<AntigravityAccountCredentials | null> {
  const creds = await loadAntigravityAccount(alias);
  if (!creds) return null;
  if (now < creds.expiresAt - REFRESH_BUFFER_MS) return creds;
  return refreshAntigravityAccount(alias, now, lockWaitMs);
}
