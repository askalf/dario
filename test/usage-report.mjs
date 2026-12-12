#!/usr/bin/env node
/**
 * usage-report.ts (dario#2000): the weekly pace, the reasons it is withheld,
 * the per-seat shape for Claude and Codex seats, the statusline, and the CLI's
 * reading of GET /usage. Synthetic seats and a stub fetch: no proxy, no
 * upstream. The Claude cases that start from response headers go through the
 * pool's own parseRateLimits and withKnownWindows.
 */
import {
  WEEK_MS, PACE_MAX_READING_AGE_MS, paceFormula, computePace7d, formatPace,
  claudeSeatUsage, codexSeatUsage, buildUsageReport, renderStatusline, usageStatusline,
} from '../dist/usage-report.js';
import { EMPTY_SNAPSHOT, parseRateLimits, withKnownWindows } from '../dist/pool.js';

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

header('computePace7d: from a measurement');
{
  const reset = NOW + 3.5 * DAY; // half the week gone
  const r = computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - MIN, now: NOW });
  check('fresh consistent measurement gives +52.5', r.pace === 52.5 && r.reason === null, r);
  check('no measurement', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: null, now: NOW }).reason === 'no-reading');
  check('no weekly reset', computePace7d({ usedPercent: 40, resetAt: null, observedAt: NOW, now: NOW }).reason === 'no-weekly-reset');
  check('reset already passed', computePace7d({ usedPercent: 40, resetAt: NOW - MIN, observedAt: NOW, now: NOW }).reason === 'window-rolled');
  check('reset exactly now counts as passed', computePace7d({ usedPercent: 40, resetAt: NOW, observedAt: NOW, now: NOW }).reason === 'window-rolled');
  // A measurement from last week paired with this week's reset.
  check('measurement older than the window', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: reset - WEEK_MS - MIN, now: NOW }).reason === 'reading-before-window');
  check('measurement past the age bound', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - PACE_MAX_READING_AGE_MS - 1, now: NOW }).reason === 'stale-reading');
  check('measurement exactly at the bound still counts', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - PACE_MAX_READING_AGE_MS, now: NOW }).pace === 52.5);
  check('the bound is an hour', PACE_MAX_READING_AGE_MS === 3_600_000);
  check('a caller can widen the bound', computePace7d({ usedPercent: 40, resetAt: reset, observedAt: NOW - 3 * 3_600_000, now: NOW, maxReadingAgeMs: 4 * 3_600_000 }).pace === 52.5);
}

// A pool snapshot as updateRateLimits leaves it after a response that measured
// both windows at `updatedAt`. `over` replaces any field; measured5h/measured7d
// follow util5h/util7d/updatedAt unless `over` names them (undefined drops one),
// each with the reset that response stated for its window, as parseRateLimits
// pairs them: the window's own reset, else `reset` when the claim is that window.
const snapshot = (over = {}) => {
  const base = {
    status: 'allowed', util5h: 0.42, util7d: 0.4, perModel7d: {}, overageUtil: 0, claim: 'five_hour',
    reset: Math.floor((NOW + 2 * 3_600_000) / 1000), reset7d: Math.floor((NOW + 3.5 * DAY) / 1000),
    fallbackPct: 0, updatedAt: NOW - MIN, ...over,
  };
  const at = base.updatedAt;
  const stated = (own, claim) => (own ?? 0) > 0 ? own : base.claim === claim && base.reset > 0 ? base.reset : 0;
  const m = (util, r) => (r > 0 ? { util, at, reset: r } : { util, at });
  if (!('measured5h' in over)) base.measured5h = at > 0 ? m(base.util5h, stated(base.reset5h, 'five_hour')) : undefined;
  if (!('measured7d' in over)) base.measured7d = at > 0 ? m(base.util7d, stated(base.reset7d, 'seven_day')) : undefined;
  return base;
};

