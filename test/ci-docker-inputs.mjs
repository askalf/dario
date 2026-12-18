#!/usr/bin/env node
// ci.yml's docker-cap-drop-smoke runs the image smoke on GitHub's runners only when a PR changes
// what the entrypoint's privilege flow depends on, and the required check passes only when that
// smoke passed or was not owed. This runs the workflow's own two scripts: the input selector on
// scratch test merges, and the final gate against every outcome of the jobs it reads. fuzz.yml's
// Scope step picks its paths the same way, so it runs on the same merges.

import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = (...a) => process.stdout.write(a.join(' ') + '\n');
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { out(`  OK ${name}`); pass++; }
  else { out(`  FAIL ${name}${detail !== undefined ? ' :: ' + String(detail).slice(0, 400) : ''}`); fail++; }
};

const read = (f) => readFileSync(fileURLToPath(new URL(`../.github/workflows/${f}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const ci = read('ci.yml');
const fuzz = read('fuzz.yml');
// The step or job whose line contains `marker`: its lines before `run: |`, and that block dedented.
function step(text, marker) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes(marker));
  const runAt = lines.findIndex((l, i) => i > at && l.trim() === 'run: |');
  const indent = /^ */.exec(lines[runAt + 1])[0].length;
  const body = [];
  for (const l of lines.slice(runAt + 1)) { if (l.trim() && /^ */.exec(l)[0].length < indent) break; body.push(l.slice(indent)); }
  return { head: lines.slice(at, runAt).join('\n'), run: body.join('\n') };
}
const selectorStep = step(ci, "name: does the image's start-up depend on a changed file");
const scopeStep = step(fuzz, 'name: Scope');
const selector = selectorStep.run;
const gate = step(ci, 'name: the image smoke passed, or no change owed one').run;
check('both scripts are found in ci.yml', selector.includes('git diff') && gate.includes('test "$INPUTS" = success'));
check("fuzz.yml's Scope script is found", scopeStep.run.includes('git diff') && scopeStep.run.includes('run=true'));
// The scripts below are handed the merge commit by this file, so the binding is checked here:
// a step that lost it, or named the PR's head, would fail every pull request. The binding is a
// line of its own: the same text commented out binds nothing (review on #2082).
const bound = (head) => /^\s+MERGE_SHA: \$\{\{ github\.sha \}\}\s*$/m.test(head);
for (const [name, s] of [['docker-inputs', selectorStep], ['fuzz scope', scopeStep]]) {
  check(`${name}: the step is handed the test merge, and never the event's base commit`,
    bound(s.head) && !s.head.includes('pull_request.base.sha') && !s.run.includes('BASE_SHA'), s.head);
  check(`${name}: a binding that is commented out does not count`,
    !bound(s.head.replace('MERGE_SHA: ${{ github.sha }}', '# MERGE_SHA: ${{ github.sha }}')));
}

const bash = (script, cwd, env) => spawnSync('bash', ['-e', '-c', script], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
if (process.platform === 'win32' || spawnSync('bash', ['-c', 'git --version']).status !== 0) {
  out('  skip: the workflow scripts need a POSIX bash and git');
} else {
  const id = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
  const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...id } });
  const put = (root, f, text) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); };
  const sha = (cwd, rev) => git(cwd, 'rev-parse', rev).stdout.trim();
  // A pull request as Actions sees it. master starts with every image input: that commit is the
  // event's base. `masterMoves` commits to master after it; the PR is cut from master's tip, or
  // from the event's base when `behind`. `change` edits the PR and commits. GitHub's test merge
  // of the head into master's tip (first parent master, second the head) is fetched at depth 1
  // and checked out detached, and `script` runs there with the workflow's env. Returns what it
  // wrote to GITHUB_OUTPUT under `key`, its exit status, and the paths a diff from the event's
  // base to the merge lists. `baseGone` takes the remote away once the merge is checked out, so
  // the step's fetch of the first parent fails.
  const run = (script, key, change, { event = 'pull_request', masterMoves, behind = false, notAMerge = false, baseGone = false } = {}) => {
    const d = mkdtempSync(join(tmpdir(), 'docker-inputs-'));
    const origin = join(d, 'origin');
    mkdirSync(origin);
    git(origin, 'init', '-q', '-b', 'master');
    for (const f of ['Dockerfile', 'docker-entrypoint.sh', '.dockerignore', 'package-lock.json', 'src/cli.ts', 'README.md']) put(origin, f, `${f}\n`);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'base');
    const eventBase = sha(origin, 'HEAD');
    if (masterMoves) { masterMoves(origin); git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'master moves'); }
    git(origin, 'checkout', '-qf', '-b', 'pr', behind ? eventBase : 'master');
    change(origin);
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'change', '--allow-empty');
    const head = sha(origin, 'HEAD');
    git(origin, 'checkout', '-qf', '--detach', 'master');
    git(origin, 'merge', '-q', '--no-ff', '-m', `Merge ${head} into master`, head);
    const merge = sha(origin, 'HEAD');
    git(origin, 'update-ref', 'refs/pull/1/merge', merge);
    const fromEventBase = git(origin, 'diff', '--no-renames', '--name-only', eventBase, merge).stdout.split('\n').filter(Boolean);
    const work = join(d, 'work');
    mkdirSync(work);
    git(work, 'init', '-q');
    git(work, 'remote', 'add', 'origin', `file://${origin}`);
    git(work, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', notAMerge ? 'refs/heads/master' : 'refs/pull/1/merge');
    git(work, 'checkout', '-q', '--detach', 'FETCH_HEAD');
    if (baseGone) git(work, 'remote', 'set-url', 'origin', `file://${join(d, 'gone')}`);
    const output = join(d, 'output');
    writeFileSync(output, '');
    const r = bash(script, work, { EVENT: event, MERGE_SHA: sha(work, 'HEAD'), GITHUB_OUTPUT: output });
    const value = new RegExp(`${key}=(\\w+)`).exec(readFileSync(output, 'utf8'))?.[1] ?? null;
    rmSync(d, { recursive: true, force: true });
    return { value, status: r.status, log: r.stdout + r.stderr, fromEventBase };
  };
  const select = (change, opts) => run(selector, 'changed', change, opts);

  const owed = (name, change) => { const r = select(change); check(name, r.status === 0 && r.value === 'true', JSON.stringify(r)); };
  owed('a changed Dockerfile owes the smoke', (p) => put(p, 'Dockerfile', 'FROM x\n'));
  owed('a changed entrypoint owes the smoke', (p) => put(p, 'docker-entrypoint.sh', 'exec "$@"\n'));
  owed('an added Dockerfile.dockerignore owes the smoke', (p) => put(p, 'Dockerfile.dockerignore', 'dist\n'));
  owed('a deleted .dockerignore owes the smoke', (p) => unlinkSync(join(p, '.dockerignore')));
  owed('a renamed entrypoint owes the smoke', (p) => { mkdirSync(join(p, 'scripts')); renameSync(join(p, 'docker-entrypoint.sh'), join(p, 'scripts', 'entry.sh')); });
  owed('a changed lockfile owes the smoke', (p) => put(p, 'package-lock.json', '{"lockfileVersion":3}\n'));
  owed('a change to ci.yml owes the smoke', (p) => put(p, '.github/workflows/ci.yml', 'name: CI\n'));
  {
    const r = select((p) => { put(p, 'src/cli.ts', 'export {};\n'); put(p, 'README.md', 'docs\n'); });
    check('source and docs changes alone owe no smoke', r.status === 0 && r.value === 'false', JSON.stringify(r));
  }
  {
    const r = select(() => {}, { event: 'push' });
    check('a push always owes the smoke', r.status === 0 && r.value === 'true', JSON.stringify(r));
  }
  {
    const r = select((p) => put(p, 'src/cli.ts', 'x\n'), { notAMerge: true });
    check('a commit that is not a test merge fails the step, deciding nothing',
      r.status !== 0 && r.value === null && /no decision: the event's commit is not a pull request merged into its base/.test(r.log), JSON.stringify(r));
  }
  {
    // A real test merge whose first parent cannot be fetched: the step has nothing to diff from.
    const r = select((p) => put(p, 'Dockerfile', 'FROM x\n'), { baseGone: true });
    check('a test merge whose first parent cannot be fetched fails the step, deciding nothing', r.status !== 0 && r.value === null, JSON.stringify(r));
  }
  // pull_request.base.sha can be older than the master a PR merges into. Both ways a diff from it
  // is wrong (review on #2073):
  {
    // master changed the Dockerfile since, and the PR puts it back as the older commit had it.
    const r = select((p) => put(p, 'Dockerfile', 'Dockerfile\n'), { masterMoves: (o) => put(o, 'Dockerfile', 'FROM newer\n') });
    check('from the event base, a PR that undoes master\'s Dockerfile change lists no Dockerfile (the case)', !r.fromEventBase.includes('Dockerfile'), JSON.stringify(r));
    check('...and the step owes it the smoke: it reads the master the PR merges into', r.status === 0 && r.value === 'true', JSON.stringify(r));
  }
  {
    // master changed the Dockerfile since, and a docs PR cut before that is behind it.
    const r = select((p) => put(p, 'README.md', 'docs\n'), { masterMoves: (o) => put(o, 'Dockerfile', 'FROM newer\n'), behind: true });
    check('from the event base, a docs PR behind master lists master\'s Dockerfile change (the case)', r.fromEventBase.includes('Dockerfile'), JSON.stringify(r));
    check('...and the step owes it no smoke', r.status === 0 && r.value === 'false', JSON.stringify(r));
  }

  // fuzz.yml's Scope step, on the same merges.
  const scope = (change, opts) => run(scopeStep.run, 'run', change, opts);
  {
    const r = scope((p) => put(p, 'src/cli.ts', 'export {};\n'));
    check('fuzz scope: a source change is fuzzed', r.status === 0 && r.value === 'true', JSON.stringify(r));
  }
  {
    const r = scope((p) => put(p, 'README.md', 'docs\n'));
    check('fuzz scope: a docs change is not', r.status === 0 && r.value === 'false', JSON.stringify(r));
  }
  {
    const r = scope(() => {}, { event: 'push' });
    check('fuzz scope: anything but a pull request runs every target', r.status === 0 && r.value === 'true', JSON.stringify(r));
  }
  {
    const r = scope((p) => put(p, 'src/cli.ts', 'src/cli.ts\n'), { masterMoves: (o) => put(o, 'src/cli.ts', 'export const newer = 1;\n') });
    check('fuzz scope: from the event base, a PR that undoes master\'s source change lists no source (the case)', !r.fromEventBase.includes('src/cli.ts'), JSON.stringify(r));
    check('fuzz scope: ...and the step fuzzes it', r.status === 0 && r.value === 'true', JSON.stringify(r));
  }
  {
    const r = scope((p) => put(p, 'README.md', 'docs\n'), { masterMoves: (o) => put(o, 'src/cli.ts', 'export const newer = 1;\n'), behind: true });
    check('fuzz scope: a docs PR behind master\'s source change is not fuzzed for it', r.status === 0 && r.value === 'false' && r.fromEventBase.includes('src/cli.ts'), JSON.stringify(r));
  }
  {
    const r = scope((p) => put(p, 'src/cli.ts', 'x\n'), { notAMerge: true });
    check('fuzz scope: a commit that is not a test merge fails the step, deciding nothing',
      r.status !== 0 && r.value === null && /no decision: the event's commit is not a pull request merged into its base/.test(r.log), JSON.stringify(r));
  }
  {
    const r = scope((p) => put(p, 'src/cli.ts', 'x\n'), { baseGone: true });
    check('fuzz scope: a test merge whose first parent cannot be fetched fails the step, deciding nothing', r.status !== 0 && r.value === null, JSON.stringify(r));
  }

  // The gate, against each outcome of docker-inputs and docker-image-smoke.
  const passes = (inputs, changed, smoke) => bash(gate, tmpdir(), { INPUTS: inputs, CHANGED: changed, SMOKE: smoke }).status === 0;
  check('no smoke owed and none run: passes', passes('success', 'false', 'skipped'));
  check('smoke owed and passed: passes', passes('success', 'true', 'success'));
  for (const smoke of ['failure', 'cancelled', 'skipped']) check(`smoke owed and ${smoke}: fails`, !passes('success', 'true', smoke));
  for (const inputs of ['failure', 'cancelled', 'skipped']) check(`input detection ${inputs}: fails`, !passes(inputs, '', 'skipped'));
}

out(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
