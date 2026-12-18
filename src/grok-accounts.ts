/**
 * Grok subscription accounts: the stored sign-ins behind `dario add grok`.
 *
 * One file per account under ~/.dario/grok-accounts. Requests are served by
 * one account, the first by name; there is no pool yet.
 *
 * An add, a removal and a refresh each run holding the account's lock file
 * (account-lock.ts), so they never overlap, in this process or in another one
 * that shares ~/.dario. A record is published whole, by rename
 * (publishAccountFile), so a reader, which takes no lock, sees the old record
 * or the new one.
 */
import { readFile, mkdir, unlink, readdir, lstat } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { homedir } from 'node:os';
import { GrokRefreshError, isAccessToken, refreshGrokAccessToken, type GrokTokens } from './grok-oauth.js';
import { AccountLockedError, AccountLockReleaseError, withAccountLock, publishAccountFile, removeLeftoverPublishes } from './account-lock.js';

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

/**
 * The conversation id dario sends xAI as `x-grok-conv-id` when the client sent none. xAI keeps
 * its prompt cache on each server separately, and requests that carry the same id go to the same
 * server, so every turn of one conversation can read the cache the turns before it wrote. A
 * conversation is known by how it starts: the messages up to and including the first `user`
 * message (all of them when there is none), which a client sends unchanged on every later turn.
 * The id is a hash of those messages, so it carries nothing xAI is not already sent. Nothing
 * depends on it being hard to reverse or to collide: two conversations that share an id only
 * share a server. So it is FNV-1a, four 32-bit passes from four offsets, not a cryptographic
 * hash. Null when `messages` is not a non-empty list.
 *
 * The opening is written with object keys sorted, so a message whose fields come back in another
 * order names the same conversation, and without recursion, so no depth of nesting can overflow
 * the stack. Only its first GROK_CONV_ID_OPENING_LIMIT characters are hashed: the work per request
 * stays small however large the opening (an inline image, say), and openings that agree that far
 * only share a server. Null too when the opening's objects hold too many keys to sort cheaply:
 * the request then goes on without an id.
 */
export function grokConversationId(messages: unknown): string | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const firstUser = messages.findIndex((m) => (m as { role?: unknown } | null)?.role === 'user');
  const text = stableOpening(firstUser === -1 ? messages : messages.slice(0, firstUser + 1), GROK_CONV_ID_OPENING_LIMIT);
  if (text === null) return null;
  const opening = Buffer.from(text);
  return [0x811c9dc5, 0x050c5d1f, 0x2f0f1e33, 0x6b43a9b5].map((offset) => {
    let h = offset;
    for (const byte of opening) h = Math.imul(h ^ byte, 0x01000193);
    return (h >>> 0).toString(16).padStart(8, '0');
  }).join('');
}

const GROK_CONV_ID_OPENING_LIMIT = 256 * 1024;
const GROK_CONV_ID_KEY_LIMIT = 4096;

/**
 * `value` (parsed JSON) as JSON text with object keys in sorted order and array order kept, cut at
 * `limit` characters; null when its objects hold more than GROK_CONV_ID_KEY_LIMIT keys in all
 * before the cut. Walks with an explicit stack of one frame per open array or object, visiting
 * array elements one at a time, so neither nesting depth nor width costs more than the output it
 * writes, and only objects within the key budget are enumerated and sorted.
 */
function stableOpening(value: unknown, limit: number): string | null {
  type Frame = { arr: unknown[]; i: number } | { obj: Record<string, unknown>; keys: string[]; i: number };
  const stack: Frame[] = [];
  let out = '';
  let keyBudget = GROK_CONV_ID_KEY_LIMIT;
  let next: { v: unknown } | null = { v: value };
  while (out.length < limit) {
    if (next === null) {
      const top = stack[stack.length - 1];
      if (top === undefined) break;
      if ('arr' in top) {
        if (top.i >= top.arr.length) { out += ']'; stack.pop(); continue; }
        if (top.i > 0) out += ',';
        next = { v: top.arr[top.i++] };
      } else {
        if (top.i >= top.keys.length) { out += '}'; stack.pop(); continue; }
        const key = top.keys[top.i++]!;
        out += `${top.i > 1 ? ',' : ''}${JSON.stringify(key)}:`;
        next = { v: top.obj[key] };
      }
      continue;
    }
    const v = next.v;
    next = null;
    if (Array.isArray(v)) {
      out += '[';
      stack.push({ arr: v, i: 0 });
    } else if (v !== null && typeof v === 'object') {
      let count = 0;
      for (const k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        if (++count > keyBudget) return null;
      }
      keyBudget -= count;
      out += '{';
      stack.push({ obj: v as Record<string, unknown>, keys: Object.keys(v).sort(), i: 0 });
    } else if (typeof v === 'string') {
      out += JSON.stringify(v.length > limit ? v.slice(0, limit) : v);
    } else {
      out += JSON.stringify(v) ?? 'null';
    }
  }
  return out.length > limit ? out.slice(0, limit) : out;
}

