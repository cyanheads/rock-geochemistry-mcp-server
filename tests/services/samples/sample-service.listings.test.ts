/**
 * @fileoverview Listings of all samples that match a query: which route answers which filters, what is
 * sent on the way and nothing beside it, how sure the listing is, its order, and its cache. Only
 * `fetch` is replaced; the client, its queue, the scans, and the caches are the real ones, on fake
 * timers.
 * @module tests/services/samples/sample-service.listings
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { createScanService } from '@/services/earthchem/scan-service.js';
import { createListingCache, createSampleService } from '@/services/samples/sample-service.js';
import type { Area, DatabaseId, ResolvedQuery, SampleListing } from '@/services/types.js';
import { createVocabularyService } from '@/services/vocabulary/vocabulary-service.js';
import { node, query, term, variable } from '../../helpers/builders.js';
import { hexId, rawRecords } from '../../helpers/fake-database.js';
import { finish, json, makeCall } from '../../helpers/fake-network.js';
import {
  installNamedSamples,
  locationEntry,
  lookupEntries,
  lookupEntry,
  type NamedSamples,
  namedAnalysis,
} from '../../helpers/named-samples.js';
import { recorded } from '../../helpers/recorded.js';

const HOUR_MS = 3_600_000;

const clients: EarthchemClient[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A database that holds these samples, and listings of it. Any material unless the filters say. */
function setUp(database: DatabaseId, holds: NamedSamples) {
  const { sent } = installNamedSamples(holds);
  const client = createEarthchemClient(database);
  clients.push(client);
  const scans = createScanService(client, createVocabularyService(client));
  const service = createSampleService(client, scans);
  const run = (filters: Partial<ResolvedQuery>) =>
    finish(() =>
      service.list(
        query({ database, material: { kind: 'any', given: [], nodes: [] }, ...filters }),
        makeCall(),
      ),
    );
  return {
    sent,
    /** The requests for analyses among those sent. */
    searches: () =>
      sent().flatMap(([route, sending]) => (route === '/search/results' ? [sending] : [])),
    async list(filters: Partial<ResolvedQuery>): Promise<SampleListing> {
      const { error, value } = await run(filters);
      if (!value) throw error;
      return value;
    },
    async refusal(filters: Partial<ResolvedQuery>): Promise<McpError> {
      const { error } = await run(filters);
      if (error instanceof McpError) return error;
      throw error ?? new Error('The query was not refused.');
    },
  };
}

const RIDGE = { features: [term('MAR', ['SPREADING_CENTER', 'MID-ATLANTIC RIDGE'])] };
const RIDGE_SENT = { geoFeatures: 'SPREADING_CENTER::[MID-ATLANTIC RIDGE]' };
const LUNAR = { sample_types: [term('basalt', ['LUNAR', 'BASALT', 'OLIVINE BASALT'])] };
const LUNAR_SENT = { taxons: 'LUNAR::[BASALT::[OLIVINE BASALT]]' };
const MGO = [variable('MgO')];

const thirteenTwo = (): NamedSamples => ({
  locations: recorded('petdb-locations-samples-13-2').data,
  lookup: recorded('petdb-samples-lookup-13-2').data,
});
const alv5 = (): NamedSamples => ({
  locations: recorded('petdb-locations-samples-alv-5').data,
  lookup: recorded('petdb-samples-lookup-alv-5').data,
});
const ALV_NAMES = 'ALV-519-4-1||ALV-521-1||ALV-524-2-1C||ALV-526-6';

const ids = ({ samples }: SampleListing) => samples.map(({ id }) => id);

/** The samples named `13-2`, by the values the listing gives them. */
const NINE_PARENTS = [
  'DAR0033-013',
  'KOPCANA-JK',
  'AII0107-7-013',
  'CYA1982-013-002',
  'WASRNDB-013',
  'MOA8712-013',
  'KAK820316-013',
  'PETDB-3267-SUKULU',
  'OLDUVAI-13-2',
];

