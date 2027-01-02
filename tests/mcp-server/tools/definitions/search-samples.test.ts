/**
 * @fileoverview `rockchem_search_samples` on each path of the design: part of a name, filters on
 * PetDB's location listing, filters on a scan, and a name beside filters. Names, listings, and analyses
 * are recorded ones unless a test says that it made them up. The totals, orders, and distances expected
 * here were worked out from the recordings by hand. Every answer is also checked for the same data on
 * both surfaces.
 * @module tests/mcp-server/tools/definitions/search-samples
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchSamples } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import {
  hexId,
  installFakeDatabase,
  type RawRecord,
  rawRecords,
  rawValue,
} from '../../../helpers/fake-database.js';
import {
  type FakeNetwork,
  hangs,
  installFakeNetwork,
  json,
  status,
} from '../../../helpers/fake-network.js';
import {
  installNamedSamples,
  locationEntry,
  lookupEntries,
  lookupEntry,
  type NamedSamples,
  namedAnalysis,
} from '../../../helpers/named-samples.js';
import { recorded, recordedText } from '../../../helpers/recorded.js';
import {
  type Arguments,
  asCells,
  expectFailure,
  holds,
  leavesAfter,
  refuse,
  sentTo,
  succeed,
  tablesOf,
} from '../../../helpers/tool-calls.js';

type Listing = z.output<typeof searchSamples.output>;

const { InvalidParams, NotFound, RateLimited, RequestCancelled, ServiceUnavailable, Timeout } =
  JsonRpcErrorCode;
const { ValidationError } = JsonRpcErrorCode;

/** What the design words for this tool. */
const NO_COORDINATES = 'Samples without coordinates are not listed.';
const NOTHING =
  'No samples match. Try part of the name, remove one filter, or check names with rockchem_list_terms.';
const SHARED_NAMES =
  'In petdb several samples can have the same name. Too many names match to look for all of them, so any name other than the one given is listed with one sample and the values of all that share it. Use a longer part of the name to see each sample.';
const atLimit = (entries: number) =>
  `The source returned its maximum of ${entries} entries for these filters, so samples are missing. Narrow the area, sample type, or name to see them all.`;

const STARTED_AT = Date.parse('2026-12-23T12:00:00Z');

let network: FakeNetwork;

function useSamples(holdings: NamedSamples): void {
  ({ network } = installNamedSamples(holdings));
}

const search = (input: Arguments) => succeed<Listing>(searchSamples, input);
const fail = (input: Arguments, signal?: AbortSignal) => refuse(searchSamples, input, signal);

/** Requests about samples, without the vocabularies that names are looked up in. */
const sent = () => sentTo(network).filter(([route]) => !route.startsWith('/vocabularies'));

/** The same without the lookups: a name with a dash in it can take one for each kind of dash. */
const sentAfterLookups = () => sent().filter(([route]) => route !== '/samples/lookup');

const entriesOf = (name: string) => recorded(name).data;

/** The recorded listing of a box over Axial Seamount: 205 samples of 200 parents. */
const AXIAL = { locations: entriesOf('petdb-locations-samples-axial') };
const AXIAL_BOX = { west: -130.2, south: 45.8, east: -129.9, north: 46 };

/** The recorded lookup and listing of names that hold `13-2`. */
const THIRTEEN = {
  lookup: entriesOf('petdb-samples-lookup-13-2'),
  locations: entriesOf('petdb-locations-samples-13-2'),
};

const ALV_5 = {
  lookup: entriesOf('petdb-samples-lookup-alv-5'),
  locations: entriesOf('petdb-locations-samples-alv-5'),
};

