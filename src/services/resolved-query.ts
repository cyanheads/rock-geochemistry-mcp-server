/**
 * @fileoverview Pure helpers over a `ResolvedQuery`: its canonical key, which filters it holds, and
 * a copy without some of them.
 * @module services/resolved-query
 */

import {
  type FilterName,
  type Material,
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

/** A node's own name, the last of its path. */
export function nodeName({ path }: VocabularyNode): string {
  return path.at(-1) ?? path[0];
}

/** The filter that names what a material covers: `minerals` for minerals, else `components`. */
export function materialFilter(kind: Material): 'components' | 'minerals' {
  return kind === 'mineral' ? 'minerals' : 'components';
}

/** The IDs of the query's samples, each once, sorted. */
export function sampleIdsOf({ samples }: ResolvedQuery): string[] {
  return [...new Set(samples.map(({ id }) => id))].sort();
}

/** The citation numbers of the query's papers, each once, ascending. */
export function citationNumbersOf({ publications }: ResolvedQuery): number[] {
  return [...new Set(publications.map(({ citationNumber }) => citationNumber))].sort(
    (a, b) => a - b,
  );
}

function sortedPaths(nodes: readonly VocabularyNode[]): string[] {
  return [...new Set(nodes.map(nodePath))].sort();
}

function selectedPaths(terms: readonly ResolvedTerm[] = []): string[] {
  return sortedPaths(terms.flatMap((term) => term.nodes));
}

function sortedAuthorCitations(query: ResolvedQuery): number[] | null {
  if (query.authorCitations === undefined) return null;
  return [...new Set(query.authorCitations.map(({ citationNumber }) => citationNumber))].sort(
    (a, b) => a - b,
  );
}

/**
 * The query's canonical form: two queries that select the same analyses and read the same variables
 * share it, however the caller spelled or ordered the names. Use it in cache keys, and hashed in a
 * cursor. Add whatever else a cached value depends on, such as scan options.
 */
export function queryKey(query: ResolvedQuery): string {
  const authorCitations = sortedAuthorCitations(query);
  return JSON.stringify([
    query.database,
    query.material.kind === 'any' ? [] : sortedPaths(query.material.nodes),
    TERM_FILTERS.map((filter) => selectedPaths(query.terms[filter])),
    sampleIdsOf(query),
    citationNumbersOf(query),
    query.area ?? null,
    [query.years?.from ?? null, query.years?.to ?? null],
    query.variables.map(({ code, groups }) => JSON.stringify([code, ...[...groups].sort()])).sort(),
    query.sampleName?.toLowerCase() ?? null,
    ...(authorCitations === null ? [] : [authorCitations]),
  ]);
}

/**
 * Filters that are set, in the order the tools document them. `material` is listed unless it is
 * `any`; a call that names minerals or components lists `minerals` or `components` in its place.
 */
export function activeFilters(query: ResolvedQuery): FilterName[] {
  const { area, material, publications, sampleName, samples, terms, variables, years } = query;
  const active: (FilterName | false | undefined)[] = [
    ...TERM_FILTERS.map((filter) => (terms[filter]?.length ? filter : false)),
    material.kind !== 'any' &&
      (material.given.length > 0 ? materialFilter(material.kind) : 'material'),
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

/** Whether PetDB's `laboratories` filter holds a comma name and therefore can't narrow upstream. */
function isLocalOnlyLaboratory({
  database,
  terms,
}: Pick<ResolvedQuery, 'database' | 'terms'>): boolean {
  return (
    database === 'petdb' &&
    (terms.laboratories ?? []).some(({ nodes }) =>
      nodes.some(({ spellings }) => spellings.some(([name]) => name?.includes(',') === true)),
    )
  );
}

/** Whether Astromat's `methods` filter is set (applied locally only, never narrows upstream). */
function isLocalOnlyMethod({
  database,
  terms,
}: Pick<ResolvedQuery, 'database' | 'terms'>): boolean {
  return database === 'astromat' && (terms.methods?.length ?? 0) > 0;
}

/** Whether the filters select part of the database rather than most of it. */
export function isNarrowed(query: ResolvedQuery): boolean {
  const localLab = isLocalOnlyLaboratory(query);
  const localMethod = isLocalOnlyMethod(query);
  return activeFilters(query).some(
    (filter) =>
      !BROAD_FILTERS.has(filter) &&
      !(localLab && filter === 'laboratories') &&
      !(localMethod && filter === 'methods'),
  );
}

/**
 * The query without some of its filters, for counts such as "what would match without this one".
 * Leaving out `material`, `minerals`, or `components` selects every material. The two year bounds
 * go together. Leaving out `authors` drops any derived `authorCitations`; leaving out `publication`
 * or years keeps them so plan-time narrowing recomputes the citation set.
 */
export function omitFilters(query: ResolvedQuery, omitted: readonly FilterName[]): ResolvedQuery {
  const drop = new Set(omitted);
  const {
    area,
    authorCitations,
    methodCodes,
    publications,
    sampleName,
    samples,
    terms,
    variables,
    years,
    ...rest
  } = query;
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
    ...(authorCitations !== undefined && !drop.has('authors') && { authorCitations }),
    ...(methodCodes !== undefined && !drop.has('methods') && { methodCodes }),
    ...(sampleName !== undefined && !drop.has('name') && { sampleName }),
    ...(years && !drop.has('year_from') && !drop.has('year_to') && { years }),
  };
}
