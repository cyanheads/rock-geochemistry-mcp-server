/**
 * @fileoverview Matches authors by family name and initials. The vocabulary writes them
 * `Christie, D. M.`; callers write a family name alone, or given names on either side of it. Pure.
 * @module services/vocabulary/author-matching
 */

import { bareForm, plainText, plainWords, umlautBareForms } from './name-folding.js';
import { type IndexedNode, matched, type TermMatch } from './term-matching.js';

/** Most authors one input may stand for. */
const MAX_AUTHORS = 25;

interface AuthorName {
  readonly family: string;
  /** Given names or initials in order, lowercase. */
  readonly given: readonly string[];
}

/** An author on record, with every bare spelling of their family name across real umlauts. */
interface RecordedAuthor {
  readonly families: readonly string[];
  /** Given names or initials in order, lowercase. */
  readonly given: readonly string[];
  /** Whether the family name is recorded as several words, as in `Fruh-Green`. */
  readonly isCompound: boolean;
}

/** `Jr.` and `III` stand on either side of the comma, and one author is on record with and without. */
const GENERATION = /(?<=[\s,])(?:jr|sr|i{2,3}|iv)\b\.?/gi;

/** `J.-P.`, `J P`, and `JP` are two initials, and `Jane` is one name. */
function givenNames(text: string): string[] {
  return (plainText(text).match(/\p{L}+/gu) ?? [])
    .flatMap((name) => (/^\p{Lu}{2,3}$/u.test(name) ? [...name] : [name]))
    .map(bareForm);
}

function parseAuthor(name: string): AuthorName {
  const [family = '', ...given] = plainText(name).replace(GENERATION, '').split(',');
  return { family: family.trim(), given: givenNames(given.join(' ')) };
}

function readRecorded(name: string): RecordedAuthor {
  const { family, given } = parseAuthor(name);
  return { families: umlautBareForms(family), given, isCompound: plainWords(family).length > 1 };
}

const recordedAuthors = new WeakMap<IndexedNode, RecordedAuthor>();

/** An author on record, taken apart once for as long as the vocabulary is kept. */
function authorOf(node: IndexedNode): RecordedAuthor {
  const known = recordedAuthors.get(node);
  if (known) return known;
  const author = readRecorded(node.name);
  recordedAuthors.set(node, author);
  return author;
}

/**
 * Every way to read the input. Without a comma, initials at its end belong to the family name before
 * them, as in `Doe J`; else the family name is all of it, or its last words.
 */
function readings(input: string): AuthorName[] {
  if (input.includes(',')) return [parseAuthor(input)];
  const words = plainText(input).replace(GENERATION, '').trim().split(' ');
  const familyFirst = (initial: RegExp): AuthorName[] => {
    const start = words.findLastIndex((word) => !initial.test(word)) + 1;
    if (start === 0 || start === words.length) return [];
    return [
      { family: words.slice(0, start).join(' '), given: givenNames(words.slice(start).join(' ')) },
    ];
  };
  const single = familyFirst(/^\p{L}\.?(?:-?\p{L}\.)*$/u);
  if (single.length > 0) return single;
  // `PH` is two initials after a name, and can also be a name in an input that is all capitals.
  return [
    ...familyFirst(/^\p{Lu}{2,3}$/u),
    ...words.map((_, start) => ({
      family: words.slice(start).join(' '),
      given: givenNames(words.slice(0, start).join(' ')),
    })),
  ];
}

/** Whether given names agree as far as both go. `J.` and `Jane` agree. */
function agree(one: readonly string[], other: readonly string[]): boolean {
  return one.every((name, position) => {
    const match = other[position];
    return match === undefined || match.startsWith(name) || name.startsWith(match);
  });
}

/** First words that people write apart from a family name recorded as one word: "Mc Gee", "O Neill". */
const PARTICLE = /^(?:[Dd][aeiu]|[Ll][ae]|[Mm]a?c|[Oo]|[Vv][ao]n)$/;

const INITIAL = /^\p{L}\.?$/u;

