#!/usr/bin/env node
/**
 * test/pool-headroom-floor-mode.mjs
 *
 * --pool-headroom-floor-mode=soft|hard (dario#2121): whether seats stop at
 * the headroom floor. Covers:
 *   - parsePoolHeadroomFloorMode: soft and hard, nothing else
 *   - AccountPool with no mode: an explicit floor is hard, the implicit 2% soft
 *   - soft: while a seat is above an explicit floor it works as a hard one
 *     (every strategy, both windows, sticky sessions, preferred seats), and
 *     the seat with the most headroom serves when no seat is above it
 *   - hard: the implicit 2% floor stops the pool too
 *   - configuredPoolRouting (doctor, accounts list): env first, then config
 *   - `dario proxy` startup: an invalid flag stops it, an invalid env warns,
 *     and the resolved mode reaches startProxy
 *   - the proxy under soft sends a below-floor pool's request upstream
 *     (pool-headroom-floor-proxy.mjs shows the unset mode answering 429)
 * The ChatGPT side of hard is covered in codex-hard-floor-proxy.mjs.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const home = await mkdtemp(join(tmpdir(), 'dario-floor-mode-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
await mkdir(join(home, '.dario', 'accounts'), { recursive: true });

const {
  AccountPool, EMPTY_SNAPSHOT, computeStickyKey, parsePoolHeadroomFloorMode, configuredPoolRouting,
} = await import('../dist/pool.js');

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ` :: ${detail}` : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A reading with a known reset, so a hard floor parks the seat instead of probing it. */
function setUtil(pool, alias, util5h, util7d = 0) {
  pool.updateRateLimits(alias, {
    ...EMPTY_SNAPSHOT, util5h, util7d, claim: 'five_hour', reset: Math.floor(Date.now() / 1000) + 300,
    status: 'ok', updatedAt: Date.now(),
  });
}
function addAccount(pool, alias, util5h, util7d = 0) {
  pool.add(alias, {
    accessToken: `tok-${alias}`, refreshToken: `ref-${alias}`, expiresAt: Date.now() + 3600_000,
    deviceId: `dev-${alias}`, accountUuid: `uuid-${alias}`,
  });
  setUtil(pool, alias, util5h, util7d);
}

header('parsePoolHeadroomFloorMode');
check('soft', parsePoolHeadroomFloorMode('soft') === 'soft');
check('hard', parsePoolHeadroomFloorMode('hard') === 'hard');
for (const v of ['Soft', 'HARD', ' soft', 'firm', '', undefined, null, 1, true]) {
  check(`${JSON.stringify(v)} is not a mode`, parsePoolHeadroomFloorMode(v) === null);
}

header('with no mode, the earlier rule holds');
check('the implicit 2% is soft', new AccountPool().hardHeadroomFloor === false);
check('an explicit shared floor is hard', new AccountPool('headroom', 0.05).hardHeadroomFloor === true);
check('a window override alone is hard', new AccountPool('headroom', undefined, { sevenDay: 0.2 }).hardHeadroomFloor === true);
check('a null mode is no mode', new AccountPool('headroom', 0.05, {}, null).hardHeadroomFloor === true);

header('soft: with every seat at or under an explicit floor, the most headroom serves');
for (const strategy of ['headroom', 'fill-first', 'expiring-first']) {
  const pool = new AccountPool(strategy, 0.2, {}, 'soft');
  check(`${strategy}: the floor is kept and is not hard`, pool.headroomFloor === 0.2 && pool.hardHeadroomFloor === false);
  addAccount(pool, 'a', 0.85);   // 15% left, under 20%
  addAccount(pool, 'b', 0.9);    // 10% left
  check(`${strategy}: the seat with 15% left serves`, pool.select()?.alias === 'a', pool.select()?.alias);
  const unset = new AccountPool(strategy, 0.2);
  addAccount(unset, 'a', 0.85);
  addAccount(unset, 'b', 0.9);
  check(`${strategy}: with no mode the same pool serves nothing`, unset.select() === null);
}

