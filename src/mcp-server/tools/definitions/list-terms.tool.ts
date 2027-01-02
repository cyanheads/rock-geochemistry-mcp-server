/**
 * @fileoverview Lists the names the filters accept with how many values each has, which under filters
 * shows what has been measured there, and describes each database.
 * @module mcp-server/tools/definitions/list-terms
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { startCall } from '../../../services/call.js';
import { DATABASE_INFO } from '../../../services/database-info.js';
import { getDatabaseSource, listDatabaseSources } from '../../../services/database-sources.js';
import { ifAvailable, isUnavailable } from '../../../services/errors.js';
import { compareText } from '../../../services/measurements/order.js';
import { withoutPlaceholder } from '../../../services/measurements/values.js';
import { activeFilters, omitFilters } from '../../../services/resolved-query.js';
import {
  type Call,
  type DatabaseSource,
  type FilterName,
  LISTED_TERM_FIELDS,
  type Term,
} from '../../../services/types.js';
import { authorsNamed } from '../../../services/vocabulary/author-matching.js';
import { bareForm, exactForm } from '../../../services/vocabulary/name-folding.js';
import { namesMeant, otherSettings } from '../../../services/vocabulary/term-aliases.js';
import { expandVariableAlias } from '../../../services/vocabulary/variable-aliases.js';
import { wordTest } from '../../../services/vocabulary/word-test.js';
import { countLimit, offsetInput } from '../shared/count-limit.js';
import { verifyCitation } from '../shared/empty-result.js';
import {
  areaCountNotices,
  filterAliases,
  filterNotices,
  hasFilters,
  readFilters,
  scopeFilterFields,
} from '../shared/filters.js';
import { emptyTexts, notices } from '../shared/notices.js';
import {
  type Column,
  cell,
  joinSections,
  renderResolved,
  renderSimilar,
  tableOf,
  text,
} from '../shared/render.js';
import {
  blankAsUnset,
  databaseField,
  nameInput,
  noticesEnrichment,
  noticesTrailer,
  optionalVariables,
  resolvedSchema,
  similarSchema,
  toResolved,
  toSimilar,
} from '../shared/schemas.js';
import { checkSearchInput, unsearchableInput } from '../shared/searchable-input.js';

const termLimit = countLimit({ name: 'limit', counts: 'Names to return', default: 25, cap: 9_999 });

/**
 * Picks the listed names that answer a query: by its words, or because the filter reads the query as
 * that name, as it does "87Sr/86Sr", "cpx", "TIMS", and "Jane Doe" for `Doe, J.`.
 */
function answering(
  field: string,
  query: string,
  terms: readonly Term[],
  codesByMethod?: ReadonlyMap<string, readonly string[]>,
): Term[] {
  const hasWords = wordTest(query, { foldUmlauts: field === 'laboratories' });
  const codes = new Set(field === 'variables' ? expandVariableAlias(query) : []);
  const names = new Set(namesMeant(field, query).map(exactForm));
  const queryExact = exactForm(query);
  const queryBare = bareForm(query);
  const authors =
    field === 'authors'
      ? authorsNamed(
          query,
          terms.map(({ term }) => term),
        )
      : new Set<string>();
  return terms.filter(({ groups = [], label = '', path, term }) => {
    const methodCodes = codesByMethod?.get(exactForm(term)) ?? [];
    const matchesMethodCode =
      methodCodes.length > 0 &&
      methodCodes.some(
        (code) =>
          exactForm(code) === queryExact || (queryBare !== '' && bareForm(code) === queryBare),
      );
    return (
      codes.has(term) ||
      authors.has(term) ||
      matchesMethodCode ||
      [term, path ?? term].some((name) => names.has(exactForm(name))) ||
      hasWords([path ?? term, label, ...groups, ...methodCodes].join(' | '))
    );
  });
}

/* ------------------------------------------------------------------ */
/* Databases                                                           */
/* ------------------------------------------------------------------ */

