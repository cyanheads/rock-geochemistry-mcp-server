/**
 * @fileoverview Matching a search text by its words, for lists that a caller searches rather than
 * names an entry of.
 * @module services/vocabulary/word-test
 */

import { foldDigraphs, unaccented } from './name-folding.js';

/** The word, and what a plural leaves without its ending: `gases` gives `gase` and `gas`. */
function wordForms(word: string): string[] {
  return [
    word,
    word.replace(/(?<=\p{L}{3})(?<!s)s$/u, ''),
    word.replace(/(?<=\p{L}{2}[hsxz])es$/u, ''),
  ];
}

/**
 * A word of up to three characters stands alone, plural or not. A longer one may be part of another.
 * When folding a 4-letter word shortens it to 3 letters (e.g. `zuer` -> `zur`), it still matches at
 * a word start so prefix queries keep working without matching mid-word.
 */
function wordPattern(word: string, wasLong = false): string {
  if (word.length > 3) return word;
  const before = /^\p{L}/u.test(word) ? '(?<!\\p{L})' : '(?<!\\p{N})';
  if (wasLong && word.length === 3) return `${before}${word}`;
  const after = /\p{L}$/u.test(word) ? '(?!\\p{L})' : '(?!\\p{N})';
  return `${before}${word}${word.length === 3 ? '(?:e?s)?' : ''}${after}`;
}

/**
 * Makes the test for texts that hold every word of a query, whatever the order, case, accents, and
 * punctuation. "pyroxene" is found in `CLINOPYROXENE`, while a short word has to stand alone, since
 * "Ni" is in "uranium" and "arc" in "research". A letter ends where a digit begins, so "Sr" is found
 * in `87Sr/86Sr`, and "15" isn't found in 2015.
 *
 * @param options.foldUmlauts - Also fold German `ae`/`oe`/`ue` digraphs to `a`/`o`/`u` in both
 * directions (for laboratories only).
 * @returns A test that nothing passes when the query has no letters or digits.
 */
export function wordTest(
  query: string,
  options?: { readonly foldUmlauts?: boolean },
): (searched: string) => boolean {
  const foldUmlauts = options?.foldUmlauts === true;
  // An apostrophe is part of its word: `Lōʻihi` is written `LOIHI` too.
  const baseFold = (written: string) => unaccented(written).replaceAll("'", '');
  const words = new Set(baseFold(query).match(/[\p{L}\p{N}]+/gu));
  const patterns = [...words].map((word) => {
    const forms = [...new Set(wordForms(word))].map((form) =>
      foldUmlauts ? wordPattern(foldDigraphs(form), form.length > 3) : wordPattern(form),
    );
    return new RegExp([...new Set(forms)].join('|'), 'u');
  });
  return (searched) => {
    const folded = foldUmlauts ? foldDigraphs(baseFold(searched)) : baseFold(searched);
    return patterns.length > 0 && patterns.every((pattern) => pattern.test(folded));
  };
}
