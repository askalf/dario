#!/usr/bin/env node
/**
 * usage-report.ts (dario#2000): the weekly pace, the reasons it is withheld,
 * the per-seat shape for Claude and Codex seats, the statusline, and the CLI's
 * reading of GET /usage. Synthetic seats and a stub fetch: no proxy, no
 * upstream.
 */
import {
  WEEK_MS, PACE_MAX_READING_AGE_MS, paceFormula, computePace7d, formatPace,
  claudeSeatUsage, codexSeatUsage, buildUsageReport, renderStatusline, usageStatusline,
} from '../dist/usage-report.js';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const DAY = 24 * 3_600_000;
const MIN = 60_000;

header('the dario#2000 formula');
{
  // Half the week gone, 40% used: raw 70, attenuation 0.75, +52.5, printed +53%.
  check('worked example is +52.5', paceFormula(40, 50) === 52.5, paceFormula(40, 50));
  check('worked example prints +53%', formatPace(paceFormula(40, 50)) === '+53%', formatPace(paceFormula(40, 50)));
  check('on the even line is 0', paceFormula(50, 50) === 0);
  check('just after the reset the attenuation is 0.5', paceFormula(0, 0) === 0 && paceFormula(-10, 0) === 35);
  check('far ahead holds at +100', paceFormula(0, 100) === 100);
  check('far over holds at -100', paceFormula(60, 10) === -100, paceFormula(60, 10));
  check('a used share past 100 is not clamped before the formula', paceFormula(110, 100) === -70, paceFormula(110, 100));
  check('a negative pace prints with its sign', formatPace(-8.4) === '-8%');
  check('zero prints with no sign', formatPace(0.2) === '0%');
}

header('computePace7d: from a seat reading');
{
  const reset = NOW + 3.5 * DAY; // half the week gone
  const r = computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - MIN, now: NOW });
  check('fresh consistent reading gives +52.5', r.pace === 52.5 && r.reason === null, r);
  check('no reading', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: null, now: NOW }).reason === 'no-reading');
  check('no weekly reset', computePace7d({ usedPercent: 40, resetAt: null, observedAt: NOW, now: NOW }).reason === 'no-weekly-reset');
  check('reset already passed', computePace7d({ usedPercent: 40, resetAt: NOW - MIN, observedAt: NOW, now: NOW }).reason === 'window-rolled');
  check('reset exactly now counts as passed', computePace7d({ usedPercent: 40, resetAt: NOW, observedAt: NOW, now: NOW }).reason === 'window-rolled');
  // A reading from last week paired with this week's reset.
  check('reading older than the window', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: reset - WEEK_MS - MIN, now: NOW }).reason === 'reading-before-window');
  check('reading past the age bound', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - PACE_MAX_READING_AGE_MS - 1, now: NOW }).reason === 'stale-reading');
  check('reading exactly at the bound still counts', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - PACE_MAX_READING_AGE_MS, now: NOW }).pace === 52.5);
  check('the bound is an hour', PACE_MAX_READING_AGE_MS === 3_600_000);
  check('a caller can widen the bound', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - 3 * 3_600_000, now: NOW, maxReadingAgeMs: 4 * 3_600_000 }).pace === 52.5);
}

const snapshot = (over = {}) => ({
  status: 'allowed', util5h: 0.42, util7d: 0.4, perModel7d: {}, overageUtil: 0, claim: 'five_hour',
  reset: Math.floor((NOW + 2 * 3_600_000) / 1000), reset7d: Math.floor((NOW + 3.5 * DAY) / 1000),
  fallbackPct: 0, updatedAt: NOW - MIN, ...over,
});

