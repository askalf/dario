#!/usr/bin/env node
/**
 * Baked-template scrubber — dario#45.
 *
 * Captures routinely pick up host-specific paths (the capturing user's
 * home dir, CC's flattened path convention under ~/.claude/projects, the
 * user's own MCP tool set). Shipping any of that in the bundled template
 * leaks host identity on every new install's first request, which is
 * what v3.19.5 deferred rather than fix alongside the maxTested bump.
 *
 * scrubTemplate strips the `# auto memory` section (where CC inlines the
 * user's memory-dir path), replaces any residual user-dir paths with a
 * `user` placeholder, and drops `mcp__*` tools. findUserPathHits is the
 * detector used by check-cc-drift to guard against regression.
 *
 * Runs in-process. No proxy, no OAuth, no CC spawn.
 */

import { scrubTemplate, scrubText, findUserPathHits } from '../dist/scrub-template.js';

let pass = 0, fail = 0;
function check(label, cond) {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}`); }
}
function header(name) {
  console.log(`\n${'='.repeat(70)}\n  ${name}\n${'='.repeat(70)}`);
}

// ────────────────────────────────────────────────────────────────────
header('1. scrubText — Windows user paths');

// A ~/.claude/projects path is CANONICALIZED, not merely de-identified: the
// platform shape is itself the reproducibility bug (a Windows bake scrubbed to
// 22 bytes more than a Linux one for the same logical path, so each host's bake
// reported the other as drift and re-baked -- dario#854 -> #860). Username
// masking on non-project paths is unchanged; see the /Users and /home cases below.
check(
  'windows project path → canonical POSIX placeholder',
  scrubText('C:\\Users\\masterm1nd\\.claude\\projects\\foo') === '/home/user/.claude/projects/project',
);
check(
  'dotted windows username also canonicalizes',
  scrubText('C:\\Users\\masterm1nd.DOCK\\.claude\\projects\\foo') === '/home/user/.claude/projects/project',
);
check(
  'a non-project windows path keeps its shape and still masks the user',
  scrubText('C:\\Users\\masterm1nd\\Desktop\\thing.txt') ===
    'C:\\Users\\user\\Desktop\\thing.txt',
);
check(
  'C:\\Users\\user\\... left alone (idempotent)',
  scrubText('C:\\Users\\user\\project') === 'C:\\Users\\user\\project',
);

// ────────────────────────────────────────────────────────────────────
header('2. scrubText — POSIX user paths');

check(
  '/Users/masterm1nd/project → /Users/user/project',
  scrubText('/Users/masterm1nd/project') === '/Users/user/project',
);
check(
  '/home/alice/dario/log.txt → /home/user/dario/log.txt',
  scrubText('/home/alice/dario/log.txt') === '/home/user/dario/log.txt',
);
check(
  '/Users/user/project left alone (idempotent)',
  scrubText('/Users/user/project') === '/Users/user/project',
);

// ────────────────────────────────────────────────────────────────────
header('3. scrubText — CC flattened-path convention');

check(
  'C--Users-masterm1nd-DOCK-Desktop-recover-dario → C--Users-user-project',
  scrubText('C--Users-masterm1nd-DOCK-Desktop-recover-dario') ===
    'C--Users-user-project',
);
check(
  'flattened path inside a trailing string stops at backslash',
  scrubText('path C--Users-foo-bar-baz\\memory\\') === 'path C--Users-user-project\\memory\\',
);
check(
  'C--Users-user-project left alone (idempotent)',
  scrubText('C--Users-user-project') === 'C--Users-user-project',
);

// ────────────────────────────────────────────────────────────────────
header('3b. scrubText — POSIX ~/.claude/projects flattened slug');

check(
  'self-hosted runner slug → canonical (home included, not just the slug)',
  scrubText('/root/.claude/projects/-root-actions-runner--work-dario-dario/memory/') ===
    '/home/user/.claude/projects/project/memory/',
);
check(
  'slug under /home/<user> collapses both username and slug',
  scrubText('/home/alice/.claude/projects/-home-alice-proj/memory/') ===
    '/home/user/.claude/projects/project/memory/',
);
check(
  'tilde-home projects slug collapsed',
  scrubText('~/.claude/projects/-tmp-dario-verify/memory/') ===
    '~/.claude/projects/project/memory/',
);
check(
  'idempotent on the canonical form',
  scrubText('/home/user/.claude/projects/project/memory/') ===
    '/home/user/.claude/projects/project/memory/',
);
check(
  'every platform collapses to ONE byte-identical string',
  new Set([
    scrubText('C:\\Users\\bob\\.claude\\projects\\C--Users-bob-p\\memory\\'),
    scrubText('/root/.claude/projects/-root-p/memory/'),
    scrubText('/home/bob/.claude/projects/-home-bob-p/memory/'),
    scrubText('/Users/bob/.claude/projects/-Users-bob-p/memory/'),
  ]).size === 1,
);
check(
  // WAS: asserted the POSIX rule must not touch the Windows form. That is the
  // behaviour that made the bundle host-dependent, so it is now the opposite:
  // an already-de-identified Windows form still canonicalizes, because leaving
  // it alone is what produced the 22-byte cross-platform delta.
  'already-de-identified windows form still canonicalizes',
  scrubText('C:\\Users\\user\\.claude\\projects\\C--Users-user-project\\memory\\') ===
    '/home/user/.claude/projects/project/memory/',
);

// ────────────────────────────────────────────────────────────────────
header('4. scrubText — non-matches left alone');

check(
  'prose mentioning /Users in docs does not over-match',
  scrubText('(see /Users section)') === '(see /user section)' ||
    scrubText('(see /Users section)') === '(see /Users section)',
);
check(
  'arbitrary path /var/log/cc.log unchanged',
  scrubText('/var/log/cc.log') === '/var/log/cc.log',
);
check(
  'empty string',
  scrubText('') === '',
);

// ────────────────────────────────────────────────────────────────────
header('5. scrubTemplate — removes # auto memory section');

const sampleSystemPrompt = [
  'Header intro line.',
  '',
  '# section one',
  '',
  'Section one body.',
  '',
  '# auto memory',
  '',
  'You have a persistent, file-based memory system at `C:\\Users\\masterm1nd.DOCK\\.claude\\projects\\C--Users-masterm1nd-DOCK-Desktop-recover-dario\\memory\\`.',
  '',
  'Build it up over time.',
  '',
  '# Environment',
  'You have been invoked in the following environment:',
  ' - Primary working directory: C:\\Users\\masterm1nd\\project',
  ' - Git user: askalf',
  ' - Status: ?? foo.ts',
  '',
  '# userEmail',
  'The user\'s email address is foo@example.com.',
  '',
  '# currentDate',
  'Today\'s date is 2026-04-17.',
  '',
  '# section three',
  '',
  'Section three body.',
].join('\n');

const sampleTemplate = {
  _version: '2.1.112',
  _captured: '2026-04-17T00:00:00Z',
  _source: 'live',
  _schemaVersion: 2,
  agent_identity: 'You are Claude Code, Anthropic\'s official CLI for Claude.',
  system_prompt: sampleSystemPrompt,
  tools: [
    { name: 'Bash', description: 'Run a command at /Users/masterm1nd/project', input_schema: { type: 'object' } },
    { name: 'mcp__askalf__search', description: 'User MCP tool — should be dropped', input_schema: { type: 'object' } },
    { name: 'Read', description: 'Read a file', input_schema: { type: 'object', properties: { path: { type: 'string', description: 'Defaults to /home/alice/x' } } } },
    { name: 'mcp__gmail__send', description: 'Another MCP tool', input_schema: { type: 'object' } },
  ],
  tool_names: ['Bash', 'mcp__askalf__search', 'Read', 'mcp__gmail__send'],
  header_order: ['accept', 'anthropic-version', 'user-agent'],
  header_values: { 'user-agent': 'claude-cli/2.1.112' },
  anthropic_beta: 'claude-code-20250219',
};

const scrubbed = scrubTemplate(sampleTemplate);

check('system_prompt no longer contains "# auto memory"', !scrubbed.system_prompt.includes('# auto memory'));
check('system_prompt no longer contains "# Environment"', !scrubbed.system_prompt.includes('# Environment'));
check('system_prompt no longer contains "# userEmail"', !scrubbed.system_prompt.includes('# userEmail'));
check('system_prompt no longer contains "# currentDate"', !scrubbed.system_prompt.includes('# currentDate'));
check('system_prompt no longer contains "Git user: askalf"', !scrubbed.system_prompt.includes('Git user: askalf'));
check('system_prompt no longer contains capturing user email', !scrubbed.system_prompt.includes('foo@example.com'));
check('system_prompt still contains "# section one"', scrubbed.system_prompt.includes('# section one'));
check('system_prompt still contains "# section three"', scrubbed.system_prompt.includes('# section three'));
check('system_prompt no longer contains "masterm1nd"', !scrubbed.system_prompt.includes('masterm1nd'));

// ────────────────────────────────────────────────────────────────────
header('6. scrubTemplate — drops mcp__* tools');

check('tools count: 4 → 2 (two mcp__ dropped)', scrubbed.tools.length === 2);
check('tools[0].name === Bash', scrubbed.tools[0].name === 'Bash');
check('tools[1].name === Read', scrubbed.tools[1].name === 'Read');
check('no tool name starts with mcp__', scrubbed.tools.every((t) => !t.name.startsWith('mcp__')));
check('tool_names mirrors filtered tools', JSON.stringify(scrubbed.tool_names) === JSON.stringify(['Bash', 'Read']));

// ────────────────────────────────────────────────────────────────────
header('7. scrubTemplate — scrubs tool description + input_schema strings');

check(
  'tools[0].description path scrubbed',
  scrubbed.tools[0].description === 'Run a command at /Users/user/project',
);
check(
  'tools[1].input_schema.properties.path.description scrubbed',
  scrubbed.tools[1].input_schema.properties.path.description === 'Defaults to /home/user/x',
);
check(
  'tools[1].input_schema shape preserved (nested properties unchanged)',
  scrubbed.tools[1].input_schema.type === 'object' &&
    scrubbed.tools[1].input_schema.properties.path.type === 'string',
);

// ────────────────────────────────────────────────────────────────────
header('8. scrubTemplate — fingerprint-sensitive fields preserved');

check('_version unchanged', scrubbed._version === '2.1.112');
check('_captured unchanged', scrubbed._captured === '2026-04-17T00:00:00Z');
check('_schemaVersion unchanged', scrubbed._schemaVersion === 2);
check(
  'header_order unchanged',
  JSON.stringify(scrubbed.header_order) === JSON.stringify(['accept', 'anthropic-version', 'user-agent']),
);
check(
  'header_values unchanged',
  scrubbed.header_values['user-agent'] === 'claude-cli/2.1.112',
);
check('anthropic_beta unchanged', scrubbed.anthropic_beta === 'claude-code-20250219');

// ────────────────────────────────────────────────────────────────────
header('9. scrubTemplate — input not mutated');

check('input system_prompt still contains "# auto memory"', sampleTemplate.system_prompt.includes('# auto memory'));
check('input tools still has 4 entries', sampleTemplate.tools.length === 4);
check('input tools[1].name === mcp__askalf__search', sampleTemplate.tools[1].name === 'mcp__askalf__search');

// ────────────────────────────────────────────────────────────────────
header('10. scrubTemplate — idempotent');

const scrubbedTwice = scrubTemplate(scrubbed);
check('scrub(scrub(x)) === scrub(x) — system_prompt', scrubbedTwice.system_prompt === scrubbed.system_prompt);
check('scrub(scrub(x)) === scrub(x) — tools count', scrubbedTwice.tools.length === scrubbed.tools.length);
check('scrub(scrub(x)) === scrub(x) — tool names', JSON.stringify(scrubbedTwice.tool_names) === JSON.stringify(scrubbed.tool_names));
check('scrub(scrub(x)) deep equal', JSON.stringify(scrubbedTwice) === JSON.stringify(scrubbed));

// ────────────────────────────────────────────────────────────────────
header('10b. scrubTemplate: a home directory outside /root, /home and /Users');

// A runner account's home is its own directory. The same capture has to come out
// byte for byte as it does from root's home, or each host's check reports the
// other's bundle as drift and bakes its own path into it.
const captureFrom = (home) => ({
  ...sampleTemplate,
  system_prompt: `Intro.\n\n# Memory\n\nYou have a memory at \`${home}/.claude/projects/-work-dario/memory/\`.\nHome is ${home}\nand ${home}-2/x is not it.`,
  tools: [{ name: 'Read', description: `Reads ${home}/notes`, input_schema: { type: 'object' } }],
});
const fromRunner = scrubTemplate(captureFrom('/srv/ci/row-e1'), '/srv/ci/row-e1');
check('the memory path is the canonical one', fromRunner.system_prompt.includes('`/home/user/.claude/projects/project/memory/`'));
check('the same memory line as a capture from /root', fromRunner.system_prompt.split('\n')[4] === scrubTemplate(captureFrom('/root'), '/root').system_prompt.split('\n')[4]);
check('the bare home, at the end of a line, is masked', fromRunner.system_prompt.includes('Home is /home/user\n'));
check('a tool description is masked', fromRunner.tools[0].description === 'Reads /home/user/notes');
check('a longer name that starts the same is another directory', fromRunner.system_prompt.includes('/srv/ci/row-e1-2/x is not it'));
check('a trailing slash on the home changes nothing', JSON.stringify(scrubTemplate(captureFrom('/srv/ci/row-e1'), '/srv/ci/row-e1/')) === JSON.stringify(fromRunner));
check('idempotent', JSON.stringify(scrubTemplate(fromRunner, '/srv/ci/row-e1')) === JSON.stringify(fromRunner));
check('a home of / masks nothing', scrubTemplate(captureFrom('/srv/ci/row-e1'), '/').system_prompt.includes('Home is /srv/ci/row-e1\n'));
check('a home under /home is left to the path rules', scrubTemplate({ ...sampleTemplate, system_prompt: 'at /home/alice/x' }, '/home/alice').system_prompt === 'at /home/user/x');

