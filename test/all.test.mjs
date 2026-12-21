#!/usr/bin/env node
// Top-level parallel test runner — dario#79 (Claude review push-back).
//
// Previous shape: `npm test` was a single `node test/a.mjs && node test/b.mjs
// && …` chain of 34 serial invocations. Problems:
//   1. No parallelism — total time = sum of all files; most are independent.
//   2. First-failure exits — if file #1 fails, files #2-34 never run, so you
//      can't see whether a second unrelated failure also exists without first
//      fixing the first one.
//   3. No unified reporter — each file prints its own ad-hoc "N pass, M fail"
//      tally; CI log has 34 separate summary lines to scan.
//
// This driver wraps every existing `*.mjs` in `test/` (except opt-out E2E /
// compat files that expect live proxy state) as a `node:test` subtest,
// spawning the existing file as a subprocess. The existing files stay
// untouched — their own `check(name, cond)` assertion style and
// `process.exit(fail === 0 ? 0 : 1)` semantics work as-is. `node --test` on
// this driver gives us:
//
//   - parallelism (eight files at a time; DARIO_TEST_CONCURRENCY overrides)
//   - every file's failure surfaces in the same run, not just the first
//   - TAP / spec reporter (structured, tool-parseable)
//
// Run: `node --test test/all.test.mjs`
//
// Files run concurrently as the `it` cases of the `describe` below.
//
// Zero runtime dependencies. Stays true to the package's dep-hygiene invariant.

import { describe, it } from 'node:test';
import { spawn } from 'node:child_process';
import { readdirSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Files the driver itself should skip:
//   - all.test.mjs — self-reference would recurse
//   - e2e.mjs, compat.mjs, stealth-test.mjs — live-integration tests that
//     expect a running proxy / real Anthropic key / real subscription; they
//     have their own `npm run e2e`, `npm run compat` entry points and are
//     intentionally excluded from the default test script
const EXCLUDED = new Set([
  'all.test.mjs',
  'e2e.mjs',
  'stress.mjs',
  'infra-probe.mjs',
  'compat.mjs',
  'stealth-test.mjs',
  // Live in-process e2e — patches global fetch and starts a real proxy.
  // Run manually with: node test/overage-guard-e2e-live.mjs (dario#288).
  'overage-guard-e2e-live.mjs',
]);

const files = readdirSync(__dirname)
  .filter(f => f.endsWith('.mjs') && !EXCLUDED.has(f))
  .sort();

// Every child gets the live-template cache pointed at a path that does not
// exist, so loadTemplate falls back to the BUNDLED snapshot and the suite is
// independent of local machine state.
//
// Without this, running the proxy (or the bench, or a bake) refreshes
// ~/.dario/cc-template.live.json with a HEADLESS capture, which omits the
// interactive-only tools CC never sends from `--print`. Three suites then fail
// on a machine where dario has recently run and pass everywhere else:
// tool-advertise-respects-client, template-interactive-tools and
// issue-29-tool-translation. Observed for real, not hypothesised.
//
// dario#867 closed the write half of this — the tests no longer POISON the
// operator's cache. This is the read half: they must not DEPEND on it either.
// A test whose result changes because you happened to start the proxy an hour
// ago is not measuring the code.
//
// Files that genuinely exercise the live-cache path (test/live-fingerprint.mjs)
// assign their own override in-process, which wins over this inherited value.
const suiteTmp = mkdtempSync(join(tmpdir(), 'dario-suite-template-'));
const suiteTemplateCache = join(suiteTmp, 'cc-template.live.json');
// Same rule for the ledger (v6.6): a suite run must not add its stub traffic
// to the operator's ~/.dario/ledger*.json, so every proxy a test starts
// writes its ledger here instead. Files that test the ledger itself point
// it at their own path in-process.
// And no suite reads a seat's usage from the network on its own: the proxy's
// /wham/usage seeding is off unless a file turns it on against its own stub.
// And every port helpers/free-port.mjs hands out is reserved here, across all
// files, so two files running at once never draw the same number.
const suitePorts = join(suiteTmp, 'ports');
mkdirSync(suitePorts);
// Nor does a proxy send its session presence pulse: it goes out 5 s after the start,
// through the test's own stand-in for the API, so on a slow runner a test counted one
// request too many (four failed at once on 2026-12-21).
const childEnv = { ...process.env, DARIO_LIVE_TEMPLATE_CACHE: suiteTemplateCache, DARIO_LEDGER_PATH: join(suiteTmp, 'ledger.json'), DARIO_CODEX_USAGE_POLL_MS: process.env.DARIO_CODEX_USAGE_POLL_MS ?? '0', DARIO_PRESENCE: '0', DARIO_TEST_PORT_DIR: suitePorts };

// One file, one subprocess. Returns { code, out }.
const runFile = (f) => new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, [join(__dirname, f)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // Inherited env plus the pinned template cache (see above).
    env: childEnv,
  });
  let out = '';
  proc.stdout.on('data', d => { out += d; });
  proc.stderr.on('data', d => { out += d; });
  proc.on('close', code => resolve({ code, out }));
  proc.on('error', err => reject(err));
});

// The free-port race, and only that. helpers/free-port.mjs asks the kernel
// for a port and releases it before returning, so with eight files in flight
// two of them can draw the same number and one dies with EADDRINUSE on a
// port it never chose (dario#1291's `test` job: codex-refresh-failure-ttl,
// every listener on freePort()). That is the harness colliding with itself,
// not the code under test, so a file whose only failure is that error is
// run once more; every other failure is reported as it is. startProxy reports
// the same collision as "Port N is already in use by another process", with
// no errno in the output, and scripts/rebake-upstream-check.mjs as "port N is already
// in use", so all three messages count.
const PORT_RACE = /EADDRINUSE|port \d+ is already in use/i;
// The quiet form of the same collision: startProxy found ANOTHER dario on its
// port, printed "already running" and exited 0, so the file "passed" having
// tested nothing. No test asks for that path, so it is a collision, never a
// pass, and the file runs once more whatever its exit code.
const RAN_AGAINST_ANOTHER_DARIO = /already running on http:/;

// Each file is one `it`, so the reporter's `# tests` is the file count (live-test.yml
// prints it as `test(N/N)`).
const CONCURRENCY = Number(process.env.DARIO_TEST_CONCURRENCY) || 8;

describe('test/*.mjs', { concurrency: CONCURRENCY }, () => {
  for (const f of files) {
    it(f, async () => {
      let { code, out } = await runFile(f);
      if ((code !== 0 && PORT_RACE.test(out)) || RAN_AGAINST_ANOTHER_DARIO.test(out)) {
        console.log(`  ${f}: port collision (free-port race), running once more`);
        ({ code, out } = await runFile(f));
      }
      if (code !== 0) throw new Error(`\n--- ${f} exited with code ${code} ---\n${out}`);
      if (RAN_AGAINST_ANOTHER_DARIO.test(out)) throw new Error(`\n--- ${f} ran against another dario on its port twice ---\n${out}`);
    });
  }
});
