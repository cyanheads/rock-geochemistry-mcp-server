/**
 * @fileoverview Tells when two names on record are one place. PetDB files some places twice under one
 * feature type, with and without the word for the type: `CRATON > KAAPVAAL` has ten times the values
 * of `CRATON > KAAPVAAL CRATON`. Pure.
 * @module services/vocabulary/place-names
 */

import type { IndexedNode, MatchedNodes } from './term-matching.js';

/**
 * By feature type, the endings that only repeat the type. Other endings can name another place, as
 * `BROTHERS RIDGE` does beside the seamount `BROTHERS`.
 */
const TYPE_ENDINGS: ReadonlyMap<string, RegExp> = new Map([
  ['craton', / craton$/],
  ['fracture_zone', / (?:fracture zone|transform fault)$/],
  ['island_group', / (?:islands|archipelago)$/],
  ['ocean_island', / island$/],
  ['orogenic_belt', / belt$/],
  ['spreading_center', / (?:ridge|rift|rift system|spreading center)$/],
]);

/** What the names of one place share. `undefined` for a feature type itself. */
function placeOf({ keys: [type = '', name] }: IndexedNode): string | undefined {
  const ending = TYPE_ENDINGS.get(type);
  return name === undefined ? undefined : `${type}:${ending ? name.replace(ending, '') : name}`;
}

/** The names given, then the others on record for the same places. */
export function withSamePlaces(names: MatchedNodes, index: readonly IndexedNode[]): MatchedNodes {
  const places = new Set(names.map(placeOf));
  places.delete(undefined);
  const others = index.filter((node) => places.has(placeOf(node)) && !names.includes(node));
  const [first, ...rest] = names;
  return [first, ...rest, ...others];
}

/** Whether all the names are of one place. */
export function areOnePlace(names: readonly IndexedNode[]): boolean {
  const places = new Set(names.map(placeOf));
  return places.size === 1 && !places.has(undefined);
}
