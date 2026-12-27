/**
 * @fileoverview Turns a resolved query into the filters of its upstream requests plus the checks that
 * have to run here on what comes back. Pure.
 * @module services/earthchem/query-planner
 */

import {
  invalidArea,
  MAX_AUTHOR_CITATIONS,
  tooManyAuthorCitations,
  unsupportedFilter,
} from '../errors.js';
import { citationNumbersOf, sampleIdsOf } from '../resolved-query.js';
import {
  type Area,
  type DatabaseId,
  type FilterName,
  type Material,
  type Measurement,
  type Position,
  type ReducedAnalysis,
  type ResolvedQuery,
  type ResolvedTerm,
  type ResolvedVariable,
  type VocabularyNode,
  YEAR_LIMITS,
} from '../types.js';
import { exactForm } from '../vocabulary/name-folding.js';
import {
  boundingBox,
  EARTH_RADIUS_KM,
  isInPolygon,
  losesLongitudes,
  unwrapRing,
} from './area-geometry.js';
import { isSendableName, type SearchFilters, type TaxonTerm } from './earthchem-parameters.js';

/** Elasticsearch query-parser metacharacters that break Astromat's `authors=` filter. */
const ASTROMAT_UNSAFE_AUTHOR = /[{}()]/;

/** Resolved method names (and codes, when `/citations` was loaded) for per-value filtering. */
export interface MethodFilter {
  /** Folded (`exactForm`) method codes unambiguously covered by the requested methods. */
  readonly codes: ReadonlySet<string>;
  /** Folded (`exactForm`) method names for every selected node and spelling. */
  readonly names: ReadonlySet<string>;
}

/** Conditions that must hold together on a single value, even when sent upstream. */
export interface ValueFilter {
  readonly laboratories?: ReadonlySet<string>;
  readonly methods?: MethodFilter;
}

/** A filter the API can't apply, or applies too loosely. */
type LocalCheck =
  | { readonly area: Area; readonly check: 'area' }
  /** At least one PetDB laboratory holds a comma, so `laboratories` is applied locally. */
  | { readonly check: 'laboratories'; readonly laboratories: ReadonlySet<string> }
  /** Per-value method filter: PetDB returns whole multi-method analyses, and Astromat ignores `methods`. */
  | { readonly check: 'methods'; readonly methodFilter: MethodFilter }
  /** At least one variable's code can't be sent, so its whole group was, which matches more. */
  | { readonly check: 'variables'; readonly variables: readonly ResolvedVariable[] };

/** How to run a query. `isEmpty` is true when filters contradict each other before any request. */
export type QueryPlan =
  | {
      readonly checks: readonly LocalCheck[];
      /** The filters every request for the query carries. */
      readonly filters: SearchFilters;
      readonly isEmpty: false;
    }
  | {
      readonly checks: readonly LocalCheck[];
      readonly isEmpty: true;
    };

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

/**
 * Whether a resolved `authors` filter must route through `citation=` instead of `authors=`:
 * PetDB splits unbracketed commas as OR, and Astromat breaks on `{}` and `()`.
 */
export function needsAuthorCitations(
  database: DatabaseId,
  authors: readonly ResolvedTerm[],
): boolean {
  const names = flatNames(authors);
  return database === 'petdb'
    ? names.some((name) => name.includes(','))
    : names.some((name) => ASTROMAT_UNSAFE_AUTHOR.test(name));
}

/** First PetDB laboratory spelling holding a comma, if any. */
export function firstCommaLaboratory({
  database,
  terms,
}: Pick<ResolvedQuery, 'database' | 'terms'>): string | undefined {
  if (database !== 'petdb' || terms.laboratories === undefined) return;
  return flatNames(terms.laboratories).find((name) => name.includes(','));
}

/** Whether `laboratories` must be applied locally instead of sent upstream. */
export function hasLocalLaboratory(query: Pick<ResolvedQuery, 'database' | 'terms'>): boolean {
  return firstCommaLaboratory(query) !== undefined;
}

/** Builds the per-value method matcher for a resolved query, or `undefined` when `methods` is unset. */
export function methodFilterOf(
  query: Pick<ResolvedQuery, 'methodCodes' | 'terms'>,
): MethodFilter | undefined {
  const methods = query.terms.methods;
  if (!methods || methods.length === 0) return;
  const names = new Set(
    methods.flatMap(({ nodes }) =>
      nodes.flatMap(({ path: [name], spellings }) => [
        exactForm(name),
        ...spellings.flatMap(([raw]) => (raw === undefined ? [] : [exactForm(raw)])),
      ]),
    ),
  );
  const codes = new Set((query.methodCodes ?? []).map(exactForm));
  return { codes, names };
}

