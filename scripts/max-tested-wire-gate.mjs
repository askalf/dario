#!/usr/bin/env node
/**
 * The wire stage of live-test.yml: a pull request that raises
 * SUPPORTED_CC_RANGE.maxTested passes only when scripts/check-wire-drift.mjs,
 * run on the PR head's own code, finds no drift against exactly the Claude Code
 * version the PR claims.
 *
 * live-test.yml is a required check, so the stage gates every way a claim
 * reaches master: cc-drift-watch.yml's bot/cc-drift-v* PR, a template rebake
 * that carries the bump, and a hand-written PR. A claim that is not a raise
 * (unchanged, lowered) runs no wire stage; the hourly wire-drift watcher and the
 * post-merge compat test cover those. The check needs no credential: it spawns
 * `claude` against a loopback stub with a stub key, so it runs in live-test's
 * scrubbed, non-root environment.
 *
 *   node scripts/max-tested-wire-gate.mjs claim <base source file> <head source file>
 *     prints one line, `<true|false> <head X.Y.Z> <reason>`, and exits 0; with no
 *     readable claim in the head it prints the reason on stderr and exits 1, so
 *     live-test fails rather than skip the stage
 *   node scripts/max-tested-wire-gate.mjs verdict <claimed X.Y.Z> <report file> <exit code>
 *     prints the stage's report line; exits 0 on a pass, 1 otherwise
 *   node scripts/max-tested-wire-gate.mjs findings <report file>
 *     prints one line per finding in the report, for the stage's failure report
 *   node scripts/max-tested-wire-gate.mjs no-live-test <base source file> <head source file>
 *     for a PR live-test's pull_request run skips (a fork's, a Dependabot one): prints one
 *     line and exits 1 when the head raises maxTested or has no readable claim, 0
 *     otherwise. ci.yml runs it there, with master's copy of this script
 *
 * live-test's pull_request run skips a fork's PR and a Dependabot PR, and GitHub
 * counts the skipped job as a pass, so on those PRs the required check alone
 * would let a raise through unmeasured. A dispatch can run a Dependabot branch,
 * but its check run lands on the dispatched ref, not on the PR. The no-live-test
 * gate in ci.yml's validate-package-json job closes that: no wire stage, no raise.
 *
 * Pure functions are exported for test/max-tested-wire-gate.mjs.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { maxTestedOf, isPlainVersion } from './range-bump-carrier.mjs';
import { isOlderThan } from './_drift-patch-helpers.mjs';

/**
 * Whether the head source raises maxTested over the base source.
 *
 * A base that cannot be read (null, or no maxTested in it) counts as a raise to
 * whatever the head claims: the stage then runs, which is the safe side. A head
 * with no readable claim raises nothing; the unit suite fails that head anyway.
 */
export function raisedClaim(baseSource, headSource) {
  const to = maxTestedOf(headSource);
  if (to === null) return { raises: false, from: maxTestedOf(baseSource), to: null, reason: 'the head has no readable maxTested' };
  const from = maxTestedOf(baseSource);
  if (from === null) return { raises: true, from: null, to, reason: `the base maxTested could not be read, so the claim of ${to} is checked` };
  // maxTestedOf admits only plain X.Y.Z, which is all isOlderThan compares: part by part, numerically.
  if (isOlderThan(from, to)) return { raises: true, from, to, reason: `maxTested moves from ${from} to ${to}` };
  if (isOlderThan(to, from)) return { raises: false, from, to, reason: `maxTested moves down from ${from} to ${to}` };
  return { raises: false, from, to, reason: `maxTested stays at ${to}` };
}

/**
 * The verdict for a PR that live-test does not run: such a PR may not raise
 * maxTested, because the wire stage that vouches for a raise never runs on it.
 * A head with no readable claim fails too: the gate must decide, not skip. An
 * unreadable base counts as a raise, as it does for live-test.
 */
export function noLiveTestVerdict(baseSource, headSource) {
  const c = raisedClaim(baseSource, headSource);
  if (c.to === null) return { pass: false, line: `maxTested: FAIL (no decision: ${c.reason})` };
  if (!c.raises) return { pass: true, line: `maxTested: ok (${c.reason})` };
  return {
    pass: false,
    line: `maxTested: FAIL (${c.reason}, and live-test, whose wire stage vouches for a raise, does not run this PR: `
      + 'its pull_request run skips a fork\'s PR and a Dependabot PR. Leave maxTested to the cc-drift bot, '
      + 'or have a maintainer carry the raise on a branch of this repository)',
  };
}