const databaseSchema = z
  .object({
    name: databaseField.describe('Value of the database input.'),
    status: z
      .enum(['ready', 'unavailable'])
      .describe('unavailable when the database gave no answer in this call.'),
    title: z.string().describe('Name of the database.'),
    coverage: z.string().describe('What it holds.'),
    strengths: z.string().describe('What it covers best.'),
    gaps: z.string().describe('What it lacks or holds little of.'),
    analyses: z.number().optional().describe('Analyses in all. Only petdb gives this total.'),
    samples: z.number().optional().describe('Samples in all. Only astromat gives this total.'),
    publications: z.number().optional().describe('Source papers in all.'),
    values: z.number().optional().describe('Measured values in all. Approximate.'),
    url: z.string().describe('Page to cite the database by.'),
    citation: z.string().describe('How to cite it.'),
    unsupported_filters: z
      .array(z.string().describe('Filter name.'))
      .describe('Filters it has no data for. A call that sets one fails.'),
  })
  .describe('One database.');

type DatabaseOutput = z.output<typeof databaseSchema>;

async function describeDatabase(source: DatabaseSource, call: Call): Promise<DatabaseOutput> {
  const status = await ifAvailable(source.status(call), call);
  const { citation, coverage, gaps, strengths, title, url } = DATABASE_INFO[source.id];
  return {
    name: source.id,
    status: status?.state ?? 'unavailable',
    title,
    coverage,
    strengths,
    gaps,
    ...(status && {
      ...(status.analyses !== undefined && { analyses: status.analyses }),
      ...(status.samples !== undefined && { samples: status.samples }),
      publications: status.publications,
      values: status.values,
    }),
    url,
    citation,
    unsupported_filters: [...source.unsupportedFilters],
  };
}

function renderDatabase(database: DatabaseOutput): string {
  const { analyses, publications, samples, unsupported_filters, values } = database;
  const totals = [
    analyses !== undefined && `${analyses} analyses`,
    samples !== undefined && `${samples} samples`,
    publications !== undefined && `${publications} publications`,
    values !== undefined && `about ${values} values`,
  ].filter(Boolean);
  return [
    `## ${text(database.title)} (database ${database.name})`,
    '',
    `- **Status:** ${database.status}`,
    `- **Coverage:** ${text(database.coverage)}`,
    `- **Strengths:** ${text(database.strengths)}`,
    `- **Gaps:** ${text(database.gaps)}`,
    ...(totals.length > 0 ? [`- **Totals:** ${totals.join(', ')}`] : []),
    `- **Unsupported filters:** ${unsupported_filters.map(text).join(', ') || 'none'}`,
    `- **URL:** <${database.url}>`,
    `- **Citation:** ${text(database.citation)}`,
  ].join('\n');
}

/* ------------------------------------------------------------------ */
/* Terms                                                               */
/* ------------------------------------------------------------------ */

const termSchema = z
  .object({
    term: z.string().describe('The name, as its filter accepts it.'),
    path: z
      .string()
      .optional()
      .describe(
        'Names from the root down to this one, where names are nested. The filter accepts it too, and it picks one of several terms with the same name.',
      ),
    label: z.string().optional().describe('Plain meaning of a variable code.'),
    approx_values: z
      .number()
      .describe(
        'Approximate number of values under the name, within the filters. A name with others under it has its own total, which can be more than theirs add up to.',
      ),
    groups: z
      .array(z.string().describe('A variable group.'))
      .optional()
      .describe(
        'Groups that hold a variable, such as MAJ for major elements, TE for trace elements, and IR for isotope ratios.',
      ),
  })
  .describe('One name.');

const COLUMNS: readonly Column<z.output<typeof termSchema>>[] = [
  { heading: 'term', read: ({ term }) => cell(term) },
  { heading: 'path', read: ({ path }) => cell(path) },
  { heading: 'label', read: ({ label }) => cell(label) },
  { heading: 'approx_values', read: ({ approx_values }) => cell(approx_values) },
  { heading: 'groups', read: ({ groups = [] }) => groups.map(cell).join(', ') },
];

/** Most values first, or newest first for years, and by name where those are equal. */
function rankTerms(field: string, terms: readonly Term[]): Term[] {
  const isYear = field === 'publication_years';
  return terms.toSorted(
    (a, b) =>
      (isYear ? Number(b.term) - Number(a.term) : b.approxValues - a.approxValues) ||
      compareText(a.path ?? a.term, b.path ?? b.term),
  );
}

