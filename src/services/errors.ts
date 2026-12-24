/**
 * @fileoverview The error reasons that several services throw, one builder each, so every tool words
 * them alike. The recovery text is the calling tool's own contract entry. A builder sets a recovery
 * only where the design gives a case its own.
 *
 * `content[]` carries an error's message, recovery, and reason but not its data, so each message also
 * names the input and every candidate, and passes them as `literals` so they can be copied exactly.
 * @module services/errors
 */

import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  rateLimited,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import type { Call, DatabaseId, FilterName } from './types.js';

/** A name offered in place of one that didn't resolve. */
export interface TermCandidate {
  readonly approxValues?: number;
  /** Samples only. */
  readonly id?: string;
  /** Samples only: the specimen, dredge haul, or drill hole. It tells samples with one name apart. */
  readonly parent?: string;
  /** Full path joined with ` > `, for a nested vocabulary. */
  readonly path?: string;
  readonly term: string;
}

const RECOVERY_FOR_UNLISTED: Partial<Record<FilterName, string>> = {
  samples:
    'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
  publication:
    'Call rockchem_search_publications with title words as query and the same database, then use a citation_number it returns.',
};

/** Candidates that share a name can only be told apart by ID, and `name` takes no ID. */
const RECOVERY_FOR_SEVERAL_SAMPLES: Partial<Record<FilterName, string>> = {
  samples:
    'Pass the id of the sample you mean. rockchem_search_samples with the same text as name shows where each one is from.',
  name: 'Use a longer part of the name, or add a filter that narrows the search, such as features, sample_types, or an area.',
};

function describeCandidate(candidate: TermCandidate): string {
  const detail = [
    candidate.id && `id ${candidate.id}`,
    candidate.parent && `from ${candidate.parent}`,
    candidate.path !== candidate.term && candidate.path,
    candidate.approxValues !== undefined && `about ${candidate.approxValues} values`,
  ].filter(Boolean);
  return detail.length > 0 ? `${candidate.term} (${detail.join(', ')})` : candidate.term;
}

function candidateData(candidates: readonly TermCandidate[]) {
  return candidates.map(({ approxValues, id, parent, path, term }) => ({
    term,
    ...(path !== undefined && { path }),
    ...(id !== undefined && { id }),
    ...(parent !== undefined && { parent }),
    ...(approxValues !== undefined && { approx_values: approxValues }),
  }));
}

function candidateLiterals(input: string, candidates: readonly TermCandidate[]): string[] {
  const all = [
    input,
    ...candidates.flatMap(({ id, parent, path, term }) => [term, path, id, parent]),
  ];
  return [...new Set(all.filter((text): text is string => Boolean(text)))];
}

/** `no_filter`: nothing given narrows the analyses. */
export function noFilter(): McpError {
  return validationError('No filter narrows this call to part of the database.', {
    reason: 'no_filter',
  });
}

/**
 * `unknown_term`: an input matches no name in the database. `samples` and `publication` have no
 * vocabulary to list, so they carry a recovery of their own.
 *
 * @param hint - What to do instead, where the input itself says it.
 * @param nearest - Up to five names by edit distance. Empty for `samples` and `publication`.
 */
export function unknownTerm(details: {
  readonly database: DatabaseId;
  readonly field: FilterName;
  readonly hint?: string;
  readonly input: string;
  readonly nearest?: readonly TermCandidate[];
}): McpError {
  const { database, field, hint = RECOVERY_FOR_UNLISTED[field], input, nearest = [] } = details;
  const suggestion =
    nearest.length > 0 ? ` Nearest names: ${nearest.map(describeCandidate).join('; ')}.` : '';
  return notFound(
    `Nothing in ${database} matches "${input}" for ${field}.${suggestion}`,
    {
      reason: 'unknown_term',
      field,
      input,
      candidates: candidateData(nearest),
      ...(hint && { recovery: { hint } }),
    },
    { literals: candidateLiterals(input, nearest) },
  );
}

/**
 * `ambiguous_term`: an input matches several names, or more than a filter may hold.
 *
 * @param total - How many matched, when `candidates` lists only some of them.
 */
export function ambiguousTerm(details: {
  readonly candidates: readonly TermCandidate[];
  readonly database: DatabaseId;
  readonly field: FilterName;
  readonly input: string;
  readonly total?: number;
}): McpError {
  const { candidates, database, field, input, total = candidates.length } = details;
  const listed = total > candidates.length ? ', among them' : '';
  const hint = RECOVERY_FOR_SEVERAL_SAMPLES[field];
  const what = hint ? 'samples' : `names for ${field}`;
  return validationError(
    `"${input}" matches ${total} ${what} in ${database}${listed}: ${candidates.map(describeCandidate).join('; ')}.`,
    {
      reason: 'ambiguous_term',
      field,
      input,
      candidates: candidateData(candidates),
      ...(hint && { recovery: { hint } }),
    },
    { literals: candidateLiterals(input, candidates) },
  );
}

/**
 * `unsupported_filter`: the database has no data for a filter, or the filter can't be applied to the
 * counts asked for.
 *
 * @param why - One sentence that names the filter.
 * @param hint - Replaces the contract's recovery. See {@link SCOPED_COUNT_HINTS}.
 */
