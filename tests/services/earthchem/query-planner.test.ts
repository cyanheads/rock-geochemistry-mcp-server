/**
 * @fileoverview What each filter becomes: the exact text the network is asked with on each database,
 * and the checks left for here. Names are resolved against the recorded vocabularies. The expected
 * text follows the design's tables of filters, materials, and parameters.
 * @module tests/services/earthchem/query-planner
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { filterParameters } from '@/services/earthchem/earthchem-parameters.js';
import { createEarthchemSource } from '@/services/earthchem/earthchem-source.js';
import {
  checkedFilters,
  materialNodes,
  passesChecks,
  planCounts,
  planSearch,
} from '@/services/earthchem/query-planner.js';
import type { Area, DatabaseId, FilterInput, Material, ResolvedQuery } from '@/services/types.js';
import { analysis, measurement, node, query, term, variable } from '../../helpers/builders.js';
import {
  filterInput,
  installFakeDatabase,
  resultOf,
  scanOptions,
} from '../../helpers/fake-database.js';
import { finish, makeCall } from '../../helpers/fake-network.js';
import { pathsOf, recordedVocabulary } from '../../helpers/vocabularies.js';

const clients: EarthchemClient[] = [];

function sourceFor(database: DatabaseId) {
  const client = createEarthchemClient(database);
  clients.push(client);
  return createEarthchemSource(client);
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * Resolves the filters and scans a database where nothing matches, so that every request of the plan
 * is sent once.
 */
async function sent(database: DatabaseId, input: Partial<FilterInput>) {
  const fake = installFakeDatabase();
  const source = sourceFor(database);
  const resolved = resultOf(await finish(() => source.resolve(filterInput(input), makeCall())));
  const scanned = resultOf(await finish(() => source.scan(resolved, scanOptions(), makeCall())));
  return {
    filteredHere: scanned.status.filteredHere,
    requests: fake.searches().map(({ size, ...filters }) => filters),
  };
}

const ICELAND = { features: ['OCEAN_ISLAND > ICELAND'] };
const iceland = { geoFeatures: 'OCEAN_ISLAND::[ICELAND]' };

const APOLLO_15 = { expeditions: ['APOLLO 15'] };
const apollo15 = { expeditions: 'APOLLO 15' };

const area = (value: Area) => ({ area: value });

/** Parameters that narrow a search by the design: all but the database, material, years, variables. */
const NARROWING = [
  'authors',
  'boundingBox',
  'citation',
  'expeditions',
  'geoFeatures',
  'laboratories',
  'sample',
  'taxons',
  'tectonicSettings',
];

type FilterCase = [string, Partial<FilterInput>, Record<string, string>];

