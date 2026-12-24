/**
 * @fileoverview The cursor of `rockchem_search_analyses`: where the next page starts, tied to the
 * filters it was made under. It comes back as caller input, so the digest at its end covers both parts.
 * @module mcp-server/tools/shared/analysis-cursor
 */

import { createHash } from 'node:crypto';
import { queryKey } from '../../../services/resolved-query.js';
import type { PagePosition, ResolvedQuery } from '../../../services/types.js';

/** Characters of the digest that are kept, 6 bits each. */
const DIGEST_LENGTH = 16;

/** The request's index, the analysis ID, and the digest. */
const CURSOR_FORM = /^(\d+)\.(.*)\.[\w-]+$/;

/** Writes the cursor of a position. */
export function encodeCursor(
  { after = '', query: index }: PagePosition,
  query: ResolvedQuery,
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([index, after, queryKey(query)]))
    .digest('base64url')
    .slice(0, DIGEST_LENGTH);
  return `${index}.${after}.${digest}`;
}

/**
 * Reads a cursor.
 *
 * @returns `undefined` for one made under other filters, and for one that was cut, edited, or made up.
 */
export function decodeCursor(cursor: string, query: ResolvedQuery): PagePosition | undefined {
  const [, index, after] = CURSOR_FORM.exec(cursor) ?? [];
  if (index === undefined) return;
  const position: PagePosition = { query: Number(index), ...(after && { after }) };
  return encodeCursor(position, query) === cursor ? position : undefined;
}
