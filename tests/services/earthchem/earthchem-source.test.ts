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
  hexId,
  installFakeDatabase,
  rawRecords,
  rawValue,
  resultOf,
  scanOptions,
} from '../../helpers/fake-database.js';
import { finish, hangs, json, makeCall, status } from '../../helpers/fake-network.js';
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
    // Each vocabulary once, the sample, the 3-part publication index for the PetDB comma author,
    // and no analysis.
    expect(paths().toSorted()).toEqual([
      'citations',
      'citations',
      'citations',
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
    expect(value?.authorCitations).toEqual([]);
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
      ['Juan de Fuca', 'SPREADING_CENTER > JUAN DE FUCA', 'SPREADING_CENTER > JUAN DE FUCA RIDGE'],
    ]);
    expect(value?.similar).toContainEqual(
      expect.objectContaining({
        filter: 'features',
        term: 'BACK-ARC_BASIN > JUAN DE FUCA RIDGE',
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
          recovery: { hint: expect.stringContaining('rockchem_search_samples') },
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
          hint: "Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on Earth's rocks are in database petdb.",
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

  it('are asked for once, under years, samples, and papers together', async () => {
    const { fake, terms } = setUp('petdb', {
      other: () => json({ status: 'success', data: [{ name: 'TRENCH', docCount: 7 }] }),
    });
    const scope = query({
      publications: [1_500, 4_477].map((citationNumber) => ({ citationNumber, input: 'x' })),
      samples: ['a', 'b'].map((id) => ({ id, input: id, names: [] })),
      years: { from: 2_016, to: 2_019 },
    });
    expect(await listed(terms('tectonic_settings', scope))).toEqual({ TRENCH: 7 });
    expect(fake.network.requests.map(({ parameters }) => parameters)).toEqual([
      {
        analysisTypes: 'rock',
        citation: 'citationNum::[1500]||citationNum::[4477]',
        publicationYears: '2016||2019',
        sample: 'id::[a]||id::[b]',
        size: '9999',
      },
    ]);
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

  it('are refused under a code in brackets, which no count can be limited to', async () => {
    const { paths, terms } = setUp('petdb');
    const scope = query({ variables: [variable('FO[EM]', 'EM')] });
    expect((await terms('features', scope)).error).toMatchObject({
      data: { reason: 'unsupported_filter', field: 'variables' },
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
      source.page(query(expeditions), { limit: 2, position: {} }, makeCall()),
    );
    expect(page.value).toMatchObject({ analysesRead: 2, next: { after: hexId(2) } });
    const papers = await finish(() => source.publications(makeCall()));
    expect(papers.value?.byCitationNumber.has(7_886)).toBe(true);
    const sample = await finish(() => source.sample('QNKEkXQBpybrwNsBFdy-', makeCall()));
    expect(sample.value).toMatchObject({ outcome: 'found', sample: { database: 'astromat' } });
    expect(new Set(fake.network.requests.map(({ url }) => url.hostname))).toEqual(
      new Set(['api.astromat.org']),
    );
  });

  it('resolves safe Astromat authors (including CJK without parens) without loading /citations', async () => {
    const { paths, resolve } = setUp('astromat');
    const { error, value } = await resolve({ terms: { authors: ['Zhu 朱, K. 柯.'] } });
    expect(error).toBeUndefined();
    expect(selected(value?.terms.authors)).toEqual([['Zhu 朱, K. 柯.', 'Zhu 朱, K. 柯.']]);
    expect(paths()).toEqual(['vocabularies/authors']);
  });
});

describe('unsafe authors and PetDB comma laboratories (#2 and #3)', () => {
  /** Builds a minimal `/citations` row with one author and optional year. */
  function citationRow(
    citationNum: number,
    author: { readonly familyName: string; readonly fullName: string; readonly givenName?: string },
    year?: number,
  ) {
    return {
      citationId: `cit-${citationNum}`,
      citationNum,
      citationCode: `AUTHOR, ${year ?? 2000}`,
      citationTitle: `Paper ${citationNum}`,
      ...(year !== undefined && { citationPublicationYear: year }),
      citationIdentifiers: [],
      citationAuthors: [{ sequence: 1, ...author }],
      methods: [],
    };
  }

  function withCitations(
    rows: readonly unknown[],
    extra: FakeDatabaseOptions = {},
  ): FakeDatabaseOptions {
    return {
      ...extra,
      other: (request) => {
        if (request.url.pathname.endsWith('/citations')) {
          return json({
            status: 'success',
            data: request.parameters.analysisTypes === 'rock' ? rows : [],
          });
        }
        return extra.other?.(request);
      },
    };
  }

  it('routes PetDB comma authors through citation= on scans, pages, locations, and terms', async () => {
    const { fake, resolve, source } = setUp('petdb', {
      analyses: rawRecords(2),
      other: ({ url }) => {
        if (url.pathname.endsWith('/locations/samples')) {
          return json({ status: 'success', data: [] });
        }
        if (url.pathname.endsWith('/vocabularies/variables')) {
          return json({
            status: 'success',
            data: [{ name: 'MAJ', docCount: 5, subValues: [{ name: 'MgO', docCount: 5 }] }],
          });
        }
        return;
      },
    });
    // Recorded in petdb-citations-rows.json: White, W. M. -> citation 54 (1977).
    const resolved = resultOf(await resolve({ terms: { authors: ['White, W. M.'] } }));
    await finish(() => source.scan(resolved, scanOptions(), makeCall()));
    await finish(() => source.page(resolved, { limit: 5, position: {} }, makeCall()));
    await finish(() => source.samples(resolved, makeCall()));
    await finish(() => source.terms('variables', resolved, makeCall()));

    const searchReqs = fake.searches();
    expect(searchReqs.length).toBeGreaterThanOrEqual(2);
    for (const params of searchReqs) {
      expect(params.citation).toBe('citationNum::[54]');
      expect(params.authors).toBeUndefined();
    }
    const locationReq = fake.network.requests.find(({ url }) =>
      url.pathname.endsWith('/locations/samples'),
    );
    expect(locationReq?.parameters.citation).toBe('citationNum::[54]');
    expect(locationReq?.parameters.authors).toBeUndefined();

    const vocabReq = fake.network.requests.find(
      ({ parameters, url }) =>
        url.pathname.endsWith('/vocabularies/variables') && parameters.citation !== undefined,
    );
    expect(vocabReq?.parameters.citation).toBe('citationNum::[54]');
    expect(vocabReq?.parameters.authors).toBeUndefined();
  });

  it('matches HTML-encoded PetDB vocabulary author against decoded Publication.authors', async () => {
    const row = citationRow(
      2_120,
      { familyName: 'Del&#317;Angelo', fullName: 'del&#317;angelo, l. n.', givenName: 'L N' },
      1_995,
    );
    const { fake, resolve, source } = setUp(
      'petdb',
      withCitations([row], { analyses: rawRecords(1) }),
    );
    const resolved = resultOf(await resolve({ terms: { authors: ['del&#317;angelo, L. N.'] } }));
    await finish(() => source.scan(resolved, scanOptions(), makeCall()));
    expect(fake.searches()).toEqual([expect.objectContaining({ citation: 'citationNum::[2120]' })]);
    expect(fake.searches()[0]?.authors).toBeUndefined();
  });

  it.each<[string, string, ReturnType<typeof citationRow>[], string]>([
    [
      'braces (Wänke, H.)',
      'Wänke, H.',
      [
        citationRow(53, { familyName: 'Wänke', fullName: 'wänke, h.', givenName: 'H' }, 1974),
        citationRow(
          5_663,
          { familyName: 'w{a}nke', fullName: 'w{a}nke, h.', givenName: 'H' },
          1975,
        ),
      ],
      'citationNum::[53]||citationNum::[5663]',
    ],
    [
      'parentheses (Zhu (朱柯), K.)',
      'Zhu (朱柯), K.',
      [
        citationRow(
          3_580,
          { familyName: 'Zhu (朱柯)', fullName: 'zhu (朱柯), k.', givenName: 'K' },
          2020,
        ),
        citationRow(
          3_683,
          { familyName: 'Zhu (朱柯)', fullName: 'zhu (朱柯), k.', givenName: 'K' },
          2021,
        ),
      ],
      'citationNum::[3580]||citationNum::[3683]',
    ],
    [
      'parentheses (Wang (王昆), K.)',
      'Wang (王昆), K.',
      [
        citationRow(
          3_547,
          { familyName: 'Wang (王昆)', fullName: 'wang (王昆), k.', givenName: 'K' },
          2019,
        ),
      ],
      'citationNum::[3547]',
    ],
  ])('routes Astromat author with %s through citation=', async (_what, input, rows, expected) => {
    const { fake, resolve, source } = setUp(
      'astromat',
      withCitations(rows, {
        analyses: rawRecords(1),
        other: ({ parameters, url }) =>
          url.pathname.endsWith('/vocabularies/variables') && parameters.citation
            ? json({
                status: 'success',
                data: [{ name: 'MAJ', docCount: 3, subValues: [{ name: 'MgO', docCount: 3 }] }],
              })
            : undefined,
      }),
    );
    const resolved = resultOf(await resolve({ terms: { authors: [input] } }));
    await finish(() => source.scan(resolved, scanOptions(), makeCall()));
    await finish(() => source.terms('variables', resolved, makeCall()));

    expect(fake.searches()[0]?.citation).toBe(expected);
    expect(fake.searches()[0]?.authors).toBeUndefined();
    const vocabReq = fake.network.requests.find(
      ({ parameters, url }) =>
        url.pathname.endsWith('/vocabularies/variables') && parameters.citation !== undefined,
    );
    expect(vocabReq?.parameters.citation).toBe(expected);
    expect(vocabReq?.parameters.authors).toBeUndefined();
  });

  it('short-circuits empty citation intersections with 0 search/location/vocab requests', async () => {
    const { fake, resolve, source } = setUp('petdb', { analyses: rawRecords(3) });
    // White, W. M. only has citation 54 (1977), so year 2020..2025 or publication 5072 is disjoint.
    const disjointYear = resultOf(
      await resolve({ terms: { authors: ['White, W. M.'] }, years: { from: 2_020, to: 2_025 } }),
    );
    const disjointPaper = resultOf(
      await resolve({ terms: { authors: ['White, W. M.'] }, publication: '5072' }),
    );
    const beforeReqs = fake.network.requests.length;

    const scanRes = resultOf(
      await finish(() => source.scan(disjointYear, scanOptions(), makeCall())),
    );
    const pageRes = resultOf(
      await finish(() => source.page(disjointPaper, { limit: 10, position: {} }, makeCall())),
    );
    const samplesRes = resultOf(await finish(() => source.samples(disjointYear, makeCall())));
    const termsRes = resultOf(
      await finish(() => source.terms('variables', disjointPaper, makeCall())),
    );

    expect(scanRes.analyses).toEqual([]);
    expect(scanRes.status).toMatchObject({ status: 'empty', analysesRead: 0, matchingApprox: 0 });
    expect(pageRes.analyses).toEqual([]);
    expect(pageRes.matchingApprox).toBe(0);
    expect(samplesRes.samples).toEqual([]);
    expect(termsRes).toEqual([]);
    expect(fake.network.requests).toHaveLength(beforeReqs);
  });

  it('allows 400 narrowed author citations and fails 401 as too_broad unless years narrow it', async () => {
    const makeRows = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        citationRow(
          i + 1,
          { familyName: 'White', fullName: 'white, w. m.', givenName: 'W M' },
          i < 10 ? 2_020 : 1_990,
        ),
      );

    // Exactly 400 succeeds.
    const at400 = setUp('petdb', withCitations(makeRows(400), { analyses: rawRecords(1) }));
    const q400 = resultOf(await at400.resolve({ terms: { authors: ['White, W. M.'] } }));
    const s400 = await finish(() => at400.source.scan(q400, scanOptions(), makeCall()));
    expect(s400.error).toBeUndefined();
    expect(at400.fake.searches()[0]?.citation?.split('||')).toHaveLength(400);

    // 401 fails as too_broad asking for initials or years.
    const at401 = setUp('petdb', withCitations(makeRows(401), { analyses: rawRecords(1) }));
    const q401 = resultOf(await at401.resolve({ terms: { authors: ['White, W. M.'] } }));
    const s401 = await finish(() => at401.source.scan(q401, scanOptions(), makeCall()));
    expect(s401.error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'too_broad',
        field: 'authors',
        database: 'petdb',
        count: 401,
        limit: 400,
        recovery: { hint: expect.stringMatching(/initials.*year|year.*initials/i) },
      },
    });
    expect(at401.fake.searches()).toEqual([]);

    // Narrowing those 401 citations with years to 10 succeeds.
    const qNarrowed = resultOf(
      await at401.resolve({
        terms: { authors: ['White, W. M.'] },
        years: { from: 2_019, to: 2_021 },
      }),
    );
    const sNarrowed = await finish(() => at401.source.scan(qNarrowed, scanOptions(), makeCall()));
    expect(sNarrowed.error).toBeUndefined();
    expect(at401.fake.searches()[0]?.citation?.split('||')).toHaveLength(10);
  });

  it('omits PetDB comma laboratories upstream, filters locally, and refuses un-narrowed or count queries', async () => {
    const COMMA_LAB = 'CEREGE, Université Aix-Marseille III';
    const PLAIN_LAB = 'UNIVERSITY OF CALIFORNIA - DAVIS';
    const analyses = [
      {
        ...rawRecords(1)[0],
        batchId: hexId(1),
        variables: [{ ...rawValue('MgO', 7.1), laboratory: COMMA_LAB }],
      },
      {
        ...rawRecords(1)[0],
        batchId: hexId(2),
        variables: [{ ...rawValue('MgO', 7.2), laboratory: PLAIN_LAB }],
      },
      {
        ...rawRecords(1)[0],
        batchId: hexId(3),
        variables: [{ ...rawValue('MgO', 7.3), laboratory: 'OTHER LAB' }],
      },
      {
        ...rawRecords(1)[0],
        batchId: hexId(4),
        variables: [rawValue('MgO', 7.4)],
      },
    ];
    const { fake, resolve, source } = setUp('petdb', { analyses });

    // Mixed comma + non-comma labs with another narrowing filter -> omits laboratories upstream, keeps both locally.
    const mixed = resultOf(
      await resolve({
        terms: {
          features: ['Iceland'],
          laboratories: [PLAIN_LAB, COMMA_LAB],
        },
      }),
    );
    const scanned = resultOf(await finish(() => source.scan(mixed, scanOptions(), makeCall())));
    expect(fake.searches()[0]?.laboratories).toBeUndefined();
    expect(scanned.status.filteredHere).toEqual(['laboratories']);
    expect(scanned.analyses.map(({ analysisId }) => analysisId)).toEqual([hexId(1), hexId(2)]);

    // Counts with comma lab fail as unsupported_filter.
    const countErr = (await finish(() => source.terms('variables', mixed, makeCall()))).error;
    expect(countErr).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field: 'laboratories', database: 'petdb' },
    });

    // Un-narrowed comma lab fails as unsupported_filter.
    const unnarrowed = resultOf(await resolve({ terms: { laboratories: [COMMA_LAB] } }));
    const scanErr = (await finish(() => source.scan(unnarrowed, scanOptions(), makeCall()))).error;
    expect(scanErr).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field: 'laboratories', database: 'petdb' },
    });
  });
});

