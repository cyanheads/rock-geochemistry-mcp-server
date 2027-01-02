/**
 * @fileoverview How a scan reads a set of analyses and how it ends: everything read, stopped by the
 * maximum or the clock, refused as too broad, or failed. Each case also counts what was sent, since
 * nothing may follow the end. Only `fetch` is replaced; the queue, retries, and timeouts are the real
 * ones on fake timers. `scan-service.cache.test.ts` covers the cache.
 * @module tests/services/earthchem/scan-service
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { analysisRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import { createScanCache, createScanService } from '@/services/earthchem/scan-service.js';
import type { Call, DatabaseId, ResolvedQuery, ScanOptions, ScanStatus } from '@/services/types.js';
import { createVocabularyService } from '@/services/vocabulary/vocabulary-service.js';
import { node, query, term, variable } from '../../helpers/builders.js';
import {
  type FakeDatabaseOptions,
  hexId,
  installFakeDatabase,
  type RawRecord,
  rawRecords,
  rawValue,
  scanOptions,
} from '../../helpers/fake-database.js';
import {
  answerAfter,
  finish,
  hangs,
  makeCall,
  stalls,
  status,
  watch,
} from '../../helpers/fake-network.js';
import { recorded } from '../../helpers/recorded.js';

const clients: EarthchemClient[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const anything = (database: DatabaseId, overrides: Partial<ResolvedQuery> = {}): ResolvedQuery =>
  query({
    database,
    material: { kind: 'any', given: [], nodes: [] },
    terms: { expeditions: [term('X', ['X'])] },
    variables: [variable('MgO')],
    ...overrides,
  });

/** A circle, which goes out as its box and is checked here, and an analysis inside and outside it. */
const CIRCLE = { kind: 'near', latitude: 0, longitude: 0, radiusKm: 100 } as const;
const INSIDE = { sampleGeometry: { coordinates: [0, 0], type: 'point' } };
const OUTSIDE = { sampleGeometry: { coordinates: [5, 5], type: 'point' } };

/** A database that holds these analyses, and a scan of it. */
function setUp(database: DatabaseId, holds: FakeDatabaseOptions) {
  const fake = installFakeDatabase(holds);
  const client = createEarthchemClient(database);
  clients.push(client);
  const vocabulary = createVocabularyService(client);
  const service = createScanService(client, vocabulary);
  return {
    fake,
    scan: (
      options: Partial<ScanOptions> = {},
      overrides: Partial<ResolvedQuery> = {},
      call: Call = makeCall(),
    ) => service.scan(anything(database, overrides), scanOptions(options), call),
    /** The size of each page asked for. */
    sizes: () => fake.searches().map(({ size }) => Number(size)),
    /** Loads the variable names, so that a scan starts with its first page and an idle queue. */
    async warmUp() {
      await finish(() => vocabulary.variableNamer(makeCall()));
      await vi.advanceTimersByTimeAsync(10_000);
    },
  };
}

/** The status of a scan that ended well. */
function ended(outcome: Awaited<ReturnType<typeof finish>>): ScanStatus {
  if (outcome.error) throw outcome.error;
  return (outcome.value as { status: ScanStatus }).status;
}

const counts = (read: number, used = read, matching = read) => ({
  analysesRead: read,
  analysesUsed: used,
  matchingApprox: matching,
  filteredHere: [],
  setAside: [],
});

describe('a query with no filter that narrows it', () => {
  const nothing: Partial<ResolvedQuery> = {
    material: { kind: 'any', given: [], nodes: [] },
    terms: {},
  };

  it.each<[string, Partial<ResolvedQuery>]>([
    ['no filter', {}],
    ['variables alone', { variables: [variable('MgO')] }],
    ['a year alone', { years: { from: 2_020, to: 2_020 } }],
    [
      'a material alone',
      { material: { kind: 'mineral', given: [], nodes: [node(['mineral'], { isBranch: true })] } },
    ],
  ])('is never sent, neither whole nor by the page: %s', async (_name, overrides) => {
    const fake = installFakeDatabase({ analyses: rawRecords(3) });
    const client = createEarthchemClient('petdb');
    clients.push(client);
    const service = createScanService(client, createVocabularyService(client));
    const broad = query({ ...nothing, ...overrides });
    for (const start of [
      () => service.scan(broad, scanOptions(), makeCall()),
      () => service.page(broad, { limit: 10, position: {} }, makeCall()),
    ]) {
      expect((await finish<unknown>(start)).error).toMatchObject({
        message: 'A search for analyses needs a filter that narrows it.',
      });
    }
    expect(fake.network.requests).toEqual([]);
  });
});

