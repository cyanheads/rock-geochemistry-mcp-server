/**
 * @fileoverview `rockchem_list_terms` over recorded vocabularies: every field on both databases, what a
 * query finds, counts under filters, the description of each database, and each declared failure. The
 * totals and orders expected here were worked out from the recordings by hand. Every answer is also
 * checked for the same data on both surfaces.
 * @module tests/mcp-server/tools/definitions/list-terms
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listTerms } from '@/mcp-server/tools/definitions/list-terms.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { installFakeDatabase } from '../../../helpers/fake-database.js';
import {
  type Answer,
  type FakeNetwork,
  hangs,
  json,
  type SentRequest,
  status,
  watch,
} from '../../../helpers/fake-network.js';
import { recordedText } from '../../../helpers/recorded.js';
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

type Listing = z.output<typeof listTerms.output>;

const { InvalidParams, NotFound, RateLimited, RequestCancelled, ServiceUnavailable, Timeout } =
  JsonRpcErrorCode;
const { ValidationError } = JsonRpcErrorCode;

/** What the design words, once for every tool. */
const APPROXIMATE = 'Counts are values, not analyses or samples, and are approximate.';
const BOXED = "Counts cover the area's bounding box.";
const EVERY_LONGITUDE =
  'Counts go beyond the area, because the database counts every longitude for an area that reaches latitude 70 north or south.';
const NO_DATA = 'No data matches these filters. Remove one and call again.';
const ONLY_WITH_DATA =
  'Only names with data under the filters were searched. Leave the filters out to search every name.';

/** The recovery each reason declares, from the design's table. */
const RECOVERY = {
  unknown_term:
    'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
  ambiguous_term:
    'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
  unsupported_filter:
    'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.',
  conflicting_filters: 'Keep one of the inputs this error names and call this tool again.',
  invalid_area:
    'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.',
  too_many_variables: 'Request fewer variables, or split them across several calls to this tool.',
  upstream_busy: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
  upstream_unavailable:
    'Try again in a few minutes, or switch database if the other one covers what you need (sample IDs and citation numbers differ between databases).',
} as const;

/** What a scoped vocabulary answers, from its field and its filters as sent. */
type Scoped = (field: string, filters: Readonly<Record<string, string>>) => Answer | undefined;

let network: FakeNetwork;

/** The recorded vocabularies, with the answers a test gives to requests under filters. */
function useDatabase(scoped: Scoped = () => undefined): void {
  const other = ({ parameters, url }: SentRequest) => {
    const { size: _size, ...filters } = parameters;
    const field = url.pathname.split('/').at(-1) ?? '';
    const answer = scoped(field, filters);
    if (answer) return answer;
    if (field === 'publicationYears')
      return json(recordedText('petdb-vocabularies-publicationyears'));
    return;
  };
  ({ network } = installFakeDatabase({ other }));
}

/** An answer of the API with these names and counts. */
const vocabulary = (...names: readonly (readonly [name: string, values: number])[]) =>
  json({ status: 'success', data: names.map(([name, docCount]) => ({ name, docCount })) });

const list = (input: Arguments) => succeed<Listing>(listTerms, input);
const fail = (input: Arguments, signal?: AbortSignal) => refuse(listTerms, input, signal);

/** The names listed, by path where there is one, each with its count. */
const named = ({ terms }: Listing) =>
  terms.map(({ approx_values, path, term }) => [path ?? term, approx_values]);

