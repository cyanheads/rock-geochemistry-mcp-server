/**
 * @fileoverview Vocabularies of one database, cached, and the matching of callers' names against
 * them. The matching is pure and runs before any analysis is requested.
 * @module services/vocabulary/vocabulary-service
 */

import type { EarthchemClient, VocabularyField } from '../earthchem/earthchem-client.js';
import type { SearchFilters } from '../earthchem/earthchem-parameters.js';
import type { VocabularyEntry } from '../earthchem/earthchem-schemas.js';
import { materialNodes } from '../earthchem/query-planner.js';
import {
  ambiguousTerm,
  MAX_VARIABLES,
  type TermCandidate,
  tooManyVariables,
  unknownTerm,
} from '../errors.js';
import { mostValuesFirst } from '../measurements/order.js';
import { nodeName, nodePath } from '../resolved-query.js';
import { createSharedCache } from '../shared-cache.js';
import type {
  Call,
  DatabaseId,
  ResolvedTerm,
  ResolvedVariable,
  SimilarTerm,
  Term,
  TermField,
  TermFilter,
  VocabularyNode,
} from '../types.js';
import { familyForm, matchAuthor } from './author-matching.js';
import { exactForm, looseForm, plainWords, tidySpaces } from './name-folding.js';
import { namesMeant, otherSettings } from './term-aliases.js';
import {
  type IndexedNode,
  indexNodes,
  isAbove,
  type MatchedNodes,
  MIN_PARTIAL_LENGTH,
  matchTerm,
  nearestNames,
} from './term-matching.js';
import { type CatalogVariable, catalogVariables } from './variable-catalog.js';
import { matchVariable, nearestVariables, similarVariables } from './variable-matching.js';

/** A filter whose values `resolveTerms` looks up. */
export type NamedFilter = TermFilter | 'components' | 'minerals';

/** The nodes to match against, and the database to name in an error. */
export interface Vocabulary {
  readonly database: DatabaseId;
  readonly nodes: readonly VocabularyNode[];
}

/** Every input resolved, with the near misses that were left out. */
interface TermResolution {
  /** One per input, in the caller's order. */
  readonly resolved: readonly ResolvedTerm[];
  /** At most five, most values first. */
  readonly similar: readonly SimilarTerm[];
}

/** Every variable input resolved. */
interface VariableResolution {
  /**
   * At most five, most values first: other forms of a requested ratio, such as `(I)`, `(T)`, and
   * `(0)`, other codes with the same meaning, and the same code in a group that makes it another
   * variable.
   */
  readonly similar: readonly SimilarTerm[];
  /** In the caller's order, a group's variables together, without repeats. */
  readonly variables: readonly ResolvedVariable[];
}

/** Gives `ResolvedVariable.id` for the group and code of a recorded value. */
export type VariableNamer = (group: string, code: string) => string;

/** Cached vocabularies of one database, and lookups against them. */
export interface VocabularyService {
  /**
   * A vocabulary as nodes, every level of a nested one in the same list, nodes that differ only in
   * case or spaces merged. Kept for 24 hours whole, and for an hour under filters.
   *
   * @param scopes - Filters to count under, one request each, with counts added up by node. An empty
   * list reads the whole database.
   * @throws `upstream_busy`, `ServiceUnavailable`, `Timeout`
   */
  nodes(
    field: VocabularyField,
    scopes: readonly SearchFilters[],
    call: Call,
  ): Promise<readonly VocabularyNode[]>;

  /**
   * {@link resolveTerms} against this database's vocabulary for the filter.
   * @throws `unknown_term`, `ambiguous_term`, `unsupported_filter` for `components` where the
   * database has none, and what `nodes` throws
   */
  resolveTerms(filter: NamedFilter, inputs: readonly string[], call: Call): Promise<TermResolution>;

