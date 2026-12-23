#!/usr/bin/env node
// The per-model settings Claude Code fetches from Anthropic's servers are recorded with each capture: by name, value type
// and fingerprint, never the value. A name no bake has read is reported, and a drift summary says which settings changed.
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import {
  claudeConfigFile, settingFingerprint, readServerSettings, unseenByFamily, mergeServerSettings,
  diffServerSettings, noticeLines, linesToPost, unrecordedLines, settingsSummaryLines,
} from '../scripts/_server-settings.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => { if (cond) { console.log(`  OK ${name}`); pass++; } else { console.log(`  FAIL ${name}${detail === undefined ? '' : `: ${detail}`}`); fail++; } };
const header = (n) => console.log(`\n=== ${n} ===`);
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);

const dir = mkdtempSync(join(tmpdir(), 'dario-server-settings-'));
const ORG = 'org-a';
const config = (slots, account = { organizationUuid: ORG }) => {
  const f = join(dir, `c${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(f, JSON.stringify({ ...(account ? { oauthAccount: account } : {}), clientDataCacheSlots: slots }));
  return f;
};
const SECRET = 'a-value-that-must-not-appear';
const RECORDED_SCRIPT = fileURLToPath(new URL('../scripts/server-settings-recorded.mjs', import.meta.url));
const NOTICE_SCRIPT = fileURLToPath(new URL('../scripts/server-settings-notice.mjs', import.meta.url));

try {
  header('where Claude Code keeps its config');
  check('in the home folder', claudeConfigFile({}) === join(homedir(), '.claude.json'));
  check('in CLAUDE_CONFIG_DIR when that is set', claudeConfigFile({ CLAUDE_CONFIG_DIR: dir }) === join(dir, '.claude.json'));

  header('fingerprints');
  check('12 hex characters', /^[0-9a-f]{12}$/.test(settingFingerprint({ a: 1 })));
  check('the order of object keys does not change it', settingFingerprint({ a: 1, b: { c: 2, d: [3, { e: 4, f: 5 }] } }) === settingFingerprint({ b: { d: [3, { f: 5, e: 4 }], c: 2 }, a: 1 }));
  check('a different value does', settingFingerprint({ a: 1 }) !== settingFingerprint({ a: 2 }));
  check('array order does', settingFingerprint([1, 2]) !== settingFingerprint([2, 1]));
  check('false and the string "false" differ', settingFingerprint(false) !== settingFingerprint('false'));

  header('reading the settings a capture ran with');
  const file = config({
    old: { model: 'claude-x', entrypoint: 'sdk-cli', org: ORG, at: 1000, data: { gone: true } },
    newer: { model: 'claude-x', entrypoint: 'sdk-cli', org: ORG, at: 3000, data: { zeta: SECRET, alpha: false, list: ['p'], obj: { k: 1 }, nil: null, num: 2 } },
    interactive: { model: 'claude-x', entrypoint: 'cli', org: ORG, at: 9000, data: { interactive_only: true } },
    other: { model: 'claude-y', entrypoint: 'sdk-cli', org: ORG, at: 9000, data: { other_model: true } },
  });
  const read = readServerSettings('claude-x', file);
  check('the newest print-mode entry for the model', read?.at === 3000);
  check('interactive entries and other models are not read', read && !('interactive_only' in read.settings) && !('other_model' in read.settings) && !('gone' in read.settings));
  check('names sorted', same(Object.keys(read.settings), ['alpha', 'list', 'nil', 'num', 'obj', 'zeta']));
  check('each with its JSON type', same(Object.values(read.settings).map((v) => v.type), ['boolean', 'array', 'null', 'number', 'object', 'string']));
  check('and the fingerprint of its value', read.settings.zeta.fingerprint === settingFingerprint(SECRET) && read.settings.obj.fingerprint === settingFingerprint({ k: 1 }));
  check('no value is kept', !JSON.stringify(read).includes(SECRET) && !JSON.stringify(read).includes('"p"'));
  check('a model with no entry → null', readServerSettings('claude-z', file) === null);
  check('a config that does not exist → null', readServerSettings('claude-x', join(dir, 'missing.json')) === null);
  const broken = join(dir, 'broken.json');
  writeFileSync(broken, '{ not json');
  check('a config that does not parse → null', readServerSettings('claude-x', broken) === null);
  check('a config with no entries → null', readServerSettings('claude-x', config(undefined)) === null);
  check('an entry whose settings are not an object is passed over', readServerSettings('claude-x', config({ a: { model: 'claude-x', entrypoint: 'sdk-cli', org: ORG, at: 5, data: ['x'] } })) === null);

  header('only the logged-in account');
  const twoAccounts = {
    mine: { model: 'claude-x', entrypoint: 'sdk-cli', org: ORG, at: 1000, data: { mine: true } },
    theirs: { model: 'claude-x', entrypoint: 'sdk-cli', org: 'org-b', at: 5000, data: { theirs: true } },
  };
  const mine = readServerSettings('claude-x', config(twoAccounts));
  check('a newer entry of another account is passed over', mine?.at === 1000 && same(Object.keys(mine.settings), ['mine']), JSON.stringify(mine));
  check('logged in to the other account, its entry is read', same(Object.keys(readServerSettings('claude-x', config(twoAccounts, { organizationUuid: 'org-b' })).settings), ['theirs']));
  check('a config that names no logged-in account → null', readServerSettings('claude-x', config(twoAccounts, null)) === null);
  check('an account with no organization → null', readServerSettings('claude-x', config(twoAccounts, { organizationUuid: '' })) === null);
  check('an entry with no org is not the account\'s', readServerSettings('claude-x', config({ a: { model: 'claude-x', entrypoint: 'sdk-cli', at: 5, data: { x: 1 } } })) === null);

  header('names no bake has read');
  const s = (type, fingerprint = '000000000000') => ({ type, fingerprint });
  const captured = { 'opus-5-5': { known: s('boolean'), fresh_one: s('string') }, base: { known: s('boolean') }, 'haiku-5-5': { first: s('object') } };
  const known = { 'opus-5-5': ['known'], base: ['known'] };
  const unseen = unseenByFamily(captured, known);
  check('a name the family has not had is reported with its type', same(unseen['opus-5-5'], [{ name: 'fresh_one', type: 'string' }]));
  check('a family with every name known is left out', !('base' in unseen));
  check('a family the bundle has no names for reports every name', same(unseen['haiku-5-5'], [{ name: 'first', type: 'object' }]));
  check('a name another family has had still counts as new for this one', same(unseenByFamily({ base: { fresh_one: s('string') } }, { 'opus-5-5': ['fresh_one'] }), { base: [{ name: 'fresh_one', type: 'string' }] }));
  check('nothing read → nothing reported', same(unseenByFamily({}, known), {}));
  const lines = noticeLines(unseen);
  check('one notice line per name, families sorted', same(lines, ['- `haiku-5-5` has `first` (object)', '- `opus-5-5` has `fresh_one` (string)']));
  check('each line\'s text before " (" names the family and the setting', lines.every((l) => /^- `[^`]+` has `[^`]+`$/.test(l.split(' (')[0])));

  header('posting each name once');
  const BOT = 'github-actions[bot]';
  const notice = ['- `opus-5-5` has `fresh_one` (string)', '- `base` has `per_turn_effort` (boolean)'];
  const ownPost = { author: BOT, body: 'Intro line:\n\n- `opus-5-5` has `fresh_one` (string)\n\nfooter' };
  check('a line the bot has posted is not posted again', same(linesToPost(notice, [ownPost], BOT), [notice[1]]));
  check('the same name with another type is still the same key', same(linesToPost(['- `opus-5-5` has `fresh_one` (number)'], [ownPost], BOT), []));
  const outsider = { author: 'someone-else', body: '- `base` has `per_turn_effort` (boolean)\n- `opus-5-5` has `fresh_one` (string)' };
  check('a matching line from anyone else does not stop a post', same(linesToPost(notice, [outsider], BOT), notice));
  check('nor one from a login that only looks like the bot', same(linesToPost(notice, [{ ...outsider, author: 'github-actions' }], BOT), notice));
  check('a key inside a longer line is not the key', same(linesToPost(['- `base` has `a` (boolean)'], [{ author: BOT, body: '- `base` has `a`, and more (boolean)' }], BOT), ['- `base` has `a` (boolean)']));
  check('no posts → every line', same(linesToPost(notice, [], BOT), notice));
  const noticeFile = join(dir, 'notice.md');
  const postsFile = join(dir, 'posts.jsonl');
  writeFileSync(noticeFile, notice.join('\n') + '\n');
  writeFileSync(postsFile, [ownPost, outsider].map((p) => JSON.stringify(p)).join('\n') + '\n');
  const run = spawnSync(process.execPath, [NOTICE_SCRIPT, noticeFile, postsFile, BOT], { encoding: 'utf8' });
  check('the script prints the lines still to post, one per line', run.status === 0 && run.stdout === notice[1] + '\n', JSON.stringify([run.status, run.stdout, run.stderr]));
  writeFileSync(postsFile, '');
  const fresh = spawnSync(process.execPath, [NOTICE_SCRIPT, noticeFile, postsFile, BOT], { encoding: 'utf8' });
  check('with no issue yet, every line', fresh.status === 0 && fresh.stdout === notice.join('\n') + '\n', JSON.stringify([fresh.status, fresh.stdout]));

  header('when the issue closes');
  const comment = { author: BOT, body: 'More:\n\n- `base` has `per_turn_effort` (boolean)' };
  const both = [ownPost, comment];
  check('every name recorded for its family: nothing left', same(unrecordedLines(both, BOT, { base: ['per_turn_effort'], 'opus-5-5': ['a', 'fresh_one'] }), []));
  check('a name from a comment that is not recorded is left', same(unrecordedLines(both, BOT, { 'opus-5-5': ['fresh_one'] }), ['- `base` has `per_turn_effort` (boolean)']));
  check('recorded for another family is not recorded', same(unrecordedLines([ownPost], BOT, { base: ['fresh_one'] }), ['- `opus-5-5` has `fresh_one` (string)']));
  check('no names recorded at all: every line left', unrecordedLines(both, BOT, undefined).length === 2);
  check('a line from anyone else does not hold the issue open', same(unrecordedLines([ownPost, outsider], BOT, { 'opus-5-5': ['fresh_one'] }), []));
  check('no setting line by the bot: null, not "all recorded"', unrecordedLines([{ author: BOT, body: 'text' }, outsider], BOT, {}) === null && unrecordedLines([], BOT, {}) === null);
  const bundleFile = join(dir, 'bundle.json');
  const recorded = (posts, names) => {
    writeFileSync(postsFile, posts.map((p) => JSON.stringify(p)).join('\n') + '\n');
    writeFileSync(bundleFile, JSON.stringify({ _serverSettingNames: names }));
    return spawnSync(process.execPath, [RECORDED_SCRIPT, postsFile, BOT, bundleFile], { encoding: 'utf8' });
  };
  const allIn = recorded(both, { base: ['per_turn_effort'], 'opus-5-5': ['fresh_one'] });
  check('the script prints nothing when all are recorded', allIn.status === 0 && allIn.stdout === '', JSON.stringify([allIn.status, allIn.stdout, allIn.stderr]));
  const oneLeft = recorded(both, { base: ['per_turn_effort'] });
  check('and the lines left when not', oneLeft.status === 0 && oneLeft.stdout === '- `opus-5-5` has `fresh_one` (string)\n', JSON.stringify([oneLeft.status, oneLeft.stdout]));
  check('it fails on an issue that names no setting', recorded([{ author: BOT, body: 'text' }], {}).status === 1);

  header('what a bake writes');
  const prevSettings = { base: { a: s('boolean', '111111111111') }, 'fable-5-2': { old: s('string') } };
  const prevNames = { base: ['a', 'retired'], 'fable-5-2': ['old'] };
  const merged = mergeServerSettings(prevSettings, prevNames, { base: { a: s('boolean', '222222222222'), b: s('string') }, 'haiku-5-5': { h: s('object') } });
  check('a family read this time gets the settings read', same(merged.settings.base, { a: s('boolean', '222222222222'), b: s('string') }));
  check('a family not read keeps the settings of the bake before', same(merged.settings['fable-5-2'], { old: s('string') }));
  check('names only grow: a name gone from the server stays known', same(merged.names.base, ['a', 'b', 'retired']));
  check('a new family gets its names', same(merged.names['haiku-5-5'], ['h']));
  check('families sorted', same(Object.keys(merged.settings), ['base', 'fable-5-2', 'haiku-5-5']) && same(Object.keys(merged.names), ['base', 'fable-5-2', 'haiku-5-5']));
  const empty = mergeServerSettings(undefined, undefined, {});
  check('nothing before and nothing read → nothing written', empty.settings === undefined && empty.names === undefined);
  const none = mergeServerSettings(undefined, undefined, { 'opus-5': {} });
  check('a family read with no settings is in both, with no names', same(none.settings, { 'opus-5': {} }) && same(none.names, { 'opus-5': [] }));
  const after = mergeServerSettings(undefined, undefined, captured);
  check('names written by a bake are known to the next check', same(unseenByFamily(captured, after.names), {}));

  header('what changed since the last bake');
  const d = diffServerSettings({ keep: s('boolean', 'aaaaaaaaaaaa'), flip: s('boolean', 'aaaaaaaaaaaa'), retype: s('string'), gone: s('string') },
    { keep: s('boolean', 'aaaaaaaaaaaa'), flip: s('boolean', 'bbbbbbbbbbbb'), retype: s('number'), added: s('array') });
  check('names added', same(d.added, ['added']));
  check('names gone', same(d.removed, ['gone']));
  check('a value or its type changed', same(d.changed, ['flip', 'retype']));
  check('the same settings → nothing', same(diffServerSettings({ a: s('boolean') }, { a: s('boolean') }), { added: [], removed: [], changed: [] }));
  const summary = settingsSummaryLines(['fable-5-2', 'opus-5-5', 'sonnet-5-5', 'haiku-5-5'],
    { 'fable-5-2': { finishing_work_guidance: s('boolean', '111111111111'), memory_guidance: s('boolean') }, 'opus-5-5': { a: s('boolean') }, 'sonnet-5-5': { a: s('boolean') } },
    { 'fable-5-2': { finishing_work_guidance: s('boolean', '222222222222'), remove_prompt_strings: s('array') }, 'opus-5-5': { a: s('boolean') }, 'haiku-5-5': { h: s('object') } });
  check('a heading line after a blank one', summary[0] === '' && /^\*\*Server settings since the last bake\*\*/.test(summary[1]));
  check('a drifted family names what was added, gone and changed',
    summary.includes('- `fable-5-2`: added `remove_prompt_strings`; gone `memory_guidance`; value changed `finishing_work_guidance`.'), summary.join(' | '));
  check('a family whose settings did not change says so', summary.includes('- `opus-5-5`: the same as at the last bake.'));
  check('a family with none read this time says so', summary.includes('- `sonnet-5-5`: no settings were read with this capture.'));
  check('a family the last bake recorded nothing for lists what it has now', summary.includes('- `haiku-5-5`: the last bake recorded no settings. Now: `h`.'));
  check('one line per family named', summary.length === 2 + 4);

  header('the bundle');
  const b = JSON.parse(readFileSync(new URL('../src/cc-template-data.json', import.meta.url), 'utf8'));
  const families = Object.keys(b._serverSettings ?? {});
  check('records settings for the base and families', families.includes('base') && families.length > 1, families.join());
  check('names and settings cover the same families', same(Object.keys(b._serverSettingNames ?? {}), families));
  for (const k of families) {
    const entries = Object.entries(b._serverSettings[k]);
    check(`${k}: every setting it records is in its names`, entries.every(([n]) => b._serverSettingNames[k].includes(n)));
    check(`${k}: only a type and a 12-hex fingerprint per setting`, entries.every(([, v]) => same(Object.keys(v), ['type', 'fingerprint']) && /^[0-9a-f]{12}$/.test(v.fingerprint)
      && ['boolean', 'string', 'number', 'object', 'array', 'null'].includes(v.type)));
  }

  header('the bake and the watch');
  const bake = readFileSync(new URL('../scripts/capture-and-bake.mjs', import.meta.url), 'utf8');
  check('each capture records the settings of the model it ran', /const read = result \? readServerSettings\(model\) : null;/.test(bake));
  check('the base capture is recorded as base', /captureForModel\(BASE_MODEL, 'base', 'base'\)/.test(bake));
  check('each family capture under its key', /captureForModel\(model, `\$\{key\}-variant`, key\)/.test(bake));
  check('a notice from an earlier run is removed before any capture', bake.indexOf('rmSync(NOTICE_FILE') !== -1 && bake.indexOf('rmSync(NOTICE_FILE') < bake.indexOf("captureForModel(BASE_MODEL, 'base', 'base')"));
  check('the check writes the notice from the bundle\'s names', /unseenByFamily\(capturedSettings, prev\._serverSettingNames\)/.test(bake));
  const watch = readFileSync(new URL('../.github/workflows/cc-drift-template-watch.yml', import.meta.url), 'utf8');
  const report = watch.indexOf('- name: Report server settings dario has not seen');
  check('the watch reports the notice', report !== -1 && watch.includes("if: hashFiles('server-settings-notice.md') != ''"));
  check('right after the drift check, before the next capture removes the file',
    report > watch.indexOf('- name: Run drift check') && report < watch.indexOf('- name: Check the open rebake PR against live'));
  check('a failed post does not stop the rebake', /Report server settings dario has not seen[\s\S]*?continue-on-error: true[\s\S]*?- name: Check the open rebake PR against live/.test(watch));
  const close = watch.indexOf('- name: Close the server settings issue once the bundle records them');
  const step = watch.slice(report, close);
  check('the issue is one the bot opened', step.includes('bot="github-actions[bot]"') && step.includes('creator=${bot}') && step.includes('.user.login == \\"${bot}\\"'));
  check('the posts carry their author, and only the bot\'s count', (step.match(/\{author: \.user\.login, body: \.body\}/g) ?? []).length === 2
    && step.includes('node scripts/server-settings-notice.mjs server-settings-notice.md "$posts" "$bot"'));
  const closeStep = watch.slice(close, watch.indexOf('- name: Check the open rebake PR against live'));
  check('the close step comes after the report, before the PR check swaps the bundle',
    close > report && close < watch.indexOf('- name: Check the open rebake PR against live'));
  check('it runs only on master, whose bundle it reads', (closeStep.match(/^ {8}if:.*$/gm) ?? []).join() === "        if: github.ref == 'refs/heads/master'");
  check('runs do not overlap, and a running one is not cancelled, so no post lands between a read and a close',
    /\n    concurrency:\n      group: cc-drift-template-watch\n      cancel-in-progress: false\n    steps:\n/.test(watch));
  check('it closes only when the script leaves nothing, and a failure stops only this step',
    closeStep.includes('continue-on-error: true') && closeStep.includes('set -o pipefail')
    && /left=\$\(node scripts\/server-settings-recorded\.mjs "\$posts" "\$bot" src\/cc-template-data\.json\)\n {10}if \[ -n "\$left" \]; then[\s\S]*?exit 0\n {10}fi\n {10}gh issue close "\$num"/.test(closeStep));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
