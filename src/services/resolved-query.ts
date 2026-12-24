/**
 * @fileoverview Pure helpers over a `ResolvedQuery`: its canonical key, which filters it holds, and
 * a copy without some of them.
 * @module services/resolved-query
 */

import {
  type FilterName,
  type ResolvedQuery,
  type ResolvedTerm,
  TERM_FILTERS,
  type VocabularyNode,
} from './types.js';

/** Joins the names of a nested term, in the form the filters accept as input. */
export const PATH_SEPARATOR = ' > ';

/** A node's full path as one string: `igneous > volcanic > mafic`. A flat name comes back alone. */
export function nodePath(node: VocabularyNode): string {
  return node.path.join(PATH_SEPARATOR);
}

function sortedPaths(nodes: readonly VocabularyNode[]): string[] {
  return [...new Set(nodes.map(nodePath))].sort();
}

function selectedPaths(terms: readonly ResolvedTerm[] = []): string[] {
  return sortedPaths(terms.flatMap((term) => term.nodes));
}

/**
 * The query's canonical form: two queries that select the same analyses and read the same variables
 * share it, however the caller spelled or ordered the names. Use it in cache keys, and hashed in a
 * cursor. Add whatever else a cached value depends on, such as scan options.
 */
export function queryKey(query: ResolvedQuery): string {
  const sampleIds = new Set(query.samples.map(({ id }) => id));
  const citationNumbers = new Set(query.publications.map(({ citationNumber }) => citationNumber));
  return JSON.stringify([
    query.database,
    query.material.kind === 'any' ? [] : sortedPaths(query.material.nodes),
    TERM_FILTERS.map((filter) => selectedPaths(query.terms[filter])),
    [...sampleIds].sort(),
    [...citationNumbers].sort((a, b) => a - b),
    query.area ?? null,
    [query.years?.from ?? null, query.years?.to ?? null],
    query.variables.map(({ code, groups }) => JSON.stringify([code, ...[...groups].sort()])).sort(),
    query.sampleName?.toLowerCase() ?? null,
  ]);
}

/**
 * Filters that are set, in the order the tools document them. `material` is listed unless it is
 * `any`; a call that names minerals or components lists `minerals` or `components` in its place.
 */
export function activeFilters(query: ResolvedQuery): FilterName[] {
  const { area, material, publications, sampleName, samples, terms, variables, years } = query;
  const givenMaterial: FilterName = material.kind === 'mineral' ? 'minerals' : 'components';
  const active: (FilterName | false | undefined)[] = [
    ...TERM_FILTERS.map((filter) => (terms[filter]?.length ? filter : false)),
    material.kind !== 'any' && (material.given.length > 0 ? givenMaterial : 'material'),
    samples.length > 0 && 'samples',
    area?.kind,
    publications.length > 0 && 'publication',
    years?.from !== undefined && 'year_from',
    years?.to !== undefined && 'year_to',
    variables.length > 0 && 'variables',
    sampleName !== undefined && 'name',
  ];
  return active.filter((filter) => filter !== false && filter !== undefined);
}

/** Filters that match too much of a database to search it by. */
const BROAD_FILTERS: ReadonlySet<FilterName> = new Set([
  'material',
  'variables',
  'year_from',
  'year_to',
]);

/** Whether the filters select part of the database rather than most of it. */
export function isNarrowed(query: ResolvedQuery): boolean {
  return activeFilters(query).some((filter) => !BROAD_FILTERS.has(filter));
}

/**
 * The query without some of its filters, for counts such as "what would match without this one".
 * Leaving out `material`, `minerals`, or `components` selects every material. The two year bounds
 * go together.
 */
export function omitFilters(query: ResolvedQuery, omitted: readonly FilterName[]): ResolvedQuery {
  const drop = new Set(omitted);
  const { area, publications, sampleName, samples, terms, variables, years, ...rest } = query;
  const anyMaterial = drop.has('material') || drop.has('minerals') || drop.has('components');
  return {
    ...rest,
    material: anyMaterial ? { kind: 'any', given: [], nodes: [] } : rest.material,
    publications: drop.has('publication') ? [] : publications,
    samples: drop.has('samples') ? [] : samples,
    terms: Object.fromEntries(
      Object.entries(terms).filter(([filter]) => !drop.has(filter as FilterName)),
    ),
    variables: drop.has('variables') ? [] : variables,
    ...(area && !drop.has(area.kind) && { area }),
    ...(sampleName !== undefined && !drop.has('name') && { sampleName }),
    ...(years && !drop.has('year_from') && !drop.has('year_to') && { years }),
  };
}