  /**
   * {@link resolveVariables} against this database's variables.
   * @throws `unknown_term`, `ambiguous_term`, `too_many_variables`, and what `nodes` throws
   */
  resolveVariables(inputs: readonly string[], call: Call): Promise<VariableResolution>;

  /**
   * The function that names recorded values the way `resolveVariables` names requested ones. Needed
   * for a scan that keeps every variable.
   */
  variableNamer(call: Call): Promise<VariableNamer>;
}

const HOUR_MS = 3_600_000;

/** Above the number of vocabularies a database has, so only age removes one. */
const MAX_WHOLE_VOCABULARIES = 14;

/** Names kept over a database's vocabularies under filters. A name takes about 0.3 KB, as measured. */
const MAX_SCOPED_NODES = 150_000;

/** Characters of a key that take about the space of one name. */
const KEY_CHARACTERS_PER_NODE = 300;

const VOCABULARY_FIELDS: Readonly<Record<NamedFilter, VocabularyField>> = {
  authors: 'authors',
  components: 'analysisTypes',
  expeditions: 'expeditions',
  features: 'geoFeatures',
  laboratories: 'laboratories',
  minerals: 'analysisTypes',
  sample_types: 'taxons',
  tectonic_settings: 'tectonicSettings',
};

/** The same for filters that list the same terms in another order. */
function scopeKey(field: VocabularyField, scope: SearchFilters): string {
  const filters = Object.entries(scope)
    .map(([filter, value]) => [
      filter,
      Array.isArray(value) ? value.map((term) => JSON.stringify(term)).sort() : value,
    ])
    .sort(([one], [other]) => (String(one) < String(other) ? -1 : 1));
  return JSON.stringify([field, filters]);
}

/** Creates the vocabulary service of the client's database, with its own caches. */
export function createVocabularyService(client: EarthchemClient): VocabularyService {
  const { database } = client;
  const whole = createSharedCache<readonly VocabularyNode[]>({
    maxWeight: MAX_WHOLE_VOCABULARIES,
    ttlMs: 24 * HOUR_MS,
  });
  const scoped = createSharedCache<readonly VocabularyNode[]>({
    maxWeight: MAX_SCOPED_NODES,
    ttlMs: HOUR_MS,
    weigh: (nodes, key) => nodes.length + Math.ceil(key.length / KEY_CHARACTERS_PER_NODE),
  });

  function readNodes(
    field: VocabularyField,
    scope: SearchFilters,
    call: Call,
  ): Promise<readonly VocabularyNode[]> {
    const cache = Object.keys(scope).length === 0 ? whole : scoped;
    return cache.get(scopeKey(field, scope), call, async (shared) =>
      toNodes(await client.vocabulary(field, scope, shared)),
    );
  }

  const service: VocabularyService = {
    async nodes(field, scopes, call) {
      const [scope = {}, ...others] = scopes;
      if (others.length === 0) return readNodes(field, scope, call);
      const counted = await Promise.all(scopes.map((each) => readNodes(field, each, call)));
      return mergeNodes(counted.flat());
    },

    async resolveTerms(filter, inputs, call) {
      const nodes = await service.nodes(VOCABULARY_FIELDS[filter], [], call);
      return resolveTerms(filter, inputs, { database, nodes: selectable(filter, database, nodes) });
    },

    async resolveVariables(inputs, call) {
      const nodes = await service.nodes('variables', [], call);
      return resolveVariables(inputs, { database, nodes });
    },

    async variableNamer(call) {
      return catalogVariables(await service.nodes('variables', [], call)).nameOf;
    },
  };
  return service;
}

/** The nodes of a filter's vocabulary that the filter can select. */
function selectable(
  filter: NamedFilter,
  database: DatabaseId,
  nodes: readonly VocabularyNode[],
): readonly VocabularyNode[] {
  if (filter === 'components') return materialNodes('component', database, nodes);
  return filter === 'minerals' ? mineralNodes(nodes) : nodes;
}