describe('a name alone in PetDB', () => {
  it('lists separator variants and puts a whole variant before typed fragments', async () => {
    const { list } = setUp('petdb', {
      lookup: [
        lookupEntry('FR-01-03', 'part', 10),
        lookupEntry('01 03', 'whole'),
        lookupEntry('HLY0102-D36-16', 'long'),
      ],
    });
    expect(ids(await list({ sampleName: '01-03' }))).toEqual(['whole', 'part']);
    expect(ids(await list({ sampleName: 'D36 16' }))).toEqual(['long']);
  });

  it('orders a recorded Astromat alias before a primary partial', async () => {
    const { list } = setUp('astromat', {
      lookup: [
        { name: 'DaG 670', sampleName: 'DAG670', sampleId: 'large', docCount: 88 },
        { name: 'DaG 067', sampleName: 'DAR AL GANI 67', sampleId: 'small', docCount: 16 },
      ],
    });
    expect(ids(await list({ sampleName: 'Dar al Gani 67' }))).toEqual(['small', 'large']);
  });

  it('checks numeric aliases even when a longer number appears in a primary name', async () => {
    const { list } = setUp('astromat', {
      lookup: [
        { name: 'CE5CO400YJFMO0406', sampleName: '123', sampleId: 'alias', docCount: 1 },
        { name: '12345', sampleName: '12345', sampleId: 'long', docCount: 2 },
      ],
      instead({ url, parameters }) {
        if (url.pathname.endsWith('/samples/lookup') && parameters.q === '123') {
          const data = [{ name: '12345', sampleName: '12345', sampleId: 'long', docCount: 2 }];
          return json({ status: 'success', data });
        }
        return;
      },
    });
    expect(ids(await list({ sampleName: '123' }))).toEqual(['alias', 'long']);
    expect(ids(await list({ sampleName: '123', years: { from: 1900 } }))).toEqual([]);
  });

  it('with 200 names is the lookup and the listing of all that can be sent', async () => {
    const { list, sent } = setUp('petdb', thirteenTwo());
    const listing = await list({ sampleName: '13-2' });
    expect(listing).toMatchObject({
      source: 'lookup',
      coverage: { exact: true },
      publications: [],
      readAt: '2026-12-23T12:00:00.000Z',
    });
    // 183 samples have the 177 names without a comma, and 23 names have one.
    expect(listing.samples).toHaveLength(206);
    const [hyphen, enDash, locations, ...more] = sent();
    expect(hyphen).toEqual(['/samples/lookup', { q: '13-2' }]);
    expect(enDash).toEqual(['/samples/lookup', { q: '13\u20132' }]);
    expect(locations?.[0]).toBe('/locations/samples');
    expect(locations?.[1]?.sampleNames?.split('||')).toHaveLength(177);
    expect(locations?.[1]?.sampleNames).not.toContain(',');
    expect(more).toEqual([]);
  });

  it('lists every sample with that very name first, with its place and its own values', async () => {
    const { list } = setUp('petdb', thirteenTwo());
    const { samples } = await list({ sampleName: '13-2' });
    expect(samples.slice(0, 9).map(({ parent }) => parent)).toEqual(NINE_PARENTS);
    expect(samples.slice(0, 9).every(({ names }) => names.includes('13-2'))).toBe(true);
    // The lookup gives it all 226 values of the name.
    expect(samples[7]).toEqual({
      database: 'petdb',
      id: '7b0cb095733eb36adc06adf4db80448b',
      latitude: 0.628056,
      longitude: 34.158889,
      names: ['13-2'],
      parent: 'PETDB-3267-SUKULU',
      valueCount: 5,
    });
    // One sample is on record under two names.
    expect(samples[0]?.names.toSorted()).toEqual(['13-2', 'CD33/13-2']);
    const others = samples.slice(9);
    expect(others).toEqual(
      others.toSorted(
        (a, b) => b.valueCount - a.valueCount || ((a.id ?? '') < (b.id ?? '') ? -1 : 1),
      ),
    );
    // A name with a comma is listed as the lookup has it, without a place.
    const core = others.find(({ names }) => names.includes('157-953C-93R-5, 13-27'));
    expect(core).toMatchObject({ valueCount: 337 });
    expect(core).not.toHaveProperty('latitude');
  });

  it('with 201 names looks for the samples of the equal name only, and says so', async () => {
    const holds = thirteenTwo();
    const { list, sent } = setUp('petdb', {
      ...holds,
      lookup: [...(holds.lookup ?? []), lookupEntry('X13-2', 'made-up', 3)],
    });
    const listing = await list({ sampleName: '13-2' });
    expect(listing.coverage).toEqual({ exact: false, reason: 'shared_names' });
    expect(sent()).toEqual([
      ['/samples/lookup', { q: '13-2' }],
      ['/samples/lookup', { q: '13\u20132' }],
      ['/locations/samples', { sampleNames: '13-2' }],
    ]);
    expect(listing.samples.slice(0, 9).map(({ parent }) => parent)).toEqual(NINE_PARENTS);
    expect(ids(listing)).toContain('made-up');
  });

  it('with 201 names and none equal asks for no listing', async () => {
    const { list, sent } = setUp('petdb', { lookup: lookupEntries(201, 'core-') });
    const listing = await list({ sampleName: 'core' });
    expect(listing.samples).toHaveLength(201);
    expect(listing.coverage).toEqual({ exact: false, reason: 'shared_names' });
    expect(sent()).toEqual([['/samples/lookup', { q: 'core' }]]);
  });

  it('that nothing has is one lookup, with or without filters', async () => {
    const { list, sent } = setUp('petdb', thirteenTwo());
    const empty = { source: 'lookup', samples: [], coverage: { exact: true } };
    expect(await list({ sampleName: 'zzqxno' })).toMatchObject(empty);
    expect(await list({ sampleName: 'zzqxno', terms: RIDGE })).toMatchObject(empty);
    expect(sent()).toEqual([
      ['/samples/lookup', { q: 'zzqxno' }],
      ['/samples/lookup', { q: 'zzqxno' }],
    ]);
  });

  it('keeps a sample without coordinates, with the values that its namesakes leave', async () => {
    const { list } = setUp('petdb', {
      lookup: [lookupEntry('X-1', 'unplaced', 30, 'HAUL-1')],
      locations: [
        locationEntry('HAUL-2', [{ id: 'b', name: 'X-1', values: 12 }]),
        locationEntry('HAUL-3', [{ id: 'c', name: 'X-1', values: 10 }]),
      ],
    });
    const { samples } = await list({ sampleName: 'X-1' });
    expect(samples.map(({ id, valueCount }) => [id, valueCount])).toEqual([
      ['b', 12],
      ['c', 10],
      ['unplaced', 8],
    ]);
    expect(samples[2]).toEqual({
      database: 'petdb',
      id: 'unplaced',
      names: ['X-1'],
      parent: 'HAUL-1',
      valueCount: 8,
    });
  });

  it('that equals a recorded one but for its dash lists that sample', async () => {
    const { list } = setUp('petdb', {
      lookup: ['petdb-samples-lookup-endash', 'petdb-samples-lookup-alv'].flatMap(
        (name) => recorded(name).data,
      ),
    });
    expect(ids(await list({ sampleName: '1801-5' }))).toContain('fdea35086b1cb85703eec6e735c8660c');
  });

  it('lists every name that holds it, however each is written, and no entry twice', async () => {
    const names = ['7-1 A', '7-1  A2', '7\u20131 A3', '7\u20131\tA4', '7-1 A 7\u20131 A5', '7-1B'];
    const { list, sent } = setUp('petdb', {
      lookup: names.map((name, index) => lookupEntry(name, hexId(index), index + 1)),
    });
    const { samples } = await list({ sampleName: '7-1 A' });
    expect(samples.map((sample) => [sample.names[0], sample.valueCount])).toEqual([
      ['7-1 A', 1],
      ['7-1 A 7\u20131 A5', 5],
      ['7\u20131\tA4', 4],
      ['7\u20131 A3', 3],
      ['7-1  A2', 2],
    ]);
    expect(sent().filter(([route]) => route === '/samples/lookup')).toHaveLength(4);
  });
});