/**
 * Where the value of the top-level "model" member sits in `body`, a JSON
 * object: null when the object does not have exactly one such member. With
 * two, which one a reader takes is the reader's choice, so the model dario
 * checked and routed on (the last, as JSON.parse reads it) need not be the one
 * xAI serves. JSON's structural characters are ASCII, which no multi-byte
 * UTF-8 sequence contains, so the scan is over bytes.
 */
export function modelValueSpan(body: Buffer): { start: number; end: number } | null {
  const QUOTE = 0x22;
  const space = (b: number | undefined): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
  const opens = (b: number | undefined): boolean => b === 0x7b || b === 0x5b;
  const closes = (b: number | undefined): boolean => b === 0x7d || b === 0x5d;
  /** The index after the string that opens at `at`. */
  const stringEnd = (at: number): number => {
    for (let j = at + 1; j < body.length; j++) {
      if (body[j] === 0x5c) j++;
      else if (body[j] === QUOTE) return j + 1;
    }
    return body.length;
  };
  /** The index after the value that starts at `at`. */
  const valueEnd = (at: number): number => {
    if (body[at] === QUOTE) return stringEnd(at);
    let depth = 0;
    for (let j = at; j < body.length;) {
      const b = body[j];
      if (b === QUOTE) { j = stringEnd(j); continue; }
      if (opens(b)) depth++;
      else if (closes(b)) {
        if (depth === 0) return j;
        if (--depth === 0) return j + 1;
      } else if (depth === 0 && (b === 0x2c || space(b))) return j;
      j++;
    }
    return body.length;
  };
  const isModel = (name: Buffer): boolean => {
    try { return JSON.parse(name.toString('utf-8')) === 'model'; } catch { return false; }
  };
  let found: { start: number; end: number } | null = null;
  let depth = 0;
  for (let i = 0; i < body.length;) {
    const b = body[i];
    if (b !== QUOTE) {
      if (opens(b)) depth++;
      else if (closes(b)) depth--;
      i++;
      continue;
    }
    const end = stringEnd(i);
    let colon = end;
    while (space(body[colon])) colon++;
    // At depth 1 a string followed by a colon is a member name of the top-level object.
    if (depth === 1 && body[colon] === 0x3a && isModel(body.subarray(i, end))) {
      if (found) return null;
      let start = colon + 1;
      while (space(body[start])) start++;
      found = { start, end: valueEnd(start) };
      i = found.end;
      continue;
    }
    i = end;
  }
  return found;
}

/**
 * `body` with the value of its one top-level "model" member replaced by
 * `model` and every other byte as it came: null when modelValueSpan finds no
 * single member. The body is not written back from parsed values, so a number
 * JavaScript cannot hold exactly is not rounded. A caller that has the span
 * already passes it, and the body is not scanned again.
 */
