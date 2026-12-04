/**
 * Shadow compare (v6.0.0) — run one prompt past a second model family and keep
 * both answers, without the client ever knowing.
 *
 * WHY THIS SHAPE. Once dario can serve either wire shape from either
 * subscription, the obvious question stops being "can I reach GPT" and becomes
 * "which of these two is actually better at MY work". Answering that from
 * benchmarks is close to worthless; answering it from your own real traffic is
 * not. So a compare is triggered per-request by a header, on prompts you were
 * sending anyway.
 *
 * THE CLIENT IS NEVER AFFECTED. The primary answer streams through untouched
 * and the comparison runs beside it — the request is not held open for it, and
 * a compare that fails, times out, or has nowhere to go is dropped silently
 * with the record still written. A diagnostic that can degrade the thing it is
 * measuring is worse than no diagnostic.
 *
 * BOTH SIDES ARE RECORDED IN THE CLIENT'S OWN WIRE SHAPE. The comparison is
 * dispatched through the same forwardToCodex translation the real path uses, so
 * an Anthropic-shape request yields two Anthropic-shape answers. Comparing a
 * Messages response against a raw Responses payload would mean eyeballing
 * across two formats and calling the difference a model difference.
 *
 * Raw payloads are stored rather than extracted text: extraction is exactly
 * where a subtle bug would quietly make two answers look more alike than they
 * are, and this release was written off the back of five failures that read as
 * successes.
 */

import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';

import { forwardToCodex, getCodexModelSlugs, peekFreshCodexModelSlugs, isCodexModel } from './codex-backend.js';
import { hasAnyCodexAccount, claimCodexAccount, askableCodexAliases, getFreshCodexAccount, type CodexAccountCredentials, type CodexModelFit } from './codex-accounts.js';

/** Request header that arms a comparison: `x-dario-compare: <model>`. */
export const COMPARE_HEADER = 'x-dario-compare';

/**
 * Response header naming the model a comparison was REQUESTED against.
 *
 * Deliberately not "compared-with". The header has to be set before the primary
 * response starts streaming, which is strictly earlier than we can know whether
 * the comparison ran — it may still be skipped for a missing account, an
 * unlisted model, or an unparseable body. A header claiming a comparison
 * happened would therefore sometimes be a lie, which is the exact failure this
 * release exists to stamp out. The name now states only what is true at the
 * moment it is written; whether it actually ran is in the record.
 */
export const COMPARE_RESULT_HEADER = 'x-dario-compare-requested';

export const COMPARE_DIR = join(homedir(), '.dario', 'compare');

const DAY_MS = 24 * 60 * 60 * 1000;
/** A record's name: its ISO time with `:` and `.` replaced, then the compared model. */
const RECORD_NAME = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z-.*\.json$/;

export interface CompareSide {
  status: number | null;
  /** The response payload exactly as written — SSE text or a JSON body. */
  body: string;
  ms: number;
}

export interface CompareRecord {
  ts: string;
  path: string;
  shape: 'openai' | 'anthropic';
  streaming: boolean;
  primaryModel: string;
  comparedModel: string;
  /** The client's request body, verbatim, so a record replays on its own. */
  request: unknown;
  primary: CompareSide;
  compare: CompareSide | null;
  /** Why there is no compare side, when there isn't one. */
  skipped?: string;
}

/**
 * Read the compare target from request headers. Returns null when unarmed, and
 * for the empty value, so `-H 'x-dario-compare:'` reliably means "off" rather
 * than "compare against a model named empty string".
 */