header('soft: while a seat is above the floor, the floor works as a hard one');
{
  const pool = new AccountPool('fill-first', 0.2, {}, 'soft');
  addAccount(pool, 'a-main', 0.85);
  addAccount(pool, 'b-spill', 0.5);
  check('fill-first spills at the soft floor', pool.select()?.alias === 'b-spill');
  check('a preferred seat under it gives way while another seat is above it', pool.canPrefer(pool.get('a-main')) === false);
  check('a preferred seat above it may serve', pool.canPrefer(pool.get('b-spill')) === true);

  // A named key prefers the seat closest to empty while every seat is under the floor.
  const named = new AccountPool('headroom', 0.2, {}, 'soft');
  addAccount(named, 'a-preferred', 0.95);   // 5% left
  addAccount(named, 'b-peer', 0.85);        // 15% left
  check('with every seat under it, a preferred seat with less headroom gives way', named.canPrefer(named.get('a-preferred')) === false);
  check('and the pool serves the seat with the most headroom', named.select()?.alias === 'b-peer');
  const implicit = new AccountPool('headroom', undefined, {}, 'soft');
  addAccount(implicit, 'a-preferred', 0.99);
  addAccount(implicit, 'b-peer', 0.5);
  check('under the implicit 2% a preferred seat still serves as before', implicit.canPrefer(implicit.get('a-preferred')) === true);

  // Below one floor but first by headroom: 100% / 29% left against floors of 10% / 30%,
  // beside a seat with 15% / 40% left that clears both.
  for (const strategy of ['headroom', 'headroom-by-plan', 'fill-first', 'expiring-first']) {
    const mixed = new AccountPool(strategy, undefined, { fiveHour: 0.1, sevenDay: 0.3 }, 'soft');
    addAccount(mixed, 'a-weekly-low', 0, 0.71);
    addAccount(mixed, 'b-clears-both', 0.85, 0.6);
    check(`${strategy}: the seat that clears both floors serves`, mixed.select()?.alias === 'b-clears-both', mixed.select()?.alias);
  }
  const mixed = new AccountPool('headroom', undefined, { fiveHour: 0.1, sevenDay: 0.3 }, 'soft');
  addAccount(mixed, 'a-weekly-low', 0, 0.71);
  addAccount(mixed, 'b-clears-both', 0.85, 0.6);
  addAccount(mixed, 'c-half', 0.5, 0.5);
  check('failover off one seat above the floors goes to the other, not the one under them',
    mixed.selectExcluding(new Set(['c-half']))?.alias === 'b-clears-both', mixed.selectExcluding(new Set(['c-half']))?.alias);
  check('a preferred seat under one floor gives way', mixed.canPrefer(mixed.get('a-weekly-low')) === false);
  const weeklyKey = computeStickyKey('weekly floor session');
  mixed.rebindSticky(weeklyKey, 'a-weekly-low');
  check('a session on it moves to a seat above both floors', ['b-clears-both', 'c-half'].includes(mixed.selectSticky(weeklyKey)?.alias),
    mixed.selectSticky(weeklyKey)?.alias);

  const sticky = new AccountPool('headroom', 0.2, {}, 'soft');
  addAccount(sticky, 'a', 0.85);
  addAccount(sticky, 'b', 0.5);
  const key = computeStickyKey('soft floor session');
  sticky.rebindSticky(key, 'a');
  check('a session on a seat under the soft floor moves to one above it', sticky.selectSticky(key)?.alias === 'b');
  setUtil(sticky, 'b', 0.95);
  check('with both under it, the session goes to the most headroom', sticky.selectSticky(key)?.alias === 'a');
}

header('soft with a five-hour override only (a 20% reserve on expiring-first)');
{
  const pool = new AccountPool('expiring-first', undefined, { fiveHour: 0.2 }, 'soft');
  check('5h floor 20%, 7d the 2% default, not hard',
    pool.headroomFloors.fiveHour === 0.2 && pool.headroomFloors.sevenDay === 0.02 && pool.hardHeadroomFloor === false);
  addAccount(pool, 'a', 0.81);
  addAccount(pool, 'b', 0.85);
  check('the seat with 19% left serves', pool.select()?.alias === 'a');
  const unset = new AccountPool('expiring-first', undefined, { fiveHour: 0.2 });
  addAccount(unset, 'a', 0.81);
  addAccount(unset, 'b', 0.85);
  check('with no mode the same pool serves nothing', unset.select() === null);
}

header('hard: the implicit 2% floor stops the pool too');
{
  const pool = new AccountPool('headroom', undefined, {}, 'hard');
  check('the floor is the 2% default and hard', pool.headroomFloor === 0.02 && pool.hardHeadroomFloor === true);
  addAccount(pool, 'only', 0.985);
  check('a seat with 1.5% left serves nothing', pool.select() === null);
  const unset = new AccountPool();
  addAccount(unset, 'only', 0.985);
  check('with no mode it still serves', unset.select()?.alias === 'only');
}

header('configuredPoolRouting: env first, then config');
check('env soft', configuredPoolRouting(undefined, { DARIO_POOL_HEADROOM_FLOOR_MODE: 'soft' }).headroomFloorMode === 'soft');
check('config hard', configuredPoolRouting({ headroomFloorMode: 'hard' }, {}).headroomFloorMode === 'hard');
check('env wins over config', configuredPoolRouting({ headroomFloorMode: 'hard' }, { DARIO_POOL_HEADROOM_FLOOR_MODE: 'soft' }).headroomFloorMode === 'soft');
check('an invalid env value hides the config value, as at startup',
  configuredPoolRouting({ headroomFloorMode: 'hard' }, { DARIO_POOL_HEADROOM_FLOOR_MODE: 'firm' }).headroomFloorMode === null);
check('unset', configuredPoolRouting(undefined, {}).headroomFloorMode === null);

