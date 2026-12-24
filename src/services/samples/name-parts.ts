/**
 * @fileoverview What a sample name that isn't on record says about the name to try instead. Astromat
 * records a split, and samples analyzed together, under the name of one rock.
 * @module services/samples/name-parts
 */

import { plainText } from '../vocabulary/name-folding.js';
import { MIN_PARTIAL_LENGTH } from '../vocabulary/term-matching.js';

/** An Apollo number without the comma some write in it: `15555,950` for `15,555,950`. */
export function joinedNumber(name: string): string {
  return name.replace(/^(\d{2}),(\d{3})(?!\d)/, '$1$2');
}

/** The pattern of letters and digits, which two names of one series share. */
function shapeOf(name: string): string {
  return name.replace(/\p{L}/gu, 'A').replace(/\p{N}/gu, '0');
}

/** The names in `A0106-A0107`. Empty for a name that isn't several of one kind. */
function namesTogether(name: string): string[] {
  const parts = name.split(/[-+&/]|\band\b/i).map((part) => part.trim());
  const isSeries =
    parts.length > 1 &&
    parts.every((part) => part.length >= MIN_PARTIAL_LENGTH && /\p{N}/u.test(part)) &&
    new Set(parts.map(shapeOf)).size === 1;
  return isSeries ? parts : [];
}

/** One sentence that says under what name Astromat may have a sample it didn't find. */
export function otherNameHint(input: string): string {
  const name = joinedNumber(plainText(input));
  const [rock = '', split] = name.split(',').map((part) => part.trim());
  if (rock !== '' && split !== undefined) {
    return `A split is recorded under the name of its rock, so try ${rock}.`;
  }
  const together = namesTogether(name);
  return together.length > 0
    ? `Samples analyzed together are recorded under one of them, so try ${together.join(' or ')}.`
    : 'A split is recorded under the name of its rock or meteorite, so try that name.';
}