export function readCompareTarget(headers: Record<string, unknown>): string | null {
  const raw = headers[COMPARE_HEADER] ?? headers[COMPARE_HEADER.toUpperCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  return value.trim() || null;
}

/**
 * Swap the model in a JSON request body. Returns null when the body is not
 * JSON — the caller then skips the comparison rather than sending something it
 * could not read.
 */
export function withModel(body: Buffer, model: string): Buffer | null {
  try {
    const parsed = JSON.parse(body.toString()) as Record<string, unknown>;
    if (typeof parsed !== 'object' || parsed === null) return null;
    // A comparison is always non-streaming: nobody is watching it arrive, and a
    // single JSON body is far easier to diff later than two SSE transcripts.
    return Buffer.from(JSON.stringify({ ...parsed, model, stream: false }));
  } catch {
    return null;
  }
}

/**
 * Tee everything written to a real response into a buffer, leaving delivery
 * completely unchanged. `captured()` is meaningful once the response finishes.
 */
export function teeResponse(res: ServerResponse): { captured: () => CompareSide } {
  const started = Date.now();
  // Bytes, decoded once at the end: an upstream chunk can end inside a multibyte
  // character, and decoding each write alone would turn its halves into U+FFFD.
  const chunks: Buffer[] = [];
  const keep = (chunk: unknown, encoding: unknown): void => {
    if (typeof chunk === 'string') chunks.push(Buffer.from(chunk, typeof encoding === 'string' ? encoding as BufferEncoding : 'utf-8'));
    else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
  };
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    keep(chunk, rest[0]);
    return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof res.write;

  res.end = ((chunk: unknown, ...rest: unknown[]) => {
    keep(chunk, rest[0]);
    return (origEnd as (...a: unknown[]) => ServerResponse)(chunk, ...rest);
  }) as typeof res.end;

  return {
    captured: () => ({
      status: res.statusCode ?? null,
      body: Buffer.concat(chunks).toString('utf-8'),
      ms: Date.now() - started,
    }),
  };
}

/**
 * A ServerResponse stand-in that keeps what was written instead of sending it.
 * The comparison has no socket of its own — it is answering nobody.
 *
 * It must satisfy EVERY member the forwarder touches, not just the ones that
 * carry the body. The forwarders register a client-close listener and remove
 * it in their `finally`; this stub had `on`/`once` but no `removeListener`, so
 * every comparison threw a TypeError on the way out and was recorded as
 * `compare failed: res.removeListener is not a function`. The request had
 * already been sent and paid for by then — 919 of 919 records on the box over
 * a week, every one of them empty, with the skip reason sitting in a file
 * nobody reads. Exported so a test can hold it to that surface.
 */
export function captureSink(): { sink: ServerResponse; side: () => CompareSide } {
  const started = Date.now();
  const state = { status: null as number | null, chunks: [] as string[], headersSent: false };
  const sink = {
    statusCode: 0,
    headersSent: false,
    // A comparison's client never goes away: it is the proxy itself, and the
    // request it shadows has already been answered.
    writableEnded: false,
    destroyed: false,
    writeHead(code: number) { state.status = code; state.headersSent = true; this.headersSent = true; return this; },
    setHeader() { return this; },
    getHeader() { return undefined; },
    flushHeaders() { return undefined; },
    write(s: unknown) { if (s !== undefined && s !== null) state.chunks.push(String(s)); return true; },
    end(s?: unknown) { if (s !== undefined && s !== null) state.chunks.push(String(s)); return this; },
    // The EventEmitter surface, in full: a forwarder that adds a listener
    // removes it again, and a stub that can only add is a crash waiting for
    // the `finally`.
    on() { return this; },
    once() { return this; },
    off() { return this; },
    addListener() { return this; },
    removeListener() { return this; },
    removeAllListeners() { return this; },
    listenerCount() { return 0; },
    emit() { return false; },
  };
  return {
    sink: sink as unknown as ServerResponse,
    side: () => ({
      status: state.status,
      body: state.chunks.join(''),
      ms: Date.now() - started,
    }),
  };
}

/**
 * Run the comparison against the ChatGPT subscription.
 *
 * Resolves to a reason-for-skipping string when it declines, never throwing:
 * the caller is on the success path of a request it has already answered, and
 * a diagnostic must not be able to take that down.
 *
 * v6.0.0 compares against a Codex account only. Comparing against the Claude
 * pool would mean occupying a seat for a request nobody is waiting on, which is
 * a trade worth making deliberately rather than by default.
 */
export async function runCompare(opts: {
  body: Buffer;
  shape: 'openai' | 'anthropic';
  targetModel: string;
  corsOrigin: string;
  timeoutMs: number;
  verbose: boolean;
}): Promise<{ side: CompareSide | null; skipped?: string }> {
  try {
    if (!(await hasAnyCodexAccount())) return { side: null, skipped: 'no Codex account configured' };
    const targetFit = (alias: string): CodexModelFit | undefined => {
      const listed = peekFreshCodexModelSlugs(alias);
      if (!listed) return undefined;
      return isCodexModel(opts.targetModel, listed) ? 'exact' : 'none';
    };
    const tried = new Set<string>();
    const ruledOut = new Set<string>();
    let creds: CodexAccountCredentials | null = null;
    while (!creds) {
      const knownNotListing = (await askableCodexAliases(tried)).filter((alias) => targetFit(alias) === 'none');
      for (const alias of knownNotListing) ruledOut.add(alias);
      const claim = await claimCodexAccount(undefined, { modelFit: targetFit, exclude: new Set([...tried, ...knownNotListing]) });
      if (!claim || tried.has(claim.account.alias)) {
        claim?.release();
        break;
      }
      tried.add(claim.account.alias);
      try {
        const fresh = await getFreshCodexAccount(claim.account);
        const slugs = await getCodexModelSlugs(fresh).catch(() => [] as string[]);
        if (isCodexModel(opts.targetModel, slugs)) creds = fresh;
      } finally {
        claim.release();
      }
    }
    if (!creds) {
      const checked = [...new Set([...tried, ...ruledOut])];
      if (checked.length === 0) return { side: null, skipped: 'no Codex account can be asked right now' };
      return { side: null, skipped: `${opts.targetModel} is not served by Codex account ${checked.join(', ')}` };
    }

    const body = withModel(opts.body, opts.targetModel);
    if (!body) return { side: null, skipped: 'request body is not JSON' };

    const { sink, side } = captureSink();
    await forwardToCodex(
      {} as never, sink, body, creds, opts.corsOrigin, {},
      opts.timeoutMs, opts.verbose, opts.shape,
    );
    return { side: side() };
  } catch (err) {
    return { side: null, skipped: `compare failed: ${(err as Error).message}` };
  }
}

/**
 * How long records are kept, from DARIO_COMPARE_KEEP_DAYS, or null to keep them all. Deleting is
 * something an operator asks for: a calibration run may be read long after it was recorded.
 */
export function compareKeepMs(value: string | undefined = process.env.DARIO_COMPARE_KEEP_DAYS): number | null {
  const days = Number(value);
  return Number.isFinite(days) && days > 0 ? days * DAY_MS : null;
}

/** The time in a record's name, or NaN for a name that is not a record's. */
function recordTime(name: string): number {
  const m = RECORD_NAME.exec(name);
  return m ? Date.parse(`${m[1]}:${m[2]}:${m[3]}.${m[4]}Z`) : Number.NaN;
}

/** Remove records older than keepMs. Returns how many went. Never throws: a served request does not depend on this. */
export function pruneCompareRecords(keepMs: number, dir: string = COMPARE_DIR, now: number = Date.now()): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    // A file that is not one of ours has no time, so it stays.
    if (!(now - recordTime(name) > keepMs)) continue;
    try {
      unlinkSync(join(dir, name));
      removed++;
    } catch { /* gone already, or the next pass will have it */ }
  }
  return removed;
}

