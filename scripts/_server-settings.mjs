/**
 * The per-model settings Claude Code fetches from Anthropic's servers.
 *
 * Claude Code's system prompt for a model is the text built into the binary,
 * changed by settings the server sends for that model and account: switches
 * that leave paragraphs out, a list of paragraphs to remove, paragraphs the
 * server sends itself. The same release can send another prompt the next day
 * because one of them changed. Claude Code keeps the settings it fetched in its
 * global config, under `clientDataCacheSlots`: entries for a model, account and
 * entrypoint, each with the time it was written. A `--print` run, which is how
 * dario captures, uses the `sdk-cli` entry for the model it ran: it fetches a
 * new one when it has none for its release, and between releases it can run
 * with the one it has. The newest such entry for the account Claude Code is
 * logged in to is the one a capture ran with; the config can hold entries of
 * other accounts.
 *
 * The capture records each setting by name, with the JSON type of its value
 * and a fingerprint of it, never the value. The bundle keeps every name seen per
 * family (`_serverSettingNames`), so a name the watch has never seen can be
 * reported, and the settings of its last bake (`_serverSettings`), so a prompt
 * change can be put next to the settings that changed with it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Claude Code's global config: `.claude.json` in CLAUDE_CONFIG_DIR when that is set, else in the home folder. */
export function claudeConfigFile(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(homedir(), '.claude.json');
}

function jsonType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

// Object keys sorted at every level, so the order the server sends them in
// does not change the fingerprint.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The first 12 hex characters of the sha256 of a value's JSON, its object keys sorted. */
export function settingFingerprint(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 12);
}

/**
 * The settings in the newest `sdk-cli` entry for `model` of the account the
 * config is logged in to (`oauthAccount.organizationUuid`, which each entry
 * records as `org`), as `{ at, settings: { name: { type, fingerprint } } }`,
 * names sorted. `at` is the time Claude Code wrote the entry, in milliseconds.
 * Null when the config cannot be read, names no logged-in account, or holds no
 * such entry for it.
 */
export function readServerSettings(model, configFile = claudeConfigFile()) {
  let config;
  try {
    config = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch {
    return null;
  }
  const slots = config?.clientDataCacheSlots;
  const org = config?.oauthAccount?.organizationUuid;
  if (!slots || typeof slots !== 'object' || typeof org !== 'string' || org === '') return null;
  let newest = null;
  for (const slot of Object.values(slots)) {
    if (!slot || slot.model !== model || slot.entrypoint !== 'sdk-cli' || slot.org !== org) continue;
    if (!slot.data || typeof slot.data !== 'object' || Array.isArray(slot.data)) continue;
    if (!newest || (Number(slot.at) || 0) > (Number(newest.at) || 0)) newest = slot;
  }
  if (!newest) return null;
  const settings = {};
  for (const name of Object.keys(newest.data).sort()) {
    settings[name] = { type: jsonType(newest.data[name]), fingerprint: settingFingerprint(newest.data[name]) };
  }
  return { at: Number(newest.at) || 0, settings };
}

/**
 * Per family, the setting names in `captured` that `knownNames` lacks for that
 * family, each with its value type: `{ family: [{ name, type }] }`, families
 * with none left out.
 */
export function unseenByFamily(captured, knownNames) {
  const out = {};
  for (const [family, settings] of Object.entries(captured ?? {})) {
    const seen = new Set((knownNames ?? {})[family] ?? []);
    const names = Object.keys(settings).filter((n) => !seen.has(n)).sort();
    if (names.length > 0) out[family] = names.map((name) => ({ name, type: settings[name].type }));
  }
  return out;
}

/**
 * What a bake writes: `settings`, those it read by family, and for a family not
 * read this time the settings of the bake before; `names`, every name any bake
 * has read for the family. Families sorted. Either is undefined when empty.
 */
export function mergeServerSettings(prevSettings, prevNames, captured) {
  const sorted = (o) => (Object.keys(o).length > 0 ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]])) : undefined);
  const settings = { ...(prevSettings ?? {}), ...(captured ?? {}) };
  const names = {};
  for (const k of new Set([...Object.keys(prevNames ?? {}), ...Object.keys(captured ?? {})])) {
    names[k] = [...new Set([...((prevNames ?? {})[k] ?? []), ...Object.keys((captured ?? {})[k] ?? {})])].sort();
  }
  return { settings: sorted(settings), names: sorted(names) };
}

/** What changed between two recorded settings: names added, names gone, and names whose value changed. */
export function diffServerSettings(before, after) {
  const b = before ?? {};
  const a = after ?? {};
  return {
    added: Object.keys(a).filter((n) => !(n in b)).sort(),
    removed: Object.keys(b).filter((n) => !(n in a)).sort(),
    changed: Object.keys(a).filter((n) => n in b && (a[n].type !== b[n].type || a[n].fingerprint !== b[n].fingerprint)).sort(),
  };
}

/** One notice line per unseen name. The text up to " (" is the line's key, which the watch uses to post a name once. */
export function noticeLines(unseen) {
  const out = [];
  for (const family of Object.keys(unseen).sort()) {
    for (const { name, type } of unseen[family]) out.push(`- \`${family}\` has \`${name}\` (${type})`);
  }
  return out;
}

/**
 * The notice lines still to post: those whose key (the text up to " (") is in
 * no post by `author`. `posts` are `{ author, body }`. Posts by anyone else do
 * not count, so a comment on the issue cannot stop a notice.
 */
export function linesToPost(lines, posts, author) {
  const own = (posts ?? []).filter((p) => p && p.author === author).map((p) => String(p.body ?? ''));
  return lines.filter((line) => {
    const key = line.split(' (')[0];
    return !own.some((body) => body.split('\n').some((l) => l.split(' (')[0] === key));
  });
}

/** The drift summary section: per drifted family, how its server settings differ from those of the last bake. */
export function settingsSummaryLines(families, baked, captured) {
  const lines = ['', '**Server settings since the last bake** (Claude Code fetches these per model; a change here can change the prompt with no release):'];
  for (const family of families) {
    const now = captured[family];
    if (!now) { lines.push(`- \`${family}\`: no settings were read with this capture.`); continue; }
    const then = baked?.[family];
    if (!then) { lines.push(`- \`${family}\`: the last bake recorded no settings. Now: ${Object.keys(now).map((n) => `\`${n}\``).join(', ') || 'none'}.`); continue; }
    const d = diffServerSettings(then, now);
    const parts = [];
    if (d.added.length) parts.push(`added ${d.added.map((n) => `\`${n}\``).join(', ')}`);
    if (d.removed.length) parts.push(`gone ${d.removed.map((n) => `\`${n}\``).join(', ')}`);
    if (d.changed.length) parts.push(`value changed ${d.changed.map((n) => `\`${n}\``).join(', ')}`);
    lines.push(`- \`${family}\`: ${parts.length ? parts.join('; ') : 'the same as at the last bake'}.`);
  }
  return lines;
}