describe('filters alone', () => {
  it('are one location listing in PetDB', async () => {
    const { list, sent } = setUp('petdb', {
      locations: recorded('petdb-locations-samples-axial').data,
    });
    const listing = await list({ terms: RIDGE });
    expect(listing).toMatchObject({
      source: 'listing',
      coverage: { exact: true },
      publications: [],
    });
    expect(listing.samples).toHaveLength(205);
    const { samples } = listing;
    expect(samples).toEqual(
      samples.toSorted(
        (a, b) => b.valueCount - a.valueCount || ((a.id ?? '') < (b.id ?? '') ? -1 : 1),
      ),
    );
    expect(sent()).toEqual([['/locations/samples', RIDGE_SENT]]);
  });

  it('are a scan in Astromat, reduced to samples', async () => {
    const { list, sent } = setUp('astromat', {
      analyses: recorded('astromat-search-apollo-15555-whole-rock').data,
    });
    const listing = await list({ terms: LUNAR });
    expect(listing).toMatchObject({ source: 'scan', coverage: { exact: true } });
    // 26 analyses in 17 papers, with 373 values. Nine call the sample 15555, and four splits two each.
    expect(listing.samples).toMatchObject([
      {
        id: 'QNKEkXQBpybrwNsBFdy-',
        parent: '15555',
        type: 'LUNAR > BASALT > OLIVINE BASALT',
        valueCount: 373,
      },
    ]);
    expect(listing.samples[0]?.names.slice(0, 5)).toEqual([
      '15555',
      '15555,27',
      '15555,806',
      '15555,807',
      '15555,950',
    ]);
    expect(listing.publications).toHaveLength(17);
    expect(
      listing.publications.slice(0, 2).map((use) => [use.publication.citationNumber, use.analyses]),
    ).toEqual([
      [112, 4],
      [549, 4],
    ]);
    expect(sent()).toEqual([['/vocabularies/variables'], ['/search/results', LUNAR_SENT]]);
  });

  it('count the values of the variables asked for', async () => {
    const analyses = [namedAnalysis('A', 'id-a', 1), namedAnalysis('B', 'id-b', 1)].map(
      (record, index) => ({
        ...record,
        variables: [
          ...(record.variables as unknown[]),
          { variableGroup: 'TE', variable: 'Ni', value: String(index), unit: 'ppm' },
        ],
      }),
    );
    const { list, searches } = setUp('astromat', { analyses });
    const { samples } = await list({ terms: LUNAR, variables: MGO });
    expect(samples.map(({ id, valueCount }) => [id, valueCount])).toEqual([
      ['id-a', 1],
      ['id-b', 1],
    ]);
    expect(searches()).toEqual([{ ...LUNAR_SENT, variables: 'MAJ::[MgO]' }]);
  });

  it.each([
    [
      'a range of years',
      { years: { from: 1970, to: 1980 } },
      { ...RIDGE_SENT, publicationYears: '1970||1980' },
    ],
    [
      'a paper with two citation numbers',
      {
        publications: [
          { citationNumber: 362, input: 'x' },
          { citationNumber: 501, input: 'x' },
        ],
      },
      { ...RIDGE_SENT, citation: 'citationNum::[362]||citationNum::[501]' },
    ],
  ] as const)('are one location listing in PetDB with %s', async (_, filters, expected) => {
    const { list, sent } = setUp('petdb', {});
    expect((await list({ terms: RIDGE, ...filters })).source).toBe('listing');
    expect(sent()).toEqual([['/locations/samples', expected]]);
  });

  it('are a scan in PetDB with a variable in brackets', async () => {
    const { list, searches, sent } = setUp('petdb', {});
    const variables = [variable('VES[MODE]', 'MODE')];
    expect((await list({ terms: RIDGE, variables })).source).toBe('scan');
    expect(searches()).toEqual([{ ...RIDGE_SENT, variables: 'MODE' }]);
    expect(sent().some(([route]) => route === '/locations/samples')).toBe(false);
  });

  it.each(['petdb', 'astromat'] as const)(
    'of %s fail as too broad above 20,000 analyses, after one request',
    async (database) => {
      const { refusal, searches } = setUp(database, {
        // A full first page, since a shorter one is the last whatever the count says.
        analyses: rawRecords(2_000),
        count: () => 30_000,
      });
      const error = await refusal({ terms: RIDGE, variables: [variable('VES[MODE]', 'MODE')] });
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.data).toMatchObject({
        reason: 'too_broad',
        matching_approx: 30_000,
        limit: 20_000,
      });
      // The listing has no such input.
      expect(error.message).not.toContain('max_analyses');
      expect(searches()).toHaveLength(1);
    },
  );
});