export function withModelName(body: Buffer, model: string, span: { start: number; end: number } | null = modelValueSpan(body)): Buffer | null {
  if (!span) return null;
  return Buffer.concat([body.subarray(0, span.start), Buffer.from(JSON.stringify(model)), body.subarray(span.end)]);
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

/**
 * Stored account names, sorted: none when the store's directory does not
 * exist. Any other failure to list it is thrown, so a store that cannot be
 * read (no permission, no file descriptor left) is not taken for an empty one.
 */
export async function listGrokAccountAliases(): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(GROK_ACCOUNTS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return entries.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
}

/** The account record in `text`, or null when it is not one. */
function parseRecord(alias: string, text: string): GrokAccountCredentials | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    if (typeof raw?.accessToken !== 'string' || !isAccessToken(raw.accessToken)) return null;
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
 * How long a store operation waits for the account's lock. A refresh in
 * another process holds it for one token request, which gives up after 30
 * seconds (grok-oauth.ts).
 */
const LOCK_WAIT_MS = 35_000;

/**
 * Store the tokens a finished sign-in returned as a new account `alias`.
 * The file is created, never replaced: when one of that name exists, whoever
 * made it and whatever it holds, this throws and the existing file stands.
 * Throws AccountLockedError when the account's lock stays held.
 */
export async function addGrokAccount(alias: string, tokens: GrokTokens, lockWaitMs: number = LOCK_WAIT_MS): Promise<GrokAccountCredentials> {
  const path = safeAliasPath(alias);
  if (!path) throw new Error(`invalid Grok account alias: ${alias}`);
  const creds: GrokAccountCredentials = { alias, ...tokens };
  await mkdir(GROK_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
  return withAccountLock(path, lockWaitMs, async () => {
    // lstat, so a link whose target is gone still counts as an entry of that name.
    const exists = await lstat(path).then(() => true, (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return false;
      throw err;
    });
    if (exists) throw new Error(`Grok account "${alias}" already exists`);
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
export async function removeGrokAccount(alias: string, lockWaitMs: number = LOCK_WAIT_MS): Promise<boolean> {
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
 * The stored account cannot serve: its refresh was rejected (`status` 400 or
 * 401: sign in again) or could not be made or stored (the status xAI
 * answered, or 0 for anything else). `lockPath` is set when the reason is the
 * account's lock, still held when the wait ran out.
 */
export class GrokCredentialsUnavailableError extends Error {
  readonly alias: string;
  readonly status: number;
  readonly lockPath?: string;
  /**
   * `status` is the token endpoint's answer, 0 when there was none that could
   * be used; it is kept beside `lockPath` when a lock could not be removed
   * after a rejection. `release` is set when the lock named by `lockPath` was
   * this refresh's own and could not be removed: 'stored' when new tokens had
   * been written, 'no refresh' when the lock was had and this call wrote nothing
   * (the record was gone, fresh or unreadable: the message does not say which), 'not stored' when the refresh had failed. Without it, `lockPath` names a
   * lock that was never had. `cause` is 'store' when xAI answered and the new record could not
   * be written, 'lock' when the lock file could not be made and so nothing was
   * asked. The message is the one the client is given, so it names the failure
   * that happened and no other.
   */
  constructor(alias: string, status: number, lockPath?: string, cause: 'token' | 'store' | 'lock' = 'token', release?: 'stored' | 'not stored' | 'no refresh') {
    const head = `Grok account "${alias}" cannot refresh its sign-in`;
    const lockName = `${alias}.json.lock under ~/.dario/grok-accounts`;
    super(lockPath && release === 'stored'
      ? `Grok account "${alias}" refreshed its sign-in and stored it, but its lock file (${lockName}) could not be removed afterwards. Requests are served from the stored sign-in until one needs a refresh, and that one waits on the lock: delete that file.`
      : lockPath && release === 'no refresh'
        ? `Grok account "${alias}": this request made no refresh, and its lock file (${lockName}) could not be removed afterwards. The next refresh waits on the lock: delete that file.`
      : lockPath && release === 'not stored'
        ? `${head}: the refresh failed, nothing new was stored, and its lock file (${lockName}) could not be removed afterwards. Delete that file.${status === 400 || status === 401 ? ` xAI also rejected the stored sign-in (${status}), so sign in again after that: \`dario grok remove ${alias}\`, then \`dario add grok ${alias}\`.` : ''}`
      : lockPath
        ? `${head}: its lock file (${lockName}) was still held when the wait for it ran out, so no refresh was tried. Another dario process holds it, or one that stopped during a refresh or could not remove it left it there. If no other dario is running, delete that file.`
      : cause === 'store'
        ? `${head}: the refreshed sign-in could not be written to ~/.dario/grok-accounts. The next request tries again.`
        : cause === 'lock'
          ? `${head}: its lock file could not be made in ~/.dario/grok-accounts, so no refresh was tried. The next request tries again.`
        : status === 400 || status === 401
          ? `${head} (${status} from the xAI token endpoint). Sign in again: \`dario grok remove ${alias}\`, then \`dario add grok ${alias}\`.`
          : `${head} (${status ? `${status} from` : 'no usable answer from'} the xAI token endpoint). The next request tries again.`);
    this.name = 'GrokCredentialsUnavailableError';
    this.alias = alias;
    this.status = status;
    this.lockPath = lockPath;
  }
}

/** Refresh this long before the access token expires. */
const REFRESH_BUFFER_MS = 30 * 60 * 1000;

/**
 * One read of an account at a time in this process, with the refresh that may
 * follow it: a request that arrives while one is out waits for its result, so
 * a process asks for the lock once however many requests are waiting.
 */
const serving = new Map<string, Promise<GrokAccountCredentials | null>>();
/**
 * The refresh token xAI last rejected for an account, and the status it
 * answered. This process does not offer it again; a new sign-in stores another.
 * Held in memory: a restarted proxy offers it once more and is refused again.
 */
const rejectedRefresh = new Map<string, { refreshToken: string; status: number }>();

/**
 * Refresh the account and store the result, holding its lock from the read
 * through the token request to the write. When the write fails after xAI has
 * answered, the new pair is lost with it: the file keeps the pair that was
 * offered, which xAI may no longer accept. The file is read again under the
 * lock: while this process waited, another may have refreshed the sign-in
 * (its record is the answer, and xAI is not asked again), removed it (null)
 * or replaced it (the new one is refreshed if it needs it). An add and a
 * removal take the same lock, so neither happens during the token request.
 *
 * Every failure is a GrokCredentialsUnavailableError: the status of a refresh
 * xAI answered, 0 for anything else (no response, an answer that is not a
 * token pair, a write that failed, a lock that stayed held).
 */
async function refreshGrokAccount(alias: string, now: number, lockWaitMs: number): Promise<GrokAccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  // Whether this call stored new tokens: the lock's callback also ends well when it refreshed nothing.
  let published = false;
  try {
    return await withAccountLock(path, lockWaitMs, async () => {
      const creds = await loadGrokAccount(alias);
      if (!creds || now < creds.expiresAt - REFRESH_BUFFER_MS) return creds;
      const rejected = rejectedRefresh.get(alias);
      if (rejected?.refreshToken === creds.refreshToken) throw new GrokCredentialsUnavailableError(alias, rejected.status);
      const tokens = await refreshGrokAccessToken(creds.refreshToken).catch((err: unknown) => {
        // Recorded here, under the lock: a lock that then cannot be removed must not lose it.
        const status = err instanceof GrokRefreshError ? err.status : 0;
        if (status === 400 || status === 401) rejectedRefresh.set(alias, { refreshToken: creds.refreshToken, status });
        throw new GrokCredentialsUnavailableError(alias, status);
      });
      const updated: GrokAccountCredentials = { alias, ...tokens };
      await publishAccountFile(path, JSON.stringify(updated, null, 2)).catch(() => {
        throw new GrokCredentialsUnavailableError(alias, 0, undefined, 'store');
      });
      published = true;
      return updated;
    });
  } catch (err) {
    if (err instanceof GrokCredentialsUnavailableError) throw err;
    if (err instanceof AccountLockedError) throw new GrokCredentialsUnavailableError(alias, 0, err.lockPath);
    if (err instanceof AccountLockReleaseError) {
      // A rejection that came before the lock could not be removed is reported with it: deleting the lock does not bring the sign-in back.
      const refused = err.operation instanceof GrokCredentialsUnavailableError ? err.operation.status : 0;
      throw new GrokCredentialsUnavailableError(alias, refused, err.lockPath, 'token', err.completed ? (published ? 'stored' : 'no refresh') : 'not stored');
    }
    // What is left is a lock that could not be made: nothing was asked of xAI.
    throw new GrokCredentialsUnavailableError(alias, 0, undefined, 'lock');
  }
}

/**
 * The account that serves Grok requests, with an access token that is not
 * about to expire: null when none is stored. Throws
 * GrokCredentialsUnavailableError when the stored one cannot refresh, and the
 * listing's own error when the store cannot be read.
 */
export async function getFreshGrokAccount(now: number = Date.now(), lockWaitMs: number = LOCK_WAIT_MS): Promise<GrokAccountCredentials | null> {
  const [alias] = await listGrokAccountAliases();
  if (!alias) return null;
  let out = serving.get(alias);
  if (!out) {
    out = readAndRefresh(alias, now, lockWaitMs).finally(() => { serving.delete(alias); });
    serving.set(alias, out);
  }
  return out;
}

/** The stored record when its token is not about to expire, read without the lock; otherwise a refresh. */
async function readAndRefresh(alias: string, now: number, lockWaitMs: number): Promise<GrokAccountCredentials | null> {
  const creds = await loadGrokAccount(alias);
  if (!creds) return null;
  if (now < creds.expiresAt - REFRESH_BUFFER_MS) return creds;
  return refreshGrokAccount(alias, now, lockWaitMs);
}