header('a Claude seat');
{
  const s = claudeSeatUsage({ alias: 'work', status: 'allowed', rateLimit: snapshot(), rateLimitTier: 'default_claude_max_5x', seatTier: 'max' }, NOW);
  check('provider and alias', s.provider === 'claude' && s.alias === 'work');
  check('plan fields carried', s.rateLimitTier === 'default_claude_max_5x' && s.seatTier === 'max');
  check('two windows, 5h then 7d', s.windows.map((w) => w.name).join(',') === '5h,7d', s.windows);
  check('ratios become percentages', s.windows[0].usedPercent === 42 && s.windows[1].usedPercent === 40, s.windows);
  check('5h reset from a five_hour claim', s.windows[0].resetAt === Math.floor((NOW + 2 * 3_600_000) / 1000) * 1000 && s.windows[0].resetInMs > 0);
  check('7d reset from reset7d', s.windows[1].resetAt === Math.floor((NOW + 3.5 * DAY) / 1000) * 1000);
  check('reading age', s.observedAt === NOW - MIN && s.readingAgeMs === MIN);
  check('pace on the week', s.pace7d === 52.5 && s.pace7dReason === null, s);

  const week = claudeSeatUsage({ alias: 'w', status: 'allowed', rateLimit: snapshot({ claim: 'seven_day', reset7d: 0, reset: Math.floor((NOW + 3.5 * DAY) / 1000) }) }, NOW);
  check('seven_day claim: no 5h reset is invented', week.windows[0].resetAt === null, week.windows[0]);
  check('seven_day claim: the claim reset is the week', week.windows[1].resetAt === Math.floor((NOW + 3.5 * DAY) / 1000) * 1000 && week.pace7d === 52.5, week);

  const ultra = claudeSeatUsage({ alias: 'u', status: 'allowed', rateLimit: snapshot({ has5h: false }) }, NOW);
  check('a seat with no five-hour window lists the week alone', ultra.windows.map((w) => w.name).join(',') === '7d');

  const fresh = claudeSeatUsage({ alias: 'n', status: 'allowed', rateLimit: snapshot({ updatedAt: 0 }) }, NOW);
  check('never read: no windows, no pace', fresh.windows.length === 0 && fresh.observedAt === null && fresh.readingAgeMs === null && fresh.pace7d === null && fresh.pace7dReason === 'no-reading', fresh);

  const stale = claudeSeatUsage({ alias: 's', status: 'rejected', rateLimit: snapshot({ updatedAt: NOW - 2 * 3_600_000 }) }, NOW);
  check('an idle seat keeps its windows and loses only the pace', stale.windows.length === 2 && stale.pace7d === null && stale.pace7dReason === 'stale-reading', stale);
  check('missing tiers are null', stale.rateLimitTier === null && stale.seatTier === null);
}

header('a Codex seat');
{
  const usage = {
    primary: { usedPercent: 3, windowMinutes: 300, resetAt: NOW + 4 * 3_600_000 },
    secondary: { usedPercent: 40, windowMinutes: 10_080, resetAt: NOW + 3.5 * DAY },
    limitReached: null, observedAt: NOW - 5 * MIN, source: 'headers',
  };
  const s = codexSeatUsage({ alias: 'me', status: 'ok', usage }, NOW);
  check('windows named by length', s.windows.map((w) => w.name).join(',') === '5h,7d', s.windows);
  check('percent as stated', s.windows[0].usedPercent === 3 && s.windows[1].usedPercent === 40);
  check('pace on the 7-day window', s.pace7d === 52.5, s);
  check('no tier for a Codex seat', s.rateLimitTier === null && s.seatTier === null);

  const odd = codexSeatUsage({ alias: 'odd', status: 'ok', usage: { ...usage, secondary: null, primary: { usedPercent: 10, windowMinutes: 90, resetAt: null } } }, NOW);
  check('another length is named in minutes and carries no pace', odd.windows[0].name === '90m' && odd.pace7d === null && odd.pace7dReason === 'no-weekly-reset', odd);

  const none = codexSeatUsage({ alias: 'none', status: 'cooling', usage: null }, NOW);
  check('no reading yet', none.windows.length === 0 && none.pace7dReason === 'no-reading' && none.status === 'cooling', none);
}

