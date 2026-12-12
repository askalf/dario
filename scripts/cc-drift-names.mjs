// Name-presence checks for scripts/check-cc-drift.mjs, kept apart from that
// script (which fetches CC from npm when imported) so they can be tested on
// synthetic buffers (test/cc-drift-names.mjs).
//
// A CC build that embeds its JS source carries each tool name and scope as a
// quoted literal, so `"Glob"` is matched and a short name cannot match inside
// a longer one ("Global"). A compiled build (v2.1.341+) holds its strings in a
// table packed end to end with no quotes and no separators
// (`org:create_api_keyuser:profileuser:`), where no quoted test can pass. Its
// names are found by substring search, which still catches a distinctive name
// dropping out but cannot report a name that also occurs inside another string.

// The literal that only the prod config object of a JS-source build carries;
// scanBinaryForOAuthConfig (src/cc-oauth-detect.ts) anchors on the same one.
export const SOURCE_ANCHOR = 'BASE_API_URL:"https://api.anthropic.com"';

// A wrapper cli.js is JS source whatever its config block looks like; a native
// binary is source only while it carries the anchor.
export function isSourceBuild(buf, cliSource) {
  return cliSource === 'wrapper-js' || buf.includes(Buffer.from(SOURCE_ANCHOR));
}

// The names from `names` that `buf` does not carry, in input order.
export function missingNames(buf, names, sourceBuild) {
  return names.filter((name) => !buf.includes(Buffer.from(sourceBuild ? `"${name}"` : name)));
}
