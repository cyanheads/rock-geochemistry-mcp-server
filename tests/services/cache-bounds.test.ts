/**
 * @fileoverview What the caches of scans and of sample listings count towards their bounds: a result
 * with nothing in it still takes the space of its key.
 * @module tests/services/cache-bounds
 */

import { expect, it, vi } from 'vitest';
import { createScanCache } from '@/services/earthchem/scan-service.js';
import { createListingCache } from '@/services/samples/sample-service.js';
import type { Call, SampleListing, ScanResult } from '@/services/types.js';
import { makeCall } from '../helpers/fake-network.js';

const readAt = '2026-12-23T12:00:00.000Z';

const LISTING: SampleListing = {
  coverage: { exact: true },
  publications: [],
  readAt,
  samples: [],
  source: 'listing',
};

const SCAN: ScanResult = {
  analyses: [],
  readAt,
  status: {
    analysesRead: 0,
    analysesUsed: 0,
    database: 'petdb',
    filteredHere: [],
    matchingApprox: 0,
    setAside: [],
    status: 'empty',
  },
};

/** How often a result is loaded when it is asked for twice under a key of this length. */
async function loadsOf<T>(
  cache: { get(key: string, call: Call, load: () => Promise<T>): Promise<T> },
  value: T,
  length: number,
): Promise<number> {
  const load = vi.fn(async () => value);
  const key = 'k'.repeat(length);
  await cache.get(key, makeCall(), load);
  await cache.get(key, makeCall(), load);
  return load.mock.calls.length;
}

it('keeps an empty listing, unless its key alone fills the cache', async () => {
  expect(await loadsOf(createListingCache(), LISTING, 10_000)).toBe(1);
  expect(await loadsOf(createListingCache(), LISTING, 90_000_000)).toBe(2);
});

it('keeps an empty scan, unless its key alone fills the cache', async () => {
  expect(await loadsOf(createScanCache(), SCAN, 10_000)).toBe(1);
  expect(await loadsOf(createScanCache(), SCAN, 200_000_001)).toBe(2);
});
