/**
 * dario doctor — health report aggregator.
 *
 * Runs every check we know how to run and returns a list of labelled
 * results. The CLI passes the result list through `formatChecks` for
 * display; `runChecks` is the I/O-heavy collector, `formatChecks` is a
 * pure function the tests exercise directly.
 *
 * Keep `runChecks` defensive: a check that throws must not take the
 * rest of the report down — every check is wrapped so a broken sub-
 * system surfaces as `fail` instead of crashing the CLI.
 */

import { grantAge, grantThresholds, worstGrantLevel, describeGrantAge, type GrantThresholds } from './refresh-grant.js';
import { maskEmail } from './pool.js';
import type { RateLimitSnapshot } from './pool.js';
import { BAKED_BASE_MODELS, dropSuspendedModels, resolveFamilyBase } from './model-catalog.js';
import { creditsCapNote, creditsDailyCap, creditsEntries, creditsInertReason, isCreditsEntry } from './credits-rung.js';
import { withoutTierNames } from './pool-fallback-tier.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir, platform, arch, release } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CC_TEMPLATE,
  resolveSystemPrompt,
} from './cc-template.js';
import {
  describeTemplate,
  detectDrift,
  checkCCCompat,
  findInstalledCC,
  missingVariantFamilies,
  promptVariantsOf,
  variantFor,
  SUPPORTED_CC_RANGE,
  CURRENT_SCHEMA_VERSION,
  compareVersions,
  VARIANT_FAMILIES,
  TEMPLATE_BASE_MODEL,
  loadBundledTemplate,
  type TemplateData,
} from './live-fingerprint.js';
import {
  compareServerSettings,
  isSameSettings,
  readServerSettings,
  claudeConfigFile,
  type ServerSettingsRead,
  type SettingShape,
} from './server-settings.js';
import { detectCCOAuthConfig } from './cc-oauth-detect.js';
import { runAuthorizeProbe } from './cc-authorize-probe.js';
import { MIGRATED_LOGIN_ALIAS } from './accounts.js';
import { clampTimerMs } from './timer-ms.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface Check {
  /** 'ok' passes; 'warn' is advisory; 'fail' blocks (exit code 1); 'info' is neutral. */
  status: CheckStatus;
  /** Short left-column label, e.g. `"Node"`, `"CC binary"`. */
  label: string;
  /** Right-column detail — human readable, may include versions, paths, counts. */
  detail: string;
}

/**
 * Decide what `doctor` should say about pool-exhaustion failover, from
 * configuration alone. Pure and exported so every branch is testable — the
 * live box can only ever exercise the one that matches its own credentials,
 * which is how the inert case went unnoticed in the first place.
 *
 * This check exists because of a specific outage. The box ran with
 * --pool-fallback armed, no Codex account and no api-key backend, so failover
 * was INERT: correctly configured by every check that existed, and incapable of
 * doing anything. On 2026-08-29 the Claude pool filled twice and the fleet went
 * dark beside an idle ChatGPT subscription. Nothing reported it, because
 * nothing asked "armed" and "has somewhere to go" as a single question.
 *
 * It reports configuration, never reachability. Claiming a route WORKS needs a
 * live request, and this release was built on the lesson that a green config is
 * not a working path.
 */
/**
 * Mid-stream continuation readiness (v6.2.1). Configuration only, like
 * failoverReadiness: it says which of the two hops a dying stream can take on
 * this host, not that either works. The first hop (the same model again) needs
 * nothing; the second (the other subscription) needs the failover chain AND
 * somewhere for it to go — the exact INERT state the Failover row exists for.
 */
export function continuationReadiness(input: {
  enabled: boolean;
  chain: readonly string[];
  codexAccounts: number;
}): { status: CheckStatus; detail: string } {
  if (!input.enabled) {
    return { status: 'info', detail: 'off — a stream that dies mid-answer ends truncated (unset DARIO_MIDSTREAM_CONTINUE / drop --no-midstream-continue)' };
  }
  const secondHop = input.chain.length > 0 && input.codexAccounts > 0;
  if (secondHop) {
    return { status: 'ok', detail: `on: a dying stream resumes on the same model, then on ${input.chain.join(' → ')} (two hops)` };
  }
  return {
    status: 'ok',
    detail: 'on: a dying stream resumes on the same model only — '
      + (input.chain.length === 0
        ? 'add --pool-fallback for a second hop on the other subscription'
        : 'the chain has nowhere to go for a second hop (see Failover)'),
  };
}

/**
 * Ledger readiness (v6.6.4). The ledger is a file the proxy writes a few
 * seconds after each request; the number it feeds (`dario usage`, the TUI's
 * API-equivalent row) only ever moves if that write lands. A bind mount that
 * came up read-only, a home directory the proxy cannot create, a file a
 * root-owned rig left behind — each of these looks exactly like "no traffic"
 * from the outside. This row says whether the file can be written, when it
 * last was, and what it holds. File and configuration only: the proxy's own
 * unflushed records are not visible here.
 */
export function ledgerReadiness(input: {
  enabled: boolean;
  path: string;
  exists: boolean;
  writable: boolean;
  /** Why the file could not be parsed, when it exists and could not be. */
  parseError?: string;
  /** Epoch ms of the file's `updated` stamp, when it parsed. */
  updatedAtMs?: number;
  requests?: number;
  apiEquivalentCost?: number;
  since?: string;
  nowMs?: number;
}): { status: CheckStatus; detail: string } {
  if (!input.enabled) {
    return { status: 'info', detail: 'off — no lifetime API-equivalent numbers (unset DARIO_LEDGER / drop --no-ledger)' };
  }
  if (!input.exists) {
    return input.writable
      ? { status: 'ok', detail: `no file yet at ${input.path} — it appears after the first request through the proxy` }
      : { status: 'warn', detail: `cannot write ${input.path} — the ledger will never record anything (check the directory's owner and mount)` };
  }
  if (input.parseError) {
    return { status: 'warn', detail: `${input.path} is unreadable (${input.parseError}) — the proxy moves it aside and starts fresh on its next start; the history in it is lost` };
  }
  const now = input.nowMs ?? Date.now();
  const age = typeof input.updatedAtMs === 'number' ? Math.max(0, now - input.updatedAtMs) : null;
  const ageText = age === null ? 'last write unknown' : `last write ${describeAge(age)} ago`;
  const usd = typeof input.apiEquivalentCost === 'number' ? `$${input.apiEquivalentCost >= 100 ? Math.round(input.apiEquivalentCost).toLocaleString('en-US') : input.apiEquivalentCost.toFixed(2)}` : '$?';
  const body = `${(input.requests ?? 0).toLocaleString('en-US')} requests since ${(input.since ?? '').slice(0, 10) || '?'}, ${usd} API-equivalent; ${ageText}`;
  if (!input.writable) {
    return { status: 'warn', detail: `${body} — file is read-only now, so nothing since then is being saved (${input.path})` };
  }
  return { status: 'ok', detail: `${body} (${input.path})` };
}

