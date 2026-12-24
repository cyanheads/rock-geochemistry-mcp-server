/**
 * @fileoverview The papers of one database: a cached index of all of them, lookups by DOI and
 * citation number, and method notes.
 * @module services/publications/publication-index
 */

import type { EarthchemClient } from '../earthchem/earthchem-client.js';
import type { AnalysisRecord, CitationRow, MethodRow } from '../earthchem/earthchem-schemas.js';
import { unknownTerm } from '../errors.js';
import type { AttributedValue } from '../measurements/counted-values.js';
import { withoutPlaceholder } from '../measurements/values.js';
import { createSharedCache } from '../shared-cache.js';
import type {
  Call,
  DatabaseId,
  MethodNote,
  Publication,
  PublicationDataset,
  PublicationIndex,
  PublicationRef,
  PublicationUse,
  ReducedAnalysis,
  ResolvedPublication,
} from '../types.js';
import { plainText, tidySpaces } from '../vocabulary/name-folding.js';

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
    code: citationCode === undefined ? `citation ${citationNumber}` : tidySpaces(citationCode),
    ...(citationTitle !== undefined && { title: tidySpaces(citationTitle) }),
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
  if (familyName === undefined) return givenName && tidySpaces(givenName);
  const initials = fullName?.split(',').at(-1)?.trim().toUpperCase();
  return tidySpaces(initials ? `${familyName.trim()}, ${initials}` : familyName);
}

/** A text on one line, or `undefined` for a placeholder. */
function recorded(text: string | undefined): string | undefined {
  const known = withoutPlaceholder(text);
  return known === undefined ? undefined : tidySpaces(known);
}

/** One entry for each dataset and material. Several tables of one paper can share a title. */
function toDatasets(rows: readonly CitationRow[]): PublicationDataset[] {
  const byDataset = new Map<string, PublicationDataset>();
  for (const { analysisType = '', datasetTitle, methods } of rows) {
    const title = recorded(datasetTitle);
    const key = JSON.stringify([title, analysisType]);
    const codes = methods
      .map(({ methodCode }) => withoutPlaceholder(methodCode))
      .filter((code) => code !== undefined);
    byDataset.set(key, {
      ...(title !== undefined && { title }),
      material: tidySpaces(analysisType),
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

function buildIndex(rows: readonly CitationRow[], database: DatabaseId): PublicationIndex {
  const rowsByPaper = new Map<number, [CitationRow, ...CitationRow[]]>();
  for (const row of rows.toSorted((a, b) => a.citationNum - b.citationNum)) {
    const known = rowsByPaper.get(row.citationNum);
    if (known) known.push(row);
    else rowsByPaper.set(row.citationNum, [row]);
  }
  const byCitationNumber = new Map<number, Publication>();
  const byDoi = new Map<string, number[]>();
  const byTitle = new Map<string, number[]>();
  for (const [citationNumber, ownRows] of rowsByPaper) {
    const [row] = ownRows;
    byCitationNumber.set(citationNumber, toPublication(ownRows, database));
    for (const doi of doisOf(row)) addTo(byDoi, doi, citationNumber);
    if (row.citationTitle !== undefined) addTo(byTitle, row.citationTitle, citationNumber);
  }
  return { byCitationNumber, byDoi, byTitle };
}

/* ------------------------------------------------------------------ */
/* Method notes                                                        */
/* ------------------------------------------------------------------ */

/** Leaves out rows that say neither where nor how. The index already has their method. */
function toMethodNotes(rows: readonly MethodRow[]): MethodNote[] {
  return rows.flatMap((row) => {
    const laboratory = withoutPlaceholder(row.laboratory);
    const code = withoutPlaceholder(row.methodCode);
    const name = withoutPlaceholder(row.methodName);
    const dataset = recorded(row.datasetTitle);
    const description = [row.analysisActionDescription, row.analysisComment]
      .map(withoutPlaceholder)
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
