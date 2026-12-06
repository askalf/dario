/**
 * A lock file beside an account file, and the write made under it, for the
 * stores whose writes must not cross between processes that share ~/.dario
 * (grok-accounts.ts, antigravity-accounts.ts).
 *
 * `<path>.lock` is created with O_EXCL, so one holder wins. A caller that finds
 * it taken tries again until `waitMs` has passed, then fails. An existing lock
 * is never removed here, however old: removing one is itself a race between
 * two waiters, so a lock left by a process that was stopped while holding it
 * is the operator's to delete (acquireSocketLock in proxy.ts takes the same
 * line).
 */
import { open, readdir, rename, unlink, type FileHandle } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';

/** The lock was still held when the wait ran out. */
export class AccountLockedError extends Error {
  readonly lockPath: string;
  constructor(lockPath: string) {
    super(`${lockPath} is held: another dario process is writing this account, or one was stopped while it was. If none is running, delete that file.`);
    this.name = 'AccountLockedError';
    this.lockPath = lockPath;
  }
}

/**
 * The lock was taken and could not be removed afterwards, for a reason other
 * than its already being gone. `completed` says whether the operation under it
 * finished: the account file is then as the operation left it, and only the
 * lock is in the way of the next one.
 */
export class AccountLockReleaseError extends Error {
  readonly lockPath: string;
  readonly completed: boolean;
  /** What the operation threw, when it failed before its lock could not be removed. */
  readonly operation?: unknown;
  constructor(lockPath: string, release: unknown, completed: boolean, operation?: unknown) {
    const why = (release as NodeJS.ErrnoException)?.code ?? 'unknown error';
    super(completed
      ? `The account operation finished, but its lock ${lockPath} could not be removed (${why}). Delete that file before the next add, refresh or removal.`
      : `The account operation failed (${operation instanceof Error ? operation.message : String(operation)}), and its lock ${lockPath} could not be removed (${why}). Delete that file before the next add, refresh or removal.`);
    this.name = 'AccountLockReleaseError';
    this.lockPath = lockPath;
    this.completed = completed;
    this.operation = operation;
  }
}

const RETRY_MS = 50;

/** Run `fn` holding the lock of the account file at `path`. The file's directory must exist. */
export async function withAccountLock<T>(path: string, waitMs: number, fn: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      // The lock is held once the file exists: a close that fails does not undo that.
      await (await open(lock, 'wx', 0o600)).close().catch(() => undefined);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) throw new AccountLockedError(lock);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  // A lock that is already gone is released; any other failure to remove it is thrown, since
  // the lock then stays and every later operation on the account would time out on it.
  const release = (): Promise<unknown> => unlink(lock).then(() => null, (err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? null : err));
  let result: T;
  try {
    result = await fn();
  } catch (err) {
    const stuck = await release();
    if (stuck) throw new AccountLockReleaseError(lock, stuck, false, err);
    throw err;
  }
  const stuck = await release();
  if (stuck) throw new AccountLockReleaseError(lock, stuck, true);
  return result;
}

/**
 * Store `data` as the account file at `path`, whole: written to a temporary
 * file beside it and synced, then renamed over the file, so a reader sees the
 * old file or the new one. The temporary file is new each time, under a random
 * name and created with O_EXCL and mode 0600, so nothing already in the
 * directory is opened, written or given to the rename. The live file is never
 * opened for writing: when the write or the rename fails, it is left as it
 * was, the temporary file this call made is removed and the error is thrown.
 */
export async function publishAccountFile(path: string, data: string, renameFile: typeof rename = rename): Promise<void> {
  const tmp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  // A failure here leaves nothing of this call's to remove: the name was taken, or the directory refused it.
  const fh: FileHandle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await renameFile(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => { /* already renamed */ });
    throw err;
  }
  // Sync the directory so the rename survives a power loss, where the file system allows it
  // (durable-write.ts does the same, for the same reason).
  try {
    const dh = await open(dirname(path), 'r');
    try { await dh.sync(); } finally { await dh.close(); }
  } catch { /* not supported here */ }
}

/**
 * Remove the temporary files publishAccountFile left for the account file at
 * `path` (a process stopped between creating one and the rename leaves it, and
 * it holds the account's tokens). Call it holding the account's lock: a publish
 * in progress holds that lock too, so under it every such file is abandoned.
 */
export async function removeLeftoverPublishes(path: string): Promise<void> {
  const dir = dirname(path);
  const prefix = `${basename(path)}.`;
  for (const name of await readdir(dir)) {
    if (name.startsWith(prefix) && /^[0-9a-f]{16}\.tmp$/.test(name.slice(prefix.length))) await unlink(join(dir, name));
  }
}
