/**
 * @fileoverview Schema pieces that several tools share, each defined once, and the functions that
 * fill them from service results.
 * @module mcp-server/tools/shared/schemas
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { materialFilter, nodePath } from '../../../services/resolved-query.js';
import {
  type Area,
  DATABASE_IDS,
  MATERIALS,
  type PublicationRef,
  type ResolvedPublication,
  type ResolvedQuery,
  type ResolvedTerm,
  type ScanStatus,
  type SimilarTerm,
  TERM_FILTERS,
} from '../../../services/types.js';

/* ------------------------------------------------------------------ */
/* Input pieces                                                        */
/* ------------------------------------------------------------------ */

function dropBlank(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() || undefined : value;
}

const SPELLED_OUT = /^(?:-?\d+(?:\.\d+)?|true|false)$/;

/** The number or boolean a text spells, `1990` or `true`, where the field takes no such text. */
function readSpelledOut(value: unknown, schema: z.ZodType): unknown {
  if (typeof value !== 'string' || !SPELLED_OUT.test(value)) return value;
  if (schema.safeParse(value).success) return value;
  return value === 'true' || value === 'false' ? value === 'true' : Number(value);
}

function toItems(value: unknown): unknown {
  const given = Array.isArray(value) ? value : dropBlank(value);
  // The framework reads a list sent as JSON text.
  if (typeof given === 'number' || (typeof given === 'string' && !given.startsWith('['))) {
    return [given];
  }
  if (!Array.isArray(given)) return given;
  const items = given.map(dropBlank).filter((item) => item !== undefined);
  return items.length > 0 ? items : undefined;
}

/**
 * Wraps every input that isn't a list. A blank string reads as unset, since clients that fill in every
 * field send `""` for the ones they leave out; other text is trimmed; and `"1990"` or `"true"` is read
 * as what it spells where the field wants a number or a boolean. The framework does the last for a
 * bare schema and not behind a preprocess.
 *
 * Put `.optional()` or `.default()` inside, and `.describe()` outside:
 * `blankAsUnset(z.string().optional()).describe('…')`.
 */
export function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => readSpelledOut(dropBlank(value), schema), schema);
}

/**
 * Wraps every list input. An empty array and an array of blanks read as unset, items are trimmed, and
 * one value without its brackets, `"Allende"`, reads as a list of one. Used like {@link blankAsUnset}.
 */
export function blankItemsAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess(toItems, schema);
}

/** The longest name on record has 92 characters, and the longest path 52. */
const MAX_NAME_LENGTH = 200;

/** The longest title on record has 262 characters. */
const MAX_TEXT_LENGTH = 500;

/** Whether every surrogate has its other half, without which a text can't be sent. */
const isWhole = (value: string) => value.isWellFormed();

const NOT_WHOLE =
  'This text holds half of a character, as when an emoji is cut in two. Send it without that character.';

/**
 * A name to look up. It is compared with thousands of others, character by character and without a
 * pause, so a text no name could match is refused before that.
 */
export const nameInput = z
  .string()
  .max(MAX_NAME_LENGTH, `A name has at most ${MAX_NAME_LENGTH} characters.`)
  .refine(isWhole, NOT_WHOLE);

/** Words of a title, or an address with a DOI in it. Limited for the same reason. */
export const textInput = z
  .string()
  .max(MAX_TEXT_LENGTH, `A text has at most ${MAX_TEXT_LENGTH} characters.`)
  .refine(isWhole, NOT_WHOLE);

/** Most variables a caller may list. Groups such as `REE` expand after this. */
const MAX_VARIABLE_INPUTS = 20;

/** No variable's code holds a comma, so `"MgO, TiO2"` is two of them. */
function splitAtCommas(value: unknown): unknown {
  const items = toItems(value);
  if (!Array.isArray(items)) return items;
  const split = items.flatMap((item) => (typeof item === 'string' ? item.split(',') : [item]));
  // Keep nonblank separators for unknown_term when they were the entire filter.
  return toItems(split) ?? items;
}

const variableList = z.array(nameInput.describe('A variable name.')).max(MAX_VARIABLE_INPUTS);

const VARIABLE_FORMS =
  'Codes or common names: "MgO", "La", "87Sr/86Sr", "eNd", "d18O", "REE" (La to Lu), "major oxides" (SiO2, TiO2, Al2O3, FeOT, MnO, MgO, CaO, Na2O, K2O, P2O5), or GROUP:CODE to pick one group. FeO and Fe2O3 are variables of their own.';

/** `variables` where a tool needs at least one. */
export const requiredVariables = z
  .preprocess(splitAtCommas, variableList.min(1))
  .describe(`Variables to read, 1 to ${MAX_VARIABLE_INPUTS}. ${VARIABLE_FORMS}`);

/**
 * `variables` where a tool can do without.
 *
 * @param purpose - What naming variables does in this tool, as a sentence.
 */
