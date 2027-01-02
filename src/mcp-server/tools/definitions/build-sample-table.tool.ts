/**
 * @fileoverview Puts variables side by side, one row per sample or per analysis, and stages the full
 * table for SQL where there is a workspace.
 * @module mcp-server/tools/definitions/build-sample-table
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { hasCanvas } from '../../../config/server-config.js';
import { startCall } from '../../../services/call.js';
import {
  type CanvasCall,
  getCanvasBridge,
  type StagedTables,
} from '../../../services/canvas/canvas-bridge.js';
import { getDatabaseSource } from '../../../services/database-sources.js';
import { attributeValues } from '../../../services/measurements/counted-values.js';
import {
  buildSampleTable as buildRows,
  type SampleRow,
  type SampleTable,
} from '../../../services/measurements/sample-rows.js';
import { describeAnalyses } from '../../../services/measurements/statistics.js';
import { countSources } from '../../../services/publications/publication-index.js';
import {
  PER_UNITS,
  type PerUnit,
  type ReducedAnalysis,
  ROCK_SUBSTANCE,
  type ScanStatus,
} from '../../../services/types.js';
import { buildCitation, describeQuery, renderCitations } from '../shared/citation.js';
import { coordinateNotices } from '../shared/coordinate-notices.js';
import { countLimit, offsetInput } from '../shared/count-limit.js';
import { explainEmpty, verifyCitation } from '../shared/empty-result.js';
import {
  analysisFilterFields,
  filterAliases,
  filterNotices,
  readFilters,
} from '../shared/filters.js';
import {
  ironFormsSchema,
  otherFormsSchema,
  otherVariableForms,
  renderIronForms,
  renderOtherForms,
} from '../shared/iron-forms.js';
import { notices } from '../shared/notices.js';
import {
  type Column,
  cell,
  doiLink,
  idSpan,
  joinSections,
  renderResolved,
  renderScan,
  renderSimilar,
  tableOf,
} from '../shared/render.js';
import { maxAnalysesLimit, valueNotices } from '../shared/scan-notices.js';
import {
  blankAsUnset,
  citationSchema,
  databaseField,
  noticesEnrichment,
  noticesTrailer,
  publicationRefSchema,
  requiredVariables,
  resolvedSchema,
  scanSchema,
  similarSchema,
  substanceField,
  toPublication,
  toResolved,
  toScan,
  toSimilar,
} from '../shared/schemas.js';
import { unsearchableInput } from '../shared/searchable-input.js';

const RECOVERIES = {
  canvas_not_found:
    'Omit canvas_id to start a new canvas, or pass one an earlier rockchem_build_sample_table call returned.',
  canvas_capacity_exhausted:
    'Try again in a few minutes, when canvases that are no longer used make room, or pass the canvas_id of an earlier rockchem_build_sample_table call.',
} as const satisfies CanvasCall['recoveries'];

const rowLimit = countLimit({ name: 'limit', counts: 'Rows to return', default: 10, cap: 200 });

const HOW_TO_READ_ON = hasCanvas()
  ? 'Returns a preview and stages the full table, plus one row per measurement, on a canvas that rockchem_dataframe_describe and rockchem_dataframe_query read. The measurement rows name the paper of each value, by sample_key, with method_note when recorded.'
  : 'Page through the rows with offset.';

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

const rowSchema = z
  .object({
    analysis_id: z.string().optional().describe('Analysis the row is. Only with per analysis.'),
    sample_key: z
      .string()
      .describe('Tells samples apart: database and ID, or paper and name where there is no ID.'),
    sample_id: z.string().optional().describe('Sample ID. The samples filter accepts it.'),
    name: z
      .string()
      .optional()
      .describe(
        'Sample name: the one most analyses use or, with per analysis, the one in that paper.',
      ),
    parent: z
      .string()
      .optional()
      .describe('Specimen, dredge haul, or drill hole the sample came from.'),
    database: databaseField,
    sample_type: z.string().optional().describe('Rock or meteorite type, as a path.'),
    substance: substanceField,
    material: z
      .string()
      .optional()
      .describe('Material as recorded, such as WHOLE ROCK. Only with per analysis.'),
    latitude: z.number().optional().describe('Decimal degrees.'),
    longitude: z.number().optional().describe('Decimal degrees.'),
    geologic_age: z.string().optional().describe('Age as recorded, in free text.'),
    n_analyses: z
      .number()
      .describe('Analyses behind the row. An analysis and its reprints are one.'),
    is_average: z
      .boolean()
      .optional()
      .describe('Whether the analysis is recorded as an average. Only with per analysis.'),
    methods: z
      .array(z.string().describe('A method code.'))
      .optional()
      .describe('Methods behind the values. Only with per analysis.'),
    laboratory: z
      .string()
      .optional()
      .describe('Laboratory, several joined with " | ". Only with per analysis.'),
    publication: publicationRefSchema.optional().describe('Source paper. Only with per analysis.'),
    values: z
      .array(
        z
          .object({
            variable: z.string().describe('Variable, as named in resolved.'),
            unit: z.string().describe('Unit of value, min, and max.'),
            value: z.number().describe('The value, or the median when n is above 1.'),
            n: z.number().describe('Values behind it.'),
            min: z.number().describe('Smallest of them.'),
            max: z.number().describe('Largest of them.'),
          })
          .describe('One variable.'),
      )
      .describe('Variables with a value. One that was not measured is missing, never zero.'),
  })
  .describe('One sample and substance or, with per analysis, one analysis.');

type Row = z.output<typeof rowSchema>;

function toOutputRow(row: SampleRow): Row {
  const { geologicAge, latitude, longitude, name, parent, sampleId, sampleType } = row;
  return {
    ...(row.per === 'analysis' && { analysis_id: row.analysisId }),
    sample_key: row.sampleKey,
    ...(sampleId !== undefined && { sample_id: sampleId }),
    ...(name !== undefined && { name }),
    ...(parent !== undefined && { parent }),
    database: row.database,
    ...(sampleType !== undefined && { sample_type: sampleType }),
    substance: row.substance,
    ...(row.per === 'analysis' && row.material !== undefined && { material: row.material }),
    ...(latitude !== undefined && { latitude }),
    ...(longitude !== undefined && { longitude }),
    ...(geologicAge !== undefined && { geologic_age: geologicAge }),
    n_analyses: row.nAnalyses,
    ...(row.per === 'analysis' && {
      ...(row.isAverage !== undefined && { is_average: row.isAverage }),
      methods: [...row.methods],
      ...(row.laboratory !== undefined && { laboratory: row.laboratory }),
      ...(row.publication && { publication: toPublication(row.publication) }),
    }),
    values: row.values.map(({ max, min, n, unit, value, variable }) => ({
      variable,
      unit,
      value,
      n,
      min,
      max,
    })),
  };
}

/** Headings are the field names. A publication's fields have columns of their own. */
const COLUMNS: readonly Column<Row>[] = [
  { heading: 'analysis_id', read: (row) => idSpan(row.analysis_id) },
  { heading: 'sample_key', read: (row) => cell(row.sample_key) },
  { heading: 'sample_id', read: (row) => idSpan(row.sample_id) },
  { heading: 'name', read: (row) => cell(row.name) },
  { heading: 'parent', read: (row) => cell(row.parent) },
  { heading: 'database', read: (row) => cell(row.database) },
  { heading: 'sample_type', read: (row) => cell(row.sample_type) },
  { heading: 'substance', read: (row) => cell(row.substance) },
  { heading: 'material', read: (row) => cell(row.material) },
  { heading: 'latitude', read: (row) => cell(row.latitude) },
  { heading: 'longitude', read: (row) => cell(row.longitude) },
  { heading: 'geologic_age', read: (row) => cell(row.geologic_age) },
  { heading: 'n_analyses', read: (row) => cell(row.n_analyses) },
  { heading: 'is_average', read: (row) => cell(row.is_average) },
  { heading: 'methods', read: ({ methods = [] }) => methods.map(cell).join(', ') },
  { heading: 'laboratory', read: (row) => cell(row.laboratory) },
  { heading: 'citation_number', read: ({ publication }) => cell(publication?.citation_number) },
  { heading: 'publication', read: ({ publication }) => cell(publication?.code) },
  { heading: 'year', read: ({ publication }) => cell(publication?.year) },
  {
    heading: 'doi',
    read: ({ publication }) => (publication?.doi === undefined ? '' : doiLink(publication.doi)),
  },
  { heading: 'bibcode', read: ({ publication }) => cell(publication?.bibcode) },
];

