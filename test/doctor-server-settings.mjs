#!/usr/bin/env node
// The `Server settings` doctor row: the settings Claude Code fetched on this
// machine against the ones dario's bundled template records. The row
// builder is pure; the reader is run against config files in a temp folder.

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkServerSettings, serverSettingsFamilies, serverSettingsBaseline } from '../dist/doctor-core.js';
import { VARIANT_FAMILIES, TEMPLATE_BASE_MODEL } from '../dist/live-fingerprint.js';
import { compareServerSettings, isSameSettings, readServerSettings, settingFingerprint, claudeConfigFile } from '../dist/server-settings.js';

let pass = 0, fail = 0;
const check = (label, cond, detail) => { if (cond) { console.log(`  OK ${label}`); pass++; } else { console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + detail : ''}`); fail++; } };
const header = (l) => console.log(`\n=== ${l} ===`);

const shape = (type, value) => ({ type, fingerprint: settingFingerprint(value) });
const A = shape('string', 'a');
const B = shape('boolean', true);
const B2 = shape('boolean', false);
const C = shape('object', { x: 1 });

header('compareServerSettings');
{
  const d = compareServerSettings({ a: A, b: B, gone: C }, { a: A, b: B2, fresh: A, known: A }, ['a', 'b', 'gone', 'known']);
  check('added, sorted, unseen marks names no bake recorded', JSON.stringify(d.added) === JSON.stringify([{ name: 'fresh', unseen: true }, { name: 'known', unseen: false }]), JSON.stringify(d.added));
  check('removed', JSON.stringify(d.removed) === '["gone"]', JSON.stringify(d.removed));
  check('changed on fingerprint', JSON.stringify(d.changed) === '["b"]', JSON.stringify(d.changed));
  check('a type change alone counts as changed', compareServerSettings({ a: { type: 'string', fingerprint: 'f' } }, { a: { type: 'number', fingerprint: 'f' } }).changed[0] === 'a');
  check('equal settings are the same', isSameSettings(compareServerSettings({ a: A, b: B }, { b: B, a: A })));
  const proto = compareServerSettings({ a: A }, JSON.parse('{"a":' + JSON.stringify(A) + ',"constructor":' + JSON.stringify(B) + '}'));
  check('a name like an Object.prototype member is added, not changed', proto.added.length === 1 && proto.added[0].name === 'constructor' && proto.changed.length === 0, JSON.stringify(proto));
  const protoGone = compareServerSettings(JSON.parse('{"toString":' + JSON.stringify(A) + '}'), {});
  check('and its removal is seen', JSON.stringify(protoGone.removed) === '["toString"]', JSON.stringify(protoGone));
  check('fingerprint ignores key order', settingFingerprint({ y: 1, x: [2, { b: 1, a: 2 }] }) === settingFingerprint({ x: [2, { a: 2, b: 1 }], y: 1 }));
}

header('checkServerSettings');
{
  const families = [{ key: 'base', model: 'm-base' }, { key: 'opus-5-5', model: 'm-opus' }, { key: 'fable-5-1', model: 'm-fable' }];
  const baked = { base: { a: A }, 'opus-5-5': { a: A, b: B }, 'fable-5-1': { a: A } };
  const names = { base: ['a'], 'opus-5-5': ['a', 'b', 'old'], 'fable-5-1': ['a'] };
  const reads = (map) => (model) => (model in map ? { at: Date.UTC(2026, 11, 19, 5), settings: map[model] } : null);

  const same = checkServerSettings({ families, baked, names, read: reads({ 'm-base': { a: A }, 'm-opus': { a: A, b: B } }) });
  check('all fetched families the same -> ok', same.status === 'ok' && same.label === 'Server settings', JSON.stringify(same));
  check('ok names the families compared', /settings dario's template records \(base, opus-5-5\)/.test(same.detail), same.detail);
  check('ok names the families not fetched here', /Not fetched here: fable-5-1\./.test(same.detail), same.detail);

  const diff = checkServerSettings({ families, baked, names, read: reads({ 'm-base': { a: A }, 'm-opus': { a: A, b: B2, old: A, atis: C } }) });
  check('a difference is info, not a warning', diff.status === 'info', diff.status);
  check('names the family and the date it was fetched', /opus-5-5 \(fetched 2026-12-19\): /.test(diff.detail), diff.detail);
  check('added names, a never-recorded one marked', /added atis \(never recorded by dario's watch\), old;/.test(diff.detail), diff.detail);
  check('changed names', /changed b/.test(diff.detail), diff.detail);
  check('says a setting may change the prompt, not that it did', /may differ from the one Claude Code sends here/.test(diff.detail), diff.detail);
  check('lists the families that are the same', /Same as recorded: base\./.test(diff.detail), diff.detail);
  check('never prints a value', !diff.detail.includes(A.fingerprint) && !diff.detail.includes('"x"'), diff.detail);

  const removed = checkServerSettings({ families, baked, names, read: reads({ 'm-opus': { a: A } }) });
  check('removed names', /opus-5-5 \(fetched 2026-12-19\): removed b/.test(removed.detail), removed.detail);

  const none = checkServerSettings({ families, baked, names, read: () => null });
  check('nothing fetched -> info, naming every family not fetched', none.status === 'info' && /has not fetched server settings on this machine for base, opus-5-5, fable-5-1$/.test(none.detail), none.detail);
  const onlyBase = checkServerSettings({ families: families.slice(1), baked: { base: { a: A } }, names, read: () => null });
  check('no compared family has bake settings -> says so, not "not fetched"', onlyBase.status === 'info' && /records no server settings/.test(onlyBase.detail), onlyBase.detail);
  const badDate = checkServerSettings({ families, baked, names, read: (m) => (m === 'm-opus' ? { at: 9e15, settings: { a: A } } : m === 'm-base' ? { at: 1, settings: { a: A } } : null) });
  check('a timestamp outside the date range drops the date, keeps the comparison', badDate.status === 'info' && /opus-5-5: removed b/.test(badDate.detail) && /Same as recorded: base\./.test(badDate.detail), badDate.detail);
  const noBake = checkServerSettings({ families, baked: undefined, names: undefined, read: reads({ 'm-base': { a: A } }) });
  check('a bundle without settings -> info', noBake.status === 'info' && /records no server settings/.test(noBake.detail), noBake.detail);
  const skipped = checkServerSettings({ families: [{ key: 'opus-5-5', model: 'm-opus' }], baked, names, read: reads({ 'm-base': { a: B2 }, 'm-opus': { a: A, b: B } }) });
  check('only the families passed in are compared', skipped.status === 'ok' && !/base/.test(skipped.detail), skipped.detail);
}

header('serverSettingsFamilies');
{
  const bundled = serverSettingsFamilies('bundled');
  check('bundled template: base first, on the base model', bundled[0].key === 'base' && bundled[0].model === TEMPLATE_BASE_MODEL, JSON.stringify(bundled[0]));
  check('then every variant family on its capture model', JSON.stringify(bundled.slice(1)) === JSON.stringify(VARIANT_FAMILIES.map((f) => ({ key: f.key, model: f.captureModel }))));
  const live = serverSettingsFamilies('live');
  check('live capture: base left out, variant families kept', !live.some((f) => f.key === 'base') && live.length === VARIANT_FAMILIES.length, JSON.stringify(live.map((f) => f.key)));
  check('no source given counts as bundled', serverSettingsFamilies(undefined)[0].key === 'base');
  const bundle = { _source: 'bundled', _serverSettings: { 'opus-5-5': { a: A } } };
  let loads = 0;
  const fromLive = serverSettingsBaseline({ _source: 'live' }, () => { loads++; return bundle; });
  check('live capture loaded: the baseline is the bundle', fromLive === bundle && loads === 1);
  const fromBundle = serverSettingsBaseline(bundle, () => { loads++; return null; });
  check('bundle loaded: it is the baseline, nothing reloaded', fromBundle === bundle && loads === 1);
}

header('readServerSettings');
{
  const dir = mkdtempSync(join(tmpdir(), 'dario-doctor-settings-'));
  try {
    const file = join(dir, '.claude.json');
    const slot = (model, entrypoint, org, at, data) => ({ model, entrypoint, org, at, data });
    writeFileSync(file, JSON.stringify({
      oauthAccount: { organizationUuid: 'org-me', emailAddress: 'someone@example.com' },
      clientDataCacheSlots: {
        s1: slot('m', 'sdk-cli', 'org-me', 100, { a: 'old' }),
        s2: slot('m', 'cli', 'org-me', 300, { a: 'cli' }),
        s3: slot('m', 'sdk-cli', 'org-other', 900, { a: 'other' }),
        s4: slot('m', 'sdk-cli', 'org-me', 200, { a: 'sdk', b: [1] }),
        s5: slot('n', 'cli', 'org-me', 50, ['not', 'an', 'object']),
      },
    }));
    const any = readServerSettings('m', file);
    check('newest entry of the logged-in account, any entrypoint', any && any.at === 300 && any.settings.a.fingerprint === settingFingerprint('cli'), JSON.stringify(any));
    const sdk = readServerSettings('m', file, { entrypoint: 'sdk-cli' });
    check('with an entrypoint, only its entries', sdk && sdk.at === 200 && sdk.settings.b.type === 'array', JSON.stringify(sdk));
    check('another account\'s entry never counts', readServerSettings('m', file).settings.a.fingerprint !== settingFingerprint('other'));
    check('an entry whose data is not an object is skipped', readServerSettings('n', file) === null);
    check('no entry for the model -> null', readServerSettings('zzz', file) === null);
    check('a missing file -> null', readServerSettings('m', join(dir, 'missing.json')) === null);
    writeFileSync(file, JSON.stringify({ clientDataCacheSlots: { s1: slot('m', 'cli', 'org-me', 1, { a: 1 }) } }));
    check('no logged-in account -> null', readServerSettings('m', file) === null);
    writeFileSync(file, '{ not json');
    check('unreadable JSON -> null', readServerSettings('m', file) === null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  check('CLAUDE_CONFIG_DIR picks the config folder', claudeConfigFile({ CLAUDE_CONFIG_DIR: join('x', 'y') }) === join('x', 'y', '.claude.json'));
}

console.log(`\ndoctor-server-settings: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
