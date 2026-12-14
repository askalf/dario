// Tests for verifyBytecodeOAuthConfig: the OAuth config of a Claude Code
// build that carries no JS source (v2.1.341+), so scanBinaryForOAuthConfig
// finds no `BASE_API_URL:"…"` anchor. Synthetic buffers shaped like that
// build's string table: strings run together with no keys and no quotes.

import { verifyBytecodeOAuthConfig, scanBinaryForOAuthConfig, FALLBACK_FOR_DRIFT_CHECK as FALLBACK } from '../dist/cc-oauth-detect.js';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}`); fail++; }
}
function header(n) { console.log(`\n=== ${n} ===`); }

const PROD = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const DEV = '22422756-60c9-4084-8eb7-27705fd5cf9a';
const MCP = '59637612-477b-4836-a601-b0589eda7704';
const pad = (n) => 'x'.repeat(n);
// The run of strings around the prod client ID in v2.1.341, abridged.
const table = (id) => Buffer.from(
  `${pad(5000)}https://platform.claude.com/oauth/code/callbackhttps://platform.claude.com/buy_credits` +
  `00000000-0000-4000-8000-00000000c4a9${id}https://platform.claude.com/oauth/authorize/v1/mcp/{server_id}` +
  `https://mcp-proxy.anthropic.com${MCP}${pad(5000)}`, 'latin1');

header('the prod client ID among the sign-in strings: verified, the known values stand');
{
  const out = verifyBytecodeOAuthConfig(table(PROD));
  check('returns a config', out !== null);
  check('client ID is the prod one', out?.clientId === PROD);
  check('authorize URL, token URL and scopes are the known ones',
    out?.authorizeUrl === FALLBACK.authorizeUrl && out?.tokenUrl === FALLBACK.tokenUrl && out?.scopes === FALLBACK.scopes);
  check('scanBinaryForOAuthConfig takes this path when the JS anchor is missing', scanBinaryForOAuthConfig(table(PROD))?.clientId === PROD);
}

header('a rotated client ID: the prod one is gone, nothing is verified');
{
  check('returns null', verifyBytecodeOAuthConfig(table('0f0e0d0c-1111-4222-8333-444444444444')) === null);
  check('another UUID near the sign-in strings (the MCP proxy) is never taken', verifyBytecodeOAuthConfig(table(MCP)) === null);
}

header('the prod client ID far from any sign-in string: not verified');
{
  const buf = Buffer.from(`https://platform.claude.com/oauth/code/callback${pad(9000)}${PROD}${pad(9000)}`, 'latin1');
  check('returns null', verifyBytecodeOAuthConfig(buf) === null);
  const close = Buffer.from(`https://platform.claude.com/oauth/code/callback${pad(9000)}${PROD}${pad(3000)}/oauth/authorize`, 'latin1');
  check('a second occurrence near a sign-in string is found', verifyBytecodeOAuthConfig(Buffer.concat([buf, close]))?.clientId === PROD);
}

header('the dev client ID anywhere in the binary: not verified');
{
  const buf = Buffer.concat([table(PROD), Buffer.from(DEV, 'latin1')]);
  check('returns null', verifyBytecodeOAuthConfig(buf) === null);
}

header('a JS-source build keeps its own path');
{
  const js = Buffer.from(`${pad(100)}BASE_API_URL:"https://api.anthropic.com",CLIENT_ID:"${PROD}",TOKEN_URL:"https://platform.claude.com/v1/oauth/token"${pad(100)}`, 'latin1');
  check('the anchor path reads the client ID', scanBinaryForOAuthConfig(js)?.clientId === PROD);
}

// ─────────────────────────────────────────────────────────────
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
