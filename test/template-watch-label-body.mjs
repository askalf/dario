// cc-drift-template-watch.yml builds its label-sync PR body after committing
// the label move, so its user-agent bullet must read the commit, not the (by
// then clean) working tree. This runs the workflow's own condition, under the
// workflow's pipefail, against real commits of a normal and of a headerless
// label move, each bundle followed by a context line large enough that a
// reader stopping at the first match would make git die on SIGPIPE.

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
const cond = /^\s*if (git show --format= HEAD -- src\/cc-template-data\.json \| grep '[^']+' >\/dev\/null); then\s*$/m.exec(yml)?.[1];
check('the workflow reads the user-agent move from the committed label change, reading the whole diff', typeof cond === 'string');

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r;
};
// A 4 MB prompt right after the moved header: well past a pipe's buffer.
const big = 'x'.repeat(4 * 1024 * 1024);
const bundle = (headers) => JSON.stringify({
  _version: '2.1.333', _supportedMaxTested: '2.1.333', _capturedVersion: '2.1.333', header_values: headers, system_prompt: big,
}, null, 2) + '\n';

// The repository cases run the workflow's Linux shell condition, so they need
// a POSIX bash and git; elsewhere only the workflow text above is checked.
const posix = process.platform !== 'win32' && spawnSync('bash', ['-c', 'git --version']).status === 0;
if (!posix) console.log('  skip: the workflow condition needs a POSIX bash and git');

for (const [name, headers, expect] of posix ? [
  ['a normal move', { 'user-agent': 'claude-cli/2.1.333 (external, sdk-cli)' }, true],
  ['a headerless move', {}, false],
] : []) {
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
    check(`${name}: the label commit exists`, git(dir, 'rev-list', '--count', 'HEAD').stdout.trim() === '2');
    const r = cond ? spawnSync('bash', ['-eo', 'pipefail', '-c', cond], { cwd: dir }) : { status: -1 };
    check(`${name}: the body lists the user-agent move ${expect ? 'once it is committed' : 'never'}`, r.status === (expect ? 0 : 1), `status ${r.status}`);
    // The pipeline's status alone cannot tell a clean no-match from git
    // failing (grep then reads nothing and also exits 1), so the same
    // condition is run once more to read each command's own status: git must
    // succeed, and grep must answer 0 (matched) or 1 (read it all, no match).
    const parts = cond ? spawnSync('bash', ['-o', 'pipefail', '-c', `${cond} ; echo "\${PIPESTATUS[0]} \${PIPESTATUS[1]}"`], { cwd: dir, encoding: 'utf8' }) : { stdout: '' };
    check(`${name}: git produced the diff and grep answered ${expect ? 'match' : 'no match'}`, parts.stdout.trim() === `0 ${expect ? 0 : 1}`, `statuses ${parts.stdout.trim()}`);
  } catch (err) {
    check(`${name}: setup`, false, err.message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