const STARTED_AT = Date.parse('2026-12-23T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT });
  initDatabaseSources();
  useDatabase();
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('each field', () => {
  it.each([
    [
      'petdb',
      'variables',
      626,
      [
        ['SiO2', 363_487],
        ['MgO', 359_758],
        ['CaO', 349_083],
      ],
    ],
    [
      'petdb',
      'sample_types',
      251,
      [
        ['igneous', 5_858_517],
        ['igneous > volcanic', 3_887_874],
        ['igneous > volcanic > mafic', 2_648_423],
      ],
    ],
    [
      'petdb',
      'features',
      231,
      [
        ['COUNTRY', 3_992_703],
        ['OCEAN', 3_462_664],
        ['SPREADING_CENTER', 2_644_075],
      ],
    ],
    // Three of the 31 recorded names differ from another only in case.
    [
      'petdb',
      'tectonic_settings',
      28,
      [
        ['SPREADING CENTER', 1_706_486],
        ['INTRAPLATE CRATON', 877_031],
        ['INTRAPLATE OFF-CRATON', 591_511],
      ],
    ],
    // 206 names, of which `NATIVE COPPER` and `Native Copper` are one.
    [
      'petdb',
      'minerals',
      205,
      [
        ['mineral > CLINOPYROXENE', 734_582],
        ['mineral > ZIRCON', 623_581],
        ['mineral > OLIVINE', 534_207],
      ],
    ],
    // 13 names, one of which is `nr`.
    [
      'petdb',
      'expeditions',
      12,
      [
        ['WFL2011', 58_831],
        ['ABP0016', 7_538],
        ['A112-25', 2_836],
      ],
    ],
    [
      'petdb',
      'authors',
      189,
      [
        ['Niu, Y.', 183_510],
        ["o'hearn, T.", 89_515],
        ['Wang, X.', 78_862],
      ],
    ],
    [
      'petdb',
      'laboratories',
      172,
      [
        ['ETH ZUERICH', 346_256],
        ['CHINESE ACADEMY OF SCIENCES', 237_840],
        ['OREGON STATE UNIVERSITY', 202_811],
      ],
    ],
    [
      'astromat',
      'sample_types',
      478,
      [
        ['METEORITE', 1_514_756],
        ['LUNAR', 683_313],
        ['METEORITE > Achondrite (Differentiated)', 599_483],
      ],
    ],
    [
      'astromat',
      'features',
      154,
      [
        ['COUNTRY', 1_484_847],
        ['COUNTRY > Antarctica', 678_279],
        ['CRATER', 281_394],
      ],
    ],
    // Four parts under `component`, eleven under `rock`, three under `inclusion`.
    [
      'astromat',
      'components',
      18,
      [
        ['rock > SEPARATE', 39_869],
        ['inclusion > CHONDRULE', 34_355],
        ['component > CHONDRULE', 28_047],
      ],
    ],
    [
      'astromat',
      'expeditions',
      12,
      [
        ['APOLLO 17', 162_120],
        ["CHANG'E 5", 138_823],
        ['APOLLO 15', 112_986],
      ],
    ],
    [
      'astromat',
      'laboratories',
      323,
      [
        ['CHINESE ACADEMY OF SCIENCES', 185_203],
        ['UNIVERSITY OF CALIFORNIA - LOS ANGELES', 97_511],
      ],
    ],
    // 781 recorded entries. A code in several groups of mass fractions, such as MAJ and TE, is one.
    [
      'astromat',
      'variables',
      755,
      [
        ['FeO', 117_271],
        ['CaO', 109_491],
        ['MgO', 108_250],
        ['SiO2', 106_970],
        ['Al2O3', 98_830],
        ['TOTAL', 98_166],
      ],
    ],
    [
      'astromat',
      'minerals',
      249,
      [
        ['mineral > PYROXENE (NOT CLASSIFIED)', 300_363],
        ['mineral > OLIVINE', 239_261],
        ['mineral > PLAGIOCLASE', 174_580],
      ],
    ],
    // 381 recorded names. Two pairs are one but for a curly apostrophe: `o'd. Alexander, C. M.`.
    [
      'astromat',
      'authors',
      379,
      [
        ['Alexander, C. M. O.', 118_951],
        ['Li, X.', 91_130],
        ['Li, Z.', 81_777],
      ],
    ],
  ] as const)('of %s, %s, has %i names, most values first', async (database, field, total, top) => {
    const { data, notices } = await list({ database, field });
    expect(data.total).toBe(total);
    expect(named(data).slice(0, top.length)).toEqual(top);
    expect(data.terms).toHaveLength(Math.min(total, 25));
    expect(data.next_offset).toBe(total > 25 ? 25 : undefined);
    expect(data.resolved).toEqual({ database, material: 'any', filters: [], variables: [] });
    expect(data.databases).toBeUndefined();
    expect(notices.filter((notice) => notice === APPROXIMATE)).toHaveLength(1);
    expect(sentTo(network)).toHaveLength(1);
  });

  // The places and counts of these pairs were read from the recorded entries, sorted elsewhere.
  it.each([
    ['variables', 185, ['Ar38_Ar39', 'DELTA_Li7'], 682],
    ['minerals', 91, ['mineral > COHENITE', 'mineral > DAVISITE'], 304],
    ['authors', 34, ['Li, W. C.', 'Wang, F.'], 12_532],
  ] as const)(
    'astromat’s %s stay in order to the end, equal counts by name',
    async (field, at, pair, count) => {
      const { data } = await list({ database: 'astromat', field, limit: 2_000 });
      const counts = data.terms.map(({ approx_values }) => approx_values);
      expect(counts).toEqual(counts.toSorted((a, b) => b - a));
      expect(named(data).slice(at, at + 2)).toEqual(pair.map((name) => [name, count]));
      expect(data).not.toHaveProperty('next_offset');
    },
  );

  it('a code that is a mass fraction and a mode is two variables, each with a name of its own', async () => {
    const { data } = await list({ database: 'astromat', field: 'variables', query: 'SiO2' });
    const both = data.terms.map(({ approx_values, groups, term }) => [term, approx_values, groups]);
    // The bare code means the mass fraction, so the other is listed as its filter takes it.
    expect(both).toContainEqual(['SiO2', 106_970, ['MAJ']]);
    expect(both).toContainEqual(['MODE:SiO2', 7, ['MODE']]);
    const mode = await list({ database: 'astromat', field: 'authors', variables: ['MODE:SiO2'] });
    expect(sentTo(network).at(-1)?.[1]).toMatchObject({ variables: 'MODE::[SiO2]' });
    expect(mode.data.resolved?.variables).toMatchObject([{ code: 'MODE:SiO2', groups: ['MODE'] }]);
  });

  it('materials are the values of material, counted from the parts each one covers', async () => {
    const petdb = await list({ field: 'materials' });
    expect(named(petdb.data)).toEqual([
      ['mineral', 3_844_792],
      // With PetDB's third kind of rock, which is in neither of the two after it.
      ['rock', 2_926_669],
      ['whole_rock', 1_923_493],
      ['glass', 979_645],
      ['inclusion', 392_340],
      ['melt_inclusion', 220_919],
    ]);
    const astromat = await list({ database: 'astromat', field: 'materials' });
    expect(named(astromat.data)).toEqual([
      ['mineral', 1_445_155],
      // Whole rock, glass, and soil, without leachates, residues, and the rest.
      ['rock', 802_129],
      ['whole_rock', 650_693],
      ['component', 198_192],
      ['glass', 122_143],
      ['inclusion', 120_845],
      ['melt_inclusion', 32_230],
    ]);
  });

  it('publication_years are newest first', async () => {
    const { data } = await list({ field: 'publication_years', limit: 100 });
    const years = data.terms.map(({ term }) => Number(term));
    expect(data.total).toBe(76);
    expect(years.slice(0, 3)).toEqual([2_026, 2_025, 2_024]);
    expect(years.at(-1)).toBe(1_932);
    expect(years).toEqual(years.toSorted((a, b) => b - a));
  });

  it('variables carry their meaning and every group that holds them', async () => {
    const { data, text } = await list({ field: 'variables', query: 'Ni' });
    // 37,385 under MAJ and 44,271 under TE are one variable. `NiO` and "uranium" aren't nickel.
    expect(data.terms).toEqual([
      { term: 'Ni', label: 'nickel', approx_values: 81_656, groups: ['MAJ', 'TE'] },
      { term: 'DELTA_Ni60', label: 'delta 60Ni', approx_values: 117, groups: ['IS'] },
      { term: 'Ni60', label: 'nickel-60', approx_values: 56, groups: ['IS'] },
    ]);
    expect(tablesOf(text)).toEqual([
      data.terms.map((row) => ({
        ...asCells(row, ['term', 'label', 'approx_values']),
        groups: row.groups?.join(', '),
      })),
    ]);
  });

  it('a nested name comes with its path, which its filter takes', async () => {
    const { data, text } = await list({ field: 'sample_types', query: 'harzburgite' });
    expect(data.terms).toEqual([
      {
        term: 'HARZBURGITE',
        path: 'igneous > plutonic > ultramafic > HARZBURGITE',
        approx_values: 292_420,
      },
      { term: 'HARZBURGITE', path: 'xenolith > HARZBURGITE', approx_values: 35_797 },
    ]);
    expect(tablesOf(text)).toEqual([
      data.terms.map((row) => asCells(row, ['term', 'path', 'approx_values'])),
    ]);
    const narrowed = await list({
      field: 'variables',
      sample_types: ['xenolith > HARZBURGITE'],
    });
    expect(narrowed.data.resolved?.filters).toEqual([
      {
        filter: 'sample_types',
        input: 'xenolith > HARZBURGITE',
        terms: ['xenolith > HARZBURGITE'],
      },
    ]);
  });
});

describe('a query', () => {
  it.each([
    ['iron', 0],
    ['iron', 99],
    ['absentxyz', 0],
  ] as const)('echoes the vocabulary and query %s at offset %i', async (query, offset) => {
    const { data, seen } = await list({ field: 'variables', query, offset });
    expect(data.field).toBe('variables');
    expect(data.resolved?.filters).toEqual([{ filter: 'query', input: query, terms: [] }]);
    expect(seen).toContain('**Field:** variables');
    expect(seen).toContain(`query: ${query}`);
  });

  const find = async (field: string, query: string, database = 'petdb') =>
    named((await list({ database, field, query, limit: 100 })).data);

  it('has to have all its words in the path, in any order', async () => {
    const found = await find('sample_types', 'mafic volcanic');
    // 20 under `igneous > volcanic > mafic`, itself included, and 3 that are ultramafic.
    expect(found).toHaveLength(23);
    expect(found).toContainEqual(['igneous > volcanic > mafic > THOLEIITE', expect.any(Number)]);
    expect(found).toContainEqual(['igneous > volcanic > ultramafic > FOIDITE', 3_341]);
  });

  it('finds a variable by the words of its label', async () => {
    expect(await find('variables', 'iron')).toEqual([
      ['FeO', 238_025],
      ['FeOT', 106_840],
      ['Fe2O3', 53_725],
      ['Fe', 19_087],
      ['Fe2O3T', 16_847],
      ['Fe3P_FeT', 1_062],
      ['Fe3_SUMFe', 882],
      ['Fe57', 57],
    ]);
  });

  it('finds the variables of a group', async () => {
    const { data } = await list({ field: 'variables', query: 'NGAS', limit: 100 });
    expect(data.total).toBe(72);
    expect(data.terms.every(({ groups }) => groups?.includes('NGAS'))).toBe(true);
  });

  it.each([
    ['variables', 'd18O', [['DELTA_O18', 11_181]]],
    ['variables', 'δ18O', [['DELTA_O18', 11_181]]],
    [
      'variables',
      '87Sr/86Sr',
      [
        ['Sr87_Sr86', 19_951],
        ['Sr87_Sr86(I)', 2_993],
        ['Sr87_Sr86(T)', 973],
      ],
    ],
    ['minerals', 'cpx', [['mineral > CLINOPYROXENE', 734_582]]],
    ['features', 'EPR', [['SPREADING_CENTER > EAST PACIFIC RISE', 343_122]]],
    [
      'tectonic_settings',
      'mid-ocean ridge',
      [
        ['SPREADING CENTER', 1_706_486],
        ['Oceanic spreading center', 70_909],
      ],
    ],
  ] as const)('of %s finds what the filter reads %s as', async (field, query, expected) => {
    expect(await find(field, query)).toEqual(expected);
  });

  const LOIHI = [
    ['SEAMOUNT > LOIHI', 5_439],
    ['OCEAN_ISLAND > LOIHI', 204],
  ];

  it.each([
    'Loihi',
    'LOIHI',
    '  loihi ',
    'Lōʻihi',
    'Lo\u0304\u02bbihi',
    'Lo‘ihi',
    'Lo’ihi',
    "Lo'ihi",
  ])('finds the seamount written %s', async (query) => {
    expect(await find('features', query)).toEqual(LOIHI);
  });

  // The recording has two of these authors with their accents and without.
  const FRUEH_GREEN = ['Fruh-Green, G. L.', 'Früh-Green, G.'];
  const GUDFINNSSON = ['Gudfinnsson, G.', 'Guðfinnsson, G.'];

  it.each([
    ['O’Hearn', ["o'hearn, T."]],
    ["O'HEARN", ["o'hearn, T."]],
    ['Früh–Green', FRUEH_GREEN],
    ['Fru\u0308h-Green', FRUEH_GREEN],
    ['Fruh Green', FRUEH_GREEN],
    ['Guðfinnsson', GUDFINNSSON],
    ['Gudfinnsson, G.', GUDFINNSSON],
    ['“Garbe-Schönberg”', ['Garbe-Schönberg, D.']],
    ['K. A. Kelley', ['Kelley, K. A.']],
    // The authors filter reads these too.
    ['Kelley KA', ['Kelley, K. A.']],
    ['Katherine Kelley', ['Kelley, K. A.']],
  ])('finds the author written %s', async (query, authors) => {
    const found = (await find('authors', query)).map(([name]) => name);
    expect(found.toSorted()).toEqual(authors);
  });

  it('takes a short word only where it stands alone', async () => {
    // "RIFT" isn't in it, and `ARC` is in RESEARCH and ANTARCTIC.
    const arcs = (await find('tectonic_settings', 'arc')).map(([name]) => name);
    expect(arcs).toEqual(['BACK-ARC BASIN', 'VOLCANIC ARC', 'ISLAND ARC ACCRETED']);
  });

  it('that finds nothing says which field was searched', async () => {
    const { data, notices } = await list({ field: 'features', query: 'Atlantis Zzz' });
    expect(data).toMatchObject({ terms: [], total: 0 });
    expect(notices).toEqual([
      'No features name contains Atlantis Zzz. Try one word or a broader term.',
      'A place without a name here can still be searched: set near or bbox to its coordinates in place of features.',
    ]);
  });

  it.each(['?!', '—', '"'])('without a letter or digit, %s, fails before lookup', async (query) => {
    const failure = await fail({ field: 'laboratories', query });
    expectFailure(failure, {
      code: ValidationError,
      reason: 'unsearchable_input',
      hint: 'Use the example for the indicated field or omit that filter.',
    });
    expect(failure.message).toContain('query');
    expect(sentTo(network)).toEqual([]);
  });

  it('shows what the caller typed as it was typed', async () => {
    const { notices, text } = await list({ field: 'authors', query: '*Doe* | [x](y)\n# z' });
    expect(notices[0]).toContain('*Doe* | [x](y)\n# z');
    // Nothing of it is live Markdown.
    expect(text).toContain('\\*Doe\\*');
    expect(text).not.toMatch(/^# z/m);
  });
});

describe('an author with the initials first', () => {
  beforeEach(() => {
    // Names of PetDB, with made-up counts.
    useDatabase((field) =>
      field === 'authors'
        ? vocabulary(
            ['Zhu, B.', 7],
            ['Hwang, B.', 6],
            ['Dawood, Y.', 5],
            ['Kelley, K. A.', 4],
            ['Wang, H.', 3],
            ['Wood, D. A.', 2],
            ['Hu, Z.', 1],
          )
        : undefined,
    );
  });

  it.each([
    ['K. A. Kelley', 'Kelley, K. A.'],
    ['H. Wang', 'Wang, H.'],
    ['Z Hu', 'Hu, Z.'],
    ['D. A. Wood', 'Wood, D. A.'],
  ])('%s is %s, and nobody whose family name the letters add up to', async (typed, author) => {
    const { data } = await list({ field: 'variables', authors: [typed] });
    expect(data.resolved?.filters).toEqual([{ filter: 'authors', input: typed, terms: [author] }]);
  });
});

describe('counts under filters', () => {
  it('show what was measured, from one count under the filters', async () => {
    useDatabase((field, { taxons }) =>
      field === 'variables' && taxons
        ? json(recordedText('astromat-vocabularies-variables-bennu'))
        : undefined,
    );
    const { data, notices } = await list({
      database: 'astromat',
      field: 'variables',
      sample_types: ['Bennu'],
      limit: 5,
    });
    expect(data).toMatchObject({ total: 105, next_offset: 5 });
    expect(data.terms).toEqual([
      { term: 'DELTA_C13', label: 'delta 13C', approx_values: 110, groups: ['IS'] },
      { term: 'Na2O', label: 'sodium oxide', approx_values: 93, groups: ['MAJ'] },
      { term: 'C', label: 'carbon', approx_values: 84, groups: ['MAJ'] },
      { term: 'TOTAL', approx_values: 83, groups: ['MAJ'] },
      { term: 'DELTA_N15', label: 'delta 15N', approx_values: 80, groups: ['IS'] },
    ]);
    expect(data.resolved?.filters).toEqual([
      { filter: 'sample_types', input: 'Bennu', terms: ['ASTEROID > BENNU'] },
    ]);
    expect(notices).toEqual([APPROXIMATE]);
    expect(sentTo(network)).toEqual([
      ['/vocabularies/taxons', {}],
      ['/vocabularies/variables', { taxons: 'ASTEROID::[BENNU]' }],
    ]);
  });

  it('send every filter given and no other', async () => {
    const niuPaper = {
      citationId: 'cit-5072',
      citationNum: 5_072,
      citationCode: 'NIU, 2000',
      citationTitle: 'Test Paper',
      citationPublicationYear: 2_000,
      citationIdentifiers: [],
      citationAuthors: [{ sequence: 1, familyName: 'Niu', fullName: 'niu, y.', givenName: 'Y' }],
      methods: [],
    };
    disposeDatabaseSources();
    initDatabaseSources();
    network = installFakeDatabase({
      other: ({ parameters, url }) => {
        if (url.pathname.endsWith('/citations')) {
          return json({
            status: 'success',
            data: parameters.analysisTypes === 'rock' ? [niuPaper] : [],
          });
        }
        if (url.pathname.endsWith('/vocabularies/taxons') && parameters.boundingBox) {
          return vocabulary(['igneous', 12]);
        }
        return;
      },
    }).network;
    const { data } = await list({
      field: 'sample_types',
      features: ['Loihi'],
      tectonic_settings: ['seamount'],
      minerals: ['olivine'],
      bbox: { west: -156, south: 18, east: -155, north: 19 },
      expeditions: ['WFL2011'],
      authors: ['Niu, Y.'],
      laboratories: ['ETH Zuerich'],
      publication: '5072',
      year_from: 2_000,
      year_to: 2_000,
      variables: ['MgO'],
    });
    const [, scoped = {}] = sentTo(network).at(-1) ?? [];
    expect(scoped).toEqual({
      analysisTypes: 'mineral::[OLIVINE]',
      boundingBox: expect.stringMatching(/^topLeft::\[-156\.\d+,19\.\d+\]\|\|bottomRight::/),
      citation: 'citationNum::[5072]',
      expeditions: 'WFL2011',
      geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]',
      laboratories: 'ETH ZUERICH',
      publicationYears: '2000||2000',
      tectonicSettings: expect.stringContaining('SEAMOUNT'),
      variables: 'MAJ::[MgO]',
    });
    expect(data.resolved?.filters.map(({ filter }) => filter).toSorted()).toEqual([
      'authors',
      'bbox',
      'expeditions',
      'features',
      'laboratories',
      'minerals',
      'publication',
      'tectonic_settings',
      'year_from',
      'year_to',
    ]);
    expect(data.resolved?.variables).toEqual([
      { input: 'MgO', code: 'MgO', groups: ['MAJ'], label: 'magnesium oxide' },
    ]);
  });

  it('list the near misses that were not counted', async () => {
    useDatabase((field, { geoFeatures }) =>
      field === 'taxons' && geoFeatures ? vocabulary(['igneous', 12]) : undefined,
    );
    const { data, seen } = await list({ field: 'sample_types', features: ['Juan de Fuca'] });
    // The ridge is also on record as a back-arc basin, which the name alone doesn't select.
    expect(data.similar_not_included).toContainEqual({
      filter: 'features',
      term: 'BACK-ARC_BASIN > JUAN DE FUCA RIDGE',
      approx_values: 189,
    });
    expect(seen).toContain('Similar names not included');
  });

  it('with no data say so, and a query with none under the filters says that too', async () => {
    useDatabase((field, { geoFeatures }) => {
      if (!geoFeatures) return;
      return field === 'taxons' ? vocabulary() : vocabulary(['Niu, Y.', 3]);
    });
    const none = await list({ field: 'sample_types', features: ['Loihi'] });
    expect(none.data).toMatchObject({ terms: [], total: 0 });
    expect(none.notices).toEqual([NO_DATA]);

    const missed = await list({ field: 'authors', features: ['Loihi'], query: 'Clague' });
    expect(missed.data.total).toBe(0);
    expect(missed.notices).toEqual([
      'No authors name contains Clague. Try one word or a broader term.',
      ONLY_WITH_DATA,
    ]);
  });

  it('of a circle or a polygon are those of its box, which a box itself needs no word about', async () => {
    useDatabase((_field, { boundingBox }) =>
      boundingBox ? vocabulary(['igneous', 9]) : undefined,
    );
    const near = await list({
      field: 'sample_types',
      near: { latitude: 18.9, longitude: -155.25, radius_km: 15 },
    });
    expect(near.notices).toEqual([APPROXIMATE, BOXED]);
    const polygon = await list({
      field: 'sample_types',
      polygon: [
        [-155, 18],
        [-156, 18],
        [-156, 19],
      ],
    });
    expect(polygon.notices).toContain(BOXED);
    const box = await list({
      field: 'sample_types',
      bbox: { west: -156, south: 18, east: -155, north: 19 },
    });
    expect(box.notices).toEqual([APPROXIMATE]);
  });

  it('of an area that reaches latitude 70 cover every longitude, and say so', async () => {
    useDatabase((_field, { boundingBox }) =>
      boundingBox ? vocabulary(['igneous', 9]) : undefined,
    );
    const ross = { west: 165, south: -79, east: 170, north: -77 };
    const box = await list({ field: 'sample_types', bbox: ross });
    expect(box.notices).toEqual([APPROXIMATE, EVERY_LONGITUDE]);
    const near = await list({
      field: 'sample_types',
      near: { latitude: 71, longitude: -8, radius_km: 50 },
    });
    expect(near.notices).toEqual([APPROXIMATE, EVERY_LONGITUDE]);
    const antarctica = { west: -180, south: -90, east: 180, north: -60 };
    const whole = await list({ field: 'sample_types', bbox: antarctica });
    expect(whole.notices).toEqual([APPROXIMATE]);
  });

  it('say which name was used where the only one that fits says more', async () => {
    useDatabase((field, { geoFeatures }) =>
      field === 'taxons' && geoFeatures ? vocabulary(['igneous', 9]) : undefined,
    );
    const { notices } = await list({ field: 'sample_types', features: ['mid-ocean ridge'] });
    expect(notices).toContain(
      'features "mid-ocean ridge" was read as SPREADING_CENTER > ARCTIC MID-OCEAN RIDGES, the only name on record that fits. The result covers that name alone.',
    );
  });

  it('of rock on Astromat say what rock leaves out, and only there', async () => {
    useDatabase((field, { analysisTypes }) =>
      field === 'taxons' && analysisTypes ? vocabulary(['LUNAR', 9]) : undefined,
    );
    const parts =
      'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.';
    const astromat = await list({ database: 'astromat', field: 'sample_types', material: 'rock' });
    expect(astromat.notices).toContain(parts);
    const petdb = await list({ field: 'sample_types', material: 'rock' });
    expect(petdb.notices).not.toContain(parts);
    // The material is any here unless it is given, which is no default to report.
    const unset = await list({ field: 'sample_types' });
    expect(unset.data.resolved?.material).toBe('any');
    expect(unset.notices).toEqual([APPROXIMATE]);
  });
});

describe('the filter of the listed field itself', () => {
  it.each([
    ['features', { features: ['Loihi'] }, ['features'], 231],
    ['variables', { variables: ['MgO'] }, ['variables'], 626],
    ['materials', { material: 'glass' }, ['material'], 6],
    ['minerals', { minerals: ['olivine'] }, ['minerals'], 205],
    ['publication_years', { year_from: 1_990, year_to: 2_000 }, ['year_from', 'year_to'], 76],
  ])('is left out of %s, with a notice', async (field, own, filters, total) => {
    const { data, notices } = await list({ field, ...own });
    expect(data.total).toBe(total);
    expect(data.resolved).toMatchObject({ material: 'any', filters: [], variables: [] });
    expect(data.similar_not_included).toEqual([]);
    const unused = notices.filter((notice) => notice.includes('cannot limit'));
    expect(unused).toHaveLength(1);
    for (const filter of filters) expect(unused[0]).toContain(filter);
    // No request carries it.
    for (const [, parameters] of sentTo(network)) expect(parameters).toEqual({});
  });

  it('is left out alone: the others still count', async () => {
    useDatabase((field, { taxons }) =>
      field === 'geoFeatures' && taxons ? vocabulary(['LOIHI', 7]) : undefined,
    );
    const { data } = await list({
      field: 'features',
      features: ['Loihi'],
      sample_types: ['xenolith > HARZBURGITE'],
    });
    expect(data.resolved?.filters.map(({ filter }) => filter)).toEqual(['sample_types']);
    expect(sentTo(network).at(-1)).toEqual([
      '/vocabularies/geoFeatures',
      { taxons: 'xenolith::[HARZBURGITE]' },
    ]);
  });

  it('says nothing when it was not given', async () => {
    const { notices } = await list({ field: 'features' });
    expect(notices).toEqual([APPROXIMATE]);
  });
});

describe('a common name that other names on record cover', () => {
  it.each([
    ['petdb', 'minerals', 'pyrope', 'minerals to garnet'],
    ['petdb', 'minerals', 'Forsterite', 'minerals to olivine'],
    [
      'petdb',
      'sample_types',
      'MORB',
      'sample_types to basalt and tectonic_settings to mid-ocean ridge',
    ],
    ['astromat', 'features', 'Apollo 15', 'expeditions to APOLLO 15'],
    ['astromat', 'features', 'Taurus\u2013Littrow', 'expeditions to APOLLO 17'],
  ])('is given on %s for %s %s', async (database, field, query, settings) => {
    const { data, notices } = await list({ database, field, query });
    expect(data.terms).toEqual([]);
    expect(notices).toEqual([
      `No ${field} name contains ${query}. Try one word or a broader term.`,
      `For ${query}, set ${settings}.`,
    ]);
  });

  it('is not given where the name itself is on record', async () => {
    const { data, notices } = await list({
      database: 'astromat',
      field: 'minerals',
      query: 'forsterite',
    });
    expect(data.terms.map(({ term }) => term)).toContain('FORSTERITE');
    expect(notices).toEqual([APPROXIMATE]);
  });

  it('keeps distinct author families apart in list_terms queries', async () => {
    useDatabase((field) =>
      field === 'authors'
        ? vocabulary(
            ['Bauer, A.', 10],
            ['Baur, H.', 9],
            ['Xu, Y.', 8],
            ['Xue, Z.', 7],
            ['Yu, H.', 6],
            ['Yue, L.', 5],
            ['Cho, M.', 4],
            ['Choe, W.', 3],
            ['Suen, C.', 2],
            ['Sun, S.', 1],
            ['Guest, J.', 11],
            ['Gust, D.', 12],
          )
        : undefined,
    );
    for (const [queryText, expected] of [
      ['Bauer', ['Bauer, A.']],
      ['Baur', ['Baur, H.']],
      ['Xu', ['Xu, Y.']],
      ['Xue', ['Xue, Z.']],
      ['Yu', ['Yu, H.']],
      ['Yue', ['Yue, L.']],
      ['Cho', ['Cho, M.']],
      ['Choe', ['Choe, W.']],
      ['Suen', ['Suen, C.']],
      ['Sun', ['Sun, S.']],
      ['Guest', ['Guest, J.']],
      ['Gust', ['Gust, D.']],
    ] as const) {
      const { data } = await list({ field: 'authors', query: queryText });
      expect(data.terms.map(({ term }) => term)).toEqual(expected);
    }
  });

  it('finds umlaut laboratory and author spellings through query on both surfaces', async () => {
    const zurich = await list({ field: 'laboratories', query: 'ETH Z\u00fcrich' });
    expect(zurich.data.terms.map(({ term }) => term)).toEqual(['ETH ZUERICH']);
    expect(tablesOf(zurich.text)[0]?.map(({ term }) => term)).toEqual(['ETH ZUERICH']);

    const muenster = await list({
      database: 'astromat',
      field: 'laboratories',
      query: 'M\u00fcnster',
    });
    expect(muenster.data.terms.map(({ term }) => term).toSorted()).toEqual([
      'UNIVERSITAET MUENSTER',
      'UNIVERSITY OF M\u00dcNSTER',
    ]);

    useDatabase((field) =>
      field === 'authors' ? vocabulary(['Woerner, G.', 23_019], ['Werner, R.', 54_760]) : undefined,
    );
    const woerner = await list({ field: 'authors', query: 'W\u00f6rner' });
    expect(woerner.data.terms.map(({ term }) => term)).toEqual(['Woerner, G.']);
    expect(tablesOf(woerner.text)[0]?.map(({ term }) => term)).toEqual(['Woerner, G.']);
  });

  it('adds the MORB subtype note grammatically in otherFilters on both surfaces', async () => {
    const { data, notices, text } = await list({
      database: 'petdb',
      field: 'sample_types',
      query: 'N-MORB',
    });
    expect(data.terms).toEqual([]);
    const expected =
      'For N-MORB, set sample_types to basalt and tectonic_settings to mid-ocean ridge. PetDB does not record MORB subtypes; separate them by La/Sm with variables La and Sm in rockchem_build_sample_table.';
    expect(notices).toEqual([
      'No sample_types name contains N-MORB. Try one word or a broader term.',
      expected,
    ]);
    expect(text).toContain(expected);
  });

  it('lists Astromat mare basalt targets and emits the KREEP notice when used as a filter', async () => {
    const listed = await list({
      database: 'astromat',
      field: 'sample_types',
      query: 'mare basalt',
    });
    expect(named(listed.data)).toEqual([
      ['LUNAR > BASALT', 138_825],
      ['METEORITE > Achondrite (Differentiated) > Lunar > Lunar (basalt)', 34_611],
    ]);
    expect(tablesOf(listed.text)[0]?.map(({ path }) => path)).toEqual([
      'LUNAR > BASALT',
      'METEORITE > Achondrite (Differentiated) > Lunar > Lunar (basalt)',
    ]);

    useDatabase((field, { taxons }) =>
      field === 'variables' && taxons ? vocabulary(['SiO2', 500]) : undefined,
    );
    const filtered = await list({
      database: 'astromat',
      field: 'variables',
      sample_types: ['mare basalt'],
    });
    expect(filtered.notices.some((note) => note.includes('KREEP BASALT'))).toBe(true);
    expect(filtered.text).toContain('KREEP BASALT');

    const lunar = await list({
      database: 'astromat',
      field: 'variables',
      sample_types: ['lunar basalt'],
    });
    expect(lunar.notices.some((note) => note.includes('KREEP BASALT'))).toBe(false);
  });
});

describe('entries that stand for no name', () => {
  it.each([
    ['petdb', 'expeditions', 'nr', 3_938_469, 'expedition'],
    ['petdb', 'laboratories', 'UNKNOWN', 1_054_701, 'laboratory'],
    ['astromat', 'laboratories', 'UNKNOWN', 809_197, 'laboratory'],
  ])('are not listed on %s among %s', async (database, field, placeholder, values, what) => {
    const { data, notices } = await list({ database, field, limit: 2_000 });
    expect(data.terms.map(({ term }) => term)).not.toContain(placeholder);
    expect(notices.at(-1)).toMatch(new RegExp(`${values} values have no ${what} on record`));
  });

  it('leave an empty list that says why, when nothing else is there', async () => {
    useDatabase((_field, { geoFeatures }) =>
      geoFeatures ? vocabulary(['UNKNOWN', 40], ['Unknown ', 2]) : undefined,
    );
    const { data, notices } = await list({ field: 'laboratories', features: ['Loihi'] });
    expect(data).toMatchObject({ terms: [], total: 0 });
    // There is data, so the filters aren't what is wrong.
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/42 values have no laboratory on record/);
  });

  it('are not mentioned when a query finds no name', async () => {
    const { data, notices } = await list({ field: 'expeditions', query: 'zzqx' });
    expect(data.terms).toEqual([]);
    expect(notices).toEqual(['No expeditions name contains zzqx. Try one word or a broader term.']);
  });

  it('are no matter for the names of other fields', async () => {
    const { data, notices } = await list({
      field: 'sample_types',
      query: 'igneous volcanic ultramafic unknown',
    });
    // PetDB files 1,640 values under a rock type of this name, and the filter takes it.
    expect(named(data)).toEqual([['igneous > volcanic > ultramafic > UNKNOWN', 1_640]]);
    expect(notices).toEqual([APPROXIMATE]);
  });
});