/** Seven whole-rock analyses of the CI chondrites Orgueil, Ivuna, and Y-86029. */
const CI = entriesOf('astromat-search-rock-ci');

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT });
  initDatabaseSources();
  useSamples({});
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('part of a name', () => {
  it('on PetDB is looked up, and the names found are listed with every sample that has them', async () => {
    useSamples(THIRTEEN);
    const { data, notices } = await search({ name: '13-2' });
    // 195 samples in the lookup and 183 in the listing are 206 together.
    expect(data).toMatchObject({ total: 206, total_is_exact: true, next_offset: 25 });
    // Nine samples have the very name, from Tonga to Uganda. They come first, by their values.
    const nine = data.samples.slice(0, 9);
    expect(nine.map(({ n_values }) => n_values)).toEqual([50, 48, 38, 30, 24, 22, 10, 5, 1]);
    for (const { names } of nine) expect(names).toContain('13-2');
    expect(nine.map(({ parent }) => parent)).toEqual([
      'DAR0033-013',
      'KOPCANA-JK',
      'AII0107-7-013',
      'CYA1982-013-002',
      'WASRNDB-013',
      'MOA8712-013',
      'KAK820316-013',
      'PETDB-3267-SUKULU',
      'OLDUVAI-13-2',
    ]);
    const others = data.samples.slice(9);
    for (const { names } of others) {
      expect(names).not.toContain('13-2');
      expect(names.some((name) => name.includes('13-2'))).toBe(true);
    }
    const values = others.map(({ n_values }) => n_values);
    expect(values).toEqual(values.toSorted((a, b) => b - a));
    expect(notices).toEqual([]);
    expect(sent()[0]).toEqual(['/samples/lookup', { q: '13-2' }]);
    expect(sentAfterLookups()).toEqual([
      ['/locations/samples', { sampleNames: expect.stringContaining('||13-2||') }],
    ]);
  });

  it('on PetDB comes with coordinates, a parent, and no type or distance', async () => {
    useSamples(ALV_5);
    const { data, text } = await search({ name: 'ALV-526' });
    expect(data).toEqual({
      samples: [
        {
          id: '3ed01b2f00d103d14fc020557a7c6ee2',
          database: 'petdb',
          names: ['ALV-526-6'],
          parent: 'ALV0526-006',
          latitude: 36.818,
          longitude: -33.244,
          n_values: 2,
        },
      ],
      total: 1,
      total_is_exact: true,
      resolved: {
        database: 'petdb',
        material: 'any',
        filters: [{ filter: 'name', input: 'ALV-526', terms: [] }],
        variables: [],
      },
      similar_not_included: [],
      citation: [
        {
          database: 'petdb',
          url: 'https://earthchem.org/petdb',
          accessed: '2026-12-23',
          query: 'material: any; name: ALV-526',
          publications: [],
        },
      ],
    });
    const [table = []] = tablesOf(text);
    expect(table).toEqual([
      {
        ...asCells({ ...data.samples[0] }, [
          'parent',
          'latitude',
          'longitude',
          'n_values',
          'database',
        ]),
        id: '`3ed01b2f00d103d14fc020557a7c6ee2`',
        names: 'ALV-526-6',
      },
    ]);
  });

  it('checks the Astromat catalog for aliases when only longer numbers match', async () => {
    useSamples({ lookup: entriesOf('astromat-samples-lookup-several') });
    const { data, notices } = await search({ database: 'astromat', name: '1555' });
    expect(data.samples).toEqual([
      {
        id: 'QNKEkXQBpybrwNsBFdy-',
        database: 'astromat',
        names: ['15555', '15555,209_01'],
        n_values: 5_176,
      },
      {
        id: '2tOMkXQBpybrwNsBZgAH',
        database: 'astromat',
        names: ['15556', '15556-WR'],
        n_values: 1_514,
      },
      expect.objectContaining({ n_values: 397 }),
      expect.objectContaining({ n_values: 33 }),
      expect.objectContaining({ n_values: 1 }),
    ]);
    expect(data.total_is_exact).toBe(true);
    expect(notices).toEqual([]);
    expect(sent()).toEqual([
      ['/samples/lookup', { q: '1555' }],
      ['/samples/lookup', { q: '' }],
    ]);
  });

  it.each([
    ['another case', 'alv-526-6'],
    ['spaces around it', '  ALV-526-6 '],
    ['en dashes', 'ALV–526–6'],
    ['no-break hyphens', 'ALV\u2011526\u20116'],
    ['spaces for hyphens', 'ALV 526 6'],
  ])('is found when it is written with %s', async (_how, name) => {
    useSamples(ALV_5);
    const { data } = await search({ name });
    expect(data.samples.map(({ names }) => names)).toEqual([['ALV-526-6']]);
  });

  it('that nothing holds gives an empty answer that says what to try', async () => {
    useSamples(ALV_5);
    const { data, notices, seen } = await search({ name: 'zzqx' });
    expect(data).toMatchObject({ samples: [], total: 0, total_is_exact: true });
    expect(data).not.toHaveProperty('next_offset');
    expect(notices).toEqual([NOTHING]);
    expect(seen).toContain(NOTHING);
  });
});

describe('filters on PetDB', () => {
  it('are one listing of everything there', async () => {
    useSamples(AXIAL);
    const { data, notices } = await search({ features: ['Loihi'], bbox: AXIAL_BOX });
    expect(data).toMatchObject({ total: 205, total_is_exact: true, next_offset: 25 });
    expect(data.samples).toHaveLength(25);
    expect(data.samples[0]).toEqual({
      id: '3954b5739e3e14683cd0280edb82109c',
      database: 'petdb',
      names: ['Y137-C1'],
      parent: 'ALV2087-001',
      latitude: 45.95,
      longitude: -130.0167,
      n_values: 104,
    });
    const values = data.samples.map(({ n_values }) => n_values);
    expect(values).toEqual(values.toSorted((a, b) => b - a));
    // Equal values go by ID: both have 81.
    expect(data.samples.slice(1, 3).map(({ id }) => id)).toEqual([
      '6b814d3b944dcaaeb9538f0cea60b838',
      '79b76a2914b0e5d228c7ad1ab7e700c2',
    ]);
    expect(notices).toEqual([NO_COORDINATES]);
    expect(sent()).toEqual([
      [
        '/locations/samples',
        {
          boundingBox: expect.stringMatching(/^topLeft::\[-130\.2\d*,46\.0\d*\]/),
          geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]',
        },
      ],
    ]);
    // No analysis was read, so the papers behind the samples aren't known.
    expect(data.citation[0]?.publications).toEqual([]);
    expect(data.citation[0]).not.toHaveProperty('publication_count');
  });

  it('near a point give distances, nearest first', async () => {
    useSamples(AXIAL);
    const { data, text } = await search({
      near: { latitude: 45.95, longitude: -130, radius_km: 5 },
      limit: 200,
    });
    // Haversine on a sphere of 6,371.0088 km. 149 of the 205 are within 5 km.
    expect(data.total).toBe(149);
    expect(
      data.samples.slice(0, 3).map(({ distance_km, names }) => [names[0], distance_km]),
    ).toEqual([
      ['AUV3-R1', 0.839],
      ['J2-291-27', 1.152],
      ['R476-07', 1.231],
    ]);
    expect(data.samples.at(-1)).toMatchObject({ names: ['XL 1731-4'], distance_km: 4.956 });
    const distances = data.samples.map(({ distance_km }) => distance_km ?? Number.NaN);
    expect(distances).toEqual(distances.toSorted((a, b) => a - b));
    expect(tablesOf(text)[0]?.[0]).toMatchObject({ distance_km: '0.839' });
  });

  it('in a polygon keep to its shape, without distances', async () => {
    useSamples(AXIAL);
    // The half of the box west of 130.0° W.
    const { data } = await search({
      polygon: [
        [-130.2, 45.8],
        [-130, 45.8],
        [-130, 46],
        [-130.2, 46],
      ],
      limit: 300,
    });
    expect(data.total).toBeGreaterThan(0);
    expect(data.total).toBeLessThan(205);
    for (const { distance_km, longitude = 0 } of data.samples) {
      expect(longitude).toBeLessThanOrEqual(-130);
      expect(distance_km).toBeUndefined();
    }
  });

  it('that match nothing say so, and that some samples could not be listed', async () => {
    const { data, notices } = await search({ features: ['Loihi'] });
    expect(data).toMatchObject({ samples: [], total: 0 });
    expect(notices).toEqual([NOTHING, NO_COORDINATES]);
  });

  it('list a sample without an ID, a name, or a position by what it has', async () => {
    useSamples({
      locations: [
        // Made up. The listing was never seen to hold one without a position.
        locationEntry('PARENT', [{ name: null, position: null, values: 3 }]),
      ],
    });
    const { data, seen } = await search({ features: ['Loihi'] });
    expect(data.samples).toEqual([{ database: 'petdb', names: [], parent: 'PARENT', n_values: 3 }]);
    expect(seen).toContain('PARENT');
  });

  it('need no material, and take one', async () => {
    useSamples(AXIAL);
    const any = await search({ features: ['Loihi'] });
    expect(any.data.resolved.material).toBe('any');
    expect(sent().at(-1)?.[1]).not.toHaveProperty('analysisTypes');
    const glass = await search({ features: ['Loihi'], material: 'glass' });
    expect(glass.data.resolved.material).toBe('glass');
    expect(sent().at(-1)?.[1]).toMatchObject({ analysisTypes: 'rock::[GLASS]' });
  });
});

