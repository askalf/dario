/**
 * OpenAI-compatible provider presets, in one table: the source for the
 * compatible model prefixes, the base URL a preset saves, the /v1/models
 * catalog, the bare-name model shorthand and the examples `dario backend add`
 * prints.
 * Not everything about a provider lives here: see docs/routing.md, "Adding a
 * provider", for what stays outside it.
 *
 * A preset is saved as an OpenAI-compatible backend (`dario backend add <name>
 * --key=...`, src/openai-backend.ts), beside any others. What a preset can
 * carry, and what reads it:
 *
 *   name           the `dario backend add <name>` name and the `<name>:<model>`
 *                  prefix (parseProviderPrefix in src/proxy.ts). Which saved backend
 *                  the prefix reaches is decided in one place, backendForPrefix in
 *                  src/openai-backend.ts.
 *   prefixAliases  prefixes that name no provider. They reach the only backend saved, or
 *                  one saved under that very name.
 *   baseUrl        what `dario backend add <name>` saves when no --base-url is
 *                  given (defaultBackendBaseUrl). Without one the name saves
 *                  OpenAI's URL, as any unlisted name does, and the command
 *                  warns that it did (UNLISTED_BASE_URL below).
 *   endpoint       the provider's own base URL, for a preset without `baseUrl`: a backend
 *                  saved with it is that provider under any name (presetNameOf). It is not
 *                  what `backend add` saves.
 *   regions        more `backend add` names for the same provider at another
 *                  endpoint (minimax-cn). A region name is not a prefix.
 *   catalog        models a direct endpoint of this provider serves: listed in
 *                  /v1/models with `owner` as owned_by, routed bare when they
 *                  match `bareModel`, and, with `shorthand`, the bare model
 *                  `<name>` selects the first. The catalog applies only when the
 *                  saved base URL is the preset's baseUrl, a region's, or one in
 *                  `alsoDirect`: a custom gateway keeps its own model ids.
 *   example        the line `dario backend add` prints for this preset in its usage.
 *
 * Accounts that sign in rather than take an API key (Codex, Grok, Antigravity)
 * are routes of their own and are not presets. test/backend-presets.mjs pins
 * the results of this table and checks every entry; docs/routing.md#adding-a-provider
 * says how to add one.
 */

export type ProviderRoute = 'openai' | 'claude' | 'codex';

export interface PresetCatalog {
  readonly models: readonly string[];
  readonly owner: string;
  readonly bareModel?: RegExp;
  readonly shorthand?: boolean;
  readonly alsoDirect?: readonly string[];
}

export interface BackendPreset {
  readonly name: string;
  readonly prefixAliases?: readonly string[];
  readonly baseUrl?: string;
  readonly endpoint?: string;
  readonly regions?: readonly { readonly name: string; readonly baseUrl: string }[];
  readonly catalog?: PresetCatalog;
  readonly example?: string;
}

export const BACKEND_PRESETS: readonly BackendPreset[] = [
  {
    name: 'openai',
    // Generic names: whichever backend is saved, while it is the only one.
    prefixAliases: ['compat', 'local'],
    baseUrl: 'https://api.openai.com/v1',
    example: 'dario backend add openai --key=sk-proj-...',
  },
  {
    name: 'groq',
    endpoint: 'https://api.groq.com/openai/v1',
    example: 'dario backend add groq   --key=gsk_... --base-url=https://api.groq.com/openai/v1',
  },
  {
    name: 'openrouter',
    endpoint: 'https://openrouter.ai/api/v1',
    example: 'dario backend add openrouter --key=sk-or-... --base-url=https://openrouter.ai/api/v1',
  },
  {
    name: 'minimax',
    baseUrl: 'https://api.minimax.io/v1',
    regions: [{ name: 'minimax-cn', baseUrl: 'https://api.minimax.cn/v1' }],
    catalog: {
      models: ['MiniMax-M3.1-Flash', 'MiniMax-M4', 'MiniMax-M3'],
      owner: 'minimax',
      // Saved legacy ids (MiniMax-M2.7) route bare too.
      bareModel: /^MiniMax-M/i,
      shorthand: true,
      alsoDirect: ['https://api.minimaxi.com/v1'],
    },
    example: 'dario backend add minimax --key=<api-key>  (global; minimax-cn for China)',
  },
  {
    name: 'aimlapi',
    baseUrl: 'https://api.aimlapi.com/v1',
    example: 'dario backend add aimlapi --key=<api-key>  (AI/ML API, https://api.aimlapi.com/v1)',
  },
];

