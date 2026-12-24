/**
 * @fileoverview Reads `content[]` text back, to check that it carries what `structuredContent` does.
 * @module tests/helpers/markdown
 */

/**
 * The characters a reader sees: escapes undone, numeric references decoded, `<br>` and hard breaks as
 * line breaks, inside a quotation too. Emphasis, links, and tables stay as written, because the
 * renderers write those.
 */
export function readBack(markdown: string): string {
  return markdown.replace(
    /<br>|\\\n> |\\([!-/:-@[-`{-~\n])|&#(\d+);/g,
    (_all, escaped?: string, code?: string) =>
      escaped ?? (code === undefined ? '\n' : String.fromCodePoint(Number(code))),
  );
}

/** Cells of each body row of the first Markdown table in a text, read back. */
export function tableRows(markdown: string): string[][] {
  const lines = markdown.split('\n');
  const rule = lines.findIndex((line) => /^\|(?: --- \|)+$/.test(line));
  const body = lines.slice(rule + 1);
  const end = body.findIndex((line) => !line.startsWith('|'));
  return body.slice(0, end === -1 ? undefined : end).map(cellsOf);
}

/** The cells of one line of a table, read back. */
export function cellsOf(line: string): string[] {
  return line
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => readBack(cell.slice(1, -1)));
}

/** Every string, number, and boolean in a value, however deep. */
export function leaves(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'object') return Object.values(value).flatMap(leaves);
  return [String(value)];
}