describe('coordinates that no place has', () => {
  const SWAPPED = [
    locationEntry('JASMINE', [
      { id: hexId(1), name: 'J-1', position: [84.9, 99.85], values: 9 },
      { id: hexId(2), name: 'J-2', position: [84.9, 99.85], values: 8 },
      { id: hexId(3), name: 'J-3', position: [84.9, 85.2], values: 7 },
    ]),
  ];
  const TWO =
    '2 samples have a latitude beyond 90 degrees, which no place has. Their latitudes and longitudes may be swapped on record.';

  it('are shown as recorded, and counted', async () => {
    useSamples({ locations: SWAPPED });
    const { data, notices } = await search({ features: ['Iceland'] });
    expect(data.samples.map(({ latitude, longitude }) => [latitude, longitude])).toEqual([
      [99.85, 84.9],
      [99.85, 84.9],
      [85.2, 84.9],
    ]);
    expect(notices).toEqual([TWO, NO_COORDINATES]);
  });

  it('are counted on the page that shows them', async () => {
    useSamples({ locations: SWAPPED });
    const { notices } = await search({ features: ['Iceland'], offset: 2 });
    expect(notices).toEqual([NO_COORDINATES]);
  });
});

describe('filters that a listing cannot check', () => {
  /** Made up: an analysis with forsterite, or without. */
  const withForsterite = (name: string, isIn: boolean, more: RawRecord = {}) =>
    namedAnalysis(name, name, 1, {
      variables: [{ variableGroup: 'EM', variable: isIn ? 'FO[EM]' : 'EN[EM]', value: '90' }],
      ...more,
    });

  it('read analyses instead, which have the samples without coordinates too', async () => {
    const sampleGeometry = { coordinates: [-20, 64], type: 'point' };
    useSamples({
      analyses: [
        withForsterite('IN-1', true, { sampleGeometry }),
        withForsterite('IN-2', true),
        withForsterite('OTHER', false),
      ],
    });
    const { data, notices } = await search({ features: ['Iceland'], variables: ['FO[EM]'] });
    expect(data.samples).toEqual([
      expect.objectContaining({ names: ['IN-1'], n_values: 1, latitude: 64, longitude: -20 }),
      expect.objectContaining({ names: ['IN-2'], n_values: 1 }),
    ]);
    expect(data.total_is_exact).toBe(true);
    expect(notices).not.toContain(NO_COORDINATES);
    expect(data.citation[0]?.publication_count).toBe(1);
    expect(sent().map(([route]) => route)).toEqual(['/search/results']);
  });

  it('do not include a range of years', async () => {
    useSamples(AXIAL);
    const { notices } = await search({ features: ['Iceland'], year_from: 1_970, year_to: 1_985 });
    expect(notices).toContain(NO_COORDINATES);
    expect(sent()).toEqual([
      [
        '/locations/samples',
        {
          geoFeatures: 'COUNTRY::[ICELAND]||OCEAN_ISLAND::[ICELAND]',
          publicationYears: '1970||1985',
        },
      ],
    ]);
  });

  it('read analyses instead: a variable in square brackets', async () => {
    useSamples({ analyses: entriesOf('petdb-search-mineral-olivine') });
    await search({ features: ['Iceland'], variables: ['FO[EM]'] });
    expect(sent()).toEqual([
      [
        '/search/results',
        { geoFeatures: 'COUNTRY::[ICELAND]||OCEAN_ISLAND::[ICELAND]', variables: 'EM' },
      ],
    ]);
  });

  it('do not include a DOI of several papers', async () => {
    // Both papers on Leg 37 are on record with the DOI of the first.
    ({ network } = installFakeDatabase({
      other: ({ parameters, url }) => {
        if (url.pathname.endsWith('/citations')) {
          return json(recordedText(`petdb-citations-papers-${parameters.analysisTypes}`));
        }
        return url.pathname.endsWith('/locations/samples')
          ? json({ status: 'success', data: AXIAL.locations })
          : undefined;
      },
    }));
    const { data } = await search({ publication: 'https://doi.org/10.2973/DSDP.proc.37.140.1977' });
    expect(data.resolved.filters).toEqual([
      {
        filter: 'publication',
        input: 'https://doi.org/10.2973/DSDP.proc.37.140.1977',
        terms: ['362', '501'],
      },
    ]);
    expect(sent().filter(([route]) => route !== '/citations')).toEqual([
      ['/locations/samples', { citation: 'citationNum::[362]||citationNum::[501]' }],
    ]);
  });

  it('fail as too_broad where more match than a scan reads', async () => {
    // Made up: a full first page, and a count of one more than a scan reads.
    useSamples({
      analyses: rawRecords(2_001),
      count: () => 20_001,
    });
    const failure = await fail({ features: ['Iceland'], variables: ['FO[EM]'] });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Narrow with name, a more specific sample_types, or material. rockchem_list_terms with field sample_types lists narrower types: pass your other filters, and the type you gave as query.',
      reason: 'too_broad',
    });
    expect(failure.data).toMatchObject({ matching_approx: 20_001, limit: 20_000 });
    expect(failure.message).toContain('20001');
    // This tool has no such input to raise.
    expect(failure.text).not.toContain('max_analyses');
    expect(sent()).toHaveLength(1);
  });
});

