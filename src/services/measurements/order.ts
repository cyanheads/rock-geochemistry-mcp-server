/**
 * @fileoverview Orders, counts, and groups that come out the same on every run and every machine. Pure.
 * @module services/measurements/order
 */

/** The entry of a map, made on first use. */
export function getOrAdd<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let entry = map.get(key);
  if (entry === undefined) {
    entry = make();
    map.set(key, entry);
  }
  return entry;
}

/** Distinct texts, in the order first seen. Absent ones are left out. */
export function distinct(texts: readonly (string | undefined)[]): string[] {
  return [...new Set(texts)].filter((text) => text !== undefined);
}

/** How often each text is given, in the order first seen. Absent ones are left out. */
export function countEach(texts: Iterable<string | undefined>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts) {
    if (text !== undefined) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return counts;
}

/** Sorts the entries of a vocabulary by their counts, largest first. */
export function mostValuesFirst(
  one: { readonly approxValues: number },
  other: { readonly approxValues: number },
): number {
  return other.approxValues - one.approxValues;
}

/** Compares text by code unit, whatever the locale. */
export function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Names with their counts, largest count first, equal counts by name. */
export function rankByCount(counts: Iterable<readonly [string, number]>) {
  return [...counts].sort(
    ([nameA, countA], [nameB, countB]) => countB - countA || compareText(nameA, nameB),
  );
}
