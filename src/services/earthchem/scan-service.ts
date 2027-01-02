/**
 * @fileoverview Reads analyses from one database, whole matching sets or a page at a time, and
 * reduces them to the fields the tools use.
 * @module services/earthchem/scan-service
 */

import { remainingMs } from '../call.js';
import { isTimeout, tooBroad, unsupportedFilter } from '../errors.js';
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
import {
  checkedFilters,
  firstCommaLaboratory,
  passesChecks,
  planSearch,
  type QueryPlan,
  valueFilterOf,
} from './query-planner.js';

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
   * @throws `upstream_busy`, `ServiceUnavailable`, `Timeout`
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
   * either the database is Astromat or `options.overflow` is `refuse`. Also `upstream_busy` and
   * `ServiceUnavailable`, and `Timeout` when not even the first page arrived.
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

/** What an analysis takes in memory without its values, and what each value adds. */
const ANALYSIS_BYTES = 1_400;
const VALUE_BYTES = 140;

function estimateBytes({ analyses }: ScanResult, key: string): number {
  let bytes = ANALYSIS_BYTES * (analyses.length + 1) + key.length;
  for (const { measurements, sample } of analyses) {
    if (sample.sampleComment) bytes += 2 * sample.sampleComment.length;
    if (sample.tephra) bytes += 2 * sample.tephra.length;
    if (sample.volcano) bytes += 2 * sample.volcano.length;
    bytes += VALUE_BYTES * measurements.length;
    for (const { methodNote } of measurements) {
      if (methodNote) bytes += 2 * methodNote.length;
    }
  }
  return bytes;
}

/** What ends a scan before everything that matches is read. */
type StopReason = Extract<ScanStatus, { status: 'sampled' }>['stoppedBy'];

/** Reads one page of results, or nothing when the call has no time for it. */
type PageReader = (
  page: PagePosition & { readonly size: number },
) => Promise<ResultsPage | undefined>;