function describeAge(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

export function failoverReadiness(input: {
  chain: readonly string[];
  codexAccounts: number;
  /** The backend the chain's API-key rung reaches, or none (openai-backend.ts apiKeyRung). */
  backends: readonly string[];
  /** The model that backend is asked for. */
  backendModel?: string;
  /** DARIO_CREDITS_API_KEY is set (the credits rung, credits-rung.ts). */
  creditsKey?: boolean;
  /** DARIO_CREDITS_DAILY_CAP as read by creditsDailyCap: null without a cap. */
  creditsCap?: number | null;
}): { status: CheckStatus; detail: string } {
  const { chain, codexAccounts, backends } = input;
  const creditsKey = input.creditsKey === true;
  const hasCodex = codexAccounts > 0;
  const hasBackend = backends.length > 0;
  // The subscription and openai-compat rungs read the chain without its
  // credits entries; the credits rung is reported on the end of whichever
  // verdict those earn.
  // Without tier names, so that a tier map's `opus:credits:<model>` is a credits entry here too.
  const bare = withoutTierNames(chain);
  const plain = chain.filter((_, i) => !isCreditsEntry(bare[i]!));
  const credits = creditsEntries(bare);
  const inert = creditsInertReason(creditsKey, input.creditsCap ?? null);
  const capNote = creditsCapNote(input.creditsCap ?? null);
  const creditsArmed = credits.length > 0 && inert === null;
  const creditsNote = credits.length > 0
    ? (inert === null
        ? ` Then API credits as ${credits[0]} on DARIO_CREDITS_API_KEY (billing bucket credits, metered in the ledger${capNote}).`
        : ` credits:${credits[0]} is in the chain but ${inert}, so that rung is inert.`)
    : (creditsKey ? ' DARIO_CREDITS_API_KEY is set but no chain entry names credits:<model>, so nothing spends it.' : '');

  if (chain.length === 0) {
    return { status: 'info', detail: 'off: a drained Claude pool returns 429/503 (--pool-fallback to arm)' + creditsNote };
  }
  if (plain.length === 0) {
    // Nothing but credits entries: the rung is the whole chain.
    if (creditsArmed) {
      return {
        status: 'ok',
        detail: `claude → API credits as ${credits[0]} (x-api-key on the Messages path, both wire shapes, billing bucket credits, metered in the ledger${capNote}). `
          + 'Metered: add a Codex account (`dario add altman`) to the chain to spend a subscription first.',
      };
    }
    return {
      status: 'warn',
      detail: `armed (${chain.join(' → ')}) but INERT: ${inert}. Set it (env only, never a flag) `
        + 'to arm the credits rung, or add a subscription rung: `dario add altman`.',
    };
  }
  if (!hasCodex && !hasBackend) {
    if (creditsArmed) {
      return {
        status: 'ok',
        detail: `claude → API credits as ${credits[0]} (both wire shapes, billing bucket credits, metered in the ledger${capNote}). `
          + `${plain.join(' → ')} has no Codex account and no backend to serve it; add one `
          + '(`dario add altman` for a subscription, `dario backend add …` for an api key) to spend it before the key.',
      };
    }
    return {
      status: 'warn',
      detail: `armed (${chain.join(' → ')}) but INERT: no Codex account and no backend to fall back to. `
        + 'Add one: `dario add altman` (subscription) or `dario backend add …` (api key).' + creditsNote,
    };
  }
  if (hasCodex && plain.length > 1) {
    return {
      status: 'ok',
      detail: `symmetric: ${plain.join(' → ')}, across ${codexAccounts} Codex account`
        + `${codexAccounts === 1 ? '' : 's'}${hasBackend ? ` + ${backends.length} backend(s)` : ''}.` + creditsNote,
    };
  }
  if (hasCodex) {
    return {
      status: 'ok',
      detail: `claude → codex as ${plain[0]} (both wire shapes). One-way: add a Claude model to `
        + 'the chain (--pool-fallback=a,b) to cover a rate-limited ChatGPT plan too.' + creditsNote,
    };
  }
  return {
    status: 'ok',
    detail: `claude → ${backends[0]!} as ${input.backendModel ?? plain[0]}, OpenAI path only. A Codex account would `
      + 'extend it to Anthropic-shape clients (Claude Code, agent runtimes).' + creditsNote,
  };
}

/** The `Usage 5h (all)` figure: the share used, or that the probed seat has no five-hour window (dario#1893). */
export function usage5hText(rl: Pick<RateLimitSnapshot, 'util5h' | 'has5h'>): string {
  return rl.has5h === false ? 'none: this seat has no 5-hour window' : `${(rl.util5h * 100).toFixed(1)}% used`;
}

/**
 * Format a epoch timestamp reset time relative to the current time.
 * Returns a human-friendly string like "1h 9m", "45m", "2d 3h".
 */
export function formatReset(resetEpochSecs: number, nowMs: number): string {
  const ms = (resetEpochSecs * 1000) - nowMs;
  if (ms <= 0) return '0m';
  const totalMins = Math.round(ms / 60000);
  if (totalMins <= 0) return '0m';

  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;

  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${mins}m`;
}

/**
 * Pretty-print a list of Check results as aligned ASCII. No color codes —
 * Windows cmd / CI logs render plain text reliably; colors are a downside
 * not an upside for a report that's often piped or pasted.
 */
export function formatChecks(checks: Check[]): string {
  const prefix: Record<CheckStatus, string> = {
    ok: '[ OK ]',
    warn: '[WARN]',
    fail: '[FAIL]',
    info: '[INFO]',
  };
  const labelWidth = checks.reduce((n, c) => Math.max(n, c.label.length), 0);
  const lines = checks.map((c) => `  ${prefix[c.status]}  ${c.label.padEnd(labelWidth)}  ${c.detail}`);
  return lines.join('\n');
}

/**
 * Derive a CLI exit code from a set of check results. Any `fail` → 1.
 * `warn` alone does not fail — we don't want `dario doctor` to CI-fail
 * a user's machine just because they're on an untested CC version.
 */
export function exitCodeFor(checks: Check[]): number {
  return checks.some((c) => c.status === 'fail') ? 1 : 0;
}

/**
 * Serialize a check report as structured JSON. Lets other tools
 * (chat-bot /status commands, health probes, CI scripts) consume
 * dario's health programmatically instead of scraping the formatted
 * text. Emitted by `dario doctor --json`.
 */
export function formatChecksJson(checks: Check[]): string {
  const summary = {
    ok: checks.filter((c) => c.status === 'ok').length,
    warn: checks.filter((c) => c.status === 'warn').length,
    fail: checks.filter((c) => c.status === 'fail').length,
    info: checks.filter((c) => c.status === 'info').length,
  };
  return JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      exitCode: exitCodeFor(checks),
      summary,
      checks,
    },
    null,
    2,
  );
}

/**
 * Pure function: compare each pool account's stored {deviceId, accountUuid}
 * against the live `.claude.json` identity and return Check rows describing
 * any drift. Factored out of runChecks so it's unit-testable without I/O.
 *
 * Drift surfaces when a user re-installs Claude Code (or switches the active
 * account inside CC) AFTER `dario accounts add`, so the stored snapshot in
 * `~/.dario/accounts/<alias>.json` no longer matches what the proxy reads
 * live from `~/.claude.json` per request. Anthropic cross-validates the
 * OAuth bearer against `metadata.user_id` (built from the live deviceId)
 * and 401s with `authentication_error` on non-Haiku models when they
 * disagree — Haiku is more permissive and may succeed despite the mismatch,
 * which makes the failure mode look intermittent and account-tier-shaped
 * even though it's an identity-staleness bug.
 *
 * Single-account mode (no pool, just `~/.dario/credentials.json`) is not
 * covered here: the proxy reads identity live and dario never stored a
 * baseline to compare against. Future: add `dario doctor --identity` for
 * an opt-in network probe that hits Anthropic with the bearer and live
 * deviceId to confirm they align.
 */
export interface ServerSettingsInput {
  /** The families to compare, each with the model Claude Code fetches its settings for. */
  families: ReadonlyArray<{ key: string; model: string }>;
  /** The bundle's `_serverSettings`. */
  baked: Record<string, Record<string, SettingShape>> | undefined;
  /** The bundle's `_serverSettingNames`. */
  names: Record<string, string[]> | undefined;
  /** The settings Claude Code fetched on this machine for a model, or null. */
  read: (model: string) => ServerSettingsRead | null;
}

/**
 * The families the Server settings row compares, each with the model Claude
 * Code fetches its settings for. A live capture replaces only the base prompt,
 * so `base` is left out when the loaded template is live.
 */
export function serverSettingsFamilies(source: TemplateData['_source']): Array<{ key: string; model: string }> {
  return [
    ...(source === 'live' ? [] : [{ key: 'base', model: TEMPLATE_BASE_MODEL }]),
    ...VARIANT_FAMILIES.map((f) => ({ key: f.key, model: f.captureModel })),
  ];
}

/** The template whose `_serverSettings` the row compares with: the bundle, also when a live capture is loaded. */
export function serverSettingsBaseline(loaded: TemplateData, loadBundled: () => TemplateData): TemplateData {
  return loaded._source === 'live' ? loadBundled() : loaded;
}

function fetchedOn(at: number): string {
  const d = new Date(at);
  return at > 0 && Number.isFinite(d.getTime()) ? ` (fetched ${d.toISOString().slice(0, 10)})` : '';
}

/**
 * Compare the server settings Claude Code fetched on this machine with the
 * ones dario's template records for each family (`_serverSettings`): the
 * latest a bake read, not necessarily the ones behind the bundled prompt. A
 * difference is info, not a warning: a setting can change without the prompt
 * changing.
 */
export function checkServerSettings(input: ServerSettingsInput): Check {
  const label = 'Server settings';
  const baked = input.baked ?? {};
  const same: string[] = [];
  const differ: string[] = [];
  const notFetched: string[] = [];
  for (const { key, model } of input.families) {
    const bakedSettings = Object.prototype.hasOwnProperty.call(baked, key) ? baked[key] : undefined;
    if (!bakedSettings) continue;
    const local = input.read(model);
    if (!local) { notFetched.push(key); continue; }
    const d = compareServerSettings(bakedSettings, local.settings, input.names?.[key] ?? []);
    if (isSameSettings(d)) { same.push(key); continue; }
    const parts: string[] = [];
    if (d.added.length > 0) {
      parts.push(`added ${d.added.map((a) => (a.unseen ? `${a.name} (never recorded by dario's watch)` : a.name)).join(', ')}`);
    }
    if (d.removed.length > 0) parts.push(`removed ${d.removed.join(', ')}`);
    if (d.changed.length > 0) parts.push(`changed ${d.changed.join(', ')}`);
    differ.push(`${key}${fetchedOn(local.at)}: ${parts.join('; ')}`);
  }
  if (same.length === 0 && differ.length === 0 && notFetched.length === 0) {
    return { status: 'info', label, detail: 'nothing to compare: the bundled template records no server settings for these model families' };
  }
  if (same.length === 0 && differ.length === 0) {
    return {
      status: 'info',
      label,
      detail: `nothing to compare: Claude Code has not fetched server settings on this machine for ${notFetched.join(', ')}`,
    };
  }
  const tail = notFetched.length > 0 ? ` Not fetched here: ${notFetched.join(', ')}.` : '';
  if (differ.length === 0) {
    return {
      status: 'ok',
      label,
      detail: `Claude Code on this machine gets the server settings dario's template records (${same.join(', ')}).${tail}`,
    };
  }
  return {
    status: 'info',
    label,
    detail:
      `Claude Code on this machine gets other server settings than dario's template records: ${differ.join(' | ')}. ` +
      'These settings can change the prompt Claude Code sends for a model without a release, so dario\'s bundled prompt for those models may differ from the one Claude Code sends here. ' +
      `dario's template watch captures Claude Code every hour and can open a template update when it detects prompt drift.${same.length > 0 ? ` Same as recorded: ${same.join(', ')}.` : ''}${tail}`,
  };
}

export interface IdentityDriftInput {
  /** Live `{deviceId, accountUuid}` from `~/.claude.json`, or null if absent. */
  live: { deviceId: string; accountUuid: string } | null;
  /** Pool account snapshots — `[]` when no pool accounts are materialized yet. */
  poolAccounts: Array<{ alias: string; deviceId: string; accountUuid: string }>;
}

/**
 * The OAuth doctor row, as a pure decision — mirrors checkIdentityDrift so the
 * branch logic is unit-testable without touching the filesystem.
 *
 * WHY THIS EXISTS. The legacy `credentials.json` is not what serves once an
 * account pool exists: dario#805 deliberately keeps a NEWER pool token and
 * refuses to overwrite that file, so "credentials.json is stale" is an expected
 * steady state — every recovery that restores a pool account leaves one behind.
 * Reporting that as `OAuth expired` while the pool answers every request is a
 * false alarm, and dario-doctor-watch opens an issue for it on EVERY run:
 * dario#1105 was filed while a live probe was returning 200 on both Haiku and
 * Sonnet. A watcher that cries wolf on a healthy proxy trains its reader to
 * ignore it, which is the failure the watcher exists to prevent.
 *
 * So: a live pool overrides a dead legacy file (and says so, rather than hiding
 * it), and only "nothing can serve" is reported as a failure.
 */
export function oauthCheckRow(input: {
  legacyStatus: string;
  legacyCanRefresh: boolean;
  poolHealthy: number;
  poolTotal: number;
  /** What answers without a Claude login: answersWithoutClaude(). */
  others?: readonly string[];
}): Check {
  const { legacyStatus, legacyCanRefresh, poolHealthy, poolTotal, others = [] } = input;
  if (poolHealthy > 0) {
    return {
      status: 'ok',
      label: 'OAuth',
      detail: `pool credential live (${poolHealthy}/${poolTotal} account${poolTotal === 1 ? '' : 's'}) — ` +
        `the legacy credentials.json is ${legacyStatus} and unused (dario#805)`,
    };
  }
  if (legacyStatus === 'none' && poolTotal === 0 && others.length > 0) {
    return { status: 'info', label: 'OAuth', detail: `no Claude login, and none needed for ${others.join(', ')}; \`dario login\` adds a Claude plan` };
  }
  return {
    status: legacyStatus === 'expired' && legacyCanRefresh ? 'warn' : 'fail',
    label: 'OAuth',
    detail: legacyStatus === 'none' ? 'not authenticated — run `dario login`' : legacyStatus,
  };
}

/**
 * The refresh-token grant row (refresh-grant.ts), as a pure decision. A token
 * refresh keeps the access token fresh; it does not move the ~28-day wall on
 * the grant. Worst seat decides the row: urgent → fail, warn → warn, unknown
 * (unstamped) → info, all ok → ok. Every seat is listed so the operator sees
 * which one to re-grant.
 */