describe('field databases', () => {
  const PETDB = {
    name: 'petdb',
    status: 'ready',
    analyses: 772_804,
    publications: 3_897,
    values: expect.any(Number),
    url: 'https://earthchem.org/petdb',
    unsupported_filters: ['components'],
  };

  it('describes both, each with the totals it gives itself', async () => {
    const { data, notices } = await list({ field: 'databases' });
    expect(data).toMatchObject({ terms: [], total: 2 });
    expect(data.databases).toMatchObject([
      PETDB,
      {
        name: 'astromat',
        status: 'ready',
        samples: 9_157,
        publications: 5_303,
        url: 'https://www.astromat.org',
        unsupported_filters: ['tectonic_settings', 'bbox', 'near', 'polygon'],
      },
    ]);
    const [petdb, astromat] = data.databases ?? [];
    // Neither gives the other's total, and none is made up.
    expect(petdb).not.toHaveProperty('samples');
    expect(astromat).not.toHaveProperty('analyses');
    expect(Math.round((petdb?.values ?? 0) / 1e4)).toBe(735);
    expect(Math.round((astromat?.values ?? 0) / 1e4)).toBe(259);
    for (const database of data.databases ?? []) {
      for (const said of ['title', 'coverage', 'strengths', 'gaps', 'citation'] as const) {
        expect(database[said]).not.toBe('');
      }
    }
    expect(notices).toEqual([]);
    expect(data.field).toBe('databases');
    expect(data.resolved).toBeUndefined();
    expect(sentTo(network).map(([route]) => route)).toEqual(['/metrics', '/metrics']);
  });

  it.each([
    ['fails', () => status(500)],
    ['is down', () => status(503)],
    ['never answers', () => hangs],
    ['asks for fewer requests', () => status(429)],
  ])('still describes the other when one %s', async (_how, answer) => {
    const { network: fake } = installFakeDatabase({
      other: ({ url }) => (url.hostname.includes('astromat') ? answer() : undefined),
    });
    network = fake;
    const { data, seen } = await list({ field: 'databases' });
    const [petdb, astromat] = data.databases ?? [];
    expect(petdb).toMatchObject(PETDB);
    expect(astromat).toMatchObject({ name: 'astromat', status: 'unavailable', title: 'Astromat' });
    for (const total of ['analyses', 'publications', 'samples', 'values']) {
      expect(astromat).not.toHaveProperty(total);
    }
    expect(astromat?.unsupported_filters).toContain('bbox');
    expect(seen).toContain('unavailable');
  });

  it('uses no other input and says so when there is one', async () => {
    const unused = /query and the filters were not used/;
    for (const extra of [
      { query: 'iron' },
      { features: ['Nowhere at all'] },
      { material: 'glass' },
      { year_from: 2_000 },
      { variables: ['MgO'] },
    ]) {
      const { data, notices } = await list({ field: 'databases', ...extra });
      expect(data.total).toBe(2);
      expect(notices).toEqual([expect.stringMatching(unused)]);
    }
    // Choosing a database isn't a filter, and blanks are nothing.
    const { notices } = await list({
      field: 'databases',
      database: 'astromat',
      query: ' ',
      features: [''],
    });
    expect(notices).toEqual([]);
  });
});

