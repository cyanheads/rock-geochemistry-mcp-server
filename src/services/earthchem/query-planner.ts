/**
 * @fileoverview Turns a resolved query into upstream requests plus the checks that have to run here
 * on what comes back. Pure.
 * @module services/earthchem/query-planner
 */

import { invalidArea, SCOPED_COUNT_HINTS, unsupportedFilter } from '../errors.js';
import type {
  Area,
  DatabaseId,
  FilterName,
  Material,
  Measurement,
  Position,
  ReducedAnalysis,
  ResolvedQuery,
  ResolvedTerm,
  ResolvedVariable,
  VocabularyNode,
  YearRange,
} from '../types.js';
import {
  boundingBox,
  EARTH_RADIUS_KM,
  isInPolygon,
  losesLongitudes,
  unwrapRing,
} from './area-geometry.js';
import { isSendableName, type SearchFilters, type TaxonTerm } from './earthchem-parameters.js';

/** A filter the API can't apply, or applies too loosely. */
export type LocalCheck =
  | { readonly area: Area; readonly check: 'area' }
  /** At least one variable's code can't be sent, so none was, and an analysis needs one of them. */
  | { readonly check: 'variables'; readonly variables: readonly ResolvedVariable[] }
  | { readonly check: 'years'; readonly years: YearRange };

/** How to run a query. */
export interface QueryPlan {
  readonly checks: readonly LocalCheck[];
  /**
   * Requests to run in turn, results merged by analysis ID. More than one only for several samples
   * or for a paper with several citation numbers. Queries with one `queryKey` have them in one
   * order, so a cursor can hold an index into the list.
   */
  readonly requests: readonly [SearchFilters, ...SearchFilters[]];
}

/** A place on the ground in decimal degrees. */
export interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
}

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

/** Every upstream spelling of every node the terms selected. */
function spellingsOf(nodes: readonly VocabularyNode[]): TaxonTerm[] {
  return nodes.flatMap(({ isBranch, spellings }) =>
    spellings.map(([root, ...names]) => {
      if (root === undefined) throw new Error('A vocabulary node has a spelling without a name.');
      return { isBranch, path: [root, ...names] };
    }),
  );
}

function selected(terms: readonly ResolvedTerm[]): TaxonTerm[] {
  return spellingsOf(terms.flatMap(({ nodes }) => nodes));
}

/** Names of a flat vocabulary. */
function flatNames(terms: readonly ResolvedTerm[]): string[] {
  return selected(terms).map(({ path: [name] }) => name);
}

function toGeoFeature({ path: [type, name] }: TaxonTerm) {
  if (name === undefined) throw new Error(`The feature type ${type} was selected without a name.`);
  return { type, name };
}

function toAnalysisType({ path: [group, name] }: TaxonTerm) {
  return name === undefined ? { group } : { group, name };
}

/**
 * Whether a request for an area also returns samples outside it, which have to be dropped here. An
 * exact box is left unchecked, since a check makes a page read more analyses.
 */
export function returnsMoreThan(area: Area): boolean {
  return area.kind !== 'bbox' || losesLongitudes(area);
}

function planChecks({ area, variables, years }: ResolvedQuery): LocalCheck[] {
  const checks: LocalCheck[] = [];
  if (area && returnsMoreThan(area)) checks.push({ check: 'area', area });
  if (years && years.from !== years.to) checks.push({ check: 'years', years });
  if (variables.some(({ code }) => !isSendableName(code))) {
    checks.push({ check: 'variables', variables });
  }
  return checks;
}

/** The filters that every request of a plan carries. */
function commonFilters(query: ResolvedQuery, checks: readonly LocalCheck[]): SearchFilters {
  const { area, material, terms, variables, years } = query;
  const isChecked = (name: LocalCheck['check']) => checks.some(({ check }) => check === name);
  return {
    ...(material.kind !== 'any' && {
      analysisTypes: spellingsOf(material.nodes).map(toAnalysisType),
    }),
    ...(terms.sample_types && { taxons: selected(terms.sample_types) }),
    ...(terms.features && { geoFeatures: selected(terms.features).map(toGeoFeature) }),
    ...(terms.tectonic_settings && { tectonicSettings: flatNames(terms.tectonic_settings) }),
    ...(terms.expeditions && { expeditions: flatNames(terms.expeditions) }),
    ...(terms.authors && { authors: flatNames(terms.authors) }),
    ...(terms.laboratories && { laboratories: flatNames(terms.laboratories) }),
    ...(area && { boundingBox: boundingBox(area) }),
    ...(years?.from !== undefined && !isChecked('years') && { publicationYear: years.from }),
    ...(variables.length > 0 &&
      !isChecked('variables') && {
        variables: variables.flatMap(({ code, groups }) =>
          groups.map((group) => ({ code, group })),
        ),
      }),
  };
}