const PETDB_FILTERS: FilterCase[] = [
  [
    'one sample type',
    { terms: { sample_types: ['kimberlite'] } },
    { taxons: 'exotic::[KIMBERLITE]' },
  ],
  [
    'two sample types',
    { terms: { sample_types: ['kimberlite', 'komatiite'] } },
    { taxons: 'exotic::[KIMBERLITE]||exotic::[KOMATIITE]' },
  ],
  [
    'a branch of sample types beside a leaf four levels down',
    { terms: { sample_types: ['igneous > plutonic', 'igneous > volcanic > mafic > BASALT'] } },
    { taxons: 'igneous::[plutonic::[]]||igneous::[volcanic::[mafic::[BASALT]]]' },
  ],
  [
    'one feature',
    { terms: { features: ['East Pacific Rise'] } },
    { geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]' },
  ],
  [
    'one feature name on record under two types',
    { terms: { features: ['Iceland'] } },
    { geoFeatures: 'COUNTRY::[ICELAND]||OCEAN_ISLAND::[ICELAND]' },
  ],
  [
    'two features',
    { terms: { features: ['East Pacific Rise', 'OCEAN_ISLAND > ICELAND'] } },
    { geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]||OCEAN_ISLAND::[ICELAND]' },
  ],
  [
    'one tectonic setting',
    { terms: { tectonic_settings: ['back-arc basin'] } },
    { tectonicSettings: 'BACK-ARC BASIN' },
  ],
  [
    'two tectonic settings, one of them on record in two spellings',
    { terms: { tectonic_settings: ['trench', 'seamount'] } },
    { tectonicSettings: 'TRENCH||SEAMOUNT||Seamount' },
  ],
  ['one expedition', { terms: { expeditions: ['agave'] } }, { expeditions: 'AGAVE' }],
  [
    'two expeditions',
    { terms: { expeditions: ['AGAVE', 'WFL2011'] } },
    { expeditions: 'AGAVE||WFL2011' },
  ],
  ['one author', { terms: { authors: ['De Min, A.'] } }, { authors: 'De Min, A.' }],
  [
    'two authors',
    { terms: { authors: ['De Min, A.', 'Albarede, F.'] } },
    { authors: 'De Min, A.||Albarede, F.' },
  ],
  [
    'one laboratory, whose name holds a comma',
    { terms: { laboratories: ['CEREGE, Université Aix-Marseille III'] } },
    { laboratories: 'CEREGE, Université Aix-Marseille III' },
  ],
  [
    'two laboratories',
    {
      terms: {
        laboratories: ['University of California - Davis', 'CEREGE, Université Aix-Marseille III'],
      },
    },
    {
      laboratories: 'UNIVERSITY OF CALIFORNIA - DAVIS||CEREGE, Université Aix-Marseille III',
    },
  ],
  [
    'a sample by its ID',
    { samples: ['827e245c199e5ca0723cddf1c7ce9982'] },
    { sample: 'id::827e245c199e5ca0723cddf1c7ce9982' },
  ],
  ['a paper by its number', { publication: '5072' }, { citation: 'citationNum::5072' }],
  [
    'a box, 0.000001° wider on each side',
    area({ kind: 'bbox', west: -130.2, south: 45.8, east: -129.9, north: 46 }),
    { boundingBox: 'topLeft::[-130.200001,46.000001]||bottomRight::[-129.899999,45.799999]' },
  ],
  [
    'a box across the antimeridian',
    area({ kind: 'bbox', west: 170, south: -20, east: -170, north: 10 }),
    { boundingBox: 'topLeft::[169.999999,10.000001]||bottomRight::[-169.999999,-20.000001]' },
  ],
  [
    // The circle's edges, walked with the direct formula: 131.294680°, 128.705320°, 45.100680°,
    // and 46.899320°.
    'a circle as its box',
    area({ kind: 'near', longitude: -130, latitude: 46, radiusKm: 100 }),
    { boundingBox: 'topLeft::[-131.294681,46.899321]||bottomRight::[-128.705319,45.100679]' },
  ],
  [
    'a polygon as its box',
    area({
      kind: 'polygon',
      points: [
        [170, -10],
        [-170, -10],
        [180, 10],
      ],
    }),
    { boundingBox: 'topLeft::[169.999999,10.000001]||bottomRight::[-169.999999,-10.000001]' },
  ],
];

