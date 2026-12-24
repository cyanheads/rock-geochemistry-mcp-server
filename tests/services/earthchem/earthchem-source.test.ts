/**
 * @fileoverview PetDB and Astromat as the tools hold them: names resolved with every filter set at
 * once, what each database refuses and when, listed terms, and totals. Everything below the source is
 * real, over the recorded responses.
 * @module tests/services/earthchem/earthchem-source
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { createEarthchemSource } from '@/services/earthchem/earthchem-source.js';
import type { Area, DatabaseId, FilterInput, ResolvedQuery, TermField } from '@/services/types.js';
import { query, term, variable } from '../../helpers/builders.js';
import {
  type FakeDatabaseOptions,
  filterInput,
  installFakeDatabase,
  rawRecords,
  resultOf,
  scanOptions,
} from '../../helpers/fake-database.js';
import { finish, json, makeCall } from '../../helpers/fake-network.js';
import { recordedText } from '../../helpers/recorded.js';
import { pathsOf } from '../../helpers/vocabularies.js';

const clients: EarthchemClient[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setUp(database: DatabaseId, holds: FakeDatabaseOptions = {}) {
  const fake = installFakeDatabase(holds);
  const client = createEarthchemClient(database);
  clients.push(client);
  const source = createEarthchemSource(client);
  return {
    fake,
    source,
    paths: () => fake.network.requests.map(({ url }) => url.pathname.replace('/v5/', '')),
    resolve: (input: Partial<FilterInput>) =>
      finish(() => source.resolve(filterInput(input), makeCall())),
    terms: (field: TermField, scope?: ResolvedQuery) =>
      finish(() => source.terms(field, scope, makeCall())),
  };
}

/** Answers a lookup of any text with a recorded lookup. */
const lookup = (fixture: string): FakeDatabaseOptions => ({
  other: ({ url }) =>
    url.pathname.endsWith('/samples/lookup') ? json(recordedText(fixture)) : undefined,
});

/** Paths of the nodes that each name selected. */
const selected = (terms: ResolvedQuery['terms'][keyof ResolvedQuery['terms']] = []) =>
  terms.map(({ input, nodes }) => [input, ...pathsOf(nodes)]);

const AREAS: Readonly<Record<string, Area>> = {
  bbox: { kind: 'bbox', west: 0, south: 0, east: 1, north: 1 },
  near: { kind: 'near', longitude: 0, latitude: 0, radiusKm: 10 },
  polygon: {
    kind: 'polygon',
    points: [
      [0, 0],
      [1, 0],
      [0, 1],
    ],
  },
};

