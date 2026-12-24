/**
 * @fileoverview The cursor of `rockchem_search_analyses`: where the next page starts, tied to the
 * filters it was made under. It comes back as caller input, so the digest at its end covers both parts.
 *
 * The digest tells a cursor that was cut, edited, or used with other filters. It holds no secret, so
 * the ID beside it stays caller input. It goes nowhere but into a query parameter.
 * @module mcp-server/tools/shared/analysis-cursor
 */

import { createHash } from 'node:crypto';
import { queryKey } from '../../../services/resolved-query.js';
import type { PagePosition, ResolvedQuery } from '../../../services/types.js';

/** Characters of the digest that are kept, 6 bits each. */
const DIGEST_LENGTH = 16;

/** An analysis ID has up to 32 characters, which makes a cursor of about 50. */
export const MAX_CURSOR_LENGTH = 200;

/** Writes the cursor of a position: the analysis ID, a dot, and the digest. */
export function encodeCursor({ after = '' }: PagePosition, query: ResolvedQuery): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([after, queryKey(query)]))
    .digest('base64url')
    .slice(0, DIGEST_LENGTH);
  return `${after}.${digest}`;
}

/**
 * Reads a cursor.
 *
 * @returns `undefined` for one made under other filters, for one that was cut or edited, and for one
 * that can't hold an analysis ID: too long, or with half a character in it.
 */
export function decodeCursor(cursor: string, query: ResolvedQuery): PagePosition | undefined {
  if (cursor.length > MAX_CURSOR_LENGTH || !cursor.isWellFormed()) return;
  // An ID can hold dots, and a digest can't.
  const after = cursor.slice(0, Math.max(0, cursor.lastIndexOf('.')));
  const position: PagePosition = after === '' ? {} : { after };
  return encodeCursor(position, query) === cursor ? position : undefined;
}
