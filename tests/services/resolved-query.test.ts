/**
 * @fileoverview The canonical key of a query, the filters it holds, and copies without some of them.
 * @module tests/services/resolved-query
 */

import { describe, expect, it } from 'vitest';
import {
  activeFilters,
  isNarrowed,
  nodePath,
  omitFilters,
  queryKey,
} from '@/services/resolved-query.js';
import type { ResolvedQuery } from '@/services/types.js';
import { node, query, term, variable } from '../helpers/builders.js';

const ICELAND = term('Iceland', ['COUNTRY', 'ICELAND'], ['OCEAN_ISLAND', 'ICELAND']);
const BASALT = term('basalt', ['igneous', 'volcanic', 'mafic', 'BASALT']);
const GABBRO = term('gabbro', ['igneous', 'plutonic', 'mafic', 'GABBRO']);

const FULL: ResolvedQuery = query({
  area: { kind: 'near', latitude: 46, longitude: -130, radiusKm: 50 },
  material: {
    kind: 'mineral',
    given: [term('olivine', ['mineral', 'OLIVINE'])],
    nodes: [node(['mineral', 'OLIVINE'])],
  },
  publications: [{ citationNumber: 6, input: '6' }],
  sampleName: 'ALV',
  samples: [{ id: 'abc', input: 'ALV1', names: ['ALV1'] }],
  terms: { features: [ICELAND], sample_types: [BASALT] },
  variables: [variable('MgO')],
  years: { from: 1990, to: 2000 },
});

it('writes a path the way the filters accept it', () => {
  expect(nodePath(node(['igneous', 'volcanic', 'mafic']))).toBe('igneous > volcanic > mafic');
  expect(nodePath(node(['APOLLO 15']))).toBe('APOLLO 15');
});

describe('two queries share a key', () => {
  it.each<[string, Partial<ResolvedQuery>, Partial<ResolvedQuery>]>([
    [
      'when the terms come in another order',
      { terms: { sample_types: [BASALT, GABBRO] } },
      { terms: { sample_types: [GABBRO, BASALT] } },
    ],
    [
      'when the caller spelled a term another way',
      { terms: { sample_types: [BASALT] } },
      { terms: { sample_types: [{ ...BASALT, input: 'Basalts' }] } },
    ],
    [
      'when one term selects what two do',
      { terms: { features: [ICELAND] } },
      {
        terms: {
          features: [
            term('COUNTRY > ICELAND', ['COUNTRY', 'ICELAND']),
            term('OCEAN_ISLAND > ICELAND', ['OCEAN_ISLAND', 'ICELAND']),
          ],
        },
      },
    ],
    [
      'when the filters were set in another order',
      { terms: { features: [ICELAND], sample_types: [BASALT] } },
      { terms: { sample_types: [BASALT], features: [ICELAND] } },
    ],
    [
      'when the variables come in another order or spelling',
      { variables: [variable('MgO'), variable('Sr87_Sr86', 'IR', { input: '87Sr/86Sr' })] },
      { variables: [variable('Sr87_Sr86', 'IR'), variable('MgO')] },
    ],
    [
      'when the groups of a variable come in another order',
      { variables: [variable('Ni', 'MAJ', { groups: ['MAJ', 'TE'] })] },
      { variables: [variable('Ni', 'TE', { groups: ['TE', 'MAJ'] })] },
    ],
    [
      'when the samples and papers come in another order',
      {
        samples: [
          { id: 'a', input: 'a', names: [] },
          { id: 'b', input: 'b', names: [] },
        ],
        publications: [
          { citationNumber: 10, input: '10' },
          { citationNumber: 9, input: '9' },
        ],
      },
      {
        samples: [
          { id: 'b', input: 'b', names: ['B'] },
          { id: 'a', input: 'a', names: [] },
        ],
        publications: [
          { citationNumber: 9, input: '9' },
          { citationNumber: 10, input: '10' },
        ],
      },
    ],
    [
      'when one sample is given by its name and by its ID',
      { samples: [{ id: 'a', input: 'a', names: [] }] },
      {
        samples: [
          { id: 'a', input: 'Allende', names: ['Allende'] },
          { id: 'a', input: 'a', names: [] },
        ],
      },
    ],
    ['when part of a sample name differs in case', { sampleName: 'ALV' }, { sampleName: 'alv' }],
    [
      'when only the names that were not used differ',
      {},
      { similar: [{ approxValues: 1, filter: 'features', term: 'JUAN DE FUCA' }] },
    ],
    [
      'when authorCitations come in another order',
      {
        authorCitations: [
          { citationNumber: 218, year: 1980 },
          { citationNumber: 164, year: 1979 },
        ],
      },
      {
        authorCitations: [
          { citationNumber: 164, year: 1979 },
          { citationNumber: 218, year: 1980 },
        ],
      },
    ],
  ])('%s', (_name, a, b) => {
    expect(queryKey(query(a))).toBe(queryKey(query(b)));
  });
});

