/** What answers on this machine, as the startup banner and `dario doctor` say it. */
import { listActiveCodexAliases } from './codex-accounts.js';
import { listCompatBackends, reachableBackends } from './openai-backend.js';

/** What answers without a Claude login: ChatGPT seats that are not paused, and saved backends a request can reach. */
export async function answersWithoutClaude(): Promise<string[]> {
  const seats = (await listActiveCodexAliases()).length;
  return [
    ...(seats === 0 ? [] : [seats === 1 ? 'your ChatGPT plan' : `your ${seats} ChatGPT seats`]),
    ...reachableBackends(await listCompatBackends()).map((b) => `\`${b.name}\``),
  ];
}

/** The startup line that says what answers here. */
export function answersLine(all: readonly string[]): string {
  if (all.length === 0) return 'Nothing answers here yet: `dario login`, `dario add altman` or `dario backend add`.';
  const list = all.length === 1 ? all[0]! : `${all.slice(0, -1).join(', ')} and ${all.at(-1)!}`;
  const plural = all.length > 1 || /^your \d/.test(list);
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} ${plural ? 'answer' : 'answers'} here.`;
}
