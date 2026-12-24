/**
 * @fileoverview The shared filters from the arguments a caller sends to the filters a source
 * resolves: blanks, limits, aliases, defaults, contradictions, and what narrows a call.
 * @module tests/mcp-server/tools/shared/filters
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import {
  analysisFilterFields,
  type FilterFields,
  filterAliases,
  filterNotices,
  hasFilters,
  isNarrowing,
  publicationSearchFilterFields,
  readFilters,
  sampleSearchFilterFields,
  scopeFilterFields,
} from '@/mcp-server/tools/shared/filters.js';
import type { FilterInput, ResolvedMaterial, ResolvedTerm } from '@/services/types.js';
import { node, query, term } from '../../../helpers/builders.js';

const schema = z.object(analysisFilterFields);

const VALUES = { defaultMaterial: 'rock', requireNarrowing: true } as const;
const SCOPE = { defaultMaterial: 'any', requireNarrowing: false } as const;

/** Reads arguments the way a tool that reads values does, from the wire to the source. */
function read(input: z.input<typeof schema>, options: Parameters<typeof readFilters>[1] = VALUES) {
  return readFilters(schema.parse(input), options);
}

/** Filters with nothing set, as a tool without a default material reads them. */
const NOTHING: FilterInput = {
  material: { kind: 'any' },
  samples: [],
  terms: {},
  variables: [],
};

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Nothing was thrown.');
}

describe('blanks', () => {
  const NAME_LISTS = [
    'sample_types',
    'features',
    'tectonic_settings',
    'minerals',
    'components',
    'samples',
    'expeditions',
    'authors',
    'laboratories',
    'methods',
  ] as const;

  it.each(NAME_LISTS)('reads a blank %s as unset', (field) => {
    for (const blank of [[], [''], ['', '  ', '\t\n', '\u00a0'], '', '  ']) {
      const { filters } = readFilters(schema.parse({ [field]: blank }), SCOPE);
      expect(filters).toEqual(NOTHING);
    }
  });

  it.each([
    ['publication', ''],
    ['publication', ' \t'],
    ['material', ''],
    ['material', '  '],
    ['polygon', ''],
    ['polygon', []],
    ['bbox', ''],
    ['near', ''],
    ['year_from', ''],
    ['year_to', ''],
    ['year_from', '  '],
  ])('reads %s sent as %j as unset', (field, blank) => {
    const parsed = schema.safeParse({ [field]: blank });
    expect(parsed.error?.issues).toBeUndefined();
    expect(readFilters(parsed.data ?? {}, SCOPE).filters).toEqual(NOTHING);
  });

  it('defaults a blank database like a missing one', () => {
    for (const input of [{}, { database: '' }, { database: ' ' }]) {
      expect(schema.parse(input).database).toBe('petdb');
    }
    expect(schema.parse({ database: 'astromat' }).database).toBe('astromat');
  });

  it('does not count blanks as filters', () => {
    const blanks = { sample_types: [' '], features: [], samples: [''], publication: ' ' };
    expect(thrownBy(() => read(blanks))).toMatchObject({ data: { reason: 'no_filter' } });
  });

  it('keeps the names between blanks', () => {
    const { filters } = read({ features: ['', 'Iceland', ' ', 'East Pacific Rise'] });
    expect(filters.terms).toEqual({ features: ['Iceland', 'East Pacific Rise'] });
  });
});

