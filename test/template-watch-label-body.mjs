// cc-drift-template-watch.yml builds its label-sync PR body after committing
// the label move, so whether the user-agent token moved must be read from the
// commit, not the (by then clean) working tree. The workflow reads it once,
// right after the commit and before the push: git show writes the diff to a
// temporary file, grep reads that file by name, and the answer goes into
// ua_moved. This test runs that snippet itself, under the step's
// set -eo pipefail, against real commits of a normal and a headerless label
// move (each bundle followed by a 4 MB context line), and in four failures:
// the diff file cannot be written, mktemp fails, grep fails (status 2), and
// git cannot read HEAD. In every failure the step must end with an error and
// give no answer, never "not moved".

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

// LF throughout, so a Windows checkout with core.autocrlf reads the same text.
const yml = readFileSync(new URL('../.github/workflows/cc-drift-template-watch.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// The snippet: from the diff file's mktemp through the fi that closes the
// ua_moved if/else, with the step's indentation removed.
const block = /^( *)label_diff_file=\$\(mktemp\)\n[\s\S]*?^\1fi\n/m.exec(yml);
const snippet = block ? block[0].replace(new RegExp(`^${block[1]}`, 'gm'), '') : null;
check('the workflow reads the label commit once into ua_moved', typeof snippet === 'string' && /ua_moved=true/.test(snippet) && /ua_moved=false/.test(snippet));
// The write is its own command (so set -e stops on it) and grep reads the
// file by name, never a here-string or a pipe that could fail before grep.
check('git show writes the diff file in a standalone command, and grep reads it by name',
  typeof snippet === 'string'
  && /^git show --format= HEAD -- src\/cc-template-data\.json > "\$label_diff_file"$/m.test(snippet)
  && /^if grep '\^\+ \*"user-agent"' "\$label_diff_file" >\/dev\/null; then$/m.test(snippet)
  && !/<<<|\|\s*grep/.test(snippet));

const commitAt = yml.indexOf('git commit -m "chore(template): label refresh');
const pushAt = yml.indexOf('git push origin "$branch"', commitAt);
const readAt = block ? block.index : -1;
check('it is read after the label commit and before the branch is pushed', commitAt >= 0 && commitAt < readAt && readAt < pushAt);
const bodyAt = yml.indexOf('pr_body_file=$(mktemp)', pushAt);
check('the PR body lists the user-agent move from ua_moved alone',
  bodyAt > pushAt && /if \[ "\$ua_moved" = true \]; then\n\s*echo "- the \\`claude-cli\/<version>\\` token/.test(yml.slice(bodyAt))
  && !/git show/.test(yml.slice(bodyAt, yml.indexOf('gh pr create', bodyAt))));

// The repository cases run the workflow's Linux shell, so they need a POSIX
// bash and git; elsewhere only the workflow text above is checked.
const posix = process.platform !== 'win32' && spawnSync('bash', ['-c', 'git --version']).status === 0;
if (!posix) console.log('  skip: the workflow snippet needs a POSIX bash and git');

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
// Runs the snippet as the step does and reports what the body would read.
const runSnippet = (cwd, runEnv = env) => spawnSync('bash', ['-eo', 'pipefail', '-c', `${snippet}\necho "ua_moved=$ua_moved"`], { cwd, encoding: 'utf8', env: runEnv });

for (const [name, headers, expect] of posix && snippet ? [
  ['a normal move', { 'user-agent': 'claude-cli/2.1.333 (external, sdk-cli)' }, 'true'],
  ['a headerless move', {}, 'false'],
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
    const r = runSnippet(dir);
    check(`${name}: the step goes on with ua_moved=${expect}`, r.status === 0 && r.stdout.trim() === `ua_moved=${expect}`, `status ${r.status} stdout ${r.stdout.trim()} stderr ${r.stderr.trim().slice(0, 200)}`);
    // The same readable commit, with a grep that fails (status 2) placed
    // first on PATH: an error is neither answer, so the step must end with
    // grep's status and never decide ua_moved.
    const bin = join(dir, 'failing-grep');
    mkdirSync(bin);
    writeFileSync(join(bin, 'grep'), '#!/bin/sh\necho "grep: simulated read error" >&2\nexit 2\n', { mode: 0o755 });
    const broken = runSnippet(dir, { ...env, PATH: `${bin}:${env.PATH}` });
    check(`${name}: a grep error ends the step with status 2 and no answer`, broken.status === 2 && !/ua_moved=/.test(broken.stdout), `status ${broken.status} stdout ${broken.stdout.trim()}`);
    // A diff file that cannot be written (as on a full temp filesystem):
    // mktemp hands back a path under a directory that does not exist, so the
    // redirection of git show fails before grep could run. The step must end
    // there, never read it as "not moved".
    const noWrite = join(dir, 'stub-unwritable');
    mkdirSync(noWrite);
    // A relative path: the snippet runs in the test repository, so no host
    // path (which may hold shell metacharacters) goes into the stub's source.
    writeFileSync(join(noWrite, 'mktemp'), '#!/bin/sh\necho no-such-dir/label.diff\n', { mode: 0o755 });
    const unwritable = runSnippet(dir, { ...env, PATH: `${noWrite}:${env.PATH}` });
    check(`${name}: an unwritable diff file ends the step with no answer`, unwritable.status !== 0 && !/ua_moved=/.test(unwritable.stdout) && /no-such-dir/.test(unwritable.stderr), `status ${unwritable.status} stdout ${unwritable.stdout.trim()} stderr ${unwritable.stderr.trim().slice(0, 200)}`);
    // mktemp itself failing ends the step too.
    const noTemp = join(dir, 'stub-mktemp-fails');
    mkdirSync(noTemp);
    writeFileSync(join(noTemp, 'mktemp'), '#!/bin/sh\necho "mktemp: simulated failure" >&2\nexit 1\n', { mode: 0o755 });
    const failedTemp = runSnippet(dir, { ...env, PATH: `${noTemp}:${env.PATH}` });
    check(`${name}: a failed mktemp ends the step with no answer`, failedTemp.status !== 0 && !/ua_moved=/.test(failedTemp.stdout), `status ${failedTemp.status} stdout ${failedTemp.stdout.trim()}`);
  } catch (err) {
    check(`${name}: setup`, false, err.message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (posix && snippet) {
  // A repository with no commit: git show HEAD fails, as it would on a
  // broken or missing commit. The step must stop before deciding anything.
  const dir = mkdtempSync(join(tmpdir(), 'dario-watch-body-'));
  try {
    git(dir, 'init', '-q');
    const r = runSnippet(dir);
    check('git cannot read the commit: the step ends with an error and no answer', r.status !== 0 && !/ua_moved=/.test(r.stdout), `status ${r.status} stdout ${r.stdout.trim()}`);
  } catch (err) {
    check('git failure: setup', false, err.message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