const ASTROMAT_FILTERS: FilterCase[] = [
  [
    'one sample type, a parent without children',
    { terms: { sample_types: ['CI chondrite'] } },
    { taxons: 'METEORITE::[Chondrite (Carbonaceous)::[CI::[]]]' },
  ],
  [
    'two sample types, a branch and a leaf',
    { terms: { sample_types: ['LUNAR > BASALT', 'olivine basalt'] } },
    { taxons: 'LUNAR::[BASALT::[]]||LUNAR::[BASALT::[OLIVINE BASALT]]' },
  ],
  [
    'one feature',
    { terms: { features: ['Hadley Rille'] } },
    { geoFeatures: 'LANDING SITE NAME::[HADLEY RILLE]' },
  ],
  [
    'two features of two types',
    { terms: { features: ['Hadley Rille', 'Bench Crater'] } },
    { geoFeatures: 'LANDING SITE NAME::[HADLEY RILLE]||CRATER::[BENCH CRATER]' },
  ],
  ['one expedition', { terms: { expeditions: ["Chang'e 5"] } }, { expeditions: "CHANG'E 5" }],
  [
    'two expeditions',
    { terms: { expeditions: ['Apollo 12', 'Apollo 15'] } },
    { expeditions: 'APOLLO 12||APOLLO 15' },
  ],
  ['one author', { terms: { authors: ['Alexander, L.'] } }, { authors: 'Alexander, L.' }],
  [
    'one author on record with and without an accent',
    { terms: { authors: ['Albarede, F.'] } },
    { authors: 'Albarede, F.||Albarède, F.' },
  ],
  [
    'one author on record with an accent and with marks for one',
    { terms: { authors: ['Wänke, H.'] } },
    { authors: 'w{a}nke, H.||Wänke, H.' },
  ],
  [
    'two laboratories, one with a comma in its name',
    {
      terms: { laboratories: ['Natural History Museum, London', 'NASA Johnson Space Center'] },
    },
    { laboratories: 'NATURAL HISTORY MUSEUM, LONDON||NASA JOHNSON SPACE CENTER' },
  ],
  [
    'a sample by its ID, case and hyphen kept',
    { samples: ['QNKEkXQBpybrwNsBFdy-'] },
    { sample: 'id::QNKEkXQBpybrwNsBFdy-' },
  ],
  ['a paper by its number', { publication: '7510' }, { citation: 'citationNum::7510' }],
];

describe.each([
  ['petdb', PETDB_FILTERS],
  ['astromat', ASTROMAT_FILTERS],
] as const)('a filter on %s', (database, cases) => {
  it.each(cases)('is sent as one request: %s', async (_name, input, expected) => {
    expect((await sent(database, input)).requests).toEqual([expected]);
  });
});

describe('years', () => {
  it.each(['petdb', 'astromat'] as const)('that are one year go to %s', async (database) => {
    const terms = database === 'petdb' ? ICELAND : APOLLO_15;
    const { filteredHere, requests } = await sent(database, {
      terms,
      years: { from: 1999, to: 1999 },
    });
    expect(requests).toMatchObject([{ publicationYears: '1999' }]);
    expect(filteredHere).toEqual([]);
  });

  it.each([
    [{ from: 1998, to: 1999 }, ['year_from', 'year_to']],
    [{ from: 1998 }, ['year_from']],
    [{ to: 1999 }, ['year_to']],
  ] as const)('that are a range stay here: %o', async (years, expected) => {
    const { filteredHere, requests } = await sent('petdb', { terms: ICELAND, years });
    expect(requests).toEqual([iceland]);
    expect(filteredHere).toEqual(expected);
  });
});

describe('variables', () => {
  it.each<[string, DatabaseId, string[], string]>([
    ['one', 'petdb', ['MgO'], 'MAJ::[MgO]'],
    ['two', 'petdb', ['MgO', 'TiO2'], 'MAJ::[MgO]||MAJ::[TiO2]'],
    ['one filed in two groups', 'petdb', ['Ni'], 'MAJ::[Ni]||TE::[Ni]'],
    ['one pinned to a group', 'petdb', ['MAJ:Ni'], 'MAJ::[Ni]'],
    ['an isotope ratio as it is written', 'petdb', ['87Sr/86Sr'], 'IR::[Sr87_Sr86]'],
    ['one in another group on Astromat', 'astromat', ['87Sr/86Sr'], 'IS::[Sr87_Sr86]'],
    ['two on Astromat', 'astromat', ['MgO', 'La'], 'MAJ::[MgO]||REE::[La]'],
  ])('are named with their groups: %s', async (_name, database, variables, expected) => {
    const terms = database === 'petdb' ? ICELAND : APOLLO_15;
    const { filteredHere, requests } = await sent(database, { terms, variables });
    expect(requests).toMatchObject([{ variables: expected }]);
    expect(filteredHere).toEqual([]);
  });

  it('are all left out when one code holds a bracket, and picked here', async () => {
    const { filteredHere, requests } = await sent('petdb', {
      terms: ICELAND,
      variables: ['MgO', 'FO[EM]'],
    });
    expect(requests).toEqual([iceland]);
    expect(filteredHere).toEqual(['variables']);
  });

  it('are left out for the forsterite content too, one of whose codes holds a bracket', async () => {
    const { filteredHere, requests } = await sent('petdb', { terms: ICELAND, variables: ['Fo'] });
    expect(requests).toEqual([iceland]);
    expect(filteredHere).toEqual(['variables']);
  });
});

