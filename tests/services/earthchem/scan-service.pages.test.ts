/**
 * @fileoverview Single pages of analyses and the position each hands to the next. A walk from the
 * first page to the last has to give every analysis once, in the database's order, whatever the page
 * size, and with filters applied here.
 *
 * The text of a cursor, and the check that it belongs to the filters it comes with, are the tool's.
 * @module tests/services/earthchem/scan-service.pages
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { createScanService } from '@/services/earthchem/scan-service.js';
import type {
  AnalysisPage,
  Call,
  DatabaseId,
  PagePosition,
  ResolvedQuery,
} from '@/services/types.js';
import { createVocabularyService } from '@/services/vocabulary/vocabulary-service.js';
import { node, query, term, variable } from '../../helpers/builders.js';
import {
  type FakeDatabaseOptions,
  hexId,
  installFakeDatabase,
  type RawRecord,
  rawRecords,
  rawValue,
  resultOf,
} from '../../helpers/fake-database.js';
import { answerAfter, finish, hangs, makeCall, status } from '../../helpers/fake-network.js';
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

const START: PagePosition = {};

/** A circle, which goes out as its box and is checked here, and an analysis inside and outside it. */
const IN_CIRCLE: Partial<ResolvedQuery> = {
  area: { kind: 'near', latitude: 0, longitude: 0, radiusKm: 100 },
};
const INSIDE = { sampleGeometry: { coordinates: [0, 0], type: 'point' } };
const OUTSIDE = { sampleGeometry: { coordinates: [5, 5], type: 'point' } };

function setUp(
  database: DatabaseId,
  holds: FakeDatabaseOptions,
  overrides: Partial<ResolvedQuery> = {},
) {
  const fake = installFakeDatabase(holds);
  const client = createEarthchemClient(database);
  clients.push(client);
  const service = createScanService(client, createVocabularyService(client));
  const asked = query({
    database,
    material: { kind: 'any', given: [], nodes: [] },
    terms: { expeditions: [term('X', ['X'])] },
    ...overrides,
  });
  const outcome = (limit: number, position = START, call: Call = makeCall()) =>
    finish(() => service.page(asked, { limit, position }, call));
  async function page(limit: number, position = START): Promise<AnalysisPage> {
    return resultOf(await outcome(limit, position));
  }
  /** Every page from the first to the last. */
  async function walk(limit: number): Promise<AnalysisPage[]> {
    const pages: AnalysisPage[] = [];
    let position: PagePosition | undefined = START;
    while (position) {
      if (pages.length > 200) throw new Error('The walk has no end.');
      const next = await page(limit, position);
      pages.push(next);
      position = next.next;
    }
    return pages;
  }
  return { fake, outcome, page, walk };
}

const idsOf = (...pages: AnalysisPage[]) =>
  pages.flatMap(({ analyses }) => analyses.map(({ analysisId }) => analysisId));

const readOf = (pages: readonly AnalysisPage[]) =>
  pages.reduce((sum, { analysesRead }) => sum + analysesRead, 0);

const malformedOf = (pages: readonly AnalysisPage[]) =>
  pages.reduce((sum, { malformed }) => sum + malformed, 0);

const APOLLO = recorded('astromat-search-apollo-15555-whole-rock').data;
const APOLLO_IDS = APOLLO.map(({ batchId }) => batchId);
const APOLLO_QUERY: Partial<ResolvedQuery> = {
  material: { kind: 'whole_rock', given: [], nodes: [node(['rock', 'WHOLE ROCK'])] },
  samples: [{ id: 'QNKEkXQBpybrwNsBFdy-', input: '15555', names: ['15555'] }],
  terms: {},
  variables: [variable('MgO')],
};

describe('a walk over the 26 analyses of Apollo 15555', () => {
  it.each([
    [1, 26],
    [7, 4],
    [13, 2],
    [25, 2],
    [26, 1],
    [27, 1],
    [100, 1],
  ])('gives each once and in order, %d at a time, in %d pages', async (limit, count) => {
    const { fake, walk } = setUp('astromat', { analyses: APOLLO }, APOLLO_QUERY);
    const pages = await walk(limit);
    expect(idsOf(...pages)).toEqual(APOLLO_IDS);
    expect(pages).toHaveLength(count);
    expect(readOf(pages)).toBe(26);
    expect(pages.every(({ matchingApprox }) => matchingApprox === 26)).toBe(true);
    // One more than is shown, which tells whether more follow. One request makes a page.
    expect(fake.searches().map(({ size }) => size)).toEqual(Array(count).fill(String(limit + 1)));
  });

  it('continues after the last one shown, not after the one more that was read', async () => {
    const { page } = setUp('astromat', { analyses: APOLLO }, APOLLO_QUERY);
    const { analysesRead, next } = await page(7);
    expect(analysesRead).toBe(7);
    expect(next).toEqual({ after: APOLLO_IDS[6] });
  });

  it('marks no reprint, since a page cannot show the original', async () => {
    const { page } = setUp('astromat', { analyses: APOLLO }, APOLLO_QUERY);
    const { analyses } = await page(100);
    expect(analyses.filter(({ repeatsAnalysis }) => repeatsAnalysis !== undefined)).toEqual([]);
    const values = analyses.flatMap(({ measurements }) => measurements);
    expect(values.filter(({ repeatsAnalysis }) => repeatsAnalysis !== undefined)).toEqual([]);
    expect(new Set(values.map((value) => value.variable))).toEqual(new Set(['MgO']));
  });
});