header('dario proxy startup');
{
  // --host=0.0.0.0 with no DARIO_API_KEY: the CLI refuses at the non-loopback
  // guard, which comes after the floor settings, so no run starts a listener.
  const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const runProxy = (env, extra = []) => new Promise((resolve) => {
    const childEnv = { ...process.env, DARIO_NO_BUN: '1', ...env };
    const p = spawn(process.execPath, [CLI, 'proxy', '--host=0.0.0.0', ...extra], { env: childEnv, cwd: home });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => { p.kill(); resolve({ code: null, out, err }); }, 20_000);
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
  const reachedHostGuard = (r) => r.code === 1 && r.err.includes('Refusing to start proxy');
  const ENV_WARNING = 'DARIO_POOL_HEADROOM_FLOOR_MODE "firm" is not soft or hard';

  const badFlag = await runProxy({}, ['--pool-headroom-floor-mode=firm']);
  check('an invalid flag stops startup before the host guard',
    badFlag.code === 1 && badFlag.err.includes('Invalid --pool-headroom-floor-mode "firm"') && !reachedHostGuard(badFlag),
    `${badFlag.code} ${badFlag.err.slice(0, 300)}`);

  const badEnv = await runProxy({ DARIO_POOL_HEADROOM_FLOOR_MODE: 'firm' });
  check('an invalid env value warns and startup goes on',
    (badEnv.out + badEnv.err).includes(ENV_WARNING) && reachedHostGuard(badEnv), `${badEnv.code} ${badEnv.err.slice(0, 300)}`);

  const bare = await runProxy({}, ['--pool-headroom-floor-mode']);
  check('the flag with no value stops startup', bare.code === 1 && bare.err.includes('--pool-headroom-floor-mode needs a value')
    && !reachedHostGuard(bare), `${bare.code} ${bare.err.slice(0, 300)}`);

  const doubled = await runProxy({}, ['--pool-headroom-floor-mode=soft=hard']);
  check('a value with a second equals sign is refused whole',
    doubled.code === 1 && doubled.err.includes('Invalid --pool-headroom-floor-mode "soft=hard"') && !reachedHostGuard(doubled),
    `${doubled.code} ${doubled.err.slice(0, 300)}`);

  const flagWins = await runProxy({ DARIO_POOL_HEADROOM_FLOOR_MODE: 'firm' }, ['--pool-headroom-floor-mode=soft']);
  check('a valid flag hides the env value', !(flagWins.out + flagWins.err).includes(ENV_WARNING) && reachedHostGuard(flagWins),
    `${flagWins.code} ${flagWins.err.slice(0, 300)}`);

  // The runs above stop at the host guard, before startProxy: check the call carries the mode.
  const cliSource = readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8');
  // Shorthand only: `poolHeadroomFloorMode: undefined` would drop the resolved mode.
  check('the CLI passes the resolved mode to startProxy', /await startProxy\(\{[^}]*,\s*poolHeadroomFloorMode\s*,[^}]*\}\)/.test(cliSource));
}

header('the proxy under soft sends a below-floor request upstream');
{
  await writeFile(join(home, '.dario', 'accounts', 'only.json'), JSON.stringify({
    alias: 'only',
    accessToken: 'only-token',
    refreshToken: 'only-refresh',
    expiresAt: Date.now() + 6 * 3_600_000,
    scopes: ['user:inference'],
    deviceId: 'dev-only',
    accountUuid: 'uuid-only',
  }));
  const reset = Math.floor(Date.now() / 1000) + 300;
  let inferenceCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes('/v1/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    // Only the inference calls count; anything else the proxy sends on its own gets an empty answer.
    if (!String(url).includes('/v1/messages')) {
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    inferenceCalls++;
    return new Response(JSON.stringify({
      id: 'msg_soft', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
      content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200, headers: {
      'content-type': 'application/json',
      'anthropic-ratelimit-unified-status': 'allowed_warning',
      'anthropic-ratelimit-unified-5h-utilization': '0.89',
      'anthropic-ratelimit-unified-7d-utilization': '0.80',
      'anthropic-ratelimit-unified-representative-claim': 'seven_day',
      'anthropic-ratelimit-unified-reset': String(reset),
    } });
  };

  const { startProxy } = await import('../dist/proxy.js');
  const logged = [];
  const log = console.log;
  console.log = (...args) => { logged.push(args.join(' ')); log(...args); };
  const port = await freePort();
  try {
    await startProxy({
      host: '127.0.0.1', port, passthrough: true, poolHeadroomFloor: '5%', poolHeadroomFloor7d: '20%',
      poolHeadroomFloorMode: 'soft', fetchImpl, noLiveCapture: true,
    });
  } finally {
    console.log = log;
  }
  check('startup names the soft floors', logged.some((l) => l.includes('Pool headroom floors: 5h 5%, 7d 20%, soft.')),
    logged.filter((l) => l.includes('floor')).join(' | '));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${base}/health`); break; } catch { await sleep(50); }
  }
  const messages = () => fetch(`${base}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }),
  });
  const first = await messages();
  await first.text();
  check('the first request learns the below-floor reading', first.status === 200 && inferenceCalls === 1, `${first.status}, calls=${inferenceCalls}`);
  const second = await messages();
  await second.text();
  check('the next request still goes upstream', second.status === 200 && inferenceCalls === 2, `${second.status}, calls=${inferenceCalls}`);
}

console.log(`\npool-headroom-floor-mode: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
