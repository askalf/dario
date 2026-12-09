import { loadCodexAccount, type CodexAccountCredentials } from './codex-accounts.js';
import { codexVerifiedLogin } from './codex-identity.js';

interface ResponseIssuer {
  alias: string;
  login: string | null;
  principal: string | null;
}

export class CodexResponseIssuers {
  private readonly entries = new Map<string, ResponseIssuer | null>();

  get(id: string): ResponseIssuer | null | undefined {
    return this.entries.get(id);
  }

  note(id: string, credentials: CodexAccountCredentials, principal: string | null): void {
    const { alias } = credentials;
    const login = codexVerifiedLogin(credentials);
    const existing = this.entries.get(id);
    if (existing !== undefined) {
      if (existing && (existing.alias !== alias || existing.login !== login || existing.principal !== principal)) {
        this.entries.set(id, null);
      }
      return;
    }
    this.entries.set(id, { alias, login, principal });
    if (this.entries.size > 2000) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }
}

export type CodexIssuerCheck = (creds: CodexAccountCredentials) => Promise<string | null>;

export function checkCodexIssuer(scope: CodexAccountCredentials, refusal: string): CodexIssuerCheck {
  const login = codexVerifiedLogin(scope);
  const matches = (candidate: CodexAccountCredentials): boolean => {
    if (candidate.alias !== scope.alias) return false;
    if (login !== null) return codexVerifiedLogin(candidate) === login;
    return candidate.idToken === scope.idToken && candidate.grantedAt === scope.grantedAt
      && candidate.accessToken === scope.accessToken && candidate.refreshToken === scope.refreshToken;
  };
  return async (creds) => {
    if (!matches(creds)) return refusal;
    const current = await loadCodexAccount(scope.alias);
    return current && matches(current) ? null : refusal;
  };
}

export function codexPreviousResponseError(message: string) {
  return { error: { message, type: 'invalid_request_error', param: 'previous_response_id', code: 'previous_response_not_found' } };
}
