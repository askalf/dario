import { createHash } from 'node:crypto';
import { loadCodexAccount, type CodexAccountCredentials } from './codex-accounts.js';
import { codexResponseIdentity } from './codex-identity.js';

interface IssuingLogin {
  alias: string;
  identity: ReturnType<typeof codexResponseIdentity>;
  legacyCredentials: string | null;
}

interface ResponseIssuer extends IssuingLogin {
  principal: string | null;
}

function legacyCredentialsKey(credentials: CodexAccountCredentials): string {
  const { idToken, grantedAt, accessToken, refreshToken } = credentials;
  return createHash('sha256').update(JSON.stringify([idToken, grantedAt, accessToken, refreshToken])).digest('hex');
}

function issuingLogin(credentials: CodexAccountCredentials): IssuingLogin {
  const identity = codexResponseIdentity(credentials.idToken);
  return { alias: credentials.alias, identity, legacyCredentials: identity.verified ? null : legacyCredentialsKey(credentials) };
}

export function matchesCodexResponseIssuer(issuer: IssuingLogin, credentials: CodexAccountCredentials): boolean {
  return credentials.alias === issuer.alias
    && codexResponseIdentity(credentials.idToken).key === issuer.identity.key
    && (issuer.legacyCredentials === null || legacyCredentialsKey(credentials) === issuer.legacyCredentials);
}

export class CodexResponseIssuers {
  private readonly entries = new Map<string, ResponseIssuer | null>();

  get(id: string): ResponseIssuer | null | undefined {
    return this.entries.get(id);
  }

  note(id: string, credentials: CodexAccountCredentials, principal: string | null): void {
    const existing = this.entries.get(id);
    if (existing !== undefined) {
      if (existing && (existing.principal !== principal || !matchesCodexResponseIssuer(existing, credentials))) {
        this.entries.set(id, null);
      }
      return;
    }
    this.entries.set(id, { ...issuingLogin(credentials), principal });
    if (this.entries.size > 2000) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }
}

export type CodexIssuerCheck = (creds: CodexAccountCredentials) => Promise<string | null>;

export function checkCodexIssuer(scope: CodexAccountCredentials, refusal: string): CodexIssuerCheck {
  const expected = issuingLogin(scope);
  return async (creds) => {
    if (!matchesCodexResponseIssuer(expected, creds)) return refusal;
    const current = await loadCodexAccount(scope.alias);
    return current && matchesCodexResponseIssuer(expected, current) ? null : refusal;
  };
}

export function codexPreviousResponseError(message: string) {
  return { error: { message, type: 'invalid_request_error', param: 'previous_response_id', code: 'previous_response_not_found' } };
}
