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
import { createScanService } from '@/services/earthchem/scan-service.js';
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
      () => service.page(broad, { limit: 10, position: { query: 0 } }, makeCall()),
    ]) {
      expect((await finish<unknown>(start)).error).toMatchObject({
        message: 'A search for analyses needs a filter that narrows it.',
      });
    }
    expect(fake.network.requests).toEqual([]);
  });
});

describe('a scan that reads everything', () => {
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
    const { scan } = setUp('petdb', { analyses: rawRecords(5) });
    expect(ended(await finish(() => scan({}, { years: { from: 2_010 } })))).toEqual({
      ...counts(5, 0),
      database: 'petdb',
      status: 'empty',
      filteredHere: ['year_from'],
    });
  });

  it('counts what the filters applied here leave', async () => {
    const analyses = rawRecords(10, (index) => ({ citationPublicationYear: 2_000 + index }));
    const { scan } = setUp('petdb', { analyses });
    const outcome = await finish(() => scan({}, { years: { from: 2_003, to: 2_005 } }));
    expect(ended(outcome)).toEqual({
      ...counts(10, 3),
      database: 'petdb',
      status: 'complete',
      filteredHere: ['year_from', 'year_to'],
    });
    expect(outcome.value?.analyses.map(({ publication }) => publication?.year)).toEqual([
      2_003, 2_004, 2_005,
    ]);
  });

  it('says when it began to read', async () => {
    const { scan } = setUp('petdb', { analyses: rawRecords(1) });
    expect((await finish(() => scan())).value?.readAt).toBe('2026-12-23T12:00:00.000Z');
  });

  it('counts an analysis once, however often the database returns it', async () => {
    // Made up: a page that repeats an analysis.
    const [first, second] = rawRecords(2);
    const { scan } = setUp('petdb', { analyses: [first, second, second] });
    const outcome = await finish(() => scan());
    expect(ended(outcome)).toMatchObject({ analysesRead: 2, analysesUsed: 2 });
    expect(outcome.value?.analyses).toHaveLength(2);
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
        sample: 'id::QNKEkXQBpybrwNsBFdy-',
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
    const analyses = outcome.value?.analyses ?? [];
    expect(analyses.map(({ analysisId }) => analysisId)).toEqual(
      expect.arrayContaining(['52931-875-R-9', '52931-463-R-3', '52931-1546-R-10']),
    );
    expect(analyses.filter(({ repeatsAnalysis }) => repeatsAnalysis !== undefined)).toEqual([]);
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
    const analyses = rawRecords(30, (index) => ({ citationPublicationYear: 2_000 + index }));
    const { scan } = setUp('petdb', { analyses });
    expect(
      ended(await finish(() => scan({ maxAnalyses: 10 }, { years: { from: 2_020 } }))),
    ).toEqual({
      ...counts(10, 0, 30),
      database: 'petdb',
      status: 'sampled',
      stoppedBy: 'max_analyses',
      filteredHere: ['year_from'],
    });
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
    const analyses = rawRecords(9_000);
    const { scan } = setUp('petdb', { analyses, search: paced(16_000) });
    expect(ended(await finish(() => scan({}, { years: { from: 2_020 } })))).toMatchObject({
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

describe('a set that takes several requests', () => {
  const samples = (...ids: string[]) => ids.map((id) => ({ id, input: id, names: [] }));

  /** A database with this many analyses of each sample. */
  const bySample = (numbers: Readonly<Record<string, number>>): FakeDatabaseOptions => ({
    analyses: ({ sample = '' }) => {
      const id = sample.replace('id::', '');
      return rawRecords(numbers[id] ?? 0, (index) => ({
        batchId: `${hexId(index + 1)}-${id}`,
        sampleId: id,
      }));
    },
  });

  it('runs them in turn and merges the results by analysis ID', async () => {
    const { fake, scan } = setUp('petdb', bySample({ a: 3, b: 0, c: 4 }));
    const outcome = await finish(() => scan({}, { samples: samples('c', 'a', 'b') }));
    expect(ended(outcome)).toEqual({ ...counts(7), database: 'petdb', status: 'complete' });
    expect(fake.searches().map(({ sample }) => sample)).toEqual(['id::a', 'id::b', 'id::c']);
    const ids = outcome.value?.analyses.map(({ analysisId }) => analysisId) ?? [];
    expect(ids).toEqual(ids.toSorted());
    expect(new Set(ids).size).toBe(7);
  });

  it('counts an analysis that two of them return once', async () => {
    // Made up: one analysis under both citation numbers of a paper.
    const { scan } = setUp('petdb', { analyses: rawRecords(5) });
    const publications = [1, 2].map((number) => ({ citationNumber: number, input: 'x' }));
    const outcome = await finish(() => scan({}, { publications }));
    expect(ended(outcome)).toMatchObject({ analysesRead: 5, analysesUsed: 5 });
    expect(outcome.value?.analyses).toHaveLength(5);
  });

  it.each(['petdb', 'astromat'] as const)(
    'covers their total with the maximum and fails beyond it on %s, asking no further',
    async (database) => {
      const { fake, scan } = setUp(database, bySample({ a: 6, b: 6, c: 6 }));
      const { error } = await finish(() =>
        scan({ maxAnalyses: 10 }, { samples: samples('a', 'b', 'c') }),
      );
      expect(error).toMatchObject({ data: { reason: 'too_broad', database, limit: 10 } });
      expect(fake.searches().map(({ sample }) => sample)).toEqual(['id::a', 'id::b']);
    },
  );

  it('advises a larger maximum only when every request was counted', async () => {
    const advice = 'Set max_analyses to 20000';
    const messageOf = async (numbers: Readonly<Record<string, number>>) => {
      const { scan } = setUp('petdb', bySample(numbers));
      const ids = samples(...Object.keys(numbers));
      const { error } = await finish(() => scan({ maxAnalyses: 10 }, { samples: ids }));
      expect(error).toMatchObject({ data: { reason: 'too_broad', matching_approx: 12 } });
      return (error as Error).message;
    };
    expect(await messageOf({ a: 6, b: 6 })).toContain(advice);
    expect(await messageOf({ a: 6, b: 6, c: 0 })).not.toContain(advice);
  });

  it('reads up to the maximum over all of them', async () => {
    const { scan, sizes } = setUp('petdb', bySample({ a: 6, b: 4 }));
    const options = { maxAnalyses: 10 };
    expect(ended(await finish(() => scan(options, { samples: samples('a', 'b') })))).toEqual({
      ...counts(10),
      database: 'petdb',
      status: 'complete',
    });
    // The first ends short of its size. The second is full, so one more record settles it.
    expect(sizes()).toEqual([10, 4, 1]);
  });

  it.each(['petdb', 'astromat'] as const)(
    'is too broad on %s when the time runs out between them',
    async (database) => {
      const { fake, scan } = setUp(database, {
        ...bySample({ a: 6, b: 6, c: 6 }),
        search: (page) => answerAfter(16_000, page),
      });
      const { error } = await finish(() => scan({}, { samples: samples('a', 'b', 'c') }));
      expect(error).toMatchObject({
        data: { reason: 'too_broad' },
        message: expect.stringContaining('time'),
      });
      expect((error as Error).message).not.toContain('Set max_analyses');
      expect(fake.searches()).toHaveLength(2);
    },
  );
});

describe('a variable whose code cannot be sent', () => {
  it('is picked from the records, and the count is from before that', async () => {
    const analyses = rawRecords(9, (index) => ({
      variables: [rawValue('SiO2', 40), ...(index % 3 === 0 ? [rawValue('FO[EM]', 84, 'EM')] : [])],
    }));
    const { fake, scan } = setUp('petdb', { analyses });
    const forsterite = variable('FO[EM]', 'EM');
    const outcome = await finish(() => scan({}, { variables: [forsterite] }));
    expect(fake.searches()[0]).not.toHaveProperty('variables');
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
