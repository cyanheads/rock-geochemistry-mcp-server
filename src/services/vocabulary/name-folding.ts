/**
 * @fileoverview The forms names are compared in. Callers type and paste names with other quotes,
 * dashes, digits, and accents than the databases use, so both sides of a comparison are folded alike.
 * A folded name is for comparing only: requests carry the database's own spelling.
 * @module services/vocabulary/name-folding
 */

import { decodeEntities } from '../earthchem/decode-markup.js';

/** The spacing acute is here because compatibility folding would split it into a space and an accent. */
const APOSTROPHES = /[\u0060\u00b4\u02b9\u02bb\u02bc\u2018-\u201b\u2032]/g;
const QUOTATION_MARKS = /[\u00ab\u00bb\u201c-\u201f\u2033]/g;
const DASHES = /[\u2010-\u2015\u2212]/g;
const SLASHES = /[\u2044\u2215]/g;
/** Soft hyphens, zero-width characters, and direction marks, which come along when text is copied. */
const INVISIBLE = /\u00ad|\u200b|\u200c|\u200d|\u200e|\u200f|\u2060|\ufeff/g;

/** Letters that Unicode doesn't take apart into a base letter and an accent. */
const PLAIN_LETTERS = new Map([
  ['ß', 'ss'],
  ['æ', 'ae'],
  ['ð', 'd'],
  ['ø', 'o'],
  ['đ', 'd'],
  ['ı', 'i'],
  ['ł', 'l'],
  ['œ', 'oe'],
]);

/** German umlaut letters and their digraph spellings. */
const UMLAUT_DIGRAPHS: ReadonlyMap<string, string> = new Map([
  ['ä', 'ae'],
  ['ö', 'oe'],
  ['ü', 'ue'],
]);

/** Most real umlauts expanded combinatorially; above this, only all-plain and all-digraph forms run. */
const MAX_UMLAUT_EXPANSIONS = 4;

/** A recorded name for display: single spaces, none at the ends, and the rest as recorded. */
export function tidySpaces(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

/**
 * Text with one form for each character people write in several: decoded HTML character references,
 * straight quotes, a hyphen for every dash, digits for subscripts and superscripts, composed
 * accents, and single spaces, trimmed. Case, accents, and punctuation stay.
 */
export function plainText(text: string): string {
  return tidySpaces(
    decodeEntities(text)
      .replace(APOSTROPHES, "'")
      .replace(QUOTATION_MARKS, '"')
      .normalize('NFKC')
      .replace(INVISIBLE, '')
      .replace(DASHES, '-')
      .replace(SLASHES, '/'),
  );
}

/** Names with the same exact form are one name. It is {@link plainText} without case. */
export function exactForm(name: string): string {
  return plainText(name).toLowerCase();
}

/** The exact form without accents. Punctuation and spaces stay. */
export function unaccented(name: string): string {
  return exactForm(name)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[ßæðøđıłœ]/g, (letter) => PLAIN_LETTERS.get(letter) ?? letter);
}

/** `basalts` and `gneisses` without their endings. `gneiss`, `Os`, and `H3s` stay as they are. */
function singular(word: string): string {
  return word.replace(/(?<=ss)es$|(?<=\p{L}{2})(?<!s)s$/u, '');
}

