import {
  codexAccountNeedsRefresh, codexCooldownRemainingMs, codexStickyAliasFor, CodexCredentialsUnavailableError,
  getFreshCodexAccount, listCodexAccountAliases, loadAllCodexAccounts, loadCodexAccount, orderCodexSeats, type CodexAccountCredentials,
} from './codex-accounts.js';
import { cachedCodexCatalog, getCodexModelSlugs, isCodexModel, prewarmCodexCatalog } from './codex-backend.js';
import { sameCodexRouteLogin } from './codex-identity.js';
import { parseEffortSuffix } from './effort.js';

export const CODEX_ROUTE_ATTEMPTS = 3;

interface CatalogSeat {
  account: CodexAccountCredentials;
  slugs: readonly string[];
  loaded?: CodexAccountCredentials;
  unavailable?: CodexCredentialsUnavailableError;
}

export interface CodexRoute {
  owned: boolean;
  catalog: readonly string[];
  seat?: CatalogSeat;
  creds?: CodexAccountCredentials;
  unavailable?: CodexCredentialsUnavailableError;
  retryAfterMs?: number;
  ownershipUnknown?: boolean;
  pinNoFit?: boolean;
  fromOrder: boolean;
  bound: string | null;
  pinned: boolean;
  warmAliases: ReadonlySet<string>;
}

async function loadCredentials(seat: CatalogSeat): Promise<CatalogSeat> {
  if (seat.loaded || seat.unavailable) return seat;
  try {
    return { ...seat, loaded: await getFreshCodexAccount(seat.account) };
  } catch (err) {
    if (!(err instanceof CodexCredentialsUnavailableError)) throw err;
    return { ...seat, unavailable: err };
  }
}

async function discoverCatalog(account: CodexAccountCredentials): Promise<CatalogSeat> {
  const { slugs, current } = cachedCodexCatalog(account);
  const seat = { account, slugs };
  if (current || codexCooldownRemainingMs(account.alias) > 0) return seat;
  const loaded = await loadCredentials(seat);
  return loaded.loaded
    ? { ...loaded, account: loaded.loaded, slugs: await getCodexModelSlugs(loaded.loaded) }
    : loaded;
}

export async function currentCodexDispatchCredentials(expected: CodexAccountCredentials): Promise<CodexAccountCredentials | null> {
  const current = await loadCodexAccount(expected.alias);
  return current && sameCodexRouteLogin(expected, current) && !codexAccountNeedsRefresh(current) ? current : null;
}

function changedGrant(seat: CatalogSeat): boolean {
  return seat.loaded !== undefined && !sameCodexRouteLogin(seat.account, seat.loaded);
}

export function codexWireModel(model: string, slugs: readonly string[]) {
  if (isCodexModel(model, slugs)) return { model };
  const base = parseEffortSuffix(model);
  return base.effort && isCodexModel(base.model, slugs) ? base : { model };
}

function modelRank(model: string, slugs: readonly string[]): number {
  if (isCodexModel(model, slugs)) return 2;
  return codexWireModel(model, slugs).effort ? 1 : 0;
}