describe('filters on Astromat', () => {
  it('read analyses, and give each sample its type and its papers', async () => {
    useSamples({ analyses: CI });
    const { data, notices } = await search({
      database: 'astromat',
      sample_types: ['CI chondrite'],
    });
    const type = 'METEORITE > Chondrite (Carbonaceous) > CI > CI1';
    expect(data.samples).toEqual([
      {
        id: 'YgliCHUBT57IHjVoUb7I',
        database: 'astromat',
        names: ['ORGUEIL', 'ORG-3'],
        parent: 'Orgueil',
        type,
        n_values: 245,
      },
      {
        id: 'yAquCHUBT57IHjVo0RID',
        database: 'astromat',
        names: ['Y 86029'],
        parent: 'Y-86029',
        type,
        n_values: 47,
      },
      {
        id: 'cglhCHUBT57IHjVoVrpv',
        database: 'astromat',
        names: ['IVUNA'],
        parent: 'Ivuna',
        type,
        n_values: 44,
      },
    ]);
    expect(notices).toEqual([]);
    const [citation] = data.citation;
    expect(citation?.publication_count).toBe(
      new Set(CI.map(({ citationNum }) => citationNum)).size,
    );
    expect(sent()).toEqual([
      ['/search/results', { taxons: 'METEORITE::[Chondrite (Carbonaceous)::[CI::[]]]' }],
    ]);
  });

  it('count only the values of the variables asked for', async () => {
    useSamples({ analyses: CI });
    const { data } = await search({
      database: 'astromat',
      sample_types: ['CI chondrite'],
      variables: ['La'],
    });
    const lanthanum = (parent: string) =>
      CI.filter(({ rootParent }) => rootParent === parent).flatMap(({ variables }) =>
        (variables as RawRecord[]).filter(({ variable }) => variable === 'La'),
      ).length;
    for (const { n_values, parent = '' } of data.samples) {
      expect([parent, n_values]).toEqual([parent, lanthanum(parent)]);
    }
    expect(sent().at(-1)?.[1]).toMatchObject({ variables: 'REE::[La]' });
  });

  it('say what material rock leaves out', async () => {
    useSamples({ analyses: CI });
    const { notices } = await search({
      database: 'astromat',
      sample_types: ['CI chondrite'],
      material: 'rock',
    });
    expect(notices).toEqual([
      'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.',
    ]);
  });
});

describe('a name beside filters', () => {
  it('on PetDB is looked up, and its names go into the listing', async () => {
    useSamples(ALV_5);
    const { data, notices } = await search({ name: 'ALV-5', features: ['East Pacific Rise'] });
    expect(data.total).toBe(4);
    expect(notices).toEqual([NO_COORDINATES]);
    expect(sent()[0]).toEqual(['/samples/lookup', { q: 'ALV-5' }]);
    expect(sentAfterLookups()).toEqual([
      [
        '/locations/samples',
        {
          geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]',
          sampleNames: 'ALV-519-4-1||ALV-521-1||ALV-524-2-1C||ALV-526-6',
        },
      ],
    ]);
  });

  it('that nothing holds asks for no listing', async () => {
    const { data, notices } = await search({ name: 'zzqx', features: ['Loihi'] });
    expect(data.total).toBe(0);
    expect(notices).toEqual([NOTHING]);
    expect(sent()).toEqual([['/samples/lookup', { q: 'zzqx' }]]);
  });

  it('whose names hold commas is compared here, on the filtered listing', async () => {
    const [first = {}] = entriesOf('petdb-samples-lookup-comma');
    useSamples({
      lookup: entriesOf('petdb-samples-lookup-comma'),
      locations: [
        locationEntry('ODP0206-1256D', [
          { id: String(first.sampleId), name: String(first.name), values: 89 },
          { id: hexId(1), name: 'SOMETHING ELSE', values: 200 },
        ]),
      ],
    });
    const { data } = await search({ name: '1256D-23R', features: ['East Pacific Rise'] });
    expect(data.samples.map(({ names }) => names)).toEqual([['206-1256D-23R-1, 83–85']]);
    // A comma would end the name in a request.
    expect(sent().at(-1)).toEqual([
      '/locations/samples',
      { geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]' },
    ]);
  });

  /** Made up: an analysis with forsterite, or without. */
  const grain = (name: string, id: string, isIn = true) =>
    namedAnalysis(name, id, 1, {
      variables: [{ variableGroup: 'EM', variable: isIn ? 'FO[EM]' : 'EN[EM]', value: '90' }],
    });
  const FORSTERITE = { variables: ['FO[EM]'] };

  it('of few samples, with filters only a scan can check, scans those samples', async () => {
    const ids = ALV_5.lookup.map(({ sampleId }) => String(sampleId));
    useSamples({
      ...ALV_5,
      analyses: ids.map((id, index) => grain(`ALV-5 no. ${index}`, id, index < 3)),
    });
    const { data } = await search({ name: 'ALV-5', ...FORSTERITE });
    expect(data.total).toBe(3);
    expect(sent().filter(([route]) => route === '/search/results')).toEqual([
      [
        '/search/results',
        {
          sample: ids
            .map((id) => `id::[${id}]`)
            .toSorted()
            .join('||'),
          variables: 'EM',
        },
      ],
    ]);
  });

  it('of many samples, with nothing that narrows, is ambiguous_term', async () => {
    useSamples(THIRTEEN);
    const failure = await fail({ name: '13-2', ...FORSTERITE });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Use a longer part of the name, or add a filter that narrows the search, such as features, sample_types, or an area.',
      reason: 'ambiguous_term',
    });
    const { candidates, field } = failure.data as unknown as {
      candidates: { id: string; parent: string }[];
      field: string;
    };
    expect(field).toBe('name');
    expect(candidates).toHaveLength(10);
    expect(failure.message).toContain('206');
    for (const { id, parent } of candidates) {
      expect(failure.text).toContain(id);
      expect(failure.text).toContain(parent);
    }
    expect(sent().map(([route]) => route)).not.toContain('/search/results');
  });

  it('of many samples, with a filter that narrows, reads what the filter selects', async () => {
    useSamples({
      ...THIRTEEN,
      analyses: [grain('13-2', hexId(1)), grain('OTHER', hexId(2))],
    });
    const { data } = await search({ name: '13-2', features: ['Loihi'], ...FORSTERITE });
    expect(data.samples.map(({ names }) => names)).toEqual([['13-2']]);
    expect(sent().at(-1)).toEqual([
      '/search/results',
      { geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]', variables: 'EM' },
    ]);
  });

  it('on Astromat finds a split that the lookup does not know', async () => {
    useSamples({ analyses: CI });
    const { data } = await search({
      database: 'astromat',
      name: 'ORG-3',
      sample_types: ['CI chondrite'],
    });
    expect(data.samples).toMatchObject([{ parent: 'Orgueil', id: 'YgliCHUBT57IHjVoUb7I' }]);
  });
});