describe('resolving every filter at once', () => {
  it('on PetDB', async () => {
    const area: Area = { kind: 'near', longitude: -130, latitude: 46, radiusKm: 100 };
    const { paths, resolve } = setUp('petdb');
    const { error, value } = await resolve({
      area,
      material: { kind: 'mineral', names: ['olivine'] },
      publication: '5072',
      samples: ['827e245c199e5ca0723cddf1c7ce9982'],
      terms: {
        sample_types: ['kimberlite', 'igneous > plutonic'],
        features: ['Iceland'],
        tectonic_settings: ['seamount'],
        expeditions: ['agave'],
        authors: ['De Min, A.'],
        laboratories: ['university of california - davis'],
      },
      variables: ['MgO', 'nickel'],
      years: { from: 1_990 },
    });
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      area,
      database: 'petdb',
      material: { kind: 'mineral' },
      publications: [{ citationNumber: 5_072, input: '5072' }],
      samples: [
        {
          id: '827e245c199e5ca0723cddf1c7ce9982',
          input: '827e245c199e5ca0723cddf1c7ce9982',
          names: [],
        },
      ],
      years: { from: 1_990 },
    });
    expect(selected(value?.material.given)).toEqual([['olivine', 'mineral > OLIVINE']]);
    expect(pathsOf(value?.material.nodes ?? [])).toEqual(['mineral > OLIVINE']);
    expect(selected(value?.terms.sample_types)).toEqual([
      ['kimberlite', 'exotic > KIMBERLITE'],
      ['igneous > plutonic', 'igneous > plutonic'],
    ]);
    expect(selected(value?.terms.features)).toEqual([
      ['Iceland', 'COUNTRY > ICELAND', 'OCEAN_ISLAND > ICELAND'],
    ]);
    expect(value?.terms.tectonic_settings?.[0]?.nodes[0].spellings).toEqual([
      ['SEAMOUNT'],
      ['Seamount'],
    ]);
    expect(selected(value?.terms.expeditions)).toEqual([['agave', 'AGAVE']]);
    expect(selected(value?.terms.authors)).toEqual([['De Min, A.', 'De Min, A.']]);
    expect(selected(value?.terms.laboratories)).toEqual([
      ['university of california - davis', 'UNIVERSITY OF CALIFORNIA - DAVIS'],
    ]);
    expect(value?.variables.map(({ code, groups, input }) => [input, code, ...groups])).toEqual([
      ['MgO', 'MgO', 'MAJ'],
      ['nickel', 'Ni', 'MAJ', 'TE'],
    ]);
    // Each vocabulary once, the sample, and no analysis. A citation number needs no index.
    expect(paths().toSorted()).toEqual([
      'samples/827e245c199e5ca0723cddf1c7ce9982',
      'vocabularies/analysisTypes',
      'vocabularies/authors',
      'vocabularies/expeditions',
      'vocabularies/geoFeatures',
      'vocabularies/laboratories',
      'vocabularies/taxons',
      'vocabularies/tectonicSettings',
      'vocabularies/variables',
    ]);
  });

  it('on Astromat, with a sample by name and a paper by its DOI', async () => {
    const { resolve } = setUp('astromat', lookup('astromat-samples-lookup-match'));
    const { error, value } = await resolve({
      material: { kind: 'component', names: ['chondrule'] },
      publication: 'https://doi.org/10.1016/S0016-7037(99)00130-1',
      samples: ['15555'],
      terms: {
        sample_types: ['CI chondrite'],
        features: ['Hadley Rille'],
        expeditions: ['apollo 15'],
        authors: ['Alexander, L.'],
        laboratories: ['NASA Johnson Space Center'],
      },
      variables: ['MgO'],
      years: { from: 1_999, to: 1_999 },
    });
    expect(error).toBeUndefined();
    expect(pathsOf(value?.material.nodes ?? [])).toEqual([
      'component > CHONDRULE',
      'inclusion > CHONDRULE',
    ]);
    // Recorded: the DOI belongs to paper 54 and to paper 7886.
    expect(value?.publications.map(({ citationNumber }) => citationNumber)).toEqual([54, 7_886]);
    expect(value?.samples).toMatchObject([{ id: 'QNKEkXQBpybrwNsBFdy-', input: '15555' }]);
    expect(value?.samples[0]?.names).toContain('15555');
    expect(selected(value?.terms.sample_types)).toEqual([
      ['CI chondrite', 'METEORITE > Chondrite (Carbonaceous) > CI'],
    ]);
    expect(value?.years).toEqual({ from: 1_999, to: 1_999 });
    expect(value).not.toHaveProperty('area');
  });

  it('gives an unset filter no key, and asks for nothing that is not needed', async () => {
    const { paths, resolve } = setUp('petdb');
    const { value } = await resolve({});
    expect(value).toStrictEqual({
      database: 'petdb',
      material: { kind: 'any', given: [], nodes: [] },
      publications: [],
      samples: [],
      similar: [],
      terms: {},
      variables: [],
    });
    expect(paths()).toEqual([]);
  });

  it('passes on part of a sample name for the listing', async () => {
    const { resolve } = setUp('petdb');
    expect((await resolve({ sampleName: 'D516' })).value?.sampleName).toBe('D516');
  });

  it('names what is close to a selected name and was left out', async () => {
    const { resolve } = setUp('petdb');
    const { value } = await resolve({ terms: { features: ['Juan de Fuca'] } });
    expect(selected(value?.terms.features)).toEqual([
      ['Juan de Fuca', 'SPREADING_CENTER > JUAN DE FUCA'],
    ]);
    expect(value?.similar).toContainEqual(
      expect.objectContaining({
        filter: 'features',
        term: expect.stringContaining('JUAN DE FUCA RIDGE'),
      }),
    );
  });

  it('keeps the vocabularies for the next call and for the scan after it', async () => {
    const { fake, paths, resolve, source } = setUp('petdb', { analyses: rawRecords(2) });
    const input: Partial<FilterInput> = {
      terms: { expeditions: ['AGAVE'] },
      variables: ['MgO'],
    };
    const { value } = await resolve(input);
    await resolve(input);
    if (!value) throw new Error('The filters are valid names.');
    await finish(() => source.scan(value, scanOptions(), makeCall()));
    expect(paths().toSorted()).toEqual([
      'search/results',
      'vocabularies/expeditions',
      'vocabularies/variables',
    ]);
    expect(fake.searches()).toEqual([
      { expeditions: 'AGAVE', size: '2000', variables: 'MAJ::[MgO]' },
    ]);
  });
});