/** `7.41 (n 1)`, or `7.41 (n 3, 7.2 to 7.6)` with the smallest and the largest. */
function valueCell({ max, min, n, value }: Row['values'][number]): string {
  const isOneNumber = n === 1 && min === value && max === value;
  return isOneNumber ? `${value} (n 1)` : `${value} (n ${n}, ${min} to ${max})`;
}

/** One column for each variable and unit on the page, in the order of `samples_per_variable`. */
function valueColumns(
  rows: readonly Row[],
  order: readonly { readonly unit: string; readonly variable: string }[],
): Column<Row>[] {
  const keyOf = ({ unit, variable }: { readonly unit: string; readonly variable: string }) =>
    JSON.stringify([variable, unit]);
  const onPage = new Map(
    rows.flatMap(({ values }) => values).map((value) => [keyOf(value), value]),
  );
  const position = new Map(order.map((entry, index) => [keyOf(entry), index]));
  const positionOf = (key: string) => position.get(key) ?? order.length;
  return [...onPage]
    .sort(([a], [b]) => positionOf(a) - positionOf(b))
    .map(([key, { unit, variable }]) => ({
      heading: `${cell(variable)} (${cell(unit)})`,
      read: ({ values }) => {
        const value = values.find((candidate) => keyOf(candidate) === key);
        return value ? valueCell(value) : '';
      },
    }));
}