describe('analytical methods filter (#9)', () => {
  function methodCitationRows(entries: readonly (readonly [string, string])[]) {
    return [
      {
        citationId: 'cit-methods',
        citationNum: 1,
        citationCode: 'DOE, 2020',
        citationTitle: 'Method Catalog Paper',
        citationPublicationYear: 2_020,
        citationIdentifiers: [],
        citationAuthors: [],
        methods: entries.map(([methodCode, methodName]) => ({ methodCode, methodName })),
      },
    ];
  }

  function withMethodCitations(
    entries: readonly (readonly [string, string])[],
    extra: FakeDatabaseOptions = {},
  ): FakeDatabaseOptions {
    const rows = methodCitationRows(entries);
    return {
      ...extra,
      other: (request) => {
        if (request.url.pathname.endsWith('/citations')) {
          return json({
            status: 'success',
            data: request.parameters.analysisTypes === 'rock' ? rows : [],
          });
        }
        return extra.other?.(request);
      },
    };
  }

  it('resolves PetDB full method name from /vocabularies/methods with 0 /citations loads', async () => {
    const { paths, resolve } = setUp('petdb');
    const { error, value } = await resolve({
      terms: { methods: ['ELECTRON MICROPROBE'] },
    });
    expect(error).toBeUndefined();
    expect(selected(value?.terms.methods)).toEqual([
      ['ELECTRON MICROPROBE', 'ELECTRON MICROPROBE'],
    ]);
    expect(paths()).toEqual(['vocabularies/methods']);
  });

  it('resolves PetDB method codes (TIMS, EMP, ICPMS) via /citations and reports related methods in similar_not_included', async () => {
    const { paths, resolve } = setUp(
      'petdb',
      withMethodCitations([
        ['TIMS', 'THERMAL IONIZATION MASS SPECTROMETRY'],
        ['TIMS-ID', 'THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION'],
        ['NTIMS', 'NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY'],
        ['NTIMS-ID', 'NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION'],
        ['EMP', 'ELECTRON MICROPROBE'],
        ['ICPMS', 'INDUCTIVELY COUPLED PLASMA MASS SPECTROMETRY'],
        ['LA-MC-ICPMS', 'LASER ABLATION MULTICOLLECTOR ICPMS'],
      ]),
    );

    const tims = resultOf(await resolve({ terms: { methods: ['TIMS'] } }));
    expect(selected(tims.terms.methods)).toEqual([
      ['TIMS', 'THERMAL IONIZATION MASS SPECTROMETRY'],
    ]);
    expect(tims.methodCodes).toEqual(['TIMS']);
    const similarTerms = tims.similar.map(({ term: name }) => name);
    expect(similarTerms).toContain('THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION');
    expect(similarTerms).toContain('NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY');
    expect(similarTerms).toContain(
      'NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION',
    );

    // ICPMS resolves to INDUCTIVELY COUPLED PLASMA MASS SPECTROMETRY, NOT LASER ABLATION MULTICOLLECTOR ICPMS.
    const icpms = resultOf(await resolve({ terms: { methods: ['ICPMS'] } }));
    expect(selected(icpms.terms.methods)).toEqual([
      ['ICPMS', 'INDUCTIVELY COUPLED PLASMA MASS SPECTROMETRY'],
    ]);
    // /citations was cached by the first call and not fetched again.
    expect(paths().filter((path) => path === 'citations')).toHaveLength(3);
  });

  it('suggests nearest method names for unknown method code typos', async () => {
    const { resolve } = setUp(
      'petdb',
      withMethodCitations([
        ['TIMS', 'THERMAL IONIZATION MASS SPECTROMETRY'],
        ['EMP', 'ELECTRON MICROPROBE'],
      ]),
    );
    const { error } = await resolve({ terms: { methods: ['TIMZ'] } });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: {
        reason: 'unknown_term',
        field: 'methods',
        input: 'TIMZ',
      },
      message: expect.stringContaining('THERMAL IONIZATION MASS SPECTROMETRY'),
    });
  });

  it('resolves Astromat methods from /citations (never /vocabularies/methods), handles GRAV & MN-CR, and refuses listing or un-narrowed scans', async () => {
    const { paths, resolve, source, terms } = setUp(
      'astromat',
      withMethodCitations([
        ['EMP', 'ELECTRON MICROPROBE'],
        ['GRAV', 'GRAVIMETRY'],
        ['GRAV', 'Gravity Core'],
        ['MN-CR', 'MANGANESE-CHROMIUM AGE DETERMINATION'],
        ['MN-CR', 'MANGANESE-CHROIMIUM AGE DETERMINATION'],
      ]),
    );

    // Listing field: methods on Astromat fails with 0 network requests.
    const listErr = (await terms('methods')).error;
    expect(listErr).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field: 'methods', database: 'astromat' },
    });
    expect(paths()).toEqual([]);

    // Resolving GRAV and MN-CR selects both names per code without calling /vocabularies/methods.
    const multi = resultOf(await resolve({ terms: { methods: ['GRAV', 'MN-CR'] } }));
    expect(selected(multi.terms.methods)).toEqual([
      ['GRAV', 'GRAVIMETRY', 'Gravity Core'],
      ['MN-CR', 'MANGANESE-CHROIMIUM AGE DETERMINATION', 'MANGANESE-CHROMIUM AGE DETERMINATION'],
    ]);
    expect(paths().every((path) => path === 'citations')).toBe(true);
    expect(paths()).not.toContain('vocabularies/methods');

    // Astromat methods alone fails scan and page as unsupported_filter.
    const scanErr = (await finish(() => source.scan(multi, scanOptions(), makeCall()))).error;
    expect(scanErr).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field: 'methods', database: 'astromat' },
    });
    const pageErr = (await finish(() => source.page(multi, { limit: 2, position: {} }, makeCall())))
      .error;
    expect(pageErr).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field: 'methods', database: 'astromat' },
    });
  });
});