describe('pages', () => {
  it('hold every name once', async () => {
    const seen: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data }: { data: Listing } = await list({ field: 'variables', limit: 200, offset });
      seen.push(...data.terms.map(({ groups, term }) => `${groups}:${term}`));
      expect(data.total).toBe(626);
      offset = data.next_offset;
    }
    expect(seen).toHaveLength(626);
    expect(new Set(seen).size).toBe(626);
    // The vocabulary was read once.
    expect(sentTo(network)).toHaveLength(1);
  });

  it('end without a next_offset, also on a full last page', async () => {
    const full = await list({ field: 'tectonic_settings', limit: 14, offset: 14 });
    expect(full.data.terms).toHaveLength(14);
    expect(full.data).not.toHaveProperty('next_offset');
    const before = await list({ field: 'tectonic_settings', limit: 14, offset: 13 });
    expect(before.data.next_offset).toBe(27);
  });

  it.each([28, 5_000])('are empty from offset %i of 28, and say so', async (offset) => {
    const { data, notices } = await list({ field: 'tectonic_settings', offset });
    expect(data).toMatchObject({ terms: [], total: 28 });
    expect(data).not.toHaveProperty('next_offset');
    expect(notices).toEqual([
      `offset ${offset} is past the last of 28 rows. Use a smaller offset.`,
    ]);
  });

  describe('of a long list', () => {
    // A page at the old limit still needs an offset for these names.
    const LABORATORIES = 2_300;
    beforeEach(() => {
      useDatabase((field) =>
        field === 'laboratories'
          ? vocabulary(
              ...Array.from({ length: LABORATORIES }, (_, i) => [`LAB ${i}`, i + 1] as const),
            )
          : undefined,
      );
    });

    it('hold 25 names by default, and the caller’s number including 2,000', async () => {
      expect((await list({ field: 'laboratories' })).data.terms).toHaveLength(25);
      const most = await list({ field: 'laboratories', limit: 2_000 });
      expect(most.data.terms).toHaveLength(2_000);
      expect(most.data).toMatchObject({ total: LABORATORIES, next_offset: 2_000 });
      expect(most.notices).toEqual([APPROXIMATE]);
    });

    it('serves all the names at 9,999 and reports a clamp only above that', async () => {
      const at = await list({ field: 'laboratories', limit: 9_999 });
      expect(at.data.terms).toHaveLength(LABORATORIES);
      expect(at.data.next_offset).toBeUndefined();
      expect(at.notices).toEqual([APPROXIMATE]);
      const { data, notices } = await list({ field: 'laboratories', limit: 10_000 });
      expect(data.terms).toEqual(at.data.terms);
      expect(data.next_offset).toBeUndefined();
      expect(notices).toHaveLength(2);
      for (const said of ['limit', '10000', '9999']) expect(notices[0]).toContain(said);
    });
  });

  it.each([
    ['limit', 0],
    ['limit', -1],
    ['limit', 2.5],
    ['limit', 'ten'],
    ['offset', -1],
    ['offset', 0.5],
  ])('refuse the %s %s', async (name, value) => {
    const failure = await fail({ field: 'variables', [name]: value });
    expect(failure).toMatchObject({ code: InvalidParams, data: { reason: 'invalid_arguments' } });
    expect(failure.text).toContain(name);
    expect(sentTo(network)).toEqual([]);
  });
});