/** Prefixes that are not compatible-backend presets: the Claude pool and the Codex engine. */
export const CORE_PREFIXES: Readonly<Record<string, ProviderRoute>> = {
  codex: 'codex',
  chatgpt: 'codex',
  claude: 'claude',
  anthropic: 'claude',
};

/** Every recognised `<prefix>:` and the route it forces. Read with Object.hasOwn. */
export const PROVIDER_PREFIXES: Readonly<Record<string, ProviderRoute>> = (() => {
  const out: Record<string, ProviderRoute> = {};
  for (const preset of BACKEND_PRESETS) {
    for (const name of [preset.name, ...(preset.prefixAliases ?? [])]) out[name] = 'openai';
  }
  return Object.freeze({ ...out, ...CORE_PREFIXES });
})();

/**
 * What `dario backend add <name>` saves, without --base-url, for a name that has no base URL
 * of its own: OpenAI's. A key for any other provider is then sent to OpenAI's host.
 *
 * @deprecated The default goes in the next major release, where such a name needs --base-url.
 * Until then the command still saves this URL and warns that it did (src/cli.ts).
 */
export const UNLISTED_BASE_URL = 'https://api.openai.com/v1';

/** The base URL a name has of its own, a preset's or a region's, or null when it has none. */
export function ownBaseUrl(name: string): string | null {
  const n = name.toLowerCase();
  for (const preset of BACKEND_PRESETS) {
    if (preset.name === n && preset.baseUrl) return preset.baseUrl;
    const region = preset.regions?.find((r) => r.name === n);
    if (region) return region.baseUrl;
  }
  return null;
}

/** The base URL `dario backend add <name>` saves when no --base-url is given. */
export function presetBaseUrl(name: string): string {
  return ownBaseUrl(name) ?? UNLISTED_BASE_URL;
}

/**
 * Names whose `<name>:` prefix dario answers itself: the Claude pool, ChatGPT seats, a Grok or
 * Antigravity account, and the fallback chain's credits rung. A backend saved under one of them
 * is not reached by that prefix.
 */
export const RESERVED_PREFIXES: ReadonlySet<string> = new Set([...Object.keys(CORE_PREFIXES), 'grok', 'xai', 'antigravity', 'credits']);

/**
 * The preset a saved backend belongs to, or null: the one its name is (a region's name included),
 * else the one whose endpoint its base URL is. The name decides first, so a backend saved as
 * `groq` is never taken for OpenAI because OpenAI's URL was saved with it.
 */
export function presetNameOf(name: string, baseUrl: string): string | null {
  const n = name.toLowerCase();
  const byName = BACKEND_PRESETS.find((p) => p.name === n || p.regions?.some((r) => r.name === n));
  if (byName) return byName.name;
  const url = baseUrl.replace(/\/$/, '');
  return BACKEND_PRESETS.find((p) => directUrls(p).includes(url))?.name ?? null;
}

/** The usage line of the preset with this name, for a preset that prints one. */
export function presetExample(name: string): string | null {
  const n = name.toLowerCase();
  return BACKEND_PRESETS.find((p) => p.name === n)?.example ?? null;
}

/** Every base URL that is this preset's own endpoint. */
function directUrls(preset: BackendPreset): string[] {
  return [...[preset.baseUrl, preset.endpoint].filter((u) => u !== undefined), ...(preset.regions ?? []).map((r) => r.baseUrl), ...(preset.catalog?.alsoDirect ?? [])];
}

/** The preset whose catalog a saved base URL carries, or null for any other endpoint. */
export function catalogPresetForUrl(baseUrl: string): (BackendPreset & { catalog: PresetCatalog }) | null {
  const url = baseUrl.replace(/\/$/, '');
  for (const preset of BACKEND_PRESETS) {
    if (preset.catalog && directUrls(preset).includes(url)) return preset as BackendPreset & { catalog: PresetCatalog };
  }
  return null;
}

/** Presets whose bare name is a model shorthand, keyed by that name. */
export const SHORTHAND_PRESETS: ReadonlyMap<string, BackendPreset & { catalog: PresetCatalog }> = new Map(
  BACKEND_PRESETS.filter((p) => p.catalog?.shorthand).map((p) => [p.name, p as BackendPreset & { catalog: PresetCatalog }]),
);

/** The usage lines `dario backend add` prints, in table order. */
export function presetExamples(): string[] {
  return BACKEND_PRESETS.flatMap((p) => (p.example ? [p.example] : []));
}
