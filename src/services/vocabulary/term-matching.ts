/**
 * @fileoverview Finds the vocabulary nodes one name stands for. Stages run from the strictest to the
 * loosest, and the first that matches wins. Pure.
 * @module services/vocabulary/term-matching
 */

import { getOrAdd, mostValuesFirst } from '../measurements/order.js';
import { nodeName } from '../resolved-query.js';
import type { VocabularyNode } from '../types.js';
import {
  bareForm,
  closest,
  exactForm,
  foldDigraphs,
  foldedBareForm,
  foldedLooseForm,
  letterRuns,
  looseForm,
  plainText,
  plainWords,
  spacedWords,
  unaccented,
} from './name-folding.js';

/** A node with its names folded for comparison. */
export interface IndexedNode {
  /** Letters and digits of its own name. */
  readonly bare: string;
  /** Bare form with German `ae`/`oe`/`ue` digraphs folded per word (for laboratories). */
  readonly foldedBare: string;
  /** Loose form with German `ae`/`oe`/`ue` digraphs folded per word (for laboratories). */
  readonly foldedLoose: string;
  /** Words of its own name with German digraphs folded. */
  readonly foldedOwnWords: ReadonlySet<string>;
  /** Words of the whole path with German digraphs folded. */
  readonly foldedPathWords: ReadonlySet<string>;
  /** Exact form of its own name. */
  readonly key: string;
  /** Exact forms of the names from the root, its own last. */
  readonly keys: readonly string[];
  readonly loose: string;
  /** Its own name, the last of the path. */
  readonly name: string;
  readonly node: VocabularyNode;
  /** Words of its own name. */
  readonly ownWords: ReadonlySet<string>;
  /** Words of the whole path. */
  readonly pathWords: ReadonlySet<string>;
}

/** Nodes that could each be meant, at least one. */
export type MatchedNodes = readonly [IndexedNode, ...IndexedNode[]];

/**
 * What a name matched. `ambiguous` holds every node that could be meant. `isNarrower` is set when the
 * matched name says more than the input does.
 */
export type TermMatch =
  | {
      readonly isNarrower?: boolean;
      readonly nodes: MatchedNodes;
      readonly outcome: 'ambiguous' | 'found';
    }
  | { readonly outcome: 'none' };

/** Shortest text that counts as part of a longer name. */
export const MIN_PARTIAL_LENGTH = 3;

/**
 * The marks between the names of a path: `:`, and `>` unless a space comes before it and none after,
 * as in the name `>10 MM`.
 */
const PATH_MARK = /\s*:+\s*|\s+>\s+|(?<=\S)>\s*/;

function wordsOf(name: string): string[] {
  return [...spacedWords(name), ...plainWords(name)];
}

const indexes = new WeakMap<readonly VocabularyNode[], readonly IndexedNode[]>();

/**
 * A vocabulary's names, folded for lookups. Done once for each list, since the vocabulary service
 * keeps a list for a day and every call reads it.
 */
export function indexNodes(nodes: readonly VocabularyNode[]): readonly IndexedNode[] {
  const known = indexes.get(nodes);
  if (known) return known;
  const index = nodes.map((node): IndexedNode => {
    const name = nodeName(node);
    const own = wordsOf(name);
    const path = node.path.flatMap(wordsOf);
    return {
      bare: bareForm(name),
      foldedBare: foldedBareForm(name),
      foldedLoose: foldedLooseForm(name),
      foldedOwnWords: new Set(own.map(foldDigraphs)),
      foldedPathWords: new Set(path.map(foldDigraphs)),
      key: exactForm(name),
      keys: node.path.map(exactForm),
      loose: looseForm(name),
      name,
      node,
      ownWords: new Set(own),
      pathWords: new Set(path),
    };
  });
  indexes.set(nodes, index);
  return index;
}

/** Whether the first node is an ancestor of the second. */
export function isAbove(upper: IndexedNode, lower: IndexedNode): boolean {
  return (
    upper.keys.length < lower.keys.length &&
    upper.keys.every((key, level) => key === lower.keys[level])
  );
}

