// Unit tests for the pure parts of `dario doctor` (src/doctor.ts):
//   - formatChecks: column alignment, status prefixes
//   - formatChecksJson: structured JSON envelope shape
//   - exitCodeFor: exit code derivation from check statuses
//
// Integration coverage (runChecks() against a real machine) is handled
// by just running `dario doctor` once after build — there's no point
// unit-testing execFileSync probes against fixtures when the whole
// point is to reflect the current host.

import { formatChecks, formatChecksJson, exitCodeFor, formatReset, failoverReadiness, continuationReadiness, ledgerReadiness } from '../dist/doctor.js';

let pass = 0, fail = 0;
function check(label, cond) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}`); fail++; }
}
function header(label) {
  console.log(`\n======================================================================`);
  console.log(`  ${label}`);
  console.log(`======================================================================`);
}

// ======================================================================
//  formatChecks — prefix + column alignment
// ======================================================================
header('formatChecks — one check of each status');
{
  const out = formatChecks([
    { status: 'ok', label: 'Node', detail: 'v20.10.0' },
    { status: 'warn', label: 'CC binary', detail: 'v99.0.0 newer than tested' },
    { status: 'fail', label: 'OAuth', detail: 'not authenticated' },
    { status: 'info', label: 'dario', detail: 'v3.17.0' },
  ]);
  check('contains [ OK ] prefix', out.includes('[ OK ]'));
  check('contains [WARN] prefix', out.includes('[WARN]'));
  check('contains [FAIL] prefix', out.includes('[FAIL]'));
  check('contains [INFO] prefix', out.includes('[INFO]'));
  check('includes Node detail', out.includes('v20.10.0'));
  check('includes OAuth detail', out.includes('not authenticated'));

  // Column alignment — label column is padded to the widest label
  // ("CC binary" = 9 chars). Extract each row and verify the label
  // segment is 9 chars wide across all rows.
  const lines = out.split('\n');
  check('4 rows rendered', lines.length === 4);
  const labelField = (line) => {
    // Format: "  [XXXX]  <paddedLabel>  <detail>".
    // The padded label itself contains trailing spaces, so a naive
    // indexOf('  ') would land inside the padding. Anchor on the first
    // non-space char of the detail to find the real boundary.
    const after = line.slice(10); // strip "  [XXXX]  "
    const m = /^(.*?)  (\S.*)$/.exec(after);
    return m ? m[1] : null;
  };
  const fields = lines.map(labelField);
  check('every row had a parseable label field', fields.every((f) => f !== null));
  const widths = new Set(fields.map((f) => f.length));
  check('all label fields have the same padded width', widths.size === 1);
  check('padded width = widest label (9)', [...widths][0] === 9);
}

header('formatChecks — empty list');
{
  const out = formatChecks([]);
  check('empty input returns empty string', out === '');
}

// ======================================================================
//  exitCodeFor — 0 unless any FAIL
// ======================================================================
header('exitCodeFor — exit code rules');
{
  check('empty → 0', exitCodeFor([]) === 0);
  check('all OK → 0', exitCodeFor([{ status: 'ok', label: 'a', detail: '' }, { status: 'ok', label: 'b', detail: '' }]) === 0);
  check('any INFO only → 0', exitCodeFor([{ status: 'info', label: 'a', detail: '' }]) === 0);
  check('WARN alone → 0 (advisory, not blocking)', exitCodeFor([
    { status: 'ok', label: 'a', detail: '' },
    { status: 'warn', label: 'b', detail: '' },
  ]) === 0);
  check('one FAIL → 1', exitCodeFor([
    { status: 'ok', label: 'a', detail: '' },
    { status: 'fail', label: 'b', detail: '' },
    { status: 'warn', label: 'c', detail: '' },
  ]) === 1);
  check('all FAIL → 1', exitCodeFor([
    { status: 'fail', label: 'a', detail: '' },
    { status: 'fail', label: 'b', detail: '' },
  ]) === 1);
}

// ======================================================================
//  formatChecksJson — structured envelope shape
// ======================================================================
header('formatChecksJson — envelope shape');
{
  const checks = [
    { status: 'ok',   label: 'Node',     detail: 'v22.5.1' },
    { status: 'warn', label: 'CC',       detail: 'untested' },
    { status: 'info', label: 'Platform', detail: 'linux x64' },
  ];
  const parsed = JSON.parse(formatChecksJson(checks));
  check('exitCode field present and matches exitCodeFor', parsed.exitCode === exitCodeFor(checks));
  check('summary.ok is 1',   parsed.summary.ok   === 1);
  check('summary.warn is 1', parsed.summary.warn === 1);
  check('summary.info is 1', parsed.summary.info === 1);
  check('summary.fail is 0', parsed.summary.fail === 0);
  check('checks array preserved',     Array.isArray(parsed.checks) && parsed.checks.length === 3);
  check('first check round-trips',    parsed.checks[0].label === 'Node' && parsed.checks[0].detail === 'v22.5.1');
  check('generatedAt is ISO-8601',    typeof parsed.generatedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(parsed.generatedAt));
}

header('formatChecksJson — fail exits 1');
{
  const checks = [
    { status: 'ok',   label: 'a', detail: '' },
    { status: 'fail', label: 'b', detail: 'OAuth expired' },
  ];
  const parsed = JSON.parse(formatChecksJson(checks));
  check('exitCode is 1 when any fail', parsed.exitCode === 1);
  check('summary.fail is 1',           parsed.summary.fail === 1);
}

header('formatChecksJson — empty checks');
{
  const parsed = JSON.parse(formatChecksJson([]));
  check('empty list → exitCode 0',    parsed.exitCode === 0);
  check('empty list → all summary 0', Object.values(parsed.summary).every((n) => n === 0));
  check('empty list → checks: []',    Array.isArray(parsed.checks) && parsed.checks.length === 0);
}

// ======================================================================
//  formatReset — relative rate-limit reset times
// ======================================================================
header('formatReset — relative reset times');
{
  const now = 1000000000000; // 1,000,000,000 seconds

  check('resets in past/now returns 0m', formatReset(1000000000 - 10, now) === '0m');
  check('resets in 45s rounds to 1m', formatReset(1000000000 + 45, now) === '1m');
  check('resets in 45m returns 45m', formatReset(1000000000 + 45 * 60, now) === '45m');
  check('resets in 69m returns 1h 9m', formatReset(1000000000 + 69 * 60, now) === '1h 9m');
  check('resets in 2d 3h returns 2d 3h', formatReset(1000000000 + (2 * 1440 + 3 * 60) * 60, now) === '2d 3h');
}

// ======================================================================
header('continuationReadiness — which hops a dying stream can take');
{
  const c = (enabled, chain, codexAccounts) => continuationReadiness({ enabled, chain, codexAccounts });
  check('off reports info and says the stream ends truncated', c(false, ['gpt-5.6-sol'], 1).status === 'info' && c(false, [], 0).detail.includes('truncated'));
  const two = c(true, ['gpt-5.6-sol', 'claude-sonnet-5'], 1);
  check('chain + codex account → two hops, naming the chain', two.status === 'ok' && two.detail.includes('two hops') && two.detail.includes('gpt-5.6-sol → claude-sonnet-5'));
  const one = c(true, [], 0);
  check('no chain → same model only, with the fix named', one.status === 'ok' && one.detail.includes('same model only') && one.detail.includes('--pool-fallback'));
  const inert = c(true, ['gpt-5.6-sol'], 0);
  check('chain with nowhere to go → same model only, pointing at Failover', inert.status === 'ok' && inert.detail.includes('same model only') && inert.detail.includes('Failover'));
}

// ======================================================================
header('ledgerReadiness — can the number move, and what does it hold');
{
  const NOW = Date.parse('2026-09-12T12:00:00Z');
  const base = { enabled: true, path: '/home/dario/.dario/ledger.json', exists: true, writable: true, updatedAtMs: NOW - 90_000, requests: 1515, apiEquivalentCost: 412.87, since: '2026-09-10T02:14:09.000Z', nowMs: NOW };
  const ok = ledgerReadiness(base);
  check('healthy: counts, dollars, since, age, path', ok.status === 'ok' && ok.detail === '1,515 requests since 2026-09-10, $413 API-equivalent; last write 2m ago (/home/dario/.dario/ledger.json)', ok.detail);
  check('off → info naming the switches', ledgerReadiness({ ...base, enabled: false }).status === 'info' && ledgerReadiness({ ...base, enabled: false }).detail.includes('--no-ledger'));
  const fresh = ledgerReadiness({ ...base, exists: false, writable: true });
  check('no file yet but the directory is writable → ok, appears after the first request', fresh.status === 'ok' && fresh.detail.includes('appears after the first request'));
  const dead = ledgerReadiness({ ...base, exists: false, writable: false });
  check('no file and nowhere to write it → warn, will never record', dead.status === 'warn' && dead.detail.includes('will never record') && dead.detail.includes('owner and mount'));
  const corrupt = ledgerReadiness({ ...base, parseError: 'not a dario ledger' });
  check('unreadable file → warn, says the history is lost on the next start', corrupt.status === 'warn' && corrupt.detail.includes('not a dario ledger') && corrupt.detail.includes('history in it is lost'));
  const ro = ledgerReadiness({ ...base, writable: false });
  check('readable but read-only → warn with the numbers it still holds', ro.status === 'warn' && ro.detail.startsWith('1,515 requests since 2026-09-10') && ro.detail.includes('read-only now'));
  check('small amounts keep cents; an unknown write time is said', ledgerReadiness({ ...base, apiEquivalentCost: 0.0025, updatedAtMs: undefined }).detail.includes('$0.00 API-equivalent; last write unknown'));
  check('age scales: hours and days', ledgerReadiness({ ...base, updatedAtMs: NOW - 5 * 3_600_000 }).detail.includes('last write 5h ago') && ledgerReadiness({ ...base, updatedAtMs: NOW - 3 * 86_400_000 }).detail.includes('last write 3d ago'));
}

// ======================================================================
header('failoverReadiness — every branch, including the ones this host cannot be in');
{
  // The whole reason this is a pure function: a real box only ever exercises
  // the branch matching its own credentials, which is exactly how the INERT
  // state stayed invisible until the fleet went dark on 2026-08-29.
  const r = (chain, codexAccounts, backends) =>
    failoverReadiness({ chain, codexAccounts, backends });

  check('unarmed reports info, not a problem (failover is opt-in)',
    r([], 0, []).status === 'info');

  const inert = r(['gpt-5.6-sol'], 0, []);
  check('armed with NOTHING to fall back to warns — the outage state',
    inert.status === 'warn');
  check('...and says so in the word INERT, not just "configured"',
    inert.detail.includes('INERT'));
  check('...and names a concrete fix rather than only diagnosing',
    inert.detail.includes('dario add altman'));

  const oneWay = r(['gpt-5.6-sol'], 1, []);
  check('a single-entry chain with a Codex account is ok but flagged one-way',
    oneWay.status === 'ok' && oneWay.detail.includes('One-way'));
  check('...and reports that it covers both wire shapes',
    oneWay.detail.includes('both wire shapes'));

  const sym = r(['gpt-5.6-sol', 'claude-sonnet-5'], 1, []);
  check('a two-entry chain with a Codex account reports symmetric',
    sym.status === 'ok' && sym.detail.startsWith('symmetric:'));
  check('...pluralising the account count correctly at 1',
    sym.detail.includes('1 Codex account,') || sym.detail.includes('1 Codex account'));
  check('...and at 2',
    r(['a', 'b'], 2, []).detail.includes('2 Codex accounts'));

  const keyOnly = r(['gpt-5.6-sol'], 0, ['openai']);
  check('a backend but no Codex account is ok, named, and marked OpenAI-path-only',
    keyOnly.status === 'ok' && keyOnly.detail.includes('openai') && keyOnly.detail.includes('OpenAI path only'));
  check('...and points at the subscription as the way to cover Anthropic clients',
    keyOnly.detail.includes('Anthropic-shape'));

  check('a Codex account is preferred over a backend when both exist',
    r(['gpt-5.6-sol'], 1, ['openai']).detail.includes('codex'));
  check('an unarmed chain stays info even with providers available',
    r([], 2, ['openai']).status === 'info');

  // The credits rung (credits-rung.ts): reported on the end of whichever
  // verdict the rest of the chain earns, and never silently inert.
  const rc = (chain, codexAccounts, backends, creditsKey) =>
    failoverReadiness({ chain, codexAccounts, backends, creditsKey });
  const creditsOnly = rc(['credits:claude-sonnet-5'], 0, [], true);
  check('a credits-only chain with the key is ok and names the model and the key path',
    creditsOnly.status === 'ok' && creditsOnly.detail.includes('API credits as claude-sonnet-5') && creditsOnly.detail.includes('x-api-key'));
  check('...and says it is metered, pointing at a subscription rung to go first',
    creditsOnly.detail.includes('Metered') && creditsOnly.detail.includes('dario add altman'));
  const creditsNoKey = rc(['credits:claude-sonnet-5'], 0, [], false);
  check('a credits-only chain WITHOUT the key warns INERT and names the variable',
    creditsNoKey.status === 'warn' && creditsNoKey.detail.includes('INERT') && creditsNoKey.detail.includes('DARIO_CREDITS_API_KEY'));
  const mixedArmed = rc(['gpt-5.6-sol', 'credits:claude-sonnet-5'], 1, [], true);
  check('a codex rung plus an armed credits rung reports the codex verdict first',
    mixedArmed.status === 'ok' && mixedArmed.detail.startsWith('claude → codex as gpt-5.6-sol'));
  check('...then the credits rung', mixedArmed.detail.includes('Then API credits as claude-sonnet-5'));
  const mixedInert = rc(['gpt-5.6-sol', 'credits:claude-sonnet-5'], 1, [], false);
  check('an inert credits entry beside a live codex rung stays ok but is called inert',
    mixedInert.status === 'ok' && mixedInert.detail.includes('inert'));
  const plainDead = rc(['gpt-5.6-sol', 'credits:claude-sonnet-5'], 0, [], true);
  check('a dead subscription entry beside an armed credits rung is ok and says the entry has no provider',
    plainDead.status === 'ok' && plainDead.detail.includes('API credits as claude-sonnet-5') && plainDead.detail.includes('gpt-5.6-sol has no Codex account'));
  check('the symmetric verdict counts only the subscription entries',
    rc(['gpt-5.6-sol', 'claude-sonnet-5', 'credits:claude-sonnet-5'], 1, [], true).detail.startsWith('symmetric: gpt-5.6-sol → claude-sonnet-5,'));
  check('the key without an entry is reported, so a set key that spends nothing is not a mystery',
    rc(['gpt-5.6-sol'], 1, [], true).detail.includes('no chain entry names credits:<model>'));
  check('an unarmed chain mentions a set key the same way',
    rc([], 0, [], true).detail.includes('no chain entry names credits:<model>'));
  const capped = (chain, creditsCap, codexAccounts = 0) => failoverReadiness({ chain, codexAccounts, backends: [], creditsKey: true, creditsCap });
  check('a daily cap is named wherever the armed rung is', [[['credits:claude-sonnet-5'], 0], [['gpt-5.6-sol', 'credits:claude-sonnet-5'], 0], [['gpt-5.6-sol', 'credits:claude-sonnet-5'], 1]]
    .every(([chain, codex]) => capped(chain, 20, codex).detail.includes('at most 20 requests a UTC day')));
  const tiers = ['default:gpt-5.6-sol', 'opus:credits:claude-opus-5'];
  check('a tier map\'s credits entry is found behind its tier name, with the cap and with the reason it is off',
    capped(tiers, 20, 1).detail.includes('API credits as claude-opus-5') && capped(tiers, 20, 1).detail.includes('at most 20 requests')
    && capped(tiers, 0, 1).detail.includes('DARIO_CREDITS_DAILY_CAP is not') && !capped(tiers, 20, 1).detail.includes('no chain entry names'));
  check('a cap of 0 makes the rung inert, and the cap is the reason given',
    capped(['credits:claude-sonnet-5'], 0).status === 'warn' && capped(['credits:claude-sonnet-5'], 0).detail.includes('INERT: DARIO_CREDITS_DAILY_CAP is not')
    && capped(['gpt-5.6-sol', 'credits:claude-sonnet-5'], 0, 1).detail.includes('DARIO_CREDITS_DAILY_CAP is not'));
  check('no entry and no key: nothing about credits at all',
    !rc(['gpt-5.6-sol'], 1, [], false).detail.includes('credits'));
}

//  Summary
// ======================================================================
console.log(`\n======================================================================`);
console.log(`  Results: ${pass} passed, ${fail} failed`);
console.log(`======================================================================\n`);
if (fail > 0) process.exit(1);
