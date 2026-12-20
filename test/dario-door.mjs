#!/usr/bin/env node
// Tests for scripts/dario-door.sh, the ssh helper both the doctor drift watch
// and the deployed version watch collect through. A stub `ssh` on PATH records
// its arguments and the files the helper wrote, prints a known answer and exits
// with a chosen status, so the test shows the helper passes only the fixed
// question, pins the host key, and hands back the remote stdout and status.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'dario-door.sh');

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

if (process.platform === 'win32' || spawnSync('bash', ['-c', 'true']).error) {
  console.log('  SKIP: no bash available');
  process.exit(0);
}

const root = mkdtempSync(join(tmpdir(), 'dario-door-'));
const bin = join(root, 'bin');
const runnerTemp = join(root, 'runner-temp');
const record = join(root, 'record');
spawnSync('mkdir', ['-p', bin, runnerTemp]);

// The stub writes one argument per line, then copies the key and known_hosts
// it was pointed at, so the test can read them after the call.
writeFileSync(join(bin, 'ssh'), `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$STUB_RECORD/args"
prev=""
for a in "$@"; do
  if [ "$prev" = "-i" ]; then cat "$a" > "$STUB_RECORD/key"; fi
  case "$a" in UserKnownHostsFile=*) cat "\${a#UserKnownHostsFile=}" > "$STUB_RECORD/known_hosts" ;; esac
  prev="$a"
done
printf '%s' "$STUB_OUT"
exit "$STUB_STATUS"
`);
chmodSync(join(bin, 'ssh'), 0o755);

function door(args, { out = '', status = 0, env = {} } = {}) {
  spawnSync('rm', ['-rf', record]);
  spawnSync('mkdir', ['-p', record]);
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      RUNNER_TEMP: runnerTemp,
      DARIO_DOOR_KEY: 'KEY-MATERIAL',
      DARIO_DOOR_HOST: 'door.example',
      DARIO_DOOR_HOST_KEY: 'ssh-ed25519 AAAAHOSTKEY',
      STUB_RECORD: record,
      STUB_OUT: out,
      STUB_STATUS: String(status),
      ...env,
    },
  });
  const args_ = existsSync(join(record, 'args'))
    ? readFileSync(join(record, 'args'), 'utf8').split('\n').filter(Boolean)
    : null;
  return { ...r, sshArgs: args_ };
}

header('asks the fixed question with the host key pinned');
{
  const r = door(['version'], { out: '6.6.1\n', status: 7 });
  check('remote stdout comes back unchanged', r.stdout === '6.6.1\n', JSON.stringify(r.stdout));
  check('remote exit status comes back unchanged', r.status === 7, `status=${r.status}`);
  const a = r.sshArgs ?? [];
  check('ssh was called', r.sshArgs !== null, r.stderr);
  check('last two arguments are the account and the question',
    a.at(-2) === 'dario-door@door.example' && a.at(-1) === 'version', a.join(' '));
  check('ignores any ssh config', a[0] === '-F' && a[1] === 'none', a.join(' '));
  check('StrictHostKeyChecking=yes', a.includes('StrictHostKeyChecking=yes'), a.join(' '));
  check('BatchMode=yes', a.includes('BatchMode=yes'), a.join(' '));
  check('no global known_hosts', a.includes('GlobalKnownHostsFile=/dev/null'), a.join(' '));
  const known = join(runnerTemp, 'dario-door', 'known_hosts');
  check('known_hosts is the one under RUNNER_TEMP', a.includes(`UserKnownHostsFile=${known}`), a.join(' '));
  const keyArg = a[a.indexOf('-i') + 1];
  check('key is the one under RUNNER_TEMP', keyArg === join(runnerTemp, 'dario-door', 'key'), keyArg);
  check('known_hosts pins the secret host key',
    readFileSync(join(record, 'known_hosts'), 'utf8') === 'door.example ssh-ed25519 AAAAHOSTKEY\n');
  check('key file holds the secret key', readFileSync(join(record, 'key'), 'utf8') === 'KEY-MATERIAL\n');
  check('key file is readable only by its owner', (statSync(keyArg).mode & 0o077) === 0,
    (statSync(keyArg).mode & 0o777).toString(8));
}

header('ssh failure keeps its own status');
{
  const r = door(['doctor'], { out: '[ OK ]  OAuth  healthy\n', status: 255 });
  check('255 comes back as 255', r.status === 255, `status=${r.status}`);
  check('partial stdout still comes back', r.stdout === '[ OK ]  OAuth  healthy\n', JSON.stringify(r.stdout));
  check('question is doctor', (r.sshArgs ?? []).at(-1) === 'doctor');
}

header('refuses anything but the three questions');
{
  for (const args of [[], ['ls'], ['version; id']]) {
    const r = door(args);
    check(`refuses ${JSON.stringify(args)} with 2`, r.status === 2, `status=${r.status}`);
    check(`does not call ssh for ${JSON.stringify(args)}`, r.sshArgs === null);
  }
  const r = door(['image'], { env: { DARIO_DOOR_HOST_KEY: '' } });
  check('a missing secret fails before ssh', r.status !== 0 && r.sshArgs === null, `status=${r.status}`);
}

header('check-doctor-drift does not parse a dropped connection');
{
  // A clean OAuth row is one anchor, enough for a "clean" verdict. Arriving
  // with ssh's 255 it is a cut-off run, so the check must end as an infra
  // error (exit 3) after its retries, never as clean (exit 0).
  const r = spawnSync(process.execPath, [join(dirname(SCRIPT), 'check-doctor-drift.mjs')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      RUNNER_TEMP: runnerTemp,
      DARIO_DOOR_KEY: 'KEY-MATERIAL',
      DARIO_DOOR_HOST: 'door.example',
      DARIO_DOOR_HOST_KEY: 'ssh-ed25519 AAAAHOSTKEY',
      STUB_RECORD: record,
      STUB_OUT: '[ OK ]  OAuth  healthy (expires in 7h)\n',
      STUB_STATUS: '255',
    },
  });
  check('exits 3 on a 255 with partial rows', r.status === 3, `status=${r.status} stderr=${r.stderr}`);
  check('reports no verdict', r.stdout === '', JSON.stringify(r.stdout));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