describe('total_is_exact', () => {
  const samples = (count: number, from = 0) =>
    Array.from({ length: count }, (_, index) => ({
      id: hexId(from + index + 1),
      name: `S${from + index}`,
    }));

  // Made up: listings as long as one request can be.
  it.each([
    ['parents', Array.from({ length: 9_999 }, (_, i) => locationEntry(`P${i}`, samples(1, i)))],
    ['samples', [0, 1, 2].map((i) => locationEntry(`P${i}`, samples(3_333, i * 3_333)))],
  ])('is false for a listing at its limit in %s', async (_what, locations) => {
    useSamples({ locations });
    const { data, notices } = await search({ features: ['Loihi'], limit: 1 });
    expect(data).toMatchObject({ total: 9_999, total_is_exact: false });
    expect(notices).toEqual([atLimit(9_999), NO_COORDINATES]);
  });

  it('is true one short of it', async () => {
    useSamples({ locations: [locationEntry('P', samples(9_998))] });
    const { data, notices } = await search({ features: ['Loihi'], limit: 1 });
    expect(data).toMatchObject({ total: 9_998, total_is_exact: true });
    expect(notices).toEqual([NO_COORDINATES]);
  });

  it('is false for a lookup at its limit', async () => {
    useSamples({
      lookup: Array.from({ length: 5_000 }, (_, index) => ({
        name: `ALH ${index}`,
        docCount: 1,
        sampleId: `id-${index}`,
        sampleName: `ALH ${index}`,
      })),
    });
    const { data, notices } = await search({ database: 'astromat', name: 'ALH', limit: 1 });
    expect(data).toMatchObject({ total: 5_000, total_is_exact: false });
    expect(notices).toEqual([atLimit(5_000)]);
  });

  it('is false on PetDB when more than 200 names match, and only then', async () => {
    useSamples({ lookup: lookupEntries(201, 'KN-') });
    const many = await search({ name: 'KN-', limit: 1 });
    expect(many.data).toMatchObject({ total: 201, total_is_exact: false });
    expect(many.notices).toEqual([SHARED_NAMES]);

    disposeDatabaseSources();
    initDatabaseSources();
    useSamples({ lookup: lookupEntries(200, 'KN-') });
    const few = await search({ name: 'KN-', limit: 1 });
    expect(few.data).toMatchObject({ total: 200, total_is_exact: true });
    expect(few.notices).toEqual([]);
  });

  it('above 200 names still finds every sample with the very name', async () => {
    useSamples({
      lookup: [...lookupEntries(201, 'KN-'), lookupEntry('KN-', hexId(900), 40)],
      locations: [
        locationEntry('A', [{ id: hexId(900), name: 'KN-', values: 30 }]),
        locationEntry('B', [{ id: hexId(901), name: 'KN-', values: 10 }]),
      ],
    });
    const { data } = await search({ name: 'KN-', limit: 2 });
    expect(data.samples.map(({ id, n_values }) => [id, n_values])).toEqual([
      [hexId(900), 30],
      [hexId(901), 10],
    ]);
    expect(sent().at(-1)).toEqual(['/locations/samples', { sampleNames: 'KN-' }]);
  });
});

describe('pages', () => {
  it('hold every sample once, from one listing', async () => {
    useSamples(AXIAL);
    const ids: (string | undefined)[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data }: { data: Listing } = await search({
        near: { latitude: 45.95, longitude: -130, radius_km: 40 },
        limit: 60,
        offset,
      });
      ids.push(...data.samples.map(({ id }) => id));
      offset = data.next_offset;
    }
    expect(ids).toHaveLength(205);
    expect(new Set(ids).size).toBe(205);
    expect(sent()).toHaveLength(1);
  });

  it.each([205, 9_000])('are empty from offset %i of 205, and say so', async (offset) => {
    useSamples(AXIAL);
    const { data, notices } = await search({ features: ['Loihi'], offset });
    expect(data).toMatchObject({ samples: [], total: 205 });
    expect(data).not.toHaveProperty('next_offset');
    expect(notices).toEqual([
      `offset ${offset} is past the last of 205 rows. Use a smaller offset.`,
      NO_COORDINATES,
    ]);
  });

  it('hold at most 6,000 samples, and a larger limit says so', async () => {
    useSamples({
      locations: [
        locationEntry(
          'P',
          Array.from({ length: 6_100 }, (_, index) => ({ id: hexId(index + 1), name: `${index}` })),
        ),
      ],
    });
    const { data, notices } = await search({ features: ['Loihi'], limit: 7_000 });
    expect(data.samples).toHaveLength(6_000);
    expect(data.next_offset).toBe(6_000);
    for (const said of ['limit', '7000', '6000']) expect(notices[0]).toContain(said);
    const atCap = await search({ features: ['Loihi'], limit: 6_000 });
    expect(atCap.data.samples).toHaveLength(6_000);
    expect(atCap.notices).toEqual([NO_COORDINATES]);
  });

  it.each([
    ['limit', 0],
    ['limit', -5],
    ['offset', -1],
  ])('refuse the %s %i', async (name, value) => {
    const failure = await fail({ name: 'ALV', [name]: value });
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain(name);
    expect(sentTo(network)).toEqual([]);
  });
});