describe('a material', () => {
  const PARTS_OF_ROCK = [
    'CLAST',
    'GROUNDMASS',
    'INSOLUBLE ORGANIC MATERIAL',
    'INTERSTITIAL',
    'LEACHATE',
    'MATRIX',
    'MESOSTASIS',
    'PRESOLAR GRAIN',
    'RESIDUE',
    'SEPARATE',
    'VEIN',
  ];

  it.each<[DatabaseId, Material, string[] | undefined]>([
    ['petdb', 'rock', ['rock']],
    ['petdb', 'whole_rock', ['rock::[WHOLE ROCK]']],
    ['petdb', 'glass', ['rock::[GLASS]']],
    ['petdb', 'mineral', ['mineral']],
    ['petdb', 'inclusion', ['inclusion']],
    ['petdb', 'melt_inclusion', ['inclusion::[GLASS]']],
    ['petdb', 'any', undefined],
    ['astromat', 'rock', ['rock::[WHOLE ROCK]', 'rock::[GLASS]', 'rock::[SOIL]']],
    ['astromat', 'whole_rock', ['rock::[WHOLE ROCK]']],
    ['astromat', 'glass', ['rock::[GLASS]']],
    ['astromat', 'mineral', ['mineral']],
    ['astromat', 'inclusion', ['inclusion']],
    ['astromat', 'melt_inclusion', ['inclusion::[GLASS]']],
    [
      'astromat',
      'component',
      [
        'component::[CHONDRULE]',
        'component::[CLAST]',
        'component::[MATRIX]',
        'component::[SEPARATE]',
        ...PARTS_OF_ROCK.map((name) => `rock::[${name}]`),
        'inclusion::[AOA]',
        'inclusion::[CAI]',
        'inclusion::[CHONDRULE]',
      ],
    ],
    ['astromat', 'any', undefined],
  ])('on %s: %s', async (database, kind, expected) => {
    const material =
      kind === 'mineral' || kind === 'component' ? { kind, names: [] } : ({ kind } as const);
    const terms = database === 'petdb' ? ICELAND : APOLLO_15;
    const { requests } = await sent(database, { material, terms });
    expect(requests).toHaveLength(1);
    // Which name comes first means nothing to the API.
    expect(requests[0]?.analysisTypes?.split('||').toSorted()).toEqual(expected?.toSorted());
    expect(requests[0]).toMatchObject(database === 'petdb' ? iceland : apollo15);
  });

  it.each<[string, DatabaseId, 'component' | 'mineral', string[], string[]]>([
    ['one mineral', 'petdb', 'mineral', ['olivine'], ['mineral::[OLIVINE]']],
    [
      'two minerals',
      'astromat',
      'mineral',
      ['olivine', 'high-Mg olivine'],
      ['mineral::[OLIVINE]', 'mineral::[HIGH-MG OLIVINE]'],
    ],
    [
      'a component in every group that has it',
      'astromat',
      'component',
      ['chondrule'],
      ['component::[CHONDRULE]', 'inclusion::[CHONDRULE]'],
    ],
    [
      'two components',
      'astromat',
      'component',
      ['CAI', 'matrix'],
      ['inclusion::[CAI]', 'component::[MATRIX]', 'rock::[MATRIX]'],
    ],
  ])('by name, enough on its own to narrow a search: %s', async (...given) => {
    const [, database, kind, names, expected] = given;
    const { requests } = await sent(database, { material: { kind, names } });
    expect(requests.map(({ analysisTypes }) => analysisTypes?.split('||').toSorted())).toEqual([
      expected.toSorted(),
    ]);
  });

  it('that Astromat adds to its rocks is a component, and never the rock itself', () => {
    // Made up: a subtype of rock that isn't in the recorded vocabulary.
    const { nodes } = recordedVocabulary('astromat-vocabularies-analysistypes');
    const extended = [...nodes, node(['rock', 'FUSION CRUST'])];
    expect(pathsOf(materialNodes('component', 'astromat', extended))).toContain(
      'rock > FUSION CRUST',
    );
    expect(pathsOf(materialNodes('rock', 'astromat', extended))).toEqual([
      'rock > GLASS',
      'rock > SOIL',
      'rock > WHOLE ROCK',
    ]);
  });

  it('leaves the unspecified rocks of PetDB out of whole rock and glass', () => {
    const { nodes } = recordedVocabulary('petdb-vocabularies-analysistypes');
    expect(pathsOf(materialNodes('whole_rock', 'petdb', nodes))).toEqual(['rock > WHOLE ROCK']);
    expect(pathsOf(materialNodes('glass', 'petdb', nodes))).toEqual(['rock > GLASS']);
  });
});