describe('inputs as clients send them', () => {
  it('blanks are unset', async () => {
    const blank = await list({
      field: 'variables',
      database: '',
      query: '  ',
      sample_types: [],
      features: [''],
      minerals: ' ',
      samples: ['', ' '],
      bbox: '',
      near: '',
      polygon: [],
      publication: '',
      material: '',
      year_from: '',
      variables: [],
      limit: '',
      offset: '',
    });
    const bare = await list({ field: 'variables' });
    expect(blank.data).toEqual(bare.data);
    expect(sentTo(network)).toHaveLength(1);
  });

  it('a field is needed, and one of those there are', async () => {
    for (const field of [undefined, '', ' ', 'rocks', 'publication_titles']) {
      const failure = await fail(field === undefined ? {} : { field });
      expect(failure).toMatchObject({ code: InvalidParams });
      expect(failure.text).toContain('field');
      expect(failure.text).toContain('sample_types');
    }
    expect(sentTo(network)).toEqual([]);
  });

  it.each([
    ['one name without brackets', { features: 'Loihi' }],
    ['a list as text', { features: '["Loihi"]' }],
    ['places', { places: ['Loihi'] }],
    ['locations', { locations: ['Loihi'] }],
  ])('%s is the features filter', async (_what, input) => {
    const { data } = await list({ field: 'sample_types', ...input });
    expect(data.resolved?.filters).toEqual([
      {
        filter: 'features',
        input: 'Loihi',
        terms: ['OCEAN_ISLAND > LOIHI', 'SEAMOUNT > LOIHI'],
      },
    ]);
  });

  it.each([
    ['rock_types', ['harzburgite'], 'sample_types'],
    ['taxons', 'harzburgite', 'sample_types'],
    ['doi', 5_072, 'publication'],
    ['doi', 'citation 5072', 'publication'],
  ])('%s %j is the filter %s', async (alias, value, filter) => {
    const { data } = await list({ field: 'features', [alias]: value });
    expect(data.resolved?.filters.map((echo) => echo.filter)).toEqual([filter]);
  });

  it('numbers as text are numbers, and variables may share one text', async () => {
    const { data } = await list({
      field: 'sample_types',
      variables: 'MgO, TiO2',
      year_from: '2000',
      year_to: '2000',
      limit: '3',
      offset: '1',
    });
    expect(data.terms).toHaveLength(3);
    expect(data.next_offset).toBe(4);
    expect(data.resolved?.variables.map(({ code }) => code)).toEqual(['MgO', 'TiO2']);
    expect(sentTo(network).at(-1)?.[1]).toEqual({
      publicationYears: '2000||2000',
      variables: 'MAJ::[MgO]||MAJ::[TiO2]',
    });
  });
});