header('the report and the statusline');
{
  const usage = { primary: { usedPercent: 3, windowMinutes: 300, resetAt: NOW + 4 * 3_600_000 }, secondary: { usedPercent: 10, windowMinutes: 10_080, resetAt: NOW + 3.5 * DAY }, limitReached: null, observedAt: NOW - MIN, source: 'headers' };
  const r = buildUsageReport({
    now: NOW,
    claude: [
      { alias: 'home', status: 'allowed', rateLimit: snapshot({ util5h: 0.9, updatedAt: NOW - 2 * 3_600_000 }) },
      { alias: 'work', status: 'allowed', rateLimit: snapshot({ util5h: 0.42, util7d: 0.31 }) },
      { alias: 'spare', status: 'allowed', rateLimit: snapshot({ updatedAt: 0 }) },
    ],
    codex: [{ alias: 'me', status: 'ok', usage }],
    claudeLead: 'work', codexLead: 'me',
  });
  check('every seat, Claude first', r.seats.map((s) => `${s.provider}:${s.alias}`).join(' ') === 'claude:home claude:work claude:spare codex:me');
  check('generatedAt and the bound are echoed', r.generatedAt === NOW && r.paceMaxReadingAgeMs === PACE_MAX_READING_AGE_MS);
  check('claude summary', JSON.stringify(r.summary.claude) === JSON.stringify({ seats: 3, withPace: 1, lead: 'work' }), r.summary.claude);
  check('codex summary', JSON.stringify(r.summary.codex) === JSON.stringify({ seats: 1, withPace: 1, lead: 'me' }), r.summary.codex);
  check('a JSON round trip keeps the shape', JSON.parse(JSON.stringify(r)).seats[1].windows[1].name === '7d');

  const line = renderStatusline(r);
  check('statusline: lead seats with windows and pace', line === 'claude:work (3 seats) 5h 42% 7d 31% pace +100%  codex:me 5h 3% 7d 10% pace +100%', line);

  const lost = buildUsageReport({ now: NOW, claude: [{ alias: 'a', status: 'allowed', rateLimit: snapshot() }], codex: [], claudeLead: 'gone', codexLead: null });
  check('a lead that names no seat reads as null', lost.summary.claude.lead === null);
  check('statusline falls back to the first seat', renderStatusline(lost) === 'claude:a 5h 42% 7d 40% pace +53%', renderStatusline(lost));

  const blank = buildUsageReport({ now: NOW, claude: [{ alias: 'a', status: 'allowed', rateLimit: snapshot({ updatedAt: 0 }) }], codex: [], claudeLead: 'a', codexLead: null });
  check('statusline for a seat never read', renderStatusline(blank) === 'claude:a no reading yet', renderStatusline(blank));
  check('statusline with no seats', renderStatusline(buildUsageReport({ now: NOW, claude: [], codex: [], claudeLead: null, codexLead: null })) === 'dario: no seats');
}

header('usageStatusline: reading the running proxy');
{
  const report = buildUsageReport({ now: NOW, claude: [{ alias: 'a', status: 'allowed', rateLimit: snapshot() }], codex: [], claudeLead: 'a', codexLead: null });
  let seen = null;
  const ok = async (url, init) => { seen = { url, headers: init.headers }; return new Response(JSON.stringify(report), { status: 200 }); };
  check('renders the answer', await usageStatusline(3456, ok, {}) === 'claude:a 5h 42% 7d 40% pace +53%');
  check('asks the local proxy on the given port', seen.url === 'http://127.0.0.1:3456/usage', seen.url);
  check('no key header without DARIO_API_KEY', !('x-api-key' in seen.headers));
  await usageStatusline(4000, ok, { DARIO_API_KEY: 'k' });
  check('presents DARIO_API_KEY', seen.headers['x-api-key'] === 'k' && seen.url.includes(':4000/'), seen.url);
  check('proxy down', await usageStatusline(3456, async () => { throw new Error('ECONNREFUSED'); }, {}) === 'dario: proxy not running on :3456');
  check('401', await usageStatusline(3456, async () => new Response('', { status: 401 }), {}) === 'dario: proxy wants a key (set DARIO_API_KEY)');
  check('404 from an older proxy', (await usageStatusline(3456, async () => new Response('', { status: 404 }), {})).startsWith('dario: proxy too old'));
  check('other status', await usageStatusline(3456, async () => new Response('', { status: 503 }), {}) === 'dario: proxy answered 503');
  check('unreadable body', await usageStatusline(3456, async () => new Response('not json', { status: 200 }), {}) === 'dario: unreadable /usage answer');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
