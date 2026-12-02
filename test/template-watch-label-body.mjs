// cc-drift-template-watch.yml builds its label-sync PR body after committing
// the label move, so its user-agent bullet must read the commit, not the (by
// then clean) working tree. This runs the workflow's own condition against a
// real commit of a normal and of a headerless label move.

import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bumpTemplateLabels } from '../scripts/_drift-patch-helpers.mjs';

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ` :: ${detail}` : ''}`); fail++; }
}

const yml = readFileSync(new URL('../.github/workflows/cc-drift-template-watch.yml', import.meta.url), 'utf8');
const cond = /^\s*if (git show --format= HEAD -- src\/cc-template-data\.json \| grep -q '[^']+'); then\s*$/m.exec(yml)?.[1];
check('the workflow reads the user-agent move from the committed label change', typeof cond === 'string');

const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const bundle = (headers) => JSON.stringify({
  _version: '2.1.333', _supportedMaxTested: '2.1.333', _capturedVersion: '2.1.333', header_values: headers,
}, null, 2) + '\n';

for (const [name, headers, expect] of [
  ['a normal move', { 'user-agent': 'claude-cli/2.1.333 (external, sdk-cli)' }, true],
  ['a headerless move', {}, false],
]) {
  const dir = mkdtempSync(join(tmpdir(), 'dario-watch-body-'));
  try {
    mkdirSync(join(dir, 'src'));
    git(dir, 'init', '-q');
    writeFileSync(join(dir, 'src', 'cc-template-data.json'), bundle(headers));
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
    const moved = bumpTemplateLabels(readFileSync(join(dir, 'src', 'cc-template-data.json'), 'utf8'), '2.1.334');
    writeFileSync(join(dir, 'src', 'cc-template-data.json'), moved.text);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'label');
    const r = cond ? spawnSync('bash', ['-c', cond], { cwd: dir }) : { status: -1 };
    check(`${name}: the body lists the user-agent move ${expect ? 'once it is committed' : 'never'}`, (r.status === 0) === expect, `status ${r.status}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