/* ------------------------------------------------------------------ */
/* Notices                                                             */
/* ------------------------------------------------------------------ */

/** `require_all` left no row, though every variable or some of them have values. */
function noCompleteRow(per: PerUnit): string {
  return per === 'sample'
    ? 'No sample has every variable. samples_per_variable counts those that have each one. Leave out require_all, or request fewer variables.'
    : 'No single analysis has every variable. samples_with_all counts the samples that have them in separate analyses. Set per to sample, leave out require_all, or request fewer variables.';
}

function partialTable({ analysesRead, matchingApprox }: ScanStatus): string {
  return `Read ${analysesRead} of about ${matchingApprox} matching analyses, so the table holds a sample of them.`;
}

const ROCK_AND_GLASS_IN_ONE_ROW =
  'Whole-rock and glass analyses of one sample are combined in its row. Set material to whole_rock or glass, or per to analysis, to keep them apart.';

function unitsKeptApart(variables: readonly string[]): string {
  return `These have values in units that cannot be converted to each other, each kept as its own value: ${variables.join(', ')}.`;
}

/** Whether any sample row merges whole rock and glass. */
function mergesRockAndGlass(analyses: Iterable<ReducedAnalysis>): boolean {
  const seen = new Map<string, 'glass' | 'whole_rock'>();
  for (const { material, sample } of analyses) {
    const { kind } = material;
    if (kind !== 'glass' && kind !== 'whole_rock') continue;
    const other = seen.get(sample.key);
    if (other !== undefined && other !== kind) return true;
    seen.set(sample.key, kind);
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Tool                                                                */
/* ------------------------------------------------------------------ */

/** Time kept back from reading, to stage and write out the table. */
const STAGING_MS = 5_000;

/**
 * The analyses that the rows are made from, with their reprints. After `require_all` the others are
 * left out, so that the staged measurements, the notices, and the citation fit the rows.
 */
function analysesBehind(
  { rows }: SampleTable,
  per: PerUnit,
  analyses: readonly ReducedAnalysis[],
): readonly ReducedAnalysis[] {
  const sampleRow = (key: string, substance: string) => JSON.stringify([key, substance]);
  const kept = new Set(
    rows.map((row) =>
      row.per === 'analysis' ? row.analysisId : sampleRow(row.sampleKey, row.substance),
    ),
  );
  return analyses.filter(({ analysisId, repeatsAnalysis, sample, substance }) =>
    kept.has(
      per === 'analysis' ? (repeatsAnalysis ?? analysisId) : sampleRow(sample.key, substance),
    ),
  );
}

/** `rockchem_build_sample_table`. */
export const buildSampleTable = tool('rockchem_build_sample_table', {
  description: `Build a table with the requested variables side by side, for plots, correlations, and SQL. One row per sample merges its separate analyses. Set per to analysis for one row per analysis, which keeps values measured together, such as one garnet grain or one split of a rock, with its laboratory, method, and paper. Reports other recorded forms (iron forms, oxide/element pairs, and E_/MU_ isotope anomalies) under the same non-variable filters. ${HOW_TO_READ_ON}`,
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: z.object({
    variables: requiredVariables,
    ...analysisFilterFields,
    per: blankAsUnset(z.enum(PER_UNITS).default('sample')).describe(
      'sample gives one row per sample and substance, each value a median that can come from different papers. analysis gives one row per analysis, which is the one to plot for minerals.',
    ),
    require_all: blankAsUnset(z.boolean().default(false)).describe(
      'Keep only the rows that have every variable. For an input recorded under two codes, such as Fo, either code is enough.',
    ),
    max_analyses: maxAnalysesLimit.schema,
    limit: rowLimit.schema,
    offset: offsetInput('Rows'),
    canvas_id: blankAsUnset(CanvasIdSchema.optional()).describe(
      hasCanvas()
        ? 'canvas_id from an earlier call, to stage this table beside its tables. Unset, a new canvas is made. A call with an offset above 0 stages nothing.'
        : 'Not used, because this deployment has no SQL workspace.',
    ),
  }),
  inputAliases: filterAliases,

  output: z.object({
    rows: z
      .array(rowSchema)
      .describe('Rows of this page, those with most of the variables first, then by sample_key.'),
    total_rows: z.number().describe('Rows in all, after require_all.'),
    total_samples: z
      .number()
      .describe('Samples with a value of any of the variables, before require_all.'),
    total_measurements: z.number().describe('Values behind all rows, after require_all.'),
    samples_with_all: z
      .number()
      .describe('Samples with every variable in one substance, from one analysis or several.'),
    samples_per_variable: z
      .array(
        z
          .object({
            variable: z.string().describe('Variable.'),
            unit: z.string().describe('Unit of its values.'),
            samples: z.number().describe('Samples with a value.'),
          })
          .describe('One variable in one unit.'),
      )
      .describe('Samples that have each variable, before require_all.'),
    canvas: z
      .object({
        canvas_id: z.string().describe('Canvas the tables are on.'),
        expires_at: z
          .string()
          .describe(
            'When the canvas and its tables expire, ISO 8601. Using the canvas extends it. A busy server can drop a canvas sooner, after 10 minutes without use.',
          ),
        rows_table: z.string().describe('Table with every row and a column for each variable.'),
        measurements_table: z
          .string()
          .describe(
            'Table with one row per value: its reported form, method, laboratory, and paper. Values left out as reprints or unreadable are in it, marked.',
          ),
      })
      .optional()
      .describe('Where the full table is staged. Absent when nothing was staged.'),
    iron_forms: ironFormsSchema,
    other_forms: otherFormsSchema,
    scan: z.array(scanSchema).describe('What was read, by database.'),
    resolved: resolvedSchema,
    similar_not_included: similarSchema,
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
      reason: 'limit_above_cap',
      code: JsonRpcErrorCode.ValidationError,
      when: 'limit or max_analyses exceeds its maximum and clamping is disabled',
      recovery: 'Lower the requested count to the stated maximum or less.',
      thrownBy: 'service',
    },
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
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No live canvas has the canvas_id given',
      recovery: RECOVERIES.canvas_not_found,
      thrownBy: 'service',
    },
    {
      reason: 'canvas_capacity_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The server holds as many canvases or rows as it can, and all were used in the last few minutes',
      retryable: true,
      recovery: RECOVERIES.canvas_capacity_exhausted,
      thrownBy: 'service',
    },
    unsearchableInput,
  ],

  async handler(input, ctx) {
    const call = startCall(ctx);
    const { canvas_id: canvasId, offset, per, require_all: requireAll } = input;
    const { filters, materialDefaulted } = readFilters(input, {
      defaultMaterial: 'rock',
      requireNarrowing: true,
    });
    const max = maxAnalysesLimit.apply(input.max_analyses);
    const limit = rowLimit.apply(input.limit);

    const source = getDatabaseSource(input.database);
    const query = await source.resolve(filters, call);
    // The same options as rockchem_summarize_values, so that both work from one cached scan.
    const scanned = await source.scan(
      query,
      {
        callerSetsMax: true,
        maxAnalyses: max.value,
        measurements: 'requested',
        overflow: 'sample',
      },
      { ...call, deadline: call.deadline - STAGING_MS },
    );
    const { readAt, status } = scanned;
    const citationNotice =
      status.analysesUsed === 0 &&
      status.analysesRead === 0 &&
      status.setAside.length === 0 &&
      status.matchingApprox === 0
        ? await verifyCitation(source, query, call)
        : undefined;

    const variables = query.variables.map(({ id }) => id);
    const all = attributeValues(scanned.analyses, variables);
    const table = await buildRows(all, { per, requireAll, variables: query.variables }, ctx.signal);
    const analyses = requireAll ? analysesBehind(table, per, scanned.analyses) : scanned.analyses;
    const { rows } = table;
    const page = rows.slice(offset, offset + limit.value);
    const nextOffset = offset + limit.value;

    const values = requireAll ? attributeValues(analyses, variables) : all;
    const { counted } = values;
    const resolved = toResolved(query);
    const scan = [toScan(status)];
    const citation = [
      buildCitation({
        database: query.database,
        publications: countSources(counted),
        query: describeQuery(query),
        readAt,
      }),
    ];

    const stages = rows.length > 0 && offset === 0;
    const staged: StagedTables | undefined = stages
      ? await getCanvasBridge().stage(
          {
            analyses,
            per,
            provenance: { filters: resolved, scan, citation },
            rows,
            variables: query.variables,
            ...(canvasId !== undefined && { canvasId }),
          },
          { ctx, recoveries: RECOVERIES },
        )
      : undefined;

    const found = new Set(table.samplesPerVariable.map(({ variable }) => variable));
    const missing = variables.filter((variable) => !found.has(variable));
    const facts = await describeAnalyses(values, variables, ctx.signal);
    const forms = await otherVariableForms(source, query, call);
    const inSeveralUnits = facts.variables
      .filter(({ units }) => units.length > 1)
      .map(({ variable }) => variable);
    const aboutRows = () => [
      ...(status.status === 'sampled' ? [partialTable(status)] : []),
      ...(missing.length > 0 ? [notices.groupsWithoutValues(missing)] : []),
      ...(rows.length === 0 && found.size > 0 ? [noCompleteRow(per)] : []),
      ...(page.length === 0 && rows.length > 0
        ? [notices.pastTheEnd({ offset, total: rows.length })]
        : []),
      ...(per === 'sample' && mergesRockAndGlass(counted.map(({ analysis }) => analysis))
        ? [ROCK_AND_GLASS_IN_ONE_ROW]
        : []),
      ...(per === 'sample' && rows.some(({ substance }) => substance !== ROCK_SUBSTANCE)
        ? [notices.mixedGrains]
        : []),
      ...(inSeveralUnits.length > 0 ? [unitsKeptApart(inSeveralUnits)] : []),
      ...coordinateNotices(rows),
    ];
    const said = [
      ...(staged ? [notices.tableStaged(staged)] : []),
      ...(stages && !staged ? [notices.noWorkspace] : []),
      ...[max.notice, limit.notice].filter((notice) => notice !== undefined),
      ...filterNotices(query, { materialDefaulted }),
      ...(status.analysesUsed === 0
        ? [await explainEmpty(source, query, status, call)]
        : aboutRows()),
      ...(citationNotice === undefined ? [] : [citationNotice]),
      ...valueNotices(status, facts),
      ...forms.notices,
    ];
    if (said.length > 0) ctx.enrich({ notices: said });

    return {
      rows: page.map(toOutputRow),
      total_rows: rows.length,
      total_samples: table.totalSamples,
      total_measurements: table.totalMeasurements,
      samples_with_all: table.samplesWithAll,
      samples_per_variable: table.samplesPerVariable.map(({ samples, unit, variable }) => ({
        variable,
        unit,
        samples,
      })),
      ...(staged && {
        canvas: {
          canvas_id: staged.canvasId,
          expires_at: staged.expiresAt,
          rows_table: staged.rowsTable,
          measurements_table: staged.measurementsTable,
        },
      }),
      scan,
      resolved,
      similar_not_included: toSimilar(query.similar),
      ...(forms.ironForms && { iron_forms: forms.ironForms }),
      ...(forms.otherForms && { other_forms: forms.otherForms }),
      citation,
      ...(nextOffset < rows.length && { next_offset: nextOffset }),
    };
  },

  format: (result) => {
    const { canvas, citation, next_offset, resolved, rows, samples_per_variable, scan } = result;
    const counts = [
      `**Rows:** ${rows.length} of ${result.total_rows}`,
      ...(next_offset === undefined ? [] : [`**next_offset:** ${next_offset}`]),
      `**total_samples, before require_all:** ${result.total_samples}`,
      `**samples_with_all:** ${result.samples_with_all}`,
      `**total_measurements:** ${result.total_measurements}`,
    ];
    const sections = [
      renderResolved(resolved),
      counts.join(' | '),
      // Code spans, because these names are copied into later calls and into SQL.
      canvas
        ? `**Canvas:** \`${canvas.canvas_id}\` | **rows_table:** \`${canvas.rows_table}\` | **measurements_table:** \`${canvas.measurements_table}\` | **Expires:** ${canvas.expires_at}`
        : '',
      samples_per_variable.length > 0
        ? `**Samples per variable**\n\n${tableOf(
            [
              { heading: 'variable', read: ({ variable }) => cell(variable) },
              { heading: 'unit', read: ({ unit }) => cell(unit) },
              { heading: 'samples', read: ({ samples }) => cell(samples) },
            ],
            samples_per_variable,
          )}`
        : '',
      rows.length > 0
        ? `**Rows.** Each value is followed by n, the number of values behind it, and their range when there are several.\n\n${tableOf([...COLUMNS, ...valueColumns(rows, samples_per_variable)], rows)}`
        : '',
      renderScan(scan),
      renderSimilar(result.similar_not_included),
      renderIronForms(result.iron_forms),
      renderOtherForms(result.other_forms),
      renderCitations(citation),
    ];
    return [{ type: 'text', text: joinSections(sections) }];
  },
});