describe('all filters together', () => {
  it('go in one request on PetDB', async () => {
    const { filteredHere, requests } = await sent('petdb', {
      area: { kind: 'near', longitude: -130, latitude: 46, radiusKm: 100 },
      material: { kind: 'glass' },
      publication: '5072',
      samples: ['827e245c199e5ca0723cddf1c7ce9982'],
      terms: {
        sample_types: ['igneous > volcanic > mafic > BASALT'],
        features: ['East Pacific Rise'],
        tectonic_settings: ['trench'],
        expeditions: ['WFL2011'],
        authors: ['De Min, A.'],
        laboratories: ['University of California - Davis'],
      },
      variables: ['MgO'],
      years: { from: 2025, to: 2025 },
    });
    expect(requests).toEqual([
      {
        analysisTypes: 'rock::[GLASS]',
        authors: 'De Min, A.',
        boundingBox: 'topLeft::[-131.294681,46.899321]||bottomRight::[-128.705319,45.100679]',
        citation: 'citationNum::5072',
        expeditions: 'WFL2011',
        geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]',
        laboratories: 'UNIVERSITY OF CALIFORNIA - DAVIS',
        publicationYears: '2025',
        sample: 'id::827e245c199e5ca0723cddf1c7ce9982',
        taxons: 'igneous::[volcanic::[mafic::[BASALT]]]',
        tectonicSettings: 'TRENCH',
        variables: 'MAJ::[MgO]',
      },
    ]);
    expect(filteredHere).toEqual(['near']);
  });
});

/** What a plan's requests say, one text for each. */
function planned(overrides: Partial<ResolvedQuery>) {
  return planSearch(query({ material: { kind: 'any', given: [], nodes: [] }, ...overrides }))
    .requests.map(filterParameters)
    .map(({ citation, sample }) => [sample, citation].filter(Boolean).join(' '));
}

const samples = (...ids: string[]) => ids.map((id) => ({ id, input: id, names: [] }));

const papers = (...numbers: number[]) =>
  numbers.map((citationNumber) => ({ citationNumber, input: String(citationNumber) }));