function mineralNodes(nodes: readonly VocabularyNode[]): VocabularyNode[] {
  return nodes.filter(({ path }) => path.length === 2 && path[0] === 'mineral');
}

/** Adds up nodes that have the same path. The first one's path is the one shown. */
function mergeNodes(nodes: Iterable<VocabularyNode>): VocabularyNode[] {
  const merged = new Map<string, VocabularyNode>();
  for (const node of nodes) {
    const key = JSON.stringify(node.path.map(exactForm));
    const known = merged.get(key);
    if (!known) {
      merged.set(key, node);
      continue;
    }
    const spelled = new Set(known.spellings.map((spelling) => JSON.stringify(spelling)));
    const added = node.spellings.filter((spelling) => !spelled.has(JSON.stringify(spelling)));
    merged.set(key, {
      approxValues: known.approxValues + node.approxValues,
      isBranch: known.isBranch || node.isBranch,
      path: known.path,
      spellings: [...known.spellings, ...added],
    });
  }
  return [...merged.values()];
}

function* flatten(
  entries: readonly VocabularyEntry[],
  parent?: VocabularyNode,
): Generator<VocabularyNode> {
  for (const { children, name, values } of entries) {
    const node: VocabularyNode = {
      approxValues: values,
      isBranch: children !== undefined,
      path: parent ? [...parent.path, tidySpaces(name)] : [tidySpaces(name)],
      spellings: [parent ? [...parent.spellings[0], name] : [name]],
    };
    yield node;
    if (children) yield* flatten(children, node);
  }
}

/**
 * Flattens a vocabulary's entries into nodes. Names that differ only in case or in spaces are one
 * node with several spellings, counts added.
 */
export function toNodes(entries: readonly VocabularyEntry[]): VocabularyNode[] {
  return mergeNodes(flatten(entries));
}

/** Most names one filter may hold. */
const MAX_NAMES = 100;

/** Most names an `ambiguous_term` error lists. It gives the full count beside them. */
const MAX_CANDIDATES = 25;

const MAX_NEAREST = 5;
const MAX_SIMILAR = 5;

/** Filters and fields whose names have a path. */
const NESTED: ReadonlySet<string> = new Set([
  'components',
  'features',
  'minerals',
  'sample_types',
] satisfies NamedFilter[]);

/**
 * Looks up each input in stages: path, common name, exact, loose, path words, partial. The first
 * stage that matches wins, and one bad input fails the call. Authors are looked up by family name and initials
 * first.
 *
 * A feature type such as `VOLCANIC_ARC` stands for every name under it, because the API selects
 * features by name only.
 *
 * @param filter - Names the filter in errors and in `similar`. For `minerals` and `components` the
 * nodes are those of `analysisTypes` that the filter can select.
 * @throws `unknown_term` with up to five nearest names, or `ambiguous_term` with the names that
 * matched, also when the filter would hold more than 100 names.
 */