describe('two queries have different keys', () => {
  it.each<[string, Partial<ResolvedQuery>, Partial<ResolvedQuery>]>([
    ['for another database', {}, { database: 'astromat' }],
    [
      'for another material',
      {},
      { material: { kind: 'glass', given: [], nodes: [node(['rock', 'GLASS'])] } },
    ],
    ['for any material', {}, { material: { kind: 'any', given: [], nodes: [] } }],
    [
      'for one name in two filters',
      { terms: { authors: [term('x', ['x'])] } },
      { terms: { laboratories: [term('x', ['x'])] } },
    ],
    [
      'for one name under two parents',
      { terms: { features: [term('x', ['COUNTRY', 'ICELAND'])] } },
      { terms: { features: [term('x', ['OCEAN_ISLAND', 'ICELAND'])] } },
    ],
    [
      'for one code in two groups',
      { variables: [variable('OLIVINE', 'EM')] },
      { variables: [variable('OLIVINE', 'MODE')] },
    ],
    [
      'for codes that differ in case',
      { variables: [variable('Co')] },
      { variables: [variable('CO')] },
    ],
    ['for a first year and a last year', { years: { from: 2000 } }, { years: { to: 2000 } }],
    [
      'for another area',
      { area: { kind: 'near', latitude: 1, longitude: 2, radiusKm: 3 } },
      { area: { kind: 'near', latitude: 1, longitude: 2, radiusKm: 4 } },
    ],
    [
      'for samples whose IDs differ in case',
      { samples: [{ id: 'aB', input: 'x', names: [] }] },
      { samples: [{ id: 'ab', input: 'x', names: [] }] },
    ],
    ['for a sample name', {}, { sampleName: 'ALV' }],
    ['for a paper', {}, { publications: [{ citationNumber: 6, input: '6' }] }],
    ['for authorCitations vs none', {}, { authorCitations: [{ citationNumber: 54, year: 1977 }] }],
    [
      'for different authorCitations',
      { authorCitations: [{ citationNumber: 54, year: 1977 }] },
      { authorCitations: [{ citationNumber: 55, year: 1993 }] },
    ],
  ])('%s', (_name, a, b) => {
    expect(queryKey(query(a))).not.toBe(queryKey(query(b)));
  });
});

describe('the filters of a query', () => {
  it('are listed under the names a caller uses', () => {
    expect(activeFilters(FULL)).toEqual([
      'sample_types',
      'features',
      'minerals',
      'samples',
      'near',
      'publication',
      'year_from',
      'year_to',
      'variables',
      'name',
    ]);
  });

  it('list material when no mineral or component was named', () => {
    expect(activeFilters(query())).toEqual(['material']);
    expect(
      activeFilters(
        query({ material: { kind: 'mineral', given: [], nodes: [node(['mineral'])] } }),
      ),
    ).toEqual(['material']);
  });

  it('list components when some were named', () => {
    const given = [term('CAI', ['component', 'CAI'])];
    expect(
      activeFilters(query({ material: { kind: 'component', given, nodes: [node(['x'])] } })),
    ).toEqual(['components']);
  });

  it('are none when any material will do and nothing is set', () => {
    expect(activeFilters(query({ material: { kind: 'any', given: [], nodes: [] } }))).toEqual([]);
  });
});