/** Reads pages on one call's clock. The first page is always asked for, and its failure is thrown. */
function createPageReader(client: EarthchemClient, filters: SearchFilters, call: Call): PageReader {
  let hasRead = false;
  let slowestMs = 0;
  return async (page) => {
    if (hasRead && remainingMs(call) < TIME_MARGIN * slowestMs) return;
    const startedAt = Date.now();
    try {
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
  if (!isNarrowed(query)) {
    const commaLab = firstCommaLaboratory(query);
    if (commaLab !== undefined) {
      throw unsupportedFilter({
        database: query.database,
        field: 'laboratories',
        hint: 'Add another narrowing filter such as features, sample_types, authors, an area, or publication beside this laboratory.',
        why: `${query.database} can't search by a laboratory whose name holds a comma ("${commaLab}") without another narrowing filter.`,
      });
    }
    if (query.database === 'astromat' && (query.terms.methods?.length ?? 0) > 0) {
      throw unsupportedFilter({
        database: query.database,
        field: 'methods',
        hint: 'Add another narrowing filter such as features, sample_types, authors, expeditions, samples, or publication beside methods on astromat.',
        why: 'astromat cannot search by methods without another narrowing filter.',
      });
    }
    throw new Error('A search for analyses needs a filter that narrows it.');
  }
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
    const plan = planNarrowed(query);
    const readAt = new Date().toISOString();
    if (plan.isEmpty) {
      return {
        analyses: [],
        analysesRead: 0,
        filteredHere: checkedFilters(plan.checks),
        malformed: 0,
        matchingApprox: 0,
        readAt,
      };
    }
    const { checks, filters } = plan;
    const filter = valueFilterOf(query);
    const nameVariable = await vocabulary.variableNamer(call);
    const read = createPageReader(client, filters, call);
    const analyses: ReducedAnalysis[] = [];
    let analysesRead = 0;
    let malformed = 0;
    let matchingApprox = 0;
    let next: PagePosition | undefined = position;

    while (next && analyses.length < limit) {
      // Request one extra record to detect a next page. Switch to checked batches when
      // per-value matching has discarded a record the upstream lab filter admitted.
      const size =
        checks.length === 0 && (!filter || analysesRead === analyses.length)
          ? limit - analyses.length + 1
          : Math.min(CHECKED_PAGE_SIZE, MAX_CHECKED_RECORDS - analysesRead);
      if (size <= 0) break;
      const results = await read({ ...next, size });
      if (!results) break;
      matchingApprox = results.matchingApprox;

      const { malformedAt, records } = results;
      let used = 0;
      for (const record of records) {
        if (analyses.length === limit) break;
        used += 1;
        const analysis = reduceRecord(record, database, nameVariable);
        if (!passesChecks(analysis, checks)) continue;
        const measurements = requestedValues(analysis.measurements, query.variables, filter);
        if (filter && measurements.length === 0) continue;
        analyses.push({ ...analysis, measurements });
      }
      analysesRead += used;
      // The next page starts after the last record used, and reads what follows again.
      const isAllUsed = used === records.length;
      malformed += malformedAt.filter((before) => isAllUsed || before < used).length;

      const after = isAllUsed ? results.next : records[used - 1]?.batchId;
      next = after === undefined ? undefined : { after };
    }

    return {
      analyses,
      analysesRead,
      filteredHere: checkedFilters(checks),
      malformed,
      matchingApprox,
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
    const plan = planNarrowed(query);
    const readAt = new Date().toISOString();
    if (plan.isEmpty) {
      return {
        analyses: [],
        readAt,
        status: {
          analysesRead: 0,
          analysesUsed: 0,
          database,
          filteredHere: checkedFilters(plan.checks),
          matchingApprox: 0,
          setAside: [],
          status: 'empty',
        },
      };
    }
    const { checks, filters } = plan;
    // Both databases return analyses in order of ID. PetDB's IDs are hashes, so the first of them are a
    // fair sample. Astromat's begin with the sample's number, so the first are of a few samples.
    const canSample = database === 'petdb' && overflow === 'sample';
    const nameVariable = await vocabulary.variableNamer(call);
    const read = createPageReader(client, filters, call);
    const turns = createTurns(call.ctx.signal);
    const kept: ReducedAnalysis[] = [];
    let analysesRead = 0;
    let malformed = 0;
    let matchingApprox = 0;

    /** Reads the matches. Returns what ended it early, if anything did. */
    async function readMatches(): Promise<StopReason | undefined> {
      let after: string | undefined;
      do {
        // At the maximum, one more record settles whether anything is left out.
        const size = Math.min(SCAN_PAGE_SIZE, Math.max(1, maxAnalyses - analysesRead));
        const results = await read({ size, ...(after !== undefined && { after }) });
        if (!results) return 'time';
        if (after === undefined) matchingApprox = results.matchingApprox;
        after = results.next;
        // The count is approximate, and can be too high for a set that this page completes.
        const isOverMaximum = after !== undefined && matchingApprox > maxAnalyses;
        if (isOverMaximum && !canSample) return 'max_analyses';
        malformed += results.malformedAt.length;
        // Parsing the page went over the same values.
        const parsed = results.records.reduce((sum, { variables }) => sum + variables.length, 0);
        if (turns.isOver(parsed)) await turns.next();
        for (const record of results.records) {
          if (analysesRead === maxAnalyses) return 'max_analyses';
          analysesRead += 1;
          const analysis = reduceRecord(record, database, nameVariable);
          if (passesChecks(analysis, checks)) kept.push(analysis);
          if (turns.isOver(record.variables.length)) await turns.next();
        }
        if (isOverMaximum && analysesRead === maxAnalyses) return 'max_analyses';
      } while (after !== undefined);
      return;
    }

    const stoppedBy = await readMatches();
    if (stoppedBy && !canSample) {
      const outOfTime = stoppedBy === 'time';
      throw tooBroad({
        callerSetsMax,
        database,
        limit: maxAnalyses,
        // The database's count can fall short of what it returns.
        matchingApprox: outOfTime ? matchingApprox : Math.max(matchingApprox, maxAnalyses + 1),
        outOfTime,
      });
    }

    const analyses = await finishScan(
      kept,
      query.variables,
      nameVariable,
      call.ctx.signal,
      valueFilterOf(query),
    );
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
      analysesRead,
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
