#!/usr/bin/env node
/**
 * dario — Use your Claude subscription as an API.
 *
 * Usage:
 *   dario login     — Authenticate with your Claude account
 *   dario status    — Check token health
 *   dario proxy     — Start the API proxy (default: port 3456)
 *   dario refresh   — Force token refresh
 *   dario logout    — Remove saved credentials
 */

// ── Bun auto-relaunch ──
// Bun's TLS fingerprint matches Claude Code's runtime (both use Bun/BoringSSL).
// If Bun is installed and we're running on Node, relaunch under Bun for
// network-level fingerprint fidelity. Moved below into the main-entry guard
// at the bottom of the file so importing this module (e.g. from tests that
// just want `parsePositiveIntEnv`) doesn't trigger a Bun relaunch or any
// other startup side effect.

import { unlink, writeFile } from 'node:fs/promises';
import { formatLedgerSummary, formatLedgerConsumers, formatUsd, renderLedgerCard, readLedgerFile, resolveLedgerPath, summarizeLedger, type LedgerSummary } from './ledger.js';
import { renderSpendDonuts } from './donuts.js';
import { KeyStore, createKey, revokeKey, rotateKey, deleteKey, parseExpiry, publicKey, resolveKeysPath, KEY_NAME_RE, parseKeySocketSpec, setKeyBudget, setKeyEffort, setKeyModels, setKeyTranscript, setKeyClaudeCodeOnly, isKeyEffort, KEY_EFFORT_VALUES, parseUsdBudget, parseTokenBudget, formatBudget, type KeyPublic, type KeyBudget, type KeySocket } from './keys.js';

/**
 * `--budget=$5/day` / `--budget-tokens=2M/day` → a KeyBudget, or undefined when
 * neither flag is present. A flag that does not parse exits 1 with the accepted
 * forms, like --expires does.
 */
function readBudgetFlags(args: string[]): KeyBudget | undefined {
  const usdArg = args.find((a) => a.startsWith('--budget='));
  const tokArg = args.find((a) => a.startsWith('--budget-tokens='));
  if (!usdArg && !tokArg) return undefined;
  const budget: KeyBudget = {};
  if (usdArg) {
    const v = usdArg.slice('--budget='.length);
    const n = parseUsdBudget(v);
    if (n === null) { console.error(`[dario] --budget: "${v}" is not a dollar amount per day ($5, 5.00, $5/day).`); process.exit(1); }
    budget.usdPerDay = n;
  }
  if (tokArg) {
    const v = tokArg.slice('--budget-tokens='.length);
    const n = parseTokenBudget(v);
    if (n === null) { console.error(`[dario] --budget-tokens: "${v}" is not a token count per day (250k, 2M, 2000000).`); process.exit(1); }
    budget.tokensPerDay = n;
  }
  return budget;
}
import { loadAllAccounts as loadAllAccountsForIdentity, regenerateClientIdentity } from './accounts.js';
import { maskEmail, parsePoolHeadroomFloor, parsePoolHeadroomFloorMode, headroomFloorProblem, headroomFloorFlagProblem, resolvePoolHeadroomFloor, resolvePoolHeadroomOverrides, configuredPoolRouting, describePoolStrategy } from './pool.js';
import { realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { startAutoOAuthFlow, startManualOAuthFlow, detectHeadlessEnvironment, getStatus, refreshTokens, loadCredentials, readLineFromStdin, parseManualPaste } from './oauth.js';
import { startProxy, sanitizeError, parseModelAliasSpecs } from './proxy.js';
import { VALID_EFFORT_VALUES, type EffortValue } from './cc-template.js';
import { grantAge, describeGrantAge } from './refresh-grant.js';
import { listAccountAliases, loadAllAccounts, refreshLogin, addAccountViaOAuth, addAccountViaManualOAuth, addAccountFromKeychain, KeychainImportError, AccountReauthMismatchError, AccountReauthUnconfirmedError, removeAccount, loadAccount, ensureLoginCredentialsInPool, resyncLoginFromCredentialsIfStale, MIGRATED_LOGIN_ALIAS, isLoginSeatAlias } from './accounts.js';
import { removeAccountEverywhere, type SharedRemovalResult } from './account-sync.js';
import { removeCodexAccountEverywhere } from './codex-account-sync.js';
import { listCodexAccountAliases, pausedCodexSeats, setCodexSeatPaused, loadAllCodexAccounts, loadCodexAccount, startAddCodexAccount, completeAddCodexAccount, CodexReauthAccountMismatchError, CodexReauthUnconfirmedError, compareCodexIdentity, removeCodexAccount, parseCodexManualPaste } from './codex-accounts.js';
import { describeCodexWindow, type CodexUsageView } from './codex-usage.js';
import { listGrokAccountAliases, loadGrokAccount, addGrokAccount, removeGrokAccount, isValidGrokAlias } from './grok-accounts.js';
import { requestGrokDeviceCode, pollGrokDeviceToken } from './grok-oauth.js';
import { listAntigravityAccountAliases, loadAntigravityAccount, addAntigravityAccount, removeAntigravityAccount, isValidAntigravityAlias } from './antigravity-accounts.js';
import { startAntigravitySignIn, exchangeAntigravityCode, ANTIGRAVITY_CLIENT_ID } from './antigravity-oauth.js';
import { loadAntigravityProject } from './antigravity-backend.js';
import { ANY_MODEL, formatBackendPrice, isOpenAIHost, parseBackendPrice, reportsCost } from './backend-meter.js';
import { listBackends, listCompatBackends, backendForPrefix, saveBackend, setBackendPrice, removeBackend, defaultBackendBaseUrl, type BackendCredentials } from './openai-backend.js';
import { presetExamples, presetExample, ownBaseUrl, RESERVED_PREFIXES, UNLISTED_BASE_URL } from './backend-presets.js';
import { parseOutboundProxy, installOutboundProxyWrapper, type OutboundProxyConfig } from './outbound-proxy.js';
import { resolveMaxBodyMb } from './body-limit.js';
import { usageStatusline } from './usage-report.js';

// `args` / `command` at module scope — command handlers below close over
// `args` to read their own flags. Reading argv is harmless on import; only
// the handler dispatch at the bottom is gated behind the main-entry check.
const args = process.argv.slice(2);

/**
 * Default command when invoked with no args.
 *
 * v3.x: `dario` started the proxy (default = 'proxy').
 * v4.0: `dario` opens the interactive TUI (default = 'tui').
 *
 * Migration: scripts that ran bare `dario` to launch the proxy need
 * to switch to `dario proxy`. The TUI itself surfaces a "proxy
 * unreachable" hint with the exact command if it doesn't see one
 * running, so users discovering the change get pointed to the fix.
 *
 * `--no-tui` opt-out runs help instead (escape hatch for users who
 * want the v3-style behavior without explicitly typing `proxy`, e.g.
 * inside CI scripts that grep `dario` output).
 */
const DEFAULT_COMMAND = args.includes('--no-tui') ? 'help' : 'tui';
// --no-tui is a meta-flag (controls DEFAULT_COMMAND above) not a command
// itself, so when it appears as args[0] we still resolve to the default.
// All other args pass through unchanged — `dario proxy`, `dario --help`,
// `dario --version` etc. still dispatch as expected.
const positionalArgs = args.filter((a) => a !== '--no-tui');
const command = positionalArgs[0] ?? DEFAULT_COMMAND;

// v5.0 pool-as-primitive: materialize the just-authenticated `dario login`
// credentials as a pool of one (accounts/login.json under the reserved `login`
// alias) so every surface — proxy, doctor, config-report, /accounts — reads a
// single credential model. Idempotent and copy-only: a no-op when an accounts/
// pool already exists or no credentials are reachable, and it never refreshes
// the token lineage (see ensureLoginCredentialsInPool). Best-effort — a failure
// here shouldn't fail an otherwise-successful login; the proxy back-fills again
// at startup.
// `signedIn`: this `dario login` just completed a sign-in, so its credentials
// are the account the operator chose for the login seat. Found or refreshed
// credentials can be another account's, and re-sync only a file listed as `login`.
async function materializeLoginPool(signedIn = false): Promise<void> {
  try {
    const alias = await ensureLoginCredentialsInPool();
    if (alias) {
      console.log('  Pool: materialized as a pool of one (alias `login`).');
      return;
    }
    // Back-fill no-op'd — accounts/ already has an entry. A fresh
    // `login --force-reauth` just wrote NEW credentials.json, but the existing
    // `login` pool snapshot still holds the OLD (now rotated-away) tokens, so
    // the pool would keep routing on a dead credential family until manual
    // intervention (dario#790, issue comment: the 2026-07-17 recovery had to
    // move accounts/login.json aside for dario to rebuild it). Re-sync the
    // snapshot from the fresh credentials.json so login updates the pool store
    // for the matching account.
    const resync = await resyncLoginFromCredentialsIfStale({ afterLogin: signedIn });
    if (resync === 'resynced') {
      console.log('  Pool: re-synced the `login` account with the fresh credentials.');
    }
  } catch { /* non-fatal; proxy startup back-fills / re-syncs again */ }
}

async function login() {
  console.log('');
  console.log('  dario — Claude Login');
  console.log('  ───────────────────');
  console.log('');

  const manualFlag = args.includes('--manual') || args.includes('--headless');
  // --force-reauth skips the existing-credentials short-circuit entirely.
  // Use when the refresh token is dead and you need a clean OAuth re-auth
  // without manually deleting credentials.json first.
  const forceReauth = args.includes('--force-reauth') || args.includes('--force');
  // --no-proxy keeps `dario login` to its name — it just does auth, doesn't
  // try to start the proxy as a side effect. Useful in containerised deploys
  // where the proxy is the container's CMD and is already running. Implicitly
  // set by --manual since manual flow is for headless / scripted contexts
  // where proxy lifecycle is managed externally.
  const noProxy = args.includes('--no-proxy') || manualFlag;

  // Check for existing credentials (Claude Code or dario's own)
  const creds = forceReauth ? null : await loadCredentials();
  if (creds?.claudeAiOauth?.accessToken && creds.claudeAiOauth.expiresAt > Date.now()) {
    if (noProxy) {
      console.log('  Found valid credentials. (--no-proxy / --manual: not starting proxy.)');
      await materializeLoginPool();
      console.log('');
      return;
    }
    console.log('  Found credentials. Starting proxy...');
    console.log('');
    await proxy();
    return;
  }

  // Credentials exist but are expired — try refresh before falling through
  // to a fresh OAuth flow. Without this, dario silently burned every
  // fresh-login attempt (surfaced by dario #42 when Anthropic's authorize
  // endpoint started rejecting the 6-scope list and `dario login` kept
  // reporting "No credentials found" even though refresh would have worked).
  if (creds?.claudeAiOauth?.refreshToken) {
    console.log('  Existing credentials expired — attempting token refresh...');
    try {
      const tokens = await refreshTokens();
      const expiresIn = Math.round((tokens.expiresAt - Date.now()) / 60000);
      console.log(`  Refresh successful! Token expires in ${expiresIn} minutes.`);
      await materializeLoginPool();
      console.log('');
      console.log('  Run `dario proxy` to start the API proxy.');
      console.log('');
      return;
    } catch (err) {
      console.log(`  Refresh failed (${sanitizeError(err)}). Starting fresh OAuth flow...`);
      console.log('');
    }
  } else if (forceReauth) {
    console.log('  --force-reauth: skipping credential detection, starting fresh OAuth flow...');
    console.log('');
  } else {
    console.log('  No Claude Code credentials found. Starting OAuth flow...');
    console.log('');
  }

  // If the user didn't explicitly pick `--manual`, surface a hint when
  // heuristics suggest the local-callback flow won't work (SSH session,
  // container). We don't auto-flip — false positives would be more
  // annoying than false negatives — but the hint keeps users from
  // waiting for a browser redirect that can't land.
  if (!manualFlag) {
    const reason = detectHeadlessEnvironment();
    if (reason) {
      console.log(`  Note: ${reason}. If the browser redirect doesn't land,`);
      console.log('  re-run with: dario login --manual');
      console.log('');
    }
  }

  try {
    const tokens = manualFlag ? await startManualOAuthFlow() : await startAutoOAuthFlow();
    const expiresIn = Math.round((tokens.expiresAt - Date.now()) / 60000);

    console.log('  Login successful!');
    console.log(`  Token expires in ${expiresIn} minutes (auto-refreshes).`);
    await materializeLoginPool(true);
    console.log('');
    if (noProxy) {
      console.log('  (--no-proxy / --manual: credentials saved, proxy not started.)');
    } else {
      console.log('  Run `dario proxy` to start the API proxy.');
    }
    console.log('');
  } catch (err) {
    const msg = sanitizeError(err);
    console.error('');
    console.error(`  Login failed: ${msg}`);
    if (!manualFlag && /callback server|EADDRINUSE|bind|timed out/i.test(msg)) {
      console.error('  Hint: try `dario login --manual` for headless / container setups.');
    } else {
      console.error('  Try again with `dario login`.');
    }
    process.exit(1);
  }
}

async function status() {
  const s = await getStatus();

  console.log('');
  console.log('  dario — Status');
  console.log('  ─────────────');
  console.log('');

  if (!s.authenticated) {
    if (s.status === 'expired' && s.canRefresh) {
      console.log('  Status: Expired (will auto-refresh when proxy starts)');
      console.log('  Run `dario refresh` to refresh now, or `dario proxy` to start.');
    } else if (s.status === 'none') {
      console.log('  Status: Not authenticated');
      console.log('  Run `dario login` to authenticate.');
    } else {
      console.log(`  Status: ${s.status}`);
      console.log('  Run `dario login` to re-authenticate.');
    }
  } else {
    console.log(`  Status: ${s.status}`);
    console.log(`  Expires in: ${s.expiresIn}`);
  }
  console.log('');
}

async function refresh() {
  console.log('[dario] Refreshing token...');
  try {
    const tokens = await refreshLogin();
    const expiresIn = Math.round((tokens.expiresAt - Date.now()) / 60000);
    console.log(`[dario] Token refreshed. Expires in ${expiresIn} minutes.`);
  } catch (err) {
    console.error(`[dario] Refresh failed: ${sanitizeError(err)}`);
    process.exit(1);
  }
}

async function resume() {
  // v4.1, dario#288 — clear the overage-guard halt state on a running
  // dario proxy via POST /admin/resume. The proxy returns 200 with
  // {ok, wasHalted, resumedAt}; we surface that to the operator.
  //
  // Port resolution mirrors `dario doctor` — --port flag > DARIO_PORT
  // env > config file > 3456 default. Auth: DARIO_API_KEY when set
  // (matches the same auth chain dario applies to every endpoint).
  const { loadConfig } = await import('./config-file.js');
  const fileResult = loadConfig();
  const portArg = args.find(a => a.startsWith('--port='));
  const portFromCli = portArg ? parseInt(portArg.split('=')[1]!, 10) : undefined;
  const portFromEnv = process.env['DARIO_PORT'] ? parseInt(process.env['DARIO_PORT']!, 10) : undefined;
  const port = portFromCli ?? portFromEnv ?? fileResult.config.port ?? 3456;
  const url = `http://127.0.0.1:${port}/admin/resume`;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = process.env['DARIO_API_KEY'];
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  let resp: Response;
  try {
    resp = await fetch(url, { method: 'POST', headers, body: '{}' });
  } catch (err) {
    const msg = (err as Error).message;
    // The proxy-not-running case is the common failure path; surface a
    // friendly hint instead of a raw fetch error. Match across runtimes:
    //   - Node: 'ECONNREFUSED', 'fetch failed', 'ENOTFOUND', 'ETIMEDOUT'
    //   - Bun:  'Unable to connect' (different fetch error wording)
    //   - Both: 'connect EHOSTUNREACH', 'getaddrinfo' (DNS path)
    if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|fetch failed|unable to connect|getaddrinfo/i.test(msg)) {
      console.error(`[dario] No proxy running on localhost:${port}. Start one with \`dario proxy\` (overage-guard state is per-process; there's nothing to resume on a stopped proxy).`);
      process.exit(1);
    }
    console.error(`[dario] Resume request failed: ${msg}`);
    process.exit(1);
  }

  if (!resp.ok) {
    console.error(`[dario] Resume request returned HTTP ${resp.status}. Body: ${(await resp.text()).slice(0, 500)}`);
    process.exit(1);
  }

  const result = await resp.json() as { ok: boolean; wasHalted: boolean; resumedAt: string };
  if (result.wasHalted) {
    console.log(`[dario] Resumed at ${result.resumedAt}. Proxy returning to normal request handling.`);
  } else {
    console.log(`[dario] Proxy was not halted — no-op. (Overage-guard state was already clear.)`);
  }
}

async function logout() {
  const path = join(homedir(), '.dario', 'credentials.json');
  try {
    await unlink(path);
    console.log('[dario] Credentials removed.');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') {
      console.log('[dario] No credentials found.');
    } else {
      // Permission denied, EISDIR, EBUSY, etc — surface the real error so the
      // operator can fix it. Previous catch-all silently lied with "No
      // credentials found" even when the file was clearly there but unreadable
      // (e.g. ownership got mangled by a `docker run --user 0` recovery op).
      console.error(`[dario] Could not remove ${path}: ${(err as Error).message}`);
      process.exit(1);
    }
  }
}

/**
 * Bare words after `proxy` (dario#1353). `dario proxy` takes flags only, but it
 * read them by prefix and ignored everything else, so `dario proxy status`,
 * typed by someone expecting a report, started a full proxy and ran the OAuth
 * refresh timer against the shared credential for five days. Anything that is
 * not a flag is an error now; the one obvious guess is an alias for the report.
 */
export function strayProxyArgs(argv: readonly string[]): string[] {
  // The command token is the first `proxy`, wherever it sits: `--no-tui` is a
  // global flag that may precede it (review on dario#1353). A second bare
  // `proxy` is a stray word like any other.
  const command = argv.indexOf('proxy');
  return argv.filter((a, i) => i !== command && !a.startsWith('-'));
}

