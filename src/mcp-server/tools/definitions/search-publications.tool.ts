/**
 * @fileoverview Finds source papers by their reference or by what they measured, with notes on how
 * they measured it.
 * @module mcp-server/tools/definitions/search-publications
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { startCall } from '../../../services/call.js';
import { getDatabaseSource } from '../../../services/database-sources.js';
import { ifAvailable } from '../../../services/errors.js';
import {
  authorIndexKey,
  decodeRecordText,
  findByDoi,
  readCitationNumber,
} from '../../../services/publications/publication-index.js';
import { activeFilters, omitFilters } from '../../../services/resolved-query.js';
import type {
  Call,
  MethodNote,
  Publication,
  PublicationIndex,
  ResolvedQuery,
  Term,
} from '../../../services/types.js';
import {
  exactForm,
  letterRuns,
  plainWords,
  umlautBareForm,
} from '../../../services/vocabulary/name-folding.js';
import { wordTest } from '../../../services/vocabulary/word-test.js';
import { countLimit, offsetInput } from '../shared/count-limit.js';
import {
  areaCountNotices,
  filterAliases,
  filterNotices,
  hasFilters,
  publicationInput,
  publicationSearchFilterFields,
  readFilters,
} from '../shared/filters.js';
import { emptyTexts, notices } from '../shared/notices.js';
import {
  addressLink,
  joinSections,
  renderResolved,
  renderSimilar,
  text,
} from '../shared/render.js';
import {
  blankAsUnset,
  databaseField,
  nameInput,
  noticesEnrichment,
  noticesTrailer,
  optionalVariables,
  publicationRefSchema,
  resolvedSchema,
  similarSchema,
  textInput,
  toPublication,
  toResolved,
  toSimilar,
} from '../shared/schemas.js';
import { checkSearchInput, unsearchableInput } from '../shared/searchable-input.js';

const paperLimit = countLimit({
  name: 'limit',
  counts: 'Papers to return',
  default: 10,
  cap: 1_000,
});

/** Papers of a page whose method notes are read. Each is a request to the database. */
const MAX_PAPERS_WITH_NOTES = 5;

/* ------------------------------------------------------------------ */
/* Matching                                                            */
/* ------------------------------------------------------------------ */

type PaperTest = (paper: Publication) => boolean;

/** Words that an abbreviated journal name leaves out. */
const LINKING_WORDS = new Set(['and', 'der', 'et', 'for', 'fur', 'in', 'of', 'on', 'the', 'to']);

/** First letters of the words, `gca` for `GEOCHIMICA ET COSMOCHIMICA ACTA` without its linking word. */
function initialsOf(words: readonly string[]): string {
  return words.map((word) => word.charAt(0)).join('');
}

/** The initials a recorded journal can go by. MAPS counts the "and" that EPSL leaves out. */
function journalInitials(journal: string): string[] {
  const words = plainWords(journal.replaceAll('&', ' and '));
  return [initialsOf(words), initialsOf(words.filter((word) => !LINKING_WORDS.has(word)))];
}

/**
 * Makes the test for journal names. One journal is on record in full and abbreviated,
 * `JOURNAL OF PETROLOGY` and `J PETROL`, so two words agree when one starts with the other. Where no
 * paper's journal has every word, words of three letters or more can also be the initials that a name
 * begins with: EPSL, or JGR in "JGR Planets".
 */
function journalTest(
  asked: string,
  papers: readonly Publication[],
): { readonly isInitials: boolean; readonly test: PaperTest } {
  const words = letterRuns(asked)
    .filter((letters) => !LINKING_WORDS.has(letters))
    // AJS is no plural.
    .map((letters) => ({ letters, word: plainWords(letters).join('') }));
  const agree = (word: string, recorded: string) =>
    recorded.startsWith(word) ||
    // `N` in "N Z J GEOL" isn't Nature, and `J` stands for one word only.
    (recorded === 'j' ? word.startsWith('jo') : recorded.length > 1 && word.startsWith(recorded));
  const testFor =
    (readsInitials: boolean): PaperTest =>
    ({ journal }) => {
      if (journal === undefined || words.length === 0) return false;
      const recorded = plainWords(journal);
      const initials = readsInitials ? journalInitials(journal) : [];
      return words.every(
        ({ letters, word }) =>
          recorded.some((name) => agree(word, name)) ||
          (letters.length > 2 && initials.some((start) => start.startsWith(letters))),
      );
    };
  const byWords = testFor(false);
  return papers.some(byWords)
    ? { isInitials: false, test: byWords }
    : { isInitials: true, test: testFor(true) };
}

