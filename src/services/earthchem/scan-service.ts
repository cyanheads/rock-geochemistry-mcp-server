/**
 * @fileoverview Reads analyses from one database, whole matching sets or a page at a time, and
 * reduces them to the fields the tools use.
 * @module services/earthchem/scan-service
 */

import { remainingMs } from '../call.js';
import { invalidCursor, isTimeout, tooBroad } from '../errors.js';
import { createTurns } from '../measurements/turns.js';
import { isNarrowed, queryKey } from '../resolved-query.js';
import { createSharedCache, type SharedCache } from '../shared-cache.js';
import type {
  AnalysisPage,
  Call,
  PagePosition,
  PageRequest,
  ReducedAnalysis,
  ResolvedQuery,
  ScanOptions,
  ScanResult,
  ScanStatus,
  SetAside,
} from '../types.js';
import type { VocabularyService } from '../vocabulary/vocabulary-service.js';
import { finishScan, reduceRecord, requestedValues } from './analysis-reduction.js';
import type { EarthchemClient, ResultsPage } from './earthchem-client.js';
import type { SearchFilters } from './earthchem-parameters.js';
import { checkedFilters, passesChecks, planSearch, type QueryPlan } from './query-planner.js';

/** Analyses of one database. */
export interface ScanService {
  /**
   * One page for `rockchem_search_analyses`, as recorded: repeats inside an analysis are kept and
   * reprints aren't marked. When the plan has checks, it reads up to 2,000 records to fill the page
   * and can come back short, or empty, with `next` set. So can a page that runs out of time.
   *
   * `analysesRead` counts the records returned or passed over, so the counts of successive pages add
   * up to the records of the query.
   *
   * @throws `invalid_cursor` for a position in a request that the query doesn't have, before any
   * analysis is read. Also `upstream_busy`, `ServiceUnavailable`, `Timeout`
   */
  page(query: ResolvedQuery, request: PageRequest, call: Call): Promise<AnalysisPage>;

  /**
   * Every matching analysis up to the maximum, reprints marked. Results are kept for an hour, scans
   * that time ended included, so that every page of one answer comes from the same analyses.
   *
   * The first page's count decides whether the set is too large, before anything more is read. A page
   * starts only if the time left is at least 1.5 times the slowest page so far.
   *
   * The status is `empty` only when everything that matches was read. A partial read that leaves
   * nothing to use is `sampled` with `analysesUsed` 0.
   *
   * @throws `too_broad` when more match than `options.maxAnalyses` or the time budget allow and
   * either the database is Astromat, the plan has several requests, or `options.overflow` is
   * `refuse`. Also `upstream_busy` and `ServiceUnavailable`, and `Timeout` when not even the first
   * page arrived.
   */
  scan(query: ResolvedQuery, options: ScanOptions, call: Call): Promise<ScanResult>;
}

/** Records in one request of a scan. */
const SCAN_PAGE_SIZE = 2_000;

/** Records in one request of a page whose filters are applied here. */
const CHECKED_PAGE_SIZE = 500;

/** Most records read to fill a page whose filters are applied here. */
const MAX_CHECKED_RECORDS = 2_000;

/** Another page starts only if this many times the slowest one so far fits in the time left. */
const TIME_MARGIN = 1.5;

const SCAN_TTL_MS = 3_600_000;

/** Memory kept over all cached scans, by the estimate below. */
const MAX_CACHED_BYTES = 200_000_000;

/** What an analysis takes in memory without its values, and what each value adds, as measured. */
const ANALYSIS_BYTES = 1_400;
const VALUE_BYTES = 140;

function estimateBytes({ analyses }: ScanResult, key: string): number {
  const values = analyses.reduce((sum, { measurements }) => sum + measurements.length, 0);
  return ANALYSIS_BYTES * (analyses.length + 1) + VALUE_BYTES * values + key.length;
}

/** What ends a scan before everything that matches is read. */
type StopReason = Extract<ScanStatus, { status: 'sampled' }>['stoppedBy'];