describe('a page', () => {
  it('of nothing is empty and the last', async () => {
    const { fake, page } = setUp('petdb', {});
    expect(await page(10)).toEqual({
      analyses: [],
      analysesRead: 0,
      filteredHere: [],
      malformed: 0,
      matchingApprox: 0,
      readAt: '2026-12-23T12:00:00.000Z',
    });
    expect(fake.searches()).toHaveLength(1);
  });

  it('has every value as recorded, repeats included', async () => {
    const analyses = rawRecords(1, () => ({
      variables: [rawValue('Ni', 0.01), rawValue('Ni', 0.01, 'TE'), rawValue('CaO', 11)],
    }));
    const all = await setUp('petdb', { analyses }).page(5);
    expect(all.analyses[0]?.measurements.map(({ code }) => code)).toEqual(['Ni', 'Ni', 'CaO']);
    const nickel = variable('Ni', 'MAJ', { groups: ['MAJ', 'TE'] });
    const some = await setUp('petdb', { analyses }, { variables: [nickel] }).page(5);
    expect(some.analyses[0]?.measurements.map(({ code, group }) => `${group} ${code}`)).toEqual([
      'MAJ Ni',
      'TE Ni',
    ]);
  });

  it('shows a value that cannot be read, with its text', async () => {
    const analyses = recorded('astromat-search-comma-in-number').data;
    const { page } = setUp('astromat', { analyses }, { variables: [variable('SiO2')] });
    expect((await page(5)).analyses[0]?.measurements).toEqual([
      expect.objectContaining({ problem: 'ambiguous_comma', reportedValue: '54,56', value: null }),
    ]);
  });
});

describe('pages over years, samples, and papers', () => {
  it('ask for them together, and take no more than one request each', async () => {
    const { fake, page } = setUp(
      'petdb',
      { analyses: rawRecords(12) },
      {
        publications: [4_477, 1_500].map((citationNumber) => ({ citationNumber, input: 'x' })),
        samples: ['b', 'a'].map((id) => ({ id, input: id, names: [] })),
        years: { to: 2_019 },
      },
    );
    const first = await page(5);
    // The records are of 2000 and of paper 1, so none of them was checked here.
    expect(first).toMatchObject({ analysesRead: 5, filteredHere: [], matchingApprox: 12 });
    expect(await page(5, first.next)).toMatchObject({ analysesRead: 5, matchingApprox: 12 });
    const sent = {
      citation: 'citationNum::[1500]||citationNum::[4477]',
      expeditions: 'X',
      publicationYears: '1800||2019',
      sample: 'id::[a]||id::[b]',
      size: '6',
    };
    expect(fake.searches()).toEqual([sent, { ...sent, afterKey: hexId(5) }]);
  });
});

describe('pages with filters applied here', () => {
  /** Two in ten are inside the circle. */
  const isInside = (index: number) => index % 10 === 5 || index % 10 === 6;
  const scattered = (count: number) =>
    rawRecords(count, (index) => (isInside(index) ? INSIDE : OUTSIDE));
  const expected = (count: number) =>
    scattered(count).flatMap(({ batchId }, index) => (isInside(index) ? [batchId] : []));

  it.each([2, 9, 10, 100, 137, 400])(
    'give each match once and in order, %d at a time',
    async (limit) => {
      // More than one request of 500 holds, so that some page spans two.
      const { walk } = setUp('petdb', { analyses: scattered(620) }, IN_CIRCLE);
      const pages = await walk(limit);
      expect(idsOf(...pages)).toEqual(expected(620));
      expect(readOf(pages)).toBe(620);
      expect(new Set(pages.flatMap(({ filteredHere }) => filteredHere))).toEqual(new Set(['near']));
      expect(pages.at(-1)).not.toHaveProperty('next');
    },
  );

  it('read 500 at a time and stop in the middle of a request when the page is full', async () => {
    const { fake, page } = setUp('petdb', { analyses: scattered(1_234) }, IN_CIRCLE);
    const { analyses, analysesRead, next } = await page(3);
    // The matches are at places 5, 6, and 15, so 16 records were returned or passed over.
    expect(analyses).toHaveLength(3);
    expect(analysesRead).toBe(16);
    expect(next).toEqual({ after: hexId(16) });
    expect(fake.searches().map(({ size }) => size)).toEqual(['500']);
  });

  it('read at most 2,000 and come back empty with a next position', async () => {
    const analyses = rawRecords(5_000, (index) => (index === 4_321 ? INSIDE : OUTSIDE));
    const { fake, page, walk } = setUp('petdb', { analyses }, IN_CIRCLE);
    const first = await page(10);
    expect(first).toMatchObject({
      analyses: [],
      analysesRead: 2_000,
      next: { after: hexId(2_000) },
      filteredHere: ['near'],
    });
    expect(fake.searches().map(({ size }) => size)).toEqual(['500', '500', '500', '500']);
    const pages = await walk(10);
    expect(pages.map((each) => [each.analyses.length, each.analysesRead])).toEqual([
      [0, 2_000],
      [0, 2_000],
      [1, 1_000],
    ]);
  });

  it('pick a variable whose code cannot be sent', async () => {
    const analyses = rawRecords(20, (index) => ({
      variables: [rawValue('SiO2', 40), ...(index % 7 === 0 ? [rawValue('FO[EM]', 84, 'EM')] : [])],
    }));
    const { page } = setUp('petdb', { analyses }, { variables: [variable('FO[EM]', 'EM')] });
    const result = await page(10);
    expect(idsOf(result)).toEqual([hexId(1), hexId(8), hexId(15)]);
    expect(result).toMatchObject({ analysesRead: 20, filteredHere: ['variables'] });
    expect(result).not.toHaveProperty('next');
  });
});

