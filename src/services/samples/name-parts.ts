/**
 * @fileoverview What a sample name that isn't on record says about the name or database to try instead.
 * Astromat has the Apollo samples, and records a split, and samples analyzed together, under the name
 * of one rock.
 * @module services/samples/name-parts
 */

import type { DatabaseId } from '../types.js';
import { plainText } from '../vocabulary/name-folding.js';
import { MIN_PARTIAL_LENGTH } from '../vocabulary/term-matching.js';

/** An Apollo number without the comma some write in it: `15555,950` for `15,555,950`. */
export function joinedNumber(name: string): string {
  return name.replace(/^(\d{2}),(\d{3})(?!\d)/, '$1$2');
}

/** Five digits that begin with 10, 12, 14, 15, 6, or 7, by mission, and the split after a comma. */
const APOLLO_NUMBER = /^((?:1[0245]|[67]\d)\d{3})(?:,.*)?$/;

/**
 * One sentence that says how to read an Apollo sample, for a name with the form of its number that
 * PetDB can't settle. `undefined` for any other name, and on Astromat, which has those samples.
 */
export function elsewhereHint(input: string, database: DatabaseId): string | undefined {
  if (database !== 'petdb') return;
  const stripped = plainText(input).replace(/^apollo /i, '');
  const [, rock] = APOLLO_NUMBER.exec(joinedNumber(stripped)) ?? [];
  return rock && `For Apollo sample ${rock}, set database to astromat and samples to ${rock}.`;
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