describe('a name as people type and paste it', () => {
  it.each<[string, DatabaseId, Partial<FilterInput>, Partial<FilterInput>]>([
    [
      'a curly apostrophe',
      'astromat',
      { terms: { expeditions: ["CHANG'E 5"] } },
      { terms: { expeditions: ['Chang\u2019e 5'] } },
    ],
    [
      'an en dash',
      'petdb',
      { terms: { laboratories: ['UNIVERSITY OF CALIFORNIA - DAVIS'] } },
      { terms: { laboratories: ['University of California \u2013 Davis'] } },
    ],
    [
      'an accent in either Unicode form',
      'petdb',
      { terms: { laboratories: ['CEREGE, Universit\u00e9 Aix-Marseille III'] } },
      { terms: { laboratories: ['CEREGE, Universite\u0301 Aix-Marseille III'] } },
    ],
    [
      'an accent left out',
      'petdb',
      { terms: { laboratories: ['CEREGE, Universit\u00e9 Aix-Marseille III'] } },
      { terms: { laboratories: ['cerege, universite aix-marseille iii'] } },
    ],
    [
      'double spaces and a line break around it',
      'petdb',
      { terms: { features: ['East Pacific Rise'] } },
      { terms: { features: ['  East  Pacific Rise\n'] } },
    ],
    [
      'a common short name',
      'petdb',
      { terms: { features: ['East Pacific Rise'] } },
      { terms: { features: ['EPR'] } },
    ],
    [
      'a plural',
      'petdb',
      { terms: { sample_types: ['kimberlite'] } },
      { terms: { sample_types: ['Kimberlites'] } },
    ],
    [
      'an isotope ratio with a slash',
      'petdb',
      { variables: ['Sr87_Sr86'] },
      { variables: ['87Sr/86Sr'] },
    ],
    [
      'a DOI as an address, in capitals',
      'astromat',
      { publication: '10.1016/s0016-7037(99)00130-1' },
      { publication: ' HTTPS://DX.DOI.ORG/10.1016/S0016-7037(99)00130-1 ' },
    ],
  ])('finds what the plain form finds: %s', async (_name, database, plain, pasted) => {
    const { resolve } = setUp(database);
    const found = async (input: Partial<FilterInput>) => {
      const { material, publications, terms, variables } = resultOf(await resolve(input));
      return {
        names: Object.values(terms).map((each) => each.map(({ nodes }) => pathsOf(nodes))),
        material: pathsOf(material.nodes),
        papers: publications.map(({ citationNumber }) => citationNumber),
        variables: variables.map(({ code, groups }) => [code, ...groups]),
      };
    };
    const expected = await found(plain);
    expect(JSON.stringify(expected)).toMatch(/[A-Z\d]{2}/);
    expect(await found(pasted)).toEqual(expected);
  });
});

