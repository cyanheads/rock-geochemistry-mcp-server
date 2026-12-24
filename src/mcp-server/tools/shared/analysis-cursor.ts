/**
 * @fileoverview The cursor of `rockchem_search_analyses`: where the next page starts, tied to the
 * filters it was made under. It comes back as caller input, so the digest at its end covers both parts.
 *
 * The digest tells a cursor that was cut, edited, or used with other filters. The position in it is
 * checked like any other input.
 * @module mcp-server/tools/shared/analysis-cursor
 */

import { createHash } from 'node:crypto';
import { queryKey } from '../../../services/resolved-query.js';
import type { PagePosition, ResolvedQuery } from '../../../services/types.js';

/** Characters of the digest that are kept, 6 bits each. */
const DIGEST_LENGTH = 16;

/** An analysis ID has up to 32 characters, which makes a cursor of about 50. */
export const MAX_CURSOR_LENGTH = 200;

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
 * Reads a cursor. `DatabaseSource.page` checks that the query has a request with its index.
 *
 * @returns `undefined` for one made under other filters, for one that was cut or edited, and for one
 * that can't hold an analysis ID: too long, or with half a character in it.
 */
export function decodeCursor(cursor: string, query: ResolvedQuery): PagePosition | undefined {
  if (cursor.length > MAX_CURSOR_LENGTH || !cursor.isWellFormed()) return;
  const [, index, after] = CURSOR_FORM.exec(cursor) ?? [];
  if (index === undefined) return;
  const position: PagePosition = { query: Number(index), ...(after && { after }) };
  return encodeCursor(position, query) === cursor ? position : undefined;
}
