#!/usr/bin/env node
/**
 * Prints the settings the watch issue names that the bundle does not record yet.
 *
 *   node scripts/server-settings-recorded.mjs POSTS AUTHOR BUNDLE
 *
 * POSTS is the file server-settings-notice.mjs reads: the issue's body and
 * comments, one JSON object `{ "author": login, "body": text }` per line. Only
 * posts by AUTHOR count (`unrecordedLines` in _server-settings.mjs, where it is
 * tested). No output means the bundle records every name, and the watch closes
 * the issue. Posts that name no setting are an error, so an issue the watch
 * cannot read stays open.
 */
import { readFileSync } from 'node:fs';
import { unrecordedLines } from './_server-settings.mjs';

const [postsFile, author, bundleFile] = process.argv.slice(2);
if (!postsFile || !author || !bundleFile) {
  console.error('usage: server-settings-recorded.mjs POSTS AUTHOR BUNDLE');
  process.exit(1);
}
const posts = readFileSync(postsFile, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
const left = unrecordedLines(posts, author, JSON.parse(readFileSync(bundleFile, 'utf8'))._serverSettingNames);
if (left === null) {
  console.error(`no post by ${author} names a setting`);
  process.exit(1);
}
for (const line of left) console.log(line);