/** Drops nodes that another one selects already, since a node stands for its whole branch. */
function outermost(nodes: readonly IndexedNode[]): IndexedNode[] {
  return nodes.filter((node) => !nodes.some((other) => isAbove(other, node)));
}

function byPath(input: string, index: readonly IndexedNode[]): IndexedNode[] {
  const names = plainText(input).split(PATH_MARK).filter(Boolean).map(exactForm);
  if (names.length < 2) return [];
  const ending = index.filter(({ keys }) => {
    const skipped = keys.length - names.length;
    return skipped >= 0 && names.every((name, level) => name === keys[skipped + level]);
  });
  // A path from the root names one node, though a deeper one can end in the same names.
  const whole = ending.filter(({ keys }) => keys.length === names.length);
  return whole.length > 0 ? whole : outermost(ending);
}

/** Whether the input has every word of a name: "CI chondrite" has all of `CI`. */
function spellsOut(input: string, { name }: IndexedNode, foldUmlauts = false): boolean {
  const words = foldUmlauts ? plainWords(input).map(foldDigraphs) : plainWords(input);
  const target = foldUmlauts ? plainWords(name).map(foldDigraphs) : plainWords(name);
  return target.every((word) => words.includes(word));
}

function byWholeName(input: string, index: readonly IndexedNode[]): IndexedNode[] {
  const wanted = exactForm(input);
  return outermost(index.filter(({ key }) => key === wanted));
}

/**
 * Nodes whose path has every word, one of them in the node's own name. Of the shallowest, those whose
 * name the input spells out in full come first: "H chondrite" is `H`, not `H/L`.
 */
export function byWords(input: string, index: readonly IndexedNode[]): IndexedNode[] {
  return matchByWords(input, index, false).nodes;
}

/**
 * Whether every node in a Stage 4 loose match belongs to a single exact spelling per unfolded bare
 * form. Umlaut/digraph variants (`INSTITUT FUER MINERALOGIE` / `INSTITUT FUR MINERALOGIE`) differ in
 * unfolded `bare`, so they resolve together, while punctuation-only pairs (`B.R.G.M.` / `BRGM`) share
 * unfolded `bare` and stay ambiguous.
 */
function isOneLooseAnswer(nodes: readonly IndexedNode[], foldUmlauts: boolean): boolean {
  if (!foldUmlauts) return new Set(nodes.map(({ key }) => key)).size === 1;
  const keysByBare = new Map<string, Set<string>>();
  for (const { bare, key } of nodes) {
    getOrAdd(keysByBare, bare, () => new Set()).add(key);
  }
  return [...keysByBare.values()].every((keys) => keys.size === 1);
}

/**
 * Stage 5 lookup with optional two-way digraph folding for laboratories. Multi-node hits count as one
 * answer only when every node has a distinct unfolded spelling for the matched query words.
 */
function matchByWords(
  input: string,
  index: readonly IndexedNode[],
  foldUmlauts: boolean,
): { readonly isOneAnswer: boolean; readonly nodes: IndexedNode[] } {
  // `H3.4` as one word tells it from `H3-4`. Its parts are tried only when that finds nothing.
  let hit: { readonly nodes: IndexedNode[]; readonly words: readonly string[] } | undefined;
  for (const rawWords of [spacedWords(input), plainWords(input)]) {
    const words = foldUmlauts ? rawWords.map(foldDigraphs) : rawWords;
    const nodes = index.filter((node) => {
      const own = foldUmlauts ? node.foldedOwnWords : node.ownWords;
      const path = foldUmlauts ? node.foldedPathWords : node.pathWords;
      return words.every((word) => path.has(word)) && words.some((word) => own.has(word));
    });
    if (nodes.length > 0) {
      hit = { nodes, words };
      break;
    }
  }
  if (!hit) return { isOneAnswer: false, nodes: [] };
  const depth = Math.min(...hit.nodes.map(({ keys }) => keys.length));
  const shallowest = hit.nodes.filter(({ keys }) => keys.length === depth);
  const spelledOut = shallowest.filter((node) => spellsOut(input, node, foldUmlauts));
  const nodes = spelledOut.length > 0 ? spelledOut : shallowest;
  if (!foldUmlauts || nodes.length <= 1) return { isOneAnswer: nodes.length === 1, nodes };
  // Multiplicity from umlaut/digraph variants alone gives each node a distinct unfolded signature.
  const signatures = new Set(
    nodes.map((node) =>
      hit.words
        .map((folded) =>
          [...node.pathWords]
            .filter((word) => foldDigraphs(word) === folded)
            .sort()
            .join(','),
        )
        .join('|'),
    ),
  );
  return { isOneAnswer: signatures.size === nodes.length, nodes };
}

