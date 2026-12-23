// betaForModel on a fixed removal table, for the tests that assert whole headers.
//
// The wire-drift watcher edits the repository's table (src/beta-family-drops.ts)
// and runs beta-matrix.mjs and fable-beta.mjs on the result, so a flag it takes
// off must not fail an expectation there. The live re-check judges the edited
// table; beta-matrix.mjs checks that it still holds every removal below.
import { betaForModel as betaForModelWith } from '../../dist/proxy.js';

export const DROPS = {
  haiku: ['mid-conversation-system-2026-04-07', 'mid-conversation-tool-changes-2026-07-01', 'inline-tools-2026-09-15', 'effort-2025-11-24', 'afk-mode-2026-01-31', 'dangerous-tool-use-2026-09-03'],
  sonnet: ['mid-conversation-tool-changes-2026-07-01', 'inline-tools-2026-09-15'],
  'sonnet-4': ['mid-conversation-system-2026-04-07'],
};

export const betaForModel = (base, model, skipContext1m = false) => betaForModelWith(base, model, skipContext1m, DROPS);
