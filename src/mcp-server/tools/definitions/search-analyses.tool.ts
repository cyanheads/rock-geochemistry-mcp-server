/**
 * @fileoverview Shows individual analyses as published, a page at a time in the database's order.
 * @module mcp-server/tools/definitions/search-analyses
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { startCall } from '../../../services/call.js';
import { getDatabaseSource } from '../../../services/database-sources.js';
import { invalidCursor } from '../../../services/errors.js';
import { getOrAdd } from '../../../services/measurements/order.js';
import { countPublications } from '../../../services/publications/publication-index.js';
import { PATH_SEPARATOR } from '../../../services/resolved-query.js';
import type { Measurement, ReducedAnalysis } from '../../../services/types.js';
import { decodeCursor, encodeCursor, MAX_CURSOR_LENGTH } from '../shared/analysis-cursor.js';
import { buildCitation, describeQuery, renderCitations } from '../shared/citation.js';
import { coordinateNotices } from '../shared/coordinate-notices.js';
import { countLimit } from '../shared/count-limit.js';
import { explainEmpty, isPublicationOnlySearch, verifyCitation } from '../shared/empty-result.js';
import {
  analysisFilterFields,
  filterAliases,
  filterNotices,
  readFilters,
} from '../shared/filters.js';
import { notices } from '../shared/notices.js';
import {
  type Column,
  cell,
  doiLink,
  idSpan,
  joinSections,
  quote,
  renderResolved,
  renderSimilar,
  tableOf,
  text,
} from '../shared/render.js';
import {
  blankAsUnset,
  citationSchema,
  databaseField,
  filteredHereField,
  matchingApproxField,
  noticesEnrichment,
  noticesTrailer,
  optionalVariables,
  publicationRefSchema,
  resolvedSchema,
  similarSchema,
  toPublication,
  toResolved,
  toSimilar,
} from '../shared/schemas.js';
import { unsearchableInput } from '../shared/searchable-input.js';

const analysisLimit = countLimit({
  name: 'limit',
  counts: 'Analyses to return',
  default: 10,
  cap: 350,
});

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

const valueSchema = z
  .object({
    variable: z.string().describe('Variable. The variables input accepts it.'),
    group: z.string().describe('Variable group it is filed under, such as MAJ, TE, or IR.'),
    value: z
      .number()
      .optional()
      .describe(
        'The number in unit. Absent when problem is set. 0 can mean "not detected", since no detection limits are recorded.',
      ),
    unit: z
      .string()
      .describe(
        'Unit of value: ppm for elements (and bare elements or nuclides in isotope groups) and wt% for other mass fractions. Non-mass-fraction codes in isotope groups (anomalies, deltas, ratios) and units that cannot be converted stay as recorded.',
      ),
    reported_value: z
      .string()
      .describe('The number as recorded, as text. Empty when none is recorded.'),
    reported_unit: z.string().optional().describe('Unit of reported_value.'),
    deviation: z
      .string()
      .optional()
      .describe('Reported uncertainty, as text. Its unit is not reliably recorded.'),
    deviation_type: z.string().optional().describe('Kind of uncertainty, as recorded.'),
    method: z
      .string()
      .optional()
      .describe('Method code, such as EMP or XRF. CALC marks a calculated value.'),
    laboratory: z.string().optional().describe('Laboratory that made the measurement.'),
    method_note_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('ID in this page’s method_notes.'),
    problem: z
      .enum(['not_a_number', 'ambiguous_comma', 'disagrees_with_source'])
      .optional()
      .describe(
        "Why there is no value, and why statistics leave this one out. ambiguous_comma: a comma that does not separate thousands. disagrees_with_source: the database's own reading of the text is another number.",
      ),
  })
  .describe('One value.');

const analysisSchema = z
  .object({
    analysis_id: z.string().describe('Analysis ID.'),
    database: databaseField,
    sample: z
      .object({
        id: z.string().optional().describe('Sample ID. The samples filter accepts it.'),
        name: z.string().optional().describe('Name the paper used.'),
        parent: z
          .string()
          .optional()
          .describe('Specimen, dredge haul, or drill hole the sample came from.'),
        type: z.string().optional().describe('Rock or meteorite type, as a path.'),
        latitude: z.number().optional().describe('Decimal degrees.'),
        longitude: z.number().optional().describe('Decimal degrees.'),
        sample_comment: z
          .string()
          .optional()
          .describe(
            'Sample description with markup decoded and line breaks preserved. PetDB only.',
          ),
        tephra: z.string().optional().describe('Tephra bed name. PetDB only.'),
        volcano: z.string().optional().describe('Source volcano of a tephra sample. PetDB only.'),
        volcano_number: z
          .string()
          .optional()
          .describe('Smithsonian volcano number, as text. PetDB only.'),
      })
      .describe('The sample.'),
    material: z.string().optional().describe('Material as recorded, such as WHOLE ROCK.'),
    mineral: z.string().optional().describe('Mineral analyzed, in a mineral analysis.'),
    inclusion: z
      .object({
        type: z.string().optional().describe('GLASS, MINERAL, FLUID, or another kind.'),
        mineral: z.string().optional().describe('The mineral, when the inclusion is one.'),
        host_mineral: z
          .string()
          .optional()
          .describe('Mineral around it, as recorded, often a short code such as PLAG.'),
      })
      .optional()
      .describe('What is recorded about the inclusion, in an inclusion analysis.'),
    spot: z.string().optional().describe('Spot or grain, as recorded.'),
    heated: z
      .boolean()
      .optional()
      .describe(
        'Whether an inclusion was rehomogenized before analysis. Absent when not recorded.',
      ),
    temperature: z
      .string()
      .optional()
      .describe('Rehomogenization temperature paired with heated, as recorded.'),
    grain: z
      .string()
      .optional()
      .describe(
        'Crystal type on mineral analyses, as recorded. Common codes: PC (phenocryst), XC (xenocryst), GM (groundmass).',
      ),
    rim_core: z
      .string()
      .optional()
      .describe('Crystal position on Astromat mineral and inclusion analyses, as recorded.'),
    inclusion_size: z.string().optional().describe('Inclusion size as free text, as recorded.'),
    mineral_size: z.string().optional().describe('Mineral size as free text, as recorded.'),
    is_average: z
      .boolean()
      .optional()
      .describe('Whether the analysis is an average. Absent when the record does not settle it.'),
    replicates: z.string().optional().describe('Number of replicates, as recorded.'),
    comment: z
      .string()
      .optional()
      .describe('Comment on the analysis, with database markup decoded.'),
    values: z
      .array(valueSchema)
      .describe('Recorded values matching the selected variables, methods and laboratories.'),
    publication: publicationRefSchema
      .omit({ doi: true, bibcode: true })
      .extend({
        title: z.string().optional().describe('Title of the paper.'),
        doi: publicationRefSchema.shape.doi,
        bibcode: publicationRefSchema.shape.bibcode,
      })
      .optional()
      .describe('Source paper. Absent when the record names none.'),
  })
  .describe('One analysis.');

type AnalysisOutput = z.output<typeof analysisSchema>;
type ValueOutput = z.output<typeof valueSchema>;

function toValue(measurement: Measurement, notes: Map<string, number> | undefined): ValueOutput {
  const { deviation, deviationType, laboratory, method, problem, reportedUnit, value } =
    measurement;
  const note = measurement.methodNote;
  const noteId =
    notes && note !== undefined ? getOrAdd(notes, note, () => notes.size + 1) : undefined;
  return {
    variable: measurement.variable,
    group: measurement.group,
    ...(value !== null && { value }),
    unit: measurement.unit,
    reported_value: measurement.reportedValue,
    ...(reportedUnit !== undefined && { reported_unit: reportedUnit }),
    ...(deviation !== undefined && { deviation }),
    ...(deviationType !== undefined && { deviation_type: deviationType }),
    ...(method !== undefined && { method }),
    ...(noteId !== undefined && { method_note_id: noteId }),
    ...(laboratory !== undefined && { laboratory }),
    ...(problem !== undefined && { problem }),
  };
}

/** The fields that say which mineral or inclusion was analyzed. A rock or a component has none. */
function toSubstance({ material }: ReducedAnalysis): Pick<AnalysisOutput, 'inclusion' | 'mineral'> {
  if (material.kind === 'mineral') {
    return material.mineral === undefined ? {} : { mineral: material.mineral };
  }
  if (material.kind !== 'inclusion') return {};
  const { hostMineral, mineral, type } = material;
  const inclusion = {
    ...(type !== undefined && { type }),
    ...(mineral !== undefined && { mineral }),
    ...(hostMineral !== undefined && { host_mineral: hostMineral }),
  };
  return Object.keys(inclusion).length > 0 ? { inclusion } : {};
}