async function proxy() {
  const stray = strayProxyArgs(args);
  if (stray.length === 1 && stray[0] === 'status') return status();
  if (stray.length > 0) {
    console.error(`[dario] Unknown proxy argument "${stray[0]}". \`dario proxy\` takes flags only (--port=, --host=, ...); nothing was started. For a report run \`dario status\`.`);
    process.exit(1);
  }

  // v4: load ~/.dario/config.json once at startup so file-stored values
  // serve as defaults below where no CLI flag / env var supplies one.
  // Precedence per M1: defaults < file < env < CLI. Missing-file is
  // treated as "no file values" — the existing CLI/env paths see no
  // change. Invalid file is logged but doesn't abort; we still start
  // with whatever the env+flags provide.
  const { loadConfig } = await import('./config-file.js');
  const fileResult = loadConfig();
  const fileCfg = fileResult.config;
  if (fileResult.source === 'invalid') {
    console.warn(`[dario] config file present but invalid (${fileResult.error}) — using defaults + env + flags only.`);
  }

  const portArg = args.find(a => a.startsWith('--port='));
  // Precedence: --port flag > DARIO_PORT env > config file > built-in default 3456
  const portFromCli = portArg ? parseInt(portArg.split('=')[1]!, 10) : undefined;
  const portFromEnv = process.env['DARIO_PORT'] ? parseInt(process.env['DARIO_PORT']!, 10) : undefined;
  const port = portFromCli ?? portFromEnv ?? fileCfg.port ?? 3456;
  if (isNaN(port) || port < 1 || port > 65535) {
    console.error('[dario] Invalid port. Must be 1-65535.');
    process.exit(1);
  }
  // Bind address — --host > DARIO_HOST > config file > startProxy's
  // built-in 127.0.0.1 default. The regex sanity-check rejects
  // obviously bad shapes; real address validation happens at bind time.
  const hostArg = args.find(a => a.startsWith('--host='));
  const host = hostArg ? hostArg.split('=')[1]
    : (process.env['DARIO_HOST'] || fileCfg.host || undefined);
  if (host !== undefined && !/^[a-zA-Z0-9._:-]+$/.test(host)) {
    console.error('[dario] Invalid --host. Must be an IP address or hostname.');
    process.exit(1);
  }
  // --verbose=2 / -vv / DARIO_LOG_BODIES=1 → emit redacted request bodies
  // on every POST. -v alone is unchanged (one-line per-request summary).
  // dario#40 (ringge asked for a body-dump mode when debugging client
  // compatibility without having to attach a MITM).
  const verboseBodies =
    args.includes('-vv')
    || args.includes('--verbose=2')
    || process.env.DARIO_LOG_BODIES === '1';
  const verbose = verboseBodies || args.includes('--verbose') || args.includes('-v');
  // --cache-trace / DARIO_CACHE_TRACE=1: one line per Codex request on what it
  // shared with the previous request on its cache key (src/cache-trace.ts).
  const cacheTrace = args.includes('--cache-trace') || process.env.DARIO_CACHE_TRACE === '1';
  const passthrough = args.includes('--passthrough') || args.includes('--thin');
  const preserveTools = args.includes('--preserve-tools') || args.includes('--keep-tools');
  const hybridTools = args.includes('--hybrid-tools') || args.includes('--context-inject');
  const mergeTools = args.includes('--merge-tools') || args.includes('--append-tools');
  // The three modes shape the outbound `tools` array differently;
  // combining any two would mean two different bodies. Caught here so
  // the operator gets a clear error instead of one flag silently
  // winning. startProxy enforces the same mutex defensively.
  const toolModeCount = [preserveTools, hybridTools, mergeTools].filter(Boolean).length;
  if (toolModeCount > 1) {
    const picked = [
      preserveTools && '--preserve-tools',
      hybridTools && '--hybrid-tools',
      mergeTools && '--merge-tools',
    ].filter(Boolean).join(', ');
    console.error(`[dario] tool-routing flags are mutually exclusive. Pick one (got: ${picked}).`);
    process.exit(1);
  }
  // Opt-out for v3.19.3's text-tool-client auto-detection. Operators who
  // want the full CC fingerprint restored (tools array included) even
  // when Cline/Kilo/Roo is detected can pass --no-auto-detect; they keep
  // explicit control with --preserve-tools per session. dario#40 (ringge).
  const noAutoDetect = args.includes('--no-auto-detect') || args.includes('--no-auto-preserve');
  // --strict-tls refuses to start proxy mode when the process's TLS stack
  // doesn't match Claude Code's (i.e. we're on Node without Bun). Opt-in
  // hard guardrail for operators who want certainty that the JA3 the
  // proxy presents to Anthropic is Bun's BoringSSL ClientHello, not
  // Node's OpenSSL one. v3.23 (direction #3).
  const strictTls = args.includes('--strict-tls');
  // --no-claude-auth: don't load/refresh the Claude OAuth pool (OpenAI-only
  // proxies). Stops dario rotating a shared refresh token out from under an
  // interactive Claude Code on the same machine.
  const noClaudeAuth = args.includes('--no-claude-auth');
  // Read-only token for /analytics*, /metrics and the /analytics/ui page:
  // a scraper or a browser gets the numbers, never a request slot.
  const analyticsTokenArg = args.find(a => a.startsWith('--analytics-token='));
  const analyticsToken = analyticsTokenArg ? analyticsTokenArg.slice('--analytics-token='.length) : undefined;
  const transcriptTokenArg = args.find(a => a.startsWith('--transcript-token='));
  const transcriptToken = transcriptTokenArg ? transcriptTokenArg.slice('--transcript-token='.length) : undefined;
  const modelArg = args.find(a => a.startsWith('--model='));
  const model = modelArg ? modelArg.split('=')[1] : undefined;
  // --fast-model=MODEL: route Haiku-tier (CC sub-agent) requests to this
  // model instead of the forced --model, so sub-agents stay cheap.
  const fastModelArg = args.find(a => a.startsWith('--fast-model='));
  const fastModel = fastModelArg ? fastModelArg.split('=')[1] : undefined;

  // --pace-min=MS / --pace-jitter=MS (v3.24, direction #6 — behavioral
  // smoothing). Inter-request gap floor + optional uniform-random jitter.
  // v4: ~/.dario/config.json's `pacing.{minMs,jitterMs}` is the fallback
  // when no CLI flag is set, so the TUI's Config tab can persist edits.
  // The pure calc lives in src/pacing.ts; flags+config just feed it.
  const pacingMinMs = parsePositiveIntFlag('--pace-min=') ?? fileCfg.pacing?.minMs;
  const pacingJitterMs = parsePositiveIntFlag('--pace-jitter=') ?? fileCfg.pacing?.jitterMs;

  // --stealth and the think-time / session-start delays are retired: they
  // held requests back only to imitate a person's timing. A setup that
  // still names one starts as before and is told once (src/pacing.ts).
  {
    const { retiredPacingSettings } = await import('./pacing.js');
    const retired = retiredPacingSettings(args, process.env, fileResult.raw);
    if (retired.length > 0) {
      console.warn(`[dario] ${retired.join(', ')}: no longer used and ignored. dario no longer delays requests to imitate a person's timing; --pace-min still sets the gap between requests.`);
    }
  }

  // --drain-on-close (v3.25, direction #5). When set, a client
  // disconnect no longer aborts the upstream SSE — dario keeps
  // draining the stream to EOF so Anthropic sees the CC-shaped
  // read-to-completion pattern. Costs tokens (the response is fully
  // generated even if nobody reads it), so it's opt-in.
  const drainOnClose = args.includes('--drain-on-close') || fileCfg.drainOnClose || undefined;

  // --session-* knobs (v3.28, direction #1). Control the session-id lifecycle:
  // idle threshold, jitter on that threshold, hard max-age, and whether to give
  // each upstream client its own session. v5.0: this policy now applies
  // per-account (a pool of one behaves exactly as the pre-v5 single account).
  // All defaults preserve v3.27 behaviour exactly. Logic lives in
  // src/session-rotation.ts; these flags just feed resolveSessionRotationConfig.
  const sessionIdleRotateMs = parsePositiveIntFlag('--session-idle-rotate=');
  const sessionRotateJitterMs = parsePositiveIntFlag('--session-rotate-jitter=');
  const sessionMaxAgeMs = parsePositiveIntFlag('--session-max-age=');
  const sessionPerClient = args.includes('--session-per-client') || undefined;

  // --preserve-orchestration-tags (bare OR =tag1,tag2,...) — opt-out for
  // workflows that legitimately need <system-reminder>, <thinking>, etc.
  // preserved on the wire. Default behaviour unchanged (strip all).
  // dario#78 (Gemini review push-back). Env mirror:
  //   DARIO_PRESERVE_ORCHESTRATION_TAGS=*           (preserve all)
  //   DARIO_PRESERVE_ORCHESTRATION_TAGS=thinking,env (preserve listed)
  const preserveOrchestrationTags = resolvePreserveOrchestrationTags(args, process.env['DARIO_PRESERVE_ORCHESTRATION_TAGS']);

  // --no-live-capture / --strict-template — template fail-closed knobs.
  // Convergent push-back from Grok + GPT in reviews/: drift resilience
  // should be opt-in-verifiable, not silently best-effort. dario#77.
  //   --no-live-capture   → skip the background CC capture entirely, use
  //                         the bundled snapshot; for air-gapped / CI.
  //   --strict-template   → refuse to start if the loaded template is
  //                         bundled (no live capture) or drifted from
  //                         the installed CC; same shape as --strict-tls.
  const noLiveCapture = args.includes('--no-live-capture')
    || parseBooleanEnv(process.env['DARIO_NO_LIVE_CAPTURE'])
    || undefined;
  const strictTemplate = args.includes('--strict-template')
    || parseBooleanEnv(process.env['DARIO_STRICT_TEMPLATE'])
    || undefined;

  // --max-concurrent=N / --max-queued=N / --queue-timeout=MS — bounded
  // request queue knobs (dario#80). Defaults preserve v3.30.x-and-earlier
  // behaviour for typical single-user workloads; tune up for high-fan-out
  // agent setups that otherwise hit dario-level 429s before upstream.
  const maxConcurrent = parsePositiveIntFlag('--max-concurrent=')
    ?? parsePositiveIntEnv(process.env['DARIO_MAX_CONCURRENT']);
  const maxQueued = parsePositiveIntFlag('--max-queued=')
    ?? parsePositiveIntEnv(process.env['DARIO_MAX_QUEUED']);
  const queueTimeoutMs = parsePositiveIntFlag('--queue-timeout=')
    ?? parsePositiveIntEnv(process.env['DARIO_QUEUE_TIMEOUT_MS']);
  // --max-concurrent-per-consumer=N — a per-consumer in-flight ceiling keyed
  // by the x-dario-consumer header, for a proxy shared by a team: one heavy
  // user waits at the cap while everyone else keeps flowing. 0 = off.
  const maxConcurrentPerConsumer = parsePositiveIntFlag('--max-concurrent-per-consumer=')
    ?? parsePositiveIntEnv(process.env['DARIO_MAX_CONCURRENT_PER_CONSUMER']);
  // --shutdown-grace=MS — how long SIGTERM waits for in-flight requests to
  // finish before the process exits (default 90000). A container recreate
  // used to sever every streaming response after five seconds. dario#1370.
  const shutdownGraceMs = parsePositiveIntFlag('--shutdown-grace=')
    ?? parsePositiveIntEnv(process.env['DARIO_SHUTDOWN_GRACE_MS']);
  // --max-body-mb=N: the largest request body dario accepts, in whole MiB
  // (default 10). The body is buffered in memory, so a larger limit means a
  // larger buffer per request.
  let maxBodyMb: number | undefined;
  try {
    maxBodyMb = resolveMaxBodyMb(args, process.env['DARIO_MAX_BODY_MB']);
  } catch (err) {
    console.error(`[dario] ${(err as Error).message}`);
    process.exit(1);
  }
  // --upstream-timeout=MS: how long dario waits for upstream (default 300000).
  // Until the response streams it caps the whole wait; once a 2xx streams it
  // is the longest gap allowed between two chunks, so a long answer that is
  // still sending is never cut. 0 keeps the default: an always-firing timer
  // would fail every request.
  const upstreamTimeoutMs = resolveUpstreamTimeoutMs(
    parsePositiveIntFlag('--upstream-timeout='),
    process.env['DARIO_UPSTREAM_TIMEOUT_MS'],
  );

  // --pool-strategy=headroom|fill-first — where UNBOUND (new) conversations
  // land. `headroom` (default) spreads them to the seat with the most slack;
  // `fill-first` concentrates them on the alphabetically-first eligible seat
  // until it drains to the 2% floor, then spills — primary/backup semantics,
  // alias naming (`1-main`, `2-overflow`) is the ordering knob. Sticky
  // bindings behave identically under both. `expiring-first` is fill-first
  // ordered by each seat's 7-day reset, soonest first: spend the capacity that
  // expires soonest before touching the rest.
  const poolStrategyFromFlag = args.find((a) => a.startsWith('--pool-strategy='))?.split('=')[1];
  if (poolStrategyFromFlag !== undefined
      && poolStrategyFromFlag !== 'headroom' && poolStrategyFromFlag !== 'headroom-by-plan'
      && poolStrategyFromFlag !== 'fill-first' && poolStrategyFromFlag !== 'expiring-first') {
    console.error(`[dario] Invalid --pool-strategy "${poolStrategyFromFlag}". Must be headroom, headroom-by-plan, fill-first or expiring-first.`);
    process.exit(1);
  }
  const poolStrategy = poolStrategyFromFlag
    ?? process.env['DARIO_POOL_STRATEGY']
    ?? fileCfg.pool?.strategy;

  // --pool-headroom-floor=<ratio|percent> — the headroom at/below which a seat
  // counts as drained: sticky sessions rebind off it and new conversations
  // skip it. Setting the floor makes it a hard stop; the implicit 2% default
  // stays a routing preference. dario#1333 asked to leave a seat alone at 95%
  // used rather than ride it into the 429.
  const poolHeadroomFloorFromFlag = args.find((a) => a.startsWith('--pool-headroom-floor='))?.split('=')[1];
  if (poolHeadroomFloorFromFlag !== undefined && parsePoolHeadroomFloor(poolHeadroomFloorFromFlag) === null) {
    console.error(`[dario] Invalid --pool-headroom-floor: ${headroomFloorFlagProblem(poolHeadroomFloorFromFlag)}`);
    process.exit(1);
  }
  const poolHeadroomFloor = poolHeadroomFloorFromFlag
    ?? process.env['DARIO_POOL_HEADROOM_FLOOR']
    ?? fileCfg.pool?.headroomFloor;
  // An invalid flag value aborts startup; an invalid env or config value warns and uses the
  // default floor.
  if (poolHeadroomFloorFromFlag === undefined) {
    const floorSource = process.env['DARIO_POOL_HEADROOM_FLOOR'] !== undefined ? 'DARIO_POOL_HEADROOM_FLOOR' : 'pool.headroomFloor in the config file';
    const floorProblem = headroomFloorProblem(poolHeadroomFloor);
    if (floorProblem) console.warn(`[dario] ${floorSource}: ${floorProblem} Using the default 2%.`);
  }

  const { overrides, issues } = resolvePoolHeadroomOverrides(fileCfg.pool, process.env, args);
  for (const { source, problem, isFlag } of issues) {
    if (isFlag) {
      console.error(`[dario] Invalid ${source}: ${problem}`);
      process.exit(1);
    }
    const shared = resolvePoolHeadroomFloor(poolHeadroomFloor);
    console.warn(`[dario] ${source}: ${problem} Using the shared ${Math.round(shared * 1000) / 10}% floor.`);
  }
  const poolHeadroomFloor5h = overrides.fiveHour;
  const poolHeadroomFloor7d = overrides.sevenDay;
  // --pool-headroom-floor-mode=soft|hard: whether seats stop at the floor, Claude and ChatGPT
  // seats alike (dario#2121). Flag > env > file. An invalid flag aborts startup; an invalid env
  // value warns and leaves the mode unset, and still hides the config file's.
  if (args.includes('--pool-headroom-floor-mode')) {
    console.error('[dario] --pool-headroom-floor-mode needs a value: --pool-headroom-floor-mode=soft or --pool-headroom-floor-mode=hard.');
    process.exit(1);
  }
  const floorModeFlag = '--pool-headroom-floor-mode=';
  const poolHeadroomFloorModeFromFlag = args.find((a) => a.startsWith(floorModeFlag))?.slice(floorModeFlag.length);
  if (poolHeadroomFloorModeFromFlag !== undefined && parsePoolHeadroomFloorMode(poolHeadroomFloorModeFromFlag) === null) {
    console.error(`[dario] Invalid --pool-headroom-floor-mode "${poolHeadroomFloorModeFromFlag}". Must be soft or hard.`);
    process.exit(1);
  }
  const poolHeadroomFloorModeFromEnv = process.env['DARIO_POOL_HEADROOM_FLOOR_MODE'];
  if (poolHeadroomFloorModeFromFlag === undefined && poolHeadroomFloorModeFromEnv
      && parsePoolHeadroomFloorMode(poolHeadroomFloorModeFromEnv) === null) {
    console.warn(`[dario] DARIO_POOL_HEADROOM_FLOOR_MODE "${poolHeadroomFloorModeFromEnv}" is not soft or hard. Leaving the mode unset.`);
  }
  const poolHeadroomFloorMode = parsePoolHeadroomFloorMode(
    poolHeadroomFloorModeFromFlag ?? poolHeadroomFloorModeFromEnv ?? fileCfg.pool?.headroomFloorMode,
  ) ?? undefined;

  // --pool-shared-state — share rate-limit readings and sticky bindings with
  // the other instances through the refresh-lock service (docs/multi-instance.md).
  const poolSharedState = args.includes('--pool-shared-state')
    || process.env['DARIO_POOL_SHARED_STATE'] === '1'
    || process.env['DARIO_POOL_SHARED_STATE'] === 'true';
  const poolSharedStateIntervalMs = parsePositiveIntFlag('--pool-shared-state-interval=')
    ?? parsePositiveIntEnv(process.env['DARIO_POOL_SHARED_STATE_INTERVAL_MS']);
  // --pool-shared-accounts: keep the Claude accounts and ChatGPT seats in
  // registries on the same service, merged at startup and every 15s (docs/multi-instance.md).
  const poolSharedAccounts = poolSharedAccountsEnabled();

  // --effort=low|medium|high|xhigh|ultracode|max|client — pin the outbound
  // output_config.effort (dario#87). Default (unset) forwards the client's
  // own effort — it's a user knob, real CC wires whatever the user tuned —
  // falling back to 'high' when the client sent none. 'client' is a
  // compatibility alias for the default.
  //
  // Risk: pinning effort overrides every client's explicit choice, and a
  // non-CC-plausible value may cause Anthropic's classifier to flip requests
  // to 'overage' billing. Users opting in should watch the
  // `representative-claim` response header via -v logs and revert to default
  // if subscription billing breaks.
  const effort = resolveEffortFlag(args, process.env['DARIO_EFFORT']);

  // --max-tokens=<N|client> — override outbound max_tokens (dario#88,
  // Hermes compat). Default unset pins 32000 (CC 2.1.116's wire default).
  // 'client' passes through whatever the client sent (Hermes requests up
  // to 128k for Opus 4.7, 64k for Sonnet — default pin silently truncates
  // their output capacity). Anthropic enforces a per-model ceiling on
  // the server side, so passing through a too-high value returns a clean
  // 400 rather than silently accepting beyond-model-max.
  const maxTokens = resolveMaxTokensFlag(args, process.env['DARIO_MAX_TOKENS']);

  // --log-file <path> — append a one-line JSON record per completed
  // request. Useful for backgrounded proxies where stdout is unobserved.
  // Falls back to DARIO_LOG_FILE; off by default. Path is opened with
  // append mode so multiple proxy restarts share a rolling history.
  const logFile = parseLogFileFlag(args) ?? process.env['DARIO_LOG_FILE'] ?? undefined;

  // --system-prompt=<verbatim|partial|aggressive|filepath> — system-prompt
  // mode for outbound CC-shaped requests (v3.34.0). The classifier is
  // empirically not reading this slot (docs/research/system-prompt-classifier-study.md),
  // so users can strip CC's behavioral constraints — Tone-and-style,
  // Text-output, scope/verbosity bullets — and recover 1.2-2.8x output
  // capability without flipping subscription billing. Default 'verbatim'
  // preserves existing setups.
  //
  // The CLI resolves the value here so the runtime path stays
  // filesystem-pure: 'verbatim'/'partial'/'aggressive' pass through as
  // keywords; anything else is treated as a file path and read at
  // startup. A bad path fails fast rather than silently degrading to
  // verbatim — same fail-loud philosophy as --strict-tls / --strict-template.
  const systemPrompt = resolveSystemPromptFlag(args, process.env['DARIO_SYSTEM_PROMPT']);

  // --upstream-proxy=URL / --via=URL (v3.35.0) — route all of dario's
  // outbound fetch() calls through an HTTP/HTTPS proxy. Pair with the
  // HTTP-proxy mode of a VPN provider (Mullvad, AirVPN), a corporate
  // proxy, privoxy/Tor, etc. Localhost calls bypass.
  //
  // Requires Bun runtime — Node's built-in fetch ignores the proxy
  // option silently. SOCKS5 not supported (rejected at parse time).
  // See docs/vpn-routing.md for the full setup options.
  const outboundProxyArg = args.find((a) => a.startsWith('--upstream-proxy=')) ?? args.find((a) => a.startsWith('--via='));
  const outboundProxyRaw = outboundProxyArg
    ? outboundProxyArg.split('=').slice(1).join('=')
    : process.env['DARIO_UPSTREAM_PROXY'];
  let outboundProxy: OutboundProxyConfig | null = null;
  try {
    outboundProxy = parseOutboundProxy(outboundProxyRaw);
  } catch (err) {
    console.error(`[dario] ${(err as Error).message}`);
    process.exit(1);
  }
  if (outboundProxy) {
    try {
      installOutboundProxyWrapper(outboundProxy);
    } catch (err) {
      console.error(`[dario] ${(err as Error).message}`);
      process.exit(1);
    }
    console.error(`[dario] Outbound proxy: ${outboundProxy.display} (all upstream fetches routed; localhost bypasses)`);
  }

  // --passthrough-betas=name1,name2 — operator-pinned beta allow-list.
  // Names listed here are always forwarded to Anthropic regardless of
  // CC's captured set or the client's own beta header; bypasses the
  // billable-filter. Empty values are dropped. Falls back to
  // DARIO_PASSTHROUGH_BETAS env var.
  const passthroughBetas = parsePassthroughBetasFlag(args, process.env['DARIO_PASSTHROUGH_BETAS']);

  // --pool-fallback=<model> / DARIO_POOL_FALLBACK / config poolFallback.model
  // — strictly opt-in. When the Claude pool can't serve, the request is
  // re-pointed at whichever provider can serve <model> (response marked
  // x-dario-pool-fallback) instead of surfacing the 429/503: a stored Codex
  // account when it lists <model>, otherwise the openai-compat backend.
  // `--pool-fallback=` (empty value) disables, overriding env + config —
  // same clear-the-default shape as --passthrough-betas=.
  const poolFallbackFromFlag = args.find((a) => a.startsWith('--pool-fallback='))?.split('=').slice(1).join('=');
  const poolFallbackModel = (poolFallbackFromFlag
    ?? process.env['DARIO_POOL_FALLBACK']
    ?? fileCfg.poolFallback?.model
    ?? '').trim() || undefined;

  // --family-fallback=fable=claude-opus-5-5 / DARIO_FAMILY_FALLBACK / config
  // familyFallback: strictly opt-in. A request for a family every seat is
  // parked on is served as the named model of another family the pool can
  // serve (response marked x-dario-family-fallback). The proxy parses and
  // validates it. `--family-fallback=` (empty value) disables, overriding env
  // and config, as --pool-fallback= does.
  const familyFallbackFromFlag = args.find((a) => a.startsWith('--family-fallback='))?.split('=').slice(1).join('=');
  const familyFallback: string | Record<string, string> | undefined = familyFallbackFromFlag
    ?? process.env['DARIO_FAMILY_FALLBACK']
    ?? fileCfg.familyFallback;

  // --model-alias=name=target (repeatable) / DARIO_MODEL_ALIASES=name=target,…
  // / config modelAliases — user-defined model aliases, merged per-key with
  // flags winning over env winning over the config file. Applied at request
  // time before provider-prefix parsing; a target may carry a prefix
  // (`--model-alias=my-fast=openai:gpt-4o-mini`) to retarget the backend.
  const modelAliases = {
    ...(fileCfg.modelAliases ?? {}),
    ...parseModelAliasSpecs((process.env['DARIO_MODEL_ALIASES'] ?? '')
      .split(',').map((s) => s.trim()).filter((s) => s.length > 0)),
    ...parseModelAliasSpecs(args
      .filter((a) => a.startsWith('--model-alias='))
      .map((a) => a.slice('--model-alias='.length))),
  };

  // --overage-guard / --no-overage-guard / DARIO_OVERAGE_GUARD=off|on (v4.1)
  // When any upstream response carries `representative-claim: overage`,
  // halt the proxy: every new request returns 503 with an Anthropic-shaped
  // error body until cooldown expires or `dario resume` clears the state.
  // Subscribers should never see an overage hit during normal operation,
  // so this defaults ON — the cost of a false negative (silent per-token
  // billing) far exceeds the cost of a false positive (one disrupted
  // session that resumes with a single command). See dario#288.
  //
  //   --no-overage-guard                 → fully disabled
  //   --overage-behavior=halt|warn       → halt (default) or warn-only (no 503)
  //   --overage-cooldown=<MS>            → auto-resume after this delay (default 30 min)
  //   --no-overage-notify                → suppress OS-level desktop notification
  //   DARIO_OVERAGE_GUARD=off|0|false|no → env equivalent of --no-overage-guard
  //   DARIO_OVERAGE_BEHAVIOR=halt|warn   → env equivalent of --overage-behavior
  //   DARIO_OVERAGE_COOLDOWN=<MS>        → env equivalent of --overage-cooldown
  //   DARIO_OVERAGE_NOTIFY=off|0|false|no → env equivalent of --no-overage-notify
  const overageGuardEnabledFromFlag = args.includes('--no-overage-guard') ? false
    : args.includes('--overage-guard') ? true : undefined;
  // Tri-state: this chain defaults to true, so `=off` must yield false rather
  // than undefined or it is silently ignored.
  const overageGuardEnabledFromEnv = parseTriStateEnv(process.env['DARIO_OVERAGE_GUARD']);
  const overageGuardEnabled = overageGuardEnabledFromFlag
    ?? overageGuardEnabledFromEnv
    ?? fileCfg.overageGuard?.enabled
    ?? true;

  const overageBehaviorFromFlag = args.find((a) => a.startsWith('--overage-behavior='))?.split('=').slice(1).join('=');
  const overageBehaviorFromEnv = process.env['DARIO_OVERAGE_BEHAVIOR'];
  const overageBehaviorRaw = overageBehaviorFromFlag ?? overageBehaviorFromEnv;
  const overageGuardBehavior: 'halt' | 'warn' =
    overageBehaviorRaw === 'halt' || overageBehaviorRaw === 'warn'
      ? overageBehaviorRaw
      : (fileCfg.overageGuard?.behavior ?? 'halt');

  const overageGuardCooldownMs = parsePositiveIntFlag('--overage-cooldown=')
    ?? parsePositiveIntEnv(process.env['DARIO_OVERAGE_COOLDOWN'])
    ?? fileCfg.overageGuard?.cooldownMs
    ?? 30 * 60 * 1000;

  const overageNotifyFromFlag = args.includes('--no-overage-notify') ? false : undefined;
  const overageNotifyFromEnv = parseTriStateEnv(process.env['DARIO_OVERAGE_NOTIFY']);
  const overageGuardNotifyOs = overageNotifyFromFlag
    ?? overageNotifyFromEnv
    ?? fileCfg.overageGuard?.notifyOs
    ?? true;

  // --skip-fields=name1,name2 — CC body fields to omit from outbound
  // requests. Allowed values: thinking, context_management, output_config.
  // Falls back to DARIO_SKIP_FIELDS env var. See ProxyOptions.skipFields
  // for rationale.
  const skipFields = parseSkipFieldsFlag(args, process.env['DARIO_SKIP_FIELDS']);

  // --honor-client-thinking — pass through the client body's `thinking`
  // field instead of dario's default CC-style `{type:'adaptive'}`. See
  // ProxyOptions.honorClientThinking for rationale.
  const honorClientThinking = args.includes('--honor-client-thinking')
    || ['1', 'true', 'yes', 'on'].includes((process.env['DARIO_HONOR_CLIENT_THINKING'] ?? '').toLowerCase());

  // --claude-code-only (dario#2039): refuse requests that carry no Claude
  // Code billing line, against a tool that inherited ANTHROPIC_BASE_URL by
  // accident. Flag > env > file. See claude-code-only.ts.
  const claudeCodeOnly = args.includes('--claude-code-only')
    || parseBooleanEnv(process.env['DARIO_CLAUDE_CODE_ONLY'])
    || fileCfg.claudeCodeOnly
    || undefined;

  // --no-midstream-continue / DARIO_MIDSTREAM_CONTINUE=0 — turn off finishing
  // a streamed answer that dies mid-way from the other subscription (v6.1).
  // On by default; see ProxyOptions.midstreamContinue.
  const midstreamContinue = !(args.includes('--no-midstream-continue')
    || ['0', 'false', 'no', 'off'].includes((process.env['DARIO_MIDSTREAM_CONTINUE'] ?? '').toLowerCase()));

  // --no-ledger / DARIO_LEDGER=0 — do not keep the lifetime ledger (v6.6).
  // On by default; see ProxyOptions.ledger.
  const ledger = !(args.includes('--no-ledger')
    || ['0', 'false', 'no', 'off'].includes((process.env['DARIO_LEDGER'] ?? '').toLowerCase()));

  // --no-keys / DARIO_KEYS=0 — ignore ~/.dario/keys.json (v6.8, dario#1318);
  // --keys-path=<file> / DARIO_KEYS_PATH moves it. See ProxyOptions.keys.
  const keys = !(args.includes('--no-keys')
    || ['0', 'false', 'no', 'off'].includes((process.env['DARIO_KEYS'] ?? '').toLowerCase()));
  const keysPathArg = args.find(a => a.startsWith('--keys-path='));
  const keysPath = keysPathArg ? keysPathArg.slice('--keys-path='.length) : undefined;

  // --key-socket=<path>=<key> (repeatable) / DARIO_KEY_SOCKETS (comma-separated)
  // Each unix socket is bound to one named key; see ProxyOptions.keySockets.
  const keySocketSpecs = [
    ...args.filter(a => a.startsWith('--key-socket=')).map(a => a.slice('--key-socket='.length)),
    ...(process.env['DARIO_KEY_SOCKETS'] ?? '').split(',').map(s => s.trim()).filter(Boolean),
  ];
  const keySockets: KeySocket[] = [];
  for (const spec of keySocketSpecs) {
    const ks = parseKeySocketSpec(spec);
    if (!ks) {
      console.error(`[dario] --key-socket: "${spec}" is not <absolute socket path>=<key name>`);
      process.exit(1);
    }
    if (keySockets.some(k => k.path === ks.path)) {
      console.error(`[dario] --key-socket: ${ks.path} is given twice`);
      process.exit(1);
    }
    keySockets.push(ks);
  }
  if (keySockets.length > 0 && !keys) {
    console.error('[dario] --key-socket binds a named key, but named keys are off (--no-keys / DARIO_KEYS=0).');
    process.exit(1);
  }

  // Non-loopback bind without DARIO_API_KEY turns dario into an open
  // OAuth-subscription relay for anyone on the reachable network. Refuse
  // to start rather than rely on the operator to read the startup banner.
  // Escape hatch: --unsafe-no-auth for the rare "I know what I'm doing"
  // case (local-trusted LAN, temporary debug, etc.). dario#74.
  const resolvedHost = host ?? process.env['DARIO_HOST'] ?? '127.0.0.1';
  const isLoopback = resolvedHost === '127.0.0.1'
    || resolvedHost === 'localhost'
    || resolvedHost === '::1';
  const hasApiKey = typeof process.env['DARIO_API_KEY'] === 'string'
    && process.env['DARIO_API_KEY'].length > 0;
  const unsafeNoAuth = args.includes('--unsafe-no-auth');
  if (!isLoopback && !hasApiKey && !unsafeNoAuth) {
    console.error(`[dario] Refusing to start proxy: --host=${resolvedHost} is non-loopback but DARIO_API_KEY is not set.`);
    console.error(`[dario] Exposing dario on a non-loopback address without DARIO_API_KEY turns it into an open OAuth-subscription relay for any host that can reach the port.`);
    console.error(`[dario] Fix: set DARIO_API_KEY=<secret> in the environment, or bind to --host=127.0.0.1 (the default).`);
    console.error(`[dario] Override (not recommended): pass --unsafe-no-auth if you have out-of-band network controls and accept the risk.`);
    process.exit(1);
  }

  await startProxy({ port, host, verbose, verboseBodies, cacheTrace, model, fastModel, noClaudeAuth, analyticsToken, transcriptToken, passthrough, preserveTools, hybridTools, mergeTools, noAutoDetect, strictTls, pacingMinMs, pacingJitterMs, drainOnClose, sessionIdleRotateMs, sessionRotateJitterMs, sessionMaxAgeMs, sessionPerClient, preserveOrchestrationTags, noLiveCapture, strictTemplate, maxConcurrent, maxQueued, queueTimeoutMs, maxConcurrentPerConsumer, shutdownGraceMs, upstreamTimeoutMs, maxBodyMb, poolStrategy, poolHeadroomFloor, poolHeadroomFloor5h, poolHeadroomFloor7d, poolHeadroomFloorMode, poolSharedState, poolSharedStateIntervalMs, poolSharedAccounts, effort, maxTokens, poolFallbackModel, familyFallback, modelAliases, logFile, passthroughBetas, skipFields, systemPrompt, overageGuardEnabled, overageGuardBehavior, overageGuardCooldownMs, overageGuardNotifyOs, honorClientThinking, claudeCodeOnly, midstreamContinue, ledger, keys, keysPath, keySockets: keySockets.length > 0 ? keySockets : undefined });
}