describe('a query that takes several requests', () => {
  it('has one for each sample, in one order however they are given, without repeats', () => {
    const expected = ['id::a', 'id::b', 'id::c'];
    expect(planned({ samples: samples('c', 'a', 'b', 'a') })).toEqual(expected);
    expect(planned({ samples: samples('b', 'c', 'a') })).toEqual(expected);
  });

  it('has one for each citation number of a paper, by number and not by text', () => {
    expect(planned({ publications: papers(7_886, 54, 700, 54) })).toEqual([
      'citationNum::54',
      'citationNum::700',
      'citationNum::7886',
    ]);
  });

  it('has one for each pair of a sample and a citation number', () => {
    expect(planned({ publications: papers(20, 3), samples: samples('b', 'a') })).toEqual([
      'id::a citationNum::3',
      'id::a citationNum::20',
      'id::b citationNum::3',
      'id::b citationNum::20',
    ]);
  });

  it('repeats the other filters in each of them', () => {
    const { requests } = planSearch(
      query({
        samples: samples('a', 'b'),
        variables: [variable('MgO')],
        years: { from: 1, to: 1 },
      }),
    );
    expect(requests.map(filterParameters)).toEqual([
      { analysisTypes: 'rock', publicationYears: '1', sample: 'id::a', variables: 'MAJ::[MgO]' },
      { analysisTypes: 'rock', publicationYears: '1', sample: 'id::b', variables: 'MAJ::[MgO]' },
    ]);
  });

  it('is what a DOI with two citation numbers becomes', async () => {
    // Recorded: Borg 1999 is paper 54 and paper 7886, its DOI written in two cases.
    const { requests } = await sent('astromat', {
      publication: 'https://doi.org/10.1016/S0016-7037(99)00130-1',
    });
    expect(requests).toEqual([{ citation: 'citationNum::54' }, { citation: 'citationNum::7886' }]);
  });
});

describe('a narrowing filter', () => {
  it.each([
    ...PETDB_FILTERS.map(([name, input]) => ['petdb', name, input] as const),
    ...ASTROMAT_FILTERS.map(([name, input]) => ['astromat', name, input] as const),
  ])('is in every request, whatever else is asked for: %s, %s', async (database, _name, input) => {
    const { requests } = await sent(database, {
      material: { kind: 'rock' },
      variables: ['MgO'],
      years: { from: 1999, to: 1999 },
      ...input,
    });
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(NARROWING.some((parameter) => request[parameter] !== undefined)).toBe(true);
    }
  });

  it.each(['petdb', 'astromat'] as const)(
    'is missing from a query of only a material, a variable, and a year, so %s is never asked',
    async (database) => {
      const fake = installFakeDatabase();
      const source = sourceFor(database);
      const input = filterInput({
        material: { kind: 'rock' },
        variables: ['MgO'],
        years: { from: 1999, to: 1999 },
      });
      const { value } = await finish(() => source.resolve(input, makeCall()));
      if (!value) throw new Error('The filters are valid names.');
      const { error } = await finish(() => source.scan(value, scanOptions(), makeCall()));
      expect(fake.searches()).toEqual([]);
      expect(error).toBeInstanceOf(Error);
    },
  );
});

describe('part of a sample name', () => {
  it('is refused, since a search has no filter for it', () => {
    expect(() => planSearch(query({ sampleName: 'D516' }))).toThrow(/sample name/);
  });
});