describe('a name with filters in PetDB', () => {
  it.each([
    ['a place', { terms: RIDGE }, RIDGE_SENT],
    ['a variable', { variables: MGO }, { variables: 'MAJ::[MgO]' }],
    ['years', { years: { from: 1974, to: 1981 } }, { publicationYears: '1974||1981' }],
  ] as const)('goes with %s to the listing', async (_, filters, parameters) => {
    const { list, sent } = setUp('petdb', alv5());
    const listing = await list({ sampleName: 'ALV-5', ...filters });
    expect(listing).toMatchObject({ source: 'listing', coverage: { exact: true } });
    expect(listing.samples).toHaveLength(4);
    expect(sent()).toEqual([
      ['/samples/lookup', { q: 'ALV-5' }],
      ['/samples/lookup', { q: 'ALV\u20135' }],
      ['/samples/lookup', { q: 'ALV 5' }],
      ['/locations/samples', { ...parameters, sampleNames: ALV_NAMES }],
    ]);
  });

  const VESICLES = [variable('VES[MODE]', 'MODE')];

  it('reads its samples by ID in one request for a variable in brackets', async () => {
    const holds = alv5();
    const analyses = (holds.lookup ?? []).map(({ name, sampleId }, index) =>
      namedAnalysis(String(name), String(sampleId), 1, {
        citationNum: index,
        variables: [
          { variableGroup: 'MODE', variable: index < 2 ? 'VES[MODE]' : 'GL[MODE]', value: '1' },
        ],
      }),
    );
    const { list, searches } = setUp('petdb', { ...holds, analyses });
    const listing = await list({ sampleName: 'ALV-5', variables: VESICLES });
    expect(listing.source).toBe('scan');
    expect(listing.samples).toHaveLength(2);
    expect(listing.publications.map((use) => use.publication.citationNumber)).toEqual([0, 1]);
    const all = (holds.lookup ?? []).map(({ sampleId }) => `id::[${sampleId}]`).toSorted();
    expect(searches()).toEqual([{ sample: all.join('||'), variables: 'MODE' }]);
  });

  it('of over 100 samples beside a variable alone is ambiguous, before any is read', async () => {
    const { refusal, searches } = setUp('petdb', thirteenTwo());
    const error = await refusal({ sampleName: '13-2', variables: VESICLES });
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data).toMatchObject({ reason: 'ambiguous_term', field: 'name', input: '13-2' });
    expect(error.data?.candidates).toHaveLength(10);
    expect(error.message).toContain('206 samples');
    expect(searches()).toEqual([]);
  });

  it('that holds a comma, or is one of 201, leaves the listing to the other filters', async () => {
    const other = locationEntry('ELSEWHERE', [{ id: 'other', name: 'Z-1' }]);
    const comma = setUp('petdb', {
      lookup: recorded('petdb-samples-lookup-comma').data,
      locations: [
        locationEntry('ODP0206-1256D', [
          { id: '6737717bc7ac0cb57cbedb3148ee781f', name: '206-1256D-23R-2,15\u201319' },
        ]),
        other,
      ],
    });
    expect(ids(await comma.list({ sampleName: '1256D-23R', terms: RIDGE }))).toEqual([
      '6737717bc7ac0cb57cbedb3148ee781f',
    ]);
    expect(comma.sent().at(-1)).toEqual(['/locations/samples', RIDGE_SENT]);
    vi.unstubAllGlobals();

    const many = setUp('petdb', {
      lookup: lookupEntries(201, 'core-'),
      locations: [
        locationEntry('P', [
          { id: hexId(5), name: 'another name of core-4' },
          { id: hexId(6), name: 'Q-1' },
          { id: 'unseen', name: 'CORE 900' },
        ]),
        other,
      ],
    });
    const listing = await many.list({ sampleName: 'core', terms: RIDGE });
    // The first two by the ID the lookup gave, the third by its own name.
    expect(ids(listing).toSorted()).toEqual([hexId(5), hexId(6), 'unseen'].toSorted());
    expect(many.sent()).toEqual([
      ['/samples/lookup', { q: 'core' }],
      ['/locations/samples', RIDGE_SENT],
    ]);
  });
});