header('a Claude seat');
{
  const s = claudeSeatUsage({ alias: 'work', status: 'allowed', rateLimit: snapshot(), rateLimitTier: 'default_claude_max_5x', seatTier: 'max' }, NOW);
  check('provider and alias', s.provider === 'claude' && s.alias === 'work');
  check('plan fields carried', s.rateLimitTier === 'default_claude_max_5x' && s.seatTier === 'max');
  check('two windows, 5h then 7d', s.windows.map((w) => w.name).join(',') === '5h,7d', s.windows);
  check('measured ratios become percentages', s.windows[0].usedPercent === 42 && s.windows[1].usedPercent === 40, s.windows);
  check('each window carries its measurement time', s.windows.every((w) => w.observedAt === NOW - MIN));
  check('5h reset falls back to a five_hour claim\'s reset', s.windows[0].resetAt === Math.floor((NOW + 2 * 3_600_000) / 1000) * 1000 && s.windows[0].resetInMs > 0);
  check('7d reset from reset7d', s.windows[1].resetAt === Math.floor((NOW + 3.5 * DAY) / 1000) * 1000);
  check('reading age', s.observedAt === NOW - MIN && s.readingAgeMs === MIN);
  check('pace on the week', s.pace7d === 52.5 && s.pace7dReason === null, s);
  check('no limit flag on a Claude seat', s.limitReached === null);

  const week = claudeSeatUsage({ alias: 'w', status: 'allowed', rateLimit: snapshot({ claim: 'seven_day', reset7d: 0, reset: Math.floor((NOW + 3.5 * DAY) / 1000) }) }, NOW);
  check('seven_day claim: no 5h reset is invented', week.windows[0].resetAt === null, week.windows[0]);
  check('seven_day claim: the claim reset is the week', week.windows[1].resetAt === Math.floor((NOW + 3.5 * DAY) / 1000) * 1000 && week.pace7d === 52.5, week);

  const ultra = claudeSeatUsage({ alias: 'u', status: 'allowed', rateLimit: snapshot({ has5h: false, util5h: 0, measured5h: undefined }) }, NOW);
  check('a seat that never reported five-hour usage lists the week alone', ultra.windows.map((w) => w.name).join(',') === '7d');
  const kept = claudeSeatUsage({ alias: 'k', status: 'allowed', rateLimit: snapshot({ has5h: false }) }, NOW);
  check('has5h false does not hide a kept five-hour measurement', kept.windows.map((w) => w.name).join(',') === '5h,7d', kept.windows);

  const stated = claudeSeatUsage({ alias: 'r', status: 'allowed', rateLimit: snapshot({ reset5h: Math.floor((NOW + 4 * 3_600_000) / 1000) }) }, NOW);
  check('a stated 5h reset wins over a five_hour claim\'s reset', stated.windows[0].resetAt === Math.floor((NOW + 4 * 3_600_000) / 1000) * 1000);

  const fresh = claudeSeatUsage({ alias: 'n', status: 'allowed', rateLimit: snapshot({ updatedAt: 0 }) }, NOW);
  check('never read: no windows, no pace', fresh.windows.length === 0 && fresh.observedAt === null && fresh.readingAgeMs === null && fresh.pace7d === null && fresh.pace7dReason === 'no-reading', fresh);

  const stale = claudeSeatUsage({ alias: 's', status: 'rejected', rateLimit: snapshot({ updatedAt: NOW - 2 * 3_600_000 }) }, NOW);
  check('an idle seat keeps its windows and loses only the pace', stale.windows.length === 2 && stale.pace7d === null && stale.pace7dReason === 'stale-reading', stale);
  check('missing tiers are null', stale.rateLimitTier === null && stale.seatTier === null);

  // util7d reads 0 on the snapshot, but nothing measured it.
  const unmeasured = claudeSeatUsage({ alias: 'x', status: 'allowed', rateLimit: snapshot({ util7d: 0, measured7d: undefined }) }, NOW);
  check('a weekly reset with no measured weekly usage lists no 7d window', unmeasured.windows.map((w) => w.name).join(',') === '5h', unmeasured.windows);
  check('and has no pace', unmeasured.pace7d === null && unmeasured.pace7dReason === 'no-weekly-window', unmeasured);
}

