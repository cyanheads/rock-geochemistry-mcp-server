/**
 * @fileoverview The papers of one database: a cached index of all of them, lookups by DOI and
 * citation number, and method notes.
 * @module services/publications/publication-index
 */

import type { EarthchemClient } from '../earthchem/earthchem-client.js';
import type { AnalysisRecord, CitationRow, MethodRow } from '../earthchem/earthchem-schemas.js';
import { unknownTerm } from '../errors.js';
import type { AttributedValue } from '../measurements/counted-values.js';
import { compareText, getOrAdd, rankByCount } from '../measurements/order.js';
import { withoutPlaceholder } from '../measurements/values.js';
import { createSharedCache } from '../shared-cache.js';
import type {
  AuthorCitation,
  Call,
  DatabaseId,
  MethodCatalogEntry,
  MethodNote,
  Publication,
  PublicationDataset,
  PublicationIndex,
  PublicationRef,
  PublicationUse,
  ReducedAnalysis,
  ResolvedPublication,
  ResolvedTerm,
} from '../types.js';
import { exactForm, plainText, tidySpaces, umlautBareForm } from '../vocabulary/name-folding.js';

/** Papers of one database. */
interface PublicationService {
  /**
   * Every paper, read as one request for each of the client's `citationParts` and merged by citation
   * number. Kept for 24 hours. A load takes about 15 seconds.
   *
   * @throws `upstream_busy`, `ServiceUnavailable`, `Timeout`
   */
  index(call: Call): Promise<PublicationIndex>;

  /**
   * Method notes of one paper, by its `citationId`. Empty when it has none. A note that names a
   * laboratory and describes nothing has an empty description.
   *
   * @throws `upstream_busy`, `ServiceUnavailable`, `Timeout`
   */
  methodNotes(citationId: string, call: Call): Promise<readonly MethodNote[]>;

  /**
   * Finds the papers a `publication` input names. A citation number is used as given and needs no
   * index. A DOI loads the index, and can belong to several citation numbers; all come back.
   *
   * @throws `unknown_term` for a DOI the database doesn't have and for text that is neither a DOI nor
   * a number, and what `index` throws.
   */
  resolve(input: string, call: Call): Promise<readonly ResolvedPublication[]>;
}

const INDEX_TTL_MS = 24 * 3_600_000;

/** A citation number alone, or as the responses write it: `citation 5072`. */
const CITATION_NUMBER = /^(?:citation )?#?(\d+)\.?$/i;

/** The citation number a text gives, or `undefined` for a text that isn't one. */
export function readCitationNumber(text: string): number | undefined {
  const citationNumber = Number(CITATION_NUMBER.exec(plainText(text))?.[1]);
  return Number.isSafeInteger(citationNumber) ? citationNumber : undefined;
}

/** Creates the publication service of the client's database, with its own cache. */
export function createPublicationService(client: EarthchemClient): PublicationService {
  const { database } = client;
  const indexes = createSharedCache<PublicationIndex>({ maxWeight: 1, ttlMs: INDEX_TTL_MS });

  async function loadIndex(call: Call): Promise<PublicationIndex> {
    // The index is of use only when whole, so one part that fails ends the requests for the others.
    const failed = new AbortController();
    const signal = AbortSignal.any([call.ctx.signal, failed.signal]);
    const partCall: Call = { ...call, ctx: { ...call.ctx, signal } };
    try {
      const parts = await Promise.all(
        client.citationParts.map((part) => client.citations(part, partCall)),
      );
      return buildIndex(parts.flat(), database);
    } catch (error) {
      failed.abort(error);
      throw error;
    }
  }

  const service: PublicationService = {
    index: (call) => indexes.get('index', call, loadIndex),

    async methodNotes(citationId, call) {
      return toMethodNotes(await client.citationMethods(citationId, call));
    },

    async resolve(input, call) {
      const citationNumber = readCitationNumber(input);
      if (citationNumber !== undefined) return [{ citationNumber, input }];
      const found =
        possibleDois(input).length > 0 ? findByDoi(input, await service.index(call)) : undefined;
      if (!found) throw unknownTerm({ database, field: 'publication', input });
      const { citationNumbers, doi } = found;
      return citationNumbers.map((number) => ({ citationNumber: number, doi, input }));
    },
  };
  return service;
}