describe('the checks made here', () => {
  const checksOf = (overrides: Partial<ResolvedQuery>) => planSearch(query(overrides)).checks;

  /** Whether an analysis of this place, year, or variable is kept. */
  const keeps = (overrides: Partial<ResolvedQuery>, one: Parameters<typeof analysis>[1]) =>
    passesChecks(analysis('a', one), checksOf(overrides));

  const place = (longitude?: number, latitude?: number) => ({
    sample: {
      ...analysis('a').sample,
      ...(longitude !== undefined && { longitude }),
      ...(latitude !== undefined && { latitude }),
    },
  });

  it('are none for a box, a single year, and codes that can be sent', () => {
    const checks = checksOf({
      area: { kind: 'bbox', west: 0, south: 0, east: 1, north: 1 },
      variables: [variable('MgO')],
      years: { from: 2_000, to: 2_000 },
    });
    expect(checks).toEqual([]);
    expect(checkedFilters(checks)).toEqual([]);
    expect(passesChecks(analysis('a'), checks)).toBe(true);
  });

  it('are named as the caller names the filters', () => {
    const named = (overrides: Partial<ResolvedQuery>) => checkedFilters(checksOf(overrides));
    expect(named({ area: { kind: 'near', longitude: 0, latitude: 0, radiusKm: 1 } })).toEqual([
      'near',
    ]);
    expect(
      named({
        area: {
          kind: 'polygon',
          points: [
            [0, 0],
            [1, 0],
            [0, 1],
          ],
        },
        variables: [variable('FO[EM]', 'EM')],
        years: { from: 1_990 },
      }).toSorted(),
    ).toEqual(['polygon', 'variables', 'year_from']);
  });

  it('keep the years of a range, both ends included, and no analysis without a year', () => {
    const inRange = (year?: number) =>
      keeps(
        { years: { from: 1_990, to: 1_995 } },
        { publication: { citationNumber: 1, code: 'X', ...(year !== undefined && { year }) } },
      );
    expect([1_989, 1_990, 1_993, 1_995, 1_996].map(inRange)).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
    expect(inRange()).toBe(false);
    expect(keeps({ years: { from: 1_990 } }, {})).toBe(false);
  });

  it('keep years on one side of a single bound', () => {
    const paper = (year: number) => ({ publication: { citationNumber: 1, code: 'X', year } });
    expect(keeps({ years: { from: 1_990 } }, paper(2_025))).toBe(true);
    expect(keeps({ years: { from: 1_990 } }, paper(1_989))).toBe(false);
    expect(keeps({ years: { to: 1_990 } }, paper(1_965))).toBe(true);
    expect(keeps({ years: { to: 1_990 } }, paper(1_991))).toBe(false);
  });

  it('keep what lies in the circle and not in the rest of its box', () => {
    // 1° of a meridian is 111.19508 km.
    const filters = {
      area: { kind: 'near', longitude: -130, latitude: 46, radiusKm: 111.2 },
    } satisfies Partial<ResolvedQuery>;
    expect(keeps(filters, place(-130, 47))).toBe(true);
    expect(keeps(filters, place(-131.4, 46.9))).toBe(false);
  });

  it('keep what lies in the polygon and not in the rest of its box', () => {
    const filters = {
      area: {
        kind: 'polygon',
        points: [
          [170, 0],
          [-170, 0],
          [180, 10],
        ],
      },
    } satisfies Partial<ResolvedQuery>;
    expect(keeps(filters, place(-179, 5))).toBe(true);
    expect(keeps(filters, place(171, 9))).toBe(false);
  });

  it.each([
    ['north', 1],
    ['south', -1],
  ])('keep to the longitudes of a box that reaches latitude 70 %s', (_side, sign) => {
    const [a, b] = [60 * sign, 78 * sign];
    const filters = {
      area: {
        kind: 'bbox',
        west: 170,
        east: -175,
        south: Math.min(a, b),
        north: Math.max(a, b),
      },
    } satisfies Partial<ResolvedQuery>;
    expect(checkedFilters(checksOf(filters))).toEqual(['bbox']);
    expect(keeps(filters, place(-179, 77 * sign))).toBe(true);
    // Its corner is in it.
    expect(keeps(filters, place(170, b))).toBe(true);
    // The database returns these too, the second from below latitude 70.
    expect(keeps(filters, place(20, 77 * sign))).toBe(false);
    expect(keeps(filters, place(-60, 62 * sign))).toBe(false);
    expect(keeps(filters, place())).toBe(false);
  });

  it('drop an analysis without coordinates, for either shape', () => {
    const near = { kind: 'near', longitude: 0, latitude: 0, radiusKm: 2_000 } as const;
    expect(keeps({ area: near }, place(0, 0))).toBe(true);
    expect(keeps({ area: near }, place())).toBe(false);
    const polygon = {
      kind: 'polygon',
      points: [
        [-1, -1],
        [1, -1],
        [0, 1],
      ],
    } as const;
    expect(keeps({ area: polygon }, place(0, 0))).toBe(true);
    expect(keeps({ area: polygon }, place())).toBe(false);
  });

  it('keep an analysis with one of the variables, by group and code', () => {
    const filters = {
      variables: [variable('FO[EM]', 'EM'), variable('Ni', 'MAJ', { id: 'MAJ:Ni' })],
    };
    const holding = (code: string, group: string) => ({
      measurements: [measurement('SiO2', 40), measurement(code, 1, { group })],
    });
    expect(keeps(filters, holding('FO[EM]', 'EM'))).toBe(true);
    expect(keeps(filters, holding('Ni', 'MAJ'))).toBe(true);
    expect(keeps(filters, holding('Ni', 'TE'))).toBe(false);
    expect(keeps(filters, holding('FO[EM]', 'MODE'))).toBe(false);
    expect(keeps(filters, { measurements: [] })).toBe(false);
  });

  it('all have to pass', () => {
    const filters = {
      area: { kind: 'near', longitude: 0, latitude: 0, radiusKm: 100 },
      years: { from: 2_000 },
    } satisfies Partial<ResolvedQuery>;
    const publication = { citationNumber: 1, code: 'X', year: 2_001 };
    expect(keeps(filters, { ...place(0, 0), publication })).toBe(true);
    expect(keeps(filters, { ...place(5, 5), publication })).toBe(false);
    expect(keeps(filters, place(0, 0))).toBe(false);
  });
});

