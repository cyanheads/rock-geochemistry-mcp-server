/**
 * @fileoverview The filters every data tool shares: their input fields, their aliases, and the
 * checks that need nothing but the input.
 * @module mcp-server/tools/shared/filters
 */

import { z } from '@cyanheads/mcp-ts-core';
import { losesLongitudes } from '../../../services/earthchem/area-geometry.js';
import { conflictingFilters, noFilter } from '../../../services/errors.js';
import { materialFilter, nodePath } from '../../../services/resolved-query.js';
import {
  type Area,
  DATABASE_IDS,
  type FilterInput,
  MATERIALS,
  type Material,
  type MaterialSelection,
  type ResolvedQuery,
  TERM_FILTERS,
  YEAR_LIMITS,
  type YearRange,
} from '../../../services/types.js';
import { isMareBasaltAlias } from '../../../services/vocabulary/term-aliases.js';
import { notices } from './notices.js';
import { blankAsUnset, blankItemsAsUnset, nameInput, textInput } from './schemas.js';
import { checkSearchInput } from './searchable-input.js';

/* ------------------------------------------------------------------ */
/* Input fields                                                        */
/* ------------------------------------------------------------------ */

const MAX_TERMS = 20;
const MAX_SAMPLES = 50;

function names(max: number, item: string, description: string) {
  return blankItemsAsUnset(z.array(nameInput.describe(item)).max(max).optional()).describe(
    description,
  );
}

const longitude = z.number().min(-180).max(180);
const latitude = z.number().min(-90).max(90);

/** The `database` input. */
export const databaseInput = blankAsUnset(z.enum(DATABASE_IDS).default('petdb')).describe(
  'petdb (Earth) or astromat (Moon, meteorites, asteroids). Sample IDs and citation numbers belong to one database, so set the one they came from.',
);

const MATERIAL_VALUES =
  'rock: whole rock and glass, and on astromat soil. whole_rock or glass: that one alone. mineral: mineral grains. inclusion: inclusions in minerals. melt_inclusion: glass inclusions only. component: parts such as chondrules, matrix, and leachates, astromat only. any: everything.';

const materialInput = blankAsUnset(z.enum(MATERIALS).optional());
const yearInput = blankAsUnset(
  z.number().int().min(YEAR_LIMITS.from).max(YEAR_LIMITS.to).optional(),
);

/** The `publication` input. */
export const publicationInput = blankAsUnset(textInput.optional()).describe(
  'A DOI, DOI URL or citation_number in this database. A DOI may select several papers. If only a shorter DOI matches, a notice identifies any unrecognized trailing path.',
);

/**
 * Every shared filter and `database`, to spread into `z.object({ … })`. `material` stays unset when
 * the caller leaves it out, so that a default can be told from a choice. `readFilters` applies it.
 */
export const analysisFilterFields = {
  database: databaseInput,
  sample_types: names(
    MAX_TERMS,
    'A name or a path.',
    'Rock or meteorite types, or an asteroid: "basalt", "harzburgite", "CI chondrite", "Bennu", or a path such as "igneous > volcanic > mafic". A type includes everything under it.',
  ),
  features: names(
    MAX_TERMS,
    'A place name.',
    'Named places: "East Pacific Rise", "Iceland". On astromat, a country of find, a crater, or a landing site.',
  ),
  tectonic_settings: names(
    MAX_TERMS,
    'A setting.',
    'Tectonic settings: "spreading center", "ocean island", "volcanic arc". For mid-ocean ridge basalt (MORB), use "spreading center" with sample_types "basalt". petdb only.',
  ),
  material: materialInput.describe(`What was analyzed. Default rock. ${MATERIAL_VALUES}`),
  minerals: names(
    MAX_TERMS,
    'A mineral.',
    'Analyses of grains of these minerals: "olivine". Sets material to mineral. For minerals inside other minerals, such as garnet in diamond, set material to inclusion and leave this unset.',
  ),
  components: names(
    MAX_TERMS,
    'A component.',
    'Analyses of these parts: "chondrule", "CAI", "matrix". Sets material to component. astromat only.',
  ),
  samples: names(
    MAX_SAMPLES,
    'A sample name or ID.',
    `Up to ${MAX_SAMPLES} sample names or IDs, each with a letter or number. PetDB tries spaces for hyphens and vice versa on a whole-name miss. On astromat try "Allende" or "15555".`,
  ),
  bbox: blankAsUnset(
    z
      .object({
        west: longitude.describe('Western edge. Greater than east to cross the antimeridian.'),
        south: latitude.describe('Southern edge.'),
        east: longitude.describe('Eastern edge.'),
        north: latitude.describe('Northern edge.'),
      })
      .optional(),
  ).describe('Box in decimal degrees. petdb only. Use one of bbox, near, and polygon.'),
  near: blankAsUnset(
    z
      .object({
        latitude: latitude.describe('Latitude of the centre.'),
        longitude: longitude.describe('Longitude of the centre.'),
        radius_km: z.number().min(0.1).max(2_000).describe('Radius in kilometres, 0.1 to 2,000.'),
      })
      .optional(),
  ).describe('Circle around a point. petdb only.'),
  polygon: blankItemsAsUnset(
    z
      .array(
        z
          .tuple([longitude.describe('Longitude.'), latitude.describe('Latitude.')])
          .describe('[longitude, latitude].'),
      )
      .min(3)
      .max(200)
      .optional(),
  ).describe('Ring of 3 to 200 [longitude, latitude] points, closed automatically. petdb only.'),
  expeditions: names(
    MAX_TERMS,
    'An expedition.',
    'Expedition or cruise names, such as "APOLLO 15" with database astromat.',
  ),
  authors: names(MAX_TERMS, 'An author.', 'Authors of the source paper: "Doe" or "Doe, J.".'),
  laboratories: names(
    MAX_TERMS,
    'A laboratory.',
    'Match any listed lab. In analyses, summaries and tables each value must match both the laboratory and method filters when supplied.',
  ),
  methods: names(
    MAX_TERMS,
    'A method name or code.',
    'Analytical methods, by full name or code: "TIMS", "EMP", "ELECTRON MICROPROBE". Keeps only values measured by these methods. On astromat, combine with another narrowing filter.',
  ),
  publication: publicationInput,
  year_from: yearInput.describe('Earliest publication year, inclusive.'),
  year_to: yearInput.describe('Latest publication year, inclusive.'),
};