/** The runs of letters and digits, without accents and as they are written, plural and all. */
export function letterRuns(name: string): string[] {
  return unaccented(name).match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Letters and digits only, without accents. */
export function bareForm(name: string): string {
  return letterRuns(name).join('');
}

/**
 * Letters and digits only, folding non-umlaut diacritics, case, and punctuation while keeping
 * German umlauts (`ä`, `ö`, `ü`) distinct from plain `a`, `o`, `u`. Composed and NFD-decomposed
 * umlauts match alike because {@link exactForm} normalizes to NFKC first.
 */
export function umlautBareForm(name: string): string {
  return exactForm(name)
    .split(/([äöü])/g)
    .map((part) => (UMLAUT_DIGRAPHS.has(part) ? part : bareForm(part)))
    .join('');
}

/** The bare form without a final plural `s`. Empty for a name without letters or digits. */
export function looseForm(name: string): string {
  const runs = letterRuns(name);
  return [...runs.slice(0, -1), ...runs.slice(-1).map(singular)].join('');
}

/**
 * Folds German digraphs (`ae`, `oe`, `ue`) to their base vowels (`a`, `o`, `u`) on already
 * unaccented text. Scoped to laboratories so plain and digraph author surnames stay apart.
 */
export function foldDigraphs(text: string): string {
  return text.replace(/([aou])e/g, '$1');
}

/** Letters and digits with German digraphs folded per word so word boundaries never fuse. */
export function foldedBareForm(name: string): string {
  return letterRuns(name).map(foldDigraphs).join('');
}

/** The loose form with German digraphs folded per word. */
export function foldedLooseForm(name: string): string {
  const runs = letterRuns(name);
  return [...runs.slice(0, -1), ...runs.slice(-1).map(singular)].map(foldDigraphs).join('');
}

/**
 * Every bare spelling of a name formed by expanding each real umlaut (`ä`, `ö`, `ü`, composed or
 * NFD-decomposed) to both its plain vowel and its `ae`/`oe`/`ue` digraph. The plain bare form is
 * always first; plain `a`/`o`/`u` never expands.
 */
export function umlautBareForms(name: string): readonly string[] {
  const exact = exactForm(name);
  const parts = exact.split(/([äöü])/g);
  const count = (parts.length - 1) / 2;
  if (count === 0) return [bareForm(exact)];
  if (count > MAX_UMLAUT_EXPANSIONS) {
    const digraphs = exact.replace(/[äöü]/g, (letter) => UMLAUT_DIGRAPHS.get(letter) ?? letter);
    return [...new Set([bareForm(exact), bareForm(digraphs)])];
  }
  let variants = [''];
  for (const part of parts) {
    const digraph = UMLAUT_DIGRAPHS.get(part);
    variants =
      digraph === undefined
        ? variants.map((variant) => variant + part)
        : variants.flatMap((variant) => [variant + part, variant + digraph]);
  }
  return [...new Set(variants.map(bareForm))];
}

/** Words between spaces, singular, with the punctuation inside them: `H3.4`, `mid-atlantic`. */
export function spacedWords(name: string): string[] {
  return unaccented(name)
    .split(' ')
    .map((word) => singular(word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')))
    .filter(Boolean);
}

/** Words between spaces and punctuation, singular: `mid`, `atlantic`. */
export function plainWords(name: string): string[] {
  return letterRuns(name).map(singular);
}

/**
 * Fewest single-character insertions, deletions, and replacements that turn one text into the other.
 *
 * @param limit - Where the distance is this or more, the comparison ends early, and the result is some
 * number from the limit up to the distance.
 */
export function editDistance(from: string, to: string, limit = Number.POSITIVE_INFINITY): number {
  const letters = [...from];
  const lengthDifference = Math.abs(letters.length - to.length);
  if (lengthDifference >= limit) return lengthDifference;
  const row = Uint32Array.from({ length: to.length + 1 }, (_, column) => column);
  let distance = to.length;
  for (const [index, letter] of letters.entries()) {
    // A letter that takes two code units is like none of the other text's single ones.
    const code = letter.length === 1 ? letter.charCodeAt(0) : -1;
    let diagonal = index;
    distance = index + 1;
    row[0] = distance;
    let lowest = distance;
    for (let column = 1; column <= to.length; column++) {
      const above = row[column] as number;
      const replaced = code === to.charCodeAt(column - 1) ? diagonal : diagonal + 1;
      distance = Math.min(above + 1, distance + 1, replaced);
      row[column] = distance;
      diagonal = above;
      lowest = Math.min(lowest, distance);
    }
    // No later row holds less than the lowest number of this one.
    if (lowest >= limit) return lowest;
  }
  return distance;
}

/**
 * Makes a quick lower bound of {@link editDistance} from one text: every letter of the longer one that
 * has no counterpart in the other, wherever it stands, costs a change.
 */
function fewestChangesFrom(from: string): (to: string) => number {
  const letters = [...from];
  const counts = new Map<string, number>();
  for (const letter of letters) counts.set(letter, (counts.get(letter) ?? 0) + 1);
  return (to) => {
    const left = new Map(counts);
    let shared = 0;
    for (const letter of to) {
      const count = left.get(letter) ?? 0;
      if (count === 0) continue;
      left.set(letter, count - 1);
      shared += 1;
    }
    return Math.max(letters.length, to.length) - shared;
  };
}

/**
 * The candidates closest to a text by {@link editDistance}, each by the closest of its forms. Of two
 * that are equally close, the earlier one comes first.
 */
export function closest<T>(
  wanted: string,
  candidates: Iterable<T>,
  formsOf: (candidate: T) => readonly string[],
  count: number,
): T[] {
  const fewestChanges = fewestChangesFrom(wanted);
  const best: { readonly candidate: T; readonly distance: number }[] = [];
  for (const candidate of candidates) {
    // Once there are enough, only one closer than the last of them gets in.
    let limit = best[count - 1]?.distance ?? Number.POSITIVE_INFINITY;
    let isCloser = false;
    for (const form of formsOf(candidate)) {
      if (fewestChanges(form) >= limit) continue;
      const distance = editDistance(wanted, form, limit);
      if (distance >= limit) continue;
      limit = distance;
      isCloser = true;
    }
    if (!isCloser) continue;
    const place = best.findLastIndex(({ distance }) => distance <= limit) + 1;
    best.splice(place, 0, { candidate, distance: limit });
    best.length = Math.min(best.length, count);
  }
  return best.map(({ candidate }) => candidate);
}