describe('failures', () => {
  it('unknown_term names the nearest names', async () => {
    const failure = await fail({ field: 'variables', sample_types: ['hartzburgite', 'basalt'] });
    expectFailure(failure, {
      code: NotFound,
      hint: RECOVERY.unknown_term,
      reason: 'unknown_term',
    });
    const { candidates, field, input } = failure.data as unknown as {
      candidates: { term: string }[];
      field: string;
      input: string;
    };
    expect({ field, input }).toEqual({ field: 'sample_types', input: 'hartzburgite' });
    expect(candidates.map(({ term }) => term)).toContain('HARZBURGITE');
    expect(candidates.length).toBeLessThanOrEqual(5);
    for (const { term } of candidates) expect(failure.text).toContain(term);
    // Only the vocabulary was read.
    expect(sentTo(network)).toEqual([['/vocabularies/taxons', {}]]);
  });

  it('ambiguous_term lists every candidate with its path', async () => {
    const failure = await fail({ field: 'variables', features: ['Antarctic'] });
    expectFailure(failure, {
      code: ValidationError,
      hint: RECOVERY.ambiguous_term,
      reason: 'ambiguous_term',
    });
    const { candidates } = failure.data as unknown as {
      candidates: { approx_values: number; path: string; term: string }[];
    };
    expect(candidates).toContainEqual({
      approx_values: 1_479,
      path: 'CRATON > EAST ANTARCTIC',
      term: 'EAST ANTARCTIC',
    });
    expect(candidates.length).toBeGreaterThan(3);
    expect(candidates.length).toBeLessThanOrEqual(25);
    for (const { approx_values, path } of candidates) {
      expect(failure.text).toContain(path);
      expect(failure.text).toContain(String(approx_values));
    }
  });

  it.each([
    ['a field it has no names for', { field: 'components' }, 'components'],
    [
      'a field it has no names for',
      { database: 'astromat', field: 'tectonic_settings' },
      'tectonic_settings',
    ],
    ['material component', { field: 'variables', material: 'component' }, 'components'],
    ['components', { field: 'variables', components: ['chondrule'] }, 'components'],
    [
      'a setting',
      { database: 'astromat', field: 'variables', tectonic_settings: ['seamount'] },
      'tectonic_settings',
    ],
    [
      'a box',
      {
        database: 'astromat',
        field: 'variables',
        bbox: { west: 0, south: 0, east: 1, north: 1 },
      },
      'bbox',
    ],
    [
      'a circle',
      {
        database: 'astromat',
        field: 'variables',
        near: { latitude: 0, longitude: 0, radius_km: 10 },
      },
      'near',
    ],
  ])('unsupported_filter for %s', async (_what, input, filter) => {
    const failure = await fail(input);
    expectFailure(failure, {
      code: ValidationError,
      hint: RECOVERY.unsupported_filter,
      reason: 'unsupported_filter',
    });
    expect(failure.data).toMatchObject({ field: filter });
    expect(sentTo(network)).toEqual([]);
  });

  it('unsupported_filter for a variable that cannot be sent', async () => {
    const failure = await fail({ field: 'sample_types', variables: ['FO[EM]'] });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Leave out FO[EM], or read it with rockchem_search_analyses.',
      reason: 'unsupported_filter',
    });
  });

  it.each([
    [
      'two areas',
      {
        bbox: { west: 0, south: 0, east: 1, north: 1 },
        near: { latitude: 0, longitude: 0, radius_km: 10 },
      },
      ['bbox', 'near'],
    ],
    ['minerals of rock', { minerals: ['olivine'], material: 'rock' }, ['minerals', 'material']],
    [
      'minerals and components',
      { minerals: ['olivine'], components: ['chondrule'] },
      ['minerals', 'components'],
    ],
    ['years the wrong way round', { year_from: 2_010, year_to: 2_000 }, ['year_from', 'year_to']],
  ])('conflicting_filters for %s', async (_what, input, fields) => {
    const failure = await fail({ field: 'variables', ...input });
    expectFailure(failure, {
      code: ValidationError,
      hint: RECOVERY.conflicting_filters,
      reason: 'conflicting_filters',
    });
    expect(failure.data).toMatchObject({ fields });
    for (const field of fields) expect(failure.message).toContain(field);
    expect(sentTo(network)).toEqual([]);
  });

  it.each([
    ['a box upside down', { bbox: { west: 0, south: 10, east: 1, north: -10 } }],
    [
      'a polygon of two points',
      {
        polygon: [
          [0, 0],
          [1, 1],
          [0, 0],
        ],
      },
    ],
    [
      'a polygon around a pole',
      {
        polygon: [
          [0, 80],
          [120, 80],
          [-120, 80],
        ],
      },
    ],
  ])('invalid_area for %s', async (_what, area) => {
    const failure = await fail({ field: 'variables', ...area });
    expectFailure(failure, {
      code: ValidationError,
      hint: RECOVERY.invalid_area,
      reason: 'invalid_area',
    });
    expect(sentTo(network)).toEqual([]);
  });

  it('too_many_variables counts them after groups are expanded', async () => {
    const elements = 'Ni Cr V Sc Co Cu Zn Ga Rb Sr Y Zr Nb Ba Hf Ta Th U'.split(' ');
    const failure = await fail({
      field: 'sample_types',
      // 14 + 10 + 18.
      variables: ['REE', 'major oxides', ...elements],
    });
    expectFailure(failure, {
      code: ValidationError,
      hint: RECOVERY.too_many_variables,
      reason: 'too_many_variables',
    });
    expect(failure.message).toContain('42');
    expect(failure.message).toContain('40');
  });

  it('upstream_busy says how long to wait', async () => {
    useDatabase(() => status(429, { 'retry-after': '7' }));
    const failure = await fail({ field: 'variables' });
    expectFailure(failure, {
      code: RateLimited,
      hint: RECOVERY.upstream_busy,
      reason: 'upstream_busy',
    });
    expect(failure.data).toMatchObject({ retryable: true, retryAfter: 7 });
    expect(failure.message).toContain('7 seconds');
    // Asked twice at most.
    expect(sentTo(network)).toHaveLength(2);
  });

  it('upstream_busy when too many calls wait at once', async () => {
    // Made up: 60 callers with a filter of their own each, on a queue of one request a second.
    const calls = Array.from({ length: 60 }, (_, index) =>
      watch(() =>
        import('@cyanheads/mcp-ts-core/testing').then(({ runToolContract }) =>
          runToolContract(listTerms, {
            field: 'variables',
            publication: String(index + 1),
          } as never),
        ),
      ),
    );
    await vi.runAllTimersAsync();
    const outcomes = await Promise.all(calls.map(({ outcome }) => outcome));
    const failed = outcomes.flatMap(({ value }) => (value?.isError ? [value] : []));
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.length).toBeLessThan(60);
    for (const { structuredContent } of failed) {
      expect(structuredContent).toMatchObject({
        error: {
          code: RateLimited,
          data: { reason: 'upstream_busy', retryAfter: expect.any(Number) },
        },
      });
    }
    // A call that was turned away never reached the database.
    expect(sentTo(network)).toHaveLength(60 - failed.length);
  });

  it.each([
    ['a server error', () => status(500), ServiceUnavailable],
    ['a gateway that is down', () => status(503), ServiceUnavailable],
    ['no answer', () => hangs, Timeout],
  ])('%s fails the call and starts nothing more', async (_what, answer, code) => {
    useDatabase(() => answer());
    const failure = await fail({ field: 'variables' });
    expect(failure.code).toBe(code);
    expect(failure.message).toMatch(/petdb|earthchem\.org/);
    const sent = sentTo(network).length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sentTo(network)).toHaveLength(sent);
    expect(sent).toBeLessThanOrEqual(2);
  });

  it('a cancelled call ends at once and leaves nothing running', async () => {
    const signals: AbortSignal[] = [];
    useDatabase(() => holds(signals));
    const failure = await fail({ field: 'variables', features: ['Loihi'] }, leavesAfter(100));
    expect(failure.code).toBe(RequestCancelled);
    expect(failure.text).toContain('The caller has gone.');
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(Date.now() - STARTED_AT).toBe(100);
  });
});

it('writes names that are Markdown so that they read back', async () => {
  const names = ['A | B', '*x* _y_', '[z](https://example.com)', '# lab', '<b>c</b>', '1. first'];
  useDatabase((field) =>
    field === 'laboratories'
      ? vocabulary(...names.map((name, index) => [name, 100 - index] as const))
      : undefined,
  );
  const { data, text } = await list({ field: 'laboratories' });
  expect(data.terms.map(({ term }) => term)).toEqual(names);
  expect(tablesOf(text)[0]?.map(({ term }) => term)).toEqual(names);
});

describe('unsafe authors and PetDB comma laboratories (#2 and #3)', () => {
  it('routes Astromat brace author through citation= instead of sending authors=', async () => {
    const wankeRow = {
      citationId: 'cit-5663',
      citationNum: 5_663,
      citationCode: 'WANKE, 1975',
      citationTitle: 'Lunar paper',
      citationPublicationYear: 1_975,
      citationIdentifiers: [],
      citationAuthors: [
        { sequence: 1, familyName: 'w{a}nke', fullName: 'w{a}nke, h.', givenName: 'H' },
      ],
      methods: [],
    };
    disposeDatabaseSources();
    initDatabaseSources();
    network = installFakeDatabase({
      other: ({ parameters, url }) => {
        if (url.pathname.endsWith('/citations')) {
          return json({
            status: 'success',
            data: parameters.analysisTypes === 'rock' ? [wankeRow] : [],
          });
        }
        if (url.pathname.endsWith('/vocabularies/variables') && parameters.citation) {
          return json({
            status: 'success',
            data: [{ name: 'MAJ', docCount: 9, subValues: [{ name: 'MgO', docCount: 9 }] }],
          });
        }
        return;
      },
    }).network;

    const { data, text } = await list({
      database: 'astromat',
      field: 'variables',
      authors: ['Wänke, H.'],
    });
    expect(data.terms).toEqual([
      { term: 'MgO', label: 'magnesium oxide', approx_values: 9, groups: ['MAJ'] },
    ]);
    expect(text).toContain('MgO');
    const [, scoped = {}] = sentTo(network).at(-1) ?? [];
    expect(scoped).toEqual({ citation: 'citationNum::[5663]' });
  });

  it('drops derived authorCitations when listing field authors on PetDB', async () => {
    const { data } = await list({
      field: 'authors',
      authors: ['White, W. M.'],
      features: ['Loihi'],
    });
    expect(data.total).toBeGreaterThan(0);
    const authorRequests = sentTo(network).filter(([route]) => route === '/vocabularies/authors');
    expect(authorRequests.at(-1)?.[1]).toEqual({
      geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]',
    });
  });

  it('fails as unsupported_filter for PetDB comma laboratories and too_broad over 400 author citations', async () => {
    const labErr = await refuse(listTerms, {
      field: 'variables',
      laboratories: ['CEREGE, Université Aix-Marseille III'],
    });
    expectFailure(labErr, {
      code: ValidationError,
      reason: 'unsupported_filter',
      hint: 'Leave out this laboratory when counting terms, or read its analyses with rockchem_search_analyses or rockchem_summarize_values beside another narrowing filter.',
    });

    const rows = Array.from({ length: 401 }, (_, i) => ({
      citationId: `cit-${i + 1}`,
      citationNum: i + 1,
      citationCode: `WHITE, ${1970 + (i % 40)}`,
      citationTitle: `Paper ${i + 1}`,
      citationPublicationYear: 1_970 + (i % 40),
      citationIdentifiers: [],
      citationAuthors: [
        { sequence: 1, familyName: 'White', fullName: 'white, w. m.', givenName: 'W M' },
      ],
      methods: [],
    }));
    disposeDatabaseSources();
    initDatabaseSources();
    network = installFakeDatabase({
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/citations')
          ? json({ status: 'success', data: parameters.analysisTypes === 'rock' ? rows : [] })
          : undefined,
    }).network;

    const broadErr = await refuse(listTerms, { field: 'variables', authors: ['White, W. M.'] });
    expectFailure(broadErr, {
      code: ValidationError,
      reason: 'too_broad',
      hint: 'Add author initials, fewer authors, or a year_from/year_to range to narrow the papers to 400 or fewer.',
    });
  });
});