export async function resolveCodexRoute(
  model: string,
  stickyKey: string | null,
  explicit: boolean,
): Promise<CodexRoute | null> {
  const accounts = orderCodexSeats(await loadAllCodexAccounts());
  const bound = codexStickyAliasFor(stickyKey);
  const pinned = accounts.find(({ alias }) => alias === process.env.DARIO_CODEX_ACCOUNT);
  const warmAliases = new Set(accounts.filter((seat) => cachedCodexCatalog(seat).current).map(({ alias }) => alias));
  const preferred = pinned ?? accounts.find(({ alias }) => alias === bound && !codexCooldownRemainingMs(alias))
    ?? accounts.find(({ alias }) => !codexCooldownRemainingMs(alias));
  const missing = accounts.filter((seat) => !warmAliases.has(seat.alias) && !codexCooldownRemainingMs(seat.alias));
  const settlesRoute = (seat: CodexAccountCredentials, slugs: readonly string[]): boolean => {
    const rank = modelRank(model, slugs);
    return rank === 2 || (rank > 0 && (seat.alias === bound || seat.alias === pinned?.alias));
  };
  const preferredReady = preferred && warmAliases.has(preferred.alias) && settlesRoute(preferred, cachedCodexCatalog(preferred).slugs);
  if (!preferredReady) {
    for (const seat of missing) {
      if (seat.alias !== preferred?.alias) prewarmCodexCatalog(seat);
    }
  }
  const primary = preferred && await discoverCatalog(preferred);
  const ready = primary && settlesRoute(primary.account, primary.slugs) && !codexCooldownRemainingMs(primary.account.alias)
    ? await loadCredentials(primary)
    : undefined;
  if (ready && changedGrant(ready)) return null;
  const others = accounts.filter((seat) => seat.alias !== preferred?.alias);
  let peers: CatalogSeat[];
  if (ready?.loaded && !codexCooldownRemainingMs(ready.account.alias)) {
    for (const seat of missing) {
      if (seat.alias !== preferred?.alias) prewarmCodexCatalog(seat);
    }
    peers = others.map((account) => ({ account, slugs: cachedCodexCatalog(account).slugs }));
  } else {
    peers = await Promise.all(others.map(discoverCatalog));
  }
  const byAlias = new Map(peers.map((seat) => [seat.account.alias, seat]));
  if (primary) byAlias.set(primary.account.alias, ready ?? primary);
  const seats = accounts.map(({ alias }) => byAlias.get(alias)!);
  const catalog = [...new Set(seats.flatMap(({ slugs }) => slugs))];
  const owned = seats.length > 0 && (explicit || modelRank(model, catalog) > 0);
  const route = { owned, catalog, bound, warmAliases, pinned: pinned !== undefined, fromOrder: false };
  if (!owned) {
    const aliases = await listCodexAccountAliases();
    const reread = await Promise.all(aliases.map((alias) => loadCodexAccount(alias)));
    const current = reread.filter((account) => account !== null);
    const snapshot = new Map(seats.map(({ account }) => [account.alias, account]));
    if (current.length !== snapshot.size || current.some((account) => {
      const consulted = snapshot.get(account.alias);
      return !consulted || !sameCodexRouteLogin(consulted, account);
    })) return null;
    const catalogs = seats.map(({ account }) => cachedCodexCatalog(account));
    if (catalogs.some(({ slugs }) => modelRank(model, slugs) > 0)) return null;
    return {
      ...route,
      seat: primary ?? seats[0],
      ownershipUnknown: current.length !== aliases.length || catalogs.some(({ authoritative }) => !authoritative),
    };
  }

  const pin = pinned && byAlias.get(pinned.alias);
  const matching = seats.filter(({ slugs }) => modelRank(model, slugs) > 0);
  if (pin && modelRank(model, pin.slugs) === 0 && matching.length > 0) {
    const current = await loadCodexAccount(pin.account.alias);
    if (!current || !sameCodexRouteLogin(pin.account, current)) return null;
    const { authoritative } = cachedCodexCatalog(current);
    return { ...route, seat: pin, pinNoFit: authoritative, ownershipUnknown: !authoritative };
  }
  const eligible = pin ? [pin] : matching.length > 0 ? matching : seats;
  const ordered = [...eligible].sort((a, b) => Number(b.account.alias === bound) - Number(a.account.alias === bound)
      || modelRank(model, b.slugs) - modelRank(model, a.slugs));
  let unavailable: CodexRoute | undefined;
  let cooling: CodexRoute | undefined;
  for (const seat of ordered) {
    const retryAfterMs = codexCooldownRemainingMs(seat.account.alias);
    if (retryAfterMs > 0) {
      if (!cooling?.retryAfterMs || retryAfterMs < cooling.retryAfterMs) {
        cooling = { ...route, seat, retryAfterMs };
      }
      continue;
    }
    const loaded = await loadCredentials(seat);
    if (changedGrant(loaded)) return null;
    if (loaded.loaded) {
      const current = await currentCodexDispatchCredentials(loaded.loaded);
      if (!current) return null;
      const remaining = codexCooldownRemainingMs(seat.account.alias);
      if (remaining > 0) {
        if (!cooling?.retryAfterMs || remaining < cooling.retryAfterMs) {
          cooling = { ...route, seat: loaded, retryAfterMs: remaining };
        }
        continue;
      }
      return {
        ...route, seat: loaded, creds: current,
        fromOrder: !pin && seat.account.alias !== bound,
      };
    }
    unavailable ??= { ...route, seat, unavailable: loaded.unavailable };
  }
  return cooling ?? unavailable ?? route;
}
