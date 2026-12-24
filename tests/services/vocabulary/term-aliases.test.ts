/**
 * @fileoverview The common names, each checked against the whole vocabulary it points into, so that a
 * name nobody recorded, or one that upstream renamed, shows up here.
 * @module tests/services/vocabulary/term-aliases
 */

import { describe, expect, it } from 'vitest';
import type { DatabaseId } from '@/services/types.js';
import {
  isMareBasaltAlias,
  namesMeant,
  otherSettings,
} from '@/services/vocabulary/term-aliases.js';
import {
  type NamedFilter,
  resolveTerms,
  type Vocabulary,
} from '@/services/vocabulary/vocabulary-service.js';
import { pathsOf, recordedVocabulary } from '../../helpers/vocabularies.js';

const PLACES = recordedVocabulary('petdb-vocabularies-geofeatures-some');
const SETTINGS = recordedVocabulary('petdb-vocabularies-tectonicsettings');
const METEORITES = recordedVocabulary('astromat-vocabularies-taxons-whole');

function mineralsOf(database: DatabaseId): Vocabulary {
  const { nodes } = recordedVocabulary(`${database}-vocabularies-analysistypes`);
  return {
    database,
    nodes: nodes.filter(({ path }) => path.length === 2 && path[0] === 'mineral'),
  };
}

function read(filter: NamedFilter, input: string, vocabulary: Vocabulary) {
  const { resolved, similar } = resolveTerms(filter, [input], vocabulary);
  return { paths: pathsOf(resolved[0]?.nodes ?? []), similar };
}

const DIFFERENTIATED = 'METEORITE > Achondrite (Differentiated)';
const IRONS = [
  'METEORITE > Iron (Magmatic)',
  'METEORITE > Iron (Non-magmatic)',
  'METEORITE > Iron (Ungrouped)',
];
const LUNAR_BASALTS = ['LUNAR > BASALT', `${DIFFERENTIATED} > Lunar > Lunar (basalt)`];
const RIDGES = ['Oceanic spreading center', 'SPREADING CENTER'];

describe('a common name leads to what it means', () => {
  it.each([
    ['EPR', ['SPREADING_CENTER > EAST PACIFIC RISE']],
    ['epr', ['SPREADING_CENTER > EAST PACIFIC RISE']],
    ['MAR', ['SPREADING_CENTER > MID-ATLANTIC RIDGE']],
    ['M.A.R.', ['SPREADING_CENTER > MID-ATLANTIC RIDGE']],
    ['CIR', ['RIDGE_SECTION > CENTRAL INDIAN RIDGE', 'SPREADING_CENTER > CENTRAL INDIAN RIDGE']],
    [
      'SEIR',
      ['RIDGE_SECTION > SOUTHEAST INDIAN RIDGE', 'SPREADING_CENTER > SOUTHEAST INDIAN RIDGE'],
    ],
    [
      'SWIR',
      [
        'FRACTURE_ZONE > SOUTHWEST INDIAN RIDGE',
        'RIDGE_SECTION > SOUTHWEST INDIAN RIDGE',
        'SPREADING_CENTER > SOUTHWEST INDIAN RIDGE',
      ],
    ],
  ])('place %j', (input, paths) => {
    expect(read('features', input, PLACES).paths).toEqual(paths);
  });

  it('gives the short name of a ridge what its full name gives', () => {
    for (const [short, full] of [
      ['EPR', 'East Pacific Rise'],
      ['MAR', 'Mid-Atlantic Ridge'],
      ['CIR', 'Central Indian Ridge'],
      ['SEIR', 'Southeast Indian Ridge'],
      ['SWIR', 'Southwest Indian Ridge'],
    ] as const) {
      expect(read('features', short, PLACES).paths).toEqual(read('features', full, PLACES).paths);
    }
  });

  it.each([
    ['cpx', 'CLINOPYROXENE'],
    ['CPX', 'CLINOPYROXENE'],
    ['opx', 'ORTHOPYROXENE'],
    ['ol', 'OLIVINE'],
    ['plag', 'PLAGIOCLASE'],
    ['grt', 'GARNET'],
  ])('mineral %j in both databases', (input, mineral) => {
    expect(read('minerals', input, mineralsOf('petdb')).paths).toEqual([`mineral > ${mineral}`]);
    expect(read('minerals', input, mineralsOf('astromat')).paths).toEqual([`mineral > ${mineral}`]);
  });

  it.each([
    [
      'HED',
      [
        `${DIFFERENTIATED} > Diogenite`,
        `${DIFFERENTIATED} > Eucrite`,
        `${DIFFERENTIATED} > Howardite`,
      ],
    ],
    [
      'HEDs',
      [
        `${DIFFERENTIATED} > Diogenite`,
        `${DIFFERENTIATED} > Eucrite`,
        `${DIFFERENTIATED} > Howardite`,
      ],
    ],
    ['iron', IRONS],
    ['irons', IRONS],
    ['Iron meteorites', IRONS],
    ['lunar basalt', LUNAR_BASALTS],
    ['Lunar Basalts', LUNAR_BASALTS],
    ['mare basalt', LUNAR_BASALTS],
    ['Mare Basalts', LUNAR_BASALTS],
    ['KREEP basalt', ['LUNAR > BASALT > KREEP BASALT']],
    ['basalt', ['LUNAR > BASALT']],
    ['regolith', ['LUNAR > CORE', 'LUNAR > Soil']],
    ['lunar regolith', ['LUNAR > CORE', 'LUNAR > Soil']],
  ])('sample type %j', (input, paths) => {
    expect(read('sample_types', input, METEORITES).paths).toEqual(paths);
  });

  it.each([
    ['mid-ocean ridge', RIDGES],
    ['mid\u2013ocean ridge', RIDGES],
    ['mid ocean ridges', RIDGES],
    ['Mid-Oceanic Ridge', RIDGES],
    ['island arc', ['VOLCANIC ARC']],
    ['Island arcs', ['VOLCANIC ARC']],
  ])('setting %j', (input, paths) => {
    expect(read('tectonic_settings', input, SETTINGS).paths).toEqual(paths);
  });
});

