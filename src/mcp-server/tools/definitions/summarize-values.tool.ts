/**
 * @fileoverview Summarizes the measured values of variables over a filtered set of analyses, whole or
 * by group.
 * @module mcp-server/tools/definitions/summarize-values
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { startCall } from '../../../services/call.js';
import { getDatabaseSource } from '../../../services/database-sources.js';
import { ifAvailable } from '../../../services/errors.js';
import {
  type AttributedValue,
  attributeValues,
} from '../../../services/measurements/counted-values.js';
import { countEach, getOrAdd, rankByCount } from '../../../services/measurements/order.js';
import {
  type AnalysisFacts,
  arrangeCells,
  type Cell,
  describeAnalyses,
  type Grouping,
  type StatisticRow,
  toRows,
} from '../../../services/measurements/statistics.js';
import { createTurns } from '../../../services/measurements/turns.js';
import { countSources } from '../../../services/publications/publication-index.js';
import { nodePath, omitFilters, PATH_SEPARATOR } from '../../../services/resolved-query.js';
import {
  type Call,
  type DatabaseSource,
  type Measurement,
  PER_UNITS,
  type PerUnit,
  type ReducedAnalysis,
  type ResolvedQuery,
  type ResolvedTerm,
  type ScanStatus,
  type Term,
} from '../../../services/types.js';
import { exactForm } from '../../../services/vocabulary/name-folding.js';
import { buildCitation, describeQuery, renderCitations } from '../shared/citation.js';
import { countLimit, offsetInput } from '../shared/count-limit.js';
import { explainEmpty } from '../shared/empty-result.js';
import {
  analysisFilterFields,
  areaCountNotices,
  filterAliases,
  filterNotices,
  readFilters,
} from '../shared/filters.js';
import { notices } from '../shared/notices.js';
import {
  type Column,
  cell,
  joinSections,
  renderResolved,
  renderScan,
  renderSimilar,
  tableOf,
  text,
} from '../shared/render.js';
import { maxAnalysesLimit, valueNotices } from '../shared/scan-notices.js';
import {
  blankAsUnset,
  citationSchema,
  databaseField,
  noticesEnrichment,
  noticesTrailer,
  requiredVariables,
  resolvedSchema,
  scanSchema,
  similarSchema,
  substanceField,
  toResolved,
  toScan,
  toSimilar,
} from '../shared/schemas.js';

const rowLimit = countLimit({
  name: 'limit',
  counts: 'Statistic rows to return',
  default: 25,
  cap: 1_000,
});

/* ------------------------------------------------------------------ */
/* Groups                                                              */
/* ------------------------------------------------------------------ */

const GROUP_FIELDS = [
  'material',
  'sample',
  'sample_type',
  'feature',
  'tectonic_setting',
  'method',
  'laboratory',
  'expedition',
  'publication',
  'year',
] as const;

type GroupField = (typeof GROUP_FIELDS)[number];

/** Reads names from an analysis or, for a method or a laboratory, from one of its values. */
type NameReader = (
  analysis: ReducedAnalysis,
  measurement: Measurement,
) => readonly (string | undefined)[];

/** The names of the fields that hold names. Two spellings that differ in case are one group. */
const NAME_READERS = {
  sample_type: ({ sample }) => [sample.typePath.join(PATH_SEPARATOR)],
  feature: ({ sample }) =>
    sample.features.map(({ name, type }) =>
      type === undefined ? name : `${type}${PATH_SEPARATOR}${name}`,
    ),
  tectonic_setting: ({ sample }) => sample.tectonicSettings,
  method: (_analysis, { method }) => [method],
  laboratory: (_analysis, { laboratory }) => [laboratory],
  expedition: ({ sample }) => [sample.expedition],
} as const satisfies Partial<Record<GroupField, NameReader>>;

/** A sample type and every type above it, since a term selects its whole branch. */
const readTypeBranch: NameReader = ({ sample: { typePath } }) =>
  typePath.map((_, index) => typePath.slice(0, index + 1).join(PATH_SEPARATOR));