function toAnalysis(
  analysis: ReducedAnalysis,
  notes: Map<string, number> | undefined,
): AnalysisOutput {
  const {
    comment,
    grain,
    heated,
    inclusionSize,
    isAverage,
    mineralSize,
    publication,
    recordedMaterial,
    replicates,
    rimCore,
    sample,
    spot,
    temperature,
  } = analysis;
  const {
    id,
    latitude,
    longitude,
    name,
    parent,
    sampleComment,
    tephra,
    typePath,
    volcano,
    volcanoNumber,
  } = sample;
  return {
    analysis_id: analysis.analysisId,
    database: analysis.database,
    sample: {
      ...(id !== undefined && { id }),
      ...(name !== undefined && { name }),
      ...(parent !== undefined && { parent }),
      ...(typePath.length > 0 && { type: typePath.join(PATH_SEPARATOR) }),
      ...(latitude !== undefined && { latitude }),
      ...(longitude !== undefined && { longitude }),
      ...(sampleComment !== undefined && { sample_comment: sampleComment }),
      ...(tephra !== undefined && { tephra }),
      ...(volcano !== undefined && { volcano }),
      ...(volcanoNumber !== undefined && { volcano_number: volcanoNumber }),
    },
    ...(recordedMaterial !== undefined && { material: recordedMaterial }),
    ...toSubstance(analysis),
    ...(spot !== undefined && { spot }),
    ...(heated !== undefined && { heated }),
    ...(temperature !== undefined && { temperature }),
    ...(grain !== undefined && { grain }),
    ...(rimCore !== undefined && { rim_core: rimCore }),
    ...(inclusionSize !== undefined && { inclusion_size: inclusionSize }),
    ...(mineralSize !== undefined && { mineral_size: mineralSize }),
    ...(isAverage !== undefined && { is_average: isAverage }),
    ...(replicates !== undefined && { replicates }),
    ...(comment !== undefined && { comment }),
    values: analysis.measurements.map((value) => toValue(value, notes)),
    ...(publication && {
      publication: {
        ...toPublication(publication),
        ...(publication.title !== undefined && { title: publication.title }),
      },
    }),
  };
}

