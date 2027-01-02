/**
 * @fileoverview Finds out why a read of analyses came back empty, so the response can say which input
 * to change.
 * @module mcp-server/tools/shared/empty-result
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { optionalCall, readLookup } from '../../../services/call.js';
import { isUnavailable, unknownTerm } from '../../../services/errors.js';
import { activeFilters, isNarrowed, omitFilters } from '../../../services/resolved-query.js';
import type {
  AnalysisPage,
  Call,
  DatabaseSource,
  FilterName,
  ResolvedQuery,
  ScanStatus,
} from '../../../services/types.js';
import { emptyTexts, notices } from './notices.js';

/** Most counts one explanation asks for. Each is a request to the database. */
const MAX_COUNTS = 4;

/** A refused or unavailable optional count says nothing about the analyses already read. */
export function isCountUnavailable(error: unknown): boolean {
  if (!(error instanceof McpError)) return false;
  const { reason, status } = error.data ?? {};
  return (
    reason === 'unsupported_filter' ||
    reason === 'too_broad' ||
    typeof status === 'number' ||
    isUnavailable(error)
  );
}

/** What a scan or a page read before it came back with nothing. Either fits as it is. */
type EmptyRead = Pick<AnalysisPage, 'analysesRead' | 'filteredHere'> &
  (
    | Pick<Extract<ScanStatus, { status: 'sampled' }>, 'matchingApprox' | 'status'>
    | { readonly status?: 'complete' | 'empty' }
  );

/** What to call a filter. The two year bounds are one. */
function nameOf(filter: FilterName): string {
  return filter === 'year_from' || filter === 'year_to' ? 'The publication year' : filter;
}

/**
 * The filters that can be left out, and what to call each. The two year bounds are one filter here,
 * and it comes first, because only the first few are counted.
 */
function removableFilters(query: ResolvedQuery): { filter: FilterName; name: string }[] {
  const byName = new Map(activeFilters(query).map((filter) => [nameOf(filter), filter]));
  byName.delete('variables');
  const isYear = (filter: FilterName) => Number(filter === 'year_from' || filter === 'year_to');
  return [...byName]
    .map(([name, filter]) => ({ filter, name }))
    .sort((a, b) => isYear(b.filter) - isYear(a.filter));
}

async function countValues(
  source: DatabaseSource,
  query: ResolvedQuery,
  call: Call,
): Promise<number | undefined> {
  const { value, unread } = await readLookup(optionalCall(call), (lookup) =>
    source.terms('variables', query, lookup),
  );
  if (unread > 0) return;
  return value.reduce((sum, { approxValues }) => sum + approxValues, 0);
}

/**
 * Whether `query` filters exclusively by a single unchecked citation number (no DOI, no other
 * filters, no author-derived citations), so a `/search/results` read for `query` has already
 * probed that citation alone.
 */
export function isPublicationOnlySearch(query: ResolvedQuery): boolean {
  const [paper, ...others] = query.publications;
  if (paper === undefined || others.length > 0 || paper.doi !== undefined) return false;
  if (query.authorCitations !== undefined || query.years !== undefined) return false;
  const filters = activeFilters(query);
  return filters.length === 1 && filters[0] === 'publication';
}

/**
 * Verifies an unchecked citation number after an empty read. Returns an unchecked-citation notice
 * when the probe cannot reach the database, `undefined` when the citation exists or needs no
 * check, and throws `unknown_term` when no analysis matches that citation in this database.
 *
 * @param options.alreadyProbedAlone - Set when the caller already ran `/search/results` with this
 * citation as the sole filter and observed zero matches and zero malformed records.
 * @throws `unknown_term` when the citation number does not exist in `query.database`; rethrows
 * caller cancellation and non-availability errors untouched.
 */
export async function verifyCitation(
  source: DatabaseSource,
  query: ResolvedQuery,
  call: Call,
  options?: { readonly alreadyProbedAlone?: boolean },
): Promise<string | undefined> {
  const [paper, ...others] = query.publications;
  if (paper === undefined || others.length > 0 || paper.doi !== undefined) return;
  if (options?.alreadyProbedAlone === true) {
    throw unknownTerm({ database: query.database, field: 'publication', input: paper.input });
  }
  let exists: boolean;
  try {
    exists = await source.hasCitation(paper.citationNumber, call);
  } catch (error) {
    if (call.ctx.signal.aborted || !isCountUnavailable(error)) throw error;
    return notices.citationUnchecked(paper.citationNumber);
  }
  if (!exists) {
    throw unknownTerm({ database: query.database, field: 'publication', input: paper.input });
  }
  return;
}

/**
 * The text for a call that left no analysis to use. It names the filter whose removal leaves the most
 * values, or says that the variables are what is missing. When that can't be counted, because of a
 * variable that can't scope a count or a busy database, the text is the general one.
 *
 * @param read - The status of the empty scan, or the empty page. Records read and then dropped show
 * by themselves which filter emptied the result, so nothing more is requested.
 */
export async function explainEmpty(
  source: DatabaseSource,
  query: ResolvedQuery,
  read: EmptyRead,
  call: Call,
): Promise<string> {
  if (read.status === 'sampled') {
    const { analysesRead, filteredHere, matchingApprox } = read;
    return emptyTexts.noneInSample({ filteredHere, matching: matchingApprox, read: analysesRead });
  }
  const { kind: material } = query.material;
  const missingVariables = emptyTexts.noVariables({
    material,
    variables: query.variables.map(({ id }) => id),
  });
  if (read.analysesRead > 0) {
    const [only, ...others] = read.filteredHere;
    if (only === undefined || others.length > 0) return emptyTexts.noAnalyses();
    return only === 'variables'
      ? missingVariables
      : emptyTexts.noAnalyses({ material, mostRestrictive: only });
  }

  try {
    const hasVariables = query.variables.length > 0;
    if (hasVariables) {
      const count = await countValues(source, omitFilters(query, ['variables']), call);
      if (count === undefined) return emptyTexts.noAnalyses();
      if (count > 0) return missingVariables;
    }
    const relaxed = removableFilters(query)
      .map(({ filter, name }) => ({ name, query: omitFilters(query, [filter]) }))
      .filter((candidate) => isNarrowed(candidate.query))
      .slice(0, hasVariables ? MAX_COUNTS - 1 : MAX_COUNTS);
    const counts = await Promise.all(
      relaxed.map(async (candidate) => ({
        name: candidate.name,
        values: await countValues(source, candidate.query, call),
      })),
    );
    let most = 0;
    let mostRestrictive: string | undefined;
    for (const { name, values } of counts) {
      if (values === undefined) return emptyTexts.noAnalyses();
      if (values > most) {
        most = values;
        mostRestrictive = name;
      }
    }
    return emptyTexts.noAnalyses(mostRestrictive ? { material, mostRestrictive } : undefined);
  } catch (error) {
    if (call.ctx.signal.aborted || !isCountUnavailable(error)) throw error;
    return emptyTexts.noAnalyses();
  }
}