interface Candidate<Key> {
  readonly author: RecordedAuthor;
  readonly key: Key;
}

/**
 * Those of a family whose given names start as the wanted ones do. Where nobody has as many, `J.`
 * stands for `J.-G.`, unless a `J. A.` on record tells such authors apart.
 */
function withGivenNames<Key>(
  given: readonly string[],
  relatives: readonly Candidate<Key>[],
): readonly Candidate<Key>[] {
  const alike = relatives.filter(({ author }) => agree(given, author.given));
  const full = alike.filter(({ author }) => author.given.length >= given.length);
  if (full.length > 0) return full;
  return alike.filter(({ author }) =>
    relatives.every(
      (other) =>
        other.author.given.length <= author.given.length ||
        !agree(author.given, other.author.given),
    ),
  );
}

/**
 * The authors that the first fitting reading of the input leads to. "H. Wang" is `Wang, H.` before it
 * is `Hwang` or a misplaced `H. Wang, B.`: a family name that begins with an initial, or that is
 * recorded in fewer words, counts only where nothing else fits.
 */
function findAuthors<Key>(
  input: string,
  authors: readonly Candidate<Key>[],
): { readonly found: readonly Candidate<Key>[]; readonly isFamilyKnown: boolean } {
  let isFamilyKnown = false;
  let joined: readonly Candidate<Key>[] = [];
  for (const { family, given } of readings(input)) {
    // One author is on record with and without the accent, and as `Oneill` for "O'Neill".
    const wanted = umlautBareForms(family);
    // A few records have an initial for a family name; check the plain bare length so `Ö` stays 1.
    if ((wanted[0]?.length ?? 0) < 2) continue;
    const relatives = authors.filter(({ author }) =>
      author.families.some((recorded) => wanted.includes(recorded)),
    );
    if (relatives.length === 0) continue;
    const found = withGivenNames(given, relatives);
    const [first = '', ...others] = family.split(' ');
    const isJoined =
      others.length > 0 &&
      !PARTICLE.test(first) &&
      (INITIAL.test(first) || !relatives.some(({ author }) => author.isCompound));
    if (isJoined) {
      if (joined.length === 0) joined = found;
      continue;
    }
    isFamilyKnown = true;
    if (found.length > 0) return { found, isFamilyKnown };
  }
  return { found: isFamilyKnown ? [] : joined, isFamilyKnown };
}

/**
 * Authors with the family name, and with given names that start as the input's do.
 *
 * @returns `ambiguous` for more than 25 authors, `none` when only the given names fit nobody, and
 * `undefined` when no reading of the input has the family name of an author.
 */
export function matchAuthor(input: string, index: readonly IndexedNode[]): TermMatch | undefined {
  const authors = index.map((node) => ({ author: authorOf(node), key: node }));
  const { found, isFamilyKnown } = findAuthors(input, authors);
  const nodes = found.map(({ key }) => key);
  return (
    matched(nodes, nodes.length <= MAX_AUTHORS) ?? (isFamilyKnown ? { outcome: 'none' } : undefined)
  );
}

/** Those of the names on record that {@link matchAuthor} reads the input as, however many. */
export function authorsNamed(input: string, names: readonly string[]): ReadonlySet<string> {
  const authors = names.map((name) => ({ author: readRecorded(name), key: name }));
  return new Set(findAuthors(input, authors).found.map(({ key }) => key));
}

/** Every bare spelling of an author's family name across real umlauts. */
export function familyForms(node: IndexedNode): readonly string[] {
  return authorOf(node).families;
}

/**
 * Family forms covered by an author input and its selected nodes, so `similar_not_included` groups
 * umlaut and digraph variants without conflating plain vowels with digraphs.
 */
export function matchedAuthorFamilies(
  input: string,
  selected: readonly IndexedNode[],
): ReadonlySet<string> {
  const families = new Set(selected.flatMap(familyForms));
  for (const { family } of readings(input)) {
    const forms = umlautBareForms(family);
    if (forms.some((form) => families.has(form))) {
      for (const form of forms) families.add(form);
    }
  }
  return families;
}