describe('a name in Astromat', () => {
  const several = (): NamedSamples => ({
    analyses: recorded('astromat-search-apollo-15555-whole-rock').data,
    lookup: recorded('astromat-samples-lookup-several').data,
  });

  it('alone is one lookup, whose entry gives two names of one sample', async () => {
    const { list, sent } = setUp('astromat', several());
    const listing = await list({ sampleName: '15555' });
    expect(listing).toMatchObject({ source: 'lookup', coverage: { exact: true } });
    expect(listing.samples).toEqual([
      {
        database: 'astromat',
        id: 'QNKEkXQBpybrwNsBFdy-',
        names: ['15555', '15555,209_01'],
        valueCount: 5_176,
      },
    ]);
    expect(sent()).toEqual([['/samples/lookup', { q: '15555' }]]);
  });

  it('stays exact with more than 200 names, since a name goes with one sample', async () => {
    const { list } = setUp('astromat', { lookup: lookupEntries(201, 'NWA ') });
    expect((await list({ sampleName: 'nwa' })).coverage).toEqual({ exact: true });
  });

  it('of 100 samples is scanned by ID, and of 101 is ambiguous beside a variable', async () => {
    const holding = (count: number): NamedSamples => {
      const { analyses, lookup = [] } = several();
      return {
        ...(analyses && { analyses }),
        lookup: [...lookup, ...lookupEntries(count - lookup.length, 'A1555-')],
      };
    };
    const most = setUp('astromat', holding(100));
    const listing = await most.list({ sampleName: '1555', variables: MGO });
    expect(ids(listing)).toEqual(['QNKEkXQBpybrwNsBFdy-']);
    expect(most.searches()).toHaveLength(1);
    expect(most.searches()[0]?.sample?.split('||')).toHaveLength(100);
    vi.unstubAllGlobals();

    const more = setUp('astromat', holding(101));
    const error = await more.refusal({ sampleName: '1555', variables: MGO });
    expect(error.data).toMatchObject({ reason: 'ambiguous_term', field: 'name' });
    expect(error.data?.candidates).toHaveLength(10);
    // Rock is three subtypes here, and still most of the database.
    const nodes = ['WHOLE ROCK', 'GLASS', 'SOIL'].map((name) => node(['rock', name]));
    const material = { kind: 'rock', given: [], nodes } as const;
    expect((await more.refusal({ sampleName: '1555', material })).data).toMatchObject({
      reason: 'ambiguous_term',
      field: 'name',
    });
    expect(more.searches()).toEqual([]);

    // With a filter that narrows, the scan is of the filter.
    expect(ids(await more.list({ sampleName: '1555', terms: LUNAR }))).toEqual([
      'QNKEkXQBpybrwNsBFdy-',
    ]);
    expect(more.searches()).toEqual([LUNAR_SENT]);
  });

  it('finds a split that only the analyses have, under a filter that narrows', async () => {
    const { list, searches } = setUp('astromat', {
      ...several(),
      analyses: [...(several().analyses ?? []), ...recorded('astromat-search-rock-ci').data],
    });
    const { samples } = await list({ sampleName: '15555,950', terms: LUNAR });
    expect(samples).toHaveLength(1);
    expect(samples[0]?.names).toContain('15555,950');
    expect(searches()).toEqual([LUNAR_SENT]);
  });

  it('that nothing has is empty beside a variable, with nothing scanned', async () => {
    const { list, searches } = setUp('astromat', several());
    expect(await list({ sampleName: 'zzqxno', variables: MGO })).toMatchObject({
      source: 'lookup',
      samples: [],
    });
    expect(searches()).toEqual([]);
  });

  it('finds unaccented and full Meteoritical Bulletin names and ranks normalized matches first', async () => {
    const entries = [
      {
        name: 'Saint-S\u00e9verin',
        docCount: 200,
        sampleId: 'id-severin',
        sampleName: 'ST SEVERIN',
      },
      { name: 'NWA 7034', docCount: 120, sampleId: 'id-nwa-7034', sampleName: 'NWA 7034' },
      { name: 'Murchison', docCount: 50, sampleId: 'id-murchison', sampleName: 'Murchison' },
      {
        name: 'Murchison Downs',
        docCount: 500,
        sampleId: 'id-downs',
        sampleName: 'Murchison Downs',
      },
    ];
    const { list } = setUp('astromat', {
      instead(request) {
        if (!request.url.pathname.endsWith('/samples/lookup')) return;
        const q = (request.parameters.q ?? '').toLowerCase();
        const matches = entries.filter((entry) => entry.name.toLowerCase().includes(q));
        return json({ status: 'success', data: matches.slice(0, Number(request.parameters.size)) });
      },
    });
    expect(ids(await list({ sampleName: 'Severin' }))).toEqual(['id-severin']);
    expect(ids(await list({ sampleName: 'Northwest Africa 7034' }))).toEqual(['id-nwa-7034']);
    // Murchison has fewer values than Murchison Downs, yet ranks first for "murchison meteorite".
    expect(ids(await list({ sampleName: 'murchison meteorite' }))).toEqual([
      'id-murchison',
      'id-downs',
    ]);
  });

  it('returns identical cold and warm results for full Meteoritical Bulletin regions and accent-distinct names', async () => {
    const entries = [
      {
        name: 'ALLAN HILLS METEORITE COLLECTION FIELD',
        docCount: 5,
        sampleId: 'id-alh-field',
        sampleName: 'ALLAN HILLS METEORITE COLLECTION FIELD',
      },
      { name: 'ALH 84001', docCount: 500, sampleId: 'id-alh-84001', sampleName: 'ALH 84001' },
      { name: 'ALH 77005', docCount: 300, sampleId: 'id-alh-77005', sampleName: 'ALH 77005' },
      { name: 'Yamato A', docCount: 2, sampleId: 'id-yamato-a', sampleName: 'Yamato A' },
      { name: 'Yamato B', docCount: 1, sampleId: 'id-yamato-b', sampleName: 'Yamato B' },
      { name: 'Y-81020', docCount: 400, sampleId: 'id-y-81020', sampleName: 'Y-81020' },
      { name: 'Y-791197', docCount: 250, sampleId: 'id-y-791197', sampleName: 'Y-791197' },
      { name: 'BEREBA', docCount: 4, sampleId: 'id-bereba-plain', sampleName: 'BEREBA' },
      {
        name: 'B\u00e9r\u00e9ba',
        docCount: 601,
        sampleId: 'id-bereba-accented',
        sampleName: 'B\u00c9R\u00c9BA',
      },
      {
        name: 'Saint-S\u00e9verin',
        docCount: 200,
        sampleId: 'id-severin',
        sampleName: 'ST SEVERIN',
      },
    ];
    const astromatLookup: NamedSamples = {
      instead(request) {
        if (!request.url.pathname.endsWith('/samples/lookup')) return;
        const q = (request.parameters.q ?? '').toLowerCase();
        const matches = entries.filter((entry) => entry.name.toLowerCase().includes(q));
        return json({ status: 'success', data: matches.slice(0, Number(request.parameters.size)) });
      },
    };

    const cases: readonly (readonly [string, readonly string[]])[] = [
      ['Allan Hills', ['id-alh-84001', 'id-alh-77005', 'id-alh-field']],
      ['Yamato', ['id-y-81020', 'id-y-791197', 'id-yamato-a', 'id-yamato-b']],
      ['BEREBA', ['id-bereba-plain']],
      ['B\u00e9r\u00e9ba', ['id-bereba-accented']],
    ];

    // Warm one shared service via an unrelated accented miss ("Severin").
    const warm = setUp('astromat', astromatLookup);
    expect(ids(await warm.list({ sampleName: 'Severin' }))).toEqual(['id-severin']);

    for (const [sampleName, expectedIds] of cases) {
      const warmIds = ids(await warm.list({ sampleName }));
      expect(warmIds, `warm ${sampleName}`).toEqual(expectedIds);
    }

    for (const [sampleName, expectedIds] of cases) {
      vi.unstubAllGlobals();
      const cold = setUp('astromat', astromatLookup);
      const coldIds = ids(await cold.list({ sampleName }));
      expect(coldIds, `cold ${sampleName}`).toEqual(expectedIds);
    }
  });
});