function wordsTest(asked: string): PaperTest {
  const hasWords = wordTest(asked);
  return ({ code, datasets, title }) =>
    hasWords([title, ...datasets.map((dataset) => dataset.title ?? ''), code].join(' | '));
}

/** Makes the test for any of the resolved authors, whose names the vocabulary punctuates its own way. */
function authorsTest(authors: NonNullable<ResolvedQuery['terms']['authors']>): PaperTest {
  const names = new Set(
    authors.flatMap(({ nodes }) =>
      nodes.flatMap(({ spellings }) => spellings.map(([name = '']) => authorIndexKey(name))),
    ),
  );
  names.delete('');
  return (paper) => paper.authors.some((author) => names.has(umlautBareForm(author)));
}

function yearsTest({
  from = 0,
  to = Number.POSITIVE_INFINITY,
}: NonNullable<ResolvedQuery['years']>): PaperTest {
  return ({ year }) => year !== undefined && year >= from && year <= to;
}

/** The filters about what was measured. The index has the authors and the year of every paper. */
function contentFilters(query: ResolvedQuery): ResolvedQuery | undefined {
  const content = omitFilters(query, ['authors', 'year_from', 'year_to']);
  return activeFilters(content).length > 0 ? content : undefined;
}

/** Values by citation number. The title is all that leads from a count to its paper. */
function countByPaper(
  titles: readonly Term[],
  { byTitle }: PublicationIndex,
): ReadonlyMap<number, number> {
  return new Map(
    titles.flatMap(({ approxValues, term }) =>
      (byTitle.get(term) ?? []).map((citationNumber) => [citationNumber, approxValues] as const),
    ),
  );
}

/** Citation numbers of the papers whose title another one has too. Counts are the same for both. */
function sharedTitles(index: PublicationIndex): ReadonlySet<number> {
  const byTitle = Map.groupBy(index.byCitationNumber.values(), ({ title }) => exactForm(title));
  const shared = [...byTitle.values()].filter((papers) => papers.length > 1);
  return new Set(shared.flat().map(({ citationNumber }) => citationNumber));
}

/* ------------------------------------------------------------------ */
/* Output                                                              */
/* ------------------------------------------------------------------ */

const publicationSchema = publicationRefSchema
  .extend({
    database: databaseField,
    title: z.string().describe('Title, as recorded.'),
    authors: z
      .array(z.string().describe('An author: "Doe, J. R.".'))
      .describe("Authors, in the paper's order."),
    journal: z.string().optional().describe('Journal, report, or book, in full or abbreviated.'),
    volume: z.string().optional().describe('Volume.'),
    pages: z.string().optional().describe('Pages.'),
    bibcode: z.string().optional().describe('ADS bibcode, when the database has one.'),
    url: z.string().optional().describe('Link to the paper by its DOI, else by its bibcode.'),
    datasets: z
      .array(
        z
          .object({
            title: z.string().optional().describe('Title of the table or data file.'),
            material: z.string().describe('What was analyzed, such as "Rock Analysis".'),
            methods: z
              .array(z.string().describe('A method code, such as EMP or XRF.'))
              .describe('Methods on record.'),
          })
          .describe('One dataset.'),
      )
      .describe('Datasets the paper contributed.'),
    matching_values: z
      .number()
      .optional()
      .describe(
        'Approximate number of values from the paper that match the filters. Only when a filter is about what was measured.',
      ),
    title_shared: z
      .boolean()
      .optional()
      .describe(
        "True when another paper has the same title, so matching_values can include that paper's values.",
      ),
    method_notes: z
      .array(
        z
          .object({
            dataset: z.string().optional().describe('Title of the dataset.'),
            method: z.string().describe('Method and its code.'),
            laboratory: z.string().optional().describe('Laboratory.'),
            description: z.string().optional().describe('Instrument, conditions, and standards.'),
          })
          .describe('One note.'),
      )
      .optional()
      .describe('How it was measured, with include_methods. Empty when the database has no notes.'),
  })
  .describe('One paper.');

