// A stand-in for gh, for test/owner-pr-heal-e2e.mjs. It answers the calls owner-pr-heal.yml's Heal
// step makes itself, from the fixture in HEAL_FIXTURE, and logs each with the token it carried:
//   gh pr list ... --json ...                                   -> fixture.prs
//   gh api --paginate repos/<o>/<r>/pulls/<n>/reviews?per_page=100 -> fixture.reviews[<n>] (default [])
// Every other call (Redline's runs, read by drift-heal-plan.mjs) goes to drift-heal-gh.mjs beside
// it, which answers from the same fixture and logs the call itself.
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = JSON.parse(readFileSync(process.env.HEAL_FIXTURE, 'utf8'));
const args = process.argv.slice(2);
const log = () => appendFileSync(process.env.HEAL_GHLOG, `${JSON.stringify({ token: process.env.GH_TOKEN, args })}\n`);
const answer = (data) => { writeSync(1, JSON.stringify(data)); };

if (args[0] === 'pr' && args[1] === 'list') {
  log();
  answer(fixture.prs);
} else if (args[0] === 'api' && args[1] === '--paginate' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+\/reviews\?per_page=100$/.test(args[2] ?? '')) {
  log();
  answer((fixture.reviews ?? {})[/pulls\/(\d+)\//.exec(args[2])[1]] ?? []);
} else {
  const r = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'drift-heal-gh.mjs'), ...args], { stdio: 'inherit' });
  process.exitCode = r.status ?? 1;
}