describe('a listing at the limit of its request', () => {
  it.each(['petdb', 'astromat'] as const)(
    'is not exact when the lookup of %s gives 5,000 entries, whatever else is true',
    async (database) => {
      // On PetDB there are too many names for the listing too. Samples are missing, which says more.
      const { list } = setUp(database, { lookup: lookupEntries(5_001, 'core-') });
      expect((await list({ sampleName: 'core' })).coverage).toEqual({
        exact: false,
        limit: 5_000,
        reason: 'limit',
      });
    },
  );

  const samples = (count: number, name: (index: number) => string) =>
    Array.from({ length: count }, (_, index) => ({ id: hexId(index), name: name(index) }));

  it.each([
    [
      '9,999 parents',
      () => samples(9_999, (index) => `S${index}`).map((one) => locationEntry(one.id, [one])),
    ],
    [
      '9,999 samples of one parent',
      () => [
        locationEntry(
          'P',
          samples(9_999, (index) => `S${index}`),
        ),
      ],
    ],
  ])('is not exact with %s', async (_, locations) => {
    const { list } = setUp('petdb', { locations: locations() });
    const listing = await list({ terms: RIDGE });
    expect(listing.coverage).toEqual({ exact: false, limit: 9_999, reason: 'limit' });
    expect(listing.samples).toHaveLength(9_999);
  });

  it('is exact with one sample less', async () => {
    const { list } = setUp('petdb', {
      locations: [
        locationEntry(
          'P',
          samples(9_998, (index) => `S${index}`),
        ),
      ],
    });
    expect((await list({ terms: RIDGE })).coverage).toEqual({ exact: true });
  });

  it('is not exact for a name alone that so many samples have', async () => {
    const { list } = setUp('petdb', {
      lookup: [lookupEntry('S-1', hexId(0), 9_999)],
      locations: [
        locationEntry(
          'P',
          samples(9_999, () => 'S-1'),
        ),
      ],
    });
    expect((await list({ sampleName: 'S-1' })).coverage).toEqual({
      exact: false,
      limit: 9_999,
      reason: 'limit',
    });
  });
});

describe('an area', () => {
  // One degree of a great circle on a sphere of radius 6,371.0088 km is 111.195 km.
  const around = [
    locationEntry('P', [
      { id: 'far', name: 'S-1', position: [0, 1.5], values: 90 },
      { id: 'one', name: 'S-2', position: [0, 1], values: 1 },
      { id: 'here', name: 'S-3', position: [0, 0], values: 5 },
      { id: 'more-here', name: 'S-4', position: [0, 0], values: 7 },
      { id: 'nowhere', name: 'S-5', position: null, values: 50 },
      { name: 'S-6', position: [0.5, 0], values: 2 },
    ]),
  ];
  const near = { kind: 'near', latitude: 0, longitude: 0, radiusKm: 120 } as const;

  it('around a point lists its samples by distance, then values', async () => {
    const { list } = setUp('petdb', { locations: around });
    const { samples } = await list({ area: near });
    expect(samples.map(({ names: [name] }) => name)).toEqual(['S-4', 'S-3', 'S-6', 'S-2']);
    expect(samples[0]?.distanceKm).toBe(0);
    expect(samples[2]?.distanceKm).toBeCloseTo(55.598, 3);
    expect(samples[3]?.distanceKm).toBeCloseTo(111.195, 3);
    // Recorded without an ID, it is listed without one.
    expect(samples[2]).not.toHaveProperty('id');
  });

  it('keeps that order beside a name', async () => {
    const { list } = setUp('petdb', {
      locations: around,
      lookup: [2, 3, 4].map((number) => lookupEntry(`S-${number}`, `id-${number}`)),
    });
    const { samples } = await list({ area: near, sampleName: 'S-2' });
    expect(samples.map(({ names }) => names)).toEqual([['S-2']]);
    const all = await list({ area: near, sampleName: 'S-' });
    expect(all.samples.map(({ names: [name] }) => name)).toEqual(['S-4', 'S-3', 'S-2']);
  });

  it('of a polygon leaves out what only its box holds', async () => {
    const { list } = setUp('petdb', { locations: around });
    const points = [
      [-1, -1],
      [1, -1],
      [0, 0.9],
    ] as const;
    const { samples } = await list({ area: { kind: 'polygon', points } });
    expect(samples.map(({ names: [name] }) => name)).toEqual(['S-4', 'S-3']);
  });
});