type PublicationOutput = z.output<typeof publicationSchema>;

function toNote({ dataset, description, laboratory, method }: MethodNote) {
  return {
    ...(dataset !== undefined && { dataset }),
    method,
    ...(laboratory !== undefined && { laboratory }),
    ...(description !== '' && { description }),
  };
}

function toOutput(
  paper: Publication,
  found: {
    readonly isShared: boolean;
    readonly matchingValues: number | undefined;
    readonly notes: readonly MethodNote[] | undefined;
  },
): PublicationOutput {
  const { authors, bibcode, database, datasets, journal, pages, title, url, volume } = paper;
  const { isShared, matchingValues, notes } = found;
  return {
    ...toPublication(paper),
    database,
    title,
    authors: [...authors],
    ...(journal !== undefined && { journal }),
    ...(volume !== undefined && { volume }),
    ...(pages !== undefined && { pages }),
    ...(bibcode !== undefined && { bibcode }),
    ...(url !== undefined && { url }),
    datasets: datasets.map(({ material, methods, title: name }) => ({
      ...(name !== undefined && { title: name }),
      material,
      methods: [...methods],
    })),
    ...(matchingValues !== undefined && { matching_values: matchingValues }),
    ...(isShared && { title_shared: true }),
    ...(notes && { method_notes: notes.map(toNote) }),
  };
}

function renderPublication(paper: PublicationOutput): string {
  const { authors, bibcode, datasets, doi, journal, matching_values, method_notes } = paper;
  const { pages, title_shared, url, volume, year } = paper;
  const identity = [
    `**${text(paper.code)}**`,
    `citation_number ${paper.citation_number}`,
    `database ${paper.database}`,
    year !== undefined && `year ${year}`,
  ];
  const place = [
    journal !== undefined && text(journal),
    volume !== undefined && `volume ${text(volume)}`,
    pages !== undefined && `pages ${text(pages)}`,
  ].filter(Boolean);
  const identifiers = [
    doi !== undefined && `DOI ${text(doi)}`,
    bibcode !== undefined && `bibcode ${text(bibcode)}`,
    url !== undefined && addressLink(url),
  ].filter(Boolean);
  return [
    `## ${text(paper.title)}`,
    '',
    `- ${identity.filter(Boolean).join(' | ')}`,
    ...(place.length > 0 ? [`- **Published in:** ${place.join(', ')}`] : []),
    ...(identifiers.length > 0 ? [`- **Identifiers:** ${identifiers.join(' | ')}`] : []),
    `- **Authors (${authors.length}):** ${authors.map(text).join('; ') || 'none on record'}`,
    ...(matching_values === undefined ? [] : [`- **Matching values:** about ${matching_values}`]),
    ...(title_shared ? ['- **title_shared:** another paper has the same title'] : []),
    `- **Datasets (${datasets.length}):**`,
    ...datasets.map(({ material, methods, title }) => {
      const how = methods.length > 0 ? `: ${methods.map(text).join(', ')}` : '';
      return `  - ${text(title ?? 'no title')} (${text(material)}${how})`;
    }),
    ...(method_notes === undefined
      ? []
      : [
          `- **Method notes (${method_notes.length}):**`,
          ...method_notes.map(({ dataset, description, laboratory, method }) => {
            const where = laboratory === undefined ? '' : `, ${text(laboratory)}`;
            const how = description === undefined ? '' : `. ${text(description)}`;
            const of = dataset === undefined ? '' : `${text(dataset)}: `;
            return `  - ${of}${text(method)}${where}${how}`;
          }),
        ]),
  ].join('\n');
}

/* ------------------------------------------------------------------ */
/* Tool                                                                */
/* ------------------------------------------------------------------ */

