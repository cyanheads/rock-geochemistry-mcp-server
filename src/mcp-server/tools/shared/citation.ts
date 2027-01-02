/**
 * @fileoverview Builds and renders `citation`: the database, access date, query, and source papers
 * that the databases' terms ask to be cited.
 * @module mcp-server/tools/shared/citation
 */

import { DATABASE_INFO } from '../../../services/database-info.js';
import type { DatabaseId, PublicationUse, ResolvedQuery } from '../../../services/types.js';
import { doiLink, text } from './render.js';
import { type CitationOutput, toPublication, toResolved } from './schemas.js';

/** Papers listed in one citation. The rest are counted. */
const MAX_LISTED_PUBLICATIONS = 25;

/**
 * The query in words, for the citation: the material, then each filter with what it selected, then
 * the variables.
 */
export function describeQuery(query: ResolvedQuery): string {
  const { filters, material, variables } = toResolved(query);
  const byFilter = Map.groupBy(filters, ({ filter }) => filter);
  const parts = [...byFilter].map(([filter, values]) => {
    const selected = values.flatMap(({ input, terms }) => (terms.length > 0 ? terms : [input]));
    return `${filter}: ${selected.join(', ')}`;
  });
  if (variables.length > 0) {
    parts.push(`variables: ${variables.map(({ code }) => code).join(', ')}`);
  }
  return [`material: ${material}`, ...parts].join('; ');
}

/**
 * Builds the citation of one database.
 *
 * @param options - `query` comes from {@link describeQuery}. `publications` holds every paper used,
 * most analyses first, as `countPublications` returns them. Leave it out when no analysis was read, so
 * that the papers aren't known.
 * `readAt` is the ISO 8601 instant of the read, from the result being cited.
 */
export function buildCitation(options: {
  readonly database: DatabaseId;
  readonly publications?: readonly PublicationUse[] | undefined;
  readonly query: string;
  readonly readAt: string;
}): CitationOutput {
  const { database, publications, query, readAt } = options;
  return {
    database,
    url: DATABASE_INFO[database].url,
    accessed: readAt.slice(0, 'YYYY-MM-DD'.length),
    query,
    publications: (publications ?? [])
      .slice(0, MAX_LISTED_PUBLICATIONS)
      .map(({ analyses, publication }) => ({
        ...toPublication(publication),
        n_analyses: analyses,
      })),
    ...(publications && { publication_count: publications.length }),
  };
}

/** `citation`, one block per database with its papers. */
export function renderCitations(citations: readonly CitationOutput[]): string {
  return citations
    .map((citation) => {
      const { accessed, database, publication_count, publications, query, url } = citation;
      const papers = publications.map((paper) => {
        const details = [
          `citation ${paper.citation_number}`,
          paper.year,
          paper.doi && doiLink(paper.doi),
          paper.bibcode && text(paper.bibcode),
          paper.n_analyses !== undefined &&
            `${paper.n_analyses} ${paper.n_analyses === 1 ? 'analysis' : 'analyses'}`,
        ].filter(Boolean);
        return `- ${text(paper.code)}: ${details.join(', ')}`;
      });
      return [
        `**Cite ${database}:** <${url}>, accessed ${accessed}. Query: ${text(query)}.`,
        publication_count === undefined
          ? '**Source papers:** not known, since no analysis was read.'
          : `**Source papers:** ${publication_count}, ${publications.length} listed.`,
        ...papers,
      ].join('\n');
    })
    .join('\n\n');
}