/**
 * Whether one measurement matches the requested methods. Uses `methodName` whenever recorded (so
 * codes shared by two method names, such as Astromat's `GRAV`, never cross-match), falling back to
 * `method` (the method code) only when `methodName` is absent.
 */
export function matchesMethod(
  { method, methodName }: Pick<Measurement, 'method' | 'methodName'>,
  filter: MethodFilter,
): boolean {
  if (methodName !== undefined) return filter.names.has(exactForm(methodName));
  return method !== undefined && filter.codes.has(exactForm(method));
}

/** The API returns whole records, including measurements beyond the selected labs and methods. */
export function valueFilterOf(query: ResolvedQuery): ValueFilter | undefined {
  const methods = methodFilterOf(query);
  const labs = query.terms.laboratories;
  if (!methods && !labs?.length) return;
  return {
    ...(methods && { methods }),
    ...(labs?.length && { laboratories: new Set(flatNames(labs).map(exactForm)) }),
  };
}

/** A method match in one lab cannot qualify the values of another. */
export function matchesValue(value: Measurement, { methods, laboratories }: ValueFilter): boolean {
  return (
    (!methods || matchesMethod(value, methods)) &&
    (!laboratories ||
      (value.laboratory !== undefined && laboratories.has(exactForm(value.laboratory))))
  );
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

function planChecks(query: ResolvedQuery): LocalCheck[] {
  const { area, terms, variables } = query;
  const checks: LocalCheck[] = [];
  if (area && returnsMoreThan(area)) checks.push({ check: 'area', area });
  if (terms.laboratories && hasLocalLaboratory(query)) {
    checks.push({
      check: 'laboratories',
      laboratories: new Set(flatNames(terms.laboratories).map(exactForm)),
    });
  }
  const methodFilter = methodFilterOf(query);
  if (methodFilter) checks.push({ check: 'methods', methodFilter });
  if (variables.some(({ code }) => !isSendableName(code))) {
    checks.push({ check: 'variables', variables });
  }
  return checks;
}

/**
 * Resolves the citation numbers to send when `authors` routes through `citation=`: narrows the
 * author-derived papers against `publications` and `years`, returning `[]` for an empty intersection.
 */
function narrowedAuthorCitations(query: ResolvedQuery): number[] {
  const { authorCitations = [], database, publications, years } = query;
  let candidates = authorCitations;
  if (publications.length > 0) {
    const wanted = new Set(citationNumbersOf(query));
    candidates = candidates.filter(({ citationNumber }) => wanted.has(citationNumber));
  }
  if (years !== undefined) {
    const from = years.from ?? YEAR_LIMITS.from;
    const to = years.to ?? YEAR_LIMITS.to;
    candidates = candidates.filter(({ year }) => year !== undefined && year >= from && year <= to);
  }
  const citations = [...new Set(candidates.map(({ citationNumber }) => citationNumber))].sort(
    (a, b) => a - b,
  );
  if (citations.length > MAX_AUTHOR_CITATIONS) {
    throw tooManyAuthorCitations({ count: citations.length, database });
  }
  return citations;
}

function toFilters(query: ResolvedQuery): SearchFilters | undefined {
  const { area, authorCitations, database, material, terms, variables, years } = query;
  const routeAuthors = terms.authors !== undefined && needsAuthorCitations(database, terms.authors);
  if (routeAuthors && authorCitations === undefined) {
    throw new Error(`Unsafe ${database} authors require resolved authorCitations before planning.`);
  }
  const usesAuthorCitations = authorCitations !== undefined;
  const citations = usesAuthorCitations ? narrowedAuthorCitations(query) : citationNumbersOf(query);
  if (usesAuthorCitations && citations.length === 0) return;

  const localLab = hasLocalLaboratory(query);
  const sampleIds = sampleIdsOf(query);
  return {
    ...(material.kind !== 'any' && {
      analysisTypes: spellingsOf(material.nodes).map(toAnalysisType),
    }),
    ...(terms.sample_types && { taxons: selected(terms.sample_types) }),
    ...(terms.features && { geoFeatures: selected(terms.features).map(toGeoFeature) }),
    ...(terms.tectonic_settings && { tectonicSettings: flatNames(terms.tectonic_settings) }),
    ...(terms.expeditions && { expeditions: flatNames(terms.expeditions) }),
    ...(terms.authors && !usesAuthorCitations && { authors: flatNames(terms.authors) }),
    ...(terms.laboratories && !localLab && { laboratories: flatNames(terms.laboratories) }),
    ...(database === 'petdb' && terms.methods && { methods: flatNames(terms.methods) }),
    ...(sampleIds.length > 0 && { sampleIds }),
    ...(area && { boundingBox: boundingBox(area) }),
    ...(citations.length > 0 && { citations }),
    ...(years && { publicationYears: { ...YEAR_LIMITS, ...years } }),
    ...(variables.length > 0 && {
      variables: variables.flatMap(({ code, groups }) =>
        groups.map((group) => (isSendableName(code) ? { code, group } : { group })),
      ),
    }),
  };
}

/**
 * Plans a search for analyses, or a location listing. An area goes as its bounding box.
 *
 * @throws `invalid_area` as {@link checkArea} does; `too_broad` when author-derived citations exceed
 * {@link MAX_AUTHOR_CITATIONS}. A plain error when `sampleName` is set, since it selects samples and
 * not analyses: plan without it, using `omitFilters`, and match the name on the samples found.
 */
export function planSearch(query: ResolvedQuery): QueryPlan {
  const { area, sampleName } = query;
  if (sampleName !== undefined) {
    throw new Error('A search for analyses has no filter for part of a sample name.');
  }
  if (area) checkArea(area);
  const checks = planChecks(query);
  const filters = toFilters(query);
  return filters === undefined ? { checks, isEmpty: true } : { checks, filters, isEmpty: false };
}

/**
 * Plans counts under a query's filters. Nothing can be checked on a count, so a circle or polygon
 * counts its bounding box, and an area that reaches latitude 70 counts every longitude.
 *
 * @returns `undefined` when an author-derived citation intersection is empty (no request needed).
 * @throws `unsupported_filter`, with a recovery of its own, for a variable whose code can't be sent
 * or a PetDB laboratory whose name holds a comma. Also what {@link planSearch} throws.
 */
export function planCounts(query: ResolvedQuery): SearchFilters | undefined {
  const { database, variables } = query;
  const commaLab = firstCommaLaboratory(query);
  if (commaLab !== undefined) {
    throw unsupportedFilter({
      database,
      field: 'laboratories',
      hint: 'Leave out this laboratory when counting terms, or read its analyses with rockchem_search_analyses or rockchem_summarize_values beside another narrowing filter.',
      why: `${database} counts can't be limited to a laboratory whose name holds a comma ("${commaLab}").`,
    });
  }
  if (database === 'astromat' && (query.terms.methods?.length ?? 0) > 0) {
    throw unsupportedFilter({
      database,
      field: 'methods',
      hint: 'Leave out methods when counting terms on astromat, or filter analyses with rockchem_search_analyses or rockchem_summarize_values beside another narrowing filter.',
      why: 'astromat counts cannot be limited by methods.',
    });
  }
  const unsent = variables.find(({ code }) => !isSendableName(code));
  if (unsent) {
    throw unsupportedFilter({
      database,
      field: 'variables',
      hint: `Leave out ${unsent.input}, or read it with rockchem_search_analyses.`,
      why: `variables holds ${unsent.id}, and counts can't be limited to a code with square brackets.`,
    });
  }
  const plan = planSearch(query);
  return plan.isEmpty ? undefined : plan.filters;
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

function passes({ measurements, sample }: ReducedAnalysis, check: LocalCheck): boolean {
  switch (check.check) {
    case 'area': {
      const { latitude, longitude } = sample;
      return (
        latitude !== undefined &&
        longitude !== undefined &&
        isInArea({ latitude, longitude }, check.area)
      );
    }
    case 'laboratories':
      return measurements.some(
        ({ laboratory }) =>
          laboratory !== undefined && check.laboratories.has(exactForm(laboratory)),
      );
    case 'methods':
      return measurements.some((value) => matchesMethod(value, check.methodFilter));
    case 'variables':
      return measurements.some((value) =>
        check.variables.some((variable) => isValueOf(value, variable)),
      );
    default:
      return check satisfies never;
  }
}

/**
 * Whether an analysis passes every check. One without coordinates fails a check of the area.
 *
 * @param analysis - With every value of its record, not only those requested.
 */
export function passesChecks(analysis: ReducedAnalysis, checks: readonly LocalCheck[]): boolean {
  return checks.every((check) => passes(analysis, check));
}

/** The caller's names of the filters the checks apply, for `filtered_here`. */
export function checkedFilters(checks: readonly LocalCheck[]): readonly FilterName[] {
  return checks.map((check) => (check.check === 'area' ? check.area.kind : check.check));
}
