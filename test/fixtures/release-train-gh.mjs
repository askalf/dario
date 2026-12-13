// A stand-in for gh, for test/release-train.mjs. It answers the calls release-train.yml's step
// makes, from the fixture in TRAIN_FIXTURE, and logs each with the token it carried:
//   gh issue list ... --label release-hold ... --json number -> fixture.holds (default [])
//   gh api --paginate repos/<o>/<r>/pulls?state=open&per_page=100
//        -> fixture.pulls (default []) as the REST API lists them, 100 a page, one JSON array a page
//   gh pr close <n> ... --comment <text>                     -> logged
//   gh pr create ... --body-file <path>                      -> logged with the file's text; prints a URL
// Anything else fails, so a call the step was not expected to make shows up in the test.
import { appendFileSync, readFileSync, writeSync } from 'node:fs';

const fixture = JSON.parse(readFileSync(process.env.TRAIN_FIXTURE, 'utf8'));
const args = process.argv.slice(2);
const log = (extra = {}) => appendFileSync(process.env.TRAIN_GHLOG, `${JSON.stringify({ token: process.env.GH_TOKEN, args, ...extra })}\n`);
const answer = (data) => { writeSync(1, JSON.stringify(data)); };
const after = (name) => args[args.indexOf(name) + 1];

if (args[0] === 'issue' && args[1] === 'list' && after('--label') === 'release-hold' && after('--state') === 'open') {
  log();
  answer(fixture.holds ?? []);
} else if (args[0] === 'api' && args[1] === '--paginate' && /^repos\/[^/]+\/[^/]+\/pulls\?state=open&per_page=100$/.test(args[2] ?? '') && args.length === 3) {
  log();
  const pulls = fixture.pulls ?? [];
  if (pulls.length === 0) answer([]);
  for (let i = 0; i < pulls.length; i += 100) answer(pulls.slice(i, i + 100));
} else if (args[0] === 'pr' && args[1] === 'close' && /^\d+$/.test(args[2] ?? '') && args.includes('--comment')) {
  log();
} else if (args[0] === 'pr' && args[1] === 'create' && args.includes('--body-file')) {
  log({ body: readFileSync(after('--body-file'), 'utf8') });
  writeSync(1, 'https://github.com/askalf/fx/pull/99\n');
} else {
  log({ unexpected: true });
  process.exitCode = 1;
}
