// scripts/pr-description-footer.mjs: the repair that takes the tool footer off
// a pull request description. main() takes an injected API object, so every
// case runs offline with no token and the write path is asserted on without
// writing. The last section reads the workflow that runs it.
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { console.log(`  OK ${label}`); pass++; }
  else { console.log(`  FAIL ${label}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`); fail++; }
}
const header = (label) => console.log(`\n=== ${label} ===`);

const { FOOTER, stripFooter, parseNumbers, main } = await import('../scripts/pr-description-footer.mjs');

const same = (label, body) => check(label, stripFooter(body) === body, stripFooter(body));
const gives = (label, body, want) => check(label, stripFooter(body) === want, stripFooter(body));

header('stripFooter: the footer at the end comes off');
{
  gives('the form the proxy writes', `What it does.\n\n---\n${FOOTER}`, 'What it does.');
  gives('with a newline after it', `What it does.\n\n---\n${FOOTER}\n`, 'What it does.');
  gives('with blank lines and spaces after it', `What it does.\n\n---\n${FOOTER}  \n\n \n`, 'What it does.');
  gives('with a blank line between the rule and the line', `What it does.\n\n---\n\n${FOOTER}`, 'What it does.');
  gives('CRLF line endings', `What it does.\r\n\r\n---\r\n${FOOTER}\r\n`, 'What it does.');
  gives('CRLF: the lines kept keep theirs', `One.\r\nTwo.\r\n\r\n---\r\n${FOOTER}`, 'One.\r\nTwo.');
  gives('the footer line with no rule above it', `What it does.\n\n${FOOTER}`, 'What it does.');
  gives('the footer line directly under text', `What it does.\n${FOOTER}`, 'What it does.');
  gives('a description that is only the footer', `---\n${FOOTER}`, '');
  gives('a description that is only the footer line', FOOTER, '');
  gives('appended twice', `Text.\n\n---\n${FOOTER}\n\n---\n${FOOTER}`, 'Text.');
  gives('a checklist above it keeps every line',
    `## Checklist\n\n- [x] one\n- [ ] two\n\n---\n${FOOTER}`, '## Checklist\n\n- [x] one\n- [ ] two');
}

header('stripFooter: what is not the footer stays');
{
  gives('a rule of the author\'s above the footer\'s rule stays', `Text.\n\n---\n\n---\n${FOOTER}`, 'Text.\n\n---');
  gives('a heading underline is not the footer\'s rule', `Title\n---\n${FOOTER}`, 'Title\n---');
  gives('a longer rule is the author\'s', `Text.\n\n-----\n${FOOTER}`, 'Text.\n\n-----');
  same('no footer at all', 'What it does.\n\nHow to test.');
  same('no footer, trailing whitespace kept as written', 'What it does.\n\n');
  same('a rule that ends a description', 'What it does.\n\n---');
  same('the footer quoted mid-description', `The proxy appends:\n\n---\n${FOOTER}\n\nand this removes it.`);
  same('the footer inside a code fence that ends the description', `Example:\n\n\`\`\`\n---\n${FOOTER}\n\`\`\``);
  same('the line with words after it', `Text.\n\n---\n${FOOTER} and more`);
  same('the line with words before it', `Text.\n\n---\nNote: ${FOOTER}`);
  same('the line indented', `Text.\n\n---\n  ${FOOTER}`);
  same('the line in an indented code block', `Example:\n\n    ---\n    ${FOOTER}`);
  gives('an indented rule above the line is the author\'s', `Text.\n\n  ---\n${FOOTER}`, 'Text.\n\n  ---');
  same('another letter case', `Text.\n\n---\n${FOOTER.toLowerCase()}`);
  same('another link', `Text.\n\n---\n${FOOTER.replace('claude.ai/code', 'example.com')}`);
  same('a person\'s own sign-off', 'Text.\n\n---\n_Written on a train_');
  same('the empty description', '');
  check('null reads as empty', stripFooter(null) === '');
  check('undefined reads as empty', stripFooter(undefined) === '');
}

header('parseNumbers');
{
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const throws = (raw) => { try { parseNumbers(raw); return false; } catch { return true; } };
  check('one number', eq(parseNumbers('2061'), [2061]));
  check('spaces, commas and newlines', eq(parseNumbers(' 2048, 2050\n2051 ,,2052 '), [2048, 2050, 2051, 2052]));
  check('a number named twice is read once', eq(parseNumbers('7 8 7'), [7, 8]));
  check('empty throws', throws(''));
  check('undefined throws', throws(undefined));
  check('a word throws', throws('2048 all'));
  check('a hash prefix throws', throws('#2048'));
  check('zero throws', throws('0'));
  check('a negative number throws', throws('-3'));
  check('a decimal throws', throws('20.5'));
}

