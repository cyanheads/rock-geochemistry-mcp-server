/**
 * @fileoverview Names in common use that the databases don't record, or record for something smaller,
 * with what they mean there. Only names with one clear reading belong here.
 * @module services/vocabulary/term-aliases
 */

import type { DatabaseId, TermFilter } from '../types.js';
import { looseForm } from './name-folding.js';

const IRON_METEORITES = [
  'METEORITE > Iron (Magmatic)',
  'METEORITE > Iron (Non-magmatic)',
  'METEORITE > Iron (Ungrouped)',
];

/** By filter, what is written and the names or paths on record that it means. */
const ALIASES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  features: {
    CIR: ['CENTRAL INDIAN RIDGE'],
    EPR: ['EAST PACIFIC RISE'],
    MAR: ['MID-ATLANTIC RIDGE'],
    SEIR: ['SOUTHEAST INDIAN RIDGE'],
    SWIR: ['SOUTHWEST INDIAN RIDGE'],
  },
  minerals: {
    cpx: ['CLINOPYROXENE'],
    grt: ['GARNET'],
    ol: ['OLIVINE'],
    opx: ['ORTHOPYROXENE'],
    plag: ['PLAGIOCLASE'],
  },
  sample_types: {
    HED: ['Howardite', 'Eucrite', 'Diogenite'],
    // A leaf named `Iron` holds the few that belong to no group.
    iron: IRON_METEORITES,
    'iron meteorite': IRON_METEORITES,
    // Without the path it is the meteorites `Lunar (basalt)` alone, and not the Apollo and Luna samples.
    'lunar basalt': ['LUNAR > BASALT', 'Lunar (basalt)'],
    SNC: ['Martian (shergottite)', 'Martian (nakhlite)', 'Martian (chassignite)'],
  },
  tectonic_settings: {
    'island arc': ['VOLCANIC ARC'],
    'mid-ocean ridge': ['SPREADING CENTER', 'Oceanic spreading center'],
    'mid-oceanic ridge': ['SPREADING CENTER', 'Oceanic spreading center'],
  },
};

const NAMES = new Map(
  Object.entries(ALIASES).map(([filter, names]) => [
    filter,
    new Map(Object.entries(names).map(([written, meant]) => [looseForm(written), meant])),
  ]),
);

/** Filters, and what to set each to. */
type FilterSettings = Readonly<Partial<Record<TermFilter | 'minerals', string>>>;

/** Names in common use, by the settings that cover what they mean. */
function settingsByName(
  groups: readonly (readonly [settings: FilterSettings, names: readonly string[]])[],
): ReadonlyMap<string, FilterSettings> {
  return new Map(
    groups.flatMap(([settings, names]) => names.map((name) => [looseForm(name), settings])),
  );
}

/** A mineral that is recorded under a wider name, and that name. */
const WIDER_MINERALS = settingsByName([
  [{ minerals: 'clinopyroxene' }, ['hedenbergite', 'jadeite']],
  [
    { minerals: 'garnet' },
    [
      'almandine',
      'andradite',
      'grossular',
      'knorringite',
      'majorite',
      'pyrope',
      'spessartine',
      'uvarovite',
    ],
  ],
  [{ minerals: 'olivine' }, ['fayalite', 'forsterite']],
  [{ minerals: 'orthopyroxene' }, ['ferrosilite', 'hypersthene']],
  [{ minerals: 'plagioclase' }, ['andesine', 'bytownite', 'labradorite']],
]);

/** Rocks named for where they erupt. No name on record says both, and two filters together do. */
const BASALTS_BY_SETTING = settingsByName([
  [
    { sample_types: 'basalt', tectonic_settings: 'mid-ocean ridge' },
    ['MORB', 'mid-ocean ridge basalt', 'mid-oceanic ridge basalt'],
  ],
  [
    { sample_types: 'basalt', tectonic_settings: 'ocean island' },
    ['OIB', 'ocean island basalt', 'oceanic island basalt'],
  ],
  [
    { sample_types: 'basalt', tectonic_settings: 'volcanic arc' },
    ['IAB', 'island arc basalt', 'arc basalt', 'volcanic arc basalt'],
  ],
]);

/** Places that a mission went to. Astromat has missions as expeditions, and craters as features. */
const MISSIONS = settingsByName([
  [
    { expeditions: 'APOLLO 11' },
    ['Apollo 11', 'Mare Tranquillitatis', 'Sea of Tranquility', 'Tranquility Base'],
  ],
  [{ expeditions: 'APOLLO 12' }, ['Apollo 12']],
  [{ expeditions: 'APOLLO 14' }, ['Apollo 14', 'Fra Mauro']],
  [{ expeditions: 'APOLLO 15' }, ['Apollo 15', 'Hadley-Apennine']],
  [{ expeditions: 'APOLLO 16' }, ['Apollo 16', 'Descartes', 'Descartes Highlands']],
  [{ expeditions: 'APOLLO 17' }, ['Apollo 17', 'Taurus-Littrow']],
  [{ expeditions: "CHANG'E 5" }, ["Chang'e 5"]],
  [{ expeditions: 'HAYABUSA2' }, ['Hayabusa2', 'Ryugu']],
  [{ expeditions: 'LUNA 16' }, ['Luna 16', 'Mare Fecunditatis', 'Sea of Fertility']],
  [{ expeditions: 'LUNA 20' }, ['Luna 20']],
  [{ expeditions: 'LUNA 24' }, ['Luna 24', 'Mare Crisium', 'Sea of Crises']],
  [{ expeditions: 'OSIRIS-REX' }, ['OSIRIS-REx', 'Bennu']],
]);

function settingsFor(
  database: DatabaseId,
  filter: string,
  input: string,
): FilterSettings | undefined {
  const name = looseForm(input);
  if (filter === 'minerals') return WIDER_MINERALS.get(name);
  // Astromat has no tectonic settings, and PetDB no missions.
  if (database === 'petdb') return BASALTS_BY_SETTING.get(name);
  return filter === 'features' ? MISSIONS.get(name) : undefined;
}

/**
 * The filters that cover a name the database doesn't have: `sample_types to basalt and
 * tectonic_settings to mid-ocean ridge` for MORB. Ask only once the name is known to be missing.
 */
export function otherSettings(
  database: DatabaseId,
  filter: string,
  input: string,
): string | undefined {
  const settings = settingsFor(database, filter, input);
  return (
    settings &&
    Object.entries(settings)
      .map(([name, value]) => `${name} to ${value}`)
      .join(' and ')
  );
}

/** Names or paths on record that an input means in this filter. Empty when the table has none. */
export function namesMeant(filter: string, input: string): readonly string[] {
  return NAMES.get(filter)?.get(looseForm(input)) ?? [];
}