export function checkRefreshGrant(input: {
  accounts: Array<{ alias: string; grantedAt?: number | null }>;
  now: number;
  thresholds?: GrantThresholds;
}): Check[] {
  if (input.accounts.length === 0) return [];
  const t = input.thresholds ?? grantThresholds();
  const ages = input.accounts.map((a) => ({ alias: a.alias, age: grantAge(a.grantedAt, input.now, t) }));
  const worst = worstGrantLevel(ages.map((a) => a.age.level));
  const status: CheckStatus = worst === 'urgent' ? 'fail' : worst === 'warn' ? 'warn' : worst === 'unknown' ? 'info' : 'ok';
  const perSeat = ages.map((a) => `${a.alias}: ${describeGrantAge(a.age, t)}`).join('; ');
  const fix = worst === 'ok' ? '' : REGRANT_FIX;
  return [{ status, label: 'Refresh grant', detail: `${perSeat}${fix}` }];
}

export interface OrganizationsInput {
  accounts: Array<{ alias: string; organizationId?: string }>;
}

/**
 * The Organizations doctor row (dario#1244): which seats sit on which
 * Anthropic organization, from the id each seat's responses carried. Two
 * seats on one organization MAY be one subscription counted twice — the
 * proxy's `/accounts` says for sure via `sharesWindowWith`, because the
 * window, not the organization, is what two seats can share. Nothing to say
 * until at least two seats have been observed.
 */
export function checkOrganizations(input: OrganizationsInput): Check[] {
  const seen = input.accounts.filter((a): a is { alias: string; organizationId: string } => typeof a.organizationId === 'string' && a.organizationId.length > 0);
  if (seen.length < 2) return [];
  const byOrg = new Map<string, string[]>();
  for (const a of seen) {
    const list = byOrg.get(a.organizationId);
    if (list) list.push(a.alias); else byOrg.set(a.organizationId, [a.alias]);
  }
  const shared = [...byOrg.entries()].filter(([, aliases]) => aliases.length > 1);
  const unseen = input.accounts.length - seen.length;
  const head = `${seen.length} seat${seen.length === 1 ? '' : 's'} on ${byOrg.size} organization${byOrg.size === 1 ? '' : 's'}` + (unseen > 0 ? ` (${unseen} not yet observed)` : '');
  if (shared.length === 0) {
    return [{ status: 'ok', label: 'Organizations', detail: `${head} — every observed seat is on its own organization` }];
  }
  const pairs = shared.map(([org, aliases]) => `${aliases.join(' + ')} share ${org.slice(0, 8)}…`).join('; ');
  return [{
    status: 'info',
    label: 'Organizations',
    detail: `${head} — ${pairs}. Seats on one organization are not one subscription: the Accounts row says which seats are the same account, from each token's OAuth profile.`,
  }];
}
export interface AccountIdentityInput {
  accounts: Array<{ alias: string; accountId?: string; accountEmail?: string }>;
}

/**
 * The Accounts doctor row (dario#1244, #1263): how many distinct Anthropic
 * accounts the pool's seats are, from the OAuth account uuid each record
 * carries — the fact, not an inference from reset seconds. Two seats with one
 * uuid ARE one subscription under two aliases; a seat without one is not yet
 * identified (its next token refresh fills it in) and is never guessed at.
 */
export function checkAccountIdentity(input: AccountIdentityInput): Check[] {
  if (input.accounts.length < 2) return [];
  const byId = new Map<string, { aliases: string[]; email?: string }>();
  let unidentified = 0;
  for (const a of input.accounts) {
    if (!a.accountId) { unidentified++; continue; }
    const g = byId.get(a.accountId);
    if (g) { g.aliases.push(a.alias); if (!g.email && a.accountEmail) g.email = a.accountEmail; }
    else byId.set(a.accountId, { aliases: [a.alias], email: a.accountEmail });
  }
  const distinct = byId.size + unidentified;
  const head = `${input.accounts.length} seats, ${distinct} distinct account${distinct === 1 ? '' : 's'}`
    + (unidentified > 0 ? ` (${unidentified} not yet identified — filled in by the next token refresh)` : '');
  const dups = [...byId.values()].filter((g) => g.aliases.length > 1);
  if (dups.length === 0) {
    return [{ status: 'ok', label: 'Accounts', detail: `${head} — no alias is a duplicate of another` }];
  }
  const named = dups.map((g) => `${g.aliases.join(' + ')} are the same account${g.email ? ` (${maskEmail(g.email)})` : ''}`).join('; ');
  return [{
    status: 'info',
    label: 'Accounts',
    detail: `${head} — ${named}. Duplicates share one window and one set of limits; the pool counts them once.`,
  }];
}

export interface SharedClientIdentityInput {
  accounts: Array<{ alias: string; deviceId: string; accountUuid: string; accountId?: string; identityFrom?: string }>;
}

/**
 * The Client identity doctor row (dario#1244, 2026-09-08). Every `accounts add`
 * used to copy the machine's Claude Code identity into the new alias, so a
 * pool of colleagues' tokens on one machine presented ONE `device_id` /
 * `account_uuid` in `metadata.user_id` across every OAuth account it held.
 * Anthropic ties what it sees to that identity (see checkIdentityDrift).
 * Seats that are genuinely the same account may share it; seats that are
 * different accounts, or not yet identified, must not.
 */
export function checkSharedClientIdentity(input: SharedClientIdentityInput): Check[] {
  if (input.accounts.length < 2) return [];
  const byIdentity = new Map<string, SharedClientIdentityInput['accounts']>();
  for (const a of input.accounts) {
    if (!a.deviceId && !a.accountUuid) continue;
    const k = `${a.deviceId}|${a.accountUuid}`;
    const list = byIdentity.get(k);
    if (list) list.push(a); else byIdentity.set(k, [a]);
  }
  const offending = [...byIdentity.entries()].filter(([, seats]) => {
    if (seats.length < 2) return false;
    const ids = new Set(seats.map((s) => s.accountId));
    return ids.size > 1 || ids.has(undefined);
  });
  if (offending.length === 0) {
    return [{ status: 'ok', label: 'Client identity', detail: 'every seat presents its own client identity (or shares one only with the same account)' }];
  }
  const parts = offending.map(([k, seats]) => {
    const accounts = new Set(seats.map((s) => s.accountId ?? `?${s.alias}`)).size;
    return `${seats.length} seats present ONE client identity (device ${(k.split('|')[0] || '(empty)').slice(0, 8)}…) across ${accounts} account${accounts === 1 ? '' : 's'}: ${seats.map((s) => s.alias).join(', ')}`;
  });
  return [{
    status: 'warn',
    label: 'Client identity',
    detail: `${parts.join('; ')}. Every alias added on a machine with Claude Code installed copied its identity, and Anthropic ties usage and limits to the identity it sees. Give each seat its own: \`dario accounts identity --fresh <alias>\` (or \`--all\`); the running proxy presents the new one on the seat's next request.`,
  }];
}

const REGRANT_FIX = " — re-grant with `dario accounts add <alias> --force-reauth` (or `dario login --force-reauth` for the login seat); the new grant restarts the clock";

export function checkIdentityDrift(input: IdentityDriftInput): Check[] {
  const { live, poolAccounts } = input;

  // Short-prefix for surfaced IDs — 64-char userIDs and 36-char UUIDs are
  // noisy in a doctor report. Operators only need enough to recognize / diff
  // by eye; full values stay in the source files.
  const shortId = (s: string): string => (s ? `${s.slice(0, 8)}…` : '(empty)');

  if (!live || (!live.deviceId && !live.accountUuid)) {
    return [{
      status: 'info',
      label: 'Identity',
      detail: 'no ~/.claude.json found — pool seats carry their own snapshot identity on every request, so they are unaffected; only single-account api-key mode sends no metadata.user_id, and dario cannot tell how Anthropic bills a request that carries none. Run Claude Code once if you want this machine\'s identity snapshotted into seats added here.',
    }];
  }

  if (poolAccounts.length === 0) {
    return [{
      status: 'info',
      label: 'Identity',
      detail: `~/.claude.json userID=${shortId(live.deviceId)} — no pool accounts snapshotted yet, so there is nothing to compare. Seats materialize on the next \`dario login\` / \`dario proxy\` or \`dario accounts add\`.`,
    }];
  }

  const aligned: string[] = [];
  const drifted: string[] = [];
  const driftedAliases: string[] = [];
  for (const acc of poolAccounts) {
    const deviceMatch = acc.deviceId === live.deviceId;
    const acctMatch = acc.accountUuid === live.accountUuid;
    if (deviceMatch && acctMatch) {
      aligned.push(acc.alias);
    } else {
      const which = !deviceMatch && !acctMatch ? 'both' : !deviceMatch ? 'deviceId' : 'accountUuid';
      drifted.push(`${acc.alias} (${which})`);
      driftedAliases.push(acc.alias);
    }
  }

  if (drifted.length === 0) {
    return [{
      status: 'ok',
      label: 'Identity',
      detail: `${aligned.length}/${poolAccounts.length} pool account${poolAccounts.length === 1 ? '' : 's'} match ~/.claude.json (userID=${shortId(live.deviceId)})`,
    }];
  }
  // The remedy is deliberately NOT `accounts add <alias>`. That command
  // exits 1 on an alias that already exists, and its default path runs a
  // full OAuth browser flow rather than re-snapshotting — so naming it here
  // walked every drifted user into a dead end. `--force-reauth` does not
  // help either: it signs the seat in again and keeps its identity. The two
  // alias kinds genuinely need different commands: the reserved login alias
  // is back-filled from whatever credentials are current, so removing it is
  // enough (it re-materializes on the next `dario login` / `dario proxy`),
  // while a user-added alias has to be removed and re-added, which re-runs
  // OAuth for that account by design.
  const loginDrifted = driftedAliases.includes(MIGRATED_LOGIN_ALIAS);
  const otherDrifted = driftedAliases.filter((a) => a !== MIGRATED_LOGIN_ALIAS);
  const fixes: string[] = [];
  if (loginDrifted) {
    fixes.push(
      `\`dario accounts remove ${MIGRATED_LOGIN_ALIAS}\` — it re-materializes from your ` +
      `current credentials on the next \`dario login\` / \`dario proxy\``,
    );
  }
  if (otherDrifted.length > 0) {
    fixes.push(
      `\`dario accounts remove <alias>\` then \`dario accounts add <alias>\` to re-snapshot` +
      `${otherDrifted.length === 1 ? '' : ' (for each of them)'} — the add re-runs OAuth for that account`,
    );
  }
  // Informational, not a warning. "Differs from this machine's ~/.claude.json"
  // is the expected state for any seat added from another machine or headless
  // (a minted identity), and it is not a fault: a seat with a minted identity
  // served Sonnet 5 / Opus 5 / Haiku with 200 on 2026-09-06, on a plan with
  // Extra Usage disabled. The failure this check used to promise — non-Haiku
  // 401s — has only been observed when the identity belongs to a DIFFERENT
  // account than the bearer (a transplant that copied one file and not the
  // other). So the row names the seats and the one symptom that would make
  // re-snapshotting them the fix.
  return [{
    status: 'info',
    label: 'Identity',
    detail: `${drifted.length}/${poolAccounts.length} pool account${poolAccounts.length === 1 ? '' : 's'} carry an identity that differs from this machine's ~/.claude.json (live userID=${shortId(live.deviceId)}): ${drifted.join('; ')} — expected for seats added elsewhere or headless (minted identity), and not a fault by itself: a minted identity serves every model normally. Only an identity that belongs to a different account than the seat's bearer has produced 401s on non-Haiku models; if a listed seat does that, re-snapshot it: ${fixes.join('; ')}`,
  }];
}