describe('methods field and filter (#9)', () => {
  it('lists PetDB methods without UNKNOWN/Unknown, emits unnamedValues notice, and skips /citations when query is unset', async () => {
    const answer = await list({ field: 'methods', limit: 5 });
    expect(answer.data.total).toBe(101);
    expect(answer.data.terms.map(({ term }) => term)).not.toContain('UNKNOWN');
    expect(answer.data.terms.map(({ term }) => term)).not.toContain('Unknown');
    expect(answer.data.terms[0]?.term).toBe('ELECTRON MICROPROBE');
    expect(answer.notices).toContain(
      'About 193002 values have no method on record, so no name listed here covers them.',
    );
    expect(sentTo(network).map(([route]) => route)).toEqual(['/vocabularies/methods']);
    expect(answer.text).toContain('ELECTRON MICROPROBE');
    expect(answer.text).not.toContain('UNKNOWN');
  });

  it('matches PetDB method codes such as query "TIMS" while keeping UNKNOWN hidden', async () => {
    const methodRows = [
      {
        citationId: 'cit-tims',
        citationNum: 1,
        citationCode: 'PETERS, 2025',
        citationTitle: 'TIMS Paper',
        citationPublicationYear: 2_025,
        citationIdentifiers: [],
        citationAuthors: [],
        methods: [
          { methodCode: 'TIMS', methodName: 'THERMAL IONIZATION MASS SPECTROMETRY' },
          {
            methodCode: 'TIMS-ID',
            methodName: 'THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION',
          },
          { methodCode: 'NTIMS', methodName: 'NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY' },
          {
            methodCode: 'NTIMS-ID',
            methodName: 'NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION',
          },
          { methodCode: 'Unknown', methodName: 'UNKNOWN' },
        ],
      },
    ];
    disposeDatabaseSources();
    initDatabaseSources();
    network = installFakeDatabase({
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/citations')
          ? json({
              status: 'success',
              data: parameters.analysisTypes === 'rock' ? methodRows : [],
            })
          : undefined,
    }).network;

    const answer = await list({ field: 'methods', query: 'TIMS' });
    expect(answer.data.terms.map(({ term }) => term)).toEqual([
      'THERMAL IONIZATION MASS SPECTROMETRY',
      'THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION',
      'NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY',
      'NEGATIVE THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION',
    ]);
    expect(answer.notices).toContain(
      'About 193002 values have no method on record, so no name listed here covers them.',
    );
    expect(answer.text).toContain('THERMAL IONIZATION MASS SPECTROMETRY');
    expect(answer.text).not.toContain('UNKNOWN');
  });

  it('scopes PetDB variable counts by methods and refuses Astromat field methods or Astromat methods scope', async () => {
    useDatabase((field, { methods }) =>
      field === 'variables' && methods
        ? json({
            status: 'success',
            data: [{ name: 'IR', docCount: 12, subValues: [{ name: 'Sr87_Sr86', docCount: 12 }] }],
          })
        : undefined,
    );
    const scoped = await list({
      field: 'variables',
      methods: ['ELECTRON MICROPROBE'],
    });
    expect(scoped.data.terms).toEqual([
      expect.objectContaining({ term: 'Sr87_Sr86', approx_values: 12 }),
    ]);
    expect(sentTo(network).at(-1)).toEqual([
      '/vocabularies/variables',
      { methods: 'ELECTRON MICROPROBE' },
    ]);

    const astroListErr = await refuse(listTerms, { database: 'astromat', field: 'methods' });
    expectFailure(astroListErr, {
      code: ValidationError,
      reason: 'unsupported_filter',
      hint: 'Filter astromat searches by method code or name (such as "EMP" or "TIMS") beside another narrowing filter, or list method names on database petdb.',
    });

    const astroScopeErr = await refuse(listTerms, {
      database: 'astromat',
      field: 'variables',
      methods: ['EMP'],
    });
    expectFailure(astroScopeErr, {
      code: ValidationError,
      reason: 'unsupported_filter',
      hint: 'Leave out methods when counting terms on astromat, or filter analyses with rockchem_search_analyses or rockchem_summarize_values beside another narrowing filter.',
    });
  });

  it('rejects unsupported fields before resolving filters with zero upstream requests', async () => {
    const cases: readonly (readonly [Arguments, string])[] = [
      [{ database: 'astromat', field: 'methods', methods: ['EMP'] }, 'methods'],
      [{ database: 'petdb', field: 'components', features: ['Iceland'] }, 'components'],
      [
        { database: 'astromat', field: 'tectonic_settings', features: ['Australia'] },
        'tectonic_settings',
      ],
    ];
    for (const [input, field] of cases) {
      disposeDatabaseSources();
      initDatabaseSources();
      useDatabase();
      const failure = await fail(input);
      expect(failure.code).toBe(ValidationError);
      expect(failure.data).toMatchObject({ reason: 'unsupported_filter', field });
      expect(sentTo(network)).toEqual([]);
    }
  });
});

describe('HTML character references in listed terms and filter resolution (#42)', () => {
  it('decodes delĽangelo, L. N. on both surfaces across decoded, unaccented, and raw queries', async () => {
    for (const queryText of ['angelo', 'dellangelo', 'del\u013dangelo', 'del&#317;angelo']) {
      const { data, text } = await list({ field: 'authors', query: queryText });
      expect(data.terms).toEqual([{ approx_values: 62, term: 'del\u013dangelo, L. N.' }]);
      expect(tablesOf(text)[0]?.map(({ term }) => term)).toEqual(['del\u013dangelo, L. N.']);
      const [, resultsSection = ''] = text.split('**Names:**');
      expect(resultsSection).not.toContain('&#317;');
    }
  });

  it('decodes nested paths on both surfaces while keeping literal angle brackets, bare &, and LaTeX intact', async () => {
    useDatabase((field) => {
      if (field === 'geoFeatures') {
        return json({
          status: 'success',
          data: [
            {
              name: 'ARC &AMP; BACKARC',
              docCount: 25,
              subValues: [{ name: 'DEPTH &GT;2000M', docCount: 15 }],
            },
          ],
        });
      }
      if (field === 'laboratories') {
        return vocabulary(['TEXAS A&M UNIVERSITY', 40], ['LAB &LT;TEST&GT;', 12]);
      }
      if (field === 'authors') {
        return vocabulary(['borgstr{o}m, L. H.', 30], ['del&#317;angelo, L. N.', 62]);
      }
      return;
    });

    const features = await list({ field: 'features', query: '2000m' });
    expect(features.data.terms).toEqual([
      {
        approx_values: 15,
        path: 'ARC & BACKARC > DEPTH >2000M',
        term: 'DEPTH >2000M',
      },
    ]);
    expect(tablesOf(features.text)[0]?.[0]).toMatchObject({
      path: 'ARC & BACKARC > DEPTH >2000M',
      term: 'DEPTH >2000M',
    });

    // Offset past end on entity-bearing list emits pastTheEnd notice cleanly.
    const pastEnd = await list({ field: 'features', query: '2000m', offset: 5 });
    expect(pastEnd.data.terms).toEqual([]);
    expect(pastEnd.data.total).toBe(1);
    expect(pastEnd.notices).toContain('offset 5 is past the last of 1 rows. Use a smaller offset.');

    // Bare &, LaTeX braces, and literal < / > stay untouched.
    const labs = await list({ field: 'laboratories' });
    expect(labs.data.terms.map(({ term }) => term)).toEqual(['TEXAS A&M UNIVERSITY', 'LAB <TEST>']);
    const authors = await list({ field: 'authors' });
    expect(authors.data.terms.map(({ term }) => term)).toEqual([
      'del\u013dangelo, L. N.',
      'borgstr{o}m, L. H.',
    ]);

    const astromatTaxons = await list({
      database: 'astromat',
      field: 'sample_types',
      query: '<1 MM',
    });
    expect(astromatTaxons.data.terms.map(({ path }) => path)).toContain('LUNAR > Soil > <1 MM');
    expect(astromatTaxons.data.terms.map(({ term }) => term)).toContain('<1 MM');
  });

  it('emits decoded terms in resolved and error candidates on both surfaces', async () => {
    useDatabase((field) => {
      if (field === 'geoFeatures') {
        return json({
          status: 'success',
          data: [
            {
              name: 'ARC &AMP; BACKARC',
              docCount: 25,
              subValues: [
                { name: 'RIDGE &LT;10KM', docCount: 15 },
                { name: 'RIDGE &GT;10KM', docCount: 10 },
              ],
            },
          ],
        });
      }
      return;
    });

    const failure = await fail({ field: 'variables', features: ['ridge'] });
    expectFailure(failure, {
      code: ValidationError,
      hint: RECOVERY.ambiguous_term,
      reason: 'ambiguous_term',
    });
    expect(failure.data?.candidates).toEqual([
      { approx_values: 15, path: 'ARC & BACKARC > RIDGE <10KM', term: 'RIDGE <10KM' },
      { approx_values: 10, path: 'ARC & BACKARC > RIDGE >10KM', term: 'RIDGE >10KM' },
    ]);
    expect(failure.text).toContain('ARC & BACKARC > RIDGE <10KM');
    expect(failure.text).not.toContain('&LT;');

    const resolved = await list({
      field: 'variables',
      features: ['ARC & BACKARC > RIDGE <10KM'],
    });
    expect(resolved.data.resolved?.filters).toEqual([
      {
        filter: 'features',
        input: 'ARC & BACKARC > RIDGE <10KM',
        terms: ['ARC & BACKARC > RIDGE <10KM'],
      },
    ]);
    expect(resolved.text).toContain('ARC & BACKARC > RIDGE <10KM');
    expect(resolved.text).not.toContain('&LT;');
  });
});