describe('a scan that reads everything', () => {
  it('requires a single value to match every filter and promotes the first surviving reprint', async () => {
    const analyses = rawRecords(3, (i) => ({
      sampleId: 'one',
      citationNum: i + 1,
      variables: [
        { ...rawValue('MgO', 7.1), laboratory: i ? 'A, ONE' : 'B', methodName: 'EMP' },
        { ...rawValue('FeO', 19), laboratory: 'A, ONE', methodName: 'XRF' },
        { ...rawValue('TiO2', 1), laboratory: 'C', methodName: 'EMP' },
      ],
    }));
    const { scan } = setUp('petdb', { analyses });
    const outcome = await finish(() =>
      scan(
        {},
        {
          terms: {
            expeditions: [term('X', ['X'])],
            laboratories: [term('A', ['A, ONE']), term('D', ['D'])],
            methods: [term('EMP', ['EMP'])],
          },
          variables: [variable('MgO'), variable('FeO'), variable('TiO2')],
        },
      ),
    );
    expect(outcome.value?.analyses).toMatchObject([
      { analysisId: hexId(2), measurements: [{ variable: 'MgO' }] },
      {
        analysisId: hexId(3),
        repeatsAnalysis: hexId(2),
        measurements: [{ variable: 'MgO', repeatsAnalysis: hexId(2) }],
      },
    ]);
    expect(outcome.value?.analyses[0]?.repeatsAnalysis).toBeUndefined();
  });

  it.each(['petdb', 'astromat'] as const)('of %s is complete', async (database) => {
    const { fake, scan, sizes } = setUp(database, { analyses: rawRecords(4_500) });
    const outcome = await finish(() => scan());
    expect(ended(outcome)).toEqual({ ...counts(4_500), database, status: 'complete' });
    // A page shorter than asked for is the last, though it comes with a key.
    expect(sizes()).toEqual([2_000, 2_000, 2_000]);
    expect(fake.searches().map(({ afterKey }) => afterKey)).toEqual([
      undefined,
      hexId(2_000),
      hexId(4_000),
    ]);
    expect(outcome.value?.analyses.map(({ analysisId }) => analysisId)).toEqual(
      rawRecords(4_500).map(({ batchId }) => batchId),
    );
  });

  it('asks once more after a last page that is exactly full', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(4_000) });
    expect(ended(await finish(() => scan()))).toMatchObject({
      status: 'complete',
      analysesRead: 4_000,
    });
    expect(sizes()).toEqual([2_000, 2_000, 2_000]);
  });

  it.each(['petdb', 'astromat'] as const)(
    'of %s where nothing matches is empty after one request',
    async (database) => {
      const { scan, sizes } = setUp(database, {});
      const outcome = await finish(() => scan());
      expect(ended(outcome)).toEqual({ ...counts(0), database, status: 'empty' });
      expect(outcome.value?.analyses).toEqual([]);
      expect(sizes()).toHaveLength(1);
    },
  );

  it('is empty when the filters applied here leave nothing', async () => {
    const { scan } = setUp('petdb', { analyses: rawRecords(5, () => OUTSIDE) });
    expect(ended(await finish(() => scan({}, { area: CIRCLE })))).toEqual({
      ...counts(5, 0),
      database: 'petdb',
      status: 'empty',
      filteredHere: ['near'],
    });
  });

  it('counts what the filters applied here leave', async () => {
    const analyses = rawRecords(10, (index) => (index > 2 && index < 6 ? INSIDE : OUTSIDE));
    const { scan } = setUp('petdb', { analyses });
    const outcome = await finish(() => scan({}, { area: CIRCLE }));
    expect(ended(outcome)).toEqual({
      ...counts(10, 3),
      database: 'petdb',
      status: 'complete',
      filteredHere: ['near'],
    });
    expect(outcome.value?.analyses.map(({ analysisId }) => analysisId)).toEqual([
      hexId(4),
      hexId(5),
      hexId(6),
    ]);
  });

  it.each(['petdb', 'astromat'] as const)(
    'sends years, samples, and papers of %s in one request, and checks none of them here',
    async (database) => {
      const analyses = rawRecords(3, () => ({ citationPublicationYear: 2_017 }));
      const { fake, scan } = setUp(database, { analyses });
      const outcome = await finish(() =>
        scan(
          {},
          {
            publications: [4_477, 1_500].map((citationNumber) => ({ citationNumber, input: 'x' })),
            samples: ['c', 'a', 'b'].map((id) => ({ id, input: id, names: [] })),
            years: { from: 2_016, to: 2_019 },
          },
        ),
      );
      expect(ended(outcome)).toEqual({ ...counts(3), database, status: 'complete' });
      expect(fake.searches()).toEqual([
        {
          citation: 'citationNum::[1500]||citationNum::[4477]',
          expeditions: 'X',
          publicationYears: '2016||2019',
          sample: 'id::[a]||id::[b]||id::[c]',
          size: '2000',
          variables: 'MAJ::[MgO]',
        },
      ]);
    },
  );

  it('says when it began to read', async () => {
    const { scan } = setUp('petdb', { analyses: rawRecords(1) });
    expect((await finish(() => scan())).value?.readAt).toBe('2026-12-23T12:00:00.000Z');
  });
});