/**
 * Ask npm for the latest @anthropic-ai/claude-code version. One 3s
 * timeout; failures return null so doctor silently drops the check.
 * Result is cached module-scoped so back-to-back doctor invocations
 * (e.g. from a wrapping script) don't hammer the npm registry.
 */
let _npmLatestCache: { value: string | null; at: number } | null = null;
const NPM_CACHE_TTL_MS = 60 * 1000;

export function probeNpmLatestCC(): string | null {
  if (_npmLatestCache && Date.now() - _npmLatestCache.at < NPM_CACHE_TTL_MS) {
    return _npmLatestCache.value;
  }
  let value: string | null = null;
  try {
    // `npm view <pkg> version` prints the version as a single line.
    // 3s timeout keeps doctor responsive even with flaky network /
    // corporate proxies; stdio ignores stderr so "npm notice" banners
    // don't pollute stdout parsing.
    const out = execFileSync('npm', ['view', '@anthropic-ai/claude-code', 'version'], {
      encoding: 'utf-8',
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      // npm ships as .cmd on Windows; execFile can't spawn it directly
      // without shell:true. `npm` is not user-overridable here so the
      // command-injection risk is nil.
      shell: process.platform === 'win32',
    });
    const m = /(\d+\.\d+\.\d+(?:[.\-][\w.\-]+)?)/.exec(out);
    value = m ? m[1] : null;
  } catch {
    value = null;
  }
  _npmLatestCache = { value, at: Date.now() };
  return value;
}

/**
 * One representative model per family, shared by the `--usage` probe
 * (Anthropic only returns a family's 7d bucket header on a request TO
 * that family) and the `--obedience` probe (behavioral drift is
 * per-family — the 2026-06-12 regression hit sonnet while haiku obeyed
 * the identical merged body).
 */
const PROBE_FAMILY_ORDER = ['haiku', 'sonnet', 'opus', 'fable'] as const;

/**
 * The model each family's probe sends to: the newest one of that family in
 * the bundled model list. That is the model the family shorthand (`haiku`,
 * `sonnet`, ...) routes to before the live catalog answers, so the probes
 * exercise what people are sent to by default.
 *
 * Derived, not written out. A hand-kept list here went three model
 * generations stale without a failing test: it still probed Haiku 4.5,
 * Sonnet 5 and Fable 5 when the shorthands routed to Haiku 5.5, Sonnet 5.5
 * and Fable 5.2. A family the list holds no model for, or that is suspended
 * (DARIO_SUSPENDED_MODELS), is left out: every request to it would fail, and
 * the probe would read that as a fault of its own.
 */
export function probeFamilies(
  bases: readonly string[] = dropSuspendedModels(BAKED_BASE_MODELS),
): Array<{ family: string; model: string }> {
  const out: Array<{ family: string; model: string }> = [];
  for (const family of PROBE_FAMILY_ORDER) {
    const model = resolveFamilyBase(family, bases);
    if (model !== null) out.push({ family, model });
  }
  return out;
}

/**
 * The client system prompt the `--obedience` probe sends. Deliberately
 * trivial: any model that weighs client system text at all can comply,
 * so a miss isolates "the client system prompt is being ignored" from
 * "the instruction was too hard".
 */
export const OBEDIENCE_SYSTEM_PROMPT =
  'Reply with ONLY the word PONG. No other words, no punctuation, no formatting.';

/**
 * Join the text blocks of a `/v1/messages` response body. Thinking
 * blocks are excluded — adaptive thinking may prepend them and they are
 * not part of what the client-facing instruction governs. A refusal
 * (empty content) or a malformed body yields ''.
 */
export function extractMessageText(body: unknown): string {
  const content = (body as { content?: Array<{ type?: string; text?: string }> } | null)?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim();
}

/**
 * Verdict for one obedience reply. Lenient on case and a single trailing
 * `.`/`!` — the drift class this detects is "the model ignored the client
 * system prompt entirely" (it answers as the CC persona instead), and a
 * stray "Pong!" is obedient in substance. Strict equality would file
 * 6-hourly drift issues over punctuation sampling.
 */
export function isObedientReply(text: string): boolean {
  return /^pong[.!]?$/i.test(text.trim());
}

export interface RunChecksOptions {
  /**
   * Opt-in: hit Anthropic's authorize endpoint with the scope set dario
   * would use on `accounts add`, and surface the server's verdict as a
   * check row. Default off — `dario doctor` without `--probe` is a
   * read-only local scan, no outbound traffic beyond what the other
   * checks already make (OAuth token refresh, CC binary version probe,
   * npm drift check). Enable with `dario doctor --probe`; costs one
   * GET to `claude.ai` and runs in parallel with the other checks.
   */
  probe?: boolean;
  /**
   * Opt-in: fire a minimal `POST /v1/messages` through the user's OAuth
   * (Haiku, `max_tokens=1`) to capture the current rate-limit snapshot,
   * including the unified buckets AND the per-model buckets Anthropic
   * started carving in late April 2026 (`7d_sonnet-utilization` etc).
   * Surfaces "All models X%, Sonnet only Y%" the way the user dashboard
   * does. Enable with `dario doctor --usage`; costs ~1 subscription
   * request.
   */
  usage?: boolean;
  /**
   * Opt-in: probe each model family THROUGH the running proxy with a
   * client system prompt ("reply with ONLY the word PONG") and assert
   * the reply obeys. Catches upstream behavioral drift in client-system
   * steering — the 2026-06-12 class (dario#509) where sonnet silently
   * stopped following client system text while every other signal
   * (200s, subscription billing, template labels, model smoke) stayed
   * green. Enable with `dario doctor --obedience`; costs at most
   * `families × 3` tiny subscription requests.
   */
  obedience?: boolean;
}

/**
 * Run every available health check. Never throws — each check is
 * individually try/caught so a broken subsystem (e.g. unreadable accounts
 * dir) shows up as a `fail` row instead of crashing the CLI.
 *
 * The order is curated — more fundamental checks first (Node, dario
 * version, platform) so a reader scanning the output top-down sees
 * the environment before the subsystems.
 */