describe('unknown citation number and database-aware publication recovery (#37 and #38)', () => {
  const PETDB_PUB_HINT =
    'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.';
  const ASTROMAT_PUB_HINT =
    "Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on Earth's rocks are in database petdb.";

  it.each(['999999', 'citation 999999', '0999999', '#999999'])(
    'probes /search/results on empty vocabulary list and throws unknown_term preserving %j',
    async (publication) => {
      useDatabase((field, filters) => {
        if (field === 'variables' && filters.citation) return vocabulary();
        if (field === 'results') return json(recordedText('petdb-search-empty'));
        return;
      });
      const failure = await fail({ field: 'variables', publication });
      expectFailure(failure, {
        code: NotFound,
        hint: PETDB_PUB_HINT,
        reason: 'unknown_term',
      });
      expect(failure.data).toMatchObject({ field: 'publication', input: publication });
      expect(sentTo(network)).toEqual([
        ['/vocabularies/variables', { citation: 'citationNum::[999999]' }],
        ['/search/results', { citation: 'citationNum::[999999]' }],
      ]);
      const probe = network.requests.find(({ url }) => url.pathname === '/v5/search/results');
      expect(probe?.parameters.size).toBe('1');
      expect(sentTo(network).some(([route]) => route === '/citations')).toBe(false);
    },
  );

  it('throws database-aware unknown_term on Astromat and keeps empty for Astromat 2764 expeditions and PetDB 1307 inclusion', async () => {
    useDatabase((field, filters) => {
      if (field === 'variables' && filters.citation) return vocabulary();
      if (field === 'expeditions' && filters.citation) return vocabulary();
      if (field === 'results') {
        if (filters.citation === 'citationNum::[2764]') {
          return json(recordedText('astromat-search-citation-2764'));
        }
        if (filters.citation === 'citationNum::[1307]') {
          return json(recordedText('petdb-search-citation-1307'));
        }
        return json(recordedText('astromat-search-empty'));
      }
      return;
    });

    const missing = await fail({
      database: 'astromat',
      field: 'variables',
      publication: '999999',
    });
    expectFailure(missing, {
      code: NotFound,
      hint: ASTROMAT_PUB_HINT,
      reason: 'unknown_term',
    });

    // Astromat 2764 is absent from /citations and has sampleExpedition: null, so field: expeditions
    // is empty even with publication as the sole filter — probe confirms it exists.
    const astro2764 = await list({
      database: 'astromat',
      field: 'expeditions',
      publication: '2764',
    });
    expect(astro2764.data).toMatchObject({ terms: [], total: 0 });
    expect(astro2764.notices).toEqual([NO_DATA]);
    expect(astro2764.seen).toContain(NO_DATA);

    const petdb1307 = await list({
      database: 'petdb',
      field: 'variables',
      material: 'inclusion',
      publication: '1307',
    });
    expect(petdb1307.data).toMatchObject({ terms: [], total: 0 });
    expect(petdb1307.notices).toEqual([NO_DATA]);
  });

  it('rejects unknown citation before loading /citations on field: methods with query', async () => {
    useDatabase((field, filters) => {
      if (field === 'methods' && filters.citation) return vocabulary();
      if (field === 'results') return json(recordedText('petdb-search-empty'));
      return;
    });
    const failure = await fail({ field: 'methods', query: 'EMP', publication: '999999' });
    expectFailure(failure, {
      code: NotFound,
      hint: PETDB_PUB_HINT,
      reason: 'unknown_term',
    });
    expect(sentTo(network).some(([route]) => route === '/citations')).toBe(false);
  });

  it('makes zero citation probes for field: databases, non-empty listed (query miss / placeholders / offset past end), discarded entries, DOI, or cached index', async () => {
    // 1. field: databases ignores publication completely (0 /search/results probes).
    const dbs = await list({ field: 'databases', publication: '999999' });
    expect(dbs.data.databases).toHaveLength(2);
    expect(sentTo(network).some(([route]) => route === '/search/results')).toBe(false);

    // 2. listed.length > 0 with query miss, placeholder-only list, and offset past end.
    useDatabase((field, filters) => {
      if (field === 'laboratories' && filters.citation) return vocabulary(['UNKNOWN', 5]);
      if (field === 'variables' && filters.citation) {
        return json({
          status: 'success',
          data: [{ name: 'MAJ', docCount: 12, subValues: [{ name: 'SiO2', docCount: 12 }] }],
        });
      }
      return;
    });
    const queryMiss = await list({ field: 'variables', publication: '999999', query: 'zzqx' });
    expect(queryMiss.data).toMatchObject({ terms: [], total: 0 });
    const placeholderOnly = await list({ field: 'laboratories', publication: '999999' });
    expect(placeholderOnly.data).toMatchObject({ terms: [], total: 0 });
    const pastEnd = await list({ field: 'variables', publication: '999999', offset: 10 });
    expect(pastEnd.data).toMatchObject({ terms: [], total: 1 });
    expect(sentTo(network).some(([route]) => route === '/search/results')).toBe(false);

    // 3. call.discarded.size > 0 skips probe.
    disposeDatabaseSources();
    initDatabaseSources();
    useDatabase((field, filters) => {
      if (field === 'variables' && filters.citation) {
        return json({ status: 'success', data: [null] });
      }
      return;
    });
    const discarded = await list({ field: 'variables', publication: '999999' });
    expect(discarded.data).toMatchObject({ terms: [], total: 0 });
    expect(sentTo(network).some(([route]) => route === '/search/results')).toBe(false);

    // 4. DOI-resolved empty list makes 0 probes and warms index so cached 6 makes 0 probes too.
    disposeDatabaseSources();
    initDatabaseSources();
    useDatabase((field, filters) => {
      if (field === 'variables' && filters.citation) return vocabulary();
      return;
    });
    const byDoi = await list({ field: 'variables', publication: '10.1029/JB086iB10p09469' });
    expect(byDoi.data).toMatchObject({ terms: [], total: 0 });
    expect(sentTo(network).some(([route]) => route === '/search/results')).toBe(false);

    const cached = await list({ field: 'variables', publication: '6' });
    expect(cached.data).toMatchObject({ terms: [], total: 0 });
    expect(cached.notices).toEqual([NO_DATA]);
    expect(sentTo(network).some(([route]) => route === '/search/results')).toBe(false);
  });

  it('degrades to empty result plus citationUnchecked notice on transient probe failure on both surfaces', async () => {
    useDatabase((field, filters) => {
      if (field === 'variables' && filters.citation) return vocabulary();
      if (field === 'results') return status(503);
      return;
    });
    const { data, notices, seen } = await list({ field: 'variables', publication: '999999' });
    const unchecked =
      'Could not check whether citation 999999 exists in this database, so this empty result may mean an unknown citation number.';
    expect(data).toMatchObject({ terms: [], total: 0 });
    expect(notices).toEqual([NO_DATA, unchecked]);
    expect(seen).toContain(unchecked);
  });

  it('rethrows caller cancellation during citation probe', async () => {
    const signals: AbortSignal[] = [];
    useDatabase((field, filters) => {
      if (field === 'variables' && filters.citation) return vocabulary();
      if (field === 'results') return holds(signals);
      return;
    });
    const failure = await fail({ field: 'variables', publication: '999999' }, leavesAfter(1_500));
    expect(failure.code).toBe(RequestCancelled);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('gives database-aware unknown_term recovery for unknown DOIs on both databases', async () => {
    const petdbDoi = await fail({ field: 'variables', publication: '10.1126/sciadv.adi7048' });
    expectFailure(petdbDoi, {
      code: NotFound,
      hint: PETDB_PUB_HINT,
      reason: 'unknown_term',
    });

    const astromatDoi = await fail({
      database: 'astromat',
      field: 'variables',
      publication: '10.1038/nature01704',
    });
    expectFailure(astromatDoi, {
      code: NotFound,
      hint: ASTROMAT_PUB_HINT,
      reason: 'unknown_term',
    });
  });
});

it('is declared as the design says', () => {
  expect(listTerms.annotations).toEqual({
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });
  const declared = Object.fromEntries(
    (listTerms.errors ?? []).map(({ code, reason, recovery }) => [reason, { code, recovery }]),
  );
  expect(declared).toEqual({
    limit_above_cap: {
      code: ValidationError,
      recovery: 'Lower the requested count to the stated maximum or less.',
    },
    unknown_term: { code: NotFound, recovery: RECOVERY.unknown_term },
    ambiguous_term: { code: ValidationError, recovery: RECOVERY.ambiguous_term },
    unsupported_filter: { code: ValidationError, recovery: RECOVERY.unsupported_filter },
    conflicting_filters: { code: ValidationError, recovery: RECOVERY.conflicting_filters },
    invalid_area: { code: ValidationError, recovery: RECOVERY.invalid_area },
    too_many_variables: { code: ValidationError, recovery: RECOVERY.too_many_variables },
    too_broad: {
      code: ValidationError,
      recovery:
        'Add author initials, fewer authors, or a year_from/year_to range to narrow the papers to 400 or fewer.',
    },
    upstream_busy: { code: RateLimited, recovery: RECOVERY.upstream_busy },
    upstream_unavailable: {
      code: ServiceUnavailable,
      recovery: RECOVERY.upstream_unavailable,
    },
    unsearchable_input: {
      code: ValidationError,
      recovery: 'Use the example for the indicated field or omit that filter.',
    },
  });
});
