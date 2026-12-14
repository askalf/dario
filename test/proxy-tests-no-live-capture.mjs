// Every test that starts a real proxy starts it with `noLiveCapture: true`.
//
// startProxy() launches a background capture of the installed Claude Code
// unless told not to. On a machine with `claude` on PATH that is a real
// request to Anthropic from a unit test, and its result is written to the
// suite's shared template cache (DARIO_LIVE_TEMPLATE_CACHE in all.test.mjs),
// which that file promises does not exist. Every test file that imports
// cc-template.js afterwards then loads the capture instead of the bundle:
// template-deferred-tools.mjs failed two checks in the suite and passed alone.
// CI has no `claude`, so nothing there said so.
//
// The check parses each test file and judges every startProxy(...) call by the
// option's effective value, the way JavaScript builds the object: properties
// and spreads in order, the later one winning. It has to come out as the
// literal `true`. A spread is followed into an object the same file declares
// with const or let. Anything the reader cannot follow (a parameter, an
// import, a computed value) after which nothing sets the option again is
// reported: the call then says `noLiveCapture: true` itself, last.
// startup-no-live-capture.mjs runs a capture on purpose, against a fake binary
// in a throwaway home, so it is the one file allowed a call without it.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, detail) => {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}${detail ? `\n     ${detail}` : ''}`); fail++; }
};

const OPTION = 'noLiveCapture';
const ON = 'true';        // the option is the literal true
const OFF = 'not true';   // set to something else, or the reader cannot tell
const UNSET = 'unset';    // an object the reader followed that does not mention it

const walk = (node, visit) => { visit(node); ts.forEachChild(node, (child) => walk(child, visit)); };
const propertyName = (p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null);

// The object literals a file declares by name with const or let. A name declared twice is
// dropped: the reader does not know which one a spread means.
function declarations(file) {
  const found = new Map();
  walk(file, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return;
    const name = node.name.text;
    found.set(name, found.has(name) || !node.initializer || !ts.isObjectLiteralExpression(node.initializer) ? null : node.initializer);
  });
  return found;
}

// What an expression leaves the option at: ON, OFF or UNSET.
function effective(expr, declared, seen = new Set()) {
  if (ts.isParenthesizedExpression(expr)) return effective(expr.expression, declared, seen);
  if (ts.isIdentifier(expr)) {
    const literal = declared.get(expr.text);
    if (!literal || seen.has(expr.text)) return OFF;
    return effective(literal, declared, new Set([...seen, expr.text]));
  }
  if (!ts.isObjectLiteralExpression(expr)) return OFF;
  let state = UNSET;
  for (const p of expr.properties) {
    if (ts.isSpreadAssignment(p)) {
      const spread = effective(p.expression, declared, seen);
      if (spread !== UNSET) state = spread;
    } else if (propertyName(p) === OPTION) {
      state = ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.TrueKeyword ? ON : OFF;
    } else if (propertyName(p) === null) {
      state = OFF; // a computed key could be the option
    }
  }
  return state;
}

// The startProxy(...) calls in a file that leave the capture on, as line numbers.
function captureLeftOn(src) {
  const file = ts.createSourceFile('test.mjs', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declared = declarations(file);
  const missing = [];
  walk(file, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    if (name !== 'startProxy') return;
    const arg = node.arguments[0];
    if (!arg || effective(arg, declared) !== ON) missing.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
  });
  return missing;
}

