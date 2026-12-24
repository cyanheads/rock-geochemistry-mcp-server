/**
 * @fileoverview Astromat sample name normalization: all 74 Meteoritical Bulletin dense-collection-area
 * abbreviations (bidirectional), trailing `meteorite` stripping, and `Apollo <5-digit>` stripping.
 * Pure, linear-time in input length.
 * @module services/samples/astromat-names
 */

import { distinct } from '../measurements/order.js';
import { plainText, unaccented } from '../vocabulary/name-folding.js';
import { joinedNumber } from './name-parts.js';

/** How a region's abbreviated prefix joins to a numeric meteorite designation on record. */
type PrefixJoin = 'hyphen' | 'hyphen-or-space' | 'space';

/** One Meteoritical Bulletin dense-collection-area region present on Astromat. */
export interface MeteoriteRegion {
  /** True for the 9 Antarctic regions that also have pre-1982 `<code>A<digits>` names on record. */
  readonly antarcticA?: boolean;
  /** Standard Meteoritical Bulletin prefix code (without separator). */
  readonly code: string;
  /** True for `ALH`, which also records compact `ALH85-1`..`ALH85-9` without a space. */
  readonly compactDigits?: boolean;
  /** Official full name first, followed by accepted spelling variants (Mt., unaccented, spacing). */
  readonly fullNames: readonly [string, ...string[]];
  /** Default is `'space'`. Single-letter codes require an explicit separator (`-`, or `-`/` `). */
  readonly join?: PrefixJoin;
}

/**
 * All 74 Meteoritical Bulletin dense-collection-area regions on Astromat.
 *
 * Guards encoded by `join` and numeric designation checks:
 * - `A-` and `A ` (space) are Asuka; bare `A\d+` (`A0002`, `C0002`) is Ryugu, never Asuka.
 * - `B-` requires a hyphen (`B-7901`, `B-7904`).
 * - `Y-` requires a separator (`Y-791197`); `Yamato A`/`B` have non-numeric suffixes and stay exact.
 * - `SAN ` only expands before digits (`San Angelo` stays untouched).
 * - `AH ` is `Al Huqf` (`AH 011`), never `Al Haggounia`.
 */