export function optionalVariables(purpose: string) {
  return z
    .preprocess(splitAtCommas, variableList.optional())
    .describe(`${purpose} Up to ${MAX_VARIABLE_INPUTS}. ${VARIABLE_FORMS}`);
}

/* ------------------------------------------------------------------ */
/* Output pieces                                                       */
/* ------------------------------------------------------------------ */

/** The `database` field of any output row. */
export const databaseField = z.enum(DATABASE_IDS).describe('Database the data comes from.');

/** The `substance` field of any output row. */
export const substanceField = z
  .string()
  .describe(
    'What was measured: rock, or the mineral, component, or inclusion, such as OLIVINE, CHONDRULE, or "GLASS inclusion in OLIVINE".',
  );

/** `resolved`: what the caller's names selected. */
export const resolvedSchema = z
  .object({
    database: databaseField,
    material: z.enum(MATERIALS).describe('Material the results cover.'),
    filters: z
      .array(
        z
          .object({
            filter: z.string().describe('Filter name.'),
            input: z.string().describe('Value as given.'),
            terms: z
              .array(z.string().describe('A name, path, or ID in the database.'))
              .describe(
                'What the value selected. Empty for areas, years, name fragments, free text and unmatched publication identifiers.',
              ),
          })
          .describe('One filter value.'),
      )
      .describe('Each filter value and what it selected.'),
    variables: z
      .array(
        z
          .object({
            input: z.string().describe('Variable as given.'),
            code: z.string().describe('Variable read, as named in the results.'),
            groups: z
              .array(z.string().describe('A variable group.'))
              .describe('Groups of the database that hold it.'),
            label: z.string().optional().describe('Plain meaning of the code.'),
          })
          .describe('One variable.'),
      )
      .describe('Variables read.'),
  })
  .describe('How the filters and variables were understood.');

/** `resolved`, filled. */
export type ResolvedOutput = z.output<typeof resolvedSchema>;

/** `similar_not_included`: near misses a caller may have meant as well. */
export const similarSchema = z
  .array(
    z
      .object({
        filter: z.string().describe('Filter the name belongs to.'),
        term: z.string().describe('Name that was not used.'),
        approx_values: z.number().describe('Approximate number of values under it.'),
      })
      .describe('One name.'),
  )
  .describe('Close names that were not included. Add one to its filter to include it.');

/** `similar_not_included`, filled. */
export type SimilarOutput = z.output<typeof similarSchema>;

/** `filtered_here`: filters this server applied after reading. */
export const filteredHereField = z
  .array(z.string().describe('Filter name.'))
  .describe('Filters applied after reading, so matching_approx does not reflect them.');

/** `matching_approx`: the database's own count. */
export const matchingApproxField = z
  .number()
  .describe("The database's own count of matching analyses, which is approximate.");

/** One entry of `scan`: what one database's scan read. */
export const scanSchema = z
  .object({
    database: databaseField,
    status: z
      .enum(['complete', 'sampled', 'empty'])
      .describe(
        'complete: every matching analysis was read. sampled: only part of them. empty: none was left to use.',
      ),
    analyses_read: z.number().describe('Analyses read.'),
    analyses_used: z.number().describe('Analyses left after the filters applied here.'),
    matching_approx: matchingApproxField,
    stopped_by: z.enum(['max_analyses', 'time']).optional().describe('What ended a sampled read.'),
    filtered_here: filteredHereField,
    set_aside: z
      .array(
        z
          .object({
            reason: z
              .enum(['unreadable_number', 'malformed_record'])
              .describe('unreadable_number counts values. malformed_record counts analyses.'),
            count: z.number().describe('How many.'),
          })
          .describe('One reason.'),
      )
      .describe('What could not be used, by reason.'),
  })
  .describe('What was read from one database.');

/** One entry of `scan`, filled. */
export type ScanOutput = z.output<typeof scanSchema>;

/** Fields that identify a paper in any output. Extend it where a tool also returns the title. */
export const publicationRefSchema = z.object({
  citation_number: z
    .number()
    .describe(
      "The database's number for the paper. The publication filter accepts it with the same database.",
    ),
  code: z.string().describe('Short citation, such as "GOSS, 2010".'),
  year: z.number().optional().describe('Publication year.'),
  doi: z.string().optional().describe('DOI, when the database has one.'),
  bibcode: z
    .string()
    .optional()
    .describe('ADS bibcode, when the paper has no DOI and the database records one.'),
});

/** One entry of `citation`: how to cite one database and the papers behind a result. */
export const citationSchema = z
  .object({
    database: databaseField,
    url: z.string().describe('Page to cite the database by.'),
    accessed: z.string().describe('Date the data was read, YYYY-MM-DD.'),
    query: z.string().describe('The query, for the citation.'),
    publications: z
      .array(
        publicationRefSchema
          .extend({
            n_analyses: z.number().optional().describe('Analyses used from the paper.'),
          })
          .describe('One paper.'),
      )
      .describe('Source papers, those with most analyses first, up to 25.'),
    publication_count: z
      .number()
      .optional()
      .describe(
        'Number of contributing papers. Absent for samples listed without analyses. Publication search finds candidates under supported filters. Page through analyses for their papers, or group counted values by publication for the variables and scan covered.',
      ),
  })
  .describe('What to cite for one database.');