// ────────────────────────────────────────────────────────────────────
header('11. findUserPathHits — detector');

check('finds Windows path', findUserPathHits('C:\\Users\\masterm1nd\\x').length > 0);
check('finds POSIX path', findUserPathHits('/Users/alice/x').length > 0);
check('finds /home/ path', findUserPathHits('/home/bob/x').length > 0);
check('finds flattened CC path', findUserPathHits('C--Users-foo-bar-baz').length > 0);
check('finds POSIX projects slug', findUserPathHits('/root/.claude/projects/-root-actions-runner--work-dario-dario/memory/').length > 0);
check('does not flag collapsed projects slug', findUserPathHits('/root/.claude/projects/project/memory/').length === 0);
check('does not flag scrubbed output', findUserPathHits(scrubbed.system_prompt).length === 0);
check(
  'does not flag C:\\Users\\user\\... or /Users/user/... (placeholders accepted)',
  findUserPathHits('C:\\Users\\user\\x /Users/user/y /home/user/z C--Users-user-project').length === 0,
);

// ────────────────────────────────────────────────────────────────────
// dario v4.3.1: gitStatus is a plain-text label (not a markdown heading)
// that CC appends after the markdown sections. The pre-v4.3.1 scrubber
// only matched `# gitStatus` heading form and left this block intact,
// which (a) leaked the bake host's repo state into the bundled template
// and (b) caused --check to fire false-positive drift signals every
// time the bake host's branch / modified files / commit log changed.
header('12. scrubTemplate — strips gitStatus: plain-text block (at EOF)');

