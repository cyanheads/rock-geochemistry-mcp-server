/**
 * @fileoverview The form each query parameter is sent in. The API answers a form it doesn't know as if
 * the parameter weren't there, so each expected string is written out, from the design's table and
 * from the requests recorded in the fixtures' README.
 * @module tests/services/earthchem/earthchem-parameters
 */

import { describe, expect, it } from 'vitest';
import {
  filterParameters,
  isSendableName,
  isSendableSampleName,
  requestUrl,
  type SearchFilters,
} from '@/services/earthchem/earthchem-parameters.js';

describe('the form of each parameter, with one term and with two', () => {
  it.each<[string, SearchFilters, Record<string, string>]>([
    ['variables, one', { variables: [{ group: 'MAJ', code: 'MgO' }] }, { variables: 'MAJ::[MgO]' }],
    [
      'variables, several across groups',
      {
        variables: [
          { group: 'MAJ', code: 'MgO' },
          { group: 'MAJ', code: 'TiO2' },
          { group: 'TE', code: 'Ni' },
        ],
      },
      { variables: 'MAJ::[MgO]||MAJ::[TiO2]||TE::[Ni]' },
    ],
    [
      'taxons, a leaf',
      { taxons: [{ path: ['exotic', 'KIMBERLITE'], isBranch: false }] },
      { taxons: 'exotic::[KIMBERLITE]' },
    ],
    [
      'taxons, a leaf and a branch',
      {
        taxons: [
          { path: ['igneous', 'volcanic', 'mafic', 'BASALT'], isBranch: false },
          { path: ['igneous', 'plutonic'], isBranch: true },
        ],
      },
      { taxons: 'igneous::[volcanic::[mafic::[BASALT]]]||igneous::[plutonic::[]]' },
    ],
    [
      'taxons, a branch at the root',
      { taxons: [{ path: ['METEORITE'], isBranch: true }] },
      { taxons: 'METEORITE::[]' },
    ],
    [
      'taxons, a parent that has no children',
      { taxons: [{ path: ['METEORITE', 'Chondrite (Carbonaceous)', 'CI'], isBranch: true }] },
      { taxons: 'METEORITE::[Chondrite (Carbonaceous)::[CI::[]]]' },
    ],
    [
      'geoFeatures, one',
      { geoFeatures: [{ type: 'SPREADING_CENTER', name: 'EAST PACIFIC RISE' }] },
      { geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]' },
    ],
    [
      'geoFeatures, one name under two types',
      {
        geoFeatures: [
          { type: 'COUNTRY', name: 'ICELAND' },
          { type: 'OCEAN_ISLAND', name: 'ICELAND' },
        ],
      },
      { geoFeatures: 'COUNTRY::[ICELAND]||OCEAN_ISLAND::[ICELAND]' },
    ],
    [
      'geoFeatures, two of one type, still one name per bracket',
      {
        geoFeatures: [
          { type: 'SPREADING_CENTER', name: 'JUAN DE FUCA' },
          { type: 'SPREADING_CENTER', name: 'JUAN DE FUCA RIDGE' },
        ],
      },
      { geoFeatures: 'SPREADING_CENTER::[JUAN DE FUCA]||SPREADING_CENTER::[JUAN DE FUCA RIDGE]' },
    ],
    [
      'tectonicSettings, one',
      { tectonicSettings: ['SPREADING CENTER'] },
      { tectonicSettings: 'SPREADING CENTER' },
    ],
    [
      'tectonicSettings, two',
      { tectonicSettings: ['SPREADING CENTER', 'Oceanic spreading center'] },
      { tectonicSettings: 'SPREADING CENTER||Oceanic spreading center' },
    ],
    ['expeditions, one', { expeditions: ["CHANG'E 5"] }, { expeditions: "CHANG'E 5" }],
    [
      'expeditions, two',
      { expeditions: ['APOLLO 12', 'APOLLO 15'] },
      { expeditions: 'APOLLO 12||APOLLO 15' },
    ],
    ['authors, one with a comma', { authors: ['perfit, m. r.'] }, { authors: 'perfit, m. r.' }],
    [
      'authors, two with commas',
      { authors: ['perfit, m. r.', 'wänke, h.'] },
      { authors: 'perfit, m. r.||wänke, h.' },
    ],
    [
      'laboratories, one',
      { laboratories: ['UNIVERSITY OF CALIFORNIA - DAVIS'] },
      { laboratories: 'UNIVERSITY OF CALIFORNIA - DAVIS' },
    ],
    [
      'laboratories, two',
      { laboratories: ['A, B AND C', 'NASA JOHNSON SPACE CENTER'] },
      { laboratories: 'A, B AND C||NASA JOHNSON SPACE CENTER' },
    ],
    [
      'methods, one with parentheses',
      { methods: ['DIRECT CURRENT PLASMA (FURTHER DETAIL NOT PROVIDED)'] },
      { methods: 'DIRECT CURRENT PLASMA (FURTHER DETAIL NOT PROVIDED)' },
    ],
    [
      'methods, two',
      { methods: ['THERMAL IONIZATION MASS SPECTROMETRY', 'ELECTRON MICROPROBE'] },
      { methods: 'THERMAL IONIZATION MASS SPECTROMETRY||ELECTRON MICROPROBE' },
    ],
    [
      'analysisTypes, a whole type',
      { analysisTypes: [{ group: 'rock' }] },
      { analysisTypes: 'rock' },
    ],
    [
      'analysisTypes, one name',
      { analysisTypes: [{ group: 'mineral', name: 'OLIVINE' }] },
      { analysisTypes: 'mineral::[OLIVINE]' },
    ],
    [
      'analysisTypes, two names across groups',
      {
        analysisTypes: [
          { group: 'rock', name: 'GLASS' },
          { group: 'inclusion', name: 'GLASS' },
        ],
      },
      { analysisTypes: 'rock::[GLASS]||inclusion::[GLASS]' },
    ],
    [
      'analysisTypes, a whole type beside a name',
      { analysisTypes: [{ group: 'inclusion' }, { group: 'rock', name: 'WHOLE ROCK' }] },
      { analysisTypes: 'inclusion||rock::[WHOLE ROCK]' },
    ],
    [
      'boundingBox',
      { boundingBox: { west: -130.2, north: 46.5, east: -129.9, south: 45.8 } },
      { boundingBox: 'topLeft::[-130.2,46.5]||bottomRight::[-129.9,45.8]' },
    ],
    [
      'boundingBox across the antimeridian, left greater than right',
      { boundingBox: { west: 170, north: 10, east: -170, south: -20 } },
      { boundingBox: 'topLeft::[170,10]||bottomRight::[-170,-20]' },
    ],
    [
      'boundingBox through zero',
      { boundingBox: { west: 0, north: 0, east: 5, south: -5 } },
      { boundingBox: 'topLeft::[0,0]||bottomRight::[5,-5]' },
    ],
    [
      'publicationYears, a range',
      { publicationYears: { from: 2016, to: 2019 } },
      { publicationYears: '2016||2019' },
    ],
    [
      'publicationYears, one year',
      { publicationYears: { from: 1975, to: 1975 } },
      { publicationYears: '1975||1975' },
    ],
    [
      'sample, an Astromat ID with its case and its hyphen',
      { sampleIds: ['QNKEkXQBpybrwNsBFdy-'] },
      { sample: 'id::[QNKEkXQBpybrwNsBFdy-]' },
    ],
    [
      'sample, three PetDB IDs',
      {
        sampleIds: [
          '8a0c4b73a3b9ca5a4b3b14dc67f99a1a',
          '063125096747950feae5529190f4f59e',
          'bd26f7adf34c705ff5f61431943f090c',
        ],
      },
      {
        sample:
          'id::[8a0c4b73a3b9ca5a4b3b14dc67f99a1a]||id::[063125096747950feae5529190f4f59e]||id::[bd26f7adf34c705ff5f61431943f090c]',
      },
    ],
    ['citation, one', { citations: [1455] }, { citation: 'citationNum::[1455]' }],
    [
      'citation, two',
      { citations: [54, 7886] },
      { citation: 'citationNum::[54]||citationNum::[7886]' },
    ],
  ])('%s', (_name, filters, expected) => {
    expect(filterParameters(filters)).toEqual(expected);
  });

  it('writes different filters as different parameters', () => {
    expect(
      filterParameters({
        analysisTypes: [{ group: 'rock', name: 'WHOLE ROCK' }],
        sampleIds: ['QNKEkXQBpybrwNsBFdy-'],
        variables: [{ group: 'MAJ', code: 'MgO' }],
      }),
    ).toEqual({
      analysisTypes: 'rock::[WHOLE ROCK]',
      sample: 'id::[QNKEkXQBpybrwNsBFdy-]',
      variables: 'MAJ::[MgO]',
    });
  });

  it('writes nothing for filters that are not set', () => {
    expect(filterParameters({})).toEqual({});
  });

  it('keeps the outer spaces of a name, which are part of it', () => {
    expect(filterParameters({ variables: [{ group: 'EM', code: 'CALCIO-OLIVINE ' }] })).toEqual({
      variables: 'EM::[CALCIO-OLIVINE ]',
    });
    expect(filterParameters({ expeditions: [' WFL2011'] })).toEqual({ expeditions: ' WFL2011' });
  });

  it('writes a term once however often it is given', () => {
    const magnesia = { group: 'MAJ', code: 'MgO' };
    expect(filterParameters({ variables: [magnesia, { ...magnesia }] })).toEqual({
      variables: 'MAJ::[MgO]',
    });
  });
});