describe('one unknown name among several', () => {
  const NOTHING = 'zzqxnosuchname';

  it.each<[string, DatabaseId, Partial<FilterInput>]>([
    ['sample_types', 'petdb', { terms: { sample_types: ['kimberlite', NOTHING] } }],
    ['features', 'petdb', { terms: { features: ['Iceland', NOTHING, 'East Pacific Rise'] } }],
    ['tectonic_settings', 'petdb', { terms: { tectonic_settings: [NOTHING, 'trench'] } }],
    ['expeditions', 'astromat', { terms: { expeditions: ['Apollo 15', NOTHING] } }],
    ['authors', 'astromat', { terms: { authors: ['Alexander, L.', NOTHING] } }],
    ['laboratories', 'petdb', { terms: { laboratories: [NOTHING] } }],
    ['minerals', 'petdb', { material: { kind: 'mineral', names: ['olivine', NOTHING] } }],
    ['components', 'astromat', { material: { kind: 'component', names: ['CAI', NOTHING] } }],
    ['variables', 'petdb', { variables: ['MgO', NOTHING] }],
  ])('fails the call by name before a sample or a paper is looked up: %s', async (...given) => {
    const [field, database, input] = given;
    const { paths, resolve } = setUp(database, lookup('petdb-samples-lookup-none'));
    const { error, value } = await resolve({ ...input, publication: '10.1/x', samples: ['one'] });
    expect(value).toBeUndefined();
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'unknown_term', field, input: NOTHING },
      message: expect.stringContaining(NOTHING),
    });
    expect(paths().every((path) => path.startsWith('vocabularies/'))).toBe(true);
  });

  it.each(['petdb', 'astromat'] as const)(
    'fails the call when it is a sample of %s',
    async (db) => {
      const { resolve } = setUp(db, lookup('petdb-samples-lookup-none'));
      const known = db === 'petdb' ? '827e245c199e5ca0723cddf1c7ce9982' : 'QNKEkXQBpybrwNsBFdy-';
      const { error } = await resolve({ samples: [known, NOTHING] });
      expect(error).toMatchObject({
        data: {
          reason: 'unknown_term',
          field: 'samples',
          input: NOTHING,
          recovery: {
            hint: 'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
          },
        },
      });
    },
  );

  it('fails the call when it is the DOI', async () => {
    const { resolve } = setUp('astromat');
    const { error } = await resolve({ publication: '10.9999/nothing' });
    expect(error).toMatchObject({
      data: {
        reason: 'unknown_term',
        field: 'publication',
        input: '10.9999/nothing',
        recovery: {
          hint: 'Call rockchem_search_publications with title words as query and the same database, then use a citation_number it returns.',
        },
      },
    });
  });
});

describe('a filter the database has no data for', () => {
  const REFUSED: [DatabaseId, string, Partial<FilterInput>][] = [
    ['petdb', 'components', { material: { kind: 'component', names: ['chondrule'] } }],
    ['petdb', 'components', { material: { kind: 'component', names: [] } }],
    ['astromat', 'tectonic_settings', { terms: { tectonic_settings: ['trench'] } }],
    ...Object.entries(AREAS).map(([kind, area]): [DatabaseId, string, Partial<FilterInput>] => [
      'astromat',
      kind,
      { area },
    ]),
  ];

  it.each(REFUSED)('is refused by %s, by name and without a request: %s', async (...given) => {
    const [database, field, input] = given;
    const { paths, resolve, source } = setUp(database);
    // A name that would be unknown changes nothing: the filter itself is the answer.
    const { error } = await resolve({ variables: ['zzqxnosuchname'], ...input });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field, database },
      message: expect.stringContaining(field),
    });
    expect(paths()).toEqual([]);
    expect(source.unsupportedFilters).toContain(field);
  });

  it('is listed by each source', () => {
    expect(setUp('petdb').source).toMatchObject({
      id: 'petdb',
      unsupportedFilters: ['components'],
    });
    const { source } = setUp('astromat');
    expect(source.id).toBe('astromat');
    expect(source.unsupportedFilters.toSorted()).toEqual([
      'bbox',
      'near',
      'polygon',
      'tectonic_settings',
    ]);
  });
});