header('a Claude response with a weekly reset and no weekly utilization');
{
  const reset7d = String(Math.floor((Date.now() + 3.5 * DAY) / 1000));
  const h = (o) => new Headers(Object.fromEntries(Object.entries(o).map(([k, v]) => [`anthropic-ratelimit-unified-${k}`, v])));
  const only = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'five_hour', '5h-utilization': '0.10', '7d-reset': reset7d }));
  check('parse: util7d reads 0, as routing has always had it', only.util7d === 0);
  check('parse: but nothing is recorded as measured for the week', only.measured7d === undefined && only.measured5h?.util === 0.1, only);
  const seat = claudeSeatUsage({ alias: 'p', status: 'allowed', rateLimit: only }, Date.now());
  check('report: no 7d window and no pace from that response', !seat.windows.some((w) => w.name === '7d') && seat.pace7d === null && seat.pace7dReason === 'no-weekly-window', seat);
  check('report: the 5h measurement is listed', seat.windows.length === 1 && seat.windows[0].usedPercent === 10);
  check('merge: the stated weekly reset is kept for a later reading', withKnownWindows(EMPTY_SNAPSHOT, only).stated7dReset === Number(reset7d));
  // A minute later the week is measured under a five_hour claim, without 7d-reset again.
  const realNow = Date.now;
  const later = realNow() + 60_000;
  let utilOnly;
  try { Date.now = () => later; utilOnly = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'five_hour', '5h-utilization': '0.11', '7d-utilization': '0.40' })); } finally { Date.now = realNow; }
  const paired = withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, only), utilOnly);
  const pacedSeat = claudeSeatUsage({ alias: 'p', status: 'allowed', rateLimit: paired }, later);
  check('merge: the later weekly reading takes the reset stated before it', paired.measured7d?.util === 0.4 && paired.measured7d.reset === Number(reset7d), paired.measured7d);
  check('report: and has its pace', pacedSeat.windows.find((w) => w.name === '7d')?.resetAt === Number(reset7d) * 1000
    && pacedSeat.pace7dReason === null && Math.abs(pacedSeat.pace7d - 52.5) < 0.5, pacedSeat);

  const empty = parseRateLimits(h({ '5h-utilization': '', '7d-utilization': '' }));
  check('parse: an empty header is not a measurement', empty.measured5h === undefined && empty.measured7d === undefined);
  const zero = parseRateLimits(h({ '7d-utilization': '0' }));
  check('parse: a stated 0 is a measurement', zero.measured7d?.util === 0);

  // An earlier response measured the week; the next one did not.
  const earlier = { ...only, measured7d: { util: 0.3, at: Date.now() - 2 * 3_600_000 }, util7d: 0.3 };
  const carried = withKnownWindows(earlier, only);
  check('carry: the earlier weekly measurement is kept with its own time', carried.measured7d?.util === 0.3 && carried.measured7d.at === earlier.measured7d.at, carried.measured7d);
  const after = claudeSeatUsage({ alias: 'p', status: 'allowed', rateLimit: carried }, Date.now());
  check('carry: reported at its own age, too old for a pace', after.windows.find((w) => w.name === '7d')?.usedPercent === 30 && after.pace7dReason === 'stale-reading', after);
  const newer = withKnownWindows({ ...only, measured7d: { util: 0.5, at: Date.now() + 1000 } }, { ...only, measured7d: { util: 0.2, at: Date.now() } });
  check('carry: of two measurements the newer one wins', newer.measured7d.util === 0.5);
}