describe('text as people type and paste it', () => {
  it('trims every string and leaves its inside alone', () => {
    const { filters } = read({
      sample_types: [' CI chondrite\n', ' igneous > volcanic > mafic '],
      features: ['  Juan de  Fuca\t'],
      authors: [' Doe, J. '],
      samples: ['\tAllende '],
      publication: ' https://doi.org/10.1029/2025GC012229\n',
    });
    expect(filters).toEqual({
      material: { kind: 'rock' },
      publication: 'https://doi.org/10.1029/2025GC012229',
      samples: ['Allende'],
      terms: {
        authors: ['Doe, J.'],
        features: ['Juan de  Fuca'],
        sample_types: ['CI chondrite', 'igneous > volcanic > mafic'],
      },
      variables: [],
    });
  });

  // Matching folds these later. Here they have to arrive as written.
  it.each([
    'Île de la Réunion',
    'Île de la Réunion'.normalize('NFD'),
    'Mid–Atlantic Ridge',
    'Ta‘ū',
    'O’Hara, M. J.',
    'N’Djamena “north”',
  ])('hands on %s unchanged', (name) => {
    expect(read({ features: [name], authors: [name], samples: [name] }).filters).toMatchObject({
      samples: [name],
      terms: { authors: [name], features: [name] },
    });
  });
});

describe('limits', () => {
  const twenty = Array.from({ length: 20 }, (_, index) => `name ${index}`);

  it.each([
    'sample_types',
    'features',
    'tectonic_settings',
    'minerals',
    'components',
    'expeditions',
    'authors',
    'laboratories',
    'methods',
  ] as const)('takes 20 values of %s and refuses 21', (field) => {
    expect(schema.parse({ [field]: twenty })[field]).toEqual(twenty);
    expect(schema.safeParse({ [field]: [...twenty, 'one more'] }).success).toBe(false);
  });

  const fifty = Array.from({ length: 50 }, (_, index) => `sample ${index}`);

  it('takes 50 samples and refuses 51', () => {
    expect(schema.parse({ samples: fifty }).samples).toHaveLength(50);
    expect(schema.safeParse({ samples: [...fifty, 'one more'] }).success).toBe(false);
  });

  it('does not count blanks towards a limit', () => {
    expect(schema.parse({ features: [...twenty, ' '] }).features).toEqual(twenty);
    expect(schema.parse({ samples: ['', ...fifty] }).samples).toHaveLength(50);
  });

  it.each([
    [{ near: { latitude: 0, longitude: 0, radius_km: 0.1 } }, true],
    [{ near: { latitude: 0, longitude: 0, radius_km: 0.09 } }, false],
    [{ near: { latitude: 0, longitude: 0, radius_km: 2_000 } }, true],
    [{ near: { latitude: 0, longitude: 0, radius_km: 2_001 } }, false],
    [{ near: { latitude: 90, longitude: -180, radius_km: 1 } }, true],
    [{ near: { latitude: 90.1, longitude: 0, radius_km: 1 } }, false],
    [{ bbox: { west: 170, south: -90, east: -170, north: 90 } }, true],
    [{ bbox: { west: 181, south: 0, east: 0, north: 1 } }, false],
    [{ year_from: 1800, year_to: 2100 }, true],
    [{ year_from: 1799 }, false],
    [{ year_to: 2101 }, false],
    [{ year_from: 1990.5 }, false],
  ])('reads %j: %s', (input, accepted) => {
    expect(schema.safeParse(input).success).toBe(accepted);
  });

  it('takes a polygon of 3 to 200 points', () => {
    const ring = (count: number) =>
      Array.from({ length: count }, (_, index): [number, number] => [index / 10, index / 20]);
    for (const [count, accepted] of [
      [2, false],
      [3, true],
      [200, true],
      [201, false],
    ] as const) {
      expect(schema.safeParse({ polygon: ring(count) }).success).toBe(accepted);
    }
  });

  it.each(['gabbro', 'Rock', 'whole rock'])('refuses the material %s', (material) => {
    expect(schema.safeParse({ material }).success).toBe(false);
  });
});

