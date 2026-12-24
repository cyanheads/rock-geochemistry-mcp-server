/**
 * @fileoverview Names in common use that the databases don't record, or record for something smaller,
 * with what they mean there. Only names with one clear reading belong here.
 * @module services/vocabulary/term-aliases
 */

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

/** Rocks named for where they erupt. No name on record says both, and two filters together do. */
const BASALT_SETTINGS = new Map(
  Object.entries({
    'mid-ocean ridge': ['MORB', 'mid-ocean ridge basalt', 'mid-oceanic ridge basalt'],
    'ocean island': ['OIB', 'ocean island basalt', 'oceanic island basalt'],
    'volcanic arc': ['IAB', 'island arc basalt', 'arc basalt', 'volcanic arc basalt'],
  }).flatMap(([setting, rocks]) => rocks.map((rock) => [looseForm(rock), setting] as const)),
);

/** The tectonic setting in a rock's name, as in MORB. */
export function basaltSetting(input: string): string | undefined {
  return BASALT_SETTINGS.get(looseForm(input));
}

/** Names or paths on record that an input means in this filter. Empty when the table has none. */
export function namesMeant(filter: string, input: string): readonly string[] {
  return NAMES.get(filter)?.get(looseForm(input)) ?? [];
}