export const METEORITE_REGIONS: readonly MeteoriteRegion[] = [
  { code: 'ALH', fullNames: ['Allan Hills'], antarcticA: true, compactDigits: true },
  { code: 'Y', fullNames: ['Yamato'], join: 'hyphen' },
  { code: 'NWA', fullNames: ['Northwest Africa'] },
  { code: 'EET', fullNames: ['Elephant Moraine'], antarcticA: true },
  { code: 'LEW', fullNames: ['Lewis Cliff'] },
  { code: 'QUE', fullNames: ['Queen Alexandra Range'] },
  { code: 'A', fullNames: ['Asuka'], join: 'hyphen-or-space' },
  { code: 'MIL', fullNames: ['Miller Range'] },
  { code: 'GRO', fullNames: ['Grosvenor Mountains'] },
  { code: 'PCA', fullNames: ['Pecora Escarpment'] },
  { code: 'DaG', fullNames: ['Dar al Gani'] },
  { code: 'Dho', fullNames: ['Dhofar'] },
  { code: 'RKP', fullNames: ['Reckling Peak'], antarcticA: true },
  { code: 'MET', fullNames: ['Meteorite Hills'], antarcticA: true },
  { code: 'MAC', fullNames: ['MacAlpine Hills'] },
  { code: 'LAP', fullNames: ['LaPaz Icefield', 'La Paz Icefield'] },
  { code: 'FRO', fullNames: ['Frontier Mountain'] },
  { code: 'DOM', fullNames: ['Dominion Range'] },
  { code: 'GRA', fullNames: ['Graves Nunataks'] },
  { code: 'HaH', fullNames: ['Hammadah al Hamra'] },
  { code: 'LAR', fullNames: ['Larkman Nunatak'] },
  { code: 'TIL', fullNames: ['Thiel Mountains'] },
  { code: 'SaU', fullNames: ['Sayh al Uhaymir'] },
  { code: 'RC', fullNames: ['Roosevelt County'] },
  { code: 'GRV', fullNames: ['Grove Mountains'] },
  { code: 'WIS', fullNames: ['Wisconsin Range'] },
  { code: 'JaH', fullNames: ['Jiddat al Harasis'] },
  { code: 'DRP', fullNames: ['Derrick Peak'], antarcticA: true },
  { code: 'LON', fullNames: ['Lonewolf Nunataks'] },
  { code: 'RBT', fullNames: ['Roberts Massif'] },
  { code: 'PAT', fullNames: ['Patuxent Range'] },
  { code: 'BTN', fullNames: ['Bates Nunataks'], antarcticA: true },
  { code: 'PRE', fullNames: ['Mount Prestrud', 'Mt. Prestrud', 'Mt Prestrud'] },
  { code: 'Tnz', fullNames: ['Tanezrouft'] },
  { code: 'PRA', fullNames: ['Mount Pratt', 'Mt. Pratt', 'Mt Pratt'] },
  { code: 'SCO', fullNames: ['Scott Glacier'] },
  { code: 'B', fullNames: ['Belgica'], join: 'hyphen' },
  { code: 'BUC', fullNames: ['Buckley Island'] },
  { code: 'CMS', fullNames: ['Cumulus Hills'] },
  { code: 'EM', fullNames: ['El M\u00e9dano', 'El Medano'] },
  { code: 'GEO', fullNames: ['Geologists Range'] },
  { code: 'HOW', fullNames: ['Mount Howe', 'Mt. Howe', 'Mt Howe'] },
  { code: 'MCY', fullNames: ['MacKay Glacier'] },
  { code: 'NEA', fullNames: ['Northeast Africa'] },
  { code: 'RaS', fullNames: ['Ramlat as Sahmah'] },
  { code: 'DAV', fullNames: ['David Glacier'] },
  { code: 'DEW', fullNames: ['Mount DeWitt', 'Mt. DeWitt', 'Mt DeWitt'] },
  { code: 'MBR', fullNames: ['Mount Baldr', 'Mt. Baldr', 'Mt Baldr'], antarcticA: true },
  { code: 'RF', fullNames: ['Ramlat Fasad'] },
  { code: 'SAN', fullNames: ['Sandford Cliffs'] },
  { code: 'TYR', fullNames: ['Taylor Glacier'] },
  { code: 'UaH', fullNames: ['Uruq al Hadd'] },
  { code: 'WSG', fullNames: ['Mount Wisting', 'Mt. Wisting', 'Mt Wisting'] },
  { code: 'AaU', fullNames: ["Abar al 'Uj", 'Abar al Uj'] },
  { code: 'AH', fullNames: ['Al Huqf'] },
  { code: 'AP', fullNames: ['Arabian Peninsula'] },
  { code: 'BEC', fullNames: ['Beckett Nunatak'] },
  { code: 'BOW', fullNames: ['Bowden N\u00e9v\u00e9', 'Bowden Neve'] },
  { code: 'CeC', fullNames: ['Caleta el Cobre'] },
  { code: 'CRE', fullNames: ['Mount Crean', 'Mt. Crean', 'Mt Crean'] },
  { code: 'DNG', fullNames: ["D'Angelo Bluff", 'DAngelo Bluff'] },
  { code: 'EA', fullNames: ['Erg Atouila'] },
  { code: 'EC', fullNames: ['Erg Chech'] },
  { code: 'ILD', fullNames: ['Inland Forts'] },
  { code: 'KG', fullNames: ['Ksar Ghilane'] },
  { code: 'KLE', fullNames: ['Klein Glacier'] },
  { code: 'LoV', fullNames: ['Los Vientos'] },
  { code: 'MIB', fullNames: ['Miller Butte'] },
  { code: 'OTT', fullNames: ['Outpost Nunatak'], antarcticA: true },
  { code: 'PGP', fullNames: ['Purgatory Peak'], antarcticA: true },
  { code: 'QC', fullNames: ['Ququkesu'] },
  { code: 'SaW', fullNames: ['Sacramento Wash'] },
  { code: 'SuV', fullNames: ['Superior Valley'] },
  { code: 'SZA', fullNames: ['Szabo Bluff'] },
];

interface FullNameIndexEntry {
  readonly folded: string;
  readonly region: MeteoriteRegion;
}

/** Longest folded full names first so a more specific name always matches before a shorter prefix. */
const FULL_NAME_INDEX: readonly FullNameIndexEntry[] = METEORITE_REGIONS.flatMap((region) =>
  region.fullNames.map((name) => ({ folded: unaccented(name), region })),
).toSorted((a, b) => b.folded.length - a.folded.length);