describe('filters that cannot be used', () => {
  it.each<[string, Area]>([
    ['bbox', { kind: 'bbox', west: 0, south: 2, east: 1, north: 1 }],
    [
      'polygon',
      {
        kind: 'polygon',
        points: [
          [0, 80],
          [120, 80],
          [-120, 80],
        ],
      },
    ],
  ])('fail as an invalid %s without a request', async (field, area) => {
    const { paths, resolve } = setUp('petdb');
    const { error } = await resolve({ area, terms: { features: ['Iceland'] } });
    expect(error).toMatchObject({ data: { reason: 'invalid_area', field } });
    expect(paths()).toEqual([]);
  });

  it('are over 40 variables, counted after groups are expanded', async () => {
    // 14 lanthanides, 10 oxides, and 16 or 17 trace elements.
    const traces = 'Rb Sr Y Zr Nb Cs Ba Hf Ta Pb Th U Sc V Cr Co Ni'.split(' ');
    const { resolve } = setUp('petdb');
    const groups = ['REE', 'major oxides'];
    const most = await resolve({ variables: [...groups, ...traces.slice(1)] });
    expect(most.value?.variables).toHaveLength(40);
    expect((await resolve({ variables: [...groups, ...traces] })).error).toMatchObject({
      data: { reason: 'too_many_variables', count: 41, limit: 40 },
    });
  });
});

describe('the terms of a field', () => {
  /** Term and count of each. */
  const listed = async (listing: ReturnType<ReturnType<typeof setUp>['terms']>) => {
    const terms = resultOf(await listing);
    return Object.fromEntries(terms.map(({ approxValues, term: name }) => [name, approxValues]));
  };

  it('are the materials of PetDB with the values of each', async () => {
    const { terms } = setUp('petdb');
    expect(await listed(terms('materials'))).toEqual({
      rock: 2_926_669,
      whole_rock: 1_923_493,
      glass: 979_645,
      mineral: 3_844_792,
      inclusion: 392_340,
      melt_inclusion: 220_919,
    });
  });

  it('are the materials of Astromat, the parts of a rock under component', async () => {
    const { terms } = setUp('astromat');
    expect(await listed(terms('materials'))).toEqual({
      // Whole rock 650,693, glass 122,143, and soil 29,293.
      rock: 802_129,
      whole_rock: 650_693,
      glass: 122_143,
      mineral: 1_445_155,
      inclusion: 120_845,
      melt_inclusion: 32_230,
      // Components 53,447, the other rocks 95,010, and AOA 1,657, CAI 13,723, chondrules 34,355.
      component: 198_192,
    });
  });

  it('are the whole vocabulary without a scope', async () => {
    const { fake, terms } = setUp('petdb');
    const settings = await listed(terms('tectonic_settings'));
    // Recorded as SEAMOUNT 189,655 and Seamount 50,856.
    expect(settings).toMatchObject({ TRENCH: 5_456, SEAMOUNT: 240_511 });
    expect(fake.network.requests.map(({ parameters }) => parameters)).toEqual([{ size: '9999' }]);
  });

  it('are counted under the filters of a scope', async () => {
    const { fake, terms } = setUp('petdb');
    const area = AREAS.near as Area;
    const scope = query({ area, terms: { features: [term('x', ['OCEAN_ISLAND', 'ICELAND'])] } });
    await terms('variables', scope);
    expect(fake.network.requests.map(({ parameters, url }) => [url.pathname, parameters])).toEqual([
      [
        '/v5/vocabularies/variables',
        {
          analysisTypes: 'rock',
          // 10 km are 0.0899322° on the equator, either way.
          boundingBox: 'topLeft::[-0.089933,0.089933]||bottomRight::[0.089933,-0.089933]',
          geoFeatures: 'OCEAN_ISLAND::[ICELAND]',
          size: '9999',
        },
      ],
    ]);
  });

  it('are added up over the queries of a scope', async () => {
    const counts: Readonly<Record<string, Record<string, number>>> = {
      'id::a': { TRENCH: 3, SEAMOUNT: 1 },
      'id::b': { TRENCH: 4, FOREARC: 5 },
    };
    const { fake, terms } = setUp('petdb', {
      other: ({ parameters }) =>
        json({
          status: 'success',
          data: Object.entries(counts[parameters.sample ?? ''] ?? {}).map(([name, docCount]) => ({
            name,
            docCount,
          })),
        }),
    });
    const samples = ['a', 'b'].map((id) => ({ id, input: id, names: [] }));
    expect(await listed(terms('tectonic_settings', query({ samples })))).toEqual({
      TRENCH: 7,
      SEAMOUNT: 1,
      FOREARC: 5,
    });
    expect(fake.network.requests).toHaveLength(2);
  });

  it('leave out a material that the scope holds none of', async () => {
    const { terms } = setUp('petdb', {
      other: () =>
        json({
          status: 'success',
          data: [{ name: 'rock', docCount: 7, subValues: [{ name: 'GLASS', docCount: 7 }] }],
        }),
    });
    const scope = query({ samples: [{ id: 'a', input: 'a', names: [] }] });
    expect(await listed(terms('materials', scope))).toEqual({ rock: 7, glass: 7 });
  });

  it.each<[string, Partial<ResolvedQuery>, string]>([
    ['a range of years', { years: { from: 1_990 } }, 'year_from'],
    ['a code in brackets', { variables: [variable('FO[EM]', 'EM')] }, 'variables'],
  ])('are refused under %s, which no count can be limited to', async (_name, scope, field) => {
    const { paths, terms } = setUp('petdb');
    expect((await terms('features', query(scope))).error).toMatchObject({
      data: { reason: 'unsupported_filter', field },
    });
    expect(paths()).toEqual([]);
  });

  it.each<[DatabaseId, TermField]>([
    ['petdb', 'components'],
    ['astromat', 'tectonic_settings'],
  ])('are refused by %s for %s, without a request', async (database, field) => {
    const { paths, terms } = setUp(database);
    expect((await terms(field)).error).toMatchObject({
      data: { reason: 'unsupported_filter', field, database },
    });
    expect(paths()).toEqual([]);
  });

  it('are refused, naming the list, when it fills its request', async () => {
    const names = Array.from({ length: 9_999 }, (_, index) => ({ name: `N${index}`, docCount: 1 }));
    const { terms } = setUp('petdb', { other: () => json({ status: 'success', data: names }) });
    expect((await terms('authors')).error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('authors'),
    });
  });
});