describe('what narrows a call', () => {
  const BOX = { west: -110, south: -10, east: -100, north: 10 };

  it.each<[string, z.input<typeof schema>]>([
    ['sample_types', { sample_types: ['basalt'] }],
    ['features', { features: ['Iceland'] }],
    ['tectonic_settings', { tectonic_settings: ['spreading center'] }],
    ['minerals', { minerals: ['olivine'] }],
    ['components', { components: ['CAI'] }],
    ['samples', { samples: ['Allende'] }],
    ['bbox', { bbox: BOX }],
    ['near', { near: { latitude: 0, longitude: 0, radius_km: 10 } }],
    [
      'polygon',
      {
        polygon: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
      },
    ],
    ['expeditions', { expeditions: ['APOLLO 15'] }],
    ['authors', { authors: ['Doe'] }],
    ['laboratories', { laboratories: ['LDEO'] }],
    ['methods', { methods: ['TIMS'] }],
    ['publication', { publication: '5072' }],
  ])('%s does', (_name, input) => {
    expect(isNarrowing(read(input).filters)).toBe(true);
  });

  it.each<[string, FilterFields]>([
    ['nothing', {}],
    ['a material', { material: 'glass' }],
    ['every mineral', { material: 'mineral' }],
    ['every component', { material: 'component' }],
    ['a first year', { year_from: 1990 }],
    ['a last year', { year_to: 1990 }],
    ['one year', { year_from: 1990, year_to: 1990 }],
    ['variables', { variables: ['MgO'] }],
    ['all of them', { material: 'glass', variables: ['MgO'], year_from: 1990, year_to: 1995 }],
  ])('%s does not', (_name, input) => {
    expect(thrownBy(() => readFilters(input, VALUES))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'no_filter' },
    });
    const { filters } = readFilters(input, { ...VALUES, requireNarrowing: false });
    expect(isNarrowing(filters)).toBe(false);
  });

  it('does not take the database for a filter', () => {
    expect(thrownBy(() => read({ database: 'astromat' }))).toMatchObject({
      data: { reason: 'no_filter' },
    });
  });

  it('takes part of a sample name, which one tool has', () => {
    const { filters } = readFilters({ name: 'ALV' }, { ...SCOPE, requireNarrowing: true });
    expect(filters).toEqual({ ...NOTHING, sampleName: 'ALV' });
    expect(isNarrowing(filters)).toBe(true);
  });

  it('tells filters that do not narrow from none at all', () => {
    expect(hasFilters(readFilters({}, SCOPE).filters)).toBe(false);
    for (const input of [
      { material: 'glass' },
      { year_to: 1990 },
      { variables: ['MgO'] },
      { features: ['Iceland'] },
    ] satisfies FilterFields[]) {
      expect(hasFilters(readFilters(input, SCOPE).filters)).toBe(true);
    }
  });
});

describe('material', () => {
  it('defaults to rock on a tool that reads values, and says that it did', () => {
    for (const input of [{}, { material: '' }] as z.input<typeof schema>[]) {
      expect(read({ ...input, features: ['Iceland'] })).toMatchObject({
        filters: { material: { kind: 'rock' } },
        materialDefaulted: true,
      });
    }
  });

  it('tells a chosen rock from a defaulted one', () => {
    expect(read({ features: ['Iceland'], material: 'rock' })).toMatchObject({
      filters: { material: { kind: 'rock' } },
      materialDefaulted: false,
    });
  });

  it('covers any material on the other tools, which is no default worth a notice', () => {
    expect(read({}, SCOPE)).toEqual({ filters: NOTHING, materialDefaulted: false });
  });

  it.each([
    ['minerals', 'mineral', 'olivine'],
    ['components', 'component', 'CAI'],
  ] as const)('is set by %s', (field, kind, name) => {
    const expected = {
      filters: { material: { kind, names: [name] } },
      materialDefaulted: false,
    };
    expect(read({ [field]: [name] })).toMatchObject(expected);
    expect(read({ [field]: [name], material: kind })).toMatchObject(expected);
    expect(read({ [field]: [name] }, SCOPE)).toMatchObject(expected);
  });

  it('selects every mineral or component when none is named', () => {
    const { filters } = read({ features: ['Iceland'], material: 'mineral' });
    expect(filters.material).toEqual({ kind: 'mineral', names: [] });
  });
});