describe('names that cannot be sent', () => {
  it.each(['MgO', 'Os(I)', "CAP_DELTA'_Ca44(I)", 'CALCIO-OLIVINE ', 'a, b', 'a|b', 'WÄNKE'])(
    'accepts %j',
    (name) => {
      expect(isSendableName(name)).toBe(true);
    },
  );

  it.each(['FO[EM]', 'Kr78_Kr86tr[NGAS]', '[', ']', 'a||b', '', '   '])(
    'refuses %j inside a bracket',
    (name) => {
      expect(isSendableName(name)).toBe(false);
      expect(() => filterParameters({ variables: [{ group: 'EM', code: name }] })).toThrow();
      expect(() => filterParameters({ geoFeatures: [{ type: 'COUNTRY', name }] })).toThrow();
      expect(() =>
        filterParameters({ taxons: [{ path: ['igneous', name], isBranch: true }] }),
      ).toThrow();
      expect(() => filterParameters({ analysisTypes: [{ group: 'rock', name }] })).toThrow();
      expect(() => filterParameters({ sampleIds: [name] })).toThrow();
    },
  );

  it('names the refused name in the error', () => {
    expect(() => filterParameters({ variables: [{ group: 'EM', code: 'FO[EM]' }] })).toThrow(
      'FO[EM]',
    );
  });

  it.each(['a||b', '', '  '])('refuses %j as a plain name', (name) => {
    expect(() => filterParameters({ authors: [name] })).toThrow();
    expect(() => filterParameters({ expeditions: [name] })).toThrow();
    expect(() => filterParameters({ laboratories: [name] })).toThrow();
    expect(() => filterParameters({ methods: [name] })).toThrow();
    expect(() => filterParameters({ tectonicSettings: [name] })).toThrow();
  });

  it('refuses a list with one such name instead of sending the rest', () => {
    expect(() => filterParameters({ authors: ['perfit, m. r.', 'a||b'] })).toThrow();
  });
});

