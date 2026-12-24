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

/**
 * The loose material of the Moon's surface: soil, and the cores taken from it. The one name on record
 * with the word is `REGOLITH BRECCIA`, a rock made from it.
 */
const LUNAR_REGOLITH = ['LUNAR > Soil', 'LUNAR > CORE'];

/** Without the path it is the meteorites `Lunar (basalt)` alone, and not the Apollo and Luna samples. */
const LUNAR_BASALT = ['LUNAR > BASALT', 'Lunar (basalt)'];

const MARE_BASALT = looseForm('mare basalt');

/** By filter, what is written and the names or paths on record that it means. */
const ALIASES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  features: {
    CIR: ['CENTRAL INDIAN RIDGE'],
    EPR: ['EAST PACIFIC RISE'],
    // The island group is on record under both, with 5,000 and 88,000 values.
    Hawaii: ['HAWAII', 'HAWAIIAN'],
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
    'lunar basalt': LUNAR_BASALT,
    'lunar regolith': LUNAR_REGOLITH,
    // Astromat has no mare taxon; LUNAR > BASALT holds mare basalts together with KREEP BASALT.
    'mare basalt': LUNAR_BASALT,
    regolith: LUNAR_REGOLITH,
    SNC: ['Martian (shergottite)', 'Martian (nakhlite)', 'Martian (chassignite)'],
  },
  tectonic_settings: {
    'island arc': ['VOLCANIC ARC'],
    'mid-ocean ridge': ['SPREADING CENTER', 'Oceanic spreading center'],
    'mid-oceanic ridge': ['SPREADING CENTER', 'Oceanic spreading center'],
    'spreading center': ['SPREADING CENTER', 'Oceanic spreading center'],
    'spreading centre': ['SPREADING CENTER', 'Oceanic spreading center'],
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

/** A filter redirect with an optional follow-up sentence when the database lacks the subtype. */
interface SettingsEntry {
  readonly note?: string;
  readonly settings: FilterSettings;
}

/** Names in common use, by the settings that cover what they mean. */
function settingsByName(
  groups: readonly (readonly [settings: FilterSettings, names: readonly string[], note?: string])[],
): ReadonlyMap<string, SettingsEntry> {
  return new Map(
    groups.flatMap(([settings, names, note]) =>
      names.map((name) => [
        looseForm(name),
        note === undefined ? { settings } : { note, settings },
      ]),
    ),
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

const MORB_SETTINGS: FilterSettings = {
  sample_types: 'basalt',
  tectonic_settings: 'mid-ocean ridge',
};

const MORB_SUBTYPE_NOTE =
  'PetDB does not record MORB subtypes; separate them by La/Sm with variables La and Sm in rockchem_build_sample_table.';

/** Rocks named for where they erupt. No name on record says both, and two filters together do. */
const BASALTS_BY_SETTING = settingsByName([
  [MORB_SETTINGS, ['MORB', 'mid-ocean ridge basalt', 'mid-oceanic ridge basalt']],
  [
    MORB_SETTINGS,
    [
      'N-MORB',
      'normal MORB',
      'N-type MORB',
      'E-MORB',
      'enriched MORB',
      'E-type MORB',
      'T-MORB',
      'transitional MORB',
      'T-type MORB',
      'D-MORB',
      'depleted MORB',
      'D-type MORB',
      'P-MORB',
      'plume MORB',
      'P-type MORB',
    ],
    MORB_SUBTYPE_NOTE,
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

/**
 * Places that a mission went to. Astromat has missions as expeditions, craters as features, and
 * asteroids as sample types: many analyses of an asteroid's samples name no expedition.
 */
const MISSIONS = settingsByName([
  [{ sample_types: 'BENNU' }, ['Bennu']],
  [{ sample_types: 'ITOKAWA' }, ['Itokawa', 'Hayabusa']],
  [{ sample_types: 'RYUGU' }, ['Ryugu']],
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
  [{ expeditions: 'HAYABUSA2' }, ['Hayabusa2']],
  [{ expeditions: 'LUNA 16' }, ['Luna 16', 'Mare Fecunditatis', 'Sea of Fertility']],
  [{ expeditions: 'LUNA 20' }, ['Luna 20']],
  [{ expeditions: 'LUNA 24' }, ['Luna 24', 'Mare Crisium', 'Sea of Crises']],
  [{ expeditions: 'OSIRIS-REX' }, ['OSIRIS-REx']],
]);

function settingsFor(
  database: DatabaseId,
  filter: string,
  input: string,
): SettingsEntry | undefined {
  const name = looseForm(input);
  if (filter === 'minerals') return WIDER_MINERALS.get(name);
  // Astromat has no tectonic settings, and PetDB no missions.
  if (database === 'petdb') return BASALTS_BY_SETTING.get(name);
  return filter === 'features' || filter === 'expeditions' ? MISSIONS.get(name) : undefined;
}

/** The filter-setting phrase and any follow-up note for a name a database lacks. */
export interface OtherSettings {
  readonly note?: string;
  readonly settings: string;
}

/**
 * The filters that cover a name the database doesn't have: `sample_types to basalt and
 * tectonic_settings to mid-ocean ridge` for MORB, with an optional follow-up note for subtypes that
 * the database doesn't record. Ask only once the name is known to be missing.
 */
export function otherSettings(
  database: DatabaseId,
  filter: string,
  input: string,
): OtherSettings | undefined {
  const entry = settingsFor(database, filter, input);
  if (!entry) return;
  const settings = Object.entries(entry.settings)
    .map(([name, value]) => `${name} to ${value}`)
    .join(' and ');
  return entry.note === undefined ? { settings } : { note: entry.note, settings };
}

/** Names or paths on record that an input means in this filter. Empty when the table has none. */
export function namesMeant(filter: string, input: string): readonly string[] {
  return NAMES.get(filter)?.get(looseForm(input)) ?? [];
}

/** Whether a `sample_types` input is the `mare basalt` alias, which pulls in `KREEP BASALT`. */
export function isMareBasaltAlias(input: string): boolean {
  return looseForm(input) === MARE_BASALT;
}
