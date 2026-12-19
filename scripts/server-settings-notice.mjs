#!/usr/bin/env node
/**
 * Prints the lines of a server settings notice that are still to be posted.
 *
 *   node scripts/server-settings-notice.mjs NOTICE POSTS AUTHOR
 *
 * NOTICE is server-settings-notice.md, written by `capture-and-bake.mjs
 * --check`. POSTS holds the watch issue's body and comments, one JSON object
 * `{ "author": login, "body": text }` per line. Only posts by AUTHOR count as
 * already posted (`linesToPost` in _server-settings.mjs, where it is tested).
 */
import { readFileSync } from 'node:fs';
import { linesToPost } from './_server-settings.mjs';

const [noticeFile, postsFile, author] = process.argv.slice(2);
if (!noticeFile || !postsFile || !author) {
  console.error('usage: server-settings-notice.mjs NOTICE POSTS AUTHOR');
  process.exit(1);
}
const lines = readFileSync(noticeFile, 'utf8').split('\n').filter((l) => l.startsWith('- '));
const posts = readFileSync(postsFile, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
for (const line of linesToPost(lines, posts, author)) console.log(line);
