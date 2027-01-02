/**
 * @fileoverview Returns everything recorded about a few named samples: the profile of each, and one
 * line for every variable measured on it.
 * @module mcp-server/tools/definitions/get-samples
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { startCall } from '../../../services/call.js';
import { getDatabaseSource } from '../../../services/database-sources.js';
import { isUnavailable, MAX_SCAN_ANALYSES, ranOutOfTime } from '../../../services/errors.js';
import { attributeValues } from '../../../services/measurements/counted-values.js';
import { compareText, rankByCount } from '../../../services/measurements/order.js';
import { describeAnalyses, summarize } from '../../../services/measurements/statistics.js';
import { countSources } from '../../../services/publications/publication-index.js';
import { PATH_SEPARATOR } from '../../../services/resolved-query.js';
import { elsewhereHint, otherNameHint } from '../../../services/samples/name-parts.js';
import type {
  Call,
  DatabaseSource,
  Measurement,
  ReducedAnalysis,
  ResolvedQuery,
  SampleMatch,
  SampleProfile,
  ScanResult,
} from '../../../services/types.js';
import { buildCitation, describeQuery, renderCitations } from '../shared/citation.js';
import { coordinateNotices } from '../shared/coordinate-notices.js';
import { countLimit, offsetInput } from '../shared/count-limit.js';
import { databaseInput, readFilters } from '../shared/filters.js';
import { notices, sampleGuidance } from '../shared/notices.js';
import {
  addressLink,
  type Column,
  cell,
  idSpan,
  joinSections,
  renderResolved,
  renderScan,
  renderSimilar,
  tableOf,
  text,
} from '../shared/render.js';
import { unitNotices, valueNotices } from '../shared/scan-notices.js';
import {
  blankItemsAsUnset,
  citationSchema,
  databaseField,
  nameInput,
  noticesEnrichment,
  noticesTrailer,
  optionalVariables,
  resolvedSchema,
  scanSchema,
  similarSchema,
  substanceField,
  toResolved,
  toScan,
  toSimilar,
} from '../shared/schemas.js';
import { hasSearchWord, sampleInputGuidance } from '../shared/searchable-input.js';

/** Most samples one call may name, and how many of them it reads. */
const MAX_SAMPLES = 50;
const MAX_READ = 5;

const lineLimit = countLimit({
  name: 'limit',
  counts: 'Lines of measured to return for each sample',
  default: 40,
  cap: 500,
});

/* ------------------------------------------------------------------ */
/* Reading                                                             */
/* ------------------------------------------------------------------ */

type Miss = Exclude<SampleMatch, { readonly outcome: 'found' }> | { readonly outcome: 'invalid' };

/** What kept a sample's measurements from being read: how many there are, or the call's time. */
type UnreadReason = 'analyses' | 'time';

type FoundReading = {
  readonly input: string;
  readonly miss?: never;
  readonly profile: SampleProfile;
  /** Selects the sample and the variables asked for. */
  readonly query: ResolvedQuery;
} & (
  | { readonly scan: ScanResult; readonly unread?: never }
  | { readonly scan?: never; readonly unread: UnreadReason }
);

/** What one input led to. */
type Reading = FoundReading | { readonly input: string; readonly miss: Miss };

/** Why a scan failed, when the sample can be shown without its measurements all the same. */
function unreadReason(error: unknown): UnreadReason | undefined {
  if (ranOutOfTime(error)) return 'time';
  return error instanceof McpError && error.data?.reason === 'too_broad' ? 'analyses' : undefined;
}

/**
 * Reads the samples in turn until the call's time is up or the database stops answering. What was read
 * by then is kept, and the rest is deferred. The first sample is always settled, so that a call with
 * the deferred ones gets further: when time is too short for its analyses, it comes back without them.
 *
 * @param base - The variables asked for, and nothing that narrows.
 */
