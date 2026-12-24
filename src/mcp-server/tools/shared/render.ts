/**
 * @fileoverview Markdown for the output pieces that several tools share. `content[]` carries the same
 * data as `structuredContent`, so every field is written, numbers as they are, and database text is
 * escaped so that it reads back unchanged.
 * @module mcp-server/tools/shared/render
 */

import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { doiUrl } from '../../../services/publications/publication-index.js';
import type { ResolvedOutput, ScanOutput, SimilarOutput } from './schemas.js';

/** Text from a database or a caller, for a paragraph, heading, or list item. */
export function text(value: string): string {
  return escapeMarkdownInline(value);
}

/**
 * One table cell. An absent value is an empty cell. A line break becomes `<br>`, because a table row
 * ends at a newline.
 */
export function cell(value: boolean | number | string | null | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .split(/\r\n|\r|\n/)
    .map(escapeMarkdownInline)
    .join('<br>');
}

/** A Markdown table. Cells are written as given, so pass each through {@link cell} first. */
export function table(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n');
}

/** A response's sections, a blank line apart. One that is absent or empty is left out. */
export function joinSections(sections: readonly (string | undefined)[]): string {
  return sections.filter(Boolean).join('\n\n');
}

/** One column of a Markdown table: its heading, and its cell in a row, written with `cell`. */
export interface Column<T> {
  readonly heading: string;
  readonly read: (row: T) => string;
}

/** A Markdown table without the columns that are blank in every row. */
export function tableOf<T>(columns: readonly Column<T>[], rows: readonly T[]): string {
  const filled = columns
    .map(({ heading, read }) => ({ heading, cells: rows.map(read) }))
    .filter(({ cells }) => cells.some((written) => written !== ''));
  return table(
    filled.map(({ heading }) => heading),
    rows.map((_, index) => filled.map(({ cells }) => cells[index] ?? '')),
  );
}

/**
 * An ID or a cursor, for copying into later calls. A code span, because escaping would put a backslash
 * into one that has a mark at its edge. Empty when absent.
 *
 * The fence is longer than any run of backticks in the ID. A code span can't hold a line break, nor a
 * pipe that reads the same inside a table and outside one, so an ID with either is escaped text in
 * `<code>`.
 */
export function idSpan(id: string | undefined): string {
  if (id === undefined) return '';
  if (/[|\r\n]/.test(id)) {
    const written = id.split(/([\r\n])/).map((part, index) =>
      // Every second part is the line break itself.
      index % 2 === 1 ? `&#${part.charCodeAt(0)};` : escapeMarkdownInline(part),
    );
    return `<code>${written.join('')}</code>`;
  }
  const longestRun = Math.max(0, ...(id.match(/`+/g) ?? []).map(({ length }) => length));
  const fence = '`'.repeat(longestRun + 1);
  // Markdown drops one space from each end when both have one.
  const pad = /^`|`$|^ .* $/.test(id) ? ' ' : '';
  return `${fence}${pad}${id}${pad}${fence}`;
}

/** An address from a record, shown in full. Only a web address becomes a link. */
export function addressLink(url: string): string {
  return URL.canParse(url) && /^https?:/i.test(url) ? markdownLink(url, url) : text(url);
}

/** Recorded text as a quotation, with the mark on every line of it. */
export function quote(value: string): string {
  return text(value)
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** A DOI as a link to its resolver. */
export function doiLink(doi: string): string {
  return markdownLink(doi, doiUrl(doi));
}

/** `resolved`, as a paragraph with one line per filter value and variable. */
export function renderResolved(resolved: ResolvedOutput): string {
  const { database, filters, material, variables } = resolved;
  return [
    `**Database:** ${database} | **Material:** ${material}`,
    ...filters.map(({ filter, input, terms }) =>
      terms.length > 0
        ? `- ${filter} ${text(input)}: ${terms.map(text).join('; ')}`
        : `- ${filter}: ${text(input)}`,
    ),
    ...variables.map(({ code, groups, input, label }) => {
      const meaning = label === undefined ? '' : `, ${text(label)}`;
      return `- variable ${text(input)}: ${text(code)} (${groups.map(text).join(', ')}${meaning})`;
    }),
  ].join('\n');
}

/** `similar_not_included`, or an empty string when there are none. */
export function renderSimilar(similar: SimilarOutput): string {
  if (similar.length === 0) return '';
  const names = similar.map(
    ({ approx_values, filter, term }) =>
      `- ${text(filter)}: ${text(term)} (about ${approx_values} values)`,
  );
  return ['**Similar names not included:**', ...names].join('\n');
}

/** `scan`, one line per database. */
export function renderScan(scan: readonly ScanOutput[]): string {
  return scan
    .map((entry) => {
      const facts = [
        `read ${entry.analyses_read} analyses`,
        `used ${entry.analyses_used}`,
        `about ${entry.matching_approx} match`,
        entry.stopped_by && `stopped by ${entry.stopped_by}`,
        entry.filtered_here.length > 0 && `filtered here: ${entry.filtered_here.join(', ')}`,
        ...entry.set_aside.map(({ count, reason }) => `set aside ${count} (${reason})`),
      ].filter(Boolean);
      return `**Scan of ${entry.database}:** ${entry.status}; ${facts.join('; ')}.`;
    })
    .join('\n');
}
