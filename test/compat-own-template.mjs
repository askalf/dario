#!/usr/bin/env node
/**
 * The compat job's proxy must read the template that job captured.
 *
 * compat-test-self-hosted.yml captures Claude Code's template and then starts
 * a proxy with --strict-template. The runner's own ~/.dario holds a template
 * cache that other jobs write too, and one of them can replace it between this
 * job's capture and its proxy's start. If the proxy then reads that file, it
 * judges another job's Claude Code version and refuses to start.
 *
 * This runs the step's own shell. Stand-ins replace the two dist/ files it
 * loads: the capture writes where dario would (DARIO_LIVE_TEMPLATE_CACHE, else
 * ~/.dario), and as its process ends another job's template lands in the
 * runner's ~/.dario. The proxy records the template it read.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ` :: ${detail}` : ''}`); fail++; }
}

// LF throughout, so a Windows checkout with core.autocrlf reads the same text.
const yml = readFileSync(new URL('../.github/workflows/compat-test-self-hosted.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const step = yml.split(/^      - (?=name: |uses: )/m).find((s) => s.startsWith('name: Start dario proxy'));
const script = step?.split(/^        run: \|\n/m)[1]?.replace(/^ {10}/gm, '');
check('the step that captures and starts the proxy is found', typeof script === 'string' && script.includes('refreshLiveFingerprintAsync') && script.includes('dist/cli.js proxy'));

// The step is Linux shell, so running it needs a POSIX bash and curl.
const posix = process.platform !== 'win32' && spawnSync('bash', ['-c', 'curl --version']).status === 0;
if (!posix) console.log('  skip: running the step needs a POSIX bash and curl');

if (posix && script) {
  const dir = mkdtempSync(join(tmpdir(), 'dario-compat-template-'));
  const home = join(dir, 'home');
  const shared = join(home, '.dario', 'cc-template.live.json');
  const CACHE = "process.env.DARIO_LIVE_TEMPLATE_CACHE || process.env.HOME + '/.dario/cc-template.live.json'";
  try {
    for (const d of [join(home, '.dario'), join(dir, 'dist'), join(dir, 'runner-temp')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
    writeFileSync(join(dir, 'dist', 'live-fingerprint.js'), `
import { existsSync, writeFileSync } from 'node:fs';
const shared = process.env.HOME + '/.dario/cc-template.live.json';
export const SUPPORTED_CC_RANGE = { maxTested: '2.0.2' };
export const compareVersions = () => 0;
export async function refreshLiveFingerprintAsync() {
  const template = { _version: '2.0.2' };
  writeFileSync(${CACHE}, JSON.stringify(template));
  if (existsSync(shared)) writeFileSync('wrote-shared', '');
  process.on('exit', () => writeFileSync(shared, JSON.stringify({ _version: '2.0.1' })));
  return template;
}
`);
    writeFileSync(join(dir, 'dist', 'cli.js'), `
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync('proxy-read.json', readFileSync(${CACHE}));
const port = Number(process.argv.find((a) => a.startsWith('--port=')).slice('--port='.length));
createServer((req, res) => res.end('ok')).listen(port, '127.0.0.1');
`);
    const env = { ...process.env, HOME: home, RUNNER_TEMP: join(dir, 'runner-temp'), GITHUB_ENV: join(dir, 'github-env') };
    // The suite's driver points every file's cache at one path; the job has no such setting.
    delete env.DARIO_LIVE_TEMPLATE_CACHE;
    // bash -e is the shell Actions gives a run step that names none. The trap
    // stops the proxy however the step ends.
    const r = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', `trap 'kill "$(cat proxy.pid)" 2>/dev/null' EXIT\n${script}`], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
    const read = existsSync(join(dir, 'proxy-read.json')) ? JSON.parse(readFileSync(join(dir, 'proxy-read.json'), 'utf8'))._version : 'nothing';
    check('the step starts the proxy', r.status === 0, `status ${r.status} stdout ${r.stdout} stderr ${r.stderr}`);
    check("another job's template is in the runner's ~/.dario by then", existsSync(shared) && JSON.parse(readFileSync(shared, 'utf8'))._version === '2.0.1');
    check('the proxy read the template this job captured', read === '2.0.2', `it read ${read}`);
    check("the capture left the runner's ~/.dario alone", !existsSync(join(dir, 'wrote-shared')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