describe('inputs as clients send them', () => {
  it('blanks are unset', async () => {
    useSamples(ALV_5);
    const { data } = await search({
      name: 'ALV-526',
      database: '',
      sample_types: [''],
      features: [],
      near: '',
      publication: ' ',
      variables: '',
      limit: '',
    });
    expect(data.total).toBe(1);
    expect(sent()[0]).toEqual(['/samples/lookup', { q: 'ALV-526' }]);
  });

  it('a number is a name, and one place needs no brackets', async () => {
    useSamples({ lookup: entriesOf('astromat-samples-lookup-several') });
    const { data } = await search({ database: 'astromat', name: 15_555, limit: '1' });
    expect(data.samples.map(({ names }) => names[0])).toEqual(['15555']);

    useSamples(AXIAL);
    const placed = await search({ places: 'Loihi' });
    expect(placed.data.resolved.filters[0]).toMatchObject({ filter: 'features', input: 'Loihi' });
  });

  it.each([
    ['rock_types', ['harzburgite'], 'sample_types'],
    ['taxons', ['harzburgite'], 'sample_types'],
    ['locations', ['Loihi'], 'features'],
    ['doi', '5072', 'publication'],
  ])('%s is the filter %s', async (alias, value, filter) => {
    useSamples(AXIAL);
    const { data } = await search({ [alias]: value });
    expect(data.resolved.filters.map((echo) => echo.filter)).toEqual([filter]);
  });

  it('samples is no filter here, and the refusal points to name', async () => {
    const failure = await fail({ samples: ['Allende'], database: 'astromat' });
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toMatch(/\bname\b/);
    expect(sentTo(network)).toEqual([]);
  });
});

describe('failures', () => {
  it.each([
    ['nothing', {}],
    ['blanks', { name: '  ', features: [''] }],
    ['a material', { material: 'glass' }],
    ['years', { year_from: 2_000, year_to: 2_000 }],
    ['variables', { variables: ['MgO'] }],
    ['a database', { database: 'astromat' }],
  ])('no_filter for %s alone', async (_what, input) => {
    const failure = await fail(input);
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Add name, or at least one of sample_types, features, tectonic_settings, minerals, components, an area, expeditions, authors, laboratories, methods, or publication. rockchem_list_terms lists the names each filter accepts.',
      reason: 'no_filter',
    });
    expect(sentTo(network)).toEqual([]);
  });

  it('unknown_term with the nearest names', async () => {
    const failure = await fail({ sample_types: ['hartzburgite'] });
    expectFailure(failure, {
      code: NotFound,
      hint: 'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
      reason: 'unknown_term',
    });
    expect(failure.text).toContain('HARZBURGITE');
    expect(sent()).toEqual([]);
  });

  it('ambiguous_term of a filter with its candidates', async () => {
    const failure = await fail({ features: ['Antarctic'] });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms. For name, use a longer part of it, or add a filter such as sample_types or an area.',
      reason: 'ambiguous_term',
    });
    const { candidates } = failure.data as unknown as { candidates: { path: string }[] };
    expect(candidates.length).toBeGreaterThan(1);
    for (const { path } of candidates) expect(failure.text).toContain(path);
  });

  it.each([
    [
      'unsupported_filter',
      { database: 'astromat', near: { latitude: 0, longitude: 0, radius_km: 5 } },
      'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.',
    ],
    [
      'unsupported_filter',
      { components: ['chondrule'] },
      'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.',
    ],
    [
      'conflicting_filters',
      { bbox: AXIAL_BOX, near: { latitude: 0, longitude: 0, radius_km: 5 } },
      'Keep one of the inputs this error names and call this tool again.',
    ],
    [
      'conflicting_filters',
      { name: 'ALV', year_from: 2_010, year_to: 2_000 },
      'Keep one of the inputs this error names and call this tool again.',
    ],
    [
      'invalid_area',
      { bbox: { ...AXIAL_BOX, south: 60 } },
      'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.',
    ],
  ])('%s from the input alone, %j', async (reason, input, hint) => {
    expectFailure(await fail(input), { code: ValidationError, hint, reason });
    expect(sentTo(network)).toEqual([]);
  });

  it('too_many_variables', async () => {
    const elements = 'Ni Cr V Sc Co Cu Zn Ga Rb Sr Y Zr Nb Ba Hf Ta Th U'.split(' ');
    const failure = await fail({ name: 'ALV', variables: ['REE', 'major oxides', ...elements] });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Request fewer variables, or split them across several calls to this tool.',
      reason: 'too_many_variables',
    });
    expect(sent()).toEqual([]);
  });

  it('upstream_busy with the wait', async () => {
    network = installFakeNetwork();
    network.otherwise(() => status(429, { 'retry-after': '12' }));
    const failure = await fail({ name: 'ALV' });
    expectFailure(failure, {
      code: RateLimited,
      hint: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
      reason: 'upstream_busy',
    });
    expect(failure.data).toMatchObject({ retryAfter: 12, retryable: true });
  });

  it.each([
    ['a server error', () => status(500), ServiceUnavailable],
    ['no answer', () => hangs, Timeout],
    // An answer of another form is no empty listing.
    ['an error page', () => json('<html>'), ServiceUnavailable],
  ])('%s fails the call and starts nothing more', async (_what, answer, code) => {
    network = installFakeNetwork();
    network.otherwise(() => answer());
    const failure = await fail({ name: 'ALV' });
    expect(failure.code).toBe(code);
    const { length } = sentTo(network);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sentTo(network)).toHaveLength(length);
    expect(length).toBeLessThanOrEqual(2);
  });

  it('a call cancelled while the listing is read ends then, with nothing left running', async () => {
    const signals: AbortSignal[] = [];
    ({ network } = installFakeDatabase({
      other: ({ url }) => {
        if (url.pathname.endsWith('/lookup')) return json({ data: ALV_5.lookup });
        return url.pathname.includes('/locations') ? holds(signals) : undefined;
      },
    }));
    // Requests start a second apart, so by then the listing is the one that is waited for.
    const failure = await fail({ name: 'ALV-5' }, leavesAfter(5_000));
    expect(failure.code).toBe(RequestCancelled);
    expect(failure.text).toContain('The caller has gone.');
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(Date.now() - STARTED_AT).toBe(5_000);
  });
});