/* ------------------------------------------------------------------ */
/* Markdown                                                            */
/* ------------------------------------------------------------------ */

const VALUE_COLUMNS: readonly Column<ValueOutput>[] = (
  [
    'variable',
    'group',
    'value',
    'unit',
    'reported_value',
    'reported_unit',
    'deviation',
    'deviation_type',
    'method',
    'method_note_id',
    'laboratory',
    'problem',
  ] as const
).map((field) => ({ heading: field, read: (value) => cell(value[field]) }));

/** One line of facts, each under its field name. Those without a value are left out. */
function factLine(facts: Readonly<Record<string, string | undefined>>): string {
  return Object.entries(facts)
    .flatMap(([name, fact]) => (fact === undefined ? [] : [`**${name}:** ${fact}`]))
    .join(' | ');
}

function orAbsent(value: boolean | number | string | undefined): string | undefined {
  return value === undefined ? undefined : text(String(value));
}

function renderAnalysis(analysis: AnalysisOutput): string {
  const { comment, inclusion, publication, sample, values } = analysis;
  const sampleLine = factLine({
    Sample: orAbsent(sample.name),
    id: sample.id && idSpan(sample.id),
    parent: orAbsent(sample.parent),
    type: orAbsent(sample.type),
    latitude: orAbsent(sample.latitude),
    longitude: orAbsent(sample.longitude),
    sample_comment: orAbsent(sample.sample_comment),
    tephra: orAbsent(sample.tephra),
    volcano: orAbsent(sample.volcano),
    volcano_number: orAbsent(sample.volcano_number),
  });
  const materialLine = factLine({
    Database: analysis.database,
    material: orAbsent(analysis.material),
    mineral: orAbsent(analysis.mineral),
    'inclusion type': orAbsent(inclusion?.type),
    'inclusion mineral': orAbsent(inclusion?.mineral),
    host_mineral: orAbsent(inclusion?.host_mineral),
    spot: orAbsent(analysis.spot),
    heated: orAbsent(analysis.heated),
    temperature: orAbsent(analysis.temperature),
    grain: orAbsent(analysis.grain),
    rim_core: orAbsent(analysis.rim_core),
    inclusion_size: orAbsent(analysis.inclusion_size),
    mineral_size: orAbsent(analysis.mineral_size),
    is_average: orAbsent(analysis.is_average),
    replicates: orAbsent(analysis.replicates),
  });
  const publicationLine =
    publication &&
    factLine({
      Publication: text(publication.code),
      citation_number: String(publication.citation_number),
      year: orAbsent(publication.year),
      title: orAbsent(publication.title),
      doi: publication.doi && doiLink(publication.doi),
      bibcode: orAbsent(publication.bibcode),
    });
  return joinSections([
    `## Analysis ${idSpan(analysis.analysis_id)}`,
    sampleLine,
    materialLine,
    publicationLine,
    comment && quote(comment),
    values.length > 0 ? tableOf(VALUE_COLUMNS, values) : 'No values are recorded.',
  ]);
}

