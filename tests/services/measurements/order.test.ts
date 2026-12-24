/**
 * @fileoverview Orders that come out the same everywhere.
 * @module tests/services/measurements/order
 */

import { describe, expect, it } from 'vitest';
import { compareText, rankByCount } from '@/services/measurements/order.js';

describe('text', () => {
  it('is ordered by code unit, not by the rules of a language', () => {
    expect(['b', 'a', 'B', '\u00e4', '10', '9'].sort(compareText)).toEqual([
      '10',
      '9',
      'B',
      'a',
      'b',
      '\u00e4',
    ]);
    expect(compareText('a', 'a')).toBe(0);
  });
});

describe('names with counts', () => {
  it('are ordered by count, equal counts by name, and the input is left alone', () => {
    const counts = new Map([
      ['XRF', 2],
      ['EMP', 5],
      ['AAS', 2],
    ]);
    expect(rankByCount(counts)).toEqual([
      ['EMP', 5],
      ['AAS', 2],
      ['XRF', 2],
    ]);
    expect([...counts.keys()]).toEqual(['XRF', 'EMP', 'AAS']);
  });
});