describe('Apollo 15 sample 15555, whole rock, MgO', () => {
  const recording = recorded('astromat-search-apollo-15555-whole-rock').data;
  const apollo: Partial<ResolvedQuery> = {
    material: { kind: 'whole_rock', given: [], nodes: [node(['rock', 'WHOLE ROCK'])] },
    samples: [{ id: 'QNKEkXQBpybrwNsBFdy-', input: '15555', names: ['15555'] }],
    terms: {},
  };

  it('has 26 analyses, three of them reprints, and a median of 11.3 over the other 23', async () => {
    const { fake, scan } = setUp('astromat', { analyses: recording });
    const outcome = await finish(() => scan({}, apollo));
    expect(ended(outcome)).toEqual({ ...counts(26), database: 'astromat', status: 'complete' });
    expect(fake.searches()).toEqual([
      {
        analysisTypes: 'rock::[WHOLE ROCK]',
        sample: 'id::[QNKEkXQBpybrwNsBFdy-]',
        size: '2000',
        variables: 'MAJ::[MgO]',
      },
    ]);
    const analyses = outcome.value?.analyses ?? [];
    expect(analyses.filter(({ repeatsAnalysis }) => repeatsAnalysis !== undefined)).toHaveLength(3);
    const magnesia = analyses.flatMap(({ measurements }) => measurements);
    expect(new Set(magnesia.map((value) => value.variable))).toEqual(new Set(['MgO']));
    const own = magnesia
      .filter(({ repeatsAnalysis }) => repeatsAnalysis === undefined)
      .map(({ value }) => value ?? Number.NaN)
      .toSorted((a, b) => a - b);
    expect(own).toHaveLength(23);
    expect(own[11]).toBe(11.3);
  });

  it('marks a reprint only while its original is in the set', async () => {
    // Chappell 1973 reprints Chappell 1972, Nava 1974 Schnetzler 1972, and Cuttitta 1973 Christian
    // 1972. From 1973 on, no original is left, so no value may be lost to one.
    const { scan } = setUp('astromat', { analyses: recording });
    const outcome = await finish(() => scan({}, { ...apollo, years: { from: 1_973 } }));
    const found = outcome.value?.analyses ?? [];
    expect(found.map(({ analysisId }) => analysisId)).toEqual(
      expect.arrayContaining(['52931-875-R-9', '52931-463-R-3', '52931-1546-R-10']),
    );
    expect(found.filter(({ repeatsAnalysis }) => repeatsAnalysis !== undefined)).toEqual([]);
  });

  it('can be listed without its values', async () => {
    const { scan } = setUp('astromat', { analyses: recording });
    const { value } = await finish(() => scan({ measurements: 'none' }, apollo));
    expect(value?.analyses).toHaveLength(26);
    expect(value?.analyses.every(({ measurements }) => measurements.length === 0)).toBe(true);
    expect(value?.analyses[0]?.valueCount).toBe(10);
  });
});