describe('sample names', () => {
  it('are sent exactly as given, joined like other names', () => {
    const one: SearchFilters = { sampleNames: ['D516-PC75L 9.5 A'] };
    const two: SearchFilters = { sampleNames: ['D516-PC75L 9.5 A', ' d516-pc75l 9.5 a'] };
    expect(filterParameters(one)).toEqual({ sampleNames: 'D516-PC75L 9.5 A' });
    expect(filterParameters(two)).toEqual({ sampleNames: 'D516-PC75L 9.5 A|| d516-pc75l 9.5 a' });
  });

  it.each(['15555', 'MURCHISON', 'V30-RD8-P18', 'AREA 024/1 55', 'FO[1]'])('may be %j', (name) => {
    expect(isSendableSampleName(name)).toBe(true);
  });

  it.each(['15555,950', '14073, 8', ',', 'a||b', '', '  '])('may not be %j', (name) => {
    expect(isSendableSampleName(name)).toBe(false);
    expect(() => filterParameters({ sampleNames: ['15555', name] })).toThrow();
  });
});

describe('a filter that is set but empty', () => {
  it.each([
    'analysisTypes',
    'authors',
    'citations',
    'expeditions',
    'geoFeatures',
    'laboratories',
    'methods',
    'sampleIds',
    'sampleNames',
    'taxons',
    'tectonicSettings',
    'variables',
  ] as const)('is refused, not left out: %s', (filter) => {
    expect(() => filterParameters({ [filter]: [] })).toThrow(filter);
  });
});

describe('the request URL', () => {
  it('percent-encodes each value, so that it reads back as written', () => {
    const variables = 'MAJ::[MgO]||TE::[Ni]';
    const authors = 'wänke, h. & co+#=%';
    const url = requestUrl('https://example.test/v5', '/search/results', { variables, authors });
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin + pathname).toBe('https://example.test/v5/search/results');
    expect(Object.fromEntries(searchParams)).toEqual({ variables, authors });
    // Brackets, bars, commas, and spaces are never sent bare.
    expect(url).not.toMatch(/[[\]|, ]/);
  });

  it('has no question mark without parameters', () => {
    expect(requestUrl('https://example.test/v5', '/metrics', {})).toBe(
      'https://example.test/v5/metrics',
    );
  });
});
