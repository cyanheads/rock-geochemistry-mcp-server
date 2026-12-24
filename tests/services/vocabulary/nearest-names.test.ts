/**
 * @fileoverview The names closest to a text: a comparison ends as soon as a name can't be among them,
 * and the ones left are those that comparing every name in full gives.
 * @module tests/services/vocabulary/nearest-names
 */

import { describe, expect, it } from 'vitest';
import { bareForm, closest, editDistance } from '@/services/vocabulary/name-folding.js';
import { recordedEntries } from '../../helpers/vocabularies.js';

const NAMES = recordedEntries('petdb-vocabularies-laboratories').map(({ name }) => bareForm(name));

/** Every name compared in full, the earlier of two equally close ones first. */
function inFull(wanted: string, count: number): string[] {
  return NAMES.map((name) => ({ name, distance: editDistance(wanted, name) }))
    .toSorted((a, b) => a.distance - b.distance)
    .slice(0, count)
    .map(({ name }) => name);
}

describe('a comparison with a limit', () => {
  it.each([
    ['kitten', 'sitting', 3],
    ['', 'abc', 3],
    ['abc', '', 3],
    ['basalt', 'basalt', 0],
  ])('from %j to %j gives the distance where it is below the limit', (from, to, distance) => {
    expect(editDistance(from, to, distance + 1)).toBe(distance);
  });

  it.each([
    ['e'.repeat(200), 'abc', 5],
    ['abc', 'e'.repeat(200), 5],
    ['abcdefgh', 'zyxwvuts', 2],
    ['kitten', 'sitting', 3],
    ['kitten', 'sitting', 1],
  ])('from %j to %j gives no less than the limit where it is not', (from, to, limit) => {
    const given = editDistance(from, to, limit);
    expect(given).toBeGreaterThanOrEqual(limit);
    expect(given).toBeLessThanOrEqual(editDistance(from, to));
  });
});

describe('the closest names', () => {
  const nearest = (wanted: string, count: number) =>
    closest(wanted, NAMES, (name) => [name], count);

  it.each([
    'universityofwashingtn',
    'mitt',
    '',
    'z',
    'e'.repeat(200),
    'lamontdohertyearthobservatoryofcolumbiauniversity'.repeat(3),
  ])('to %j are those of a full comparison', (wanted) => {
    expect(nearest(wanted, 5)).toEqual(inFull(wanted, 5));
  });

  it('are fewer where the list is shorter', () => {
    expect(closest('ab', ['abc', 'a', 'ab'], (name) => [name], 5)).toEqual(['ab', 'abc', 'a']);
  });

  it('go by the closest of several forms', () => {
    const forms = [
      { code: 'E_Nd', meaning: 'epsilonneodymium' },
      { code: 'neod', meaning: 'nothing' },
    ];
    const byForm = closest('neodymium', forms, ({ code, meaning }) => [code, meaning], 1);
    expect(byForm).toEqual([forms[1]]);
  });
});
