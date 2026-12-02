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
  if (!idToken) return null;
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
 * Which login a seat's readings belong to: its ChatGPT account and when it was granted. A seat removed
 * and added again under the same alias, even for the same account, is another grant.
 */
export function codexGrantKey(creds: Pick<CodexAccountCredentials, 'alias' | 'idToken' | 'grantedAt'>): string {
  return `${extractChatGPTAccountId(creds.idToken) ?? `alias:${creds.alias}`}@${creds.grantedAt ?? 0}`;
}

/** A login's own key, the same for its whole life: its alias and when it was granted, whatever its id token says. */
export function codexLoginKey(creds: Pick<CodexAccountCredentials, 'alias' | 'grantedAt'>): string {
  return `login:${creds.alias}@${creds.grantedAt ?? 0}`;
}

/**
 * Every key a login's reset lock, reset holds and room evidence go under: its own (codexLoginKey), and its
 * ChatGPT account's when its token names one, so every login of an account shares that one. A login that
 * gains an id token later keeps its own key, so what was held under it is still found.
 */
export function codexIdentityKeys(creds: Pick<CodexAccountCredentials, 'alias' | 'idToken' | 'grantedAt'>): string[] {
  const account = extractChatGPTAccountId(creds.idToken);
  return account ? [`acct:${account}`, codexLoginKey(creds)] : [codexLoginKey(creds)];
}