describe('a box that reaches latitude 70', () => {
  // Made up, as the database answers such a box: samples of every longitude.
  const everyLongitude = [
    locationEntry('P', [
      { id: 'ross', name: 'S-1', position: [167.2, -77.5], values: 5 },
      { id: 'edge', name: 'S-2', position: [170, -79], values: 4 },
      { id: 'byrd', name: 'S-3', position: [-126, -77], values: 90 },
      { id: 'nowhere', name: 'S-4', position: null, values: 50 },
    ]),
  ];
  const namesIn = async (area: Extract<Area, { kind: 'bbox' }>) => {
    const { list } = setUp('petdb', { locations: everyLongitude });
    return (await list({ area })).samples.map(({ names: [name] }) => name);
  };

  it('lists the samples between its longitudes only', async () => {
    const area = { kind: 'bbox', west: 165, south: -79, east: 170, north: -77 } as const;
    expect(await namesIn(area)).toEqual(['S-1', 'S-2']);
  });

  it('and takes every longitude lists what the database returns', async () => {
    const area = { kind: 'bbox', west: -180, south: -90, east: 180, north: -60 } as const;
    expect(await namesIn(area)).toEqual(['S-3', 'S-4', 'S-1', 'S-2']);
  });
});

describe('a listing once read', () => {
  it('is kept for an hour', async () => {
    const { list, sent } = setUp('petdb', alv5());
    const first = await list({ terms: RIDGE });
    await vi.advanceTimersByTimeAsync(HOUR_MS - 60_000);
    expect(await list({ terms: RIDGE })).toBe(first);
    expect(sent()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await list({ terms: RIDGE });
    expect(sent()).toHaveLength(2);
  });

  it('serves the same query written in another order, and no other query', async () => {
    const { list, sent } = setUp('petdb', alv5());
    const places = [term('A', ['OCEAN', 'ATLANTIC']), term('I', ['OCEAN_ISLAND', 'ICELAND'])];
    const variables = [variable('MgO'), variable('TiO2')];
    const first = await list({ sampleName: 'ALV-5', terms: { features: places }, variables });
    const count = sent().length;
    expect(
      await list({
        variables: variables.toReversed(),
        terms: { features: places.toReversed() },
        sampleName: 'alv-5',
      }),
    ).toBe(first);
    expect(sent()).toHaveLength(count);
    await list({ sampleName: 'ALV-52', terms: { features: places }, variables });
    expect(sent().length).toBeGreaterThan(count);
  });

  it('makes room at 200,000 samples, the oldest first', async () => {
    const listings = createListingCache();
    const loaded: string[] = [];
    /** A listing of this many samples, none of them read by the cache. */
    const list = (key: string, count: number) =>
      listings.get(key, makeCall(), async (): Promise<SampleListing> => {
        loaded.push(key);
        const samples = new Array<SampleListing['samples'][number]>(count);
        return {
          coverage: { exact: true },
          publications: [],
          readAt: '',
          samples,
          source: 'listing',
        };
      });
    await list('first', 100_000);
    await list('second', 100_000);
    await list('first', 100_000);
    expect(loaded).toEqual(['first', 'second']);
    // One sample too many. The second was used longest ago.
    await list('third', 1);
    await list('first', 100_000);
    expect(loaded).toEqual(['first', 'second', 'third']);
    await list('second', 100_000);
    expect(loaded).toEqual(['first', 'second', 'third', 'second']);
  });
});

describe('unsafe authors and PetDB comma laboratories in sample listings (#2)', () => {
  it('counts only selected Astromat labs even without variables or methods', async () => {
    const { list } = setUp('astromat', {
      analyses: [
        namedAnalysis('15555', 'a', 2, {
          variables: [
            { variable: 'MgO', variableGroup: 'MAJ', value: '11.3', laboratory: 'UNKNOWN' },
            { variable: 'Re187_Os189', variableGroup: 'IR', value: '0.52', laboratory: 'DURHAM' },
          ],
        }),
      ],
    });
    const { samples } = await list({ terms: { laboratories: [term('Durham', ['DURHAM'])] } });
    expect(samples).toMatchObject([{ valueCount: 1 }]);
  });

  it('routes PetDB comma authors via citation= on /locations/samples and short-circuits empty intersections', async () => {
    const { list, sent } = setUp('petdb', {
      locations: [locationEntry('HAUL-1', [{ id: 's1', name: 'S1', values: 12 }])],
    });
    const nonEmpty = await list({
      authorCitations: [{ citationNumber: 54, year: 1977 }],
      terms: { authors: [term('White, W. M.', ['White, W. M.'])] },
    });
    expect(nonEmpty.source).toBe('listing');
    expect(nonEmpty.samples.map(({ id }) => id)).toEqual(['s1']);
    expect(sent()).toEqual([['/locations/samples', { citation: 'citationNum::[54]' }]]);

    // Empty intersection with years -> 0 samples and 0 upstream requests.
    const before = sent().length;
    const empty = await list({
      authorCitations: [{ citationNumber: 54, year: 1977 }],
      terms: { authors: [term('White, W. M.', ['White, W. M.'])] },
      years: { from: 2_020, to: 2_025 },
    });
    expect(empty.samples).toEqual([]);
    expect(sent()).toHaveLength(before);
  });

  it('routes PetDB comma laboratories to a scan, filters locally, and refuses un-narrowed calls', async () => {
    const COMMA_LAB = 'CEREGE, Université Aix-Marseille III';
    const analyses = [
      namedAnalysis('S1', 's1', 1, {
        batchId: hexId(1),
        variables: [
          {
            variableGroup: 'MAJ',
            variable: 'MgO',
            value: '7.5',
            unit: 'wt%',
            valueMeas: 7.5,
            laboratory: COMMA_LAB,
          },
        ],
      }),
      namedAnalysis('S2', 's2', 1, {
        batchId: hexId(2),
        variables: [
          {
            variableGroup: 'MAJ',
            variable: 'MgO',
            value: '8.1',
            unit: 'wt%',
            valueMeas: 8.1,
            laboratory: 'OTHER LAB',
          },
        ],
      }),
    ];
    const { list, refusal, sent } = setUp('petdb', { analyses });
    const listing = await list({
      terms: {
        ...RIDGE,
        laboratories: [term('CEREGE', [COMMA_LAB])],
      },
    });
    expect(listing.source).toBe('scan');
    expect(listing.samples.map(({ id }) => id)).toEqual(['s1']);
    expect(sent().some(([route]) => route === '/locations/samples')).toBe(false);
    expect(
      sent().find(([route]) => route === '/search/results')?.[1]?.laboratories,
    ).toBeUndefined();

    const err = await refusal({
      terms: { laboratories: [term('CEREGE', [COMMA_LAB])] },
    });
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field: 'laboratories', database: 'petdb' },
    });
  });
});