console.log('\n======================================================================');
console.log('  the reader tells a call with the option from one without');
console.log('======================================================================');
{
  check('an inline option passes', captureLeftOn(`await startProxy({ port, noLiveCapture: true });`).length === 0);
  check('a call without it is reported with its line',
    JSON.stringify(captureLeftOn(`const a = 1;\nawait startProxy({ port, host: '127.0.0.1' });`)) === '[2]');
  check('an option spread from an object in the file passes',
    captureLeftOn(`const common = { host: 'h', noLiveCapture: true };\nawait startProxy({ ...common, port });`).length === 0);
  check('a spread of an object that lacks it is reported',
    captureLeftOn(`const common = { host: 'h' };\nawait startProxy({ ...common, port });`).length === 1);
  check('a spread of something the file does not declare is reported',
    captureLeftOn(`await startProxy({ ...imported, port });`).length === 1);
  check('the name in a comment beside the call does not count for the call',
    captureLeftOn(`// noLiveCapture is not set here\nawait startProxy({ port });`).length === 1);
  check('the option commented out inside the call is reported',
    captureLeftOn(`await startProxy({ port, // noLiveCapture: true,\n  host });`).length === 1
    && captureLeftOn(`await startProxy({ port, /* noLiveCapture: true, */ host });`).length === 1);
  check('the option set to false is reported', captureLeftOn(`await startProxy({ port, noLiveCapture: false });`).length === 1);
  check('a spread object with the option commented out or false is reported',
    captureLeftOn(`const common = { host: 'h', // noLiveCapture: true\n};\nawait startProxy({ ...common, port });`).length === 1
    && captureLeftOn(`const common = { host: 'h', noLiveCapture: false };\nawait startProxy({ ...common, port });`).length === 1);
  check('a shared true overridden by a later false is reported (review on #2083)',
    captureLeftOn(`const common = { noLiveCapture: true };\nawait startProxy({ ...common, port, noLiveCapture: false });`).length === 1);
  check('a later true wins over a shared false',
    captureLeftOn(`const common = { noLiveCapture: false };\nawait startProxy({ ...common, port, noLiveCapture: true });`).length === 0);
  check('a later spread that sets it to false wins over an earlier true',
    captureLeftOn(`const off = { noLiveCapture: false };\nawait startProxy({ noLiveCapture: true, ...off });`).length === 1);
  check('a commented-out spread does not count',
    captureLeftOn(`const common = { noLiveCapture: true };\nawait startProxy({ /* ...common, */ port });`).length === 1);
  check('a spread the reader cannot follow, after the option, is reported',
    captureLeftOn(`const common = { noLiveCapture: true };\nconst start = (extra) => startProxy({ ...common, ...extra, port });`).length === 1);
  check('...and passes once the call sets the option after it',
    captureLeftOn(`const common = { noLiveCapture: true };\nconst start = (extra) => startProxy({ ...common, ...extra, port, noLiveCapture: true });`).length === 0);
  check('an argument that is a declared object is followed',
    captureLeftOn(`const opts = { port, noLiveCapture: true };\nawait startProxy(opts);`).length === 0
    && captureLeftOn(`const opts = { port };\nawait startProxy(opts);`).length === 1);
  check('a computed value is reported', captureLeftOn(`await startProxy({ port, noLiveCapture: MODE === 'off' });`).length === 1);
  check('a URL in the argument does not hide an option after it',
    captureLeftOn(`await startProxy({ upstream: 'http://127.0.0.1:1', noLiveCapture: true });`).length === 0);
  check('a mention in a comment is not a call', captureLeftOn(`// drives a real startProxy() with nothing set`).length === 0);
  check('a definition is not a call', captureLeftOn(`export async function startProxy(opts) { return opts; }`).length === 0);
  check('each call is judged on its own',
    JSON.stringify(captureLeftOn(`await startProxy({ a, noLiveCapture: true });\nawait startProxy({ b });\nawait startProxy({ c, noLiveCapture: true });`)) === '[2]');
}

console.log('\n======================================================================');
console.log('  test/*.mjs');
console.log('======================================================================');
{
  const self = fileURLToPath(import.meta.url);
  const files = readdirSync(here).filter((f) => f.endsWith('.mjs') && join(here, f) !== self).sort();
  // The one file that starts a proxy with the capture on, on purpose.
  const ON_PURPOSE = 'startup-no-live-capture.mjs';
  let calls = 0;
  const offenders = [];
  let onPurpose = 0;
  for (const f of files) {
    const src = readFileSync(join(here, f), 'utf8');
    if (!/\bstartProxy\(/.test(src)) continue;
    calls++;
    if (f === ON_PURPOSE) { onPurpose = captureLeftOn(src).length; continue; }
    for (const line of captureLeftOn(src)) offenders.push(`test/${f}:${line}`);
  }
  check('the scan found the proxy tests', calls > 50, `${calls} files call startProxy(`);
  check(`${ON_PURPOSE} still needs its exemption`, onPurpose > 0, `${onPurpose} call(s) there leave the capture on`);
  check('no other test starts a proxy with live capture left on', offenders.length === 0,
    `set noLiveCapture: true, after any spread, in: ${offenders.join(', ')}`);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