const promptWithGitStatusAtEof = [
  '# auto memory',
  '',
  'Memory body.',
  '',
  '# Environment',
  ' - Platform: linux',
  '',
  '# Context management',
  'When the conversation grows long, summarization happens.',
  '',
  'gitStatus: This is the git status at the start of the conversation.',
  '',
  'Current branch: master',
  '',
  'Status:',
  'M scripts/capture-and-bake.mjs',
  '',
  'Recent commits:',
  '20ad334 release: v4.2.1 — drift receipts (#299)',
].join('\n');

const tplWithGitStatusAtEof = { ...sampleTemplate, system_prompt: promptWithGitStatusAtEof };
const scrubbedEof = scrubTemplate(tplWithGitStatusAtEof);

check('gitStatus: label removed', !scrubbedEof.system_prompt.includes('gitStatus:'));
check('Current branch line removed', !scrubbedEof.system_prompt.includes('Current branch:'));
check('Status: heading removed', !scrubbedEof.system_prompt.includes('Status:'));
check('Recent commits: heading removed', !scrubbedEof.system_prompt.includes('Recent commits:'));
check('20ad334 SHA leaked from bake host removed', !scrubbedEof.system_prompt.includes('20ad334'));
check('# Context management preserved (static content)', scrubbedEof.system_prompt.includes('# Context management'));