describe('the status of a database', () => {
  it('has the totals PetDB gives, and none of samples', async () => {
    const { source } = setUp('petdb');
    const { value } = await finish(() => source.status(makeCall()));
    expect(value).toStrictEqual({
      state: 'ready',
      analyses: 772_804,
      publications: 3_897,
      values: 7_351_000,
    });
  });

  it('has the totals Astromat gives, and none of analyses', async () => {
    const { source } = setUp('astromat');
    const { value } = await finish(() => source.status(makeCall()));
    expect(value).toStrictEqual({
      state: 'ready',
      publications: 5_303,
      samples: 9_157,
      values: 2_585_771,
    });
  });
});

describe('the rest of the source', () => {
  it('reads pages, papers, notes, and samples of its own database', async () => {
    const { fake, source } = setUp('astromat', { analyses: rawRecords(3) });
    const expeditions = {
      terms: { expeditions: [term('X', ['X'])] },
      database: 'astromat',
    } as const;
    const page = await finish(() =>
      source.page(query(expeditions), { limit: 2, position: { query: 0 } }, makeCall()),
    );
    expect(page.value).toMatchObject({ analysesRead: 2, next: { query: 0 } });
    const papers = await finish(() => source.publications(makeCall()));
    expect(papers.value?.byCitationNumber.has(7_886)).toBe(true);
    const sample = await finish(() => source.sample('QNKEkXQBpybrwNsBFdy-', makeCall()));
    expect(sample.value).toMatchObject({ outcome: 'found', sample: { database: 'astromat' } });
    expect(new Set(fake.network.requests.map(({ url }) => url.hostname))).toEqual(
      new Set(['api.astromat.org']),
    );
  });
});
