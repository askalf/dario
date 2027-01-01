// Pins what dario does with each OpenAI-compatible provider preset: the
// `<provider>:<model>` prefixes, the base URL `dario backend add <name>` saves,
// which endpoints carry a model catalog, the bare-name shorthand, and the usage
// text of `dario backend add`. The presets live in one table
// (src/backend-presets.ts); this file holds the results that table must keep
// producing, and checks the table itself.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseProviderPrefix, compatBackendKind, presetShorthand } from '../dist/proxy.js';
import { defaultBackendBaseUrl, catalogPresetFor } from '../dist/openai-backend.js';
import { BACKEND_PRESETS, CORE_PREFIXES, PROVIDER_PREFIXES } from '../dist/backend-presets.js';

let pass = 0;
function check(label, fn) {
  fn();
  console.log(`  OK ${label}`);
  pass++;
}

const OPENAI = 'https://api.openai.com/v1';
const backend = (baseUrl, provider = 'openai') => ({ provider, name: 'x', apiKey: 'k', baseUrl });

check('every recognised prefix routes where it did', () => {
  const routes = {
    openai: 'openai', openrouter: 'openai', groq: 'openai', minimax: 'openai', aimlapi: 'openai', compat: 'openai', local: 'openai',
    codex: 'codex', chatgpt: 'codex', claude: 'claude', anthropic: 'claude',
  };
  for (const [prefix, provider] of Object.entries(routes)) {
    assert.deepEqual(parseProviderPrefix(`${prefix}:some/model-1`), { provider, model: 'some/model-1' }, prefix);
    assert.deepEqual(parseProviderPrefix(`${prefix.toUpperCase()}:m`), { provider, model: 'm' }, `${prefix} upper case`);
  }
  assert.deepEqual(Object.keys(PROVIDER_PREFIXES).sort(), Object.keys(routes).sort(), 'no prefix added or lost');
});

check('unrecognised prefixes and bare names are not prefixes', () => {
  for (const m of ['minimax-cn:x', 'antigravity:gemini', 'grok:grok-4', 'llama3:8b',
    '__proto__:x', 'constructor:x', 'minimax', 'gpt-4o', 'openai:', ':x']) {
    assert.equal(parseProviderPrefix(m), null, m);
  }
});

check('dario backend add saves the same default base URL per name', () => {
  const urls = {
    openai: OPENAI, OpenAI: OPENAI, minimax: 'https://api.minimax.io/v1', MiniMax: 'https://api.minimax.io/v1',
    'minimax-cn': 'https://api.minimax.cn/v1', 'MINIMAX-CN': 'https://api.minimax.cn/v1',
    aimlapi: 'https://api.aimlapi.com/v1', AIMLAPI: 'https://api.aimlapi.com/v1',
    groq: OPENAI, openrouter: OPENAI, compat: OPENAI, local: OPENAI, codex: OPENAI, claude: OPENAI, 'my-gateway': OPENAI,
  };
  for (const [name, url] of Object.entries(urls)) assert.equal(defaultBackendBaseUrl(name), url, name);
});

check('only a direct catalog endpoint is a preset backend; any other is a gateway', () => {
  const kinds = [
    ['https://api.minimax.io/v1', 'minimax'], ['https://api.minimax.io/v1/', 'minimax'],
    ['https://api.minimax.cn/v1', 'minimax'], ['https://api.minimaxi.com/v1', 'minimax'],
    [OPENAI, 'gateway'], ['https://gateway.example.invalid/v1', 'gateway'], ['https://api.minimax.io/v2', 'gateway'],
  ];
  for (const [url, kind] of kinds) assert.equal(compatBackendKind(backend(url)), kind, url);
  assert.equal(compatBackendKind(null), null);
  assert.equal(compatBackendKind(backend('https://api.minimax.io/v1', 'anthropic')), 'gateway', 'a non-openai provider never takes a catalog');
  assert.equal(catalogPresetFor(backend('https://api.minimax.io/v1', 'anthropic')), null);
  assert.equal(catalogPresetFor(null), null);
  const minimax = catalogPresetFor(backend('https://api.minimax.cn/v1'));
  assert.deepEqual([...minimax.catalog.models], ['MiniMax-M3.1-Flash', 'MiniMax-M4', 'MiniMax-M3']);
  assert.equal(minimax.catalog.owner, 'minimax');
  assert.equal(minimax.catalog.bareModel.test('MiniMax-M2.7'), true);
  assert.equal(minimax.catalog.bareModel.test('minimax-m3'), true);
  assert.equal(minimax.catalog.bareModel.test('MiniMax'), false);
});