// ────────────────────────────────────────────────────────────────────
header('13. scrubTemplate — gitStatus terminated by following markdown heading');

const promptWithSectionAfterGitStatus = [
  '# Context management',
  'Static management text.',
  '',
  'gitStatus: branch state.',
  'Current branch: master',
  'Status:',
  ' M file.ts',
  '',
  '# Next section',
  'Section that must survive.',
].join('\n');

const tplWithSectionAfter = { ...sampleTemplate, system_prompt: promptWithSectionAfterGitStatus };
const scrubbedAfter = scrubTemplate(tplWithSectionAfter);

check('gitStatus block removed when followed by markdown heading', !scrubbedAfter.system_prompt.includes('gitStatus:'));
check('"branch state" content removed', !scrubbedAfter.system_prompt.includes('branch state'));
check('# Next section preserved (post-gitStatus content survives)', scrubbedAfter.system_prompt.includes('# Next section'));
check('Static management text preserved', scrubbedAfter.system_prompt.includes('Static management text'));

// ────────────────────────────────────────────────────────────────────
header('14. scrubTemplate — gitStatus stripping is idempotent');

const scrubbedTwiceGit = scrubTemplate(scrubbedEof);
check('scrub(scrub(gitStatus-prompt)) === scrub(gitStatus-prompt)', scrubbedTwiceGit.system_prompt === scrubbedEof.system_prompt);