header('two Claude responses, the second with only the weekly headers');
{
  const h = (o) => new Headers(Object.fromEntries(Object.entries(o).map(([k, v]) => [`anthropic-ratelimit-unified-${k}`, v])));
  const reset5h = Math.floor((Date.now() + 2 * 3_600_000) / 1000);
  const reset7d = Math.floor((Date.now() + 3.5 * DAY) / 1000);
  const first = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'five_hour', 'reset': String(reset5h), '5h-utilization': '0.25', '5h-reset': String(reset5h), '7d-utilization': '0.40', '7d-reset': String(reset7d) }));
  await new Promise((r) => setTimeout(r, 5));
  const second = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '7d-utilization': '0.41', '7d-reset': String(reset7d) }));
  check('parse: the weekly-only response says no five-hour window, as routing reads it', second.has5h === false && second.measured5h === undefined && second.reset5h === undefined);
  const merged = withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, first), second);
  check('merge: routing\'s has5h inference is unchanged', merged.has5h === false);
  check('merge: the first five-hour value and time survive', merged.measured5h?.util === 0.25 && merged.measured5h.at === first.measured5h.at, merged.measured5h);
  check('merge: the stated five-hour reset survives with its reading', merged.measured5h?.reset === reset5h, merged.measured5h);
  check('merge: the week is the newer measurement', merged.measured7d?.util === 0.41 && merged.measured7d.at === second.updatedAt && second.updatedAt > first.updatedAt);
  const seat = claudeSeatUsage({ alias: 'm', status: 'allowed', rateLimit: merged }, Date.now());
  const five = seat.windows.find((w) => w.name === '5h');
  check('report: the 5h window is listed with the first response\'s value and time', five?.usedPercent === 25 && five.observedAt === first.measured5h.at, seat.windows);
  check('report: its reset is the stated one, under a seven_day claim', five?.resetAt === reset5h * 1000);
  check('report: the seat\'s reading is the second response', seat.observedAt === second.updatedAt);
}

header('a five-hour window rolls over: noon stated, then 17:00 as the representative reset');
{
  const h = (o) => new Headers(Object.fromEntries(Object.entries(o).map(([k, v]) => [`anthropic-ratelimit-unified-${k}`, v])));
  const realNow = Date.now;
  const T11 = Date.UTC(2026, 11, 12, 11, 0, 0);
  const noon = Math.floor((T11 + 3_600_000) / 1000);
  const five = Math.floor((T11 + 6 * 3_600_000) / 1000);
  const reset7d = Math.floor((T11 + 3.5 * DAY) / 1000);
  let first, second;
  try {
    Date.now = () => T11;
    first = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.70', '5h-reset': String(noon), '7d-utilization': '0.40', '7d-reset': String(reset7d) }));
    Date.now = () => T11 + 2 * 3_600_000;
    second = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'five_hour', 'reset': String(five), '5h-utilization': '0.05', '7d-utilization': '0.41', '7d-reset': String(reset7d) }));
  } finally {
    Date.now = realNow;
  }
  const merged = withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, first), second);
  check('merge: the 13:00 reading carries its own 17:00 reset', merged.measured5h?.reset === five, merged.measured5h);
  const seat = claudeSeatUsage({ alias: 'roll', status: 'allowed', rateLimit: merged }, T11 + 2 * 3_600_000);
  const w = seat.windows.find((x) => x.name === '5h');
  check('report: the fresh 5% with the 17:00 reset, four hours left', w?.usedPercent === 5 && w.resetAt === five * 1000 && w.resetInMs === 4 * 3_600_000, w);

  // A weekly-only response at 13:15 replaces `reset`; the 17:00 reset stays with the 13:00 measurement.
  let weekly;
  try {
    Date.now = () => T11 + 2.25 * 3_600_000;
    weekly = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '7d-utilization': '0.42', '7d-reset': String(reset7d) }));
  } finally {
    Date.now = realNow;
  }
  const mergedW = withKnownWindows(merged, weekly);
  const wW = claudeSeatUsage({ alias: 'roll', status: 'allowed', rateLimit: mergedW }, T11 + 2.25 * 3_600_000).windows.find((x) => x.name === '5h');
  check('report: after a weekly-only response the 13:00 reading keeps its 17:00 reset', mergedW.measured5h?.reset === five && wW?.usedPercent === 5 && wW.resetAt === five * 1000, wW);

  // The same rollover under a seven_day claim, with no five-hour reset stated at 13:00: none is reported.
  let third;
  try {
    Date.now = () => T11 + 2 * 3_600_000;
    third = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.05', '7d-utilization': '0.41', '7d-reset': String(reset7d) }));
  } finally {
    Date.now = realNow;
  }
  const merged2 = withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, first), third);
  const w2 = claudeSeatUsage({ alias: 'roll', status: 'allowed', rateLimit: merged2 }, T11 + 2 * 3_600_000).windows.find((x) => x.name === '5h');
  check('report: a measurement after the kept reset gets no reset rather than the passed one', merged2.measured5h?.reset === undefined && w2?.usedPercent === 5 && w2.resetAt === null, w2);

  // Inside the same window, a response that leaves the header out keeps the stated reset.
  let fourth;
  try {
    Date.now = () => T11 + 30 * 60_000;
    fourth = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.72', '7d-utilization': '0.40', '7d-reset': String(reset7d) }));
  } finally {
    Date.now = realNow;
  }
  const merged3 = withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, first), fourth);
  const w3 = claudeSeatUsage({ alias: 'same', status: 'allowed', rateLimit: merged3 }, T11 + 30 * 60_000).windows.find((x) => x.name === '5h');
  check('report: within the window the noon reset still applies to the 11:30 measurement', merged3.measured5h?.reset === noon && w3?.usedPercent === 72 && w3.resetAt === noon * 1000, w3);

  // Within one window: 11:00 states noon in 5h-reset, 11:10 confirms noon only as the
  // five_hour representative reset, 11:15 is weekly-only. Noon stays known throughout.
  let confirm, weeklyOnly;
  try {
    Date.now = () => T11 + 10 * 60_000;
    confirm = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'five_hour', 'reset': String(noon), '5h-utilization': '0.74', '7d-utilization': '0.40', '7d-reset': String(reset7d) }));
    Date.now = () => T11 + 15 * 60_000;
    weeklyOnly = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '7d-utilization': '0.40', '7d-reset': String(reset7d) }));
  } finally {
    Date.now = realNow;
  }
  const merged4 = withKnownWindows(withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, first), confirm), weeklyOnly);
  const w4 = claudeSeatUsage({ alias: 'same', status: 'allowed', rateLimit: merged4 }, T11 + 15 * 60_000).windows.find((x) => x.name === '5h');
  check('report: a representative confirmation then a weekly-only response keep noon on the 11:10 reading', merged4.measured5h?.reset === noon && w4?.usedPercent === 74 && w4.resetAt === noon * 1000 && w4.resetInMs === 45 * 60_000, w4);
}

