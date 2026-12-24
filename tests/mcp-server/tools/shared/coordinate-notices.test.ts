/**
 * @fileoverview The notice about latitudes that no place has.
 * @module tests/mcp-server/tools/shared/coordinate-notices
 */

import { expect, it } from 'vitest';
import { coordinateNotices } from '@/mcp-server/tools/shared/coordinate-notices.js';

it('counts samples, not the rows that show them', () => {
  const places = [
    { sampleKey: 'a', latitude: 99.85 },
    { sampleKey: 'a', latitude: 99.85 },
    { sampleKey: 'b', latitude: -90.1 },
    { sampleKey: 'c', latitude: 45 },
    { sampleKey: 'd' },
  ];
  expect(coordinateNotices(places)).toEqual([
    '2 samples have a latitude beyond 90 degrees, which no place has. Their latitudes and longitudes may be swapped on record.',
  ]);
});

it('has nothing to say about a place at a pole, or about no place', () => {
  expect(
    coordinateNotices([
      { sampleKey: 'a', latitude: 90 },
      { sampleKey: 'b', latitude: -90 },
      { sampleKey: 'c', latitude: undefined },
    ]),
  ).toEqual([]);
  expect(coordinateNotices([])).toEqual([]);
});