export function resolveTerms(
  filter: NamedFilter,
  inputs: readonly string[],
  vocabulary: Vocabulary,
): TermResolution {
  const { database } = vocabulary;
  const index = indexNodes(vocabulary.nodes);

  function toCandidate(node: VocabularyNode, name: string): TermCandidate {
    const { approxValues } = node;
    return { term: name, approxValues, ...(NESTED.has(filter) && { path: nodePath(node) }) };
  }

  function ambiguous(input: string, nodes: readonly VocabularyNode[]) {
    const candidates = nodes
      .toSorted(mostValuesFirst)
      .slice(0, MAX_CANDIDATES)
      .map((node) => toCandidate(node, nodeName(node)));
    return ambiguousTerm({ candidates, database, field: filter, input, total: nodes.length });
  }

  function unknown(input: string) {
    const settings = otherSettings(database, filter, input);
    if (settings !== undefined) {
      const hint = `Set ${settings}, then call this tool again.`;
      return unknownTerm({ database, field: filter, hint, input });
    }
    const nearest = nearestNames(input, index, MAX_NEAREST).map(([{ name, node }, ...sharing]) =>
      // A name that several nodes share selects them all, so no one path stands for it.
      sharing.length > 0
        ? { term: name, approxValues: node.approxValues }
        : toCandidate(node, name),
    );
    return unknownTerm({ database, field: filter, input, nearest });
  }

  function lookUp(input: string): { isNarrower: boolean; nodes: MatchedNodes } {
    const match =
      (filter === 'authors' ? matchAuthor(input, index) : undefined) ??
      matchTerm(input, index, namesMeant(filter, input));
    if (match.outcome === 'none') throw unknown(input);
    if (match.outcome === 'found') {
      return { isNarrower: match.isNarrower ?? false, nodes: match.nodes };
    }
    throw ambiguous(
      input,
      match.nodes.map(({ node }) => node),
    );
  }

  const matches = inputs.map((input) => ({ input, ...lookUp(input) }));
  const resolved = matches.map(({ input, isNarrower, nodes }): ResolvedTerm => {
    const [first, ...others] = nodes.flatMap((match) =>
      filter === 'features' && match.keys.length === 1
        ? index.filter((named) => isAbove(match, named)).map(({ node }) => node)
        : [match.node],
    );
    if (!first) throw unknown(input);
    return { input, isNarrower, nodes: [first, ...others] };
  });

  const tooWide = resolved.find(({ nodes }) => nodes.length > MAX_NAMES);
  if (tooWide) throw ambiguous(tooWide.input, tooWide.nodes);
  const selected = new Set(resolved.flatMap(({ nodes }) => nodes));
  if (selected.size > MAX_NAMES) throw ambiguous(inputs.join(', '), [...selected]);

  return { resolved, similar: similarTerms(filter, matches, index) };
}

function isPart(part: string, whole: string): boolean {
  return part.length >= MIN_PARTIAL_LENGTH && whole.includes(part);
}

/**
 * Names close to the selected ones that weren't selected: those that contain a selected name, those
 * whose words are all in a selected name, and those that contain what the caller wrote where the name
 * used says more. For authors, others with the same family name.
 */
function similarTerms(
  filter: NamedFilter,
  matches: readonly {
    readonly input: string;
    readonly isNarrower: boolean;
    readonly nodes: MatchedNodes;
  }[],
  index: readonly IndexedNode[],
): SimilarTerm[] {
  const selected = matches.flatMap(({ nodes }) => nodes);
  const isIncluded = (node: IndexedNode) =>
    selected.some((other) => other === node || isAbove(other, node));

  let isClose: (node: IndexedNode) => boolean;
  if (filter === 'authors') {
    const families = new Set(selected.map(familyForm));
    isClose = (node) => families.has(familyForm(node));
  } else {
    const wanted = [
      ...selected.map(({ loose }) => loose),
      ...matches.flatMap(({ input, isNarrower }) => (isNarrower ? [looseForm(input)] : [])),
    ];
    const selectedWords = selected.map(({ name }) => new Set(plainWords(name)));
    isClose = ({ keys, loose, name }) => {
      // A feature type isn't a place, so "SUMISU RIFT" isn't close to `RIFT`.
      if (filter === 'features' && keys.length === 1) return false;
      if (wanted.some((close) => isPart(close, loose))) return true;
      // Whole words only: `RAT` isn't part of "KAAPVAAL CRATON".
      const words = plainWords(name);
      return words.length > 0 && selectedWords.some((all) => words.every((word) => all.has(word)));
    };
  }

  return index
    .filter((node) => isClose(node) && !isIncluded(node))
    .map(({ node }) => node)
    .toSorted(mostValuesFirst)
    .slice(0, MAX_SIMILAR)
    .map((node) => ({ approxValues: node.approxValues, filter, term: nodePath(node) }));
}