/** The JSON report check-wire-drift.mjs printed, which may follow banner lines, or null. */
export function parseWireReport(text) {
  if (typeof text !== 'string') return null;
  const i = text.search(/^\{/m);
  if (i < 0) return null;
  try {
    const r = JSON.parse(text.slice(i));
    return r && typeof r === 'object' ? r : null;
  } catch {
    return null;
  }
}

/**
 * The wire stage's verdict for a claim of `claimed`, from the report text and
 * exit code of one check-wire-drift.mjs run. It passes only when the run exited
 * 0, its report says no drift, carries a findings list with nothing in it, and
 * measured exactly `claimed`:
 * a clean run against any other version vouches for nothing about this claim.
 */
export function wireVerdict({ claimed, reportText, exitCode }) {
  if (!isPlainVersion(claimed)) return { pass: false, line: `wire: FAIL (no plain claimed version: ${JSON.stringify(claimed)})` };
  const report = parseWireReport(reportText);
  if (report === null) {
    return { pass: false, line: `wire: FAIL (exit ${exitCode}, no report from scripts/check-wire-drift.mjs)` };
  }
  const measured = isPlainVersion(report.ccVersion) ? report.ccVersion : null;
  // A report without a findings list is not a clean one: a format change must not read as no drift.
  if (!Array.isArray(report.findings)) {
    return { pass: false, line: `wire: FAIL (exit ${exitCode}, the report has no findings list)` };
  }
  const findings = report.findings;
  if (measured !== claimed) {
    return { pass: false, line: `wire: FAIL (measured Claude Code ${measured ?? 'of unknown version'}, not the claimed ${claimed})` };
  }
  if (exitCode !== 0 || report.drift !== false || findings.length > 0) {
    const cats = [...new Set(findings.map((f) => (f && typeof f.category === 'string' ? f.category : 'unknown')))];
    return { pass: false, line: `wire: FAIL (Claude Code ${claimed}, exit ${exitCode}${cats.length ? `: ${cats.join(', ')}` : ''})` };
  }
  return { pass: true, line: `wire: PASS (Claude Code ${claimed}, no drift)` };
}

/** One line per finding of a wire report, for the stage's failure report. */
export function findingLines(reportText) {
  const report = parseWireReport(reportText);
  const findings = report && Array.isArray(report.findings) ? report.findings : [];
  return findings.map((f) => {
    const o = f && typeof f === 'object' ? f : {};
    const model = typeof o.model === 'string' ? ` (${o.model})` : '';
    return `[${o.severity ?? '?'}] ${o.category ?? 'unknown'}${model}: ${String(o.message ?? '').slice(0, 300)}`;
  });
}

function readOrNull(path) {
  try { return readFileSync(path, 'utf-8'); } catch { return null; }
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const usage = () => {
    process.stderr.write('usage: max-tested-wire-gate.mjs claim <base file> <head file> | verdict <X.Y.Z> <report file> <exit code> | findings <report file> | no-live-test <base file> <head file>\n');
    process.exit(2);
  };
  if (cmd === 'claim' && rest.length === 2) {
    const c = raisedClaim(readOrNull(rest[0]), readOrNull(rest[1]));
    if (c.to === null) {
      process.stderr.write(`no decision: ${c.reason}\n`);
      process.exit(1);
    }
    process.stdout.write(`${c.raises} ${c.to} ${c.reason}\n`);
    return;
  }
  if (cmd === 'verdict' && rest.length === 3) {
    const exitCode = /^\d+$/.test(rest[2]) ? Number(rest[2]) : -1;
    const v = wireVerdict({ claimed: rest[0], reportText: readOrNull(rest[1]), exitCode });
    process.stdout.write(v.line + '\n');
    process.exit(v.pass ? 0 : 1);
  }
  if (cmd === 'no-live-test' && rest.length === 2) {
    const v = noLiveTestVerdict(readOrNull(rest[0]), readOrNull(rest[1]));
    (v.pass ? process.stdout : process.stderr).write(v.line + '\n');
    process.exit(v.pass ? 0 : 1);
  }
  if (cmd === 'findings' && rest.length === 1) {
    for (const line of findingLines(readOrNull(rest[0]))) process.stdout.write(line + '\n');
    return;
  }
  usage();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2));
}