describe('more analyses than the maximum', () => {
  it('are sampled on PetDB, up to the maximum', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(5_000) });
    const outcome = await finish(() => scan({ maxAnalyses: 2_500 }));
    expect(ended(outcome)).toEqual({
      ...counts(2_500, 2_500, 5_000),
      database: 'petdb',
      status: 'sampled',
      stoppedBy: 'max_analyses',
    });
    expect(sizes()).toEqual([2_000, 500]);
    expect(outcome.value?.analyses.at(-1)?.analysisId).toBe(hexId(2_500));
  });

  it('are still a sample when the filters applied here leave none of those read', async () => {
    const analyses = rawRecords(30, (index) => (index < 20 ? OUTSIDE : INSIDE));
    const { scan } = setUp('petdb', { analyses });
    expect(ended(await finish(() => scan({ maxAnalyses: 10 }, { area: CIRCLE })))).toEqual({
      ...counts(10, 0, 30),
      database: 'petdb',
      status: 'sampled',
      stoppedBy: 'max_analyses',
      filteredHere: ['near'],
    });
  });

  it('are sampled on PetDB when they are of several samples too', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(12) });
    const samples = ['a', 'b'].map((id) => ({ id, input: id, names: [] }));
    expect(ended(await finish(() => scan({ maxAnalyses: 10 }, { samples })))).toMatchObject({
      status: 'sampled',
      stoppedBy: 'max_analyses',
      analysesRead: 10,
      matchingApprox: 12,
    });
    expect(sizes()).toEqual([10]);
  });

  it('fail on Astromat after the first page', async () => {
    const { scan, sizes } = setUp('astromat', { analyses: rawRecords(5_000) });
    const { error } = await finish(() => scan({ maxAnalyses: 2_500 }));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'too_broad', database: 'astromat', limit: 2_500, matching_approx: 5_000 },
      message: expect.stringContaining('5000'),
    });
    expect(sizes()).toEqual([2_000]);
  });

  it('fail on PetDB for a caller that has no use for a sample', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(11) });
    const { error } = await finish(() => scan({ maxAnalyses: 10, overflow: 'refuse' }));
    expect(error).toMatchObject({ data: { reason: 'too_broad', matching_approx: 11 } });
    expect(sizes()).toEqual([10]);
  });

  it.each<[string, Partial<ScanOptions>, number, boolean]>([
    ['would be enough', {}, 15_000, true],
    ['would just be enough', {}, 20_000, true],
    ['would not be enough', {}, 20_001, false],
    ['is not for the caller to set', { callerSetsMax: false }, 15_000, false],
    ['is in use', { maxAnalyses: 20_000 }, 20_001, false],
  ])('advise a maximum of 20000 or not: it %s', async (_name, options, matching, isAdvised) => {
    const { scan } = setUp('astromat', { analyses: rawRecords(2_000), count: () => matching });
    const { error } = await finish(() => scan(options));
    expect(error).toMatchObject({ message: expect.stringContaining(String(matching)) });
    const { message } = error as Error;
    expect(message.includes('Set max_analyses to 20000 to read them all')).toBe(isAdvised);
  });
});

