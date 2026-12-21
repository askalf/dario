// A response with no rate-limit header is no reading of a seat: it must not bring back one
// that is out of quota.

import { AccountPool, parseRateLimits, isAccountEligible, namesNoLimit } from '../dist/pool.js';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 500)}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const reset = String(Math.floor(Date.now() / 1000) + 3 * 3600);
const H = (h = {}) => new Headers(Object.fromEntries(Object.entries(h).map(([k, v]) => [`anthropic-ratelimit-unified-${k}`, v])));
const OK = H({ status: 'allowed', 'representative-claim': 'five_hour', reset, '5h-reset': reset, '5h-status': 'allowed', '5h-utilization': '0.40', '7d-utilization': '0.20', '7d-status': 'allowed' });
const SPENT = H({ status: 'rejected', 'representative-claim': 'five_hour', reset, '5h-reset': reset, '5h-status': 'rejected', '5h-utilization': '1.02', '7d-utilization': '0.20', '7d-status': 'allowed' });
const NONE = new Headers({ 'content-type': 'application/json' });
const seat = () => {
  const pool = new AccountPool();
  pool.add('one', { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 6 * 3_600_000, deviceId: 'd', accountUuid: 'u' });
  return pool;
};
const eligible = (pool, family) => isAccountEligible(pool.get('one'), Date.now(), family);

header('a response with no rate-limit header');
{
  const pool = seat();
  pool.updateRateLimits('one', parseRateLimits(OK));
  const before = pool.get('one').requestCount;
  pool.updateRateLimits('one', parseRateLimits(NONE));
  const rl = pool.get('one').rateLimit;
  check('leaves the reading as it was', rl.util5h === 0.4 && rl.util7d === 0.2 && rl.status === 'allowed', rl);
  check('and is still counted as a request', pool.get('one').requestCount === before + 1);
  pool.markRejected('one', parseRateLimits(SPENT));
  check('a spent seat is out', !eligible(pool));
  pool.updateRateLimits('one', parseRateLimits(NONE));
  check('and stays out when a request in flight then fails', !eligible(pool) && pool.get('one').rateLimit.util5h === 1.02, pool.get('one').rateLimit);
  const news = pool.markRejected('one', parseRateLimits(NONE));
  const parked = pool.get('one').rateLimit;
  check('a bare 429 keeps the park until the reset, and is no news', news === false && parked.exhausted === true && parked.cooldownUntil === undefined && parked.reset === Number(reset), parked);
  pool.updateRateLimits('one', parseRateLimits(OK));
  check('a real reading brings it back', eligible(pool));
}
{
  const pool = seat();
  pool.markRejected('one', parseRateLimits(NONE));
  check('a bare 429 on a seat that is not parked still cools it', pool.get('one').rateLimit.cooldownUntil > Date.now() && pool.get('one').rateLimit.exhausted === false);
  check('any one header is a reading', !namesNoLimit(parseRateLimits(H({ '5h-utilization': '0' }))) && !namesNoLimit(parseRateLimits(H({ '7d_oi-utilization': '0.1' }))) && namesNoLimit(parseRateLimits(NONE)));
}

header('a park on one model family, and a peer\'s reading');
{
  const pool = seat();
  pool.markRejected('one', parseRateLimits(H({ status: 'rejected', 'representative-claim': 'seven_day_overage_included', reset, '5h-utilization': '0.03', '7d-utilization': '0.50', '7d_oi-utilization': '1.02', '7d_oi-status': 'rejected' }), 'fable'), 'fable');
  check('Fable is out, Opus is not', !eligible(pool, 'fable') && eligible(pool, 'opus'), pool.get('one').rateLimit);
  pool.adoptSnapshot('one', parseRateLimits(OK), false, 'peer');
  check('a peer\'s Opus answer does not lift it', !eligible(pool, 'fable') && eligible(pool, 'opus'), pool.get('one').rateLimit);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
