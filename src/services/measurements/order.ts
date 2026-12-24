/**
 * @fileoverview Orders that come out the same on every run and every machine. Pure.
 * @module services/measurements/order
 */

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