describe('at the maximum, when the count says nothing is left', () => {
  it.each(['petdb', 'astromat'] as const)(
    'one more record of %s is asked for, and none makes the scan complete',
    async (database) => {
      const { scan, sizes } = setUp(database, { analyses: rawRecords(10) });
      expect(ended(await finish(() => scan({ maxAnalyses: 10 })))).toEqual({
        ...counts(10),
        database,
        status: 'complete',
      });
      expect(sizes()).toEqual([10, 1]);
    },
  );

  it('one more record on PetDB makes the scan a sample without it', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(12), count: () => 9 });
    const outcome = await finish(() => scan({ maxAnalyses: 10 }));
    expect(ended(outcome)).toEqual({
      ...counts(10, 10, 9),
      database: 'petdb',
      status: 'sampled',
      stoppedBy: 'max_analyses',
    });
    expect(outcome.value?.analyses.at(-1)?.analysisId).toBe(hexId(10));
    expect(sizes()).toEqual([10, 1]);
  });

  it('one more record on Astromat makes the set too broad', async () => {
    const { scan, sizes } = setUp('astromat', { analyses: rawRecords(12), count: () => 10 });
    const { error } = await finish(() => scan({ maxAnalyses: 10 }));
    expect(error).toMatchObject({ data: { reason: 'too_broad', matching_approx: 11 } });
    expect(sizes()).toEqual([10, 1]);
  });

  it('is not asked for more when the count already says that more match', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(12) });
    expect(ended(await finish(() => scan({ maxAnalyses: 10 })))).toMatchObject({
      status: 'sampled',
      matchingApprox: 12,
    });
    expect(sizes()).toEqual([10]);
  });

  it('a count that is too high does not make a complete PetDB scan a sample', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(9), count: () => 11 });
    expect(ended(await finish(() => scan({ maxAnalyses: 10 })))).toMatchObject({
      status: 'complete',
      analysesRead: 9,
      matchingApprox: 11,
    });
    expect(sizes()).toEqual([10]);
  });

  it('a count that is too high does not refuse a set that one page completes', async () => {
    const { scan, sizes } = setUp('astromat', { analyses: rawRecords(9), count: () => 11 });
    expect(ended(await finish(() => scan({ maxAnalyses: 10 })))).toMatchObject({
      status: 'complete',
      analysesRead: 9,
      matchingApprox: 11,
    });
    expect(sizes()).toEqual([10]);
  });
});