/**
 * Looks up each input as `GROUP:CODE`, then as a code, then in the alias table, then as a code in any
 * case. A code found in several mass-fraction groups is one variable, and the one a bare code means
 * when other groups have the code as well.
 *
 * @throws `unknown_term`, `ambiguous_term`, or `too_many_variables`.
 */
export function resolveVariables(
  inputs: readonly string[],
  vocabulary: Vocabulary,
): VariableResolution {
  const { database } = vocabulary;
  const catalog = catalogVariables(vocabulary.nodes);
  const field = 'variables';
  const toCandidate = ({ approxValues, id }: CatalogVariable) => ({ approxValues, term: id });

  const selected = new Map<
    string,
    CatalogVariable & Pick<ResolvedVariable, 'alternatives' | 'input'>
  >();
  for (const input of inputs) {
    const match = matchVariable(input, catalog);
    if (match.outcome === 'none') {
      const nearest = nearestVariables(input, catalog, MAX_NEAREST).map(toCandidate);
      throw unknownTerm({ database, field, input, nearest });
    }
    if (match.outcome === 'ambiguous') {
      const candidates = match.variables.map(toCandidate);
      throw ambiguousTerm({ candidates, database, field, input });
    }
    for (const variable of match.variables) {
      if (selected.has(variable.id)) continue;
      const others = match.variables.map(({ id }) => id).filter((id) => id !== variable.id);
      const hasAlternatives = !match.isList && others.length > 0;
      selected.set(variable.id, {
        ...variable,
        input,
        ...(hasAlternatives && { alternatives: others }),
      });
    }
  }
  if (selected.size > MAX_VARIABLES) throw tooManyVariables(selected.size);

  const similar = similarVariables([...selected.values()], catalog, MAX_SIMILAR);
  return {
    similar: similar.map(({ approxValues, id }) => ({ approxValues, filter: field, term: id })),
    variables: [...selected.values()].map(({ alternatives, code, groups, id, input, label }) => ({
      code,
      groups,
      id,
      input,
      ...(alternatives && { alternatives }),
      ...(label !== undefined && { label }),
    })),
  };
}

/**
 * Compares a name the caller wrote with a recorded one: `exact` after trimming, collapsing spaces,
 * and folding case; `loose` after also dropping punctuation, diacritics, and a final plural `s`.
 */
export function matchName(input: string, name: string): 'exact' | 'loose' | undefined {
  if (exactForm(input) === exactForm(name)) return 'exact';
  const loose = looseForm(input);
  return loose !== '' && loose === looseForm(name) ? 'loose' : undefined;
}

/**
 * Turns nodes into listed terms, unordered. `materials` isn't here, because its terms are this
 * server's own: the source's `terms` makes them from `materialNodes`.
 *
 * @param nodes - Nodes of the field's vocabulary: `taxons` for `sample_types`, `analysisTypes` for
 * `minerals` and `components`, `citationTitles` for `publication_titles`. Those for `components` are
 * Astromat's, the only database that has them.
 */
export function toTerms(
  field: Exclude<TermField, 'materials'>,
  nodes: readonly VocabularyNode[],
): Term[] {
  switch (field) {
    case 'variables':
      return catalogVariables(nodes).variables.map(({ approxValues, groups, id, label }) => ({
        approxValues,
        groups,
        ...(label !== undefined && { label }),
        term: id,
      }));
    case 'publication_titles':
      // Titles join to papers by exact text, so each spelling is listed.
      return nodes.flatMap(({ approxValues, spellings }) =>
        spellings.map(([title = '']) => ({ approxValues, term: title })),
      );
    case 'components':
    case 'minerals':
      return selectable(field, 'astromat', nodes).map((node) => toTerm(field, node));
    default:
      return nodes.map((node) => toTerm(field, node));
  }
}

function toTerm(field: TermField, node: VocabularyNode): Term {
  return {
    approxValues: node.approxValues,
    ...(NESTED.has(field) && { path: nodePath(node) }),
    term: nodeName(node),
  };
}