header('a reading keeps the reset of the window it was taken in');
{
  const h = (o) => new Headers(Object.fromEntries(Object.entries(o).map(([k, v]) => [`anthropic-ratelimit-unified-${k}`, v])));
  const realNow = Date.now;
  const at = (t, o) => { try { Date.now = () => t; return parseRateLimits(h(o)); } finally { Date.now = realNow; } };
  const T11 = Date.UTC(2026, 11, 12, 11, 0, 0);
  const noon = Math.floor((T11 + 3_600_000) / 1000);
  const five = Math.floor((T11 + 6 * 3_600_000) / 1000);
  const reset7d = Math.floor((T11 + 3.5 * DAY) / 1000);

  // 11:00 measures 95% resetting at noon; 13:00 states a 17:00 reset with no five-hour figure.
  const first = at(T11, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.95', '5h-reset': String(noon), '7d-utilization': '0.40', '7d-reset': String(reset7d) });
  const resetOnly = at(T11 + 2 * 3_600_000, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-reset': String(five), '7d-utilization': '0.41', '7d-reset': String(reset7d) });
  const rolled = withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, first), resetOnly);
  const w = claudeSeatUsage({ alias: 'r', status: 'allowed', rateLimit: rolled }, T11 + 2 * 3_600_000).windows.find((x) => x.name === '5h');
  check('a reset-only rollover leaves the 11:00 reading with noon, not the window it never measured', w?.usedPercent === 95 && w.observedAt === T11 && w.resetAt === noon * 1000 && w.resetInMs === 0, w);
  // The same under a five_hour claim: its representative reset is also another window's.
  const resetOnlyClaim = at(T11 + 2 * 3_600_000, { 'status': 'allowed', 'representative-claim': 'five_hour', 'reset': String(five), '7d-utilization': '0.41', '7d-reset': String(reset7d) });
  const w2 = claudeSeatUsage({ alias: 'r', status: 'allowed', rateLimit: withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, first), resetOnlyClaim) }, T11 + 2 * 3_600_000).windows.find((x) => x.name === '5h');
  check('and under a five_hour claim', w2?.usedPercent === 95 && w2.resetAt === noon * 1000, w2);

  // A seven_day response states the week and its reset only as the representative one;
  // a five-hour-only response a minute later replaces claim and reset.
  const weekly = at(T11, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '7d-utilization': '0.30' });
  const fiveOnly = at(T11 + 60_000, { 'status': 'allowed', 'representative-claim': 'five_hour', 'reset': String(noon), '5h-utilization': '0.20' });
  const both = withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, weekly), fiveOnly);
  const seat = claudeSeatUsage({ alias: 'p', status: 'allowed', rateLimit: both }, T11 + 60_000);
  const wk = seat.windows.find((x) => x.name === '7d');
  check('the weekly reading keeps its representative reset after a five-hour-only response', wk?.usedPercent === 30 && wk.resetAt === reset7d * 1000, wk);
  check('so its pace is computed', seat.pace7d !== null && seat.pace7dReason === null, seat);
  check('and the five-hour reading has the five_hour reset', seat.windows.find((x) => x.name === '5h')?.resetAt === noon * 1000);

  // A reading taken with no reset takes one stated later, but only for the window it falls in.
  const bare = at(T11, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.50', '7d-utilization': '0.40', '7d-reset': String(reset7d) });
  const statesNoon = at(T11 + 20 * 60_000, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-reset': String(noon), '7d-utilization': '0.40', '7d-reset': String(reset7d) });
  check('a later stated reset closing the reading\'s window is paired with it', withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, bare), statesNoon).measured5h?.reset === noon);
  const statesFive = at(T11 + 2 * 3_600_000, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-reset': String(five), '7d-utilization': '0.40', '7d-reset': String(reset7d) });
  check('one closing a later window is not', withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, bare), statesFive).measured5h?.reset === undefined);

  // The other order: the reset is stated first, the reading comes later without it.
  const resetFirst = at(T11, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-reset': String(noon), '7d-utilization': '0.40', '7d-reset': String(reset7d) });
  const readingLater = at(T11 + 10 * 60_000, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.60', '7d-utilization': '0.40', '7d-reset': String(reset7d) });
  const w5 = claudeSeatUsage({ alias: 'o', status: 'allowed', rateLimit: withKnownWindows(withKnownWindows(EMPTY_SNAPSHOT, resetFirst), readingLater) }, T11 + 10 * 60_000).windows.find((x) => x.name === '5h');
  check('a five-hour reading after a reset-only response takes that reset', w5?.usedPercent === 60 && w5.resetAt === noon * 1000, w5);
  // After a reset-only rollover the paired 11:00 reading keeps noon, and a 13:05 reading takes 17:00.
  const after1305 = at(T11 + 2 * 3_600_000 + 5 * 60_000, { 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.02', '7d-utilization': '0.41', '7d-reset': String(reset7d) });
  const chain = withKnownWindows(rolled, after1305);
  check('a reading after a reset-only rollover takes the new window\'s reset', chain.measured5h?.util === 0.02 && chain.measured5h.reset === five, chain.measured5h);
  check('while the rollover itself left the paired reading as it was', rolled.measured5h?.util === 0.95 && rolled.measured5h.reset === noon, rolled.measured5h);
}

header('a Claude response stating its 5h reset under a seven_day claim');
{
  const h = (o) => new Headers(Object.fromEntries(Object.entries(o).map(([k, v]) => [`anthropic-ratelimit-unified-${k}`, v])));
  const reset5h = Math.floor((Date.now() + 3 * 3_600_000) / 1000);
  const reset7d = Math.floor((Date.now() + 2 * DAY) / 1000);
  const rl = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.15', '5h-reset': String(reset5h), '7d-utilization': '0.60', '7d-reset': String(reset7d) }));
  check('parse: the 5h reset is kept, and goes with the 5h reading', rl.reset5h === reset5h && rl.reset === reset7d && rl.measured5h?.reset === reset5h && rl.measured7d?.reset === reset7d);
  const seat = claudeSeatUsage({ alias: 'e', status: 'allowed', rateLimit: rl }, Date.now());
  check('report: the 5h window carries the stated reset', seat.windows[0]?.name === '5h' && seat.windows[0].usedPercent === 15 && seat.windows[0].resetAt === reset5h * 1000, seat.windows);
  check('report: the 7d window carries its own', seat.windows[1]?.resetAt === reset7d * 1000);
  const without = parseRateLimits(h({ 'status': 'allowed', 'representative-claim': 'seven_day', 'reset': String(reset7d), '5h-utilization': '0.15', '7d-utilization': '0.60', '7d-reset': String(reset7d) }));
  check('without a stated 5h reset under a seven_day claim, none is invented', claudeSeatUsage({ alias: 'e', status: 'allowed', rateLimit: without }, Date.now()).windows[0].resetAt === null);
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
  check('percent as stated, at the reading time', s.windows[0].usedPercent === 3 && s.windows[1].usedPercent === 40 && s.windows.every((w) => w.observedAt === NOW - 5 * MIN));
  check('pace on the 7-day window', s.pace7d === 52.5, s);
  check('no tier for a Codex seat', s.rateLimitTier === null && s.seatTier === null);

  const odd = codexSeatUsage({ alias: 'odd', status: 'ok', usage: { ...usage, secondary: null, primary: { usedPercent: 10, windowMinutes: 90, resetAt: null } } }, NOW);
  check('another length is named in minutes and carries no pace', odd.windows[0].name === '90m' && odd.pace7d === null && odd.pace7dReason === 'no-weekly-window', odd);

  const none = codexSeatUsage({ alias: 'none', status: 'cooling', usage: null }, NOW);
  check('no reading yet', none.windows.length === 0 && none.observedAt === null && none.pace7dReason === 'no-reading' && none.status === 'cooling', none);

  const flagOnly = codexSeatUsage({ alias: 'full', status: 'ok', usage: { primary: null, secondary: null, limitReached: 'primary', observedAt: NOW - MIN, source: 'headers' } }, NOW);
  check('a reading with only the limit flag is an observation', flagOnly.windows.length === 0 && flagOnly.observedAt === NOW - MIN && flagOnly.limitReached === 'primary' && flagOnly.pace7dReason === 'no-weekly-window', flagOnly);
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

  const parked = buildUsageReport({
    now: NOW,
    claude: [{ alias: 'a', status: 'rejected', rateLimit: snapshot() }, { alias: 'b', status: 'rejected', rateLimit: snapshot() }],
    codex: [{ alias: 'me', status: 'cooling', usage }],
    claudeLead: null, codexLead: null,
  });
  check('every seat parked: the lead is null', parked.summary.claude.lead === null && parked.summary.codex.lead === null);
  check('every seat parked: no seat is printed as the lead', renderStatusline(parked) === 'claude: no seat available (2 seats)  codex: no seat available', renderStatusline(parked));

  const lost = buildUsageReport({ now: NOW, claude: [{ alias: 'a', status: 'allowed', rateLimit: snapshot() }], codex: [], claudeLead: 'gone', codexLead: null });
  check('a lead that names no seat reads as null', lost.summary.claude.lead === null);

  const named = buildUsageReport({ now: NOW, claude: [{ alias: 'none', status: 'allowed', rateLimit: snapshot() }], codex: [], claudeLead: 'none', codexLead: null });
  check('a seat named "none" can lead', named.summary.claude.lead === 'none' && renderStatusline(named) === 'claude:none 5h 42% 7d 40% pace +53%', renderStatusline(named));

  const blank = buildUsageReport({ now: NOW, claude: [{ alias: 'a', status: 'allowed', rateLimit: snapshot({ updatedAt: 0 }) }], codex: [], claudeLead: 'a', codexLead: null });
  check('statusline for a seat never read', renderStatusline(blank) === 'claude:a no reading yet', renderStatusline(blank));

  const flag = buildUsageReport({ now: NOW, claude: [], codex: [{ alias: 'full', status: 'ok', usage: { primary: null, secondary: null, limitReached: 'primary', observedAt: NOW - MIN, source: 'headers' } }], claudeLead: null, codexLead: 'full' });
  check('statusline for a reading with only the limit flag', renderStatusline(flag) === 'codex:full limit reached', renderStatusline(flag));

  const atLimit = buildUsageReport({ now: NOW, claude: [], codex: [{ alias: 'me', status: 'ok', usage: { ...usage, limitReached: 'primary' } }], claudeLead: null, codexLead: 'me' });
  check('statusline: the flag beside the windows', renderStatusline(atLimit) === 'codex:me 5h 3% 7d 10% limit reached pace +100%', renderStatusline(atLimit));

  const unmeasured = buildUsageReport({ now: NOW, claude: [{ alias: 'a', status: 'allowed', rateLimit: snapshot({ measured5h: undefined, measured7d: undefined }) }], codex: [], claudeLead: 'a', codexLead: null });
  check('statusline for a reading that measured no window', renderStatusline(unmeasured) === 'claude:a no usage reported', renderStatusline(unmeasured));
  check('statusline with no seats', renderStatusline(buildUsageReport({ now: NOW, claude: [], codex: [], claudeLead: null, codexLead: null })) === 'dario: no seats');
}

header('usageStatusline: reading the running proxy');
{
  const report = buildUsageReport({ now: NOW, claude: [{ alias: 'a', status: 'allowed', rateLimit: snapshot() }], codex: [], claudeLead: 'a', codexLead: null });
  let seen = null;
  const ok = async (url, init) => { seen = { url, headers: init.headers, redirect: init.redirect }; return new Response(JSON.stringify(report), { status: 200 }); };
  check('renders the answer', await usageStatusline(3456, ok, {}) === 'claude:a 5h 42% 7d 40% pace +53%');
  check('asks the local proxy on the given port', seen.url === 'http://127.0.0.1:3456/usage', seen.url);
  check('follows no redirect', seen.redirect === 'manual', seen.redirect);
  check('no key header without DARIO_API_KEY', !('x-api-key' in seen.headers));
  await usageStatusline(4000, ok, { DARIO_API_KEY: 'k' });
  check('presents DARIO_API_KEY', seen.headers['x-api-key'] === 'k' && seen.url.includes(':4000/'), seen.url);
  check('proxy down', await usageStatusline(3456, async () => { throw new Error('ECONNREFUSED'); }, {}) === 'dario: proxy not running on :3456');
  check('a redirect is refused, not followed', await usageStatusline(3456, async () => new Response('', { status: 302, headers: { location: 'https://example.com/' } }), {}) === 'dario: :3456 answered with a redirect, not dario');
  check('401', await usageStatusline(3456, async () => new Response('', { status: 401 }), {}) === 'dario: proxy wants a key (set DARIO_API_KEY)');
  // The proxy before /usage refuses an unknown path with this body.
  const pathNotAllowed = JSON.stringify({ error: 'Forbidden', message: 'Path not allowed. Supported paths: POST /v1/messages, POST /v1/messages/count_tokens, POST /v1/chat/completions, GET /v1/models' });
  check('403 Path not allowed from an older proxy', (await usageStatusline(3456, async () => new Response(pathNotAllowed, { status: 403 }), {})).startsWith('dario: proxy too old'));
  check('404 from an older proxy', (await usageStatusline(3456, async () => new Response('', { status: 404 }), {})).startsWith('dario: proxy too old'));
  check('another 403 is reported as it is', await usageStatusline(3456, async () => new Response('{"error":"Forbidden host"}', { status: 403 }), {}) === 'dario: proxy answered 403');
  check('other status', await usageStatusline(3456, async () => new Response('', { status: 503 }), {}) === 'dario: proxy answered 503');
  check('unreadable body', await usageStatusline(3456, async () => new Response('not json', { status: 200 }), {}) === 'dario: unreadable /usage answer');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