async function readSamples(
  source: DatabaseSource,
  base: ResolvedQuery,
  inputs: readonly string[],
  call: Call,
): Promise<{ readonly deferred: readonly string[]; readonly readings: readonly Reading[] }> {
  const readings: Reading[] = [];

  /** @returns `undefined` when the sample has to wait for a later call. */
  async function read(input: string): Promise<Reading | undefined> {
    if (!hasSearchWord(input)) return { input, miss: { outcome: 'invalid' } };
    const match = await source.sample(input, call);
    if (match.outcome !== 'found') return { input, miss: match };
    const { sample: profile } = match;
    const names = profile.names.map(({ name }) => name);
    const query = { ...base, samples: [{ id: profile.id, input, names }] };
    try {
      const scan = await source.scan(
        query,
        {
          callerSetsMax: false,
          maxAnalyses: MAX_SCAN_ANALYSES,
          measurements: 'requested',
          overflow: 'refuse',
        },
        call,
      );
      return { input, profile, query, scan };
    } catch (error) {
      const unread = call.ctx.signal.aborted ? undefined : unreadReason(error);
      if (!unread) throw error;
      if (unread === 'time' && readings.length > 0) return;
      return { input, profile, query, unread };
    }
  }

  for (const input of inputs.slice(0, MAX_READ)) {
    try {
      const reading = await read(input);
      if (!reading) break;
      readings.push(reading);
    } catch (error) {
      if (readings.length === 0 || call.ctx.signal.aborted || !isUnavailable(error)) throw error;
      break;
    }
  }
  return { readings, deferred: inputs.slice(readings.length) };
}

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

const sourceField = z.string().optional().describe('Paper it comes from, as a short citation.');

const profileSchema = z
  .object({
    id: z.string().describe('Sample ID. The samples filter accepts it.'),
    database: databaseField,
    names: z
      .array(
        z
          .object({ name: z.string().describe('A name of the sample.'), source: sourceField })
          .describe('One name in one paper.'),
      )
      .describe('Every name on record, with the paper that uses it.'),
    parent: z
      .string()
      .optional()
      .describe('Specimen, dredge haul, or drill hole the sample came from.'),
    classifications: z
      .array(
        z
          .object({
            path: z.string().describe('Rock or meteorite type. sample_types accepts it.'),
            source: sourceField,
          })
          .describe('One classification by one paper.'),
      )
      .describe('Every classification on record. Papers can disagree.'),
    features: z
      .array(
        z
          .object({
            name: z.string().describe('Name of the place.'),
            type: z.string().optional().describe('Kind of place, such as SPREADING_CENTER.'),
          })
          .describe('One place.'),
      )
      .describe('Named places the sample comes from.'),
    tectonic_settings: z
      .array(z.string().describe('A setting.'))
      .describe('Tectonic settings. astromat records none.'),
    latitude: z.number().optional().describe('Decimal degrees.'),
    longitude: z.number().optional().describe('Decimal degrees.'),
    elevation_m: z
      .object({
        min: z.number().optional().describe('Lowest.'),
        max: z.number().optional().describe('Highest.'),
      })
      .optional()
      .describe('Metres relative to sea level, negative below it.'),
    expedition: z.string().optional().describe('Expedition or cruise.'),
    geologic_age: z.string().optional().describe('Age as recorded, in free text.'),
    texture: z.string().optional().describe('Rock texture, as recorded.'),
    comment: z
      .string()
      .optional()
      .describe('Sample comment with markup decoded and line breaks preserved. PetDB only.'),
    tephra: z.string().optional().describe('Tephra bed name. PetDB only.'),
    volcano: z.string().optional().describe('Source volcano of a tephra sample. PetDB only.'),
    volcano_number: z
      .string()
      .optional()
      .describe('Smithsonian volcano number, as text. PetDB only.'),
    identifiers: z
      .array(
        z
          .object({
            type: z.string().describe('Catalog, such as METBULL.'),
            value: z.string().describe('Identifier there.'),
            url: z.string().optional().describe('Link to it.'),
          })
          .describe('One identifier.'),
      )
      .describe('Identifiers in other catalogs.'),
  })
  .describe('What is recorded about the sample apart from its measurements.');

const lineSchema = z
  .object({
    variable: z.string().describe('Variable. The variables input accepts it.'),
    label: z.string().optional().describe('Plain meaning of the code.'),
    substance: substanceField,
    unit: z.string().describe('Unit of median, min, and max.'),
    n_values: z.number().describe('Values behind the line. Reprints are left out.'),
    n_publications: z.number().describe('Papers they come from.'),
    n_analyses: z
      .number()
      .describe('Analyses they come from. An analysis and its reprints are one.'),
    median: z.number().describe('Median of the values.'),
    min: z.number().describe('Smallest. 0 can mean "not detected".'),
    max: z.number().describe('Largest.'),
    methods: z
      .array(z.string().describe('A method code.'))
      .describe('Method codes, most analyses first. CALC marks calculated values.'),
  })
  .describe('One variable in one substance and unit.');