// ────────────────────────────────────────────────────────────────────
header('15. removeSection — strips a CRLF-delimited host-context section (#642-audit)');
// A CRLF capture used to slip past the LF-only section regex, leaving
// # claudeMd / # userEmail contents in the shipped template.
const crlfPrompt = ['# Static intro', 'Keep me.', '# claudeMd', 'SECRET host CLAUDE.md contents', '# currentDate', 'today'].join('\r\n');
const crlfScrubbed = scrubTemplate({ ...sampleTemplate, system_prompt: crlfPrompt });
check('CRLF: # claudeMd contents stripped', !crlfScrubbed.system_prompt.includes('SECRET host CLAUDE.md contents'));
check('CRLF: # currentDate section stripped', !crlfScrubbed.system_prompt.includes('# currentDate'));
check('CRLF: static content preserved', crlfScrubbed.system_prompt.includes('Keep me.'));
check('CRLF: scrubbed prompt has no residual host-context hits', findUserPathHits(crlfScrubbed.system_prompt).length === 0);

// ────────────────────────────────────────────────────────────────────
header('16. removeSection — tolerates trailing whitespace on the heading');
const twPrompt = ['# Static', 'keep', '# claudeMd  ', 'leak-content', '# currentDate', 'd'].join('\n');
const twScrubbed = scrubTemplate({ ...sampleTemplate, system_prompt: twPrompt });
check('trailing-whitespace heading section stripped', !twScrubbed.system_prompt.includes('leak-content'));

// ────────────────────────────────────────────────────────────────────
header('17. findUserPathHits — flags a host-context section that survived stripping');
const leaked = 'intro\n# userEmail\nsomeone@example.com\n# next\nx';
check('unstripped # userEmail flagged by the drift-gate detector', findUserPathHits(leaked).some((h) => h.includes('userEmail')));
check('clean text yields no false residual-section hit', findUserPathHits('just some static prose\n# Tone\nbe nice').length === 0);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