/**
 * Nodes whose name has a word that starts with the input. "Etna" is no part of `VIETNAM`. A digit that
 * follows makes another name: "Hayabusa" isn't `HAYABUSA2`, nor "Apollo 1" `APOLLO 11`.
 *
 * With `foldUmlauts`, folded partial matching requires the folded prefix to still meet
 * {@link MIN_PARTIAL_LENGTH} (so `sue` never shortens to `su`) and, when unfolded hits exist, only
 * adds names whose matched word folds to the same whole word (so `muen` never pulls `MUNCHEN`).
 */
function matchByPart(
  input: string,
  index: readonly IndexedNode[],
  foldUmlauts: boolean,
): { readonly isOneAnswer: boolean; readonly nodes: IndexedNode[] } {
  const part = unaccented(input);
  if (part.length < MIN_PARTIAL_LENGTH) return { isOneAnswer: false, nodes: [] };
  if (!foldUmlauts) {
    const wordStart = new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(part)}(?!\\p{N})`, 'u');
    const nodes = outermost(index.filter(({ name }) => wordStart.test(unaccented(name))));
    return { isOneAnswer: nodes.length === 1, nodes };
  }
  const wordSpan = (prefix: string) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(prefix)}(?!\\p{N})[\\p{L}\\p{N}]*`, 'gu');
  const unfoldedRe = wordSpan(part);
  const unfoldedHits: IndexedNode[] = [];
  const allowedFolded = new Set<string>();
  for (const node of index) {
    const spans = [...unaccented(node.name).matchAll(unfoldedRe)].map((match) => match[0]);
    if (spans.length === 0) continue;
    unfoldedHits.push(node);
    for (const span of spans) allowedFolded.add(foldDigraphs(span));
  }
  const foldedPart = foldDigraphs(part);
  if (foldedPart.length < MIN_PARTIAL_LENGTH) {
    const nodes = outermost(unfoldedHits);
    return { isOneAnswer: nodes.length === 1, nodes };
  }
  const foldedRe = wordSpan(foldedPart);
  const matchedEntries: { readonly foldedSpans: readonly string[]; readonly node: IndexedNode }[] =
    [];
  for (const node of index) {
    const spans = [...foldDigraphs(unaccented(node.name)).matchAll(foldedRe)].map(
      (match) => match[0],
    );
    if (spans.length === 0) continue;
    const usable =
      unfoldedHits.length > 0 ? spans.filter((span) => allowedFolded.has(span)) : spans;
    if (usable.length === 0) continue;
    matchedEntries.push({ foldedSpans: usable, node });
  }
  const nodes = outermost(matchedEntries.map(({ node }) => node));
  if (nodes.length <= 1) return { isOneAnswer: nodes.length === 1, nodes };
  const kept = new Set(nodes);
  const keptEntries = matchedEntries.filter(({ node }) => kept.has(node));
  const allFoldedSpans = new Set(keptEntries.flatMap(({ foldedSpans }) => foldedSpans));
  const unfoldedSignatures = new Set(
    keptEntries.map(({ foldedSpans, node }) => {
      const targetWords = new Set(foldedSpans.flatMap(letterRuns));
      return [
        ...new Set(letterRuns(node.name).filter((word) => targetWords.has(foldDigraphs(word)))),
      ]
        .sort()
        .join('|');
    }),
  );
  return {
    isOneAnswer: allFoldedSpans.size === 1 && unfoldedSignatures.size === nodes.length,
    nodes,
  };
}