const candidateSchema = z
  .object({
    id: z.string().describe('Sample ID to call again with.'),
    names: z.array(z.string().describe('A name.')).describe('Names that match.'),
    parent: z
      .string()
      .optional()
      .describe(
        'Specimen, dredge haul, or drill hole it came from, which tells samples with one name apart.',
      ),
    n_values: z.number().describe('Values recorded for it.'),
  })
  .describe('One sample.');

const resultSchema = z
  .object({
    input: z.string().describe('Name or ID as given.'),
    found: z.boolean().describe('Whether the input led to one sample.'),
    guidance: z.string().optional().describe('What to do next, when it did not.'),
    candidates: z
      .array(candidateSchema)
      .optional()
      .describe('Samples that match, when several do: up to 10, most values first.'),
    sample: profileSchema.optional(),
    measured: z
      .array(lineSchema)
      .optional()
      .describe(
        'What was measured on the sample: major elements first, then trace elements, rare earths, isotopes, and the rest, each by n_values. Complete over all pages.',
      ),
    total_variables: z
      .number()
      .optional()
      .describe(
        'Lines of measured over all pages. A variable has one for each substance and unit. Absent when the measurements were not read.',
      ),
    next_offset: z
      .number()
      .optional()
      .describe('offset of the next lines of this sample. Absent when it has no more.'),
    scan: scanSchema
      .optional()
      .describe('What was read for measured. Absent when the measurements were not read.'),
  })
  .describe('What one input led to.');

type ProfileOutput = z.output<typeof profileSchema>;
type LineOutput = z.output<typeof lineSchema>;
type CandidateOutput = z.output<typeof candidateSchema>;
type ResultOutput = z.output<typeof resultSchema>;

function toProfile(profile: SampleProfile): ProfileOutput {
  const {
    comment,
    elevationM,
    expedition,
    geologicAge,
    latitude,
    longitude,
    parent,
    tephra,
    texture,
    volcano,
    volcanoNumber,
  } = profile;
  return {
    id: profile.id,
    database: profile.database,
    names: [...profile.names],
    ...(parent !== undefined && { parent }),
    classifications: [...profile.classifications],
    features: [...profile.features],
    tectonic_settings: [...profile.tectonicSettings],
    ...(latitude !== undefined && { latitude }),
    ...(longitude !== undefined && { longitude }),
    ...(elevationM && { elevation_m: elevationM }),
    ...(expedition !== undefined && { expedition }),
    ...(geologicAge !== undefined && { geologic_age: geologicAge }),
    ...(texture !== undefined && { texture }),
    ...(comment !== undefined && { comment }),
    ...(tephra !== undefined && { tephra }),
    ...(volcano !== undefined && { volcano }),
    ...(volcanoNumber !== undefined && { volcano_number: volcanoNumber }),
    identifiers: [...profile.identifiers],
  };
}

/** Variable groups in the order of the lines. The rest follow: ages, end members, modes, gases. */
const GROUP_ORDER: ReadonlyMap<string, number> = new Map([
  ['MAJ', 0],
  ['TE', 1],
  ['REE', 2],
  ['IR', 3],
  ['IS', 3],
  ['NGAS', 3],
  ['US', 3],
]);

function byVariable(analyses: readonly ReducedAnalysis[]): Map<string, Measurement[]> {
  const measurements = analyses.flatMap((analysis) => analysis.measurements);
  return Map.groupBy(measurements, ({ variable }) => variable);
}

/** Place of each variable's group. One filed under several groups goes by the one most values have. */
function placeVariables(analyses: readonly ReducedAnalysis[]): ReadonlyMap<string, number> {
  return new Map(
    [...byVariable(analyses)].map(([variable, values]) => {
      const byGroup = [...Map.groupBy(values, ({ group }) => group)];
      const [main] = rankByCount(byGroup.map(([group, own]) => [group, own.length] as const));
      return [variable, GROUP_ORDER.get(main?.[0] ?? '') ?? GROUP_ORDER.size];
    }),
  );
}

