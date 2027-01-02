/**
 * @fileoverview Client for the EarthChem API, one instance per database host. It is the only code
 * that talks to PetDB and Astromat: it paces, retries, times out, parses, and says when a list came
 * back incomplete. It keeps no cache.
 * @module services/earthchem/earthchem-client
 */

import type { z } from '@cyanheads/mcp-ts-core';
import {
  JsonRpcErrorCode,
  McpError,
  rateLimited,
  requestCancelled,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  defaultIsTransient,
  fetchWithTimeout,
  type Pacer,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import { remainingMs } from '../call.js';
import { upstreamBusy, upstreamUnavailable } from '../errors.js';
import type { Call, DatabaseId } from '../types.js';
import {
  filterParameters,
  type Parameters,
  requestUrl,
  type SearchFilters,
} from './earthchem-parameters.js';
import {
  type AnalysisRecord,
  analysisRecordSchema,
  astromatLookupEntrySchema,
  type CitationRow,
  citationRowSchema,
  type DatabaseTotals,
  type Envelope,
  envelopeSchema,
  type LocationEntry,
  type LookupEntry,
  locationEntrySchema,
  type MethodRow,
  methodRowSchema,
  petdbLookupEntrySchema,
  type SampleRecord,
  sampleRecordSchema,
  totalsEnvelopeSchema,
  toVocabularyEntries,
  type VocabularyEntry,
  vocabularyEntrySchema,
} from './earthchem-schemas.js';

/** The version the providers' own sites call. */
const BASE_URLS: Readonly<Record<DatabaseId, string>> = {
  petdb: 'https://api.earthchem.org/v5',
  astromat: 'https://api.astromat.org/v5',
};

/** The most entries one request returns. */
export const MAX_REQUEST_SIZE = 9_999;

/** Longest one attempt may take, headers and body together. */
const ATTEMPT_TIMEOUT_MS = 30_000;

/** Longest one request waits for its turn before the call is told the server is busy. */
const MAX_QUEUE_WAIT_MS = 30_000;

/** Minimum gap between consecutive upstream request starts. */
const MIN_START_GAP_MS = 1_000;

/** Maximum concurrent upstream requests allowed per host. */
const MAX_CONCURRENT = 2;

/** Longest an optional request waits in the priority gate before shedding. */
const MAX_OPTIONAL_WAIT_MS = 5_000;

/** Maximum optional requests queued behind required or in-flight work. */
const MAX_OPTIONAL_QUEUE = 10;

/** Wait before the one retry. A failing host needs seconds, not milliseconds. */
const RETRY_DELAY_MS = 5_000;

/** A 500 is left out: the same request gives it again. */
const RETRIED_STATUSES: ReadonlySet<unknown> = new Set([408, 429, 502, 503, 504]);

/** Longest reply that is read. The largest page of analyses is about 12 MB. */
const MAX_REPLY_BYTES = 64_000_000;

/** Share of a response's entries that may fail to parse before it counts as a changed API. */
const MAX_MALFORMED_SHARE = 0.1;

/** Vocabularies this server reads. */
export type VocabularyField =
  | 'analysisTypes'
  | 'authors'
  | 'citationTitles'
  | 'expeditions'
  | 'geoFeatures'
  | 'laboratories'
  | 'methods'
  | 'publicationYears'
  | 'taxons'
  | 'tectonicSettings'
  | 'variables';

/**
 * Parts the publication list is read in. `/citations` answers a value it doesn't know with the whole
 * unfiltered list, so these are the only ones it is ever sent.
 */
const CITATION_PARTS = {
  petdb: ['rock', 'mineral', 'inclusion'],
  astromat: ['rock', 'mineral', 'inclusion', 'component'],
} as const satisfies Record<DatabaseId, readonly string[]>;

/** One part of the publication list. `component` exists on Astromat only. */
type CitationPart = (typeof CITATION_PARTS)[DatabaseId][number];

/** One page of `/search/results`. */
export interface ResultsPage {
  /**
   * One entry for each record set aside, for having no analysis ID or no list of values: how many of
   * `records` came before it.
   */
  readonly malformedAt: readonly number[];
  /** The database's own count of matches for the whole query. Approximate. */
  readonly matchingApprox: number;
  /** Key of the next page. Set exactly when this page was full, so that more may follow. */
  readonly next?: string;
  /** Analyses in order of `batchId`. */
  readonly records: readonly AnalysisRecord[];
}

/** A list that has no continuation, and whether it holds everything the database has. */
export interface BoundedList<T> {
  /** False when the list reached the size asked for, so entries may be missing. */
  readonly complete: boolean;
  readonly entries: readonly T[];
  /** The size asked for. */
  readonly limit: number;
}

/**
 * Requests to one database.
 *
 * Every method can throw `upstream_busy` (`RateLimited`, with `data.retryAfter` in seconds) when the
 * queue is full or slow or the database keeps asking for fewer requests; `upstream_unavailable`
 * (`ServiceUnavailable`, or `Timeout` on HTTP 504) when the database is down or answers with a 5xx
 * or unreadable reply; `Timeout` when the call's budget ends; and `ServiceUnavailable`
 * (`retryable: false`) when the database answers in a form this client doesn't know. A caller's
 * abort surfaces as its own reason.
 */
export interface EarthchemClient {
  /**
   * Method notes of one paper. Empty for a paper without notes and for an unknown ID.
   *
   * @param citationId - The record's `citationId` string. The citation number finds nothing.
   */
  citationMethods(citationId: string, call: Call): Promise<readonly MethodRow[]>;
  /** Parts to read for the whole publication list. */
  readonly citationParts: readonly CitationPart[];

  /**
   * One part of the publication list, one row per paper, dataset, and analysis type. A paper can be
   * in several parts. A part takes a few seconds and holds up to about 7,000 rows.
   *
   * @throws `ServiceUnavailable` when the part comes back incomplete.
   */
  citations(part: CitationPart, call: Call): Promise<readonly CitationRow[]>;
  readonly database: DatabaseId;

  /** Rejects queued requests. Call it once, at shutdown. */
  dispose(): void;

  /**
   * Matching samples grouped by parent, those with coordinates only. PetDB only: Astromat has no such
   * route, and the method throws there.
   */
  locationSamples(filters: SearchFilters, call: Call): Promise<BoundedList<LocationEntry>>;

  /**
   * Samples whose name contains the text, in any case.
   *
   * @param size - Most samples to return, up to {@link MAX_REQUEST_SIZE}.
   */
  lookupSamples(text: string, size: number, call: Call): Promise<BoundedList<LookupEntry>>;

  /** One sample's record, or `undefined` for an ID the database doesn't have. */
  sample(sampleId: string, call: Call): Promise<SampleRecord | undefined>;

  /**
   * One page of analyses.
   *
   * @param filters - Sent as given. Variables, years, and a whole analysis type alone match a large
   * part of the database, and nothing here refuses them: the scan service does, before it calls this.
   * @param page - `size` up to {@link MAX_REQUEST_SIZE}, and `after`, the previous page's `next`.
   */
  searchResults(
    filters: SearchFilters,
    page: { readonly after?: string; readonly size: number },
    call: Call,
  ): Promise<ResultsPage>;

  /** The database's own totals, for its description. */
  totals(call: Call): Promise<DatabaseTotals>;

  /**
   * A whole vocabulary, with counts under the filters. Flat ones are in name order. A name that
   * nothing matches under the filters is absent.
   *
   * @param filters - `{}` for the whole database.
   * @throws `ServiceUnavailable` when the list comes back incomplete, since a missing name would read
   * as an unknown one.
   */
  vocabulary(
    field: VocabularyField,
    filters: SearchFilters,
    call: Call,
  ): Promise<readonly VocabularyEntry[]>;
}

/** One request. `what` names it in errors and logs. */
interface ApiRequest {
  readonly parameters?: Parameters;
  readonly path: string;
  readonly what: string;
}

/** One optional caller waiting behind required or in-flight work before entering the host pacer. */
interface OptionalWaiter {
  onAbort?: (() => void) | undefined;
  readonly reject: (reason: unknown) => void;
  readonly run: () => void;
  shedTimer?: ReturnType<typeof setTimeout> | undefined;
  readonly signal: AbortSignal;
}

/** Creates the client for one database, with its own request queue. */
export function createEarthchemClient(database: DatabaseId): EarthchemClient {
  const pacer = createPacer({
    name: database,
    minStartGapMs: MIN_START_GAP_MS,
    maxConcurrent: MAX_CONCURRENT,
    maxQueueDepth: 50,
    cooldown: { baseMs: 5_000, maxMs: 60_000 },
  });

  let disposed = false;
  let lastStartAt = Number.NEGATIVE_INFINITY;
  let optionalInFlight = 0;
  let optionalTimer: ReturnType<typeof setTimeout> | undefined;
  let requiredInFlight = 0;
  let requiredWaiting = 0;
  const optionalQueue: OptionalWaiter[] = [];

  function clearOptionalTimer(): void {
    if (optionalTimer === undefined) return;
    clearTimeout(optionalTimer);
    optionalTimer = undefined;
  }

  function detachOptional(waiter: OptionalWaiter): void {
    if (waiter.shedTimer !== undefined) {
      clearTimeout(waiter.shedTimer);
      waiter.shedTimer = undefined;
    }
    if (waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.onAbort = undefined;
    }
  }

  function removeOptional(waiter: OptionalWaiter): boolean {
    const index = optionalQueue.indexOf(waiter);
    if (index === -1) return false;
    optionalQueue.splice(index, 1);
    detachOptional(waiter);
    return true;
  }

  /**
   * Builds a local `pacer_shed` error so `withRetry` rethrows it untouched and `getBody` translates
   * it into `upstreamBusy` with the remaining cooldown or fallback delay.
   */
  function optionalShedError(shedKind: 'cooldown' | 'queue_full' | 'wait_elapsed'): McpError {
    const waitMs =
      shedKind === 'cooldown'
        ? pacer.cooldown.remainingMs
        : Math.max(pacer.cooldown.remainingMs, RETRY_DELAY_MS);
    const retryAfter = Math.max(1, Math.ceil(waitMs / 1_000));
    return rateLimited(`Skipped optional ${database} request (${shedKind}).`, {
      reason: 'pacer_shed',
      shedKind,
      retryAfter,
    });
  }

  function drainOptionalQueue(makeError: () => unknown): void {
    clearOptionalTimer();
    for (const waiter of optionalQueue.splice(0, optionalQueue.length)) {
      detachOptional(waiter);
      waiter.reject(makeError());
    }
  }

  function shedOptionalQueue(): void {
    drainOptionalQueue(() => optionalShedError('cooldown'));
  }

  function canDispatchOptional(now: number): boolean {
    return (
      !disposed &&
      requiredWaiting === 0 &&
      optionalInFlight === 0 &&
      requiredInFlight < MAX_CONCURRENT &&
      pacer.cooldown.remainingMs === 0 &&
      now - lastStartAt >= MIN_START_GAP_MS
    );
  }

  function pumpOptional(): void {
    clearOptionalTimer();
    if (disposed || optionalQueue.length === 0) return;
    if (pacer.cooldown.remainingMs > 0) {
      shedOptionalQueue();
      return;
    }
    if (requiredWaiting > 0 || optionalInFlight > 0 || requiredInFlight >= MAX_CONCURRENT) return;
    const now = Date.now();
    const gapRemaining = lastStartAt + MIN_START_GAP_MS - now;
    if (gapRemaining > 0) {
      optionalTimer = setTimeout(() => {
        optionalTimer = undefined;
        pumpOptional();
      }, gapRemaining);
      optionalTimer.unref?.();
      return;
    }
    const waiter = optionalQueue.shift();
    if (!waiter) return;
    detachOptional(waiter);
    optionalInFlight += 1;
    waiter.run();
  }

  function onPacerSettled(): void {
    if (pacer.cooldown.remainingMs > 0) {
      shedOptionalQueue();
      return;
    }
    pumpOptional();
  }

  async function runRequired<T>(
    signal: AbortSignal,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    requiredWaiting += 1;
    let started = false;
    try {
      return await pacer.run(
        (runSignal) => {
          started = true;
          requiredWaiting -= 1;
          requiredInFlight += 1;
          lastStartAt = Date.now();
          pumpOptional();
          return task(runSignal);
        },
        { signal, maxWaitMs: MAX_QUEUE_WAIT_MS },
      );
    } finally {
      if (started) {
        requiredInFlight -= 1;
      } else {
        requiredWaiting -= 1;
      }
      onPacerSettled();
    }
  }

  function runOptional<T>(
    signal: AbortSignal,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (disposed) {
      return Promise.reject(requestCancelled(`The ${database} client has been disposed.`));
    }
    if (signal.aborted) return Promise.reject(signal.reason);
    if (pacer.cooldown.remainingMs > 0) return Promise.reject(optionalShedError('cooldown'));

    const execute = (resolve: (value: T) => void, reject: (reason: unknown) => void) => {
      pacer
        .run(
          (runSignal) => {
            lastStartAt = Date.now();
            return task(runSignal);
          },
          { signal, maxWaitMs: MAX_OPTIONAL_WAIT_MS },
        )
        .then(
          (value) => {
            optionalInFlight -= 1;
            onPacerSettled();
            resolve(value);
          },
          (error) => {
            optionalInFlight -= 1;
            onPacerSettled();
            reject(error);
          },
        );
    };

    if (optionalQueue.length === 0 && canDispatchOptional(Date.now())) {
      optionalInFlight += 1;
      return new Promise<T>(execute);
    }
    if (optionalQueue.length >= MAX_OPTIONAL_QUEUE) {
      return Promise.reject(optionalShedError('queue_full'));
    }

    return new Promise<T>((resolve, reject) => {
      const waiter: OptionalWaiter = {
        reject,
        signal,
        run: () => execute(resolve, reject),
      };
      waiter.shedTimer = setTimeout(() => {
        waiter.shedTimer = undefined;
        pumpOptional();
        if (!removeOptional(waiter)) return;
        reject(optionalShedError('wait_elapsed'));
        pumpOptional();
      }, MAX_OPTIONAL_WAIT_MS);
      waiter.shedTimer.unref?.();
      waiter.onAbort = () => {
        if (!removeOptional(waiter)) return;
        reject(signal.reason);
        pumpOptional();
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      optionalQueue.push(waiter);
      pumpOptional();
    });
  }

  /** One paced and retried GET. `parse` runs inside the retry, so a garbled body is asked for again. */
  async function getBody<T>(
    request: ApiRequest,
    call: Call,
    parse: (body: string) => T,
  ): Promise<T> {
    const { parameters = {}, path, what } = request;
    const { ctx } = call;
    ctx.signal.throwIfAborted();
    const budgetMs = remainingMs(call);
    if (budgetMs === 0) {
      throw timeout(`This call ran out of time before it could read ${what} from ${database}.`);
    }
    const optional = call.optional === true;
    const url = requestUrl(BASE_URLS[database], path, parameters);
    try {
      return await withRetry(
        async (attempt) => {
          const fetchBody = async (signal: AbortSignal) => {
            const response = await fetchWithTimeout(url, ATTEMPT_TIMEOUT_MS, ctx, {
              headers: { accept: 'application/json' },
              signal,
            });
            return readBody(response, `${what} from ${database}`);
          };
          const body = await (optional
            ? runOptional(attempt.signal, fetchBody)
            : runRequired(attempt.signal, fetchBody));
          return parse(body);
        },
        {
          operation: `${database} ${what}`,
          context: ctx,
          signal: ctx.signal,
          deadlineMs: budgetMs,
          maxRetries: optional ? 0 : 1,
          baseDelayMs: RETRY_DELAY_MS,
          jitter: 0,
          isTransient,
        },
      );
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (!(error instanceof McpError)) throw error;
      if (error.code === JsonRpcErrorCode.RateLimited) {
        throw upstreamBusy({
          database,
          cause: error,
          retryAfterSeconds: retryAfterSeconds(error, pacer),
        });
      }
      if (isUpstreamOutage(error)) {
        throw upstreamUnavailable({ database, cause: error });
      }
      throw error;
    }
  }

  /** {@link getBody} for a route that answers with a list. */
  function get<T>(request: ApiRequest, call: Call, read: (envelope: Envelope) => T): Promise<T> {
    return getBody(request, call, (body) =>
      read(parseEnvelope(envelopeSchema, body, database, request.what)),
    );
  }

  /** Parses entries one by one, so that a bad one costs only itself. */
  function parseEntries<T>(
    schema: z.ZodType<T>,
    data: readonly unknown[],
    what: string,
    call: Call,
  ): { readonly entries: T[]; readonly malformedAt: number[] } {
    const entries: T[] = [];
    const malformedAt: number[] = [];
    let example: string | undefined;
    for (const raw of data) {
      const parsed = schema.safeParse(raw);
      if (parsed.success) {
        entries.push(parsed.data);
      } else {
        malformedAt.push(entries.length);
        example ??= parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
      }
    }
    const malformed = malformedAt.length;
    if (malformed === 0) return { entries, malformedAt };
    call.ctx.log.warning('Set aside malformed entries', { database, what, malformed, example });
    // One bad entry on a short page says nothing about the API, whatever share of the page it is.
    if (malformed > 1 && malformed > data.length * MAX_MALFORMED_SHARE) {
      throw changedUpstream(
        `${malformed} of ${data.length} entries of ${what} from ${database} aren't in the expected form.`,
      );
    }
    return { entries, malformedAt };
  }

  /** Whole lists count losses here. Analysis pages instead account for positions as they are read. */
  function parseList<T>(
    schema: z.ZodType<T>,
    data: readonly unknown[],
    what: string,
    call: Call,
  ): T[] {
    const { entries, malformedAt } = parseEntries(schema, data, what, call);
    if (malformedAt.length > 0) call.discarded.add({ source: what, count: malformedAt.length });
    return entries;
  }

  /** Reads a list that is of use only when whole. */
  function requireWhole(count: number, what: string): void {
    if (count < MAX_REQUEST_SIZE) return;
    throw changedUpstream(
      `The list of ${what} from ${database} reached ${MAX_REQUEST_SIZE} entries, so some are missing.`,
    );
  }

  return {
    database,
    citationParts: CITATION_PARTS[database],

    citationMethods(citationId, call) {
      const what = 'method notes';
      return get(
        { what, path: `/citations/${pathSegment(citationId, database)}/methods` },
        call,
        (body) => parseList(methodRowSchema, body.data, what, call),
      );
    },

    citations(part, call) {
      const what = `${part} publications`;
      if (!CITATION_PARTS[database].some((known) => known === part)) {
        throw new Error(`${database} has no ${what}.`);
      }
      const parameters = { analysisTypes: part, size: String(MAX_REQUEST_SIZE) };
      return get({ what, path: '/citations', parameters }, call, (body) => {
        requireWhole(body.data.length, what);
        return parseList(citationRowSchema, body.data, what, call);
      });
    },

    dispose() {
      disposed = true;
      drainOptionalQueue(() => requestCancelled(`The ${database} client has been disposed.`));
      pacer.dispose();
    },

    locationSamples(filters, call) {
      if (database !== 'petdb') throw new Error(`${database} has no location listing.`);
      const what = 'sample locations';
      const parameters = { ...filterParameters(filters), size: String(MAX_REQUEST_SIZE) };
      return get({ what, path: '/locations/samples', parameters }, call, (body) => {
        const entries = parseList(locationEntrySchema, body.data, what, call);
        const samples = entries.reduce((sum, parent) => sum + parent.samples.length, 0);
        return {
          entries,
          limit: MAX_REQUEST_SIZE,
          // Which of the two the size counts on a very large listing isn't documented, so either one
          // at the limit makes the listing incomplete. The answer's own totals count neither exactly.
          complete: Math.max(body.data.length, samples) < MAX_REQUEST_SIZE,
        };
      });
    },

    lookupSamples(text, size, call) {
      const what = 'sample names';
      const schema = database === 'petdb' ? petdbLookupEntrySchema : astromatLookupEntrySchema;
      const parameters = { q: text, size: requestSize(size) };
      return get({ what, path: '/samples/lookup', parameters }, call, (body) => ({
        entries: parseList(schema, body.data, what, call),
        limit: size,
        complete: body.data.length < size,
      }));
    },

    sample(sampleId, call) {
      const what = 'a sample';
      return get({ what, path: `/samples/${pathSegment(sampleId, database)}` }, call, (body) => {
        const [raw] = body.data;
        // An unassigned ID is answered with a success and no data.
        if (raw === undefined) return;
        const parsed = sampleRecordSchema.safeParse(raw);
        if (parsed.success) return parsed.data;
        throw changedUpstream(
          `The record of a sample from ${database} isn't in the expected form.`,
          parsed.error,
        );
      });
    },

    searchResults(filters, page, call) {
      const what = 'analyses';
      const parameters = {
        ...filterParameters(filters),
        size: requestSize(page.size),
        ...(page.after !== undefined && { afterKey: page.after }),
      };
      return get({ what, path: '/search/results', parameters }, call, (body) => {
        if (body.count === undefined) {
          throw changedUpstream(`A page of analyses from ${database} came without a count.`);
        }
        const { entries, malformedAt } = parseEntries(analysisRecordSchema, body.data, what, call);
        const result = { records: entries, malformedAt, matchingApprox: body.count };
        // The key is there on the last page too, so only a short page marks the end.
        if (body.data.length < page.size) return result;
        const next = body.afterKey?.batchId;
        if (next === undefined) {
          throw changedUpstream(
            `A full page of analyses from ${database} came without a next key.`,
          );
        }
        return { ...result, next };
      });
    },

    totals(call) {
      const what = 'database totals';
      return getBody(
        { what, path: '/metrics' },
        call,
        (body) => parseEnvelope(totalsEnvelopeSchema, body, database, what).data,
      );
    },

    vocabulary(field, filters, call) {
      if (field === 'methods' && database !== 'petdb') {
        throw new Error(`${database} has no methods vocabulary.`);
      }
      const what = `${field} vocabulary`;
      const parameters = { ...filterParameters(filters), size: String(MAX_REQUEST_SIZE) };
      return get({ what, path: `/vocabularies/${field}`, parameters }, call, (body) => {
        requireWhole(body.data.length, what);
        const vocabulary = toVocabularyEntries(body.data, (list) =>
          parseList(vocabularyEntrySchema, list, what, call),
        );
        requireWhole(longestList(vocabulary), what);
        return vocabulary;
      });
    },
  };
}

function longestList(entries: readonly VocabularyEntry[]): number {
  return entries.reduce(
    (longest, { children = [] }) => Math.max(longest, longestList(children)),
    entries.length,
  );
}

function requestSize(size: number): string {
  if (!Number.isInteger(size) || size < 1 || size > MAX_REQUEST_SIZE) {
    throw new Error(`A request reads 1 to ${MAX_REQUEST_SIZE} entries, not ${size}.`);
  }
  return String(size);
}

/**
 * An ID as one segment of a path. `.` and `..` would name another path however they are encoded, and
 * half a character has no encoding.
 */
function pathSegment(id: string, database: DatabaseId): string {
  if (id === '.' || id === '..' || !id.isWellFormed()) {
    throw changedUpstream(
      `${database} gives an ID that can't be asked for: ${JSON.stringify(id)}.`,
    );
  }
  return encodeURIComponent(id);
}

/** Reads a reply as text, up to {@link MAX_REPLY_BYTES}. @param what - What it holds, for the error. */
async function readBody(response: Response, what: string): Promise<string> {
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  for await (const piece of response.body ?? []) {
    bytes += piece.byteLength;
    // Leaving the loop also ends the transfer.
    if (bytes > MAX_REPLY_BYTES) {
      throw changedUpstream(
        `The reply with ${what} is longer than ${MAX_REPLY_BYTES / 1e6} MB, the most that is read.`,
      );
    }
    body += decoder.decode(piece, { stream: true });
  }
  return body + decoder.decode();
}

/** An answer this client can't read. Asking again gives the same one, so it isn't retried. */
function changedUpstream(message: string, cause?: Error): McpError {
  return serviceUnavailable(message, { retryable: false }, { cause });
}

/** A body that isn't the API's own, such as a gateway's error page sent as a success, is retried. */
function parseEnvelope<
  T extends { readonly message?: string | undefined; readonly status?: string | undefined },
>(schema: z.ZodType<T>, body: string, database: DatabaseId, what: string): T {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (cause) {
    throw serviceUnavailable(
      `${database} answered the request for ${what} with something other than JSON.`,
      {},
      { cause },
    );
  }
  const parsed = schema.safeParse(json);
  if (parsed.success && (parsed.data.status ?? 'success') === 'success') return parsed.data;
  const cause = parsed.error ?? new Error(`${parsed.data.status}: ${parsed.data.message}`);
  throw serviceUnavailable(`${database} couldn't answer the request for ${what}.`, {}, { cause });
}

/**
 * Whether an `McpError` from a request represents a database outage rather than a client error, a
 * permanent API-shape problem (`retryable: false`), or a local deadline.
 */
function isUpstreamOutage(error: McpError): boolean {
  if (error.code === JsonRpcErrorCode.ServiceUnavailable) {
    return error.data?.retryable !== false;
  }
  return error.code === JsonRpcErrorCode.Timeout && error.data?.status === 504;
}

/** The framework's rule, less the statuses that a second request won't change. */
function isTransient(error: unknown): boolean {
  if (!defaultIsTransient(error)) return false;
  const status = error instanceof McpError ? error.data?.status : undefined;
  return status === undefined || RETRIED_STATUSES.has(status);
}

/** Seconds from the upstream's `Retry-After` or the queue's estimate, else until the queue reopens. */
function retryAfterSeconds(error: McpError, pacer: Pacer): number {
  const seconds = error.data?.retryAfter;
  if (typeof seconds === 'number') return Math.max(1, seconds);
  return Math.ceil(Math.max(pacer.cooldown.remainingMs, RETRY_DELAY_MS) / 1_000);
}