/* ------------------------------------------------------------------ */
/* Tool                                                                */
/* ------------------------------------------------------------------ */

/** `rockchem_search_analyses`. */
export const searchAnalyses = tool('rockchem_search_analyses', {
  description:
    'Read individual analyses as published: sample, material, every value with its reported number and unit, method, laboratory, and paper. Use it to check the evidence behind a statistic or to read the values of one paper or sample. Set include_method_notes for preparation and correction details. It reads rock analyses unless material says otherwise, so set material to any for everything in a paper or on a sample.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...analysisFilterFields,
    variables: optionalVariables(
      'Only analyses with any of these, and only their values. Unset, show every value that matches the other filters.',
    ),
    include_method_notes: z
      .boolean()
      .default(false)
      .describe('Include preparation and correction notes for the values on this page.'),
    limit: analysisLimit.schema,
    // The length is checked where the cursor is read, so that a longer one fails as `invalid_cursor`.
    cursor: blankAsUnset(z.string().meta({ maxLength: MAX_CURSOR_LENGTH }).optional()).describe(
      'next_cursor from the previous response, to continue. Keep the filters and variables as they were; limit can change.',
    ),
  }),
  inputAliases: filterAliases,

  output: z.object({
    analyses: z
      .array(analysisSchema)
      .describe(
        "Analyses in the database's order. An analysis that a later paper reprints is listed again under that paper and is not marked.",
      ),
    method_notes: z
      .array(
        z
          .object({
            id: z.number().int().positive().describe('Page-local ID referenced by method_note_id.'),
            text: z.string().describe('Preparation or correction details, with markup decoded.'),
          })
          .describe('One preparation or correction note.'),
      )
      .optional()
      .describe(
        'Distinct notes when include_method_notes is true. Astromat records notes per value. PetDB gives record notes for values with the same method and laboratory assignment.',
      ),
    matching_approx: matchingApproxField.describe(
      "The database's own count of all matching analyses, which is approximate. It leaves out filtered_here.",
    ),
    analyses_read: z
      .number()
      .describe(
        'Analyses read for this page, those that filtered_here dropped included. Over all pages they add up to the whole set.',
      ),
    filtered_here: filteredHereField,
    resolved: resolvedSchema,
    similar_not_included: similarSchema,
    citation: z.array(citationSchema).describe('What to cite for this page, by database.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass it as cursor to continue. Absent when nothing is left.'),
  }),

  enrichment: noticesEnrichment,
  enrichmentTrailer: noticesTrailer,

  errors: [
    {
      reason: 'limit_above_cap',
      code: JsonRpcErrorCode.ValidationError,
      when: 'limit exceeds its maximum and clamping is disabled',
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
      when: 'The authors filter matches more papers than one request can carry',
      recovery:
        'Add author initials, fewer authors, or a year_from/year_to range to narrow the papers to 400 or fewer.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The cursor was made under other filters or variables, or is not one this tool returned',
      recovery:
        'Repeat the call with the filters that produced this cursor, or omit cursor to start again.',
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
    unsearchableInput,
  ],

  async handler(input, ctx) {
    const call = startCall(ctx);
    const { cursor } = input;
    const { filters, materialDefaulted } = readFilters(input, {
      defaultMaterial: 'rock',
      requireNarrowing: true,
    });
    const limit = analysisLimit.apply(input.limit);

    const source = getDatabaseSource(input.database);
    const query = await source.resolve(filters, call);
    const position = cursor === undefined ? {} : decodeCursor(cursor, query);
    if (!position) throw invalidCursor();
    const page = await source.page(query, { limit: limit.value, position }, call);
    const { analyses, analysesRead, malformed, matchingApprox, next } = page;
    const citationNotice =
      cursor === undefined &&
      analyses.length === 0 &&
      !next &&
      analysesRead === 0 &&
      malformed === 0 &&
      matchingApprox === 0
        ? await verifyCitation(source, query, call, {
            alreadyProbedAlone: isPublicationOnlySearch(query),
          })
        : undefined;

    const said = [
      ...(limit.notice === undefined ? [] : [limit.notice]),
      ...filterNotices(query, { materialDefaulted }),
      ...(next && analyses.length < limit.value
        ? [notices.partialPage({ matches: analyses.length, read: analysesRead })]
        : []),
      ...(analyses.length === 0 && !next
        ? [
            cursor === undefined
              ? await explainEmpty(source, query, page, call)
              : notices.noMoreAnalyses,
          ]
        : []),
      ...(citationNotice === undefined ? [] : [citationNotice]),
      ...coordinateNotices(
        analyses.map(({ sample }) => ({ latitude: sample.latitude, sampleKey: sample.key })),
      ),
      ...(malformed > 0 ? [notices.malformedRecords(malformed)] : []),
    ];
    if (said.length > 0) ctx.enrich({ notices: said });

    const notes = input.include_method_notes ? new Map<string, number>() : undefined;
    const rows = analyses.map((analysis) => toAnalysis(analysis, notes));
    return {
      analyses: rows,
      ...(notes && { method_notes: Array.from(notes, ([text, id]) => ({ id, text })) }),
      matching_approx: page.matchingApprox,
      analyses_read: analysesRead,
      filtered_here: [...page.filteredHere],
      resolved: toResolved(query),
      similar_not_included: toSimilar(query.similar),
      citation: [
        buildCitation({
          database: query.database,
          publications: countPublications(analyses),
          query: describeQuery(query),
          readAt: page.readAt,
        }),
      ],
      ...(next && { next_cursor: encodeCursor(next, query) }),
    };
  },

  format: (result) => {
    const { analyses, citation, filtered_here, next_cursor, resolved, similar_not_included } =
      result;
    const counts = factLine({
      Analyses: String(analyses.length),
      matching_approx: String(result.matching_approx),
      analyses_read: String(result.analyses_read),
      filtered_here: filtered_here.length > 0 ? filtered_here.join(', ') : undefined,
      next_cursor: next_cursor && idSpan(next_cursor),
    });
    const sections = [
      renderResolved(resolved),
      counts,
      ...analyses.map(renderAnalysis),
      ...(result.method_notes?.map(
        ({ id, text: note }) => `**Method note ${id}**\n\n${quote(note)}`,
      ) ?? []),
      result.method_notes?.length === 0 ? 'No method notes on this page.' : undefined,
      renderSimilar(similar_not_included),
      renderCitations(citation),
    ];
    return [{ type: 'text', text: joinSections(sections) }];
  },
});
