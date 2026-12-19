#!/usr/bin/env node
/**
 * test/doctor-node-version.mjs
 *
 * The `Node` row of `dario doctor` against the engines floor in package.json
 * (>=20). The suite itself runs on a supported Node, so the runtime version is
 * replaced on `process` in this file's own process before runChecks() reads it.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-doctor-node-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;

const realVersion = process.version;
const setVersion = (v) => Object.defineProperty(process, 'version', { value: v, configurable: true, writable: true, enumerable: true });

const { runChecks } = await import('../dist/doctor-core.js');
const nodeRow = async (v) => {
  setVersion(v);
  try {
    const checks = await runChecks();
    return checks.find((c) => c.label === 'Node');
  } finally {
    setVersion(realVersion);
  }
};

for (const [version, expected] of [
  ['v18.20.8', 'fail'],
  ['v19.9.0', 'fail'],
  ['v20.0.0', 'ok'],
  ['v22.5.1', 'ok'],
]) {
  header(`doctor on Node ${version}`);
  const row = await nodeRow(version);
  check(`the Node row reports ${version}`, row?.detail === version, JSON.stringify(row));
  check(`the Node row is ${expected}`, row?.status === expected, JSON.stringify(row));
}

await rm(tmpHome, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