/**
 * Plans a search for analyses, or a location listing. An area goes as its bounding box, one year as
 * itself, a year range not at all.
 *
 * @throws `invalid_area` as {@link checkArea} does. A plain error when `sampleName` is set, since it
 * selects samples and not analyses: plan without it, using `omitFilters`, and match the name on the
 * samples found.
 */
export function planSearch(query: ResolvedQuery): QueryPlan {
  const { area, publications, sampleName, samples } = query;
  if (sampleName !== undefined) {
    throw new Error('A search for analyses has no filter for part of a sample name.');
  }
  if (area) checkArea(area);
  const checks = planChecks(query);
  const common = commonFilters(query, checks);
  const sampleIds = [...new Set(samples.map(({ id }) => id))].sort();
  const citations = [...new Set(publications.map(({ citationNumber }) => citationNumber))].sort(
    (a, b) => a - b,
  );
  const bySample =
    sampleIds.length > 0 ? sampleIds.map((sample) => ({ ...common, sample })) : [common];
  const requests =
    citations.length > 0
      ? bySample.flatMap((filters) => citations.map((citation) => ({ ...filters, citation })))
      : bySample;
  return { checks, requests: requests as [SearchFilters, ...SearchFilters[]] };
}

/**
 * Plans counts under a query's filters. Nothing can be checked on a count, so a circle or polygon
 * counts its bounding box, and an area that reaches latitude 70 counts every longitude.
 *
 * @returns Filters for one request each; the caller adds up the counts by term.
 * @throws `unsupported_filter`, with a recovery from `SCOPED_COUNT_HINTS`, for a year range or a
 * variable whose code can't be sent. Also what {@link planSearch} throws.
 */
export function planCounts(query: ResolvedQuery): readonly SearchFilters[] {
  const { database, variables, years } = query;
  const { checks, requests } = planSearch(query);
  if (checks.some(({ check }) => check === 'years')) {
    throw unsupportedFilter({
      database,
      field: years?.from === undefined ? 'year_to' : 'year_from',
      hint: SCOPED_COUNT_HINTS.years,
      why: 'year_from and year_to give a range, and counts can be limited to one publication year only.',
    });
  }
  const unsent = variables.find(({ code }) => !isSendableName(code));
  if (unsent) {
    throw unsupportedFilter({
      database,
      field: 'variables',
      hint: SCOPED_COUNT_HINTS.variable(unsent.input),
      why: `variables holds ${unsent.id}, and counts can't be limited to a code with square brackets.`,
    });
  }
  return requests;
}

/* ------------------------------------------------------------------ */
/* Materials                                                           */
/* ------------------------------------------------------------------ */

/** Subtypes of Astromat's `rock` that are the rock's own composition. The others are parts of it. */
const ASTROMAT_BULK_ROCK = ['WHOLE ROCK', 'GLASS', 'SOIL'];

/** Subtypes of Astromat's `inclusion` that are components of a meteorite. */
const ASTROMAT_COMPONENT_INCLUSIONS = ['AOA', 'CAI', 'CHONDRULE'];

/**
 * The analysis types a material stands for in one database.
 *
 * @param nodes - The database's `analysisTypes` vocabulary. New subtypes of Astromat's `rock` fall
 * under `component`.
 * @returns Empty for `any`, and for a material that a scoped vocabulary has no values of.
 * @throws `unsupported_filter` for `component` where the database has none.
 */
export function materialNodes(
  material: Material,
  database: DatabaseId,
  nodes: readonly VocabularyNode[],
): readonly VocabularyNode[] {
  const wholeGroup = (group: string) =>
    nodes.filter(({ path }) => path.length === 1 && path[0] === group);
  const subtypes = (group: string, isWanted: (name: string) => boolean) =>
    nodes.filter(
      ({ path: [root, name] }) => root === group && name !== undefined && isWanted(name),
    );
  switch (material) {
    case 'any':
      return [];
    case 'rock':
      return database === 'petdb'
        ? wholeGroup('rock')
        : subtypes('rock', (name) => ASTROMAT_BULK_ROCK.includes(name));
    case 'whole_rock':
      return subtypes('rock', (name) => name === 'WHOLE ROCK');
    case 'glass':
      return subtypes('rock', (name) => name === 'GLASS');
    case 'mineral':
    case 'inclusion':
      return wholeGroup(material);
    case 'melt_inclusion':
      return subtypes('inclusion', (name) => name === 'GLASS');
    case 'component':
      if (database === 'petdb') {
        throw unsupportedFilter({
          database,
          field: 'components',
          why: `${database} records no components such as chondrules and matrix.`,
        });
      }
      return [
        ...subtypes('component', () => true),
        ...subtypes('rock', (name) => !ASTROMAT_BULK_ROCK.includes(name)),
        ...subtypes('inclusion', (name) => ASTROMAT_COMPONENT_INCLUSIONS.includes(name)),
      ];
    default:
      return material satisfies never;
  }
}