// Runs main() over `pulls` (number -> PR object, or an Error to throw on read)
// and returns { code, reads, writes }.
async function run(pulls, env = {}, { failWrite = new Set() } = {}) {
  const reads = [], writes = [];
  const api = {
    async pull(repo, number) {
      reads.push(number);
      const pr = pulls[number];
      if (pr === undefined) throw new Error('404');
      if (pr instanceof Error) throw pr;
      return pr;
    },
    async setBody(repo, number, body) {
      if (failWrite.has(number)) throw new Error('403');
      writes.push({ repo, number, body });
    },
  };
  const log = console.log, error = console.error;
  console.log = () => {}; console.error = () => {};
  let code;
  try {
    code = await main({ GITHUB_REPOSITORY: 'askalf/dario', ...env }, api);
  } finally {
    console.log = log; console.error = error;
  }
  return { code, reads, writes };
}

const own = (body) => ({ body, head: { repo: { full_name: 'askalf/dario' } } });
const footed = (text) => `${text}\n\n---\n${FOOTER}`;

header('main: one pull request');
{
  let r = await run({ 5: own(footed('Text.')) }, { PR_NUMBERS: '5' });
  check('a footer is written away once', r.code === 0 && r.writes.length === 1, r);
  check('the write names the repository and the PR', r.writes[0]?.repo === 'askalf/dario' && r.writes[0]?.number === 5);
  check('the write is the description without the footer', r.writes[0]?.body === 'Text.');

  r = await run({ 5: own('Text.') }, { PR_NUMBERS: '5' });
  check('no footer: nothing written', r.code === 0 && r.writes.length === 0 && r.reads.length === 1, r);

  r = await run({ 5: own(null) }, { PR_NUMBERS: '5' });
  check('no description at all: nothing written', r.code === 0 && r.writes.length === 0, r);

  r = await run({ 5: { body: footed('Text.'), head: { repo: { full_name: 'someone/dario' } } } }, { PR_NUMBERS: '5' });
  check('a fork PR: nothing written', r.code === 0 && r.writes.length === 0, r);

  r = await run({ 5: { body: footed('Text.'), head: { repo: null } } }, { PR_NUMBERS: '5' });
  check('a PR whose fork is gone: nothing written', r.code === 0 && r.writes.length === 0, r);

  r = await run({ 5: own(footed('Text.')) }, { PR_NUMBERS: '5', DRY_RUN: '1' });
  check('DRY_RUN: nothing written', r.code === 0 && r.writes.length === 0, r);
}

header('main: a sweep');
{
  let r = await run({ 1: own(footed('One.')), 2: own('Two.'), 3: own(footed('Three.')) }, { PR_NUMBERS: '1 2,3' });
  check('each PR is read once', JSON.stringify(r.reads) === '[1,2,3]', r.reads);
  check('only the two with a footer are written', r.code === 0 && r.writes.map((w) => w.number).join() === '1,3', r.writes);

  r = await run({ 1: own(footed('One.')), 3: own(footed('Three.')) }, { PR_NUMBERS: '1 2 3' });
  check('a PR that cannot be read fails the run', r.code === 1, r.code);
  check('and the others are still cleaned', r.writes.map((w) => w.number).join() === '1,3', r.writes);

  r = await run({ 1: own(footed('One.')), 2: own(footed('Two.')) }, { PR_NUMBERS: '1 2' }, { failWrite: new Set([1]) });
  check('a write that fails fails the run', r.code === 1, r.code);
  check('and the next PR is still written', r.writes.map((w) => w.number).join() === '2', r.writes);

  r = await run({ 1: own(footed('One.')) }, { PR_NUMBERS: '1 two' });
  check('a bad number stops before any read', r.code === 1 && r.reads.length === 0 && r.writes.length === 0, r);

  r = await run({ 1: own(footed('One.')) }, {});
  check('no number named fails with nothing read', r.code === 1 && r.reads.length === 0, r);
}

header('the workflow that runs it');
{
  const yml = readFileSync(new URL('../.github/workflows/pr-description-footer.yml', import.meta.url), 'utf8');
  const code = yml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  check('runs when a PR is opened or its description edited',
    /pull_request_target:\n\s+types: \[opened, edited\]/.test(code));
  check('never on plain pull_request, whose fork token cannot write', !/^\s+pull_request:/m.test(code));
  check('can be run by hand over PR numbers', /workflow_dispatch:\n\s+inputs:\n\s+prs:/.test(code));
  check('the event job is for same-repo PRs only',
    code.includes("github.event_name == 'workflow_dispatch' || github.event.pull_request.head.repo.full_name == github.repository"));
  check('the workflow token reads only', /\npermissions:\n  contents: read\n\n/.test(code));
  check('the job alone may edit a PR', /\n    permissions:\n      contents: read\n      pull-requests: write\n/.test(code));
  check('the checkout holds this one script', code.includes('sparse-checkout: scripts/pr-description-footer.mjs'));
  check('the checkout names no ref, so it is the base and never the PR head', !/^\s+ref:/m.test(code));
  check('the checkout leaves no credentials behind', code.includes('persist-credentials: false'));
  check('the numbers reach the script through env',
    code.includes('PR_NUMBERS: ${{ github.event.pull_request.number || inputs.prs }}'));
  const runs = [...code.matchAll(/^\s+run: (.*)$/gm)].map((m) => m[1]);
  check('the one run line is the script, with nothing interpolated',
    runs.length === 1 && runs[0] === 'node scripts/pr-description-footer.mjs', runs);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