/** The same fields for tools that don't default `material`: `rockchem_list_terms`. */
export const scopeFilterFields = {
  ...analysisFilterFields,
  material: materialInput.describe(`What was analyzed. Unset means any. ${MATERIAL_VALUES}`),
};

const { samples: _samples, ...sampleSearchFields } = scopeFilterFields;

/** The fields of `rockchem_search_samples`: no `samples`, and `material` isn't defaulted. */
export const sampleSearchFilterFields = sampleSearchFields;

const { publication: _publication, ...publicationSearchFields } = scopeFilterFields;

/**
 * The fields of `rockchem_search_publications`: no `publication`, which finds a paper there and
 * doesn't filter what was measured, and `material` isn't defaulted.
 */
export const publicationSearchFilterFields = publicationSearchFields;

/** `inputAliases` of every tool with these filters. */
export const filterAliases = {
  rock_types: 'sample_types',
  taxons: 'sample_types',
  places: 'features',
  locations: 'features',
  doi: 'publication',
} as const;

/* ------------------------------------------------------------------ */
/* Reading them                                                        */
/* ------------------------------------------------------------------ */

/** Any tool's parsed input. Fields that aren't filters are ignored. */
export type FilterFields = Partial<
  Omit<z.output<z.ZodObject<typeof analysisFilterFields>>, 'database'>
> & {
  /** Part of a sample name, `rockchem_search_samples` only. */
  readonly name?: string | undefined;
  readonly variables?: readonly string[] | undefined;
};

/** What `readFilters` returns. */
interface ReadFilters {
  readonly filters: FilterInput;
  /** True when `rock` was filled in, which calls for `notices.materialDefaulted`. */
  readonly materialDefaulted: boolean;
}

function selectMaterial(
  input: FilterFields,
  fallback: Material,
): Pick<ReadFilters, 'materialDefaulted'> & { readonly material: MaterialSelection } {
  const { components, material, minerals } = input;
  if (minerals && components) {
    throw conflictingFilters(
      ['minerals', 'components'],
      'minerals and components were both given, and an analysis is of one or the other.',
    );
  }
  const named = minerals
    ? ({ kind: 'mineral', filter: 'minerals', names: minerals } as const)
    : components && ({ kind: 'component', filter: 'components', names: components } as const);
  if (named) {
    const { filter, kind } = named;
    if (material !== undefined && material !== kind) {
      throw conflictingFilters(
        [filter, 'material'],
        `${filter} was given with material ${material}, and it needs material ${kind} or none.`,
      );
    }
    return { material: { kind, names: named.names }, materialDefaulted: false };
  }
  const kind = material ?? fallback;
  return {
    material: kind === 'mineral' || kind === 'component' ? { kind, names: [] } : { kind },
    materialDefaulted: material === undefined && fallback !== 'any',
  };
}

function selectArea({ bbox, near, polygon }: FilterFields): Area | undefined {
  const areas: Area[] = [];
  if (bbox) areas.push({ kind: 'bbox', ...bbox });
  if (near) {
    const { latitude, longitude, radius_km: radiusKm } = near;
    areas.push({ kind: 'near', latitude, longitude, radiusKm });
  }
  if (polygon) areas.push({ kind: 'polygon', points: polygon });
  if (areas.length > 1) {
    const kinds = areas.map(({ kind }) => kind);
    throw conflictingFilters(
      kinds,
      `${kinds.join(' and ')} were given, and a call takes one area.`,
    );
  }
  return areas[0];
}