/** A match on all the nodes, or an ambiguous one where they don't count as one answer. */
export function matched(
  nodes: readonly IndexedNode[],
  isOneAnswer: boolean,
): Exclude<TermMatch, { outcome: 'none' }> | undefined {
  const [first, ...others] = nodes;
  if (!first) return;
  return { nodes: [first, ...others], outcome: isOneAnswer ? 'found' : 'ambiguous' };
}

/**
 * Looks a name up as a path, then as the names it is known to mean, then as a whole name, then
 * without accents, punctuation, and a plural `s`, then by the words of the path, then as the start of
 * a word in a name. A whole name selects every node that has it, a loose one as long as it leads to one spelling,
 * and the last two stages a single node (or umlaut/digraph spelling variants under `foldUmlauts`).
 *
 * @param meant - Names or paths on record that the input stands for by common use.
 */
export function matchTerm(
  input: string,
  index: readonly IndexedNode[],
  meant: readonly string[],
  options?: { readonly foldUmlauts?: boolean },
): TermMatch {
  const foldUmlauts = options?.foldUmlauts === true;
  const looseName = foldUmlauts ? foldedLooseForm(input) : looseForm(input);
  const bareName = foldUmlauts ? foldedBareForm(input) : bareForm(input);
  const stages = [
    () => matched(byPath(input, index), true),
    () =>
      matched(
        meant.flatMap((name) => [...byPath(name, index), ...byWholeName(name, index)]),
        true,
      ),
    () => matched(byWholeName(input, index), true),
    () => {
      const bareOf = (node: IndexedNode) => (foldUmlauts ? node.foldedBare : node.bare);
      const looseOf = (node: IndexedNode) => (foldUmlauts ? node.foldedLoose : node.loose);
      const alike = outermost(
        // `C.N.R.S.` ends in a letter and `CNRS` in what looks like a plural.
        index.filter(
          (node) => node.bare !== '' && (bareOf(node) === bareName || looseOf(node) === looseName),
        ),
      );
      // The plural counts where it tells two names apart: `Saint-Paul` isn't "SAINT PAULS".
      const samePlural = alike.filter((node) => bareOf(node) === bareName);
      const closest = samePlural.length > 0 ? samePlural : alike;
      return matched(closest, isOneLooseAnswer(closest, foldUmlauts));
    },
    ...[matchByWords, matchByPart].map((stage) => () => {
      const { isOneAnswer, nodes } = stage(input, index, foldUmlauts);
      const match = matched(nodes, isOneAnswer);
      return (
        match && {
          ...match,
          isNarrower: nodes.some((node) => !spellsOut(input, node, foldUmlauts)),
        }
      );
    }),
  ];
  for (const stage of stages) {
    const match = stage();
    if (match) return match;
  }
  return { outcome: 'none' };
}

/**
 * The names closest to one that matched nothing, by edit distance over letters and digits, then most
 * values first. Nodes that share a name are one entry, most values first too.
 */
export function nearestNames(
  input: string,
  index: readonly IndexedNode[],
  count: number,
): MatchedNodes[] {
  const wanted = bareForm(input);
  const byName = new Map<string, [IndexedNode, ...IndexedNode[]]>();
  for (const node of index.toSorted((a, b) => mostValuesFirst(a.node, b.node))) {
    const sharing = byName.get(node.key);
    if (sharing) sharing.push(node);
    else byName.set(node.key, [node]);
  }
  return closest(wanted, byName.values(), ([{ bare }]) => [bare], count);
}