/** Reads one page of results, or nothing when the call has no time for it. */
type PageReader = (
  filters: SearchFilters,
  page: { readonly after: string | undefined; readonly size: number },
) => Promise<ResultsPage | undefined>;

/** Reads pages on one call's clock. The first page is always asked for, and its failure is thrown. */
function createPageReader(client: EarthchemClient, call: Call): PageReader {
  let hasRead = false;
  let slowestMs = 0;
  return async (filters, { after, size }) => {
    if (hasRead && remainingMs(call) < TIME_MARGIN * slowestMs) return;
    const startedAt = Date.now();
    try {
      const page = { size, ...(after !== undefined && { after }) };
      const results = await client.searchResults(filters, page, call);
      hasRead = true;
      slowestMs = Math.max(slowestMs, Date.now() - startedAt);
      return results;
    } catch (error) {
      if (hasRead && isTimeout(error) && !call.ctx.signal.aborted) return;
      throw error;
    }
  };
}

/**
 * Plans the search. Without a filter that narrows it, a search would go through the whole database,
 * so the tools refuse such a call before it gets here.
 */
function planNarrowed(query: ResolvedQuery): QueryPlan {
  if (!isNarrowed(query)) throw new Error('A search for analyses needs a filter that narrows it.');
  return planSearch(query);
}

/** Creates an empty cache of scans. One serves every database, so that its bound is the server's. */
export function createScanCache(): SharedCache<ScanResult> {
  return createSharedCache({
    maxWeight: MAX_CACHED_BYTES,
    ttlMs: SCAN_TTL_MS,
    weigh: estimateBytes,
  });
}