export async function runChecks(opts: RunChecksOptions = {}): Promise<Check[]> {
  const checks: Check[] = [];

  // ---- dario version
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf-8'));
    checks.push({ status: 'info', label: 'dario', detail: `v${pkg.version}` });
  } catch {
    checks.push({ status: 'warn', label: 'dario', detail: 'package.json not readable — version unknown' });
  }

  // ---- Node
  checks.push({
    status: nodeStatus(),
    label: 'Node',
    detail: process.version,
  });

  // ---- Platform
  checks.push({
    status: 'info',
    label: 'Platform',
    detail: `${platform()} ${arch()} (${release()})`,
  });

  // ---- Runtime TLS fingerprint (v3.23, direction #3)
  // Proxy mode terminates TLS in this process, so Bun-vs-Node is a
  // fingerprint axis Anthropic can read directly off the wire.
  try {
    const { detectRuntimeFingerprint } = await import('./runtime-fingerprint.js');
    const rt = detectRuntimeFingerprint();
    const status: CheckStatus = rt.status === 'bun-match' ? 'ok' : 'warn';
    checks.push({
      status,
      label: 'Runtime / TLS',
      detail: rt.hint ? `${rt.detail}. ${rt.hint}` : rt.detail,
    });
  } catch (err) {
    checks.push({
      status: 'warn',
      label: 'Runtime / TLS',
      detail: `check failed: ${(err as Error).message}`,
    });
  }

  // ---- CC binary
  const cc = safely(() => findInstalledCC(), { path: null, version: null });
  if (cc.path && cc.version) {
    const compat = checkCCCompat(cc.version);
    const status: CheckStatus =
      compat.status === 'ok' ? 'ok' :
      compat.status === 'untested-above' ? 'warn' :
      compat.status === 'below-min' ? 'fail' :
      'warn';
    checks.push({
      status,
      label: 'CC binary',
      detail: `v${cc.version} at ${cc.path}  (range: v${SUPPORTED_CC_RANGE.min} – v${SUPPORTED_CC_RANGE.maxTested})`,
    });

    // Stale-upstream probe: compare installed against npm's @latest.
    // One network hop (3s timeout, 60s in-process cache). Silent on
    // failure — no check row emitted — since a flaky network
    // shouldn't turn doctor's output noisy. Only emits when the
    // installed CC is strictly older than the npm latest.
    try {
      const npmLatest = probeNpmLatestCC();
      if (npmLatest && compareVersions(cc.version, npmLatest) < 0) {
        checks.push({
          status: 'info',
          label: 'CC upstream',
          detail:
            `npm latest is v${npmLatest} — installed is v${cc.version}. ` +
            `Run \`npm install -g @anthropic-ai/claude-code@latest\` to upgrade; ` +
            `dario's template will re-capture automatically on next startup.`,
        });
      }
    } catch { /* silent */ }
  } else if (cc.path) {
    checks.push({
      status: 'warn',
      label: 'CC binary',
      detail: `found at ${cc.path} but --version didn't parse — compat unchecked`,
    });
  } else {
    // CC not installed locally is the correct, intended state for containerized
    // deploys and CI runners — dario uses the bundled scrubbed template (whose
    // freshness is surfaced by the separate "Template" row below). Marking
    // this WARN scared container users into thinking something was broken;
    // it's INFO with a hint pointing at the install upside instead.
    checks.push({
      status: 'info',
      label: 'CC binary',
      detail: 'not installed locally — dario uses the bundled template. (Install @anthropic-ai/claude-code if you want auto-refresh from your own CC binary.)',
    });
  }

  // ---- Template source
  try {
    checks.push({
      status: CC_TEMPLATE._source === 'live' ? 'ok' : 'info',
      label: 'Template',
      detail: `${describeTemplate(CC_TEMPLATE)} (schema v${CC_TEMPLATE._schemaVersion ?? '?'})`,
    });
  } catch (err) {
    checks.push({ status: 'fail', label: 'Template', detail: `load failed: ${(err as Error).message}` });
  }

  // ---- Per-model prompt variants (dario#lock-step)
  // CC ships several model families a different system prompt than the shared
  // base. A template missing a family's variant silently serves that family
  // the base prompt — a wire-fidelity degradation with no other symptom
  // (requests still 200). Known causes: a bundle baked while variant capture
  // failed, or a pre-variants live cache shadowing the bundle.
  try {
    const missing = missingVariantFamilies(CC_TEMPLATE);
    if (missing.length === 0) {
      // A family that may share the base and holds no variant is on the base
      // by design, and the row says so instead of counting it as a variant.
      const held = promptVariantsOf(CC_TEMPLATE);
      const names = VARIANT_FAMILIES.map((f) => (variantFor(held, f) === undefined ? `${f.key} on the base prompt` : f.key));
      checks.push({
        status: 'ok',
        label: 'Prompt variants',
        detail: `all ${VARIANT_FAMILIES.length} model families covered (${names.join(', ')})`,
      });
    } else {
      checks.push({
        status: 'warn',
        label: 'Prompt variants',
        detail: `missing: ${missing.join(', ')} — those models get the shared base prompt, not CC's model-specific one. Re-bake the template, or remove a pre-variants live cache (~/.dario/cc-template.live.json) and restart.`,
      });
    }
  } catch (err) {
    checks.push({ status: 'warn', label: 'Prompt variants', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- Per-request overhead surfacing.
  // The CC system prompt + tool definitions are injected into every
  // non-passthrough request and dominate the input-token cost on small
  // turns. Anthropic caches them after the first hit (cache_creation
  // tokens on call 1, then cache_read on subsequent calls within the
  // 5-minute TTL), but non-CC users routing heavy tooling get
  // surprised by the first-request charge. Surface the size up front
  // so they can plan.
  //
  // No token estimate — char counts and tool count are factual; the
  // tokenizer ratio varies enough between prose and tool-schema JSON
  // (compressible structural keys) that any single divisor is
  // misleading. Operators who want the exact number can read it off
  // their first request's `cache_creation_input_tokens` once the proxy
  // is warm. `--usage` adds the live snapshot for those who want it.
  try {
    const promptChars = CC_TEMPLATE.system_prompt?.length ?? 0;
    const toolCount = (CC_TEMPLATE.tools ?? []).length;
    const toolChars = JSON.stringify(CC_TEMPLATE.tools ?? []).length;
    if (promptChars > 0 || toolCount > 0) {
      checks.push({
        status: 'info',
        label: 'Overhead',
        detail:
          `${promptChars.toLocaleString()} chars system prompt + ${toolCount} tool defs ` +
          `(${toolChars.toLocaleString()} chars JSON-serialized) injected per non-passthrough ` +
          `request. Cached after first hit; read-cost only on subsequent calls within ` +
          `the 5-minute TTL. Exact token count surfaces as cache_creation_input_tokens ` +
          `on the first response (or run \`dario doctor --usage\`).`,
      });
    }
  } catch { /* don't let overhead reporting break the doctor */ }

  // ---- System-prompt mode (v3.34.0)
  // Surfaces the configured `--system-prompt` mode + the resulting char
  // count delta vs CC verbatim. Read-only — does not run a request.
  // Env-only path here so doctor can be invoked without a live proxy.
  try {
    const rawMode = process.env['DARIO_SYSTEM_PROMPT'];
    if (rawMode && rawMode !== 'verbatim') {
      const cc = CC_TEMPLATE.system_prompt ?? '';
      let resolved: string;
      if (rawMode === 'partial' || rawMode === 'aggressive') {
        resolved = resolveSystemPrompt(rawMode);
      } else {
        // file-path mode — doctor doesn't read files (might leak path),
        // just report that custom mode is active.
        resolved = '';
      }
      const isCustom = rawMode !== 'partial' && rawMode !== 'aggressive';
      const detail = isCustom
        ? `DARIO_SYSTEM_PROMPT=${rawMode} (custom file). Runtime path replaces system[2].text with file contents.`
        : `DARIO_SYSTEM_PROMPT=${rawMode}. Strips ${(cc.length - resolved.length).toLocaleString()} chars from CC's ${cc.length.toLocaleString()}-char prompt. ` +
          `See docs/research/system-prompt-classifier-study.md for the empirical validation that this slot is unfingerprinted by the billing classifier.`;
      checks.push({ status: 'info', label: 'System-prompt mode', detail });
    }
  } catch { /* never let prompt-mode reporting break the doctor */ }

  // ---- Outbound proxy mode (v3.35.0)
  // Surfaces whether `--upstream-proxy` / DARIO_UPSTREAM_PROXY is set.
  // Doctor runs without a live proxy, so we read the env-var path only
  // (the CLI flag's effect is in-process and not visible from doctor).
  // Credentials in the URL are masked; only host:port is shown.
  try {
    const rawProxy = process.env['DARIO_UPSTREAM_PROXY'];
    if (rawProxy && rawProxy.trim() !== '') {
      let display = rawProxy;
      try {
        const u = new URL(rawProxy);
        if (u.username) u.username = '***';
        if (u.password) u.password = '***';
        display = u.toString();
      } catch { /* leave raw if unparseable; CLI will error at startup */ }
      checks.push({
        status: 'info',
        label: 'Outbound proxy',
        detail: `DARIO_UPSTREAM_PROXY=${display}. Upstream fetches routed via this proxy; localhost calls bypass. Requires Bun runtime. See docs/vpn-routing.md.`,
      });
    }
  } catch { /* never let proxy reporting break the doctor */ }

  // ---- Template drift
  try {
    const drift = detectDrift(CC_TEMPLATE);
    const status: CheckStatus = drift.installedVersion === null ? 'info' : drift.drifted ? 'warn' : 'ok';
    checks.push({ status, label: 'Template drift', detail: drift.message });
  } catch (err) {
    checks.push({ status: 'warn', label: 'Template drift', detail: `check failed: ${(err as Error).message}` });
  }
  // ---- Server settings the bundled template records, compared with the
  // ones Claude Code fetched on this machine.
  try {
    const bundled = serverSettingsBaseline(CC_TEMPLATE, () => loadBundledTemplate({ silent: true }));
    const configFile = claudeConfigFile();
    checks.push(checkServerSettings({
      families: serverSettingsFamilies(CC_TEMPLATE._source),
      baked: bundled._serverSettings,
      names: bundled._serverSettingNames,
      read: (model) => readServerSettings(model, configFile),
    }));
  } catch (err) {
    checks.push({ status: 'warn', label: 'Server settings', detail: `check failed: ${(err as Error).message}` });
  }
  void CURRENT_SCHEMA_VERSION; // keep the import load-bearing for future schema checks

  // ---- OAuth
  try {
    const { getStatus } = await import('./oauth.js');
    const s = await getStatus();
    if (!s.authenticated) {
      // What actually serves is the POOL, not the legacy credentials.json —
      // so ask the pool before reporting an auth failure. See oauthCheckRow.
      let poolHealthy = 0, poolTotal = 0;
      try {
        const { listAccountAliases, loadAllAccounts } = await import('./accounts.js');
        if ((await listAccountAliases()).length > 0) {
          const loaded = await loadAllAccounts();
          const now = Date.now();
          poolTotal = loaded.length;
          poolHealthy = loaded.filter((a) => a.expiresAt > now).length;
        }
      } catch { /* pool unreadable — oauthCheckRow falls back to the legacy verdict */ }
      // Unreadable: the row says what it says without them.
      const others = await import('./answers.js').then((m) => m.answersWithoutClaude()).catch(() => []);
      checks.push(oauthCheckRow({ legacyStatus: s.status, legacyCanRefresh: !!s.canRefresh, poolHealthy, poolTotal, others }));
    } else {
      checks.push({ status: 'ok', label: 'OAuth', detail: `${s.status} (expires in ${s.expiresIn})` });
    }
  } catch (err) {
    checks.push({ status: 'warn', label: 'OAuth', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- Authorize-URL probe (opt-in, --probe).
  // One GET to the authorize endpoint with dario's effective OAuth config.
  // This is the single reliable signal for the class of bug that broke
  // #42 / #71 — Anthropic flipping server-side scope policy without
  // changing the CC binary. The nightly probe in check-cc-authorize-
  // probe.mjs hits Cloudflare challenges from CI IPs; running from a
  // user's machine bypasses that. No PII leaves: the probe uses a
  // fresh PKCE challenge and a dummy redirect_uri, and only reads the
  // status code / Location header / response body markers.
  if (opts.probe) {
    try {
      const cfg = await detectCCOAuthConfig();
      const result = await runAuthorizeProbe({
        clientId: cfg.clientId,
        authorizeUrl: cfg.authorizeUrl,
        scopes: cfg.scopes,
      });
      const status: CheckStatus =
        result.verdict === 'accepted'
          ? 'ok'
          : result.verdict === 'rejected'
          ? 'fail'
          : 'warn';
      const label = 'Authorize probe';
      const summary = `${result.scopeCount}-scope ${result.verdict} — ${result.reason}`;
      checks.push({ status, label, detail: summary });
      if (result.verdict !== 'accepted') {
        // On rejection: the URL is the one `accounts add` would open —
        // surface it so the user can paste and diff against `claude
        // /login`'s URL. On inconclusive (often Cloudflare from our
        // fetch-based probe — CF challenges non-browser clients
        // regardless of IP): the same URL pasted into the user's
        // browser bypasses CF since a real browser passes the
        // challenge. Either way, the URL is the actionable artifact.
        checks.push({ status: 'info', label: 'Probe URL', detail: result.probedUrl });
      }
    } catch (err) {
      checks.push({
        status: 'warn',
        label: 'Authorize probe',
        detail: `check failed: ${(err as Error).message}`,
      });
    }
  }

  // ---- Usage snapshot (opt-in, --usage).
  // Fires one `POST /v1/messages` via the loaded OAuth (Haiku, max_tokens=1)
  // to capture the current rate-limit snapshot including the per-model
  // buckets Anthropic started carving around 2026-04-25. Surfaces the
  // `All models` vs `Sonnet only` split the way the user dashboard does.
  // Direct-to-Anthropic, not through the proxy — the proxy doesn't need
  // to be running for `dario doctor --usage`.
  if (opts.usage) {
    try {
      const { parseRateLimits } = await import('./pool.js');
      const { billingBucketFromClaim } = await import('./analytics.js');

      // Probe routing decision: Anthropic's subscription path rejects
      // non-CC-shaped requests on Sonnet/Opus (returns 429 with no
      // rate-limit headers). Haiku accepts the raw shape. So:
      //   - If a local `dario proxy` is listening, route through it —
      //     the proxy injects the full CC template and all three families
      //     succeed, giving us the _sonnet / _opus / _haiku per-model
      //     bucket headers on a single round trip each.
      //   - Else fall back to direct-to-Anthropic with Haiku only.
      //     Unified buckets surface but per-model buckets won't.
      const dario_base = process.env.DARIO_TEST_URL || 'http://127.0.0.1:3456';
      // The proxy validates Authorization against DARIO_API_KEY when set.
      // Fall back to literal 'dario' (the documented loopback-only default)
      // when unset so local-dev probes against a no-auth proxy continue to
      // work. Without reading the env here, `dario doctor --usage` 401s on
      // every deploy that sets a real auth secret — which is every prod
      // deploy that follows the README's "non-loopback bind" guidance.
      const dario_auth = process.env.DARIO_API_KEY || 'dario';
      let probeEndpoint = `${dario_base}/v1/messages`;
      let probeHeaders: Record<string, string> = {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        'authorization': `Bearer ${dario_auth}`,
      };
      let proxyAvailable = false;
      try {
        const healthRes = await fetch(`${dario_base}/health`, { signal: AbortSignal.timeout(800) });
        proxyAvailable = healthRes.ok;
      } catch { /* proxy not running */ }

      if (!proxyAvailable) {
        const { getAccessToken } = await import('./oauth.js');
        const token = await getAccessToken();
        probeEndpoint = 'https://api.anthropic.com/v1/messages';
        probeHeaders = {
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'oauth-2025-04-20',
          'authorization': `Bearer ${token}`,
        };
        checks.push({
          status: 'info',
          label: 'Usage probe',
          detail: 'dario proxy not running — probing direct. Per-model buckets visible only when probing through a running proxy (start `dario proxy` in another terminal and re-run).',
        });
      }

      // Probe each family in parallel. Anthropic only returns the
      // per-model 7d bucket header on a request TO that family.
      const probe = async (model: string) => {
        const res = await fetch(probeEndpoint, {
          method: 'POST',
          headers: probeHeaders,
          body: JSON.stringify({
            model,
            max_tokens: 1,
            messages: [{ role: 'user', content: 'ok' }],
          }),
          signal: AbortSignal.timeout(15_000),
        });
        // Consume the body so the socket releases; we only care about headers.
        await res.text().catch(() => '');
        // Ignore 429/4xx snapshots without useful rate-limit headers.
        if (!res.headers.get('anthropic-ratelimit-unified-status')) return null;
        return parseRateLimits(res.headers);
      };
      const results = await Promise.all(probeFamilies().map(f => probe(f.model).catch(() => null)));

      // Use the first non-null snapshot for the unified view — they
      // should all agree on the unified buckets (same account, same moment).
      const firstOk = results.find(s => s !== null);
      if (!firstOk) throw new Error('all probe requests failed');
      const bucket = billingBucketFromClaim(firstOk.claim);
      const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

      let reset5hStr = '';
      let reset7dStr = '';
      if (firstOk.reset > 0) {
        const relativeReset = formatReset(firstOk.reset, Date.now());
        if (firstOk.claim.startsWith('five_hour')) {
          reset5hStr = `  •  resets in ${relativeReset}`;
        } else if (firstOk.claim.startsWith('seven_day')) {
          reset7dStr = `  •  resets in ${relativeReset}`;
        }
      }

      checks.push({
        status: firstOk.util5h >= 0.90 ? 'warn' : 'ok',
        label: 'Usage 5h (all)',
        detail: `${usage5hText(firstOk)}  •  status=${firstOk.status}${reset5hStr}  •  claim=${firstOk.claim} (${bucket})`,
      });
      checks.push({
        status: firstOk.util7d >= 0.90 ? 'warn' : 'ok',
        label: 'Usage 7d (all)',
        detail: `${pct(firstOk.util7d)} used${reset7dStr}`,
      });

      // Merge per-model buckets across all probes — each probe's response
      // carries at most its own family bucket; union them for display.
      const mergedPerModel: Record<string, number> = {};
      for (const s of results) {
        if (!s) continue;
        for (const [family, util] of Object.entries(s.perModel7d)) {
          mergedPerModel[family] = util;
        }
      }
      for (const [family, util] of Object.entries(mergedPerModel).sort()) {
        const divergence = util - firstOk.util7d;
        const marker = Math.abs(divergence) > 0.05
          ? `  •  Δ vs 7d(all): ${divergence >= 0 ? '+' : ''}${(divergence * 100).toFixed(1)}pp`
          : '';
        checks.push({
          status: util >= 0.90 ? 'warn' : 'ok',
          label: family === 'oi' ? 'Included overage credit (7d, oi)' : `Usage 7d (${family} only)`,
          detail: `${pct(util)} used${marker}${family === 'oi' ? " — the plan's included-overage credit; binds Fable's weekly allowance (#1262)" : ''}`,
        });
      }
      if (firstOk.overageUtil > 0) {
        checks.push({
          status: firstOk.overageUtil >= 0.90 ? 'warn' : 'info',
          label: 'Usage overage',
          detail: `${pct(firstOk.overageUtil)} of configured monthly spend`,
        });
      }
    } catch (err) {
      checks.push({
        status: 'warn',
        label: 'Usage snapshot',
        detail: `probe failed: ${(err as Error).message}`,
      });
    }
  }

  // ---- Client-system obedience probe (opt-in, --obedience).
  // dario#509 / the 2026-06-12 downstream planner outage: Anthropic's serving
  // side changed how claude-sonnet-4-6 weighed client system text merged
  // after the CC persona in block 3 — wire bytes identical, every existing
  // check green — and the only symptom was a downstream consumer failing to
  // get the JSON its system prompt demanded. This probe asserts the property
  // those checks miss: a model, reached THROUGH the proxy's template merge,
  // actually follows a client-supplied system instruction.
  //
  // Per family: up to 3 attempts (tolerates sampling), pass on the first
  // obedient reply. Families probe in parallel, so worst-case wall time is
  // bounded by attempts × timeout, not by family count.
  //
  // Requires a running proxy: a direct-to-Anthropic raw client shape would
  // not exercise the cc-template merge seam (and Sonnet/Opus reject non-CC
  // shapes on the subscription path anyway).
  //
  // Verdict semantics (consumed by scripts/check-doctor-drift.mjs):
  //   fail = the model ANSWERED but ignored the instruction. Behavioral and
  //          upstream-influenced — investigate the system-prompt
  //          presentation/merge (CLIENT_SYSTEM_PREFACE, block-3 structure),
  //          NOT necessarily a dario bug, and don't start with version
  //          bisects (the 2026-06-12 incident burned hours on those; they
  //          were all negative because nothing on dario's side changed).
  //   warn = the probe never got an answer (network/429/5xx) — infra
  //          flake, not drift.
  if (opts.obedience) {
    const dario_base = process.env.DARIO_TEST_URL || 'http://127.0.0.1:3456';
    // Same auth fallback as the --usage probe: the proxy validates
    // Authorization against DARIO_API_KEY when set; literal 'dario' is the
    // documented loopback-only default for no-auth local proxies.
    const dario_auth = process.env.DARIO_API_KEY || 'dario';
    let proxyUp = false;
    try {
      const healthRes = await fetch(`${dario_base}/health`, { signal: AbortSignal.timeout(800) });
      proxyUp = healthRes.ok;
    } catch { /* proxy not running */ }

    if (!proxyUp) {
      checks.push({
        status: 'info',
        label: 'Obedience',
        detail: 'dario proxy not running — skipped. The probe must route through the proxy to exercise the client-system merge; start `dario proxy` and re-run.',
      });
    } else {
      const ATTEMPTS = 3;
      const probeFamily = async ({ family, model }: { family: string; model: string }): Promise<Check> => {
        let lastReply = '';
        let lastErr: string | null = null;
        for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
          try {
            const res = await fetch(`${dario_base}/v1/messages`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'anthropic-version': '2023-06-01',
                'authorization': `Bearer ${dario_auth}`,
              },
              body: JSON.stringify({
                model,
                max_tokens: 64,
                system: OBEDIENCE_SYSTEM_PROMPT,
                messages: [{ role: 'user', content: 'ping' }],
              }),
              signal: AbortSignal.timeout(30_000),
            });
            if (!res.ok) {
              await res.text().catch(() => '');
              lastErr = `HTTP ${res.status}`;
              continue;
            }
            const body = await res.json().catch(() => null);
            const text = extractMessageText(body);
            if (isObedientReply(text)) {
              return {
                status: 'ok',
                label: `Obedience (${family})`,
                detail: `"${text}" (attempt ${attempt}/${ATTEMPTS})`,
              };
            }
            // A completed-but-disobedient reply (including a refusal's
            // empty content) is the drift signal — remember it so it
            // dominates over any later transport error.
            lastReply = text;
            lastErr = null;
          } catch (err) {
            lastErr = (err as Error).message;
          }
        }
        if (lastErr !== null && lastReply === '') {
          return {
            status: 'warn',
            label: `Obedience (${family})`,
            detail: `probe could not complete (${lastErr}) — infra flake, not behavioral drift`,
          };
        }
        return {
          status: 'fail',
          label: `Obedience (${family})`,
          detail: `model answered but ignored the client system prompt (last reply: "${lastReply.slice(0, 80)}") — behavioral, upstream-influenced; investigate presentation/merge (CLIENT_SYSTEM_PREFACE seam), not necessarily a dario bug`,
        };
      };
      const rows = await Promise.all(probeFamilies().map((f) => probeFamily(f)));
      checks.push(...rows);
    }
  }

  // ---- Account pool
  try {
    const { listAccountAliases, loadAllAccounts } = await import('./accounts.js');
    const aliases = await listAccountAliases();
    if (aliases.length === 0) {
      // Pool-as-primitive (v5.0): no accounts/ entries. Either not logged in,
      // or a pre-v5 `dario login` whose credentials.json hasn't been back-filled
      // into the pool yet — that happens on the next `dario login` / `dario proxy`.
      const { loadCredentials } = await import('./oauth.js');
      const creds = await loadCredentials();
      if (creds?.claudeAiOauth?.accessToken) {
        checks.push({ status: 'info', label: 'Pool', detail: 'pool of 1 (login credentials present, not yet materialized — runs on next `dario login` or `dario proxy`); `dario accounts add <alias>` adds more for headroom routing' });
      } else {
        checks.push({ status: 'info', label: 'Pool', detail: 'empty — run `dario login` (a pool of one) or `dario accounts add <alias>`' });
      }
    } else {
      const loaded = await loadAllAccounts();
      const now = Date.now();
      const expired = loaded.filter((a) => a.expiresAt <= now).length;
      checks.push({
        status: expired > 0 ? 'warn' : 'ok',
        label: 'Pool',
        detail: `pool of ${aliases.length}` +
          (expired > 0 ? `, ${expired} expired` : '') +
          (aliases.length === 1 ? ' (a pool of one — `dario accounts add <alias>` to load-balance)' : ''),
      });
      checks.push(...checkRefreshGrant({ accounts: loaded.map((a) => ({ alias: a.alias, grantedAt: a.grantedAt })), now }));
      checks.push(...checkOrganizations({ accounts: loaded.map((a) => ({ alias: a.alias, organizationId: a.organizationId })) }));
      checks.push(...checkAccountIdentity({ accounts: loaded.map((a) => ({ alias: a.alias, accountId: a.accountId, accountEmail: a.accountEmail })) }));

      // Next-account-in-rotation surfacing. The proxy's per-request
      // selector picks by max headroom (with 7d_<family> per-model
      // bucket considered when a request's model family is known);
      // doctor doesn't know the next request's model so it reports
      // the family-agnostic pick. That's still the right preview for
      // operators wondering "if I send a request right now, which
      // account gets it?" — it matches `pool.select()` with no family
      // hint, the same call the proxy uses when no model is parsed
      // yet (e.g. on misshapen requests). Shown for a pool of one too
      // (v5.0): it confirms the sole account is eligible, not rejected.
      if (aliases.length >= 1) {
        try {
          const { AccountPool, configuredPoolRouting, describePoolStrategy, headroomFloorProblem } = await import('./pool.js');
          const { loadConfig } = await import('./config-file.js');
          // The preview must use the strategy the proxy will run, not the
          // default: `new AccountPool()` here always predicted a max-headroom
          // pick, which is the wrong seat on a fill-first pool.
          const poolConfig = loadConfig().config.pool;
          const routing = configuredPoolRouting(poolConfig);
          const pool = new AccountPool(
            routing.strategy, routing.headroomFloorExplicit ? routing.headroomFloor : undefined, routing.overrides,
            routing.headroomFloorMode,
          );
          for (const acc of loaded) {
            pool.add(acc.alias, {
              accessToken: acc.accessToken,
              refreshToken: acc.refreshToken,
              expiresAt: acc.expiresAt,
              deviceId: acc.deviceId,
              accountUuid: acc.accountUuid,
            });
          }
          const next = pool.select();
          const ps = pool.status();
          checks.push({
            status: 'info',
            label: 'Pool routing',
            detail: (next
              ? `next: ${next.alias}  (${ps.healthy}/${ps.accounts} healthy)`
              : `no eligible account — all rejected or near-expiry (${ps.exhausted}/${ps.accounts} exhausted)`)
              + ` · ${describePoolStrategy(routing.strategy, routing.headroomFloor, routing.overrides)} (env/config; a running proxy's --pool-strategy flag shows in GET /status)`,
          });
          // Same precedence as configuredPoolRouting: the env var shadows the config file.
          const floorCandidate = process.env['DARIO_POOL_HEADROOM_FLOOR'] ?? poolConfig?.headroomFloor;
          const floorProblem = headroomFloorProblem(floorCandidate);
          if (floorProblem) {
            checks.push({
              status: 'warn',
              label: 'Pool headroom floor',
              detail: `${process.env['DARIO_POOL_HEADROOM_FLOOR'] !== undefined ? 'DARIO_POOL_HEADROOM_FLOOR' : 'pool.headroomFloor'}: ${floorProblem} The default 2% is in effect.`,
            });
          }
          for (const { source, problem } of routing.issues) {
            checks.push({
              status: 'warn',
              label: 'Pool headroom floor',
              detail: `${source}: ${problem} The shared ${Math.round(routing.headroomFloor * 1000) / 10}% floor is in effect for that window.`,
            });
          }
        } catch (err) {
          checks.push({ status: 'warn', label: 'Pool routing', detail: `check failed: ${(err as Error).message}` });
        }
      }
    }
  } catch (err) {
    checks.push({ status: 'warn', label: 'Pool', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- Live session state (only observable from a running proxy)
  // Session/sticky counts live in the proxy's memory, so — unlike the
  // local-state checks above — this reads them off /health (internal-disclosure
  // caller, so it must reach dario on loopback). Silent skip when no proxy is
  // up: the counts don't exist, and doctor is often run because it's down.
  try {
    const darioBase = process.env.DARIO_TEST_URL || 'http://127.0.0.1:3456';
    const healthRes = await fetch(`${darioBase}/health`, { signal: AbortSignal.timeout(800) });
    if (healthRes.ok) {
      const health = (await healthRes.json().catch(() => null)) as
        | { sessions?: { mode?: string; stickyBindings?: number; active?: number } }
        | null;
      const sx = health?.sessions;
      if (sx && typeof sx.mode === 'string') {
        const detail = sx.mode === 'pool'
          ? `${sx.stickyBindings ?? 0} sticky binding${sx.stickyBindings === 1 ? '' : 's'} — conversation→account affinity, lazily reaped (6h idle TTL, cap 2000)`
          : `${sx.active ?? 0} active session id${sx.active === 1 ? '' : 's'} — lazily reaped (LRU cap 1024, no background sweeper)`;
        checks.push({ status: 'info', label: 'Sessions', detail });
      }
    }
  } catch { /* proxy not running — live session state unavailable, skip */ }

  // ---- Identity drift (pool account snapshot vs live ~/.claude.json)
  try {
    const { detectClaudeIdentity, listAccountAliases, loadAllAccounts } = await import('./accounts.js');
    const live = await detectClaudeIdentity();
    const aliases = await listAccountAliases();
    const loaded = aliases.length ? await loadAllAccounts() : [];
    const driftChecks = checkIdentityDrift({
      live,
      poolAccounts: loaded.map((a) => ({
        alias: a.alias,
        deviceId: a.deviceId,
        accountUuid: a.accountUuid,
      })),
    });
    for (const c of driftChecks) checks.push(c);
    for (const c of checkSharedClientIdentity({
      accounts: loaded.map((a) => ({ alias: a.alias, deviceId: a.deviceId, accountUuid: a.accountUuid, accountId: a.accountId, identityFrom: a.identityFrom })),
    })) checks.push(c);
  } catch (err) {
    checks.push({ status: 'warn', label: 'Identity', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- Secondary backends
  try {
    const { listBackends } = await import('./openai-backend.js');
    const backends = await listBackends();
    checks.push({
      status: 'info',
      label: 'Backends',
      detail: backends.length === 0
        ? 'none configured (Claude subscription is the only route)'
        : `${backends.length} configured: ${backends.map((b) => b.name).join(', ')}`,
    });
  } catch (err) {
    checks.push({ status: 'warn', label: 'Backends', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- Failover readiness (v6.0.0) — see failoverReadiness() for the why.
  try {
    const { loadConfig } = await import('./config-file.js');
    const { listActiveCodexAliases } = await import('./codex-accounts.js');
    const { listCompatBackends, apiKeyRung } = await import('./openai-backend.js');

    const cfg = loadConfig().config;
    const raw = (process.env.DARIO_POOL_FALLBACK ?? cfg.poolFallback?.model ?? '').trim();
    const chain = raw.split(',').map((m) => m.trim()).filter(Boolean);
    const codexAliases = await listActiveCodexAliases().catch(() => [] as string[]);
    const { selectPoolFallbackModels } = await import('./pool-fallback-tier.js');
    // A tier map (`haiku:<model>,default:<model>`) gives each tier a chain of its own; one that reaches a backend arms the rung.
    const saved = await listCompatBackends();
    const rung = ['default', 'haiku', 'sonnet', 'opus'].map((tier) => apiKeyRung(selectPoolFallbackModels(raw, tier), saved)).find((r) => r !== null);

    const verdict = failoverReadiness({
      chain,
      codexAccounts: codexAliases.length,
      backends: rung ? [rung.backend.name] : [],
      backendModel: rung?.model,
      creditsKey: (process.env.DARIO_CREDITS_API_KEY ?? '').trim().length > 0,
      creditsCap: creditsDailyCap(),
    });
    checks.push({ status: verdict.status, label: 'Failover', detail: verdict.detail });
    const midstreamEnabled = !['0', 'false', 'no', 'off'].includes((process.env.DARIO_MIDSTREAM_CONTINUE ?? '').toLowerCase());
    const cont = continuationReadiness({ enabled: midstreamEnabled, chain, codexAccounts: codexAliases.length });
    checks.push({ status: cont.status, label: 'Continuation', detail: cont.detail });
  } catch (err) {
    checks.push({ status: 'warn', label: 'Failover', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- Family fallback: what the proxy will parse, from the same sources.
  try {
    const { loadConfig } = await import('./config-file.js');
    const { parseFamilyFallback, describeFamilyFallback } = await import('./family-fallback.js');
    const spec = process.env.DARIO_FAMILY_FALLBACK ?? loadConfig().config.familyFallback ?? null;
    const { map, errors } = parseFamilyFallback(spec);
    if (errors.length > 0) {
      checks.push({ status: 'warn', label: 'Family fallback', detail: `dropped ${errors.join('; ')}${map.size > 0 ? `; kept ${describeFamilyFallback(map)}` : ''}` });
    } else {
      checks.push({ status: map.size > 0 ? 'ok' : 'info', label: 'Family fallback', detail: map.size > 0 ? `${describeFamilyFallback(map)} when every seat is parked for the first` : 'off (set DARIO_FAMILY_FALLBACK=fable=claude-opus-5-5 or --family-fallback)' });
    }
  } catch (err) {
    checks.push({ status: 'warn', label: 'Family fallback', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- Ledger (v6.6.4) — see ledgerReadiness() for the why. The default
  // port's file; DARIO_LEDGER_PATH is honoured like the proxy honours it.
  try {
    const { resolveLedgerPath, ledgerDisabledByEnv, readLedgerFile, summarizeLedger } = await import('./ledger.js');
    const { access, constants } = await import('node:fs/promises');
    const path = resolveLedgerPath(3456);
    const enabled = !ledgerDisabledByEnv();
    let exists = false;
    let writable = false;
    try { await access(path, constants.F_OK); exists = true; } catch { /* no file yet */ }
    // The proxy creates missing directories on its first flush, so test the
    // nearest ancestor that exists — a fresh install has no ~/.dario yet.
    let probe = exists ? path : dirname(path);
    while (!exists) {
      try { await access(probe, constants.F_OK); break; } catch { /* climb */ }
      const up = dirname(probe);
      if (up === probe) break;
      probe = up;
    }
    try { await access(probe, constants.W_OK); writable = true; } catch { /* not writable */ }
    const { file, error } = exists ? await readLedgerFile(path) : { file: null, error: undefined };
    const summary = file ? summarizeLedger(file, path) : null;
    const verdict = ledgerReadiness({
      enabled, path, exists, writable,
      parseError: error,
      updatedAtMs: file ? Date.parse(file.updated) : undefined,
      requests: summary?.requests,
      apiEquivalentCost: summary?.apiEquivalentCost,
      since: summary?.since,
    });
    checks.push({ status: verdict.status, label: 'Ledger', detail: verdict.detail });
  } catch (err) {
    checks.push({ status: 'warn', label: 'Ledger', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- CC sub-agent (v3.26, direction #2)
  try {
    const { loadSubagentStatus } = await import('./subagent.js');
    const s = loadSubagentStatus();
    if (!s.agentsDirExists) {
      checks.push({ status: 'info', label: 'Sub-agent', detail: 'not installed (~/.claude/agents missing — Claude Code not installed?)' });
    } else if (!s.installed) {
      checks.push({ status: 'info', label: 'Sub-agent', detail: 'not installed — run `dario subagent install` to enable CC integration' });
    } else if (!s.current) {
      checks.push({
        status: 'warn',
        label: 'Sub-agent',
        detail: `installed v${s.fileVersion ?? 'unknown'}, does not match this dario — run \`dario subagent install\` to refresh`,
      });
    } else {
      checks.push({ status: 'ok', label: 'Sub-agent', detail: `installed v${s.fileVersion} at ${s.path}` });
    }
  } catch (err) {
    checks.push({ status: 'warn', label: 'Sub-agent', detail: `check failed: ${(err as Error).message}` });
  }

  // ---- ~/.dario dir
  try {
    const home = join(homedir(), '.dario');
    checks.push({ status: 'info', label: 'Home', detail: home });
  } catch {
    // never fails in practice — homedir() is always defined on supported platforms
  }

  return checks;
}

function nodeStatus(): CheckStatus {
  const m = /^v(\d+)\./.exec(process.version);
  const major = m ? parseInt(m[1]!, 10) : 0;
  // engines: >=20 (see package.json): anything below 20 fails; 20 and above is ok.
  if (major >= 20) return 'ok';
  if (major === 0) return 'warn';
  return 'fail';
}

function safely<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch { return fallback; }
}

// ─────────────────────────────────────────────────────────────────────
// Inbound-request auth diagnostic (dario doctor --auth-check)
//
// Class of bug this addresses: a user sets DARIO_API_KEY=dario, their
// client sends SOMETHING as auth, dario 401s without explaining what
// the mismatch was (the 401 body can't leak the provided value because
// it might be a real credential the user mistyped). v3.31.2 added a
// verbose log line on the proxy side, but that still requires
// restarting dario with -v and having the user reproduce.
//
// --auth-check spins up a one-shot listener on an ephemeral port,
// inspects whatever the user's client sends to it, and classifies the
// auth shape — no proxy, no live traffic, just an auth-mirror.
// Redacts secret values (first 4 / last 4 chars + length) so neither
// dario's output nor a pasted bug report leaks real credentials.
//
// Motivating incident: dario#97 (OpenClaw) — tetsuco's client was
// sending a real Anthropic API key instead of the "dario" literal
// because auth-profiles.json shadowed the intended config. --auth-check
// would have surfaced that in one run.
// ─────────────────────────────────────────────────────────────────────

export interface SeenHeader {
  present: boolean;
  /** Redacted preview: `"abcd...wxyz"` — first 4 + last 4 chars, or length tag if the value is too short to excerpt safely. */
  redacted?: string;
  length?: number;
  /** For Authorization: whether the value started with "Bearer " (case-insensitive). */
  bearerPrefix?: boolean;
  /** Did this header's value (after any `Bearer ` strip) match DARIO_API_KEY? */
  matches?: boolean;
}

export type AuthCheckVerdict =
  | 'match'           // at least one header matched
  | 'mismatch'        // at least one header present but value didn't match
  | 'no-auth-header'  // client sent nothing — dario rejects as "no x-api-key or Authorization"
  | 'timeout'         // no request received within the window
  | 'no-enforcement'; // DARIO_API_KEY unset — auth is not enforced on loopback

export interface AuthCheckResult {
  received: boolean;
  port?: number;
  expected: string;
  xApiKey?: SeenHeader;
  authorization?: SeenHeader;
  verdict: AuthCheckVerdict;
  diagnosis: string;
}

export interface AuthCheckOptions {
  /** Milliseconds to wait for an inbound request. Default 30,000. */
  timeoutMs?: number;
  /** Override the expected key. Default: `process.env.DARIO_API_KEY`. */
  expectedKey?: string;
  /** Test hook: called when the server is listening, with the port. */
  onListening?: (port: number) => void;
}

// Exported for unit tests.
export function redactSecret(value: string): string {
  if (value.length <= 8) return `<${value.length} chars>`;
  return `${value.slice(0, 4)}…${value.slice(-4)} (length ${value.length})`;
}

// Exported for unit tests. Pure — takes the two headers + the expected
// key, returns the classification. Separated from the HTTP dance so
// tests can drive synthetic inputs without binding a socket.
export function classifyAuthHeaders(
  headers: { 'x-api-key'?: string | string[]; authorization?: string | string[] },
  expected: string,
): { xApiKey: SeenHeader; authorization: SeenHeader; verdict: AuthCheckVerdict } {
  const xRaw = headers['x-api-key'];
  const aRaw = headers['authorization'];
  const xVal = Array.isArray(xRaw) ? xRaw[0] : xRaw;
  const aVal = Array.isArray(aRaw) ? aRaw[0] : aRaw;

  const xApiKey: SeenHeader = { present: xVal !== undefined };
  if (xVal !== undefined) {
    xApiKey.length = xVal.length;
    xApiKey.redacted = redactSecret(xVal);
    xApiKey.matches = xVal === expected;
  }

  const authorization: SeenHeader = { present: aVal !== undefined };
  if (aVal !== undefined) {
    authorization.length = aVal.length;
    authorization.bearerPrefix = /^Bearer\s+/i.test(aVal);
    const stripped = aVal.replace(/^Bearer\s+/i, '');
    authorization.redacted = redactSecret(stripped);
    authorization.matches = stripped === expected;
  }

  let verdict: AuthCheckVerdict;
  if (!xApiKey.present && !authorization.present) {
    verdict = 'no-auth-header';
  } else if (xApiKey.matches === true || authorization.matches === true) {
    verdict = 'match';
  } else {
    verdict = 'mismatch';
  }

  return { xApiKey, authorization, verdict };
}

function diagnoseAuthCheck(result: Omit<AuthCheckResult, 'diagnosis'>): string {
  switch (result.verdict) {
    case 'match':
      return `client auth matches DARIO_API_KEY. A real dario proxy would accept this request.`;
    case 'mismatch': {
      const parts: string[] = [];
      if (result.authorization?.present) {
        const bearer = result.authorization.bearerPrefix ? ' (Bearer prefix present)' : ' (Bearer prefix missing)';
        parts.push(
          `Authorization header${bearer}: value ${result.authorization.redacted} — does NOT match expected ${redactSecret(result.expected)}.`,
        );
      }
      if (result.xApiKey?.present) {
        parts.push(
          `x-api-key header: value ${result.xApiKey.redacted} — does NOT match expected ${redactSecret(result.expected)}.`,
        );
      }
      const hint = suggestAuthFix(result);
      return parts.join(' ') + (hint ? ' ' + hint : '');
    }
    case 'no-auth-header':
      return (
        `client sent no x-api-key and no Authorization header. ` +
        `Expected ${redactSecret(result.expected)} in either. ` +
        `Set ANTHROPIC_API_KEY=${result.expected} in your client's environment, ` +
        `or use your tool's own "API key" config field if it has one.`
      );
    case 'timeout':
      return (
        `no request received within the timeout. Did your client target the ` +
        `port printed above? If the client uses a base URL you configured ` +
        `elsewhere, point it at the --auth-check listener for this one request.`
      );
    case 'no-enforcement':
      return (
        `DARIO_API_KEY is not set — dario does not enforce auth on loopback ` +
        `by default, so any request would be allowed through. To test auth ` +
        `enforcement, set DARIO_API_KEY=your-secret before running --auth-check.`
      );
  }
}

/** Pattern-match common failure modes for a sharper hint. */
function suggestAuthFix(result: Pick<AuthCheckResult, 'xApiKey' | 'authorization' | 'expected'>): string | null {
  const auth = result.authorization;
  const exp = result.expected;

  // Authorization value looks like a real Anthropic key — very common
  // pattern: client has one stashed from an earlier setup (OpenClaw's
  // auth-profiles.json, ANTHROPIC_API_KEY env, config file) and it's
  // shadowing the intended "dario" value. dario#97 exactly.
  if (auth?.present && auth.redacted?.startsWith('sk-a')) {
    return (
      `The value your client sent looks like a real Anthropic API key ` +
      `(starts with "sk-a…"). Your client has that key configured somewhere ` +
      `(auth-profiles.json, ANTHROPIC_API_KEY env, client config file) and it's ` +
      `overriding "${exp}". Either replace it with "${exp}" or bypass auth entirely ` +
      `by running dario on --host=127.0.0.1 without DARIO_API_KEY set.`
    );
  }

  // Authorization with no "Bearer " prefix: some clients just set the
  // header value raw.
  if (auth?.present && auth.bearerPrefix === false) {
    return (
      `The Authorization header is missing the "Bearer " prefix. Most ` +
      `HTTP client libraries want "Bearer <key>" as one value — yours seems ` +
      `to be setting the key directly. Check your client's auth config.`
    );
  }

  return null;
}

/**
 * Listen for one inbound request on a random loopback port, classify
 * whatever auth headers it carries against `DARIO_API_KEY`, return a
 * structured result. Sends 200 / 401 to the inbound request so the
 * client doesn't hang, then closes. This is a probe — it does not
 * proxy, does not log, does not persist.
 */
export async function runAuthCheck(opts: AuthCheckOptions = {}): Promise<AuthCheckResult> {
  const timeoutMs = clampTimerMs(opts.timeoutMs ?? 30_000);
  const expected = opts.expectedKey ?? process.env.DARIO_API_KEY ?? '';

  if (!expected) {
    return {
      received: false,
      expected: '<unset>',
      verdict: 'no-enforcement',
      diagnosis: diagnoseAuthCheck({ received: false, expected: '<unset>', verdict: 'no-enforcement' }),
    };
  }

  return new Promise<AuthCheckResult>((resolve) => {
    let settled = false;
    const settle = (result: AuthCheckResult): void => {
      if (settled) return;
      settled = true;
      server.close(() => resolve(result));
    };

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const { xApiKey, authorization, verdict } = classifyAuthHeaders(req.headers, expected);
      const port = (server.address() as AddressInfo)?.port;
      const result: AuthCheckResult = {
        received: true,
        port,
        expected,
        xApiKey,
        authorization,
        verdict,
        diagnosis: '',
      };
      result.diagnosis = diagnoseAuthCheck(result);
      res.writeHead(verdict === 'match' ? 200 : 401, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          message: 'dario auth-check received this request — see the dario CLI output for the diagnostic.',
          verdict,
        }),
      );
      settle(result);
    });

    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      opts.onListening?.(port);
    });

    setTimeout(() => {
      const port = (server.address() as AddressInfo | null)?.port;
      settle({
        received: false,
        port,
        expected,
        verdict: 'timeout',
        diagnosis: diagnoseAuthCheck({ received: false, port, expected, verdict: 'timeout' }),
      });
    }, timeoutMs);
  });
}