describe('contradictions', () => {
  const BOX = { west: 0, south: 0, east: 1, north: 1 };
  const NEAR = { latitude: 0, longitude: 0, radius_km: 1 };
  const POLYGON: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
  ];

  it.each<[string, z.input<typeof schema>, string[]]>([
    ['bbox and near', { bbox: BOX, near: NEAR }, ['bbox', 'near']],
    ['bbox and polygon', { bbox: BOX, polygon: POLYGON }, ['bbox', 'polygon']],
    ['near and polygon', { near: NEAR, polygon: POLYGON }, ['near', 'polygon']],
    ['all three areas', { bbox: BOX, near: NEAR, polygon: POLYGON }, ['bbox', 'near', 'polygon']],
    ['minerals in rock', { minerals: ['olivine'], material: 'rock' }, ['minerals', 'material']],
    [
      'minerals in any material',
      { minerals: ['olivine'], material: 'any' },
      ['minerals', 'material'],
    ],
    [
      'minerals in components',
      { minerals: ['olivine'], material: 'component' },
      ['minerals', 'material'],
    ],
    ['components in glass', { components: ['CAI'], material: 'glass' }, ['components', 'material']],
    [
      'minerals and components',
      { minerals: ['olivine'], components: ['CAI'] },
      ['minerals', 'components'],
    ],
    [
      'years in reverse',
      { features: ['Iceland'], year_from: 2001, year_to: 2000 },
      ['year_from', 'year_to'],
    ],
  ])('refuses %s and names the inputs', (_name, input, fields) => {
    const error = thrownBy(() => read(input));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'conflicting_filters' },
    });
    // The recovery says "Keep one of the inputs this error names", and content[] has only the message.
    for (const field of fields) expect((error as Error).message).toContain(field);
  });

  it('takes one year as a range of one', () => {
    const { filters } = read({ features: ['Iceland'], year_from: 2000, year_to: 2000 });
    expect(filters.years).toEqual({ from: 2000, to: 2000 });
  });

  it('leaves what only a database can refuse to the database', () => {
    // On Astromat these fail as unsupported_filter, once its source resolves them.
    const { filters } = read({
      database: 'astromat',
      bbox: BOX,
      tectonic_settings: ['spreading center'],
    });
    expect(filters).toMatchObject({
      area: { kind: 'bbox', ...BOX },
      terms: { tectonic_settings: ['spreading center'] },
    });
    // South above north is invalid_area there too.
    expect(read({ bbox: { ...BOX, south: 2 } }).filters.area).toMatchObject({ south: 2 });
  });
});

it('carries every filter to the source', () => {
  const { filters } = readFilters(
    {
      ...schema.parse({
        sample_types: ['basalt'],
        features: ['Iceland'],
        tectonic_settings: ['ocean island'],
        material: 'melt_inclusion',
        samples: ['ALV1', 'ALV2'],
        near: { latitude: 64, longitude: -19, radius_km: 50 },
        expeditions: ['KN207'],
        authors: ['Doe'],
        laboratories: ['LDEO'],
        methods: ['TIMS'],
        publication: '5072',
        year_from: 1990,
      }),
      variables: ['MgO', 'REE'],
    },
    VALUES,
  );
  expect(filters).toEqual({
    area: { kind: 'near', latitude: 64, longitude: -19, radiusKm: 50 },
    material: { kind: 'melt_inclusion' },
    publication: '5072',
    samples: ['ALV1', 'ALV2'],
    terms: {
      authors: ['Doe'],
      expeditions: ['KN207'],
      features: ['Iceland'],
      laboratories: ['LDEO'],
      methods: ['TIMS'],
      sample_types: ['basalt'],
      tectonic_settings: ['ocean island'],
    },
    variables: ['MgO', 'REE'],
    years: { from: 1990 },
  });
});