export function unsupportedFilter(details: {
  readonly database: DatabaseId;
  readonly field: FilterName;
  readonly hint?: string;
  readonly why: string;
}): McpError {
  const { database, field, hint, why } = details;
  return validationError(why, {
    reason: 'unsupported_filter',
    field,
    database,
    ...(hint && { recovery: { hint } }),
  });
}

/** Recoveries for filters that can't scope a vocabulary's counts. */
export const SCOPED_COUNT_HINTS = {
  years: 'Set year_from and year_to to the same year, or leave them out.',
  variable: (variable: string) =>
    `Leave out ${variable}, or read it with rockchem_search_analyses.`,
} as const;

/**
 * `conflicting_filters`: two inputs contradict each other.
 *
 * @param why - One sentence that names both.
 */
export function conflictingFilters(fields: readonly FilterName[], why: string): McpError {
  return validationError(why, { reason: 'conflicting_filters', fields });
}

/**
 * `invalid_area`: the coordinates don't bound an area.
 *
 * @param why - One sentence that says what is wrong with them.
 */
export function invalidArea(field: 'bbox' | 'near' | 'polygon', why: string): McpError {
  return validationError(why, { reason: 'invalid_area', field });
}

/** `invalid_cursor`: a cursor that leads to no page under the call's filters. */
export function invalidCursor(): McpError {
  return new McpError(
    JsonRpcErrorCode.InvalidParams,
    'This cursor does not fit these filters: they differ from those that produced it, or it was changed.',
    { reason: 'invalid_cursor' },
  );
}

/** Most variables one call may hold after groups such as `REE` are expanded. */
export const MAX_VARIABLES = 40;

/** `too_many_variables`: more than {@link MAX_VARIABLES} after expansion. */
export function tooManyVariables(count: number): McpError {
  return validationError(
    `These variables expand to ${count}, and one call holds at most ${MAX_VARIABLES}.`,
    { reason: 'too_many_variables', field: 'variables', count, limit: MAX_VARIABLES },
  );
}

/** Most analyses any scan reads, whatever `max_analyses` asks for. */
export const MAX_SCAN_ANALYSES = 20_000;

/**
 * `too_broad`: more analyses match than the call reads, and a partial read would be biased.
 *
 * @param callerSetsMax - From `ScanOptions`. The message suggests raising `max_analyses` only when
 * the tool has that input and the largest value would be enough.
 * @param outOfTime - True when the time budget ended the read, so a larger maximum can't help.
 */
export function tooBroad(details: {
  readonly callerSetsMax: boolean;
  readonly database: DatabaseId;
  readonly limit: number;
  readonly matchingApprox: number;
  readonly outOfTime?: boolean;
}): McpError {
  const { callerSetsMax, database, limit, matchingApprox, outOfTime = false } = details;
  const matching = `About ${matchingApprox} analyses match in ${database}`;
  const why = outOfTime
    ? `${matching}, more than this call had time to read.`
    : `${matching}, and this call reads at most ${limit}.`;
  const canRaise =
    callerSetsMax && !outOfTime && limit < MAX_SCAN_ANALYSES && matchingApprox <= MAX_SCAN_ANALYSES;
  return validationError(
    canRaise ? `${why} Set max_analyses to ${MAX_SCAN_ANALYSES} to read them all.` : why,
    {
      reason: 'too_broad',
      ...(callerSetsMax && { field: 'max_analyses' }),
      database,
      matching_approx: matchingApprox,
      limit,
      out_of_time: outOfTime,
    },
  );
}

/**
 * `upstream_busy`: the request queue is full or slow, or the database asked for fewer requests.
 *
 * @param retryAfterSeconds - Always sent, because the recovery tells the caller to wait that long.
 */
export function upstreamBusy(details: {
  readonly cause: unknown;
  readonly database: DatabaseId;
  readonly retryAfterSeconds: number;
}): McpError {
  const { cause, database, retryAfterSeconds } = details;
  return rateLimited(
    `${database} can't take another request right now. Try again in ${retryAfterSeconds} seconds.`,
    { reason: 'upstream_busy', database, retryAfter: retryAfterSeconds },
    { cause },
  );
}

const UNAVAILABLE: ReadonlySet<number> = new Set([
  JsonRpcErrorCode.RateLimited,
  JsonRpcErrorCode.ServiceUnavailable,
  JsonRpcErrorCode.Timeout,
]);

/** Whether a call's time ran out before anything was read. */
export function isTimeout(error: unknown): boolean {
  return error instanceof McpError && error.code === JsonRpcErrorCode.Timeout;
}

/** Whether a call's time ran out, before anything was read or in the middle of a scan. */
export function ranOutOfTime(error: unknown): boolean {
  return isTimeout(error) || (error instanceof McpError && error.data?.out_of_time === true);
}

/** Whether an error says that the database can't answer now, or that the call's time is up. */
export function isUnavailable(error: unknown): boolean {
  return error instanceof McpError && UNAVAILABLE.has(error.code);
}

/**
 * Answers `undefined` in place of something a response can do without, when the database can't give it
 * now. Any other failure, and the caller's own abort, goes through.
 */
export async function ifAvailable<T>(work: Promise<T>, call: Call): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if (call.ctx.signal.aborted || !isUnavailable(error)) throw error;
    return;
  }
}
