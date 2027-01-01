#!/usr/bin/env node
// Per-key daily budgets, the pure half (dario#1318 follow-up): the flag
// parsers, normalization, the record shape, the verdict and its headers, and
// the ledger's per-consumer "today" read the verdict consumes.

import {
  createKey, emptyKeysFile, publicKey, rotateKey, setKeyBudget, normalizeBudget, parseKeysFile,
  parseUsdBudget, parseTokenBudget, formatBudget, budgetVerdict, budgetHeaders, nextUtcMidnight,
  requestBudgetReservation, addReservation, subtractReservation, EMPTY_RESERVATION, BUDGET_BYTES_PER_TOKEN, BUDGET_DEFAULT_MAX_TOKENS,
} from '../dist/keys.js';
import { addToLedger, emptyLedger, consumerDayUsage } from '../dist/ledger.js';
import { costOfTokens, costOfTokensFailClosed, hasPublishedRate, highestPublishedRate, PRICING, OPENAI_PRICING } from '../dist/analytics.js';
import { budgetModelsFor } from '../dist/proxy.js';

let pass = 0, fail = 0;
const check = (label, cond, detail) => {
  if (cond) { console.log(`  OK ${label}`); pass++; }
  else { console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + String(detail).slice(0, 400) : ''}`); fail++; }
};
const header = (l) => console.log(`\n=== ${l} ===`);
const NOW = Date.parse('2026-09-20T15:30:00Z');

header('parsers');
{
  for (const [v, want] of [['5', 5], ['$5', 5], ['5.00', 5], ['$5/day', 5], ['5/d', 5], ['0.25', 0.25], [' $12.5 / day ', 12.5]]) {
    check(`usd "${v}" → ${want}`, parseUsdBudget(v) === want, parseUsdBudget(v));
  }
  for (const v of ['', '0', '-1', 'five', '$', '5/hour', '5.123']) check(`usd "${v}" → null`, parseUsdBudget(v) === null, parseUsdBudget(v));
  for (const [v, want] of [['250000', 250000], ['250k', 250000], ['2M', 2000000], ['1.5m/day', 1500000], ['2M tok/day', 2000000], ['800 tokens', 800]]) {
    check(`tokens "${v}" → ${want}`, parseTokenBudget(v) === want, parseTokenBudget(v));
  }
  for (const v of ['', '0', 'lots', '2G', '-5k']) check(`tokens "${v}" → null`, parseTokenBudget(v) === null, parseTokenBudget(v));
}

header('normalize + format');
{
  check('neither cap → undefined', normalizeBudget({}) === undefined && normalizeBudget(null) === undefined);
  check('usd rounds to cents, tokens to integers', JSON.stringify(normalizeBudget({ usdPerDay: 5.005, tokensPerDay: 1000.4 })) === JSON.stringify({ usdPerDay: 5.01, tokensPerDay: 1000 }));
  let threw = false; try { normalizeBudget({ usdPerDay: 0 }); } catch { threw = true; } check('a zero cap throws', threw);
  threw = false; try { normalizeBudget({ tokensPerDay: -1 }); } catch { threw = true; } check('a negative cap throws', threw);
  check('format both', formatBudget({ usdPerDay: 5, tokensPerDay: 2_000_000 }) === '$5/day · 2M tok/day', formatBudget({ usdPerDay: 5, tokensPerDay: 2_000_000 }));
  check('format cents + k', formatBudget({ usdPerDay: 0.5, tokensPerDay: 250_000 }) === '$0.50/day · 250k tok/day', formatBudget({ usdPerDay: 0.5, tokensPerDay: 250_000 }));
  check('format none', formatBudget(null) === '-' && formatBudget({}) === '-');
}

header('the record');
{
  const file = emptyKeysFile();
  const { record } = createKey(file, 'alice', { budget: { usdPerDay: 5 }, now: NOW });
  check('createKey stores the budget', record.budget?.usdPerDay === 5 && record.budget.tokensPerDay === undefined, record.budget);
  const pub = publicKey(record, NOW);
  check('publicKey exposes usd_per_day / tokens_per_day', pub.budget?.usd_per_day === 5 && pub.budget.tokens_per_day === null, pub.budget);
  const { record: bob } = createKey(file, 'bob', { now: NOW });
  check('a key without a budget has budget: null', publicKey(bob, NOW).budget === null);
  check('setKeyBudget replaces', setKeyBudget(file, 'alice', { tokensPerDay: 100_000 })?.budget?.tokensPerDay === 100_000 && file.keys[0].budget.usdPerDay === undefined, file.keys[0].budget);
  check('setKeyBudget(null) clears', setKeyBudget(file, 'alice', null) !== null && file.keys[0].budget === undefined);
  check('setKeyBudget on an unknown key → null', setKeyBudget(file, 'nobody', { usdPerDay: 1 }) === null);
  setKeyBudget(file, 'alice', { usdPerDay: 2 });
  const rotated = rotateKey(file, 'alice', NOW);
  check('rotate keeps the budget', rotated?.record.budget?.usdPerDay === 2, rotated?.record.budget);
  const reread = parseKeysFile(JSON.stringify(file));
  check('the file round-trips the budget (parseKeysFile keeps it)', reread.keys.find((k) => k.name === 'alice')?.budget?.usdPerDay === 2, reread.keys[0]);
  const junk = parseKeysFile(JSON.stringify({ ...file, keys: [{ ...file.keys[0], budget: { usdPerDay: -4 } }] }));
  check('a malformed budget on disk is dropped, the key kept', junk.keys.length === 1 && junk.keys[0].budget === undefined, junk.keys[0]);
}

header('verdict');
{
  const midnight = nextUtcMidnight(NOW);
  check('next UTC midnight', new Date(midnight).toISOString() === '2026-09-21T00:00:00.000Z', new Date(midnight).toISOString());
  const under = budgetVerdict({ usdPerDay: 5 }, { usd: 4.99, tokens: 10, requests: 3 }, NOW);
  check('under: not over, no reason', !under.over && under.reason === null);
  check('retry-after = seconds to midnight', under.retryAfterSec === Math.ceil((midnight - NOW) / 1000), under.retryAfterSec);
  const at = budgetVerdict({ usdPerDay: 5 }, { usd: 5, tokens: 0, requests: 1 }, NOW);
  check('at the cap counts as over (checked at request start)', at.over && at.reason === 'usd');
  const held = budgetVerdict({ usdPerDay: 5 }, { usd: 1, tokens: 0, requests: 1 }, NOW, { count: 1, usd: 4, tokens: 0 });
  check('held up by requests in flight alone: over, and told to ask again in seconds', held.over && held.retryAfterSec === 5 && at.retryAfterSec > 5, held.retryAfterSec);
  const small = { count: 1, usd: 0.5, tokens: 1234 };
  const absurd = requestBudgetReservation('m', 30, 1e100, (_m, _at, c) => c.outputTokens * 40 / 1e6, NOW);
  const left = subtractReservation(addReservation(small, absurd), absurd);
  check('an absurd output limit gives back only its own hold', left.tokens === 1234 && Math.abs(left.usd - 0.5) < 1e-6, left);
  const tok = budgetVerdict({ usdPerDay: 50, tokensPerDay: 1000 }, { usd: 1, tokens: 1000, requests: 1 }, NOW);
  check('tokens cap trips on its own', tok.over && tok.reason === 'tokens');
  const both = budgetVerdict({ usdPerDay: 1, tokensPerDay: 1 }, { usd: 9, tokens: 9, requests: 1 }, NOW);
  check('usd is reported first when both trip', both.reason === 'usd');
  const h = budgetHeaders(tok, 'bob');
  check('headers carry key, caps, use and reset', h['x-dario-budget-key'] === 'bob' && h['x-dario-budget-usd'] === '50' && h['x-dario-budget-used-usd'] === '1.0000' && h['x-dario-budget-tokens'] === '1000' && h['x-dario-budget-used-tokens'] === '1000' && h['x-dario-budget-resets-at'] === '2026-09-21T00:00:00.000Z', h);
  const hu = budgetHeaders(budgetVerdict({ usdPerDay: 5 }, { usd: 0, tokens: 0, requests: 0 }, NOW), 'alice');
  check('a usd-only budget carries no token headers', hu['x-dario-budget-tokens'] === undefined && hu['x-dario-budget-usd'] === '5');
}

header('verdict: in-flight requests are held at an upper-bound reservation');
{
  const usage = { usd: 4, tokens: 4000, requests: 4 };
  const none = budgetVerdict({ usdPerDay: 5 }, usage, NOW);
  check('nothing in flight: under, projection = usage', !none.over && none.inflight.count === 0 && none.projected.usd === 4);
  const one = budgetVerdict({ usdPerDay: 5 }, usage, NOW, { count: 1, usd: 1, tokens: 1000 });
  check('a $1 reservation in flight projects to the cap: over, reason usd', one.over && one.reason === 'usd' && one.projected.usd === 5 && one.inflight.count === 1, one);
  const big = budgetVerdict({ usdPerDay: 50 }, { usd: 1, tokens: 100, requests: 1 }, NOW, { count: 1, usd: 100, tokens: 1 });
  check('one huge request in flight blocks the next even with tiny history (the reviewer\'s case)', big.over && big.reason === 'usd', big);
  const tokens = budgetVerdict({ tokensPerDay: 6000 }, usage, NOW, { count: 2, usd: 0, tokens: 2000 });
  check('tokens project the same way', tokens.over && tokens.reason === 'tokens' && tokens.projected.tokens === 6000, tokens);
  const fresh = budgetVerdict({ usdPerDay: 5 }, { usd: 0, tokens: 0, requests: 0 }, NOW, { count: 3, usd: 4.5, tokens: 10 });
  check('no history, three small reservations under the cap: admitted', !fresh.over);
  const h = budgetHeaders(one, 'alice');
  check('headers carry the in-flight count', h['x-dario-budget-inflight'] === '1', h);
  check('usage reported is the completed usage, not the projection', one.usage.usd === 4);
}

header('the reservation');
{
  const price = (model, at, cell) => costOfTokens(model, at, cell);
  const r = requestBudgetReservation('claude-sonnet-5', 3_000, 500, price, NOW);
  check('tokens = body/3 + max_tokens', r.tokens === 1_000 + 500 && r.count === 1, r);
  const expect = costOfTokens('claude-sonnet-5', NOW, { requests: 1, inputTokens: 0, outputTokens: 500, cacheReadTokens: 0, cacheCreateTokens: 1_000, cacheCreate1hTokens: 1_000 });
  check('usd = body as a one-hour cache write + max_tokens as output', Math.abs(r.usd - expect) < 1e-9, { r, expect });
  // Sonnet 5: 1,000 prompt tokens at $4 per 1M (the one-hour write) and 500 output at $10.
  check('which is the costliest bucket a prompt token can land in', Math.abs(r.usd - (1_000 * 4 + 500 * 10) / 1e6) < 1e-12
    && r.usd > costOfTokens('claude-sonnet-5', NOW, { requests: 1, inputTokens: 0, outputTokens: 500, cacheReadTokens: 0, cacheCreateTokens: 1_000 }), r);
  const withTemplate = requestBudgetReservation('claude-sonnet-5', 3_000, 500, price, NOW, 90_000);
  check('extra prompt bytes (the template) are reserved too', withTemplate.tokens === Math.ceil(93_000 / BUDGET_BYTES_PER_TOKEN) + 500 && withTemplate.usd > r.usd, withTemplate);
  const noMax = requestBudgetReservation('claude-sonnet-5', 300, null, price, NOW);
  check(`no max_tokens → ${BUDGET_DEFAULT_MAX_TOKENS} reserved`, noMax.tokens === Math.ceil(300 / BUDGET_BYTES_PER_TOKEN) + BUDGET_DEFAULT_MAX_TOKENS, noMax);
  const a = addReservation(r, noMax);
  check('add sums', a.count === 2 && a.tokens === r.tokens + noMax.tokens && Math.abs(a.usd - r.usd - noMax.usd) < 1e-9);
  const s = subtractReservation(a, r);
  check('subtract removes one', s.count === 1 && s.tokens === noMax.tokens && Math.abs(s.usd - noMax.usd) < 1e-9, s);
  check('subtracting the last returns the empty reservation', subtractReservation(s, noMax).count === 0 && subtractReservation(s, noMax).usd === 0);
  check('EMPTY_RESERVATION is zero', EMPTY_RESERVATION.count === 0 && EMPTY_RESERVATION.usd === 0 && EMPTY_RESERVATION.tokens === 0);
  const several = requestBudgetReservation(['claude-haiku-4-5', 'claude-fable-5', 'claude-sonnet-5'], 3_000, 500, price, NOW);
  const fableOnly = requestBudgetReservation('claude-fable-5', 3_000, 500, price, NOW);
  check('several candidate models: priced at the costliest', Math.abs(several.usd - fableOnly.usd) < 1e-12 && several.tokens === fableOnly.tokens, JSON.stringify({ several, fableOnly }));
}

header('the reservation prices the model the request is billed as (dario#1378)');
{
  const cell = { requests: 1, inputTokens: 0, outputTokens: 1_000, cacheReadTokens: 0, cacheCreateTokens: 30_000 };
  const plain = { modelOverride: null, fastModelOverride: null, cliProviderOverride: null, cliModelRaw: null, isOpenAI: false };
  check('a short name resolves: fable', budgetModelsFor('fable', plain).includes('claude-fable-5-2'), budgetModelsFor('fable', plain));
  check('…opus', budgetModelsFor('opus', plain).every((m) => m.startsWith('claude-opus-')), budgetModelsFor('opus', plain));
  check('a claude: prefix and an effort suffix resolve too', budgetModelsFor('claude:fable:high', plain).includes('claude-fable-5-2'), budgetModelsFor('claude:fable:high', plain));
  check('a full id stays itself', JSON.stringify(budgetModelsFor('claude-sonnet-5', plain)) === '["claude-sonnet-5"]', budgetModelsFor('claude-sonnet-5', plain));
  check('an operator alias is followed', budgetModelsFor('cheap', { ...plain, modelAliases: { cheap: 'claude:fable' } }).includes('claude-fable-5-2'));
  const forced = { ...plain, modelOverride: 'claude-opus-5-5' };
  check('a --model override is a candidate beside the client model', budgetModelsFor('claude-haiku-4-5', forced).includes('claude-opus-5-5'), budgetModelsFor('claude-haiku-4-5', forced));
  check('…and --fast-model on a haiku request', budgetModelsFor('claude-haiku-4-5', { ...forced, fastModelOverride: 'claude-sonnet-5' }).includes('claude-sonnet-5'));
  check('--model=openai:<name> names the model', JSON.stringify(budgetModelsFor('anything', { ...plain, cliProviderOverride: 'openai', cliModelRaw: 'gpt-5.5' })) === '["gpt-5.5"]');
  const knownFollowUp = {
    ...plain, cliProviderOverride: 'openai', cliModelRaw: 'gpt-5.5', codexIssuerKnown: true,
    modelAliases: { 'stored-alias': 'gpt-6-astra:high', 'api-alias': 'openai:gpt-5.5' },
  };
  check('a known follow-up reserves both possible wire names under an OpenAI default',
    JSON.stringify(budgetModelsFor('stored-alias', knownFollowUp)) === '["gpt-6-astra:high","gpt-6-astra"]');
  check('an explicit provider alias still determines the budget model',
    JSON.stringify(budgetModelsFor('api-alias', knownFollowUp)) === '["gpt-5.5"]');
  check('a codex: model is priced as the OpenAI id', JSON.stringify(budgetModelsFor('codex:gpt-6-astra', plain)) === '["gpt-6-astra"]');
  check('the chat shape\'s OpenAI-name map is a candidate', budgetModelsFor('gpt-4', { ...plain, isOpenAI: true }).includes('claude-opus-4-6'));
  check('a __proto__ model name is just an unknown name', budgetModelsFor('__proto__', { ...plain, isOpenAI: true }).every((m) => typeof m === 'string'));

  const fable = costOfTokens('claude-fable-5-2', NOW, cell);
  const fallback = costOfTokens('fable', NOW, cell);
  check('priced as written, `fable` fell back to under half of fable\'s rate', fallback < fable / 2, JSON.stringify({ fallback, fable }));
  const r = requestBudgetReservation(budgetModelsFor('fable', plain), 90_000, 1_000, costOfTokensFailClosed, NOW);
  const want = requestBudgetReservation('claude-fable-5-2', 90_000, 1_000, costOfTokens, NOW);
  check('resolved, `fable` reserves at fable\'s rate', Math.abs(r.usd - want.usd) < 1e-12, JSON.stringify({ r, want }));
  const o = requestBudgetReservation(budgetModelsFor('claude-haiku-4-5', forced), 90_000, 1_000, costOfTokensFailClosed, NOW);
  const wantO = requestBudgetReservation('claude-opus-5-5', 90_000, 1_000, costOfTokens, NOW);
  check('a haiku request under --model=opus reserves at opus-5-5\'s rate', Math.abs(o.usd - wantO.usd) < 1e-12, JSON.stringify({ o, wantO }));

  check('hasPublishedRate: listed ids, tagged and dated forms', hasPublishedRate('claude-fable-5') && hasPublishedRate('claude-sonnet-5[1m]') && hasPublishedRate('claude-haiku-4-5-20251001') && hasPublishedRate('gpt-5.6-terra:high'));
  check('hasPublishedRate: the gpt-6 family the codex backend serves', hasPublishedRate('gpt-6-astra') && hasPublishedRate('gpt-6-sol') && hasPublishedRate('gpt-6-luna:high'));
  check('hasPublishedRate: an unlisted id, a short name and an Object key are not', !hasPublishedRate('claude-mystery-9') && !hasPublishedRate('fable') && !hasPublishedRate('constructor') && !hasPublishedRate(''));
  const top = highestPublishedRate();
  const all = [...Object.values(PRICING), ...Object.values(OPENAI_PRICING)];
  check('highestPublishedRate is at least every listed rate, bucket by bucket', all.every((p) => top.input >= p.input && top.output >= p.output && top.cacheRead >= p.cacheRead && top.cacheCreate >= p.cacheCreate), JSON.stringify(top));
  check('…and is a listed rate in each bucket', ['input', 'output', 'cacheRead', 'cacheCreate'].every((k) => all.some((p) => p[k] === top[k])), JSON.stringify(top));
  const unknown = costOfTokensFailClosed('claude-mystery-9', NOW, cell);
  check('an unknown model is priced at the highest rate, not the sonnet-4-6 fallback', unknown >= fable && unknown > costOfTokens('claude-mystery-9', NOW, cell), JSON.stringify({ unknown, fable }));
  check('an unknown gpt model too, not gpt-5.6-terra\'s', costOfTokensFailClosed('gpt-9-unknown', NOW, cell) >= fable);
  check('a known model is priced exactly', costOfTokensFailClosed('claude-sonnet-5', NOW, cell) === costOfTokens('claude-sonnet-5', NOW, cell));
  check('…whatever its case', costOfTokensFailClosed('Claude-Sonnet-5', NOW, cell) === costOfTokens('claude-sonnet-5', NOW, cell));
  check('an empty model is priced at the highest rate', costOfTokensFailClosed('', NOW, cell) >= fable);
}

header('the ledger read');
{
  const file = emptyLedger(NOW);
  const row = (consumer, model, input, output, claim = 'five_hour') => ({
    timestamp: NOW, consumer, account: 'one', model, inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheCreateTokens: 0, thinkingTokens: 0,
    claim, util5h: 0.1, util7d: 0.1, overageUtil: 0, latencyMs: 10, status: 200, isStream: false, isOpenAI: false,
  });
  addToLedger(file, row('alice', 'claude-sonnet-5', 100_000, 1_000));
  addToLedger(file, row('alice', 'claude-sonnet-5', 50_000, 500, 'api'));       // metered — still the key's traffic
  addToLedger(file, row('bob', 'claude-sonnet-5', 1_000, 10));
  addToLedger(file, { ...row('alice', 'claude-sonnet-5', 5, 5), timestamp: NOW - 86_400_000 * 2 }); // two days ago
  const a = consumerDayUsage(file, 'alice', NOW);
  const expect = costOfTokens('claude-sonnet-5', NOW, { requests: 2, inputTokens: 150_000, outputTokens: 1_500, cacheReadTokens: 0, cacheCreateTokens: 0 });
  check('today only, covered + metered, priced like the headline', Math.abs(a.usd - expect) < 0.0001 && a.tokens === 151_500 && a.requests === 2, { a, expect });
  check('another consumer is separate', consumerDayUsage(file, 'bob', NOW).tokens === 1_010);
  check('an unknown consumer reads zero', consumerDayUsage(file, 'nobody', NOW).usd === 0);
  check('a 429 row is not counted', (addToLedger(file, { ...row('bob', 'claude-sonnet-5', 9_999, 0), status: 429 }), consumerDayUsage(file, 'bob', NOW).tokens === 1_010));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