describe('a scan that runs out of time', () => {
  /** Every page takes this long, or the length given for its place. */
  const paced =
    (...milliseconds: [number, ...number[]]): NonNullable<FakeDatabaseOptions['search']> =>
    (page, index) =>
      answerAfter(milliseconds[index] ?? milliseconds[0], page);

  it('is a sample of the full pages read, on PetDB', async () => {
    const { scan, sizes } = setUp('petdb', { analyses: rawRecords(9_000), search: paced(16_000) });
    const outcome = await finish(() => scan());
    // Two pages end at about 33 s. The 17 s left are less than 1.5 × 16.
    expect(ended(outcome)).toEqual({
      ...counts(4_000, 4_000, 9_000),
      database: 'petdb',
      status: 'sampled',
      stoppedBy: 'time',
    });
    expect(sizes()).toEqual([2_000, 2_000]);
    expect(outcome.at).toBeLessThan(50_000);
  });

  it('is still a sample when the filters applied here leave none of those read', async () => {
    const analyses = rawRecords(9_000, () => OUTSIDE);
    const { scan } = setUp('petdb', { analyses, search: paced(16_000) });
    expect(ended(await finish(() => scan({}, { area: CIRCLE })))).toMatchObject({
      status: 'sampled',
      stoppedBy: 'time',
      analysesRead: 4_000,
      analysesUsed: 0,
    });
  });

  it('is too broad on Astromat, and no larger maximum is advised', async () => {
    const { scan, sizes } = setUp('astromat', {
      analyses: rawRecords(9_000),
      search: paced(16_000),
    });
    const { error } = await finish(() => scan());
    expect(error).toMatchObject({
      data: { reason: 'too_broad', matching_approx: 9_000 },
      message: expect.stringMatching(/9000.*time/),
    });
    expect((error as Error).message).not.toContain('max_analyses');
    expect(sizes()).toEqual([2_000, 2_000]);
  });

  it.each([
    // 50 s less 20 s leaves 30 s, which is 1.5 × 20 s. A second page of 20 s then leaves 10 s.
    ['starts a page with exactly 1.5 times the slowest left', [20_000], 2],
    ['starts none with a moment less', [20_001], 1],
    // 18 + 4 leaves 28 s of 27 needed. Another 4 leaves 24 s, enough for one like the last two.
    ['goes by the slowest page so far, not the last', [18_000, 4_000, 4_000, 4_000, 4_000], 3],
  ] as const)('%s', async (_name, [first, ...rest], pages) => {
    const { scan, sizes, warmUp } = setUp('petdb', {
      analyses: rawRecords(9_000),
      search: paced(first, ...rest),
    });
    await warmUp();
    expect(ended(await finish(() => scan()))).toMatchObject({
      status: 'sampled',
      stoppedBy: 'time',
      analysesRead: pages * 2_000,
    });
    expect(sizes()).toHaveLength(pages);
  });

  it.each([
    ['never answered', hangs],
    ['cut off in the middle', stalls],
  ])('ends as a sample when a later page is %s', async (_name, answer) => {
    const { scan, sizes } = setUp('petdb', {
      analyses: rawRecords(9_000),
      search: (page, index) => (index === 0 ? page : answer),
    });
    const outcome = await finish(() => scan());
    expect(ended(outcome)).toMatchObject({
      status: 'sampled',
      stoppedBy: 'time',
      analysesRead: 2_000,
      analysesUsed: 2_000,
    });
    expect(outcome.at).toBeLessThanOrEqual(50_000);
    // The second page and its one retry.
    expect(sizes()).toEqual([2_000, 2_000, 2_000]);
  });

  it.each(['petdb', 'astromat'] as const)(
    'fails with Timeout when the first page of %s never comes',
    async (database) => {
      const { scan, sizes } = setUp(database, { analyses: rawRecords(10), search: () => hangs });
      const outcome = await finish(() => scan());
      expect(outcome.error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
      expect(outcome.at).toBeLessThanOrEqual(50_000);
      expect(sizes()).toHaveLength(2);
    },
  );

  it('waits for the first page however little time is left', async () => {
    const { scan, sizes, warmUp } = setUp('petdb', {
      analyses: rawRecords(9_000),
      search: paced(900),
    });
    await warmUp();
    expect(ended(await finish(() => scan({}, {}, makeCall({ budgetMs: 1_000 }))))).toMatchObject({
      status: 'sampled',
      stoppedBy: 'time',
      analysesRead: 2_000,
    });
    expect(sizes()).toHaveLength(1);
  });
});

describe('a later page', () => {
  const laterPage = (answer: () => ReturnType<typeof status>): FakeDatabaseOptions => ({
    analyses: rawRecords(5_000),
    search: (page, index) => (index === 0 ? page : answer()),
  });

  it('that finds the database busy fails the scan', async () => {
    const { scan, sizes } = setUp(
      'petdb',
      laterPage(() => status(429, { 'retry-after': '7' })),
    );
    const { error } = await finish(() => scan());
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_busy', retryAfter: expect.any(Number) },
    });
    expect(sizes()).toHaveLength(3);
  });

  it('that finds the database unavailable fails the scan', async () => {
    const { scan, sizes } = setUp(
      'petdb',
      laterPage(() => status(503)),
    );
    const { error } = await finish(() => scan());
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect(sizes()).toHaveLength(3);
  });

  it('that comes at the second attempt goes on', async () => {
    const { scan, sizes } = setUp('petdb', {
      analyses: rawRecords(2_500),
      search: (page, index) => (index === 1 ? status(503) : page),
    });
    expect(ended(await finish(() => scan()))).toMatchObject({
      status: 'complete',
      analysesRead: 2_500,
    });
    expect(sizes()).toHaveLength(3);
  });

  it('is not asked for once the caller has gone', async () => {
    const { fake, scan, sizes } = setUp('petdb', {
      analyses: rawRecords(5_000),
      search: (page, index) => (index === 0 ? page : hangs),
    });
    const caller = new AbortController();
    const running = watch(() => scan({}, {}, makeCall({ signal: caller.signal })));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sizes()).toHaveLength(2);
    const reason = new Error('gone');
    caller.abort(reason);
    await vi.runAllTimersAsync();
    expect((await running.outcome).error).toBe(reason);
    expect(fake.network.requests.at(-1)?.signal.aborted).toBe(true);
    expect(sizes()).toHaveLength(2);
  });
});

