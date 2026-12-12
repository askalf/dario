// Tests for scripts/cc-drift-names.mjs, the tool-name and scope presence
// checks behind scripts/check-cc-drift.mjs's tools.removed and
// oauth.scopes.removed items. Synthetic buffers stand in for the two CC build
// shapes: a JS-source build (quoted literals, the BASE_API_URL anchor) and a
// compiled build (v2.1.341+, strings packed end to end with no quotes), whose
// quoted-only check reported every name removed while each was present.

import { SOURCE_ANCHOR, isSourceBuild, missingNames } from '../scripts/cc-drift-names.mjs';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}`); fail++; }
}
function header(n) { console.log(`\n=== ${n} ===`); }

const TOOLS = ['Bash', 'EnterWorktree', 'Glob', 'Read'];
const SCOPES = ['org:create_api_key', 'user:profile', 'user:inference', 'user:file_upload'];

// Laid out as a 2.1.346 string table: no quotes, no separators.
const compiled = Buffer.from(
  'agent.offerEnterWorktreekittyBashsession.awake2v87Context6GlobalEvReadable' +
  'user:projects:writeorg:create_api_keyuser:profileuser:inferenceuser:file_upload',
);
const source = Buffer.from(
  `var nh$={${SOURCE_ANCHOR},CLIENT_ID:"x"};` +
  'const T=["Bash","EnterWorktree","Glob","Read"];' +
  'const S=["org:create_api_key","user:profile","user:inference","user:file_upload"];',
);

header('build shape');
{
  check('compiled buffer is not a source build', isSourceBuild(compiled, 'platform-native') === false);
  check('anchored native buffer is a source build', isSourceBuild(source, 'platform-native') === true);
  check('wrapper cli.js is a source build without the anchor', isSourceBuild(compiled, 'wrapper-js') === true);
}

header('compiled build: packed bare names are present');
{
  check('no tool reported missing', missingNames(compiled, TOOLS, false).length === 0);
  check('no scope reported missing', missingNames(compiled, SCOPES, false).length === 0);
  check('the quoted test would have reported them all', missingNames(compiled, TOOLS, true).length === TOOLS.length);
}

header('compiled build: a missing name is still reported');
{
  const without = Buffer.from(compiled.toString('latin1').replace('EnterWorktree', '').replace('user:file_upload', ''), 'latin1');
  check('tool reported', missingNames(without, TOOLS, false).join(',') === 'EnterWorktree');
  check('scope reported', missingNames(without, SCOPES, false).join(',') === 'user:file_upload');
}

header('source build: quoted match, input order');
{
  check('all present', missingNames(source, [...TOOLS, ...SCOPES], true).length === 0);
  const without = Buffer.from(source.toString('latin1').replace('"Glob",', '').replace(',"user:inference"', ''), 'latin1');
  check('missing names in input order', missingNames(without, [...TOOLS, ...SCOPES], true).join(',') === 'Glob,user:inference');
}

header('source build: a longer name does not satisfy a shorter one');
{
  const buf = Buffer.from(`${SOURCE_ANCHOR} "Global" "Readable" "user:profile_extra"`);
  check('Glob, Read and user:profile reported', missingNames(buf, ['Glob', 'Read', 'user:profile'], true).join(',') === 'Glob,Read,user:profile');
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