/** Code lookup by lowercase prefix, plus `<code>a` entries for the 9 Antarctic A-prefixed regions. */
const BY_CODE = new Map<
  string,
  { readonly isAntarcticA: boolean; readonly region: MeteoriteRegion }
>();
for (const region of METEORITE_REGIONS) {
  BY_CODE.set(region.code.toLowerCase(), { isAntarcticA: false, region });
  if (region.antarcticA) {
    BY_CODE.set(`${region.code.toLowerCase()}a`, { isAntarcticA: true, region });
  }
}

/** Standalone trailing `meteorite` after at least one non-space token. */
const TRAILING_METEORITE = /^(.+\S)\s+meteorite$/i;

/** `Apollo ` before a 5-digit Apollo mission number (with optional thousands comma or split). */
const APOLLO_PREFIX = /^apollo\s+((?:1[0245]|[67]\d),?\d{3}(?:,.*)?)$/i;

/** Anchored linear-time split of a leading 1-to-4-letter ASCII code, optional separator, and rest. */
const CODE_PREFIX = /^([a-z]{1,4})([- ]?)(.+)$/i;

/** Leading ASCII digit. */
const STARTS_WITH_DIGIT = /^\d/;

/** Antarctic pre-1982 `A` designation: `A76001` or `A 76001`. */
const ANTARCTIC_A_DESIGNATION = /^a\s*(\d.*)$/i;

/** Single-letter separator-required prefixes (`A-`, `A `, `B-`, `Y-`) where punctuation cannot be dropped. */
const SEPARATOR_SENSITIVE_FORM = /^[aby][- ]/i;

/**
 * Whether dropping punctuation on `form` (as `looseForm` and `holds` do) would collapse a
 * single-letter Meteoritical Bulletin prefix (`A-0002`, `A 09004`, `B-7904`, `Y-791197`) onto a
 * different series such as Ryugu `A0002`.
 */
export function isSeparatorSensitiveForm(form: string): boolean {
  return SEPARATOR_SENSITIVE_FORM.test(form);
}

/** Emits the abbreviated form(s) of a region given a numeric (or Antarctic `A<digits>`) designation. */
function abbreviate(region: MeteoriteRegion, designation: string): string[] {
  const { antarcticA = false, code, compactDigits = false, join = 'space' } = region;
  if (antarcticA) {
    const aMatch = ANTARCTIC_A_DESIGNATION.exec(designation);
    if (aMatch?.[1] !== undefined) {
      return [`${code}A${aMatch[1]}`, `${code} A${aMatch[1]}`];
    }
  }
  if (!STARTS_WITH_DIGIT.test(designation)) return [];
  if (join === 'hyphen') return [`${code}-${designation}`];
  if (join === 'hyphen-or-space') return [`${code}-${designation}`, `${code} ${designation}`];
  return compactDigits
    ? [`${code} ${designation}`, `${code}${designation}`]
    : [`${code} ${designation}`];
}

/** Emits the abbreviated prefix(es) for a bare full region name (used in partial searches). */
function barePrefix(region: MeteoriteRegion): string[] {
  const { code, join = 'space' } = region;
  if (join === 'hyphen') return [`${code}-`];
  if (join === 'hyphen-or-space') return [`${code}-`, `${code} `];
  return [`${code} `];
}

