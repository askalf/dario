import {
  codexAccountNeedsRefresh, codexCooldownRemainingMs, codexKeySeat, codexStickyAliasFor, CodexCredentialsUnavailableError, codexSeatHeldAtFloor, isCodexSeatPaused,
  listActiveCodexAliases, loadActiveCodexAccounts, loadCodexAccount, loadCodexRouteLogin, orderCodexSeats, type CodexAccountCredentials,
} from './codex-accounts.js';
import { cachedCodexCatalog, carryCodexCatalog, getCodexModelSlugs, isCodexModel, prewarmCodexCatalog } from './codex-backend.js';
import type { ModelAllows } from './claude-model.js';
import { sameCodexLogin } from './codex-identity.js';
import { parseEffortSuffix } from './effort.js';

export const CODEX_ROUTE_ATTEMPTS = 3;

interface CatalogSeat {
  account: CodexAccountCredentials;
  slugs: readonly string[];
  loaded?: CodexAccountCredentials;
  unavailable?: CodexCredentialsUnavailableError;
  changed?: boolean;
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
  /** The seat is the one the request's named key prefers, so load does not move the request off it. */
  onKeySeat: boolean;
  sole: boolean;
  warmAliases: ReadonlySet<string>;
}

async function loadCredentials(seat: CatalogSeat): Promise<CatalogSeat> {
  if (seat.loaded || seat.unavailable || seat.changed) return seat;
  try {
    const loaded = await loadCodexRouteLogin(seat.account);
    if (!loaded) return { ...seat, changed: true };
    carryCodexCatalog(seat.account, loaded);
    return { ...seat, account: loaded, loaded };
  } catch (err) {
    if (!(err instanceof CodexCredentialsUnavailableError)) throw err;
    return { ...seat, unavailable: err };
  }
}

async function discoverCatalog(account: CodexAccountCredentials): Promise<CatalogSeat> {
  const { slugs, current } = cachedCodexCatalog(account);
  const seat = { account, slugs };
  if (current) return seat;
  const loaded = await loadCredentials(seat);
  return loaded.loaded
    ? { ...loaded, slugs: await getCodexModelSlugs(loaded.loaded) }
    : loaded;
}

export async function currentCodexDispatchCredentials(expected: CodexAccountCredentials): Promise<CodexAccountCredentials | null> {
  if (await isCodexSeatPaused(expected.alias)) return null;
  const current = await loadCodexAccount(expected.alias);
  return current && sameCodexLogin(expected, current) && !codexAccountNeedsRefresh(current) ? current : null;
}

export function codexWireModel(model: string, slugs: readonly string[]) {
  if (isCodexModel(model, slugs)) return { model };
  const base = parseEffortSuffix(model);
  return base.effort && isCodexModel(base.model, slugs) ? base : { model };
}

export function codexModelRank(model: string, slugs: readonly string[]): number {
  if (isCodexModel(model, slugs)) return 2;
  return codexWireModel(model, slugs).effort ? 1 : 0;
}

