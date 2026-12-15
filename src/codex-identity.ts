/**
 * Who a ChatGPT login is, in a module with no runtime imports so that every codex module can ask: the
 * account its id token names, the login (grant) a seat holds, and the key that a seat's reset lock,
 * reset holds and room evidence share.
 */
import type { CodexAccountCredentials } from './codex-accounts.js';

/**
 * Pull `chatgpt_account_id` out of the id_token's `https://api.openai.com/auth`
 * claim. Payload only — this is reading our own token for a routing header, not
 * validating a token, so there's nothing to verify a signature against here.
 * Null when the token is absent/malformed/claimless; the caller then omits the
 * header, which is what the CLI does for accounts without a workspace.
 */
export function extractChatGPTAccountId(idToken: string | undefined): string | null {
  // The token and the stored file are read without a schema: anything but a non-empty string is no token.
  if (typeof idToken !== 'string' || !idToken) return null;
  const parts = idToken.split('.');
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as
      Record<string, unknown>;
    const auth = payload['https://api.openai.com/auth'] as Record<string, unknown> | undefined;
    const id = auth?.chatgpt_account_id;
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

/**
 * The user an id token names: its `sub` claim, the OpenID subject, which stays
 * the same for one user across sign-ins and differs between two members of one
 * workspace (who share `chatgpt_account_id`). Payload only, as above. Null when
 * the token is absent, malformed or has no subject.
 */
export function extractChatGPTSubject(idToken: string | undefined): string | null {
  if (typeof idToken !== 'string' || !idToken) return null;
  const parts = idToken.split('.');
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as Record<string, unknown>;
    return typeof payload.sub === 'string' && payload.sub.length > 0 ? payload.sub : null;
  } catch {
    return null;
  }
}

/**
 * How a new sign-in's id token compares with the one a seat stores, on the
 * ChatGPT account (`chatgpt_account_id`, a workspace) and the user (`sub`).
 * 'mismatch': a value both tokens carry differs. 'unconfirmed': the stored
 * token carries a value the new one lacks. 'same': each value the stored token
 * carries, the new one carries too, equal. 'uncompared': the stored token
 * carries neither (a seat stored without one), so nothing is known to compare.
 */
export type CodexIdentityComparison = 'same' | 'mismatch' | 'unconfirmed' | 'uncompared';

export function compareCodexIdentity(storedIdToken: string | undefined, newIdToken: string | undefined): CodexIdentityComparison {
  const pairs = [
    [extractChatGPTAccountId(storedIdToken), extractChatGPTAccountId(newIdToken)],
    [extractChatGPTSubject(storedIdToken), extractChatGPTSubject(newIdToken)],
  ];
  if (pairs.some(([before, after]) => before !== null && after !== null && before !== after)) return 'mismatch';
  if (pairs.some(([before, after]) => before !== null && after === null)) return 'unconfirmed';
  return pairs.some(([before]) => before !== null) ? 'same' : 'uncompared';
}

export function sameCodexLogin(before: CodexAccountCredentials, after: CodexAccountCredentials): boolean {
  if (before.alias !== after.alias || before.grantedAt !== after.grantedAt) return false;
  const identity = compareCodexIdentity(before.idToken, after.idToken);
  if (identity === 'mismatch' || identity === 'unconfirmed') return false;
  return codexHasGrantTime(before) || extractChatGPTSubject(before.idToken) !== null
    || (before.accessToken === after.accessToken && before.refreshToken === after.refreshToken);
}

/**
 * Which login a seat's readings belong to: its ChatGPT account and when it was granted. A seat removed
 * and added again under the same alias, even for the same account, is another grant.
 */
export function codexGrantKey(creds: Pick<CodexAccountCredentials, 'alias' | 'idToken' | 'grantedAt'>): string {
  return `${extractChatGPTAccountId(creds.idToken) ?? `alias:${creds.alias}`}@${creds.grantedAt ?? 0}`;
}

export function codexHasGrantTime(creds: CodexAccountCredentials): boolean {
  return Number.isSafeInteger(creds.grantedAt) && (creds.grantedAt ?? 0) > 0;
}

export function codexResponseIdentity(idToken: string | undefined): { key: string; verified: boolean } {
  const account = extractChatGPTAccountId(idToken);
  const subject = extractChatGPTSubject(idToken);
  return { key: JSON.stringify([account, subject]), verified: account !== null && subject !== null };
}

/**
 * The key a seat's reset lock, reset holds and room evidence go under: `acct:<id>`, the ChatGPT account its
 * id token names, which every login of the account shares. Null when the token names none: such a login
 * uses no reset, since a hold on it could not be shared with the account's other logins.
 */
export function codexAccountKey(creds: Pick<CodexAccountCredentials, 'idToken'>): string | null {
  const account = extractChatGPTAccountId(creds.idToken);
  return account ? `acct:${account}` : null;
}