/** Folds names for comparing. It keeps what it has folded, because few names cover many values. */
function createFold(): (name: string) => string {
  const folded = new Map<string, string>();
  return (name) => {
    const known = folded.get(name);
    if (known !== undefined) return known;
    const form = exactForm(name);
    folded.set(name, form);
    return form;
  };
}

/** A group that the caller named in the filter on the grouped field. */
interface GivenGroup {
  readonly includes: (analysis: ReducedAnalysis, measurement: Measurement) => boolean;
  /** The name as given. */
  readonly name: string;
}

function groupsOfTerms(resolved: readonly ResolvedTerm[] = [], read: NameReader): GivenGroup[] {
  const fold = createFold();
  return resolved.map(({ input, nodes }) => {
    const wanted = new Set(nodes.map((node) => fold(nodePath(node))));
    return {
      name: input,
      includes: (analysis, measurement) =>
        read(analysis, measurement).some((name) => name !== undefined && wanted.has(fold(name))),
    };
  });
}

/** The groups the caller named, or none when the grouped field isn't also a filter. */
function givenGroups(field: GroupField, query: ResolvedQuery): GivenGroup[] {
  const { publications, samples, terms } = query;
  switch (field) {
    case 'sample':
      return samples.map(({ id, input }) => ({
        name: input,
        includes: ({ sample }) => sample.id === id,
      }));
    case 'publication':
      return [...Map.groupBy(publications, ({ input }) => input)].map(([name, papers]) => ({
        name,
        includes: ({ publication }) =>
          papers.some(({ citationNumber }) => citationNumber === publication?.citationNumber),
      }));
    case 'sample_type':
      return groupsOfTerms(terms.sample_types, readTypeBranch);
    case 'feature':
      return groupsOfTerms(terms.features, NAME_READERS.feature);
    case 'tectonic_setting':
      return groupsOfTerms(terms.tectonic_settings, NAME_READERS.tectonic_setting);
    case 'laboratory':
      return groupsOfTerms(terms.laboratories, NAME_READERS.laboratory);
    case 'expedition':
      return groupsOfTerms(terms.expeditions, NAME_READERS.expedition);
    case 'material':
    case 'method':
    case 'year':
      return [];
    default:
      return field satisfies never;
  }
}

/** A group made from what a record holds: what tells it from the others, and a name to show. */
interface RecordedGroup {
  readonly key: string;
  readonly name?: string;
}

function recordedGroups(
  field: GroupField,
  fold: (name: string) => string,
  analysis: ReducedAnalysis,
  measurement: Measurement,
): RecordedGroup[] {
  const { material, publication, sample } = analysis;
  switch (field) {
    case 'material':
      return material.kind === 'unrecorded' ? [] : [{ key: material.kind, name: material.kind }];
    case 'sample':
      return [
        { key: sample.id ?? sample.key, ...(sample.name !== undefined && { name: sample.name }) },
      ];
    case 'publication': {
      if (!publication) return [];
      const { citationNumber, code } = publication;
      return [{ key: String(citationNumber), name: `${code} (citation ${citationNumber})` }];
    }
    case 'year': {
      const year = publication?.year;
      return year === undefined ? [] : [{ key: String(year), name: String(year) }];
    }
    default:
      return NAME_READERS[field](analysis, measurement).flatMap((name) =>
        name ? [{ key: fold(name), name }] : [],
      );
  }
}

/**
 * Reads groups once for each method, each laboratory, or each analysis, whichever the field is about,
 * because each has many values.
 */
function readOnce<T extends object>(
  field: GroupField,
  read: (analysis: ReducedAnalysis, measurement: Measurement) => T,
): typeof read {
  const known = new Map<ReducedAnalysis | string | undefined, T>();
  return (analysis, measurement) => {
    const source = field === 'method' || field === 'laboratory' ? measurement[field] : analysis;
    return getOrAdd(known, source, () => read(analysis, measurement));
  };
}

/**
 * The name to show for each group: the one most of its values use, else the key. The key follows a name
 * that two groups share, as two samples called "1" do.
 */
