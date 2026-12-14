// A stand-in for gh, for test/release-train.mjs. It answers the calls release-train.yml's step
// makes, from the fixture in TRAIN_FIXTURE, and logs each with the token it carried:
//   gh issue list ... --label release-hold ... --json number -> fixture.holds (default [])
//   gh api -X GET repos/<o>/<r>/pulls -f state=open -f head=<user>:<branch> -f per_page=100
//        -> the fixture.pulls (default []) whose head is <branch> in a repository of <user>, as the
//           REST API lists them. With fixture.ignoreHeadFilter, every one of them, each time.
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
} else if (args.length === 10 && args[0] === 'api' && args[1] === '-X' && args[2] === 'GET' && /^repos\/[^/]+\/[^/]+\/pulls$/.test(args[3])
  && args[4] === '-f' && args[5] === 'state=open' && args[6] === '-f' && /^head=[^:]+:.+$/.test(args[7]) && args[8] === '-f' && args[9] === 'per_page=100') {
  log();
  const [, user, branch] = /^head=([^:]+):(.+)$/.exec(args[7]);
  const pulls = fixture.pulls ?? [];
  answer(fixture.ignoreHeadFilter ? pulls : pulls.filter((p) => p.head.ref === branch && (p.head.repo?.full_name ?? '').startsWith(`${user}/`)));
} else if (args[0] === 'pr' && args[1] === 'close' && /^\d+$/.test(args[2] ?? '') && args.includes('--comment')) {
  log();
} else if (args[0] === 'pr' && args[1] === 'create' && args.includes('--body-file')) {
  log({ body: readFileSync(after('--body-file'), 'utf8') });
  writeSync(1, 'https://github.com/askalf/fx/pull/99\n');
} else {
  log({ unexpected: true });
  process.exitCode = 1;
}