describe('aliases', () => {
  /** A tool that answers with the filters it understood. */
  const echo = tool('echo_filters', {
    description: 'Echoes its filters.',
    input: z.object(analysisFilterFields),
    inputAliases: filterAliases,
    output: z.object({ filters: z.string().describe('The filters, as JSON.') }),
    handler: (input) => ({ filters: JSON.stringify(readFilters(input, VALUES).filters) }),
    format: ({ filters }) => [{ type: 'text', text: filters }],
  });

  it.each([
    ['rock_types', 'sample_types', ['basalt']],
    ['taxons', 'sample_types', ['basalt']],
    ['places', 'features', ['Iceland']],
    ['locations', 'features', ['Iceland']],
    ['doi', 'publication', '10.1029/2025gc012229'],
  ])('reads %s as %s', async (alias, name, value) => {
    const byAlias = await runToolContract(echo, { [alias]: value });
    const byName = await runToolContract(echo, { [name]: value });
    expect(byAlias.isError).toBeFalsy();
    expect(byAlias).toEqual(byName);
    expect(JSON.stringify(byAlias.structuredContent)).toContain([value].flat()[0]);
  });

  it('leaves the search for papers without a filter for one paper', () => {
    expect(publicationSearchFilterFields).not.toHaveProperty('publication');
  });
});