it('writes names that are Markdown so that they read back', async () => {
  const names = ['A | B', '*x*', '[z](https://example.com)', '# 4', 'one\ntwo'];
  useSamples({
    locations: [
      locationEntry(
        'P | *Q*\n# R',
        names.map((name, index) => ({ id: hexId(index + 1), name, values: 9 - index })),
      ),
    ],
  });
  const { data, text } = await search({ features: ['Loihi'] });
  expect(data.samples.map((sample) => sample.names)).toEqual(names.map((name) => [name]));
  const [table = []] = tablesOf(text);
  expect(table.map((row) => row.names)).toEqual(names);
  expect(table[0]?.parent).toBe('P | *Q*\n# R');
});

describe('methods filter (#9)', () => {
  it('sends PetDB methods on /locations/samples when variables is unset, and scans when variables is set', async () => {
    useSamples({
      locations: [locationEntry('HEKLA', [{ id: hexId(1), name: 'H-1970-L', values: 2 }])],
    });
    const listed = await search({
      features: ['Iceland'],
      methods: ['THERMAL IONIZATION MASS SPECTROMETRY'],
    });
    expect(listed.data.total).toBe(1);
    expect(sent().at(-1)).toEqual([
      '/locations/samples',
      {
        geoFeatures: 'COUNTRY::[ICELAND]||OCEAN_ISLAND::[ICELAND]',
        methods: 'THERMAL IONIZATION MASS SPECTROMETRY',
      },
    ]);

    // With variables set, PetDB must scan so Hekla's ICP-OES SiO2 is excluded under TIMS.
    useSamples({ analyses: recorded('petdb-search-iceland-tims').data });
    const scanned = await search({
      features: ['Iceland'],
      methods: ['THERMAL IONIZATION MASS SPECTROMETRY'],
      variables: ['SiO2'],
    });
    expect(scanned.data.total).toBe(0);
    expect(sent().at(-1)?.[0]).toBe('/search/results');
  });

  it('scans Astromat analyses with methods omitted upstream and counts only matching values', async () => {
    const mixed = {
      ...recorded('astromat-search-australia-methods').data[0],
      batchId: 'mixed-1',
      sampleId: 'sample-mixed-1',
      sampleName: 'MIXED-AU',
      variables: [
        {
          ...rawValue('MgO', 7.5),
          methodCode: 'EMP',
          methodName: 'ELECTRON MICROPROBE',
        },
        {
          ...rawValue('SiO2', 50.0),
          methodCode: 'XRF',
          methodName: 'X-RAY FLUORESCENCE',
        },
      ],
    };
    useSamples({ analyses: [mixed] });
    const result = await search({
      database: 'astromat',
      features: ['Australia'],
      methods: ['EMP'],
    });
    expect(result.data.samples).toMatchObject([
      { id: 'sample-mixed-1', names: ['MIXED-AU'], n_values: 1 },
    ]);
    expect(sent().find(([route]) => route === '/search/results')?.[1]).not.toHaveProperty(
      'methods',
    );
  });
});

