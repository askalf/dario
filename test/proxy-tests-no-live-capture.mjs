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
// The check reads each startProxy(...) call in test/*.mjs. The option has to
// be in the call's own argument, or in an object declared in the same file
// that the argument spreads. startup-no-live-capture.mjs runs a capture on
// purpose, against a fake binary in a throwaway home, and names the option
// with a computed value.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
const check = (label, cond, detail) => {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}${detail ? `\n     ${detail}` : ''}`); fail++; }
};

// The text between an opening bracket at `open` and its match.
const balanced = (src, open) => {
  const pairs = { '(': ')', '{': '}' };
  const close = pairs[src[open]];
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === src[open]) depth++;
    else if (src[i] === close && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
};

// The object literal a `const name = {` in this file declares, or null.
const declared = (src, name) => {
  const m = new RegExp(`\\b(?:const|let)\\s+${name}\\s*=\\s*\\{`).exec(src);
  return m ? balanced(src, m.index + m[0].length - 1) : null;
};

const names = (text) => /\bnoLiveCapture\b/.test(text);

// The startProxy(...) calls in a file that leave the capture on, as line numbers.
function captureLeftOn(src) {
  const missing = [];
  const re = /\bstartProxy\(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const before = src.slice(lineStart, m.index);
    if (before.includes('//') || /^\s*\*/.test(before)) continue; // prose in a comment
    if (/\bfunction\s+$/.test(before)) continue; // a definition, not a call
    const arg = balanced(src, m.index + m[0].length - 1);
    if (names(arg)) continue;
    const spreads = [...arg.matchAll(/\.\.\.([A-Za-z_$][\w$]*)/g)].map((s) => s[1]);
    if (spreads.some((name) => names(declared(src, name) ?? ''))) continue;
    missing.push(src.slice(0, m.index).split('\n').length);
  }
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
  let calls = 0;
  const offenders = [];
  for (const f of files) {
    const src = readFileSync(join(here, f), 'utf8');
    if (!/\bstartProxy\(/.test(src)) continue;
    calls++;
    for (const line of captureLeftOn(src)) offenders.push(`test/${f}:${line}`);
  }
  check('the scan found the proxy tests', calls > 50, `${calls} files call startProxy(`);
  check('no test starts a proxy with live capture left on', offenders.length === 0,
    `add noLiveCapture: true to: ${offenders.join(', ')}`);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
