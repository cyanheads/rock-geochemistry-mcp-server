/**
 * @fileoverview Vocabularies of one database, cached, and the matching of callers' names against
 * them. The matching is pure and runs before any analysis is requested.
 * @module services/vocabulary/vocabulary-service
 */

import { readLookup } from '../call.js';
import { decodeEntities } from '../earthchem/decode-markup.js';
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
import { getOrAdd, mostValuesFirst } from '../measurements/order.js';
import { withoutPlaceholder } from '../measurements/values.js';
import { nodeName, nodePath } from '../resolved-query.js';
import { createSharedCache } from '../shared-cache.js';
import type {
  Call,
  DatabaseId,
  MethodCatalogEntry,
  ResolvedTerm,
  ResolvedVariable,
  SimilarTerm,
  Term,
  TermField,
  TermFilter,
  VocabularyNode,
} from '../types.js';
import { familyForms, matchAuthor, matchedAuthorFamilies } from './author-matching.js';
import { bareForm, closest, exactForm, looseForm, plainWords, tidySpaces } from './name-folding.js';
import { areOnePlace, withSamePlaces } from './place-names.js';
import { namesMeant, otherSettings } from './term-aliases.js';
import {
  byWords,
  type IndexedNode,
  indexNodes,
  isAbove,
  type MatchedNodes,
  MIN_PARTIAL_LENGTH,
  matched,
  matchTerm,
  nearestNames,
  type TermMatch,
} from './term-matching.js';
import { type CatalogVariable, catalogVariables } from './variable-catalog.js';
import {
  inputsOfRatio,
  matchVariable,
  nearestVariables,
  similarVariables,
} from './variable-matching.js';

/** A filter whose values `resolveTerms` looks up. */
export type NamedFilter = TermFilter | 'components' | 'minerals';