/** One line for each variable, substance, and unit, by the pipeline that the statistics use. */
async function toLines(
  { analyses }: ScanResult,
  labels: ReadonlyMap<string, string | undefined>,
  signal: AbortSignal,
): Promise<LineOutput[]> {
  const places = placeVariables(analyses);
  const placeOf = ({ variable }: LineOutput) => places.get(variable) ?? GROUP_ORDER.size;
  const variables = [...places.keys()];
  const values = attributeValues(analyses, variables);
  const rows = await summarize(values, { per: 'analysis', sampled: false, variables }, signal);
  return rows
    .map((row): LineOutput => {
      const label = labels.get(row.variable);
      return {
        variable: row.variable,
        ...(label !== undefined && { label }),
        substance: row.substance,
        unit: row.unit,
        n_values: row.n,
        n_publications: row.nPublications,
        n_analyses: row.nAnalyses,
        median: row.median,
        min: row.min,
        max: row.max,
        methods: row.methods.map(({ code }) => code),
      };
    })
    .sort(
      (a, b) =>
        placeOf(a) - placeOf(b) ||
        b.n_values - a.n_values ||
        compareText(a.variable, b.variable) ||
        compareText(a.substance, b.substance) ||
        compareText(a.unit, b.unit),
    );
}

function toMiss(input: string, miss: Miss, base: ResolvedQuery): ResultOutput {
  if (miss.outcome === 'invalid') return { input, found: false, guidance: sampleInputGuidance };
  const { database } = base;
  const elsewhere = [elsewhereHint(input, database)].filter((hint) => hint !== undefined);
  if (miss.outcome === 'none') {
    const guidance = [
      sampleGuidance.none({ database, input }),
      ...(miss.suggestions ? [`Similar names: ${miss.suggestions.join(', ')}.`] : []),
      ...(database === 'astromat' ? [otherNameHint(input)] : []),
      ...elsewhere,
    ].join(' ');
    return { input, found: false, guidance };
  }
  return {
    input,
    found: false,
    guidance: [sampleGuidance.several({ count: miss.total, input }), ...elsewhere].join(' '),
    candidates: miss.candidates.map(({ id, names, parent, valueCount }) => ({
      id,
      names: [...names],
      ...(parent !== undefined && { parent }),
      n_values: valueCount,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Notices                                                             */
/* ------------------------------------------------------------------ */

/** What to know about one sample's measurements. Each notice starts with the input it is about. */
async function sampleNotices(
  { input, profile, query, scan, unread }: FoundReading,
  lines: readonly LineOutput[],
  signal: AbortSignal,
): Promise<string[]> {
  const aboutPlace = coordinateNotices([{ latitude: profile.latitude, sampleKey: profile.id }]);
  if (!scan) {
    const why = unread === 'time' ? notices.noTimeToMeasure : notices.tooManyToMeasure;
    return [...aboutPlace, why].map((notice) => `${input}: ${notice}`);
  }
  const { analyses, status } = scan;
  const found = new Set(lines.map(({ variable }) => variable));
  const missing = query.variables.map(({ id }) => id).filter((id) => !found.has(id));
  const measured = [...byVariable(analyses).keys()];
  const facts = await describeAnalyses(attributeValues(analyses, measured), measured, signal);
  return [
    ...aboutPlace,
    ...(missing.length > 0 ? [notices.groupsWithoutValues(missing)] : []),
    // The lines show the rest of what there is to say about each variable.
    ...facts.variables.flatMap(unitNotices),
    ...valueNotices(status, { ...facts, variables: [] }),
  ].map((notice) => `${input}: ${notice}`);
}

/* ------------------------------------------------------------------ */
/* Markdown                                                            */
/* ------------------------------------------------------------------ */

const PROFILE_COLUMNS: readonly Column<ProfileOutput>[] = [
  { heading: 'id', read: ({ id }) => idSpan(id) },
  { heading: 'database', read: ({ database }) => cell(database) },
  { heading: 'parent', read: ({ parent }) => cell(parent) },
  { heading: 'latitude', read: ({ latitude }) => cell(latitude) },
  { heading: 'longitude', read: ({ longitude }) => cell(longitude) },
  { heading: 'elevation_m min', read: ({ elevation_m }) => cell(elevation_m?.min) },
  { heading: 'elevation_m max', read: ({ elevation_m }) => cell(elevation_m?.max) },
  { heading: 'expedition', read: ({ expedition }) => cell(expedition) },
  { heading: 'geologic_age', read: ({ geologic_age }) => cell(geologic_age) },
  { heading: 'texture', read: ({ texture }) => cell(texture) },
  { heading: 'comment', read: ({ comment }) => cell(comment) },
  { heading: 'tephra', read: ({ tephra }) => cell(tephra) },
  { heading: 'volcano', read: ({ volcano }) => cell(volcano) },
  { heading: 'volcano_number', read: ({ volcano_number }) => cell(volcano_number) },
];

const CANDIDATE_COLUMNS: readonly Column<CandidateOutput>[] = [
  { heading: 'id', read: ({ id }) => idSpan(id) },
  { heading: 'names', read: ({ names }) => names.map(cell).join('; ') },
  { heading: 'parent', read: ({ parent }) => cell(parent) },
  { heading: 'n_values', read: ({ n_values }) => cell(n_values) },
];

const LINE_COLUMNS: readonly Column<LineOutput>[] = [
  ...(
    [
      'variable',
      'label',
      'substance',
      'unit',
      'n_values',
      'n_publications',
      'n_analyses',
      'median',
      'min',
      'max',
    ] as const
  ).map((field) => ({ heading: field, read: (line: LineOutput) => cell(line[field]) })),
  { heading: 'methods', read: ({ methods }) => methods.map(cell).join(', ') },
];

/** A titled list, or an empty string when there is nothing to list. */
function list(title: string, items: readonly string[]): string {
  return items.length > 0 ? [title, ...items.map((item) => `- ${item}`)].join('\n') : '';
}

/** Each text once, followed by its sources in italics, which nothing in the text itself can be. */
function withSources(
  entries: readonly { readonly source?: string | undefined; readonly text: string }[],
): string[] {
  return [...Map.groupBy(entries, (entry) => entry.text)].map(([written, own]) => {
    const sources = own.flatMap(({ source }) => (source ? [text(source)] : []));
    return sources.length > 0 ? `${text(written)} (*${sources.join('; ')}*)` : text(written);
  });
}

function renderProfile(profile: ProfileOutput): string[] {
  const { classifications, features, identifiers, names, tectonic_settings } = profile;
  return [
    tableOf(PROFILE_COLUMNS, [profile]),
    list(
      '**Names**, with the papers that use them in italics:',
      withSources(names.map(({ name, source }) => ({ source, text: name }))),
    ),
    list(
      '**Classifications**, with the papers that give them in italics:',
      withSources(classifications.map(({ path, source }) => ({ source, text: path }))),
    ),
    list(
      '**Features:**',
      features.map(({ name, type }) =>
        text(type === undefined ? name : `${type}${PATH_SEPARATOR}${name}`),
      ),
    ),
    list('**Tectonic settings:**', tectonic_settings.map(text)),
    list(
      '**Identifiers:**',
      identifiers.map(
        ({ type, url, value }) =>
          `${text(type)}: ${text(value)}${url === undefined ? '' : `, ${addressLink(url)}`}`,
      ),
    ),
  ];
}

function renderResult(result: ResultOutput): string {
  const { candidates, found, guidance, measured, next_offset, sample, scan, total_variables } =
    result;
  const counts = [
    ...(total_variables === undefined
      ? []
      : [`**Measured:** ${measured?.length ?? 0} of ${total_variables} lines`]),
    ...(next_offset === undefined ? [] : [`**next_offset:** ${next_offset}`]),
  ];
  return joinSections([
    `## ${text(result.input)}`,
    `**found:** ${found}`,
    guidance === undefined ? '' : text(guidance),
    candidates ? tableOf(CANDIDATE_COLUMNS, candidates) : '',
    ...(sample ? renderProfile(sample) : []),
    counts.join(' | '),
    measured && measured.length > 0 ? tableOf(LINE_COLUMNS, measured) : '',
    scan ? renderScan([scan]) : '',
  ]);
}

/* ------------------------------------------------------------------ */
/* Tool                                                                */
/* ------------------------------------------------------------------ */

/** `rockchem_get_samples`. */
export const getSamples = tool('rockchem_get_samples', {
  description:
    'Get everything known about named samples: other names, classification with its source, coordinates, elevation, expedition, external identifiers, and one line per measured variable with its count, median, and range. To read the individual values, call rockchem_search_analyses with the sample in samples, the same database, and material any.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    samples: blankItemsAsUnset(
      z.array(nameInput.describe('A sample name or ID.')).min(1).max(MAX_SAMPLES),
    ).describe(
      `Sample names or IDs, 1 to ${MAX_SAMPLES}, each with a letter or number. PetDB tries spaces for hyphens and vice versa on a whole-name miss. On astromat try "Allende" or "15555". The first ${MAX_READ} are read and the rest come back in deferred.`,
    ),
    database: databaseInput,
    variables: optionalVariables('Only these in measured. Unset, everything measured.'),
    limit: lineLimit.schema,
    offset: offsetInput('Lines of measured, for each sample,'),
  }),

  output: z.object({
    results: z
      .array(resultSchema)
      .describe('One result for each input that was read, in the order given.'),
    deferred: z
      .array(z.string().describe('An input.'))
      .describe('Inputs not read in this call. Call again with them as samples.'),
    next_offset: z
      .number()
      .optional()
      .describe(
        'offset of the next lines of every sample at once, with the other inputs unchanged. Set while any sample has more.',
      ),
    resolved: resolvedSchema,
    similar_not_included: similarSchema,
    citation: z
      .array(citationSchema)
      .describe('What to cite, by database. Empty when no sample was found.'),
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
      reason: 'unknown_term',
      code: JsonRpcErrorCode.NotFound,
      when: 'A variable matches no name in this database',
      recovery:
        'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
      thrownBy: 'service',
    },
    {
      reason: 'ambiguous_term',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A variable matches several names',
      recovery:
        'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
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
    const { offset, variables } = input;
    const limit = lineLimit.apply(input.limit);
    const { filters } = readFilters(
      { variables },
      { defaultMaterial: 'any', requireNarrowing: false },
    );

    const source = getDatabaseSource(input.database);
    const base = await source.resolve(filters, call);
    const samples = [...new Set(input.samples)];
    const labels = new Map(
      base.variables.length > 0 || !samples.slice(0, MAX_READ).some(hasSearchWord)
        ? base.variables.map(({ id, label }) => [id, label])
        : (await source.terms('variables', undefined, call)).map(({ label, term }) => [
            term,
            label,
          ]),
    );
    const { deferred, readings } = await readSamples(source, base, samples, call);

    const nextOffset = offset + limit.value;
    const read: { result: ResultOutput; said: readonly string[]; total: number }[] = [];
    for (const reading of readings) {
      if (reading.miss) {
        read.push({ result: toMiss(reading.input, reading.miss, base), said: [], total: 0 });
        continue;
      }
      const { profile, scan } = reading;
      const lines = scan ? await toLines(scan, labels, ctx.signal) : [];
      const result: ResultOutput = {
        input: reading.input,
        found: true,
        sample: toProfile(profile),
        measured: lines.slice(offset, nextOffset),
        ...(scan && { total_variables: lines.length, scan: toScan(scan.status) }),
        ...(nextOffset < lines.length && { next_offset: nextOffset }),
      };
      const said = await sampleNotices(reading, lines, ctx.signal);
      read.push({ result, said, total: lines.length });
    }
    const total = Math.max(0, ...read.map((entry) => entry.total));

    const said = [
      ...(limit.notice === undefined ? [] : [limit.notice]),
      ...(deferred.length > 0 ? [notices.samplesDeferred(deferred)] : []),
      ...(total > 0 && offset >= total ? [notices.pastTheEnd({ offset, total })] : []),
      ...read.flatMap((entry) => entry.said),
    ];
    if (said.length > 0) ctx.enrich({ notices: said });

    const found = readings.filter((reading): reading is FoundReading => !reading.miss);
    const scans = found.flatMap(({ scan }) => (scan ? [scan] : []));
    const analyses = [...new Set(scans.flatMap((scan) => scan.analyses))];
    const { counted } = attributeValues(analyses, [...byVariable(analyses).keys()]);
    return {
      results: read.map(({ result }) => result),
      deferred: [...deferred],
      ...(nextOffset < total && { next_offset: nextOffset }),
      resolved: toResolved(base),
      similar_not_included: toSimilar(base.similar),
      citation:
        found.length === 0
          ? []
          : [
              buildCitation({
                database: base.database,
                publications: countSources(counted),
                query: describeQuery({
                  ...base,
                  samples: found.flatMap(({ query }) => query.samples),
                }),
                readAt: scans[0]?.readAt ?? new Date().toISOString(),
              }),
            ],
    };
  },

  format: ({ citation, deferred, next_offset, resolved, results, similar_not_included }) => {
    const sections = [
      renderResolved(resolved),
      ...results.map(renderResult),
      next_offset === undefined ? '' : `**More lines, for any sample:** next_offset ${next_offset}`,
      list('**Deferred**, not read in this call:', deferred.map(text)),
      renderSimilar(similar_not_included),
      renderCitations(citation),
    ];
    return [{ type: 'text', text: joinSections(sections) }];
  },
});