/* ------------------------------------------------------------------ */
/* DOIs                                                                */
/* ------------------------------------------------------------------ */

/** A DOI and what follows it, after a resolver's or publisher's address, a label, or nothing. */
const DOI = /(?:^|[^a-z\d.]|doi)(10\.\d{4,9}(?:\.\d+)*\/.+)$/;

/** The query or anchor of a web address, or the target of a Markdown link. A DOI can end in `;2-#`. */
const ADDRESS_TAIL = /[?#][a-z_].*$|\]\(.*$/;

const OPENING_MARKS = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['>', '<'],
]);

function count(text: string, mark: string): number {
  return text.split(mark).length - 1;
}

/** Drops the end of the sentence, quotation, or brackets a DOI stood in, and keeps its own brackets. */
function withoutTrailingMarks(doi: string): string {
  const last = doi.at(-1) ?? '';
  const opening = OPENING_MARKS.get(last);
  const isStray = opening ? count(doi, opening) < count(doi, last) : /[.,;:'"/]/.test(last);
  return isStray ? withoutTrailingMarks(doi.slice(0, -1)) : doi;
}

/**
 * Normalizes a DOI: trimmed, lowercase, without `https://doi.org/`, `http://dx.doi.org/`, or `doi:`,
 * and without inner spaces. Any other address or label before it goes too, and so do an address's
 * query and percent codes, and the punctuation of the text it was copied from. Applied to both sides
 * of every comparison.
 *
 * @returns `undefined` for text that isn't a DOI.
 */
export function normalizeDoi(text: string): string | undefined {
  const compact = plainText(text)
    .replace(/%[\da-f]{2}/gi, (code) => String.fromCharCode(Number.parseInt(code.slice(1), 16)))
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s/g, '')
    .toLowerCase();
  const found = DOI.exec(compact)?.[1];
  if (found === undefined) return;
  const doi = withoutTrailingMarks(found.replace(ADDRESS_TAIL, ''));
  return DOI.test(doi) ? doi : undefined;
}

/**
 * The DOIs a text may hold, normalized, the longest first. Some on record have a space or a slash
 * inside, and a publisher's address or a sentence can go on after one, so only the papers on record
 * tell where it ends.
 */
function possibleDois(text: string): string[] {
  const toTheSpace = /^.*?\b10\.\d{4,9}[\d.]*\/\S+/.exec(plainText(text))?.[0] ?? '';
  const whole = [normalizeDoi(text), normalizeDoi(toTheSpace)].filter((doi) => doi !== undefined);
  return whole.flatMap((doi) => {
    const parts = doi.replace(/\.pdf$/, '').split('/');
    return [
      doi,
      ...parts.slice(1).map((_, dropped) => parts.slice(0, parts.length - dropped).join('/')),
    ];
  });
}

/** The papers with the DOI that a text holds, and that DOI. */
export function findByDoi(
  text: string,
  { byDoi }: PublicationIndex,
): { readonly citationNumbers: readonly number[]; readonly doi: string } | undefined {
  for (const doi of possibleDois(text)) {
    const citationNumbers = byDoi.get(doi);
    if (citationNumbers) return { citationNumbers, doi };
  }
  return;
}

/** The address of a DOI at its resolver. Some DOIs hold a number sign, which would end the path. */
export function doiUrl(doi: string): string {
  return `https://doi.org/${encodeURI(doi).replace(/[?#]/g, encodeURIComponent)}`;
}