/** The nodes to match against, and the database to name in an error. */
export interface Vocabulary {
  readonly database: DatabaseId;
  readonly nodes: readonly VocabularyNode[];
  readonly unread?: number;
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
   * @param scope - Filters to count under. `{}` for the whole database.
   * @throws `upstream_busy`, `ServiceUnavailable`, `Timeout`
   */
  nodes(
    field: VocabularyField,
    scope: SearchFilters,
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

/** Names kept over a database's vocabularies under filters. A name takes about 0.3 KB. */
const MAX_SCOPED_NODES = 150_000;

/** Characters of a key that take about the space of one name. */
const KEY_CHARACTERS_PER_NODE = 300;

const VOCABULARY_FIELDS: Readonly<Record<NamedFilter, VocabularyField>> = {
  authors: 'authors',
  components: 'analysisTypes',
  expeditions: 'expeditions',
  features: 'geoFeatures',
  laboratories: 'laboratories',
  methods: 'methods',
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

  const service: VocabularyService = {
    nodes(field, scope, call) {
      const cache = Object.keys(scope).length === 0 ? whole : scoped;
      return cache.get(scopeKey(field, scope), call, async (shared) =>
        toNodes(await client.vocabulary(field, scope, shared)),
      );
    },

    async resolveTerms(filter, inputs, call) {
      const { value: nodes, unread } = await readLookup(call, (lookup) =>
        service.nodes(VOCABULARY_FIELDS[filter], {}, lookup),
      );
      return resolveTerms(filter, inputs, {
        database,
        nodes: selectable(filter, database, nodes),
        unread,
      });
    },

    async resolveVariables(inputs, call) {
      const { value: nodes, unread } = await readLookup(call, (lookup) =>
        service.nodes('variables', {}, lookup),
      );
      return resolveVariables(inputs, { database, nodes, unread });
    },

    async variableNamer(call) {
      return catalogVariables(await service.nodes('variables', {}, call)).nameOf;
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

function* flatten(
  entries: readonly VocabularyEntry[],
  parent?: VocabularyNode,
): Generator<VocabularyNode> {
  for (const { children, name, values } of entries) {
    const display = tidySpaces(decodeEntities(name));
    const node: VocabularyNode = {
      approxValues: values,
      isBranch: children !== undefined,
      path: parent ? [...parent.path, display] : [display],
      spellings: [parent ? [...parent.spellings[0], name] : [name]],
    };
    yield node;
    if (children) yield* flatten(children, node);
  }
}

/**
 * Flattens a vocabulary's entries into nodes. Names that differ only in case or in spaces are one
 * node with several spellings, counts added. It shows the first spelling's path.
 */
export function toNodes(entries: readonly VocabularyEntry[]): VocabularyNode[] {
  const merged = new Map<string, VocabularyNode>();
  for (const node of flatten(entries)) {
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

/** Most names one filter may hold. */
const MAX_NAMES = 100;

/** Most names an `ambiguous_term` error lists. It gives the full count beside them. */
const MAX_CANDIDATES = 25;

const MAX_NEAREST = 5;
const MAX_SIMILAR = 5;

/**
 * Most names of a vocabulary that an `unknown_term` error lists in full. PetDB's 28 tectonic settings
 * and Astromat's 12 expeditions and 18 components fit, and every other vocabulary has over 100 names.
 */
const MAX_WHOLE_LIST = 40;

/** Recovery for a place PetDB has no name for. Its samples are still found by where they are. */
const AREA_INSTEAD =
  'Call rockchem_list_terms with field features and part of the name as query, or leave features out and set near or bbox to the coordinates of the place. Lunar samples and meteorites need database astromat.';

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
 * features by name only. A place on record under two names of one type is selected under both.
 *
 * @param filter - Names the filter in errors and in `similar`. For `minerals` and `components` the
 * nodes are those of `analysisTypes` that the filter can select.
 * @throws `unknown_term` with up to five nearest names, or with every name of a vocabulary of up to 40.
 * `ambiguous_term` with the names that matched, also when the filter would hold more than 100 names.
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
    const other = otherSettings(database, filter, input);
    if (other !== undefined) {
      const base = `Set ${other.settings}, then call this tool again.`;
      const hint = other.note === undefined ? base : `${base} ${other.note}`;
      return unknownTerm({ database, field: filter, hint, input, unread: vocabulary.unread });
    }
    const areAllListed = index.length <= MAX_WHOLE_LIST;
    const count = areAllListed ? index.length : MAX_NEAREST;
    const nearest = nearestNames(input, index, count).map(([{ name, node }, ...sharing]) =>
      // A name that several nodes share selects them all, so no one path stands for it.
      sharing.length > 0
        ? { term: name, approxValues: node.approxValues }
        : toCandidate(node, name),
    );
    // Only PetDB has coordinates to search by.
    const hasAreas = filter === 'features' && database === 'petdb';
    return unknownTerm({
      areAllListed,
      unread: vocabulary.unread,
      database,
      field: filter,
      input,
      nearest,
      ...(hasAreas && { hint: AREA_INSTEAD }),
    });
  }

  function lookUp(input: string): { isNarrower: boolean; nodes: MatchedNodes } {
    const match =
      (filter === 'authors' ? matchAuthor(input, index) : undefined) ??
      matchTerm(input, index, namesMeant(filter, input), {
        foldUmlauts: filter === 'laboratories',
      });
    if (match.outcome === 'none') throw unknown(input);
    const isPlace = filter === 'features';
    if (match.outcome === 'found' || (isPlace && areOnePlace(match.nodes))) {
      const nodes = isPlace ? withSamePlaces(match.nodes, index) : match.nodes;
      return { isNarrower: match.isNarrower ?? false, nodes };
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

/** Whether a name goes on from one of its words as the part does: `LAU` in `CENTRAL LAU`, not `KOOLAU`. */
function startsAtWord(part: string, name: string): boolean {
  const words = plainWords(name);
  return (
    part.length >= MIN_PARTIAL_LENGTH &&
    words.some((_, start) => words.slice(start).join('').startsWith(part))
  );
}

/**
 * Names close to the selected ones that weren't selected: those that contain a selected name, those
 * whose words are all in a selected name, and those that contain what the caller wrote where the name
 * used says more. For a common name, those with its own words, as `REGOLITH BRECCIA` for "regolith".
 * For authors, others with the same family name.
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
    const families = new Set(
      matches.flatMap(({ input, nodes }) => [...matchedAuthorFamilies(input, nodes)]),
    );
    isClose = (node) => familyForms(node).some((family) => families.has(family));
  } else {
    const wanted = [
      ...selected.map(({ loose }) => loose),
      ...matches.flatMap(({ input, isNarrower }) => (isNarrower ? [looseForm(input)] : [])),
    ];
    const selectedWords = selected.map(({ name }) => new Set(plainWords(name)));
    // What a common name says word for word, beside what it means.
    const saidByWords = new Set(
      matches.flatMap(({ input }) =>
        namesMeant(filter, input).length > 0 ? byWords(input, index) : [],
      ),
    );
    isClose = (node) => {
      const { keys, loose, name } = node;
      // A feature type isn't a place, so "SUMISU RIFT" isn't close to `RIFT`.
      if (filter === 'features' && keys.length === 1) return false;
      if (saidByWords.has(node)) return true;
      // A rock's name can end in another's, as `TRACHYBASALT` does. A place's can't.
      const holds = (close: string) =>
        filter === 'features' ? startsAtWord(close, name) : isPart(close, loose);
      if (wanted.some(holds)) return true;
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

/** Every method input resolved, plus any method codes known from `/citations`. */
export interface MethodResolution extends TermResolution {
  /** Method codes unambiguously covered by the resolved methods (from `/citations`, when loaded). */
  readonly methodCodes?: readonly string[];
}

/** Turns `/citations` method catalog entries into vocabulary nodes (used on Astromat). */
export function methodNodesFromCatalog(entries: readonly MethodCatalogEntry[]): VocabularyNode[] {
  return entries.map(({ count, name, spellings }) => {
    const [first, ...rest] = spellings;
    return {
      approxValues: count,
      isBranch: false,
      path: [name],
      spellings: [[first], ...rest.map((spelling) => [spelling])],
    };
  });
}

const namedMethodIndexes = new WeakMap<readonly VocabularyNode[], readonly IndexedNode[]>();

/** Indexed non-placeholder method nodes, cached for as long as the vocabulary list is kept. */
function namedMethodIndex(nodes: readonly VocabularyNode[]): readonly IndexedNode[] {
  const known = namedMethodIndexes.get(nodes);
  if (known) return known;
  const index = indexNodes(
    nodes.filter((node) => withoutPlaceholder(nodeName(node)) !== undefined),
  );
  namedMethodIndexes.set(nodes, index);
  return index;
}

/** Matches a whole method name by exact, bare, or loose form (never partial/word stages). */
function matchWholeMethodName(
  input: string,
  index: readonly IndexedNode[],
): Exclude<TermMatch, { outcome: 'none' }> | undefined {
  const exact = exactForm(input);
  const whole = matched(
    index.filter(({ key }) => key === exact),
    true,
  );
  if (whole) return whole;
  const bare = bareForm(input);
  const loose = looseForm(input);
  if (bare === '' && loose === '') return;
  const alike = index.filter(
    (node) => node.bare !== '' && (node.bare === bare || node.loose === loose),
  );
  const samePlural = alike.filter((node) => node.bare === bare);
  const closestNodes = samePlural.length > 0 ? samePlural : alike;
  return matched(closestNodes, new Set(closestNodes.map(({ key }) => key)).size === 1);
}

/**
 * Whether `input` matches a named method by whole name alone (so PetDB can skip loading
 * `/citations` when every input is already a full method name).
 */
export function hasWholeMethodName(input: string, nodes: readonly VocabularyNode[]): boolean {
  return matchWholeMethodName(input, namedMethodIndex(nodes))?.outcome === 'found';
}

/**
 * Looks up analytical method inputs against a database's method vocabulary and optional per-database
 * `/citations` code ↔ name catalog. Exact/loose whole-name matches run first, then exact/bare code
 * matches (so codes like `ICPMS` or `TIMS` never fall into partial-name matches like
 * `LASER ABLATION MULTICOLLECTOR ICPMS`), then word/partial fallback.
 *
 * @throws `unknown_term`, `ambiguous_term`
 */
export function resolveMethods(
  inputs: readonly string[],
  vocabulary: Vocabulary,
  catalog?: readonly MethodCatalogEntry[],
): MethodResolution {
  const { database } = vocabulary;
  const index = namedMethodIndex(vocabulary.nodes);

  const byExactCode = new Map<string, IndexedNode[]>();
  const byBareCode = new Map<string, Map<string, IndexedNode[]>>();
  const codesByNodeKey = new Map<string, string[]>();
  const nodeByKey = new Map(index.map((entry) => [entry.key, entry]));

  for (const entry of catalog ?? []) {
    const indexed = nodeByKey.get(exactForm(entry.name));
    if (!indexed) continue;
    const nodeCodes = getOrAdd(codesByNodeKey, indexed.key, () => []);
    for (const code of entry.codes) {
      if (!nodeCodes.includes(code)) nodeCodes.push(code);
      const exactCode = exactForm(code);
      const exactList = getOrAdd(byExactCode, exactCode, () => []);
      if (!exactList.includes(indexed)) exactList.push(indexed);

      const bareCode = bareForm(code);
      if (bareCode !== '') {
        const byExact = getOrAdd(byBareCode, bareCode, () => new Map());
        const bareList = getOrAdd(byExact, exactCode, () => []);
        if (!bareList.includes(indexed)) bareList.push(indexed);
      }
    }
  }

  function toCandidate(node: VocabularyNode): TermCandidate {
    return { term: nodeName(node), approxValues: node.approxValues };
  }

  function ambiguous(input: string, nodes: readonly VocabularyNode[]) {
    const candidates = nodes.toSorted(mostValuesFirst).slice(0, MAX_CANDIDATES).map(toCandidate);
    return ambiguousTerm({ candidates, database, field: 'methods', input, total: nodes.length });
  }

  function unknown(input: string) {
    const wanted = bareForm(input);
    const ranked = index.toSorted((a, b) => mostValuesFirst(a.node, b.node));
    const nearest = closest(
      wanted,
      ranked,
      (item) => [item.bare, ...(codesByNodeKey.get(item.key) ?? []).map(bareForm)].filter(Boolean),
      MAX_NEAREST,
    ).map(({ node }) => toCandidate(node));
    return unknownTerm({ database, field: 'methods', input, nearest, unread: vocabulary.unread });
  }

  const explicitCodes = new Set<string>();

  function lookUp(input: string): { isNarrower: boolean; nodes: MatchedNodes } {
    const whole = matchWholeMethodName(input, index);
    if (whole) {
      if (whole.outcome === 'found') return { isNarrower: false, nodes: whole.nodes };
      throw ambiguous(
        input,
        whole.nodes.map(({ node }) => node),
      );
    }

    const exactCode = exactForm(input);
    const [firstExact, ...restExact] = byExactCode.get(exactCode) ?? [];
    if (firstExact) {
      explicitCodes.add(exactCode);
      return { isNarrower: false, nodes: [firstExact, ...restExact] };
    }

    const bareCode = bareForm(input);
    const bareMatches = bareCode !== '' ? byBareCode.get(bareCode) : undefined;
    if (bareMatches && bareMatches.size > 0) {
      if (bareMatches.size === 1) {
        const [[matchedExactCode, [first, ...rest]] = ['', []]] = bareMatches;
        if (first) {
          explicitCodes.add(matchedExactCode);
          return { isNarrower: false, nodes: [first, ...rest] };
        }
      }
      const all = [...new Set([...bareMatches.values()].flat())];
      throw ambiguous(
        input,
        all.map(({ node }) => node),
      );
    }

    const match = matchTerm(input, index, []);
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
  const resolved = matches.map(
    ({ input, isNarrower, nodes: [first, ...others] }): ResolvedTerm => ({
      input,
      isNarrower,
      nodes: [first.node, ...others.map(({ node }) => node)],
    }),
  );

  const tooWide = resolved.find(({ nodes }) => nodes.length > MAX_NAMES);
  if (tooWide) throw ambiguous(tooWide.input, tooWide.nodes);
  const selectedNodes = new Set(resolved.flatMap(({ nodes }) => nodes));
  if (selectedNodes.size > MAX_NAMES) throw ambiguous(inputs.join(', '), [...selectedNodes]);

  const selectedKeys = new Set(matches.flatMap(({ nodes }) => nodes.map(({ key }) => key)));
  const selectedCodes = [
    ...new Set([...selectedKeys].flatMap((key) => codesByNodeKey.get(key) ?? []).map(exactForm)),
  ].filter((code) => code.length >= MIN_PARTIAL_LENGTH);

  const byNameSimilar = similarTerms('methods', matches, index);
  const byCodeSimilar: SimilarTerm[] =
    selectedCodes.length === 0
      ? []
      : index
          .filter(
            (item) =>
              !selectedKeys.has(item.key) &&
              (codesByNodeKey.get(item.key) ?? []).some((code) => {
                const folded = exactForm(code);
                return selectedCodes.some(
                  (wanted) => folded.includes(wanted) || wanted.includes(folded),
                );
              }),
          )
          .map(({ node }) => ({
            approxValues: node.approxValues,
            filter: 'methods' as const,
            term: nodePath(node),
          }));
  const seenSimilar = new Set<string>();
  const similar = [...byNameSimilar, ...byCodeSimilar]
    .filter(({ term }) => {
      if (seenSimilar.has(term)) return false;
      seenSimilar.add(term);
      return true;
    })
    .sort(mostValuesFirst)
    .slice(0, MAX_SIMILAR);

  let methodCodes: string[] | undefined;
  if (catalog !== undefined) {
    const keptCodes = new Set<string>();
    for (const key of selectedKeys) {
      for (const code of codesByNodeKey.get(key) ?? []) {
        const folded = exactForm(code);
        const allNodesForCode = byExactCode.get(folded) ?? [];
        const allSelected =
          allNodesForCode.length > 0 && allNodesForCode.every((item) => selectedKeys.has(item.key));
        if (explicitCodes.has(folded) || allSelected) keptCodes.add(code);
      }
    }
    methodCodes = [...keptCodes];
  }

  return { resolved, similar, ...(methodCodes !== undefined && { methodCodes }) };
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
      const inputsNeeded = inputsOfRatio(input, catalog);
      if (inputsNeeded) {
        const hint = `Set variables to ${inputsNeeded.join(' and ')} in rockchem_build_sample_table, and work it out for each sample from the two.`;
        throw unknownTerm({ database, field, hint, input, unread: vocabulary.unread });
      }
      const nearest = nearestVariables(input, catalog, MAX_NEAREST).map(toCandidate);
      throw unknownTerm({ database, field, input, nearest, unread: vocabulary.unread });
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