export async function resolveCodexRoute(
  model: string,
  stickyKey: string | null,
  explicit: boolean,
  keySeatAlias?: string,
  allows?: ModelAllows,
): Promise<CodexRoute | null> {
  // How well a seat fits, with a seat that would be sent a name the key does not allow as no fit.
  const allowedRank = (slugs: readonly string[]): number =>
    !allows || allows(codexWireModel(model, slugs).model) ? codexModelRank(model, slugs) : 0;
  const accounts = orderCodexSeats(await loadActiveCodexAccounts());
  const bound = codexStickyAliasFor(stickyKey);
  // A pin held at a hard floor is passed over like a paused one, and the pool serves.
  const pinned = accounts.find(({ alias }) => alias === process.env.DARIO_CODEX_ACCOUNT && !codexSeatHeldAtFloor(alias));
  // The pin can reach its floor while the lists and sign-ins below are read. The route is made again then,
  // without the pin, so the pool serves.
  const pinHeld = (): boolean => pinned !== undefined && codexSeatHeldAtFloor(pinned.alias);
  const warmAliases = new Set(accounts.filter((seat) => cachedCodexCatalog(seat).current).map(({ alias }) => alias));
  const keySeat = pinned ? null : codexKeySeat(accounts, keySeatAlias);
  const missing = accounts.filter((seat) => !warmAliases.has(seat.alias));
  const settlesRoute = (seat: CodexAccountCredentials, slugs: readonly string[]): boolean => {
    const rank = allowedRank(slugs);
    return rank === 2 || (rank > 0 && (seat.alias === bound || seat.alias === pinned?.alias));
  };
  const usual = pinned ?? accounts.find(({ alias }) => alias === bound && !codexCooldownRemainingMs(alias))
    ?? accounts.find(({ alias }) => !codexCooldownRemainingMs(alias));
  // The seats that can settle the route with no other seat's list: the preferred one, unless the conversation
  // has a seat, then the usual one. A preference therefore waits for no list but the preferred seat's own.
  const leads = [...new Set([usual?.alias === bound ? null : keySeat, usual])].filter((seat) => seat != null);
  const read = new Map<string, CatalogSeat>();
  let settled = false;
  for (const lead of leads) {
    if (!warmAliases.has(lead.alias) || !settlesRoute(lead, cachedCodexCatalog(lead).slugs)) {
      for (const seat of missing) {
        if (seat.alias !== lead.alias) prewarmCodexCatalog(seat);
      }
    }
    const listed = await discoverCatalog(lead);
    const settles = settlesRoute(listed.account, listed.slugs) && !codexCooldownRemainingMs(lead.alias);
    const seat = settles ? await loadCredentials(listed) : listed;
    if (seat.changed) return null;
    read.set(lead.alias, seat);
    settled = settles && seat.loaded !== undefined && !codexCooldownRemainingMs(lead.alias);
    if (settled) break;
  }
  const primary = usual && read.get(usual.alias);
  const others = accounts.filter((seat) => !read.has(seat.alias));
  let peers: CatalogSeat[];
  if (settled) {
    for (const seat of missing) {
      if (!read.has(seat.alias)) prewarmCodexCatalog(seat);
    }
    peers = others.map((account) => ({ account, slugs: cachedCodexCatalog(account).slugs }));
  } else {
    peers = await Promise.all(others.map(discoverCatalog));
  }
  if (peers.some((seat) => seat.changed)) return null;
  const byAlias = new Map([...peers, ...read.values()].map((seat) => [seat.account.alias, seat]));
  const seats = accounts.map(({ alias }) => byAlias.get(alias)!);
  const catalog = [...new Set(seats.flatMap(({ slugs }) => slugs))];
  const owned = seats.length > 0 && (explicit || codexModelRank(model, catalog) > 0);
  const route = { owned, catalog, bound, warmAliases, pinned: pinned !== undefined, onKeySeat: false, sole: accounts.length === 1, fromOrder: false };
  if (!owned) {
    const aliases = await listActiveCodexAliases();
    const reread = await Promise.all(aliases.map((alias) => loadCodexAccount(alias)));
    const current = reread.filter((account) => account !== null);
    const snapshot = new Map(seats.map(({ account }) => [account.alias, account]));
    if (current.length !== snapshot.size || current.some((account) => {
      const consulted = snapshot.get(account.alias);
      return !consulted || !sameCodexLogin(consulted, account);
    })) return null;
    const catalogs = seats.map((seat) => ({ seat, catalog: cachedCodexCatalog(seat.account) }));
    if (catalogs.some(({ catalog }) => codexModelRank(model, catalog.slugs) > 0)) return null;
    for (const { seat, catalog } of catalogs) {
      if (!catalog.known && seat.unavailable) {
        console.log(`[dario] codex account ${seat.account.alias} has no catalog and cannot load credentials; excluded from model ownership`);
      }
    }
    return {
      ...route,
      seat: primary ?? seats[0],
      ownershipUnknown: current.length !== aliases.length
        || catalogs.some(({ seat, catalog }) => !catalog.known && !seat.unavailable),
    };
  }

  if (pinHeld()) return null;
  const pin = pinned && byAlias.get(pinned.alias);
  const matching = seats.filter(({ slugs }) => codexModelRank(model, slugs) > 0);
  if (pin && codexModelRank(model, pin.slugs) === 0 && matching.length > 0) {
    const current = await loadCodexAccount(pin.account.alias);
    if (!current || !sameCodexLogin(pin.account, current) || pinHeld()) return null;
    const { known } = cachedCodexCatalog(current);
    return { ...route, seat: pin, pinNoFit: known, ownershipUnknown: !known };
  }
  const allowed = matching.filter(({ slugs }) => allowedRank(slugs) > 0);
  const eligible = pin ? [pin] : allowed.length > 0 ? allowed : matching.length > 0 ? matching : seats;
  // A preferred seat that does not fit the model has no say.
  const favoured = allowed.some(({ account }) => account.alias === keySeat?.alias) ? keySeat?.alias : undefined;
  const ordered = [...eligible].sort((a, b) => Number(b.account.alias === bound) - Number(a.account.alias === bound)
      || codexModelRank(model, b.slugs) - codexModelRank(model, a.slugs)
      || Number(b.account.alias === favoured) - Number(a.account.alias === favoured));
  let unavailable: CodexRoute | undefined;
  let cooling: CodexRoute | undefined;
  // A pinned or sole seat is asked while it cools, to learn when it is back; one held at a hard floor is not.
  const probes = (alias: string): boolean => (route.pinned || route.sole) && !codexSeatHeldAtFloor(alias);
  for (const seat of ordered) {
    const retryAfterMs = codexCooldownRemainingMs(seat.account.alias);
    if (retryAfterMs > 0 && !probes(seat.account.alias)) {
      if (!cooling?.retryAfterMs || retryAfterMs < cooling.retryAfterMs) {
        cooling = { ...route, seat, retryAfterMs };
      }
      continue;
    }
    const loaded = await loadCredentials(seat);
    if (loaded.changed) return null;
    if (loaded.loaded) {
      const current = await currentCodexDispatchCredentials(loaded.loaded);
      if (!current || pinHeld()) return null;
      const remaining = codexCooldownRemainingMs(seat.account.alias);
      if (remaining > 0 && !probes(seat.account.alias)) {
        if (!cooling?.retryAfterMs || remaining < cooling.retryAfterMs) {
          cooling = { ...route, seat: loaded, retryAfterMs: remaining };
        }
        continue;
      }
      const onKeySeat = seat.account.alias === favoured;
      // The seat can have dropped below the floor while the lists and the sign-in were read. Route again then.
      if (onKeySeat && seat.account.alias !== bound && !codexKeySeat([current], current.alias)) return null;
      return {
        ...route, seat: loaded, creds: current, retryAfterMs: remaining || undefined,
        fromOrder: !pin && seat.account.alias !== bound, onKeySeat,
      };
    }
    unavailable ??= { ...route, seat, unavailable: loaded.unavailable };
  }
  return cooling ?? unavailable ?? route;
}

export async function resolveCodexRetryPeer(
  candidate: CodexAccountCredentials,
  model: string,
): Promise<{ creds: CodexAccountCredentials; slugs: readonly string[] } | null> {
  const seat = await loadCredentials(await discoverCatalog(candidate));
  if (!seat.loaded || seat.changed || !cachedCodexCatalog(seat.account).known || codexModelRank(model, seat.slugs) === 0) return null;
  const creds = await currentCodexDispatchCredentials(seat.loaded);
  return creds && codexCooldownRemainingMs(creds.alias) === 0 ? { creds, slugs: seat.slugs } : null;
}
