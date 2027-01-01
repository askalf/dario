import { isDeepStrictEqual } from 'node:util';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, readdirSync, createWriteStream, lstatSync, unlinkSync, chmodSync, openSync, writeSync, closeSync, type WriteStream } from 'node:fs';
import { createServer as createNetServer, connect as netConnect, isIPv6, type Server as NetServer } from 'node:net';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { setDefaultResultOrder } from 'node:dns';
import { arch, platform } from 'node:process';
import { FAMILY_BETA_DROPS } from './beta-family-drops.js';
import { getAccessToken, getStatus, ignoreCcCredentials } from './oauth.js';
import { buildHealthResponse, derivePoolStatus, probeRequested, shouldDiscloseHealthInternals, shouldRunServingProbe } from './health-response.js';
import { allowedHosts, isBrowserRequest, isCrossOriginAllowed, isHostAllowed, trustedOriginSet } from './browser-guard.js';
import { getServingProbe } from './serving-probe.js';
import { darioVersion } from './version.js';
import { getFreshGrokAccount, grokConversationId, listGrokAccountAliases, parseGrokModel, modelValueSpan, withModelName, GrokCredentialsUnavailableError, GROK_API_BASE_URL, type GrokAccountCredentials } from './grok-accounts.js';
import { getFreshAntigravityAccount, listAntigravityAccountAliases, parseAntigravityModel, AntigravityCredentialsUnavailableError, type AntigravityAccountCredentials } from './antigravity-accounts.js';
import { chatToAntigravityRequest, hasInexactNumber, AntigravityRequestError } from './antigravity-translate.js';
import { forwardToAntigravity } from './antigravity-backend.js';
import { CC_TOOL_DEFINITIONS_UNADVERTISABLE, CC_TEMPLATE_PROMPT_BYTES, resolveMaxTokens, buildCCRequest, applyCcPromptCaching, isGenuineCCClient, isDesktopGatewayRequest, parseEffortSuffix, reverseMapResponse, createStreamingReverseMapper, orderHeadersForOutbound, overlayTemplateHeaderValues, forwardClientCCIdentityHeaders, isMcpToolName, UnsupportedClientToolError, CLIENT_TOOL_MCP_PREFIX, CC_TEMPLATE, CC_CACHE_CONTROL, effectiveCacheControl, withForced1hBeta, type ToolMapping, type RequestContext, type EffortValue } from './cc-template.js';
import { stampCch, hasCchSeed } from './cch.js';
import { rebindBodyIdentity, buildMetadataUserId } from './body-identity.js';
import { foldTiming, timingHeaders, timingLogFields, type RequestTiming } from './timing.js';
import { describeTemplate, detectDrift, checkCCCompat, probeInstalledCCVersion } from './live-fingerprint.js';
import { AccountPool, type PoolHeadroomFloorMode, stickyKeyForBody, parseRateLimits, usageLimitSignals, modelFamily, isInAuthCooldown, authCooldownMs, accountIneligibility, reportedAccountStatus, activeParkedBuckets, reconcilePoolAccounts, resolvePoolStrategy, resolvePoolHeadroomFloor, parsePoolHeadroomFloor, describePoolStrategy, utilFreshness, rateLimitWindow, weeklyWindow, describeRateLimitSnapshot, accountAction, type PoolAccount, accountPeers, distinctAccounts, describeRejection, describeCreditsRefusal, isCreditsRefusal, maskEmail } from './pool.js';
import { backfillIdentity } from './accounts.js';
import { PoolSync, DEFAULT_POOL_SYNC_INTERVAL_MS } from './pool-sync.js';
import { AccountSync, DEFAULT_ACCOUNT_SYNC_INTERVAL_MS } from './account-sync.js';
import { CODEX_REGISTRY } from './codex-account-sync.js';
import { Analytics, billingBucketFromClaim, cacheCreate1hFromUsage, costOfTokensFailClosed, estimateTokens, formatUsageLogLine, SUBSCRIPTION_CLAIMS, consumerFromHeader, consumerFromBody, CONSUMER_HEADER, thinkingTokensFromUsage, type RequestRecord, type RequestContinuation, CODEX_CLAIM, CODEX_API_CLAIM, BACKEND_CLAIM, CREDITS_CLAIM } from './analytics.js';
import { Ledger, resolveLedgerPath, ledgerDisabledByEnv } from './ledger.js';
import { renderPrometheus } from './metrics.js';
import { renderSpendDonuts, renderAnalyticsView, analyticsUiPage } from './donuts.js';
import { KeyStore, keyAllowsModel, resolveKeysPath, looksLikeNamedKey, budgetVerdict, budgetHeaders, formatBudget, requestBudgetReservation, addReservation, subtractReservation, EMPTY_RESERVATION, BUDGET_INFLIGHT_RETRY_SEC, type KeyRecord, type KeyBudgetReservation, type KeyBudgetVerdict, type KeySocket } from './keys.js';
import { OverageGuard, buildHaltErrorBody, type HaltState } from './overage-guard.js';
import { notify as osNotify } from './notify.js';
import { grantAge, grantThresholds, worstGrantLevel, describeGrantAge, type GrantLevel } from './refresh-grant.js';
import { resolveSeatPin, SEAT_PIN_HEADER, SEAT_PIN_TOKEN_HEADER } from './seat-pin.js';
import { loadAllAccounts, loadAccount, flushSeatTokens, refreshAccountToken, adoptSharedCredentials, credentialsAreNewer, grantedAfter, localAccountRemovals, resyncLoginFromCredentialsIfStale, ensureLoginCredentialsInPool, MIGRATED_LOGIN_ALIAS, mirrorLoginToCredentials, withObservedOrganization } from './accounts.js';
import { handleAdminRequest, type AdminAccountLive, type AdminAuditEvent } from './admin-api.js';
import { createTokenBucket } from './rate-limit.js';
import { answersLine, answersWithoutClaude } from './answers.js';
import { listCompatBackends, prefixOf, reachableBackends, backendForPrefix, backendNamed, backendForBareModel, noBackendMessage, listAdmits, apiKeyRung, parseProviderPrefix, isOpenAIModel, type ApiKeyRung, forwardToOpenAI, catalogPresetFor, type BackendCredentials } from './openai-backend.js';
import { SHORTHAND_PRESETS } from './backend-presets.js';

export { parseProviderPrefix } from './openai-backend.js';
import { responsesBodyFitsApiFallback, codexApiFallbackBackend, codexApiFallbackSeat, codexApiFallbackCap, takeCodexApiFallbackSlot, codexApiFallbackUsedToday } from './codex-api-fallback.js';
import { forwardToCodex, forwardResponsesToCodex, apiKeySeatBase, getCodexModelSlugs, peekCodexModelSlugs, cachedCodexCatalog, codexSeatHasSameModels, isCodexModel, pickCodexFallback, pickClaudeTarget, CODEX_BACKEND_BASE_URL, CODEX_CLIENT_VERSION, type CodexForwardOutcome, type CodexDecline, type CodexCacheTrace } from './codex-backend.js';
import type { ModelAllows, FallbackPolicy } from './claude-model.js';
import { formatCacheTraceLine } from './cache-trace.js';
import { effortForCodex, requestNamesEffort, withResponsesEffort } from './effort.js';
import { thinkingToReasoningEffort, type AnthropicThinkingConfig } from './anthropic-responses-translate.js';
import { MidstreamGuard, guardFor, loopbackBaseFor, chaosCutFetch, chaosCutState, CONTINUATION_HEADER, CONTINUATION_OF_HEADER, MAX_CONTINUATION_DEPTH, continuationDepth, continuationOfRequest, type ContinuationTarget } from './midstream.js';

/**
 * The continuation fields for a request's analytics row, from its guard.
 * Only the client's own request (depth 0) carries them: a resume leg is a
 * loopback request with a guard of its own, and counting its attempt too
 * would show one dying client stream as two. The log line still carries
 * every leg's outcome — that is where the hop-by-hop story is read.
 */
function continuationOf(guard: MidstreamGuard | null, depth: number): RequestContinuation | undefined {
  if (!guard || !guard.outcome || depth > 0) return undefined;
  return { outcome: guard.outcome, ...(guard.continuedBy ? { by: guard.continuedBy } : {}), partialChars: guard.partialChars };
}
import { applyClaudeFormat, toOutputFormat } from './claude-output-format.js';
import { anthropicToOpenai, chatFinishReason, chatMessagesToAnthropic, chatToolsToAnthropic, chatUsage } from './chat-inbound.js';
import { atTokenPrice, backendReservation, buysSearch, rateOn, type BackendOutcome } from './backend-meter.js';
import { forwardMessagesToBackend, messagesToChat, notSentHeader, NotOnBackendError, type ChatTranslation } from './chat-outbound.js';
import { responsesRequestToAnthropic, unsupportedOnClaudeError, ResponsesRequestError, ResponsesOut, wrapResponsesClient } from './responses-inbound.js';
import { isClaudeServableModel, type ClaudeTarget } from './claude-model.js';
import { MODEL_UNROUTABLE, DESKTOP_GATEWAY_ON_PLAN, DESKTOP_GATEWAY_ON_PLAN_MESSAGE } from './upstream-rejection.js';
import { compareKeepMs, pruneCompareRecords, readCompareTarget, teeResponse, runCompare, writeCompareRecord, COMPARE_RESULT_HEADER } from './compare.js';
import { listCodexAccountAliases, listActiveCodexAliases, pausedCodexSeats, isCodexSeatPaused, setCodexSeatResumedHook, loadCodexAccount, loadAllCodexAccounts, codexAccountNeedsRefresh, codexOverflowThreshold, hasAnyCodexAccount, selectCodexAccount, selectCodexAccountExcluding, pickCodexAccount, loadCodexRouteLogin, codexStickyAliasFor, commitCodexRoute, claimCodexSeat, type CodexSeatClaim, soonestCodexSeat, rebindCodexStickyIfUnchanged, getFreshCodexAccount, noteCodexDecline, clearCodexDecline, noteCodexSeatServed, codexCooldownRemainingMs, allCodexAccountsCooled, allAliasesCooled, codexPoolRetryAfterMs, CodexCredentialsUnavailableError, type CodexAccountCredentials, resetCodexPresenceCache,
  codexSeatStatus,
  previewCodexSeat,
  setCodexRouting, validateCodexRetrySeat,
} from './codex-accounts.js';
import { CODEX_ROUTE_ATTEMPTS, codexModelRank, codexWireModel, currentCodexDispatchCredentials, resolveCodexRetryPeer, resolveCodexRoute, type CodexRoute } from './codex-routing.js';
import { checkCodexIssuer, CodexResponseIssuers, codexPreviousResponseError, matchesCodexResponseIssuer } from './codex-response-issuer.js';
import { codexUsageView, codexUsageFor, resolveCodexUsagePollMs } from './codex-usage.js';
import { buildUsageReport } from './usage-report.js';
import { seedStaleCodexUsage, codexGrantKey } from './codex-backend.js';
import { route as routeProvider } from './provider-adapter.js';
import { selectPoolFallbackModels } from './pool-fallback-tier.js';
import { OncePerKey, describeThinkingDrops, historyCarriesThinking, seatMoveNote, thinkingDropLogFields, thinkingDropsFrom, thinkingDropsKey, type ThinkingDrops } from './thinking-binding.js';
import { ACCOUNT_KEY_CREDITS, creditsBeforePlain, creditsEntries, creditsEntryModel, creditsFallbackMarker, creditsHeaders, describeCreditsRung, pickCreditsTarget, withoutCreditsEntries } from './credits-rung.js';
import { DEFAULT_MAX_BODY_MB, resolveMaxBodyBytes } from './body-limit.js';
import { parseFamilyFallback, familyFallbackModel, describeFamilyFallback, type FamilyFallbackMap } from './family-fallback.js';
import { RequestQueue, QueueFullError, QueueTimeoutError, DEFAULT_MAX_CONCURRENT, DEFAULT_MAX_QUEUED, DEFAULT_QUEUE_TIMEOUT_MS, resolveMaxConcurrent } from './request-queue.js';
import { waitForIdle, drainThenClose, shutdownTimers, DEFAULT_SHUTDOWN_GRACE_MS } from './shutdown-drain.js';
import { clampTimerMs } from './timer-ms.js';
import { upstreamDeadline, type UpstreamDeadline } from './upstream-deadline.js';
import { redactSecrets } from './redact.js';
import { parseRequestLogQuery, readRequestLog } from './request-log.js';
import { parseTranscriptQuery, pruneTranscripts, readTranscripts, writeTranscript } from './transcripts.js';
import { claudeCodeOnlyVerdict, claudeCodeOnlyFromEnv, CLAUDE_CODE_ONLY_REFUSED, type ClaudeCodeOnlyExemption } from './claude-code-only.js';
import { BAKED_BASE_MODELS, withLongContextVariants, buildOpenAIModelsList, getModelCatalog, getCachedBases, resolveAliasAgainst, prewarmModelCatalog, retryModelCatalogNow, isSuspendedModel, type CatalogDeps } from './model-catalog.js';
import { classifyUpstreamRejection, diagnosticSnippet, POOL_PARKED } from './upstream-rejection.js';
import {
  ProviderCooldowns, canAttempt, allProvidersCooled, cooldownRetryAfterMs, parseRetryAfterMs,
  ALL_PROVIDERS_RATE_LIMITED,
} from './provider-cooldown.js';

const ANTHROPIC_API = 'https://api.anthropic.com';
const DEFAULT_PORT = 3456;
export { DEFAULT_MAX_BODY_MB, resolveMaxBodyBytes };
// Until the response streams: the whole wait. While a 2xx streams: the longest
// gap between two chunks (src/upstream-deadline.ts). 5 min, as in the Anthropic SDK.
const UPSTREAM_TIMEOUT_MS = 300_000;
const BODY_READ_TIMEOUT_MS = 30_000; // 30s — prevents slow-loris on body reads
const DEFAULT_HOST = '127.0.0.1';

// A host is "loopback" if it's one of the well-known localhost literals.
// Used to decide whether to warn at startup about binding to a reachable
// interface — binding anywhere else means other machines can reach the
// proxy and should only be done with DARIO_API_KEY set.
function isLoopbackHost(host: string): boolean {
  if (host === '127.0.0.1' || host === '::1' || host === 'localhost') return true;
  return host.startsWith('127.');
}

// A socket peer address is loopback if it is 127.0.0.0/8 or ::1, including the
// IPv4-mapped-IPv6 form Node reports on dual-stack sockets (`::ffff:127.0.0.1`).
// Distinct from isLoopbackHost (which classifies a bind-address string): this
// classifies an inbound connection's peer for the /health disclosure gate (#642).
function isLoopbackAddr(addr: string | undefined): boolean {
  if (!addr) return false;
  if (addr === '::1') return true;
  const v4 = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  return v4 === '127.0.0.1' || v4.startsWith('127.');
}

// Concurrency control: see src/request-queue.ts for the bounded queue
// (replaced the v3.30.x-and-earlier simple unbounded semaphore in dario#80).

// Deterministic constant used to seed the cc_version build suffix
// (computeVersionSuffix). Arbitrary — its only job is to make the suffix stable.
const BILLING_SEED = '59cf53e54c78';

// The `.<suffix>` on cc_version (e.g. `2.1.199.ef3`). This suffix is not a
// function of the user message — it tracks the request's system context, so it
// is stable for a given configuration and changes only when that context does.
// dario's old `chars[4,7,20]`-of-user-message hash was wrong on both counts:
// wrong input, and per-request-varying. We emit instead a STABLE, plausible
// 3-hex derived from the loaded template — one stable value per config, which
// changes only when the template does (a rebake). Memoized — the inputs don't
// change within a process.
let _versionSuffixCache: { key: string; value: string } | null = null;
function computeVersionSuffix(version: string): string {
  if (_versionSuffixCache && _versionSuffixCache.key === version) return _versionSuffixCache.value;
  const sys = (CC_TEMPLATE as { system_prompt?: string }).system_prompt ?? '';
  const value = createHash('sha256').update(`${BILLING_SEED}${version}${sys}`).digest('hex').slice(0, 3);
  _versionSuffixCache = { key: version, value };
  return value;
}

// Per-request cch PLACEHOLDER. Claude Code's cch is a deterministic xxHash64
// over a projection of the request body (see src/cch.ts, dario#528). We can
// only compute the real value once the final body is assembled, so we seed the
// billing tag with a random 5-hex token here and overwrite it in place with the
// deterministic value at serialize time (the `stampCch` call near the
// JSON.stringify of the outbound body).
//
// This placeholder is only emitted for versions we hold a calibrated seed for
// — see buildBillingTag / hasCchSeed. Versions without a seed omit the cch
// token entirely: current Claude Code sends no cch, so omitting is the correct
// match. Operators can force the random path on every seeded request with
// DARIO_CCH=random.
function computeCch(): string {
  return randomBytes(3).toString('hex').slice(0, 5);
}

/**
 * Assemble the `x-anthropic-billing-header` system-block text, following
 * Claude Code's format:
 *   with cch:    `…; cc_entrypoint=sdk-cli; cch=<5hex>;`   (older releases)
 *   without cch: `…; cc_entrypoint=sdk-cli;`               (current releases)
 *
 * `cch` is passed in rather than generated here so this stays a pure, testable
 * string builder: the caller gates on hasCchSeed(cliVersion) and passes
 * computeCch() (a placeholder stampCch later overwrites with the deterministic
 * value) when a seed exists, or null when it doesn't. Passing null omits the
 * token — never emit a cch we can't produce correctly, and never emit one
 * current Claude Code doesn't send. The cc_version build suffix is stable per
 * config (computeVersionSuffix), independent of the request. Exported for tests.
 */
export function buildBillingTag(cliVersion: string, cch: string | null): string {
  const fullVersion = `${cliVersion}.${computeVersionSuffix(cliVersion)}`;
  const base = `x-anthropic-billing-header: cc_version=${fullVersion}; cc_entrypoint=sdk-cli;`;
  return cch === null ? base : `${base} cch=${cch};`;
}

// Detect installed Claude Code version for the build-tag computation.
// Falls back to the bundled template's captured version when claude isn't
// on PATH (the common container case) — previously this fell back to a
// hardcoded '2.1.100', which made the billing tag claim cc_version=2.1.100
// while the replayed user-agent said 2.1.16x/17x: an internally
// INCONSISTENT version pair, itself a fingerprint anomaly. The template
// `_version` always exists on schema-v2 bundles; '2.1.100' remains only as
// the absolute last resort for pre-v2 snapshots.
function detectCliVersion(): string {
  const templateVersion = (CC_TEMPLATE as { _version?: string })._version || '2.1.100';
  try {
    // Was its own execSync('claude --version'), which made this the THIRD
    // synchronous spawn of a 259 MB binary during startup for one version
    // string — findClaudeBinary probes candidates, probeInstalledCCVersion
    // probes the winner, and this probed again. probeInstalledCCVersion is
    // memoised per process and resolves the binary properly (honours
    // DARIO_CLAUDE_BIN, picks the newest candidate) rather than trusting
    // whatever bare `claude` the shell finds, so reusing it is both cheaper and
    // more correct.
    return probeInstalledCCVersion() ?? templateVersion;
  } catch {
    return templateVersion;
  }
}

/**
 * The conversation key for Codex seat stickiness, from raw request bytes.
 *
 * The same key the Claude pool binds on (stickyKeyForBody), so a conversation
 * stays on one ChatGPT seat across turns and keeps
 * the prompt-cache prefix it built there — rotating per request would trade a
 * rate-limit problem for a cache problem.
 *
 * Null for a body that is not a JSON object, or one that names no session and
 * carries no user message; those requests bypass stickiness rather than
 * sharing one bucket. Used by the two
 * codex entries that hold no parsed body of their own (the pool-exhausted
 * fallback and the mid-stream continuation target), and to name the
 * conversation in a report where routing bound no key.
 */
function codexStickyKeyForBody(body: Buffer): string | null {
  try {
    const parsed = JSON.parse(body.toString('utf-8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return stickyKeyForBody(parsed as Record<string, unknown>);
  } catch { return null; }
}

/**
 * Requests that may belong to a stored `/v1/responses` thread, and the
 * resumes of their streams (STORED_THREAD_LEG_HEADER). Their ChatGPT seat
 * bindings are kept under a key of their own (codexKeyFor), apart from
 * stateless conversations with the same opening.
 */
const storedThreadRequests = new WeakSet<IncomingMessage>();

/** The seat each request's named key prefers; the resume of a ChatGPT stream carries the same one (KEY_SEAT_HEADER). */
const keySeats = new WeakMap<IncomingMessage, string>();

function responsesBodyFitsTemporarySeat(body: Record<string, unknown>): boolean {
  return responsesBodyFitsApiFallback(body)
    && !(Array.isArray(body.include) && body.include.includes('reasoning.encrypted_content'));
}

/**
 * The key a request's ChatGPT seat binding is kept under, from the key of its
 * opening. Every pick and rebind of one request goes through this (the direct
 * route, the pool-exhausted fallback, the mid-stream continuation target), so
 * they all read and move the same binding.
 */
function codexKeyFor(req: IncomingMessage, openingKey: string | null): string | null {
  return openingKey && storedThreadRequests.has(req) ? `stored:${openingKey}` : openingKey;
}

/**
 * The key a request for a ChatGPT model keeps its seat binding under. Requests whose named key prefers
 * a seat have bindings apart from everyone else's, per preferred alias: two keys that prefer the same
 * seat share theirs. Whether a ChatGPT seat has that alias right now does not matter, so adding or
 * removing one moves no conversation that is on another seat. A Claude request that ends on a ChatGPT seat takes no preference
 * and reads codexKeyFor's binding.
 */
function codexRouteKeyFor(req: IncomingMessage, openingKey: string | null, keySeat: string | undefined): string | null {
  const own = codexKeyFor(req, openingKey);
  return own && keySeat ? `seat:${keySeat}:${own}` : own;
}

// Session ID behavior:
//   v3.18 rotated per request — which was itself a fingerprint. Real CC
//   rotates roughly once per conversation, not per call. A user who has
//   distinct session-ids for every request looks nothing like a CC user.
//
//   v3.19 keeps the id stable through a conversation window and rotates
//   only after an idle gap long enough to credibly indicate a new
//   conversation.
//
//   v3.28 generalises the single hardcoded 15-min window into a tunable
//   registry (see src/session-rotation.ts) with optional jitter, max-age,
//   and per-client keying.
//
//   v5.0 (pool-as-primitive) makes this registry the ONE session-id
//   mechanism: it's keyed by the selected pool account so each account keeps
//   its own idle/jitter/max-age lifecycle, seeded with the account's minted
//   identity.sessionId so an account's first request is byte-identical to the
//   pre-v5 stable id. SESSION_ID below is kept only as a mirror of the most
//   recently assigned id so out-of-band consumers (presence ping, diagnostic
//   logs) can read it without going through the registry. It's refreshed
//   after every dispatch-path call that assigns a new id.
let SESSION_ID: string = randomUUID();

// The pace env deprecation notice is printed once per process.
let _paceEnvWarned = false;
const OS_NAME = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'MacOS' : 'Linux';

// Claude Code device identity — required for Max plan billing classification.
// Without metadata.user_id, Anthropic classifies requests as third-party and
// routes them to Extra Usage billing instead of the Max plan allocation.
function loadClaudeIdentity(): { deviceId: string; accountUuid: string } {
  const paths = [
    join(homedir(), '.claude.json'),              // Windows / Linux / macOS (live config)
    join(homedir(), '.claude', '.claude.json'),    // Alternative location
    join(homedir(), '.claude', 'claude.json'),
  ];
  // Also check backup files as fallback
  try {
    const backupDir = join(homedir(), '.claude', 'backups');
    const files = readdirSync(backupDir) as string[];
    const backups = files
      .filter((f: string) => f.startsWith('.claude.json.backup.'))
      .sort()
      .reverse();
    for (const b of backups) paths.push(join(backupDir, b));
  } catch { /* no backups dir */ }

  for (const p of paths) {
    try {
      const data = JSON.parse(readFileSync(p, 'utf-8'));
      if (data.userID) {
        // accountUuid lives inside oauthAccount, not at root
        const accountUuid = data.oauthAccount?.accountUuid ?? data.accountUuid ?? '';
        return { deviceId: data.userID, accountUuid };
      }
    } catch { /* try next */ }
  }
  return { deviceId: '', accountUuid: '' };
}

// Model shortcuts — users can pass short names. Family shorthands
// (`opus`, `opus1m`, …) resolve DYNAMICALLY against the model catalog in
// resolveClaudeAlias — this static map is the offline fallback plus the
// deliberate legacy version pins (`opus5`/`opus48`/`opus47`/`opus46`), which never float.
const MODEL_ALIASES: Record<string, string> = {
  'fable': 'claude-fable-5-2',
  'fable1m': 'claude-fable-5-2[1m]',
  'opus': 'claude-opus-5-6',
  'opus5': 'claude-opus-5',
  'opus48': 'claude-opus-4-8',
  'opus47': 'claude-opus-4-7',
  'opus46': 'claude-opus-4-6',
  'opus1m': 'claude-opus-5-6[1m]',
  'sonnet': 'claude-sonnet-5-6',
  'sonnet46': 'claude-sonnet-4-6',
  'sonnet1m': 'claude-sonnet-5-6[1m]',
  'haiku': 'claude-haiku-5-5',
};

/**
 * Resolve a Claude-side model name through the family-alias rules if it's a
 * short alias (`opus`/`sonnet`/`haiku`/etc.), otherwise pass through
 * unchanged.
 *
 * Family shorthands resolve against the live model catalog: `<family>` is
 * the newest base of that family, and `<family>1m` DERIVES from that same
 * base + `[1m]` — one rule for every family, so the pair can't drift apart
 * (pre-catalog, #389 bumped `opus` to 4-8 while `opus1m` silently stayed on
 * 4-7). Before the first catalog fetch the baked set produces the same
 * answers as the static map; the map stays as the last-resort fallback.
 *
 * Used at request time on the provider-prefix path so `claude:opus` arrives
 * upstream as a full model id rather than the bare `opus` (which Anthropic
 * 400's). Critical for Cursor BYOK setups (dario#190) where users have to
 * pick a colon-prefixed model name to dodge Cursor's built-in `claude-*`
 * name collision — which means the natural shorthand is `claude:opus`, and
 * that needs to Just Work.
 */
export function resolveClaudeAlias(model: string): string {
  // Own keys only: the model is client input, and `__proto__` would read Object.prototype.
  return resolveAliasAgainst(model, getCachedBases()) ?? (Object.hasOwn(MODEL_ALIASES, model) ? MODEL_ALIASES[model]! : model);
}

/**
 * User-defined model aliases: client-visible name → target model.
 *
 * Complements the built-in family shorthands above — those track the model
 * catalog; these are operator-declared (config `modelAliases`, repeatable
 * `--model-alias=name=target`, `DARIO_MODEL_ALIASES=name=target,…`) and
 * resolve FIRST at request time, before provider-prefix parsing, so a
 * target may carry a prefix (`my-fast` → `openai:gpt-4o-mini`) and
 * retarget the backend. One step, never recursive: a target that names
 * another alias is forwarded as-is. Alias names match case-insensitively;
 * targets forward verbatim. An alias may shadow a real model id or a
 * built-in shorthand — deliberate, that's how you downgrade every `opus`
 * call from a client whose picker you don't control.
 */
export function parseModelAliasSpecs(specs: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const spec of specs) {
    const idx = spec.indexOf('=');
    if (idx <= 0) continue;
    const name = spec.slice(0, idx).trim().toLowerCase();
    const target = spec.slice(idx + 1).trim();
    if (!name || !target) continue;
    out[name] = target;
  }
  return out;
}

/** Resolve `model` through user aliases. Null = no alias applies (also on
 *  self-mapping, so a misconfigured `opus=opus` can't loop the caller). */
export function applyModelAlias(
  model: string | null | undefined,
  aliases: Record<string, string> | undefined,
): string | null {
  if (!aliases || !model) return null;
  const name = model.trim().toLowerCase();
  // Own keys only, as in resolveClaudeAlias: the name is client input.
  const target = Object.hasOwn(aliases, name) ? aliases[name] : undefined;
  if (target === undefined || target === model) return null;
  return target;
}

/**
 * Pick the per-request model override under a forced `--model`.
 *
 * A forced `--model` normally rewrites the model on *every* request. But
 * Claude Code dispatches its throwaway sub-agent (Explore/Task) turns on the
 * cheap Haiku tier, so forcing a frontier model silently upgrades those
 * sub-agents too — quietly multiplying cost. When `--fast-model` is set, a
 * Haiku-tier inbound request routes there instead, keeping sub-agents cheap
 * while the main conversation stays on `--model`.
 *
 * No-op unless `fastModelOverride` is set: with it null, this returns
 * `modelOverride` for every request (the pre-existing behavior), so the
 * change is inert until the operator opts in.
 */
export function selectModelOverride(
  incomingModel: string,
  modelOverride: string | null,
  fastModelOverride: string | null,
): string | null {
  if (fastModelOverride && /haiku/i.test(incomingModel)) return fastModelOverride;
  return modelOverride;
}

/**
 * The model ids a request can be billed as, for pricing its key-budget
 * reservation, which runs before routing. The client's model goes through
 * the resolution the request path applies (operator alias, provider prefix,
 * effort suffix, family shorthand, the OpenAI-name map on the chat shape),
 * and a server-wide --model / --fast-model override is added beside it,
 * since routing has not yet decided whether it replaces the name. The
 * reservation is an upper bound, so it prices the costliest of these.
 */
export function budgetModelsFor(
  clientModel: string,
  ctx: {
    modelAliases?: Record<string, string>;
    modelOverride: string | null;
    fastModelOverride: string | null;
    cliProviderOverride: 'openai' | 'claude' | 'codex' | null;
    cliModelRaw: string | null | undefined;
    isOpenAI: boolean;
    backends?: readonly BackendCredentials[];
    codexIssuerKnown?: boolean;
  },
): string[] {
  const out = new Set<string>();
  const clientTarget = applyModelAlias(clientModel, ctx.modelAliases) ?? clientModel;
  const backends = ctx.backends ?? [];
  const explicit = parseProviderPrefix(clientTarget, backends);
  const followsIssuer = ctx.codexIssuerKnown && (!explicit || explicit.provider === 'codex');
  const aliased = followsIssuer ? clientTarget : shorthandAmong(clientTarget, backends);
  const prefix = parseProviderPrefix(aliased, backends);
  if (followsIssuer) {
    const model = prefix?.model ?? clientTarget;
    out.add(model);
    out.add(parseEffortSuffix(model).model);
  } else if (prefix) {
    out.add(prefix.provider === 'claude' ? resolveClaudeAlias(parseEffortSuffix(prefix.model).model) : prefix.model);
  } else if (ctx.cliProviderOverride === 'openai' && ctx.cliModelRaw) {
    out.add(ctx.cliModelRaw);
  } else {
    const bare = isOpenAIModel(aliased) ? aliased : parseEffortSuffix(aliased).model;
    out.add(resolveClaudeAlias(bare));
    if (ctx.isOpenAI && Object.hasOwn(OPENAI_MODEL_MAP, bare)) out.add(OPENAI_MODEL_MAP[bare]!);
  }
  const override = selectModelOverride(aliased, ctx.modelOverride, ctx.fastModelOverride);
  if (override) out.add(override);
  return [...out];
}

// Provider prefix in the `model` field — `<provider>:<model>`. Forces
// routing regardless of model-name regex. Only recognized prefixes are
// parsed (PROVIDER_PREFIXES, built from src/backend-presets.ts, and the names
// of the saved backends), so an ollama-style `llama3:8b` is a model name.

/**
 * Rebuild an OpenAI-shape request body with the model swapped to the pool-
 * fallback target. Null when the body isn't a JSON object — the caller
 * surfaces the original error instead of forwarding garbage. Exported for
 * tests; the two call sites are the pool-exhausted dispatch paths.
 */
export function buildPoolFallbackBody(body: Buffer, fallbackModel: string): Buffer | null {
  try {
    const parsed = JSON.parse(body.toString()) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    (parsed as Record<string, unknown>).model = fallbackModel;
    return Buffer.from(JSON.stringify(parsed));
  } catch {
    return null;
  }
}

/**
 * Which kind of OpenAI-compatible backend this is: the name of the preset whose direct
 * endpoint it is (one with a catalog, such as `minimax`), `gateway` for any other endpoint, or
 * null for none.
 */
export type CompatBackendKind = string | null;

export function compatBackendKind(backend: BackendCredentials | null): CompatBackendKind {
  if (!backend) return null;
  return catalogPresetFor(backend)?.name ?? 'gateway';
}

/**
 * A bare preset name used as the model, for presets whose catalog has `shorthand` (`minimax`).
 * On that preset's direct endpoint it selects the catalog's first model (MiniMax-M3.1-Flash). On
 * any other endpoint it is that endpoint's own model id: the request goes to it with the name
 * unchanged (dario#1649 review). With no compatible backend it is left alone. `<name>:<model>`
 * is explicit and always honored by the prefix parser.
 */
export function presetShorthand(model: string, backend: CompatBackendKind): string {
  const preset = SHORTHAND_PRESETS.get(model.toLowerCase());
  if (!preset) return model;
  if (backend === preset.name) return `${preset.name}:${preset.catalog.models[0]}`;
  if (backend !== null) return `${preset.name}:${model}`;
  return model;
}

/** presetShorthand on the saved backend the name itself reaches as a prefix. */
function shorthandAmong(model: string, backends: readonly BackendCredentials[]): string {
  return presetShorthand(model, compatBackendKind(backendForPrefix(model, backends)));
}

// Beta prefixes that require Extra Usage to be ENABLED on the account.
// context-management and prompt-caching-scope are safe — billing is determined
// solely by the OAuth token's subscription type, not by beta flags.
// extended-cache-ttl- was listed here until v5.1.1 on the assumption it needed
// Extra Usage — wrong per code.claude.com/docs/en/prompt-caching#cache-lifetime
// (the 1h TTL is included on subscription usage; real CC sends the flag on
// every main request there — dario#678 capture, CC v2.1.209). It is forwarded
// now; the per-account rejected-beta cache below remains the guard for any
// account state where the upstream refuses it.
const BILLABLE_BETA_PREFIXES: string[] = [];

/** Filter out billable betas from client-provided beta header. */
function filterBillableBetas(betas: string): string {
  return betas.split(',').map(b => b.trim()).filter(b =>
    b.length > 0 && !BILLABLE_BETA_PREFIXES.some(p => b.startsWith(p))
  ).join(',');
}

/**
 * Fable-5 (2026-06) — real CC appends `fallback-credit-2026-06-01` to the
 * beta set on fable requests ONLY (live captures 2026-06-09, CC v2.1.170:
 * the fable request carries it, the opus request does not). Subscription
 * traffic on fable WITHOUT it is soft-refused upstream — every request
 * returns 200 with `stop_reason: "refusal"` and empty content, while the
 * same request on opus/sonnet answers normally. CC 2.1.220 extended it to
 * opus-5; CC 2.1.282 stopped sending it on EVERY family (wire-drift live
 * capture 2026-09-25). On 2026-12-22 CC sends it again, on the models of
 * FALLBACK_CREDIT_MODELS. drift-report.mjs treats it as model-conditional, so
 * it never reads as base drift.
 * Exported for tests.
 */
export const FABLE_FALLBACK_CREDIT_BETA = 'fallback-credit-2026-06-01';

/**
 * The models CC sends that flag on, from captures of CC 2.1.356 on 2026-12-22:
 * fable-5 / 5-1 / 5-2, opus-5 / 5-5 / 5-6 and sonnet-5-5 / 5-6 carry it;
 * opus-4-8, sonnet-5, haiku-4-5 and haiku-5-5 do not. A later Opus 5.x or Fable
 * matches too, which is a guess until it is captured.
 */
const FALLBACK_CREDIT_MODELS = /fable|opus-5(?!\d)|sonnet-5-[56](?!\d)/;

/**
 * Marks the request the family fallback sends again through dario's own front
 * door after a mid-flight 429 (see familyFallbackOn429 in startProxy). A
 * request carrying it is never sent again itself, so the fallback takes one
 * hop. A client that sends it only turns that re-send off for its request.
 */
export const FAMILY_FALLBACK_LEG_HEADER = 'x-dario-family-fallback-leg';

/**
 * Marks the resume of a stream that died mid-way (a mid-stream continuation)
 * as the resume of a `/v1/responses` request that may belong to a stored
 * thread. The resume arrives as a new request on another endpoint, so without
 * the mark its ChatGPT seat would be picked as for a stateless conversation
 * with the same opening. With it the resume is picked under the request's own
 * key (codexKeyFor) and is not placed by load. Read on a resume only. A client
 * that sends it with a resume's depth header only gets that pick for its own
 * request.
 */
export const STORED_THREAD_LEG_HEADER = 'x-dario-stored-thread-leg';

/**
 * The model allowlist of the named key a request came in on, carried by the requests dario sends
 * back through its own front door (a mid-stream continuation, the family fallback's re-send), which
 * authenticate with the root key. The value is base64url of a JSON array of the key's allowlist
 * entries (any entry survives as a header value). It only ever narrows: a request on a named key
 * with an allowlist keeps its own, and a value that is not such a list allows no fallback at all. A
 * client that sends it only limits its own fallbacks.
 */
export const KEY_MODELS_HEADER = 'x-dario-key-models';
/** The most characters of a model's name on an API-key backend that are filed. */
const LONGEST_FILED_MODEL = 200;

/** Set on dario's own replay of a request whose key has a daily budget: the hop's root key has none. */
export const KEY_BUDGET_HEADER = 'x-dario-key-budget';
/**
 * Set on the request that resumes a ChatGPT stream through dario's own front door: the seat the client's
 * named key prefers. The hop authenticates with the root key, and without it the resume would miss the
 * conversation's ChatGPT binding. The value starts with a secret this process made up, so one a
 * client sends is ignored: it could otherwise move the conversations of a key it does not hold.
 */
export const KEY_SEAT_HEADER = 'x-dario-key-seat';
const KEY_SEAT_PREFIX = `${randomBytes(32).toString('base64url')}.`;

/** The seat a replay of this process carries; undefined for a value anyone else sent. */
function carriedKeySeat(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const given = Buffer.from(value);
  const want = Buffer.from(KEY_SEAT_PREFIX);
  if (given.length <= want.length || !timingSafeEqual(given.subarray(0, want.length), want)) return undefined;
  return value.slice(KEY_SEAT_PREFIX.length);
}

/** The `model` of a JSON request body, '' when there is none or the body is not JSON. */
function wireModelOf(body: Buffer): string {
  try {
    const m = (JSON.parse(body.toString('utf-8')) as { model?: unknown } | null)?.model;
    return typeof m === 'string' ? m : '';
  } catch { return ''; }
}

/**
 * Whether the credits rung is asked before the API-key one: a credits entry that rung can send,
 * under the policy when there is one, stands before the entry `rung` serves. True also when there is no API-key rung.
 * Exported for tests.
 */
export function creditsFirstIn(chain: readonly string[], rung: ApiKeyRung | null, policy: FallbackPolicy | undefined, resolve: (m: string) => string): boolean {
  return creditsBeforePlain(chain, (entry) => (creditsEntryModel(entry) === null
    ? entry === rung?.entry
    : pickCreditsTarget([entry], getCachedBases(), resolve, policy?.credits) !== null));
}

/**
 * The allowlist a KEY_MODELS_HEADER value carries: null when the header is absent, [] when it is
 * present but not a non-empty JSON array of strings (which allows nothing).
 */
export function encodeKeyModelsHeader(models: readonly string[]): string {
  return Buffer.from(JSON.stringify(models), 'utf-8').toString('base64url');
}
export function parseKeyModelsHeader(v: string | string[] | undefined): string[] | null {
  if (v === undefined) return null;
  try {
    const raw = Array.isArray(v) ? v[0] ?? '' : v;
    const bytes = Buffer.from(raw, 'base64url');
    // Node's decoder skips characters outside the alphabet: only a value that is exactly the
    // canonical encoding of what it decodes to is read, anything else allows nothing.
    if (raw.length === 0 || bytes.toString('base64url') !== raw) return [];
    // Invalid UTF-8 is refused, not replaced: a fatal decoder throws, which allows nothing.
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((e) => typeof e === 'string' && e.length > 0)) return parsed as string[];
  } catch { /* falls through: allows nothing */ }
  return [];
}
export const CONTEXT_1M_BETA = 'context-1m-2025-08-07';
export const MID_CONVERSATION_SYSTEM_BETA = 'mid-conversation-system-2026-04-07';
export const EFFORT_BETA = 'effort-2025-11-24';
export const AFK_MODE_BETA = 'afk-mode-2026-01-31';
export const ADVISOR_TOOL_BETA = 'advisor-tool-2026-03-01';
export const CLAUDE_CODE_BETA = 'claude-code-20250219';
export const MID_CONVERSATION_TOOL_CHANGES_BETA = 'mid-conversation-tool-changes-2026-07-01';
export const INLINE_TOOLS_BETA = 'inline-tools-2026-09-15';
export const CONTEXT_MANAGEMENT_BETA = 'context-management-2025-06-27';

/**
 * Insert `flag` immediately AFTER the first `anchor`, deduped. If `flag` is
 * already present the list is returned unchanged; if `anchor` is absent `flag`
 * is appended at the tail. Used to place model-conditional betas at the exact
 * position real CC emits them, rather than always appending.
 */
function insertBetaAfter(flags: string[], flag: string, anchor: string): string[] {
  if (flags.includes(flag)) return flags;
  const i = flags.indexOf(anchor);
  return i < 0 ? [...flags, flag] : [...flags.slice(0, i + 1), flag, ...flags.slice(i + 1)];
}

/** As insertBetaAfter, but places `flag` immediately BEFORE the first `anchor`. */
function insertBetaBefore(flags: string[], flag: string, anchor: string): string[] {
  if (flags.includes(flag)) return flags;
  const i = flags.indexOf(anchor);
  return i < 0 ? [...flags, flag] : [...flags.slice(0, i), flag, ...flags.slice(i)];
}

/**
 * Move an already-present `flag` to immediately before the first `anchor`.
 * No-op when either is absent. Used for haiku, where CC emits
 * claude-code-20250219 mid-list rather than first.
 */
function moveBetaBefore(flags: string[], flag: string, anchor: string): string[] {
  if (!flags.includes(flag)) return flags;
  const without = flags.filter((f) => f !== flag);
  const i = without.indexOf(anchor);
  return i < 0 ? flags : [...without.slice(0, i), flag, ...without.slice(i)];
}

/** Chat body fields some OpenAI-compatible backends (OpenRouter, LiteLLM) take another model from. */
const CHAT_MODEL_LISTS = ['models', 'fallbacks', 'context_window_fallbacks', 'content_policy_fallbacks'] as const;

/**
 * The model names in such a field: a name, `{model}`, a list of either, or
 * LiteLLM's `{group: [replacements]}`. What cannot be read as one of these is
 * the empty name, which no list of models holds, so a restricted key's request
 * with a choice that cannot be checked is refused.
 */
function namesInModelList(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object' || depth > 4) return [''];
  if (Array.isArray(value)) return value.flatMap((v) => namesInModelList(v, depth + 1));
  const { model } = value as { model?: unknown };
  if (typeof model === 'string') return [model];
  const groups = Object.entries(value);
  return groups.length === 0 ? [''] : groups.flatMap(([group, v]) => [group, ...namesInModelList(v, depth + 1)]);
}

/**
 * The models a request names, for a named key's allowlist: its own, the one an
 * advisor tool consults, and on the OpenAI shape those of CHAT_MODEL_LISTS.
 */
export function modelsNamedIn(body: Record<string, unknown>, isOpenAI: boolean): string[] {
  const named = [typeof body.model === 'string' ? body.model : ''];
  for (const tool of Array.isArray(body.tools) ? body.tools as unknown[] : []) {
    const model = isAdvisorToolEntry(tool) ? (tool as { model?: unknown }).model : undefined;
    if (typeof model === 'string') named.push(model);
  }
  if (isOpenAI) {
    for (const field of CHAT_MODEL_LISTS) {
      if (body[field] !== undefined && body[field] !== null) named.push(...namesInModelList(body[field]));
    }
  }
  return named;
}

/** A `tools` entry for Anthropic's advisor tool: `type` is `advisor_<date>` (`advisor_20260301`). */
function isAdvisorToolEntry(tool: unknown): boolean {
  const type = (tool as { type?: unknown } | null | undefined)?.type;
  return typeof type === 'string' && /^advisor_[0-9]+$/.test(type);
}

/**
 * `beta` with advisor-tool-2026-03-01 when the outbound `tools` carry Anthropic's
 * advisor tool. The API refuses that entry without the flag (`tools.0: Input tag
 * 'advisor_20260301' found using 'type' does not match any of the expected tags`,
 * dario#1812), and the template only has the flag when the capture it came from
 * did: the bundle does, a live capture from an install without the advisor does
 * not. Placed where the bundle has it: after inline-tools, or after
 * mid-conversation-tool-changes when that is absent, or after
 * context-management when both are, and at the end when none is there.
 * Unchanged when the flag is already there or no entry needs it.
 */
export function withAdvisorToolBeta(beta: string, tools: unknown): string {
  if (!Array.isArray(tools) || !tools.some(isAdvisorToolEntry)) return beta;
  const flags = beta.split(',').map((s) => s.trim()).filter(Boolean);
  if (flags.includes(ADVISOR_TOOL_BETA)) return beta;
  const anchor = [INLINE_TOOLS_BETA, MID_CONVERSATION_TOOL_CHANGES_BETA, CONTEXT_MANAGEMENT_BETA].find((a) => flags.includes(a));
  return (anchor ? insertBetaAfter(flags, ADVISOR_TOOL_BETA, anchor) : [...flags, ADVISOR_TOOL_BETA]).join(',');
}

/**
 * Model-conditional anthropic-beta set for current Claude Code. `base` is the
 * opus/sonnet order (TEMPLATE.anthropic_beta); each family is a transform of
 * it, ORDER included:
 *
 *   opus-4-8    = base                                    (unchanged)
 *   opus-5      = base + fallback-credit-2026-06-01 at the tail, or before
 *                 afk-mode when the base has it
 *   fable-5     = the same as opus-5; FALLBACK_CREDIT_MODELS lists every model
 *                 that gets the flag
 *   sonnet-5    = base                                    (== opus — wire-drift
 *                 live capture, CC 2.1.204: mid-conversation-system included)
 *                 CC 2.1.265 does NOT send mid-conversation-tool-changes here,
 *                 and CC 2.1.292 does not send inline-tools here.
 *   sonnet-4-x  = sonnet-5 − {mid-conversation-system}    (CC 2.1.201 dropped it
 *                 from sonnet 4.6; 2.1.199 sonnet == opus and still kept it — #667)
 *   haiku-4-5   = base − {mid-conversation-system, mid-conversation-tool-changes,
 *                 inline-tools, effort, afk-mode}, and claude-code-20250219 MOVED to
 *                 position 5 (before advisor-tool)
 *
 * mid-conversation-tool-changes-2026-07-01 entered `base` with the 2026-09-08
 * rebake (CC 2.1.265). The live wire-drift capture on that rebake shows it on
 * opus-4-8 / opus-5 / fable-5 only — the sonnet line and haiku do not get it.
 * inline-tools-2026-09-15 has the same split: in `base` from CC 2.1.292, sent
 * on opus-4-8 / opus-5 / fable-5 and never on the sonnet line or haiku.
 *
 * `[1m]`-labelled models additionally carry context-1m-2025-08-07 at POSITION 2
 * (immediately after claude-code-20250219), not appended at the tail. CC does
 * NOT send it for plain models. `skipContext1m` (dario#36) suppresses it when
 * the account's long-context billing was rejected.
 *
 * afk-mode-2026-01-31 is remote-config controlled and can flip within a Claude
 * Code version, so its presence is a property of `base` (the loaded template),
 * not of this function — the template refresh keeps it current. haiku drops it
 * regardless. The per-family shape here is correct whether or not the base
 * carries afk-mode: the anchor-relative inserts/moves degrade gracefully
 * (append / no-op) when an anchor is absent.
 *
 * Removing a beta can never provoke an upstream 400 (the runtime rejection
 * cache only ever needs to ADD strips), so the haiku omissions are safe; the
 * position adjustments keep the per-family order correct.
 *
 * The removals themselves are data: FAMILY_BETA_DROPS (src/beta-family-drops.ts),
 * which the wire-drift watcher extends when Claude Code stops sending a flag on
 * a family. They run after fallback-credit is added, so that covers it too.
 * Order changes stay here. `drops` is a parameter so that tests can hold a fixed
 * table while the watcher edits that one.
 */
export function betaForModel(
  base: string,
  model: string | null | undefined,
  skipContext1m = false,
  drops: Readonly<Record<string, readonly string[]>> = FAMILY_BETA_DROPS,
): string {
  const m = (model ?? '').toLowerCase();
  let flags = base.split(',').map((s) => s.trim()).filter(Boolean);

  if (FALLBACK_CREDIT_MODELS.test(m)) {
    flags = insertBetaBefore(flags, FABLE_FALLBACK_CREDIT_BETA, AFK_MODE_BETA);
  }

  // Every family key the model id contains contributes its removals: `sonnet`
  // reaches the whole Sonnet line (only sonnet-5 is captured, and the sonnet-4
  // line has never carried a flag sonnet-5 lacks), `sonnet-4` adds the
  // mid-conversation-system drop that Sonnet 5 does not take.
  const drop = new Set(Object.entries(drops).filter(([key]) => m.includes(key)).flatMap(([, flags]) => flags));
  flags = flags.filter((f) => !drop.has(f));
  if (m.includes('haiku')) {
    flags = moveBetaBefore(flags, CLAUDE_CODE_BETA, ADVISOR_TOOL_BETA);
  }
  // opus-4-x + unknown families keep the base set unchanged.

  if (/\[1m\]$/.test(m) && !skipContext1m) {
    flags = insertBetaAfter(flags, CONTEXT_1M_BETA, CLAUDE_CODE_BETA);
  }

  return flags.join(',');
}

/**
 * Strip a trailing `[1m]` long-context tag from a model id. The tag is a
 * client-side label: real CC sends the BASE id + `context-1m-2025-08-07`
 * beta on the wire (live capture 2026-06-09, CC v2.1.170) — the literal
 * `X[1m]` id 404s upstream on every family. Case-insensitive, only at the
 * very end of the id. Exported for tests.
 */
export function stripContext1mTag(model: string): string {
  if (typeof model !== 'string') return model;
  return model.replace(/\[1m\]$/i, '');
}

/**
 * Parse upstream's effort-capability rejection:
 *
 *   400 {"type":"invalid_request_error","message":"This model does not
 *        support effort level 'max'. Supported levels: high, low, medium."}
 *
 * Observed live 2026-06-10 on `claude-opus-4-5-20251101` — the autodetected
 * catalog exposes models that predate the newer effort tiers, and a pinned
 * DARIO_EFFORT (the box pins `max`) hard-400s on them. Returns the rejected
 * level plus the model's supported set, or null when the body is some other
 * 400. NOTE: fable's effort intolerance is different in kind — a SOFT
 * refusal (200 + stop_reason:"refusal"), invisible to this machinery — and
 * stays handled by its measured clamp in resolveEffort.
 * Exported for tests.
 */
export function parseEffortRejection(body: string): { rejected: string; supported: string[] } | null {
  const m = body.match(/does not support effort level '([^']+)'\.?\s*Supported levels:\s*([a-z,\s]+)/i);
  if (!m) return null;
  const supported = m[2]!.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0);
  return supported.length > 0 ? { rejected: m[1]!, supported } : null;
}

/**
 * Detect upstream's HARD effort rejection — a model with NO output_config.effort
 * support at all (it predates the parameter), distinct from the SOFT level
 * rejection parsed by parseEffortRejection:
 *
 *   400 {"type":"invalid_request_error","message":"This model does not
 *        support the effort parameter."}
 *
 * Observed live 2026-06-16 on claude-opus-4-1-20250805 and
 * claude-sonnet-4-5-20250929 — the autodetected catalog exposes pre-effort
 * models, and the box's DARIO_EFFORT=max pin hard-400s them. There is no
 * supported tier to clamp to here, so effort must be STRIPPED — modelled as
 * an EMPTY supported set in effortSupportByModel. Exported for tests.
 */
export function isEffortParamUnsupported(body: string): boolean {
  return /does not support the effort parameter/i.test(body);
}

/**
 * Parse upstream's CLIENT-VERSION gate:
 *
 *   400 {"type":"invalid_request_error","message":"Claude Code 2.1.278 does
 *        not support this model; version 2.1.280 or newer is required. Run
 *        'claude update', or update the Claude Code SDK."}
 *
 * Observed live 2026-09-22 the day `claude-opus-5-5` shipped: Anthropic gates a
 * new model on the CLIENT version it reads off the request, which for dario is
 * the bundled template's `user-agent: claude-cli/<_version>`. The bundle claimed
 * 2.1.278 and the model wanted 2.1.280, so every request for it 400'd with a
 * message naming Claude Code -- which the caller usually is not (Cursor, Cline,
 * the Agent SDK). Nothing in the pool, the seat or the model is wrong, and the
 * daily sdk-drift watch can be up to a day behind the npm publish, so the first
 * symptom is this 400 and it reads like a model problem.
 *
 * Returns the version the bundle claimed and the version upstream wants, or
 * null for any other 400. Exported for tests.
 */
export function parseClientVersionGate(body: string): { claimed: string; required: string } | null {
  const m = body.match(/Claude Code ([\d.]+) does not support this model;\s*version ([\d.]+) or newer is required/i);
  return m ? { claimed: m[1]!, required: m[2]! } : null;
}

/**
 * The operator-facing sentence for a client-version gate. One line, names the
 * cause and the fix, and says it in terms of dario rather than of Claude Code:
 * the caller is usually a different client entirely.
 */
export function describeClientVersionGate(g: { claimed: string; required: string }, model: string): string {
  return `${model} requires Claude Code >= ${g.required}, and dario's bundled template claims ${g.claimed}. `
    + `This is the template's version label, not your client and not the seat: upgrade Claude Code on the dario host `
    + `(npm i -g @anthropic-ai/claude-code@latest) and run the cc-drift-template-watch workflow, which re-labels the `
    + `bundle (a label refresh when the wire shape is unchanged). Until then this model cannot be served.`;
}

/**
 * Pick the strongest effort level a model says it supports. Preference is
 * descending capability — the caller asked for more than the model can do,
 * so degrade as little as possible. Exported for tests.
 */
export const EFFORT_PREFERENCE: readonly string[] = ['xhigh', 'max', 'high', 'medium', 'low'];
export function bestSupportedEffort(supported: readonly string[]): string {
  for (const e of EFFORT_PREFERENCE) if (supported.includes(e)) return e;
  return supported[0] ?? 'high';
}

/**
 * Parse upstream's max_tokens-cap rejection:
 *
 *   400 {"type":"invalid_request_error","message":"max_tokens: 64000 > 32000,
 *        which is the maximum allowed number of output tokens for
 *        claude-opus-4-1-20250805."}
 *
 * Observed live 2026-06-16 — dario pins DEFAULT_MAX_TOKENS (64000, CC 2.1.143's
 * wire default), but the autodetected catalog exposes older models with a lower
 * per-model output cap (e.g. opus-4-1: 32000). Returns the model's cap (the
 * clamp target) or null for any other 400. Same learn-once-and-cache shape as
 * parseEffortRejection. Exported for tests.
 */
export function parseMaxTokensRejection(body: string): number | null {
  const m = body.match(/max_tokens:\s*\d+\s*>\s*(\d+),?\s*which is the maximum allowed/i);
  if (!m) return null;
  const cap = Number(m[1]);
  return Number.isFinite(cap) && cap > 0 ? cap : null;
}

/**
 * Resolve an inbound API path to its upstream target + forwarding mode.
 * Allowlist semantics — anything unlisted is 403'd (prevents SSRF through
 * the OAuth-bearing proxy).
 *
 * `thin: true` marks endpoints forwarded WITHOUT template injection —
 * OAuth swap + model-id normalization only. `/v1/messages/count_tokens`
 * is thin because the endpoint counts the CLIENT's own prompt: bolting on
 * CC's system/tools/effort would distort the count (and `output_config`
 * is not a count_tokens request field). `?beta=true` stays a /v1/messages
 * affordance (billing classification) — not appended for count_tokens.
 * Exported for tests.
 */
export function resolveProxyTarget(urlPath: string, isOpenAI: boolean): { target: string; thin: boolean } | null {
  if (isOpenAI) return { target: `${ANTHROPIC_API}/v1/messages?beta=true`, thin: false };
  const allowed: Record<string, { target: string; thin: boolean }> = {
    '/v1/messages': { target: `${ANTHROPIC_API}/v1/messages?beta=true`, thin: false },
    // OpenAI Responses shape (v6.3, src/responses-inbound.ts): translated to
    // a Messages body at the front door, served like any Anthropic request.
    '/v1/responses': { target: `${ANTHROPIC_API}/v1/messages?beta=true`, thin: false },
    '/v1/messages/count_tokens': { target: `${ANTHROPIC_API}/v1/messages/count_tokens`, thin: true },
    '/v1/complete': { target: `${ANTHROPIC_API}/v1/complete`, thin: false },
  };
  return allowed[urlPath] ?? null;
}

// Orchestration tags injected by agents (Aider, Cursor, OpenCode, etc.)
// that confuse Claude when passed through. Strip before forwarding.
export const ORCHESTRATION_TAG_NAMES = [
  'system-reminder', 'env', 'system_information', 'current_working_directory',
  'operating_system', 'default_shell', 'home_directory', 'task_metadata',
  'directories', 'thinking',
  'agent_persona', 'agent_context', 'tool_context', 'persona', 'tool_call',
];

/**
 * Build the regex list that actually strips orchestration tags.
 *
 * `preserveTags` selects which tags to KEEP in the outbound body.
 *   undefined       → strip every tag in ORCHESTRATION_TAG_NAMES (default)
 *   Set(['*'])      → preserve all tags (strip none)
 *   Set(['thinking']) → strip everything except `<thinking>...</thinking>`
 *
 * Each tag produces two patterns — the wrapper form (`<tag>...</tag>`) and
 * the self-closing form (`<tag ... />`) — so callers that emit either shape
 * get the same treatment.
 *
 * dario#78 (Gemini review push-back).
 */
export function buildOrchestrationPatterns(preserveTags?: Set<string>): RegExp[] {
  if (preserveTags?.has('*')) return [];
  const effective = preserveTags
    ? ORCHESTRATION_TAG_NAMES.filter(tag => !preserveTags.has(tag))
    : ORCHESTRATION_TAG_NAMES;
  return effective.flatMap(tag => [
    new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi'),
    new RegExp(`<${tag}\\b[^>]*\\/>`, 'gi'),
  ]);
}

const ORCHESTRATION_PATTERNS_DEFAULT = buildOrchestrationPatterns();

/** Strip orchestration wrapper tags from message content. */
function sanitizeContent(text: string, patterns: RegExp[]): string {
  let result = text;
  // Fast path: every pattern in buildOrchestrationPatterns is anchored on a
  // literal `<`, so a body with no `<` cannot match any of them — skip the
  // ~28 full-string regex passes. sanitizeMessages runs on EVERY request,
  // including byte-faithful CC traffic, and most message blocks (prose user
  // turns, command/tool output) carry no tag; on a realistic mix this drops
  // ~80% of the scrub's CPU while producing byte-identical output (the loop
  // is skipped only when it provably cannot change the string). The trailing
  // whitespace normalization still runs so no-tag blocks are treated exactly
  // as before.
  if (result.indexOf('<') !== -1) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      result = result.replace(pattern, '');
    }
  }
  // Tidy up only where a tag came out: blank lines and indentation in what the user wrote are
  // theirs (two blank lines between Python functions, say). Text of nothing but white space is
  // emptied, for the caller to drop: the API refuses it.
  if (result === text) return text.trim() === '' ? '' : text;
  return result.replace(/\n{3,}/g, '\n\n').trim();
}

/** Request fields a client may set that the Claude Code-shaped request does not carry, or carries with dario's own value. */
const CLIENT_FIELDS_NOT_CARRIED = [
  'stop_sequences', 'temperature', 'top_p', 'top_k', 'mcp_servers', 'context_management', 'thinking',
  'output_config', 'service_tier', 'container', 'fallbacks', 'inference_geo', 'speed',
] as const;

/** The fields of `CLIENT_FIELDS_NOT_CARRIED` in a client's body, copied before dario works on it. A chat body's `stop` is one. */
export function clientFieldsToTrack(client: Record<string, unknown>): Record<string, unknown> {
  const { stop } = client;
  return structuredClone({
    ...(stop === undefined || stop === null ? {} : { stop: Array.isArray(stop) ? stop : [stop] }),
    ...Object.fromEntries(CLIENT_FIELDS_NOT_CARRIED.filter((f) => client[f] !== undefined && client[f] !== null).map((f) => [f, client[f]])),
  });
}

/**
 * Those of the fields in `asked` that `sent` lacks or holds another value for, by the client's own
 * names. An object is sent as asked when each of its keys is, whatever dario added beside them.
 */
export function fieldsNotCarried(asked: Record<string, unknown>, sent: Record<string, unknown>): string[] {
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  return Object.keys(asked).filter((f) => {
    const want = asked[f];
    const got = sent[f === 'stop' ? 'stop_sequences' : f];
    return !(isObject(want) && isObject(got)
      ? Object.keys(want).every((k) => isDeepStrictEqual(want[k], got[k]))
      : isDeepStrictEqual(want, got));
  });
}

/** Names the client's fields that did not go upstream as it set them; see `fieldsNotCarried`. */
export const FIELDS_NOT_SENT_HEADER = 'x-dario-fields-not-sent';

// Memoize the compiled preserve-tag pattern set by Set reference (#642-audit):
// opts.preserveOrchestrationTags is a single Set instance passed on every
// request, so recompile the ~28 patterns once instead of per request. The
// default (no-preserve) path already uses the precompiled constant.
let _orchPreserveKey: Set<string> | undefined;
let _orchPatterns: RegExp[] | undefined;
function orchestrationPatternsFor(preserveTags?: Set<string>): RegExp[] {
  if (preserveTags === undefined) return ORCHESTRATION_PATTERNS_DEFAULT;
  if (preserveTags !== _orchPreserveKey) {
    _orchPreserveKey = preserveTags;
    _orchPatterns = buildOrchestrationPatterns(preserveTags);
  }
  return _orchPatterns!;
}

/**
 * Strip orchestration tags from all messages in a request body.
 *
 * Pass `preserveTags` (a Set of tag names, or `Set(['*'])` for all) to
 * opt any tag out of the scrub. dario#78.
 */
export function sanitizeMessages(body: Record<string, unknown>, preserveTags?: Set<string>): void {
  const messages = body.messages as Array<{ role: string; content: unknown }> | undefined;
  if (!messages) return;
  // A genuine Claude Code client is forwarded with its conversation untouched.
  // The scrub exists to make OTHER harnesses (Aider, Cursor, OpenClaw, ...)
  // look like CC by removing their orchestration wrappers; CC's own
  // `<system-reminder>`, `<task-notification>`, `<env>` blocks ARE the CC
  // wire shape, and stripping them made every request through dario less
  // faithful than the same request sent direct. It was also the origin of a
  // whole class of defects — the empty blocks and emptied turns the scrub
  // leaves behind (dario#54, #744, #1033, #1092, #1117) each needed its own
  // guard, and each guard patched the previous one's hole. The genuine-CC
  // branch of buildCCRequest already declares "messages: untouched — the
  // client is the authority on its own wire shape"; this makes that true from
  // the first byte. The empty-content filters that genuine CC still needs
  // (a real CC retry artifact, dario#1092) live in buildCCRequest and keep
  // running. Detection is the same check the template uses: the billing
  // header in system[0] and a CC opener in system[1].
  if (isGenuineCCClient(body)) return;
  const patterns = orchestrationPatternsFor(preserveTags);
  // Snapshot the tail turn before scrubbing. If the scrub empties it and the
  // drop below would expose an assistant turn, we put the original content
  // back rather than ship a prefill (dario#1033) — see the guard after the
  // filter for the reasoning.
  //
  // MUST be a deep clone when content is an array (dario#1117). `tail` is one
  // of `messages`, and the per-block mutation loop just below rewrites each
  // block's `.text` IN PLACE — so a bare `tail.content` reference here points
  // at the SAME block objects the loop is about to scrub. "Restoring" it
  // later then restores nothing: the array's length survives (the guard's
  // `tailHadContent` check is length-based and stays fooled), but every
  // block's text is already the post-scrub value, and any `cache_control` on
  // that block rides along untouched. The restored tail then carries an empty
  // text block WITH a live `cache_control` — a shape dario's own drop-filter
  // exists to remove, and one Anthropic rejects outright with "cache_control
  // cannot be set for empty text blocks", or (depending on what else sits in
  // that position) a role-ordering 400 instead. Reproduced live against a
  // background-subagent completion turn: dario#1117.
  const tail = messages.length > 0 ? messages[messages.length - 1] : undefined;
  const tailContentBeforeScrub = tail
    ? (Array.isArray(tail.content) ? structuredClone(tail.content) : tail.content)
    : undefined;
  for (const msg of messages) {
    // A chat tool result is a tool's output, not a turn: it goes as it is, like a tool_result block.
    if (msg.role === 'tool') continue;
    if (typeof msg.content === 'string') {
      msg.content = sanitizeContent(msg.content, patterns);
    } else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (typeof block === 'object' && block && 'text' in block && typeof (block as { text: string }).text === 'string') {
          (block as { text: string }).text = sanitizeContent((block as { text: string }).text, patterns);
        }
      }
      // Drop text blocks that became empty after orchestration-tag scrubbing.
      // CC v2.1.112 and some client wrappers split per-reminder system-reminders
      // into separate content blocks; scrubbing leaves each as {type:'text',text:''}
      // which Anthropic rejects with "text content blocks must be non-empty"
      // (dario#54). Keep non-text blocks (tool_result, tool_use, image) intact.
      msg.content = (msg.content as Array<Record<string, unknown>>).filter(b => {
        if (typeof b !== 'object' || b === null) return false;
        if ((b as { type?: string }).type === 'text' && (b as { text?: string }).text === '') return false;
        return true;
      });
    }
  }
  // Drop messages whose content emptied out entirely. A message that was
  // NOTHING but orchestration tags — CC's standalone `<system-reminder>`
  // injections, e.g. the model-switch notice a mid-session `/model sonnet`
  // adds as its own role:"system" turn — leaves the block filter above as
  // `content: []`, and the upstream rejects the whole request with
  // "messages.N: … content must contain at least one block" (dario#744).
  // The message carried nothing for the model, so removing it is the same
  // decision the block filter already made, applied one level up. String
  // content scrubbed to '' is the same case in its other shape.
  const kept = messages.filter((m) => {
    // On the chat shape a turn that only calls tools has empty content, and an empty tool result is one.
    const calls = (m as { tool_calls?: unknown }).tool_calls;
    if (m.role === 'tool' || (Array.isArray(calls) && calls.length > 0)) return true;
    if (Array.isArray(m.content)) return m.content.length > 0;
    if (typeof m.content === 'string') return m.content !== '';
    return true;
  });

  // Invariant: the scrub must never turn a request that ended on a USER turn
  // into one that ends on an ASSISTANT turn. Anthropic reads a trailing
  // assistant turn as a prefill ("continue from this text") and Opus 4.6 under
  // adaptive thinking + the claude-code beta rejects it outright:
  //   400 "This model does not support assistant message prefill.
  //        The conversation must end with a user message."
  //
  // CC emits standalone `<system-reminder>` / `<task_metadata>` user turns —
  // notably right after a Task (sub-agent) result is folded back into the
  // parent transcript. Both tags are in ORCHESTRATION_TAG_NAMES, so that turn
  // scrubs to empty, the filter above drops it, and a valid CC request leaves
  // as a prefill (dario#1033).
  //
  // The fix restores the turn's PRE-SCRUB content instead of dropping it. The
  // orchestration tag survives in this one position only, which is the right
  // trade in both directions: for a CC client the tag is CC's own injection,
  // so keeping it is *more* wire-faithful, not less; for a non-CC client a
  // lone tag as the final turn is the actual prompt, and forwarding it beats
  // a hard 400. Every other position still scrubs exactly as before.
  //
  // This holds even when the tail was ALREADY empty before the scrub
  // (dario#1117, second report). CC's stream-interruption retry appends a
  // user turn with `content: []` as the final message — the shape the
  // genuine-CC rewind in buildCCRequest (dario#1092) exists to recover. The
  // message-level drop above ran first and removed that turn, and an
  // "only restore a tail that had content" condition here let it go, so the
  // template saw a request already ending on the assistant's real reply and
  // upstream answered with the prefill rejection. Restoring an empty tail is
  // never worse than dropping it: on the genuine-CC path #1092 rewinds the
  // pair, and on the general path the upstream names the malformed turn
  // accurately ("content must contain at least one block") — the #1033
  // decision — instead of dario converting it into a misleading prefill 400.
  const tailWasDropped = tail !== undefined && kept[kept.length - 1] !== tail;
  if (
    tail !== undefined &&
    tailWasDropped &&
    tail.role === 'user' &&
    kept.length > 0 &&
    kept[kept.length - 1]!.role === 'assistant'
  ) {
    tail.content = tailContentBeforeScrub;
    kept.push(tail);
  }

  // A last assistant turn is a prefill, on the models that take one, and the API refuses a
  // prefill that ends in white space.
  const last = kept[kept.length - 1];
  if (last?.role === 'assistant') {
    if (typeof last.content === 'string') last.content = last.content.trimEnd();
    else if (Array.isArray(last.content)) {
      const block = last.content[last.content.length - 1] as { type?: string; text?: unknown } | undefined;
      if (block?.type === 'text' && typeof block.text === 'string') block.text = block.text.trimEnd();
    }
  }

  body.messages = kept;
}

/**
 * Scrub non-Claude-Code fields and normalize field ordering.
 * Real Claude Code never sends these fields. Their presence is a fingerprint.
 * JSON field order is also detectable — Claude Code always sends fields in a
 * specific order. We rebuild the object to match.
 */

// OpenAI model names → Anthropic (fallback if client sends GPT names)
const OPENAI_MODEL_MAP: Record<string, string> = {
  'gpt-5.4': 'claude-opus-4-8',
  'gpt-5.4-mini': 'claude-sonnet-4-6',
  'gpt-5.4-nano': 'claude-haiku-4-5',
  'gpt-5.3': 'claude-opus-4-6',
  'gpt-4': 'claude-opus-4-6',
  'gpt-3.5-turbo': 'claude-haiku-4-5',
};

/** Translate OpenAI chat completion request → Anthropic Messages request. */
export function openaiToAnthropic(body: Record<string, unknown>, modelOverride: string | null, warnings: string[] = []): Record<string, unknown> {
  if (!Array.isArray(body.messages)) return body;
  const { system, messages } = chatMessagesToAnthropic(body.messages, warnings);
  const model = modelOverride || OPENAI_MODEL_MAP[String(body.model || '')] || String(body.model || 'claude-opus-4-6');
  const result: Record<string, unknown> = {
    model,
    messages,
    max_tokens: body.max_tokens ?? body.max_completion_tokens ?? 8192,
  };
  if (system) result.system = system;
  Object.assign(result, chatToolsToAnthropic(body, warnings));
  const format = toOutputFormat(body.response_format);
  if (format) result.output_config = { format };
  if (body.stream) result.stream = true;
  if (body.temperature != null) result.temperature = body.temperature;
  if (body.top_p != null) result.top_p = body.top_p;
  if (body.stop) result.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  return result;
}

/**
 * Translate Anthropic SSE → OpenAI SSE. Returns a stateful per-CALL closure so
 * concurrent /v1/chat/completions streams don't share tool-call index/id state
 * (#642-audit: the previous module-global counters cross-contaminated
 * interleaved streams and emitted malformed tool_calls deltas). One translator
 * per request, mirroring createStreamingReverseMapper.
 */
export function createOpenAIStreamTranslator(options: { includeUsage?: boolean } = {}): (line: string) => string | null {
  // The client's own calls, by the index of their content block: a server tool's
  // block streams its input the same way, and is not one the client can run.
  const calls = new Map<unknown, { index: number; args: boolean; input: unknown }>();
  let nextCall = 0;
  let finish = 'stop';
  const usage: Record<string, unknown> = {};
  const chunk = (choices: unknown[], counted: unknown = null): string => `data: ${JSON.stringify({
    id: 'chatcmpl-dario', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'claude', choices,
    // A stream asked to report usage has the field on every chunk, null until the last.
    ...(options.includeUsage ? { usage: counted } : {}),
  })}\n\n`;
  const delta = (d: Record<string, unknown>): string => chunk([{ index: 0, delta: d, finish_reason: null }]);
  const args = (index: number, text: string): string => delta({ tool_calls: [{ index, function: { arguments: text } }] });
  return function translateStreamChunk(line: string): string | null {
    if (!line.startsWith('data: ')) return null;
    const json = line.slice(6).trim();
    if (json === '[DONE]') return 'data: [DONE]\n\n';
    try {
      const e = JSON.parse(json) as Record<string, unknown>;

      if (e.type === 'message_start') Object.assign(usage, (e.message as { usage?: object } | undefined)?.usage);

      if (e.type === 'content_block_start') {
        const block = e.content_block as { type: string; id?: string; name?: string; input?: unknown } | undefined;
        if (block?.type === 'tool_use' && block.name) {
          const call = { index: nextCall++, args: false, input: block.input };
          calls.set(e.index, call);
          return delta({ tool_calls: [{ index: call.index, id: block.id ?? `call_${call.index}`, type: 'function', function: { name: block.name, arguments: '' } }] });
        }
      }

      if (e.type === 'content_block_delta') {
        const d = e.delta as { type: string; text?: string; partial_json?: string } | undefined;
        if (d?.type === 'text_delta' && d.text) return delta({ content: d.text });
        const call = calls.get(e.index);
        if (d?.type === 'input_json_delta' && d.partial_json && call) {
          call.args = true;
          return args(call.index, d.partial_json);
        }
      }

      if (e.type === 'content_block_stop') {
        // A call with no argument streams none: its arguments are still JSON.
        const call = calls.get(e.index);
        if (call && !call.args) {
          call.args = true;
          return args(call.index, JSON.stringify(call.input ?? {}));
        }
        return null;
      }

      if (e.type === 'message_delta') {
        const stop = (e.delta as { stop_reason?: string | null } | undefined)?.stop_reason;
        if (typeof stop === 'string') finish = chatFinishReason(stop);
        Object.assign(usage, e.usage);
        return null;
      }

      if (e.type === 'message_stop') {
        return `${chunk([{ index: 0, delta: {}, finish_reason: finish }])}${options.includeUsage ? chunk([], chatUsage(usage)) : ''}data: [DONE]\n\n`;
      }
    } catch {}
    return null;
  };
}

// Baked /v1/models payload — what the proxy advertises before (or without)
// a successful upstream catalog fetch. The live route serves the
// autodetected catalog (model-catalog.ts); `[1m]` variants are GENERATED by
// the one shared long-context rule, never hand-listed per model.
export const OPENAI_MODELS_LIST = buildOpenAIModelsList(withLongContextVariants(BAKED_BASE_MODELS));

/**
 * Whether dario must have a Claude login to start. False (an empty pool is
 * expected, not a fatal "run dario login") for the modes that serve requests
 * without the Claude OAuth pool: admin-bootstrap, upstream-api-key,
 * --no-claude-auth, and a stored Codex/ChatGPT-subscription account.
 *
 * The codex case (dario#1137) is the one a user hits without asking for it: a
 * ChatGPT-only user has stored an account and has real capacity to serve
 * requests, so demanding a Claude login — or a `--no-claude-auth` flag they
 * have no reason to know about — is dario refusing to start over a credential
 * it will never use. Pure so the startup gate is unit-testable.
 */
export function requiresClaudeLogin(
  poolSize: number,
  adminEnabled: boolean,
  hasUpstreamApiKey: boolean,
  noClaudeAuth: boolean,
  hasCodexAccount = false,
): boolean {
  return poolSize === 0 && !adminEnabled && !hasUpstreamApiKey && !noClaudeAuth && !hasCodexAccount;
}

/** The address a client uses for a proxy bound to `host`. */
function clientUrl(host: string, port: number): string {
  return `http://${isLoopbackHost(host) ? 'localhost' : isIPv6(host) ? `[${host}]` : host}:${port}`;
}

/** What a client has to be set to, as printed at startup. `keyed`: a DARIO_API_KEY is set, which is named and never shown. */
export function clientSettings(host: string, port: number, keyed: boolean): string[] {
  const key = keyed ? '<your DARIO_API_KEY>' : 'dario';
  return [`ANTHROPIC_BASE_URL=${clientUrl(host, port)}`, `ANTHROPIC_API_KEY=${key}`, `OPENAI_BASE_URL=${clientUrl(host, port)}/v1`, `OPENAI_API_KEY=${key}`];
}

interface ProxyOptions {
  port?: number;
  host?: string;  // Bind address (default: 127.0.0.1)
  verbose?: boolean;
  verboseBodies?: boolean; // Dump redacted request bodies on every request (dario#40 -vv / DARIO_LOG_BODIES=1)
  cacheTrace?: boolean;  // One line per Codex request on what it shared with the previous one on its cache key (--cache-trace / DARIO_CACHE_TRACE=1)
  model?: string;  // Override model in all requests
  fastModel?: string;  // Route Haiku-tier (CC sub-agent) requests here instead of `model` — keeps forced-model sub-agents cheap. No effect unless set.
  noClaudeAuth?: boolean;  // Don't load or refresh the Claude OAuth pool — for OpenAI-only proxies. Stops dario rotating a shared refresh token out from under an interactive Claude Code on the same machine. Claude-bound requests then get a clean unauthenticated error.
  transcriptToken?: string;  // The only credential GET /analytics/transcripts accepts. Falls back to DARIO_TRANSCRIPT_TOKEN. Unset, the route is off.
  analyticsToken?: string;  // Read-only credential for /analytics*, /metrics (dario#1341): a scraper or a browser gets the numbers, never a request slot. Falls back to DARIO_ANALYTICS_TOKEN.
  /**
   * Override the fetch used for UPSTREAM calls (api.anthropic.com). Test seam:
   * it makes the request path hermetic, which the 400-recovery chain needs —
   * that logic only shows itself across a SEQUENCE of upstream responses, so
   * asserting on it means scripting those responses.
   *
   * Deliberately an option and NOT an env var: an env var that silently
   * redirects upstream traffic is a footgun on a proxy holding someone's
   * subscription credentials. Mirrors CatalogDeps.fetchImpl in
   * model-catalog.ts. Defaults to global fetch; the loopback self-health
   * check is intentionally NOT routed through it (it isn't upstream).
   */
  fetchImpl?: typeof fetch;
  passthrough?: boolean;  // Thin proxy — OAuth swap only, no injection
  preserveTools?: boolean;  // Keep client tool schemas (for agents with custom tools)
  hybridTools?: boolean;    // Remap to CC tools but inject request-context fields on return (#33)
  /**
   * Merge mode: send CC's canonical tools first, append client tools after
   * (deduped by name). Mutually exclusive with preserveTools and hybridTools
   * — proxy startup enforces the mutex. Experimental: Anthropic's billing
   * classifier may treat the appended tail as a divergence from CC's wire
   * shape and flip routing. Verify locally with `--verbose` and watch the
   * billing-bucket line on the first 1-2 requests before relying on it.
   */
  mergeTools?: boolean;
  noAutoDetect?: boolean;   // Disable text-tool-client auto-detection (dario#40, ringge — keep CC fingerprint)
  strictTls?: boolean;      // Refuse to start unless under Bun ≥ JA3-verified floor (v3.23, direction #3; #813)
  pacingMinMs?: number;     // Minimum ms between requests (v3.24, direction #6 — default 500)
  pacingJitterMs?: number;  // Max uniform-random jitter added on top of pacingMinMs (v3.24 — default 0)
  drainOnClose?: boolean;   // Keep draining upstream after client disconnects (v3.25, direction #5 — default off)
  /**
   * Finish a streamed answer that dies mid-way from the other subscription
   * (v6.1, src/midstream.ts). On by default: it only ever acts where the
   * alternative is a truncated stream, and the resume runs through dario's
   * own front door at whatever `--pool-fallback` names for the other
   * provider. `--no-midstream-continue` / `DARIO_MIDSTREAM_CONTINUE=0` turns
   * it off; with no fallback chain it is inert and says so on the first miss.
   */
  midstreamContinue?: boolean;
  /**
   * Keep the lifetime ledger (v6.6, src/ledger.ts): per-day, per-model token
   * totals on disk, priced at read time, so /analytics and `dario usage` can
   * say what the traffic would have cost on the metered API since the first
   * request — across restarts. On by default; `--no-ledger` /
   * `DARIO_LEDGER=0` turns it off, `DARIO_LEDGER_PATH` moves the file.
   */
  ledger?: boolean;
  /**
   * Named keys (v6.8, src/keys.ts, dario#1318): per-developer credentials
   * in `~/.dario/keys.json`, hashes only, re-read when the file moves. A
   * request that authenticates with one is attributed to it in /analytics,
   * the ledger and the log, may prefer a seat, and may be held to a model
   * allowlist. On by default; `--no-keys` / `DARIO_KEYS=0` ignores the file,
   * `--keys-path` / `DARIO_KEYS_PATH` moves it.
   */
  keys?: boolean;
  keysPath?: string;
  /**
   * Unix sockets bound to named keys (`--key-socket=<path>=<key>`). Every
   * request on one is that key's, whatever its headers say, so a caller
   * reaches dario with no secret at all and the socket's directory and mode
   * decide who may (keys.ts, KeySocket). Needs named keys on. POSIX only.
   */
  keySockets?: KeySocket[];
  sessionIdleRotateMs?: number;    // Idle ms before session-id rotates (v3.28, direction #1 — default 15min)
  sessionRotateJitterMs?: number;  // Uniform jitter on idle threshold (v3.28 — default 0)
  sessionMaxAgeMs?: number;        // Hard cap on session-id lifetime (v3.28 — default off)
  sessionPerClient?: boolean;      // Key sessions by x-session-id/x-client-session-id header (v3.28 — default off)
  /**
   * Opt specific orchestration tags out of the scrub. Undefined = strip all
   * (default, v3.30 and earlier behaviour). Set(['*']) = preserve all.
   * Set(['thinking','env']) = strip everything except those two. dario#78.
   */
  preserveOrchestrationTags?: Set<string>;
  /**
   * Skip the background live-fingerprint refresh entirely. Use the bundled
   * snapshot even when a live capture would have been possible. For
   * air-gapped / reproducible-build / CI-harness operators who want no
   * subprocess capture of the installed CC binary. dario#77.
   */
  noLiveCapture?: boolean;
  /**
   * Fail-closed mode for the template. If the loaded template is the
   * bundled snapshot (live capture has never been run or failed), or if
   * it's a live cache that drifts from the installed CC, refuse to start
   * rather than silently serve the stale shape. Same philosophy as
   * --strict-tls. dario#77.
   */
  strictTemplate?: boolean;
  /**
   * Pool routing strategy. `headroom` (default) spreads new conversations
   * to the seat with the most headroom; `fill-first` concentrates them on
   * the alphabetically-first eligible seat until it drains to the 2%
   * floor, then spills to the next — primary/backup semantics where a
   * `z-backup` seat stays untouched until `a-main` is actually drained.
   * Sticky bindings behave identically in both modes. Sourced from
   * `--pool-strategy` / `DARIO_POOL_STRATEGY` / config `pool.strategy`.
   */
  poolStrategy?: string;
  /**
   * Headroom at/below which a seat counts as drained (dario#1333): a sticky
   * session rebinds off it and new conversations skip it. Ratio (`0.05`) or
   * percent (`5%`). The implicit 2% default is a routing preference; setting
   * this option explicitly makes the floor a hard stop, unless `poolHeadroomFloorMode` is `soft`.
   * Sourced from `--pool-headroom-floor` /
   * `DARIO_POOL_HEADROOM_FLOOR` / config `pool.headroomFloor`.
   */
  poolHeadroomFloor?: string | number;
  /** Overrides the shared floor for the five-hour window. */
  poolHeadroomFloor5h?: string | number;
  /** Overrides the shared floor for the weekly window and its per-model buckets. */
  poolHeadroomFloor7d?: string | number;
  /**
   * Whether seats stop at the floor, Claude and ChatGPT seats alike (dario#2121). `hard`: a seat at
   * or under its floor is held, the implicit 2% included; a ChatGPT seat is held as if it were
   * cooling, a conversation bound to it included, until a fresh reading shows it above the floor
   * or the windows holding it reset (dario#2100). `soft`: a seat at or under its floor is still
   * used when no seat is above it, and on Claude seats the seats above it come first. Unset: an
   * explicitly set Claude floor is hard, the rest soft. Sourced from `--pool-headroom-floor-mode` /
   * `DARIO_POOL_HEADROOM_FLOOR_MODE` / config `pool.headroomFloorMode`.
   */
  poolHeadroomFloorMode?: PoolHeadroomFloorMode;
  /**
   * Share rate-limit readings and sticky bindings with other instances
   * through the refresh-lock service (pool-sync.ts). Needs
   * `DARIO_REFRESH_LOCK_URL` / `DARIO_REFRESH_LOCK_TOKEN`. Off by default.
   */
  poolSharedState?: boolean;
  /** How often to pull peers' readings, ms. Default 2000. */
  poolSharedStateIntervalMs?: number;
  /**
   * Keep this instance's Claude accounts in a registry on the refresh-lock
   * service and merge with it at startup and every 15s (account-sync.ts), so
   * a replica that boots with no account files gets its peers' accounts and
   * an add or removal on one replica reaches the others. Needs
   * `DARIO_REFRESH_LOCK_URL` / `DARIO_REFRESH_LOCK_TOKEN`. Off by default.
   */
  poolSharedAccounts?: boolean;
  /**
   * How long a SIGTERM waits for in-flight requests to finish before the
   * process exits. Default 90s. The listener closes at once, so nothing new
   * is accepted while the wait runs. dario#1370.
   */
  shutdownGraceMs?: number;
  /**
   * Largest request body in MiB. Past it the proxy answers 413 and names the
   * limit. The body is buffered in memory, so a larger limit means a larger
   * buffer per request. Default 10. `--max-body-mb` / `DARIO_MAX_BODY_MB`.
   */
  maxBodyMb?: number;
  /** Max concurrent in-flight requests. Default 10. dario#80. */
  maxConcurrent?: number;
  /** Max requests buffered waiting for a concurrency slot. Default 128. dario#80. */
  maxQueued?: number;
  /** Max ms a queued request waits before it times out with 504. Default 60000. dario#80. */
  queueTimeoutMs?: number;
  /**
   * Max in-flight requests per consumer (`x-dario-consumer` header). A
   * consumer at its cap waits while others keep flowing. 0 / unset = off.
   */
  maxConcurrentPerConsumer?: number;
  /**
   * Max ms before the upstream fetch is aborted. Default 300000 (5 min,
   * matching the Anthropic SDK). It caps the wait until the response
   * streams; once a 2xx body is being read it is the longest allowed gap
   * between two chunks, so a live stream is never cut. `--upstream-timeout`
   * / `DARIO_UPSTREAM_TIMEOUT_MS`. Injectable so tests can exercise the
   * timeout → slot-release path without waiting 5 minutes (dario#905).
   */
  upstreamTimeoutMs?: number;
  /**
   * Override the outbound `output_config.effort` value on non-haiku
   * requests. Default (undefined) pins `'high'`, matching CC 2.1.116's
   * wire value. `'client'` passes through whatever the client sent (or
   * falls back to `'high'` if the client didn't include an output_config).
   * dario#87.
   */
  effort?: EffortValue;
  /**
   * Override the outbound `max_tokens` value. Default (undefined) pins
   * `32000` — CC 2.1.116's wire default, below Anthropic's per-model
   * limits. A number pins a specific value. `'client'` passes through
   * whatever the client requested (up to Anthropic's per-model ceiling
   * on the server side). Hermes (and other agents) request up to 128k
   * for Opus and 64k for Sonnet; the default 32k pin silently truncates
   * their output capacity. dario#88 (Hermes compat).
   */
  maxTokens?: number | 'client';
  /**
   * Pool-exhausted fallback (strictly opt-in; off when unset/empty). May name
   * a CHAIN — `gpt-5.6-sol,claude-sonnet-5` — read left to right, each
   * provider taking the first entry it can actually serve.
   *
   * When a provider can't serve — the pool finds every seat drained or
   * cooling, a mid-flight 429 has no peer left, or a subscription answers
   * 429/5xx — the request is served as the nominated model by whoever can,
   * instead of surfacing the error. A Codex/ChatGPT subscription is preferred
   * and works on BOTH wire shapes; an openai-compat backend serves a fallback
   * on the OpenAI path only. A chain makes failover symmetric in
   * both directions. Responses carry `x-dario-pool-fallback`.
   *
   * Inert with no Codex account and no backend — `dario doctor` says so.
   * Sourced from `--pool-fallback` / `DARIO_POOL_FALLBACK` / config
   * `poolFallback.model`.
   */
  poolFallbackModel?: string;
  /**
   * Family fallback (opt-in): source family → target Claude model, as
   * `fable=claude-opus-5-5,...` or an object. When every pool seat is parked
   * for a request's family and some seat can serve the target's, the request
   * is served as the target on the Claude pool, before the pool fallback is
   * considered. Responses carry `x-dario-family-fallback: <requested model>`.
   * Skipped in upstream API-key mode, under --model / --fast-model and for a
   * seat-pinned request. Sourced from `--family-fallback` /
   * `DARIO_FAMILY_FALLBACK` / config `familyFallback`. See family-fallback.ts.
   */
  familyFallback?: string | Record<string, string>;
  /**
   * User-defined model aliases, client-visible name (lowercase) → target.
   * Resolved per request BEFORE provider-prefix parsing (a target may
   * carry a prefix and retarget the backend) and advertised on
   * /v1/models. One step, never recursive. See parseModelAliasSpecs.
   * Sourced from config `modelAliases` < `DARIO_MODEL_ALIASES` <
   * repeatable `--model-alias=name=target`, merged per-key by the CLI.
   */
  modelAliases?: Record<string, string>;
  /**
   * Append-only request log file. One JSON line per completed request,
   * with secrets scrubbed via redactSecrets. Useful for backgrounded
   * proxies where stdout is unobserved — `verbose` only helps when you
   * can watch the foreground. Off by default; opt in with `--log-file`
   * or `DARIO_LOG_FILE`. Write errors are swallowed (never crash the
   * request path on a log mishap). dario#XYZ.
   */
  logFile?: string;
  /**
   * Beta flags to ALWAYS forward upstream regardless of CC's captured
   * set or the client's anthropic-beta header. Operator declaration
   * that "I know I want these survived through dario's substitution."
   * Bypasses `filterBillableBetas`; still respects the per-account
   * rejected-beta cache (so a flag the upstream 400's gets dropped on
   * the retry rather than re-sent forever). dario passthrough-betas.
   *
   * Sourced from `--passthrough-betas=name1,name2` or
   * DARIO_PASSTHROUGH_BETAS. Empty / undefined leaves current behavior
   * unchanged. Surfaced at startup so operators can see exactly which
   * flags are pinned-on; surfaced again per request when one of the
   * pinned flags has been rejected and is therefore being dropped.
   */
  passthroughBetas?: string[];
  /**
   * CC body fields to NOT inject into outbound requests. Allowed values:
   * `thinking`, `context_management`, `output_config`, `stop_sequences` (the
   * client's own) and `prompt_cache` (dario's cache breakpoints on the conversation). Sourced from
   * `--skip-fields=name1,name2` or `DARIO_SKIP_FIELDS`. Used when an
   * upstream model 400s on a CC-shaped body field with "Extra inputs are
   * not permitted" (observed 2026-05-18 with a non-CC SDK client routed
   * through dario to claude-sonnet-4-6 — `context_management` rejected
   * despite the beta header). Skipping a field leaves all other CC
   * fingerprinting intact (headers, beta flags, metadata, OAuth identity),
   * so Max billing pool routing is unchanged.
   */
  skipFields?: string[];
  /**
   * When set, an inbound client body's `thinking` field (e.g.
   * `{type:"enabled", budget_tokens:N}` or `{type:"adaptive"}`) is passed
   * through to the upstream INSTEAD of dario's default CC-style
   * `{type:"adaptive"}`. SDK clients hitting dario can therefore explicitly
   * enable extended thinking with their own budget, rather than being
   * locked to CC's default adaptive shape.
   *
   * Side effect: when honored, dario also suppresses its
   * `context_management.clear_thinking_*` edit — that edit is tuned for
   * `type:"adaptive"` and pairing it with `type:"enabled"` 400s upstream.
   * The client takes responsibility for the request shape as a whole.
   *
   * No effect on Haiku (which skips thinking by construction) or when the
   * client doesn't supply a `thinking` field. CC clients are unaffected.
   *
   * Env: DARIO_HONOR_CLIENT_THINKING=1.
   */
  honorClientThinking?: boolean;
  /**
   * Claude Code clients only (dario#2039): the model endpoints refuse, with
   * 403 and nothing sent upstream, a request that carries no Claude Code
   * billing line. Against a tool that inherited ANTHROPIC_BASE_URL by
   * accident, not access control (claude-code-only.ts). count_tokens and
   * Claude Code's quota probe pass when bound for Anthropic as written, with
   * no fallback, and so does a seat-pinned request. A named key can carry the
   * same guard on its own.
   *
   * Env: DARIO_CLAUDE_CODE_ONLY=1.
   */
  claudeCodeOnly?: boolean;
  /**
   * System-prompt mode for the Claude backend. Empirically validated as
   * unfingerprinted by the billing classifier in docs/research/system-prompt-classifier-study.md.
   *
   *   - undefined / 'verbatim' — CC's prompt unchanged (default).
   *   - 'partial' — strip behavioral constraints (Tone-and-style, Text-output,
   *     scope/verbosity/comment bullets in Doing-tasks). Recovers ~1.2-2.8x
   *     output capability on open-ended work; leaves IMPORTANT: refusal
   *     reminders and tool descriptions intact.
   *   - 'aggressive' — partial + remove prompt-level RLHF restatements and
   *     the Executing-actions-with-care section. Adds <3% over partial; RLHF
   *     refusals on harmful content are unaffected (alignment is in the weights).
   *   - any other string — used as the literal system prompt text. The CLI
   *     resolves --system-prompt=<file path> to the file's contents up front
   *     so the runtime path stays filesystem-pure.
   *
   * Sourced from `--system-prompt=<value>` or DARIO_SYSTEM_PROMPT.
   */
  systemPrompt?: string;
  /**
   * Upstream auth override: forward to api.anthropic.com using `x-api-key:
   * <this>` (the per-token API pool) instead of the Pro/Max OAuth bearer.
   * When set, OAuth/getAccessToken and the account pool are bypassed entirely
   * — dario becomes a thin per-token Anthropic proxy. Default (unset) keeps
   * the subscription-OAuth behavior. Used by the self-hosted compat workflow so
   * it can route the suite THROUGH dario on the per-token pool — required
   * because compat runs dario in --passthrough (non-CC-shaped) and the Max OAuth
   * pool rejects non-CC traffic outright ("429 Rate limited (rejected)"), not a
   * rate cap. Sourced from ANTHROPIC_UPSTREAM_API_KEY (env-only — never
   * a CLI flag, so the key never lands in `ps`/argv).
   */
  upstreamApiKey?: string;
  /**
   * The key behind a `credits:<model>` entry of `--pool-fallback`
   * (credits-rung.ts): a Console API key of the organization a Max plan is
   * linked to, spending the monthly API credits that plan includes. Used
   * only when every seat is drained or cooling and no subscription rung can
   * serve; the pool stays the first choice. Sourced from
   * DARIO_CREDITS_API_KEY (env-only, like `upstreamApiKey`, so it never lands
   * in argv). A chain entry without the key is inert and said so at startup.
   */
  creditsApiKey?: string;
  /**
   * Overage-guard — halt the proxy on the first response that bills to
   * anything other than the subscription pool (`overage`, `api`, or a new
   * credit/SDK bucket — the 2026-06-15 split). Subscribers should never see
   * a single non-subscription hit during normal operation; one means
   * something is wrong (wire-shape drift, classifier change, account
   * misconfig) and continuing to forward bleeds against per-token billing.
   * Auto-disabled in upstream-API-key passthrough mode (see proxy setup).
   *
   * Default: enabled, halt behavior, 30-min cooldown, OS-notify on.
   * See dario#288.
   */
  overageGuardEnabled?: boolean;
  overageGuardBehavior?: 'halt' | 'warn';
  overageGuardCooldownMs?: number;
  overageGuardNotifyOs?: boolean;
}

/**
 * One JSON-ND record per completed request. Field set kept narrow to
 * stay grep-friendly and avoid leaking content. No request bodies, no
 * tool args, no headers — those still go through `--verbose-bodies` /
 * DARIO_LOG_BODIES (which has its own opt-in and is foreground-only).
 */
export interface ProxyLogEntry {
  ts: string;
  req: number;
  method: string;
  path: string;
  model?: string;
  status?: number;
  latency_ms?: number;
  /** The latency split (src/timing.ts): where `latency_ms` and the time around it went. */
  queue_ms?: number;
  pacing_ms?: number;
  upstream_ttfb_ms?: number;
  upstream_ms?: number;
  total_ms?: number;
  overhead_ms?: number;
  in_tokens?: number;
  out_tokens?: number;
  cache_read?: number;
  cache_create?: number;
  /** Of cache_create, the tokens written to the one-hour cache. Present when there were any. */
  cache_create_1h?: number;
  /** An API-key backend's request: what it cost, null when that backend has no known price. */
  cost_usd?: number | null;
  /** An API-key backend gave no usage, and the token counts are estimates. */
  tokens_estimated?: boolean;
  claim?: string;
  bucket?: string;
  account?: string;
  consumer?: string;      // who the request was for: x-dario-consumer, or the hashed user id
  key?: string;           // named key an admin.key_* event targets (dario#1318); the name, never the secret
  client?: string;        // detected client family ('arnie', 'cline', 'unknown-non-cc', ...)
  preserve_tools?: boolean;
  stream?: boolean;
  /** Thinking blocks the upstream said it left out of this request, and why (see thinking-binding.ts). Present when there were any. */
  thinking_dropped?: number;
  thinking_dropped_reasons?: Record<string, number>;
  /** Mid-stream continuation outcome, when this request's guard acted (see analytics RequestContinuation). */
  continued?: 'continued' | 'continued-unfinished' | 'resume-failed' | 'no-target';
  continued_by?: string;
  /** Characters the client already had when the stream died. */
  continued_after?: number;
  /** On a resume leg: how deep it sits (1 = resume of a client request, 2 = resume of a resume). */
  continuation_depth?: number;
  /** On a resume leg: the request number whose stream it resumes (the guard's number). */
  continuation_of?: number;
  reject?: string;        // reason if rejected before upstream (auth, queue-full, key-model, key-budget-usd|tokens, desktop-gateway, ...)
  error?: string;         // sanitized error message if request failed
  event?: string;         // non-request event, e.g. 'admin.login_complete' (#599 audit)
  /** The cache trace of a Codex request (src/cache-trace.ts): the key it went out under and what it shared with the previous request on that key. */
  cache_key?: string;
  cache_items?: number;
  cache_since_ms?: number | null;
  cache_prev_items?: number | null;
  cache_extends?: boolean | null;
  cache_diverged_at?: number | null;
  cache_seat_changed?: boolean | null;
  cache_prefix_changed?: boolean | null;
}

/** The log fields of a cache trace; nothing when the request carried none. */
export function cacheLogFields(c: CodexCacheTrace | undefined): Partial<ProxyLogEntry> {
  if (!c) return {};
  return {
    cache_key: c.key, cache_items: c.items, cache_since_ms: c.sinceMs, cache_prev_items: c.prevItems,
    cache_extends: c.extends, cache_diverged_at: c.divergedAt, cache_seat_changed: c.seatChanged, cache_prefix_changed: c.prefixChanged,
  };
}

/**
 * Append a JSON-ND line to the proxy log file. No-op when stream is
 * null (logFile not configured). Errors are swallowed — log writes
 * must never break the request path.
 */
/**
 * The `data:` line of one SSE frame, without allocating a per-line array
 * (the frame is `event: x\ndata: {...}\n\n`; the data line is the one that
 * starts with the field name, at the start of the frame or after a newline).
 * Null when the frame has no data line (a comment, a bare event).
 */
export function sseDataLine(frame: string): string | null {
  let at = frame.startsWith('data: ') ? 0 : frame.indexOf('\ndata: ');
  if (at < 0) return null;
  if (at > 0) at += 1;
  const end = frame.indexOf('\n', at);
  return end < 0 ? frame.slice(at) : frame.slice(at, end);
}

/**
 * Whether the analytics tap needs to parse this frame at all: only the
 * message_start usage, the message_delta usage and thinking deltas feed a
 * number it keeps. A text or tool-input delta — most of any stream — is
 * skipped before JSON.parse. Substring tests on the data line; a frame that
 * happens to contain these words inside a text delta merely costs a parse.
 */
export function analyticsFrameOfInterest(dataLine: string): boolean {
  return dataLine.includes('"message_start"') || dataLine.includes('"message_delta"') || dataLine.includes('thinking_delta');
}

const CONTENT_DELTA = /"type"\s*:\s*"content_block_delta"/;
const DELTA_VALUE = /"(?:text|partial_json)"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/;

/**
 * How long the text or tool input of a content delta is; 0 for any other
 * frame. Read without parsing the frame (this runs on every one of a stream),
 * whatever its spacing and the order of its fields. A quote inside the value is
 * escaped, so nothing in it can pass for a field.
 */
export function deltaLength(dataLine: string): number {
  if (!CONTENT_DELTA.test(dataLine)) return 0;
  const value = DELTA_VALUE.exec(dataLine)?.[1] ?? '';
  if (!value.includes('\\')) return value.length;
  try { return (JSON.parse(`"${value}"`) as string).length; } catch { return value.length; }
}

export function writeLogLine(stream: WriteStream | null, entry: ProxyLogEntry): void {
  if (!stream) return;
  try {
    stream.write(redactSecrets(JSON.stringify(entry)) + '\n');
  } catch {
    // ignore — log mishaps must never affect requests
  }
}

/**
 * A name the client chose, as a log line can carry it: printable ASCII only
 * and at most 120 characters (a longer one is cut to 117 and three dots), so a
 * line break or a terminal control sequence in a model name cannot forge a
 * line or drive the operator's terminal.
 */
export function modelForLog(name: string): string {
  const shown = (name.length > 120 ? `${name.slice(0, 117)}...` : name);
  return shown.replace(/[^\x20-\x7e]/g, '?');
}

export function sanitizeError(err: unknown): string {
  // Pattern set lives in src/redact.ts so OAuth call sites can run the
  // same redaction directly on response-body strings without importing
  // proxy (which imports oauth — would circle).
  return redactSecrets(err instanceof Error ? err.message : String(err));
}

/**
 * API-key auth via DARIO_API_KEY (x-api-key or Authorization: Bearer).
 * If unset, requests are allowed (loopback-only default). Exported for tests.
 */
/**
 * The read-only analytics surfaces — the only paths the analytics token
 * (`--analytics-token` / `DARIO_ANALYTICS_TOKEN`) is accepted on. Exact
 * matches on purpose: a prefix test would let a future `/analytics/reset`
 * inherit read-only auth by accident.
 */
export const ANALYTICS_READ_PATHS: readonly string[] = [
  '/analytics', '/analytics/ledger', '/analytics/requests', '/analytics/stream', '/analytics/view', '/analytics/donuts.svg', '/metrics',
];
export function isAnalyticsReadPath(urlPath: string): boolean {
  return ANALYTICS_READ_PATHS.includes(urlPath);
}

export function authenticateRequest(
  headers: IncomingMessage['headers'],
  apiKeyBuf: Buffer | null,
): boolean {
  if (!apiKeyBuf) return true;
  const provided = (headers['x-api-key'] as string)
    || (headers.authorization as string)?.replace(/^Bearer\s+/i, '');
  if (provided) {
    const providedBuf = Buffer.from(provided);
    if (providedBuf.length === apiKeyBuf.length && timingSafeEqual(providedBuf, apiKeyBuf)) return true;
  }
  return false;
}

/**
 * Describe WHY authenticateRequest rejected, for operator-facing logs only.
 * Header names only — never the value, since a mistyped key could be the
 * user's real credential for some other provider. Pure over inputs (dario#97).
 */
export function describeAuthReject(
  headers: IncomingMessage['headers'],
): string {
  const seenKeyHeader = headers['x-api-key'] !== undefined;
  const seenAuthHeader = headers['authorization'] !== undefined;
  if (!seenKeyHeader && !seenAuthHeader) return 'no x-api-key or Authorization header';
  if (seenKeyHeader && !seenAuthHeader) return 'x-api-key present but value mismatch';
  if (!seenKeyHeader && seenAuthHeader) return 'Authorization present but value mismatch';
  return 'both headers present but neither value matches';
}

/**
 * Where a rejected request came from, for the same operator-facing line: the
 * peer address, the user-agent (cut, so a long one cannot flood the log) and
 * the Access-authenticated user when a Cloudflare Access gate stamped one.
 * Never a key value. Pure over inputs.
 */
export function describeAuthRejectSource(
  headers: IncomingMessage['headers'],
  remoteAddress: string | undefined,
): string {
  const ua = headers['user-agent'];
  const uaText = typeof ua === 'string' && ua.length > 0 ? JSON.stringify(ua.slice(0, 80)) : 'none';
  const user = headers['cf-access-authenticated-user-email'];
  const parts = [`from ${remoteAddress || 'unknown address'}`, `user-agent ${uaText}`];
  if (typeof user === 'string' && user.length > 0) parts.push(`access user ${user}`);
  return parts.join(', ');
}

/**
 * Enrich Anthropic's unhelpful 429 "Error" body with rate limit details from headers.
 */
function enrich429(body: string, headers: Headers): string {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const err = parsed.error as Record<string, unknown> | undefined;
    if (err && (err.message === 'Error' || !err.message)) {
      const claim = headers.get('anthropic-ratelimit-unified-representative-claim') || 'unknown';
      const status = headers.get('anthropic-ratelimit-unified-status') || 'rejected';
      const util5h = headers.get('anthropic-ratelimit-unified-5h-utilization');
      const util7d = headers.get('anthropic-ratelimit-unified-7d-utilization');
      const reset = headers.get('anthropic-ratelimit-unified-reset');
      const parts = [`Rate limited (${status}). Limiting window: ${claim}`];
      if (util5h) parts.push(`5h utilization: ${Math.round(parseFloat(util5h) * 100)}%`);
      if (util7d) parts.push(`7d utilization: ${Math.round(parseFloat(util7d) * 100)}%`);
      if (reset) {
        const resetDate = new Date(parseInt(reset) * 1000);
        const mins = Math.max(0, Math.round((resetDate.getTime() - Date.now()) / 60000));
        parts.push(`resets in ${mins}m`);
      }
      err.message = parts.join('. ');
    }
    return JSON.stringify(parsed);
  } catch {
    return body;
  }
}


/**
 * Build the upstream auth header for the request to api.anthropic.com.
 * `upstreamApiKey` set → per-token API pool (`x-api-key`); otherwise the
 * Pro/Max OAuth bearer. Pure + exported for unit testing.
 */
export function upstreamAuthHeaders(upstreamApiKey: string, accessToken: string): Record<string, string> {
  return upstreamApiKey
    ? { 'x-api-key': upstreamApiKey }
    : { 'Authorization': `Bearer ${accessToken}` };
}

/**
 * Resolve the startup auth outcome when the pool is empty and there's a
 * `dario login` credentials.json to fall back on — refreshing an expired-but-
 * refreshable access token before giving up.
 *
 * The classic single-account startup used to read getStatus() once and, on any
 * un-authenticated result, log "Not authenticated" and process.exit(1) WITHOUT
 * attempting a refresh. Because Docker restarts the container, that turned a
 * routine access-token expiry into a CRASH LOOP whenever the container was
 * (re)started while the access token was expired — even when the refresh token
 * was still valid and a single refresh would have recovered cleanly (dario
 * outage-hardening gap #1, 2026-07-02).
 *
 * getAccessToken() refreshes an expired-but-refreshable token on demand, but it
 * SWALLOWS a failed refresh (returns the stale token, throwing only when there
 * are no credentials at all), so its success/throw can't gate the exit. Instead:
 * when the initial status is un-authenticated but merely 'expired' with a live
 * refresh token, attempt the refresh via getAccessToken() and then RE-READ
 * getStatus() — its `authenticated` flag is the authority on whether we
 * actually recovered. A dead / invalid_grant refresh token leaves status
 * un-authenticated on the re-read, so the caller still exit(1)s with the same
 * message (no infinite loop). 'none' (no credentials) and 'broken' (refresh
 * already known-dead) skip the doomed attempt entirely. Pure + injectable for
 * unit testing.
 */
export async function resolveSingleAccountStartupStatus(
  deps: { getStatus: typeof getStatus; getAccessToken: typeof getAccessToken } = {
    getStatus,
    getAccessToken,
  },
): Promise<Awaited<ReturnType<typeof getStatus>>> {
  let status = await deps.getStatus();
  if (status.authenticated) return status;
  // Only an expired token with a live, non-broken refresh token is worth a
  // refresh attempt. canRefresh already encodes "has refresh token && !broken".
  if (status.status === 'expired' && status.canRefresh) {
    console.error('[dario] Access token expired at startup — attempting refresh before giving up…');
    try {
      await deps.getAccessToken(); // refreshes an expired-but-refreshable token in place
    } catch {
      // getAccessToken only throws when there are no credentials at all; a
      // failed refresh is swallowed there. The re-read below is authoritative.
    }
    // saveCredentials() updated the on-disk tokens + in-memory cache on a
    // successful refresh, so this reflects the post-refresh reality.
    status = await deps.getStatus();
    if (status.authenticated) {
      console.error('[dario] Token refresh succeeded at startup — continuing.');
    }
  }
  return status;
}

/**
 * Take `<path>.lock`, held from the stale-socket probe through the bind and
 * released after either. Two starts that both found the same stale socket
 * would otherwise both remove it, the second removing the first's fresh
 * socket. Created with O_EXCL, so one start wins and the other fails. An
 * existing lock is never removed here, however old: removing one is itself a
 * race between two starts, so a lock left by a start that crashed while
 * binding is the operator's to delete. Returns the release.
 */
export function acquireSocketLock(path: string): () => void {
  const lock = `${path}.lock`;
  let fd: number;
  try { fd = openSync(lock, 'wx', 0o600); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    throw new Error(`${lock} exists: another start is binding this socket, or one crashed while binding it; if no dario is starting, remove it`);
  }
  try { writeSync(fd, `${process.pid}\n`); } finally { closeSync(fd); }
  return () => { try { unlinkSync(lock); } catch { /* already gone */ } };
}

/**
 * Clear a key socket's path for a new bind. Call it holding acquireSocketLock. A socket nothing answers on is
 * stale (a crashed or killed run) and is removed. One that accepts, or that
 * neither accepts nor refuses within `timeoutMs`, belongs to a running
 * listener: removing it would cut that listener off from every new client,
 * so this throws instead. Any other file is left for the bind to refuse; an
 * unexpected filesystem error is thrown as is.
 */
export async function clearStaleSocket(path: string, timeoutMs = 1000): Promise<void> {
  let isSocket: boolean;
  try { isSocket = lstatSync(path).isSocket(); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
  if (!isSocket) return;
  const live = await new Promise<boolean>((resolve, reject) => {
    const c = netConnect(path);
    const timer = setTimeout(() => { c.destroy(); resolve(true); }, timeoutMs);
    c.once('connect', () => { clearTimeout(timer); c.destroy(); resolve(true); });
    c.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ECONNREFUSED') resolve(false); else reject(err);
    });
  });
  if (live) throw new Error(`${path} is in use by a running listener (another dario?)`);
  unlinkSync(path);
}

export async function startProxy(opts: ProxyOptions = {}): Promise<void> {
  const codexTemporarySeatThreshold = codexOverflowThreshold();
  // A server-wide --model replaces the model of every request, on both paths; the Grok route
  // serves /v1/chat/completions only, so it is named per request instead.
  if (opts.model && parseGrokModel(opts.model)?.prefixed) {
    console.error('[dario] --model does not take a grok: or xai: prefix. Name a grok-* model in the request instead.');
    process.exit(1);
  }
  // The same holds for the Antigravity route.
  if (opts.model && parseAntigravityModel(opts.model) !== null) {
    console.error('[dario] --model does not take an antigravity: prefix. Name the model in the request instead.');
    process.exit(1);
  }
  // A store that cannot be listed is said so here; requests on the prefix then answer 503.
  const antigravityAtStart = await listAntigravityAccountAliases().catch((err: unknown) => {
    console.error(`[dario] WARNING: the Antigravity account store (~/.dario/antigravity-accounts) could not be read (${(err as NodeJS.ErrnoException)?.code ?? 'unknown error'}).`);
    return [] as string[];
  });
  if (antigravityAtStart.length > 0) {
    console.error('[dario] WARNING: an Antigravity account is stored. Google\'s terms prohibit serving it through dario, and Google suspends accounts for it. See docs/antigravity.md.');
  }
  const port = opts.port ?? DEFAULT_PORT;
  const host = opts.host ?? process.env.DARIO_HOST ?? DEFAULT_HOST;
  const verbose = opts.verbose ?? false;
  const maxBodyBytes = resolveMaxBodyBytes(opts.maxBodyMb);
  const passthrough = opts.passthrough ?? false;
  // Upstream auth override: a per-token API key forwards to the standard API
  // pool via `x-api-key`, bypassing OAuth/Max + the account pool entirely.
  // Env-only so the key never lands in `ps`/argv. Default (empty) = OAuth/Max.
  // DARIO_CHAOS_CUT_AFTER=<chars> [DARIO_CHAOS_CUT_STREAMS=<n>]: the first n
  // streamed answers die on purpose after that many characters, so the
  // mid-stream continuation can be watched on demand. Demo and test only —
  // loud at startup, never a default. Applied to the codex leg as well.
  const chaosCutAfter = Number.parseInt(process.env.DARIO_CHAOS_CUT_AFTER ?? '', 10);
  const chaosCut = Number.isFinite(chaosCutAfter) && chaosCutAfter > 0
    ? { afterChars: chaosCutAfter, streams: Math.max(1, Number.parseInt(process.env.DARIO_CHAOS_CUT_STREAMS ?? '1', 10) || 1) }
    : null;
  if (chaosCut) console.warn(`[dario] ⚠  CHAOS: the first ${chaosCut.streams} streamed answer${chaosCut.streams === 1 ? '' : 's'} will be cut after ${chaosCut.afterChars} chars (DARIO_CHAOS_CUT_AFTER) — demo/test only`);
  // One cut budget for the whole proxy. The two legs wrap different fetch
  // implementations (the Claude leg honours opts.fetchImpl, the codex leg is
  // the global fetch), so the counter lives outside both wrappers.
  const chaosState = chaosCut ? chaosCutState(chaosCut) : null;
  const upstreamFetch: typeof fetch = chaosCut && chaosState ? chaosCutFetch(opts.fetchImpl ?? fetch, chaosCut, chaosState) : (opts.fetchImpl ?? fetch);
  const codexFetch: typeof fetch = chaosCut && chaosState ? chaosCutFetch(fetch, chaosCut, chaosState) : fetch;
  const upstreamApiKey = (opts.upstreamApiKey ?? process.env.ANTHROPIC_UPSTREAM_API_KEY ?? '').trim();
  const claudeCodeOnly = opts.claudeCodeOnly ?? claudeCodeOnlyFromEnv();
  if (claudeCodeOnly) console.log('[dario] claude-code-only: requests without a Claude Code billing line are refused with 403 (count_tokens and the quota probe pass when bound for Anthropic)');
  // The credits rung's key (credits-rung.ts). Read once here; whether it is
  // ever used depends on the chain naming a `credits:<model>` entry.
  const creditsApiKey = (opts.creditsApiKey ?? process.env.DARIO_CREDITS_API_KEY ?? '').trim();
  if (upstreamApiKey) console.error('[dario] upstream auth: per-token API key (x-api-key) — OAuth/Max + account pool bypassed');
  else if (ignoreCcCredentials()) console.error("[dario] DARIO_IGNORE_CC_CREDENTIALS: using ONLY dario's own credentials.json — Claude Code session token + keychain ignored (won't rotate a live `claude` session; run `dario login` if not authed)");

  // DNS result order — prefer IPv4 for the Anthropic upstream by default.
  // api.anthropic.com publishes both A and AAAA records. In a container with
  // no IPv6 egress (e.g. a default Docker bridge network), Node's `verbatim`
  // order tries the AAAA address first → ENETUNREACH/hang → every upstream
  // fetch times out ("Proxy error: The operation timed out") and the proxy is
  // effectively dead while /health still returns 200. Defaulting to ipv4first
  // makes Node resolve to the reachable A record (IPv4 to api.anthropic.com is
  // universally routable). Override with DARIO_DNS_RESULT_ORDER=verbatim or
  // ipv6first on IPv6-only / dual-stack hosts. (Node built-in fetch/undici
  // honors dns.setDefaultResultOrder.)
  const dnsOrder = (process.env.DARIO_DNS_RESULT_ORDER ?? 'ipv4first').trim();
  if (dnsOrder === 'ipv4first' || dnsOrder === 'ipv6first' || dnsOrder === 'verbatim') {
    try {
      setDefaultResultOrder(dnsOrder);
      if (verbose) console.error(`[dario] dns result order: ${dnsOrder}`);
    } catch (e) {
      console.error(`[dario] could not set dns result order (${dnsOrder}): ${e instanceof Error ? e.message : String(e)}`);
    }
  } else {
    console.error(`[dario] ignoring invalid DARIO_DNS_RESULT_ORDER='${dnsOrder}' (use ipv4first | ipv6first | verbatim)`);
  }

  // TLS-fingerprint axis (v3.23, direction #3). Proxy mode terminates TLS
  // to api.anthropic.com from this process; if we're not on Bun, the
  // ClientHello that reaches Anthropic is Node's OpenSSL shape, not CC's
  // Bun/BoringSSL shape. `--strict-tls` turns this silent divergence into
  // a startup refusal. Doctor + the always-on banner below surface the
  // same information without aborting, for users who know they're fine
  // (API-key billing, single-call invocations, etc.).
  const { detectRuntimeFingerprint } = await import('./runtime-fingerprint.js');
  const runtimeFp = detectRuntimeFingerprint();
  if (opts.strictTls && runtimeFp.status !== 'bun-match') {
    console.error(`[dario] --strict-tls: ${runtimeFp.detail}`);
    if (runtimeFp.hint) console.error(`[dario]   → ${runtimeFp.hint}`);
    console.error('[dario] refusing to start proxy mode. Omit --strict-tls to run anyway.');
    process.exit(1);
  }
  // Text-tool-protocol client families that have already logged a
  // "detected → auto-enabling preserve-tools" banner this session.
  // Set once on first sighting per family so the startup log stays
  // short even under heavy traffic. dario#40.
  const detectedClientsLogged = new Set<string>();
  // Per-(client, mapping-mode) keys for which we've already emitted a
  // tool-substitution warn line. Same de-dup contract as
  // detectedClientsLogged so mixed-traffic proxies don't spam.
  const toolSubLogged = new Set<string>();
  // Same de-dup contract for the verbose-only MCP-passthrough note.
  const mcpPassthroughLogged = new Set<string>();
  // Same de-dup contract for the note on client tools carried MCP-shaped.
  const mcpCarryLogged = new Set<string>();
  // Seat and kind of usage-limit signal already reported (see usageLimitSignals).
  const usageLimitSignalsLogged = new Set<string>();
  // Conversation, seat and reasons already reported as thinking the upstream
  // left out. A conversation that keeps sending the same blocks gets the same
  // answer on every turn, and one line says it.
  const thinkingDropsLogged = new OncePerKey();
  // One-shot log for the genuine-CC byte-faithful passthrough path.
  let ccPassthroughLogged = false;
  /** Sets of client fields already reported as not sent. Drawn from a fixed list, so it stays small. */
  const fieldsNotSentLogged = new Set<string>();
  // Body-dump mode: set via --verbose=2 / -vv or DARIO_LOG_BODIES=1.
  // When on, every request emits a redacted JSON body to stderr so
  // operators can see exactly what dario forwards upstream. Default
  // -v stays quiet because bodies can carry file content and tool
  // output. Reported in dario#40 by @ringge.
  const verboseBodies = Boolean(opts.verboseBodies) || process.env.DARIO_LOG_BODIES === '1';
  // Cache trace line: --cache-trace / DARIO_CACHE_TRACE=1, and under -v. One
  // line per Codex request saying what it shared with the previous request on
  // its cache key (src/cache-trace.ts), so a low cache share can be read as
  // a timing, a shape or a seat problem instead of a number.
  const cacheTraceLines = Boolean(opts.cacheTrace) || process.env.DARIO_CACHE_TRACE === '1' || verbose;

  // Operator-declared beta passthrough set. Sourced from CLI flag or env;
  // both are CSV strings of beta-flag names. Trimmed, deduped, empty
  // entries dropped. Stays a Set for fast membership checks in the per-
  // request beta build below.
  const passthroughBetas = new Set<string>(
    [
      ...(opts.passthroughBetas ?? []),
      ...((process.env.DARIO_PASSTHROUGH_BETAS ?? '').split(',')),
    ]
    .map((b) => b.trim())
    .filter((b) => b.length > 0),
  );
  if (passthroughBetas.size > 0) {
    console.log(`  Beta passthrough: ${[...passthroughBetas].sort().join(', ')} (always forwarded; per-account rejection cache still applies)`);
  }

  // Body fields to suppress: the names in ALLOWED_SKIP_FIELDS.
  // Anything else is silently ignored after a warn (so a typo
  // doesn't quietly disable nothing). See ProxyOptions.skipFields.
  const ALLOWED_SKIP_FIELDS = new Set(['thinking', 'context_management', 'output_config', 'stop_sequences', 'prompt_cache']);
  const skipFields = new Set<string>();
  for (const raw of [
    ...(opts.skipFields ?? []),
    ...((process.env.DARIO_SKIP_FIELDS ?? '').split(',')),
  ]) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (!ALLOWED_SKIP_FIELDS.has(trimmed)) {
      console.warn(`[dario] WARNING: --skip-fields value ${JSON.stringify(trimmed)} is not recognized; ignoring. Allowed: ${[...ALLOWED_SKIP_FIELDS].join(', ')}.`);
      continue;
    }
    skipFields.add(trimmed);
  }
  if (skipFields.size > 0) {
    console.log(`  Skip CC body fields: ${[...skipFields].sort().join(', ')} (omitted from outbound non-haiku requests; headers and metadata unchanged)`);
  }

  // Tool-routing mode mutex. preserve / hybrid / merge each shape the
  // outbound `tools` array differently; combining two would mean two
  // different bodies. Refuse to start with a clear error rather than
  // silently dropping a flag.
  const toolModes = [
    opts.preserveTools ? 'preserve-tools' : null,
    opts.hybridTools ? 'hybrid-tools' : null,
    opts.mergeTools ? 'merge-tools' : null,
  ].filter((m): m is string => m !== null);
  if (toolModes.length > 1) {
    console.error(`[dario] tool-routing flags are mutually exclusive — pick one: ${toolModes.join(', ')}.`);
    process.exit(1);
  }
  if (opts.mergeTools) {
    // Loud notice — this mode is experimental and operators need to
    // verify their billing classification before relying on it. The
    // wire-shape "tools[]" axis still has CC's array as a prefix, but
    // the suffix is operator-supplied custom shapes. Anthropic's
    // classifier may flip routing on the difference.
    console.log('  Tool routing: merge (CC tools + client custom tools, deduped)');
    console.log('  ⚠  EXPERIMENTAL: validate billing-bucket behavior on the first 1-2 requests with --verbose');
  }

  // Append-only structured request log. One JSON-ND line per completed
  // request — secrets scrubbed via redactSecrets, no bodies. Off by
  // default; opt in with `--log-file <path>` or DARIO_LOG_FILE. See the
  // ProxyLogEntry interface for fields. Useful for backgrounded proxies
  // where stdout is unobserved (`verbose` only helps in foreground).
  // Errors during open are reported once and downgrade to no-op so a
  // log mishap never blocks the proxy from booting.
  const logFilePath = opts.logFile || process.env.DARIO_LOG_FILE || null;
  let logFileStream: WriteStream | null = null;
  if (logFilePath) {
    try {
      // 0600 to match everything else dario writes. Records are redacted metadata
      // rather than bodies (writeLogLine runs redactSecrets; -vv bodies go to
      // stdout), so this is defence-in-depth — but it still shows which account
      // served which request and when, and 0644 contradicted the convention every
      // credential path here follows. Mode applies to CREATION only, so an
      // existing log keeps its own mode, which is right for append.
      logFileStream = createWriteStream(logFilePath, { flags: 'a', mode: 0o600 });
      logFileStream.on('error', (err) => {
        console.error(`[dario] log-file write error: ${err.message} (logging disabled)`);
        logFileStream = null;
      });
      console.log(`  Request log: ${logFilePath}`);
    } catch (err) {
      console.error(`[dario] log-file open failed: ${err instanceof Error ? err.message : err} (continuing without)`);
      logFileStream = null;
    }
  }

  // Multi-provider backends (v3.6.0+). Loaded once at startup; the CLI
  // `dario backend add openai --key=…` writes to ~/.dario/backends/.
  // Routing: a request on /v1/chat/completions whose model carries a saved
  // backend's name as its prefix goes to that backend, and a GPT-family name
  // without a prefix to the one backendForBareModel picks. With none saved it
  // falls through to the existing Claude-side handling (which used to map
  // gpt-* names to Claude equivalents).
  const backends = await listCompatBackends();
  const reachable = reachableBackends(backends);
  for (const b of backends) console.log(`  OpenAI-compat backend: ${b.name} → ${b.baseUrl}`);
  if (backends.length > 1) {
    const bare = backendForPrefix('openai', backends);
    console.log(`  ${backends.length} backends: a model is sent to the one its prefix names (${backends[0]!.name}:<model>); gpt-* names without a prefix ${bare ? `go to ${bare.name}` : 'are refused'}`);
  }
  // DARIO_CODEX_API_FALLBACK sends only to the backend saved under the name
  // `openai`, never to whichever compatible backend happens to be listed first.
  const codexApiBackend: BackendCredentials | null = codexApiFallbackCap() > 0 ? codexApiFallbackBackend(backends) : null;
  if (codexApiFallbackCap() > 0) {
    console.log(codexApiBackend
      ? `  ChatGPT seats out → OpenAI API at ${codexApiBackend.baseUrl}, up to ${codexApiFallbackCap()} requests a UTC day`
      : '  DARIO_CODEX_API_FALLBACK is set, but no backend is saved under the name `openai`: it is off');
  }

  // Codex/ChatGPT-subscription accounts — the "altman" engine (dario#1009).
  // This startup probe only decides what to PRINT and whether a Claude login
  // is required to boot; routing re-asks hasAnyCodexAccount() per request
  // (dario#1138), so an account stored by `dario codex add` against an
  // already-running proxy is picked up without a restart — `dario login`
  // restarts the proxy by convention, `dario codex add` does not. The
  // credentials themselves are re-read per request too (they rotate on
  // refresh). So a sync only has to write the file, and the first one runs
  // here: a replica whose only seat is a peer's still boots.
  // The seats need no Claude login, so --no-claude-auth leaves this on.
  const lockUrl = process.env['DARIO_REFRESH_LOCK_URL'];
  const codexAccountSync = opts.poolSharedAccounts && lockUrl
    ? new AccountSync({
        baseUrl: lockUrl,
        token: process.env['DARIO_REFRESH_LOCK_TOKEN'] ?? '',
        intervalMs: DEFAULT_ACCOUNT_SYNC_INTERVAL_MS,
        log: (line) => console.error(line),
        registry: CODEX_REGISTRY,
      })
    : null;
  if (codexAccountSync) await codexAccountSync.syncOnce();
  const startupCodexAliases = await listCodexAccountAliases();
  if (startupCodexAliases.length > 0) {
    const paused = await pausedCodexSeats();
    console.log(`  Codex accounts: ${startupCodexAliases.map((a) => paused.has(a) ? `${a} (paused)` : a).join(', ')} → ${CODEX_BACKEND_BASE_URL}`);
  }

  // Pool-exhausted fallback (strictly opt-in). When the Claude pool can't
  // serve — every seat rate-limited or in auth cool-down — the request is
  // re-pointed at whichever provider can serve `poolFallbackModel` instead
  // of surfacing the 429/503:
  //
  //   • a stored Codex/ChatGPT subscription that LISTS that model, on
  //     EITHER wire shape. This is the v6.0.0 change and the one that
  //     matters for a deployment whose providers are both subscriptions:
  //     failover now costs nothing per token, needs no API key, and covers
  //     Anthropic-shape clients (Claude Code, agent runtimes) that used to
  //     have nowhere to go and simply went dark when the pool filled.
  //   • otherwise the openai-compat backend, OpenAI shape only: a Messages
  //     request is translated for a backend it names, not for a fallback.
  //
  // Every substituted response carries `x-dario-pool-fallback: <model>` — a
  // silently swapped model is the kind of surprise this project exists to
  // avoid.
  // The value may name a chain — see pickCodexFallback/pickClaudeFallback.
  // `poolFallbackModel` stays the FIRST entry so every pre-6.0 reference and
  // every single-value config keeps its exact previous meaning.
  const poolFallbackSpec = opts.poolFallbackModel;
  // Tier maps are selected per request; this retains the legacy chain for startup reporting.
  const poolFallbackModels = selectPoolFallbackModels(poolFallbackSpec, 'default');
  const poolFallbackModel = poolFallbackModels[0] ?? null;
  const selectPoolFallbackForBody = (body: Buffer): string[] => {
    try {
      const parsed = JSON.parse(body.toString()) as { model?: unknown };
      return selectPoolFallbackModels(poolFallbackSpec, String(parsed.model ?? ""));
    } catch {
      return poolFallbackModels;
    }
  };
  if (poolFallbackModel) {
    // The rungs in the order they are asked: the subscription first, then the
    // metered rungs (the credits key and the openai-compat backend) in the
    // chain's own order. A `credits:` entry is not a model the other rungs
    // can serve, so their model is the first plain entry.
    const plainFallbackModel = withoutCreditsEntries(poolFallbackModels)[0] ?? null;
    const creditsLine = describeCreditsRung(poolFallbackModels, creditsApiKey.length > 0);
    const creditsArmed = creditsLine !== null && creditsApiKey.length > 0;
    const targets: string[] = [];
    if (startupCodexAliases.length > 0 && plainFallbackModel) targets.push(`codex subscription (${startupCodexAliases.join(', ')}) as ${plainFallbackModel}, both wire shapes`);
    const metered: string[] = [];
    const rung = apiKeyRung(poolFallbackModels, backends);
    if (rung) metered.push(`${rung.backend.name} as ${rung.model}, OpenAI shape only`);
    else if (backends.length > 1 && plainFallbackModel) console.warn('[dario] --pool-fallback has no API-key rung: no entry says which saved backend it is for. Name one in the chain, as in ' + `${backends[0]!.name}:<model>.`);
    if (creditsArmed) {
      if (creditsFirstIn(poolFallbackModels, rung, undefined, resolveClaudeAlias)) metered.unshift(creditsLine!);
      else metered.push(creditsLine!);
    }
    targets.push(...metered);
    if (targets.length > 0) {
      console.log(`  Pool fallback: exhausted-pool requests → ${targets.join(', then ')} (marked x-dario-pool-fallback)`);
    } else {
      console.warn('[dario] --pool-fallback is set but there is nothing to fall back TO: add a Codex account (`dario codex add …`), an OpenAI-compat backend (`dario backend add …`), or a credits:<model> entry with DARIO_CREDITS_API_KEY set. Fallback is inert.');
    }
    if (creditsLine && !creditsArmed) console.warn(`[dario] --pool-fallback ${creditsLine}`);
  } else if (creditsApiKey) {
    console.warn('[dario] DARIO_CREDITS_API_KEY is set but no --pool-fallback entry names credits:<model>, so nothing spends it');
  }

  // Family fallback (strictly opt-in, family-fallback.ts). Bad entries are
  // dropped with a warning; the rest still apply.
  const familyFallbackParsed = parseFamilyFallback(opts.familyFallback ?? null);
  for (const e of familyFallbackParsed.errors) console.warn(`[dario] family fallback: dropped ${e}`);
  const familyFallback: FamilyFallbackMap = familyFallbackParsed.map;
  if (familyFallback.size > 0) {
    console.log(`  Family fallback: ${describeFamilyFallback(familyFallback)}, when every seat is parked for the first and some seat can serve the second (marked x-dario-family-fallback)`);
  }

  // User-defined model aliases (see parseModelAliasSpecs). Resolved by the
  // CLI (config < env < flags, per-key) and applied per request before
  // provider-prefix parsing; also advertised on /v1/models so client model
  // pickers can offer them.
  const modelAliases: Record<string, string> = opts.modelAliases ?? {};
  if (Object.keys(modelAliases).length > 0) {
    console.log(`  Model aliases: ${Object.entries(modelAliases).map(([k, v]) => `${k} → ${v}`).join(', ')}`);
  }

  // Pool-as-primitive (v5.0). The account pool is the one credential model:
  // a plain `dario login` is a pool of one under the reserved `login` alias,
  // and a pool of many is the same path with more members. There is no
  // separate single-account code path.
  //
  // Back-fill the login credentials into accounts/login.json unconditionally
  // (pre-v5 this ran only on the first `dario accounts add` or under admin
  // mode) so the request path is always the pool. No-op when accounts/ already
  // has entries or no login credentials are reachable — see
  // ensureLoginCredentialsInPool.
  try { await ensureLoginCredentialsInPool(); } catch { /* non-fatal — pool may start empty (admin bootstrap / api-key mode) */ }

  // Re-sync the back-filled `login` snapshot if credentials.json refreshed out
  // of band — e.g. a `dario refresh`/`dario status` in another process rotated
  // the shared token lineage (dario#235). Runs after the back-fill so a freshly
  // created login.json is seen as in-sync rather than triggering a redundant
  // rewrite.
  const resyncResult = await resyncLoginFromCredentialsIfStale();
  if (resyncResult === 'resynced') {
    console.log('[dario] re-synced pool `login` account from current credentials.json (was stale; dario#235)');
  } else if (resyncResult === 'creds-stale') {
    console.log('[dario] kept the newer pool `login` token; credentials.json is stale — NOT overwriting (dario#805)');
  }

  // Admin mode (#599) manages the pool over HTTP: it may legitimately start
  // with zero accounts and returns a clean 503 until one is added via
  // POST /admin/login/*, taking effect with no restart (see onAccountsChanged).
  const adminEnabled = process.env.DARIO_ADMIN === '1';
  // Shared account registry (account-sync.ts): opt-in, rides the refresh-lock
  // service, fails open. Merged before the pool loads, so a replica that
  // boots with an empty accounts directory starts with its peers' accounts.
  // Claude seats, so not under --no-claude-auth; ChatGPT seats have their own
  // above.
  const accountSync = opts.poolSharedAccounts && lockUrl && !opts.noClaudeAuth
    ? new AccountSync({
        baseUrl: lockUrl,
        token: process.env['DARIO_REFRESH_LOCK_TOKEN'] ?? '',
        intervalMs: DEFAULT_ACCOUNT_SYNC_INTERVAL_MS,
        log: (line) => console.error(line),
      })
    : null;
  if (opts.poolSharedAccounts && !lockUrl) {
    console.error('[dario] --pool-shared-accounts needs DARIO_REFRESH_LOCK_URL (the lock service holds the registry); serving the accounts on this instance\'s disk only');
  } else if (opts.poolSharedAccounts && opts.noClaudeAuth) {
    console.error('[dario] --pool-shared-accounts shares ChatGPT seats only under --no-claude-auth: this instance loads no Claude seats');
  }
  if (accountSync) await accountSync.syncOnce();
  const accountsList = await loadAllAccounts();
  const poolStrategy = resolvePoolStrategy(opts.poolStrategy);
  const poolHeadroomFloor = resolvePoolHeadroomFloor(opts.poolHeadroomFloor);
  const overrides = {
    fiveHour: parsePoolHeadroomFloor(opts.poolHeadroomFloor5h ?? process.env.DARIO_POOL_HEADROOM_FLOOR_5H) ?? undefined,
    sevenDay: parsePoolHeadroomFloor(opts.poolHeadroomFloor7d ?? process.env.DARIO_POOL_HEADROOM_FLOOR_7D) ?? undefined,
  };
  const explicitFloor = parsePoolHeadroomFloor(opts.poolHeadroomFloor) !== null
    || overrides.fiveHour !== undefined || overrides.sevenDay !== undefined;
  const pool = new AccountPool(poolStrategy, explicitFloor ? poolHeadroomFloor : undefined, overrides, opts.poolHeadroomFloorMode);
  if (pool.hardHeadroomFloor) {
    const { fiveHour, sevenDay } = pool.headroomFloors;
    console.log(`[dario] Pool headroom floors: 5h ${Math.round(fiveHour * 1000) / 10}%, 7d ${Math.round(sevenDay * 1000) / 10}%. Sticky sessions rebind and new conversations skip seats at or below either floor.`);
  } else if (explicitFloor) {
    const { fiveHour, sevenDay } = pool.headroomFloors;
    console.log(`[dario] Pool headroom floors: 5h ${Math.round(fiveHour * 1000) / 10}%, 7d ${Math.round(sevenDay * 1000) / 10}%, soft. With no seat above them, a request still goes to the seat with the most headroom left.`);
  }

  // Two aliases that are one account (same OAuth account uuid) are one
  // subscription counted twice (dario#1244). Said once per pair, from what the
  // records know at load and after any reconcile; the listings carry it
  // permanently as `sameAccountAs` / `sharesWindowWith`. Identity, not the
  // reset-second inference this replaced (dario#1263).
  const announcedAccountPairs = new Set<string>();
  const announceSameAccounts = (): void => {
    const peers = accountPeers(pool.all());
    for (const seat of pool.all()) {
      for (const peer of peers.get(seat.alias) ?? []) {
        const pair = [seat.alias, peer].sort().join('|');
        if (announcedAccountPairs.has(pair)) continue;
        announcedAccountPairs.add(pair);
        const who = seat.accountEmail ? ` (${maskEmail(seat.accountEmail)})` : '';
        console.error(`[dario] seats "${seat.alias}" and "${peer}" are the same account${who} — one subscription under two aliases; ${distinctAccounts(pool.all())} distinct accounts across ${pool.size} seats`);
      }
    }
  };
  // Take a peer instance's newer credentials for this seat from the refresh
  // lock service before deciding whether to refresh it (dario#1733). Without
  // this, a replica kept serving and refreshing with the pair it loaded, and
  // its refresh token had been rotated away by the peer's last refresh. A
  // no-op without DARIO_REFRESH_LOCK_URL, and never fatal: the refresh
  // decision below still runs on what the seat already has.
  const adoptPeerCredentials = async (alias: string): Promise<void> => {
    const seat = pool.get(alias);
    if (!seat) return;
    const shared = await adoptSharedCredentials(seat).catch(() => null);
    if (!shared) return;
    // The seat can move on while the lock service answers (a login, a
    // refresh, a removal); replace it only if it is still there and older.
    const live = pool.get(alias);
    if (!live || !credentialsAreNewer(shared, live)) return;
    // add(), not updateTokens(): a newer grant carries its own grantedAt, and
    // add() is what starts a re-granted seat's live state fresh.
    pool.add(alias, {
      accessToken: shared.accessToken, refreshToken: shared.refreshToken, expiresAt: shared.expiresAt,
      deviceId: shared.deviceId, accountUuid: shared.accountUuid, grantedAt: shared.grantedAt,
      organizationId: shared.organizationId, accountId: shared.accountId, accountEmail: shared.accountEmail,
      rateLimitTier: shared.rateLimitTier, seatTier: shared.seatTier,
    });
    await mirrorLoginToCredentials(shared).catch((err) => {
      console.error(`[dario] login→credentials.json mirror failed (peer credentials) for ${alias}: ${err instanceof Error ? err.message : err}`);
    });
    console.error(`[dario] Adopted credentials another instance refreshed for account ${alias}.`);
  };
  // Shared pool state across instances (docs/multi-instance.md): opt-in,
  // rides the refresh-lock service, fails open. Off → byte-identical to before.
  const poolSync = opts.poolSharedState && lockUrl
    ? new PoolSync(pool, {
        baseUrl: lockUrl,
        token: process.env['DARIO_REFRESH_LOCK_TOKEN'] ?? '',
        intervalMs: opts.poolSharedStateIntervalMs ?? DEFAULT_POOL_SYNC_INTERVAL_MS,
        log: (line) => console.error(line),
      })
    : null;
  if (opts.poolSharedState && !poolSync) {
    console.error('[dario] --pool-shared-state needs DARIO_REFRESH_LOCK_URL (the lock service carries the shared state) — running with this instance\'s own state');
  }
  // Always named, the default included: a deployment that overrides the
  // default should be visible at a glance, and one that does not should say so.
  console.log(`  Pool strategy: ${describePoolStrategy(poolStrategy, pool.headroomFloor, pool.headroomFloors)}`);
  // ChatGPT seats: same strategy and floor. Each seat is read from
  // /wham/usage (no model call) at most once per DARIO_CODEX_USAGE_POLL_MS.
  setCodexRouting({ strategy: poolStrategy, floor: pool.headroomFloor, overrides, hardFloor: opts.poolHeadroomFloorMode === 'hard' });
  if (opts.poolHeadroomFloorMode === 'hard') {
    console.log('[dario] ChatGPT seats stop at the headroom floor: a seat at or under it is held as if cooling until a fresh reading shows it above the floor or its window resets.');
  }
  const codexUsagePollMs = resolveCodexUsagePollMs(process.env['DARIO_CODEX_USAGE_POLL_MS']);
  let codexUsageTimer: NodeJS.Timeout | null = null;
  if (codexUsagePollMs > 0) {
    const readIdleCodexSeats = async (): Promise<void> => {
      try {
        const seats = (await loadAllCodexAccounts()).filter((a) => !codexAccountNeedsRefresh(a));
        if (seats.length > 0) await seedStaleCodexUsage(seats, codexUsagePollMs);
      } catch { /* best-effort: selection falls back to header readings */ }
    };
    void readIdleCodexSeats();
    codexUsageTimer = setInterval(() => { void readIdleCodexSeats(); }, codexUsagePollMs);
    codexUsageTimer.unref?.();
  }
  if (poolSync) {
    console.log(`  Pool shared state: on (instance ${poolSync.instance}, via ${lockUrl}, pulling peers every ${poolSync.intervalMs}ms; fails open)`);
    poolSync.start();
  }
  // Per-model rate-limit bucket families seen during this proxy run. First-
  // sight is logged once when verbose so a new Anthropic bucket (e.g. an
  // eventual `7d_opus`) doesn't slip past unnoticed. Pure observability —
  // routing already handles unknown families generically.
  const seenPerModelBuckets = new Set<string>();
  // v4 promotion: analytics is always-on so the TUI's Analytics + Hits
  // tabs work for every install. Pre-v4 this was `pool ? new Analytics()
  // : null` — that gated the /analytics endpoint, but burn-rate /
  // per-request visibility is useful for a pool of one too.
  const analytics = new Analytics();
  // The lifetime ledger rides the same record stream analytics emits, so
  // every site that records a request feeds it without a second call. Off,
  // /analytics reports `lifetime: null`.
  const ledgerOn = opts.ledger !== false && !ledgerDisabledByEnv();
  const ledger: Ledger | null = ledgerOn ? await Ledger.open(resolveLedgerPath(port), (line) => console.log(line)) : null;
  if (ledger) {
    analytics.on('record', (r: RequestRecord) => { ledger.add(r); });
    if (verbose) console.log(`[dario] ledger: ${ledger.path}`);
  } else {
    console.log('[dario] ledger: disabled (--no-ledger)');
  }
  // Per-alias request counts for GET /codex — the pool has requestCount per
  // account; the codex accounts had nothing until now.
  const codexRequestCounts = new Map<string, number>();
  // Rate-limit memory for the failover chain (DEV-f66b131c). Process-wide and
  // deliberately NOT per-request: the point is that request #269 does not
  // re-discover the limit #267 already found. Cleared on any success.
  const providerCooldowns = new ProviderCooldowns();
  // The provider-wide cool-down says every seat in use is limited, which a seat just resumed was not asked.
  setCodexSeatResumedHook(() => providerCooldowns.clear('codex'));

  // Overage-guard (v4.1, dario#288). Resolved from opts with built-in
  // defaults (enabled=true, behavior='halt', cooldown=30min, notifyOs=true)
  // so an opts-less proxy still gets protection. The notifier is wired
  // separately below once notify.ts is loaded.
  //
  // Disabled in upstream-API-key passthrough mode: there the operator
  // explicitly opted into the per-token API pool, so responses legitimately
  // bill as `api`. The guard now halts on ANY non-subscription claim (incl.
  // `api`), so leaving it on would false-halt the whole passthrough path
  // (e.g. the self-hosted compat workflow). The subscription-protection
  // premise doesn't apply when there's no subscription to protect.
  const overageGuard = new OverageGuard({
    enabled: (opts.overageGuardEnabled ?? true) && !upstreamApiKey,
    behavior: opts.overageGuardBehavior ?? 'halt',
    cooldownMs: opts.overageGuardCooldownMs ?? 30 * 60 * 1000,
    notifyOs: opts.overageGuardNotifyOs ?? true,
    notifier: osNotify,
  });
  overageGuard.attach(analytics);
  // Surface halt + resume to the foreground startup banner so an
  // operator running `dario proxy` directly sees the event even without
  // a TUI attached. -v / --verbose is not required — this is loud by
  // design.
  overageGuard.on('halt', (state: HaltState) => {
    console.error(`[dario] OVERAGE-GUARD HALTED: ${state.request.model} on account=${state.request.account} returned representative-claim=${state.request.claim} at ${new Date(state.request.timestamp).toISOString()}. Returning 503 to new requests until \`dario resume\` or cooldown expires (${new Date(state.cooldownUntil).toISOString()}). See dario#288.`);
  });
  overageGuard.on('warn', (state: HaltState) => {
    console.error(`[dario] OVERAGE-GUARD WARN: ${state.request.model} on account=${state.request.account} returned representative-claim=${state.request.claim} at ${new Date(state.request.timestamp).toISOString()}. Behavior=warn — proxy continuing to forward; investigate before bill bleeds. See dario#288.`);
  });
  overageGuard.on('resume', (info: { reason: 'manual' | 'cooldown' }) => {
    console.error(`[dario] overage-guard resumed (${info.reason}). Normal request handling restored.`);
  });

  let status: Awaited<ReturnType<typeof getStatus>>;
  // --no-claude-auth: don't populate the Claude OAuth pool. An empty pool makes
  // the background refresh a no-op, so dario never touches (and never rotates)
  // the shared Claude refresh token — the fix for a local OpenAI-only proxy
  // logging out an interactive Claude Code on the same machine (dario#737 class,
  // locally). OpenAI-compat requests use their own backend key, unaffected.
  if (opts.noClaudeAuth) {
    console.error('[dario] --no-claude-auth: Claude OAuth pool NOT loaded — serving OpenAI-compatible backends only; the Claude refresh token is never touched. Claude-bound requests return an unauthenticated error.');
  } else {
    for (const acc of accountsList) {
      pool.add(acc.alias, {
        accessToken: acc.accessToken,
        refreshToken: acc.refreshToken,
        expiresAt: acc.expiresAt,
        deviceId: acc.deviceId,
        accountUuid: acc.accountUuid,
        grantedAt: acc.grantedAt,
        organizationId: acc.organizationId,
        accountId: acc.accountId,
        accountEmail: acc.accountEmail,
        rateLimitTier: acc.rateLimitTier,
        seatTier: acc.seatTier,
      });
    }
    announceSameAccounts();
    // Startup self-heal (dario#790): eagerly refresh any account whose access
    // token is already expired or within the 45-min refresh window BEFORE the
    // proxy starts serving. On a container recreate after >8h uptime the
    // on-disk token is stale; without this the account sits 'expired' in the
    // pool and every request 401s until the first background tick (up to
    // 15 min later). A single refresh recovers cleanly as long as the refresh
    // token is still live — and durably persists the rotated token to disk, so
    // the *next* recreate loads a fresh credential family too. A dead refresh
    // token (invalid_grant) just logs and leaves the account expired; the auth
    // gate below then surfaces it. Skipped in --no-claude-auth mode.
    if (!opts.noClaudeAuth) {
      await Promise.all(pool.all().map(async (seat) => {
        await adoptPeerCredentials(seat.alias);
        const acc = pool.get(seat.alias) ?? seat;
        if (acc.expiresAt >= Date.now() + 45 * 60 * 1000) return;
        try {
          const saved = await loadAccount(acc.alias);
          if (!saved) return;
          // The refresh's write carries the organization the seat was
          // observed on (dario#1244) — the one write that touches the record.
          const refreshed = await refreshAccountToken(withObservedOrganization(saved, acc.organizationId));
          pool.updateTokens(acc.alias, refreshed.accessToken, refreshed.refreshToken, refreshed.expiresAt);
          // Identity back-fill (dario#1263): a record from before accountId learns
          // who it is on its first refresh under this release — one GET through
          // this proxy's fetch, never fatal — and the running seat is reconciled so
          // the listings and the same-account line know at once.
          if (!refreshed.accountId) {
            const identified = await backfillIdentity(refreshed, fetch).catch(() => null);
            if (identified?.accountId) {
              pool.add(acc.alias, {
                accessToken: identified.accessToken, refreshToken: identified.refreshToken, expiresAt: identified.expiresAt,
                deviceId: identified.deviceId, accountUuid: identified.accountUuid, grantedAt: identified.grantedAt,
                organizationId: identified.organizationId, accountId: identified.accountId, accountEmail: identified.accountEmail,
                rateLimitTier: identified.rateLimitTier, seatTier: identified.seatTier,
              });
              announceSameAccounts();
            }
          }
          // Mirror a refreshed `login` token back to credentials.json so the
          // legacy file (and `dario doctor`) tracks the pool store (#808).
          await mirrorLoginToCredentials(refreshed).catch((err) => {
            console.error(`[dario] login→credentials.json mirror failed (startup) for ${acc.alias}: ${err instanceof Error ? err.message : err}`);
          });
          console.error(`[dario] Startup refresh recovered account ${acc.alias} (was expired/expiring).`);
        } catch (err) {
          console.error(`[dario] Startup refresh failed for ${acc.alias}: ${err instanceof Error ? err.message : err}. Account left as-is; auth gate will surface it.`);
        }
      }));
    }
  }
  // Refresh-token grant watch (refresh-grant.ts). The access-token refresh
  // below cannot save a seat whose GRANT is at the ~28-day wall — the family
  // dies mid-refresh with invalid_grant and every request on it fails over.
  // Say so before it happens: once per level per seat, repeated daily while it
  // stays there, on stderr and as an OS notification.
  const grantWatch = new Map<string, { level: GrantLevel; at: number }>();
  const GRANT_NAG_MS = 24 * 60 * 60 * 1000;
  const watchGrants = (): void => {
    const now = Date.now();
    const t = grantThresholds();
    for (const acc of pool.all()) {
      const age = grantAge(acc.grantedAt, now, t);
      const prev = grantWatch.get(acc.alias);
      if (age.level !== 'warn' && age.level !== 'urgent') { grantWatch.delete(acc.alias); continue; }
      if (prev && prev.level === age.level && now - prev.at < GRANT_NAG_MS) continue;
      grantWatch.set(acc.alias, { level: age.level, at: now });
      console.warn(`[dario] refresh-token grant ${age.level.toUpperCase()} for account "${acc.alias}": ${describeGrantAge(age, t)}`);
      osNotify(`dario: seat "${acc.alias}" refresh-token grant ${age.level}`, describeGrantAge(age, t));
    }
  };
  if (!opts.noClaudeAuth) watchGrants();

  // Background refresh — keep every account's token fresh without blocking requests
  const refreshInterval = setInterval(async () => {
    if (opts.noClaudeAuth) return; // never touch the Claude token in OpenAI-only mode
    watchGrants();
    for (const seat of pool.all()) {
      await adoptPeerCredentials(seat.alias);
      const acc = pool.get(seat.alias) ?? seat;
      if (acc.expiresAt < Date.now() + 45 * 60 * 1000) {
        try {
          const saved = await loadAccount(acc.alias);
          if (!saved) continue;
          // The refresh's write carries the organization the seat was
          // observed on (dario#1244) — the one write that touches the record.
          const refreshed = await refreshAccountToken(withObservedOrganization(saved, acc.organizationId));
          pool.updateTokens(acc.alias, refreshed.accessToken, refreshed.refreshToken, refreshed.expiresAt);
          // Identity back-fill (dario#1263): a record from before accountId learns
          // who it is on its first refresh under this release — one GET through
          // this proxy's fetch, never fatal — and the running seat is reconciled so
          // the listings and the same-account line know at once.
          if (!refreshed.accountId) {
            const identified = await backfillIdentity(refreshed, fetch).catch(() => null);
            if (identified?.accountId) {
              pool.add(acc.alias, {
                accessToken: identified.accessToken, refreshToken: identified.refreshToken, expiresAt: identified.expiresAt,
                deviceId: identified.deviceId, accountUuid: identified.accountUuid, grantedAt: identified.grantedAt,
                organizationId: identified.organizationId, accountId: identified.accountId, accountEmail: identified.accountEmail,
                rateLimitTier: identified.rateLimitTier, seatTier: identified.seatTier,
              });
              announceSameAccounts();
            }
          }
          // Mirror a refreshed `login` token back to credentials.json so the
          // legacy file (and `dario doctor`) tracks the pool store (#808).
          await mirrorLoginToCredentials(refreshed).catch((err) => {
            console.error(`[dario] login→credentials.json mirror failed (background) for ${acc.alias}: ${err instanceof Error ? err.message : err}`);
          });
        } catch (err) {
          console.error(`[dario] Background refresh failed for ${acc.alias}: ${err instanceof Error ? err.message : err}`);
        }
      }
    }
  }, 15 * 60 * 1000);
  refreshInterval.unref();

  // Auth gate. The pool is the one credential model, so "authenticated" means
  // the pool has at least one account. An empty pool is legitimate only for:
  //   - admin bootstrap (#599): starts empty, returns a clean 503 until an
  //     account is added over the admin API;
  //   - upstream-api-key mode: OAuth + pool are bypassed, requests carry
  //     x-api-key, so an empty pool is expected;
  //   - a stored Codex/ChatGPT-subscription account (dario#1137): that user
  //     never had a Claude login and doesn't need one to be served.
  // Otherwise an empty pool means the login back-fill found no credentials —
  // the user hasn't logged in. Preserve the single-account self-heal there: a
  // dead-but-refreshable token (a container restarted right after a normal
  // expiry, gap #1) is refreshed, then back-filled so the recovered login
  // becomes the pool-of-one it should be — rather than crash-looping on exit(1).
  if (requiresClaudeLogin(pool.size, adminEnabled, !!upstreamApiKey, opts.noClaudeAuth ?? false, startupCodexAliases.length > 0)) {
    const single = await resolveSingleAccountStartupStatus();
    // Saved API-key backends answer without a login; what asks for Claude is refused until there is one.
    if (!single.authenticated && reachable.length === 0) {
      console.error('[dario] Nothing to answer with yet. Run `dario login` (Claude plan), `dario add altman` (ChatGPT plan) or `dario backend add <name> --key=... --base-url=...` (an API key or your own server) first.');
      process.exit(1);
    }
    // The startup sync deletes the login seat when the shared account
    // registry removed it. Restoring it here from credentials.json would
    // serve a removed account until the next sync deleted it again, on every
    // restart, so a login granted before the removal stays out.
    const loginRemovedAt = accountSync?.removalOf(MIGRATED_LOGIN_ALIAS);
    const recovered = single.authenticated ? await ensureLoginCredentialsInPool(MIGRATED_LOGIN_ALIAS, { removedAt: loginRemovedAt }) : null;
    if (single.authenticated && !recovered && loginRemovedAt !== undefined) {
      console.error('[dario] shared accounts: not restoring the `login` account from credentials.json: it was removed from the shared account registry after that login. This instance starts with no accounts and takes them from the registry as they are added.');
    }
    if (recovered) {
      const acc = await loadAccount(recovered);
      if (acc) {
        pool.add(acc.alias, {
          accessToken: acc.accessToken,
          refreshToken: acc.refreshToken,
          expiresAt: acc.expiresAt,
          deviceId: acc.deviceId,
          accountUuid: acc.accountUuid,
          grantedAt: acc.grantedAt,
          organizationId: acc.organizationId,
          accountId: acc.accountId,
          accountEmail: acc.accountEmail,
          rateLimitTier: acc.rateLimitTier,
          seatTier: acc.seatTier,
        });
        announceSameAccounts();
      }
    }
  }

  if (pool.size === 0) {
    // Reached only under admin bootstrap, api-key mode, with API-key backends
    // alone, or with a login the shared account registry removed (without any
    // of them the not-authenticated case exited above).
    // Report the empty pool plainly instead of Math.min([]) === Infinity.
    if (adminEnabled) {
      console.warn('[dario] Starting with no accounts (admin mode). Add one via POST /admin/login/start; LLM requests return 503 until then.');
    }
    status = {
      authenticated: false,
      status: 'none',
      expiresAt: 0,
      expiresIn: upstreamApiKey ? 'api-key mode' : 'no accounts yet',
    };
  } else {
    const earliest = Math.min(...pool.all().map(a => a.expiresAt));
    const msLeft = Math.max(0, earliest - Date.now());
    status = {
      authenticated: true,
      status: 'healthy',
      expiresAt: earliest,
      expiresIn: `${Math.floor(msLeft / 3600000)}h ${Math.floor((msLeft % 3600000) / 60000)}m`,
    };
  }

  const cliVersion = detectCliVersion();
  // Parse --model once at startup. Supports `<provider>:<model>` to force
  // a backend for every request (e.g. `--model=openai:gpt-4o`). Back-compat:
  // bare names like `opus` resolve via MODEL_ALIASES.
  const cliModel = opts.model ? shorthandAmong(opts.model, backends) : null;
  const modelPrefix = cliModel ? parseProviderPrefix(cliModel, backends) : null;
  const cliModelRaw = modelPrefix ? modelPrefix.model : opts.model;
  const cliProviderOverride: 'openai' | 'claude' | 'codex' | null = modelPrefix ? modelPrefix.provider : null;
  /** The backend prefix of --model, for requests that name none themselves. */
  const cliBackendPrefix = cliProviderOverride === 'openai' ? cliModel!.slice(0, cliModel!.indexOf(':')) : null;
  if (cliBackendPrefix !== null && backends.length > 1 && !backendNamed(cliBackendPrefix, backends)) {
    console.warn(`[dario] --model: ${noBackendMessage(opts.model!, backends)}. Until then every request without a prefix of its own is refused.`);
  }
  const modelOverride = cliModelRaw ? resolveClaudeAlias(cliModelRaw) : null;
  // --fast-model: the model that Haiku-tier (Claude Code sub-agent) requests
  // route to instead of the forced `--model`, so sub-agents stay cheap. Parsed
  // like --model (alias + optional provider prefix). Null = disabled.
  const fastModelPrefix = opts.fastModel ? parseProviderPrefix(shorthandAmong(opts.fastModel, backends), backends) : null;
  const fastModelRaw = fastModelPrefix ? fastModelPrefix.model : opts.fastModel;
  const fastModelOverride = fastModelRaw ? resolveClaudeAlias(fastModelRaw) : null;
  const identity = loadClaudeIdentity();
  if (identity.deviceId) {
    console.log('  Device identity: detected');
  } else if (pool.size > 0 || adminEnabled || upstreamApiKey) {
    console.warn('[dario] WARNING: No Claude Code device identity found. Requests may be billed as Extra Usage.');
    console.warn('[dario] Run Claude Code at least once to generate ~/.claude/.claude.json');
  }

  // Pre-build static headers — matches the set a real Claude Code client sends.
  const staticHeaders: Record<string, string> = passthrough ? {
    'accept': 'application/json',
    'Content-Type': 'application/json',
  } : {
    'accept': 'application/json',
    'Content-Type': 'application/json',
    'anthropic-dangerous-direct-browser-access': 'true',
    'user-agent': `claude-cli/${cliVersion} (external, cli)`,
    'x-app': 'cli',
    'x-stainless-arch': arch,
    'x-stainless-lang': 'js',
    'x-stainless-os': OS_NAME,
    'x-stainless-package-version': '0.81.0',
    'x-stainless-retry-count': '0',
    'x-stainless-runtime': 'node',
    // Claude Code runs on Bun which reports v24.3.0 as Node compat version
    'x-stainless-runtime-version': 'v24.3.0',
  };
  // Overlay captured header values from the live template (schema v2). This
  // replaces the hardcoded stainless/user-agent constants with whatever CC
  // actually emitted on the capture, so a CC release that nudges any of those
  // values gets reflected automatically on the next template refresh.
  // Excludes auth + body-framing + session-scoped keys by construction (see
  // extractStaticHeaderValues in live-fingerprint.ts). No-op when the loaded
  // template predates v2 or the bundled snapshot is in use.
  //
  // `x-api-key` is filtered defensively here too — pre-v3.19.2 captures still
  // carry `x-api-key: sk-dario-fingerprint-capture` from the MITM spawn env.
  // Replaying that placeholder alongside a real OAuth Bearer triggers a
  // "invalid x-api-key" 401 on some account tiers as of 2026-04-17 (dario#42).
  // The capture filter was updated in v3.19.2 to stop storing it, but the
  // per-request skip below lets existing caches self-heal without a refresh.
  // `x-stainless-os` / `x-stainless-arch` are skipped for the same
  // self-healing reason: they describe the machine that ran the CAPTURE, not
  // CC's wire shape. Overlaying them made a Linux box announce
  // `x-stainless-os: Windows` off a Windows-baked bundle (dario#854), so the
  // runtime values set above — OS_NAME and arch, correct for THIS process —
  // must win. The capture filter stops storing them going forward; this skip
  // keeps every already-baked template and warm cache honest immediately.
  //
  // The skip list lives with the overlay in cc-template.ts so it is unit-testable
  // without standing up the proxy (same reason orderHeadersForOutbound is pure).
  if (!passthrough) {
    overlayTemplateHeaderValues(staticHeaders, CC_TEMPLATE.header_values);
  }
  let requestCount = 0;
  // dario#1244: the "pool parked" line is logged on the transition into the
  // state, not on every request that arrives while it holds.
  let poolParkedAnnounced = false;
  // The in-flight ceiling is proxy-wide, not per seat (dario#1244). Sized
  // for one client on one seat, the default applied to a pool ran an 18-seat
  // team behind ten slots for a week, silently: past the cap a request waits
  // in dario, not on Anthropic, and nothing said so.
  const maxConcurrent = resolveMaxConcurrent(opts.maxConcurrent, pool.size);
  const queue = new RequestQueue({
    maxConcurrent,
    maxQueued: opts.maxQueued ?? DEFAULT_MAX_QUEUED,
    queueTimeoutMs: opts.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS,
    maxConcurrentPerConsumer: opts.maxConcurrentPerConsumer ?? 0,
    onSlotWait: ({ waitedMs, active, queued, maxConcurrent: cap, gate, consumer, maxConcurrentPerConsumer: perCap }) => {
      const secs = (waitedMs / 1000).toFixed(1);
      if (gate === 'consumer') {
        // The proxy-wide ceiling was not the limit here; naming it would send
        // the operator to the wrong flag.
        console.error(`[dario] consumer "${consumer}" waited ${secs}s for a slot at its --max-concurrent-per-consumer=${perCap} cap while ${active} of ${cap} proxy-wide slots were in flight (${queued} still waiting). That is the per-consumer ceiling, not --max-concurrent: raise the per-consumer cap if that client should run wider. Said once per episode. (dario#1244)`);
        return;
      }
      console.error(`[dario] concurrency slots exhausted: a request waited ${secs}s for one of ${cap} in-flight slots (${active} in flight, ${queued} still waiting). That wait is dario's --max-concurrent ceiling, not Anthropic. Raise it, or cap one heavy client with --max-concurrent-per-consumer. Said once per episode. (dario#1244)`);
    },
  });
  if (pool.size > 0 && opts.maxConcurrent === undefined) {
    console.log(`[dario] Pool of ${pool.size} seat${pool.size === 1 ? '' : 's'}: --max-concurrent defaults to ${DEFAULT_MAX_CONCURRENT} per seat = ${maxConcurrent} in flight across the proxy. Set it explicitly to override.`);
  } else if (pool.size > 0 && opts.maxConcurrent !== undefined && opts.maxConcurrent < pool.size) {
    console.error(`[dario] --max-concurrent=${opts.maxConcurrent} is below the ${pool.size} seats in the pool. That flag is a proxy-wide ceiling on in-flight requests, not a per-seat one: at most ${opts.maxConcurrent} requests can be in flight across all ${pool.size} seats, and the rest wait in dario. (dario#1244)`);
  }
  // Every upstream abort timer (Claude, codex, openai-compat, continuation) takes this value.
  const upstreamTimeoutMs = clampTimerMs(opts.upstreamTimeoutMs ?? UPSTREAM_TIMEOUT_MS);

  // Cache context-1m beta availability. Set false once per account after the
  // first "long context" rejection, so we skip sending context-1m on every
  // subsequent request instead of paying the round-trip + retry cost each time.
  // Keyed by pool-account alias; `ACCOUNT_KEY_APIKEY` is the slot used in
  // upstream-api-key mode (no pool account). Reported by @boeingchoco in
  // dario#36 — the retry loop was firing on every POST with hybrid-tools + OC.
  const context1mUnavailable = new Set<string>();
  // Per-account cache of anthropic-beta flags the upstream has rejected as
  // "Unexpected value(s)". The live-captured template lifts whatever CC emits
  // verbatim — including flags gated to higher-tier accounts (e.g.
  // `afk-mode-2026-01-31` is rejected on Max 5x as of 2026-04-17). On the
  // first rejection we parse the flag out of the error message, strip it,
  // retry once, and cache it so subsequent requests on the same account don't
  // re-pay the 400 round-trip. Keyed by pool-account alias.
  const unavailableBetas = new Map<string, Set<string>>();
  // Synthetic account key for upstream-api-key mode — the one request path with
  // no pool account (v5.0: every OAuth request has a pool account, so this is
  // the sole `poolAccount?.alias ?? …` fallback that survives). Keys the
  // per-account caches and the analytics `account` field for api-key traffic.
  const ACCOUNT_KEY_APIKEY = '__apikey__';
  // Per-model effort capability cache — same pay-the-round-trip-once pattern
  // as context1mUnavailable, but keyed by WIRE MODEL id: effort support is a
  // model property, not an account property. Populated from upstream's
  // "does not support effort level" 400 (see parseEffortRejection); consulted
  // up front at body-build time so capped models never re-pay the rejection.
  const effortSupportByModel = new Map<string, string[]>();
  // Per-model max_tokens cap cache — same pay-the-round-trip-once shape as
  // effortSupportByModel. Populated from upstream's "max_tokens: X > Y, which
  // is the maximum allowed" 400 (see parseMaxTokensRejection); consulted up
  // front so older models capped below dario's DEFAULT_MAX_TOKENS pin never
  // re-pay the rejection.
  const maxTokensCapByModel = new Map<string, number>();

  // Client-version gates already announced this process, keyed `model@required`.
  // The gate is a property of (model, installed CC), so it repeats on every
  // request for that model until the template is re-labelled; saying it once is
  // the difference between a diagnosis and a log flood.
  const announcedVersionGates = new Set<string>();

  // Beta flag set — sourced from the live template when the capture recorded
  // one (schema v2+), else falls back to the v2.1.104 bundled default.
  // Computed once per proxy because it's a function of the loaded template,
  // not of the request.
  const BETA_FALLBACK = 'claude-code-20250219,oauth-2025-04-20,context-1m-2025-08-07,interleaved-thinking-2025-05-14,context-management-2025-06-27,prompt-caching-scope-2026-01-05,advisor-tool-2026-03-01,effort-2025-11-24';
  let betaBase = CC_TEMPLATE.anthropic_beta || BETA_FALLBACK;
  // `oauth-2025-04-20` is CC's OAuth-enablement beta flag. It is NOT present in
  // the live-captured beta set because dario's fingerprint capture spawns CC
  // with a placeholder `ANTHROPIC_API_KEY`, and CC only appends the oauth beta
  // when it's actually using an OAuth bearer token. The proxy always uses
  // OAuth upstream, so the flag is required — force it in if the captured
  // template didn't carry it. As of 2026-04-17 some account tiers (Max 20x,
  // Pro) return `authentication_error: invalid x-api-key` without this flag
  // even when a valid Bearer is sent (dario#42).
  if (!passthrough && !betaBase.split(',').includes('oauth-2025-04-20')) {
    betaBase = betaBase ? `${betaBase},oauth-2025-04-20` : 'oauth-2025-04-20';
  }
  const betaWithoutContext1m = betaBase.split(',').filter((t) => t !== 'context-1m-2025-08-07').join(',');

  // Rate governor — floor + optional jitter between requests. A hardcoded
  // 500ms floor keeps the default behavior identical to v3.23; `--pace-min`
  // and `--pace-jitter` let callers tune the distribution. Pure calc lives
  // in src/pacing.ts so the edge cases are unit-tested without timers.
  const {
    computePacingDelay,
    deprecatedPaceEnv,
    resolvePacingConfig,
    PacingRegistry,
  } = await import('./pacing.js');
  // The governor's clocks, PER SEAT (v6.9.1, src/pacing.ts PacingRegistry):
  // when a seat's last request started (the inter-request floor).
  // One clock for the whole proxy used to pace every seat against every
  // other, so a pool moved at one seat's speed. API-key mode is one seat.
  const pacingClocks = new PacingRegistry();
  const pacingCfg = resolvePacingConfig({
    minGapMs: opts.pacingMinMs,
    jitterMs: opts.pacingJitterMs,
  });
  const paceEnv = deprecatedPaceEnv(process.env);
  if (paceEnv.length > 0 && !_paceEnvWarned) {
    _paceEnvWarned = true;
    console.warn(`[dario] ${paceEnv.join(', ')}: deprecated, to be removed in the next major release. Any valid pace value from a flag, config.json (500 and 0 by default) or a startProxy option is used instead. Set --pace-min and --pace-jitter, pacing.minMs and pacing.jitterMs in config.json, or pacingMinMs and pacingJitterMs.`);
  }
  if (verbose) {
    console.log(`[dario] pacing: min=${pacingCfg.minGapMs}ms jitter=${pacingCfg.jitterMs}ms (per seat)`);
  }

  // Stream-consumption replay (v3.25, direction #5). When on, a client
  // disconnect no longer aborts the upstream fetch — we keep consuming
  // the SSE so Anthropic sees a CC-shaped read-to-EOF pattern. See
  // src/stream-drain.ts for the rationale + tradeoff.
  const { decideOnClientClose, resolveDrainOnClose, waitForClientDrain } = await import('./stream-drain.js');
  const drainOnClose = resolveDrainOnClose(opts.drainOnClose);
  const midstreamContinue = opts.midstreamContinue !== false;
  const loopbackBase = loopbackBaseFor(host, port);
  if (!midstreamContinue) console.log('[dario] mid-stream continuation: disabled (--no-midstream-continue)');
  else if (verbose) console.log(`[dario] mid-stream continuation: enabled (resume via ${loopbackBase}, target = the other provider's --pool-fallback entry)`);
  if (verbose) {
    console.log(`[dario] drain-on-close: ${drainOnClose ? 'enabled' : 'disabled'}`);
  }

  // Session-ID lifecycle (v3.28, direction #1). Replaces the v3.27 hardcoded
  // 15-minute idle window with a tunable registry: idle threshold, jitter on
  // that threshold, optional hard max-age, and optional per-client keying.
  // Defaults preserve v3.27 behavior exactly. See src/session-rotation.ts.
  const { SessionRegistry, resolveSessionRotationConfig } = await import('./session-rotation.js');
  const sessionCfg = resolveSessionRotationConfig({
    idleRotateMs: opts.sessionIdleRotateMs,
    jitterMs: opts.sessionRotateJitterMs,
    maxAgeMs: opts.sessionMaxAgeMs,
    perClient: opts.sessionPerClient,
  });
  const sessionRegistry = new SessionRegistry(sessionCfg, () => randomUUID());
  if (verbose) {
    const maxAge = sessionCfg.maxAgeMs !== undefined ? `${sessionCfg.maxAgeMs}ms` : 'off';
    console.log(`[dario] session: idle=${sessionCfg.idleRotateMs}ms jitter=${sessionCfg.jitterMs}ms maxAge=${maxAge} perClient=${sessionCfg.perClient}`);
  }
  // The one session-id mechanism (v5.0). Pre-v5 the proxy forked: single-account
  // rotated its outbound session id via this registry, while pool accounts each
  // carried a stable identity.sessionId for the proxy's lifetime. Now that a
  // plain `dario login` is a pool of one, both collapse here: the session id is
  // resolved through the registry keyed by the selected account's alias (so each
  // account keeps its own idle/jitter/max-age lifecycle), seeded with that
  // account's minted identity.sessionId. The seed makes an account's FIRST
  // request byte-identical to pre-v5 (the minted id), and only idle/age rotation
  // mints a fresh one — so a pool of one rotates exactly as the old single path
  // did, and busy multi-account pools keep their per-account ids until they idle.
  // `account === null` is upstream-api-key mode; it keys on ACCOUNT_KEY_APIKEY.
  const resolveOutboundSession = (account: PoolAccount | null, clientKey: string | undefined) =>
    sessionRegistry.getOrCreate(
      account?.alias ?? ACCOUNT_KEY_APIKEY,
      clientKey,
      Date.now(),
      account?.identity.sessionId,
    );

  // Optional proxy authentication — pre-encode key buffer for performance
  const apiKey = process.env.DARIO_API_KEY;
  const apiKeyBuf = apiKey ? Buffer.from(apiKey) : null;

  // Read-only analytics credential (dario#1341). Accepted ONLY on the
  // read-only surfaces listed in isAnalyticsReadPath — never on /v1/*, never
  // on /admin/*, never on /accounts — so a Grafana box or a browser tab can
  // hold it without holding request rights. On an unkeyed proxy it changes
  // nothing (everything is already open on loopback). When DARIO_API_KEY is
  // set, the root key keeps working on these paths too.
  const analyticsToken = opts.analyticsToken || process.env.DARIO_ANALYTICS_TOKEN || '';
  const analyticsTokenBuf = analyticsToken ? Buffer.from(analyticsToken) : null;
  const transcriptToken = opts.transcriptToken || process.env.DARIO_TRANSCRIPT_TOKEN || '';
  const transcriptTokenBuf = transcriptToken ? Buffer.from(transcriptToken) : null;
  // On a timer rather than on each write: a key turned off, or a reader that
  // stopped, must not leave text behind. Costs one directory listing an hour.
  pruneTranscripts();
  setInterval(() => { pruneTranscripts(); }, 60 * 60 * 1000).unref();
  // Only when asked for, unlike transcripts: a compare run is read on purpose, later.
  const compareKeep = compareKeepMs();
  if (compareKeep !== null) {
    pruneCompareRecords(compareKeep);
    setInterval(() => { pruneCompareRecords(compareKeep); }, 60 * 60 * 1000).unref();
  }
  if (analyticsTokenBuf && !apiKeyBuf) {
    console.warn('[dario] --analytics-token set but DARIO_API_KEY is not: /analytics and /metrics are already open on this proxy, the token gates nothing.');
  }

  // Named keys (dario#1318): one credential per developer, hashes on disk,
  // re-read when the file moves. Attribution and per-key limits ride on the
  // match; the root DARIO_API_KEY keeps working beside them.
  const keysOn = opts.keys !== false && process.env['DARIO_KEYS'] !== '0';
  const keyStore: KeyStore | null = keysOn ? new KeyStore(opts.keysPath ?? resolveKeysPath()) : null;
  if (keyStore) {
    keyStore.load();
    if (keyStore.error) console.error(`[dario] keys: ${keyStore.path} is unreadable (${keyStore.error}) — named keys are off until it is fixed`);
    else if (keyStore.size() > 0) console.log(`[dario] keys: ${keyStore.size()} named key${keyStore.size() === 1 ? '' : 's'} from ${keyStore.path}`);
  }
  /**
   * Per-key daily budgets (dario#1318 follow-up) read the ledger's per-consumer
   * rows; with the ledger off there is nothing to read, so a budget cannot be
   * enforced. Say so once at startup rather than silently letting traffic through.
   */
  if (keyStore && !ledger) {
    const budgeted = keyStore.list().filter((k) => k.budget !== null).map((k) => k.name);
    if (budgeted.length > 0) console.error(`[dario] keys: budgets on ${budgeted.join(', ')} are NOT enforced — the ledger is off (--no-ledger / DARIO_LEDGER=0) and budgets are read from it`);
  }
  /**
   * What is reserved for the requests admitted under a key's budget and not
   * yet completed, per key: each at an upper bound on its cost (keys.ts
   * requestBudgetReservation), so a burst can never complete for more than
   * the cap plus one request (review of #1378). Released in the handler's
   * finally on every exit.
   */
  const keyInflight = new Map<string, KeyBudgetReservation>();
  /** Every budgeted key with today's use, for /analytics and /metrics. Empty when keys or the ledger are off. */
  const keyBudgetsSnapshot = (): Record<string, { usdPerDay: number | null; tokensPerDay: number | null; usedUsd: number; usedTokens: number }> => {
    const out: Record<string, { usdPerDay: number | null; tokensPerDay: number | null; usedUsd: number; usedTokens: number }> = {};
    if (!keyStore || !ledger) return out;
    keyStore.load();
    for (const k of keyStore.list()) {
      if (!k.budget) continue;
      const used = ledger.consumerToday(k.name);
      out[k.name] = { usdPerDay: k.budget.usd_per_day, tokensPerDay: k.budget.tokens_per_day, usedUsd: used.usd, usedTokens: used.tokens };
    }
    return out;
  };

  // Admin API (#599) — opt-in headless account management at /admin/*. Off
  // unless DARIO_ADMIN=1. Auth is ALWAYS required (even on loopback) because
  // these endpoints add/remove OAuth accounts: the admin token is
  // DARIO_ADMIN_TOKEN, falling back to DARIO_API_KEY. Enabled-but-tokenless
  // fails closed (403) so account control is never left open on loopback.
  // adminEnabled is resolved once up top (it gates pool activation). Reuse it.
  const adminToken = process.env.DARIO_ADMIN_TOKEN || process.env.DARIO_API_KEY || '';
  const adminTokenBuf = adminToken ? Buffer.from(adminToken) : null;
  if (adminEnabled) {
    console.log(`[dario] admin API enabled at /admin/* (token ${adminTokenBuf ? 'configured' : 'MISSING — endpoints return 403 until DARIO_ADMIN_TOKEN is set'})`);
    // Hardening (#642): the admin API adds/removes OAuth accounts. When it
    // shares DARIO_API_KEY (which is embedded in every client config) instead
    // of a distinct DARIO_ADMIN_TOKEN, every client that can proxy can also
    // control the account pool. Non-fatal for back-compat, but warn loudly.
    if (adminTokenBuf && !process.env.DARIO_ADMIN_TOKEN) {
      console.warn('[dario] WARNING: admin API is using DARIO_API_KEY as its token (no DARIO_ADMIN_TOKEN set).');
      console.warn('[dario] every client holding the proxy key can add/remove accounts. Set a distinct DARIO_ADMIN_TOKEN.');
    }
  }
  // Admin rate limiting (#620). Two token buckets, created once per proxy:
  // failed auth (brute-force / broken-client throttle) and mutations. Global,
  // not per-IP — the surface is loopback-default so remoteAddress collapses to
  // 127.0.0.1 (and behind a tunnel it's the tunnel address), making a single
  // bucket per category simpler and sufficient. Disable with
  // DARIO_ADMIN_RATE_LIMIT=off. Defaults are generous for a human operator +
  // scripts and only bite runaway callers.
  const adminRateLimitOff = /^(off|0|false)$/i.test(process.env.DARIO_ADMIN_RATE_LIMIT ?? '');
  const adminAuthBucket = createTokenBucket(10, 0.5);     // 10 burst, then 1 / 2s
  const adminMutationBucket = createTokenBucket(30, 1);   // 30 burst, then 1 / 1s
  // CORS origin defaults to the localhost URL the proxy is served at. Users
  // binding to a non-loopback address (e.g. a Tailscale interface) can
  // override via DARIO_CORS_ORIGIN — otherwise browser-based clients hitting
  // dario over the mesh will be blocked by their browser's CORS check.
  const corsOrigin = process.env.DARIO_CORS_ORIGIN || `http://localhost:${port}`;
  // The browser guard trusts the same origin CORS advertises, and accepts its
  // host as a name an unkeyed proxy may be reached by (browser-guard.ts).
  const trustedOrigins = trustedOriginSet([corsOrigin]);
  const hostNames = allowedHosts(trustedOrigins, host);

  // Security headers for all responses
  const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store',
  };

  // Pre-serialize static responses
  const CORS_HEADERS = {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    // *-wildcard covers custom headers in non-credentialed mode, except
    // Authorization, which is a CORS non-wildcard request-header name.
    'Access-Control-Allow-Headers': '*, Authorization',
    'Access-Control-Max-Age': '86400',
    ...SECURITY_HEADERS,
  };
  const JSON_HEADERS = { 'Content-Type': 'application/json', ...SECURITY_HEADERS };
  // Pool-derived status for /status + /health (#636). The pool is the one
  // credential model, so status is computed from its accounts' expiry +
  // cool-down — a login-less pool (admin bootstrap / api-key mode) reports
  // truthfully instead of the pre-v5 single-account getStatus() reading a
  // credentials.json that may not exist (which broke docker healthchecks and
  // made the TUI claim the proxy was down).
  async function currentStatus() {
    const now = Date.now();
    return derivePoolStatus(
      // `ineligible` carries the ROUTER's verdict, so /health cannot answer a
      // narrower question than select() does (#1030).
      pool.all().map((a) => ({
        expiresAt: a.expiresAt,
        inAuthCooldown: isInAuthCooldown(a, now),
        ineligible: accountIneligibility(a, now),
      })),
      now,
      adminEnabled,
    );
  }

  // Model catalog wiring — /v1/models serves the upstream-autodetected set,
  // authenticated the same way the request path is (per-token API key when
  // ANTHROPIC_UPSTREAM_API_KEY is set, OAuth bearer otherwise — from the pool
  // when pool mode is active, so a login-less setup doesn't fail the fetch
  // with a misleading "Run `dario login` first" (#636)). Prewarmed so the
  // first client call is answered from cache; every failure path inside
  // getModelCatalog falls back to the baked list, so the route always 200s.
  const catalogDeps: CatalogDeps = {
    upstreamApiKey: upstreamApiKey || undefined,
    getToken: async () => {
      const now = Date.now();
      const accounts = pool.all();
      if (accounts.length === 0) {
        throw new Error(
          adminEnabled
            ? 'pool has no accounts yet — add one via POST /admin/login/start'
            : 'pool has no accounts yet — run `dario login` (or `dario accounts add <alias>`)',
        );
      }
      const usable = accounts.filter((a) => !isInAuthCooldown(a, now) && a.expiresAt > now);
      return (usable[0] ?? accounts[0]).accessToken;
    },
    log: verbose ? (m: string) => console.log(m) : undefined,
  };
  if (pool.size === 0) {
    // Empty admin pool: skip the prewarm instead of logging a guaranteed
    // failure at startup. The catalog refetches when the first account is
    // hot-added (onAccountsChanged below).
    console.log('[dario] model catalog: no accounts yet — serving baked list until one is added');
  } else {
    prewarmModelCatalog(catalogDeps);
  }
  if (accountSync) {
    // Every sync after the startup one updates the live pool as well as the
    // accounts directory. Seat by seat, never reconcilePoolAccounts: a whole
    // reload from disk would also put back a file's older tokens over a seat
    // that refreshed since the sync read it.
    accountSync.attach((alias) => pool.get(alias), async ({ records, removed }) => {
      const before = pool.size;
      for (const rec of records) {
        // This loop awaits between seats, so an admin removal can land
        // after the sync checked its records; it wins over a record
        // granted before it.
        if (!grantedAfter(rec, localAccountRemovals().get(rec.alias))) continue;
        const live = pool.get(rec.alias);
        if (live && !credentialsAreNewer(rec, live)) continue;
        pool.add(rec.alias, {
          accessToken: rec.accessToken, refreshToken: rec.refreshToken, expiresAt: rec.expiresAt,
          deviceId: rec.deviceId, accountUuid: rec.accountUuid, grantedAt: rec.grantedAt,
          organizationId: rec.organizationId, accountId: rec.accountId, accountEmail: rec.accountEmail,
          rateLimitTier: rec.rateLimitTier, seatTier: rec.seatTier,
        });
        await mirrorLoginToCredentials(rec).catch((err) => {
          console.error(`[dario] login→credentials.json mirror failed (shared accounts) for ${rec.alias}: ${err instanceof Error ? err.message : err}`);
        });
        // The registry lags a peer's refresh by up to one sync; the lock
        // service holds the rotation itself.
        await adoptPeerCredentials(rec.alias);
      }
      for (const { alias, removedAt } of removed) {
        const live = pool.get(alias);
        // A seat granted after the removal is a later login and stays.
        if (live && !grantedAfter(live, removedAt)) pool.remove(alias);
      }
      announceSameAccounts();
      if (before === 0 && pool.size > 0) retryModelCatalogNow(catalogDeps);
    });
    console.log(`  Pool shared accounts: on (via ${lockUrl}, syncing every ${accountSync.intervalMs / 1000}s; fails open)`);
    accountSync.start();
  }
  if (codexAccountSync) {
    console.log(`  Pool shared ChatGPT seats: on (via ${lockUrl}, syncing every ${codexAccountSync.intervalMs / 1000}s; fails open)`);
    codexAccountSync.start();
  }
  const ERR_UNAUTH = JSON.stringify({ error: 'Unauthorized', message: 'Invalid or missing API key' });
  const ERR_FORBIDDEN = JSON.stringify({ error: 'Forbidden', message: 'Path not allowed. Supported paths: POST /v1/messages, POST /v1/messages/count_tokens, POST /v1/chat/completions, GET /v1/models' });
  const ERR_METHOD = JSON.stringify({ error: 'Method not allowed' });
  const ERR_CROSS_ORIGIN = JSON.stringify({ error: 'Forbidden', message: 'Cross-origin browser request refused. A browser client on another origin needs DARIO_CORS_ORIGIN set to that origin.' });
  const ERR_HOST = JSON.stringify({ error: 'Forbidden', message: 'Request refused: the Host header is not localhost or an IP address, and DARIO_API_KEY is not set. Reach dario at localhost or 127.0.0.1, set DARIO_API_KEY, or set DARIO_CORS_ORIGIN to the origin you serve it under.' });

  const responseIssuers = new CodexResponseIssuers();
  interface RequestAuth { ok: boolean; key: KeyRecord | null }
  /** The named key each key-socket connection is (opts.keySockets); absent for TCP. */
  const keySocketOf = new WeakMap<object, string>();
  /**
   * Who is asking. A named key wins when it matches, and is then the
   * request's consumer; otherwise the root key decides as it always has,
   * including the open-on-loopback default when no key is configured at all.
   * A revoked or expired named key is indistinguishable from a wrong one.
   */
  function resolveRequestAuth(req: IncomingMessage): RequestAuth {
    // A key socket names the key; no header can name another, or drop to the root key.
    const bound = keySocketOf.get(req.socket);
    if (bound !== undefined) {
      const key = keyStore ? keyStore.byName(bound) : null;
      if (!key) return { ok: false, key: null };
      keyStore!.touch(key);
      return { ok: true, key };
    }
    const provided = (req.headers['x-api-key'] as string | undefined)
      || (req.headers.authorization as string | undefined)?.replace(/^Bearer\s+/i, '');
    const key = keyStore ? keyStore.match(provided) : null;
    if (key) { keyStore!.touch(key); return { ok: true, key }; }
    // A `dk_` value that matched nothing is refused even on a proxy with no
    // root key (where an absent credential would pass): the client presented
    // a dario credential, and a revoked one must mean refused, not anonymous.
    if (keyStore && !apiKeyBuf && looksLikeNamedKey(provided)) return { ok: false, key: null };
    return { ok: authenticateRequest(req.headers, apiKeyBuf), key: null };
  }

  /**
   * A ChatGPT seat declined. Cool the SEAT, and the provider only once every
   * seat is cooling.
   *
   * One handler for every codex forward — both wire shapes and the
   * Claude-to-Codex fallback. It was two hand-copied copies, and that is
   * precisely how the native Responses path ended up cooling nothing while
   * the translated path cooled correctly: a third call site inherits this by
   * construction rather than by someone remembering to copy it.
   *
   * Closes over nothing per-request, which is what makes one copy possible.
   */
  const codexOnDecline = (d: CodexDecline): void => {
    // Cool the PROVIDER (is the codex lane usable at all) and the SEAT
    // that actually declined (which ChatGPT account said no, and for how
    // long). Before the seat half existed, selectCodexAccount returned the
    // alphabetically-first account every time, so one 429'd seat took the
    // whole lane down while its healthy peers sat unreachable.
    if (d.status !== 429) return;
    // A 429 is a SEAT-level condition, so cool the seat unconditionally.
    // The provider is only cooled once EVERY seat is cooling.
    //
    // Cooling the provider on any single 429 defeats the pool: the routing
    // gate short-circuits on canAttempt('codex'), so the next request never
    // reaches selectCodexAccount to find the healthy peer — the exact
    // single-seat outage this change exists to remove (caught in review of
    // #1288). Dropping provider cooling altogether is equally wrong the other
    // way: on a single-seat deployment nothing would fail fast, and every
    // request would re-hammer a seat already known to be limited instead of
    // falling through to Claude. All-seats-cooled is the condition that means
    // what the provider cool-down was always trying to say.
    noteCodexDecline(d.alias, d.retryAfterMs);
    void listActiveCodexAliases().then((aliases) => {
      // Decide and write in the SAME tick — see allAliasesCooled. An await
      // between the two lets a concurrent success clear a seat in the gap,
      // and the late write then cools a pool that has recovered.
      if (allAliasesCooled(aliases)) providerCooldowns.note('codex', d.retryAfterMs);
    }).catch(() => { /* a status read must never fail a request */ });
  };

  const writeUnavailableCodexRetry = (
    res: ServerResponse,
    shape: 'openai' | 'anthropic',
    decline: CodexDecline | null,
  ): number => {
    if (res.destroyed || res.writableEnded) return 499;
    const limited = decline?.status === 429;
    const status = limited ? 429 : 503;
    console.log(`[dario] codex retry unavailable; returning ${limited ? 429 : 503}`);
    const retryAfter = limited && decline.retryAfter && decline.retryAfterMs !== null
      ? { 'retry-after': decline.retryAfter }
      : {};
    const error = limited
      ? { type: 'rate_limit_error', message: 'The ChatGPT seat is rate-limited.' }
      : { type: 'upstream_unavailable', message: 'The ChatGPT backend is unavailable.' };
    res.writeHead(status, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, ...retryAfter });
    res.end(JSON.stringify(shape === 'anthropic' ? { type: 'error', error } : { error }));
    return status;
  };

  const writeExhaustedCodexRetry = (
    res: ServerResponse,
    shape: 'openai' | 'anthropic',
    decline: CodexDecline,
  ): true => {
    const status = writeUnavailableCodexRetry(res, shape, decline);
    decline.report?.(status);
    return true;
  };

  const retryCodexSeat = async (seat: CodexAccountCredentials): Promise<CodexAccountCredentials | null> => {
    const current = await validateCodexRetrySeat(seat);
    if (!current) console.log(`[dario] codex seat ${seat.alias} unavailable before retry; skipping`);
    return current;
  };

  /** What the row of a codex request needs from the request handler. */
  interface CodexReportContext {
    consumer: string | undefined;
    /** dario's request number for the row, the one its console line carries. */
    codexReq: number;
    method: string;
    urlPath: string;
    /** The model to file under when the seat named none. */
    model: string;
    isOpenAI: boolean;
    queueMs: number;
    arrivedAt: number;
    requestDepth: number;
    codexGuard: MidstreamGuard | null;
    continuationLeg: { continuation_depth: number; continuation_of?: number } | Record<string, never>;
    /** Served by the OpenAI API key (DARIO_CODEX_API_FALLBACK): metered, and not a seat. */
    paid?: boolean;
  }

  /**
   * The /analytics row, request-log line and usage lines of one codex request.
   *
   * ONE function for BOTH routes that reach a seat: the codex route (a client
   * asking for a GPT model) and the pool-exhausted fallback below. The fallback
   * route passed no reporter until 6.18.1, so a request it served left no row
   * anywhere: /analytics, the request log and the ledger all showed a drained
   * Claude pool and nothing of the subscription that answered in its place.
   * The seat's served count and its decline state move here with the row, so a
   * route cannot have one without the others.
   */
  const reportCodexOutcome = (o: CodexForwardOutcome, ctx: CodexReportContext): void => {
    const claim = ctx.paid ? CODEX_API_CLAIM : CODEX_CLAIM;
    if (!ctx.paid) {
      codexRequestCounts.set(o.alias, (codexRequestCounts.get(o.alias) ?? 0) + 1);
      // A seat that actually SERVED is not rate-limited. Keyed on a 2xx, never on
      // forwardToCodex returning true: that means "I wrote a response", which is
      // equally true when it wrote the upstream 429.
      if (o.status >= 200 && o.status < 300) {
        clearCodexDecline(o.alias);
        // And the login it was sent with works: a refresh failure on that login, or an older one, is over.
        if (o.sentWith) noteCodexSeatServed(o.alias, o.sentWith);
      }
    }
    analytics.record({
      timestamp: Date.now(),
      consumer: ctx.consumer,
      account: o.alias,
      model: o.model || ctx.model || 'codex',
      inputTokens: o.inputTokens, outputTokens: o.outputTokens,
      // Anthropic convention, like every other row: inputTokens is
      // net of the cached prefix, which sits in cacheReadTokens.
      cacheReadTokens: o.cacheReadTokens, cacheCreateTokens: o.cacheCreateTokens,
      // The backend's reasoning tokens, counted inside outputTokens exactly as
      // Claude's thinking is, so the ledger's thinking share covers both.
      thinkingTokens: o.reasoningTokens,
      // No Anthropic rate-limit headers on this path; the claim
      // names the engine: subscription billing, or the metered API key
      // the operator armed. The overage guard (#288) leaves both alone.
      claim, util5h: 0, util7d: 0, overageUtil: 0,
      latencyMs: o.latencyMs, status: o.status, isStream: o.stream, isOpenAI: ctx.isOpenAI,
      continuation: continuationOf(ctx.codexGuard, ctx.requestDepth),
      timing: { queueMs: ctx.queueMs, pacingMs: 0, upstreamTtfbMs: o.upstreamTtfbMs, upstreamMs: o.upstreamMs, totalMs: Math.max(0, Date.now() - ctx.arrivedAt) },
      cache: o.cache,
    });
    writeLogLine(logFileStream, {
      ts: new Date().toISOString(), req: ctx.codexReq,
      method: ctx.method, path: ctx.urlPath, model: o.model || ctx.model || undefined,
      status: o.status, latency_ms: o.latencyMs, in_tokens: o.inputTokens, out_tokens: o.outputTokens,
      cache_read: o.cacheReadTokens, cache_create: o.cacheCreateTokens,
      claim, bucket: ctx.paid ? 'api' : 'subscription', account: o.alias, consumer: ctx.consumer, stream: o.stream,
      ...(ctx.codexGuard?.outcome ? { continued: ctx.codexGuard.outcome, continued_by: ctx.codexGuard.continuedBy ?? undefined, continued_after: ctx.codexGuard.partialChars } : {}),
      ...ctx.continuationLeg,
      ...cacheLogFields(o.cache),
    });
    if (verbose) console.log(formatUsageLogLine(ctx.codexReq, {
      inputTokens: o.inputTokens, outputTokens: o.outputTokens,
      cacheReadTokens: o.cacheReadTokens, cacheCreateTokens: o.cacheCreateTokens,
    }, ctx.consumer));
    if (cacheTraceLines && o.cache) console.log(formatCacheTraceLine(ctx.codexReq, o.cache.key, o.cache, o, o.alias));
  };

  interface BackendReportContext {
    consumer: string | undefined;
    reqNo: number;
    method: string;
    urlPath: string;
    isOpenAI: boolean;
    queueMs: number;
    arrivedAt: number;
    continuationLeg: { continuation_depth: number; continuation_of?: number } | Record<string, never>;
  }

  /** The /analytics row, request-log line and usage line of one request an API-key backend took. One function for every route to one. */
  const reportBackendOutcome = (o: BackendOutcome, ctx: BackendReportContext): void => {
    // The client writes the name, and the ledger keeps it for good: a longer one is cut, for a backend that takes any.
    const model = `${o.backend.name}:${o.model.slice(0, LONGEST_FILED_MODEL)}`;
    const tokens = {
      inputTokens: o.used?.inputTokens ?? 0, outputTokens: o.used?.outputTokens ?? 0,
      cacheReadTokens: o.used?.cacheReadTokens ?? 0, cacheCreateTokens: o.used?.cacheCreateTokens ?? 0,
    };
    analytics.record({
      timestamp: Date.now(), consumer: ctx.consumer, account: o.backend.name, model, ...tokens,
      thinkingTokens: o.used?.reasoningTokens ?? 0, costUsd: o.costUsd,
      claim: BACKEND_CLAIM, util5h: 0, util7d: 0, overageUtil: 0,
      latencyMs: o.ms, status: o.status, isStream: o.stream, isOpenAI: ctx.isOpenAI,
      timing: { queueMs: ctx.queueMs, pacingMs: 0, upstreamTtfbMs: o.ttfbMs, upstreamMs: o.ms, totalMs: Math.max(0, Date.now() - ctx.arrivedAt) },
    });
    writeLogLine(logFileStream, {
      ts: new Date().toISOString(), req: ctx.reqNo, method: ctx.method, path: ctx.urlPath, model,
      status: o.status, latency_ms: o.ms, in_tokens: tokens.inputTokens, out_tokens: tokens.outputTokens,
      cache_read: tokens.cacheReadTokens, cache_create: tokens.cacheCreateTokens,
      cost_usd: o.costUsd, ...(o.used?.estimated ? { tokens_estimated: true } : {}),
      claim: BACKEND_CLAIM, bucket: 'api', account: o.backend.name, consumer: ctx.consumer, stream: o.stream,
      ...ctx.continuationLeg,
    });
    if (verbose) console.log(formatUsageLogLine(ctx.reqNo, tokens, ctx.consumer));
  };

  /** One request's way to an API-key backend: made in the request handler, which knows the key and its budget. */
  interface BackendRoute {
    /** The rung of a fallback chain this request may take, or null. */
    rung(chain: readonly string[]): ApiKeyRung | null;
    /** Sends a Chat Completions body that asks for `model`, or answers the client when the key's budget does not cover it. */
    send(backend: BackendCredentials, model: string, body: Buffer, headers?: Record<string, string>): Promise<void>;
  }

  /**
   * Serve a pool-exhausted request from the ChatGPT subscription (v6.0.0).
   *
   * Returns true when it answered, false when it declined — declining is
   * silent so the caller can fall through to the api-key backend and then to
   * the honest 429/503. It never manufactures a reason to fire: no codex
   * account, an unreadable one, or a `poolFallbackModel` that account does not
   * list all mean "not mine to serve".
   *
   * Works for BOTH wire shapes, which is the point: SDK-engine agents and Claude
   * Code speak Anthropic, and before v5.5.87 they had nowhere to fail over to
   * and simply went dark when the Claude pool filled. The substituted model is
   * announced on `x-dario-pool-fallback` exactly as the api-key path does —
   * a silently swapped model family is precisely the surprise this project
   * exists to avoid.
   */
  const tryCodexPoolFallback = async (
    req: IncomingMessage,
    res: ServerResponse,
    body: Buffer,
    fallbackModels: readonly string[],
    shape: 'openai' | 'anthropic',
    why: string,
    attempted: Set<string>,
    /** The request's queue wait and arrival, so the codex response carries the timing headers too. */
    timing: { queueMs: number; arrivedAt: number } | undefined,
    /**
     * Files the request the seat answered (reportCodexOutcome), under the
     * request number its console line carried. Required: a route that reaches
     * a seat without it serves GPT that nothing counts.
     */
    onDone: (outcome: CodexForwardOutcome, reqNo: number) => void,
    /**
     * The request's fallback policy (fallbackPolicy in the handler): a chain entry it refuses is never
     * served, and a rung with no entry it allows is no next option. Absent when the key names no models.
     */
    policy: FallbackPolicy | undefined,
    /** The API-key rung this request has in `fallbackModels`, or null. */
    backendRung: BackendRoute['rung'],
  ): Promise<boolean> => {
    const allows = policy?.allows;
    if (fallbackModels.length === 0) return false;
    // Only Anthropic counts tokens: a ChatGPT seat would answer a count_tokens
    // request with a generation. The caller answers with the pool's own verdict.
    if (resolveProxyTarget(req.url?.split('?')[0] ?? '', false)?.thin) return false;
    // Never a second codex attempt in the same request, and never one while it
    // is cooling from an earlier 429. This is the revisit the 20:13:40 log
    // sequence shows: codex -> claude -> codex, all inside request #267.
    if (!canAttempt('codex', attempted, providerCooldowns)) return false;
    if (!(await hasAnyCodexAccount().catch(() => false))) return false;
    // Sticky on the CONVERSATION, not on this fallback hop: a conversation
    // that reaches the subscription twice lands on the same seat both times,
    // so the second turn reads the prefix the first one paid to create.
    const stickyKey = codexKeyFor(req, codexStickyKeyForBody(body));
    const pick = await pickCodexAccount(undefined, { stickyKey }).catch(() => null);
    if (!pick) return false;
    const stored = pick.account;
    let seat: CodexAccountCredentials | null;
    try {
      seat = await getFreshCodexAccount(stored);
    } catch {
      return false;
    }

    // If an api-key backend could ALSO serve this request, let the subscription
    // decline a 429/5xx rather than answer with it, and report not-served so the
    // caller falls through to that backend.
    //
    // With NO next option and no peer, do not defer: the real upstream error is
    // more useful to the client than replacing it with a generic 503.
    // An armed credits rung is a next option on both wire shapes.
    // Under a key's allowlist a rung counts only when it holds an entry the key allows: otherwise this
    // seat would decline its own 429 for a rung that then sends nothing.
    const hasNextOption = (shape === 'openai' && backendRung(fallbackModels) !== null)
      || (creditsApiKey.length > 0 && (policy
        ? pickCreditsTarget(fallbackModels, getCachedBases(), (m) => resolveClaudeAlias(applyModelAlias(m, modelAliases) ?? m), policy.credits) !== null
        : creditsEntries(fallbackModels).length > 0));

    // The next seat that could serve one of these fallback models, excluding
    // everything already tried. `peek` is the cached read, so the scan costs no
    // upstream call; a seat whose model list is unknown is still worth a try.
    //
    // Scans rather than testing one candidate: with mixed model availability
    // across seats, the alphabetically-next peer may be the one that lists none
    // of the fallback models while a later one lists one. A model the request's
    // key does not allow counts as not listed, the same test the pick below uses.
    // Under an allowlist a peer whose list is not cached yet is read now: an
    // unknown list would make this seat decline its own 429 for a peer that may
    // hold nothing the key allows.
    const nextFallbackPeer = async (tried: ReadonlySet<string>): Promise<CodexAccountCredentials | null> => {
      const skipped = new Set(tried);
      for (;;) {
        const candidate = await selectCodexAccountExcluding(skipped).catch(() => null);
        if (!candidate) return null;
        let peerSlugs = peekCodexModelSlugs(candidate.alias);
        if (!peerSlugs && allows) {
          const fresh = await retryCodexSeat(candidate);
          peerSlugs = fresh ? await getCodexModelSlugs(fresh).catch(() => null) : null;
          if (fresh && peerSlugs?.length && pickCodexFallback(fallbackModels, peerSlugs, allows)) return fresh;
        } else if (!peerSlugs || pickCodexFallback(fallbackModels, peerSlugs, allows)) {
          return candidate;
        }
        skipped.add(candidate.alias);
      }
    };

    // Mid-flight seat failover on the CLAUDE-TO-CODEX route, the same as the
    // primary Codex route has. Without it this route selected one seat and
    // stopped: a 429 from that seat was written to the client while a healthy
    // peer sat unused, so the pool helped every route except this one (caught
    // in review of #1288). The fallback model is re-picked per seat because
    // pickCodexFallback reads that SEAT's slugs — peers need not list the same
    // model, and the one that answers may answer as a different one.
    //
    // Terminates by construction: every pass adds a seat to `tried`, and
    // nextFallbackPeer never returns one already in it.
    const tried = new Set<string>();
    let served = false;
    let firstAttemptAlias: string | undefined;
    let decline: CodexDecline | null = null;
    const captureDecline = (info: CodexDecline): void => {
      decline = info;
      codexOnDecline(info);
    };
    while (seat) {
      tried.add(seat.alias);
      const initialAlias = firstAttemptAlias;
      if (initialAlias !== undefined) {
        const current = await retryCodexSeat(seat);
        if (!current) { seat = await nextFallbackPeer(tried); continue; }
        seat = current;
      }
      const slugs = await getCodexModelSlugs(seat).catch(() => [] as string[]);
      const fallbackPick = pickCodexFallback(fallbackModels, slugs, allows);
      const peer = await nextFallbackPeer(tried);
      if (!fallbackPick) {
        seat = peer && initialAlias === undefined ? await getFreshCodexAccount(peer).catch(() => peer) : peer;
        continue;
      }
      const fallbackModel = fallbackPick.model;
      const fallbackBody = buildPoolFallbackBody(body, fallbackModel);
      if (!fallbackBody) return false;
      if (allows) { const w = wireModelOf(fallbackBody); if (w.length === 0 || !allows(w)) return false; }
      if (initialAlias !== undefined) {
        const current = await retryCodexSeat(seat);
        if (!current) { seat = peer; continue; }
        seat = current;
        console.log(`[dario] retrying codex fallback on ${seat.alias} (started on ${initialAlias})`);
      }
      // Asked again here because a pause can land between the pick and the send.
      if (initialAlias === undefined && await isCodexSeatPaused(seat.alias)) { seat = peer; continue; }
      firstAttemptAlias ??= seat.alias;
      const priorDecline = decline;
      let retryAuthUnavailable = false;
      const acceptedAlias = seat.alias;
      decline = null;
      const reqNo = requestCount;
      console.log(`[dario] #${reqNo} ${why} → codex account ${seat.alias} as ${fallbackModel}`);
      requestCount++;
      // Marked only once an attempt is actually being made. Marking it before
      // the guards above would tell the rest of the request that codex had been
      // tried when it had not, suppressing a later legitimate attempt.
      attempted.add('codex');
      served = await forwardToCodex(
        req, res, fallbackBody, seat, corsOrigin,
        { ...SECURITY_HEADERS, 'x-dario-pool-fallback': fallbackModel },
        upstreamTimeoutMs, verbose, shape, fetch, hasNextOption || peer !== null,
        // The row files under the model the seat served as; the substituted
        // one when the seat named none. The client's own model is the Claude
        // one, which this request never reached.
        (o) => onDone({ ...o, model: o.model || fallbackModel }, reqNo),
        captureDecline,
        // The mirror of the Claude side (dario#1161): an operator who writes
        // `--pool-fallback=gpt-5.6-terra:high` is choosing the effort the
        // failover runs at, so the entry's own suffix reaches the request rather
        // than the failover quietly running at the backend default.
        effortForCodex(fallbackPick.effort),
        undefined,
        timing,
        undefined,
        initialAlias !== undefined ? {
          onAuthUnavailable: () => {
            retryAuthUnavailable = true;
            return writeUnavailableCodexRetry(res, shape, priorDecline);
          },
          onAccepted: () => rebindCodexStickyIfUnchanged(stickyKey, pick.stickyRevision, acceptedAlias),
        } : undefined,
      );
      if (retryAuthUnavailable) return true;
      if (served) break;
      seat = peer;
    }
    if (!served && !hasNextOption && decline) return writeExhaustedCodexRetry(res, shape, decline);
    if (served) {
      providerCooldowns.clear('codex');
    }
    return served;
  };

  /**
   * Mid-flight 429, no peer account left to retry — the pool is genuinely
   * exhausted mid-request, not just at selection. Tries every fallback in
   * order (subscription, then api-key backend) and returns true once one has
   * written the response; false means nothing could serve it and the caller
   * writes its own honest 429.
   *
   * A SINGLE function for BOTH mid-flight 429 sites in the request handler
   * (the non-passthrough recovery-loop path and the general/passthrough
   * path), by design. Those two sites used to carry independent, hand-copied
   * versions of this logic, and v6.0.0 wired the fallback into only ONE of
   * them. The other kept returning the raw upstream 429 — and that unwired
   * site is the one reached by every non-passthrough request, i.e. everything
   * except a literal Claude Code CLI session, SDK-engine clients included.
   * That is what left the whole fleet unable to fail over during the live
   * outage on 2026-08-30 while `dario doctor` reported failover armed.
   *
   * One function reachable from both call sites is what makes that class of
   * bug structurally impossible to reintroduce: a future third call site gets
   * this by construction, not by remembering to copy six lines correctly.
   */
  const attemptPoolFallbackOn429 = async (
    req: IncomingMessage,
    res: ServerResponse,
    body: Buffer,
    isOpenAI: boolean,
    attempted: Set<string>,
    timing: { queueMs: number; arrivedAt: number } | undefined,
    /** Files a request the subscription served; see tryCodexPoolFallback. */
    onDone: (outcome: CodexForwardOutcome, reqNo: number) => void,
    /**
     * Re-arm THIS request on the credits rung (credits-rung.ts): returns true
     * once the request is re-pointed at the key, and the caller re-enters its
     * dispatch loop. Absent on a site that cannot re-dispatch.
     */
    armCredits: (() => boolean) | undefined,
    /** The request's fallback policy; see tryCodexPoolFallback. The credits rung takes it through armCredits. */
    policy: FallbackPolicy | undefined,
    /** The way to the API-key rung, for this request and its key. */
    backendRoute: BackendRoute,
  ): Promise<'served' | 'credits' | 'none'> => {
    const allows = policy?.allows;
    const chain = selectPoolFallbackForBody(body);
    if (await tryCodexPoolFallback(
      req, res, body, chain,
      isOpenAI ? 'openai' : 'anthropic',
      'pool exhausted mid-flight (429, no peer)',
      attempted,
      timing,
      onDone,
      policy,
      backendRoute.rung,
    )) {
      return 'served';
    }
    // The metered rungs, in the chain's own order. The credits rung is never
    // asked twice in one request: a 429 from the key falls through to the
    // openai-compat backend or to the honest 429.
    const rung = backendRoute.rung(chain);
    const creditsFirst = creditsFirstIn(chain, rung, policy, (m) => resolveClaudeAlias(applyModelAlias(m, modelAliases) ?? m));
    const tryCredits = (): boolean => armCredits !== undefined && !attempted.has('credits') && armCredits();
    if (creditsFirst && tryCredits()) return 'credits';
    if (isOpenAI && rung) {
      const fallbackBody = buildPoolFallbackBody(body, rung.model);
      const fallbackWire = fallbackBody !== null && allows ? wireModelOf(fallbackBody) : '';
      const sendable = fallbackBody !== null && (!allows || (fallbackWire.length > 0 && allows(fallbackWire)));
      if (fallbackBody && sendable) {
        console.log(`[dario] #${requestCount} pool exhausted mid-flight (429, no peer) → ${rung.backend.name} as ${rung.model}`);
        await backendRoute.send(rung.backend, rung.model, fallbackBody, { 'x-dario-pool-fallback': rung.model });
        return 'served';
      }
    }
    if (!creditsFirst && tryCredits()) return 'credits';
    return 'none';
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // The request's first stamp (src/timing.ts): every split below is
    // measured from here, before any parsing, auth or queueing.
    const arrivedAt = Date.now();

    // Strip query parameters for endpoint matching
    const urlPath = req.url?.split('?')[0] ?? '';

    // A key socket's request is its bound key's or it is refused, on every
    // route: no header (root key, analytics token, admin token) grants a
    // socket caller anything its key does not. An unusable bound key is a 401
    // here, before any route can answer; the admin API and seat pins, which
    // authenticate by their own token, are not served on a key socket.
    const socketKey = keySocketOf.get(req.socket);
    if (socketKey !== undefined) {
      if (!keyStore?.byName(socketKey)) {
        // One line per refused request, without -v, with the source, as at the
        // auth gate below. Never the key value.
        console.error(`[dario] 401 rejected (key socket: named key "${socketKey}" unknown, revoked or expired): ${req.method} ${urlPath}; ${describeAuthRejectSource(req.headers, req.socket?.remoteAddress)}`);
        res.writeHead(401, JSON_HEADERS);
        res.end(ERR_UNAUTH);
        return;
      }
      if (urlPath.startsWith('/admin/') || req.headers[SEAT_PIN_HEADER] !== undefined) {
        res.writeHead(403, JSON_HEADERS);
        res.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', message: 'the admin API and seat pins are not served on a key socket' } }));
        return;
      }
    }

    // CORS preflight, after the key-socket gate so a socket's unusable key
    // refuses it like any other request.
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS_HEADERS); res.end(); return; }

    // Browser request guard (browser-guard.ts), ahead of every route: a web
    // page must not spend the subscription, clear the overage halt or read
    // /accounts through a proxy that serves an absent credential. The
    // cross-origin check judges only requests carrying Origin or
    // Sec-Fetch-Site. The Host check covers every request to an unkeyed proxy,
    // because a rebound page's GET carries neither. A key socket is
    // unreachable from a browser.
    if (socketKey === undefined) {
      const refusal = isBrowserRequest(req.headers) && !isCrossOriginAllowed(req.method, req.headers, trustedOrigins)
        ? 'cross-origin'
        : (!apiKeyBuf && !isHostAllowed(req.headers, hostNames)) ? 'host' : null;
      if (refusal) {
        if (verbose) {
          console.error(refusal === 'cross-origin'
            ? `[dario] 403 refused (cross-origin browser request, Origin ${req.headers.origin ?? '-'}, Sec-Fetch-Site ${req.headers['sec-fetch-site'] ?? '-'}): ${req.method} ${urlPath}`
            : `[dario] 403 refused (Host ${req.headers.host ?? '-'} on a proxy without DARIO_API_KEY): ${req.method} ${urlPath}`);
        }
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 403, reject: refusal,
        });
        res.writeHead(403, JSON_HEADERS);
        res.end(refusal === 'cross-origin' ? ERR_CROSS_ORIGIN : ERR_HOST);
        return;
      }
    }

    // Liveness probe — always 200 while the HTTP server is accepting requests,
    // deliberately decoupled from OAuth state. Docker's healthcheck (and the
    // autoheal watchdog that keys on it) points HERE, not /health: a broken or
    // expired refresh token makes /health return 503, but a container restart
    // cannot mint a new token, so restarting on that is a pointless loop (one
    // shared-refresh-family outage thrashed dario for 4h+ this way). Readiness —
    // the 503-on-broken-OAuth verdict that uptime monitors and
    // `depends_on: service_healthy` need — stays on /health.
    if (urlPath === '/livez') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    // Health check
    //
    // Returns HTTP 503 when OAuth is in a state that will cause every upstream
    // call to fail: refresh has failed N consecutive times ('broken'), or the
    // access token is expired with no usable refresh path. Docker healthchecks
    // and dependent services (`depends_on: service_healthy`) need this to
    // react instead of cheerfully passing while every /v1/messages 401s.
    if (urlPath === '/health' || urlPath === '/') {
      const s = await currentStatus();
      // Disclose OAuth internals only to trusted callers (#642). This used to
      // key on the presence of the client-suppliable `cf-ray` header and failed
      // OPEN — a direct non-tunnel caller omits it and got the full internal
      // view. Now: authenticated, OR bare loopback that did not arrive via CF.
      const viaCfRay = req.headers['cf-ray'] !== undefined;
      const includeInternal = shouldDiscloseHealthInternals({
        // On a key socket the caller is its named key, never the root key.
        authenticated: socketKey === undefined && authenticateRequest(req.headers, apiKeyBuf),
        // Without this, `authenticated` is vacuously true on an unkeyed proxy
        // and the tunnel check below is never reached — see the gate's docs.
        keyConfigured: apiKeyBuf !== null,
        loopback: isLoopbackAddr(req.socket?.remoteAddress),
        viaCfRay,
      });
      // Opt-in serving probe (#905). A real upstream round-trip costs a real
      // (tiny) billed request, so it runs only when explicitly asked for and
      // only for callers that clear shouldRunServingProbe — which is stricter
      // than the disclosure gate on purpose (see its docstring: an unkeyed
      // dario authenticates everyone, which must not turn `?probe=1` into a
      // spend button for the public internet). Cached and single-flighted
      // inside getServingProbe, so a monitor polling every second still costs
      // at most one probe per TTL.
      const wantsProbe = shouldRunServingProbe({
        requested: probeRequested(req.url),
        discloseInternals: includeInternal,
        viaCfRay,
      });
      const probe = wantsProbe
        ? await getServingProbe({
            fetchImpl: upstreamFetch,
            getToken: catalogDeps.getToken,
            upstreamApiKey: upstreamApiKey || undefined,
          })
        : undefined;
      const grantNow = Date.now();
      const grantAges = pool.all().map((a) => ({ alias: a.alias, age: grantAge(a.grantedAt, grantNow) }));
      const refreshGrant = grantAges.length === 0 ? undefined : {
        level: worstGrantLevel(grantAges.map((g) => g.age.level)),
        oldestAgeDays: grantAges.reduce<number | null>((m, g) => g.age.ageDays === null ? m : Math.max(m ?? -1, g.age.ageDays), null),
        daysToWall: grantAges.reduce<number | null>((m, g) => g.age.daysToWall === null ? m : Math.min(m ?? Number.MAX_SAFE_INTEGER, g.age.daysToWall), null),
        seats: Object.fromEntries(grantAges.map((g) => [g.alias, g.age.level])),
      };
      const { httpStatus, body } = buildHealthResponse(
        {
          ...s,
          ...(refreshGrant ? { refreshGrant } : {}),
          version: darioVersion(),
          upstreamApiKeyMode: !!upstreamApiKey,
          // --no-claude-auth: the empty Claude pool is deliberate — but only a
          // present Codex account is evidence something serves. Same presence
          // check the codex router asks per request (#1138), so an account
          // added or removed mid-run is reflected without a restart. Skipped
          // entirely outside that mode so the Claude path never stats the dir.
          codexServes: opts.noClaudeAuth === true && await hasAnyCodexAccount(),
          // With no Claude seat loaded, the saved backends are what serves.
          backendServes: pool.size === 0 && reachable.length > 0,
          ...(probe ? { probe } : {}),
          // pool.size === 0 is single-account mode (session-id registry drives
          // the SESSION_ID slot); a loaded pool routes via sticky bindings.
          sessions: pool.size === 0
            ? { mode: 'single', active: sessionRegistry.size() }
            : { mode: 'pool', stickyBindings: pool.stickyCount() },
          // Concurrency-slot visibility (dario#905): active pinned at
          // maxConcurrent with queued > 0 is the slot-exhaustion signature.
          queue: queue.snapshot(),
        },
        requestCount,
        includeInternal,
      );
      res.writeHead(httpStatus, JSON_HEADERS);
      res.end(JSON.stringify(body));
      return;
    }

    // Admin API (#599) — self-authenticating with the admin token, mounted
    // BEFORE the DARIO_API_KEY gate so it requires its own token even on
    // loopback (where the proxy key is otherwise optional). handleAdminRequest
    // only acts on its own routes (/admin/login/*, /admin/accounts) and returns
    // false otherwise, so the pre-existing /admin/resume + the key gate below
    // still apply unchanged.
    if (adminEnabled && urlPath.startsWith('/admin/')) {
      const handled = await handleAdminRequest(req, res, urlPath, {
        adminTokenBuf,
        // Named keys over HTTP (dario#1318): the same file `dario keys` edits,
        // through the store the live proxy authenticates from, so a key made
        // here works on the next request.
        keys: keyStore,
        // Logins started and not yet completed ride the shared registry's
        // service, so a login started on one replica completes on another.
        sharedLogins: accountSync ?? codexAccountSync,
        onCodexAccountsChanged: async () => {
          // A ChatGPT seat came or went over HTTP (dario#1009): forget the
          // "no codex account" answer so the next request routes to it.
          resetCodexPresenceCache();
          // Publish the change now rather than at the next interval.
          if (codexAccountSync) void codexAccountSync.syncOnce();
          if (verbose) console.log('[dario] admin: codex accounts changed — re-read on the next request');
        },
        onAccountsChanged: async () => {
          // Hot-reload the live pool from disk so accounts added / removed via
          // the admin API take effect immediately — no proxy restart (#599).
          // Awaited by handleAdminRequest before it responds, so the account is
          // already routable by the time the client sees the 200.
          try {
            const size = reconcilePoolAccounts(pool, await loadAllAccounts());
            if (verbose) console.log(`[dario] admin: pool hot-reloaded — ${size} account${size === 1 ? '' : 's'}`);
            // The startup prewarm was skipped (or failed) while the pool was
            // empty; now that a bearer exists, refetch past the failed-fetch
            // backoff so /v1/models upgrades from the baked list without
            // waiting out the retry window (#636).
            if (size > 0) retryModelCatalogNow(catalogDeps);
            // Publish the change now rather than at the next interval; each
            // peer applies it on its own next sync.
            if (accountSync) void accountSync.syncOnce();
          } catch (err) {
            console.error(`[dario] admin: pool hot-reload failed: ${err instanceof Error ? err.message : err}`);
          }
        },
        // Live per-account status so GET /admin/accounts reports headroom, not
        // just persisted metadata — the same snapshot GET /accounts exposes.
        poolStatus: () => {
          const snapNow = Date.now();
          const peers = accountPeers(pool.all());
          const snap = new Map<string, AdminAccountLive>();
          for (const a of pool.all()) {
            snap.set(a.alias, {
              util5h: a.rateLimit.util5h,
              util7d: a.rateLimit.util7d,
              ...(a.rateLimit.has5h !== undefined ? { has5hWindow: a.rateLimit.has5h } : {}),
              // Same freshness fields GET /accounts exposes (#1032) — this
              // surface documents itself as reporting the same snapshot, so it
              // must not be the one place a stale reading still looks current.
              ...utilFreshness(a.rateLimit, snapNow),
              ...rateLimitWindow(a.rateLimit, snapNow),
              ...weeklyWindow(a.rateLimit, snapNow),
              claim: a.rateLimit.claim,
              status: reportedAccountStatus(a, snapNow),
              action: accountAction(a, snapNow),
              requestCount: a.requestCount,
              rejectedCount: a.rejectedCount,
              lastRejectedAt: a.lastRejectedAt ?? null,
              parkedBuckets: activeParkedBuckets(a.rateLimit, snapNow),
              organizationId: a.organizationId ?? null,
              sharesWindowWith: peers.get(a.alias) ?? [],
              sameAccountAs: peers.get(a.alias) ?? [],
              accountId: a.accountId ?? null,
              accountEmail: maskEmail(a.accountEmail),
              rateLimitTier: a.rateLimitTier ?? null,
              seatTier: a.seatTier ?? null,
              readingFrom: a.adoptedFrom ?? null,
              // Raw streak, not just the cooldown boolean: a single 401 also
              // shows `auth-cooldown` for 60s, indistinguishable from a
              // genuinely dead refresh token by that field alone. The magnitude
              // is what /admin/login/start-needed filters on (#913).
              consecutiveAuthFailures: a.consecutiveAuthFailures,
            });
          }
          return snap;
        },
        // Audit trail for admin activity. Console always (headless operators
        // read container stdout; the JSON log file is opt-in), plus a structured
        // line when --log-file / DARIO_LOG_FILE is set.
        audit: (e: AdminAuditEvent) => {
          const detail = e.detail ? ` detail=${e.detail}` : '';
          const target = e.key ? `key=${e.key}` : `alias=${e.alias ?? '-'}`;
          const line = `[dario] admin-audit: ${e.action} ${target} ok=${e.ok} status=${e.status} from=${e.remote ?? '-'}${detail}`;
          if (e.ok) console.log(line); else console.warn(line);
          writeLogLine(logFileStream, {
            ts: new Date().toISOString(),
            req: 0,
            method: req.method ?? '',
            path: urlPath,
            status: e.status,
            event: `admin.${e.action}`,
            account: e.alias,
            key: e.key,
            reject: e.ok ? undefined : 'admin-auth',
          });
        },
        // Token-bucket gate (#620). 0 = allowed (token consumed); >0 = throttled,
        // the ms to wait. Off switch short-circuits to always-allowed.
        rateLimit: (category: 'auth' | 'mutation'): number => {
          if (adminRateLimitOff) return 0;
          const bucket = category === 'auth' ? adminAuthBucket : adminMutationBucket;
          return bucket.tryRemove() ? 0 : bucket.retryAfterMs();
        },
      });
      if (handled) return;
    }

    // The dashboard page carries no data, so it needs no credential: it asks
    // for the token, then reads /analytics, /accounts, /codex, /health, the
    // ledger and the keys with it and tails /analytics/stream (donuts.ts).
    if (urlPath === '/analytics/ui' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
      res.end(analyticsUiPage());
      return;
    }

    // Transcripts hold what people wrote, so this route answers to its own token
    // and to nothing else: not the root key, not a named key, not the analytics
    // token, and never over a key socket. It sits ahead of the request auth so
    // that none of those can reach it by falling through.
    if (urlPath === '/analytics/transcripts') {
      if (!transcriptTokenBuf) {
        res.writeHead(404, JSON_HEADERS);
        res.end(JSON.stringify({ error: 'transcripts disabled', hint: 'start with --transcript-token=<secret> / DARIO_TRANSCRIPT_TOKEN' }));
        return;
      }
      if (req.method !== 'GET' || keySocketOf.has(req.socket) || !authenticateRequest(req.headers, transcriptTokenBuf)) {
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 401, reject: 'auth',
        });
        res.writeHead(401, JSON_HEADERS);
        res.end(ERR_UNAUTH);
        return;
      }
      try {
        const page = await readTranscripts(undefined, parseTranscriptQuery(req.url ?? '/').after);
        res.writeHead(200, JSON_HEADERS);
        res.end(JSON.stringify(page));
      } catch (err) {
        console.error(`[dario] transcript read failed: ${sanitizeError(err)}`);
        res.writeHead(500, JSON_HEADERS);
        res.end(JSON.stringify({ error: 'transcripts unreadable' }));
      }
      return;
    }

    // Read-only analytics token: accepted on the read-only surfaces only, and
    // only over TCP: on a key socket the bound key decides, so no header can
    // stand in for one that is unusable. Anything else falls through to the
    // normal request auth below.
    const analyticsRead = isAnalyticsReadPath(urlPath) && req.method === 'GET';
    const requestAuth = (analyticsRead && analyticsTokenBuf && !keySocketOf.has(req.socket) && authenticateRequest(req.headers, analyticsTokenBuf))
      ? { ok: true, key: null } as RequestAuth
      : resolveRequestAuth(req);
    // A named key's model allowlist (dario#1318) holds for the model a request is SERVED as, not only
    // the one it names. Every fallback below picks only among the models it allows: the pool chain in
    // both directions, the credits rung, the openai-compat backend, a continuation and the family
    // fallback. With none allowed the request gets what it would get with no fallback configured.
    // Undefined when neither the key nor a carried list names models: then no fallback candidate is
    // filtered.
    // A request dario sent back through its own front door (KEY_MODELS_HEADER) carries the allowlist
    // of the key the client used; a request on a named key with an allowlist keeps its own.
    const policyModels: readonly string[] | null = requestAuth.ok && requestAuth.key?.models?.length
      ? requestAuth.key.models
      : requestAuth.ok ? parseKeyModelsHeader(req.headers[KEY_MODELS_HEADER]) : null;
    // What the key's daily budget caps; null without one.
    const keyBudgetCap: 'usd' | 'tokens' | null = !requestAuth.ok || !requestAuth.key?.budget ? null : requestAuth.key.budget.usdPerDay !== undefined ? 'usd' : 'tokens';
    // A request dario sends again by itself, for a key with such a budget: it comes with the root key and holds nothing.
    const budgetReplay = requestAuth.ok && !requestAuth.key?.budget && req.headers[KEY_BUDGET_HEADER] !== undefined;
    const keyFallbackAllows: ModelAllows | undefined = policyModels
      ? (model: string) => policyModels.length > 0 && keyAllowsModel({ models: [...policyModels] }, model)
      : undefined;
    // Each rung judged as the model it would send: a Claude pool target after the server's
    // --model / --fast-model override and the long-context label strip (as dispatch applies them),
    // a credits target without the label thinCreditsBody strips.
    // openaiToAnthropic hands a chat body with no `messages` back as it came, the server's override
    // unapplied, so a Claude target goes up as itself there. Judged once, from the body as it was
    // received (set where it is read), and only when a fallback asks.
    let receivedBody: Buffer | null = null;
    let overrideReachesMemo: boolean | null = null;
    const overrideReaches = (): boolean => {
      if (overrideReachesMemo !== null) return overrideReachesMemo;
      let reaches = true;
      if (isOpenAI && receivedBody) {
        try {
          const b = JSON.parse(receivedBody.toString()) as unknown;
          reaches = !(b !== null && typeof b === 'object' && !Array.isArray(b) && !(b as { messages?: unknown }).messages);
        } catch { reaches = true; }
      }
      overrideReachesMemo = reaches;
      return reaches;
    };
    const keyFallbackPolicy: FallbackPolicy | undefined = keyFallbackAllows
      ? {
          allows: keyFallbackAllows,
          // Dispatch strips the `[1m]` label everywhere but a passthrough /v1/messages request.
          claude: (m: string) => {
            const wire = (overrideReaches() ? selectModelOverride(m, modelOverride, fastModelOverride) : null) ?? m;
            return keyFallbackAllows(!passthrough || isCountTokens ? stripContext1mTag(wire) : wire);
          },
          credits: (m: string) => keyFallbackAllows(stripContext1mTag(m)),
        }
      : undefined;
    // The key's policy, unless the Claude-Code-only guard let this request
    // through on an exemption that holds only on Anthropic: then nothing is
    // allowed (set where the guard decides).
    let fallbackAllows: ModelAllows | undefined = keyFallbackAllows;
    let fallbackPolicy: FallbackPolicy | undefined = keyFallbackPolicy;
    if (!requestAuth.ok) {
      // Silent auth rejects are hard to diagnose when a client's config does
      // not quite match what dario expects (dario#97), and a reject with no
      // source is hard to attribute at all: the request log line below keeps
      // the method and path and nothing about the caller. One line per reject,
      // always, with the reason and the source (peer address, user-agent, the
      // Access user when a gate stamped one), never a key value. It is one
      // line per request the log file already records, so it floods no more
      // than that file does. A `dk_` value that did not match is a named key
      // that is unknown, revoked or expired: the three are one case on purpose.
      const provided = (req.headers['x-api-key'] as string | undefined) || (req.headers.authorization as string | undefined)?.replace(/^Bearer\s+/i, '');
      const boundKey = keySocketOf.get(req.socket);
      const source = describeAuthRejectSource(req.headers, req.socket?.remoteAddress);
      console.error(boundKey !== undefined
        ? `[dario] #${requestCount} 401 rejected (key socket: named key "${boundKey}" unknown, revoked or expired): ${source}`
        : `[dario] #${requestCount} 401 rejected (${looksLikeNamedKey(provided) ? 'named key unknown, revoked or expired' : 'DARIO_API_KEY mismatch'}): ${describeAuthReject(req.headers)}; ${source}`);
      writeLogLine(logFileStream, {
        ts: new Date().toISOString(), req: requestCount,
        method: req.method ?? '', path: urlPath, status: 401, reject: 'auth',
      });
      res.writeHead(401, JSON_HEADERS);
      res.end(ERR_UNAUTH);
      return;
    }
    const keySeat = requestAuth.key ? requestAuth.key.seat : carriedKeySeat(req.headers[KEY_SEAT_HEADER]);
    if (keySeat) keySeats.set(req, keySeat);

    // Status endpoint
    if (urlPath === '/status') {
      const s = await currentStatus();
      // Version for auto-update checks (#640) — /status is key-gated (loopback
      // or DARIO_API_KEY), so no public-disclosure concern like /health has.
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({
        version: darioVersion(),
        ...s,
        // The routing the running process uses — the only surface that can
        // report a --pool-strategy flag (doctor and `accounts list` read env
        // and config). null with no pool.
        pool: pool.size > 0 ? {
          strategy: pool.strategy,
          headroomFloor: pool.headroomFloor,
          headroomFloor5h: pool.headroomFloors.fiveHour,
          headroomFloor7d: pool.headroomFloors.sevenDay,
          accounts: pool.size,
        } : null,
      }));
      return;
    }

    // Pool status endpoint — shows loaded accounts, headroom, and the
    // account that would be selected next. Read-only; mutation flows through
    // the `dario accounts` CLI, not HTTP.
    if (urlPath === '/accounts' && req.method === 'GET') {
      const now = Date.now();
      const peers = accountPeers(pool.all());
      const accounts = pool.all().map(a => {
        const inCooldown = isInAuthCooldown(a, now);
        const cooldownMs = inCooldown && a.lastAuthFailureAt
          ? Math.max(0, authCooldownMs(a.consecutiveAuthFailures) - (now - a.lastAuthFailureAt))
          : 0;
        // Freshness of the utilisation reading (#1032). util5h/util7d are a
        // SNAPSHOT of the last response this account served — they do not tick
        // on their own. While an account is parked (rejected, or in auth
        // cooldown) nothing refreshes them, so they stay frozen at whatever
        // they read at the moment it was parked, and a consumer sees "5-hour
        // window full" for an account that has since reset and is free.
        //
        // The pool does return parked accounts to service on its own and the
        // value corrects itself the moment it does, so this is a reporting
        // problem, not a routing one: nothing downstream could tell a current
        // reading from one frozen minutes ago, because the payload carried no
        // timestamp at all. `updatedAt` was already on the snapshot; it was
        // simply never surfaced. null means "never observed" (no response has
        // been served on this account yet) rather than "observed at epoch 0".
        const grant = grantAge(a.grantedAt, now);
        return {
          alias: a.alias,
          util5h: a.rateLimit.util5h,
          util7d: a.rateLimit.util7d,
          // false: the seat has no five-hour window, so util5h 0 is not "unused"
          // (a verified Ultra account, dario#1893). Absent until a response says.
          ...(a.rateLimit.has5h !== undefined ? { has5hWindow: a.rateLimit.has5h } : {}),
          ...utilFreshness(a.rateLimit, now),
          // When that window rolls (dario#1244): for a rejected seat, when
          // the rejection lifts. Milliseconds, like expiresInMs.
          ...rateLimitWindow(a.rateLimit, now),
          // When the seat's 7-day window rolls, which the line above says only
          // when the week is the representative claim (dario#2000).
          ...weeklyWindow(a.rateLimit, now),
          claim: a.rateLimit.claim,
          status: reportedAccountStatus(a, now),
          // The one-word next step: none · wait · regrant (dario#1244).
          action: accountAction(a, now),
          requestCount: a.requestCount,
          // 429s answered — the attempts requestCount does not count, so a
          // parked seat no longer reads as one that was never called.
          rejectedCount: a.rejectedCount,
          lastRejectedAt: a.lastRejectedAt ?? null,
          // Per-model buckets keeping their families off this seat while the
          // seat itself still serves (`7d_oi` → fable on a Pro seat whose
          // included overage is spent). Empty when nothing is parked that way.
          parkedBuckets: activeParkedBuckets(a.rateLimit, now),
          // Which organization the token belongs to, who the token IS (OAuth
          // account uuid, masked email), and which other seats are the same
          // account — one subscription under several aliases (dario#1244,
          // #1263: identity, not a shared reset second).
          organizationId: a.organizationId ?? null,
          sharesWindowWith: peers.get(a.alias) ?? [],
          sameAccountAs: peers.get(a.alias) ?? [],
          accountId: a.accountId ?? null,
          accountEmail: maskEmail(a.accountEmail),
          rateLimitTier: a.rateLimitTier ?? null,
          seatTier: a.seatTier ?? null,
          // Whose reading this is: a peer instance's id (shared pool state)
          // or null for this instance's own.
          readingFrom: a.adoptedFrom ?? null,
          expiresInMs: Math.max(0, a.expiresAt - now),
          // Refresh-token grant age (refresh-grant.ts): the wall a token
          // refresh cannot move. null fields = grant date unknown.
          grantedAt: a.grantedAt ?? null,
          grantAgeDays: grant.ageDays,
          grantLevel: grant.level,
          refreshWallAt: grant.wallAt,
          daysToWall: grant.daysToWall,
          ...(inCooldown
            ? {
                lastAuthFailureAt: a.lastAuthFailureAt,
                consecutiveAuthFailures: a.consecutiveAuthFailures,
                cooldownMs,
              }
            : {}),
        };
      });
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({
        mode: 'pool',
        ...pool.status(),
        stickyBindings: pool.stickyCount(),
        // Accounts the pool really has: each identified account once, each
        // not-yet-identified seat as its own. `distinctWindows` keeps its name
        // for readers of the older payload; an account is its windows.
        distinctWindows: distinctAccounts(pool.all()),
        distinctAccounts: distinctAccounts(pool.all()),
        // Shared pool state (pool-sync.ts) — null when off.
        sharedState: poolSync ? poolSync.status() : null,
        // Shared account registry (account-sync.ts), null when off.
        sharedAccounts: accountSync ? accountSync.status() : null,
        sharedCodexAccounts: codexAccountSync ? codexAccountSync.status() : null,
        accounts,
      }));
      return;
    }

    // Every seat's windows in one shape, Claude and Codex, with a weekly pace
    // where the reading supports one (usage-report.ts, dario#2000). Key-gated
    // like /accounts and /codex, and like them read from memory and the stored
    // seats only: no upstream call, no token refresh, no credential in the
    // answer.
    if (urlPath === '/usage' && req.method === 'GET') {
      const now = Date.now();
      const codexStored = await loadAllCodexAccounts();
      const codexPaused = await pausedCodexSeats();
      const codex = codexStored.map((a) => ({
        alias: a.alias,
        status: codexSeatStatus(a.alias, now, a, codexPaused.has(a.alias)).status,
        usage: codexUsageFor(a.alias, codexGrantKey(a)),
      }));
      const report = buildUsageReport({
        now,
        claude: pool.all().map((a) => ({
          alias: a.alias,
          status: reportedAccountStatus(a, now),
          rateLimit: a.rateLimit,
          rateLimitTier: a.rateLimitTier,
          seatTier: a.seatTier,
        })),
        codex,
        // The seats routing would give a new conversation, read without giving
        // them: pool.select() only reads, and previewCodexSeat is
        // selectCodexAccount's order with no binding or hold, over the seats
        // listed above that are not paused.
        claudeLead: pool.select()?.alias ?? null,
        codexLead: previewCodexSeat(codexStored.filter((a) => !codexPaused.has(a.alias)), now),
      });
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify(report));
      return;
    }

    // Analytics endpoint — rolling-window summary + burn-rate snapshot.
    // Always-on as of v4 (pre-v4 this was gated to pool mode).
    // The codex engine, for the admin surface. Key-gated like /accounts. Reads
    // only what is already on disk and in the model cache: no upstream call,
    // no token refresh, and no token in the answer — a status read must never
    // spend or expose a credential.
    if (urlPath === '/codex' && req.method === 'GET') {
      const now = Date.now();
      const stored = await loadAllCodexAccounts();
      const paused = await pausedCodexSeats();
      const accounts = stored.map((a) => ({
        alias: a.alias,
        expiresAt: a.expiresAt,
        expiresInMs: Math.max(0, a.expiresAt - now),
        needsRefresh: codexAccountNeedsRefresh(a),
        models: peekCodexModelSlugs(a.alias) ?? [],
        requestCount: codexRequestCounts.get(a.alias) ?? 0,
        // Why an account that LOOKS present is serving nothing (dario#1343):
        // `status` is what the proxy knows of the seat, or `paused`, `cooldownRemainingMs`
        // how long selection skips it after the backend declined it,
        // `lastRefreshError` the token-endpoint rejection that nothing has yet
        // shown to be over, and `refreshRetryInMs` how long the proxy still
        // waits before it asks that endpoint again (dario#2034). Read from
        // memory and from the stored seat's dates only: a status read never
        // spends or exposes a credential, so there is no token in any of it.
        ...codexSeatStatus(a.alias, now, a, paused.has(a.alias)),
        usage: codexUsageView(a.alias, now, codexGrantKey(a)),
      }));
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({
        backend: CODEX_BACKEND_BASE_URL,
        requests: [...codexRequestCounts.values()].reduce((n, c) => n + c, 0),
        accounts,
      }));
      return;
    }

    if (urlPath === '/analytics' && req.method === 'GET') {
      res.writeHead(200, JSON_HEADERS);
      // `queue` rides along the summary (dario#905): request-queue.ts always
      // documented snapshot() as "exposed for /analytics", but it was never
      // actually wired in, so slot exhaustion was invisible from outside.
      // `overage` is the halt state for every reader of this route (the
      // dashboard, dario#1734): the stream replays a halt only while one is
      // in force and the analytics token cannot read /admin/resume, so a
      // viewer that saw the halt and missed the resume resyncs from here.
      res.end(JSON.stringify({ ...analytics.summary(), queue: queue.snapshot(), overage: { halted: overageGuard.isHalted(), state: overageGuard.state() }, lifetime: ledger ? ledger.summary() : null, budgets: keyBudgetsSnapshot() }));
      return;
    }

    // Prometheus text exposition of the same state (dario#1341). A view, not
    // new collection: a scrape costs what GET /analytics costs. Same gate.
    if (urlPath === '/metrics' && req.method === 'GET') {
      const body = renderPrometheus({
        budgets: keyBudgetsSnapshot(),
        summary: analytics.summary(),
        queue: queue.snapshot(),
        lifetime: ledger ? ledger.summary() : null,
        recent: analytics.recent(1000),
        version: darioVersion(),
      });
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', ...SECURITY_HEADERS });
      res.end(body);
      return;
    }

    // Spend donuts — by model, by key, by billing — from the ledger. The same
    // SVG `dario usage --donut` writes to disk.
    if (urlPath === '/analytics/donuts.svg' && req.method === 'GET') {
      if (!ledger) {
        res.writeHead(404, JSON_HEADERS);
        res.end(JSON.stringify({ error: 'ledger disabled', hint: 'start without --no-ledger / DARIO_LEDGER=0' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', ...SECURITY_HEADERS });
      res.end(renderSpendDonuts(ledger.summary()));
      return;
    }

    // The server-rendered body behind /analytics/ui. Gated like /analytics;
    // the shell fetches it with whatever the viewer typed.
    if (urlPath === '/analytics/view' && req.method === 'GET') {
      const s = analytics.summary();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS });
      res.end(renderAnalyticsView({ ...s, queue: queue.snapshot() }, ledger ? ledger.summary() : null, darioVersion()));
      return;
    }

    // The ledger's per-day table, for anyone charting it. `lifetime` on
    // /analytics is the summary; this is the data behind it. `priced` is the
    // same rows as USD at each day's rate (ledger.ts), so a reader, the
    // dashboard first, never needs a price list of its own.
    if (urlPath === '/analytics/ledger' && req.method === 'GET') {
      if (!ledger) {
        res.writeHead(404, JSON_HEADERS);
        res.end(JSON.stringify({ error: 'ledger disabled', hint: 'start without --no-ledger / DARIO_LEDGER=0' }));
        return;
      }
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify({ path: ledger.path, ...ledger.snapshot(), priced: ledger.priced() }));
      return;
    }

    // The request log read back by byte offset (request-log.ts), for a reader
    // that cannot share the file. A 404 says the log is off, as the ledger's does.
    if (urlPath === '/analytics/requests' && req.method === 'GET') {
      if (!logFilePath) {
        res.writeHead(404, JSON_HEADERS);
        res.end(JSON.stringify({ error: 'request log disabled', hint: 'start with --log-file=<path> / DARIO_LOG_FILE' }));
        return;
      }
      const { after, mark } = parseRequestLogQuery(req.url ?? '/');
      try {
        const page = await readRequestLog(logFilePath, after, mark);
        res.writeHead(200, JSON_HEADERS);
        res.end(JSON.stringify(page));
      } catch (err) {
        console.error(`[dario] request log read failed: ${sanitizeError(err)}`);
        res.writeHead(500, JSON_HEADERS);
        res.end(JSON.stringify({ error: 'request log unreadable' }));
      }
      return;
    }

    // Analytics live stream — SSE of new RequestRecord JSON, one event
    // per record as it lands. Drives the v4 TUI's Hits tab. Sends a
    // backlog of the most-recent 50 records on connect so a freshly-
    // attached subscriber sees state immediately, then live-tails.
    //
    // Auth: same as /analytics — no auth by default; the proxy listens on
    // loopback. DARIO_API_KEY users get rejected by the earlier auth gate
    // up the handler chain.
    //
    // Disconnect handling: the 'close' event on `req` removes our
    // listener from the Analytics EventEmitter so we don't leak.
    if (urlPath === '/analytics/stream' && req.method === 'GET') {
      // SECURITY_HEADERS sets Cache-Control: no-store; SSE wants
      // no-cache, no-transform. Spread SECURITY_HEADERS first then
      // override the cache directive — order matters since spread
      // overlap is last-wins in JS.
      const sseHeaders: Record<string, string> = {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',  // disable any proxy buffering
        'Access-Control-Allow-Origin': corsOrigin,
      };
      res.writeHead(200, sseHeaders);
      // Backlog: replay recent records so a TUI attaching mid-session
      // sees something. 50 is a soft default; lots of room to send more
      // since this is one-time on connect.
      for (const past of analytics.recent(50)) {
        res.write(`data: ${JSON.stringify(past)}\n\n`);
      }
      // Backlog the current halt state if any — a TUI attaching mid-halt
      // needs to see the banner immediately without waiting for the
      // next overage hit (which won't come, because the proxy is halted).
      const haltedNow = overageGuard.state();
      if (haltedNow) {
        res.write(`event: overage_halt\ndata: ${JSON.stringify(haltedNow)}\n\n`);
      }
      // Live tail — request records on default 'message' event, halt /
      // warn / resume on named events so the TUI can route on event type
      // without changing the existing record shape.
      const onRecord = (r: RequestRecord) => {
        // Use try/catch so a broken socket (peer hung up between events)
        // doesn't crash the request hot-path — Analytics already wraps
        // its emit in try/catch but the .write itself can also throw.
        try { res.write(`data: ${JSON.stringify(r)}\n\n`); } catch { /* ignored */ }
      };
      const onHalt = (state: HaltState) => {
        try { res.write(`event: overage_halt\ndata: ${JSON.stringify(state)}\n\n`); } catch { /* ignored */ }
      };
      const onWarn = (state: HaltState) => {
        try { res.write(`event: overage_warn\ndata: ${JSON.stringify(state)}\n\n`); } catch { /* ignored */ }
      };
      const onResume = (info: { reason: string; previousSince: number }) => {
        try { res.write(`event: overage_resume\ndata: ${JSON.stringify(info)}\n\n`); } catch { /* ignored */ }
      };
      analytics.on('record', onRecord);
      overageGuard.on('halt', onHalt);
      overageGuard.on('warn', onWarn);
      overageGuard.on('resume', onResume);
      // Heartbeat every 25s — SSE comments are ignored by clients but
      // keep middle-boxes (CDNs, dev-proxies) from closing the pipe.
      const heartbeat = setInterval(() => {
        try { res.write(`: heartbeat ${Date.now()}\n\n`); } catch { /* ignored */ }
      }, 25_000);
      heartbeat.unref?.();
      req.on('close', () => {
        analytics.off('record', onRecord);
        overageGuard.off('halt', onHalt);
        overageGuard.off('warn', onWarn);
        overageGuard.off('resume', onResume);
        clearInterval(heartbeat);
      });
      return;
    }

    // POST /admin/resume — clear overage-guard halt state (v4.1, dario#288).
    // Idempotent: returns 200 with `wasHalted: false` if the proxy is
    // already running normally. Auth gating is the same as every other
    // endpoint (loopback-bind by default; DARIO_API_KEY needed for
    // non-loopback). GET returns the current state for read-only queries.
    if (urlPath === '/admin/resume' && req.method === 'GET') {
      const state = overageGuard.state();
      res.writeHead(200, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
      res.end(JSON.stringify({
        halted: state !== null,
        state,
        config: overageGuard.config(),
      }));
      return;
    }
    if (urlPath === '/admin/resume' && req.method === 'POST') {
      // The halt keeps the proxy off per-token billing: lifting it is the operator's call, not a named key's.
      if (requestAuth.key) {
        res.writeHead(403, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
        res.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', message: `key "${requestAuth.key.name}" cannot lift an overage halt; use the proxy's own key (DARIO_API_KEY), as \`dario resume\` does` } }));
        return;
      }
      const wasHalted = overageGuard.state() !== null;
      overageGuard.clear('manual');
      res.writeHead(200, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
      res.end(JSON.stringify({
        ok: true,
        wasHalted,
        resumedAt: new Date().toISOString(),
      }));
      return;
    }

    if (urlPath === '/v1/models' && req.method === 'GET') {
      requestCount++;
      // Upstream-autodetected catalog (TTL-cached, baked fallback — never
      // throws). [1m] variants come from the shared long-context rule, so
      // every family advertises its 1M form the same way.
      const catalog = await getModelCatalog(catalogDeps);
      // User aliases are advertised after the real ids so pickers offer
      // them; already-advertised names aren't duplicated (an alias that
      // shadows a real id still applies at request time).
      // A preset's direct endpoint lists the preset's catalog (src/backend-presets.ts).
      const presetOwners = Object.fromEntries(backends.flatMap((b) => {
        const listed = catalogPresetFor(b)?.catalog;
        return listed ? listed.models.map((m) => [m, listed.owner]) : [];
      })) as Record<string, string>;
      const presetNames = Object.keys(presetOwners);
      const advertised = withLongContextVariants(catalog.bases).concat(presetNames);
      const aliasNames = Object.keys(modelAliases).filter((n) => !advertised.includes(n));
      // Codex/ChatGPT-subscription slugs the backend lists for the stored
      // account (dario#1010), so a client's model picker can discover the
      // models that account may actually use. Discovery is cached and never
      // throws, so /v1/models keeps its "always answers" property.
      let codexNames: string[] = [];
      if (await hasAnyCodexAccount()) {
        const stored = await selectCodexAccount();
        if (stored) {
          const creds = await getFreshCodexAccount(stored).catch(() => stored);
          codexNames = (await getCodexModelSlugs(creds))
            .filter((s) => !advertised.includes(s) && !aliasNames.includes(s));
        }
      }
      // Codex slugs are served by the ChatGPT subscription, not Anthropic, so
      // they advertise `owned_by: "openai"` (dario#1137).
      const codexOwners = Object.fromEntries(codexNames.map((s) => [s, 'openai']));
      const body = JSON.stringify(buildOpenAIModelsList(advertised.concat(aliasNames, codexNames), { ...codexOwners, ...presetOwners }));
      res.writeHead(200, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
      res.end(body);
      return;
    }

    // Detect OpenAI-format requests
    const isOpenAI = urlPath === '/v1/chat/completions';
    // A Responses-API client (Codex CLI, the OpenAI Agents SDK). Its request
    // becomes an Anthropic Messages body below and everything written back to
    // it is translated at the write boundary — from here on `res` IS that
    // boundary, so even a pre-upstream error reaches the client in its shape.
    const isResponses = urlPath === '/v1/responses';
    const responsesOut = isResponses ? new ResponsesOut('') : null;
    // The untranslated response, for the one path that answers a Responses
    // client in its own shape without translation: the codex passthrough.
    const rawRes = res;
    if (responsesOut) res = wrapResponsesClient(res, responsesOut);

    // Allowlisted API paths — only these are proxied (prevents SSRF).
    // count_tokens forwards thin (no template injection) — see resolveProxyTarget.
    const route = resolveProxyTarget(urlPath, isOpenAI);
    if (!route) { res.writeHead(403, JSON_HEADERS); res.end(ERR_FORBIDDEN); return; }
    const targetBase = route.target;
    const isCountTokens = route.thin;
    if (req.method !== 'POST') { res.writeHead(405, JSON_HEADERS); res.end(ERR_METHOD); return; }

    // Overage-guard halt check (v4.1, dario#288). Subscribers should never
    // see a single `representative-claim: overage` response during normal
    // operation; one means traffic is being reclassified to per-token
    // billing. Block upstream forwarding with a 503 + Anthropic-shaped
    // error body until the user runs `dario resume` or the cooldown
    // auto-expires. Health / status / analytics / admin endpoints above
    // bypass this check intentionally — the TUI needs them to surface
    // the halt and the user needs /admin/resume to clear it.
    if (overageGuard.isHalted()) {
      requestCount++;
      const state = overageGuard.state()!;
      writeLogLine(logFileStream, {
        ts: new Date().toISOString(), req: requestCount,
        method: req.method ?? '', path: urlPath, status: 503, reject: 'overage-halt',
      });
      res.writeHead(503, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
      res.end(JSON.stringify(buildHaltErrorBody(state)));
      return;
    }

    // Who this request is for (dario#1244 follow-up). An `x-dario-consumer`
    // header names the consumer for both the per-consumer concurrency cap and
    // attribution. Without one, attribution falls back to a hash of the
    // body's user id once the body is parsed; the cap needs the name before
    // the slot is taken, so only the header gates.
    // A named key (dario#1318) is the consumer: the credential says who this
    // is, and a header cannot overrule it. Without one, the header names the
    // consumer as before.
    const consumerFromHeaders = requestAuth.key?.name ?? consumerFromHeader(req.headers[CONSUMER_HEADER]);
    let consumer: string | undefined = consumerFromHeaders;

    // Proxy to Anthropic (with concurrency control). The bounded queue
    // replaces the v3.30.x-and-earlier unbounded semaphore — dario#80. A
    // queue-full condition returns an explicit 429 with a `"queue-full"`
    // marker in the body; a queue-timeout returns 504 with `"queue-timeout"`.
    // Released in the handler's finally — or EARLY by a mid-stream
    // continuation, whose loopback request needs the slot this request no
    // longer uses once its upstream is dead (a one-slot proxy would otherwise
    // wait on itself until the queue timeout).
    let queueSlotHeld = false;
    // The deliberate waits, reported on their own in the timing split so
    // "overhead" never has to be guessed at (src/timing.ts).
    let queueMs = 0;
    let pacingMs = 0;
    // The key this request was admitted under with a budget and what was
    // reserved for it, for the release in the finally below; null when no
    // budget applied.
    let budgetInflightKey: string | null = null;
    let budgetReserved: KeyBudgetReservation = EMPTY_RESERVATION;
    // The ChatGPT seat this request holds from when it is about to forward, so
    // the next request counts it as load; dropped when the forwarder takes
    // over the count, and in the finally below should it never get there.
    let codexClaim: CodexSeatClaim | null = null;
    const releaseQueueSlot = (): void => {
      if (!queueSlotHeld) return;
      queueSlotHeld = false;
      queue.release(consumerFromHeaders);
    };
    try {
      const queueEnteredAt = Date.now();
      await queue.acquire(consumerFromHeaders);
      queueMs = Date.now() - queueEnteredAt;
      queueSlotHeld = true;
    } catch (err) {
      if (err instanceof QueueFullError) {
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 429, reject: 'queue-full',
        });
        res.writeHead(429, JSON_HEADERS);
        res.end(JSON.stringify({
          type: 'error',
          error: {
            type: 'rate_limit_error',
            message: `dario queue full — ${queue.maxConcurrent} concurrent + ${queue.maxQueued} queued already in flight. Tune --max-concurrent / --max-queued, or reduce client-side concurrency. (dario#80)`,
          },
        }));
        return;
      }
      if (err instanceof QueueTimeoutError) {
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 504, reject: 'queue-timeout',
        });
        res.writeHead(504, JSON_HEADERS);
        res.end(JSON.stringify({
          type: 'error',
          error: {
            type: 'timeout_error',
            message: `dario queue timeout — request waited longer than ${queue.queueTimeoutMs}ms for a concurrency slot. Tune --queue-timeout, or reduce client-side concurrency. (dario#80)`,
          },
        }));
        return;
      }
      throw err;
    }
    // Hoisted so the finally block can clean up whatever was set.
    let upstreamTimeout: UpstreamDeadline | null = null;
    let onClientClose: (() => void) | null = null;
    type UpstreamAbortReason = 'timeout' | 'client_closed' | 'sse_overflow' | null;
    let upstreamAbortReason = null as UpstreamAbortReason;
    // Hoisted so the catch can include them in the request log line. The
    // body-parsing block below assigns these once the request is parsed;
    // before that point they remain at their initial values, which is
    // also exactly what we want to log on early-failure paths.
    let requestModel = '';
    // The Claude family the pool is asked to serve: that of the model the
    // request goes out as, set before `selectPoolAccount()` runs. A seat parked
    // on a per-model bucket is off for that family only, so selection, the
    // key's preferred seat and the all-parked answer all ask with it.
    let requestFamily: string | null = null;
    let detectedClientForLog: string | undefined;
    let preserveToolsEffective: boolean = Boolean(opts.preserveTools);
    // Per-request: did isGenuineCCClient recognise the caller as real Claude
    // Code? Hoisted because the header build below needs it and `genuineCC` is
    // block-scoped where buildCCRequest destructures it. NOT the same thing as
    // `passthrough`, which is a startup CLI flag — conflating the two is why
    // the first version of this forwarded nothing (dario#885).
    let genuineCCRequest = false;
    // Per-request: the outbound `tools` as sent, read once the body is final.
    // The beta header below is built after it and needs the advisor entry.
    let outboundTools: unknown;
    try {
      // Account selection is DEFERRED to `selectPoolAccount()` below, after the
      // provider decision (dario#1137). Selecting here meant the empty-pool 503
      // fired BEFORE the codex adapter was ever consulted, so a
      // ChatGPT-subscription-only user — whose empty Claude pool is legitimate,
      // not a setup error — got "No account configured" for every request that
      // should have gone to their subscription. A pool account is now required
      // only once the routing block has declined the request, i.e. when it
      // really is Claude's. Inside-request 429/auth failover retries the
      // next-best account before surfacing an error (see the dispatch loop).
      // `null as PoolAccount | null` rather than a `: PoolAccount | null` annotation:
      // every assignment happens inside the selectPoolAccount closure below, so
      // control-flow analysis narrows the annotated form to `null` for the whole
      // rest of the handler and `poolAccount?.alias` fails to compile. The `as`
      // form gives the declared type without seeding a narrowing.
      let poolAccount = null as PoolAccount | null;
      let accessToken = '';
      // Set when the credits rung (credits-rung.ts) is serving this request:
      // the Claude path then runs on the key instead of a seat. The same `as`
      // form as poolAccount, for the same narrowing reason.
      let creditsRung = null as ClaudeTarget | null;
      // The account an analytics record names: the seat, the credits rung, or
      // the api-key slot. A function because a mid-flight 429 can move the
      // request from a seat to the credits rung after the first attempt.
      const accountKeyNow = (): string => creditsRung ? ACCOUNT_KEY_CREDITS : (poolAccount?.alias ?? ACCOUNT_KEY_APIKEY);
      // The claim a record carries: Anthropic sends none on an API key
      // request, so the credits rung stamps its own, as the codex engine does.
      const claimNow = (rl: { claim: string }): string => creditsRung ? CREDITS_CLAIM : rl.claim;
      // Providers this ONE request has already asked. Paired with the
      // process-wide cool-downs: the set stops a revisit inside the request,
      // the cool-downs stop the next request repeating the discovery.
      const attemptedProviders = new Set<string>();
      /**
       * Take a Claude pool account for this request. Returns false when it has
       * already answered the client (empty or fully drained pool with no viable
       * fallback) — the caller must return immediately. Leaves `poolAccount`
       * null without answering in the pool-exhausted-fallback case, which the
       * fallback dispatch right below picks up.
       */
      // The pool-unavailable 503, in one place. Two distinct empty-selection
      // cases (#599): the pool has no accounts at all (headless admin
      // bootstrap — nothing added yet), vs. it has accounts but all are
      // rate-limited / in auth cool-down. Each gets a truthful, actionable
      // message so a headless operator isn't told "rate-limited" when they
      // simply haven't added an account.
      //
      // Shared because two callers must agree: the selector, and the dispatch
      // below for a request the selector DEFERRED but no provider could serve.
      /**
       * Every seat in the pool is parked inside a live window (dario#1244).
       * The old fallback re-probed the earliest-reset seat on every request:
       * one upstream round trip per request that could only 429,
       * `rejectedCount` climbing by one each time — 500 on one seat inside a
       * single window on the reporter's gateway — and the client waiting on a
       * verdict dario already held. Answer it here: 429, `retry-after` at the
       * earliest reset, the marker in the same channel the other rejection
       * classes use, and nothing sent upstream.
       */
      const writePoolParked = (untilMs: number): void => {
        const retryAfterSec = Math.max(1, Math.ceil((untilMs - Date.now()) / 1000));
        res.writeHead(429, {
          ...JSON_HEADERS,
          'retry-after': String(retryAfterSec),
          'x-dario-upstream-rejection': POOL_PARKED,
        });
        res.end(JSON.stringify({
          error: {
            type: 'rate_limit_error',
            message: `All ${pool.size} pool seat${pool.size === 1 ? '' : 's'} are over their rate-limit windows; the earliest resets in ${retryAfterSec}s. Nothing was sent upstream.`,
          },
          reason: POOL_PARKED,
        }));
      };

      const writePoolUnavailable = (): void => {
        res.writeHead(503, JSON_HEADERS);
        res.end(JSON.stringify(
          pool.size === 0
            ? {
                error: 'No account configured',
                message: adminEnabled
                  ? 'dario is running in admin mode with no account yet. Add one via POST /admin/login/start, then retry.'
                  : 'No accounts available. Run `dario login`, or add accounts with `dario accounts add`.',
              }
            : {
                error: 'No accounts available in pool',
                message: 'all accounts are rate-limited or in auth cool-down; retry shortly',
              },
        ));
      };

      /**
       * Terminal verdict for DEV-f66b131c: every provider that could serve this
       * request is inside a 429 cool-down, so there is nothing left to try and
       * no reason to spend an upstream attempt proving it. ONE log line and one
       * response — the defect being fixed is a three-line-per-request storm.
       *
       * 429 rather than the 503 `writePoolUnavailable` gives, and distinct from
       * `pool exhausted` (which implies a peer exists): this IS a rate limit, it
       * self-clears, and `retry-after` says when. The
       * `x-dario-upstream-rejection` marker is the same channel the billing and
       * credential classes use, so the platform-side sustained-fallback tracker
       * reads one field for all of them.
       */
      const writeAllProvidersRateLimited = (providers: readonly string[], seat?: { alias: string; retryAfterMs: number }): void => {
        const retryAfterSec = Math.max(1, Math.ceil((seat?.retryAfterMs ?? cooldownRetryAfterMs(providers, providerCooldowns)) / 1000));
        console.log(`[dario] #${requestCount} ${ALL_PROVIDERS_RATE_LIMITED} (${providers.join('+')}) — no attempt made, retry in ${retryAfterSec}s`);
        res.writeHead(429, {
          ...JSON_HEADERS,
          'retry-after': String(retryAfterSec),
          'x-dario-upstream-rejection': ALL_PROVIDERS_RATE_LIMITED,
        });
        res.end(JSON.stringify({
          error: {
            type: 'rate_limit_error',
            message: seat
              ? `Codex account "${seat.alias}" is rate-limited; retry in ${retryAfterSec}s.`
              : `All configured providers (${providers.join(', ')}) are rate-limited; retry in ${retryAfterSec}s.`,
          },
          reason: ALL_PROVIDERS_RATE_LIMITED,
        }));
      };

      /**
       * The codex route was named — by a listed slug or a `codex:` prefix —
       * but that account's credentials could not be refreshed (DEV-179a412f).
       *
       * Before this the throw was swallowed by the JSON-peek `catch` around the
       * routing block, so the route silently disappeared and the request fell to
       * the Claude path, where an empty pool answered "No account configured …
       * run `dario login`" — pointing the operator at the wrong subscription
       * entirely. Answer about the CODEX account instead, in the client's own
       * wire shape.
       */
      const writeCodexCredentialsUnavailable = (
        err: CodexCredentialsUnavailableError,
        shape: 'openai' | 'anthropic',
      ): void => {
        const message = `Codex account "${err.alias}" cannot refresh its token (${err.status || 'no response'} from the OpenAI token endpoint). `
          + `This is the ChatGPT subscription, not the Claude one — sign it in again with \`dario codex add ${err.alias} --force-reauth\`.`;
        console.log(`[dario] #${requestCount} codex account ${err.alias} credentials unavailable — 503`);
        res.writeHead(503, { ...JSON_HEADERS, 'x-dario-upstream-rejection': 'credential_rejected' });
        res.end(JSON.stringify(
          shape === 'anthropic'
            ? { type: 'error', error: { type: 'authentication_error', message }, account: err.alias }
            : { error: message, account: err.alias },
        ));
      };

      // Seat pin (seat-pin.ts): `x-dario-account: <alias>` + `x-dario-admin-token`
      // routes this one request to that seat with no headroom selection, no
      // sticky rebinding and no failover of any kind — the upstream answer is
      // the seat's answer. Refused (not ignored) without the admin API, so a
      // probe can never silently turn into a normal request.
      const seatPin = resolveSeatPin(req.headers, { adminEnabled, adminTokenBuf });
      if (seatPin.kind === 'disabled' || seatPin.kind === 'unauthorized') {
        res.writeHead(403, JSON_HEADERS);
        res.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', message: seatPin.kind === 'disabled'
          ? `${SEAT_PIN_HEADER} needs the admin API: DARIO_ADMIN=1 with DARIO_ADMIN_TOKEN set`
          : `${SEAT_PIN_HEADER} needs a valid ${SEAT_PIN_TOKEN_HEADER}` } }));
        return;
      }
      if (seatPin.kind === 'invalid-alias') {
        res.writeHead(400, JSON_HEADERS);
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `${SEAT_PIN_HEADER}: invalid alias` } }));
        return;
      }
      // Upstream API-key mode bypasses the pool entirely (x-api-key, no
      // bearer), so a pin cannot be honoured there — and "honoured by the
      // key" would be the silent-wrong-seat outcome this feature exists to
      // prevent. Refuse it, before the alias is even looked up.
      if (seatPin.kind === 'pinned' && upstreamApiKey) {
        res.writeHead(409, JSON_HEADERS);
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `${SEAT_PIN_HEADER} cannot be honoured: the proxy is in upstream API-key mode (ANTHROPIC_UPSTREAM_API_KEY), which bypasses the account pool` } }));
        return;
      }
      const pinnedAccount = seatPin.kind === 'pinned' ? (pool.get(seatPin.alias) ?? null) : null;
      if (seatPin.kind === 'pinned' && !pinnedAccount) {
        res.writeHead(404, JSON_HEADERS);
        res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `${SEAT_PIN_HEADER}: no pool account "${seatPin.alias}"` } }));
        return;
      }
      if (pinnedAccount && verbose) console.log(`[dario] seat pin → ${pinnedAccount.alias} (no failover)`);

      // True when a named key's preferred seat was taken for this request
      // (dario#1318): the sticky binding then follows the key, not the pool.
      let keySeatTaken = false;
      const selectPoolAccount = (): boolean => {
        if (upstreamApiKey) {
          // Per-token API-key mode: no OAuth, no pool selection. `poolAccount`
          // stays null, so every pool-failover retry below is skipped; the
          // x-api-key is set on the outbound headers instead of a Bearer.
          return true;
        }
        // Pool is the one credential model (v5.0): a plain `dario login` is a
        // pool of one, so every OAuth request selects from the pool.
        if (pinnedAccount) {
          poolAccount = pinnedAccount;
          accessToken = pinnedAccount.accessToken;
          return true;
        }
        // A named key's preferred seat (dario#1318): taken when that seat is
        // eligible right now, else the pool picks as usual. Failover
        // mid-request is unchanged either way — a preference, not a pin.
        const preferredSeat = requestAuth.key?.seat ? (pool.get(requestAuth.key.seat) ?? null) : null;
        keySeatTaken = preferredSeat !== null && pool.canPrefer(preferredSeat, Date.now(), requestFamily);
        poolAccount = keySeatTaken ? preferredSeat : pool.select(requestFamily);
        if (poolAccount) poolParkedAnnounced = false;
        // Every seat parked inside a live window (dario#1244): cool the
        // provider to the earliest reset so a fallback chain sees the Claude
        // half as what it is, say so once, and — unless a fallback is armed —
        // answer the client here instead of spending a probe that can only 429.
        const parkedUntil = poolAccount ? null : pool.parkedUntil(Date.now(), requestFamily);
        if (parkedUntil !== null) {
          providerCooldowns.note('claude', parkedUntil - Date.now());
          if (!poolParkedAnnounced) {
            poolParkedAnnounced = true;
            console.error(`[dario] #${requestCount} pool parked: all ${pool.size} seats are over their rate-limit windows, earliest resets in ${Math.max(1, Math.ceil((parkedUntil - Date.now()) / 60000))}m — answering 429 locally until then, nothing sent upstream`);
          }
        }
        if (!poolAccount) {
          // Pool-exhausted fallback: when armed, the pool HAS accounts (all
          // drained / cooling), and the client speaks OpenAI shape, defer —
          // the fallback dispatch below re-points the request at the
          // openai-compat backend. An EMPTY pool still 503s: that's a setup
          // error the operator needs to see, not traffic to quietly re-bill
          // somewhere else.
          // Defer whenever a fallback is ARMED and the pool has seats that
          // could be drained. WHICH provider can serve it is decided at the
          // dispatch below, not here, because answering that needs an await —
          // a Codex account's model list — and this selector is synchronous.
          //
          // Before v6.0.0 this also demanded `openaiBackend !== null && isOpenAI`,
          // which silently made the entire subscription failover unreachable:
          // an Anthropic-shape request, or a box with a Codex account and no
          // api-key backend, 503'd HERE, before the dispatcher ever ran. That is
          // exactly the deployment this release is about, so the feature was
          // dead in the configuration it was written for. Caught in review on
          // dario#1145 — the routing tests all passed, because none of them went
          // through this selector.
          //
          // An EMPTY pool still 503s: that's a setup error the operator needs to
          // see, not traffic to quietly re-bill somewhere else.
          // A chain whose only entries are credits rungs without the key is
          // inert and defers nothing: the honest 429/503 stands.
          const chainCanServe = withoutCreditsEntries(poolFallbackModels).length > 0
            || (creditsApiKey.length > 0 && creditsEntries(poolFallbackModels).length > 0);
          const fallbackViable = chainCanServe && pool.size > 0;
          if (!fallbackViable) {
            if (parkedUntil !== null) writePoolParked(parkedUntil);
            else writePoolUnavailable();
            return false;
          }
        }
        accessToken = poolAccount?.accessToken ?? '';
        return true;
      };
      // Client-side session key (constant per request) for the rotation registry
      // — consulted at body-build, at the outbound header, and on each mid-request
      // failover rewrite so all three agree on the selected account's session.
      const clientSessionKey = (req.headers['x-session-id'] as string | undefined)
        ?? (req.headers['x-client-session-id'] as string | undefined);

      // Read request body with size limit and timeout (prevents slow-loris)
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      const bodyTimeout = setTimeout(() => { req.destroy(); }, BODY_READ_TIMEOUT_MS);
      try {
        for await (const chunk of req) {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          totalBytes += buf.length;
          if (totalBytes > maxBodyBytes) {
            clearTimeout(bodyTimeout);
            res.writeHead(413, JSON_HEADERS);
            res.end(JSON.stringify({ error: 'Request body too large', max: `${maxBodyBytes / 1024 / 1024}MB` }));
            return;
          }
          chunks.push(buf);
        }
      } finally {
        clearTimeout(bodyTimeout);
      }
      let body = Buffer.concat(chunks);
      receivedBody = body;
      // A key armed with `dario keys transcript` keeps what was said and what came
      // back (transcripts.ts). Here, ahead of the model and budget guards, so a refusal
      // is on the record too, and ahead of the rewrites: below this line `body` is
      // changed by aliases and translated for routing, and every rewrite makes a new
      // Buffer, so this reference stays what the client sent. Nothing depends on it:
      // the tee only observes bytes on their way out, and a failed write returns null.
      if (requestAuth.key?.transcript) {
        const transcriptBody = body;
        const consumer = requestAuth.key.name;
        const tee = teeResponse(rawRes);
        res.on('finish', () => {
          const side = tee.captured();
          let request: unknown = null;
          try { request = JSON.parse(transcriptBody.toString()); } catch { /* recorded as null */ }
          writeTranscript({
            ts: new Date().toISOString(),
            consumer,
            path: urlPath,
            status: side.status,
            ms: side.ms,
            request,
            response: side.body,
          });
        });
      }
      // The request exactly as the client sent it. `body` is rewritten below
      // (aliases, prefixes, the CC template); a mid-stream continuation
      // re-issues the CLIENT's request, not the rewritten one, so dario's own
      // rules apply to the resume the same way they applied to the original.
      let clientBodyBytes = body;
      // How deep in a continuation chain this request sits: 0 for a client
      // request, 1 for its resume, 2 for the resume of that resume — which is
      // never continued itself (MAX_CONTINUATION_DEPTH).
      const requestDepth = continuationDepth(req.headers[CONTINUATION_HEADER]);
      const isContinuation = requestDepth >= MAX_CONTINUATION_DEPTH;
      // A resume leg's log row points back at the request whose stream died
      // (its guard's number) and says how deep it sits, so the hop-by-hop
      // story is readable from the log alone. Empty on a client request.
      const continuationLeg: { continuation_depth: number; continuation_of?: number } | Record<string, never> = requestDepth > 0
        ? { continuation_depth: requestDepth, continuation_of: continuationOfRequest(req.headers[CONTINUATION_OF_HEADER]) }
        : {};
      // The row of a request the pool-exhausted fallback handed to the
      // subscription, under the number the fallback's console line carried.
      // No model of its own to file under (the client asked for a Claude one)
      // and no midstream guard: that route does not resume a dead stream.
      const reportFallbackCodex = (o: CodexForwardOutcome, reqNo: number): void => reportCodexOutcome(o, {
        consumer, codexReq: reqNo, method: req.method ?? '', urlPath, model: '', isOpenAI,
        queueMs, arrivedAt, requestDepth, codexGuard: null, continuationLeg,
      });
      /**
       * First hop: the SAME model again, through the front door. The pool
       * picks a seat (sticky binding keeps the prompt cache warm), and if the
       * provider cannot take it at all the existing pre-byte failover already
       * hands it to the other one. Null when the client named no model.
       */
      const sameModelTarget = (): ContinuationTarget | null => {
        const m = parseClientBody()?.model;
        return typeof m === 'string' && m.length > 0 ? { model: m, label: `${m} (same model)`, ...storedThreadLeg() } : null;
      };
      /**
       * What a resume's target carries when this request may belong to a stored
       * thread. The resume is a new request: it says itself what it resumes, so
       * any ChatGPT seat it reaches (the continuation target below, or the
       * same-model resume's own fallback from a spent Claude pool) is picked
       * under this request's key.
       */
      const storedThreadLeg = (): { headers?: Record<string, string> } =>
        storedThreadRequests.has(req) ? { headers: { [STORED_THREAD_LEG_HEADER]: '1' } } : {};
      const loopbackHeaders = (): Record<string, string> => {
        const h: Record<string, string> = {};
        if (apiKey) h['x-api-key'] = apiKey;
        // A named key is the consumer of the replay too, whatever header its client sent.
        const c = requestAuth.key?.name ?? req.headers[CONSUMER_HEADER];
        if (typeof c === 'string' && c.length > 0) h[CONSUMER_HEADER] = c;
        if (keyBudgetCap !== null || budgetReplay) h[KEY_BUDGET_HEADER] = '1';
        // The hop authenticates with the root key; the client's key's allowlist goes with it.
        if (policyModels) h[KEY_MODELS_HEADER] = encodeKeyModelsHeader(policyModels);
        return h;
      };
      /**
       * The last word on a fallback: the model in the body about to go upstream, read at each send
       * (every pass of the Claude and credits dispatch loop, the ChatGPT route, the openai-compat
       * route), when a fallback chose it (a pool, family or credits fallback marked the response) or
       * the request is one of dario's own replays (a continuation leg, the family fallback's re-send).
       * The picks already judge each candidate as it would be sent; this catches any rewrite after
       * them. True when it refused and answered the client.
       */
      const fallbackWireRefused = (wire: () => string, codexRetry = false): boolean => {
        if (!fallbackAllows) return false;
        // Every continuation leg is a replay of the client's request under the list it carries,
        // whatever model the hop names, and so is the family fallback's re-send.
        const byFallback = codexRetry || res.getHeader('x-dario-pool-fallback') !== undefined
          || res.getHeader('x-dario-family-fallback') !== undefined
          || requestDepth > 0
          || req.headers[FAMILY_FALLBACK_LEG_HEADER] !== undefined;
        if (!byFallback) return false;
        // A body whose model cannot be read allows nothing, a `*` entry included.
        const w = wire();
        if (w.length > 0 && fallbackAllows(w)) return false;
        console.log(`[dario] #${requestCount} a fallback would go upstream as a model the key's allowlist leaves out; refused`);
        res.removeHeader('x-dario-pool-fallback');
        res.removeHeader('x-dario-family-fallback');
        const message = 'No model this key allows can serve the request right now; dario does not fall back to a model the key leaves out.';
        res.writeHead(429, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
        res.end(JSON.stringify(isOpenAI
          ? { error: { message, type: 'rate_limit_error', param: null, code: 'fallback_not_allowed' } }
          : { type: 'error', error: { type: 'rate_limit_error', message } }));
        return true;
      };
      const parseClientBody = (): Record<string, unknown> | null => {
        try {
          const v = JSON.parse(clientBodyBytes.toString('utf-8')) as unknown;
          return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
        } catch { return null; }
      };
      /**
       * Family fallback, mid-flight (family-fallback.ts). The 429 that just
       * came back can be the one that parks the family: the seat's included
       * Fable credit ran out on this request, or dario restarted and has not
       * yet seen the credit spent (the pool's readings live in memory). The
       * fallback runs before selection, so this request missed it, and would
       * go on to the codex fallback or back to the client as a 429.
       *
       * Instead it is sent again, as the client wrote it, through dario's own
       * front door. That request meets the family parked, so the fallback
       * re-points it and the whole Claude path builds it for the target model,
       * with that model's template, betas and effort. Rewriting the model on
       * the body already built for Fable would send Opus a Fable request.
       *
       * One hop: the re-sent request carries FAMILY_FALLBACK_LEG_HEADER and is
       * never sent again itself. Skipped wherever the fallback before selection
       * is skipped, for a continuation leg, and for a request already re-pointed.
       * The queue slot is released first, as a continuation does, so a
       * one-slot proxy does not wait on itself. True when the client was answered.
       */
      const familyFallbackOn429 = async (rejected: Response): Promise<boolean> => {
        if (familyFallback.size === 0 || upstreamApiKey || pinnedAccount || modelOverride || fastModelOverride) return false;
        if (isResponses || isCountTokens || requestDepth > 0 || req.headers[FAMILY_FALLBACK_LEG_HEADER] !== undefined) return false;
        if (res.headersSent || res.getHeader('x-dario-family-fallback') !== undefined) return false;
        const fromModel = parseClientBody()?.model;
        if (typeof fromModel !== 'string') return false;
        const now = Date.now();
        const toModel = familyFallbackModel(familyFallback, fromModel, {
          parked: (f) => pool.familyRateLimited(f, now),
          servable: (f) => pool.canServe(f, now),
          allows: fallbackPolicy?.claude,
        });
        if (!toModel) return false;
        void rejected.body?.cancel().catch(() => {});
        console.log(`[dario] #${requestCount} the 429 parked every seat for ${fromModel} -> sent again as ${toModel} (family fallback)`);
        releaseQueueSlot();
        const abort = new AbortController();
        const onClose = (): void => { if (!res.writableEnded) abort.abort(); };
        res.on('close', onClose);
        // The loopback leg is timed like the request it replaces: until
        // headers, then by the gap between chunks of a 2xx body.
        const timer = upstreamDeadline(upstreamTimeoutMs, () => abort.abort());
        try {
          const leg = await fetch(`${loopbackBase}${isOpenAI ? '/v1/chat/completions' : '/v1/messages'}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', [FAMILY_FALLBACK_LEG_HEADER]: '1', ...loopbackHeaders() },
            body: new Uint8Array(clientBodyBytes),
            signal: abort.signal,
          });
          const responseHeaders: Record<string, string> = { 'Access-Control-Allow-Origin': corsOrigin, ...SECURITY_HEADERS };
          for (const [key, value] of leg.headers.entries()) {
            if (key === 'content-type' || key === 'retry-after' || key === 'request-id' || key.startsWith('anthropic-ratelimit') || key.startsWith('x-dario-')) {
              responseHeaders[key] = value;
            }
          }
          responseHeaders['x-dario-family-fallback'] = fromModel;
          res.writeHead(leg.status, responseHeaders);
          if (leg.body) {
            if (leg.ok) timer.streaming();
            const reader = leg.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              timer.touch();
              if (done) break;
              if (!res.write(value)) await new Promise<void>((resolve) => { res.once('drain', resolve); res.once('close', resolve); });
            }
          }
          if (!res.writableEnded) res.end();
        } catch (err) {
          console.error(`[dario] #${requestCount} family fallback: the re-sent request failed: ${sanitizeError(err)}`);
          if (!res.headersSent) {
            res.writeHead(502, JSON_HEADERS);
            res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'family fallback: the re-sent request failed' } }));
          } else if (!res.writableEnded) {
            res.end();
          }
        } finally {
          timer.clear();
          res.off('close', onClose);
        }
        return true;
      };
      /**
       * Where a Claude stream that died mid-way resumes: the codex half of the
       * `--pool-fallback` chain, exactly the entry a mid-flight 429 would use.
       * Resolved at failure time — an account that was cooling or missing at
       * selection may be fine now.
       */
      const codexContinuationTarget = async (): Promise<ContinuationTarget | null> => {
        const models = selectPoolFallbackForBody(body);
        if (models.length === 0) return null;
        if (!(await hasAnyCodexAccount().catch(() => false))) return null;
        // The CLIENT's bytes rather than the rewritten `body`: a resume is the
        // same conversation as the request that died mid-stream, so it must
        // hash to the same key and land on the seat that conversation holds.
        const stored = await selectCodexAccount(undefined, { stickyKey: codexKeyFor(req, codexStickyKeyForBody(clientBodyBytes)) }).catch(() => null);
        if (!stored) return null;
        let creds: CodexAccountCredentials;
        try { creds = await getFreshCodexAccount(stored); } catch { return null; }
        const slugs = await getCodexModelSlugs(creds).catch(() => [] as string[]);
        const pick = pickCodexFallback(models, slugs, fallbackAllows);
        if (!pick) return null;
        return {
          model: `codex:${pick.model}${pick.effort ? `:${pick.effort}` : ''}`,
          label: `${pick.model} (codex ${creds.alias})`,
          ...storedThreadLeg(),
        };
      };

      // A body that is not a JSON object cannot be routed — every decision
      // below (alias, provider prefix, codex slug, template) peeks at `.model`
      // and each peek swallows its parse error and falls through. So `{` used
      // to reach the Claude pool as if it were a Claude request and, on a
      // --no-claude-auth proxy, came back as the pool's 503 "No account
      // configured" with `error` as a string — which the codex drift watcher's
      // wire-contract check flagged (run 34044346444): an OpenAI-shape client
      // reads `.error.message`. Answer here instead: 400, the endpoint's own
      // wire shape, and no upstream round-trip for a request nothing can serve.
      // Upstreams do the same (Anthropic: "The request body is not valid
      // JSON"; OpenAI: "We could not parse the JSON body of your request").
      //
      // The object this guard parses is kept as `parsedBody` and reused by the
      // provider-prefix block and the template build below, so the bytes are
      // JSON.parsed once per request (#642-audit; second-read finding on #1231).
      let parsedBody: Record<string, unknown> | null = null;
      // Read once from the body as it arrived: `parsedBody` is dropped when a fallback rewrites the body.
      let chatIncludeUsage = false;
      {
        let invalid: string | null = null;
        if (body.length === 0) invalid = 'request body is empty';
        else {
          try {
            // Fatal decode: Buffer.toString() replaces malformed UTF-8 with
            // U+FFFD, so `{"x":"\xff"}` would parse here as a clean object
            // while the ORIGINAL bytes went on to be forwarded (review on
            // #1231). The bytes on the wire are what must be valid.
            const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
            const v = JSON.parse(text) as unknown;
            if (v === null || typeof v !== 'object' || Array.isArray(v)) invalid = 'request body must be a JSON object';
            else {
              parsedBody = v as Record<string, unknown>;
              chatIncludeUsage = (parsedBody.stream_options as { include_usage?: unknown } | null | undefined)?.include_usage === true;
              if (!consumer) consumer = consumerFromBody(parsedBody);
            }
          } catch (err) {
            invalid = `request body is not valid JSON: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
        if (invalid !== null) {
          requestCount++;
          writeLogLine(logFileStream, {
            ts: new Date().toISOString(), req: requestCount,
            method: req.method ?? '', path: urlPath, status: 400, reject: 'invalid-body',
          });
          res.writeHead(400, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
          res.end(JSON.stringify(
            isOpenAI
              ? { error: { message: invalid, type: 'invalid_request_error', param: null, code: null } }
              : { type: 'error', error: { type: 'invalid_request_error', message: invalid } },
          ));
          return;
        }
      }

      // Claude Desktop's third-party inference mode, recognised once here from
      // the body as it arrived: the in-place swaps further down drop
      // `parsedBody`. Acted on at "Claude's turn", where the request is known
      // to be bound for Claude.
      const desktopGateway = isDesktopGatewayRequest(parsedBody, req.headers['user-agent']);

      // A named key's model allowlist (dario#1318): refused here, in the
      // request's own wire shape, before anything goes upstream.
      if (requestAuth.key?.models?.length && parsedBody) {
        const key = requestAuth.key;
        const wanted = modelsNamedIn(parsedBody, isOpenAI).find((model, i) => !(i === 0 ? listAdmits(key.models!, model, backends) : keyAllowsModel(key, model)));
        if (wanted !== undefined) {
          requestCount++;
          writeLogLine(logFileStream, {
            ts: new Date().toISOString(), req: requestCount,
            method: req.method ?? '', path: urlPath, status: 403, reject: 'key-model',
          });
          const msg = `model "${wanted}" is not allowed for key "${requestAuth.key.name}" (allowed: ${requestAuth.key.models.join(', ')})`;
          res.writeHead(403, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
          res.end(JSON.stringify(
            isOpenAI
              ? { error: { message: msg, type: 'permission_error', param: 'model', code: 'model_not_allowed' } }
              : { type: 'error', error: { type: 'permission_error', message: msg } },
          ));
          return;
        }
      }

      // Claude Code clients only (dario#2039), proxy-wide or on this request's
      // named key: refused here, in the request's own wire shape, before
      // routing, so nothing goes to any provider. Keyed on the body as it
      // arrived; an OpenAI-shaped or Responses body never carries the line.
      //
      // count_tokens and Claude Code's quota probe pass without the line only
      // when they will reach Anthropic as written, since a ChatGPT seat answers
      // either one by generating. Here, the name: a claude-* model that goes up
      // as a claude-* model after aliases, --model and --fast-model
      // (budgetModelsFor). Then the provider itself: `anthropicOnly` holds the
      // request to it at every dispatch decision below (the Grok and
      // Antigravity blocks, the provider prefix, the routing decision), each
      // refusing it where it would pick another provider; every fallback is
      // off and no shadow comparison runs beside it. The probe also skips the
      // template build below, which would raise its max_tokens 1 to dario's
      // default.
      let ccOnlyExemption: ClaudeCodeOnlyExemption | null = null;
      // The refusal for a request held to Anthropic, or null for any other.
      let anthropicOnly: string | null = null;
      const refuseNotClaudeCode = (message: string, why: string): void => {
        requestCount++;
        console.log(`[dario] #${requestCount} refused: ${why}`);
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 403, reject: 'claude-code-only',
          ...(requestAuth.key ? { consumer: requestAuth.key.name } : {}),
        });
        res.writeHead(403, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, 'x-dario-upstream-rejection': CLAUDE_CODE_ONLY_REFUSED });
        res.end(JSON.stringify(
          isOpenAI
            ? { error: { message, type: 'permission_error', param: null, code: CLAUDE_CODE_ONLY_REFUSED } }
            : { type: 'error', error: { type: 'permission_error', message } },
        ));
      };
      /** True when the request was held to Anthropic and `provider` is not it: refused, answered. */
      const heldFrom = (provider: string): boolean => {
        if (anthropicOnly === null) return false;
        refuseNotClaudeCode(anthropicOnly, `${ccOnlyExemption} without a Claude Code billing line would go to ${provider}, not Anthropic (claude-code-only)`);
        return true;
      };
      {
        const guardKey = requestAuth.key?.claudeCodeOnly ? requestAuth.key.name : null;
        const guardModel = typeof parsedBody?.model === 'string' ? parsedBody.model.trim() : '';
        const anthropicBound = (claudeCodeOnly || guardKey !== null) && !isOpenAI && !isResponses
          && (cliProviderOverride === null || cliProviderOverride === 'claude')
          && /^claude-/i.test(guardModel)
          && budgetModelsFor(guardModel, {
            modelAliases, modelOverride, fastModelOverride, cliProviderOverride, cliModelRaw, isOpenAI,
            backends,
          }).every((m) => /^claude-/i.test(m));
        const verdict = claudeCodeOnlyVerdict(parsedBody, {
          proxyOn: claudeCodeOnly,
          keyName: guardKey,
          route: isCountTokens ? 'count_tokens' : urlPath === '/v1/messages' ? 'messages' : 'other',
          anthropicBound,
          seatPinned: pinnedAccount !== null,
        });
        if (verdict.kind === 'refuse') {
          refuseNotClaudeCode(verdict.message, `not a Claude Code request (${guardKey !== null && !claudeCodeOnly ? `key "${guardKey}" is` : 'this proxy is'} claude-code-only)`);
          return;
        }
        if (verdict.kind === 'exempt') {
          ccOnlyExemption = verdict.exemption;
          // A pin goes to its Claude seat or is refused, and never falls back;
          // the other two are held to Anthropic and must not fall back either.
          if (verdict.exemption !== 'seat_pin') {
            anthropicOnly = verdict.elsewhere;
            const none: ModelAllows = () => false;
            fallbackAllows = none;
            fallbackPolicy = { allows: none, claude: none, credits: none };
          }
          if (verbose) console.log(`[dario] claude-code-only: ${verdict.exemption} let through without the billing line`);
        }
      }

      const previousResponseId = isResponses && typeof parsedBody?.previous_response_id === 'string'
        ? parsedBody.previous_response_id
        : null;
      const responsePrincipal = requestAuth.key?.hash ?? null;
      const followUpClientModel = previousResponseId !== null && typeof parsedBody?.model === 'string'
        ? parsedBody.model.trim() : null;
      const followUpAlias = followUpClientModel === null ? null : applyModelAlias(followUpClientModel, modelAliases);
      const followUpTarget = followUpAlias ?? followUpClientModel;
      const followUpPrefix = followUpTarget === null ? null : parseProviderPrefix(followUpTarget, backends);
      const followUpNamesAnotherProvider = (followUpPrefix !== null && followUpPrefix.provider !== 'codex')
        || [followUpClientModel, followUpTarget].some((model) => model !== null
          && (parseGrokModel(model)?.prefixed || parseAntigravityModel(model) !== null));
      const rememberedIssuer = previousResponseId === null || followUpNamesAnotherProvider
        ? undefined : responseIssuers.get(previousResponseId);
      const refusePreviousResponse = (message: string): void => {
        requestCount++;
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 400, reject: 'previous_response_not_found',
          ...(requestAuth.key ? { consumer: requestAuth.key.name } : {}),
        });
        res.writeHead(400, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
        res.end(JSON.stringify(codexPreviousResponseError(message)));
      };
      if (rememberedIssuer === null || (rememberedIssuer && rememberedIssuer.principal !== responsePrincipal)) {
        refusePreviousResponse('This previous_response_id is unavailable. Send the full input instead.');
        return;
      }

      // A named key's daily budget (dario#1318 follow-up): what the ledger has
      // counted for this key today against its caps, refused here in the
      // request's own wire shape before anything goes upstream. Checked at
      // request START against completed rows PLUS what is reserved for the
      // key's requests still in flight — each at an upper bound on its cost
      // (keys.ts requestBudgetReservation) until the ledger has the real number
      // — so a burst can complete for at most the cap plus one request.
      // `retry-after` is the UTC day boundary. Served responses carry the same
      // x-dario-budget-* headers so a client can watch its own headroom.
      let keyBudgetHeaders: Record<string, string> = {};
      const refuseOverBudget = (verdict: KeyBudgetVerdict, keyName: string): void => {
        requestCount++;
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 429, reject: `key-budget-${verdict.reason}`, consumer: keyName,
        });
        const inflightNote = verdict.inflight.count > 0
          ? (verdict.reason === 'usd' ? ` + $${verdict.inflight.usd.toFixed(2)} reserved for ${verdict.inflight.count} in flight` : ` + ${verdict.inflight.tokens} reserved for ${verdict.inflight.count} in flight`)
          : '';
        const cap = verdict.reason === 'usd'
          ? `$${verdict.budget.usdPerDay} API-equivalent per day (used $${verdict.usage.usd.toFixed(2)}${inflightNote})`
          : `${verdict.budget.tokensPerDay} tokens per day (used ${verdict.usage.tokens}${inflightNote})`;
        const msg = `key "${keyName}" is over its daily budget of ${cap}; resets at ${new Date(verdict.resetAt).toISOString()} (UTC midnight)`
          + (verdict.retryAfterSec <= BUDGET_INFLIGHT_RETRY_SEC ? '. What is reserved is freed as those requests end: try again in a few seconds' : '');
        res.writeHead(429, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, 'retry-after': String(verdict.retryAfterSec), ...keyBudgetHeaders });
        res.end(JSON.stringify(
          isOpenAI
            ? { error: { message: msg, type: 'rate_limit_error', param: null, code: 'key_budget_exceeded' } }
            : { type: 'error', error: { type: 'rate_limit_error', message: msg } },
        ));
      };
      if (requestAuth.key?.budget && ledger) {
        const inflightNow = keyInflight.get(requestAuth.key.name) ?? EMPTY_RESERVATION;
        const verdict = budgetVerdict(requestAuth.key.budget, ledger.consumerToday(requestAuth.key.name), Date.now(), inflightNow);
        keyBudgetHeaders = budgetHeaders(verdict, requestAuth.key.name);
        if (!verdict.over) {
          // Held at its upper bound until the response is in and the ledger has
          // it — bounded by what dario will SEND: the client's body plus the
          // template's prompt (passthrough adds nothing), and the max_tokens
          // that will go on the wire (the template pins its own default unless
          // --max-tokens=client; passthrough forwards the client's). Priced at
          // the model it will be billed as (dario#1378): a short name or a
          // --model override priced as written fell back to the sonnet-4-6
          // rate, a third of fable's; a model with no published rate is priced
          // at the highest one.
          const pb = parsedBody as Record<string, unknown> | null;
          const clientMax = pb ? (pb.max_tokens ?? pb.max_completion_tokens ?? pb.max_output_tokens) : undefined;
          const outboundMax = passthrough
            ? (typeof clientMax === 'number' ? clientMax : null)
            : resolveMaxTokens(opts.maxTokens, { max_tokens: clientMax });
          const billedAs = budgetModelsFor(typeof pb?.model === 'string' ? (rememberedIssuer ? pb.model.trim() : pb.model) : '', {
            modelAliases, modelOverride, fastModelOverride, cliProviderOverride, cliModelRaw, isOpenAI,
            backends,
            codexIssuerKnown: rememberedIssuer !== undefined,
          });
          budgetReserved = requestBudgetReservation(
            billedAs, body.length, outboundMax, costOfTokensFailClosed, Date.now(),
            passthrough ? 0 : CC_TEMPLATE_PROMPT_BYTES,
          );
          budgetInflightKey = requestAuth.key.name;
          keyInflight.set(budgetInflightKey, addReservation(inflightNow, budgetReserved));
        }
        if (verdict.over) {
          refuseOverBudget(verdict, requestAuth.key.name);
          return;
        }
      }

      /**
       * A budgeted key's request about to go to an API-key backend. The check above ran before
       * routing and held it at a plan's price; from here on it holds the key's whole budget
       * (backendReservation). False when the key has another request out or is over its budget,
       * and the client has been told.
       */
      const admitOnBackend = (backend: BackendCredentials, model: string): boolean => {
        const key = requestAuth.key;
        if (!key?.budget || !ledger || budgetInflightKey === null) return true;
        const others = subtractReservation(keyInflight.get(key.name) ?? budgetReserved, budgetReserved);
        const verdict = budgetVerdict(key.budget, ledger.consumerToday(key.name), Date.now(), others);
        keyBudgetHeaders = budgetHeaders(verdict, key.name);
        if (verdict.over) {
          refuseOverBudget(verdict, key.name);
          return false;
        }
        budgetReserved = backendReservation(backend, model, key.budget);
        keyInflight.set(key.name, addReservation(others, budgetReserved));
        return true;
      };
      const reportBackend = (reqNo: number) => (o: BackendOutcome): void => reportBackendOutcome(o, {
        consumer, reqNo, method: req.method ?? '', urlPath, isOpenAI, queueMs, arrivedAt, continuationLeg,
      });
      /**
       * What a budget in dollars lets go to a backend, asked with the body that goes out: the same for every
       * request to one. It needs a price that is known beforehand, for all that the request can cost.
       */
      const withinPrice = (backend: BackendCredentials, model: string, request: () => Record<string, unknown>): { sent: Record<string, unknown> | null; left: string[] } | { message: string; param: string } => {
        if (budgetReplay) return { param: 'model', message: 'dario sends this request again by itself for a key with a daily budget, and that goes to no API-key backend: nothing would hold it to the budget' };
        if (requestAuth.key?.budget && !ledger) return { param: 'model', message: 'this key has a daily budget, and the ledger it is counted in is off (--no-ledger, DARIO_LEDGER=0), so nothing would hold it on an API-key backend' };
        if (keyBudgetCap !== 'usd') return { sent: null, left: [] };
        const key = 'this key has a daily budget in dollars, and';
        if (buysSearch(model)) return { param: 'model', message: `${key} ":online" buys a search, which no price per token covers: leave it out, or give the key a budget in tokens` };
        if (rateOn(backend, model) === null) {
          return { param: 'model', message: `${key} nobody has said what ${backend.name} charges for this model: set it with \`dario backend price ${backend.name} <in>/<out>\` (USD per million tokens, or \`free\`), or give the key a budget in tokens` };
        }
        const priced = atTokenPrice(backend, request());
        return 'refused' in priced
          ? { param: priced.refused, message: `${key} "${priced.refused}" can make a request cost what no price per token covers: leave it out, or give the key a budget in tokens` }
          : priced;
      };
      const refuseUnpriced = ({ message, param }: { message: string; param: string }): void => {
        res.writeHead(403, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
        res.end(JSON.stringify(isOpenAI
          ? { error: { message, type: 'permission_error', param, code: 'key_budget_unpriced' } }
          : { type: 'error', error: { type: 'permission_error', message } }));
      };
      const backendRoute: BackendRoute = {
        rung: (chain) => apiKeyRung(chain, backends, fallbackAllows, (backend, model) => !('message' in withinPrice(backend, model, () => (isOpenAI ? JSON.parse(body.toString()) : {}) as Record<string, unknown>))),
        send: async (backend, model, chatBody, headers = {}) => {
          const priced = withinPrice(backend, model, () => JSON.parse(chatBody.toString()) as Record<string, unknown>);
          if ('message' in priced) return refuseUnpriced(priced);
          if (!admitOnBackend(backend, model)) return;
          const reqNo = requestCount++;
          await forwardToOpenAI(
            req, res, priced.sent ? Buffer.from(JSON.stringify(priced.sent)) : chatBody, backend, corsOrigin,
            { ...SECURITY_HEADERS, ...keyBudgetHeaders, ...notSentHeader(priced.left), ...headers },
            upstreamTimeoutMs, verbose, false, {}, reportBackend(reqNo), keyBudgetCap !== null,
          );
        },
      };

      // Responses shape → Messages shape, once, before any routing peeks at
      // the body. The translated body is what a continuation re-issues too:
      // the loopback goes to /v1/messages, which is what this body now is.
      // The client's Responses body as written — a ChatGPT-subscription model
      // gets it verbatim (forwardResponsesToCodex), every other route gets the
      // translation.
      let responsesBodyRaw: Record<string, unknown> | null = null;
      // NOTHING IS REFUSED HERE. Routing has not happened yet, so the
      // translation only RECORDS what the Messages shape cannot carry
      // (`t.unsupported`, e.g. previous_response_id). The route decides: the
      // codex passthrough below forwards `responsesBodyRaw` untouched, so a
      // stateful follow-up on a ChatGPT-subscription model reaches the backend
      // that keeps state; only the Claude path, after the codex branch has
      // passed on the request, answers a 400 naming the field. Both halves are
      // asserted in test/responses-inbound-wiring.mjs ("previous_response_id
      // on a ChatGPT-subscription model → forwarded untouched").
      let responsesUnsupported: string[] = [];
      if (isResponses && parsedBody !== null) {
        try {
          responsesBodyRaw = parsedBody;
          const t = responsesRequestToAnthropic(parsedBody);
          if (verbose && t.warnings.length > 0) console.log(`[dario] #${requestCount} /v1/responses: ${t.warnings.join('; ')}`);
          responsesUnsupported = t.unsupported;
          parsedBody = t.body;
          body = Buffer.from(JSON.stringify(t.body));
          clientBodyBytes = body;
        } catch (err) {
          // Only the translator's own verdicts reach the client; anything else
          // is an internal failure and says so without its message.
          const known = err instanceof ResponsesRequestError;
          if (!known && verbose) console.error(`[dario] #${requestCount} /v1/responses translation failed: ${sanitizeError(err)}`);
          res.writeHead(400, { 'Content-Type': 'application/json', ...SECURITY_HEADERS });
          res.end(JSON.stringify({ error: { message: known ? err.message : 'request could not be translated', type: 'invalid_request_error', param: known ? err.param ?? null : null, code: null } }));
          return;
        }
      }

      // A Grok subscription (grok-accounts.ts). Decided here, ahead of shadow compare and of
      // the other providers' routing, and outside their try block: a request this block takes
      // is answered in it, and a `grok:` or `xai:` prefix is binding, so a prefixed request
      // reaches no other provider. The prefix is read from the name the client sent, before any
      // --model-alias, and from an alias's target after it. A bare `grok-*` name is taken only
      // on /v1/chat/completions, with a Grok account stored and no server-wide --model (which
      // replaces every request's model or forces its provider); otherwise it is left to the
      // routing below, as before.
      // On /v1/responses two names are looked at: the one the client sent, and the one the
      // translation above made of it (a model sent with reasoning effort is renamed), which is
      // the name the routing below resolves aliases against. A binding target under either
      // stops the request here.
      const grokNames = [...new Set([responsesBodyRaw?.model, parsedBody?.model].filter((m): m is string => typeof m === 'string'))];
      const grokTargetOf = (name: string): { model: string; prefixed: boolean } | null => {
        const named = parseGrokModel(name);
        if (named?.prefixed) return named;
        // The Antigravity route's own prefix is binding too, so a name that carries it is not
        // resolved as an alias for the Grok route: an alias of that very name whose target is a
        // Grok model would otherwise send an Antigravity-bound conversation to xAI.
        if (parseAntigravityModel(name) !== null) return null;
        const aimed = applyModelAlias(name, modelAliases) ?? name;
        // `grok-desk:qwen` with a backend saved as grok-desk is that backend's, not a grok-* model.
        return parseProviderPrefix(aimed, backends) === null ? parseGrokModel(aimed) : null;
      };
      const grokTargets = grokNames.map(grokTargetOf);
      const grokTarget = grokTargets.find((t) => t?.prefixed) ?? grokTargets[0] ?? null;
      if (parsedBody !== null && grokTarget && (grokTarget.prefixed || (isOpenAI && cliProviderOverride === null && !modelOverride))) {
        if (heldFrom('Grok')) return;
        // The 503s this block answers itself, in the shape a chat completions client reads.
        const grokUnavailable = (message: string, extraHeaders: Record<string, string> = {}, account?: string): void => {
          res.writeHead(503, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, ...extraHeaders });
          res.end(JSON.stringify({ error: { message, type: 'server_error', param: null, code: 'grok_account_unavailable' }, ...(account ? { account } : {}) }));
        };
        // A store that cannot be listed is not "no account": the request is answered here and
        // goes to no other provider.
        const grokStoreUnreadable = (err: unknown): void => {
          const why = (err as NodeJS.ErrnoException)?.code ?? 'unknown error';
          console.log(`[dario] #${requestCount} grok account store could not be read (${why}): 503`);
          grokUnavailable(`The Grok account store (~/.dario/grok-accounts) could not be read (${why}), so this request was not routed.`);
        };
        let grokStored = false;
        if (isOpenAI) {
          try {
            grokStored = (await listGrokAccountAliases()).length > 0;
          } catch (err) {
            requestCount++;
            grokStoreUnreadable(err);
            return;
          }
        }
        if (grokTarget.prefixed && (!grokStored || grokTarget.model === '')) {
          requestCount++;
          const message = !isOpenAI
            ? 'a grok: or xai: prefix is served on /v1/chat/completions only'
            : grokTarget.model === ''
              ? 'a grok: or xai: prefix needs a model name after it'
              : 'a grok: or xai: prefix needs a Grok account, and none is stored; run `dario add grok`';
          res.writeHead(400, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, 'x-dario-upstream-rejection': MODEL_UNROUTABLE });
          res.end(JSON.stringify(isOpenAI
            ? { error: { message, type: 'invalid_request_error', param: 'model', code: 'model_not_found' } }
            : { type: 'error', error: { type: 'invalid_request_error', message } }));
          return;
        }
        if (grokStored) {
          requestCount++;
          // The refusals that need nothing from xAI come first, so none of them refreshes the sign-in.
          if (pinnedAccount) {
            res.writeHead(409, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
            res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `${SEAT_PIN_HEADER} names a Claude pool seat, but this request routes to grok; drop the header or ask for a Claude model` } }));
            return;
          }
          // Grok requests are not written to the ledger, so a key with a daily budget would spend none of it here.
          if (requestAuth.key?.budget) {
            const message = `key "${requestAuth.key.name}" has a daily budget, and Grok requests are not metered; use a key without a budget for Grok models`;
            res.writeHead(403, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
            res.end(JSON.stringify({ error: { message, type: 'permission_error', param: 'model', code: 'key_budget_unmetered' } }));
            return;
          }
          // One of dario's own replays (a continuation leg, the family fallback's re-send) comes in
          // under the root key, so the budget check above cannot see the key the client used. This
          // route takes no failover, so a replay is refused here whatever it carries.
          if (requestDepth > 0 || req.headers[FAMILY_FALLBACK_LEG_HEADER] !== undefined) {
            const message = 'dario does not replay a request onto the Grok subscription.';
            res.writeHead(429, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
            res.end(JSON.stringify({ error: { message, type: 'rate_limit_error', param: null, code: 'fallback_not_allowed' } }));
            return;
          }
          // The body goes to xAI as bytes, so it must name `model` once: with two members the one
          // checked and routed on here (the last) need not be the one xAI reads. A name that was
          // prefixed or aliased goes out as the bare model, with the bytes of that value replaced and
          // the rest of the body as it came in; a body whose name needs no change goes out whole.
          const grokModelSpan = modelValueSpan(body);
          const grokBody = grokModelSpan === null ? null
            : grokTarget.model === parsedBody.model ? body : withModelName(body, grokTarget.model, grokModelSpan);
          if (grokBody === null) {
            res.writeHead(400, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
            res.end(JSON.stringify({ error: { message: 'the request body names `model` more than once', type: 'invalid_request_error', param: 'model', code: null } }));
            return;
          }
          let grokCreds: GrokAccountCredentials | null;
          try {
            grokCreds = await getFreshGrokAccount();
          } catch (err) {
            // The listing inside getFreshGrokAccount is the only other thing it throws.
            if (!(err instanceof GrokCredentialsUnavailableError)) { grokStoreUnreadable(err); return; }
            console.log(`[dario] #${requestCount} grok account ${err.alias} credentials unavailable: 503`);
            // 400 and 401 mean xAI refused the stored sign-in; anything else may clear, and the next request asks again.
            const rejected = err.status === 400 || err.status === 401;
            grokUnavailable(err.message, rejected ? { 'x-dario-upstream-rejection': 'credential_rejected' } : {}, err.alias);
            return;
          }
          if (!grokCreds) {
            // Stored a moment ago and gone now, or the first file by name is not an account record.
            grokUnavailable('The stored Grok account could not be read; see `dario grok list`.');
            return;
          }
          if (verbose) console.log(`[dario] #${requestCount} ${req.method} ${urlPath} (model: ${modelForLog(grokTarget.model)}) → grok subscription (${grokCreds.alias})`);
          // The client's own x-grok-conv-id goes on as sent; without one, dario names the
          // conversation by how it starts, so its turns reach the server holding its cached prompt.
          const clientConvId = req.headers['x-grok-conv-id'];
          const grokConvId = typeof clientConvId === 'string' && clientConvId !== '' ? clientConvId : grokConversationId(parsedBody.messages);
          await forwardToOpenAI(
            req, res, grokBody,
            { provider: 'grok', name: `grok:${grokCreds.alias}`, apiKey: grokCreds.accessToken, baseUrl: GROK_API_BASE_URL },
            corsOrigin, SECURITY_HEADERS, upstreamTimeoutMs, verbose, true,
            grokConvId === null ? {} : { 'x-grok-conv-id': grokConvId },
          );
          return;
        }
      }

      // An Antigravity account (antigravity-accounts.ts). Reached only by an `antigravity:` prefix,
      // on the name the client sent or on the target of a --model-alias; no bare model name goes
      // there. Decided here for the reasons the Grok block above gives: a request this block takes
      // is answered in it, so a prefixed request reaches no other provider.
      // As in the Grok block, on /v1/responses both names are looked at: the one the client sent and
      // the one the translation made of it, and the prefix under either is binding.
      const antigravityModel = [...new Set([responsesBodyRaw?.model, parsedBody?.model].filter((m): m is string => typeof m === 'string'))]
        .map((name) => parseAntigravityModel(name) ?? parseAntigravityModel(applyModelAlias(name, modelAliases) ?? name))
        .find((model) => model !== null) ?? null;
      if (parsedBody !== null && antigravityModel !== null) {
        if (heldFrom('Antigravity')) return;
        requestCount++;
        const refuse = (status: number, message: string, type: string, code: string, extra: Record<string, string> = {}): void => {
          res.writeHead(status, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, ...extra });
          res.end(JSON.stringify(isOpenAI
            ? { error: { message, type, param: 'model', code } }
            : { type: 'error', error: { type, message } }));
        };
        // The 503s this block answers itself, in the shape a chat completions client reads.
        const antigravityUnavailable = (message: string, extraHeaders: Record<string, string> = {}, account?: string): void => {
          res.writeHead(503, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, ...extraHeaders });
          res.end(JSON.stringify({ error: { message, type: 'server_error', param: null, code: 'antigravity_account_unavailable' }, ...(account ? { account } : {}) }));
        };
        // A store that cannot be listed is not "no account": the request is answered 503.
        const antigravityStoreUnreadable = (err: unknown): void => {
          const why = (err as NodeJS.ErrnoException)?.code ?? 'unknown error';
          console.log(`[dario] #${requestCount} antigravity account store could not be read (${why}): 503`);
          antigravityUnavailable(`The Antigravity account store (~/.dario/antigravity-accounts) could not be read (${why}), so this request was not served.`);
        };
        let antigravityStored = false;
        if (isOpenAI && antigravityModel !== '') {
          try {
            antigravityStored = (await listAntigravityAccountAliases()).length > 0;
          } catch (err) {
            antigravityStoreUnreadable(err);
            return;
          }
        }
        const unroutable = !isOpenAI
          ? 'an antigravity: prefix is served on /v1/chat/completions only'
          : antigravityModel === ''
            ? 'an antigravity: prefix needs a model name after it'
            : !antigravityStored
              ? 'an antigravity: prefix needs an Antigravity account, and none is stored; see docs/antigravity.md before running `dario add antigravity`'
              : null;
        if (unroutable !== null) {
          refuse(400, unroutable, 'invalid_request_error', 'model_not_found', { 'x-dario-upstream-rejection': MODEL_UNROUTABLE });
          return;
        }
        // The refusals that need nothing from Google come first, so none of them refreshes the sign-in.
        if (pinnedAccount) {
          refuse(409, `${SEAT_PIN_HEADER} names a Claude pool seat, but this request routes to antigravity; drop the header or ask for a Claude model`, 'invalid_request_error', 'seat_pin_unroutable');
          return;
        }
        // Antigravity requests are not written to the ledger, so a key with a daily budget would spend none of it here.
        if (requestAuth.key?.budget) {
          refuse(403, `key "${requestAuth.key.name}" has a daily budget, and Antigravity requests are not metered; use a key without a budget for the Antigravity route`, 'permission_error', 'key_budget_unmetered');
          return;
        }
        // One of dario's own replays (a continuation leg, the family fallback's re-send) comes in
        // under the root key, so the budget check above cannot see the key the client used. This
        // route takes no failover, so a replay is refused here whatever it carries.
        if (requestDepth > 0 || req.headers[FAMILY_FALLBACK_LEG_HEADER] !== undefined) {
          refuse(429, 'dario does not replay a request onto the Antigravity account.', 'rate_limit_error', 'fallback_not_allowed');
          return;
        }
        // The request is parsed and written out again for Antigravity, so a number in it that JavaScript
        // does not keep exactly (in a tool call's arguments sent as an object, in a tool's schema) would
        // arrive changed, and the parsed body no longer shows it. The body's own text does.
        if (hasInexactNumber(body.toString('utf8'))) {
          refuse(400, 'the request holds a number that cannot be kept exactly on the Antigravity route (an integer past 2^53, or more digits than a double carries); send it as a string', 'invalid_request_error', 'unsupported_on_route');
          return;
        }
        let antigravityRequest: Record<string, unknown>;
        try {
          antigravityRequest = chatToAntigravityRequest(parsedBody);
        } catch (err) {
          if (!(err instanceof AntigravityRequestError)) throw err;
          refuse(400, err.message, 'invalid_request_error', 'unsupported_on_route');
          return;
        }
        let antigravityCreds: AntigravityAccountCredentials | null;
        try {
          antigravityCreds = await getFreshAntigravityAccount();
        } catch (err) {
          // The listing inside getFreshAntigravityAccount is the only other thing it throws.
          if (!(err instanceof AntigravityCredentialsUnavailableError)) { antigravityStoreUnreadable(err); return; }
          console.log(`[dario] #${requestCount} antigravity account ${err.alias} credentials unavailable: 503`);
          // invalid_grant means Google refused the stored sign-in; anything else may clear, and the next request asks again.
          antigravityUnavailable(err.message, err.rejected ? { 'x-dario-upstream-rejection': 'credential_rejected' } : {}, err.alias);
          return;
        }
        if (!antigravityCreds) {
          // Stored a moment ago and gone now, or the first file by name is not an account record.
          antigravityUnavailable('The stored Antigravity account could not be read; see `dario antigravity list`.');
          return;
        }
        if (verbose) console.log(`[dario] #${requestCount} ${req.method} ${urlPath} (model: ${modelForLog(antigravityModel)}) → antigravity (${antigravityCreds.alias})`);
        const streamOptions = parsedBody.stream_options as { include_usage?: unknown } | null | undefined;
        await forwardToAntigravity(
          res, antigravityRequest, antigravityModel,
          { on: parsedBody.stream === true, includeUsage: streamOptions?.include_usage === true },
          antigravityCreds, corsOrigin, SECURITY_HEADERS, upstreamTimeoutMs, verbose,
        );
        return;
      }

      // Provider prefix (v3.10.0). If the body's model field is `<provider>:<model>`
      // with a recognized prefix, strip the prefix and force routing regardless of
      // regex. CLI-level `--model=<provider>:<name>` applies the same override
      // server-wide. Rewrites the body in place once so both code paths below
      // see the stripped model name.
      //
      // MODEL_ALIASES resolution (v3.36): on the claude/anthropic prefix path,
      // resolve short names (`opus`/`sonnet`/`haiku`) to canonical Anthropic
      // model IDs at request time. Without this, `claude:opus` would forward
      // `model: "opus"` upstream and Anthropic 400's it. The CLI parser
      // (--model=opus) already does this at startup; the request-time path
      // didn't until now. Important for the Cursor BYOK workaround in
      // dario#190 where users have to use a colon-prefix to dodge Cursor's
      // built-in `claude-*` name collision (Cursor reroutes any name it
      // recognizes through its own Anthropic gateway, bypassing localhost).
      let forcedProvider: 'openai' | 'claude' | 'codex' | null = cliProviderOverride;
      // The saved backend an API-key request goes to. Undefined until something names one.
      const backendFor = isOpenAI ? backendForPrefix : backendNamed;
      let namedBackend: BackendCredentials | null | undefined = cliBackendPrefix !== null ? backendFor(cliBackendPrefix, backends) : undefined;
      // The model as asked for, prefix included, for the refusal when nothing settles on a backend.
      let askedModel = '';
      let codexRequestModel = '';
      let responsesEffort: EffortValue | undefined;
      let requestEffort: EffortValue | undefined; // dario#419 — per-request effort parsed from a model-name suffix (model:high / model-high)
      // `parsedBody` was parsed by the invalid-body guard above and is shared
      // with the template-build block further down so the same bytes are not
      // JSON.parsed twice per request (#642-audit). Mutations in the prefix block
      // re-serialize `body` FROM this object, so it always represents the current
      // body.
      if (parsedBody !== null) {
        try {
          const parsed = parsedBody;
          // User-defined aliases first — before provider-prefix parsing, so
          // an alias target carrying a prefix (`my-fast` → `openai:gpt-4o`)
          // retargets the backend through the existing machinery below.
          const clientModel = typeof responsesBodyRaw?.model === 'string'
            ? responsesBodyRaw.model.trim()
            : typeof parsed.model === 'string' ? parsed.model : '';
          const translatedModel = typeof parsed.model === 'string' ? parsed.model : '';
          responsesEffort = responsesBodyRaw && translatedModel !== clientModel
            ? parseEffortSuffix(translatedModel).effort : undefined;
          const aliasTarget = followUpClientModel === null ? applyModelAlias(clientModel, modelAliases) : followUpAlias;
          const rawModel = aliasTarget ?? clientModel;
          if (rawModel !== translatedModel) {
            parsed.model = rawModel;
            body = Buffer.from(JSON.stringify(parsed));
            if (verbose && aliasTarget !== null) console.log('[dario] model alias: ' + clientModel + ' -> ' + aliasTarget);
          }
          askedModel = rawModel;
          const named = rememberedIssuer ? rawModel : shorthandAmong(rawModel, backends);
          const prefix = parseProviderPrefix(named, backends);
          codexRequestModel = prefix?.model ?? rawModel;
          if (prefix) {
            forcedProvider = prefix.provider;
            if (prefix.provider === 'openai') namedBackend = backendFor(named.slice(0, named.indexOf(':')), backends);
            // dario#419 — optional effort suffix (model:high / model-high). Claude
            // path ONLY: OpenAI backends keep their own -high/-low suffixes, so we
            // strip it before the alias lookup only when routing to the subscription.
            let providerModel = prefix.model;
            if (prefix.provider === 'claude') {
              const eff = parseEffortSuffix(providerModel);
              requestEffort = responsesEffort ?? eff.effort;
              if (eff.effort) providerModel = eff.model;
            }
            const resolvedModel = prefix.provider === 'claude'
              ? resolveClaudeAlias(providerModel)
              : providerModel;
            parsed.model = resolvedModel;
            body = Buffer.from(JSON.stringify(parsed));
            if (verbose) {
              const aliasNote = resolvedModel !== providerModel ? ` (alias: ${providerModel} → ${resolvedModel})` : '';
              const effNote = requestEffort ? ` (effort: ${requestEffort})` : '';
              console.log(`[dario] provider prefix: ${rawModel} → ${prefix.provider} backend with model ${resolvedModel}${aliasNote}${effNote}`);
            }
          } else if (rememberedIssuer) {
            forcedProvider = 'codex';
          } else if (cliProviderOverride === 'openai' && cliModelRaw) {
            // --model=openai:<name> forces the openai backend and replaces
            // the model name server-wide. Body gets rewritten so the openai
            // route below sees the CLI-chosen model.
            parsed.model = cliModelRaw;
            body = Buffer.from(JSON.stringify(parsed));
          } else if (isOpenAI && forcedProvider === null && backends.some((b) => catalogPresetFor(b)?.catalog.bareModel?.test(rawModel))) {
            // On a preset's direct endpoint, its own model ids (MiniMax-M*, including
            // saved legacy ids) use the compatible backend unchanged. Gateway ids still
            // need a prefix, and so does an id two saved backends serve.
            forcedProvider = 'openai';
            namedBackend = backendForBareModel(rawModel, backends);
          } else if (previousResponseId === null && !isOpenAIModel(rawModel) && forcedProvider !== 'openai') {
            // dario#419 — bare Claude model name carrying an effort suffix with no
            // provider prefix (e.g. Cursor's `claude-opus-4-8-high`). OpenAI-bound
            // models are excluded so their own suffixes pass through untouched.
            const eff = parseEffortSuffix(rawModel);
            requestEffort = responsesEffort ?? eff.effort;
            if (eff.effort) {
              parsed.model = eff.model;
              body = Buffer.from(JSON.stringify(parsed));
              if (verbose) console.log(`[dario] effort suffix: ${rawModel} → model ${eff.model} (effort: ${eff.effort})`);
            }
          }
        } catch { /* not JSON — fall through */ }
      }
      // A provider the prefix or --model forced, after aliases: the one routing
      // below will honour.
      if (forcedProvider !== null && forcedProvider !== 'claude' && heldFrom(forcedProvider === 'codex' ? 'a ChatGPT seat' : 'the openai-compatible backend')) return;

      // Shadow compare (v6.0.0) — the full rationale is in compare.ts. Armed
      // per request by `x-dario-compare: <model>`, it runs the same prompt past
      // the other model family BESIDE the real answer and keeps both. Hooked in
      // here, ahead of routing, so it covers whichever provider ends up serving.
      //
      // Nothing below is allowed to depend on it: the tee only observes bytes
      // already on their way out, the comparison is never awaited by the
      // request, and every failure path resolves rather than throws.
      // A named key's default effort (`dario keys create --effort=low`) fills in
      // when nobody named one: no suffix on the model, no effort field in the
      // body. --effort / DARIO_EFFORT keeps winning over it, as it does over the
      // client, and a client that set its own effort is never overruled by a
      // default. Why this knob is per key: a reasoning model at its default
      // effort can spend most of its output thinking on work that did not need
      // it, and the lane that needs the cap is one consumer, not the proxy.
      // A Responses client names its effort in `reasoning.effort`, which the
      // translation above turns into a model suffix, so the raw body is read too.
      const keyDefaultEffort: EffortValue | undefined =
        requestAuth.key?.effort && !requestNamesEffort(parsedBody) && !requestNamesEffort(responsesBodyRaw)
          ? requestAuth.key.effort : undefined;
      // The pin outranks a key default only when it names a level. `client`
      // means "leave the client's choice alone", and a key default exists only
      // when the client chose nothing, so under `client` the default applies.
      const pinnedEffort: EffortValue | undefined =
        opts.effort === 'client' && keyDefaultEffort ? undefined : opts.effort;
      // On the Codex translated route a client's thinking budget IS its effort
      // choice (it becomes `reasoning.effort` there), so a key default must not
      // replace it. The proxy pin has never reached the Codex backend.
      const codexKeyEffort: EffortValue | undefined =
        keyDefaultEffort && thinkingToReasoningEffort(parsedBody?.thinking as AnthropicThinkingConfig | undefined) === undefined
          ? keyDefaultEffort : undefined;

      // Never beside a request held to Anthropic: the comparison is a ChatGPT
      // generation of the same prompt. Nor beside a token count, which has no
      // answer to compare.
      const compareAsked = readCompareTarget(req.headers as unknown as Record<string, unknown>);
      if (compareAsked && anthropicOnly !== null) {
        console.log(`[dario] #${requestCount} compare vs ${compareAsked} skipped: ${ccOnlyExemption} passed claude-code-only on Anthropic alone`);
      }
      const compareTarget = anthropicOnly === null && !isCountTokens ? compareAsked : null;
      if (compareTarget && previousResponseId === null) {
        const compareShape = isOpenAI ? ('openai' as const) : ('anthropic' as const);
        // Snapshot the body NOW. `body` is reassigned later by the codex→Claude
        // fall-through, and the finish callback below closes over it — so a
        // comparison on a request that failed over would record the SWAPPED
        // model as `primaryModel` and the swapped payload as the "verbatim"
        // request. That record would then quietly attribute the primary answer
        // to the wrong model family, which is worse than having no record: the
        // whole point of the log is deciding which family did better.
        const compareRequestBody = Buffer.from(body);
        // The real response, not `res`: on /v1/responses `res` is a Proxy whose write
        // reaches the real one, so a tee set through it would call itself forever.
        const tee = teeResponse(rawRes);
        res.setHeader(COMPARE_RESULT_HEADER, compareTarget);
        // Started before the primary is dispatched so the two overlap; holding
        // it until afterwards would double the wall-clock of a comparison
        // nobody is waiting on, for no benefit.
        const running = runCompare({
          body: compareRequestBody,
          shape: compareShape,
          targetModel: compareTarget,
          allows: fallbackAllows,
          corsOrigin,
          timeoutMs: upstreamTimeoutMs,
          verbose,
        });
        res.on('finish', () => {
          void running.then((result) => {
            let request: unknown = null;
            try { request = JSON.parse(compareRequestBody.toString()); } catch { /* recorded as null */ }
            const asObj = (request ?? {}) as Record<string, unknown>;
            const written = writeCompareRecord({
              ts: new Date().toISOString(),
              path: urlPath,
              shape: compareShape,
              streaming: asObj.stream === true,
              primaryModel: typeof asObj.model === 'string' ? asObj.model : '(unknown)',
              comparedModel: compareTarget,
              request,
              primary: tee.captured(),
              compare: result.side,
              ...(result.skipped ? { skipped: result.skipped } : {}),
            });
            if (written) console.log(`[dario] compare vs ${compareTarget} -> ${written}`);
            else if (result.skipped) console.log(`[dario] compare vs ${compareTarget} skipped: ${result.skipped}`);
          });
        });
      }

      // Multi-provider routing (v3.6.0+). When an OpenAI-compat backend is
      // configured and the request is on /v1/chat/completions with a
      // GPT-family model (or a forced `openai:` prefix), forward it straight
      // through to the backend instead of running it through the Claude
      // template path. Requests on /v1/messages or with Claude-family models
      // fall through to existing behavior.
      //
      // The decision itself lives in provider-adapter.ts (`route`): `route(...)
      // .provider === 'openai'` is exactly the prior inline condition
      // (`backends.length > 0 && isOpenAI && forcedProvider !== 'claude' &&
      // (forcedProvider === 'openai' || isOpenAIModel(model))`), consolidated so
      // the routing rule is testable and lives in one place. Which of the saved
      // backends takes it is settled by `namedBackend`.
      //
      // `codex` joins as a third provider (dario#1009/#1010): an OpenAI-shape
      // request naming a model the ChatGPT backend LISTS for the stored account
      // (or carrying a `codex:`/`chatgpt:` prefix) is served from that
      // subscription, via the chat/completions⇄Responses translation in
      // codex-backend.ts. It ranks above the openai adapter so a listed slug
      // reaches the subscription even when an API-key backend is configured too.
      if (body.length > 0) {
        try {
          let rawModel = String(parsedBody?.model ?? '');
          // A `/v1/responses` request that may belong to a stored thread: one
          // that names `previous_response_id`, and one that does not set
          // `store: false` and so may be named by a later request. Load has no
          // say in its seat: it is not placed by load, and it keeps bindings
          // of its own (codexKeyFor), so it never follows a conversation with
          // the same opening that load moved, and nothing that later happens
          // to that conversation's binding moves it.
          const mayJoinStoredThread = isResponses && responsesBodyRaw !== null
            && (responsesBodyRaw.previous_response_id != null || responsesBodyRaw.store !== false);
          // The resume of such a request's stream is one too (STORED_THREAD_LEG_HEADER).
          const resumesStoredThread = requestDepth > 0 && req.headers[STORED_THREAD_LEG_HEADER] !== undefined;
          if (mayJoinStoredThread || resumesStoredThread) storedThreadRequests.add(req);
          const keySeatAlias = keySeats.get(req);
          const codexStickyKey = codexRouteKeyFor(req, parsedBody ? stickyKeyForBody(parsedBody) : null, keySeatAlias);
          const requestedModel = codexRequestModel || rawModel;
          const listedCodexModels = (seat: CodexAccountCredentials): readonly string[] | null => {
            const catalog = cachedCodexCatalog(seat);
            return catalog.authoritative ? catalog.slugs : null;
          };
          const acceptsCodex = forcedProvider === null || forcedProvider === 'codex';
          const issuer = acceptsCodex ? rememberedIssuer : undefined;
          let lookupMessage = issuer?.identity.verified
            ? 'The ChatGPT login that issued this previous_response_id is unavailable. Send the full input instead.'
            : 'The ChatGPT login for this previous_response_id is unknown. Send the full input or configure DARIO_CODEX_ACCOUNT to name the issuing seat.';
          const pausedMessage = (alias: string) => `The ChatGPT seat ${alias}, which holds this previous_response_id, is paused. Resume it with \`dario codex resume ${alias}\`, or send the full input instead.`;
          const pausedSeats = acceptsCodex ? await pausedCodexSeats() : new Set<string>();
          let codexScope: CodexAccountCredentials | null = null;
          let codexRouteModels: readonly string[] = [];
          let codexRoute: CodexRoute | null = null;
          const scopedFollowUp = acceptsCodex && previousResponseId !== null;
          let stored: CodexAccountCredentials | null = null;
          if (issuer?.identity.verified) {
            stored = await loadCodexAccount(issuer.alias);
            if (!stored || !matchesCodexResponseIssuer(issuer, stored) || pausedSeats.has(issuer.alias)) {
              refusePreviousResponse(stored && pausedSeats.has(issuer.alias) ? pausedMessage(issuer.alias) : lookupMessage);
              return;
            }
            codexScope = stored;
          } else if (scopedFollowUp) {
            const aliases = await listCodexAccountAliases();
            const configured = await Promise.all(aliases.map(loadCodexAccount));
            codexRouteModels = configured.flatMap((seat) => seat ? listedCodexModels(seat) ?? [] : []);
            const pin = process.env.DARIO_CODEX_ACCOUNT || (aliases.length === 1 ? aliases[0] : null);
            const scoped = pin && (!issuer || issuer.alias === pin) ? await loadCodexAccount(pin) : null;
            if (scoped && pausedSeats.has(scoped.alias)) lookupMessage = pausedMessage(scoped.alias);
            else if (scoped && scoped.alias === pin && (!issuer || matchesCodexResponseIssuer(issuer, scoped))) stored = codexScope = scoped;
            if (!stored && codexRouteModels.length === 0 && forcedProvider !== 'codex') {
              stored = (await pickCodexAccount())?.account ?? await soonestCodexSeat();
            }
          } else if (rawModel && acceptsCodex && await hasAnyCodexAccount()) {
            for (let attempt = 0; attempt < CODEX_ROUTE_ATTEMPTS; attempt++) {
              const route = await resolveCodexRoute(requestedModel, codexStickyKey, forcedProvider === 'codex', keySeatAlias, fallbackAllows);
              if (route && (!route.creds || route.pinned || route.bound === codexStickyAliasFor(codexStickyKey))) {
                codexRoute = route;
                break;
              }
            }
            if (!codexRoute && !(forcedProvider === null && /^claude-/i.test(requestedModel))) {
              const message = 'ChatGPT seat routing changed while preparing the request. Retry shortly.';
              requestCount++;
              res.writeHead(503, { ...JSON_HEADERS, 'Retry-After': '1' });
              res.end(JSON.stringify(isOpenAI || isResponses
                ? { error: { type: 'upstream_unavailable', message } }
                : { type: 'error', error: { type: 'api_error', message } }));
              return;
            }
          }
          let codexCreds = codexRoute?.creds ?? null;
          let codexUnavailable = codexRoute?.unavailable ?? null;
          let codexModels = codexRoute?.catalog ?? [];
          const checkIssuer = codexScope ? checkCodexIssuer(codexScope, lookupMessage) : undefined;
          if (stored) {
            try {
              codexCreds = await getFreshCodexAccount(stored);
              if (await checkIssuer?.(codexCreds)) {
                refusePreviousResponse(lookupMessage);
                return;
              }
              codexModels = await getCodexModelSlugs(codexCreds);
            } catch (err) {
              if (!(err instanceof CodexCredentialsUnavailableError)) throw err;
              if (await checkIssuer?.(stored)) {
                refusePreviousResponse(lookupMessage);
                return;
              }
              codexUnavailable = err;
              codexModels = (codexScope ? listedCodexModels(stored) : peekCodexModelSlugs(stored.alias)) ?? [];
            }
          }
          // dario#1260 — an effort suffix on a CODEX model (`gpt-5.6-terra:high`).
          // The two strip sites further up deliberately leave OpenAI-shaped names
          // alone: an openai-compat backend may serve a model whose real id ends
          // in `-high`/`-low`, and stripping there would rewrite a legitimate
          // name against a catalog this proxy cannot see. Codex is the one
          // provider that publishes its routable set, so here — and only here —
          // the ambiguity is decidable: strip when the name as written matches no
          // slug and the stripped name matches one.
          //
          // That guard is what makes this strictly additive. The only requests
          // whose routing changes are the ones that answer 400 `model_unroutable`
          // today, because a name that already routes is never re-read.
          //
          // Only a follow-up of a stored response is read here, against its own
          // seat's list. Every other request was resolved against the list of
          // the seat its route names (codexWireModel, below).
          const ownModelEvidence = scopedFollowUp && codexCreds
            ? listedCodexModels(codexCreds)
            : codexModels;
          if (scopedFollowUp && rawModel && ownModelEvidence?.length && !isCodexModel(rawModel, ownModelEvidence)) {
            const eff = parseEffortSuffix(rawModel);
            if (eff.effort && isCodexModel(eff.model, ownModelEvidence)) {
              if (verbose) console.log(`[dario] effort suffix: ${rawModel} → model ${eff.model} (codex, effort: ${eff.effort})`);
              requestEffort = eff.effort;
              rawModel = eff.model;
              // The suffix must not survive into the outbound body: the backend
              // 400s on a slug it does not list, which is the very failure this
              // fixes. `body` is re-serialized from `parsedBody` exactly as the
              // alias and provider-prefix blocks above do.
              if (parsedBody) parsedBody.model = rawModel;
              body = Buffer.from(JSON.stringify(parsedBody));
            }
          }
          const destinationModels = codexRoute?.seat?.slugs ?? [];
          const codexCooling = codexRoute?.retryAfterMs && codexRoute.seat
            ? { alias: codexRoute.seat.account.alias, retryAfterMs: codexRoute.retryAfterMs }
            : undefined;
          const initialWire = codexWireModel(requestedModel, destinationModels);
          if (codexRoute?.owned && parsedBody) {
            rawModel = initialWire.model;
            requestEffort = initialWire.effort ?? requestEffort;
            parsedBody.model = rawModel;
            body = Buffer.from(JSON.stringify(parsedBody));
          }
          const requestPoolFallbackModels = selectPoolFallbackModels(poolFallbackSpec, rawModel);
          const requestPoolFallbackModel = requestPoolFallbackModels[0] ?? null;
          const routingModels = [...codexModels, ...codexRouteModels];
          const suffix = scopedFollowUp && !issuer?.identity.verified ? parseEffortSuffix(rawModel) : null;
          const peerBase = suffix?.effort && !isCodexModel(rawModel, ownModelEvidence ?? [])
            && isCodexModel(suffix.model, codexRouteModels) ? suffix : null;
          const routingModel = peerBase && !isCodexModel(rawModel, routingModels) ? peerBase.model : rawModel;
          const decision = routeProvider({
            isOpenAIPath: isOpenAI,
            model: codexRoute?.owned ? codexWireModel(requestedModel, codexModels).model : routingModel,
            forcedProvider,
            hasOpenAIBackend: backends.length > 0,
            hasCodexAccount: codexRoute?.owned || codexCreds !== null || codexUnavailable !== null || codexRouteModels.length > 0 || (scopedFollowUp && forcedProvider === 'codex'),
            codexModels: routingModels,
            poolFallbackModel: requestPoolFallbackModel,
            poolSize: pool.size,
          });
          if (decision.provider !== 'claude' && heldFrom(decision.provider === 'codex' ? 'a ChatGPT seat' : 'the openai-compatible backend')) return;
          if (scopedFollowUp && decision.provider === 'codex') {
            if (!codexScope) {
              refusePreviousResponse(lookupMessage);
              return;
            }
            if (peerBase && codexCreds) {
              if (!ownModelEvidence?.length || isCodexModel(rawModel, codexRouteModels)) {
                refusePreviousResponse('The pinned ChatGPT seat has no unambiguous model match for this previous_response_id. Resend the full input without previous_response_id.');
                return;
              }
              rawModel = peerBase.model;
              requestEffort = peerBase.effort;
              if (parsedBody) parsedBody.model = rawModel;
              body = Buffer.from(JSON.stringify(parsedBody));
            }
          }
          // A pin names a Claude POOL seat, so it is only meaningful for a request
          // this proxy would dispatch through that pool. Provider routing happens
          // here, BEFORE selectPoolAccount(), so a pinned request naming a Codex or
          // OpenAI-backend model would otherwise be answered by that leg and report
          // the wrong thing healthy — the same silent-wrong-leg outcome as the
          // api-key case above. Refuse it instead.
          if (pinnedAccount && decision.provider !== 'claude') {
            requestCount++;
            res.writeHead(409, JSON_HEADERS);
            res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `${SEAT_PIN_HEADER} names a Claude pool seat, but this request routes to ${decision.provider}; drop the header or ask for a Claude model` } }));
            return;
          }
          // Only Anthropic counts tokens: the ChatGPT route has no such call and
          // would run a generation. The status is the one Anthropic gives a model
          // it does not serve.
          if (isCountTokens && decision.provider !== 'claude') {
            requestCount++;
            res.writeHead(404, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
            res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: `count_tokens counts for Claude models only; this model is served by ${decision.provider === 'codex' ? 'a ChatGPT subscription' : 'an API-key backend'}, which has no token count` } }));
            return;
          }
          if (codexRoute?.ownershipUnknown
            && (forcedProvider === 'codex' || decision.provider === 'codex' || decision.provider === 'openai' || isOpenAIModel(requestedModel))) {
            requestCount++;
            const message = 'ChatGPT model ownership could not be verified because a seat catalog is unavailable.';
            res.writeHead(503, JSON_HEADERS);
            res.end(JSON.stringify(isOpenAI || isResponses
              ? { error: { type: 'upstream_unavailable', message } }
              : { type: 'error', error: { type: 'api_error', message } }));
            return;
          }
          if (codexRoute?.pinNoFit) {
            requestCount++;
            const message = `The pinned ChatGPT seat "${codexRoute.seat?.account.alias}" does not list "${requestedModel}".`;
            res.writeHead(400, JSON_HEADERS);
            const error = { type: 'invalid_request_error', message };
            res.end(JSON.stringify(isOpenAI || isResponses ? { error } : { type: 'error', error }));
            return;
          }
          if (rawModel && codexUnavailable && decision.provider === 'codex') {
            requestCount++;
            writeCodexCredentialsUnavailable(codexUnavailable, isOpenAI ? 'openai' : 'anthropic');
            return;
          }
          if (rawModel && (codexCreds || codexCooling) && decision.provider === 'codex') {
            if (fallbackWireRefused(() => wireModelOf(body))) return;
            if (verbose) {
              console.log(`[dario] #${requestCount} ${req.method} ${urlPath} (model: ${rawModel}) → codex account ${codexCreds?.alias ?? codexCooling?.alias}`);
            }
            requestCount++;
            // Symmetric failover (v6.0.0). When the chain nominates a model the
            // Claude pool can serve and there are seats to serve it, let the
            // subscription DECLINE a 429/5xx rather than pass it to the client,
            // and pick the request back up on the Claude path below. Before
            // this, a rate-limited ChatGPT plan was terminal for a gpt-bound
            // request even with an idle Claude pool sitting right beside it.
            // Resolve chain entries exactly as a request model is resolved —
            // operator --model-alias first, then pinned + catalog aliases — so
            // `backup` or `opus48` in the chain works the way it does on a
            // request, and the classifier validates the id that would actually
            // be forwarded. The entry's own effort suffix (`claude:opus:high`)
            // comes back with it — see the swap below.
            const claudeTarget = pickClaudeTarget(
              requestPoolFallbackModels, codexModels, getCachedBases(),
              (m) => resolveClaudeAlias(applyModelAlias(m, modelAliases) ?? m),
              fallbackPolicy?.claude,
            );
            const claudeTargetModel = claudeTarget?.model ?? null;
            // Said once per request when the key's allowlist is what left no Claude target, so a
            // GPT-only key's 429 while ChatGPT is limited reads as that and not as a missing chain.
            if (fallbackPolicy && claudeTarget === null && pickClaudeTarget(
              requestPoolFallbackModels, codexModels, getCachedBases(),
              (m) => resolveClaudeAlias(applyModelAlias(m, modelAliases) ?? m),
            ) !== null) {
              console.log(`[dario] #${requestCount} the key's allowlist holds no model in the Claude half of the fallback chain, so this request does not fail over to the Claude pool`);
            }
            const canDefer = !scopedFollowUp && claudeTarget !== null && pool.size > 0 && !upstreamApiKey;
            // DARIO_CODEX_API_FALLBACK: with no Claude target for this request, a
            // GPT request every ChatGPT seat refuses goes on to the configured
            // OpenAI API backend under the same model name, up to the day's cap.
            // Not for a request the Claude half can pick up, nor for one that may belong to
            // a stored Responses thread (an id the API issues is unknown to the seats, and
            // the reverse), nor for a Responses body that names other server-side state or
            // that the raw forwarder would refuse. The model it would go out as must be one the key allows.
            const apiFallbackWire = isResponses && responsesBodyRaw ? rawModel : wireModelOf(body);
            const apiFallbackShape = !(isResponses && responsesBodyRaw) || responsesBodyFitsApiFallback(responsesBodyRaw);
            const apiFallbackAllowed = !fallbackAllows || (apiFallbackWire.length > 0 && fallbackAllows(apiFallbackWire));
            const apiFallback = !canDefer && !upstreamApiKey && !storedThreadRequests.has(req) && apiFallbackShape && apiFallbackAllowed
              ? codexApiFallbackSeat(codexApiBackend) : null;
            if (codexApiBackend && !apiFallbackAllowed && !canDefer) {
              console.log(`[dario] #${requestCount} the key's allowlist leaves out ${apiFallbackWire || 'this request\'s model'}, so it does not go on to the OpenAI API`);
            }
            const seatsMayDecline = canDefer || apiFallback !== null;
            // DEV-f66b131c: an account still inside its 429 cool-down is not
            // asked again. Skipping straight to the Claude half of the chain is
            // the whole saving — the doomed attempt was spending quota on BOTH
            // accounts to rediscover a limit the previous request already found.
            const issuerCooldown = scopedFollowUp && codexCreds ? codexCooldownRemainingMs(codexCreds.alias) : 0;
            if (issuerCooldown > 0) {
              const wait = Math.max(1, Math.ceil(issuerCooldown / 1000));
              res.writeHead(429, { ...JSON_HEADERS, 'retry-after': String(wait) });
              res.end(JSON.stringify({ error: { type: 'rate_limit_error', message: 'The ChatGPT login for this previous_response_id is rate-limited.' } }));
              return;
            }
            // With the paid API next, a seat askable again is tried first even
            // while the provider-wide cool-down (set by the longest wait) runs.
            const canProbeCooling = codexRoute !== null && (codexRoute.pinned || (codexRoute.sole && !seatsMayDecline));
            const codexAvailable = (canProbeCooling && !attemptedProviders.has('codex') && codexCreds !== null)
              || (!codexCooling && (canAttempt('codex', attemptedProviders, providerCooldowns)
                || (apiFallback !== null && !attemptedProviders.has('codex') && codexCreds !== null && codexCooldownRemainingMs(codexCreds.alias) === 0)));
            if (!codexAvailable && !seatsMayDecline) {
              // Nothing else in the chain can pick this up, so an attempt could
              // only rediscover the limit. One verdict, no upstream request.
              writeAllProvidersRateLimited(['codex'], codexCooling);
              return;
            }
            const codexReq = requestCount;
            // A codex stream that dies mid-way resumes on the Claude half of
            // the chain — the same target a declined codex request defers to.
            const claudeContinuation: ContinuationTarget | null = claudeTarget && pool.size > 0 && !upstreamApiKey
              ? { model: `claude:${claudeTarget.model}${claudeTarget.effort ? `:${claudeTarget.effort}` : ''}`, label: `${claudeTarget.model} (claude pool)` }
              : null;
            const codexGuard: MidstreamGuard | null = !scopedFollowUp && midstreamContinue && !isContinuation
              ? guardFor(res, {
                  shape: isOpenAI ? 'openai' : 'anthropic',
                  write: (chunk) => { if (!res.destroyed) res.write(chunk); },
                  isClientGone: () => res.destroyed || res.writableEnded,
                  requestNo: codexReq,
                  depth: requestDepth,
                  verbose,
                  resume: {
                    clientBody: parseClientBody,
                    loopbackBase,
                    loopbackHeaders: { ...loopbackHeaders(), ...(keySeatAlias ? { [KEY_SEAT_HEADER]: `${KEY_SEAT_PREFIX}${keySeatAlias}` } : {}) },
                    resolveTarget: async (hop) => hop === 1 ? sameModelTarget() : claudeContinuation,
                    onBeforeResume: releaseQueueSlot,
                    timeoutMs: upstreamTimeoutMs,
                  },
                })
              : null;
            // Reporting is one function for BOTH codex shapes below: the Responses
            // passthrough and the translated Messages path record the same row, so a
            // GPT request looks the same in /analytics whichever shape asked for it.
            // The row itself is reportCodexOutcome, shared with the pool-exhausted
            // fallback route.
            //
            // Before this hook a codex request left no trace: nothing in /analytics,
            // nothing in the request log, no per-account count. The dock (and anyone
            // reading /analytics) saw a proxy that served GPT all day and reported
            // zero of it. A decline (the request handed to the Claude pool) reports
            // nothing here; the Claude path records what it then serves.
            const codexOnDone = (o: CodexForwardOutcome): void => reportCodexOutcome(o, {
              consumer, codexReq, method: req.method ?? '', urlPath, model: rawModel, isOpenAI,
              queueMs, arrivedAt, requestDepth, codexGuard, continuationLeg,
            });

            // Mid-flight seat failover. A 429 lands BEFORE any body is written —
            // forwardToCodex only returns false on the decline path — so the same
            // request can be handed to a healthy peer instead of failing. Without
            // this the pool only helps the request AFTER the one that discovered the
            // limit; the discovering request still failed, every window rollover.
            //
            // `deferOnUnavailable` is widened to `canDefer || a peer exists`: without
            // that, a decline with no Claude fallback configured writes the 429 to the
            // client and returns true, and there is nothing left to retry onto.
            //
            // Terminates by construction: every pass adds a seat to `codexTried`, and
            // selectCodexAccountExcluding never returns a seat already in it.
            let served = false;
            let lastWire = scopedFollowUp ? { model: rawModel, effort: requestEffort } : initialWire;
            // A chat body carries its effort itself: the forwarder's own effort
            // parameter is for the Messages shape.
            const codexChatBody = (model: string, effort: EffortValue | undefined): Buffer => {
              const chatEffort = isOpenAI && typeof parsedBody?.reasoning_effort !== 'string' ? effortForCodex(effort) : undefined;
              return model === rawModel && !chatEffort ? body : Buffer.from(JSON.stringify({
                ...parsedBody, model, ...(chatEffort ? { reasoning_effort: chatEffort } : {}),
              }));
            };
            if (codexAvailable && codexCreds) {
              const placed = codexRoute && !codexRoute.pinned
                ? commitCodexRoute(codexStickyKey, codexRoute.bound, codexCreds.alias, codexRoute.fromOrder)
                : { binding: null, stickyRevision: null };
              const codexTried = new Set<string>();
              // Placement by load. The request is routed by now, on codexCreds'
              // list, exactly as it was before load was read; all that is left
              // to choose is which seat it is forwarded to. A new conversation
              // goes to the least busy seat whose own list is that same list.
              // A request that may belong to a stored thread is left where its
              // pick put it, and so is the resume of one (storedThreadRequests).
              // So is a request on the seat its named key prefers.
              const warmAliases = codexRoute?.warmAliases;
              const routed = codexCreds;
              // The conversation was on this seat before the request: it keeps
              // the binding, and may borrow a seat for this turn at the threshold.
              const boundTurn = placed.binding === null && placed.stickyRevision !== null;
              const allowOverflow = boundTurn && requestDepth === 0
                && (!responsesBodyRaw || responsesBodyFitsTemporarySeat(responsesBodyRaw));
              codexClaim = await claimCodexSeat(routed, {
                stickyKey: codexStickyKey,
                binding: placed.binding,
                overflowThreshold: allowOverflow ? codexTemporarySeatThreshold : undefined,
                standsIn: warmAliases && !codexRoute?.onKeySeat && (codexRoute?.fromOrder || allowOverflow) && !storedThreadRequests.has(req)
                  ? (seat) => warmAliases.has(seat.alias) && codexSeatHasSameModels(seat, destinationModels)
                    && (!allowOverflow || codexSeatHasSameModels(routed, destinationModels))
                  : undefined,
              });
              let codexSeat: CodexAccountCredentials | null = routed;
              if (codexClaim.account.alias !== routed.alias) {
                // The chosen seat's credentials are loaded now, which can take a
                // refresh. If they cannot be loaded, or meanwhile its list
                // stopped being the routed one, it started cooling or went
                // under the headroom floor, or another request of this
                // conversation was given the routed seat, the request keeps the
                // seat it was routed on, already loaded above.
                const chosen = await loadCodexRouteLogin(codexClaim.account).catch(() => null);
                if (chosen && codexSeatHasSameModels(chosen, destinationModels) && codexClaim.settle(chosen)) {
                  codexSeat = chosen;
                  if (verbose && !codexClaim.temporary) console.log(`[dario] #${codexReq} codex seat ${routed.alias} is busier: forwarding to ${chosen.alias}, which lists the same models`);
                } else {
                  codexClaim.backToRouted();
                }
              }
              let decline: CodexDecline | null = null;
              let routedDeclined = false;
              const captureDecline = (info: CodexDecline): void => {
                decline = info;
                if (info.alias === routed.alias) routedDeclined = true;
                codexOnDecline(info);
              };
              const codexRes = isResponses ? rawRes : res;
              const codexShape = isOpenAI || isResponses ? 'openai' : 'anthropic';
              let initialAlias = codexSeat.alias;
              const stickyRevision = codexClaim.settledRevision ?? placed.stickyRevision;
              let retrySlugs = destinationModels;
              const retryModelFits = (slugs: readonly string[]): boolean => {
                if (codexModelRank(requestedModel, slugs) === 0) return false;
                const wire = codexWireModel(requestedModel, slugs);
                const sameWire = wire.model.toLowerCase() === lastWire.model.toLowerCase();
                const ordinaryRetry = decline?.status === 429 && !storedThreadRequests.has(req) && apiFallbackShape;
                return (sameWire || ordinaryRetry) && (!fallbackAllows || fallbackAllows(wire.model));
              };
              const nextCodexPeer = async (): Promise<CodexAccountCredentials | null> => {
                const peerTried = new Set(codexTried);
                while (!scopedFollowUp) {
                  const candidate = await selectCodexAccountExcluding(peerTried).catch(() => null);
                  if (!candidate) return null;
                  const catalog = cachedCodexCatalog(candidate);
                  if (!catalog.authoritative || (codexModelRank(requestedModel, catalog.slugs) > 0
                    && (!fallbackAllows || fallbackAllows(codexWireModel(requestedModel, catalog.slugs).model)))) return candidate;
                  peerTried.add(candidate.alias);
                }
                return null;
              };
              while (codexSeat) {
                const retrying = codexTried.size > 0;
                codexTried.add(codexSeat.alias);
                let codexPeer = await nextCodexPeer();
                // A Responses client on a ChatGPT-subscription model: the backend speaks
                // that shape natively, so the body goes through as written (model
                // resolved) and the SSE comes back untouched — no round trip through the
                // Messages shape, which cannot carry the newest Codex CLI request
                // features. Answers on the raw response: these bytes are already in the
                // client's shape.
                //
                // It sits INSIDE the retry loop, on the same seat sequence and the same
                // defer condition as the translated path. Outside it, a 429 on this shape
                // cooled nothing: selection handed the same limited seat back on every
                // following request and a healthy peer was never reached — the single-seat
                // outage this change exists to remove, surviving on the one shape Codex
                // CLI actually speaks (caught in review of #1288).
                //
                // The login is checked again before each forward; a follow-up's is
                // checked by the forwarder, against the login that issued the response.
                const current = scopedFollowUp ? codexSeat
                  : retrying ? await retryCodexSeat(codexSeat) : await currentCodexDispatchCredentials(codexSeat);
                if (!retrying && codexClaim.temporary) {
                  // Asked again with nothing left to wait for: the borrowed seat
                  // can have stopped qualifying since it was chosen. The routed
                  // seat then takes the turn as if none had been borrowed.
                  if (!current || !codexClaim.settle(current)) {
                    codexTried.delete(codexSeat.alias);
                    codexClaim.backToRouted();
                    codexSeat = routed;
                    initialAlias = routed.alias;
                    continue;
                  }
                  if (verbose) console.log(`[dario] #${codexReq} codex seat ${routed.alias} is at the local threshold: forwarding this turn to ${current.alias}`);
                }
                if (!current && !retrying) {
                  const message = 'The selected ChatGPT seat changed before forwarding. Retry the request.';
                  codexRes.writeHead(503, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
                  codexRes.end(JSON.stringify(codexShape === 'openai'
                    ? { error: { type: 'upstream_unavailable', message } }
                    : { type: 'error', error: { type: 'api_error', message } }));
                  return;
                }
                if (current) codexSeat = current;
                const remaining = retrying || scopedFollowUp || canProbeCooling ? 0 : codexCooldownRemainingMs(codexSeat.alias);
                if (remaining > 0) {
                  decline = { status: 429, retryAfterMs: remaining, retryAfter: String(Math.max(1, Math.ceil(remaining / 1000))), alias: codexSeat.alias };
                }
                const updatedCatalog = retrying && current ? cachedCodexCatalog(current) : null;
                const slugs = updatedCatalog?.known ? updatedCatalog.slugs : retrySlugs;
                if (current && remaining === 0 && (!retrying || retryModelFits(slugs))) {
                  if (!scopedFollowUp) lastWire = codexWireModel(requestedModel, slugs);
                  const wireBody = codexChatBody(lastWire.model, lastWire.effort);
                  if (fallbackWireRefused(() => lastWire.model, retrying)) return;
                  if (retrying) console.log(`[dario] retrying codex request on ${codexSeat.alias} (started on ${initialAlias})`);
                  const priorDecline = decline;
                  let retryAuthUnavailable = false;
                  const acceptedAlias = codexSeat.alias;
                  const borrowed = codexClaim.temporary;
                  const retryPeer = retrying ? {
                    onAuthUnavailable: () => {
                      retryAuthUnavailable = true;
                      return writeUnavailableCodexRetry(codexRes, codexShape, priorDecline);
                    },
                    onAccepted: () => {
                      // A borrowed turn moves the binding only when the bound seat declined it and another one served.
                      if (borrowed && !routedDeclined) return;
                      rebindCodexStickyIfUnchanged(codexStickyKey, stickyRevision, acceptedAlias);
                    },
                  } : undefined;
                  decline = null;
                  // The forwarders count the request against its seat from here, so
                  // the hold placed at the pick is dropped: counted once, not twice.
                  codexClaim?.release();
                  if (isResponses && responsesBodyRaw) {
                    served = await forwardResponsesToCodex(
                      // The body as written, plus `reasoning.effort` from the model-name
                      // suffix or the named key's default when the client set none.
                      rawRes, withResponsesEffort({ ...responsesBodyRaw, model: lastWire.model }, effortForCodex(lastWire.effort ?? keyDefaultEffort)),
                      codexSeat, corsOrigin, SECURITY_HEADERS,
                      upstreamTimeoutMs, verbose, codexFetch, codexOnDone,
                      captureDecline, seatsMayDecline || codexPeer !== null,
                      { queueMs, arrivedAt },
                      {
                        checkIssuer,
                        noteResponse: (id, credentials) => responseIssuers.note(id, credentials, responsePrincipal),
                      },
                      retryPeer,
                      !scopedFollowUp,
                    );
                  } else {
                    served = await forwardToCodex(
                      req, res, wireBody, codexSeat, corsOrigin, SECURITY_HEADERS,
                      upstreamTimeoutMs, verbose, isOpenAI ? 'openai' : 'anthropic',
                      codexFetch, seatsMayDecline || codexPeer !== null,
                      codexOnDone,
                      captureDecline,
                      // dario#1260 — the effort named by the model-name suffix stripped
                      // above, else the named key's default unless the client's thinking
                      // budget already picks one. Undefined for every request that has
                      // neither, which leaves the outbound body exactly as it was.
                      effortForCodex(lastWire.effort ?? codexKeyEffort),
                      codexGuard,
                      { queueMs, arrivedAt },
                      checkIssuer,
                      retryPeer,
                      !scopedFollowUp,
                    );
                  }
                  if (retryAuthUnavailable) return;
                }
                if (served) break;
                codexSeat = null;
                while (codexPeer) {
                  const peer = await resolveCodexRetryPeer(codexPeer, requestedModel);
                  if (peer && retryModelFits(peer.slugs)) {
                    codexSeat = peer.creds;
                    retrySlugs = peer.slugs;
                    break;
                  }
                  codexTried.add(codexPeer.alias);
                  codexPeer = await nextCodexPeer();
                }
              }
              if (!served && !seatsMayDecline && decline) {
                writeExhaustedCodexRetry(codexRes, codexShape, decline);
                return;
              }
            }
            if (served) {
              // A provider that just served is not rate-limited.
              providerCooldowns.clear('codex');
              return;
            }
            if (apiFallback) {
              // A client that left while a seat declined has nobody to pay for.
              if (res.destroyed || res.writableEnded) {
                console.log(`[dario] #${codexReq} every codex seat declined and the client is gone; not sent to the OpenAI API`);
                return;
              }
              if (!takeCodexApiFallbackSlot()) {
                console.log(`[dario] #${codexReq} every codex seat declined and the API fallback's ${codexApiFallbackCap()} requests for today are spent`);
                writeAllProvidersRateLimited(['codex'], codexCooling);
                return;
              }
              console.log(`[dario] #${codexReq} every codex seat declined -> ${apiFallback.alias} (${apiKeySeatBase(apiFallback)}) as ${rawModel}, ${codexApiFallbackUsedToday()} of ${codexApiFallbackCap()} today`);
              res.setHeader('x-dario-api-fallback', apiFallback.alias);
              // Filed as metered, and with no continuation guard: a resume would be
              // a second paid request through this same route.
              const apiOnDone = (o: CodexForwardOutcome): void => reportCodexOutcome(o, {
                consumer, codexReq, method: req.method ?? '', urlPath, model: rawModel, isOpenAI,
                queueMs, arrivedAt, requestDepth, codexGuard: null, continuationLeg, paid: true,
              });
              // No decline here: the backend's own answer, a 429 included, is the client's.
              if (isResponses && responsesBodyRaw) {
                await forwardResponsesToCodex(
                  rawRes, withResponsesEffort({ ...responsesBodyRaw, model: rawModel }, effortForCodex(requestEffort ?? keyDefaultEffort)),
                  apiFallback, corsOrigin, SECURITY_HEADERS,
                  upstreamTimeoutMs, verbose, codexFetch, apiOnDone,
                  undefined, false,
                  { queueMs, arrivedAt },
                );
              } else {
                await forwardToCodex(
                  req, res, codexChatBody(rawModel, requestEffort), apiFallback, corsOrigin, SECURITY_HEADERS,
                  upstreamTimeoutMs, verbose, isOpenAI ? 'openai' : 'anthropic',
                  codexFetch, false, apiOnDone, undefined,
                  effortForCodex(requestEffort ?? codexKeyEffort),
                  null,
                  { queueMs, arrivedAt },
                );
              }
              return;
            }
            if (codexAvailable) attemptedProviders.add('codex');
            // Both ends of the chain limited — the case this ticket is about.
            // Fail fast with the machine-readable verdict instead of handing the
            // request on to a Claude pool that is itself cooling.
            if (providerCooldowns.isCooled('codex') && providerCooldowns.isCooled('claude')) {
              writeAllProvidersRateLimited(['codex', 'claude']);
              return;
            }
            const swapped = buildPoolFallbackBody(body, claudeTargetModel!);
            if (!swapped) {
              res.writeHead(503, { 'Content-Type': 'application/json', ...SECURITY_HEADERS });
              res.end(JSON.stringify({ error: { type: 'upstream_unavailable', message: 'Codex backend unavailable and the request body could not be re-pointed at the Claude pool.' } }));
              return;
            }
            // An operator who writes `--pool-fallback=gpt-5.6-sol,claude:opus:high`
            // is choosing the effort the failover runs at, exactly as a client
            // naming `claude:opus:high` on the request is. Selection parsed the
            // suffix and then dropped it, so the rebuilt Claude request carried
            // the pool default instead (dario#1161). A chain entry with no
            // suffix leaves whatever the request itself asked for.
            requestEffort = claudeTarget?.effort ?? responsesEffort ?? lastWire.effort ?? requestEffort;
            console.log(`[dario] #${requestCount} codex unavailable -> claude pool as ${claudeTargetModel}${claudeTarget?.effort ? ` (effort: ${claudeTarget.effort})` : ''}`);
            // Copy so the type matches the ArrayBuffer-backed buffer this
            // handler threads through (Buffer.concat's), as the other in-place
            // body rewrites above already do.
            body = Buffer.from(swapped);
            // The Claude path prefers this cached parse over `body`. Leaving it
            // stale would send the OLD model upstream while every log line and
            // the response header claimed the swap happened — a failure that
            // reads as a success, which is the exact bug class this release
            // spent its whole review budget hunting.
            parsedBody = null;
            res.setHeader('x-dario-pool-fallback', claudeTargetModel!);
            // fall through to Claude's turn below
          }
          if (rawModel && decision.provider === 'openai') {
            if (fallbackWireRefused(() => wireModelOf(body))) return;
            const openaiBackend = namedBackend === undefined ? backendForBareModel(rawModel, backends) : namedBackend;
            if (!openaiBackend) {
              requestCount++;
              const message = noBackendMessage(askedModel, backends);
              if (verbose) console.log(`[dario] #${requestCount} ${req.method} ${urlPath} the model settles on no saved backend; refusing`);
              res.writeHead(400, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, 'x-dario-upstream-rejection': MODEL_UNROUTABLE });
              res.end(JSON.stringify(isOpenAI
                ? { error: { message, type: 'invalid_request_error', param: 'model', code: 'model_not_found' } }
                : { type: 'error', error: { type: 'invalid_request_error', message } }));
              return;
            }
            if (verbose) {
              console.log(`[dario] #${requestCount} ${req.method} ${urlPath} (model: ${rawModel}) → openai backend`);
            }
            if (!isOpenAI) {
              const reqNo = requestCount++;
              if (isResponses) {
                // Its Messages form (responsesRequestToAnthropic) is made for Claude and has left out what
                // Claude cannot take, with a log line at most: a backend would answer without having seen it.
                const message = `"${askedModel}" names an API-key backend, which takes /v1/chat/completions and /v1/messages requests only`;
                res.writeHead(400, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin, 'x-dario-upstream-rejection': MODEL_UNROUTABLE });
                res.end(JSON.stringify(responsesUnsupported.length > 0
                  ? unsupportedOnClaudeError(responsesUnsupported[0]!, 'an API-key backend')
                  : { error: { message, type: 'invalid_request_error', param: 'model', code: 'model_not_found' } }));
                return;
              }
              let chat: ChatTranslation;
              try {
                chat = messagesToChat(parsedBody!, openaiBackend);
              } catch (err) {
                if (!(err instanceof NotOnBackendError)) throw err;
                res.writeHead(400, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
                res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: err.message } }));
                return;
              }
              const priced = withinPrice(openaiBackend, rawModel, () => chat.body);
              if ('message' in priced) return refuseUnpriced(priced);
              if (priced.sent) chat = { body: priced.sent, notSent: [...chat.notSent, ...priced.left] };
              if (!admitOnBackend(openaiBackend, rawModel)) return;
              const thinking = (parsedBody!.thinking as { type?: unknown } | undefined)?.type;
              await forwardMessagesToBackend(res, chat, openaiBackend, {
                thinking: thinking === 'enabled' || thinking === 'adaptive',
                headers: { 'Access-Control-Allow-Origin': corsOrigin, ...SECURITY_HEADERS, ...keyBudgetHeaders },
                timeoutMs: upstreamTimeoutMs, verbose, onDone: reportBackend(reqNo), toTheEnd: keyBudgetCap !== null,
              });
              return;
            }
            await backendRoute.send(openaiBackend, rawModel, body);
            return;
          }
          // dario#1236 — the Claude adapter claims by default, so a model NO
          // provider lists used to reach api.anthropic.com verbatim and come
          // back as Anthropic's 404 `model: gpt-5.6-sol`, attributed to
          // whichever seat sent it, after spending a pool request. Ask the
          // positive question the failover chain already asks (claude-model.ts)
          // and refuse locally instead.
          //
          // Deliberately NOT refused: a `claude-*` name the catalog does not
          // know (the live catalog can lag a model by a fetch, and on a cold
          // start it is the baked list — Anthropic's own 404 stays
          // authoritative for those); a request under a server-wide
          // --model/--fast-model override, which replaces the name; upstream
          // API-key mode, which has no pool to protect and may reach models the
          // OAuth catalog never lists; and an OpenAI-shape name the legacy
          // OPENAI_MODEL_MAP translates to a Claude model.
          if (rawModel && decision.provider === 'claude' && !upstreamApiKey && !modelOverride && !fastModelOverride
            && !(isOpenAI && OPENAI_MODEL_MAP[rawModel])
            && !/^claude-/i.test(rawModel.trim())
            && !isClaudeServableModel(rawModel, getCachedBases(), (m) => resolveClaudeAlias(applyModelAlias(m, modelAliases) ?? m))) {
            // The client version is named because the backend lists models per
            // version: a model the plan includes can be missing only because
            // the list was asked for as an older Codex CLI (dario#1842).
            const consulted = [
              codexRoute?.seat
                ? `codex account ${codexRoute.seat.account.alias} (${destinationModels.length} listed slug${destinationModels.length === 1 ? '' : 's'} as Codex CLI ${CODEX_CLIENT_VERSION})`
                : 'no codex account',
              backends.length > 0 ? `openai backend${backends.length === 1 ? '' : 's'} ${backends.map((b) => b.name).join(', ')}${isOpenAI ? '' : ' (OpenAI path only)'}` : 'no openai backend',
              // A bare grok-* name the Grok block above left alone: no account on the chat path, the wrong path otherwise.
              ...(forcedProvider === null && parseGrokModel(rawModel) ? [isOpenAI ? 'no grok account' : 'a Grok account is served on /v1/chat/completions only'] : []),
              `claude catalog (${getCachedBases().length} bases)`,
            ].join(', ');
            if (verbose) console.log(`[dario] #${requestCount} ${req.method} ${urlPath} (model: ${rawModel}) no provider lists ${rawModel}; refusing — consulted ${consulted}`);
            requestCount++;
            const message = `no provider lists model "${rawModel}" (consulted ${consulted}); refused locally rather than forwarded to the Claude pool, which would 404 it after spending a request`;
            res.writeHead(400, { ...JSON_HEADERS, 'x-dario-upstream-rejection': MODEL_UNROUTABLE });
            res.end(JSON.stringify(isOpenAI
              ? { error: { message, type: 'invalid_request_error', param: 'model', code: 'model_not_found' } }
              : { type: 'error', error: { type: 'invalid_request_error', message } }));
            return;
          }
        } catch (err) {
          if (previousResponseId !== null && (forcedProvider === 'codex' || forcedProvider === null)) {
            if (verbose) console.error('[dario] Codex follow-up routing failed:', sanitizeError(err));
            if (!res.headersSent) refusePreviousResponse('This previous_response_id is unavailable. Send the full input instead.');
            else if (!res.writableEnded) res.end();
            return;
          }
          // A request that names an API-key backend is that backend's or nobody's: what follows is
          // Claude's turn, under the name that is left without the prefix.
          if (forcedProvider === 'openai' && backends.length > 0) {
            if (verbose) console.error('[dario] API-key backend routing failed:', sanitizeError(err));
            if (!res.headersSent) {
              const message = 'the request could not be prepared for the API-key backend it names';
              res.writeHead(500, { ...JSON_HEADERS, 'Access-Control-Allow-Origin': corsOrigin });
              res.end(JSON.stringify(isOpenAI || isResponses
                ? { error: { message, type: 'api_error', param: null, code: null } }
                : { type: 'error', error: { type: 'api_error', message } }));
            } else if (!res.writableEnded) res.end();
            return;
          }
        }
      }

      // A Responses feature only the codex passthrough can honour, on a
      // request the Claude pool is about to serve: refuse it by name here,
      // after routing, so the same field on a ChatGPT-subscription model was
      // forwarded untouched above.
      if (isResponses && responsesUnsupported.length > 0) {
        requestCount++;
        res.writeHead(400, { 'Content-Type': 'application/json', ...SECURITY_HEADERS });
        res.end(JSON.stringify(unsupportedOnClaudeError(responsesUnsupported[0])));
        return;
      }

      // Claude Desktop's third-party inference mode on a plan login
      // (dario#1363): refused by name before a seat is picked, so nothing goes
      // upstream. The mode is built for API keys, and `isGenuineCCClient`
      // accepts its body, so it would otherwise leave as the app's own request
      // on a subscription token. Upstream API-key mode is the pairing the mode
      // was built for and is served as before. `--passthrough` is not an
      // exemption: it forwards the same body on the same login.
      if (desktopGateway && !upstreamApiKey) {
        requestCount++;
        console.log(`[dario] #${requestCount} refused: Claude Desktop third-party inference mode on a plan login (docs/account-risk.md)`);
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath, status: 403, reject: 'desktop-gateway',
        });
        res.writeHead(403, { ...JSON_HEADERS, 'x-dario-upstream-rejection': DESKTOP_GATEWAY_ON_PLAN });
        res.end(JSON.stringify(isOpenAI || isResponses
          ? { error: { message: DESKTOP_GATEWAY_ON_PLAN_MESSAGE, type: 'permission_error', param: null, code: DESKTOP_GATEWAY_ON_PLAN } }
          : { type: 'error', error: { type: 'permission_error', message: DESKTOP_GATEWAY_ON_PLAN_MESSAGE } }));
        return;
      }

      // Claude's turn: the routing block above declined this request, so it
      // needs a pool account. Selecting HERE and not before the body read is
      // the fix for dario#1137 — a ChatGPT-subscription-only user has a
      // legitimately empty Claude pool, and the empty-pool 503 used to answer
      // codex-bound requests before the adapter was ever consulted.
      //
      // It is asked for the family a refusal will be recorded against:
      // a server-wide --model or --fast-model replaces the client's model when
      // the body is built below, and so does the OpenAI name map.
      let fromModel = '';
      try {
        fromModel = String(((parsedBody ?? JSON.parse(body.toString())) as { model?: unknown }).model ?? '');
      } catch { /* not JSON: no family */ }
      requestFamily = modelFamily(selectModelOverride(fromModel, modelOverride, fastModelOverride)
        ?? ((isOpenAI && OPENAI_MODEL_MAP[fromModel]) || fromModel));

      // Family fallback first (see family-fallback.ts): a request for a family
      // every seat is parked on, Fable once its included credit is spent, is
      // re-pointed at the configured model of a family the pool can serve, so
      // selection below picks a seat for THAT family. The same in-place swap
      // as the codex-unavailable path above: `body` rebuilt, `parsedBody`
      // dropped so the Claude path cannot send the old model.
      if (familyFallback.size > 0 && !upstreamApiKey && !pinnedAccount && !modelOverride && !fastModelOverride && pool.size > 0) {
        const now = Date.now();
        const toModel = fromModel ? familyFallbackModel(familyFallback, fromModel, {
          parked: (f) => pool.familyRateLimited(f, now),
          servable: (f) => pool.canServe(f, now),
          allows: fallbackPolicy?.claude,
        }) : null;
        const swapped = toModel ? buildPoolFallbackBody(body, toModel) : null;
        if (toModel && swapped) {
          body = Buffer.from(swapped);
          parsedBody = null;
          requestFamily = modelFamily(toModel);
          res.setHeader('x-dario-family-fallback', fromModel);
          console.log(`[dario] #${requestCount} every seat is parked for ${fromModel} -> served as ${toModel} (family fallback)`);
        }
      }
      if (!selectPoolAccount()) return;

      // The credits rung (credits-rung.ts): re-point THIS request at the key
      // as the first `credits:<model>` entry the catalog can serve. False when
      // the chain names no such entry, the key is unset, the request is pinned
      // to a seat, or the rung already answered this request. The response is
      // marked here, before any byte of the answer, and the Claude path below
      // then runs on the key: `x-api-key`, the client's own body, no template.
      const armCreditsRung = (why: string): boolean => {
        if (!creditsApiKey || creditsRung || pinnedAccount || attemptedProviders.has('credits')) return false;
        const target = pickCreditsTarget(
          selectPoolFallbackForBody(body), getCachedBases(),
          (m) => resolveClaudeAlias(applyModelAlias(m, modelAliases) ?? m),
          fallbackPolicy?.credits,
        );
        if (!target) return false;
        attemptedProviders.add('credits');
        creditsRung = target;
        poolAccount = null;
        accessToken = '';
        requestModel = target.model;
        requestFamily = modelFamily(target.model);
        if (target.effort) requestEffort = target.effort;
        res.setHeader('x-dario-pool-fallback', creditsFallbackMarker(target.model));
        console.log(`[dario] #${requestCount} ${why} → API credits as ${target.model}${target.effort ? ` (effort: ${target.effort})` : ''} (x-api-key)`);
        return true;
      };

      // Pool-exhausted fallback dispatch. In OAuth mode poolAccount can only
      // be null here when the selection above deferred to this path (armed
      // fallback + drained pool + OpenAI-shape request): swap the model and
      // forward the client's own body to the openai-compat backend. The
      // response carries `x-dario-pool-fallback` — a substituted model must
      // never be silent. GPT-bound requests never reach here (the routing
      // block above already forwarded them; they don't need the pool).
      // Selection returns null only for an empty pool or all-account auth-cooldown.
      // Genuine rate limits return an account and are cooled from the upstream 429.
      if (!upstreamApiKey && !poolAccount) {
        attemptedProviders.add('claude');
      }
      if (!upstreamApiKey && !poolAccount && !pinnedAccount && await tryCodexPoolFallback(
        req, res, body, selectPoolFallbackForBody(body), isOpenAI ? 'openai' : 'anthropic', 'pool exhausted',
        attemptedProviders,
        { queueMs, arrivedAt },
        reportFallbackCodex,
        fallbackPolicy,
        backendRoute.rung,
      )) {
        return;
      }
      // `isOpenAI` is REQUIRED here and was not, before v6.0.0 — the selector's
      // own isOpenAI check was the only thing keeping Anthropic-shape requests
      // out of this branch. Relaxing the selector without moving that guard down
      // would forward a /v1/messages request to an openai-compat backend and
      // hand the client an OpenAI-shaped response for a Messages request. This
      // route still has no reverse translation; the codex route above does,
      // which is why it takes both shapes and this one does not.
      // Only the drained-pool branch below reads this, and computing it means
      // parsing the whole client body again — on a 200 KB Claude Code turn
      // that was ~2% of dario's own CPU on every request that never took the
      // branch (scripts/bench-overhead.mjs profile, v6.9.2). Resolved only
      // when the branch can be taken.
      //
      // The metered rungs come after the subscription, in the chain's own
      // order: the credits rung (both wire shapes, since it rides the Claude
      // path) and the openai-compat backend (OpenAI shape only). A `credits:`
      // entry is no model for that backend; apiKeyRung picks the entry it serves.
      if (!upstreamApiKey && !poolAccount && !pinnedAccount) {
        const chainForBody = selectPoolFallbackForBody(body);
        const rung = isOpenAI ? backendRoute.rung(chainForBody) : null;
        const creditsFirst = creditsFirstIn(chainForBody, rung, fallbackPolicy, (m) => resolveClaudeAlias(applyModelAlias(m, modelAliases) ?? m));
        if (creditsFirst && armCreditsRung('pool exhausted')) {
          // Served below, on the key.
        } else if (rung) {
          const fallbackBody = buildPoolFallbackBody(body, rung.model);
          // The body as built, at the send: under a key's allowlist its model must be one the key allows.
          const fallbackWire = fallbackBody !== null && fallbackAllows !== undefined ? wireModelOf(fallbackBody) : '';
          const refusedByKey = fallbackBody !== null && fallbackAllows !== undefined
            && (fallbackWire.length === 0 || !fallbackAllows(fallbackWire));
          if (!fallbackBody || refusedByKey) {
            writePoolUnavailable();
            return;
          }
          console.log(`[dario] #${requestCount} pool exhausted, /v1/chat/completions → ${rung.backend.name} as ${rung.model}`);
          await backendRoute.send(rung.backend, rung.model, fallbackBody, { 'x-dario-pool-fallback': rung.model });
          return;
        } else if (!creditsFirst) {
          armCreditsRung('pool exhausted');
        }
      }

      // Deferred at selection because a fallback was armed, but nothing could
      // actually serve it — no Codex account lists the model, and either there
      // is no api-key backend or this is the wrong wire shape for one. Answer
      // with the truth the selector used to give. Without this the request
      // would fall through to the Claude path with no account and an empty
      // bearer token, turning a clean 503 into a confusing upstream 401.
      if (!upstreamApiKey && !poolAccount && !creditsRung) {
        // A fallback was armed but nothing could serve, and the pool itself is
        // parked: the exact reset beats a cool-down estimate (dario#1244).
        const parkedNow = pool.parkedUntil(Date.now(), requestFamily);
        if (parkedNow !== null) {
          writePoolParked(parkedNow);
          return;
        }
        // A chain where every entry is cooling is a rate limit, not a
        // misconfiguration — say so in the machine-readable way, once.
        if (allProvidersCooled(poolFallbackModels.length > 0 ? ['codex', 'claude'] : ['claude'], providerCooldowns)) {
          writeAllProvidersRateLimited(poolFallbackModels.length > 0 ? ['codex', 'claude'] : ['claude']);
          return;
        }
        console.log(`[dario] #${requestCount} pool exhausted and no fallback provider could serve ${poolFallbackModels.join(', ') || '(none configured)'}`);
        writePoolUnavailable();
        return;
      }

      // Parse body once, apply OpenAI translation, model override, and sanitization
      let finalBody: Buffer | undefined = body.length > 0 ? body : undefined;
      let ccToolMap: Map<string, ToolMapping> | null = null;
      // requestModel / detectedClientForLog / preserveToolsEffective are
      // declared at the outer try-scope above so the catch block can
      // include them in the request log line.
      // Session stickiness key of this conversation (stickyKeyForBody).
      // Populated inside the template-replay block below, then
      // used to rebind the sticky slot on in-request 429 failover and on
      // the eventual request bookkeeping. Null when body isn't JSON, when
      // it names no session and has no user message, or when we're in passthrough mode (the
      // fingerprint work doesn't run, so there's no point biasing account
      // selection toward one we already paid cache cost on — passthrough
      // users aren't doing template replay anyway).
      let stickyKey: string | null = null;
      // True when this request forwards thinking blocks upstream as the client
      // sent them: a genuine Claude Code body, or any body in passthrough
      // mode, with thinking in its history. Every other client's thinking is
      // stripped by the template build, so a seat change costs it nothing.
      let forwardsThinking = false;
      // One line when the conversation lands on a seat in another organization
      // while forwarding thinking (see seatMoveNote for when that is silent).
      const noteSeatMove = (from: PoolAccount | undefined, to: PoolAccount): void => {
        if (!from) return;
        const note = seatMoveNote({
          fromAlias: from.alias, fromOrganization: from.organizationId,
          toAlias: to.alias, toOrganization: to.organizationId,
          carriesThinking: forwardsThinking,
        });
        if (note) console.log(`[dario] #${requestCount} ${note}`);
      };
      // Outbound session id resolved once — either inside the template build
      // (so body metadata matches) or below for passthrough (no body build).
      let preBodySessionId: string | undefined;
      // True once the template build has written dario's metadata.user_id
      // into finalBody. Only such a body names the selected account, so only
      // it is rebound when a failover switches accounts (see switchAccount).
      let bodyIdentityOwned = false;
      // Claude Code's quota probe let through by the Claude-Code-only guard
      // (claude-code-only.ts): it goes up as the client wrote it, like
      // count_tokens, so its max_tokens 1 is what Anthropic sees. Only its
      // metadata.user_id is dario's, for the seat that sends it, as the
      // template would have written it. Passthrough already sends every body thin.
      const thinProbe = ccOnlyExemption === 'quota_probe' && !passthrough;
      // Request context for hybrid-mode field injection (#33). Built once
      // per request from incoming headers so the reverse mapper can fill
      // client-declared fields like `sessionId` that CC's schema doesn't
      // carry. Undefined when hybridTools is off — the reverse path then
      // skips injection entirely.
      const reqCtx: RequestContext | undefined = opts.hybridTools ? {
        sessionId: (req.headers['x-session-id'] as string | undefined)
          ?? (req.headers['x-client-session-id'] as string | undefined)
          ?? SESSION_ID,
        requestId: (req.headers['x-request-id'] as string | undefined) ?? randomUUID(),
        channelId: req.headers['x-channel-id'] as string | undefined,
        userId: req.headers['x-user-id'] as string | undefined,
        timestamp: new Date().toISOString(),
      } : undefined;
      // The credits rung sends the client's own body as a plain API request:
      // sanitized, translated when OpenAI-shaped, the model swapped for the
      // rung's, the effort the entry named applied when the client set none.
      // No Claude Code template, identity or cch stamp: those make a request
      // look like Claude Code's for the OAuth gate, and an API key request
      // would be billed for every byte of them for nothing.
      const thinCreditsBody = (target: ClaudeTarget): Buffer | null => {
        try {
          const parsed = JSON.parse(body.toString()) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
          const client = parsed as Record<string, unknown>;
          sanitizeMessages(client, opts.preserveOrchestrationTags);
          const r = (isOpenAI ? openaiToAnthropic(client, target.model) : { ...client, model: target.model }) as Record<string, unknown>;
          // The credits target, whatever the translation left: a chat body with no messages comes
          // back from openaiToAnthropic as it was, client model and all.
          r.model = stripContext1mTag(target.model);
          applyClaudeFormat(r);
          const effort = requestEffort ?? pinnedEffort ?? keyDefaultEffort;
          if (effort) {
            const oc = (r.output_config && typeof r.output_config === 'object' && !Array.isArray(r.output_config))
              ? { ...(r.output_config as Record<string, unknown>) }
              : {} as Record<string, unknown>;
            if (typeof oc.effort !== 'string') {
              oc.effort = effort;
              r.output_config = oc;
            }
          }
          return Buffer.from(JSON.stringify(r));
        } catch {
          return null;
        }
      };
      if (creditsRung) {
        const thin = thinCreditsBody(creditsRung);
        if (!thin) {
          console.log(`[dario] #${requestCount} credits rung: the request body could not be re-pointed at ${creditsRung.model}`);
          writePoolUnavailable();
          return;
        }
        finalBody = thin;
        // The client's own tool names go out and come back untouched.
        preserveToolsEffective = true;
      } else if (body.length > 0) {
        try {
          // Reuse the object parsed for provider-prefix detection above — the same
          // bytes, so re-parsing is wasted work on large bodies (#642-audit). Falls
          // back to a fresh parse when the earlier block didn't run (e.g. the body
          // was not JSON, or an OpenAI-backend reroute skipped it).
          const parsed = parsedBody ?? (JSON.parse(body.toString()) as Record<string, unknown>);
          const askedFields = clientFieldsToTrack(parsed);
          // Strip orchestration tags from messages (Aider, Cursor, etc.). Not in passthrough, where a
          // Messages body goes out as the client wrote it; a chat body is translated there all the same.
          if (!passthrough || isOpenAI) sanitizeMessages(parsed, opts.preserveOrchestrationTags);
          // Tier-aware routing: under a forced --model, a Haiku-tier sub-agent
          // request routes to --fast-model (when set) instead of the forced
          // model, so CC's cheap sub-agents aren't silently upgraded. Inert
          // when --fast-model is unset (effectiveOverride === modelOverride).
          const incomingModel = typeof (parsed as { model?: unknown }).model === 'string' ? (parsed as { model: string }).model : '';
          const effectiveOverride = selectModelOverride(incomingModel, modelOverride, fastModelOverride);
          const chatWarnings: string[] = [];
          const result = isOpenAI ? openaiToAnthropic(parsed, effectiveOverride, chatWarnings) : (effectiveOverride ? { ...parsed, model: effectiveOverride } : parsed);
          // The count only: the warnings quote the client's own text.
          if (verbose && chatWarnings.length > 0) console.log(`[dario] #${requestCount} chat/completions: ${chatWarnings.length} part(s) of the request have no counterpart on Claude and were left out`);
          const r = result as Record<string, unknown>;
          requestModel = (r.model as string || '').toLowerCase();
          // Suspended-model guard. Empty by default (Fable 5 returned globally
          // 2026-07-01, so nothing is suspended out of the box). Operators can
          // still suspend a family via DARIO_SUSPENDED_MODELS — e.g. a model
          // that 404s upstream — and this rejects any spelling of it up front
          // with an actionable error, before the template build / account lease
          // / forwarding, so there's nothing to unwind.
          if (requestModel && isSuspendedModel(requestModel)) {
            if (verbose) console.log(`[dario] suspended model rejected: ${requestModel} (${urlPath})`);
            res.writeHead(404, JSON_HEADERS);
            res.end(JSON.stringify({
              type: 'error',
              error: {
                type: 'not_found_error',
                message: `Model "${requestModel}" is suspended in this dario instance via DARIO_SUSPENDED_MODELS. Use claude-opus-4-8 or claude-sonnet-4-6 instead, or clear that family from DARIO_SUSPENDED_MODELS to re-enable it.`,
              },
            }));
            return;
          }
          forwardsThinking = !isCountTokens && (passthrough || isGenuineCCClient(r)) && historyCarriesThinking(r.messages);
          // No template below to do it.
          if (passthrough && !isCountTokens) applyClaudeFormat(r);
          // In passthrough mode, skip all Claude-specific injection — OAuth swap only.
          // count_tokens also forwards thin (see resolveProxyTarget) — the endpoint
          // counts the CLIENT's own prompt, so template injection would distort it.
          if (!passthrough && !isCountTokens && !thinProbe) {
            // ── Template replay: replace the entire request with a CC template ──
            // Instead of transforming signals one by one, we build a new request
            // from CC's exact template and inject only the conversation content.
            // The upstream sees a genuine CC request structure.

            // Emit a cch token only for versions we hold a calibrated seed for
            // (stampCch overwrites this placeholder with the deterministic value
            // at serialize time). Uncalibrated versions omit cch, matching
            // current Claude Code, which sends none. dario#528.
            const cch = hasCchSeed(cliVersion) ? computeCch() : null;
            const billingTag = buildBillingTag(cliVersion, cch);
            // Mirror the CLIENT's cache TTL (real CC sends ttl:'1h' + the
            // extended-cache-ttl beta on included subscription usage and
            // decides overage/API fallback itself — see effectiveCacheControl
            // / dario#678). Bare 5m when the client stamped nothing or
            // DARIO_CACHE_TTL_5M=1.
            const CACHE_EPHEMERAL = effectiveCacheControl(
              r, req.headers['anthropic-beta'] as string | undefined);

            // Session stickiness: rebind the pre-selected pool account to
            // whatever the sticky-key resolver picks. If this is a new
            // conversation the key binds to the current best account
            // (no-op swap in most cases). If this is a follow-up turn of
            // an existing conversation the key resolves to the account
            // that already has the Anthropic prompt cache warmed for it.
            // Rotating off mid-session costs cache-create on every turn.
            // The session is read from the client's own body (`parsed`):
            // a chat request's translation carries no metadata, and the
            // template build below replaces metadata.user_id with dario's.
            stickyKey = stickyKeyForBody(r, parsed);
            if (stickyKey && keySeatTaken && poolAccount) {
              // A named key's seat is the binding (dario#1318): the
              // developer's conversation stays on their own subscription, and
              // a 429 failover below rebinds it exactly as any other.
              pool.rebindSticky(stickyKey, poolAccount.alias);
              poolSync?.bindSticky(stickyKey, poolAccount.alias);
            } else if (stickyKey && !pinnedAccount) {
              // Shared state (pool-sync.ts): a conversation a peer instance
              // already bound lands on the same seat here, so its prompt
              // cache is read rather than rewritten. Only consulted when this
              // instance holds no binding of its own; a binding made here is
              // published for the peers.
              const hadLocalBinding = pool.stickyAliasFor(stickyKey) !== null;
              if (poolSync && !hadLocalBinding) {
                const peerAlias = await poolSync.lookupSticky(stickyKey);
                if (peerAlias) pool.rebindSticky(stickyKey, peerAlias);
              }
              const boundAlias = pool.stickyAliasFor(stickyKey);
              const preferred = pool.selectSticky(stickyKey, modelFamily(requestModel), Date.now(), forwardsThinking);
              if (poolSync && preferred && !hadLocalBinding) poolSync.bindSticky(stickyKey, preferred.alias);
              if (preferred && boundAlias) noteSeatMove(pool.get(boundAlias), preferred);
              if (preferred && preferred.alias !== poolAccount?.alias) {
                poolAccount = preferred;
                accessToken = preferred.accessToken;
                if (verbose) {
                  console.log(`[dario] #${requestCount} sticky: bind ${stickyKey} → ${preferred.alias}`);
                }
              }
            }

            // Resolve the outbound session id before the body build so the
            // metadata.session_id in the CC body and the x-claude-code-session-id
            // header both use the same value. v3.27 consulted SESSION_ID twice
            // with rotation between the reads, so on rotation events body and
            // header disagreed — harmless for plain operation but a fingerprint
            // in its own right. One mechanism now (v5.0): the rotation registry
            // keyed by the selected account (see resolveOutboundSession).
            {
              const assigned = resolveOutboundSession(poolAccount, clientSessionKey);
              preBodySessionId = assigned.sessionId;
              SESSION_ID = assigned.sessionId;
              if (verbose && assigned.rotated && assigned.reason !== 'rotate-new') {
                console.log(`[dario] #${requestCount} session: rotate (${assigned.reason})${poolAccount ? ` [${poolAccount.alias}]` : ''}`);
              }
            }
            // deviceId/accountUuid come from the selected account (or the local
            // Claude identity in api-key mode); sessionId is the registry value
            // resolved just above so body and header agree.
            const idSource = poolAccount ? poolAccount.identity : identity;
            const bodyIdentity = { deviceId: idSource.deviceId, accountUuid: idSource.accountUuid, sessionId: preBodySessionId };
            // A chat client's tools go out as it defined them, one to one, whatever the tool mode:
            // the remap folds several names onto one Claude Code tool, and an answer could then name
            // another function than the one the model was given.
            const chatTools = isOpenAI && r.tools !== undefined;
            let built: ReturnType<typeof buildCCRequest>;
            try {
              built = buildCCRequest(
              r, billingTag, CACHE_EPHEMERAL,
              bodyIdentity,
              {
                preserveTools: chatTools || (opts.preserveTools ?? false),
                hybridTools: !chatTools && (opts.hybridTools ?? false),
                mergeTools: !chatTools && (opts.mergeTools ?? false),
                noAutoDetect: opts.noAutoDetect ?? false,
                effort: requestEffort ?? pinnedEffort ?? keyDefaultEffort,
                maxTokens: opts.maxTokens,
                systemPrompt: opts.systemPrompt,
                skipFields,
                honorClientThinking: opts.honorClientThinking ?? false,
              },
              );
            } catch (err) {
              // A client tool the Claude Code-shaped request cannot carry is
              // refused by name. The catch around this block forwards the body
              // as received on any other throw, which would drop the tool.
              if (!(err instanceof UnsupportedClientToolError)) throw err;
              console.log(`[dario] #${requestCount} refused: ${err.message}`);
              requestCount++;
              res.writeHead(400, JSON_HEADERS);
              res.end(JSON.stringify(isOpenAI || isResponses
                ? { error: { message: err.message, type: 'invalid_request_error', param: 'tools', code: null } }
                : { type: 'error', error: { type: 'invalid_request_error', message: err.message } }));
              return;
            }
            const { body: ccBody, toolMap, detectedClient, unmappedTools: notInToolMap, carriedAsMcp = [], genuineCC } = built;
            // The tools that rode a fallback slot; the MCP-shaped ones have their own note below.
            const unmappedTools = notInToolMap.filter((n) => !carriedAsMcp.includes(n));
            // Prompt-cache the tools + conversation prefix (the system prompt
            // is already cached in ccBody's system blocks). Mirrors CC's cache
            // breakpoints so a long session doesn't re-bill them as fresh input
            // every turn and burn the Max 5h/7d window — the cause of the
            // "sessions wall in minutes through dario but not CC" report.
            // Opt-out: DARIO_SKIP_FIELDS=prompt_cache.
            if (!skipFields?.has('prompt_cache')) {
              applyCcPromptCaching(ccBody, CACHE_EPHEMERAL);
            }
            detectedClientForLog = detectedClient;
            // genuineCC → the client's own tool schemas went out verbatim, so
            // the response path must not rewrite tool names either.
            preserveToolsEffective = chatTools
              || Boolean(opts.preserveTools)
              || Boolean(genuineCC)
              || (Boolean(detectedClient) && !opts.hybridTools && !opts.mergeTools);

            genuineCCRequest = Boolean(genuineCC);
            const notCarried = fieldsNotCarried(askedFields, ccBody);
            if (notCarried.length > 0) {
              const names = notCarried.join(',');
              res.setHeader(FIELDS_NOT_SENT_HEADER, names);
              // A browser client reads a header of this kind only when it is exposed.
              res.setHeader('Access-Control-Expose-Headers', FIELDS_NOT_SENT_HEADER);
              if (!fieldsNotSentLogged.has(names)) {
                fieldsNotSentLogged.add(names);
                console.log(`[dario] a client sets ${notCarried.join(', ')}: not sent upstream as set, because the request goes out in Claude Code's shape (each response says so in ${FIELDS_NOT_SENT_HEADER}; --passthrough sends these fields as set)`);
              }
            }
            if (genuineCC && !ccPassthroughLogged) {
              ccPassthroughLogged = true;
              console.log('[dario] genuine Claude Code client — system + tools forwarded verbatim (byte-faithful passthrough)');
            }

            // Log the auto-preserve-tools switch once per text-tool
            // client family. Skip when the operator already opted into
            // --preserve-tools or --hybrid-tools — they know what they
            // picked and don't need a "hey, we heuristically agree"
            // line on every new client seen. dario#40.
            if (
              detectedClient
              && !opts.preserveTools
              && !opts.hybridTools
              && !detectedClientsLogged.has(detectedClient)
            ) {
              detectedClientsLogged.add(detectedClient);
              console.log(`[dario] detected ${detectedClient}-style text-tool protocol — auto-enabling preserve-tools for this client (pass --hybrid-tools to override, --preserve-tools to silence)`);
            }

            // Surface tool substitution. When a non-CC client routes
            // tools we don't have in TOOL_MAP and neither auto-detect
            // nor an explicit flag flipped us into preserve-tools, the
            // unmapped tools get distributed onto CC fallback slots —
            // the model upstream sees "Glob"/"Read"/etc. and the
            // client's own tool surface is silently rewritten on the
            // response path. That rewrite is correct for
            // schema-compatible cases but invisible to operators who
            // didn't expect it. One-line warn the first time we see a
            // non-empty unmapped set per (client family, mapping mode)
            // — same de-dupe key shape as the auto-detect line so a
            // mixed-traffic proxy doesn't spam.
            const subKey = `${detectedClient ?? 'unknown'}:${preserveToolsEffective ? 'preserve' : 'remap'}`;
            if (
              unmappedTools.length > 0
              && !preserveToolsEffective
              && !toolSubLogged.has(subKey)
            ) {
              toolSubLogged.add(subKey);
              const totalTools = (Array.isArray(r.tools) ? r.tools.length : 0);
              const sample = unmappedTools.slice(0, 5).join(', ');
              const more = unmappedTools.length > 5 ? `, +${unmappedTools.length - 5} more` : '';
              console.log(`[dario] tool substitution: ${unmappedTools.length}/${totalTools} client tool${unmappedTools.length === 1 ? '' : 's'} not in TOOL_MAP — remapped onto CC fallback slots (${sample}${more}). Pass --preserve-tools to forward your schemas verbatim instead.`);
            }
            // Client tools outside CC's set on a request that names CC tools go
            // out under MCP-shaped names with their own schemas: say so once
            // per client family, so the renamed names in a body dump are expected.
            if (carriedAsMcp.length > 0 && !preserveToolsEffective && !mcpCarryLogged.has(subKey)) {
              mcpCarryLogged.add(subKey);
              const sample = carriedAsMcp.slice(0, 5).join(', ');
              const more = carriedAsMcp.length > 5 ? `, +${carriedAsMcp.length - 5} more` : '';
              console.log(`[dario] ${carriedAsMcp.length} client tool${carriedAsMcp.length === 1 ? '' : 's'} outside Claude Code's set carried as ${CLIENT_TOOL_MCP_PREFIX}<name> with ${carriedAsMcp.length === 1 ? 'its' : 'their'} own schema${carriedAsMcp.length === 1 ? '' : 's'} (${sample}${more}); calls come back under the client's names.`);
            }

            // MCP tools (mcp__<server>__<tool>) forward verbatim in default
            // mode — real CC advertises session-attached MCP schemas as-is,
            // so this is passthrough, not substitution. Verbose-only note so
            // operators can confirm their MCP surface survived; same de-dupe
            // as the substitution warn.
            if (verbose && !preserveToolsEffective && !mcpPassthroughLogged.has(subKey)) {
              const mcpCount = Array.isArray(r.tools)
                ? (r.tools as Array<{ name?: unknown }>).filter((t) => isMcpToolName(t?.name)).length
                : 0;
              if (mcpCount > 0) {
                mcpPassthroughLogged.add(subKey);
                console.log(`[dario] ${mcpCount} MCP tool${mcpCount === 1 ? '' : 's'} (mcp__*) forwarded verbatim alongside CC's native set`);
              }
            }

            // Store tool map for response reverse-mapping
            ccToolMap = toolMap;

            // Replace request body entirely with CC template
            for (const key of Object.keys(r)) delete r[key];
            Object.assign(r, ccBody);
            bodyIdentityOwned = true;

            // `X[1m]` is a client-side LABEL, never a valid wire id — real CC
            // sends the BASE model id plus the `context-1m-2025-08-07` beta
            // (live capture 2026-06-09, CC v2.1.170 with --model
            // 'claude-fable-5[1m]': wire model was 'claude-fable-5').
            // Forwarding the literal `[1m]` id upstream 404s ("model: …[1m]"
            // not_found) on every family. Strip it here; the context-1m beta
            // is already in the template beta set (and the existing
            // long-context billing auto-retry still governs accounts that
            // can't use it). requestModel keeps the [1m] form so model-aware
            // logic (family buckets, fable beta/effort) sees the user intent.
            r.model = stripContext1mTag(r.model as string);
          } else if (isCountTokens && typeof r.model === 'string') {
            // Thin count_tokens forward still normalizes the model id —
            // the literal `[1m]` label 404s upstream here exactly as it
            // does on /v1/messages.
            r.model = stripContext1mTag(r.model);
          } else if (thinProbe) {
            if (typeof r.model === 'string') r.model = stripContext1mTag(r.model);
            // The session is resolved here, as the template build does, so the
            // body and the x-claude-code-session-id header agree; a failover
            // rebinds both (switchAccount, bodyIdentityOwned).
            const assigned = resolveOutboundSession(poolAccount, clientSessionKey);
            preBodySessionId = assigned.sessionId;
            SESSION_ID = assigned.sessionId;
            const idSource = poolAccount ? poolAccount.identity : identity;
            const meta = r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
              ? r.metadata as Record<string, unknown>
              : (r.metadata = {} as Record<string, unknown>);
            meta.user_id = buildMetadataUserId({ deviceId: idSource.deviceId, accountUuid: idSource.accountUuid, sessionId: preBodySessionId });
            bodyIdentityOwned = true;
          }
          // Effort capability clamp — when a prior request taught us this
          // model's supported effort set (autodetected catalogs expose
          // models that predate newer tiers), rewrite output_config.effort
          // up front instead of re-paying the 400 round-trip. In-place value
          // mutation: field order (a fingerprint surface) is untouched.
          if (typeof r.model === 'string') {
            const supportedEfforts = effortSupportByModel.get(r.model);
            const oc = r.output_config as { effort?: unknown } | undefined;
            if (supportedEfforts && oc && typeof oc.effort === 'string' && !supportedEfforts.includes(oc.effort)) {
              if (supportedEfforts.length === 0) {
                // HARD rejection learned — this model has no effort support at
                // all; strip the field (no tier to clamp to). See the retry
                // branch below + isEffortParamUnsupported.
                delete oc.effort;
                if (Object.keys(oc).length === 0) delete r.output_config;
              } else {
                oc.effort = bestSupportedEffort(supportedEfforts);
              }
            }
            // max_tokens cap clamp — when a prior request taught us this model's
            // per-model output cap (older models cap below dario's
            // DEFAULT_MAX_TOKENS pin), clamp up front instead of re-paying the
            // 400. In-place value mutation: field order (a fingerprint) is kept.
            const maxTokensCap = maxTokensCapByModel.get(r.model);
            if (maxTokensCap !== undefined && typeof r.max_tokens === 'number' && r.max_tokens > maxTokensCap) {
              r.max_tokens = maxTokensCap;
            }
          }
          // dario#528: overwrite the random cch placeholder with the real
          // deterministic value for Claude Code versions whose seed we've
          // reverse-engineered. stampCch hashes a projection of THIS final body
          // (so it must run after every mutation above) and replaces the cch
          // anchored to the billing tag — never a cch quoted in conversation
          // content. No-op for uncalibrated versions — but those also carry no
          // cch token to begin with (buildBillingTag omits it without a seed,
          // matching current Claude Code), so there is nothing to stamp and
          // nothing stale is shipped. Only the template-replay path is stamped —
          // passthrough / count_tokens forward the client's body (and its own
          // cch) verbatim. Reversible kill-switch: DARIO_CCH=random.
          outboundTools = r.tools;
          let outboundText = JSON.stringify(r);
          if (!passthrough && !isCountTokens && !thinProbe && process.env.DARIO_CCH !== 'random') {
            outboundText = stampCch(outboundText, cliVersion);
          }
          finalBody = Buffer.from(outboundText);
        } catch { /* not JSON, send as-is */ }
      }

      if (verbose) {
        const modelInfo = modelOverride ? ` (model: ${modelOverride})` : '';
        console.log(`[dario] #${requestCount} ${req.method} ${urlPath}${modelInfo}`);
      }

      // Body dump — -vv / DARIO_LOG_BODIES=1. Runs on the outbound
      // body after the template build so operators see what actually
      // lands on the wire. sanitizeError's redaction strips bearer
      // tokens, sk-ant-* keys, and JWT triples in case any leaked
      // into the body (e.g. user pasted a curl). 8KB cap because the
      // CC system prompt alone is 25KB and dumping it every request
      // buries the useful content. dario#40.
      if (verboseBodies && finalBody) {
        const rendered = finalBody.toString('utf8');
        const capped = rendered.length > 8192
          ? rendered.slice(0, 8192) + `\n[...truncated ${rendered.length - 8192} bytes]`
          : rendered;
        console.log(`[dario] #${requestCount} request body:\n${sanitizeError(capped)}`);
      }

      // Beta headers
      const clientBeta = req.headers['anthropic-beta'] as string | undefined;
      let beta: string;
      if (creditsRung) {
        // A plain API request: the client's betas minus the OAuth flag go out
        // in creditsHeaders below; nothing of the template's set applies.
        beta = '';
      } else if (passthrough || isCountTokens || thinProbe) {
        // Passthrough (and thin count_tokens, and the quota probe the
        // Claude-Code-only guard let through): only add oauth beta,
        // forward client betas as-is — no template beta set.
        beta = 'oauth-2025-04-20';
        if (clientBeta) beta += ',' + clientBeta;
      } else {
        // Beta set sourced from the live template (schema v2). Bundled
        // snapshots predating v3.19 leave anthropic_beta undefined, so fall
        // back to the v2.1.104 flag set.
        // context-1m requires Extra Usage — if it 400s, we auto-retry without
        // it, and cache the rejection so subsequent requests on this account
        // skip context-1m entirely (dario#36).
        const acctKey = accountKeyNow();
        const skipContext1m = context1mUnavailable.has(acctKey);
        // Model-conditional betas (fallback-credit; [1m] context-1m),
        // mirroring real CC — see betaForModel. betaWithoutContext1m still
        // strips a base-set context-1m for legacy bundles that carry it.
        beta = betaForModel(skipContext1m ? betaWithoutContext1m : betaBase, requestModel, skipContext1m);
        // An advisor tool on the wire needs its beta whatever the template
        // carries. Before the client's betas, so the flag sits where Claude
        // Code puts it and the client's copy is the duplicate that is dropped;
        // before the rejected-set strip, so an account that refused it is
        // not sent it again.
        beta = withAdvisorToolBeta(beta, outboundTools);
        if (clientBeta) {
          const baseSet = new Set(beta.split(','));
          const filtered = filterBillableBetas(clientBeta)
            .split(',').filter(b => b.length > 0 && !baseSet.has(b)).join(',');
          if (filtered) beta += ',' + filtered;
        }
        // Operator-pinned passthrough betas. Always forwarded — bypasses
        // the billable-beta filter, bypasses the "not in client's
        // request" gate. The per-account rejection cache below still
        // applies, so a pinned flag the upstream 400's gets dropped on
        // the retry rather than re-sent forever (the cache survives the
        // operator's pin because the upstream's no is final until a
        // tier change resets it).
        if (passthroughBetas.size > 0) {
          const baseSet = new Set(beta.split(','));
          const toAdd = [...passthroughBetas].filter((b) => !baseSet.has(b));
          if (toAdd.length > 0) beta += ',' + toAdd.join(',');
        }
        // Forced 1h cache (DARIO_CACHE_TTL_1H): effectiveCacheControl stamps
        // ttl:'1h', but the 1h is only honored WITH the extended-cache-ttl
        // beta — add it here (no-op unless the flag is set). If the upstream
        // 400s the flag on a non-sub account, the rejected-set strip below
        // drops it on the retry.
        beta = withForced1hBeta(beta);
        // Strip any beta flags the upstream has previously rejected on this
        // account so we don't re-pay the 400 round-trip (dario#42 afk-mode
        // fallout: captured templates carry tier-gated flags whose availability
        // we only learn at request time).
        const rejectedSet = unavailableBetas.get(acctKey);
        if (rejectedSet && rejectedSet.size > 0) {
          beta = beta.split(',').filter((t) => t.length > 0 && !rejectedSet.has(t)).join(',');
        }
      }

      // Rate governor: a floor on the distance between two requests to one
      // seat (500ms by default since v3.24), plus the optional jitter on it.
      // See src/pacing.ts for the pure delay calculator.
      // The clocks are the selected seat's. A mid-flight failover to a peer
      // (below) does not re-pace on the peer: the retry is the rare path, and
      // holding it for a floor would stack a second wait on a request that
      // has already been refused once.
      const seatClock = pacingClocks.seat(accountKeyNow());
      const nowForPacing = Date.now();
      const totalDelay = computePacingDelay(nowForPacing, seatClock.lastRequestTime, pacingCfg);
      if (totalDelay > 0) {
        pacingMs += totalDelay;
        await new Promise(r => setTimeout(r, clampTimerMs(totalDelay)));
      }
      seatClock.lastRequestTime = Date.now();

      // Session ID: resolved through the rotation registry keyed by the selected
      // account (src/session-rotation.ts), applying the configured idle / jitter
      // / max-age / per-client policy. The template-build path resolves it
      // earlier so the CC body's metadata.session_id and this outbound
      // x-claude-code-session-id header agree; preBodySessionId holds that value.
      // In passthrough mode (no template build) preBodySessionId is unset, so
      // the registry is consulted here instead.
      let outboundSessionId: string;
      if (preBodySessionId !== undefined) {
        outboundSessionId = preBodySessionId;
      } else {
        const assigned = resolveOutboundSession(poolAccount, clientSessionKey);
        outboundSessionId = assigned.sessionId;
        SESSION_ID = assigned.sessionId;
        if (verbose && assigned.rotated && assigned.reason !== 'rotate-new') {
          console.log(`[dario] #${requestCount} session: rotate (${assigned.reason})${poolAccount ? ` [${poolAccount.alias}]` : ''}`);
        }
      }

      // On the passthrough path `isGenuineCCClient` has already established the
      // caller IS Claude Code, so its own identity headers are the authentic
      // article — forward them instead of substituting template values. The
      // template is for synthesising CC's shape when the client is not CC; here it
      // would only be an imitation of headers we already hold. Measured before
      // this: 12 of 13 client CC-identity headers were replaced and 1 dropped,
      // 0 forwarded (dario#885). Spread AFTER staticHeaders so the client wins
      // over template values, and BEFORE the dario-owned block below so auth,
      // session rotation and the merged beta set still win over the client.
      const forwardedIdentity = (passthrough || genuineCCRequest)
        ? forwardClientCCIdentityHeaders(req.headers as Record<string, string | string[] | undefined>)
        : {};
      const clientAnthropicVersion = passthrough ? (req.headers['anthropic-version'] as string || '2023-06-01') : '2023-06-01';
      // On the credits rung the outbound set is a plain API client's
      // (credits-rung.ts): the key, the version, the client's betas minus the
      // OAuth flag. Nothing of Claude Code's identity or session.
      const headers: Record<string, string> = creditsRung ? creditsHeaders(creditsApiKey, clientBeta, clientAnthropicVersion) : {
        ...staticHeaders,
        ...forwardedIdentity,
        ...upstreamAuthHeaders(upstreamApiKey, accessToken),
        'x-claude-code-session-id': outboundSessionId,
        'anthropic-version': clientAnthropicVersion,
        'anthropic-beta': beta,
        // Prefer the client's own when passthrough forwarded one: a genuine CC
        // request already carries a real request id, and synthesising over it
        // discards information for no gain. Falls back to a fresh uuid otherwise.
        'x-client-request-id': forwardedIdentity['x-client-request-id'] ?? randomUUID(),
        // CC sends 600 on first request per session. With rotation, every request is "first"
        'x-stainless-timeout': forwardedIdentity['x-stainless-timeout'] ?? '600',
      };

      // Client-disconnect abort: if the client drops the connection before
      // we've finished sending the response, we default to aborting the
      // upstream fetch so Anthropic stops generating (and billing) a
      // response nobody will read. With `--drain-on-close` set, we
      // instead keep the reader spinning to consume the full SSE — see
      // src/stream-drain.ts for the fingerprint rationale. The upstream
      // timeout shares the same controller, so a hung upstream still gets
      // cut off regardless of drain mode: it caps the wait until headers,
      // then the gap between chunks once a 2xx streams.
      const upstreamAbort = new AbortController();
      let clientDisconnected = false;
      const deadline = upstreamDeadline(upstreamTimeoutMs, () => {
        if (!upstreamAbort.signal.aborted) {
          upstreamAbortReason = 'timeout';
          upstreamAbort.abort();
        }
      });
      upstreamTimeout = deadline;
      onClientClose = () => {
        const action = decideOnClientClose(
          res.writableEnded,
          upstreamAbort.signal.aborted,
          drainOnClose,
        );
        if (action === 'abort') {
          upstreamAbortReason = 'client_closed';
          upstreamAbort.abort();
        } else if (action === 'drain') {
          clientDisconnected = true;
          if (verbose) console.log(`[dario] #${requestCount} client disconnected — draining upstream to EOF`);
        }
        // noop: either res is already ended (normal teardown) or upstream
        // is already aborted for another reason.
      };
      // On `res`, not `req`: a request's own 'close' comes once its body has been
      // read, which is before this line, so a hang-up never reached the handler.
      res.on('close', onClientClose);
      // Gone already, while the request sat out its pacing delay: 'close' has
      // been emitted and does not come again.
      if (res.destroyed) onClientClose();

      const startTime = Date.now();
      // Upstream stamps for the timing split (src/timing.ts). The fetch stamp is
      // set once, on the first attempt: a failover's earlier tries are provider
      // time too, and the headers stamp is the attempt that was served.
      let fetchStartedAt: number | undefined;
      let upstreamHeadersAt: number | undefined;
      let upstreamDoneAt: number | undefined;
      const timingNow = (): RequestTiming => foldTiming({ arrivedAt, queueMs, pacingMs, fetchStartedAt, upstreamHeadersAt, upstreamDoneAt, endedAt: Date.now() });
      // Tracks which accounts we've already tried this request — used by the
      // inside-request 429 failover loop to avoid re-hitting exhausted accounts.
      const triedAliases = new Set<string>();
      if (poolAccount) triedAliases.add(poolAccount.alias);
      // A pinned request has no peers: every other seat counts as already
      // tried, so the 401/429 sites below find nobody to fail over to.
      if (pinnedAccount) for (const a of pool.all()) triedAliases.add(a.alias);

      let upstream!: Response;
      let peekedBody: string | null = null;

      // Inside-request 429 failover loop (v3.8.0). On a 429, pool mode tries
      // the next-best account before surfacing the error to the client.
      // Bounded to pool.size iterations; breaks immediately on any non-429.
      // Bound on in-place 400 remediations per client request. Each pass fixes
      // ONE upstream complaint (effort level, effort param, max_tokens cap,
      // anthropic-beta flag, long-context) and re-dispatches; the bound stops a
      // rejection we can't actually fix from spinning. 4 covers every known
      // combination with headroom -- opus-4-1 needs 2.
      const MAX_RECOVERY_PASSES = 4;
      let recoveryPasses = 0;
      // Say once per conversation, seat and set of reasons that the upstream
      // left thinking blocks out of a request. The request log line carries
      // the count every time. The conversation is its sticky key
      // (stickyKeyForBody): the one routing bound, and the same key read
      // from the request bytes where it bound none (passthrough, the credits
      // rung), so two conversations on one seat are reported separately.
      const noteThinkingDrops = (drops: ThinkingDrops | null): void => {
        if (!drops || drops.total === 0) return;
        const seat = creditsRung ? ACCOUNT_KEY_CREDITS : poolAccount?.alias;
        const conversation = stickyKey ?? codexStickyKeyForBody(body);
        if (!thinkingDropsLogged.first(`${conversation ?? ''}|${seat ?? ''}|${thinkingDropsKey(drops)}`)) return;
        console.log(`[dario] #${requestCount} ${describeThinkingDrops(drops, seat)}`);
      };
      // Move the request to a peer seat: auth, session header, the body's
      // metadata.user_id and the sticky binding all name `next`. The session
      // id is resolved once so the header and the body carry the same value
      // (the same rule as the first build), and the body's device_id and
      // account_uuid are next's, not the rejected seat's. A body dario did not
      // build (passthrough, count_tokens) is the client's and is left alone.
      const switchAccount = (next: PoolAccount): void => {
        noteSeatMove(poolAccount ?? undefined, next);
        triedAliases.add(next.alias);
        poolAccount = next;
        accessToken = next.accessToken;
        headers['Authorization'] = `Bearer ${accessToken}`;
        const sessionId = resolveOutboundSession(next, clientSessionKey).sessionId;
        headers['x-claude-code-session-id'] = sessionId;
        if (bodyIdentityOwned) {
          finalBody = rebindBodyIdentity(
            finalBody,
            { deviceId: next.identity.deviceId, accountUuid: next.identity.accountUuid, sessionId },
            process.env.DARIO_CCH !== 'random' ? cliVersion : null,
          );
        }
        pool.rebindSticky(stickyKey, next.alias);
        poolSync?.bindSticky(stickyKey, next.alias);
      };
      // Mid-flight move to the credits rung (credits-rung.ts): a 429 with no
      // peer seat left, and the chain names a credits entry the key can serve.
      // The request is rebuilt as a plain API request and the headers are
      // replaced in place, because the loop head re-derives the outbound set
      // from `headers` on every pass; the caller then re-enters the loop.
      const rearmOnCredits = (): boolean => {
        if (!armCreditsRung('pool exhausted mid-flight (429, no peer)')) return false;
        const thin = thinCreditsBody(creditsRung!);
        if (!thin) {
          console.log(`[dario] #${requestCount} credits rung: the request body could not be re-pointed at ${creditsRung!.model}`);
          creditsRung = null;
          res.removeHeader('x-dario-pool-fallback');
          return false;
        }
        finalBody = thin;
        // This body is the client's own: what the first one left out is in it.
        res.removeHeader(FIELDS_NOT_SENT_HEADER);
        res.removeHeader('Access-Control-Expose-Headers');
        ccToolMap = null;
        preserveToolsEffective = true;
        bodyIdentityOwned = false;
        for (const k of Object.keys(headers)) delete headers[k];
        Object.assign(headers, creditsHeaders(creditsApiKey, clientBeta, clientAnthropicVersion));
        return true;
      };
      // The beta header a recovery retry sends. The credits rung's request is a
      // plain API request that may carry no beta header, so an empty result
      // there removes the header instead of sending it empty.
      const setRetryBeta = (value: string): void => {
        if (creditsRung && value === '') delete headers['anthropic-beta'];
        else headers['anthropic-beta'] = value;
      };
      dispatchLoop: while (true) {
        // Reorder outbound headers to match CC's captured header sequence
        // when the live template recorded one. No-op on bundled-only installs.
        // Skipped in passthrough mode — passthrough means "don't shape the
        // request to look like CC," and reordering is a form of shaping.
        // Skipped on the credits rung too: a plain API request has no CC order.
        const outboundHeaders = (passthrough || creditsRung) ? headers : orderHeadersForOutbound(headers);
        // At each send, on the body exactly as it goes up: after every rewrite above, as sent when the
        // transformation threw, and after a mid-flight switch to the credits rung rebuilt it.
        if (fallbackWireRefused(() => (finalBody ? wireModelOf(finalBody) : ''))) return;
        fetchStartedAt ??= Date.now();
        upstream = await upstreamFetch(targetBase, {
          method: req.method ?? 'POST',
          headers: outboundHeaders,
          body: finalBody ? new Uint8Array(finalBody) : undefined,
          signal: upstreamAbort.signal,
        });
        upstreamHeadersAt = Date.now();

        // The lower-priority lane and the grace zone Claude Code can use at a
        // limit: dario uses neither, so say once per seat and kind of signal
        // that the account is being offered one.
        const limitSignals = usageLimitSignals(upstream.headers);
        if (limitSignals) {
          const seen = `${poolAccount?.alias ?? ''}|${limitSignals.key}`;
          if (!usageLimitSignalsLogged.has(seen)) {
            usageLimitSignalsLogged.add(seen);
            console.log(`[dario] #${requestCount} ${poolAccount ? `account "${poolAccount.alias}"` : 'the upstream'} sent usage-limit signals dario does not act on: ${limitSignals.text}`);
          }
        }

        // Pool mode: capture rate-limit snapshot from the response. parseRateLimits
        // returns status='rejected' on 429, which makes the next `select()` call
        // route traffic away from this account until it resets.
        if (poolAccount) {
          // The family is what lets a bucket the wire does not name by family
          // (`7d_oi`) be learned as binding THIS request's model (dario#1262).
          const family = modelFamily(requestModel);
          const snapshot = parseRateLimits(upstream.headers, family);
          if (upstream.status === 429) {
            // Say so the moment a seat leaves rotation. With a peer to fail
            // over to the client sees 200, and nothing else named the seat,
            // the reading, or when it comes back (dario#1244). Once per
            // parking: the all-exhausted fallback re-probes parked seats, and
            // those repeats are verbose-only.
            const parked = pool.markRejected(poolAccount.alias, snapshot, family);
            if (parked || verbose) {
              const why = isCreditsRefusal(snapshot, family)
                ? describeCreditsRefusal(snapshot, family)
                : describeRejection(pool.get(poolAccount.alias)?.rateLimit ?? snapshot);
              console.error(`[dario] #${requestCount} rate limited (429) on account "${poolAccount.alias}": ${why}`);
            }
          } else {
            pool.updateRateLimits(poolAccount.alias, snapshot, family);
          }
          // Which organization answered (dario#1244). Held in the pool at
          // once; written to the seat's record by its next token refresh —
          // the write that already exists — so nothing here races a refresh.
          const organizationId = upstream.headers.get('anthropic-organization-id');
          if (organizationId) pool.noteOrganization(poolAccount.alias, organizationId);
          poolSync?.reportSeat(poolAccount.alias);
          // First-sight detector for per-model rate-limit buckets. Anthropic
          // ships these unannounced — e.g. `7d_sonnet-utilization` appeared
          // around 2026-04-25 — and verbose-mode users want a heads-up the
          // first time a new family shows up so they can decide whether to
          // bump dario's expectations. Pure logging; the routing path
          // already handles arbitrary family keys (see pool.computeHeadroom).
          for (const family of Object.keys(snapshot.perModel7d)) {
            if (!seenPerModelBuckets.has(family)) {
              seenPerModelBuckets.add(family);
              if (verbose) {
                console.log(`[dario] new per-model rate-limit bucket observed: 7d_${family} (util=${snapshot.perModel7d[family]?.toFixed(2)})`);
              }
            }
          }
        }

      // Auto-retry without context-1m if it triggers a long-context billing error.
      // Anthropic returns this as either 400 ("long context beta is not yet available
      // for this subscription") or 429 ("Extra usage is required for long context
      // requests") depending on the endpoint — we handle both.
      //
      // Note: `upstream.text()` consumes the body, so once we peek we MUST
      // handle the response here (can't fall through to the normal forwarder).
      peekedBody = null;
      if ([400, 402, 403, 429].includes(upstream.status) && !passthrough) {
        peekedBody = await upstream.text().catch(() => '');
        const rejection = classifyUpstreamRejection(upstream.status, peekedBody);
        if (rejection.class === 'billing') {
          console.error(
            `[dario] upstream billing/entitlement rejection status=${upstream.status} `
            + `marker=${rejection.marker}; the subscription requires operator billing action `
            + 'and will not recover on a quota timer',
          );
        }
        if (process.env.DARIO_CAPTURE_UPSTREAM_REJECTIONS === '1') {
          console.error(
            `[dario] upstream rejection diagnostic status=${upstream.status} `
            + `class=${rejection.class} marker=${rejection.marker} `
            + `body=${JSON.stringify(diagnosticSnippet(redactSecrets(peekedBody)))}`,
          );
        }
        const isLongContextError = peekedBody.includes('long context')
          || peekedBody.includes('Extra usage is required')
          || peekedBody.includes('long_context');
        // Detect "Unexpected value(s) `flag-name` for the `anthropic-beta` header"
        // — the upstream's way of saying this account tier doesn't have the
        // flag. Parse out the offending tokens (there can be more than one),
        // cache them, strip, and retry.
        const betaRejectedFlags: string[] = [];
        if (upstream.status === 400 && peekedBody.includes('anthropic-beta')) {
          const re = /Unexpected value\(s\)\s+((?:`[^`]+`(?:\s*,\s*)?)+)\s+for the `anthropic-beta` header/;
          const m = peekedBody.match(re);
          if (m) {
            for (const tok of m[1].matchAll(/`([^`]+)`/g)) betaRejectedFlags.push(tok[1]);
          }
        }
        if (betaRejectedFlags.length > 0 && recoveryPasses < MAX_RECOVERY_PASSES) {
          const acctKey = accountKeyNow();
          let set = unavailableBetas.get(acctKey);
          if (!set) { set = new Set(); unavailableBetas.set(acctKey, set); }
          const newFlags: string[] = [];
          for (const f of betaRejectedFlags) { if (!set.has(f)) { set.add(f); newFlags.push(f); } }
          if (verbose && newFlags.length > 0) console.log(`[dario] #${requestCount} anthropic-beta rejected (${newFlags.join(',')}) — retrying without (cached for session)`);
          // Derive from the CURRENTLY-ACTIVE beta string, not the request-scoped
          // `beta` (fixed before dispatchLoop, never reassigned). Under multi-pass
          // recovery both header-mutating branches can fire in one request, and
          // recomputing from the original silently reintroduced whatever the other
          // branch had already stripped — costing a wasted round trip, and with a
          // third rejection stacked on, exhausting the pass bound and forwarding a
          // spurious 400. Caught in review on #855; regression-tested.
          const activeBeta = headers['anthropic-beta'] ?? (creditsRung ? '' : beta);
          const reducedBeta = activeBeta.split(',').filter((t) => t.length > 0 && !set!.has(t)).join(',');
          // Mutate the request headers in place and re-dispatch: the loop head
          // re-derives outboundHeaders from `headers` on every pass, so the
          // reduced beta set sticks and the response re-enters this chain.
          setRetryBeta(reducedBeta);
          recoveryPasses++;
          peekedBody = null;
          continue dispatchLoop;
        } else if (upstream.status === 400 && parseEffortRejection(peekedBody) && finalBody && recoveryPasses < MAX_RECOVERY_PASSES) {
          // Effort-capability rejection — the model predates the requested
          // effort tier (e.g. opus-4-5 + a DARIO_EFFORT=max pin; surfaced by
          // the autodetected catalog). Clamp output_config.effort to the
          // strongest level the error says the model supports, retry once,
          // and cache the supported set per model so the up-front clamp
          // handles every later request without the round-trip.
          const rejection = parseEffortRejection(peekedBody)!;
          const clamped = bestSupportedEffort(rejection.supported);
          let retried = false;
          try {
            const rb = JSON.parse(finalBody.toString('utf8')) as Record<string, unknown>;
            const wireModel = typeof rb.model === 'string' ? rb.model : '';
            const oc = rb.output_config as { effort?: unknown } | undefined;
            if (wireModel && oc && typeof oc.effort === 'string') {
              const firstRejection = !effortSupportByModel.has(wireModel);
              effortSupportByModel.set(wireModel, rejection.supported);
              if (verbose && firstRejection) console.log(`[dario] #${requestCount} effort '${rejection.rejected}' rejected by ${wireModel} — retrying with '${clamped}' (supported set cached per model)`);
              oc.effort = clamped; // in-place value mutation — field order untouched
              finalBody = Buffer.from(JSON.stringify(rb));
              // Re-dispatch rather than retry inline: the loop head re-sends the
              // now-corrected finalBody, re-runs pool accounting, and the response
              // re-enters this chain -- so a model that trips TWO pinned defaults
              // (opus-4-1: no `effort` AND a 32000 max_tokens cap) is fully fixed
              // inside one client request instead of 400ing the first caller.
              recoveryPasses++;
              peekedBody = null;
              retried = true;
              continue dispatchLoop;
            }
          } catch { /* body not JSON — forward the original 400 below */ }
          if (!retried) {
            // Couldn't rebuild the body (no output_config.effort / not JSON)
            // — the upstream body is already consumed, so forward it here;
            // the chain's terminal 400 branch won't run for us.
            const responseHeaders: Record<string, string> = {
              'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
              'Access-Control-Allow-Origin': corsOrigin,
              ...SECURITY_HEADERS,
            };
            for (const [key, value] of upstream.headers.entries()) {
              if (key === 'request-id') responseHeaders[key] = value;
            }
            requestCount++;
            res.writeHead(400, responseHeaders);
            res.end(peekedBody);
            return;
          }
        } else if (upstream.status === 400 && isEffortParamUnsupported(peekedBody) && finalBody && recoveryPasses < MAX_RECOVERY_PASSES) {
          // HARD effort rejection — this model has no output_config.effort
          // support at all (it predates the parameter; e.g. opus-4-1 /
          // sonnet-4-5 surfaced by the autodetected catalog under the box's
          // DARIO_EFFORT=max pin). Unlike the SOFT level rejection above there
          // is no supported tier to clamp to, so STRIP the field, retry once,
          // and cache an EMPTY supported set per model so the up-front consult
          // strips it on every later request without re-paying the round-trip.
          let retried = false;
          try {
            const rb = JSON.parse(finalBody.toString('utf8')) as Record<string, unknown>;
            const wireModel = typeof rb.model === 'string' ? rb.model : '';
            const oc = rb.output_config as { effort?: unknown } | undefined;
            if (wireModel && oc && typeof oc.effort === 'string') {
              const firstRejection = !effortSupportByModel.has(wireModel);
              effortSupportByModel.set(wireModel, []); // empty set = no effort support → strip
              if (verbose && firstRejection) console.log(`[dario] #${requestCount} effort parameter unsupported by ${wireModel} — retrying without output_config.effort (stripped for this model going forward)`);
              delete oc.effort;
              if (Object.keys(oc).length === 0) delete rb.output_config;
              finalBody = Buffer.from(JSON.stringify(rb));
              // Re-dispatch rather than retry inline: the loop head re-sends the
              // now-corrected finalBody, re-runs pool accounting, and the response
              // re-enters this chain -- so a model that trips TWO pinned defaults
              // (opus-4-1: no `effort` AND a 32000 max_tokens cap) is fully fixed
              // inside one client request instead of 400ing the first caller.
              recoveryPasses++;
              peekedBody = null;
              retried = true;
              continue dispatchLoop;
            }
          } catch { /* body not JSON — forward the original 400 below */ }
          if (!retried) {
            // Couldn't rebuild the body — forward the upstream 400 (already consumed).
            const responseHeaders: Record<string, string> = {
              'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
              'Access-Control-Allow-Origin': corsOrigin,
              ...SECURITY_HEADERS,
            };
            for (const [key, value] of upstream.headers.entries()) {
              if (key === 'request-id') responseHeaders[key] = value;
            }
            requestCount++;
            res.writeHead(400, responseHeaders);
            res.end(peekedBody);
            return;
          }
        } else if (upstream.status === 400 && parseClientVersionGate(peekedBody)) {
          // Client-version gate. There is nothing to retry -- no body edit makes a
          // stale version label acceptable -- so this only has to be SAID well:
          // once per (model, required) at error level, and in the response the
          // caller actually reads. Without this the client gets a 400 blaming a
          // Claude Code version it is not running.
          const gate = parseClientVersionGate(peekedBody)!;
          const gateKey = `${requestModel}@${gate.required}`;
          if (!announcedVersionGates.has(gateKey)) {
            announcedVersionGates.add(gateKey);
            console.error(`[dario] #${requestCount} ${describeClientVersionGate(gate, requestModel || 'this model')}`);
          }
          const responseHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': corsOrigin,
            ...SECURITY_HEADERS,
          };
          for (const [key, value] of upstream.headers.entries()) {
            if (key === 'request-id') responseHeaders[key] = value;
          }
          requestCount++;
          res.writeHead(400, responseHeaders);
          res.end(JSON.stringify(isOpenAI
            ? { error: { message: describeClientVersionGate(gate, requestModel || 'this model'), type: 'invalid_request_error', param: 'model', code: 'client_version_too_old' } }
            : { type: 'error', error: { type: 'invalid_request_error', message: describeClientVersionGate(gate, requestModel || 'this model') } }));
          return;
        } else if (upstream.status === 400 && parseMaxTokensRejection(peekedBody) !== null && finalBody && recoveryPasses < MAX_RECOVERY_PASSES) {
          // max_tokens-cap rejection — dario's DEFAULT_MAX_TOKENS pin exceeds
          // this (older) model's per-model output cap (e.g. opus-4-1 caps at
          // 32000 where newer models allow 64000). Clamp max_tokens to the cap
          // the error reports, retry once, and cache per model so the up-front
          // consult clamps every later request without the round-trip.
          const cap = parseMaxTokensRejection(peekedBody)!;
          let retried = false;
          try {
            const rb = JSON.parse(finalBody.toString('utf8')) as Record<string, unknown>;
            const wireModel = typeof rb.model === 'string' ? rb.model : '';
            if (wireModel && typeof rb.max_tokens === 'number' && rb.max_tokens > cap) {
              const firstRejection = !maxTokensCapByModel.has(wireModel);
              maxTokensCapByModel.set(wireModel, cap);
              if (verbose && firstRejection) console.log(`[dario] #${requestCount} max_tokens ${rb.max_tokens} exceeds ${wireModel} cap ${cap} — retrying clamped (cached per model)`);
              rb.max_tokens = cap; // in-place value mutation — field order untouched
              finalBody = Buffer.from(JSON.stringify(rb));
              // Re-dispatch rather than retry inline: the loop head re-sends the
              // now-corrected finalBody, re-runs pool accounting, and the response
              // re-enters this chain -- so a model that trips TWO pinned defaults
              // (opus-4-1: no `effort` AND a 32000 max_tokens cap) is fully fixed
              // inside one client request instead of 400ing the first caller.
              recoveryPasses++;
              peekedBody = null;
              retried = true;
              continue dispatchLoop;
            }
          } catch { /* body not JSON — forward the original 400 below */ }
          if (!retried) {
            // Couldn't rebuild the body — forward the upstream 400 (already consumed).
            const responseHeaders: Record<string, string> = {
              'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
              'Access-Control-Allow-Origin': corsOrigin,
              ...SECURITY_HEADERS,
            };
            for (const [key, value] of upstream.headers.entries()) {
              if (key === 'request-id') responseHeaders[key] = value;
            }
            requestCount++;
            res.writeHead(400, responseHeaders);
            res.end(peekedBody);
            return;
          }
        } else if (isLongContextError && recoveryPasses < MAX_RECOVERY_PASSES) {
          // Cache the rejection so future requests on this account skip
          // context-1m up front instead of re-paying the 400/429 round-trip.
          const acctKey = accountKeyNow();
          const firstRejection = !context1mUnavailable.has(acctKey);
          context1mUnavailable.add(acctKey);
          if (verbose && firstRejection) console.log(`[dario] #${requestCount} context-1m rejected (${upstream.status}) — retrying without it (cached for session)`);
          // Strip both long-context betas: context-1m is the primary, but
          // context-management can trigger the same rejection on models (e.g.
          // Haiku) that don't support either with OAuth subscription auth.
          const LONG_CONTEXT_BETAS = new Set(['context-1m-2025-08-07', 'context-management-2025-06-27']);
          // Derive from the CURRENTLY-ACTIVE beta string, not the request-scoped
          // `beta` (fixed before dispatchLoop, never reassigned). Under multi-pass
          // recovery both header-mutating branches can fire in one request, and
          // recomputing from the original silently reintroduced whatever the other
          // branch had already stripped — costing a wasted round trip, and with a
          // third rejection stacked on, exhausting the pass bound and forwarding a
          // spurious 400. Caught in review on #855; regression-tested.
          const activeBeta = headers['anthropic-beta'] ?? (creditsRung ? '' : beta);
          const reducedBeta = activeBeta.split(',').filter((t) => !LONG_CONTEXT_BETAS.has(t)).join(',');
          // Mutate the request headers in place and re-dispatch: the loop head
          // re-derives outboundHeaders from `headers` on every pass, so the
          // reduced beta set sticks and the response re-enters this chain.
          setRetryBeta(reducedBeta);
          recoveryPasses++;
          peekedBody = null;
          continue dispatchLoop;
        } else if (upstream.status === 429) {
          // Not a context-1m issue — try pool failover before surfacing to client
          if (poolAccount) {
            const nextAccount = pool.selectExcluding(triedAliases, modelFamily(requestModel), forwardsThinking ? poolAccount.alias : undefined);
            if (nextAccount) {
              switchAccount(nextAccount);
              peekedBody = null;
              continue dispatchLoop;
            }
          }
          // Pool-exhausted fallback, mid-flight: no peer left to fail over
          // to. THE BUG (live incident, 2026-08-30) and its independent
          // rediscovery: this branch — reached by every non-passthrough
          // request, i.e. everything except a literal Claude Code CLI session
          // — never called the fallback wired into the OTHER, structurally
          // near-identical 429 site below. #1153 fixed it here with its own
          // inline copy; that copy is collapsed into the single shared
          // attemptPoolFallbackOn429 below, so the file goes back to having
          // exactly ONE copy of this logic instead of two near-identical ones
          // — which is the exact shape of bug this incident already was.
          // The Claude half is out of quota for this request AND for the next
          // one — cool it here, honouring the upstream `retry-after` when it
          // sent one, so the following request does not re-walk the chain.
          if (!creditsRung && await familyFallbackOn429(upstream)) return;
          attemptedProviders.add('claude');
          // A 429 from the credits key is the key's limit, not the pool's.
          if (!creditsRung) providerCooldowns.note('claude', parseRetryAfterMs(upstream.headers.get('retry-after')));
          if (!pinnedAccount) {
            const outcome = await attemptPoolFallbackOn429(req, res, body, isOpenAI, attemptedProviders, { queueMs, arrivedAt }, reportFallbackCodex, rearmOnCredits, fallbackPolicy, backendRoute);
            if (outcome === 'served') return;
            if (outcome === 'credits') {
              peekedBody = null;
              continue dispatchLoop;
            }
          }
          if (allProvidersCooled(['codex', 'claude'], providerCooldowns)) {
            writeAllProvidersRateLimited(['codex', 'claude']);
            return;
          }
          const enriched = enrich429(peekedBody, upstream.headers);
          const responseHeaders: Record<string, string> = {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': corsOrigin,
            ...SECURITY_HEADERS,
          };
          for (const [key, value] of upstream.headers.entries()) {
            if (key.startsWith('x-ratelimit') || key.startsWith('anthropic-ratelimit') || key === 'request-id') {
              responseHeaders[key] = value;
            }
          }
          requestCount++;
          // v4: analytics is always-on. A pool account supplies the rate-limit
          // snapshot from `poolAccount.rateLimit` (already authoritative);
          // api-key mode (no pool account) parses it from the upstream response
          // headers on the spot so the TUI's Hits feed shows the same
          // bucket / utilization fields either way.
          {
            const rl = poolAccount?.rateLimit ?? parseRateLimits(upstream.headers);
            analytics.record({
              timestamp: Date.now(),
              consumer,
              account: accountKeyNow(),
              model: requestModel,
              inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, thinkingTokens: 0,
              claim: claimNow(rl), util5h: rl.util5h, util7d: rl.util7d, overageUtil: rl.overageUtil,
              latencyMs: Date.now() - startTime, status: 429, isStream: false, isOpenAI, timing: timingNow(),
            });
          }
          res.writeHead(429, responseHeaders);
          res.end(enriched);
          return;
        } else if (
          upstream.status === 400
          || upstream.status === 402
          || (upstream.status === 403 && rejection.class === 'billing')
        ) {
          // Non-long-context 400 — forward upstream error directly.
          // The body is already consumed, so we write it straight out.
          const responseHeaders: Record<string, string> = {
            'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
            'Access-Control-Allow-Origin': corsOrigin,
            ...SECURITY_HEADERS,
          };
          for (const [key, value] of upstream.headers.entries()) {
            if (key === 'request-id') responseHeaders[key] = value;
          }
          const rejection = classifyUpstreamRejection(upstream.status, peekedBody);
          responseHeaders['x-dario-upstream-rejection'] = rejection.marker;
          if (creditsRung) {
            console.error(`[dario] #${requestCount} credits rung refused (${upstream.status}, ${rejection.marker}) as ${creditsRung.model}: the key may be out of credits or not linked to the plan's organization; the upstream error is forwarded`);
          }
          requestCount++;
          res.writeHead(upstream.status, responseHeaders);
          res.end(peekedBody);
          return;
        }
      }

      // Auth failover (dario#234). 401/403 means the account's tokens are
      // server-invalidated — retrying on the same account is guaranteed to
      // fail, and the rate-limit-driven selector won't route around the
      // dead account because 401 responses don't include rate-limit
      // headers, so headroom math sees a healthy idle account. Mark the
      // cool-down here, try the next-best account, fall through to the
      // normal forwarding only if no peer is available.
      // On the credits rung there is no seat to cool and no peer to try: a
      // 401/403 from the key is the key's own answer and is forwarded as is
      // (the forwarder below reuses the body the classifier read).
      if (creditsRung && (upstream.status === 401 || upstream.status === 403)) {
        console.error(`[dario] #${requestCount} credits rung refused (${upstream.status}) as ${creditsRung.model}: the key was not accepted (invalid, revoked, or without permission for the model); the upstream error is forwarded`);
      }
      if (poolAccount && (upstream.status === 401 || upstream.status === 403)) {
        pool.markAuthFailure(poolAccount.alias);
        if (verbose) {
          console.error(`[dario] auth failure (${upstream.status}) on account "${poolAccount.alias}" — placing in cool-down and attempting failover`);
        }
        const nextAccount = pool.selectExcluding(triedAliases, modelFamily(requestModel), forwardsThinking ? poolAccount.alias : undefined);
        if (nextAccount) {
          switchAccount(nextAccount);
          continue dispatchLoop;
        }
        // No peer available — forward the saved generic-403 bytes when the
        // classifier consumed them; otherwise normal forwarding remains safe.
        if (upstream.status === 403 && peekedBody !== null) {
          const responseHeaders: Record<string, string> = {
            'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
            'Access-Control-Allow-Origin': corsOrigin,
            ...SECURITY_HEADERS,
          };
          for (const [key, value] of upstream.headers.entries()) {
            if (key === 'request-id') responseHeaders[key] = value;
          }
          responseHeaders['x-dario-upstream-rejection'] = classifyUpstreamRejection(403, peekedBody).marker;
          requestCount++;
          res.writeHead(403, responseHeaders);
          res.end(peekedBody);
          return;
        }
      }

      // Enrich 429 errors with rate limit details from headers (Anthropic only returns "Error")
      if (upstream.status === 429) {
        // Try pool failover before surfacing to client
        if (poolAccount) {
          const nextAccount = pool.selectExcluding(triedAliases, modelFamily(requestModel), forwardsThinking ? poolAccount.alias : undefined);
          if (nextAccount) {
            switchAccount(nextAccount);
            continue dispatchLoop;
          }
        }
        // Pool-exhausted fallback: no peer left to fail over to. `body`
        // still holds the client's own bytes as received — the Anthropic
        // translation (OpenAI-shape clients) went into finalBody, never back
        // into body. See attemptPoolFallbackOn429's doc comment for why this
        // is one shared function rather than an inline copy.
        // Same bookkeeping as the other mid-flight site — see there.
        if (!creditsRung && await familyFallbackOn429(upstream)) return;
        attemptedProviders.add('claude');
        // A 429 from the credits key is the key's limit, not the pool's.
        if (!creditsRung) providerCooldowns.note('claude', parseRetryAfterMs(upstream.headers.get('retry-after')));
        if (!pinnedAccount) {
          const outcome = await attemptPoolFallbackOn429(req, res, body, isOpenAI, attemptedProviders, { queueMs, arrivedAt }, reportFallbackCodex, rearmOnCredits, fallbackPolicy, backendRoute);
          if (outcome === 'served') return;
          if (outcome === 'credits') {
            // This site has not read the 429's body; release it before the retry.
            void upstream.body?.cancel().catch(() => {});
            continue dispatchLoop;
          }
        }
        if (allProvidersCooled(['codex', 'claude'], providerCooldowns)) {
          writeAllProvidersRateLimited(['codex', 'claude']);
          return;
        }
        const errBody = await upstream.text().catch(() => '');
        const enriched = enrich429(errBody, upstream.headers);
        const responseHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': corsOrigin,
          ...SECURITY_HEADERS,
        };
        for (const [key, value] of upstream.headers.entries()) {
          if (key.startsWith('x-ratelimit') || key.startsWith('anthropic-ratelimit') || key === 'request-id') {
            responseHeaders[key] = value;
          }
        }
        requestCount++;
        {
          const rl = poolAccount?.rateLimit ?? parseRateLimits(upstream.headers);
          analytics.record({
            timestamp: Date.now(),
            consumer,
            account: accountKeyNow(),
            model: requestModel,
            inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, thinkingTokens: 0,
            claim: claimNow(rl), util5h: rl.util5h, util7d: rl.util7d, overageUtil: rl.overageUtil,
            latencyMs: Date.now() - startTime, status: 429, isStream: false, isOpenAI, timing: timingNow(),
          });
        }
        res.writeHead(429, responseHeaders);
        res.end(enriched);
        return;
      }

      // Non-429 — exit dispatch loop and forward the response to client.
      // Clear the auth-failure cool-down on the responding account if
      // the upstream returned a 2xx — this account is healthy again,
      // so its consecutive-failure counter resets. dario#234.
      if (poolAccount && upstream.status >= 200 && upstream.status < 300) {
        pool.clearAuthFailure(poolAccount.alias);
        // Served — whatever cooled this provider has passed.
        providerCooldowns.clear('claude');
      }
      break;
      } // end dispatchLoop: while (true)

      // Detect streaming from content-type (reliable) or body (fallback)
      const contentType = upstream.headers.get('content-type') ?? '';
      const isStream = contentType.includes('text/event-stream');

      // Forward response headers
      const responseHeaders: Record<string, string> = {
        'Content-Type': contentType || 'application/json',
        'Access-Control-Allow-Origin': corsOrigin,
        ...SECURITY_HEADERS,
      };

      // Forward rate limit headers (including unified subscription headers)
      for (const [key, value] of upstream.headers.entries()) {
        if (key.startsWith('x-ratelimit') || key.startsWith('anthropic-ratelimit') || key === 'request-id') {
          responseHeaders[key] = value;
        }
      }
      // A classified rejection that reached the plain forwarder (no seat to
      // fail over from) is marked the way the seat branches mark theirs.
      if (peekedBody !== null && upstream.status >= 400) {
        responseHeaders['x-dario-upstream-rejection'] = classifyUpstreamRejection(upstream.status, peekedBody).marker;
      }

      requestCount++;

      // Log billing classification on first request or in verbose mode.
      //
      // Anthropic is inconsistent about returning rate-limit headers:
      // - Non-200 responses (429, 500, early aborts) often omit them entirely.
      // - The overage-utilization header is omitted when there is no overage
      //   bucket configured or when the subscription claim covers the request
      //   — in that case "overage" is effectively 0%, not unknown.
      // Pre-fix we logged `overage: ?` on every five_hour request that had no
      // overage configured, which looked like a broken parser (see #37 log
      // dump). Fix: treat missing overage header as 0% when the claim is
      // five_hour / five_hour_fallback (the subscription covered it), and fall
      // back to `n/a` in the genuinely-unknown case.
      const billingClaim = upstream.headers.get('anthropic-ratelimit-unified-representative-claim');
      const overageUtil = upstream.headers.get('anthropic-ratelimit-unified-overage-utilization');
      if (requestCount === 1 || verbose) {
        if (creditsRung) {
          console.log(`[dario] #${requestCount} billing: credits (${CREDITS_CLAIM}, x-api-key as ${creditsRung.model})`);
        } else if (billingClaim) {
          let overagePct: string;
          if (overageUtil !== null) {
            overagePct = `${Math.round(parseFloat(overageUtil) * 100)}%`;
          } else if (billingClaim && SUBSCRIPTION_CLAIMS.has(billingClaim)) {
            // Any subscription-side claim (incl. *_overage_included) with no
            // overage-utilization header means $0 extra usage — same sync
            // source as the guard so this list can't drift again.
            overagePct = '0%';
          } else {
            overagePct = 'n/a';
          }
          // Show the derived billing bucket as the headline, with the raw
          // claim value in parens so power users still see the header as-is.
          // See #34 — users want "am I actually on subscription?" answered
          // at a glance instead of having to memorize that `five_hour` means
          // "yes, subscription."
          const bucket = billingBucketFromClaim(billingClaim);
          console.log(`[dario] #${requestCount} billing: ${bucket} (${billingClaim}, overage: ${overagePct})`);
        } else if (verbose) {
          console.log(`[dario] #${requestCount} billing: headers absent (status=${upstream.status})`);
        }
      }

      Object.assign(responseHeaders, keyBudgetHeaders);
      Object.assign(responseHeaders, timingHeaders({
        queueMs, pacingMs, arrivedAt,
        fetchStartedAt: fetchStartedAt ?? Date.now(),
        upstreamTtfbMs: (upstreamHeadersAt ?? 0) - (fetchStartedAt ?? 0),
      }));
      res.writeHead(upstream.status, responseHeaders);

      if (isStream && upstream.body) {
        // Analytics accumulators for streaming responses — filled by parsing
        // message_start / message_delta / content_block_delta SSE events as
        // they flow through. Token capture must run regardless of whether a
        // pool account is present: gating on `poolAccount` (null in api-key
        // mode) once skipped the parser entirely, so the analytics.record()
        // call below persisted zeros for input/output tokens. SDK streaming
        // clients had their token usage invisible in /analytics until the fix.
        let streamInputTokens = 0;
        let streamOutputTokens = 0;
        let streamCacheReadTokens = 0;
        let streamCacheCreateTokens = 0;
        let streamCacheCreate1hTokens = 0;
        let streamThinkingChars = 0;
        // For an answer that ends before its final usage arrives.
        let streamAnswerChars = 0;
        let streamUsageFinal = false;
        // The billed count from message_delta's usage.output_tokens_details,
        // when upstream sends it; the chars/4 estimate above is the fallback.
        let streamThinkingTokens: number | undefined;
        // What the upstream said it left out of the request. message_start
        // carries it; a later message_delta that carries it again replaces it.
        let streamThinkingDrops: ThinkingDrops | null = null;
        const analyticsDecoder = analytics ? new TextDecoder() : null;
        let analyticsBuffer = '';

        // Stream SSE chunks through
        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        // Stateful streaming reverse-mapper for tool_use blocks. Buffers
        // input_json_delta chunks per content block and emits a single
        // synthetic delta with the translated parameter shape on
        // content_block_stop. Issue #29 fix lives here for the streaming
        // path; the non-streaming reverseMapResponse covers buffered
        // responses below.
        const streamMapper = ccToolMap && !isOpenAI
          ? createStreamingReverseMapper(ccToolMap, reqCtx)
          : null;
        // Per-request OpenAI SSE translator — isolated tool-call state so
        // concurrent /v1/chat/completions streams don't cross-contaminate (#642-audit).
        const openaiTranslate = isOpenAI ? createOpenAIStreamTranslator({ includeUsage: chatIncludeUsage }) : null;
        // Gated writer — a no-op once the downstream client has gone away
        // in drain-on-close mode. The read loop keeps consuming so the
        // upstream sees a full-length read; writes to a closed socket are
        // suppressed to avoid EPIPE/warnings and pointless work.
        // Honor downstream backpressure (#642-audit): when res.write() returns
        // false the client's socket buffer is full, so pause the read loop until
        // it drains instead of buffering the whole (fast) upstream in memory.
        let needsDrain = false;
        const writeToClientRaw = (chunk: Uint8Array | string) => {
          if (clientDisconnected) return;
          if (res.write(chunk) === false) needsDrain = true;
        };
        // Mid-stream continuation (v6.1): every client-bound frame passes
        // through the guard so a stream that dies with content on the wire can
        // be finished from the other subscription instead of truncated. Only a
        // 2xx stream is guarded — an upstream error body is not a message.
        const guard: MidstreamGuard | null = midstreamContinue && !isContinuation && upstream.status >= 200 && upstream.status < 300
          ? new MidstreamGuard({
              shape: isOpenAI ? 'openai' : 'anthropic',
              write: writeToClientRaw,
              end: () => { if (!res.writableEnded) res.end(); },
              isClientGone: () => clientDisconnected || res.destroyed || upstreamAbortReason === 'client_closed' || upstreamAbortReason === 'sse_overflow',
              requestNo: requestCount,
              depth: requestDepth,
              verbose,
              resume: {
                clientBody: parseClientBody,
                loopbackBase,
                loopbackHeaders: loopbackHeaders(),
                resolveTarget: async (hop) => hop === 1 ? sameModelTarget() : codexContinuationTarget(),
                onBeforeResume: releaseQueueSlot,
                timeoutMs: upstreamTimeoutMs,
              },
            })
          : null;
        const writeToClient = guard ? (chunk: Uint8Array | string) => guard.write(chunk) : writeToClientRaw;
        // Resolves on 'close' (vanished client) AND on upstream abort. The
        // abort arm is what keeps a connected-but-not-reading client from
        // parking this handler forever and leaking its queue slot — the
        // dario#905 wedge. See waitForClientDrain in src/stream-drain.ts.
        const waitForDrain = () => waitForClientDrain(res, upstreamAbort.signal);
        // A 2xx stream is timed by the gap between chunks from here, so a
        // long answer is not cut while it still streams. An error body keeps
        // the headers-phase cap.
        if (upstream.status >= 200 && upstream.status < 300) deadline.streaming();
        try {
          let buffer = '';
          const MAX_LINE_LENGTH = 1_000_000; // 1MB max per SSE line
          while (true) {
            const { done, value } = await reader.read();
            deadline.touch();
            if (done) { upstreamDoneAt = Date.now(); break; }

            // Parse SSE events for analytics regardless of routing branch.
            // Only three frame kinds carry a number this tap reads — the
            // message_start usage, the message_delta usage, and thinking
            // deltas (for the ~4-chars-per-token estimate). Every other frame
            // is a text or tool delta, i.e. most of a stream, and parsing
            // them was the single largest cost in dario's own streaming path
            // (scripts/bench-overhead.mjs profile, v6.9.2). A substring test
            // on the data line decides before JSON.parse; the parse itself
            // is unchanged for the frames that pass.
            if (analyticsDecoder && value) {
              analyticsBuffer += analyticsDecoder.decode(value, { stream: true });
              const parts = analyticsBuffer.split('\n\n');
              analyticsBuffer = parts.pop() ?? '';
              for (const part of parts) {
                const dataLine = sseDataLine(part);
                if (!dataLine) continue;
                if (!analyticsFrameOfInterest(dataLine)) { streamAnswerChars += deltaLength(dataLine); continue; }
                try {
                  const e = JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
                  if (e.type === 'message_start') {
                    streamThinkingDrops = thinkingDropsFrom(e.message) ?? streamThinkingDrops;
                    const u = (e.message as { usage?: Record<string, number> } | undefined)?.usage;
                    if (u) {
                      streamInputTokens = u.input_tokens ?? 0;
                      streamCacheReadTokens = u.cache_read_input_tokens ?? 0;
                      streamCacheCreateTokens = u.cache_creation_input_tokens ?? 0;
                      streamCacheCreate1hTokens = cacheCreate1hFromUsage(u);
                    }
                  } else if (e.type === 'message_delta') {
                    streamThinkingDrops = thinkingDropsFrom(e) ?? streamThinkingDrops;
                    const u = (e as { usage?: Record<string, number> }).usage;
                    if (u?.output_tokens) streamOutputTokens = u.output_tokens;
                    if (typeof u?.output_tokens === 'number') streamUsageFinal = true;
                    const billedThinking = thinkingTokensFromUsage(u);
                    if (billedThinking !== undefined) streamThinkingTokens = billedThinking;
                  } else if (e.type === 'content_block_delta') {
                    // Mirror the non-streaming parseUsage thinking-token
                    // heuristic: ~4 characters per token across thinking_delta
                    // events. Closer than 0, and the same formula the parser
                    // applies for buffered responses, so streaming + non-
                    // streaming numbers stay comparable.
                    const d = (e as { delta?: { type?: string; thinking?: string } }).delta;
                    streamAnswerChars += deltaLength(dataLine);
                    if (d?.type === 'thinking_delta' && typeof d.thinking === 'string') {
                      streamThinkingChars += d.thinking.length;
                      streamAnswerChars += d.thinking.length;
                    }
                  }
                } catch { /* ignore malformed SSE events */ }
              }
            }

            if (isOpenAI) {
              // Translate Anthropic SSE → OpenAI SSE. Chat tools go out under their own names
              // (chatTools), so there is nothing to map back.
              buffer += decoder.decode(value, { stream: true });
              // Reject oversized SSE lines instead of silently truncating.
              // Truncation hid protocol bugs (a runaway upstream event would
              // stream indefinitely with the tail rewritten each chunk) and
              // guaranteed a malformed JSON parse at the client. Since we've
              // already sent 200 and an SSE content-type, the cleanest exit
              // is an error event in OpenAI shape + [DONE] sentinel + abort.
              if (buffer.length > MAX_LINE_LENGTH) {
                if (verbose) console.warn(`[dario] #${requestCount} SSE line exceeded ${MAX_LINE_LENGTH}B — aborting stream`);
                const errPayload = JSON.stringify({
                  error: {
                    message: `Upstream SSE line exceeded ${MAX_LINE_LENGTH} bytes`,
                    type: 'upstream_protocol_error',
                  },
                });
                writeToClient(`data: ${errPayload}\n\n`);
                writeToClient('data: [DONE]\n\n');
                upstreamAbortReason = 'sse_overflow';
                upstreamAbort.abort();
                break;
              }
              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';
              for (const line of lines) {
                const translated = openaiTranslate!(line);
                if (translated) writeToClient(translated);
              }
            } else if (streamMapper) {
              const out = streamMapper.feed(value);
              if (out.length > 0) writeToClient(out);
            } else {
              writeToClient(value);
            }
            // Backpressure (#642-audit): if the last writes filled the client
            // buffer, pause reading upstream until it drains.
            if (needsDrain && !clientDisconnected) {
              needsDrain = false;
              await waitForDrain();
            }
          }
          // Flush remaining buffer
          if (isOpenAI && buffer.trim()) {
            const translated = openaiTranslate!(buffer);
            if (translated) writeToClient(translated);
          }
          if (streamMapper) {
            const tail = streamMapper.end();
            if (tail.length > 0) writeToClient(tail);
          }
        } catch (err) {
          if (verbose) console.error('[dario] Stream error:', sanitizeError(err));
          // Tear down the upstream body reader deterministically on an abnormal
          // mid-stream error (e.g. a bare upstream socket reset) so the undici
          // socket is released now, not at GC (#642-audit). No-op if aborted.
          if (!upstreamAbort.signal.aborted) upstreamAbort.abort();
        }
        if (!streamUsageFinal) streamOutputTokens = Math.max(streamOutputTokens, estimateTokens(streamAnswerChars));
        if (guard) await guard.finish(); else res.end();
        {
          const rl = poolAccount?.rateLimit ?? parseRateLimits(upstream.headers);
          analytics.record({
            timestamp: Date.now(),
            consumer,
            account: accountKeyNow(),
            model: requestModel,
            inputTokens: streamInputTokens, outputTokens: streamOutputTokens,
            cacheReadTokens: streamCacheReadTokens, cacheCreateTokens: streamCacheCreateTokens,
            cacheCreate1hTokens: streamCacheCreate1hTokens,
            thinkingTokens: streamThinkingTokens ?? Math.round(streamThinkingChars / 4),
            claim: claimNow(rl), util5h: rl.util5h, util7d: rl.util7d, overageUtil: rl.overageUtil,
            latencyMs: Date.now() - startTime, status: upstream.status, isStream: true, isOpenAI, timing: timingNow(),
            continuation: continuationOf(guard, requestDepth),
          });
        }
        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath,
          model: requestModel || undefined,
          status: upstream.status, latency_ms: Date.now() - startTime, ...timingLogFields(timingNow()),
          in_tokens: streamInputTokens, out_tokens: streamOutputTokens,
          cache_read: streamCacheReadTokens, cache_create: streamCacheCreateTokens,
          ...(streamCacheCreate1hTokens > 0 ? { cache_create_1h: streamCacheCreate1hTokens } : {}),
          claim: creditsRung ? CREDITS_CLAIM : poolAccount?.rateLimit.claim,
          bucket: creditsRung ? 'credits' : (poolAccount ? billingBucketFromClaim(poolAccount.rateLimit.claim) : undefined),
          account: creditsRung ? ACCOUNT_KEY_CREDITS : poolAccount?.alias,
          consumer,
          client: detectedClientForLog,
          preserve_tools: preserveToolsEffective,
          stream: true,
          ...thinkingDropLogFields(streamThinkingDrops),
          ...(guard?.outcome ? { continued: guard.outcome, continued_by: guard.continuedBy ?? undefined, continued_after: guard.partialChars } : {}),
          ...continuationLeg,
        });

        noteThinkingDrops(streamThinkingDrops);
        if (verbose) console.log(formatUsageLogLine(requestCount, {
          inputTokens: streamInputTokens, outputTokens: streamOutputTokens,
          cacheReadTokens: streamCacheReadTokens, cacheCreateTokens: streamCacheCreateTokens,
        }, consumer));
      } else {
        // Buffer and forward. A 400/402/403 body the rejection classifier
        // already read is in peekedBody and the stream is consumed; reading
        // it again would hand the client an empty body with the right
        // status. Only responses no branch above handled reach here: a
        // non-billing 403 with no seat to fail over from (the credits rung,
        // ANTHROPIC_UPSTREAM_API_KEY), a generic 400 or 402.
        let responseBody = peekedBody ?? await upstream.text();
        upstreamDoneAt = Date.now();

        // Reverse tool name mapping so client sees original names
        if (ccToolMap) responseBody = reverseMapResponse(responseBody, ccToolMap, reqCtx);

        if (isOpenAI && upstream.status >= 200 && upstream.status < 300) {
          try {
            const parsed = JSON.parse(responseBody) as Record<string, unknown>;
            res.end(JSON.stringify(anthropicToOpenai(parsed)));
          } catch {
            res.end(responseBody);
          }
        } else {
          res.end(responseBody);
        }

        let bufferedUsage: ReturnType<typeof Analytics.parseUsage> | null = null;
        let bufferedThinkingDrops: ThinkingDrops | null = null;
        try {
          const parsed = JSON.parse(responseBody) as Record<string, unknown>;
          bufferedThinkingDrops = thinkingDropsFrom(parsed);
          bufferedUsage = Analytics.parseUsage(parsed);
        } catch { /* malformed body — log without usage */ }

        if (bufferedUsage) {
          try {
            const rl = poolAccount?.rateLimit ?? parseRateLimits(upstream.headers);
            analytics.record({
              timestamp: Date.now(),
              consumer,
              account: accountKeyNow(),
              model: bufferedUsage.model || requestModel,
              inputTokens: bufferedUsage.inputTokens, outputTokens: bufferedUsage.outputTokens,
              cacheReadTokens: bufferedUsage.cacheReadTokens, cacheCreateTokens: bufferedUsage.cacheCreateTokens,
              cacheCreate1hTokens: bufferedUsage.cacheCreate1hTokens,
              thinkingTokens: bufferedUsage.thinkingTokens,
              claim: claimNow(rl), util5h: rl.util5h, util7d: rl.util7d, overageUtil: rl.overageUtil,
              latencyMs: Date.now() - startTime, status: upstream.status, isStream: false, isOpenAI, timing: timingNow(),
            });
          } catch { /* don't let analytics errors break responses */ }
        }

        writeLogLine(logFileStream, {
          ts: new Date().toISOString(), req: requestCount,
          method: req.method ?? '', path: urlPath,
          model: bufferedUsage?.model || requestModel || undefined,
          status: upstream.status, latency_ms: Date.now() - startTime, ...timingLogFields(timingNow()),
          in_tokens: bufferedUsage?.inputTokens, out_tokens: bufferedUsage?.outputTokens,
          cache_read: bufferedUsage?.cacheReadTokens, cache_create: bufferedUsage?.cacheCreateTokens,
          ...(bufferedUsage && bufferedUsage.cacheCreate1hTokens > 0 ? { cache_create_1h: bufferedUsage.cacheCreate1hTokens } : {}),
          claim: creditsRung ? CREDITS_CLAIM : poolAccount?.rateLimit.claim,
          bucket: creditsRung ? 'credits' : (poolAccount ? billingBucketFromClaim(poolAccount.rateLimit.claim) : undefined),
          account: creditsRung ? ACCOUNT_KEY_CREDITS : poolAccount?.alias,
          consumer,
          client: detectedClientForLog,
          preserve_tools: preserveToolsEffective,
          stream: false,
          ...thinkingDropLogFields(bufferedThinkingDrops),
        });

        noteThinkingDrops(bufferedThinkingDrops);
        if (verbose && bufferedUsage) console.log(formatUsageLogLine(requestCount, bufferedUsage, consumer));
        if (verbose) console.log(`[dario] #${requestCount} ${upstream.status}`);
      }
    } catch (err) {
      // Differentiate the three failure modes so each gets the right
      // response (and so we don't spam logs when clients simply drop).
      const errLogBase = {
        ts: new Date().toISOString(), req: requestCount,
        method: req.method ?? '', path: urlPath,
        model: requestModel || undefined,
        consumer,
        client: detectedClientForLog,
        preserve_tools: preserveToolsEffective,
      } as const;
      if (upstreamAbortReason === 'client_closed') {
        if (verbose) console.log(`[dario] #${requestCount} aborted (client disconnected)`);
        writeLogLine(logFileStream, { ...errLogBase, reject: 'client-closed' });
      } else if (upstreamAbortReason === 'timeout') {
        console.error(`[dario] #${requestCount} upstream timeout after ${upstreamTimeoutMs / 1000}s`);
        if (!res.headersSent) {
          res.writeHead(504, JSON_HEADERS);
          res.end(JSON.stringify({ error: 'Upstream timeout', message: `Anthropic did not respond within ${upstreamTimeoutMs / 1000}s` }));
        } else if (!res.writableEnded) {
          res.end();
        }
        writeLogLine(logFileStream, { ...errLogBase, status: 504, error: 'upstream-timeout' });
      } else {
        // Log full error server-side, return generic message to client
        console.error('[dario] Proxy error:', sanitizeError(err));
        if (!res.headersSent) {
          res.writeHead(502, JSON_HEADERS);
          res.end(JSON.stringify({ error: 'Proxy error', message: 'Failed to reach upstream API' }));
        } else if (!res.writableEnded) {
          res.end();
        }
        writeLogLine(logFileStream, { ...errLogBase, status: 502, error: sanitizeError(err) });
      }
    } finally {
      // Always clean up the upstream-abort plumbing if it was set up. The
      // setup happens after the body-read phase, so on fast-path errors
      // (413, body read timeout) these may still be null — guard accordingly.
      if (upstreamTimeout !== null) upstreamTimeout.clear();
      if (onClientClose !== null) res.off('close', onClientClose);
      releaseQueueSlot();
      codexClaim?.release();
      if (budgetInflightKey !== null) {
        const left = subtractReservation(keyInflight.get(budgetInflightKey) ?? budgetReserved, budgetReserved);
        if (left.count > 0) keyInflight.set(budgetInflightKey, left); else keyInflight.delete(budgetInflightKey);
      }
    }
  });

  server.on('close', () => { if (codexUsageTimer) clearInterval(codexUsageTimer); });
  server.on('error', async (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      // Before erroring, check whether dario itself is already running on this
      // port. If it is, the user just ran `dario login` or `dario proxy` twice
      // — treat it as a no-op rather than a crash.
      try {
        const res = await fetch(`${clientUrl(host, port)}/health`);
        const body = await res.json() as Record<string, unknown>;
        if (body && (body.status === 'ok' || body.status === 'degraded')) {
          // The /health endpoint's `oauth` field is a status enum
          // ('healthy' | 'expired' | 'broken' | 'none') — not a token
          // and not any kind of credential. CodeQL's clear-text-logging
          // heuristic flags any logged field whose key contains "oauth",
          // so we whitelist by allow-list rather than disable the rule.
          const allowedOauthStatuses = new Set(['healthy', 'expired', 'broken', 'none', 'degraded']);
          const rawOauth = typeof body.oauth === 'string' ? body.oauth : '';
          const oauthStatusLabel = allowedOauthStatuses.has(rawOauth) ? rawOauth : 'unknown';
          const requestsServed = typeof body.requests === 'number' ? body.requests : 0;
          console.log('');
          console.log(`  dario — already running on ${clientUrl(host, port)}`);
          console.log('');
          console.log(`  OAuth: ${oauthStatusLabel}  |  requests served: ${requestsServed}`);
          console.log('');
          console.log('  Usage:');
          for (const line of clientSettings(host, port, !!apiKey)) console.log(`    ${line}`);
          console.log('');
          process.exit(0);
        }
      } catch {
        // Not dario — fall through to the generic error.
      }
      console.error(`[dario] Port ${port} is already in use by another process.`);
      console.error(`[dario] Free it with: kill $(lsof -ti:${port}) or change the port with --port <n>`);
    } else {
      console.error(`[dario] Server error: ${err.message}`);
    }
    process.exit(1);
  });

  // One-line template summary so users can tell at a glance whether they
  // booted on a fresh live capture or a stale bundled fallback.
  console.log(`[dario] template: ${describeTemplate(CC_TEMPLATE)}`);
  // A bundled definition the API refuses (dario#1376: advisor captured with an
  // empty schema) is kept as a known name and never advertised; say so once.
  if (CC_TOOL_DEFINITIONS_UNADVERTISABLE.size > 0) {
    console.log(`[dario] template: ${CC_TOOL_DEFINITIONS_UNADVERTISABLE.size} tool definition${CC_TOOL_DEFINITIONS_UNADVERTISABLE.size === 1 ? '' : 's'} without input_schema.type — known, never advertised: ${[...CC_TOOL_DEFINITIONS_UNADVERTISABLE].join(', ')}`);
  }

  // Drift check: compare captured CC version to the installed binary. If
  // they differ, force the background refresh to bypass TTL so the next
  // startup picks up the new capture. Drifted caches still serve the
  // current request — the shape is usually compatible — but we flag it.
  const drift = detectDrift(CC_TEMPLATE);
  if (drift.drifted) {
    console.log(`[dario] ⚠  template drift: ${drift.message}`);
  }

  // Strict-template fail-closed mode. Template must be from a live capture
  // (not the bundled snapshot) and must not have drifted from the installed
  // CC. Operator opts in via --strict-template / DARIO_STRICT_TEMPLATE=1.
  // Same philosophy as --strict-tls: make the unsafe state require intent.
  // dario#77.
  if (opts.strictTemplate) {
    if (CC_TEMPLATE._source === 'bundled') {
      console.error(`[dario] Refusing to start proxy in --strict-template mode: template source is 'bundled' (no live capture available).`);
      console.error(`[dario] Fix: run \`claude --print hello\` once so dario can capture the live template, then retry. Or drop --strict-template if the bundled fingerprint is acceptable for this run.`);
      process.exit(1);
    }
    if (drift.drifted) {
      console.error(`[dario] Refusing to start proxy in --strict-template mode: template drift detected (${drift.message}).`);
      console.error(`[dario] Fix: rm ~/.dario/cc-template.live.json and retry (the next capture will be against your current CC), or drop --strict-template if the drift is acceptable.`);
      process.exit(1);
    }
  }

  // Compat check: is the installed CC inside the range this dario
  // release has been tested against? Only log when non-OK so the happy
  // path stays quiet. `unknown` (no CC on PATH) is also quiet — bundled
  // template will serve.
  const compat = checkCCCompat();
  if (compat.status === 'below-min' || compat.status === 'untested-above') {
    console.log(`[dario] ⚠  CC compat: ${compat.message}`);
  }

  // TLS-fingerprint banner (v3.23). Proxy mode terminates TLS from this
  // process, so the Bun-vs-Node runtime choice is actually on the wire.
  // Silence via DARIO_QUIET_TLS=1 for known-fine environments.
  if (runtimeFp.status !== 'bun-match' && process.env.DARIO_QUIET_TLS !== '1') {
    console.log(`[dario] ⚠  TLS fingerprint: ${runtimeFp.detail}`);
    if (runtimeFp.hint) console.log(`[dario]    → ${runtimeFp.hint}`);
    console.log('[dario]    (silence with DARIO_QUIET_TLS=1, or use --strict-tls to hard-fail)');
  }

  // Kick off a live fingerprint refresh in the background. Re-captures the
  // user's own CC binary request shape and updates ~/.dario/cc-template.live.json
  // for the next startup. No-op if CC isn't installed or the cache is fresh.
  // Never blocks proxy startup; never throws.
  //
  // Skipped entirely under --no-live-capture / DARIO_NO_LIVE_CAPTURE=1 —
  // the operator has opted into a bundled-only shape (air-gapped runs,
  // reproducible-build CI, deliberate pinning). dario#77.
  if (!opts.noLiveCapture) {
    void import('./live-fingerprint.js').then(({ refreshLiveFingerprintAsync }) =>
      refreshLiveFingerprintAsync({ silent: false, force: drift.drifted }).catch(() => { /* noop */ }),
    );
  } else {
    // Only the refresh is skipped: a live cache that loaded stays in use, and
    // the template line above names the source.
    console.log('[dario] --no-live-capture: background live fingerprint refresh skipped.');
  }

  // Key sockets: each connection is handed to the same HTTP server, tagged with
  // its key, so routing, limits, timeouts and the shutdown drain are the TCP
  // listener's own. A stale socket file from a crashed run is replaced; a
  // live one, or any other file at the path, is left alone and the start fails.
  const keySocketServers: NetServer[] = [];
  for (const ks of opts.keySockets ?? []) {
    if (process.platform === 'win32') throw new Error('--key-socket needs a POSIX host (a unix socket)');
    if (!keyStore) throw new Error(`--key-socket ${ks.path}: named keys are off (--no-keys / DARIO_KEYS=0), so no key can be bound`);
    const store = keyStore;
    const ns = createNetServer((sock) => { keySocketOf.set(sock, ks.key); server.emit('connection', sock); });
    // Probe, removal and bind under one lock, so a concurrent start cannot
    // remove the socket this one just bound.
    let release: (() => void) | null = null;
    try {
      release = acquireSocketLock(ks.path);
      await clearStaleSocket(ks.path);
      await new Promise<void>((resolve, reject) => {
        ns.once('error', reject);
        // Born 0660 (umask around the synchronous bind), not chmod'd after: no
        // moment where the socket is wider than it ends up.
        const umask = process.umask(0o117);
        try { ns.listen(ks.path, () => { ns.off('error', reject); resolve(); }); } finally { process.umask(umask); }
      });
    } catch (err) {
      ns.close();
      throw new Error(`--key-socket ${ks.path}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      release?.();
    }
    ns.on('error', (err: NodeJS.ErrnoException) => {
      console.error(`[dario] key socket ${ks.path}: ${err.code ?? err.message}`);
    });
    // Owner and group read/write, nobody else: with the directory's own mode, the filesystem is the credential.
    // Kept for a platform that ignores umask on bind.
    try { chmodSync(ks.path, 0o660); } catch (err) { console.error(`[dario] key socket ${ks.path}: chmod failed (${err instanceof Error ? err.message : err})`); }
    console.log(`[dario] key socket: ${ks.path} → named key "${ks.key}"${store.byName(ks.key) ? '' : ' (no usable key of that name yet; its requests are refused until one exists)'}`);
    keySocketServers.push(ns);
  }

  const answering = await answersWithoutClaude();
  server.listen(port, host, () => {
    const modeLine = passthrough
      ? 'Mode: passthrough (OAuth swap only, no injection)'
      : `OAuth: ${status.status} (expires in ${status.expiresIn})`;
    const fastNote = fastModelOverride ? `, ${fastModelOverride} (Haiku-tier sub-agents)` : '';
    const modelLine = modelOverride
      ? `Model: ${modelOverride} (all requests)${fastNote}`
      : `Model: passthrough (client decides)${fastNote}`;
    // Pool line surfaces the account state on every startup. The pool is the
    // one credential model now (v5.0): a plain `dario login` shows as a pool of
    // one. An empty pool is only reachable in admin-bootstrap / api-key mode.
    const poolLine = pool.size === 0
      ? adminEnabled || upstreamApiKey ? 'Pool: empty (admin bootstrap / api-key mode) — no accounts loaded'
        : opts.noClaudeAuth ? null : 'Claude: no login, so Claude models are refused; `dario login` adds your plan'
      : pool.size === 1
        ? 'Pool: 1 account (a pool of one) — add more with `dario accounts add <alias>` to load-balance'
        : `Pool: ${pool.size} accounts — headroom-routed, sticky for multi-turn`;
    // Display URL uses `localhost` for loopback binds and the literal host
    // for exposed binds, so the printed URL is the one a client would
    // actually use to reach the proxy.
    console.log('');
    console.log(`  dario — ${clientUrl(host, port)}`);
    console.log('');
    console.log(`  ${answersLine([...(upstreamApiKey ? ['the Claude API'] : pool.size === 0 ? [] : [pool.size === 1 ? 'your Claude plan' : `your ${pool.size} Claude seats`]), ...answering])}`);
    const prefix = reachable.map((b) => prefixOf(b, backends)).find((p) => p !== null);
    if (prefix) console.log(`  A backend's model goes by its name: ${prefix}:<model>`);
    console.log('');
    console.log('  Usage:');
    for (const line of clientSettings(host, port, !!apiKey)) console.log(`    ${line}`);
    console.log('');
    if (pool.size > 0 || adminEnabled || upstreamApiKey) console.log(`  ${modeLine}`);
    console.log(`  ${modelLine}`);
    if (opts.noClaudeAuth) console.log('  Claude auth: disabled (--no-claude-auth) — Claude token untouched');
    if (poolLine !== null) console.log(`  ${poolLine}`);
    if (!isLoopbackHost(host)) {
      console.log('');
      console.log(`  ⚠  Bound to ${host} — reachable from other machines on the network.`);
      if (!apiKey) {
        console.log('     No auth configured. Any host that can reach this port can proxy');
        console.log('     requests through your OAuth subscription. Set DARIO_API_KEY');
        console.log('     before exposing dario beyond loopback.');
      } else {
        console.log('     Auth required — accepted credentials: x-api-key / Authorization (DARIO_API_KEY).');
      }
    }
    console.log('');
  });

  // Session presence heartbeat — keeps the OAuth session marked active
  // (matches the ~5s cadence of a real Claude Code session). DARIO_PRESENCE=0
  // turns it off: the test suite does, since the pulse goes through a test's
  // stand-in for the API and a test that runs past 5 s counts it as a request.
  const presenceOff = process.env.DARIO_PRESENCE === '0';
  const clientId = randomUUID();
  const connectedAt = new Date().toISOString();
  let lastPresencePulse = 0;

  const presenceInterval = setInterval(async () => {
    if (presenceOff) return;
    const now = Date.now();
    if (now - lastPresencePulse < 5000) return;
    lastPresencePulse = now;
    try {
      // The pool refresh loop (above) is the SOLE refresher of every account's
      // token lineage. Pulse with a token the pool already keeps fresh; never
      // refresh from this side — doing so would race the pool refreshing the
      // same lineage and trip Anthropic's refresh-token reuse-detection (the
      // 2026-06-23 fleet outage, dario#641-audit). Empty in api-key mode (no
      // pool account); presence is an OAuth-session concept and is skipped there.
      const token = pool.all()[0]?.accessToken ?? '';
      if (!token) return;
      const presenceUrl = `${ANTHROPIC_API}/v1/code/sessions/${SESSION_ID}/client/presence`;
      await upstreamFetch(presenceUrl, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
          'anthropic-client-platform': 'cli',
        },
        body: JSON.stringify({ client_id: clientId, connected_at: connectedAt }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    } catch { /* presence is best-effort */ }
  }, 5000);

  // Token refresh is owned entirely by the pool's 15-min refresh loop (above),
  // the sole refresher of every account's token lineage. The pre-v5 single-
  // account periodic refresh that lived here is gone with the single-account
  // path — refreshing credentials.json alongside the pool would double-refresh
  // a shared lineage and trip reuse-detection (see the presence-loop note).

  // Flush the freshest in-memory pool tokens to disk on shutdown (dario#790,
  // belt-and-braces alongside persist-on-refresh). If a background refresh
  // rotated a token seconds before SIGTERM, this guarantees the rotated token
  // is on disk before the process exits — so the container recreate that
  // usually follows a SIGTERM (autodeploy) loads a live credential family
  // instead of a rotated-away one. Only writes when the in-memory token is
  // newer than what's on disk (freshest-wins), preserving the on-disk scopes /
  // identity; a stale in-memory copy never clobbers a fresher disk write.
  let flushingTokens = false;
  const flushPoolTokens = async (): Promise<void> => {
    if (flushingTokens || opts.noClaudeAuth) return;
    flushingTokens = true;
    await Promise.all(pool.all().map(async (acc) => {
      try {
        // Skipped when there is nothing on disk to merge scopes/identity from, the
        // disk is already at least as fresh, or it holds a later grant (a sign-in
        // again): see flushSeatTokens, which also holds the file's lock.
        await flushSeatTokens(acc);
      } catch { /* best-effort flush — never block shutdown on it */ }
    }));
  };

  // Graceful shutdown. Runs once: a Ctrl+C in a terminal reaches the Bun child
  // directly and again through the relaunch wrapper's forwarding.
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[dario] Shutting down...');
    clearInterval(presenceInterval);
    clearInterval(refreshInterval);
    poolSync?.stop();
    accountSync?.stop();
    codexAccountSync?.stop();
    // Stop accepting connections now; responses already streaming keep going.
    // Tokens and what the ledger already holds are written while the drain
    // waits. The ledger, the key store and the request log close only after
    // the drain: a request that finishes inside the grace still records its
    // spend, its key's daily total and its log line (dario#1370). The
    // force-exit guard sits past the grace so a stream that never ends cannot
    // wedge shutdown, and a hung fsync cannot either.
    server.close();
    for (const ns of keySocketServers) ns.close();
    const { graceMs, forceExitMs } = shutdownTimers(opts.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS);
    void drainThenClose(
      () => waitForIdle(() => queue.snapshot().active, { graceMs }),
      {
        before: [flushPoolTokens, () => ledger?.flush()],
        after: [() => ledger?.close(), () => keyStore?.close(), () => { if (logFileStream) logFileStream.end(); }],
      },
    ).finally(() => process.exit(0));
    setTimeout(() => process.exit(0), forceExitMs).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