describe('records that cannot be read', () => {
  /** Made up: an analysis without its list of values. */
  const spoiled = (record: RawRecord): RawRecord => ({ ...record, variables: null });
  const withSpoiled = (count: number, ...places: number[]) =>
    rawRecords(count, () => INSIDE).map((record, index) =>
      places.includes(index) ? spoiled(record) : record,
    );
  const readable = (count: number, ...places: number[]) =>
    rawRecords(count).flatMap(({ batchId }, index) => (places.includes(index) ? [] : [batchId]));

  it.each([1, 2, 3, 4, 5, 10, 19, 20, 25])(
    'are left out of a walk that misses nothing else, and counted once, %d at a time',
    async (limit) => {
      const { walk } = setUp('petdb', { analyses: withSpoiled(20, 4, 19) });
      const pages = await walk(limit);
      expect(idsOf(...pages)).toEqual(readable(20, 4, 19));
      expect(readOf(pages)).toBe(18);
      expect(malformedOf(pages)).toBe(2);
    },
  );

  it.each([1, 3, 10, 50])(
    'are counted once when filters are applied here too, %d at a time',
    async (limit) => {
      // One spoiled record among 60. Whatever page it is on, only that page may count it.
      const { walk } = setUp('petdb', { analyses: withSpoiled(60, 40) }, IN_CIRCLE);
      const pages = await walk(limit);
      expect(idsOf(...pages)).toEqual(readable(60, 40));
      expect(readOf(pages)).toBe(59);
      expect(malformedOf(pages)).toBe(1);
    },
  );
});

describe('a position', () => {
  it('is sent on as it is, since the database keeps the order', async () => {
    const { fake, page } = setUp('petdb', { analyses: rawRecords(5) });
    expect(idsOf(await page(10, { after: hexId(3) }))).toEqual([hexId(4), hexId(5)]);
    expect(fake.searches()[0]?.afterKey).toBe(hexId(3));
  });
});

describe('a page that runs out of time', () => {
  const analyses = rawRecords(5_000, () => OUTSIDE);

  it('comes back short, with the position to go on from', async () => {
    const { fake, page } = setUp(
      'petdb',
      { analyses, search: (body) => answerAfter(16_000, body) },
      IN_CIRCLE,
    );
    // Two requests end at about 33 s, and the 17 s left are less than 1.5 × 16.
    expect(await page(10)).toMatchObject({
      analyses: [],
      analysesRead: 1_000,
      next: { after: hexId(1_000) },
    });
    expect(fake.searches()).toHaveLength(2);
  });

  it('comes back short when a later request is never answered', async () => {
    const { outcome } = setUp(
      'petdb',
      { analyses, search: (body, index) => (index === 0 ? body : hangs) },
      IN_CIRCLE,
    );
    const { at, value } = await outcome(10);
    expect(value).toMatchObject({ analysesRead: 500, next: { after: hexId(500) } });
    expect(at).toBeLessThanOrEqual(50_000);
  });

  it('fails with Timeout when the first request never is', async () => {
    const { outcome } = setUp('petdb', { search: () => hangs });
    expect((await outcome(10)).error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
  });

  it('fails when a later request finds the database unavailable', async () => {
    const { outcome } = setUp(
      'petdb',
      { analyses, search: (body, index) => (index === 0 ? body : status(503)) },
      IN_CIRCLE,
    );
    expect((await outcome(10)).error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
  });
});