/**
 * Persist one record. Returns the path written, or null on failure — a compare
 * log that cannot be written is not worth failing a served request over.
 */
export function writeCompareRecord(record: CompareRecord, dir: string = COMPARE_DIR): string | null {
  try {
    mkdirSync(dir, { recursive: true });
    const stamp = record.ts.replace(/[:.]/g, '-');
    // Separators out, then dot-runs collapsed. Stripping separators alone
    // already prevents traversal, but leaving `..` in a filename invites the
    // next reader to assume it was never considered.
    const safeModel = record.comparedModel.replace(/[^\w.-]/g, '_').replace(/\.{2,}/g, '.');
    const base = join(dir, `${stamp}-${safeModel}`);
    const payload = JSON.stringify(record, null, 2);
    // `wx` fails when the file already exists, so two comparisons landing in the
    // same millisecond get distinct files instead of one silently overwriting
    // the other. Exclusive-create also holds ACROSS PROCESSES, which a
    // read-then-write existence check would not: two dario instances sharing a
    // compare directory is an ordinary setup, and losing half a calibration run
    // to a race would be invisible — the log would simply have fewer records
    // than requests, with nothing to indicate why.
    for (let n = 0; n < 50; n++) {
      const path = n === 0 ? `${base}.json` : `${base}-${n + 1}.json`;
      try {
        writeFileSync(path, payload, { encoding: 'utf-8', flag: 'wx' });
        return path;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    return null;
  } catch {
    return null;
  }
}