/** Fields in which the databases write "UNKNOWN" or "nr" where no name is on record. */
const UNNAMED: ReadonlyMap<string, string> = new Map([
  ['expeditions', 'expedition'],
  ['laboratories', 'laboratory'],
  ['methods', 'method'],
]);

const MATERIAL_FILTERS = ['material', 'minerals', 'components'] as const;

/** The filters that select from a listed field. The databases count a field without them. */
function ownFilters(field: (typeof LISTED_TERM_FIELDS)[number]): readonly FilterName[] {
  switch (field) {
    case 'components':
    case 'materials':
    case 'minerals':
      return MATERIAL_FILTERS;
    case 'publication_years':
      return ['year_from', 'year_to'];
    default:
      return [field];
  }
}

/* ------------------------------------------------------------------ */
/* Tool                                                                */
/* ------------------------------------------------------------------ */

/** `rockchem_list_terms`. */
export const listTerms = tool('rockchem_list_terms', {
  description:
    "List the names the filters accept, with approximate value counts, or see what has been measured for a place, rock type, sample, or paper by setting field to variables and adding filters. field databases describes each database's coverage, totals, and citation.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    field: blankAsUnset(z.enum([...LISTED_TERM_FIELDS, 'databases'])).describe(
      'What to list. Most are the names a filter of the same name accepts, and that filter does not limit its own list. materials lists the values of material, and publication_years the years for year_from and year_to. databases describes every database, whatever database says, and uses no other input.',
    ),
    query: blankAsUnset(nameInput.optional()).describe(
      'Words that must all appear in the name, path, label, or variable group, in any order. Include a letter or number. A word of four letters or more also matches inside a longer word. Other ways to write a name that its filter accepts work too: "87Sr/86Sr", "cpx", "TIMS", "Jane Doe". If the method code index is unavailable, matching names come with a notice. A query with no matching name then returns the lookup error.',
    ),
    ...scopeFilterFields,
    variables: optionalVariables(
      'Counts only values of these, to see where or on what they were measured.',
    ),
    limit: termLimit.schema,
    offset: offsetInput('Names'),
  }),
  inputAliases: filterAliases,

  output: z.object({
    field: z
      .enum([...LISTED_TERM_FIELDS, 'databases'])
      .describe('The vocabulary or database list returned.'),
    terms: z
      .array(termSchema)
      .describe(
        'Names by approx_values, largest first, or by year, newest first. Empty for field databases.',
      ),
    databases: z.array(databaseSchema).optional().describe('Only for field databases.'),
    total: z
      .number()
      .describe('Names found, or databases for field databases. Notices flag incomplete lists.'),
    resolved: resolvedSchema.optional().describe('What was listed: the database and the filters.'),
    similar_not_included: similarSchema.optional(),
    next_offset: z
      .number()
      .optional()
      .describe(
        'offset of the next names, with every other input unchanged. Absent on the last page.',
      ),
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
      when: 'The database has no data for a filter: areas and tectonic settings on Astromat, components on PetDB. Or variables holds a code with square brackets, which counts cannot be limited to',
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
    const { field, offset, query: words } = input;
    const { filters } = readFilters(
      field === 'databases' ? { ...input, samples: undefined } : input,
      { defaultMaterial: 'any', requireNarrowing: false },
    );

    if (field === 'databases') {
      if (hasFilters(filters) || words !== undefined || input.samples !== undefined)
        ctx.enrich({ notices: [notices.databasesOnly] });
      const databases = await Promise.all(
        listDatabaseSources().map((source) => describeDatabase(source, call)),
      );
      return { field, terms: [], databases, total: databases.length };
    }

    checkSearchInput('query', words);
    const { notice, value: limit } = termLimit.apply(input.limit);
    const source = getDatabaseSource(input.database);
    source.requireTermField(field);
    const given = await source.resolve(filters, call);
    const own = ownFilters(field);
    const query = omitFilters(given, own);
    const unused = activeFilters(given).filter((filter) => own.includes(filter));
    const isScoped = activeFilters(query).length > 0;
    const listed = await source.terms(field, isScoped ? query : undefined, call);
    const citationNotice =
      listed.length === 0 && call.discarded.size === 0
        ? await verifyCitation(source, query, call)
        : undefined;
    const unnamed = UNNAMED.get(field);
    const isNamed = ({ term }: Term) =>
      unnamed === undefined || withoutPlaceholder(term) !== undefined;
    const named = listed.filter(isNamed);
    const withoutName = listed
      .filter((term) => !isNamed(term))
      .reduce((sum, { approxValues }) => sum + approxValues, 0);
    let codesByMethod: ReadonlyMap<string, readonly string[]> | undefined;
    if (field === 'methods' && words !== undefined) {
      try {
        const pubIndex = await source.publications(call);
        codesByMethod = new Map(
          pubIndex.methods.map(({ codes, name }) => [exactForm(name), codes] as const),
        );
      } catch (error) {
        if (
          call.ctx.signal.aborted ||
          !isUnavailable(error) ||
          answering(field, words, named).length === 0
        )
          throw error;
      }
    }
    const found = words === undefined ? named : answering(field, words, named, codesByMethod);
    const other = words === undefined ? undefined : otherSettings(query.database, field, words);
    const page = rankTerms(field, found).slice(offset, offset + limit);
    const nextOffset = offset + limit;

    const said = [
      ...(notice === undefined ? [] : [notice]),
      ...filterNotices(query, { materialDefaulted: false }),
      ...(unused.length > 0 ? [notices.ownFilterUnused({ field, filters: unused })] : []),
      ...notices.discardedEntries(call.discarded),
      ...(field === 'methods' && words !== undefined && !codesByMethod
        ? [notices.methodCodesUnavailable]
        : []),
      ...(call.discarded.size === 0 && listed.length === 0 ? [emptyTexts.noTermsForFilters] : []),
      ...(citationNotice === undefined ? [] : [citationNotice]),
      ...(call.discarded.size === 0 &&
      listed.length > 0 &&
      found.length === 0 &&
      words !== undefined
        ? [
            emptyTexts.noTermsForQuery({ field, query: words }),
            ...(other === undefined ? [] : [emptyTexts.otherFilters({ query: words, ...other })]),
            ...(field === 'features' && !source.unsupportedFilters.includes('near')
              ? [emptyTexts.placeByArea]
              : []),
            ...(isScoped ? [emptyTexts.searchedUnderFilters] : []),
          ]
        : []),
      ...(found.length > 0 && page.length === 0
        ? [notices.pastTheEnd({ offset, total: found.length })]
        : []),
      ...(page.length > 0 ? [notices.approximateCounts] : []),
      ...(page.length > 0 ? areaCountNotices(query) : []),
      ...(unnamed !== undefined && withoutName > 0 && (found.length > 0 || words === undefined)
        ? [notices.unnamedValues({ values: withoutName, what: unnamed })]
        : []),
    ];
    if (said.length > 0) ctx.enrich({ notices: said });

    const resolved = toResolved(query);
    if (words !== undefined) resolved.filters.push({ filter: 'query', input: words, terms: [] });
    return {
      field,
      terms: page.map(({ approxValues, groups, label, path, term }) => ({
        term,
        ...(path !== undefined && { path }),
        ...(label !== undefined && { label }),
        approx_values: approxValues,
        ...(groups && { groups: [...groups] }),
      })),
      total: found.length,
      resolved,
      similar_not_included: toSimilar(query.similar.filter(({ filter }) => !own.includes(filter))),
      ...(nextOffset < found.length && { next_offset: nextOffset }),
    };
  },

  format: (result) => {
    const { databases, next_offset, resolved, similar_not_included, terms, total } = result;
    const counts = [
      databases ? `**Databases:** ${total}` : `**Names:** ${terms.length} of ${total}`,
      ...(next_offset === undefined ? [] : [`**next_offset:** ${next_offset}`]),
    ];
    const sections = [
      `**Field:** ${result.field}`,
      resolved ? renderResolved(resolved) : '',
      counts.join(' | '),
      ...(databases ?? []).map(renderDatabase),
      terms.length > 0 ? tableOf(COLUMNS, terms) : '',
      similar_not_included ? renderSimilar(similar_not_included) : '',
    ];
    return [{ type: 'text', text: joinSections(sections) }];
  },
});