describe('records that cannot be read', () => {
  /** Made up: no analysis ID, which every recorded analysis has. */
  const withoutId = (): RawRecord => ({ ...rawRecords(1)[0], batchId: null });

  it('are set aside and counted, and are not among those read', async () => {
    const [first, second, ...rest] = rawRecords(20);
    // Made up: an analysis without its list of values.
    const withoutValues = { ...second, variables: undefined };
    const { scan } = setUp('petdb', { analyses: [first, withoutId(), withoutValues, ...rest] });
    const outcome = await finish(() => scan());
    expect(ended(outcome)).toEqual({
      ...counts(19, 19, 21),
      database: 'petdb',
      status: 'complete',
      setAside: [{ reason: 'malformed_record', count: 2 }],
    });
  });

  it('are added up over the pages', async () => {
    const analyses: unknown[] = rawRecords(4_000);
    analyses.splice(3_000, 0, withoutId());
    analyses.splice(10, 0, withoutId());
    const { scan } = setUp('astromat', { analyses });
    expect(ended(await finish(() => scan()))).toMatchObject({
      status: 'complete',
      analysesRead: 4_000,
      setAside: [{ reason: 'malformed_record', count: 2 }],
    });
  });

  it('leave the scan empty when there is nothing else', async () => {
    const { scan } = setUp('petdb', { analyses: [withoutId()] });
    expect(ended(await finish(() => scan()))).toMatchObject({
      status: 'empty',
      analysesRead: 0,
      setAside: [{ reason: 'malformed_record', count: 1 }],
    });
  });

  it('are not a value that cannot be read, which is counted by itself', async () => {
    // Recorded: SiO2 as "54,56".
    const analyses = recorded('astromat-search-comma-in-number').data;
    const { scan } = setUp('astromat', { analyses });
    const silica = await finish(() => scan({}, { variables: [variable('SiO2')] }));
    expect(ended(silica)).toMatchObject({
      status: 'complete',
      analysesUsed: 1,
      setAside: [{ reason: 'unreadable_number', count: 1 }],
    });
    // MgO of the same analysis is a plain 29.15, so nothing that was asked for is set aside.
    expect(ended(await finish(() => scan()))).toMatchObject({ status: 'complete', setAside: [] });
  });
});

describe('a variable whose code cannot be sent', () => {
  it('is picked from the records, and the count is from before that', async () => {
    const analyses = rawRecords(9, (index) => ({
      variables: [rawValue('SiO2', 40), ...(index % 3 === 0 ? [rawValue('FO[EM]', 84, 'EM')] : [])],
    }));
    const { fake, scan } = setUp('petdb', { analyses });
    const forsterite = variable('FO[EM]', 'EM');
    const outcome = await finish(() => scan({}, { variables: [forsterite] }));
    expect(fake.searches()[0]).toHaveProperty('variables', 'EM');
    expect(ended(outcome)).toEqual({
      ...counts(9, 3),
      database: 'petdb',
      status: 'complete',
      filteredHere: ['variables'],
    });
    expect(
      outcome.value?.analyses.map(({ measurements }) => measurements.map(({ code }) => code)),
    ).toEqual([['FO[EM]'], ['FO[EM]'], ['FO[EM]']]);
  });
});

describe('scan cache memory weight (#41)', () => {
  it('accounts for sample.sampleComment size so large sample descriptions evict older cached scans', async () => {
    const comment = 'X'.repeat(60_000);
    const makeRecords = (withComment: boolean) =>
      Array.from({ length: 1_000 }, (_, index) =>
        analysisRecordSchema.parse({
          batchId: hexId(index),
          ...(withComment && { sampleComment: comment }),
          variables: [],
        }),
      );

    const runPair = async (withComment: boolean) => {
      const records = makeRecords(withComment);
      const searchResults = vi.fn<EarthchemClient['searchResults']>(async () => ({
        malformedAt: [],
        matchingApprox: records.length,
        records,
      }));
      const fake = installFakeDatabase({ analyses: rawRecords(1) });
      const real = createEarthchemClient('petdb');
      clients.push(real);
      const client = { ...real, searchResults };
      const cache = createScanCache();
      const service = createScanService(client, createVocabularyService(client), cache);
      const scanFor = (name: string) =>
        finish(() =>
          service.scan(
            anything('petdb', { terms: { expeditions: [term(name, [name])] }, variables: [] }),
            scanOptions({ maxAnalyses: 2_000 }),
            makeCall(),
          ),
        );
      await scanFor('A');
      await scanFor('B');
      searchResults.mockClear();
      await scanFor('A');
      expect(fake.network.requests).toHaveLength(1);
      return searchResults.mock.calls.length;
    };

    // Without sampleComment, two 1,000-analysis scans weigh ~2.8 MB total and both stay cached.
    expect(await runPair(false)).toBe(0);
    // With a 60,000-char sampleComment (~120 MB per scan), the second scan evicts the first.
    expect(await runPair(true)).toBe(1);
  });
});