/* ------------------------------------------------------------------ */
/* Display text                                                        */
/* ------------------------------------------------------------------ */

/** Core HTML named entities found in EarthChem publication records. */
const HTML_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['apos', "'"],
  ['gt', '>'],
  ['lt', '<'],
  ['nbsp', ' '],
  ['quot', '"'],
]);

/** LaTeX accent marks paired with their Unicode combining characters. */
const LATEX_COMBINING = new Map<string, string>([
  ["'", '\u0301'],
  ['`', '\u0300'],
  ['"', '\u0308'],
  ['^', '\u0302'],
  ['~', '\u0303'],
  ['.', '\u0307'],
]);

/** LaTeX Greek-letter commands used inside `$...$` math spans. */
const LATEX_MATH_SYMBOLS = new Map<string, string>([
  ['alpha', 'α'],
  ['beta', 'β'],
  ['gamma', 'γ'],
  ['delta', 'δ'],
  ['epsilon', 'ε'],
  ['mu', 'μ'],
  ['sigma', 'σ'],
  ['omega', 'ω'],
  ['Gamma', 'Γ'],
  ['Delta', 'Δ'],
  ['Sigma', 'Σ'],
  ['Omega', 'Ω'],
]);

const HAS_MARKUP_TRIGGER = /[\\<&${]/;
const ESCAPED_LINEBREAK = /\\N(?=\s|$)/g;
const FORMATTING_TAGS = /<\/?(?:sub|sup|i|b)>/gi;
const HTML_ENTITY = /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,10}));/gi;
const LATEX_MATH_SUP = /\$[ \t]{0,4}sup[ \t]{1,4}([0-9A-Za-z+-]{1,16})[ \t]{0,4}\$/g;
const LATEX_MATH_CMD = /\$\\([A-Za-z]{2,12})\$/g;
const LATEX_RING_A = /\{\\?(aa|AA)\}/g;
const LATEX_ACCENT = /\{\\?(['`"^~.])([A-Za-z])\}/g;
const LATEX_BARE_BRACES = /\{([0-9A-Za-z]{1,16})\}/g;

function decodeHtmlEntity(
  match: string,
  hex: string | undefined,
  dec: string | undefined,
  named: string | undefined,
): string {
  if (named !== undefined) return HTML_ENTITIES.get(named.toLowerCase()) ?? match;
  const codePoint = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
  const valid =
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff) &&
    (codePoint >= 0x20 || codePoint === 0x09 || codePoint === 0x0a);
  return valid ? String.fromCodePoint(codePoint) : match;
}

/**
 * Decodes database markup without collapsing real newlines, for multi-line fields such as
 * method-note descriptions. Runs `\/` → `/` before stripping formatting tags because PetDB stores
 * `<\/SUB>` and `<\/SUP>`, and strips tags before decoding entities so `&lt;sub&gt;` stays literal.
 */
function decodeMarkup(value: string): string {
  if (!HAS_MARKUP_TRIGGER.test(value)) return value;
  return value
    .replaceAll('\\/', '/')
    .replace(ESCAPED_LINEBREAK, ' ')
    .replace(FORMATTING_TAGS, '')
    .replace(HTML_ENTITY, decodeHtmlEntity)
    .replace(LATEX_MATH_SUP, '$1')
    .replace(LATEX_MATH_CMD, (match, name: string) => LATEX_MATH_SYMBOLS.get(name) ?? match)
    .replaceAll('~{}', ' ')
    .replace(LATEX_RING_A, (_, letters: string) => (letters === 'AA' ? 'Å' : 'å'))
    .replace(LATEX_ACCENT, (_, accent: string, letter: string) =>
      `${letter}${LATEX_COMBINING.get(accent) ?? ''}`.normalize('NFC'),
    )
    .replace(LATEX_BARE_BRACES, '$1');
}

const COLLAPSE_SPACES = /\s{2,}|[^\S ]/g;

/** Single ASCII spaces, trimmed, skipping already-normalized single spaces to avoid allocation spikes. */
function collapseSpaces(value: string): string {
  return value.replace(COLLAPSE_SPACES, ' ').trim();
}

/**
 * Decodes HTML entities, formatting tags (`sub`, `sup`, `i`, `b`), backslash escapes, and Astromat
 * LaTeX markup from a recorded publication text, then collapses whitespace to single spaces.
 * Leaves non-tag angle brackets, DOIs, bare ampersands, and plain tildes untouched.
 */
export function decodeRecordText(value: string): string {
  return collapseSpaces(decodeMarkup(value));
}

/* ------------------------------------------------------------------ */
/* References                                                          */
/* ------------------------------------------------------------------ */

/** The citation fields that analysis records and publication rows share. */
type CitationFields = Pick<
  AnalysisRecord,
  | 'citationCode'
  | 'citationId'
  | 'citationIdentifiers'
  | 'citationNum'
  | 'citationPublicationYear'
  | 'citationTitle'
>;

/** Every DOI of a paper, normalized. A few have two: a dataset's own and its article's. */
function doisOf({ citationIdentifiers }: Pick<CitationFields, 'citationIdentifiers'>): string[] {
  const dois = citationIdentifiers
    .filter(({ type }) => type === 'DOI')
    .map(({ value }) => normalizeDoi(value));
  return [...new Set(dois)].filter((doi) => doi !== undefined);
}

function toRef(fields: CitationFields, citationNumber: number): PublicationRef {
  const { citationCode, citationId, citationPublicationYear: year, citationTitle } = fields;
  const [doi] = doisOf(fields);
  const bibcode = fields.citationIdentifiers.find(({ type }) => type === 'BIBCODE')?.value.trim();
  return {
    citationNumber,
    code:
      citationCode === undefined ? `citation ${citationNumber}` : decodeRecordText(citationCode),
    ...(citationTitle !== undefined && { title: decodeRecordText(citationTitle) }),
    ...(year !== undefined && { year }),
    ...(doi !== undefined && { doi }),
    ...(bibcode !== undefined && { bibcode }),
    ...(citationId !== undefined && { citationId }),
  };
}

/** The paper a record cites, its DOI normalized. `undefined` when it has no citation number. */
export function toPublicationRef(fields: CitationFields): PublicationRef | undefined {
  const { citationNum } = fields;
  return citationNum === undefined ? undefined : toRef(fields, citationNum);
}

/** Papers behind a set of analyses, most analyses first, then by citation number. */
export function countPublications(analyses: readonly ReducedAnalysis[]): PublicationUse[] {
  const uses = new Map<number, PublicationUse>();
  for (const { publication } of analyses) {
    if (!publication) continue;
    const known = uses.get(publication.citationNumber);
    uses.set(publication.citationNumber, {
      publication: known?.publication ?? publication,
      analyses: (known?.analyses ?? 0) + 1,
    });
  }
  return [...uses.values()].sort(
    (a, b) =>
      b.analyses - a.analyses || a.publication.citationNumber - b.publication.citationNumber,
  );
}

/**
 * {@link countPublications} over the analyses whose records hold the values. A reprint is a source
 * only for what it adds to its original.
 */
export function countSources(values: readonly AttributedValue[]): PublicationUse[] {
  return countPublications([...new Set(values.map(({ recordedIn }) => recordedIn))]);
}

/* ------------------------------------------------------------------ */
/* Index                                                               */
/* ------------------------------------------------------------------ */

/**
 * `Family, G. N.`, as the author vocabulary writes the name, so that a name from there finds its
 * papers here. The recorded full name has the initials, in lowercase: `clague, d. a.`.
 */
function toAuthor(author: CitationRow['citationAuthors'][number]): string | undefined {
  const { familyName, fullName, givenName } = author;
  if (familyName === undefined) return givenName && decodeRecordText(givenName);
  const initials = fullName ? decodeRecordText(fullName.split(',').at(-1) ?? '').toUpperCase() : '';
  const family = decodeRecordText(familyName);
  return collapseSpaces(initials ? `${family}, ${initials}` : family);
}

/** A decoded text on one line, or `undefined` for a placeholder or empty markup. */
function recorded(text: string | undefined): string | undefined {
  const known = withoutPlaceholder(text);
  if (known === undefined) return undefined;
  const decoded = decodeRecordText(known);
  return decoded === '' ? undefined : decoded;
}

/** One entry for each dataset and material. Several tables of one paper can share a title. */
function toDatasets(rows: readonly CitationRow[]): PublicationDataset[] {
  const byDataset = new Map<string, PublicationDataset>();
  for (const { analysisType = '', datasetTitle, methods } of rows) {
    const title = recorded(datasetTitle);
    const key = JSON.stringify([title, analysisType]);
    const codes = methods
      .map(({ methodCode }) => recorded(methodCode))
      .filter((code) => code !== undefined);
    byDataset.set(key, {
      ...(title !== undefined && { title }),
      material: decodeRecordText(analysisType),
      methods: [...new Set([...(byDataset.get(key)?.methods ?? []), ...codes])],
    });
  }
  return [...byDataset.values()];
}

/** @param rows - All of the paper's rows. They differ only in the dataset. */
function toPublication(
  rows: readonly [CitationRow, ...CitationRow[]],
  database: DatabaseId,
): Publication {
  const [row] = rows;
  const ref = toRef(row, row.citationNum);
  const journal = recorded(row.citationContainerTitle);
  const volume = recorded(row.citationVolume);
  const pages = recorded(row.citationPages);
  const url =
    ref.doi === undefined
      ? row.citationIdentifiers.find(({ type }) => type === 'BIBCODE')?.link
      : doiUrl(ref.doi);
  return {
    ...ref,
    citationId: row.citationId,
    database,
    title: ref.title ?? '',
    authors: row.citationAuthors.map(toAuthor).filter((author) => author !== undefined),
    datasets: toDatasets(rows),
    ...(journal !== undefined && { journal }),
    ...(volume !== undefined && { volume }),
    ...(pages !== undefined && { pages }),
    ...(url !== undefined && { url }),
  };
}

function addTo(lookup: Map<string, number[]>, key: string, citationNumber: number): void {
  const sharing = lookup.get(key);
  if (sharing) sharing.push(citationNumber);
  else lookup.set(key, [citationNumber]);
}

function buildMethodCatalog(rows: readonly CitationRow[]): MethodCatalogEntry[] {
  const byName = new Map<
    string,
    {
      readonly codeCounts: Map<string, number>;
      count: number;
      readonly name: string;
      readonly spellings: Set<string>;
    }
  >();
  for (const row of rows) {
    const seenInRow = new Set<string>();
    for (const { methodCode, methodName } of row.methods) {
      if (methodName === undefined || withoutPlaceholder(methodName) === undefined) continue;
      const key = exactForm(methodName);
      const entry = getOrAdd(byName, key, () => ({
        codeCounts: new Map(),
        count: 0,
        name: tidySpaces(methodName),
        spellings: new Set(),
      }));
      entry.spellings.add(methodName);
      if (!seenInRow.has(key)) {
        seenInRow.add(key);
        entry.count += 1;
      }
      const code = withoutPlaceholder(methodCode);
      if (code !== undefined) {
        entry.codeCounts.set(code, (entry.codeCounts.get(code) ?? 0) + 1);
      }
    }
  }
  return [...byName.values()]
    .map(({ codeCounts, count, name, spellings }): MethodCatalogEntry => {
      const [first = name, ...rest] = spellings;
      return {
        codes: rankByCount(codeCounts).map(([code]) => code),
        count,
        name,
        spellings: [first, ...rest],
      };
    })
    .sort((a, b) => b.count - a.count || compareText(a.name, b.name));
}

function buildIndex(rows: readonly CitationRow[], database: DatabaseId): PublicationIndex {
  const rowsByPaper = new Map<number, [CitationRow, ...CitationRow[]]>();
  for (const row of rows.toSorted((a, b) => a.citationNum - b.citationNum)) {
    const known = rowsByPaper.get(row.citationNum);
    if (known) known.push(row);
    else rowsByPaper.set(row.citationNum, [row]);
  }
  const byAuthor = new Map<string, number[]>();
  const byCitationNumber = new Map<number, Publication>();
  const byDoi = new Map<string, number[]>();
  const byTitle = new Map<string, number[]>();
  for (const [citationNumber, ownRows] of rowsByPaper) {
    const [row] = ownRows;
    const paper = toPublication(ownRows, database);
    byCitationNumber.set(citationNumber, paper);
    for (const doi of doisOf(row)) addTo(byDoi, doi, citationNumber);
    // Keyed on raw citationTitle so scoped citationTitles counts join byte-for-byte.
    if (row.citationTitle !== undefined) addTo(byTitle, row.citationTitle, citationNumber);
    const authorKeys = new Set(paper.authors.map(umlautBareForm).filter(Boolean));
    for (const key of authorKeys) addTo(byAuthor, key, citationNumber);
  }
  return { byAuthor, byCitationNumber, byDoi, byTitle, methods: buildMethodCatalog(rows) };
}

/**
 * Umlaut-preserving normalized key for matching a raw vocabulary author spelling against recorded
 * `Publication.authors`. Keeps `ä`/`ö`/`ü` distinct from plain `a`/`o`/`u` so digraph-selected
 * authors never pull in plain-vowel papers.
 */
export function authorIndexKey(name: string): string {
  return umlautBareForm(decodeRecordText(name));
}

/**
 * Papers matched by a resolved `authors` filter, matching each vocabulary spelling's decoded
 * umlaut-preserving key against the publication index's decoded `Publication.authors`. Sorted by
 * citation number ascending, without duplicates.
 */
export function citationsForAuthors(
  authors: readonly ResolvedTerm[],
  index: PublicationIndex,
): AuthorCitation[] {
  const keys = new Set(
    authors.flatMap(({ nodes }) =>
      nodes.flatMap(({ spellings }) => spellings.map(([name = '']) => authorIndexKey(name))),
    ),
  );
  keys.delete('');
  const numbers = new Set<number>();
  for (const key of keys) {
    for (const citationNumber of index.byAuthor.get(key) ?? []) numbers.add(citationNumber);
  }
  return [...numbers]
    .sort((a, b) => a - b)
    .map((citationNumber) => {
      const year = index.byCitationNumber.get(citationNumber)?.year;
      return year === undefined ? { citationNumber } : { citationNumber, year };
    });
}

/* ------------------------------------------------------------------ */
/* Method notes                                                        */
/* ------------------------------------------------------------------ */

/** Leaves out rows that say neither where nor how. The index already has their method. */
function toMethodNotes(rows: readonly MethodRow[]): MethodNote[] {
  return rows.flatMap((row) => {
    const laboratory = recorded(row.laboratory);
    const code = recorded(row.methodCode);
    const name = recorded(row.methodName);
    const dataset = recorded(row.datasetTitle);
    const description = [row.analysisActionDescription, row.analysisComment]
      .map((part) => {
        const known = withoutPlaceholder(part);
        return known === undefined ? undefined : decodeMarkup(known);
      })
      .filter((text) => text !== undefined)
      .join(' ');
    if (laboratory === undefined && description === '') return [];
    return [
      {
        ...(dataset !== undefined && { dataset }),
        method: name && code ? `${name} (${code})` : (name ?? code ?? ''),
        description,
        ...(laboratory !== undefined && { laboratory }),
      },
    ];
  });
}