describe('unknown citation number and database-aware publication recovery (#37 and #38)', () => {
  const PETDB_PUB_HINT =
    'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.';
  const ASTROMAT_PUB_HINT =
    "Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on Earth's rocks are in database petdb.";

  it.each(['999999', 'citation 999999', '0999999', '#999999'])(
    'probes /search/results on empty PetDB location listing and throws unknown_term preserving %j',
    async (publication) => {
      useSamples({
        locations: [],
        instead: ({ url }) => {
          if (url.pathname === '/v5/search/results')
            return json(recordedText('petdb-search-empty'));
          return;
        },
      });
      const failure = await fail({ publication });
      expectFailure(failure, {
        code: NotFound,
        hint: PETDB_PUB_HINT,
        reason: 'unknown_term',
      });
      expect(failure.data).toMatchObject({ field: 'publication', input: publication });
      expect(sent()).toEqual([
        ['/locations/samples', { citation: 'citationNum::[999999]' }],
        ['/search/results', { citation: 'citationNum::[999999]' }],
      ]);
      const probe = network.requests.find(({ url }) => url.pathname === '/v5/search/results');
      expect(probe?.parameters.size).toBe('1');
      expect(sent().some(([route]) => route === '/citations')).toBe(false);
    },
  );

  it('keeps normal empty result on PetDB when /locations/samples is empty but citation exists in /search/results (coordinate-less paper)', async () => {
    useSamples({
      locations: [],
      instead: ({ url }) => {
        if (url.pathname === '/v5/search/results') {
          return json(recordedText('petdb-search-citation-1307'));
        }
        return;
      },
    });
    const { data, notices, seen } = await search({ publication: '1307' });
    expect(data).toMatchObject({ samples: [], total: 0, total_is_exact: true });
    expect(notices).toEqual([NOTHING, NO_COORDINATES]);
    expect(seen).toContain(NOTHING);
    expect(sent()).toEqual([
      ['/locations/samples', { citation: 'citationNum::[1307]' }],
      ['/search/results', { citation: 'citationNum::[1307]' }],
    ]);
  });

  it('skips a second /search/results probe on Astromat publication-only empty scan and throws unknown_term', async () => {
    useSamples({ analyses: [] });
    const failure = await fail({ database: 'astromat', publication: '999999' });
    expectFailure(failure, {
      code: NotFound,
      hint: ASTROMAT_PUB_HINT,
      reason: 'unknown_term',
    });
    expect(failure.data).toMatchObject({ field: 'publication', input: '999999' });
    expect(sent()).toEqual([['/search/results', { citation: 'citationNum::[999999]' }]]);
  });

  it('probes on Astromat filtered empty scan: throws on unknown citation and keeps empty on /citations-omitted citation 575', async () => {
    useSamples({
      instead: ({ parameters, url }) => {
        if (url.pathname !== '/v5/search/results') return;
        if (parameters.geoFeatures) return json(recordedText('astromat-search-empty'));
        if (parameters.citation === 'citationNum::[575]') {
          return json(recordedText('astromat-search-citation-575'));
        }
        return json(recordedText('astromat-search-empty'));
      },
    });

    const missing = await fail({
      database: 'astromat',
      features: ['Australia'],
      publication: '999999',
    });
    expectFailure(missing, {
      code: NotFound,
      hint: ASTROMAT_PUB_HINT,
      reason: 'unknown_term',
    });

    const valid = await search({
      database: 'astromat',
      features: ['Australia'],
      publication: '575',
    });
    expect(valid.data).toMatchObject({ samples: [], total: 0 });
    expect(valid.notices).toEqual([NOTHING]);
  });

  it('makes zero citation probe requests when samples exist (even past offset), entries were discarded, DOI resolved, or cached index holds the citation', async () => {
    // 1. samples.length > 0 with offset past end
    useSamples(AXIAL);
    const pastEnd = await search({ publication: '999999', offset: 500 });
    expect(pastEnd.data.samples).toEqual([]);
    expect(pastEnd.data.total).toBe(205);
    expect(sent().some(([route]) => route === '/search/results')).toBe(false);

    // 2. call.discarded.size > 0 (malformed location entry)
    disposeDatabaseSources();
    initDatabaseSources();
    useSamples({
      instead: ({ url }) => {
        if (url.pathname === '/v5/locations/samples') {
          return json({ status: 'success', data: [null] });
        }
        return;
      },
    });
    const discarded = await search({ publication: '999999' });
    expect(discarded.data).toMatchObject({ samples: [], total: 0, total_is_exact: false });
    expect(sent().some(([route]) => route === '/search/results')).toBe(false);

    // 3. DOI-resolved empty result makes 0 /search/results probes, and warms the index
    // so a subsequent citation-number check for a cached paper (6) also makes 0 probes.
    disposeDatabaseSources();
    initDatabaseSources();
    useSamples({ locations: [] });
    const byDoi = await search({ publication: '10.1029/JB086iB10p09469' });
    expect(byDoi.data.total).toBe(0);
    expect(sent().some(([route]) => route === '/search/results')).toBe(false);

    const cachedNum = await search({ publication: '6' });
    expect(cachedNum.data.total).toBe(0);
    expect(cachedNum.notices).toEqual([NOTHING, NO_COORDINATES]);
    expect(sent().some(([route]) => route === '/search/results')).toBe(false);
  });

  it('degrades to empty result plus citationUnchecked notice on transient probe failure on both surfaces', async () => {
    useSamples({
      locations: [],
      instead: ({ url }) => {
        if (url.pathname === '/v5/search/results') return status(503);
        return;
      },
    });
    const { data, notices, seen } = await search({ publication: 'citation 999999' });
    const unchecked =
      'Could not check whether citation 999999 exists in this database, so this empty result may mean an unknown citation number.';
    expect(data).toMatchObject({ samples: [], total: 0 });
    expect(notices).toEqual([NOTHING, unchecked, NO_COORDINATES]);
    expect(seen).toContain(unchecked);
  });

  it('rethrows caller cancellation during citation probe', async () => {
    const signals: AbortSignal[] = [];
    useSamples({
      locations: [],
      instead: ({ url }) => {
        if (url.pathname === '/v5/search/results') return holds(signals);
        return;
      },
    });
    const failure = await fail({ publication: '999999' }, leavesAfter(1_500));
    expect(failure.code).toBe(RequestCancelled);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('gives database-aware unknown_term recovery for unknown DOIs and rejected citation inputs', async () => {
    const petdbDoi = await fail({ publication: '10.1126/sciadv.adi7048' });
    expectFailure(petdbDoi, {
      code: NotFound,
      hint: PETDB_PUB_HINT,
      reason: 'unknown_term',
    });

    const astromatDoi = await fail({
      database: 'astromat',
      publication: '10.1038/nature01704',
    });
    expectFailure(astromatDoi, {
      code: NotFound,
      hint: ASTROMAT_PUB_HINT,
      reason: 'unknown_term',
    });

    for (const invalid of ['-1', 'not-a-citation', '99999999999999999999']) {
      disposeDatabaseSources();
      initDatabaseSources();
      useSamples({});
      const rejected = await fail({ publication: invalid });
      expectFailure(rejected, {
        code: NotFound,
        hint: PETDB_PUB_HINT,
        reason: 'unknown_term',
      });
      expect(sentTo(network)).toEqual([]);
    }
  });
});

it('is declared as the design says', () => {
  expect(searchSamples.annotations).toEqual({
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });
  expect(searchSamples.errors?.map(({ code, reason }) => [reason, code])).toEqual([
    ['limit_above_cap', ValidationError],
    ['no_filter', ValidationError],
    ['unknown_term', NotFound],
    ['ambiguous_term', ValidationError],
    ['unsupported_filter', ValidationError],
    ['conflicting_filters', ValidationError],
    ['invalid_area', ValidationError],
    ['too_many_variables', ValidationError],
    ['too_broad', ValidationError],
    ['upstream_busy', RateLimited],
    ['upstream_unavailable', ServiceUnavailable],
    ['unsearchable_input', ValidationError],
  ]);
});