describe('whether the filters narrow a search', () => {
  const anyMaterial = { kind: 'any', given: [], nodes: [] } as const;

  it.each<[string, Partial<ResolvedQuery>]>([
    ['nothing', { material: anyMaterial }],
    ['a material', {}],
    [
      // Astromat has no rock type that leaves out leachates and clasts, so three stand for it.
      'a material that three named types stand for',
      {
        database: 'astromat',
        material: {
          kind: 'rock',
          given: [],
          nodes: [node(['rock', 'WHOLE ROCK']), node(['rock', 'GLASS']), node(['rock', 'SOIL'])],
        },
      },
    ],
    ['a variable', { variables: [variable('MgO')] }],
    ['years', { years: { from: 1990, to: 1990 } }],
    [
      'a PetDB comma laboratory alone',
      {
        database: 'petdb',
        terms: { laboratories: [term('CEREGE', ['CEREGE, Université Aix-Marseille III'])] },
      },
    ],
    [
      'Astromat methods alone',
      {
        database: 'astromat',
        terms: { methods: [term('EMP', ['ELECTRON MICROPROBE'])] },
      },
    ],
  ])('no: %s', (_name, overrides) => {
    expect(isNarrowed(query(overrides))).toBe(false);
  });

  it.each<[string, Partial<ResolvedQuery>]>([
    ['a named mineral', { material: FULL.material }],
    ['a sample type', { terms: { sample_types: [BASALT] } }],
    ['a feature', { terms: { features: [ICELAND] } }],
    ['a setting', { terms: { tectonic_settings: [term('ridge', ['SPREADING CENTER'])] } }],
    ['an expedition', { terms: { expeditions: [term('Apollo 15', ['APOLLO 15'])] } }],
    ['an author', { terms: { authors: [term('Perfit', ['perfit, m. r.'])] } }],
    ['a laboratory', { terms: { laboratories: [term('X', ['X'])] } }],
    [
      'a PetDB method alone',
      {
        database: 'petdb',
        terms: { methods: [term('TIMS', ['THERMAL IONIZATION MASS SPECTROMETRY'])] },
      },
    ],
    [
      'an Astromat method beside another narrowing filter',
      {
        database: 'astromat',
        terms: {
          features: [ICELAND],
          methods: [term('EMP', ['ELECTRON MICROPROBE'])],
        },
      },
    ],
    [
      'an Astromat comma laboratory',
      {
        database: 'astromat',
        terms: { laboratories: [term('NHM', ['NATURAL HISTORY MUSEUM, LONDON'])] },
      },
    ],
    [
      'a PetDB comma laboratory beside another narrowing filter',
      {
        database: 'petdb',
        terms: {
          features: [ICELAND],
          laboratories: [term('CEREGE', ['CEREGE, Université Aix-Marseille III'])],
        },
      },
    ],
    ['a sample', { samples: FULL.samples }],
    ['a paper', { publications: [{ citationNumber: 0, input: '0' }] }],
    ['an area', { area: { kind: 'bbox', west: 0, south: 0, east: 1, north: 1 } }],
  ])('yes: %s', (_name, overrides) => {
    expect(isNarrowed(query({ material: anyMaterial, ...overrides }))).toBe(true);
  });
});

describe('a copy without some filters', () => {
  it.each([
    'sample_types',
    'features',
    'samples',
    'near',
    'publication',
    'variables',
    'name',
  ] as const)('leaves out %s and keeps the rest', (filter) => {
    const left = activeFilters(omitFilters(FULL, [filter]));
    expect(left).toEqual(activeFilters(FULL).filter((name) => name !== filter));
  });

  it.each(['material', 'minerals', 'components'] as const)(
    'covers every material without %s',
    (filter) => {
      expect(omitFilters(FULL, [filter]).material).toEqual({ kind: 'any', given: [], nodes: [] });
    },
  );

  it.each(['year_from', 'year_to'] as const)('drops both years with %s', (filter) => {
    expect(omitFilters(FULL, [filter])).not.toHaveProperty('years');
  });

  it('keeps an area of another kind', () => {
    expect(omitFilters(FULL, ['bbox', 'polygon']).area).toEqual(FULL.area);
  });

  it('is the same query when nothing is left out, and changes nothing in the original', () => {
    const before = structuredClone(FULL);
    expect(omitFilters(FULL, [])).toEqual(FULL);
    omitFilters(FULL, activeFilters(FULL));
    expect(FULL).toEqual(before);
  });

  it('keeps the database', () => {
    const bare = omitFilters(query({ database: 'astromat' }), ['material']);
    expect(bare.database).toBe('astromat');
  });

  it('drops authorCitations with authors, and keeps them when omitting publication or years', () => {
    const authorCitations = [
      { citationNumber: 164, year: 1979 },
      { citationNumber: 218, year: 1980 },
    ] as const;
    const withAuthors = query({
      ...FULL,
      authorCitations,
      terms: { ...FULL.terms, authors: [term('Zindler, A.', ['Zindler, A.'])] },
    });
    expect(omitFilters(withAuthors, ['authors'])).not.toHaveProperty('authorCitations');
    expect(omitFilters(withAuthors, ['publication']).authorCitations).toEqual(authorCitations);
    expect(omitFilters(withAuthors, ['year_from']).authorCitations).toEqual(authorCitations);
    expect(omitFilters(withAuthors, ['year_to']).authorCitations).toEqual(authorCitations);
  });

  it('drops methodCodes with methods and keeps them when omitting another filter', () => {
    const withMethods = query({
      ...FULL,
      methodCodes: ['TIMS'],
      terms: {
        ...FULL.terms,
        methods: [term('TIMS', ['THERMAL IONIZATION MASS SPECTROMETRY'])],
      },
    });
    expect(omitFilters(withMethods, ['methods'])).not.toHaveProperty('methodCodes');
    expect(omitFilters(withMethods, ['methods']).terms).not.toHaveProperty('methods');
    expect(omitFilters(withMethods, ['features']).methodCodes).toEqual(['TIMS']);
    const { methodCodes: _codes, ...withoutCodes } = withMethods;
    expect(queryKey(withMethods)).toBe(queryKey(withoutCodes));
  });
});