/** One entry of `citation`, filled. */
export type CitationOutput = z.output<typeof citationSchema>;

/** Where a staged table's rows came from. Stored with the table and read back through this schema. */
export const provenanceSchema = z.object({
  filters: resolvedSchema,
  scan: z.array(scanSchema).describe('What was read, by database.'),
  citation: z.array(citationSchema).describe('What to cite, by database.'),
});

/** Provenance of one staged table. */
export type Provenance = z.output<typeof provenanceSchema>;

/**
 * The enrichment block of every tool. Write it once per call, and only when there is something to
 * say: `if (notices.length > 0) ctx.enrich({ notices })`.
 */
export const noticesEnrichment = {
  notices: z
    .array(z.string().describe('One notice.'))
    .optional()
    .describe('What to know before using the result: defaults applied, partial reads, and gaps.'),
};

/** `enrichmentTrailer` of every tool: one line per notice, since an array renders as JSON otherwise. */
export const noticesTrailer = {
  notices: {
    render: (notices: string[] | undefined): string =>
      (notices ?? []).map((notice) => `- ${escapeMarkdownInline(notice)}`).join('\n'),
  },
};

/* ------------------------------------------------------------------ */
/* Filling them                                                        */
/* ------------------------------------------------------------------ */

type FilterEcho = ResolvedOutput['filters'][number];

function echoTerms(filter: string, terms: readonly ResolvedTerm[] = []): FilterEcho[] {
  return terms.map(({ input, nodes }) => ({ filter, input, terms: nodes.map(nodePath) }));
}

function echoPublications(publications: readonly ResolvedPublication[]): FilterEcho[] {
  const byInput = Map.groupBy(publications, ({ input }) => input);
  return [...byInput].map(([input, papers]) => ({
    filter: 'publication',
    input,
    terms: papers.map(({ citationNumber }) => String(citationNumber)),
  }));
}

function describeArea(area: Area): string {
  switch (area.kind) {
    case 'bbox':
      return `west ${area.west}, south ${area.south}, east ${area.east}, north ${area.north}`;
    case 'near':
      return `within ${area.radiusKm} km of latitude ${area.latitude}, longitude ${area.longitude}`;
    case 'polygon':
      return area.points.map(([longitude, latitude]) => `[${longitude}, ${latitude}]`).join(', ');
  }
}

/** Fills `resolved`. */
export function toResolved(query: ResolvedQuery): ResolvedOutput {
  const { area, material, sampleName, years } = query;
  return {
    database: query.database,
    material: material.kind,
    filters: [
      ...TERM_FILTERS.flatMap((filter) => echoTerms(filter, query.terms[filter])),
      ...echoTerms(materialFilter(material.kind), material.given),
      ...query.samples.map(({ id, input, names: [name] }) => ({
        filter: 'samples',
        input,
        terms: [name === undefined ? id : `${name} (${id})`],
      })),
      ...(area ? [{ filter: area.kind, input: describeArea(area), terms: [] }] : []),
      ...echoPublications(query.publications),
      ...(years?.from === undefined
        ? []
        : [{ filter: 'year_from', input: String(years.from), terms: [] }]),
      ...(years?.to === undefined
        ? []
        : [{ filter: 'year_to', input: String(years.to), terms: [] }]),
      ...(sampleName === undefined ? [] : [{ filter: 'name', input: sampleName, terms: [] }]),
    ],
    variables: query.variables.map(({ groups, id, input, label }) => ({
      input,
      code: id,
      groups: [...groups],
      label,
    })),
  };
}

/** Fills `similar_not_included`. */
export function toSimilar(similar: readonly SimilarTerm[]): SimilarOutput {
  return similar.map(({ approxValues, filter, term }) => ({
    filter,
    term,
    approx_values: approxValues,
  }));
}

/** Fills one entry of `scan`. */
export function toScan(status: ScanStatus): ScanOutput {
  return {
    database: status.database,
    status: status.status,
    analyses_read: status.analysesRead,
    analyses_used: status.analysesUsed,
    matching_approx: status.matchingApprox,
    ...(status.status === 'sampled' && { stopped_by: status.stoppedBy }),
    filtered_here: [...status.filteredHere],
    set_aside: status.setAside.map(({ count, reason }) => ({ reason, count })),
  };
}

/** Fills the fields of {@link publicationRefSchema}. */
export function toPublication(ref: PublicationRef): z.output<typeof publicationRefSchema> {
  const { bibcode, citationNumber, code, doi, year } = ref;
  return {
    citation_number: citationNumber,
    code,
    ...(year !== undefined && { year }),
    ...(doi !== undefined && { doi }),
    ...(doi === undefined && bibcode !== undefined && { bibcode }),
  };
}