describe('PetDB partial listing with swapped separators (#33)', () => {
  it('lists all 8 ALV-1839 samples using 3 /samples/lookup requests and merges ALV1839-21 / ALV 1839-21', async () => {
    const { list, sent } = setUp('petdb', {
      lookup: recorded('petdb-samples-lookup-1839').data,
    });
    const listing = await list({ sampleName: 'ALV-1839' });
    expect(listing.coverage).toEqual({ exact: true });
    expect(listing.samples).toHaveLength(8);
    expect(listing.samples.flatMap(({ names }) => names).toSorted()).toEqual([
      'ALV 1839-21',
      'ALV1839-10',
      'ALV1839-14',
      'ALV1839-18',
      'ALV1839-2',
      'ALV1839-21',
      'ALV1839-24',
      'ALV1839-3',
      'ALV1839-8',
    ]);
    const merged21 = listing.samples.find(({ id }) => id === '98272a513b7e9c569b6f3640d5407d8c');
    expect(merged21?.names.toSorted()).toEqual(['ALV 1839-21', 'ALV1839-21']);
    expect(merged21?.valueCount).toBe(38);
    const lookups = sent().filter(([route]) => route === '/samples/lookup');
    expect(lookups).toEqual([
      ['/samples/lookup', { q: 'ALV-1839' }],
      ['/samples/lookup', { q: 'ALV\u20131839' }],
      ['/samples/lookup', { q: '1839' }],
    ]);
  });

  it('merges separator variants when surestPart hits the 5,000 lookup cap and reports limit coverage', async () => {
    const filler = Array.from({ length: 5_000 }, (_, index) =>
      lookupEntry(`OTHER-1839-${index}`, `fill-${index}`, 1),
    );
    const { list, sent } = setUp('petdb', {
      lookup: [...filler, lookupEntry('ALV 1839-21', 'alv-21', 10)],
    });
    const listing = await list({ sampleName: 'ALV-1839' });
    expect(listing.coverage).toEqual({ exact: false, limit: 5_000, reason: 'limit' });
    expect(ids(listing)).toEqual(['alv-21']);
    expect(sent().filter(([route]) => route === '/samples/lookup')).toEqual([
      ['/samples/lookup', { q: 'ALV-1839' }],
      ['/samples/lookup', { q: 'ALV\u20131839' }],
      ['/samples/lookup', { q: '1839' }],
      ['/samples/lookup', { q: 'ALV 1839' }],
    ]);
  });
});

describe('HTML character references in sample listings (#42)', () => {
  it('decodes sample names and parents from lookup, location listings, and scans while sending raw sampleNames=', async () => {
    const astromat = setUp('astromat', {
      lookup: [
        ...recorded('astromat-samples-lookup-24149').data,
        ...recorded('astromat-samples-lookup-65500').data,
      ],
    });
    const listed24149 = await astromat.list({ sampleName: '24149' });
    expect(listed24149.samples[0]?.names).toEqual(['24149', '24149#<20UM']);

    const listed65500 = await astromat.list({ sampleName: '65500' });
    expect(listed65500.samples[0]?.names).toEqual(['65500', '65500,4#>150UM']);

    const rawName = 'X-100&LT;20UM';
    const petdb = setUp('petdb', {
      lookup: [lookupEntry(rawName, 'id-a', 15, 'PARENT&AMP;1')],
      locations: [
        locationEntry('PARENT&AMP;1', [{ id: 'id-a', name: rawName, values: 10 }]),
        locationEntry('PARENT&AMP;2', [{ id: 'id-b', name: rawName, values: 5 }]),
      ],
    });
    const petdbListed = await petdb.list({ sampleName: 'X-100<20UM' });
    expect(petdbListed.samples).toMatchObject([
      { id: 'id-a', names: ['X-100<20UM'], parent: 'PARENT&1', valueCount: 10 },
      { id: 'id-b', names: ['X-100<20UM'], parent: 'PARENT&2', valueCount: 5 },
    ]);
    expect(petdb.sent().find(([route]) => route === '/locations/samples')).toEqual([
      '/locations/samples',
      { sampleNames: rawName },
    ]);
  });
});