describe('what a response says about its filters', () => {
  const DEFAULTED =
    'Covers rock analyses only (whole rock and glass; on Astromat also soil). Set material to mineral, inclusion, or another value for the rest.';
  const ROCK_PARTS =
    'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.';
  const GIVEN = { materialDefaulted: false };

  const material = (
    kind: ResolvedMaterial['kind'],
    ...given: ResolvedTerm[]
  ): ResolvedMaterial => ({ kind, given, nodes: [node(['rock'])] });

  /** A name that was read as one that says more. */
  const narrower = (input: string, ...path: [string, ...string[]]): ResolvedTerm => ({
    ...term(input, path),
    isNarrower: true,
  });

  it('is nothing when every name was read as written', () => {
    const terms = { features: [term('Iceland', ['COUNTRY', 'ICELAND'])] };
    expect(filterNotices(query({ terms }), GIVEN)).toEqual([]);
  });

  it.each([
    ['lunar basalt', ['LUNAR', 'BASALT']],
    ['basalt', ['LUNAR', 'BASALT']],
    ['KREEP basalt', ['LUNAR', 'BASALT', 'KREEP BASALT']],
  ] as const)('emits no KREEP notice for Astromat %s', (input, path) => {
    const astromat = query({
      database: 'astromat',
      material: material('any'),
      terms: { sample_types: [term(input, [...path])] },
    });
    expect(filterNotices(astromat, GIVEN)).toEqual([]);
  });

  it.each(['mare basalt', 'Mare Basalts'])(
    'emits the KREEP inclusion notice for Astromat %s',
    (input) => {
      const astromat = query({
        database: 'astromat',
        material: material('any'),
        terms: { sample_types: [term(input, ['LUNAR', 'BASALT'])] },
      });
      const said = filterNotices(astromat, GIVEN);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain('KREEP BASALT');
    },
  );

  it('emits the KREEP inclusion notice once for repeated mare basalt inputs and never on PetDB', () => {
    const repeated = query({
      database: 'astromat',
      material: material('any'),
      terms: {
        sample_types: [
          term('mare basalt', ['LUNAR', 'BASALT']),
          term('Mare Basalts', ['LUNAR', 'BASALT']),
        ],
      },
    });
    expect(filterNotices(repeated, GIVEN)).toHaveLength(1);
    const petdb = query({
      database: 'petdb',
      material: material('any'),
      terms: { sample_types: [term('mare basalt', ['LUNAR', 'BASALT'])] },
    });
    expect(filterNotices(petdb, GIVEN)).toEqual([]);
  });

  it('names the default material only where it was filled in', () => {
    expect(filterNotices(query(), { materialDefaulted: true })).toEqual([DEFAULTED]);
    expect(filterNotices(query(), GIVEN)).toEqual([]);
  });

  it('says where the parts are that component leaves out', () => {
    const component = query({ database: 'astromat', material: material('component') });
    expect(filterNotices(component, GIVEN)).toEqual([
      'astromat files some leachates, residues, separates, and matrix as minerals without a name. Set minerals to INDETERMINATE to read those.',
    ]);
  });

  it('names the parts that rock leaves out on Astromat, defaulted or chosen, and nowhere else', () => {
    const rock = query({ database: 'astromat' });
    expect(filterNotices(rock, GIVEN)).toEqual([ROCK_PARTS]);
    expect(filterNotices(rock, { materialDefaulted: true })).toEqual([DEFAULTED, ROCK_PARTS]);
    for (const kind of ['any', 'glass', 'mineral', 'whole_rock'] as const) {
      const other = query({ database: 'astromat', material: material(kind) });
      expect(filterNotices(other, GIVEN)).toEqual([]);
    }
  });

  it('names each name that says more than what was written, under its own filter', () => {
    const terms = {
      features: [
        narrower('mid-ocean ridge', 'SPREADING_CENTER', 'ARCTIC MID-OCEAN RIDGES'),
        term('Iceland', ['COUNTRY', 'ICELAND']),
      ],
      laboratories: [narrower('Lamont', 'LAMONT-DOHERTY EARTH OBSERVATORY')],
    };
    expect(filterNotices(query({ terms }), GIVEN)).toEqual([
      'features "mid-ocean ridge" was read as SPREADING_CENTER > ARCTIC MID-OCEAN RIDGES, the only name on record that fits. The result covers that name alone.',
      'laboratories "Lamont" was read as LAMONT-DOHERTY EARTH OBSERVATORY, the only name on record that fits. The result covers that name alone.',
    ]);
  });

  it('names every name that was read: two of one place, or the number of places of one type', () => {
    const reading = (input: string, first: string, ...others: string[]) => {
      const { nodes, ...read } = narrower(input, 'CRATON', first);
      const more = others.map((name) => node(['CRATON', name]));
      const terms = { features: [{ ...read, nodes: [...nodes, ...more] as const }] };
      return filterNotices(query({ terms }), GIVEN);
    };
    expect(reading('Kaapva', 'KAAPVAAL', 'KAAPVAAL CRATON')).toEqual([
      'features "Kaapva" was read as CRATON > KAAPVAAL and CRATON > KAAPVAAL CRATON, the only names on record that fit. The result covers those names alone.',
    ]);
    expect(reading('crat', 'KAAPVAAL', 'SLAVE', 'SIBERIAN', 'WYOMING')).toEqual([
      'features "crat" was read as the 4 names listed in resolved, the only names on record that fit. The result covers those names alone.',
    ]);
  });

  it.each([
    ['petdb', 'mineral', 'minerals', 'PYROXENE (NOT CLASSIFIED)'],
    ['astromat', 'component', 'components', 'INSOLUBLE ORGANIC MATERIAL'],
  ] as const)('covers the names of %s %ss too', (database, kind, filter, name) => {
    const given = narrower('part', kind, name);
    const said = filterNotices(query({ database, material: material(kind, given) }), GIVEN);
    expect(said.at(-1)).toContain(`${filter} "part" was read as ${kind} > ${name}`);
  });
});

describe('the fields of each kind of tool', () => {
  it('differ only in samples and publication', () => {
    const all = Object.keys(analysisFilterFields).sort();
    const without = (name: string) => all.filter((field) => field !== name);
    expect(Object.keys(scopeFilterFields).sort()).toEqual(all);
    expect(Object.keys(sampleSearchFilterFields).sort()).toEqual(without('samples'));
    expect(Object.keys(publicationSearchFilterFields).sort()).toEqual(without('publication'));
  });

  it('promise a default material only where there is one', () => {
    expect(analysisFilterFields.material.description).toMatch(/default rock/i);
    for (const fields of [
      scopeFilterFields,
      sampleSearchFilterFields,
      publicationSearchFilterFields,
    ]) {
      expect(fields.material.description).toMatch(/unset means any/i);
      expect(fields.material.description).not.toMatch(/default rock/i);
    }
  });
});