async function nameGroups(
  values: readonly AttributedValue[],
  read: (analysis: ReducedAnalysis, measurement: Measurement) => readonly RecordedGroup[],
  signal: AbortSignal,
): Promise<(key: string) => string> {
  const turns = createTurns(signal);
  const counts = new Map<string, Map<string, number>>();
  for (const { measurement, recordedIn } of values) {
    for (const { key, name } of read(recordedIn, measurement)) {
      const names = getOrAdd(counts, key, () => new Map());
      if (name !== undefined) names.set(name, (names.get(name) ?? 0) + 1);
    }
    if (turns.isOver()) await turns.next();
  }
  const names = new Map(
    [...counts].map(([key, named]) => [key, rankByCount(named)[0]?.[0] ?? key] as const),
  );
  const keysByName = Map.groupBy(names.keys(), (key) => names.get(key));
  return (key) => {
    const name = names.get(key) ?? key;
    return (keysByName.get(name)?.length ?? 0) > 1 ? `${name} (${key})` : name;
  };
}

/** Values that fall in no group stay, in the group `null`. */
function orUnnamed(groups: readonly string[]): readonly (string | null)[] {
  return groups.length > 0 ? groups : [null];
}

/**
 * Groups by the names the caller gave for the field, which are then `order`, or else by what the
 * records hold. A group's text is the name its rows show.
 *
 * @param values - The values that will be summarized. They decide which spelling names a group.
 */
