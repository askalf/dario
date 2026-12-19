/**
 * The per-model settings Claude Code fetches from Anthropic's servers.
 *
 * Claude Code's system prompt for a model is the text built into the binary,
 * changed by settings the server sends for that model and account: switches
 * that leave paragraphs out, a list of paragraphs to remove, paragraphs the
 * server sends itself. Claude Code keeps the settings it fetched in its global
 * config, under `clientDataCacheSlots`: entries for a model, account and
 * entrypoint (`cli` for an interactive session, `sdk-cli` for a `--print`
 * run), each with the time it was written.
 *
 * Settings are handled by name, with the JSON type of the value and a
 * fingerprint of it, never the value. The template bake records the settings
 * the latest capture of each family read (`_serverSettings`) and every name it has seen
 * per family (`_serverSettingNames`); `dario doctor` compares the settings
 * Claude Code fetched on this machine with those.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface SettingShape {
  type: string;
  fingerprint: string;
}

export interface ServerSettingsRead {
  /** When Claude Code wrote the entry, in milliseconds. */
  at: number;
  settings: Record<string, SettingShape>;
}

/** Claude Code's global config: `.claude.json` in CLAUDE_CONFIG_DIR when that is set, else in the home folder. */
export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env): string {
  return env['CLAUDE_CONFIG_DIR'] ? join(env['CLAUDE_CONFIG_DIR'], '.claude.json') : join(homedir(), '.claude.json');
}

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

// Object keys sorted at every level, so the order the server sends them in
// does not change the fingerprint.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The first 12 hex characters of the sha256 of a value's JSON, its object keys sorted. */
export function settingFingerprint(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 12);
}

/**
 * The settings in the newest entry for `model` of the account the config is
 * logged in to (`oauthAccount.organizationUuid`, which each entry records as
 * `org`), names sorted. With `entrypoint`, only entries of that entrypoint
 * count. Null when the config cannot be read, names no logged-in account, or
 * holds no such entry for it.
 */
export function readServerSettings(
  model: string,
  configFile: string = claudeConfigFile(),
  options: { entrypoint?: string } = {},
): ServerSettingsRead | null {
  let config: any;
  try {
    config = JSON.parse(readFileSync(configFile, 'utf8'));
  } catch {
    return null;
  }
  const slots = config?.clientDataCacheSlots;
  const org = config?.oauthAccount?.organizationUuid;
  if (!slots || typeof slots !== 'object' || typeof org !== 'string' || org === '') return null;
  let newest: any = null;
  for (const slot of Object.values(slots) as any[]) {
    if (!slot || slot.model !== model || slot.org !== org) continue;
    if (options.entrypoint !== undefined && slot.entrypoint !== options.entrypoint) continue;
    if (!slot.data || typeof slot.data !== 'object' || Array.isArray(slot.data)) continue;
    if (!newest || (Number(slot.at) || 0) > (Number(newest.at) || 0)) newest = slot;
  }
  if (!newest) return null;
  const settings: Record<string, SettingShape> = {};
  for (const name of Object.keys(newest.data).sort()) {
    settings[name] = { type: jsonType(newest.data[name]), fingerprint: settingFingerprint(newest.data[name]) };
  }
  return { at: Number(newest.at) || 0, settings };
}

export interface SettingsDifference {
  /** Names here that the baked settings lack; `unseen` when no bake has recorded the name for this family. */
  added: Array<{ name: string; unseen: boolean }>;
  /** Baked names missing here. */
  removed: string[];
  /** Names in both whose value type or fingerprint differs. */
  changed: string[];
}

/** How `local` differs from `baked`, every list sorted. `seenNames` is the family's `_serverSettingNames`. */
export function compareServerSettings(
  baked: Record<string, SettingShape>,
  local: Record<string, SettingShape>,
  seenNames: readonly string[] = [],
): SettingsDifference {
  const seen = new Set(seenNames);
  // Own keys only: a setting named like an Object.prototype member is still a name.
  const has = (o: object, n: string) => Object.prototype.hasOwnProperty.call(o, n);
  const added = Object.keys(local).filter((n) => !has(baked, n)).sort().map((name) => ({ name, unseen: !seen.has(name) }));
  const removed = Object.keys(baked).filter((n) => !has(local, n)).sort();
  const changed = Object.keys(local)
    .filter((n) => has(baked, n) && (baked[n].type !== local[n].type || baked[n].fingerprint !== local[n].fingerprint))
    .sort();
  return { added, removed, changed };
}

export function isSameSettings(d: SettingsDifference): boolean {
  return d.added.length === 0 && d.removed.length === 0 && d.changed.length === 0;
}