describe('hasCitation (#37)', () => {
  it('returns true with 0 requests when the cached publication index already holds the citation', async () => {
    const { fake, paths, source } = setUp('petdb');
    await finish(() => source.publications(makeCall()));
    const countAfterIndex = fake.network.requests.length;

    const hit = resultOf(await finish(() => source.hasCitation(6, makeCall())));
    expect(hit).toBe(true);
    expect(fake.network.requests).toHaveLength(countAfterIndex);
    expect(paths()).not.toContain('search/results');
  });

  it('probes /v5/search/results with size=1 without loading /citations and treats /citations-omitted Astromat papers as existing', async () => {
    const { fake, paths, source } = setUp('astromat', {
      other: ({ parameters, url }) => {
        if (url.pathname !== '/v5/search/results') return;
        if (parameters.citation === 'citationNum::[575]') {
          return json(recordedText('astromat-search-citation-575'));
        }
        if (parameters.citation === 'citationNum::[2764]') {
          return json(recordedText('astromat-search-citation-2764'));
        }
        if (parameters.citation === 'citationNum::[7455]') {
          return json(recordedText('astromat-search-citation-7455'));
        }
        return json(recordedText('astromat-search-empty'));
      },
    });

    // Cold cache: never loads /citations; probes /v5/search/results?citation=...&size=1.
    expect(resultOf(await finish(() => source.hasCitation(575, makeCall())))).toBe(true);
    expect(paths()).toEqual(['search/results']);
    expect(fake.network.requests[0]?.parameters).toEqual({
      citation: 'citationNum::[575]',
      size: '1',
    });

    // Even after /citations is loaded (which omits 575 and 2764), still falls through to /search/results.
    await finish(() => source.publications(makeCall()));
    expect(resultOf(await finish(() => source.hasCitation(2_764, makeCall())))).toBe(true);
    expect(resultOf(await finish(() => source.hasCitation(7_455, makeCall())))).toBe(true);
    expect(resultOf(await finish(() => source.hasCitation(999_999, makeCall())))).toBe(false);
  });

  it('treats malformedAt > 0 or matchingApprox > 0 as existing without adding to call.discarded', async () => {
    const { source } = setUp('petdb', {
      other: ({ parameters, url }) => {
        if (url.pathname !== '/v5/search/results') return;
        if (parameters.citation === 'citationNum::[1307]') {
          return json(recordedText('petdb-search-citation-1307'));
        }
        if (parameters.citation === 'citationNum::[111]') {
          return json({
            status: 'success',
            count: 0,
            afterKey: { batchId: 'b1' },
            data: [{ malformed: true }],
          });
        }
        if (parameters.citation === 'citationNum::[222]') {
          return json({ status: 'success', count: 3, afterKey: null, data: [] });
        }
        return json(recordedText('petdb-search-empty'));
      },
    });

    expect(resultOf(await finish(() => source.hasCitation(1_307, makeCall())))).toBe(true);

    const malformedCall = makeCall();
    expect(resultOf(await finish(() => source.hasCitation(111, malformedCall)))).toBe(true);
    expect(malformedCall.discarded.size).toBe(0);

    expect(resultOf(await finish(() => source.hasCitation(222, makeCall())))).toBe(true);
    expect(resultOf(await finish(() => source.hasCitation(999_999, makeCall())))).toBe(false);
  });

  it('propagates upstream errors and caller aborts so verifyCitation can degrade or rethrow', async () => {
    const { source: unavailableSource } = setUp('petdb', {
      other: ({ url }) => (url.pathname === '/v5/search/results' ? status(503) : undefined),
    });
    const unavailable = await finish(() => unavailableSource.hasCitation(999_999, makeCall()));
    expect(unavailable.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
    });

    const { source: hangingSource } = setUp('petdb', {
      other: ({ url }) => (url.pathname === '/v5/search/results' ? hangs : undefined),
    });
    const caller = new AbortController();
    const reason = new Error('gone');
    setTimeout(() => caller.abort(reason), 100);
    const aborted = await finish(() =>
      hangingSource.hasCitation(999_999, makeCall({ signal: caller.signal })),
    );
    expect(aborted.error).toBe(reason);
  });
});