/** Creates the scan service of the client's database. */
export function createScanService(
  client: EarthchemClient,
  vocabulary: VocabularyService,
  scans = createScanCache(),
): ScanService {
  const { database } = client;

  async function readPage(
    query: ResolvedQuery,
    { limit, position }: PageRequest,
    call: Call,
  ): Promise<AnalysisPage> {
    const { checks, requests } = planNarrowed(query);
    const nameVariable = await vocabulary.variableNamer(call);
    const readAt = new Date().toISOString();
    const read = createPageReader(client, call);
    const analyses: ReducedAnalysis[] = [];
    const matching = new Map<number, number>();
    let analysesRead = 0;
    let malformed = 0;
    let next: PagePosition | undefined = position;

    while (next && analyses.length < limit) {
      const { after, query: index }: PagePosition = next;
      const filters = requests[index];
      // Only the position the caller gave can be past the last request.
      if (!filters) throw invalidCursor();
      const size =
        checks.length === 0
          ? // One more than is wanted, which shows whether anything follows.
            limit - analyses.length + 1
          : Math.min(CHECKED_PAGE_SIZE, MAX_CHECKED_RECORDS - analysesRead);
      if (size <= 0) break;
      const results = await read(filters, { after, size });
      if (!results) break;
      matching.set(index, results.matchingApprox);

      const { malformedAt, records } = results;
      let used = 0;
      for (const record of records) {
        if (analyses.length === limit) break;
        used += 1;
        const analysis = reduceRecord(record, database, nameVariable);
        if (!passesChecks(analysis, checks)) continue;
        const measurements = requestedValues(analysis.measurements, query.variables);
        analyses.push({ ...analysis, measurements });
      }
      analysesRead += used;
      // The next page starts after the last record used, and reads what follows again.
      const isAllUsed = used === records.length;
      malformed += malformedAt.filter((before) => isAllUsed || before < used).length;

      const last = records[used - 1]?.batchId;
      if (!isAllUsed && last !== undefined) next = { query: index, after: last };
      else if (results.next !== undefined) next = { query: index, after: results.next };
      else next = index + 1 < requests.length ? { query: index + 1 } : undefined;
    }

    return {
      analyses,
      analysesRead,
      filteredHere: checkedFilters(checks),
      malformed,
      matchingApprox: [...matching.values()].reduce((sum, count) => sum + count, 0),
      readAt,
      ...(next && { next }),
    };
  }

  async function runScan(
    query: ResolvedQuery,
    options: ScanOptions,
    call: Call,
  ): Promise<ScanResult> {
    const { callerSetsMax, maxAnalyses, measurements, overflow } = options;
    const { checks, requests } = planNarrowed(query);
    // Only PetDB returns analyses in an order that makes the first of them a fair sample. With several
    // requests, those read first would crowd out the rest.
    const canSample = database === 'petdb' && requests.length === 1 && overflow === 'sample';
    const nameVariable = await vocabulary.variableNamer(call);
    const readAt = new Date().toISOString();
    const read = createPageReader(client, call);
    const turns = createTurns(call.ctx.signal);
    const seen = new Set<string>();
    const kept: ReducedAnalysis[] = [];
    let malformed = 0;
    let matchingApprox = 0;

    /** Reads what one request matches. Returns what ended it early, if anything did. */
    async function readMatches(filters: SearchFilters): Promise<StopReason | undefined> {
      let after: string | undefined;
      let isFirst = true;
      do {
        // At the maximum, one more record settles whether anything is left out.
        const size = Math.min(SCAN_PAGE_SIZE, Math.max(1, maxAnalyses - seen.size));
        const results = await read(filters, { after, size });
        if (!results) return 'time';
        if (isFirst) matchingApprox += results.matchingApprox;
        isFirst = false;
        after = results.next;
        // The count is approximate, and can be too high for a set that this page completes.
        const isOverMaximum = after !== undefined && matchingApprox > maxAnalyses;
        if (isOverMaximum && !canSample) return 'max_analyses';
        malformed += results.malformedAt.length;
        // Parsing the page went over the same values.
        const parsed = results.records.reduce((sum, { variables }) => sum + variables.length, 0);
        if (turns.isOver(parsed)) await turns.next();
        for (const record of results.records) {
          if (seen.has(record.batchId)) continue;
          if (seen.size === maxAnalyses) return 'max_analyses';
          seen.add(record.batchId);
          const analysis = reduceRecord(record, database, nameVariable);
          if (passesChecks(analysis, checks)) kept.push(analysis);
          if (turns.isOver(record.variables.length)) await turns.next();
        }
        if (isOverMaximum && seen.size === maxAnalyses) return 'max_analyses';
      } while (after !== undefined);
      return;
    }

    let stoppedBy: StopReason | undefined;
    for (const [index, filters] of requests.entries()) {
      stoppedBy = await readMatches(filters);
      if (!stoppedBy || canSample) continue;
      const outOfTime = stoppedBy === 'time';
      throw tooBroad({
        // A larger maximum is no advice while the requests still to come are uncounted.
        callerSetsMax: callerSetsMax && index === requests.length - 1,
        database,
        limit: maxAnalyses,
        // The database's count can fall short of what it returns.
        matchingApprox: outOfTime ? matchingApprox : Math.max(matchingApprox, maxAnalyses + 1),
        outOfTime,
      });
    }

    const analyses = await finishScan(kept, query.variables, nameVariable, call.ctx.signal);
    const returned =
      measurements === 'none'
        ? analyses.map((analysis) => ({ ...analysis, measurements: [] }))
        : analyses;
    const unreadable = returned
      .flatMap((analysis) => analysis.measurements)
      .filter(({ problem }) => problem !== undefined).length;
    const setAside: SetAside[] = [
      { reason: 'unreadable_number', count: unreadable },
      { reason: 'malformed_record', count: malformed },
    ];
    const counts = {
      analysesRead: seen.size,
      analysesUsed: returned.length,
      database,
      filteredHere: checkedFilters(checks),
      matchingApprox,
      setAside: setAside.filter(({ count }) => count > 0),
    };
    const status: ScanStatus = stoppedBy
      ? { ...counts, status: 'sampled', stoppedBy }
      : { ...counts, status: returned.length > 0 ? 'complete' : 'empty' };
    return { analyses: returned, readAt, status };
  }

  return {
    page: readPage,
    scan(query, options, call) {
      const { maxAnalyses, measurements, overflow } = options;
      const key = JSON.stringify([queryKey(query), maxAnalyses, measurements, overflow]);
      return scans.get(key, call, (shared) => runScan(query, options, shared));
    },
  };
}