/* ------------------------------------------------------------------ */
/* Areas                                                               */
/* ------------------------------------------------------------------ */

function countDistinct(points: readonly Position[]): number {
  // 180 and -180 are one meridian.
  const places = points.map(([longitude, latitude]) =>
    JSON.stringify([longitude === 180 ? -180 : longitude, latitude]),
  );
  return new Set(places).size;
}

/**
 * Checks that an area can be searched.
 *
 * @throws `invalid_area` when south is above north, a polygon has fewer than three distinct points,
 * or its ring goes around a pole.
 */
export function checkArea(area: Area): void {
  if (area.kind === 'bbox' && area.south > area.north) {
    throw invalidArea('bbox', `south ${area.south} is above north ${area.north}.`);
  }
  if (area.kind !== 'polygon') return;
  if (countDistinct(area.points) < 3) {
    throw invalidArea('polygon', 'The polygon has fewer than three distinct points.');
  }
  if (unwrapRing(area.points).isAroundPole) {
    throw invalidArea('polygon', 'The polygon goes around a pole.');
  }
}

/** Whether a point is inside an area, edges included. */
export function isInArea(point: Coordinates, area: Area): boolean {
  const { latitude, longitude } = point;
  switch (area.kind) {
    case 'bbox': {
      const { north, south, west } = area;
      const east = west > area.east ? area.east + 360 : area.east;
      return (
        latitude >= south &&
        latitude <= north &&
        [longitude - 360, longitude, longitude + 360].some((x) => x >= west && x <= east)
      );
    }
    case 'near':
      return distanceKm(point, area) <= area.radiusKm;
    case 'polygon':
      return isInPolygon([longitude, latitude], area.points);
    default:
      return area satisfies never;
  }
}

/** Great-circle distance on a sphere of radius 6,371.0088 km. */
export function distanceKm(from: Coordinates, to: Coordinates): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const halfLatitude = radians(to.latitude - from.latitude) / 2;
  const halfLongitude = radians(to.longitude - from.longitude) / 2;
  const haversine =
    Math.sin(halfLatitude) ** 2 +
    Math.cos(radians(from.latitude)) *
      Math.cos(radians(to.latitude)) *
      Math.sin(halfLongitude) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

/* ------------------------------------------------------------------ */
/* Checks                                                              */
/* ------------------------------------------------------------------ */

/**
 * Whether a recorded value is of a requested variable. It goes by group and code, because a variable
 * the caller pinned to one group (`MAJ:Ni`) has an ID that its values don't have in other calls.
 */
export function isValueOf(
  { code, group }: Pick<Measurement, 'code' | 'group'>,
  variable: ResolvedVariable,
): boolean {
  return variable.code === code && variable.groups.includes(group);
}

function passes(
  { measurements, publication, sample }: ReducedAnalysis,
  check: LocalCheck,
): boolean {
  switch (check.check) {
    case 'area': {
      const { latitude, longitude } = sample;
      return (
        latitude !== undefined &&
        longitude !== undefined &&
        isInArea({ latitude, longitude }, check.area)
      );
    }
    case 'variables':
      return measurements.some((value) =>
        check.variables.some((variable) => isValueOf(value, variable)),
      );
    case 'years': {
      const { from = Number.NEGATIVE_INFINITY, to = Number.POSITIVE_INFINITY } = check.years;
      const year = publication?.year;
      return year !== undefined && year >= from && year <= to;
    }
    default:
      return check satisfies never;
  }
}

/**
 * Whether an analysis passes every check. One without coordinates or without a year fails a check
 * that needs it.
 *
 * @param analysis - With every value of its record, not only those requested.
 */
export function passesChecks(analysis: ReducedAnalysis, checks: readonly LocalCheck[]): boolean {
  return checks.every((check) => passes(analysis, check));
}

/** The caller's names of the filters the checks apply, for `filtered_here`. */
export function checkedFilters(checks: readonly LocalCheck[]): readonly FilterName[] {
  return checks.flatMap((check): FilterName[] => {
    if (check.check === 'area') return [check.area.kind];
    if (check.check === 'variables') return ['variables'];
    const { from, to } = check.years;
    return [
      ...(from === undefined ? [] : (['year_from'] as const)),
      ...(to === undefined ? [] : (['year_to'] as const)),
    ];
  });
}