/** Expands or contracts a Meteoritical Bulletin name in either direction. */
function expandRegionForms(text: string): string[] {
  const folded = unaccented(text);

  // Direction 1: Full name -> abbreviation(s).
  for (const entry of FULL_NAME_INDEX) {
    if (folded === entry.folded) return barePrefix(entry.region);
    if (!folded.startsWith(entry.folded)) continue;
    const sep = folded[entry.folded.length];
    if (sep !== ' ' && sep !== '-') continue;
    const designation = folded.slice(entry.folded.length + 1).trim();
    if (designation === '') continue;
    return abbreviate(entry.region, designation);
  }

  // Direction 2: Abbreviation -> canonical abbreviation(s) + official full name.
  const match = CODE_PREFIX.exec(text);
  if (!match) return [];
  const [, rawLetters = '', sep = '', rawRest = ''] = match;
  const hit = BY_CODE.get(rawLetters.toLowerCase());
  if (!hit) return [];

  const { isAntarcticA, region } = hit;
  const rest = rawRest.trim();
  const [canonicalFull] = region.fullNames;

  if (isAntarcticA) {
    // e.g. ALHA76001 or ALHA 76001 -> ALHA76001, Allan Hills A76001.
    if (!STARTS_WITH_DIGIT.test(rest)) return [];
    return [`${region.code}A${rest}`, `${canonicalFull} A${rest}`];
  }

  const join = region.join ?? 'space';
  if (join !== 'space') {
    // B- requires hyphen strictly; Y- and A-/A  accept hyphen or space (never bare Y\d+ or A\d+).
    if (region.code === 'B' && sep !== '-') return [];
    if (sep !== '-' && sep !== ' ') return [];
    if (!STARTS_WITH_DIGIT.test(rest)) return [];
    return [...abbreviate(region, rest), `${canonicalFull} ${rest}`];
  }

  // Space-joined 2..4 letter prefixes: check Antarctic `ALH A76001` first, then numeric designations.
  if (region.antarcticA) {
    const aMatch = ANTARCTIC_A_DESIGNATION.exec(rest);
    if (aMatch?.[1] !== undefined) {
      return [`${region.code}A${aMatch[1]}`, `${canonicalFull} A${aMatch[1]}`];
    }
  }
  if (!STARTS_WITH_DIGIT.test(rest)) return [];
  return [...abbreviate(region, rest), `${canonicalFull} ${rest}`];
}

/** One normalized search/ranking variant derived from an Astromat sample input. */
export interface AstromatVariant {
  readonly form: string;
  /**
   * True for Meteoritical Bulletin abbreviation/full-name expansions, which only match at the start
   * of a recorded name (so `A ` / `A-` never hit `Calet[a ]el Cobre` mid-string).
   */
  readonly prefixOnly: boolean;
}

/**
 * Unaccented lowercase form that preserves a trailing space on prefix forms such as `A ` or `NWA `
 * (which `unaccented()` trims).
 */
export function foldAstromatPrefix(form: string): string {
  const folded = unaccented(form);
  return form.endsWith(' ') ? `${folded} ` : folded;
}

/**
 * Normalized Astromat name variants derived from a caller's input, excluding the raw input itself:
 * trailing `meteorite` stripped, `Apollo <5-digit>` stripped, thousands comma joined, and
 * bidirectional Meteoritical Bulletin abbreviations/expansions.
 *
 * Raw input always takes precedence before these forms in matching and ranking.
 */
export function astromatVariants(input: string): AstromatVariant[] {
  const plain = plainText(input);
  if (plain === '') return [];

  const bases: string[] = [plain];

  // Strip standalone trailing `meteorite` (e.g. `murchison meteorite` -> `murchison`,
  // `Northwest Africa 7034 meteorite` -> `Northwest Africa 7034`).
  const withoutMeteorite = TRAILING_METEORITE.exec(plain)?.[1]?.trim();
  if (withoutMeteorite) bases.push(withoutMeteorite);

  // Strip `Apollo ` before a 5-digit Apollo mission number (`Apollo 15555`, `Apollo 15,555`).
  // Leaves `APOLLO 15` and `APOLLO 17` untouched.
  for (const base of [...bases]) {
    const apolloNumber = APOLLO_PREFIX.exec(base)?.[1];
    if (apolloNumber) {
      bases.push(apolloNumber);
      const joined = joinedNumber(apolloNumber);
      if (joined !== apolloNumber) bases.push(joined);
    }
    const joined = joinedNumber(base);
    if (joined !== base) bases.push(joined);
  }

  const byForm = new Map<string, AstromatVariant>();
  const add = (form: string, prefixOnly: boolean) => {
    if (form === plain) return;
    const existing = byForm.get(form);
    if (!existing || (existing.prefixOnly && !prefixOnly)) {
      byForm.set(form, { form, prefixOnly });
    }
  };

  for (const base of distinct(bases)) {
    add(base, false);
    for (const form of expandRegionForms(base)) {
      add(form, true);
    }
  }

  return [...byForm.values()];
}

/** Normalized Astromat name forms derived from a caller's input, excluding the raw input itself. */
export function astromatNormalizedForms(input: string): string[] {
  return astromatVariants(input).map(({ form }) => form);
}