function selectYears({ year_from: from, year_to: to }: FilterFields): YearRange | undefined {
  if (from !== undefined && to !== undefined) {
    if (from > to) {
      throw conflictingFilters(
        ['year_from', 'year_to'],
        `year_from ${from} is after year_to ${to}.`,
      );
    }
    return { from, to };
  }
  if (from !== undefined) return { from };
  return to === undefined ? undefined : { to };
}

/**
 * Whether anything in the filters limits a call to part of the database. A material, a year range,
 * and variables don't: each matches too much on its own.
 */
export function isNarrowing(filters: FilterInput): boolean {
  const { area, material, publication, sampleName, samples, terms } = filters;
  return (
    Object.keys(terms).length > 0 ||
    samples.length > 0 ||
    area !== undefined ||
    publication !== undefined ||
    sampleName !== undefined ||
    ('names' in material && material.names.length > 0)
  );
}

/** Whether any filter is set at all, material, years, and variables included. */
export function hasFilters(filters: FilterInput): boolean {
  return (
    isNarrowing(filters) ||
    filters.material.kind !== 'any' ||
    filters.years !== undefined ||
    filters.variables.length > 0
  );
}

/**
 * Turns a tool's parsed input into the filters a source resolves. It refuses what the input alone
 * shows to be wrong; `DatabaseSource.resolve` checks names, areas, and what the database supports.
 *
 * @param options - `defaultMaterial` is `rock` for tools that read values and `any` for the rest.
 * `requireNarrowing` is true for a tool that reads analyses whatever else was given.
 * @throws `conflicting_filters`, and `no_filter` when `requireNarrowing` is set
 */
export function readFilters(
  input: FilterFields,
  options: { readonly defaultMaterial: 'any' | 'rock'; readonly requireNarrowing: boolean },
): ReadFilters {
  checkSearchInput('name', input.name);
  for (const sample of input.samples ?? []) checkSearchInput('samples', sample);
  const { material, materialDefaulted } = selectMaterial(input, options.defaultMaterial);
  const area = selectArea(input);
  const years = selectYears(input);
  const given = TERM_FILTERS.flatMap((filter) => {
    const values = input[filter];
    return values ? [[filter, values] as const] : [];
  });
  const filters: FilterInput = {
    material,
    samples: input.samples ?? [],
    terms: Object.fromEntries(given),
    variables: input.variables ?? [],
    ...(area && { area }),
    ...(input.name !== undefined && { sampleName: input.name }),
    ...(input.publication !== undefined && { publication: input.publication }),
    ...(years && { years }),
  };
  if (options.requireNarrowing && !isNarrowing(filters)) throw noFilter();
  return { filters, materialDefaulted };
}

/**
 * What the response says about how the filters were read, on every tool that takes them: a default
 * applied, parts left out, and names that say more than the caller wrote.
 */
export function filterNotices(
  query: ResolvedQuery,
  { materialDefaulted }: Pick<ReadFilters, 'materialDefaulted'>,
): string[] {
  const { database, material, terms } = query;
  const given = [
    ...TERM_FILTERS.map((filter) => [filter, terms[filter] ?? []] as const),
    [materialFilter(material.kind), material.given] as const,
  ];
  const narrower = given.flatMap(([filter, resolved]) =>
    resolved.flatMap(({ input, isNarrower, nodes }) =>
      isNarrower ? [notices.narrowerName({ filter, input, terms: nodes.map(nodePath) })] : [],
    ),
  );
  // A single DOI can resolve to several citation numbers, all with the same suffix.
  const [paper] = query.publications;
  const hasMareBasalt =
    database === 'astromat' &&
    (terms.sample_types ?? []).some(({ input }) => isMareBasaltAlias(input));
  return [
    ...(materialDefaulted ? [notices.materialDefaulted] : []),
    ...(database === 'astromat' && material.kind === 'rock' ? [notices.astromatRockParts] : []),
    ...(material.kind === 'component' ? [notices.partsAsMinerals] : []),
    ...(hasMareBasalt ? [notices.mareBasaltIncludesKreep] : []),
    ...(paper?.doi && paper.ignoredPath
      ? [notices.doiPath(paper.input, paper.doi, paper.ignoredPath)]
      : []),
    ...narrower,
  ];
}

/** What to say about counts that cover more than the area they were asked for. */
export function areaCountNotices({ area }: Pick<ResolvedQuery, 'area'>): string[] {
  if (area === undefined) return [];
  if (losesLongitudes(area)) return [notices.everyLongitudeCounts];
  return area.kind === 'bbox' ? [] : [notices.boundingBoxCounts];
}
