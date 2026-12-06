/**
 * A lock file beside an account file, and the write made under it, for the
 * stores whose writes must not cross between processes that share ~/.dario
 * (grok-accounts.ts).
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
 * The lock could not be removed after the operation it guarded: it stays on
 * disk, and later adds, removals and refreshes of the account wait on it until
 * it is deleted (reads take no lock and do not). `completed` tells whether the
 * operation itself completed or failed (`operationError`) before the release
 * failed too.
 */
export class AccountLockReleaseError extends Error {
  readonly lockPath: string;
  readonly completed: boolean;
  readonly releaseError: unknown;
  readonly operationError: unknown;
  constructor(lockPath: string, completed: boolean, releaseError: unknown, operationError?: unknown) {
    const why = releaseError instanceof Error ? releaseError.message : String(releaseError);
    const what = completed
      ? 'The operation completed'
      : `The operation failed (${operationError instanceof Error ? operationError.message : String(operationError)})`;
    super(`${what}, but its lock file ${lockPath} could not be removed (${why}). Until that file is deleted, every refresh, add and removal of this account waits on it.`);
    this.name = 'AccountLockReleaseError';
    this.lockPath = lockPath;
    this.completed = completed;
    this.releaseError = releaseError;
    this.operationError = operationError;
  }
}

const RETRY_MS = 50;

/**
 * Run `fn` holding the lock of the account file at `path`. The file's directory
 * must exist. A lock that cannot be removed afterwards, for any reason but its
 * being gone already, is an AccountLockReleaseError.
 */
export async function withAccountLock<T>(path: string, waitMs: number, fn: () => Promise<T>, unlinkFile: typeof unlink = unlink, openFile: typeof open = open): Promise<T> {
  const lock = `${path}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    let fh: FileHandle;
    try {
      fh = await openFile(lock, 'wx', 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) throw new AccountLockedError(lock);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      continue;
    }
    // Once created, the lock is this call's: a failure to close it removes it before the error is thrown.
    try {
      await fh.close();
    } catch (closeError) {
      await release(lock, unlinkFile, false, closeError);
      throw closeError;
    }
    break;
  }
  let result: T;
  try {
    result = await fn();
  } catch (operationError) {
    await release(lock, unlinkFile, false, operationError);
    throw operationError;
  }
  await release(lock, unlinkFile, true);
  return result;
}

async function release(lock: string, unlinkFile: typeof unlink, completed: boolean, operationError?: unknown): Promise<void> {
  try {
    await unlinkFile(lock);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new AccountLockReleaseError(lock, completed, err, operationError);
  }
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