/** `rockchem_search_publications`. */
export const searchPublications = tool('rockchem_search_publications', {
  description:
    "Find source papers by words in the title, author, journal, year, or DOI, or by what they measured. Set include_methods for laboratory, instrument, and standards notes. To read a paper's values, call rockchem_search_analyses with its DOI or citation number as publication, the same database, and material any.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    query: blankAsUnset(textInput.optional()).describe(
      'Words that must all appear in the title, a dataset title, or the short citation "GOSS, 2010", in any order. Include a letter or number. A word of four letters or more also matches inside a longer word.',
    ),
    publication: publicationInput,
    journal: blankAsUnset(nameInput.optional()).describe(
      'Words that must all appear in the journal name, in full or abbreviated: "Journal of Petrology" or "J Petrol". Include a letter or number. Initials such as EPSL are tried when no name has the words.',
    ),
    ...publicationSearchFilterFields,
    variables: optionalVariables('Papers with values of any of these.'),
    include_methods: blankAsUnset(z.boolean().default(false)).describe(
      `Adds method_notes to the first ${MAX_PAPERS_WITH_NOTES} papers of the page.`,
    ),
    limit: paperLimit.schema,
    offset: offsetInput('Papers'),
  }),
  inputAliases: filterAliases,

  output: z.object({
    publications: z
      .array(publicationSchema)
      .describe('Papers by matching_values, largest first, else newest first.'),
    total: z.number().describe('Papers found. Notices flag incomplete lists.'),
    resolved: resolvedSchema,
    similar_not_included: similarSchema,
    next_offset: z
      .number()
      .optional()
      .describe(
        'offset of the next papers, with every other input unchanged. Absent on the last page.',
      ),
    methods_deferred: z
      .array(z.string().describe('A citation_number.'))
      .optional()
      .describe('Papers of the page whose method notes were not read.'),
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
      when: 'Nothing to search by is set',
      recovery:
        'Pass query, publication, authors, journal, a year, or a content filter such as features with variables.',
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
    const { include_methods: wantsNotes, journal, offset, publication, query: words } = input;
    checkSearchInput('query', words);
    checkSearchInput('journal', journal);
    checkSearchInput('publication', publication);
    const { filters } = readFilters(
      { ...input, publication: undefined },
      { defaultMaterial: 'any', requireNarrowing: false },
    );
    const named = [words, publication, journal].some((given) => given !== undefined);
    if (!named && !hasFilters(filters)) {
      throw ctx.fail('no_filter', 'Nothing to search by was given.');
    }
    const { notice, value: limit } = paperLimit.apply(input.limit);

    const source = getDatabaseSource(input.database);
    const query = await source.resolve(filters, call);
    // Asked first, because a filter that can't scope a count fails here, before the index is loaded.
    const content = contentFilters(query);
    const titles = content && (await source.terms('publication_titles', content, call));
    const index = await source.publications(call);
    const counts = titles && countByPaper(titles, index);
    const unlisted = titles?.filter(({ term }) => !index.byTitle.has(term)) ?? [];

    const resolved = toResolved(query);
    const number = publication === undefined ? undefined : readCitationNumber(publication);
    const match =
      publication !== undefined && number === undefined ? findByDoi(publication, index) : undefined;
    const namedPapers = new Set(number === undefined ? match?.citationNumbers : [number]);
    if (publication !== undefined) {
      const terms = [...namedPapers].filter((id) => index.byCitationNumber.has(id)).map(String);
      resolved.filters.push({ filter: 'publication', input: publication, terms });
    }
    if (words !== undefined) resolved.filters.push({ filter: 'query', input: words, terms: [] });
    if (journal !== undefined)
      resolved.filters.push({ filter: 'journal', input: journal, terms: [] });

    const papers = [...index.byCitationNumber.values()];
    const byJournal = journal === undefined ? undefined : journalTest(journal, papers);

    const tests: readonly PaperTest[] = [
      ...(words === undefined ? [] : [wordsTest(words)]),
      ...(publication === undefined
        ? []
        : [({ citationNumber }: Publication) => namedPapers.has(citationNumber)]),
      ...(byJournal ? [byJournal.test] : []),
      ...(query.terms.authors ? [authorsTest(query.terms.authors)] : []),
      ...(query.years ? [yearsTest(query.years)] : []),
      ...(counts ? [({ citationNumber }: Publication) => counts.has(citationNumber)] : []),
    ];
    const found = papers
      .filter((paper) => tests.every((test) => test(paper)))
      .sort(
        (a, b) =>
          (counts?.get(b.citationNumber) ?? 0) - (counts?.get(a.citationNumber) ?? 0) ||
          (b.year ?? 0) - (a.year ?? 0) ||
          a.citationNumber - b.citationNumber,
      );
    const page = found.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const shared = counts ? sharedTitles(index) : new Set<number>();

    const notes = new Map<number, readonly MethodNote[]>();
    const [withNotes, later] = wantsNotes
      ? [page.slice(0, MAX_PAPERS_WITH_NOTES), page.slice(MAX_PAPERS_WITH_NOTES)]
      : [[], []];
    const noteNotices = await Promise.all(
      withNotes.map(async ({ citationId, citationNumber }) => {
        const paper: Call = { ...call, discarded: new Set() };
        const read = await ifAvailable(source.methodNotes(citationId, paper), paper);
        if (!read) return [];
        notes.set(citationNumber, read);
        return notices.discardedEntries(paper.discarded, citationNumber);
      }),
    );
    const numberOf = ({ citationNumber }: Publication) => String(citationNumber);
    const unread = withNotes.filter(({ citationNumber }) => !notes.has(citationNumber));
    const deferred = [...unread, ...later].map(numberOf);

    const said = [
      ...(notice === undefined ? [] : [notice]),
      ...filterNotices(query, { materialDefaulted: false }),
      ...(publication !== undefined && match?.ignoredPath
        ? [notices.doiPath(publication, match.doi, match.ignoredPath)]
        : []),
      ...(found.length > 0 && journal !== undefined && byJournal?.isInitials
        ? [notices.journalInitials(journal)]
        : []),
      ...notices.discardedEntries(call.discarded),
      ...noteNotices.flat(),
      ...(call.discarded.size === 0 && found.length === 0
        ? [emptyTexts.noPublications(query.database)]
        : []),
      ...(found.length > 0 && page.length === 0
        ? [notices.pastTheEnd({ offset, total: found.length })]
        : []),
      ...areaCountNotices(query),
      ...(unlisted.length > 0
        ? [notices.titlesUnlisted(unlisted.map(({ term }) => decodeRecordText(term)))]
        : []),
      ...(page.some(({ citationNumber }) => shared.has(citationNumber))
        ? [notices.sharedTitles]
        : []),
      ...(unread.length > 0 ? [notices.methodsUnread(unread.map(numberOf))] : []),
      ...(later.length > 0 ? [notices.methodsDeferred] : []),
    ];
    if (said.length > 0) ctx.enrich({ notices: said });

    return {
      publications: page.map((paper) =>
        toOutput(paper, {
          isShared: shared.has(paper.citationNumber),
          matchingValues: counts?.get(paper.citationNumber),
          notes: notes.get(paper.citationNumber),
        }),
      ),
      total: found.length,
      resolved,
      similar_not_included: toSimilar(query.similar),
      ...(nextOffset < found.length && { next_offset: nextOffset }),
      ...(deferred.length > 0 && { methods_deferred: deferred }),
    };
  },

  format: (result) => {
    const { methods_deferred, next_offset, publications, resolved, total } = result;
    const counts = [
      `**Papers:** ${publications.length} of ${total}`,
      ...(next_offset === undefined ? [] : [`**next_offset:** ${next_offset}`]),
      ...(methods_deferred
        ? [`**methods_deferred:** ${methods_deferred.map(text).join(', ')}`]
        : []),
    ];
    const sections = [
      renderResolved(resolved),
      counts.join(' | '),
      ...publications.map(renderPublication),
      renderSimilar(result.similar_not_included),
    ];
    return [{ type: 'text', text: joinSections(sections) }];
  },
});