async function groupBy(
  field: GroupField,
  query: ResolvedQuery,
  values: readonly AttributedValue[],
  signal: AbortSignal,
): Promise<Grouping> {
  const byName = new Map(givenGroups(field, query).map((group) => [group.name, group]));
  if (byName.size > 0) {
    const given = [...byName.values()];
    return {
      order: given.map(({ name }) => name),
      groupsOf: readOnce(field, (analysis, measurement) =>
        orUnnamed(
          given.filter(({ includes }) => includes(analysis, measurement)).map(({ name }) => name),
        ),
      ),
    };
  }
  const fold = createFold();
  const recorded = readOnce(field, (analysis, measurement) =>
    recordedGroups(field, fold, analysis, measurement),
  );
  const nameOf = await nameGroups(values, recorded, signal);
  return {
    groupsOf: readOnce(field, (analysis, measurement) =>
      orUnnamed([...new Set(recorded(analysis, measurement).map(({ key }) => nameOf(key)))]),
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Iron                                                                */
/* ------------------------------------------------------------------ */

const IRON_CODES = new Set(['FeO', 'FeOT', 'Fe2O3', 'Fe2O3T', 'Fe', 'FeTOT']);

/**
 * Counts the forms of iron that weren't requested, under the same filters. It asks for one vocabulary.
 *
 * @returns `undefined` when the database couldn't answer.
 */
async function countOtherIron(
  source: DatabaseSource,
  query: ResolvedQuery,
  call: Call,
): Promise<{ approx_values: number; variable: string }[] | undefined> {
  const requested = new Set(query.variables.map(({ code }) => code));
  let terms: readonly Term[] | undefined;
  try {
    terms = await ifAvailable(
      source.terms('variables', omitFilters(query, ['variables']), call),
      call,
    );
  } catch (error) {
    if (
      call.ctx.signal.aborted ||
      !(error instanceof McpError && error.data?.reason === 'unsupported_filter')
    ) {
      throw error;
    }
    return;
  }
  return terms
    ?.filter(({ term }) => IRON_CODES.has(term) && !requested.has(term))
    .map(({ approxValues, term }) => ({ variable: term, approx_values: approxValues }))
    .sort((a, b) => b.approx_values - a.approx_values);
}

/** @param forms - From {@link countOtherIron}. Empty when iron is recorded in no other form. */
function ironNotices(
  forms: readonly unknown[] | undefined,
  query: Pick<ResolvedQuery, 'area'>,
): string[] {
  if (!forms) return [notices.ironUncounted];
  if (forms.length === 0) return [];
  return [
    notices.ironForms,
    // Named, because the counts in the statistics do keep to the area.
    ...areaCountNotices(query).map((notice) => `iron_forms: ${notice}`),
  ];
}

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

const statisticSchema = z
  .object({
    variable: z.string().describe('Variable, as named in resolved.'),
    database: databaseField,
    substance: substanceField,
    group: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Group, under group_by. null holds the values whose record does not name the field, or names none of the terms given for it.',
      ),
    unit: z
      .string()
      .describe(
        'Unit of every number in the row: ppm for elements and wt% for other mass fractions. Values in a unit that cannot be converted have a row of their own.',
      ),
    per: z.enum(PER_UNITS).describe('What each of the n numbers is: one sample, or one value.'),
    n: z
      .number()
      .describe(
        'Numbers the row is computed from. With per sample, one for each sample: the median of its values.',
      ),
    n_samples: z.number().describe('Samples behind the row.'),
    n_analyses: z
      .number()
      .describe('Analyses behind the row. An analysis and its reprints are one.'),
    n_publications: z.number().describe('Papers behind the row.'),
    n_reprinted: z
      .number()
      .describe('Analyses left out because they repeat one that an earlier paper published.'),
    n_averages: z.number().describe('Analyses among n_analyses that are recorded as averages.'),
    median: z
      .number()
      .describe('Median. Prefer it to the mean, since entry errors are not removed.'),
    p5: z.number().describe('5th percentile.'),
    p25: z.number().describe('25th percentile.'),
    p75: z.number().describe('75th percentile.'),
    p95: z.number().describe('95th percentile.'),
    mean: z.number().describe('Arithmetic mean.'),
    sd: z.number().optional().describe('Standard deviation, with n - 1. Absent when n is 1.'),
    min: z.number().describe('Smallest number.'),
    max: z.number().describe('Largest number.'),
    n_zero: z
      .number()
      .describe('Recorded values equal to 0, which may mean "not detected". They are included.'),
    standard_error: z
      .number()
      .optional()
      .describe('sd divided by the square root of n. Only when the scan was sampled.'),
    methods: z
      .array(
        z
          .object({
            code: z.string().describe('Method code, such as EMP or XRF.'),
            n_analyses: z.number().describe('Analyses with a value by this method.'),
          })
          .describe('One method.'),
      )
      .describe('Methods, most analyses first. Values without a recorded method are not counted.'),
  })
  .describe('One row of statistics.');

type Statistic = z.output<typeof statisticSchema>;

function toStatistic(row: StatisticRow): Statistic {
  return {
    variable: row.variable,
    database: row.database,
    substance: row.substance,
    ...(row.group !== undefined && { group: row.group }),
    unit: row.unit,
    per: row.per,
    n: row.n,
    n_samples: row.nSamples,
    n_analyses: row.nAnalyses,
    n_publications: row.nPublications,
    n_reprinted: row.nReprinted,
    n_averages: row.nAverages,
    median: row.median,
    p5: row.p5,
    p25: row.p25,
    p75: row.p75,
    p95: row.p95,
    mean: row.mean,
    ...(row.sd !== undefined && { sd: row.sd }),
    min: row.min,
    max: row.max,
    n_zero: row.nZero,
    ...(row.standardError !== undefined && { standard_error: row.standardError }),
    methods: row.methods.map(({ analyses, code }) => ({ code, n_analyses: analyses })),
  };
}

/** Headings are the field names, which the notices use. */
const COLUMNS: readonly Column<Statistic>[] = [
  { heading: 'database', read: ({ database }) => cell(database) },
  { heading: 'substance', read: ({ substance }) => cell(substance) },
  // In italics, because a group can have any name.
  { heading: 'group', read: ({ group }) => (group === null ? '*none recorded*' : cell(group)) },
  { heading: 'unit', read: ({ unit }) => cell(unit) },
  { heading: 'per', read: ({ per }) => cell(per) },
  ...(
    [
      'n',
      'n_samples',
      'n_analyses',
      'n_publications',
      'n_reprinted',
      'n_averages',
      'median',
      'p5',
      'p25',
      'p75',
      'p95',
      'mean',
      'sd',
      'min',
      'max',
      'n_zero',
      'standard_error',
    ] as const
  ).map((field) => ({ heading: field, read: (row: Statistic) => cell(row[field]) })),
  {
    heading: 'methods (n_analyses)',
    read: ({ methods }) =>
      methods.map(({ code, n_analyses }) => `${cell(code)} (${n_analyses})`).join(', '),
  },
];

/* ------------------------------------------------------------------ */
/* Notices                                                             */
/* ------------------------------------------------------------------ */

/** Several rows that rest on one sample each. A notice for each would repeat itself. */
const SEVERAL_SINGLE_SAMPLES =
  'Rows with n_samples 1 are a single value with no spread, however many analyses they rest on. Set per to analysis to see the scatter.';

/** Says which rows of the page show one much-studied sample as a single number. */
function singleSampleNotices(
  page: readonly StatisticRow[],
  cells: readonly Cell[],
  per: PerUnit,
): string[] {
  if (per !== 'sample') return [];
  const inAll = countEach(cells.values().map(({ variable }) => variable));
  const isOnlyRow = ({ variable }: StatisticRow) => inAll.get(variable) === 1;
  const singles = page.filter(({ nAnalyses, nSamples }) => nSamples === 1 && nAnalyses > 1);
  return [
    ...singles
      .filter(isOnlyRow)
      .map(({ nAnalyses, variable }) => notices.oneSample({ analyses: nAnalyses, variable })),
    ...(singles.every(isOnlyRow) ? [] : [SEVERAL_SINGLE_SAMPLES]),
  ];
}

/** Whether any row counts whole rock and glass together. */
function mergesRockAndGlass(cells: readonly Cell[]): boolean {
  return cells.some(({ values }) => {
    let other: 'glass' | 'whole_rock' | undefined;
    for (const { analysis } of values) {
      const { kind } = analysis.material;
      if (kind !== 'glass' && kind !== 'whole_rock') continue;
      if (other !== undefined && other !== kind) return true;
      other = kind;
    }
    return false;
  });
}

/** Names the variables and the given groups that have no row, together or with each other. */
function missingNotices(
  cells: readonly Cell[],
  variables: readonly string[],
  given: readonly string[],
): string[] {
  const found = new Set(cells.map(({ variable }) => variable));
  const foundIn = Map.groupBy(given.length > 0 ? cells : [], ({ group }) => group);
  const absent = [
    ...variables.filter((variable) => !found.has(variable)),
    ...given.filter((group) => !foundIn.has(group)),
  ];
  const partial = given.flatMap((group) => {
    const held = new Set(foundIn.get(group)?.map(({ variable }) => variable));
    const lacking = [...found].filter((variable) => !held.has(variable));
    return held.size > 0 && lacking.length > 0 ? [`${lacking.join(', ')} in ${group}`] : [];
  });
  return [
    ...(absent.length > 0 ? [notices.groupsWithoutValues(absent)] : []),
    ...partial.map((lacking) => notices.groupsWithoutValues([lacking])),
  ];
}

/** Notices about how the statistics on this page came about. */
function statisticNotices(result: {
  /** Of every row, those on other pages included. */
  readonly cells: readonly Cell[];
  readonly facts: AnalysisFacts;
  readonly page: readonly StatisticRow[];
  readonly per: PerUnit;
  readonly status: ScanStatus;
  readonly values: readonly AttributedValue[];
}): string[] {
  const { cells, facts, page, per, status, values } = result;
  // Every value is in one cell for each of its groups.
  const overlaps = cells.reduce((sum, cell) => sum + cell.values.length, 0) > values.length;
  const inSeveralUnits = facts.variables
    .filter(({ units }) => units.length > 1)
    .map(({ variable }) => variable);
  const farMaximum = new Set(
    page.filter(({ max, median }) => median > 0 && max > 100 * median).map((row) => row.variable),
  );
  return [
    ...(status.status === 'sampled'
      ? [notices.sampled({ matching: status.matchingApprox, read: status.analysesRead })]
      : []),
    ...(mergesRockAndGlass(cells) ? [notices.wholeRockAndGlass] : []),
    ...(overlaps ? [notices.overlappingGroups] : []),
    ...singleSampleNotices(page, cells, per),
    ...(inSeveralUnits.length > 0 ? [notices.severalUnits(inSeveralUnits)] : []),
    ...(farMaximum.size > 0 ? [notices.farMaximum([...farMaximum])] : []),
  ];
}

/* ------------------------------------------------------------------ */
/* Tool                                                                */
/* ------------------------------------------------------------------ */

/** `rockchem_summarize_values`. */
export const summarizeValues = tool('rockchem_summarize_values', {
  description:
    'Summarize measured values of one or more variables over a filtered set of analyses: median, mean, spread, and percentiles, with sample, analysis, and paper counts. Answers "what is the typical MgO in East Pacific Rise basalts" and compares groups with group_by. Each mineral, inclusion kind, and component gets its own row. Results use one value per sample unless per is analysis, which shows the scatter within one much-studied sample. They cover rock material unless material says otherwise, and state when a large set was sampled.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    variables: requiredVariables,
    ...analysisFilterFields,
    group_by: blankAsUnset(z.enum(['none', ...GROUP_FIELDS]).default('none')).describe(
      'Splits the rows. When the field is also a filter (except method, which always groups by recorded method code), as with sample_type and sample_types, the groups are the terms given, in that order; otherwise they are the recorded values. material splits rock into whole_rock, glass, soil, and unspecified_rock. Minerals, components, and inclusions always have rows of their own.',
    ),
    per: blankAsUnset(z.enum(PER_UNITS).default('sample')).describe(
      'sample takes the median of each sample first, so a much-studied sample counts once. analysis uses every value.',
    ),
    max_analyses: maxAnalysesLimit.schema,
    limit: rowLimit.schema,
    offset: offsetInput('Statistic rows'),
  }),
  inputAliases: filterAliases,

  output: z.object({
    statistics: z
      .array(statisticSchema)
      .describe(
        'Rows by variable as given, then group as given or by most samples, then substance and unit by n.',
      ),
    total_rows: z.number().describe('Rows in all.'),
    scan: z.array(scanSchema).describe('What was read, by database.'),
    resolved: resolvedSchema,
    similar_not_included: similarSchema,
    iron_forms: z
      .array(
        z
          .object({
            variable: z.string().describe('Variable to request for this form.'),
            approx_values: z.number().describe('Approximate number of values.'),
          })
          .describe('One form of iron.'),
      )
      .optional()
      .describe(
        'Forms of iron recorded under the same filters and not requested, when an iron variable was. Never convert or add them.',
      ),
    citation: z.array(citationSchema).describe('What to cite, by database.'),
    next_offset: z
      .number()
      .optional()
      .describe(
        'offset of the next rows, with every other input unchanged. Absent on the last page.',
      ),
  }),

  enrichment: noticesEnrichment,
  enrichmentTrailer: noticesTrailer,

  errors: [
    {
      reason: 'no_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No narrowing filter is set',
      recovery:
        'Add at least one of sample_types, features, tectonic_settings, samples, minerals, components, an area, expeditions, authors, laboratories, methods, or publication. rockchem_list_terms lists the names each one accepts.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_term',
      code: JsonRpcErrorCode.NotFound,
      when: 'A filter or variable matches no name in this database',
      recovery:
        'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
      thrownBy: 'service',
    },
    {
      reason: 'ambiguous_term',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A filter or variable matches several names',
      recovery:
        'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
      thrownBy: 'service',
    },
    {
      reason: 'unsupported_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The database has no data for a filter: areas and tectonic settings on Astromat, components on PetDB',
      recovery:
        'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.',
      thrownBy: 'service',
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Two inputs contradict each other: two areas, minerals with a rock material, or year_from after year_to',
      recovery: 'Keep one of the inputs this error names and call this tool again.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_area',
      code: JsonRpcErrorCode.ValidationError,
      when: 'south is above north, or a polygon has fewer than three distinct points or goes around a pole',
      recovery:
        'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.',
      thrownBy: 'service',
    },
    {
      reason: 'too_many_variables',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More than 40 variables after groups are expanded',
      recovery: 'Request fewer variables, or split them across several calls to this tool.',
      thrownBy: 'service',
    },
    {
      reason: 'too_broad',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More analyses match than one call reads, and a partial read of them would be biased',
      recovery:
        'Narrow with a more specific sample_types, samples, or material. rockchem_list_terms with field sample_types lists narrower types: pass your other filters, and the type you gave as query.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_busy',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The shared request queue is full, its wait is too long, or the database asked for fewer requests',
      retryable: true,
      recovery: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The database is down, unreachable, or returned a 5xx or unreadable reply',
      retryable: true,
      recovery:
        'Try again in a few minutes, or switch database if the other one covers what you need (sample IDs and citation numbers differ between databases).',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const call = startCall(ctx);
    const { group_by: groupField, offset, per } = input;
    const { filters, materialDefaulted } = readFilters(input, {
      defaultMaterial: 'rock',
      requireNarrowing: true,
    });
    const max = maxAnalysesLimit.apply(input.max_analyses);
    const limit = rowLimit.apply(input.limit);

    const source = getDatabaseSource(input.database);
    const query = await source.resolve(filters, call);
    const { analyses, readAt, status } = await source.scan(
      query,
      {
        callerSetsMax: true,
        maxAnalyses: max.value,
        measurements: 'requested',
        overflow: 'sample',
      },
      call,
    );

    const variables = query.variables.map(({ id }) => id);
    const values = attributeValues(analyses, variables);
    const { signal } = ctx;
    const grouping =
      groupField === 'none' ? undefined : await groupBy(groupField, query, values.counted, signal);
    const options = {
      per,
      sampled: status.status === 'sampled',
      variables,
      ...(grouping && { grouping }),
    };
    const cells = await arrangeCells(values, options, signal);
    const nextOffset = offset + limit.value;
    const page = await toRows(cells.slice(offset, nextOffset), options, signal);

    const wantsIron = query.variables.some(({ code }) => IRON_CODES.has(code));
    const ironForms = wantsIron ? await countOtherIron(source, query, call) : undefined;

    const onPage = new Set(page.map(({ variable }) => variable));
    const facts = await describeAnalyses(
      values,
      variables.filter((variable) => onPage.has(variable)),
      signal,
    );
    const said = [
      ...[max.notice, limit.notice].filter((notice) => notice !== undefined),
      ...filterNotices(query, { materialDefaulted }),
      ...(status.analysesUsed === 0
        ? [await explainEmpty(source, query, status, call)]
        : [
            ...missingNotices(cells, variables, grouping?.order ?? []),
            ...(page.length === 0 && cells.length > 0
              ? [notices.pastTheEnd({ offset, total: cells.length })]
              : []),
            ...statisticNotices({ cells, facts, page, per, status, values: values.counted }),
          ]),
      ...valueNotices(status, facts),
      ...(wantsIron ? ironNotices(ironForms, query) : []),
    ];
    if (said.length > 0) ctx.enrich({ notices: said });

    return {
      statistics: page.map(toStatistic),
      total_rows: cells.length,
      scan: [toScan(status)],
      resolved: toResolved(query),
      similar_not_included: toSimilar(query.similar),
      ...(ironForms && { iron_forms: ironForms }),
      citation: [
        buildCitation({
          database: query.database,
          publications: countSources(values.counted),
          query: describeQuery(query),
          readAt,
        }),
      ],
      ...(nextOffset < cells.length && { next_offset: nextOffset }),
    };
  },

  format: (result) => {
    const { citation, iron_forms, next_offset, resolved, scan, similar_not_included } = result;
    const { statistics, total_rows } = result;
    const byVariable = Map.groupBy(statistics, ({ variable }) => variable);
    const ironForms = iron_forms?.map(
      ({ approx_values, variable }) => `- ${text(variable)} (about ${approx_values} values)`,
    );
    const counts = [
      `**Statistic rows:** ${statistics.length} of ${total_rows}`,
      ...(next_offset === undefined ? [] : [`**next_offset:** ${next_offset}`]),
    ];
    const sections = [
      renderResolved(resolved),
      counts.join(' | '),
      ...[...byVariable].map(
        ([variable, rows]) => `## ${text(variable)}\n\n${tableOf(COLUMNS, rows)}`,
      ),
      renderScan(scan),
      renderSimilar(similar_not_included),
      ...(ironForms
        ? [
            ['**Other forms of iron:**', ...(ironForms.length > 0 ? ironForms : ['none'])].join(
              '\n',
            ),
          ]
        : []),
      renderCitations(citation),
    ];
    return [{ type: 'text', text: joinSections(sections) }];
  },
});