/**
 * `dario keys` — named keys for a shared dario (v6.8, dario#1318). One
 * credential per developer, stored as a hash in ~/.dario/keys.json; the
 * secret is printed once, here, and nowhere else. The running proxy re-reads
 * the file on the next request, so nothing restarts.
 */
async function keys() {
  const sub = args[1];
  const asJson = args.includes('--json');
  const pathArg = args.find(a => a.startsWith('--keys-path='));
  const path = pathArg ? pathArg.slice('--keys-path='.length) : resolveKeysPath();
  const store = new KeyStore(path);
  const now = Date.now();
  const fmtDay = (iso: string | null): string => iso ? iso.slice(0, 10) : '-';
  const fmtAgo = (iso: string | null): string => {
    if (!iso) return 'never';
    const ms = now - Date.parse(iso);
    if (ms < 60_000) return 'just now';
    if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
    if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`;
    return `${Math.floor(ms / 86_400_000)}d ago`;
  };
  const printSecret = (verb: string, k: KeyPublic, secret: string) => {
    if (asJson) { process.stdout.write(JSON.stringify({ key: k, secret }, null, 2) + '\n'); return; }
    console.log('');
    console.log(`  Key "${k.name}" ${verb} (id ${k.id}).`);
    console.log('');
    console.log(`    ${secret}`);
    console.log('');
    console.log('  Shown once; dario keeps only a hash. Give it to the client as its API');
    console.log('  key — every request it authenticates is attributed to this name in');
    console.log('  /analytics, the ledger (`dario usage --by-key`) and the log.');
    if (k.seat) console.log(`  Preferred seat: ${k.seat} (used when it has headroom; otherwise normal routing)`);
    if (k.models.length > 0) console.log(`  Models: ${k.models.join(', ')} (anything else is refused with 403)`);
    if (k.claude_code_only) console.log('  Claude Code only: a request without Claude Code\'s billing line is refused with 403');
    if (k.expires) console.log(`  Expires: ${k.expires}`);
    console.log('  A running proxy picks this up on its next request; no restart.');
    console.log('');
  };

  if (!sub || sub === 'list' || sub === 'ls') {
    store.load();
    if (store.error) {
      console.error(`[dario] keys: ${path} is unreadable: ${store.error}`);
      process.exit(1);
    }
    const list = store.list(now);
    if (asJson) { process.stdout.write(JSON.stringify({ path, keys: list, count: list.length }, null, 2) + '\n'); return; }
    console.log('');
    console.log('  dario — Keys');
    console.log('  ────────────');
    console.log('');
    if (list.length === 0) {
      console.log(`  No named keys yet (${path}).`);
      console.log('');
      console.log('  One key per tool or script, attributed by credential:');
      console.log('');
      console.log('    dario keys create aider');
      console.log('    dario keys create zed --seat=work-max --models=claude-sonnet-5');
      console.log('');
      return;
    }
    const w = Math.max(4, ...list.map((k) => k.name.length));
    console.log(`  ${'NAME'.padEnd(w)}  ${'STATUS'.padEnd(7)}  ${'SEAT'.padEnd(12)}  ${'EFFORT'.padEnd(6)}  ${'TEXT'.padEnd(4)}  ${'CC'.padEnd(4)}  ${'LAST USED'.padEnd(10)}  ${'EXPIRES'.padEnd(10)}  ${'BUDGET'.padEnd(20)}  MODELS`);
    for (const k of list) {
      console.log(`  ${k.name.padEnd(w)}  ${k.status.padEnd(7)}  ${(k.seat ?? '-').padEnd(12)}  ${(k.effort ?? '-').padEnd(6)}  ${(k.transcript ? 'kept' : '-').padEnd(4)}  ${(k.claude_code_only ? 'only' : '-').padEnd(4)}  ${fmtAgo(k.last_used).padEnd(10)}  ${fmtDay(k.expires).padEnd(10)}  ${formatBudget(k.budget ? { usdPerDay: k.budget.usd_per_day ?? undefined, tokensPerDay: k.budget.tokens_per_day ?? undefined } : null).padEnd(20)}  ${k.models.length ? k.models.join(', ') : 'any'}`);
    }
    console.log('');
    console.log(`  ${list.length} key${list.length === 1 ? '' : 's'} in ${path}. Spend per key: dario usage --by-key`);
    console.log('');
    return;
  }

  if (sub === 'create' || sub === 'add' || sub === 'new') {
    const name = args[2];
    if (!name || name.startsWith('--')) {
      console.error('');
      console.error('  Usage: dario keys create <name> [--seat=<alias>] [--models=a,b,prefix*] [--expires=30d|12h|2w|<ISO date>] [--budget=$5/day] [--budget-tokens=2M/day] [--effort=low|medium|high|xhigh|max] [--claude-code-only]');
      console.error('');
      process.exit(1);
    }
    const seatArg = args.find(a => a.startsWith('--seat='));
    const modelsArg = args.find(a => a.startsWith('--models='));
    const expiresArg = args.find(a => a.startsWith('--expires='));
    const seat = seatArg ? seatArg.slice('--seat='.length).trim() : undefined;
    const models = modelsArg ? modelsArg.slice('--models='.length).split(',').map((m) => m.trim()).filter(Boolean) : undefined;
    let expiresAt: number | undefined;
    if (expiresArg) {
      const parsed = parseExpiry(expiresArg.slice('--expires='.length), now);
      if (parsed === null) { console.error(`[dario] --expires: "${expiresArg.slice('--expires='.length)}" is not 30d, 12h, 2w or an ISO date.`); process.exit(1); }
      expiresAt = parsed;
    }
    const budget = readBudgetFlags(args);
    const effortArg = args.find((a) => a.startsWith('--effort='));
    const effort = effortArg ? effortArg.slice('--effort='.length).trim().toLowerCase() : undefined;
    if (effort !== undefined && !isKeyEffort(effort)) {
      console.error(`[dario] --effort: "${effort}" is not one of ${KEY_EFFORT_VALUES.join(', ')}.`);
      process.exit(1);
    }
    try {
      const claudeCodeOnly = args.includes('--claude-code-only') || undefined;
      const made = store.mutate((file) => createKey(file, name, { seat, models, expiresAt, budget, effort, claudeCodeOnly, now }));
      printSecret('created', publicKey(made.record, now), made.secret);
    } catch (err) {
      console.error(`[dario] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    return;
  }

  // dario keys effort <name> low|medium|high|xhigh|max | --clear
  if (sub === 'effort') {
    const name = args[2];
    const raw = args.includes('--clear') ? null : (args[3] ?? '').trim().toLowerCase();
    if (!name || !KEY_NAME_RE.test(name) || (raw !== null && !isKeyEffort(raw))) {
      console.error('');
      console.error(`  Usage: dario keys effort <name> ${KEY_EFFORT_VALUES.join('|')} | --clear`);
      console.error('');
      console.error('  The effort this key\'s requests run at when they name none themselves (no model-name');
      console.error('  suffix, no effort field in the body). --effort / DARIO_EFFORT still wins over it.');
      console.error('');
      process.exit(1);
    }
    const level = raw !== null && isKeyEffort(raw) ? raw : null;
    try {
      const updated = store.mutate((file) => setKeyEffort(file, name, level));
      if (!updated) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
      console.log(level ? `[dario] Key "${name}" default effort: ${level}` : `[dario] Key "${name}" default effort cleared.`);
    } catch (err) {
      console.error(`[dario] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    return;
  }

  // dario keys models <name> --models=a,b,pattern* | --clear
  if (sub === 'models') {
    const name = args[2];
    const clear = args.includes('--clear');
    const modelsArg = args.find((a) => a.startsWith('--models='));
    const models = modelsArg ? modelsArg.slice('--models='.length).split(',').map((m) => m.trim()).filter(Boolean) : [];
    // --clear and a --models= flag are exclusive whatever the flag holds; without --clear the list
    // must name at least one model (an empty one would silently lift the allowlist).
    if (!name || !KEY_NAME_RE.test(name) || (clear && modelsArg !== undefined) || (!clear && models.length === 0)) {
      console.error('');
      console.error('  Usage: dario keys models <name> --models=a,b,pattern* | --clear');
      console.error('');
      console.error('  Replace the models this key may ask for. Entries are exact ids or patterns where *');
      console.error('  stands for any run of characters (claude-opus*, gpt-*-astra*). --clear lifts the');
      console.error('  allowlist: any model.');
      console.error('');
      process.exit(1);
    }
    try {
      // mutateFound writes only when the key was found, so an unknown name leaves the file unwritten.
      const updated = store.mutateFound((file) => setKeyModels(file, name, clear ? null : models));
      if (!updated) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
      console.log(updated.models ? `[dario] Key "${name}" models: ${updated.models.join(', ')}` : `[dario] Key "${name}" models cleared: any model.`);
    } catch (err) {
      console.error(`[dario] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    return;
  }

  // dario keys transcript <name> on|off
  if (sub === 'transcript') {
    const name = args[2];
    const state = (args[3] ?? '').trim().toLowerCase();
    if (!name || !KEY_NAME_RE.test(name) || (state !== 'on' && state !== 'off')) {
      console.error('');
      console.error('  Usage: dario keys transcript <name> on|off');
      console.error('');
      console.error('  Keep what this key\'s requests said and what came back, served for 48 hours, in');
      console.error('  ~/.dario/transcripts. The files hold the text as sent, secrets included. They are');
      console.error('  read with --transcript-token / DARIO_TRANSCRIPT_TOKEN and with nothing else.');
      console.error('');
      process.exit(1);
    }
    const updated = store.mutate((file) => setKeyTranscript(file, name, state === 'on'));
    if (!updated) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
    console.log(state === 'on' ? `[dario] Key "${name}": transcripts on.` : `[dario] Key "${name}": transcripts off. Records already kept are served for 48 hours, then removed.`);
    return;
  }

  // dario keys claude-code-only <name> on|off
  if (sub === 'claude-code-only') {
    const name = args[2];
    const state = (args[3] ?? '').trim().toLowerCase();
    if (!name || !KEY_NAME_RE.test(name) || (state !== 'on' && state !== 'off')) {
      console.error('');
      console.error('  Usage: dario keys claude-code-only <name> on|off');
      console.error('');
      console.error('  On: this key\'s requests that carry no Claude Code billing line are refused with 403,');
      console.error('  so a script or SDK that picked the key up by accident cannot spend the subscription.');
      console.error('  The line is request text any client can copy: this is not access control, the key is.');
      console.error('');
      process.exit(1);
    }
    const updated = store.mutateFound((file) => setKeyClaudeCodeOnly(file, name, state === 'on'));
    if (!updated) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
    console.log(state === 'on' ? `[dario] Key "${name}": Claude Code requests only.` : `[dario] Key "${name}": any client.`);
    return;
  }

  // dario keys budget <name> --budget=$5/day --budget-tokens=2M/day | --clear
  if (sub === 'budget') {
    const name = args[2];
    if (!name || !KEY_NAME_RE.test(name) || (!args.includes('--clear') && !args.some((a) => a.startsWith('--budget=') || a.startsWith('--budget-tokens=')))) {
      console.error('');
      console.error('  Usage: dario keys budget <name> [--budget=$5/day] [--budget-tokens=2M/day] | --clear');
      console.error('');
      console.error('  Caps are per UTC day and read from the ledger (dario usage --by-key); a request that');
      console.error('  would start past a cap is refused with 429 until midnight UTC.');
      console.error('');
      process.exit(1);
    }
    try {
      const budget = args.includes('--clear') ? null : (readBudgetFlags(args) ?? null);
      const updated = store.mutate((file) => setKeyBudget(file, name, budget));
      if (!updated) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
      console.log(budget ? `[dario] Key "${name}" budget: ${formatBudget(updated.budget)}` : `[dario] Key "${name}" budget cleared.`);
    } catch (err) {
      console.error(`[dario] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    return;
  }

  if (sub === 'rotate' || sub === 'revoke' || sub === 'remove' || sub === 'rm' || sub === 'delete') {
    const name = args[2];
    if (!name || !KEY_NAME_RE.test(name)) {
      console.error('');
      console.error(`  Usage: dario keys ${sub} <name>`);
      console.error('');
      process.exit(1);
    }
    try {
      if (sub === 'rotate') {
        const rotated = store.mutate((file) => rotateKey(file, name, now));
        if (!rotated) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
        printSecret('rotated — the old secret stopped working', publicKey(rotated.record, now), rotated.secret);
        return;
      }
      if (sub === 'revoke') {
        const ok = store.mutate((file) => revokeKey(file, name));
        if (!ok) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
        console.log(`[dario] Key "${name}" revoked. It stays in the list; \`dario keys remove ${name}\` forgets it.`);
        return;
      }
      const ok = store.mutate((file) => deleteKey(file, name));
      if (!ok) { console.error(`[dario] No key named "${name}".`); process.exit(1); }
      console.log(`[dario] Key "${name}" removed.`);
    } catch (err) {
      console.error(`[dario] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
    return;
  }

  console.error(`[dario] Unknown keys subcommand: ${sub}`);
  console.error('Usage: dario keys [list|create <name> [--seat=..] [--models=..] [--expires=..] [--budget=..] [--budget-tokens=..] [--effort=..] [--claude-code-only]|budget <name> ..|effort <name> <level>|--clear|claude-code-only <name> <on|off>|revoke <name>|rotate <name>|remove <name>] [--json] [--keys-path=<file>]');
  process.exit(1);
}

/**
 * Parse `--system-prompt=<verbatim|partial|aggressive|filepath>` (or the
 * `DARIO_SYSTEM_PROMPT` env-var fallback) into the value passed through
 * to startProxy. The CLI flag wins over the env var when both are set —
 * convention every other dario flag uses.
 *
 * Returns:
 *   - undefined for missing / 'verbatim' (proxy default — CC unchanged)
 *   - 'partial' / 'aggressive' as keyword strings (stripping happens
 *     in cc-template.ts:resolveSystemPrompt at request build time)
 *   - the literal text contents of the file at <filepath> for the
 *     custom-prompt escape hatch. Fails fast (process.exit(1)) on a
 *     value that is neither a recognized keyword nor a readable file.
 *
 * Exported for the test suite — same shape as resolveEffortFlag /
 * resolveMaxTokensFlag.
 */
export function resolveSystemPromptFlag(args: string[], envVar: string | undefined): string | undefined {
  const eqArg = args.find((a) => a.startsWith('--system-prompt='));
  const raw = eqArg !== undefined ? eqArg.split('=').slice(1).join('=') : envVar;
  if (raw === undefined || raw === '' || raw === 'verbatim') return undefined;
  if (raw === 'partial' || raw === 'aggressive') return raw;
  // File-path mode. Read the file at startup so the runtime path stays
  // pure. Fail loud on missing/unreadable paths.
  try {
    const text = readFileSync(raw, 'utf-8');
    if (text.length === 0) {
      console.error(`[dario] --system-prompt=${raw}: file is empty. Refusing to start.`);
      console.error(`[dario] Use --system-prompt=verbatim to disable, or write a non-empty file.`);
      process.exit(1);
    }
    return text;
  } catch (err) {
    console.error(`[dario] --system-prompt=${raw}: not 'verbatim'/'partial'/'aggressive' and not a readable file (${(err as Error).message}). Refusing to start.`);
    process.exit(1);
  }
}

/**
 * Parse `--passthrough-betas=<csv>` (or the env-var fallback) into a
 * deduped, trimmed list. The CLI flag wins over the env var when both
 * are set — that's the convention every other dario flag uses.
 *
 * Edge cases:
 *   - `--passthrough-betas=`  (explicit empty) → returns []. The
 *     operator typed an empty value; this is the documented "clear the
 *     env-default, run with no pinned betas" override.
 *   - flag missing entirely → falls back to envVar.
 *   - empty entries / whitespace-only entries / duplicates are dropped.
 */
export function parsePassthroughBetasFlag(args: string[], envVar: string | undefined): string[] {
  const eqArg = args.find((a) => a.startsWith('--passthrough-betas='));
  // When the flag is present at all (even with an empty value), it owns
  // the result. Only fall back to the env var when the flag is absent.
  const raw = eqArg !== undefined ? eqArg.slice('--passthrough-betas='.length) : envVar;
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(',')) {
    const trimmed = piece.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Parse `--skip-fields=<csv>` (or DARIO_SKIP_FIELDS env) into a deduped
 * trimmed list of CC body field names. Unrecognized values are passed
 * through; proxy.ts validates against the allowed set at startup and
 * warns on each typo. Same edge-case handling as parsePassthroughBetasFlag.
 */
export function parseSkipFieldsFlag(args: string[], envVar: string | undefined): string[] {
  const eqArg = args.find((a) => a.startsWith('--skip-fields='));
  const raw = eqArg !== undefined ? eqArg.slice('--skip-fields='.length) : envVar;
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(',')) {
    const trimmed = piece.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Parse `--log-file=<path>` or `--log-file <path>`. Returns the path
 * string when present, undefined otherwise. An empty path (e.g.
 * `--log-file=`) is treated as unset so the env-var fallback can apply.
 */
function parseLogFileFlag(args: string[]): string | undefined {
  const eqArg = args.find(a => a.startsWith('--log-file='));
  if (eqArg) {
    const value = eqArg.slice('--log-file='.length);
    return value.length > 0 ? value : undefined;
  }
  const idx = args.indexOf('--log-file');
  if (idx >= 0 && idx + 1 < args.length) {
    const value = args[idx + 1];
    if (value && !value.startsWith('-')) return value;
  }
  return undefined;
}

/**
 * Parse `--max-tokens=<N|client>` + `DARIO_MAX_TOKENS` env (dario#88).
 * Numeric values pin; `client` (case-insensitive) = passthrough client's
 * max_tokens; unset = dario's default pin applies. Invalid values exit
 * non-zero with guidance. Exported for tests.
 */
export function resolveMaxTokensFlag(args: string[], env: string | undefined): number | 'client' | undefined {
  const withValue = args.find(a => a.startsWith('--max-tokens='));
  const raw = withValue ? withValue.slice('--max-tokens='.length) : env;
  if (raw === undefined || raw === '') return undefined;
  const normalized = raw.trim();
  if (normalized.toLowerCase() === 'client') return 'client';
  const n = Number.parseInt(normalized, 10);
  if (Number.isFinite(n) && n > 0) return n;
  console.error(`[dario] Invalid --max-tokens value: ${JSON.stringify(raw)}. Must be a positive integer or the literal "client".`);
  process.exit(1);
}

/**
 * Parse the `--effort` flag + `DARIO_EFFORT` env. Validates against the
 * allowed set; unrecognised values cause a non-zero exit with the list of
 * valid choices (same philosophy as other strict parsers in this CLI).
 * Flag value wins over env. Exported for tests. dario#87.
 */
export function resolveEffortFlag(args: string[], env: string | undefined): EffortValue | undefined {
  const withValue = args.find(a => a.startsWith('--effort='));
  const raw = withValue ? withValue.slice('--effort='.length) : env;
  if (raw === undefined || raw === '') return undefined;
  const normalized = raw.trim().toLowerCase();
  if ((VALID_EFFORT_VALUES as ReadonlyArray<string>).includes(normalized)) {
    return normalized as EffortValue;
  }
  console.error(`[dario] Invalid --effort value: ${JSON.stringify(raw)}. Must be one of: ${VALID_EFFORT_VALUES.join(', ')}.`);
  process.exit(1);
}

/**
 * Parse a positive-integer env var. Returns undefined on unset, empty,
 * non-numeric, or non-positive values so the caller's default applies.
 * Sibling of parsePositiveIntFlag; exported for tests + used by the
 * dario#80 queue env mirrors.
 */
export function parsePositiveIntEnv(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

/**
 * Parse a boolean env var that has to be able to say NO.
 *
 * `parseBooleanEnv` returns true|undefined and never false. That is correct
 * for a knob whose default is off and whose env mirror is read with `||` --
 * false and undefined behave identically there, and its truthy-only contract
 * is pinned by test/strict-template-flags.mjs.
 *
 * It is wrong for a knob that defaults ON and is read with
 * `flag ?? env ?? fileCfg ?? true`: undefined falls straight through to the
 * default, so `DARIO_OVERAGE_GUARD=off` left the guard enabled while the
 * comment above claimed it was the equivalent of --no-overage-guard. Silent,
 * and worst for the container users who have no flag to pass instead.
 *
 * Returns false for off/0/false/no, true for on/1/true/yes, undefined for
 * unset or unrecognised — so an unreadable value still defers to the config
 * file and the default rather than guessing.
 */
export function parseTriStateEnv(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false;
  return undefined;
}

/**
 * Parse a boolean env var. Accepts "1", "true", "yes", "on" (case-insensitive)
 * as truthy; everything else (including unset) is undefined/false. Exported
 * for tests. Used by dario#77 DARIO_STRICT_TEMPLATE / DARIO_NO_LIVE_CAPTURE
 * and any future boolean env mirror.
 */
export function parseBooleanEnv(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  return undefined;
}

/**
 * Parse --preserve-orchestration-tags (bare or =value) + env mirror.
 * Exported for tests.
 * dario#78.
 *
 *   undefined              — flag not passed + env unset → strip all (default)
 *   Set(['*'])             — flag bare OR value "*"      → preserve all
 *   Set(['thinking','env']) — value "thinking,env"        → preserve listed
 */
export function resolvePreserveOrchestrationTags(
  args: string[],
  env: string | undefined,
): Set<string> | undefined {
  // Explicit --preserve-orchestration-tags=value wins over everything.
  const withValue = args.find(a => a.startsWith('--preserve-orchestration-tags='));
  if (withValue) return parsePreserveTagsValue(withValue.split('=').slice(1).join('='));
  // Bare flag = preserve all.
  if (args.includes('--preserve-orchestration-tags')) return new Set(['*']);
  // Env mirror — explicit flag always wins, checked last.
  if (env !== undefined) return parsePreserveTagsValue(env);
  return undefined;
}

function parsePreserveTagsValue(value: string): Set<string> {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '*') return new Set(['*']);
  return new Set(trimmed.split(',').map(s => s.trim()).filter(Boolean));
}

/**
 * --upstream-timeout / DARIO_UPSTREAM_TIMEOUT_MS. The flag wins over the env
 * var even when it is 0, and 0 then resolves to undefined so the proxy's
 * default applies: an explicit `--upstream-timeout=0` keeps the default
 * rather than falling through to the env value. Exported for tests.
 */
export function resolveUpstreamTimeoutMs(flag: number | undefined, env: string | undefined): number | undefined {
  const ms = flag ?? parsePositiveIntEnv(env);
  return ms === 0 ? undefined : ms;
}

/**
 * Remove an account with the shared registry on, and say how it went: the removal goes to the
 * registry first, and anything but a clean removal exits non-zero.
 */
async function removeEverywhereOrExit(
  label: string, lockUrl: string, alias: string,
  remove: (baseUrl: string, token: string, alias: string) => Promise<SharedRemovalResult>,
): Promise<void> {
  let result: SharedRemovalResult;
  try {
    result = await remove(lockUrl, process.env['DARIO_REFRESH_LOCK_TOKEN'] ?? '', alias);
  } catch (err) {
    console.error(`[dario] ${label} "${alias}" NOT removed: the shared account registry at ${lockUrl} did not take the removal (${err instanceof Error ? err.message : err}), and the other instances would put the account back. Try again once it answers, or unset DARIO_POOL_SHARED_ACCOUNTS to remove this instance's file only.`);
    process.exit(1);
  }
  if (result === 'registry-newer') {
    console.error(`[dario] ${label} "${alias}" NOT removed: the shared account registry holds a later login for it, from another instance, so nothing was changed. Run the command again to remove that login too.`);
    process.exit(1);
  }
  if (result === 'local-newer') {
    console.error(`[dario] ${label} "${alias}" removed from the shared account registry, but the file here holds a later login, which stays and goes back to the registry on the next sync. Run the command again to remove that login too.`);
    process.exit(1);
  }
  if (result === 'local-failed') {
    console.error(`[dario] ${label} "${alias}" removed from the shared account registry, but its file here could not be deleted. Check that the accounts directory is writable and run the command again; until the file goes, this instance keeps serving the account.`);
    process.exit(1);
  }
  console.log(`[dario] ${label} "${alias}" removed, here and from the shared account registry; the other instances drop it on their next sync.`);
}

/** --pool-shared-accounts or DARIO_POOL_SHARED_ACCOUNTS: read by the proxy, `dario accounts remove` and `dario codex remove`. */
function poolSharedAccountsEnabled(): boolean {
  return args.includes('--pool-shared-accounts')
    || process.env['DARIO_POOL_SHARED_ACCOUNTS'] === '1'
    || process.env['DARIO_POOL_SHARED_ACCOUNTS'] === 'true';
}

function parsePositiveIntFlag(prefix: string): number | undefined {
  const found = args.find(a => a.startsWith(prefix));
  if (!found) return undefined;
  const raw = found.slice(prefix.length);
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) {
    console.error(`[dario] Invalid ${prefix.replace(/=$/, '')} value: ${JSON.stringify(raw)}. Must be a non-negative integer (ms).`);
    process.exit(1);
  }
  return n;
}

/**
 * The seat shape a running proxy returns from `/accounts`.
 *
 * Everything past `alias` is optional on purpose. A freshly installed CLI
 * routinely queries a proxy still running the PREVIOUS release, whose seats
 * predate whichever field the newest feature added — `sharesWindowWith`,
 * `organizationId` and `grantedAt` all arrived that way (dario#1248 review).
 * The payload is accepted on `mode` + `accounts` alone, so the renderer, not
 * the fetch, is where a missing field would throw. Defaulting each one here
 * keeps `accounts list --live` degrading to a thinner line instead of dying
 * with a TypeError and skipping the on-disk fallback it advertises.
 */
export interface LiveSeat {
  alias?: string; status?: string; action?: 'none' | 'wait' | 'regrant';
  util5h?: number; util7d?: number; utilAgeMs?: number | null;
  /** false when the seat has no five-hour window (GET /accounts, dario#1893). */
  has5hWindow?: boolean;
  resetInMs?: number | null; requestCount?: number; rejectedCount?: number;
  organizationId?: string | null; sharesWindowWith?: string[]; grantedAt?: number | null;
  sameAccountAs?: string[]; accountId?: string | null; accountEmail?: string | null;
}
export interface LivePayload { mode?: string; accounts?: LiveSeat[]; distinctWindows?: number }

/**
 * Render the live pool listing. Returns the lines rather than printing them, so
 * a legacy payload can be driven straight through it in a test. It works from
 * its arguments alone, with one exception: for a seat named by another
 * capitalization of `login`, isLoginSeatAlias looks on disk for whether that is
 * the login seat's file, to name the command that signs it in again.
 */
export function formatLiveAccountsListing(payload: LivePayload, port: number, now: number): string[] {
  const seats = Array.isArray(payload.accounts) ? payload.accounts : [];
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const pct = (n: unknown) => `${Math.round(num(n) * 100)}%`;
  const mins = (ms: number) => {
    const m = Math.max(1, Math.round(ms / 60_000));
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
  };
  const age = (ms: number | null | undefined) => typeof ms !== 'number' || !Number.isFinite(ms)
    ? 'never measured'
    : ms < 60_000 ? `read ${Math.round(ms / 1000)}s ago` : `read ${mins(ms)} ago`;
  const lines: string[] = [];
  lines.push('');
  lines.push(`  dario — Accounts (live, from http://127.0.0.1:${port})`);
  lines.push('  ────────────────');
  lines.push('');
  const windows = typeof payload.distinctWindows === 'number' ? payload.distinctWindows : seats.length;
  lines.push(`  Pool of ${seats.length} (${seats.length === 1 ? '1 seat' : seats.length + ' seats'} on ${windows} distinct account${windows === 1 ? '' : 's'})`);
  lines.push('');
  for (const s of seats) {
    const alias = typeof s.alias === 'string' ? s.alias : '(unnamed)';
    const rawStatus = typeof s.status === 'string' ? s.status : 'unknown';
    const status = rawStatus === 'rejected' && typeof s.resetInMs === 'number' ? `rejected, back in ${mins(s.resetInMs)}` : rawStatus;
    lines.push(`    ${alias.padEnd(20)} ${status.padEnd(26)} 5h ${(s.has5hWindow === false ? 'none' : pct(s.util5h)).padEnd(6)} 7d ${pct(s.util7d).padEnd(6)} ${age(s.utilAgeMs)}`);
    // The one-word next step (dario#1244): a parked seat wants nothing from
    // the operator; an auth-failure streak wants a re-grant.
    const regrant = isLoginSeatAlias(alias) ? 'dario login --force-reauth' : `dario accounts add ${alias} --force-reauth`;
    const next = s.action === 'regrant' ? `next: re-grant this seat (${regrant})`
      : s.action === 'wait' ? 'next: nothing, it comes back on its own'
      : null;
    const facts = [
      `served ${num(s.requestCount)}`,
      `429s ${num(s.rejectedCount)}`,
      ...(next ? [next] : []),
      typeof s.organizationId === 'string' && s.organizationId ? `org ${s.organizationId.slice(0, 8)}…` : 'org not yet observed',
      ...(typeof s.accountEmail === 'string' && s.accountEmail ? [`account ${s.accountEmail}`] : []),
      ...((() => {
        const same = Array.isArray(s.sameAccountAs) ? s.sameAccountAs : Array.isArray(s.sharesWindowWith) ? s.sharesWindowWith : [];
        return same.length > 0 ? [`same account as ${same.join(', ')}`] : [];
      })()),
    ];
    lines.push(`    ${''.padEnd(20)} ${facts.join('  ·  ')}`);
    lines.push(`    ${''.padEnd(20)} ${describeGrantAge(grantAge(typeof s.grantedAt === 'number' ? s.grantedAt : undefined, now))}`);
  }
  lines.push('');
  return lines;
}

/**
 * `dario accounts list --live` — the running proxy's view of the pool
 * (dario#1244): status with its countdown, the reading and its age, 429s
 * answered, the organization, and which seats share a window. The on-disk
 * listing knows none of that. Returns false when no proxy answered, so the
 * caller falls back to the on-disk listing.
 */
/** One seat as `GET /codex` reports it — the fields the live listing prints. */
export interface LiveCodexSeat {
  alias: string;
  expiresInMs: number;
  requestCount: number;
  status: 'ok' | 'cooling' | 'refresh-failed' | 'paused';
  cooldownRemainingMs: number;
  lastRefreshError: { at: number; status: number; message: string } | null;
  /** Absent from a proxy older than this field. */
  refreshRetryInMs?: number;
  /** Absent from a proxy older than the usage reading; null until the seat has answered or been read. */
  usage?: CodexUsageView | null;
}

/** Lines for `dario codex list --live` — pure, so the shape is testable without a proxy. */
export function formatLiveCodexListing(accounts: readonly LiveCodexSeat[], port: number, now: number = Date.now()): string[] {
  const out = ['', `  dario — Codex accounts (live, from http://127.0.0.1:${port}/codex)`, '  ───────────────────────────────────────', ''];
  if (accounts.length === 0) {
    out.push('  No Codex accounts.', '');
    return out;
  }
  for (const a of accounts) {
    const mins = Math.floor(Math.max(0, a.expiresInMs) / 60000);
    const expiry = a.expiresInMs > 0 ? `${mins}m` : 'expired';
    let state: string;
    if (a.status === 'paused') {
      const why = a.lastRefreshError ? '; its last token refresh was refused' : '';
      state = `paused: gets no request until dario codex resume ${a.alias}${why}`;
    } else if (a.status === 'refresh-failed') {
      const e = a.lastRefreshError;
      const retry = a.refreshRetryInMs === undefined ? '' : a.refreshRetryInMs > 0 ? `, next try in ${Math.ceil(a.refreshRetryInMs / 1000)}s` : ', may try again now';
      state = `refresh-failed (${e ? `${e.status}: ${e.message}` : 'token endpoint refused'}${retry}) — sign it in again: dario codex add ${a.alias} --force-reauth`;
    } else if (a.status === 'cooling') {
      state = `cooling ${Math.ceil(a.cooldownRemainingMs / 1000)}s — the backend declined it; selection skips it until then`;
    } else {
      state = 'ok';
    }
    out.push(`    ${a.alias.padEnd(20)} ${state}`);
    out.push(`    ${''.padEnd(20)} token expires in ${expiry}, ${a.requestCount} request${a.requestCount === 1 ? '' : 's'} served`);
    if (a.usage === null) {
      out.push(`    ${''.padEnd(20)} usage: no reading yet (the seat's first answer or the /wham/usage read supplies it)`);
    } else if (a.usage) {
      const windows = a.usage.windows.map((w) => describeCodexWindow(w, now)).join(' · ');
      const head = a.usage.headroom === null ? '' : ` — ${Math.round(a.usage.headroom * 100)}% headroom`;
      const reached = a.usage.limitReached ? ` — AT LIMIT (${a.usage.limitReached})` : '';
      out.push(`    ${''.padEnd(20)} usage: ${windows || 'no windows reported'}${head}${reached} (${a.usage.source === 'headers' ? 'from its last answer' : 'from /wham/usage'})`);
    }
  }
  out.push('');
  return out;
}

/**
 * `dario codex list --live` — the running proxy's view of each seat (dario#1343):
 * what it will do with it, not what the clock says. The on-disk listing cannot
 * know that a seat is cooling or that its refresh was refused; only the process
 * that tried does. Returns false when no proxy answered, so the caller falls
 * back to the on-disk listing.
 */
async function codexListLive(): Promise<boolean> {
  const { loadConfig } = await import('./config-file.js');
  const fileCfg = loadConfig().config;
  const portArg = args.find(a => a.startsWith('--port='));
  const port = (portArg ? parseInt(portArg.split('=')[1]!, 10) : undefined)
    ?? (process.env['DARIO_PORT'] ? parseInt(process.env['DARIO_PORT']!, 10) : undefined)
    ?? fileCfg.port ?? 3456;
  const headers: Record<string, string> = {};
  if (process.env['DARIO_API_KEY']) headers['x-api-key'] = process.env['DARIO_API_KEY']!;
  let payload: { accounts?: LiveCodexSeat[] } | null = null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/codex`, { headers, signal: AbortSignal.timeout(3000) });
    if (res.ok) payload = await res.json() as { accounts?: LiveCodexSeat[] };
    else console.log(`  (proxy on http://127.0.0.1:${port} answered ${res.status} to /codex — showing the on-disk listing)`);
  } catch (err) {
    console.log(`  (no proxy on http://127.0.0.1:${port}: ${err instanceof Error ? err.message : String(err)} — showing the on-disk listing)`);
  }
  if (!payload || !Array.isArray(payload.accounts)) return false;
  for (const line of formatLiveCodexListing(payload.accounts, port)) console.log(line);
  return true;
}

async function accountsListLive(): Promise<boolean> {
  const { loadConfig } = await import('./config-file.js');
  const fileCfg = loadConfig().config;
  const portArg = args.find(a => a.startsWith('--port='));
  const port = (portArg ? parseInt(portArg.split('=')[1]!, 10) : undefined)
    ?? (process.env['DARIO_PORT'] ? parseInt(process.env['DARIO_PORT']!, 10) : undefined)
    ?? fileCfg.port ?? 3456;
  const headers: Record<string, string> = {};
  if (process.env['DARIO_API_KEY']) headers['x-api-key'] = process.env['DARIO_API_KEY']!;
  let payload: LivePayload | null = null;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/accounts`, { headers, signal: AbortSignal.timeout(3000) });
    if (res.ok) payload = await res.json() as LivePayload;
    else console.log(`  (proxy on http://127.0.0.1:${port} answered ${res.status} to /accounts — showing the on-disk listing)`);
  } catch (err) {
    console.log(`  (no proxy on http://127.0.0.1:${port}: ${err instanceof Error ? err.message : String(err)} — showing the on-disk listing)`);
  }
  if (!payload || payload.mode !== 'pool' || !Array.isArray(payload.accounts)) return false;
  for (const line of formatLiveAccountsListing(payload, port, Date.now())) console.log(line);
  return true;
}

async function accounts() {
  const sub = args[1];

  if ((!sub || sub === 'list') && args.includes('--live')) {
    if (await accountsListLive()) return;
  }

  if (!sub || sub === 'list') {
    const aliases = await listAccountAliases();
    console.log('');
    console.log('  dario — Accounts');
    console.log('  ────────────────');
    console.log('');
    if (aliases.length === 0) {
      console.log('  No accounts in the pool yet.');
      console.log('');
      console.log('  The pool is the one credential model (v5.0): `dario login`');
      console.log('  is a pool of one, materialized as the `login` account. Add');
      console.log('  more to load-balance across subscriptions:');
      console.log('    dario accounts add <alias>');
      console.log('');
      console.log('  If you have run `dario login` but see this, its credentials');
      console.log('  materialize into the pool on the next `dario login` or');
      console.log('  `dario proxy`.');
      console.log('');
      return;
    }

    const loaded = await loadAllAccounts();
    const now = Date.now();
    console.log(`  Pool of ${aliases.length} (${aliases.length === 1 ? '1 account' : aliases.length + ' accounts'})`);
    {
      const { loadConfig } = await import('./config-file.js');
      const routing = configuredPoolRouting(loadConfig().config.pool);
      console.log(`  Routing: ${describePoolStrategy(routing.strategy, routing.headroomFloor, routing.overrides)}`);
    }
    if (aliases.length === 1) {
      console.log('  (A pool of one — add another with `dario accounts add <alias>` to load-balance.)');
    }
    console.log('');
    for (const a of loaded) {
      const msLeft = Math.max(0, a.expiresAt - now);
      const hours = Math.floor(msLeft / 3600000);
      const mins = Math.floor((msLeft % 3600000) / 60000);
      const expiry = msLeft > 0 ? `${hours}h ${mins}m` : 'expired';
      console.log(`    ${a.alias.padEnd(20)} token expires in ${expiry}`);
      console.log(`    ${''.padEnd(20)} ${describeGrantAge(grantAge(a.grantedAt, now))}`);
    }
    console.log('');
    return;
  }

  if (sub === 'add') {
    // The name is the first word after `add` that is not a flag, so flags can come before or after it.
    const alias = args.slice(2).find((a) => !a.startsWith('-'));
    // Sign an existing seat in again in place (dario#2019): its alias and client
    // identity stay, and the stored credentials are replaced only by a completed
    // sign-in to the same Claude account.
    const reauth = args.includes('--force-reauth');
    if (!alias) {
      console.error('');
      console.error('  Usage: dario accounts add <alias> [--manual] [--force-reauth]');
      console.error('');
      console.error('  <alias> is any label you want for the account (e.g. "work", "personal").');
      console.error('');
      process.exit(1);
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(alias)) {
      console.error('[dario] Invalid alias. Use letters, numbers, dot, underscore, dash only.');
      process.exit(1);
    }
    const existing = await listAccountAliases();
    const stored = reauth ? await loadAccount(alias) : null;
    if (reauth && isLoginSeatAlias(alias)) {
      console.error(`[dario] The "${alias}" seat is signed in again with \`dario login --force-reauth\`.`);
      process.exit(1);
    }
    if (reauth && !stored) {
      console.error(`[dario] No account "${alias}" to sign in again. Add it with \`dario accounts add ${alias}\`.`);
      process.exit(1);
    }
    // Where the file system folds case `work` opens the seat listed as `Work`; the sign-in again takes the listed name.
    if (reauth && !existing.includes(alias)) {
      const listedAs = existing.find((a) => a.toLowerCase() === alias.toLowerCase()) ?? alias;
      console.error(`[dario] Account "${alias}" is listed as "${listedAs}". Sign it in again with \`dario accounts add ${listedAs} --force-reauth\`.`);
      process.exit(1);
    }
    if (!reauth && existing.includes(alias)) {
      const again = isLoginSeatAlias(alias) ? 'dario login --force-reauth' : `dario accounts add ${alias} --force-reauth`;
      console.error(`[dario] Account "${alias}" already exists. Sign it in again with \`${again}\`, or remove it with \`dario accounts remove ${alias}\`.`);
      process.exit(1);
    }

    // If the user has `dario login` credentials on disk or in the keychain
    // and the pool is empty, migrate those credentials into the pool first.
    // Otherwise the new account alone activates pool routing (#618) and the
    // login account is orphaned from it until the user figures out they
    // have to re-`accounts add` it.
    // Skip silently when the user explicitly picks the reserved alias —
    // their intent wins, they can run `accounts add` again for the login
    // migration under a different alias.
    if (!reauth && existing.length === 0 && alias !== MIGRATED_LOGIN_ALIAS) {
      const migrated = await ensureLoginCredentialsInPool();
      if (migrated) {
        console.log('');
        console.log(`  Migrated your existing \`dario login\` account into the pool as "${migrated}".`);
        console.log(`  (It keeps serving alongside "${alias}" once pool routing takes over.)`);
      }
    }

    const manualAccountFlag = args.includes('--manual') || args.includes('--headless');
    // --from-keychain[=<target>] imports an existing Claude Code keychain
    // entry instead of running OAuth. Bare flag uses the only/first match;
    // --from-keychain=<target> picks a specific entry by its platform-
    // specific identifier (Linux account, Windows TargetName). See
    // askalf/dario#237.
    const keychainArg = args.find(a => a === '--from-keychain' || a === '--from-cc' || a.startsWith('--from-keychain=') || a.startsWith('--from-cc='));
    const fromKeychain = keychainArg !== undefined;
    const keychainTarget = keychainArg && keychainArg.includes('=') ? keychainArg.split('=', 2)[1] : undefined;
    if (fromKeychain && manualAccountFlag) {
      console.error('');
      console.error('  --from-keychain and --manual are mutually exclusive (one skips OAuth, the other does it manually).');
      console.error('');
      process.exit(1);
    }
    if (fromKeychain && reauth) {
      console.error('');
      console.error('  --force-reauth runs a sign-in, and --from-keychain imports one instead of signing in; use one of them.');
      console.error('');
      process.exit(1);
    }

    console.log('');
    if (reauth) {
      console.log(`  Signing account "${alias}" in again${manualAccountFlag ? ' (manual / headless flow)' : ''}. Its stored credentials are`);
      console.log('  kept until the new sign-in completes, and only replaced by the same Claude account.');
    } else {
      console.log(`  Adding account "${alias}" to the pool${manualAccountFlag ? ' (manual / headless flow)' : fromKeychain ? ' (importing from OS keychain)' : ''}...`);
    }
    console.log('');

    // Mirror the heuristic that `dario login` uses: if the user didn't
    // explicitly pick `--manual` AND we detect SSH / container / no-DISPLAY,
    // print a hint before opening the browser. Doesn't auto-flip — false
    // positives are more annoying than false negatives — but the hint keeps
    // users from waiting for a browser redirect that can't land. Skip the
    // hint entirely when --from-keychain is set since no browser is opened.
    if (!manualAccountFlag && !fromKeychain) {
      const reason = detectHeadlessEnvironment();
      if (reason) {
        console.log(`  Note: ${reason}. If the browser redirect doesn't land,`);
        console.log(`  re-run with: dario accounts add ${alias} --manual${reauth ? ' --force-reauth' : ''}`);
        console.log('');
      }
    }

    try {
      const creds = fromKeychain
        ? await addAccountFromKeychain(alias, keychainTarget)
        : manualAccountFlag
          ? await addAccountViaManualOAuth(alias, { reauth })
          : await addAccountViaOAuth(alias, { reauth });
      const minutes = Math.round((creds.expiresAt - Date.now()) / 60000);
      console.log('');
      if (reauth) {
        console.log(`  Signed account "${creds.alias}" in again.`);
        if (!stored?.accountId) {
          console.log('  (The seat was stored before dario recorded its Claude account, so the two could not be compared.)');
        }
        console.log(`  Token expires in ${minutes} minutes (auto-refreshes in the background).`);
        console.log('  Restart `dario proxy` if it is running, so it serves the seat on the new sign-in.');
        console.log('');
        return;
      }
      console.log(`  Account "${alias}" added.`);
      console.log(`  Token expires in ${minutes} minutes (auto-refreshes in the background).`);
      const total = (await listAccountAliases()).length;
      console.log('');
      if (total >= 2) {
        console.log('  Pool mode is now active. Restart `dario proxy` to pick up the new account.');
      } else {
        console.log('  `dario proxy` serves this account directly — no `dario login` needed.');
        console.log('  (Restart the proxy if it is already running.)');
        console.log('');
        console.log('  Add more accounts to load-balance across subscriptions:');
        console.log('    dario accounts add <another-alias>');
      }
      console.log('');
    } catch (err) {
      if (err instanceof AccountReauthMismatchError) {
        const held = maskEmail(err.heldEmail);
        const signedIn = maskEmail(err.signedInEmail);
        console.error('');
        console.error(`  ${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.`);
        if (held && signedIn) console.error(`  It holds ${held}; the sign-in was for ${signedIn}.`);
        console.error(`  Sign in with the account it holds, or, to put another account under "${alias}",`);
        console.error(`  run \`dario accounts remove ${alias}\`, then \`dario accounts add ${alias}\`.`);
        console.error('');
        process.exit(1);
      }
      if (err instanceof AccountReauthUnconfirmedError) {
        const held = maskEmail(err.heldEmail);
        console.error('');
        console.error(`  ${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}${held ? ` (${held})` : ''}.`);
        console.error(`  Try \`dario accounts add ${alias} --force-reauth\` again in a moment.`);
        console.error('');
        process.exit(1);
      }
      // KeychainImportError carries structured kind+candidates so we can
      // render a targeted next step without parsing the message.
      if (err instanceof KeychainImportError) {
        console.error('');
        console.error(`  Failed to add account: ${err.message}`);
        if (err.kind === 'ambiguous' && err.candidates.length > 0) {
          console.error('');
          console.error('  Available keychain entries:');
          for (const t of err.candidates) console.error(`    --from-keychain="${t}"`);
        } else if (err.kind === 'no-match' && err.candidates.length > 0) {
          console.error('');
          console.error('  Available keychain entries:');
          for (const t of err.candidates) console.error(`    --from-keychain="${t}"`);
        }
        console.error('');
        process.exit(1);
      }
      const msg = sanitizeError(err);
      console.error('');
      console.error(`  Failed to ${reauth ? `sign account "${alias}" in again` : 'add account'}: ${msg}`);
      // Targeted hint for callback-server failures — same heuristic as
      // `dario login`. Auto flow can fail on EADDRINUSE (port already
      // bound), SSH-tunnel mismatch, or the browser timing out before
      // the user signs in. `--manual` works in all of those cases.
      if (!manualAccountFlag && !fromKeychain && /callback server|EADDRINUSE|bind|timed out|did not receive/i.test(msg)) {
        console.error(`  Hint: try \`dario accounts add ${alias} --manual${reauth ? ' --force-reauth' : ''}\` for headless / container setups.`);
      }
      console.error('');
      process.exit(1);
    }
    return;
  }

  if (sub === 'check') {
    // Read-only, in-place seat probe: one tiny request per model, pinned to
    // the seat (x-dario-account, admin-token gated), through the RUNNING proxy.
    // Nothing is copied and nothing is restarted; the upstream status is the
    // verdict, because a pinned request never fails over.
    const alias = args[2];
    if (!alias) {
      console.error('');
      console.error('  Usage: dario accounts check <alias> [--models=a,b,c] [--port=N]');
      console.error('');
      process.exit(1);
    }
    const modelsArg = args.find(a => a.startsWith('--models='));
    const models = (modelsArg ? modelsArg.slice('--models='.length) : 'claude-haiku-4-5,claude-sonnet-5-6,claude-opus-5-6')
      .split(',').map(m => m.trim()).filter(Boolean);
    const { loadConfig } = await import('./config-file.js');
    const fileCfg = loadConfig().config;
    const portArg = args.find(a => a.startsWith('--port='));
    const port = (portArg ? parseInt(portArg.split('=')[1]!, 10) : undefined)
      ?? (process.env['DARIO_PORT'] ? parseInt(process.env['DARIO_PORT']!, 10) : undefined)
      ?? fileCfg.port ?? 3456;
    const apiKey = process.env['DARIO_API_KEY'];
    const adminToken = process.env['DARIO_ADMIN_TOKEN'] || apiKey;
    if (!adminToken) {
      console.error('[dario] accounts check needs DARIO_ADMIN_TOKEN (or DARIO_API_KEY) in the environment, and the proxy running with DARIO_ADMIN=1.');
      process.exit(1);
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-dario-account': alias,
      'x-dario-admin-token': adminToken,
    };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    console.log('');
    console.log(`  dario — seat check: ${alias} via http://127.0.0.1:${port} (pinned, no failover)`);
    console.log('');
    let failed = 0;
    for (const model of models) {
      let line: string;
      try {
        const resp = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
          method: 'POST', headers,
          body: JSON.stringify({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply with the single word PONG.' }] }),
        });
        const text = await resp.text();
        let detail = '';
        try {
          const j = JSON.parse(text) as { model?: string; error?: { type?: string; message?: string } };
          detail = resp.ok ? (j.model ?? '') : `${j.error?.type ?? ''} ${(j.error?.message ?? '').slice(0, 120)}`.trim();
        } catch { detail = text.slice(0, 120); }
        if (!resp.ok) failed++;
        line = `    ${model.padEnd(24)} HTTP ${resp.status}  ${detail}`;
      } catch (err) {
        failed++;
        line = `    ${model.padEnd(24)} FAIL  ${(err as Error).message}`;
      }
      console.log(line);
    }
    console.log('');
    console.log(failed === 0 ? `  seat "${alias}" serves every model listed.` : `  ${failed}/${models.length} failed on seat "${alias}" — a 401 means its credential or identity, a 429 its window; neither was masked by a peer or the Codex leg.`);
    console.log('');
    process.exit(failed === 0 ? 0 : 1);
  }

  if (sub === 'remove' || sub === 'rm') {
    const alias = args[2];
    if (!alias) {
      console.error('');
      console.error('  Usage: dario accounts remove <alias>');
      console.error('');
      process.exit(1);
    }
    // With the shared account registry on, the removal is published before
    // the file goes: the running proxy's next sync, and every replica's,
    // would otherwise push the account back from its own copy.
    const lockUrl = process.env['DARIO_REFRESH_LOCK_URL'];
    if (poolSharedAccountsEnabled() && lockUrl) {
      if (!(await loadAccount(alias))) {
        console.error(`[dario] No account "${alias}" found.`);
        process.exit(1);
      }
      await removeEverywhereOrExit('Account', lockUrl, alias, removeAccountEverywhere);
      return;
    }
    const ok = await removeAccount(alias);
    if (ok) {
      console.log(`[dario] Account "${alias}" removed.`);
    } else {
      console.error(`[dario] No account "${alias}" found.`);
      process.exit(1);
    }
    return;
  }

  if (sub === 'identity') {
    await runAccountsIdentity(args);
    return;
  }

  console.error(`[dario] Unknown accounts subcommand: ${sub}`);
  console.error('Usage: dario accounts [list|add <alias>|check <alias>|remove <alias>|identity [--fresh <alias>...|--all]]');
  process.exit(1);
}

/**
 * The "altman" engine (dario#1009) — a Codex/ChatGPT-subscription account
 * pool, structurally parallel to `accounts()` above but for a fully
 * separate provider. Manual-paste only (no localhost callback server):
 * simpler, and matches the flow OpenAI's own `codex` CLI already trains
 * users on. Accounts added here serve /v1/chat/completions requests naming a
 * model the ChatGPT backend lists for them — see codex-backend.ts.
 */
async function codex() {
  const sub = args[1];

  if ((!sub || sub === 'list') && args.includes('--live')) {
    if (await codexListLive()) return;
  }

  if (!sub || sub === 'list') {
    const aliases = await listCodexAccountAliases();
    console.log('');
    console.log('  dario — Codex accounts (altman engine)');
    console.log('  ───────────────────────────────────────');
    console.log('');
    if (aliases.length === 0) {
      console.log('  No Codex accounts yet.');
      console.log('    dario codex add <alias>');
      console.log('');
      return;
    }
    const loaded = await loadAllCodexAccounts();
    const paused = await pausedCodexSeats();
    const now = Date.now();
    console.log(`  ${aliases.length} account${aliases.length === 1 ? '' : 's'}`);
    console.log('');
    for (const a of loaded) {
      const msLeft = Math.max(0, a.expiresAt - now);
      const mins = Math.floor(msLeft / 60000);
      const expiry = msLeft > 0 ? `${mins}m` : 'expired';
      console.log(`    ${a.alias.padEnd(20)} token expires in ${expiry}${paused.has(a.alias) ? ', paused' : ''}`);
    }
    console.log('');
    console.log('  (what the proxy will do with each seat — cooling, refresh refused — is `dario codex list --live` on a running proxy)');
    console.log('');
    return;
  }

  if (sub === 'add') {
    // The name is the first word after `add` that is not a flag, so --force-reauth can come before or after it.
    const alias = args.slice(2).find((a) => !a.startsWith('-'));
    // Sign an existing seat in again in place (dario#2019): its alias stays, and
    // the stored credentials are replaced only by a completed sign-in to the same
    // ChatGPT account.
    const reauth = args.includes('--force-reauth');
    if (!alias) {
      console.error('');
      console.error('  Usage: dario codex add <alias> [--force-reauth]');
      console.error('');
      process.exit(1);
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(alias)) {
      console.error('[dario] Invalid alias. Use letters, numbers, dot, underscore, dash only.');
      process.exit(1);
    }
    const stored = reauth ? await loadCodexAccount(alias) : null;
    if (reauth && !stored) {
      console.error(`[dario] No Codex account "${alias}" to sign in again. Add it with \`dario codex add ${alias}\`.`);
      process.exit(1);
    }
    const listedCodex = await listCodexAccountAliases();
    // Where the file system folds case `work` opens the seat listed as `Work`; the sign-in again takes the listed name.
    if (reauth && !listedCodex.includes(alias)) {
      const listedAs = listedCodex.find((a) => a.toLowerCase() === alias.toLowerCase()) ?? alias;
      console.error(`[dario] Codex account "${alias}" is listed as "${listedAs}". Sign it in again with \`dario codex add ${listedAs} --force-reauth\`.`);
      process.exit(1);
    }
    if (!reauth && listedCodex.includes(alias)) {
      console.error(`[dario] Codex account "${alias}" already exists. Sign it in again with \`dario codex add ${alias} --force-reauth\`, or remove it with \`dario codex remove ${alias}\`.`);
      process.exit(1);
    }

    const { authorizeUrl, codeVerifier, state } = await startAddCodexAccount(alias);
    if (reauth) {
      console.log('');
      console.log(`  Signing Codex account "${alias}" in again. Its stored credentials are kept`);
      console.log('  until the new sign-in completes, and only replaced by the same ChatGPT account.');
    }
    console.log('');
    console.log('  Open this URL and log in with your ChatGPT Plus/Pro account.');
    console.log('  The browser will land on a localhost page that does not load —');
    console.log('  that is expected. Copy the whole address bar and paste it here:');
    console.log('');
    console.log(`  ${authorizeUrl}`);
    console.log('');
    const pasted = await readLineFromStdin('  Redirect URL (or code): ');
    const { code, state: pastedState } = parseCodexManualPaste(pasted);
    if (!code) {
      console.error('[dario] No code found in what you pasted.');
      process.exit(1);
    }
    // The state parameter is what ties this paste to the URL printed above.
    // It was parsed and then discarded, which made the CSRF guard the OAuth
    // flow carries decorative: a redirect from some other authorize request
    // would have been accepted and stored. A paste with no state at all (a
    // bare code — accepted shape #3) can't be checked and is left alone.
    if (pastedState !== null && pastedState !== state) {
      console.error('[dario] The pasted redirect does not match this login attempt (state mismatch).');
      console.error('        Start over with `dario codex add ' + alias + (reauth ? ' --force-reauth' : '') + '` and paste the URL from THAT browser tab.');
      process.exit(1);
    }
    try {
      const creds = await completeAddCodexAccount(alias, code, codeVerifier, { reauth });
      console.log('');
      if (reauth) {
        console.log(`  Signed Codex account "${creds.alias}" in again.`);
        // A seat whose stored token names nothing took the sign-in unchecked; say so.
        if (compareCodexIdentity(stored?.idToken, creds.idToken) === 'uncompared') {
          console.log('  (The stored sign-in did not name its ChatGPT account or user, so the two could not be compared.)');
        }
        console.log('  A proxy that is already running uses it on the seat\'s next request —');
        console.log('  no restart needed.');
      } else {
        console.log(`  Added Codex account "${alias}".`);
        console.log('  A proxy that is already running picks it up within ~30s —');
        console.log('  no restart needed (dario#1138).');
      }
      console.log('');
    } catch (err) {
      if (err instanceof CodexReauthUnconfirmedError) {
        console.error(`[dario] ${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.`);
        console.error(`        Try \`dario codex add ${alias} --force-reauth\` again.`);
        process.exit(1);
      }
      if (err instanceof CodexReauthAccountMismatchError) {
        console.error(`[dario] ${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.`);
        console.error(`        Sign in with the ChatGPT account it holds, or, to put another account under "${alias}",`);
        console.error(`        run \`dario codex remove ${alias}\`, then \`dario codex add ${alias}\`.`);
        process.exit(1);
      }
      console.error(`[dario] Failed to ${reauth ? 'sign in Codex account again' : 'add Codex account'}: ${(err as Error).message}`);
      process.exit(1);
    }
    return;
  }

  if (sub === 'remove' || sub === 'rm') {
    const alias = args[2];
    if (!alias) {
      console.error('');
      console.error('  Usage: dario codex remove <alias>');
      console.error('');
      process.exit(1);
    }
    // As in `dario accounts remove`: the removal is published before the file
    // goes, or a replica's next sync pushes the seat back from its own copy.
    const lockUrl = process.env['DARIO_REFRESH_LOCK_URL'];
    if (poolSharedAccountsEnabled() && lockUrl) {
      if (!(await loadCodexAccount(alias))) {
        console.error(`[dario] No Codex account "${alias}" found.`);
        process.exit(1);
      }
      await removeEverywhereOrExit('Codex account', lockUrl, alias, removeCodexAccountEverywhere);
      return;
    }
    const ok = await removeCodexAccount(alias);
    if (ok) {
      console.log(`[dario] Codex account "${alias}" removed.`);
    } else {
      console.error(`[dario] No Codex account "${alias}" found.`);
      process.exit(1);
    }
    return;
  }

  if (sub === 'pause' || sub === 'resume') {
    const alias = args[2];
    if (!alias) {
      console.error('');
      console.error(`  Usage: dario codex ${sub} <alias>`);
      console.error('');
      process.exit(1);
    }
    const result = await setCodexSeatPaused(alias, sub === 'pause');
    if (!result.found) {
      console.error(`[dario] No Codex account "${alias}" found.${result.listedAs ? ` It is listed as "${result.listedAs}".` : ''}`);
      process.exit(1);
    }
    if (!result.changed) {
      console.log(`[dario] Codex account "${alias}" is ${sub === 'pause' ? 'already paused' : 'not paused'}.`);
    } else if (sub === 'pause') {
      console.log(`[dario] Codex account "${alias}" paused. It gets no new request until \`dario codex resume ${alias}\`; its sign-in is kept.`);
    } else {
      console.log(`[dario] Codex account "${alias}" resumed. A running proxy uses it again from the next request.`);
    }
    return;
  }

  console.error(`[dario] Unknown codex subcommand: ${sub}`);
  console.error('Usage: dario codex [list|add <alias>|remove <alias>|pause <alias>|resume <alias>]');
  process.exit(1);
}

/**
 * Grok subscription accounts (a paid Grok plan, Plus or higher): list, add, remove.
 * Sign-in is xAI's device-code flow: approve a short code in a browser on any
 * device, with no redirect to paste back. Served on /v1/chat/completions.
 */
async function grok() {
  const sub = args[1];

  // A store that cannot be listed is reported, not shown as empty.
  const storedAliases = (): Promise<string[]> => listGrokAccountAliases().catch((err: unknown) => {
    console.error(`[dario] The Grok account store could not be read: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });

  if (!sub || sub === 'list') {
    const aliases = await storedAliases();
    console.log('');
    console.log('  dario — Grok accounts');
    console.log('  ─────────────────────');
    console.log('');
    if (aliases.length === 0) {
      console.log('  No Grok accounts yet.');
      console.log('    dario add grok');
      console.log('');
      return;
    }
    const now = Date.now();
    for (const [i, alias] of aliases.entries()) {
      const a = await loadGrokAccount(alias);
      const mins = a ? Math.floor(Math.max(0, a.expiresAt - now) / 60000) : 0;
      const state = !a ? 'unreadable' : mins > 0 ? `token expires in ${mins}m` : 'token expired (refreshed on the next request)';
      console.log(`    ${alias.padEnd(20)} ${state}${i === 0 ? '   (serves requests)' : ''}`);
    }
    console.log('');
    return;
  }

  if (sub === 'add') {
    const alias = args[2];
    if (!alias || !isValidGrokAlias(alias)) {
      console.error('');
      console.error('  Usage: dario grok add <alias>   (letters, numbers, dot, underscore, dash)');
      console.error('');
      process.exit(1);
    }
    if ((await storedAliases()).includes(alias)) {
      console.error(`[dario] Grok account "${alias}" already exists. Remove it first with \`dario grok remove ${alias}\`.`);
      process.exit(1);
    }
    try {
      const device = await requestGrokDeviceCode();
      console.log('');
      console.log('  Open this URL on any device and sign in with the account that holds');
      console.log('  your Grok plan (Plus or higher):');
      console.log('');
      console.log(`  ${device.verificationUrl}`);
      console.log('');
      console.log(`  Code: ${device.userCode}`);
      console.log('');
      console.log('  Waiting for approval...');
      await addGrokAccount(alias, await pollGrokDeviceToken(device));
      console.log('');
      console.log(`  Added Grok account "${alias}".`);
      const [serving] = await storedAliases();
      if (serving === alias) {
        console.log('  A running proxy serves it from the next request: name a grok-* model');
        console.log('  on /v1/chat/completions.');
      } else {
        console.log(`  Requests keep using "${serving}", the first account by name.`);
      }
      console.log('');
    } catch (err) {
      console.error(`[dario] Failed to add Grok account: ${(err as Error).message}`);
      process.exit(1);
    }
    return;
  }

  if (sub === 'remove' || sub === 'rm') {
    const alias = args[2];
    if (!alias) {
      console.error('');
      console.error('  Usage: dario grok remove <alias>');
      console.error('');
      process.exit(1);
    }
    // A lock that stays held (another dario writing the account, or one stopped while it was) is
    // thrown, as is a file system error other than there being no such file.
    const removed = await removeGrokAccount(alias).catch((err: unknown) => {
      console.error(`[dario] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
    if (removed) {
      console.log(`[dario] Grok account "${alias}" removed.`);
    } else {
      console.error(`[dario] No Grok account "${alias}" found.`);
      process.exit(1);
    }
    return;
  }

  console.error(`[dario] Unknown grok subcommand: ${sub}`);
  console.error('Usage: dario grok [list|add <alias>|remove <alias>]');
  process.exit(1);
}

/** What `dario antigravity add` prints before anything else, and all it prints without --accept-risk. */
const ANTIGRAVITY_WARNING = [
  '',
  '  ==================================================================',
  '   WARNING: THIS BREAKS GOOGLE\'S ANTIGRAVITY TERMS',
  '  ==================================================================',
  '',
  '   Google\'s terms for Antigravity prohibit, by name, using an',
  '   Antigravity sign-in in other software, and using Antigravity as',
  '   a model proxy for another tool. This command does both.',
  '',
  '   Google suspends accounts for it. Expect to lose Antigravity on',
  '   the account you sign in with. Do not sign in with an account',
  '   you cannot afford to have suspended.',
  '',
  '   dario presents itself to Google as the Antigravity app. Google',
  '   has not approved that, and it can stop working at any time.',
  '',
  '   A Gemini API key reaches Google\'s Gemini models through',
  '   `dario backend add` and breaks no terms. It does not reach',
  '   the other models an Antigravity account lists.',
  '',
  '   Read docs/antigravity.md first.',
  '',
];

/**
 * Antigravity accounts: list, add, remove. Google's terms prohibit this use,
 * so `add` prints ANTIGRAVITY_WARNING and goes no further without
 * --accept-risk. Sign-in is a Google OAuth URL whose redirect is pasted back,
 * as with `dario codex add`. Served on /v1/chat/completions under the
 * `antigravity:` model prefix.
 */
async function antigravity() {
  const sub = args[1];

  // A store that cannot be listed is reported, not shown as empty.
  const storedAliases = (): Promise<string[]> => listAntigravityAccountAliases().catch((err: unknown) => {
    console.error(`[dario] The Antigravity account store could not be read: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });

  if (!sub || sub === 'list') {
    const aliases = await storedAliases();
    console.log('');
    console.log('  dario — Antigravity accounts');
    console.log('  ────────────────────────────');
    console.log('');
    if (aliases.length === 0) {
      console.log('  No Antigravity accounts.');
      console.log('');
      return;
    }
    const now = Date.now();
    for (const [i, alias] of aliases.entries()) {
      const a = await loadAntigravityAccount(alias);
      const mins = a ? Math.floor(Math.max(0, a.expiresAt - now) / 60000) : 0;
      const state = !a ? 'unreadable' : mins > 0 ? `token expires in ${mins}m` : 'token expired (refreshed on the next request)';
      console.log(`    ${alias.padEnd(20)} ${state}${i === 0 ? '   (serves requests)' : ''}`);
    }
    console.log('');
    console.log('  Google\'s terms prohibit serving these through dario; see docs/antigravity.md.');
    console.log('');
    return;
  }

  if (sub === 'add') {
    // The name is the first word after `add` that is not a flag, so --accept-risk can come before or after it.
    const alias = args.slice(2).find((a) => !a.startsWith('-'));
    if (!alias || !isValidAntigravityAlias(alias)) {
      console.error('');
      console.error('  Usage: dario antigravity add <alias> --accept-risk   (letters, numbers, dot, underscore, dash)');
      console.error('');
      process.exit(1);
    }
    for (const line of ANTIGRAVITY_WARNING) console.error(line);
    if (!args.includes('--accept-risk')) {
      console.error('   Nothing was done. To go ahead anyway:');
      console.error(`     dario add antigravity ${alias} --accept-risk`);
      console.error('');
      process.exit(1);
    }
    // Google's token endpoint wants the Antigravity app's OAuth client secret. dario does not ship it.
    const clientSecret = process.env.DARIO_ANTIGRAVITY_CLIENT_SECRET ?? '';
    if (!clientSecret) {
      console.error('[dario] The sign-in needs the Antigravity app\'s OAuth client secret, which dario does not ship.');
      console.error('        Set DARIO_ANTIGRAVITY_CLIENT_SECRET to it and run this again; see docs/antigravity.md.');
      process.exit(1);
    }
    if ((await storedAliases()).includes(alias)) {
      console.error(`[dario] Antigravity account "${alias}" already exists. Remove it first with \`dario antigravity remove ${alias}\`.`);
      process.exit(1);
    }
    const { authorizeUrl, codeVerifier, state } = startAntigravitySignIn();
    console.log('  Open this URL and sign in with the Google account that has Antigravity.');
    console.log('  The browser will land on a localhost page that does not load;');
    console.log('  that is expected. Copy the whole address bar and paste it here:');
    console.log('');
    console.log(`  ${authorizeUrl}`);
    console.log('');
    const pasted = await readLineFromStdin('  Redirect URL (or code): ');
    const { code, state: pastedState } = parseCodexManualPaste(pasted);
    if (!code) {
      console.error('[dario] No code found in what you pasted.');
      process.exit(1);
    }
    // The state ties the paste to the URL printed above. A bare code carries none and cannot be checked.
    if (pastedState !== null && pastedState !== state) {
      console.error('[dario] The pasted redirect does not match this sign-in (state mismatch).');
      console.error(`        Start over with \`dario add antigravity ${alias} --accept-risk\` and paste the URL from that browser tab.`);
      process.exit(1);
    }
    try {
      const tokens = await exchangeAntigravityCode(code, codeVerifier, clientSecret);
      const projectId = await loadAntigravityProject(tokens.accessToken);
      if (!projectId) {
        console.error('[dario] Google has not set this account up for Antigravity yet. Open the Antigravity app once');
        console.error('        with this account, then run this command again. Nothing was stored.');
        process.exit(1);
      }
      await addAntigravityAccount(alias, tokens, projectId, ANTIGRAVITY_CLIENT_ID, clientSecret);
      console.log('');
      console.log(`  Added Antigravity account "${alias}".`);
      const [serving] = await storedAliases();
      if (serving === alias) {
        console.log('  A running proxy serves it from the next request: put antigravity: before');
        console.log('  the model name on /v1/chat/completions, as in antigravity:gemini-3-flash.');
      } else {
        console.log(`  Requests keep using "${serving}", the first account by name.`);
      }
      console.log('');
    } catch (err) {
      console.error(`[dario] Failed to add Antigravity account: ${(err as Error).message}`);
      process.exit(1);
    }
    return;
  }

  if (sub === 'remove' || sub === 'rm') {
    const alias = args[2];
    if (!alias) {
      console.error('');
      console.error('  Usage: dario antigravity remove <alias>');
      console.error('');
      process.exit(1);
    }
    // A lock that stays held (another dario writing the account, or one stopped while it was) is
    // thrown, as is a file system error other than there being no such file.
    const removed = await removeAntigravityAccount(alias).catch((err: unknown) => {
      console.error(`[dario] ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    });
    if (removed) {
      console.log(`[dario] Antigravity account "${alias}" removed.`);
    } else {
      console.error(`[dario] No Antigravity account "${alias}" found.`);
      process.exit(1);
    }
    return;
  }

  console.error(`[dario] Unknown antigravity subcommand: ${sub}`);
  console.error('Usage: dario antigravity [list|add <alias> --accept-risk|remove <alias>]');
  process.exit(1);
}

/** How a request reaches one of several saved backends, for `dario backend list` and `add`. */
function severalBackendsLines(all: BackendCredentials[]): string[] {
  const bare = backendForPrefix('openai', all);
  return [
    `A request names its backend before the model, as in ${all.find((b) => !RESERVED_PREFIXES.has(b.name.toLowerCase()))?.name ?? 'name'}:<model>.`,
    bare ? `gpt-* names without a prefix go to ${bare.name}.` : 'gpt-* names without a prefix are refused: that takes exactly one saved backend that is OpenAI.',
  ];
}

/** What a saved backend charges, for `dario backend list`: one line for each price, or where its price comes from. */
function backendPriceLines(b: BackendCredentials): string[] {
  const saved = Object.entries(b.prices ?? {}).map(([model, price]) => `${model === ANY_MODEL ? 'any other model' : model}: ${formatBackendPrice(price)}`);
  if (isOpenAIHost(b)) return [...saved, "OpenAI's list price"];
  if (reportsCost(b)) return [...saved, 'the cost it reports with each reply'];
  return saved.length > 0 ? saved : [`no price: dario backend price ${b.name} <in>/<out>, or free`];
}

async function backend() {
  const sub = args[1];

  if (!sub || sub === 'list') {
    const all = await listBackends();
    console.log('');
    console.log('  dario — Backends');
    console.log('  ────────────────');
    console.log('');
    if (all.length === 0) {
      console.log('  No secondary backends configured.');
      console.log('');
      console.log('  Dario\'s Claude subscription path runs unchanged. To add an');
      console.log('  OpenAI-compat backend (OpenAI, OpenRouter, Groq, local LiteLLM,');
      console.log('  etc.), run:');
      console.log('    dario backend add openai --key=sk-...');
      console.log('    dario backend add groq --key=gsk_... --base-url=https://api.groq.com/openai/v1');
      console.log('');
      return;
    }
    console.log(`  ${all.length} backend${all.length === 1 ? '' : 's'} configured`);
    console.log('');
    for (const b of all) {
      // Never emit any substring of the key itself — even partial
      // prefixes/suffixes (like "sk-proj-...a1b2") are leakage as
      // far as CodeQL's js/clear-text-logging rule is concerned, and
      // it's right: partial disclosure is still disclosure. Name and
      // baseUrl together are enough to identify a backend.
      console.log(`    ${b.name.padEnd(16)} ${b.provider.padEnd(10)} ${b.baseUrl.padEnd(40)} ***`);
      for (const line of backendPriceLines(b)) console.log(`      ${line}`);
    }
    if (all.length > 1) {
      console.log('');
      for (const line of severalBackendsLines(all)) console.log(`  ${line}`);
    }
    console.log('');
    return;
  }

  if (sub === 'add') {
    const name = args[2];
    if (!name || name.startsWith('--')) {
      console.error('');
      console.error('  Usage: dario backend add <name> --key=<api-key> [--base-url=<url>]');
      console.error('');
      console.error('  Examples:');
      for (const example of presetExamples()) console.error(`    ${example}`);
      console.error('');
      process.exit(1);
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(name)) {
      console.error('[dario] Invalid backend name. Use letters, numbers, dot, underscore, dash only.');
      process.exit(1);
    }

    const keyArg = args.find(a => a.startsWith('--key='));
    const baseUrlArg = args.find(a => a.startsWith('--base-url='));
    const apiKey = keyArg ? keyArg.split('=').slice(1).join('=') : '';
    const baseUrl = baseUrlArg ? baseUrlArg.split('=').slice(1).join('=') : defaultBackendBaseUrl(name);

    if (!apiKey) {
      console.error('[dario] --key=<api-key> is required.');
      process.exit(1);
    }

    // A new key for the same server keeps the prices set for it.
    const old = (await listBackends()).find((b) => b.name === name);
    const address = (url: unknown): string => String(url ?? '').trim().replace(/\/+$/, '');
    const before = old && address(old.baseUrl) === address(baseUrl) ? old : undefined;
    const creds: BackendCredentials = {
      provider: 'openai',  // v3.6.0: only openai-compat backends are supported
      name,
      apiKey,
      baseUrl,
      ...(before?.prices ? { prices: before.prices } : {}),
    };

    await saveBackend(creds);
    console.log('');
    console.log(`  Backend "${name}" added (openai-compat, ${baseUrl}).`);
    if (old?.prices && !before) console.log(`  Its prices were for ${old.baseUrl} and are gone. Set them again with \`dario backend price ${name}\`.`);
    const all = await listCompatBackends();
    if (all.length > 1) for (const line of severalBackendsLines(all)) console.log(`  ${line}`);
    console.log('  Restart \`dario proxy\` to pick up the new routing.');
    console.log('');
    if (RESERVED_PREFIXES.has(name.toLowerCase())) {
      console.error(`[dario] Warning: "${name}:" is one of dario's own prefixes, so it does not reach this backend. Save it under another name to reach it beside other backends.`);
      console.error('');
    }
    // The name has no base URL of its own and none was given, so OpenAI's was saved: a key for
    // any other provider now goes to OpenAI's host. The default is deprecated (STABILITY.md).
    if (!baseUrlArg && ownBaseUrl(name) === null) {
      console.error(`[dario] Warning: "${name}" has no base URL of its own, so OpenAI's was saved (${UNLISTED_BASE_URL}) and requests send this key there.`);
      console.error('[dario] If the key is for another provider, run the command again with --base-url=<url>.');
      const example = presetExample(name);
      if (example) console.error(`[dario]   ${example}`);
      console.error('[dario] Deprecated: the next major release requires --base-url for a name that has no base URL of its own.');
      console.error('');
    }
    return;
  }

  if (sub === 'price') {
    const given = args.slice(2);
    const words = given.filter((a) => !a.startsWith('--'));
    const models = given.filter((a) => a.startsWith('--model='));
    const clear = given.filter((a) => a === '--clear').length === 1;
    const asked = models[0]?.slice('--model='.length).trim() ?? ANY_MODEL;
    // dario shows a model after its backend's name (`groq:llama-3.3`), and the backend knows it without.
    const model = words[0] && asked.toLowerCase().startsWith(`${words[0].toLowerCase()}:`) ? asked.slice(words[0].length + 1) : asked;
    // A misspelled --model must not turn one model's price into every model's.
    const understood = given.length === words.length + models.length + (clear ? 1 : 0) && models.length < 2;
    const price = words[1] === undefined ? null : parseBackendPrice(words[1]);
    if (!understood || !words[0] || model === '' || clear === (price !== null) || words.length > (clear ? 1 : 2)) {
      console.error('');
      console.error('  Usage: dario backend price <name> <in>/<out>[/<cached in>] [--model=<id>]');
      console.error('         dario backend price <name> free [--model=<id>]');
      console.error('         dario backend price <name> --clear [--model=<id>]');
      console.error('');
      console.error('  USD per million tokens. Without --model it is the price of every model that has none of its own.');
      console.error('');
      console.error('    dario backend price groq 0.59/0.79 --model=llama-3.3-70b-versatile');
      console.error('    dario backend price desk free');
      console.error('');
      process.exit(1);
    }
    const set = await setBackendPrice(words[0], price, model);
    if (set === null) {
      console.error(`[dario] No backend "${words[0]}" found.`);
      process.exit(1);
    }
    if (clear && !set.had) {
      console.error(`[dario] ${words[0]} has no price for ${model === ANY_MODEL ? 'every other model' : `"${model}"`}, so there was none to forget. \`dario backend list\` shows what is saved.`);
      process.exit(1);
    }
    console.log(`[dario] ${words[0]}, ${model === ANY_MODEL ? 'every model without a price of its own' : model}: ${price ? formatBackendPrice(price) : 'no price'}.`);
    console.log('  Restart `dario proxy` to use it. Requests already in the ledger keep the cost they were filed with.');
    return;
  }

  if (sub === 'remove' || sub === 'rm') {
    const name = args[2];
    if (!name) {
      console.error('');
      console.error('  Usage: dario backend remove <name>');
      console.error('');
      process.exit(1);
    }
    const ok = await removeBackend(name);
    if (ok) {
      console.log(`[dario] Backend "${name}" removed.`);
    } else {
      console.error(`[dario] No backend "${name}" found.`);
      process.exit(1);
    }
    return;
  }

  console.error(`[dario] Unknown backend subcommand: ${sub}`);
  console.error('Usage: dario backend [list|add <name> --key=...|price <name> <in>/<out>|remove <name>]');
  process.exit(1);
}

/**
 * The default `dario --help` (and `dario --no-tui`): what a first run needs, on one screen. Every
 * command and flag is in FULL_HELP, behind `--help --all`; the short one names that at its end.
 */
export const SHORT_HELP = `
  dario: use your Claude or ChatGPT subscription as an API.

  Start:
    dario login --no-proxy   Sign in with your Claude Pro or Max plan.
                             Add --manual over SSH or with no browser here.
    dario proxy              Serve http://localhost:3456. Leave it running.
    dario add altman         Add your ChatGPT plan as a second seat.

  Point your tools at it, key \`dario\`:
    export ANTHROPIC_BASE_URL=http://localhost:3456 ANTHROPIC_API_KEY=dario
    export OPENAI_BASE_URL=http://localhost:3456/v1 OPENAI_API_KEY=dario

  Day to day:
    dario                    The live dashboard.
    dario status             Is the login healthy?
    dario accounts list      The seats in the pool.
    dario doctor             A paste-ready health report when something is off.
    dario upgrade            Install the latest release.

  Every command and flag: dario --help --all
  Docs: https://github.com/askalf/dario#readme
`;

/** The help `argv` asks for: the full reference with `--all`, else the short one. Pure, exported for tests. */
export function helpText(argv: readonly string[]): string {
  return argv.includes('--all') ? FULL_HELP : SHORT_HELP;
}

async function help() {
  console.log(helpText(args));
}

/** Every command and flag, `dario --help --all`. */
export const FULL_HELP = `
  dario: use your Claude or ChatGPT subscription as an API.

  Usage:
    dario login [--manual] [--no-proxy] [--force-reauth]
                             Detect credentials + start proxy (or run OAuth).
                             --manual (alias: --headless) for container / SSH
                             setups — prints an authorize URL and reads the
                             code you paste back instead of a local redirect.
                             --no-proxy stops after auth — do not start the
                             proxy (implied by --manual). Use this when the
                             proxy is already running in a separate process /
                             container so login doesn't collide on the port.
                             --force-reauth (alias: --force) ignores any
                             existing credentials and runs a fresh OAuth
                             flow — for when the refresh token is dead and
                             /health still reports access-token countdown.
    dario proxy [options]    Start the API proxy server. Flags only: a bare
                             word after "proxy" is an error, and "dario proxy
                             status" prints the report instead of starting.
    dario status             Check authentication status
    dario refresh            Force token refresh
    dario resume             Clear the overage-guard halt on a running proxy.
                             v4.1.0+. Idempotent: returns "no-op" if the
                             proxy isn't halted. Errors with a friendly hint
                             if no proxy is running on localhost:3456.
                             POSTs /admin/resume on the local proxy. (dario#288)
    dario logout             Remove saved credentials
    dario accounts list      List accounts in the multi-account pool
                             (--live: the running proxy's view — status,
                             window, 429s, organization, shared windows)
    dario accounts add NAME [--manual] [--from-keychain[=<target>]] [--force-reauth]
                             Add a new account to the pool (runs OAuth flow).
                             --manual (alias: --headless) prints an authorize
                             URL and reads the code you paste back — for
                             container / SSH / no-browser-on-this-machine
                             setups, or as the on-Windows escape hatch when
                             the URL dispatch chain truncates query params.
                             --from-keychain skips OAuth and imports an
                             existing Claude Code keychain entry on this
                             host. With no value: uses the only/first match
                             (errors with the candidate list if multiple
                             entries exist). With =<target>: picks a specific
                             entry by its platform identifier (Linux account
                             attribute, Windows TargetName).
                             --force-reauth signs an existing NAME in again
                             (not login: dario login --force-reauth)
                             in place, for a seat whose refresh token died:
                             same alias and client identity, and the stored
                             credentials are replaced only by a completed
                             sign-in to the same Claude account. Restart a
                             running proxy to serve the seat on it.
    dario accounts remove N  Remove an account from the pool
    dario keys create NAME [--seat=ALIAS] [--models=a,b,prefix*] [--expires=30d]
                             Mint a named key for one tool or script
                             (v6.8). Prints the secret once; stores a
                             hash in ~/.dario/keys.json. Requests it
                             authenticates are attributed to NAME in
                             /analytics, the ledger and the log, next to
                             the root DARIO_API_KEY which keeps working.
                             --seat prefers a pool seat, Claude or
                             ChatGPT, when it has headroom (normal
                             routing otherwise); --models
                             refuses any other model with 403 before
                             anything goes upstream; --expires refuses the
                             key after 30d / 12h / 2w / an ISO date. The
                             running proxy sees it on the next request.
    dario keys list          Named keys: status, seat, last used, expiry,
                             models. --json for the raw list.
    dario keys models NAME   Replace the key's model allowlist
                             (--models=a,b,gpt-*-sol*) or --clear it.
    dario keys revoke NAME   Refuse a key from now on (kept in the list).
    dario keys rotate NAME   New secret, same name and settings; the old
                             secret stops at once.
    dario keys remove NAME   Forget a key entirely.
    dario codex list         List ChatGPT-subscription accounts, served on
                             /v1/chat/completions.
    dario codex add NAME [--force-reauth]
                             Add a ChatGPT-subscription account (prints an
                             authorize URL; paste the redirect URL back).
                             --force-reauth signs an existing NAME in again
                             in place, for a seat whose refresh token died:
                             the stored credentials are replaced only by a
                             completed sign-in to the same ChatGPT account.
                             A running proxy uses it on the next request.
    dario codex remove NAME  Remove a ChatGPT-subscription account.
    dario codex pause NAME   Send the seat no request until it is resumed. Its
                             sign-in is kept, and the pause outlives a restart.
    dario codex resume NAME  Use a paused seat again. A running proxy sees
                             both on its next request.
    dario add altman [NAME]  Attach a ChatGPT subscription — the same thing
                             as 'dario codex add', named by whose plan it is.
                             'dario add amodei' attaches a Claude account.
    dario add grok [NAME]    Attach a Grok subscription (Plus or higher):
                             approve a code in a browser. Serves grok-*
                             models on /v1/chat/completions.
    dario grok list          List Grok-subscription accounts.
    dario grok remove NAME   Remove a Grok-subscription account.
    dario add antigravity [NAME] --accept-risk
                             Attach an Antigravity account. Google's terms
                             prohibit this and Google suspends accounts
                             for it; without --accept-risk the command
                             prints the warning and stops. Served under
                             the antigravity: model prefix on
                             /v1/chat/completions. See docs/antigravity.md.
    dario antigravity list   List Antigravity accounts.
    dario antigravity remove NAME
                             Remove an Antigravity account.
    dario backend list       List configured OpenAI-compat backends
    dario backend add NAME --key=sk-... [--base-url=...]
                             Add an OpenAI-compat backend (OpenAI, OpenRouter, Groq, etc.)
                             Every saved backend is live at once: ask for NAME:<model>
    dario backend price N IN/OUT
                             What it charges, USD per million tokens (or: free), for
                             the ledger and for keys with a budget in dollars.
                             --model=ID for one model, --clear to forget it
    dario backend remove N   Remove an OpenAI-compat backend
    dario subagent install   Register ~/.claude/agents/dario.md so Claude Code
                             can delegate dario diagnostics / template-refresh
                             operations to a named sub-agent (v3.26)
    dario subagent remove    Remove the registered sub-agent file
    dario subagent status    Show whether the sub-agent is installed
    dario mcp                Run dario as an MCP (Model Context Protocol)
                             server on stdio. Exposes read-only tools
                             (doctor, status, accounts_list, backends_list,
                             subagent_status, fingerprint_info) so MCP
                             clients (Claude Desktop, IDEs, etc.) can
                             inspect dario's state. No destructive ops
                             are exposed — mutations still require the
                             CLI. (v3.27)
    dario doctor             Print a health report: dario / Node / CC /
                             template / drift / OAuth / pool / backends
    dario doctor --probe     Also hit Anthropic's authorize endpoint with
                             dario's effective OAuth config and surface
                             the server's verdict — the single reliable
                             signal for scope-policy drift (dario#42/#71
                             class). One GET to claude.ai; no PII.
    dario doctor --usage     Fire one minimal Haiku request through your
                             OAuth and surface the rate-limit snapshot:
                             All-models 5h/7d, per-model 7d buckets
                             (Sonnet only, Opus only when Anthropic ships
                             them), overage. Mirrors the user-dashboard
                             usage page. Costs ~1 subscription request.
    dario doctor --obedience
                             Probe each model family THROUGH the running
                             proxy with a client system prompt ("reply
                             with ONLY the word PONG") and assert the
                             reply obeys. Catches upstream behavioral
                             drift in client-system steering — the
                             2026-06-12 sonnet class (dario#509) that
                             200s, billing, and template checks all
                             miss. Needs \`dario proxy\` running; costs
                             at most a few tiny subscription requests.
    dario doctor --json      Emit the check report as structured JSON
                             for machine consumption (status bots,
                             CI scripts, etc.) instead of the
                             human-readable table.
    dario doctor --auth-check
                             One-shot listener on an ephemeral loopback
                             port. Send ONE request from your client
                             (OpenClaw, Hermes, curl, etc.) and dario
                             classifies the auth headers it sees against
                             DARIO_API_KEY — with redacted previews and
                             a targeted diagnosis (dario#97 class). Use
                             --timeout-ms=N to adjust the 30s default.
    dario doctor --bun-bootstrap
                             One-shot Bun installer. Closes the gap
                             between "doctor warned about Node-only TLS
                             fingerprint" and "Bun on PATH" without
                             copy-pasting a curl-to-shell line. Skips
                             when Bun is already installed. Pure
                             delegation to the official installer at
                             bun.com — dario does not vendor or pin a
                             Bun version.
    dario config             Print the effective configuration (port,
                             host, DARIO_API_KEY state, OAuth status,
                             pool, backends, paths) with credentials
                             redacted. Safe to paste into bug reports.
                             --json for structured output.
    dario usage              Burn-rate summary of the running proxy's
                             traffic (last 60 min): requests, token
                             totals, subscription % vs. extra-usage,
                             per-account rotation if pool mode is on.
                             Hits /analytics on the local proxy. Works
                             only when proxy is running; for a one-off
                             rate-limit snapshot from Anthropic, see
                             \`dario doctor --usage\`. --port=N to target
                             a non-default port; --json for the raw
                             /analytics payload. Above the window: the
                             lifetime API-equivalent spend from the
                             ledger (read from disk when the proxy is
                             down). --card[=file.svg] writes a share
                             card of that number (default
                             dario-api-equivalent.svg). (v6.6)
                             --donut[=file.svg] writes it as three
                             rings: by model, by key, subscription
                             vs metered (default dario-spend-donuts.svg).
                             --by-key splits the lifetime number per
                             consumer: named key, x-dario-consumer
                             header, or hashed user id. (v6.8)
                             --statusline prints one line from GET
                             /usage (each provider's lead seat, its
                             windows and weekly pace) for Claude
                             Code's statusLine command or any bar.
    dario compare            Read the shadow-compare log written by
                             requests carrying \`x-dario-compare\`:
                             per-model calls, success rate, median
                             latency, how often the answer parsed as
                             JSON, average length — plus why any
                             comparison was skipped. --dir=PATH to read
                             elsewhere, --json for the summary. (v6.7)
    dario upgrade            npm install -g @askalf/dario@latest with a
                             pre-flight current-vs-latest check.

  Proxy options:
    --model=MODEL            Force a model for all requests
                             Shortcuts: fable, fable1m, opus, sonnet, haiku
                             Full IDs: claude-fable-5-2, claude-opus-5-6,
                             claude-sonnet-5-6 (append [1m] for 1M context)
                             Provider prefix: openai:gpt-4o, groq:llama-3.3-70b,
                             claude:opus, local:qwen-coder (forces backend)
                             Default: passthrough (client decides)
    --fast-model=MODEL       Route Haiku-tier sub-agent requests to MODEL
                             instead of --model, so Claude Code's cheap
                             sub-agents aren't upgraded to the forced model.
                             Same MODEL forms as --model. No effect unless set.
    --transcript-token=TOKEN The only credential GET /analytics/transcripts accepts
                             (env DARIO_TRANSCRIPT_TOKEN). Unset, the route is off.
    --analytics-token=TOKEN  Read-only credential for /analytics*, /metrics and
                             the /analytics/ui page (env DARIO_ANALYTICS_TOKEN).
                             Refused on /v1/*, /accounts, /status, /admin/*:
                             a scraper or a browser gets the numbers, never
                             a request slot. Gates nothing without DARIO_API_KEY.
    --no-claude-auth         Don't load or refresh the Claude OAuth token —
                             for OpenAI-only proxies (e.g. --model=openai:...).
                             Prevents dario rotating a shared refresh token out
                             from under an interactive Claude Code on the same
                             machine. Claude-bound requests then return a clean
                             unauthenticated error.
    --passthrough, --thin    Thin proxy — OAuth swap only, no injection
    --preserve-tools         Forward client tool schemas unchanged
                             Loses subscription routing; use for custom agents
    --hybrid-tools           Remap to CC tools, inject sessionId/requestId/etc.
                             Keeps subscription routing for custom agents
    --merge-tools            Send CC's canonical tools first, append the
                             client's custom tools after (deduped by name).
                             Model can call either; tool calls flow back
                             unchanged. EXPERIMENTAL — Anthropic's billing
                             classifier may flip routing on the appended
                             tail. Validate with --verbose on the first
                             1-2 requests. Mutually exclusive with
                             --preserve-tools and --hybrid-tools.
    --no-auto-detect         Disable Cline/Kilo/Roo auto-preserve-tools
                             (v3.19.3 behavior). Keeps CC fingerprint
                             intact even when a text-tool client is
                             detected; use --preserve-tools per session
                             when edits are needed. (dario#40)
    --strict-tls             Refuse to start proxy mode unless this process
                             runs under Bun at a version whose JA3 is verified
                             to match Claude Code (≥ v1.3.14). Bun is what
                             Claude Code uses; matching its TLS stack keeps the
                             proxy's JA3/JA4 ClientHello indistinguishable
                             from a stock CC request — but an older Bun ships an
                             older BoringSSL whose ClientHello diverges (#813).
                             Install/upgrade Bun (https://bun.sh) so dario
                             auto-relaunches under it. (v3.23)
    --pace-min=MS            Minimum ms between upstream requests
                             (default: 500). Prevents request floods
                             that are distinguishable from human-paced
                             CC traffic.
    --pace-jitter=MS         Max additional uniform-random jitter (ms)
                             added on top of --pace-min per request.
                             Default: 0 (off). Set to e.g. 300 to hide
                             the floor from long-run inter-arrival
                             statistics. (v3.24)
    --drain-on-close         When the client disconnects mid-stream,
                             keep consuming the upstream SSE to EOF
                             so Anthropic sees the same read-to-
                             completion pattern native Claude Code
                             produces. Trades tokens (the response
                             is fully generated even if nobody reads
                             it) for fingerprint fidelity. Bounded by
                             the 5-minute upstream timeout. (v3.25)
    --no-midstream-continue  Do not finish a streamed answer that dies
                             mid-way from the other subscription. By
                             default a stream that breaks with content
                             already on the wire (socket reset,
                             overloaded_error, codex response.failed)
                             is resumed through dario's own front door
                             at the other provider's entry in
                             --pool-fallback, spliced onto the same
                             client stream, and closed cleanly; the
                             client sees one message. Off, or with no
                             fallback entry for the other provider,
                             the stream ends truncated as before.
                             Env: DARIO_MIDSTREAM_CONTINUE=0. (v6.1)
    --no-ledger              Do not keep the lifetime ledger
                             (~/.dario/ledger.json): per-day, per-model
                             token totals that let /analytics and
                             \`dario usage\` say what the traffic would
                             have cost on the metered API since the
                             first request, across restarts. Env:
                             DARIO_LEDGER=0; DARIO_LEDGER_PATH=<file>
                             moves it. (v6.6)
    --no-keys                Ignore named keys (~/.dario/keys.json): only
                             DARIO_API_KEY authenticates. Env: DARIO_KEYS=0;
                             --keys-path=<file> / DARIO_KEYS_PATH moves the
                             file. See \`dario keys\`. (v6.8)
    --key-socket=<path>=<key>
                             Also listen on a unix socket bound to one
                             named key: every request on it is that
                             key's, with no secret sent or stored by the
                             caller. Who may connect is the socket's
                             directory and group (it is created 0660).
                             Repeatable. Env: DARIO_KEY_SOCKETS=<spec>,..
    --session-idle-rotate=MS Idle ms before an account's session id
                             rotates (default: 900000 = 15 min).
                             Real CC rotates once per conversation, not
                             per call; the default matches its observed
                             cadence. Applies per account — a pool of one
                             rotates as the pre-v5 single account did. (v3.28)
    --session-rotate-jitter=MS
                             Max additional uniform-random jitter (ms)
                             added to the idle threshold, sampled once
                             per session at creation. Default: 0 (off).
                             Hides the exact threshold from long-run
                             rotation statistics. (v3.28)
    --session-max-age=MS     Hard cap on a session id's lifetime
                             regardless of activity. Default: off. Set
                             for always-on pipelines where an idle
                             window would never trigger. (v3.28)
    --session-per-client     Give each upstream client (keyed by
                             x-session-id / x-client-session-id
                             header) its own rotated session id.
                             Default: off (single session across all
                             clients, v3.27 behaviour). (v3.28)
    --preserve-orchestration-tags[=TAG,TAG]
                             Opt specific orchestration wrapper tags
                             (<system-reminder>, <env>, <thinking>,
                             etc.) out of the scrub. Bare flag =
                             preserve all. Value form = preserve only
                             those listed; everything else is still
                             stripped. Default: strip every tag in
                             ORCHESTRATION_TAG_NAMES. Env mirror:
                             DARIO_PRESERVE_ORCHESTRATION_TAGS=*
                             or =tag1,tag2. (v3.30.7, dario#78)
    --no-live-capture        Skip the background live-fingerprint
                             refresh entirely. dario uses the bundled
                             snapshot and will NOT spawn the installed
                             Claude Code binary. For air-gapped /
                             reproducible-build / CI-harness runs.
                             Env: DARIO_NO_LIVE_CAPTURE=1.
                             (v3.30.8, dario#77)
    --strict-template        Refuse to start if the loaded template
                             is the bundled snapshot (no live capture
                             ever succeeded) or drifts from the
                             installed CC version. Same philosophy
                             as --strict-tls: make the unsafe state
                             require intent. Env: DARIO_STRICT_TEMPLATE=1.
                             (v3.30.8, dario#77)
    --shutdown-grace=MS      How long SIGTERM waits for in-flight requests
                             to finish before exiting (default: 90000).
                             The listener closes at once. Set the
                             container's stop grace above it, or Docker
                             SIGKILLs the drain. Env:
                             DARIO_SHUTDOWN_GRACE_MS. (dario#1370)
    --upstream-timeout=MS    How long dario waits on upstream (default:
                             300000). Until the response streams it caps
                             the whole wait; while a 2xx streams it is
                             the longest gap between two chunks, so a
                             live stream is never cut. 0 keeps the
                             default. Env: DARIO_UPSTREAM_TIMEOUT_MS.
    --max-body-mb=N          Largest request body dario accepts, in whole
                             MiB (default: 10). A larger body gets 413
                             naming the limit. The body is buffered in
                             memory, so a larger limit means a larger
                             buffer per request. N is digits only, 1 to
                             128; 0 keeps the default; anything else,
                             no value, or a repeated flag exits with an
                             error. An invalid DARIO_MAX_BODY_MB is
                             ignored (default). Env: DARIO_MAX_BODY_MB.
    --max-concurrent=N       Max in-flight requests across the WHOLE proxy,
                             not per seat (default: 10; a pool defaults to
                             10 per seat). Past it, requests wait in dario.
                             Env: DARIO_MAX_CONCURRENT. (dario#80, #1244)
    --max-queued=N           Max requests buffered waiting for a
                             concurrency slot before dario returns
                             429 "queue-full" (default: 128).
                             Env: DARIO_MAX_QUEUED. (dario#80)
    --max-concurrent-per-consumer=N
                             Max in-flight requests per consumer, keyed
                             by the x-dario-consumer request header; a
                             consumer at the cap waits while others keep
                             flowing (default: 0 = off).
                             Env: DARIO_MAX_CONCURRENT_PER_CONSUMER.
    --pool-shared-state      Share rate-limit readings and sticky bindings
                             with the other dario instances through the
                             refresh-lock service (needs
                             DARIO_REFRESH_LOCK_URL / _TOKEN). Fails open.
                             Env: DARIO_POOL_SHARED_STATE=1.
    --pool-shared-state-interval=MS
                             How often to pull peers' readings
                             (default: 2000). Env:
                             DARIO_POOL_SHARED_STATE_INTERVAL_MS.
    --pool-shared-accounts   Keep the Claude accounts and ChatGPT seats in
                             registries on the refresh-lock service, merged
                             at startup and
                             every 15s, so a new replica starts with its
                             peers' accounts and adds and removals reach
                             every instance. The registry holds every
                             seat's credentials. Fails open.
                             Env: DARIO_POOL_SHARED_ACCOUNTS=1.
    --queue-timeout=MS       Max ms a queued request waits before
                             dario returns 504 "queue-timeout"
                             (default: 60000).
                             Env: DARIO_QUEUE_TIMEOUT_MS. (dario#80)
    --pool-strategy=<headroom|headroom-by-plan|fill-first|expiring-first>
                             Where new conversations land in a multi-
                             account pool. headroom (default) spreads
                             them to the seat with the most slack;
                             headroom-by-plan (opt-in) counts each
                             seat's slack by the plan's weekly size
                             (Ultra = 10, Max = 5, Pro = 1);
                             fill-first concentrates them on the
                             alphabetically-first eligible seat until
                             it drains to the floor, then spills;
                             expiring-first does the same in order of
                             each seat's 7-day reset, soonest first.
                             Sticky bindings are unaffected.
                             Env: DARIO_POOL_STRATEGY.
    --pool-headroom-floor=<ratio|percent>
                             Headroom at or below which a seat counts as
                             drained: a sticky session rebinds off it and
                             new conversations skip it. Setting this makes
                             the floor a hard stop unless the floor mode
                             is soft. 0.05 or 5%; implicit
                             default 2% is a preference, max 50%. Use it when your seats
                             answer with API errors in the last percent
                             of a window (dario#1333).
                             Env: DARIO_POOL_HEADROOM_FLOOR;
                             config: pool.headroomFloor.
    --pool-headroom-floor-5h=<ratio|percent>
    --pool-headroom-floor-7d=<ratio|percent>
                             Override the shared floor for one window.
                             Per window: flag, env, then config. Either
                             override also makes the Claude floors hard
                             unless the floor mode is soft.
                             Env: DARIO_POOL_HEADROOM_FLOOR_5H and
                             DARIO_POOL_HEADROOM_FLOOR_7D.
                             Config: pool.headroomFloor5h and
                             pool.headroomFloor7d.
    --pool-headroom-floor-mode=soft|hard
                             Whether seats stop at the floor, Claude and
                             ChatGPT seats alike. hard: a seat at or
                             under its floor, the implicit 2% included,
                             is held until a fresh reading shows it
                             above the floor or its window resets; a
                             ChatGPT conversation already on it moves.
                             soft: a
                             seat at or under its floor is still used
                             when no seat is above it. Unset: an
                             explicitly set Claude floor is hard, the
                             rest soft.
                             Env: DARIO_POOL_HEADROOM_FLOOR_MODE;
                             config: pool.headroomFloorMode.
    --pool-fallback=<model>  When every pool seat is drained or cooling,
                             serve the request as <model> from whichever
                             provider can, instead of surfacing the
                             429/503: a Codex/ChatGPT subscription that
                             lists <model> (both wire shapes), else the
                             openai-compat backend (OpenAI shape only).
                             Response carries x-dario-pool-fallback.
                             Needs one of those configured. Empty value
                             disables. Env: DARIO_POOL_FALLBACK. Config:
                             poolFallback.model.
                             An entry written credits:<model> is a rung on
                             the API credits a Max plan includes: with
                             DARIO_CREDITS_API_KEY set (env only, never a
                             flag) the request goes to the Claude API on
                             that key as <model>, both wire shapes, after
                             every seat and subscription rung; /analytics
                             and the dashboard file it under credits, the
                             ledger counts it as metered. Without the key
                             the entry is inert and dario doctor says so.
    --family-fallback=<family=model,...>
                             When every pool seat is parked for a model
                             family, serve its requests as <model> on the
                             Claude pool instead, while some seat can
                             serve that model's family. For Fable, which
                             runs out of included credit while Opus still
                             has room: fable=claude-opus-5-5. Response
                             carries x-dario-family-fallback. Empty value
                             disables. Env: DARIO_FAMILY_FALLBACK.
                             Config: familyFallback.
    --model-alias=<name=target>
                             User-defined model alias, repeatable.
                             Applied to the client's model name before
                             provider-prefix parsing, so the target may
                             carry a prefix to retarget the backend
                             (--model-alias=my-fast=openai:gpt-4o-mini).
                             Advertised on /v1/models. Names match
                             case-insensitively; one step, never
                             recursive. Env: DARIO_MODEL_ALIASES=
                             name=target,name2=target2. Config:
                             modelAliases.
    --effort=<low|medium|high|xhigh|ultracode|max|client>
                             Pin the outbound output_config.effort on
                             non-haiku requests, overriding the
                             client's choice. Default (unset) forwards
                             the client's own effort — it's a user
                             knob; real CC wires whatever the user
                             tuned — falling back to 'high' when the
                             client sent none. 'client' is a compat
                             alias for the default. 'ultracode' rides
                             the wire as 'xhigh'.
                             WARNING: pinned values override every
                             client and may cause Anthropic's
                             classifier to flip requests to 'overage'
                             billing; watch -v logs for
                             representative-claim changes.
                             Env: DARIO_EFFORT. (dario#87)
    --max-tokens=<N|client>  Override outbound max_tokens. Default
                             (unset) pins 32000 (CC 2.1.116 wire default).
                             Set a number to pin that value; set 'client'
                             to pass through the client's requested
                             max_tokens (Hermes requests 64k–128k; the
                             default pin silently truncates its output
                             capacity). Anthropic enforces the per-model
                             ceiling server-side, so too-high values
                             return a clean 400.
                             Env: DARIO_MAX_TOKENS. (dario#88)
    --no-overage-guard       Disable the overage-guard (v4.1.0+). Default
                             behavior halts the proxy on any response with
                             representative-claim=overage and returns 503
                             with an Anthropic-shaped error body until
                             cooldown expires or \`dario resume\` clears
                             the state. Subscribers should never see an
                             overage hit during normal operation; one
                             means something is wrong (wire drift,
                             classifier change, account misconfig).
                             Env: DARIO_OVERAGE_GUARD=off. (dario#288)
    --overage-behavior=<halt|warn>
                             Behavior when overage is detected (v4.1.0+):
                               halt — return 503 to new /v1/messages
                                      requests until resume / cooldown.
                                      Default. Strongest protection.
                               warn — emit events + OS notification only,
                                      keep forwarding. Visibility mode for
                                      operators who want the signal without
                                      cutting off traffic.
                             Env: DARIO_OVERAGE_BEHAVIOR.
    --overage-cooldown=MS    Ms to wait before auto-clearing the halt
                             state (v4.1.0+). Default: 1800000 (30 min).
                             Manual \`dario resume\` clears immediately
                             regardless of this value.
                             Env: DARIO_OVERAGE_COOLDOWN.
    --no-overage-notify      Suppress the native desktop notification on
                             halt (v4.1.0+). Terminal BEL is the
                             unconditional floor; TUI banner + SSE event
                             still fire regardless. Use in headless / CI
                             contexts where toast popups don't make sense.
                             Env: DARIO_OVERAGE_NOTIFY=off.
    --port=PORT              Port to listen on (default: 3456)
    --host=ADDRESS           Address to bind to (default: 127.0.0.1)
                             Use 0.0.0.0 for LAN; see README for DARIO_API_KEY
    --verbose, -v            Log all requests
    --verbose=2, -vv         Also dump redacted request bodies
                             (env: DARIO_LOG_BODIES=1)
    --cache-trace            One line per ChatGPT (codex) request on what it
                             shared with the previous request on its cache
                             key: the gap, whether the input extends it, a
                             seat or prompt change (env: DARIO_CACHE_TRACE=1)
    --log-file=PATH          Append one JSON-ND record per completed
                             request to PATH. Useful for backgrounded
                             proxies where stdout is unobserved (where
                             --verbose can't help). Secrets scrubbed,
                             no request bodies. Env: DARIO_LOG_FILE.
    --passthrough-betas=CSV  Beta flags to ALWAYS forward upstream
                             regardless of CC's captured set or the
                             client's anthropic-beta header. Bypasses
                             the billable-beta filter. Per-account
                             rejection cache still applies (so a flag
                             upstream 400's gets dropped, not retried
                             forever). Use when you know a beta works
                             on your account but isn't in the captured
                             template. Env: DARIO_PASSTHROUGH_BETAS.

    --skip-fields=CSV        CC body fields to NOT inject into outbound
                             requests. Allowed: thinking,
                             context_management, output_config,
                             stop_sequences, prompt_cache. Headers
                             and metadata stay intact (Max billing
                             unchanged). Use when an upstream model 400s
                             "Extra inputs are not permitted" on one of
                             these fields — typically a non-CC SDK
                             client routed through dario to a model
                             that rejects the field despite the beta
                             header. Env: DARIO_SKIP_FIELDS.

    --honor-client-thinking  Pass the client body's \`thinking\` field
                             through to upstream instead of dario's
                             default \`{type:"adaptive"}\`. Lets SDK
                             clients explicitly enable extended
                             thinking with their own budget (e.g.
                             \`{type:"enabled", budget_tokens:8000}\`).
                             When honored, the paired
                             \`context_management.clear_thinking_*\`
                             edit is suppressed (shape-specific).
                             No effect on Haiku or when client omits
                             \`thinking\`. Env:
                             DARIO_HONOR_CLIENT_THINKING.

    --claude-code-only       Refuse, with 403, a model request that
                             carries no Claude Code billing line, so a
                             script or SDK that inherited
                             ANTHROPIC_BASE_URL by accident cannot
                             spend the subscription. Not access
                             control: the line is request text. Use
                             DARIO_API_KEY or named keys for that.
                             count_tokens and Claude Code's quota
                             probe pass when bound for Anthropic,
                             as does dario accounts check. Per key:
                             dario keys claude-code-only <name> on.
                             Env: DARIO_CLAUDE_CODE_ONLY.

    --upstream-proxy=URL / --via=URL
                             Route all of dario's outbound fetch
                             calls (api.anthropic.com, OpenAI-compat
                             backends, OAuth) through an HTTP/HTTPS
                             proxy. Localhost calls bypass. Useful
                             with a VPN provider's HTTP proxy mode
                             (Mullvad, AirVPN, corporate proxy,
                             privoxy/Tor) when you don't want to put
                             the whole system on a system VPN.
                             Requires Bun runtime. SOCKS5 not
                             supported (Bun fetch limitation). See
                             docs/vpn-routing.md. Env: DARIO_UPSTREAM_PROXY.
                             (v3.35.0)

    --system-prompt=<MODE>   System-prompt mode for outbound CC-shaped
                             requests (v3.34.0). One of:
                               verbatim   — CC unchanged (default)
                               partial    — strip behavioral constraints
                                            (Tone-and-style, Text-output,
                                            verbosity / comment / scope
                                            bullets in Doing-tasks).
                                            Recovers ~1.2-2.8x output on
                                            open-ended work.
                               aggressive — partial + remove prompt-level
                                            RLHF restatements + Executing-
                                            actions-with-care section.
                                            Adds <3% over partial; RLHF
                                            refusals on harmful content
                                            unaffected (alignment is in
                                            the weights, not the prompt).
                               <filepath> — replace the slot entirely
                                            with the file's contents.
                             Empirically validated as unfingerprinted by
                             the billing classifier — see docs/research/
                             system-prompt.md. Env: DARIO_SYSTEM_PROMPT.

  Quick start:
    dario login              # auto-detects Claude Code credentials
    dario proxy --model=opus # or: dario proxy --passthrough

  Then point any Anthropic SDK at http://localhost:3456:
    export ANTHROPIC_BASE_URL=http://localhost:3456
    export ANTHROPIC_API_KEY=dario

  Examples:
    curl http://localhost:3456/v1/messages \\
      -H "Content-Type: application/json" \\
      -H "anthropic-version: 2023-06-01" \\
      -d '{"model":"claude-fable-5","max_tokens":1024,"messages":[{"role":"user","content":"Hello"}]}'

  Your subscription handles the billing. No API key needed.
  Tokens auto-refresh in the background — set it and forget it.
`;

// `dario shim` was removed in v5.0 (deprecated since v4.2 — it matched only
// 3 of the 8 billing-classifier axes and fell back to passthrough on 1-block
// system requests). This stub keeps the failure mode a one-line pointer
// instead of an "unknown command" for users upgrading across the boundary.
async function shim() {
  console.error('`dario shim` was removed in v5.0. Use proxy mode instead:');
  console.error('');
  console.error('  Terminal 1:  dario proxy');
  console.error('  Terminal 2:  ANTHROPIC_BASE_URL=http://localhost:3456 \\');
  console.error('               ANTHROPIC_API_KEY=dario \\');
  console.error('               <your command>');
  console.error('');
  console.error('See MIGRATION.md (v4 → v5) for details.');
  process.exit(1);
}

async function subagent() {
  const sub = args[1] ?? 'status';
  const { installSubagent, removeSubagent, loadSubagentStatus, SUBAGENT_NAME } = await import('./subagent.js');

  if (sub === 'install') {
    const r = installSubagent();
    console.log('');
    console.log('  dario — Sub-agent install');
    console.log('  ─────────────────────────');
    console.log('');
    if (r.action === 'unchanged') {
      console.log(`  Already up to date at ${r.path} (v${r.version}).`);
    } else {
      console.log(`  ${r.action === 'created' ? 'Installed' : 'Updated'} at ${r.path} (v${r.version}).`);
    }
    console.log('');
    console.log('  Claude Code will pick up the new sub-agent on its next startup.');
    console.log(`  Invoke it from CC with: "Use the ${SUBAGENT_NAME} sub-agent to …"`);
    console.log('');
    return;
  }

  if (sub === 'remove' || sub === 'uninstall') {
    const r = removeSubagent();
    console.log('');
    console.log('  dario — Sub-agent remove');
    console.log('  ────────────────────────');
    console.log('');
    if (r.removed) {
      console.log(`  Removed ${r.path}.`);
    } else {
      console.log(`  Nothing to remove — ${r.path} was not present.`);
    }
    console.log('');
    return;
  }

  if (sub === 'status') {
    const s = loadSubagentStatus();
    console.log('');
    console.log('  dario — Sub-agent status');
    console.log('  ────────────────────────');
    console.log('');
    console.log(`  Path:             ${s.path}`);
    console.log(`  ~/.claude/agents: ${s.agentsDirExists ? 'exists' : 'missing (Claude Code not installed?)'}`);
    if (!s.installed) {
      console.log('  Installed:        no');
      console.log('');
      console.log('  Install with: dario subagent install');
    } else {
      console.log(`  Installed:        yes (v${s.fileVersion ?? 'unknown'})`);
      if (!s.current) {
        console.log('  Note:             file version does not match installed dario — run `dario subagent install` to refresh.');
      }
    }
    console.log('');
    return;
  }

  console.error('');
  console.error('  Usage: dario subagent <install | remove | status>');
  console.error('');
  console.error('  install   Write ~/.claude/agents/dario.md so Claude Code can');
  console.error('            delegate dario diagnostics to a named sub-agent.');
  console.error('  remove    Remove the installed sub-agent file.');
  console.error('  status    Report whether the sub-agent is installed (default).');
  console.error('');
  process.exit(1);
}

async function mcp() {
  // MCP-over-stdio: protocol frames on stdout ONLY. Any stray console.log
  // from downstream modules (doctor / oauth / accounts helpers) would
  // corrupt the frame stream, so redirect them to stderr defensively for
  // the lifetime of the server. Restored in the finally block for tests /
  // embedders that re-use the process after `dario mcp`.
  const origLog = console.log;
  const origInfo = console.info;
  console.log = (...a: unknown[]) => console.error(...a);
  console.info = (...a: unknown[]) => console.error(...a);
  try {
    const [{ buildDefaultToolRegistry }, { runMcpServer }] = await Promise.all([
      import('./mcp/tools.js'),
      import('./mcp/server.js'),
    ]);
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const here = join(fileURLToPath(import.meta.url), '..', '..');
    let pkgVersion = 'unknown';
    try {
      const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf-8'));
      if (typeof pkg.version === 'string') pkgVersion = pkg.version;
    } catch {
      // package.json missing or malformed — fall back to 'unknown' but let
      // the server keep running so tool responses are still usable.
    }
    const tools = await buildDefaultToolRegistry();
    await runMcpServer({
      tools,
      server: { name: 'dario', version: pkgVersion },
    });
  } finally {
    console.log = origLog;
    console.info = origInfo;
  }
}

async function doctor() {
  const { runChecks, formatChecks, formatChecksJson, exitCodeFor, runAuthCheck } = await import('./doctor.js');
  const probe = args.includes('--probe');
  const usage = args.includes('--usage');
  const obedience = args.includes('--obedience');
  const asJson = args.includes('--json');
  const authCheck = args.includes('--auth-check');
  const bunBoot = args.includes('--bun-bootstrap');

  if (bunBoot) {
    // One-shot Bun installer. Closes the gap between "doctor warned
    // about Node-only TLS fingerprint" and "Bun is on PATH" without
    // making the user copy-paste a curl line from the README.
    // Probe first so we don't reinstall on a Bun-already-present host.
    const { probeBunVersion, bunBootstrap } = await import('./runtime-fingerprint.js');
    console.log('');
    console.log('  dario — Bun bootstrap');
    console.log('  ─────────────────────');
    console.log('');
    const existing = probeBunVersion();
    if (existing) {
      console.log(`  Bun v${existing} already on PATH — nothing to install.`);
      console.log('  If dario is still running on Node, the auto-relaunch was bypassed (DARIO_NO_BUN set,');
      console.log('  or invoked through a wrapper that strips it). Re-run \`dario proxy\` directly.');
      console.log('');
      return;
    }
    console.log('  Bun is not on PATH. Running the official upstream installer:');
    console.log('');
    const result = await bunBootstrap();
    console.log('');
    if (result.exitCode === 0) {
      // Probe again — installer may write into a directory that the
      // current shell doesn't have on PATH yet (typical: ~/.bun/bin
      // appended to a profile that hasn't reloaded). We can't fix that
      // for the running shell; just call it out so the user knows what
      // to do next.
      const after = probeBunVersion();
      if (after) {
        console.log(`  Bun v${after} installed. Re-run \`dario proxy\` to auto-relaunch under it.`);
      } else {
        console.log('  Installer reported success, but \`bun --version\` still fails from this shell.');
        console.log('  Open a new terminal (or source the profile the installer touched), then re-run');
        console.log('  \`dario doctor\` to confirm.');
      }
      console.log('');
      return;
    }
    console.error(`  Installer exited with code ${result.exitCode}.`);
    console.error(`  Manual fallback: ${result.runner}`);
    console.error('  Or visit https://bun.com for platform-specific instructions.');
    console.error('');
    process.exit(result.exitCode);
  }

  if (authCheck) {
    console.log('');
    console.log('  dario — Auth Check');
    console.log('  ──────────────────');
    console.log('');
    const timeoutArg = args.find((a) => a.startsWith('--timeout-ms='));
    const timeoutMs = timeoutArg ? Math.max(1000, parseInt(timeoutArg.split('=')[1]!, 10)) : 30_000;
    const result = await runAuthCheck({
      timeoutMs,
      onListening: (port) => {
        console.log(`  Listening on http://127.0.0.1:${port}/`);
        console.log(`  Waiting up to ${Math.round(timeoutMs / 1000)}s for ONE request from your client.`);
        console.log('  Any path and method are fine — dario only inspects the auth headers.');
        console.log('');
      },
    });
    console.log(`  Verdict:   ${result.verdict}`);
    console.log(`  Expected:  ${result.expected === '<unset>' ? '(unset)' : 'Bearer <key>  (DARIO_API_KEY matches)'}`);
    if (result.received) {
      const seen: string[] = [];
      if (result.authorization?.present) seen.push(`Authorization: ${result.authorization.redacted}${result.authorization.bearerPrefix === false ? ' (no Bearer prefix)' : ''}`);
      if (result.xApiKey?.present) seen.push(`x-api-key: ${result.xApiKey.redacted}`);
      console.log(`  Received:  ${seen.length > 0 ? seen.join(', ') : 'no auth headers'}`);
    } else {
      console.log(`  Received:  (no request within ${Math.round(timeoutMs / 1000)}s)`);
    }
    console.log('');
    console.log('  ' + result.diagnosis);
    console.log('');
    process.exit(result.verdict === 'match' ? 0 : 1);
  }

  const checks = await runChecks({ probe, usage, obedience });
  if (asJson) {
    // JSON mode is meant for machine consumption (status bots, health
    // checks, CI scripts): no decorative header, no
    // trailing prose, stable shape. Exit code is also surfaced in the
    // JSON envelope for callers that can't read process exit codes.
    process.stdout.write(formatChecksJson(checks) + '\n');
    process.exit(exitCodeFor(checks));
  }
  console.log('');
  console.log('  dario — Doctor');
  console.log('  ─────────────');
  console.log('');
  console.log(formatChecks(checks));
  console.log('');
  const code = exitCodeFor(checks);
  if (code !== 0) {
    console.log('  One or more checks failed. Address the [FAIL] rows and re-run `dario doctor`.');
    if (!probe) {
      console.log('  For a live check against Anthropic\'s authorize endpoint, re-run with `--probe`.');
    }
    console.log('');
  }
  process.exit(code);
}

async function version() {
  try {
    const { fileURLToPath } = await import('node:url');
    const { readFile: rf } = await import('node:fs/promises');
    const dir = join(fileURLToPath(import.meta.url), '..', '..');
    const pkg = JSON.parse(await rf(join(dir, 'package.json'), 'utf-8'));
    console.log(pkg.version);
  } catch {
    console.log('unknown');
  }
}

async function config() {
  const { collectEffectiveConfig, formatEffectiveConfig, formatEffectiveConfigJson } = await import('./config-report.js');
  const asJson = args.includes('--json');
  const report = await collectEffectiveConfig();
  if (asJson) {
    process.stdout.write(formatEffectiveConfigJson(report) + '\n');
    return;
  }
  console.log('');
  console.log('  dario — Config');
  console.log('  ─────────────');
  console.log('');
  console.log(formatEffectiveConfig(report));
}

async function upgrade() {
  // Thin wrapper over `npm install -g @askalf/dario@latest`. The value
  // isn't in saving the user typing — it's in the pre-flight (print
  // current vs. latest version, refuse to run if already on latest,
  // fail with a clear hint if npm is missing).
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { readFile: rf } = await import('node:fs/promises');
  const dir = join(fileURLToPath(import.meta.url), '..', '..');
  let currentVersion = 'unknown';
  try {
    const pkg = JSON.parse(await rf(join(dir, 'package.json'), 'utf-8'));
    currentVersion = pkg.version ?? 'unknown';
  } catch { /* noop */ }

  console.log('');
  console.log('  dario — Upgrade');
  console.log('  ──────────────');
  console.log('');
  console.log(`  Current: v${currentVersion}`);

  // Probe npm for the latest version first — avoids a long npm install if
  // the user's already on @latest. 3s timeout keeps the pre-flight short.
  let latestVersion: string | null = null;
  try {
    const res = spawnSync('npm', ['view', '@askalf/dario', 'version'], {
      encoding: 'utf8',
      timeout: 3000,
      shell: process.platform === 'win32',
    });
    if (res.status === 0) {
      const m = /(\d+\.\d+\.\d+(?:[.\-][\w.\-]+)?)/.exec(res.stdout);
      latestVersion = m ? m[1]! : null;
    }
  } catch { /* noop */ }

  if (!latestVersion) {
    console.log('  Latest: (npm view failed — is npm on PATH? Continuing anyway.)');
  } else {
    console.log(`  Latest:  v${latestVersion}`);
    if (latestVersion === currentVersion) {
      console.log('');
      console.log('  Already on the latest release. Nothing to do.');
      console.log('');
      return;
    }
  }

  console.log('');
  console.log('  Running: npm install -g @askalf/dario@latest');
  console.log('');

  const install = spawnSync('npm', ['install', '-g', '@askalf/dario@latest'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (install.status !== 0) {
    console.error('');
    console.error('  npm install failed. If this is a permissions issue, try:');
    console.error('    sudo npm install -g @askalf/dario@latest     # POSIX');
    console.error('    npm install -g @askalf/dario@latest          # Windows (may need admin)');
    console.error('');
    process.exit(install.status ?? 1);
  }

  console.log('');
  console.log('  Upgrade complete. Run `dario --version` to confirm.');
  console.log('');
}

/**
 * `dario usage` — focused burn-rate summary of the running proxy's
 * traffic. Hits `/analytics` on the local proxy (default port 3456,
 * overridable with --port=N or DARIO_USAGE_PORT) and prints a
 * human-readable digest: requests in the last hour, token totals,
 * subscription % vs. extra-usage, per-account rotation if pool mode
 * is active.
 *
 * When the proxy isn't running on the expected port, prints a hint
 * pointing at `dario doctor --usage` (which fires a Haiku rate-limit
 * probe directly to Anthropic — different purpose, but the closest
 * substitute when there's no live proxy traffic to summarize).
 *
 * --json mode emits the raw /analytics payload for machine consumption
 * (CI dashboards, status bars, the MCP `usage` tool that wraps this).
 */
async function usage() {
  const portArg = args.find(a => a.startsWith('--port='));
  const port = portArg
    ? parseInt(portArg.split('=')[1]!, 10)
    : process.env['DARIO_USAGE_PORT']
      ? parseInt(process.env['DARIO_USAGE_PORT']!, 10)
      : 3456;
  // --statusline: one line from GET /usage for Claude Code's statusLine command
  // or any other bar (dario#2000). It always exits 0 and always prints one
  // line, since a status bar shows whatever the command printed.
  if (args.includes('--statusline')) {
    process.stdout.write(await usageStatusline(port) + '\n');
    return;
  }
  const asJson = args.includes('--json');
  // --card / --card=<file>: write the share card (SVG) of the lifetime number.
  const cardArg = args.find(a => a === '--card' || a.startsWith('--card='));
  const cardPath = cardArg ? (cardArg.includes('=') ? cardArg.slice('--card='.length) : 'dario-api-equivalent.svg') : null;

  const url = `http://127.0.0.1:${port}/analytics`;
  let payload: Record<string, unknown> | null = null;
  let connectError: string | null = null;
  // A proxy with DARIO_API_KEY set gates /analytics too; present the key when
  // the environment has it, as `accounts list --live` does (v6.8).
  const usageHeaders: Record<string, string> = {};
  if (process.env['DARIO_API_KEY']) usageHeaders['x-api-key'] = process.env['DARIO_API_KEY']!;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000), headers: usageHeaders, redirect: 'error' });
    if (!res.ok) {
      connectError = `proxy responded ${res.status}`;
    } else {
      payload = await res.json();
    }
  } catch (err) {
    connectError = err instanceof Error ? err.message : String(err);
  }

  // The lifetime number does not need a running proxy: the ledger is a file.
  // Prefer the proxy's view (it holds records not yet flushed); fall back to
  // reading the file this port's proxy would write.
  let lifetime: LedgerSummary | null = (payload?.lifetime as LedgerSummary | null | undefined) ?? null;
  let lifetimeNote: string | null = null;
  if (!payload) {
    const ledgerPath = resolveLedgerPath(port);
    const { file, error } = await readLedgerFile(ledgerPath);
    if (file) lifetime = summarizeLedger(file, ledgerPath);
    else if (error) lifetimeNote = `ledger at ${ledgerPath} unreadable: ${error}`;
    else lifetimeNote = `no ledger at ${ledgerPath} yet — it appears after the first request through a proxy on this port`;
  } else if (payload.lifetime === null) {
    lifetimeNote = 'ledger disabled on this proxy (--no-ledger)';
  }

  if (cardPath) {
    if (!lifetime) {
      console.error(`  No lifetime numbers to draw${lifetimeNote ? ` (${lifetimeNote})` : ''}.`);
      process.exit(1);
    }
    await writeFile(cardPath, renderLedgerCard(lifetime), 'utf8');
    if (!asJson) console.log(`  Wrote ${cardPath} — ${formatUsd(lifetime.apiEquivalentCost)} API-equivalent since ${lifetime.since.slice(0, 10)}.`);
  }
  // --donut / --donut=<file>: the three spend rings (by model, by key, by billing).
  const donutArg = args.find(a => a === '--donut' || a.startsWith('--donut='));
  const donutPath = donutArg ? (donutArg.includes('=') ? donutArg.slice('--donut='.length) : 'dario-spend-donuts.svg') : null;
  if (donutPath) {
    if (!lifetime) {
      console.error(`  No lifetime numbers to draw${lifetimeNote ? ` (${lifetimeNote})` : ''}.`);
      process.exit(1);
    }
    await writeFile(donutPath, renderSpendDonuts(lifetime), 'utf8');
    if (!asJson) console.log(`  Wrote ${donutPath} — spend by model, by key and by billing since ${lifetime.since.slice(0, 10)}.`);
  }

  if (asJson) {
    if (payload) {
      process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
      return;
    }
    process.stdout.write(JSON.stringify({ error: 'proxy not reachable', port, detail: connectError, lifetime }, null, 2) + '\n');
    process.exit(1);
  }

  console.log('');
  console.log('  dario — Usage');
  console.log('  ─────────────');
  console.log('');

  if (lifetime) {
    for (const line of formatLedgerSummary(lifetime)) console.log(line);
    console.log('');
    // --by-key: the same number split by consumer — named key, header, or
    // hashed user id (v6.8, dario#1318).
    const consumers = Object.keys(lifetime.perConsumer ?? {}).length;
    if (args.includes('--by-key')) {
      for (const line of formatLedgerConsumers(lifetime)) console.log(line);
      console.log('');
    } else if (consumers > 0) {
      console.log(`  ${consumers} consumer${consumers === 1 ? '' : 's'} named — \`dario usage --by-key\` splits the number per key.`);
      console.log('');
    }
  } else if (lifetimeNote) {
    console.log(`  API-equivalent spend: ${lifetimeNote}.`);
    console.log('');
  }

  if (!payload) {
    console.log(`  Proxy not reachable on http://127.0.0.1:${port} (${connectError ?? 'no response'}).`);
    console.log('  `dario usage` summarizes traffic from a running proxy (live history).');
    console.log('  For a one-off rate-limit snapshot from Anthropic, run:');
    console.log('');
    console.log('    dario doctor --usage');
    console.log('');
    console.log('  Costs ~1 subscription request; works without a running proxy.');
    console.log('');
    process.exit(1);
  }

  // Pool mode response shape:
  //   { window: { minutes, requests, ...stats }, allTime: {...},
  //     perAccount, perModel, utilization, predictions }
  // Single-account mode response shape:
  //   { mode: 'single-account', note: '...' }
  if (payload.mode === 'single-account') {
    console.log('  Mode:    single-account');
    console.log('');
    console.log(`  ${payload.note}`);
    console.log('');
    console.log('  For a live snapshot of your subscription rate limit, run:');
    console.log('    dario doctor --usage');
    console.log('');
    return;
  }

  const win = payload.window as { minutes: number; requests: number; totalInputTokens?: number; totalOutputTokens?: number; avgLatencyMs?: number; errorRate?: number; subscriptionPercent?: number; estimatedCost?: number; continuations?: { attempted: number; finished: number; unfinished: number; failed: number; noTarget: number } } | undefined;
  const allTime = payload.allTime as { requests?: number } | undefined;
  const perAccount = payload.perAccount as Record<string, { requests: number; subscriptionPercent: number }> | undefined;

  console.log('  Mode:    pool');
  console.log(`  Window:  last ${win?.minutes ?? 60} minutes`);
  console.log('');
  console.log(`  Requests:        ${win?.requests ?? 0}` + (allTime ? `  (all-time: ${allTime.requests ?? 0})` : ''));
  if (win && win.requests > 0) {
    console.log(`  Input tokens:    ${(win.totalInputTokens ?? 0).toLocaleString()}`);
    console.log(`  Output tokens:   ${(win.totalOutputTokens ?? 0).toLocaleString()}`);
    console.log(`  Avg latency:     ${win.avgLatencyMs ?? 0} ms`);
    // Where that went (src/timing.ts): the provider, the waits, and dario itself.
    const t = (win as { timing?: { samples: number; avgQueueMs: number; avgPacingMs: number; avgUpstreamTtfbMs: number; avgUpstreamMs: number; avgOverheadMs: number } }).timing;
    if (t && t.samples > 0) {
      console.log(`    upstream:      ${t.avgUpstreamMs} ms (TTFB ${t.avgUpstreamTtfbMs} ms)`);
      console.log(`    dario:         ${t.avgOverheadMs} ms overhead · ${t.avgQueueMs} ms queue · ${t.avgPacingMs} ms pacing`);
    }
    if ((win.errorRate ?? 0) > 0) {
      console.log(`  Error rate:      ${((win.errorRate ?? 0) * 100).toFixed(1)}%`);
    }
    console.log(`  Subscription %:  ${win.subscriptionPercent ?? 0}%`);
    if ((win.estimatedCost ?? 0) > 0) {
      console.log(`  Est. cost:       $${(win.estimatedCost ?? 0).toFixed(4)} (would-be API cost)`);
    }
    // Streams that died with content on the wire, and what the mid-stream
    // guard made of them. Silent when none did — the common case.
    const c = win.continuations;
    if (c && c.attempted > 0) {
      const parts = [`${c.finished} finished`];
      if (c.unfinished > 0) parts.push(`${c.unfinished} unfinished`);
      if (c.failed > 0) parts.push(`${c.failed} failed`);
      if (c.noTarget > 0) parts.push(`${c.noTarget} no target — set --pool-fallback for the other provider`);
      console.log(`  Continuations:   ${c.attempted} stream${c.attempted === 1 ? '' : 's'} died mid-answer: ${parts.join(', ')}`);
    }
  }

  if (perAccount && Object.keys(perAccount).length > 0) {
    console.log('');
    console.log('  Per-account:');
    const aliasWidth = Math.max(...Object.keys(perAccount).map((a) => a.length));
    for (const [alias, stats] of Object.entries(perAccount)) {
      console.log(`    ${alias.padEnd(aliasWidth)}  ${stats.requests} req${stats.requests === 1 ? '' : 's'}  (${stats.subscriptionPercent}% subscription)`);
    }
  }
  console.log('');
}

/**
 * `dario tui` (or `dario` with no args) — opens the interactive
 * terminal UI. v4 entry point.
 *
 * The TUI is a viewer/configurator; it expects a `dario proxy`
 * already running locally for live analytics. When no proxy is
 * reachable, each tab degrades gracefully — Status shows
 * "unreachable" with the start-command hint, Analytics + Hits show
 * the same. Accounts + Backends + Config don't need the proxy at
 * all (they read disk directly).
 *
 * Bails out early if stdin isn't a TTY — the TUI can't function in
 * a pipe / redirect. The error message points at `dario proxy` (the
 * non-interactive entry) for that case.
 *
 * --port=<n>     target a non-default proxy port (default 3456)
 * --api-key=KEY  authenticate against a DARIO_API_KEY-protected proxy
 */
async function tui() {
  if (!process.stdin.isTTY) {
    console.error('[dario] TUI requires an interactive terminal.');
    console.error('  Pipe / redirect detected on stdin.');
    console.error('  Run `dario proxy` for the non-interactive proxy server,');
    console.error('  or `dario --no-tui` to print help instead.');
    process.exit(1);
  }
  const portArg = args.find((a) => a.startsWith('--port='));
  const port = portArg ? parseInt(portArg.split('=')[1]!, 10) : 3456;
  const apiKeyArg = args.find((a) => a.startsWith('--api-key='));
  const apiKey = apiKeyArg
    ? apiKeyArg.split('=')[1]
    : (process.env['DARIO_API_KEY'] || undefined);
  const { startTuiApp } = await import('./tui/tui-app.js');
  await startTuiApp({
    version: pkgVersion(),
    proxyUrl: `http://127.0.0.1:${port}`,
    apiKey,
  });
}

function pkgVersion(): string {
  try {
    // Read from the same package.json the rest of the CLI uses.
    const pkgUrl = new URL('../package.json', import.meta.url);
    const fs = require('node:fs') as typeof import('node:fs');
    return JSON.parse(fs.readFileSync(pkgUrl, 'utf-8')).version || 'unknown';
  } catch { return 'unknown'; }
}

/**
 * `dario add <who> [NAME]` — one verb for "give dario another subscription to
 * draw on", added in v6.0.0.
 *
 * This is the command dario#1009 actually asked for. Until now the answer was
 * "run `dario codex add` instead", which is a worse answer than it looks: by
 * v6.0.0 a Codex account is no longer a niche OpenAI-path add-on but one of two
 * symmetric subscriptions either of which can carry the whole deployment, and
 * the command surface should say so. `add` names WHOSE plan you are attaching,
 * which is the distinction that actually matters to someone holding two
 * consumer subscriptions and no API keys.
 *
 * It dispatches to the existing implementations rather than duplicating them —
 * there is exactly one add-a-Codex-account code path, and this is a second door
 * into it. `dario codex add` keeps working unchanged and undeprecated.
 *
 * The name defaults to the vendor word, so the bare `dario add altman` from the
 * issue works end to end instead of erroring on a missing alias.
 */
async function add() {
  const who = (args[1] ?? '').toLowerCase();
  const CODEX = new Set(['altman', 'chatgpt', 'openai', 'codex', 'gpt']);
  const CLAUDE = new Set(['amodei', 'claude', 'anthropic']);
  const GROK = new Set(['grok', 'xai']);

  if (CODEX.has(who)) {
    // Reshape argv into the `codex add [NAME]` form and reuse that one path.
    // The name defaults to the vendor word; a flag in its place (--force-reauth) is not a name.
    if (!args.slice(2).some((a) => !a.startsWith('-'))) args.push(who);
    args[1] = 'add';
    return codex();
  }
  if (GROK.has(who)) {
    args[2] = args[2] ?? 'grok';
    args[1] = 'add';
    return grok();
  }
  if (who === 'antigravity') {
    // The name defaults to the vendor word here too; a flag in its place is not a name.
    if (!args.slice(2).some((a) => !a.startsWith('-'))) args.push('antigravity');
    args[1] = 'add';
    return antigravity();
  }
  if (CLAUDE.has(who)) {
    if (args[2]) {
      console.error('');
      console.error(`  Claude accounts are named during login, not on the command line.`);
      console.error(`  Run \`dario add ${who}\` and follow the browser flow.`);
      console.error('');
      process.exit(1);
    }
    return login();
  }

  console.error('');
  console.error(who ? `  Unknown provider: ${who}` : '  Usage: dario add <provider> [NAME]');
  console.error('');
  console.error('    dario add altman [NAME]   a ChatGPT subscription (Codex backend)');
  console.error('    dario add amodei          a Claude subscription (adds a pool seat)');
  console.error('    dario add grok [NAME]     a Grok subscription (Plus or higher)');
  console.error('    dario add antigravity [NAME] --accept-risk');
  console.error('                              an Antigravity account, against Google\'s terms (docs/antigravity.md)');
  console.error('');
  console.error('  Aliases: altman = chatgpt/openai/codex/gpt, amodei = claude/anthropic, grok = xai.');
  console.error('');
  process.exit(1);
}

// Main
/**
 * `dario compare` — read the shadow-compare log.
 *
 * The records have existed since v6.0.0 with nothing to read them with, which
 * is how a week-long bake-off on a production box collected 919 failed
 * comparisons without anyone noticing (#1306): the reason was in the files,
 * and nobody opens 919 files. This prints the answer instead.
 *
 * --dir=PATH   read somewhere other than ~/.dario/compare
 * --json       the summary as JSON, for a dashboard or a diff over time
 */
async function compare(): Promise<void> {
  const { DEFAULT_COMPARE_DIR, readCompareDir, summarizeCompareRecords, formatCompareReport } =
    await import('./compare-report.js');
  const dirArg = args.find(a => a.startsWith('--dir='));
  const dir = dirArg ? dirArg.slice('--dir='.length) : DEFAULT_COMPARE_DIR;
  const summary = summarizeCompareRecords(readCompareDir(dir));
  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify({ dir, ...summary }, null, 2) + '\n');
    return;
  }
  for (const line of formatCompareReport(summary, dir)) console.log(line);
}

const commands: Record<string, () => Promise<void>> = {
  login,
  status,
  proxy,
  refresh,
  resume,
  logout,
  accounts,
  keys,
  add,
  codex,
  grok,
  antigravity,
  backend,
  shim,
  subagent,
  mcp,
  doctor,
  config,
  upgrade,
  usage,
  compare,
  tui,
  help,
  version,
  '--help': help,
  '-h': help,
  '--version': version,
  '-V': version,
};

/**
 * Decide whether this module is being invoked as the CLI entry point or
 * imported as a library. Pure, exported for tests; the file-bottom uses
 * it with `process.argv[1]` + `import.meta.url` + `fs.realpathSync`.
 *
 * The pre-v3.31.19 implementation was a strict string compare —
 *   import.meta.url === pathToFileURL(process.argv[1]).href
 * — which silently failed on every npm-global install because the bin
 * shim path (e.g. `/usr/local/bin/dario`) is a symlink to `dist/cli.js`.
 * `argv[1]` arrived as the *symlink* path while `import.meta.url`
 * resolved through the symlink to the real file. They never matched,
 * the guard returned false, and the entire CLI body was gated out —
 * `dario doctor`, `dario proxy`, every command produced zero output and
 * exited 0. Reported as dario#143 by @tetsuco.
 *
 * The fix: also check the symlink-resolved path. `realpathSync`
 * canonicalizes the argv[1] symlink into the same on-disk path that
 * `import.meta.url` already represents, so a global-install bin-shim
 * invocation matches. Direct invocation (`node dist/cli.js`) still
 * matches via the first leg. Test-side imports of named exports still
 * don't match either leg, which preserves the original purpose of the
 * guard from #137 (v3.31.15).
 */
export function isMainEntry(
  argv1: string | undefined | null,
  moduleHref: string,
  realpath: (p: string) => string = realpathSync,
): boolean {
  if (typeof argv1 !== 'string' || argv1.length === 0) return false;
  if (moduleHref === pathToFileURL(argv1).href) return true;
  try {
    return moduleHref === pathToFileURL(realpath(argv1)).href;
  } catch {
    return false;
  }
}

// Main-entry guard. Only run the Bun auto-relaunch and handler dispatch
// when this module is the direct CLI entry point.
const isDirectEntry = isMainEntry(process.argv[1], import.meta.url);

if (isDirectEntry) {
  // Bun auto-relaunch for TLS fingerprint fidelity. Only meaningful when
  // dario is the direct entry — if we're imported, whoever imported us
  // already chose their runtime.
  if (!('Bun' in globalThis) && !process.env.DARIO_NO_BUN) {
    try {
      const { execFileSync, spawn } = await import('node:child_process');
      const { forwardSignals, relaunchExitCode } = await import('./relaunch-signals.js');
      execFileSync('bun', ['--version'], { stdio: 'ignore', timeout: 3000 });
      const child = spawn('bun', ['run', ...process.argv.slice(1)], {
        stdio: 'inherit',
        env: { ...process.env, DARIO_NO_BUN: '1' },
      });
      // The child owns the graceful shutdown; as PID 1 in a container this
      // process would otherwise drop SIGTERM and docker stop would SIGKILL both.
      forwardSignals(child);
      child.on('exit', (code, signal) => process.exit(relaunchExitCode(code, signal)));
      // Prevent this process from continuing
      await new Promise(() => {});
    } catch {
      // Bun not available, continue with Node
    }
  }

  const handler = commands[command];
  if (!handler) {
    console.error(`Unknown command: ${command}`);
    console.error('Run `dario help` for usage.');
    process.exit(1);
  }

  handler().catch(err => {
    console.error('Fatal error:', sanitizeError(err));
    process.exit(1);
  });
}

/**
 * `dario accounts identity` — which client identity each seat presents in
 * `metadata.user_id`, where it came from, and which seats share one across
 * DIFFERENT accounts (dario#1244, 2026-09-08). `--fresh <alias>...` / `--all`
 * rewrites the named seats' identity; the running proxy presents the new one
 * on each seat's next request, no restart.
 */
export async function runAccountsIdentity(args: string[]): Promise<void> {
  const fresh = args.includes('--fresh');
  const all = args.includes('--all');
  const named = args.slice(2).filter((a) => !a.startsWith('--'));
  const accounts = await loadAllAccountsForIdentity();
  if (fresh) {
    const targets = all ? accounts.map((a) => a.alias) : named;
    if (targets.length === 0) {
      console.error('');
      console.error('  Usage: dario accounts identity --fresh <alias> [<alias>...]   or   --fresh --all');
      console.error('');
      process.exit(1);
    }
    const done = await regenerateClientIdentity(targets);
    for (const alias of done) console.log(`[dario] "${alias}": fresh client identity written — the running proxy presents it on the seat's next request.`);
    const missing = targets.filter((t) => !done.includes(t));
    for (const alias of missing) console.error(`[dario] No account "${alias}" found.`);
    if (missing.length > 0) process.exit(1);
    return;
  }
  console.log('');
  console.log('  dario — Client identity per seat');
  console.log('  ────────────────');
  console.log('');
  const byIdentity = new Map<string, string[]>();
  for (const a of accounts) {
    const k = `${a.deviceId}|${a.accountUuid}`;
    const list = byIdentity.get(k);
    if (list) list.push(a.alias); else byIdentity.set(k, [a.alias]);
  }
  for (const a of accounts) {
    const source = a.identityFrom ?? (a.deviceId ? 'unrecorded' : 'none');
    const who = a.accountEmail ? maskEmail(a.accountEmail) : a.accountId ? `${a.accountId.slice(0, 8)}…` : 'not yet identified';
    const shared = (byIdentity.get(`${a.deviceId}|${a.accountUuid}`) ?? []).filter((x) => x !== a.alias);
    const sharedNote = shared.length > 0 ? `  ·  same client identity as ${shared.join(', ')}` : '';
    console.log(`    ${a.alias.padEnd(20)} identity ${source.padEnd(11)} device ${(a.deviceId || '(empty)').slice(0, 8)}…  account ${who}${sharedNote}`);
  }
  const spanning = [...byIdentity.values()].filter((aliases) => {
    if (aliases.length < 2) return false;
    const ids = new Set(aliases.map((al) => accounts.find((a) => a.alias === al)?.accountId));
    return ids.size > 1 || ids.has(undefined);
  });
  console.log('');
  if (spanning.length > 0) {
    console.log(`  ⚠ ${spanning.length} client identit${spanning.length === 1 ? 'y is' : 'ies are'} shared across different (or unidentified) accounts.`);
    console.log('    Anthropic ties usage and limits to the identity it sees. Give each seat its own:');
    console.log(`      dario accounts identity --fresh ${spanning.flat().join(' ')}`);
  } else {
    console.log('  OK every seat presents its own client identity, or shares one only with the same account.');
  }
  console.log('');
}