describe('a common name', () => {
  it('means what it means in its own filter alone', () => {
    expect(namesMeant('tectonic_settings', 'mid-ocean ridge')).not.toEqual([]);
    expect(namesMeant('features', 'mid-ocean ridge')).toEqual([]);
    expect(namesMeant('tectonic_settings', 'EPR')).toEqual([]);
    expect(namesMeant('authors', 'EPR')).toEqual([]);
  });

  it('is nothing else that callers write', () => {
    for (const input of ['', ' ', '-', 'East Pacific Rise', 'Iron, IIIAB', '__proto__']) {
      expect(namesMeant('features', input)).toEqual([]);
      expect(namesMeant('sample_types', input)).toEqual([]);
    }
  });

  it('that a database lacks goes on to the other stages', () => {
    // PetDB has no meteorites, so "iron" there is part of a name, or of none.
    const rocks = recordedVocabulary('petdb-vocabularies-taxons-whole');
    expect(read('sample_types', 'ironstone', rocks).paths).toEqual(['sedimentary > ironstone']);
    expect(read('sample_types', 'iron', rocks).paths).toEqual(['sedimentary > ironstone']);
  });

  it.each([
    ['tectonic_settings', 'island arc', SETTINGS, 'ISLAND ARC ACCRETED'],
    ['sample_types', 'regolith', METEORITES, 'LUNAR > BRECCIA > REGOLITH BRECCIA'],
    ['sample_types', 'iron', METEORITES, 'METEORITE > Stony-iron (Differentiated)'],
  ] as const)(
    'lists the name with its own words as similar: %s %s',
    (filter, input, vocabulary, term) => {
      expect(read(filter, input, vocabulary).similar.map((similar) => similar.term)).toEqual([
        term,
      ]);
    },
  );

  it('returns settings without a note for MORB and with the subtype note for MORB subtypes', () => {
    expect(otherSettings('petdb', 'sample_types', 'MORB')).toEqual({
      settings: 'sample_types to basalt and tectonic_settings to mid-ocean ridge',
    });
    expect(otherSettings('petdb', 'sample_types', 'N-MORB')).toEqual({
      settings: 'sample_types to basalt and tectonic_settings to mid-ocean ridge',
      note: 'PetDB does not record MORB subtypes; separate them by La/Sm with variables La and Sm in rockchem_build_sample_table.',
    });
    expect(otherSettings('astromat', 'sample_types', 'N-MORB')).toBeUndefined();
  });

  it('recognizes only the mare basalt alias for the KREEP notice check', () => {
    expect(isMareBasaltAlias('mare basalt')).toBe(true);
    expect(isMareBasaltAlias('Mare Basalts')).toBe(true);
    expect(isMareBasaltAlias('mare-basalt')).toBe(true);
    expect(isMareBasaltAlias('lunar basalt')).toBe(false);
    expect(isMareBasaltAlias('basalt')).toBe(false);
    expect(isMareBasaltAlias('KREEP basalt')).toBe(false);
  });
});