check('the bare shorthand resolves as it did', () => {
  assert.equal(presetShorthand('minimax', 'minimax'), 'minimax:MiniMax-M3.1-Flash');
  assert.equal(presetShorthand('MiniMax', 'minimax'), 'minimax:MiniMax-M3.1-Flash');
  assert.equal(presetShorthand('minimax', 'gateway'), 'minimax:minimax');
  assert.equal(presetShorthand('minimax', null), 'minimax');
  assert.equal(presetShorthand('MiniMax-M3', 'minimax'), 'MiniMax-M3');
  assert.equal(presetShorthand('groq', 'gateway'), 'groq', 'a preset without a catalog has no shorthand');
  assert.equal(presetShorthand('openai', 'gateway'), 'openai');
});

check('dario backend add without a name prints the same usage', () => {
  const home = mkdtempSync(join(tmpdir(), 'dario-presets-'));
  let stderr = '';
  try {
    execFileSync(process.execPath, ['dist/cli.js', 'backend', 'add'], {
      env: { ...process.env, HOME: home, USERPROFILE: home, DARIO_NO_BUN: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.fail('expected exit 1');
  } catch (err) {
    assert.equal(err.status, 1);
    stderr = String(err.stderr);
  }
  assert.equal(stderr, [
    '',
    '  Usage: dario backend add <name> --key=<api-key> [--base-url=<url>]',
    '',
    '  Examples:',
    '    dario backend add openai --key=sk-proj-...',
    '    dario backend add groq   --key=gsk_... --base-url=https://api.groq.com/openai/v1',
    '    dario backend add openrouter --key=sk-or-... --base-url=https://openrouter.ai/api/v1',
    '    dario backend add minimax --key=<api-key>  (global; minimax-cn for China)',
    '    dario backend add aimlapi --key=<api-key>  (AI/ML API, https://api.aimlapi.com/v1)',
    '',
    '',
  ].join('\n'));
});

check('dario backend add warns when it saves OpenAI\'s URL for a name that has none of its own', () => {
  const home = mkdtempSync(join(tmpdir(), 'dario-presets-'));
  const add = (...args) => {
    const r = spawnSync(process.execPath, ['dist/cli.js', 'backend', 'add', ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home, DARIO_NO_BUN: '1' }, encoding: 'utf8',
    });
    const saved = JSON.parse(readFileSync(join(home, '.dario', 'backends', `${args[0]}.json`), 'utf8'));
    return { status: r.status, stderr: r.stderr, stdout: r.stdout, url: saved.baseUrl };
  };
  const warning = (name, example) => [
    `[dario] Warning: "${name}" has no base URL of its own, so OpenAI's was saved (${OPENAI}) and requests send this key there.`,
    '[dario] If the key is for another provider, run the command again with --base-url=<url>.',
    ...(example ? [`[dario]   ${example}`] : []),
    '[dario] Deprecated: the next major release requires --base-url for a name that has no base URL of its own.',
    '', '',
  ].join('\n');

  // A name the table does not list: saved as before, exit 0, and the warning names the host.
  const unlisted = add('my-gateway', '--key=fixture-key');
  assert.deepEqual([unlisted.status, unlisted.url, unlisted.stderr], [0, OPENAI, warning('my-gateway')]);
  // A preset with no base URL: the warning carries its own usage line, which has the URL.
  const groq = add('groq', '--key=fixture-key');
  assert.deepEqual([groq.status, groq.url, groq.stderr],
    [0, OPENAI, warning('groq', 'dario backend add groq   --key=gsk_... --base-url=https://api.groq.com/openai/v1')]);
  // A name with a URL of its own, and any name with --base-url, say nothing on stderr.
  for (const [args, url] of [
    [['openai', '--key=fixture-key'], OPENAI],
    [['aimlapi', '--key=fixture-key'], 'https://api.aimlapi.com/v1'],
    [['minimax-cn', '--key=fixture-key'], 'https://api.minimax.cn/v1'],
    [['my-gateway', '--key=fixture-key', '--base-url=https://gateway.example.invalid/v1'], 'https://gateway.example.invalid/v1'],
    [['work', '--key=fixture-key', `--base-url=${OPENAI}`], OPENAI],
  ]) {
    const r = add(...args);
    assert.deepEqual([r.status, r.url, r.stderr], [0, url, ''], args.join(' '));
  }
  // The key is on neither stream.
  assert.equal(`${unlisted.stdout}${unlisted.stderr}`.includes('fixture-key'), false);
});

// The table itself. Anything added to it has to pass these.
check('names, prefix aliases and region names are unique, lower case and valid backend names', () => {
  const seen = new Map();
  const claim = (name, owner) => {
    assert.match(name, /^[a-z0-9][a-z0-9._-]*$/, `${owner}: ${name}`);
    assert.ok(!seen.has(name), `${name} is claimed by both ${seen.get(name)} and ${owner}`);
    seen.set(name, owner);
  };
  for (const p of Object.keys(CORE_PREFIXES)) claim(p, 'core');
  for (const preset of BACKEND_PRESETS) {
    claim(preset.name, preset.name);
    for (const a of preset.prefixAliases ?? []) claim(a, preset.name);
    for (const r of preset.regions ?? []) claim(r.name, preset.name);
  }
  assert.ok(!seen.has('gateway'), 'gateway is the kind of a non-catalog backend, not a preset name');
});

check('URLs are https with no trailing slash, and no endpoint belongs to two presets', () => {
  const owners = new Map();
  for (const preset of BACKEND_PRESETS) {
    const urls = [preset.baseUrl, preset.endpoint, ...(preset.regions ?? []).map((r) => r.baseUrl), ...(preset.catalog?.alsoDirect ?? [])].filter(Boolean);
    for (const url of urls) {
      assert.match(url, /^https:\/\/[^/\s]+(\/[^\s]*)?$/, `${preset.name}: ${url}`);
      assert.ok(!url.endsWith('/'), `${preset.name}: ${url} ends with /`);
      if (preset.catalog) {
        assert.ok(!owners.has(url), `${url} is direct for both ${owners.get(url)} and ${preset.name}`);
        owners.set(url, preset.name);
      }
    }
    assert.ok(!(preset.baseUrl && preset.endpoint), `${preset.name}: endpoint is for a preset without a base URL`);
    if (preset.endpoint) assert.ok(preset.example?.includes(`--base-url=${preset.endpoint}`), `${preset.name}: its example saves its own endpoint`);
    if (preset.regions?.length) assert.ok(preset.baseUrl, `${preset.name}: regions need a default base URL`);
  }
});

check('a catalog is non-empty, unique, and every listed model routes bare', () => {
  for (const preset of BACKEND_PRESETS) {
    const c = preset.catalog;
    if (!c) continue;
    assert.ok(preset.baseUrl, `${preset.name}: a catalog needs a default base URL to be reached`);
    assert.ok(c.models.length > 0, `${preset.name}: empty catalog`);
    assert.equal(new Set(c.models).size, c.models.length, `${preset.name}: duplicate model`);
    assert.ok(c.owner.length > 0, `${preset.name}: owner`);
    // Every listed model must route bare, so a catalog needs a bareModel. One RegExp serves every
    // request, so a g or y flag would carry lastIndex from one request into the next.
    assert.ok(c.bareModel instanceof RegExp, `${preset.name}: a catalog needs bareModel, or its models have no bare route`);
    assert.ok(!c.bareModel.global && !c.bareModel.sticky, `${preset.name}: bareModel must not be global or sticky`);
    for (const m of c.models) {
      assert.equal(typeof m, 'string');
      assert.ok(c.bareModel.test(m), `${preset.name}: ${m} does not match bareModel`);
      assert.ok(c.bareModel.test(m), `${preset.name}: ${m} no longer matches bareModel on a second test`);
    }
    assert.equal(compatBackendKind(backend(preset.baseUrl)), preset.name, `${preset.name}: its own base URL takes the catalog`);
    for (const r of preset.regions ?? []) assert.equal(compatBackendKind(backend(r.baseUrl)), preset.name, `${r.name}: takes the catalog`);
  }
});

check('every preset routes to the compatible backend and has a usage line or none', () => {
  for (const preset of BACKEND_PRESETS) {
    assert.equal(PROVIDER_PREFIXES[preset.name], 'openai', preset.name);
    if (preset.example !== undefined) assert.match(preset.example, new RegExp(`^dario backend add ${preset.name} `), preset.name);
  }
});

console.log(`\n${pass} pass, 0 fail`);
