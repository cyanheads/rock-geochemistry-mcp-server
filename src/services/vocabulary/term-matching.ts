/**
 * @fileoverview Finds the vocabulary nodes one name stands for. Stages run from the strictest to the
 * loosest, and the first that matches wins. Pure.
 * @module services/vocabulary/term-matching
 */

import { mostValuesFirst } from '../measurements/order.js';
import { nodeName } from '../resolved-query.js';
import type { VocabularyNode } from '../types.js';
import {
  bareForm,
  editDistance,
  exactForm,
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
    return {
      bare: bareForm(name),
      key: exactForm(name),
      keys: node.path.map(exactForm),
      loose: looseForm(name),
      name,
      node,
      ownWords: new Set(wordsOf(name)),
      pathWords: new Set(node.path.flatMap(wordsOf)),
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
function spellsOut(input: string, { name }: IndexedNode): boolean {
  const words = plainWords(input);
  return plainWords(name).every((word) => words.includes(word));
}

function byWholeName(input: string, index: readonly IndexedNode[]): IndexedNode[] {
  const wanted = exactForm(input);
  return outermost(index.filter(({ key }) => key === wanted));
}

/**
 * Nodes whose path has every word, one of them in the node's own name. Of the shallowest, those whose
 * name the input spells out in full come first: "H chondrite" is `H`, not `H/L`.
 */
function byWords(input: string, index: readonly IndexedNode[]): IndexedNode[] {
  // `H3.4` as one word tells it from `H3-4`. Its parts are tried only when that finds nothing.
  const readings = [spacedWords(input), plainWords(input)].map((words) =>
    index.filter(
      ({ ownWords, pathWords }) =>
        words.every((word) => pathWords.has(word)) && words.some((word) => ownWords.has(word)),
    ),
  );
  const hits = readings.find((nodes) => nodes.length > 0) ?? [];
  const depth = Math.min(...hits.map(({ keys }) => keys.length));
  const shallowest = hits.filter(({ keys }) => keys.length === depth);
  const spelledOut = shallowest.filter((node) => spellsOut(input, node));
  return spelledOut.length > 0 ? spelledOut : shallowest;
}

/** Nodes whose name has a word that starts with the input. "Etna" is no part of `VIETNAM`. */
function byPart(input: string, index: readonly IndexedNode[]): IndexedNode[] {
  const part = unaccented(input);
  if (part.length < MIN_PARTIAL_LENGTH) return [];
  const wordStart = new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(part)}`, 'u');
  return outermost(index.filter(({ name }) => wordStart.test(unaccented(name))));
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
 * and the last two stages a single node.
 *
 * @param meant - Names or paths on record that the input stands for by common use.
 */
export function matchTerm(
  input: string,
  index: readonly IndexedNode[],
  meant: readonly string[],
): TermMatch {
  const looseName = looseForm(input);
  const bareName = bareForm(input);
  const stages = [
    () => matched(byPath(input, index), true),
    () =>
      matched(
        meant.flatMap((name) => [...byPath(name, index), ...byWholeName(name, index)]),
        true,
      ),
    () => matched(byWholeName(input, index), true),
    () => {
      const alike = outermost(
        // `C.N.R.S.` ends in a letter and `CNRS` in what looks like a plural.
        index.filter(
          ({ bare, loose }) => bare !== '' && (bare === bareName || loose === looseName),
        ),
      );
      // The plural counts where it tells two names apart: `Saint-Paul` isn't "SAINT PAULS".
      const samePlural = alike.filter(({ bare }) => bare === bareName);
      const closest = samePlural.length > 0 ? samePlural : alike;
      return matched(closest, new Set(closest.map(({ key }) => key)).size === 1);
    },
    ...[byWords, byPart].map((stage) => () => {
      const nodes = stage(input, index);
      const match = matched(nodes, nodes.length === 1);
      return match && { ...match, isNarrower: nodes.some((node) => !spellsOut(input, node)) };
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
  return [...byName.values()]
    .map((nodes) => ({ distance: editDistance(wanted, nodes[0].bare), nodes }))
    .toSorted((a, b) => a.distance - b.distance)
    .slice(0, count)
    .map(({ nodes }) => nodes);
}