describe('counts under filters', () => {
  const counted = (overrides: Partial<ResolvedQuery>) =>
    planCounts(query({ terms: { expeditions: [term('X', ['X'])] }, ...overrides })).map(
      filterParameters,
    );

  it('carry the filters of the search', () => {
    expect(counted({ variables: [variable('MgO')], years: { from: 1_999, to: 1_999 } })).toEqual([
      {
        analysisTypes: 'rock',
        expeditions: 'X',
        publicationYears: '1999',
        variables: 'MAJ::[MgO]',
      },
    ]);
  });

  it('take the box of a circle or a polygon', () => {
    const expected = 'topLeft::[-0.000001,10.000001]||bottomRight::[10.000001,-0.000001]';
    expect(
      counted({
        area: {
          kind: 'polygon',
          points: [
            [0, 0],
            [10, 0],
            [0, 10],
          ],
        },
      }),
    ).toMatchObject([{ boundingBox: expected }]);
  });

  it('are one request for each sample', () => {
    expect(counted({ samples: samples('b', 'a') }).map(({ sample }) => sample)).toEqual([
      'id::a',
      'id::b',
    ]);
  });

  it.each([
    [{ from: 1_998, to: 1_999 }, 'year_from'],
    [{ from: 1_998 }, 'year_from'],
    [{ to: 1_999 }, 'year_to'],
  ] as const)('refuse the years %o', (years, field) => {
    expect(() => counted({ years })).toThrow(
      expect.objectContaining({
        data: {
          reason: 'unsupported_filter',
          field,
          database: 'petdb',
          recovery: { hint: 'Set year_from and year_to to the same year, or leave them out.' },
        },
      }),
    );
  });

  it('refuse a variable whose code holds a bracket, by the name the caller gave it', () => {
    const variables = [variable('MgO'), variable('FO[EM]', 'EM', { input: 'forsterite' })];
    expect(() => counted({ variables })).toThrow(
      expect.objectContaining({
        data: {
          reason: 'unsupported_filter',
          field: 'variables',
          database: 'petdb',
          recovery: { hint: 'Leave out forsterite, or read it with rockchem_search_analyses.' },
        },
      }),
    );
  });
});

describe('an area that cannot be searched', () => {
  it('fails a search and a count alike', () => {
    const upsideDown = query({ area: { kind: 'bbox', west: 0, south: 5, east: 1, north: 4 } });
    const invalid = expect.objectContaining({ data: { reason: 'invalid_area', field: 'bbox' } });
    expect(() => planSearch(upsideDown)).toThrow(invalid);
    expect(() => planCounts(upsideDown)).toThrow(invalid);
  });
});
