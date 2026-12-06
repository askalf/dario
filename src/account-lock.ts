/**
 * A lock file beside an account file, for the stores whose writes must not
 * cross between processes that share ~/.dario (grok-accounts.ts,
 * antigravity-accounts.ts).
 *
 * `<path>.lock` is created with O_EXCL, so one holder wins. A caller that finds
 * it taken tries again until `waitMs` has passed, then fails. An existing lock
 * is never removed here, however old: removing one is itself a race between
 * two waiters, so a lock left by a process that was stopped while holding it
 * is the operator's to delete (acquireSocketLock in proxy.ts takes the same
 * line).
 */
import { open, unlink } from 'node:fs/promises';

/** The lock was still held when the wait ran out. */
export class AccountLockedError extends Error {
  readonly lockPath: string;
  constructor(lockPath: string) {
    super(`${lockPath} is held: another dario process is writing this account, or one was stopped while it was. If none is running, delete that file.`);
    this.name = 'AccountLockedError';
    this.lockPath = lockPath;
  }
}

const RETRY_MS = 50;

/** Run `fn` holding the lock of the account file at `path`. The file's directory must exist. */
export async function withAccountLock<T>(path: string, waitMs: number, fn: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      await (await open(lock, 'wx', 0o600)).close();
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (Date.now() >= deadline) throw new AccountLockedError(lock);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  try {
    return await fn();
  } finally {
    await unlink(lock).catch(() => { /* already gone */ });
  }
}
