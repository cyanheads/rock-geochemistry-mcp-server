/**
 * @fileoverview How an author that a caller types leads to the names on record, over recorded names of
 * both databases with their accents, particles, and slips.
 * @module tests/services/vocabulary/author-matching
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { resolveTerms, type Vocabulary } from '@/services/vocabulary/vocabulary-service.js';
import { flatVocabulary, pathsOf, recordedVocabulary } from '../../helpers/vocabularies.js';

const PETDB = recordedVocabulary('petdb-vocabularies-authors');
const ASTROMAT = recordedVocabulary('astromat-vocabularies-authors');

function authors(input: string, vocabulary: Vocabulary): string[] {
  const { resolved } = resolveTerms('authors', [input], vocabulary);
  return pathsOf(resolved[0]?.nodes ?? []);
}

function refusal(input: string, vocabulary: Vocabulary): McpError {
  try {
    authors(input, vocabulary);
  } catch (error) {
    if (error instanceof McpError) return error;
    throw error;
  }
  throw new Error(`${input} was not refused.`);
}

describe('a family name', () => {
  it('selects everyone who has it', () => {
    expect(authors('Sinton', PETDB)).toEqual(['Sinton, C. W.', 'Sinton, J. M.']);
    expect(authors('sinton', PETDB)).toEqual(['Sinton, C. W.', 'Sinton, J. M.']);
    expect(authors('Smith', PETDB)).toHaveLength(21);
    expect(authors('Wang', ASTROMAT)).toHaveLength(23);
  });

  it('selects no longer name that starts with it', () => {
    expect(authors('Hart', PETDB)).toEqual(['Hart, G.', 'Hart, R.', 'Hart, S. R.', 'Hart, W.']);
    expect(authors('Li', ASTROMAT).every((name) => name.startsWith('Li, '))).toBe(true);
  });

  it('keeps a final s, which is no plural here', () => {
    // Han and Hans are two families.
    expect(authors('Hans', ASTROMAT)).toEqual(['Hans, U.']);
    expect(authors('Han', ASTROMAT)).not.toContain('Hans, U.');
    expect(authors('Jones', PETDB)).toHaveLength(7);
  });

  it('is on record with a stray space, and the request keeps it', () => {
    const { resolved } = resolveTerms('authors', ['Williams, M.'], PETDB);
    expect(resolved[0]?.nodes).toHaveLength(1);
    expect(resolved[0]?.nodes[0].spellings).toEqual([[' Williams, M.'], ['Williams, M.']]);
  });
});

describe('a family name with given names', () => {
  it.each([
    'Sinton, J.',
    'Sinton, J. M.',
    'Sinton, J.M.',
    'Sinton, JM',
    'sinton, j',
    'Sinton, John',
    'Sinton, John M.',
    'J. Sinton',
    'J Sinton',
    'J. M. Sinton',
    'J.M. Sinton',
    'JM Sinton',
    'John Sinton',
    'John M. Sinton',
    'Sinton J',
    'Sinton J.',
    'Sinton JM',
    'Sinton J M',
    ' Sinton ,  J. ',
  ])('is read from %j', (input) => {
    expect(authors(input, PETDB)).toEqual(['Sinton, J. M.']);
  });

  it('selects everyone whose given names start with those', () => {
    expect(authors('Smith, T.', PETDB)).toEqual(['Smith, T.', 'Smith, T. E.', 'Smith, T. L.']);
    expect(authors('T. Smith', PETDB)).toEqual(['Smith, T.', 'Smith, T. E.', 'Smith, T. L.']);
    expect(authors('Clayton, R. N.', ASTROMAT)).toEqual(['Clayton, R. N.']);
    expect(authors('Clayton, R.', ASTROMAT)).toEqual(['Clayton, R.', 'Clayton, R. N.']);
  });

  it.each([
    ['Sinton, W.', 'Sinton, C. W.'],
    ['Smith, K.', 'Smith, D. K.'],
    ['K. Smith', 'Smith, D. K.'],
  ])('reads %j as nobody, and never as the other author %s', (input, other) => {
    // The initial is there, but the given names don't start with it.
    const error = refusal(input, PETDB);
    expect(error.data?.reason).toBe('unknown_term');
    expect(error.data?.field).toBe('authors');
    expect(authors(other, PETDB)).toEqual([other]);
  });

  // PetDB has J.-G. Schilling without his second initial, and one M. Schilling.
  const SCHILLINGS = flatVocabulary(['Schilling, J.', 'Schilling, M.']);

  it.each(['Schilling, J.-G.', 'Schilling, J. G.', 'J.-G. Schilling', 'Schilling JG'])(
    'reads %j without the initial that no record of the family has',
    (input) => {
      expect(authors(input, SCHILLINGS)).toEqual(['Schilling, J.']);
    },
  );

  it('keeps every initial where a record has as many', () => {
    const both = flatVocabulary(['Schilling, J.', 'Schilling, J. G.', 'Schilling, M.']);
    expect(authors('Schilling, J.-G.', both)).toEqual(['Schilling, J. G.']);
    expect(authors('Schilling, J.', both)).toEqual(['Schilling, J.', 'Schilling, J. G.']);
  });

  it('selects nobody by an initial that differs from the one a record has', () => {
    // On record are T., T. E., and T. L.
    const error = refusal('Smith, T. X.', PETDB);
    expect(error.data?.reason).toBe('unknown_term');
  });

  it('ignores an extra initial whatever others of the family have', () => {
    const adams = flatVocabulary(['Adams, D.', 'Adams, M. L.']);
    expect(authors('Adams, D.-Q.', adams)).toEqual(['Adams, D.']);
    const three = flatVocabulary(['Doe, J.', 'Doe, J. A.']);
    expect(authors('Doe, J. A. B.', three)).toEqual(['Doe, J. A.']);
  });

  // Names on record in one database or the other, few enough to see who else could be meant.
  it.each([
    ['Li M', ['Li, M.', 'Lim, L. F.'], 'Li, M.'],
    ['W\u00e4nke H', ['H., W.', 'W\u00e4nke, H.'], 'W\u00e4nke, H.'],
    ['Warren H', ['H., W.', 'Warren, H.'], 'Warren, H.'],
    ['Fisk E', ['Fisk, E.', 'Fiske, R. S.'], 'Fisk, E.'],
    ['Zaitsev A', ['Zaitsev, A.', 'Zaitseva, O.'], 'Zaitsev, A.'],
  ])('reads %j, without its comma, as no other author', (input, names, wanted) => {
    expect(authors(input, flatVocabulary(names))).toEqual([wanted]);
  });

  // The letters of the first also add up to the family name of the second.
  it.each([
    ['H. Wang', ['Wang, H.', 'Hwang, B.'], 'Wang, H.'],
    ['Z Hu', ['Hu, Z.', 'Zhu, B.'], 'Hu, Z.'],
    ['D. A. Wood', ['Wood, D. A.', 'Dawood, Y.'], 'Wood, D. A.'],
    ['DA Wood', ['Wood, D. A.', 'Dawood, Y.'], 'Wood, D. A.'],
    ['Han Yu', ['Yu, H.', 'Hanyu, T.'], 'Yu, H.'],
    ['Po Li', ['Li, P.', 'Poli, S.'], 'Li, P.'],
    ['O. Neill', ['Neill, O.', 'Oneill, H. S. C.'], 'Neill, O.'],
    // A few records have an initial on the wrong side of the comma.
    ['N. Miura', ['Miura, N.', 'N. Miura, Y.'], 'Miura, N.'],
    ['F. L. H. Tissot', ['Tissot, F. L. H.', 'L. H. Tissot, F.'], 'Tissot, F. L. H.'],
  ])('reads %j as the author with that family name', (input, names, wanted) => {
    expect(authors(input, flatVocabulary(names))).toEqual([wanted]);
  });

  it('reads initials that fit nobody of the family as nobody, whatever they add up to', () => {
    const error = refusal('H. Wang', flatVocabulary(['Wang, B.', 'Hwang, B.']));
    expect(error.data?.reason).toBe('unknown_term');
  });

  it.each([
    ['Mc Gee', ['Gee, M. A. M.', 'Mcgee, E. S.'], 'Mcgee, E. S.'],
    ['Da Silva', ['Silva, D.', 'Dasilva, J.'], 'Dasilva, J.'],
    ['O Neill', ['Neill, O.', 'Oneill, H. S. C.'], 'Oneill, H. S. C.'],
    ['Pernet Fisher', ['Fisher, P. C.', 'Pernet-Fisher, J.'], 'Pernet-Fisher, J.'],
    ['Haw Ke', ['Hawke, B. R.', 'Keil, K.'], 'Hawke, B. R.'],
  ])('reads %j as a family name in two words', (input, names, wanted) => {
    expect(authors(input, flatVocabulary(names))).toEqual([wanted]);
  });

  it('selects nobody with other initials', () => {
    const error = refusal('Sinton, K.', PETDB);
    expect(error.data?.reason).toBe('unknown_term');
    expect(error.message).toContain('Sinton, C. W.');
    expect(error.message).toContain('Sinton, J. M.');
  });
});

describe('accents and punctuation', () => {
  it.each([
    ['M\u00fcller', 'typed composed'],
    ['Mu\u0308ller', 'typed decomposed'],
    ['M\u00dcLLER', 'in capitals'],
  ])('%j finds umlaut, plain, and digraph spellings, %s', (input) => {
    expect(authors(input, PETDB)).toEqual([
      'Mueller, P. A.',
      'Mueller, R. D.',
      'Mueller, T.',
      'Muller, M.',
      'Muller, T.',
      'Muller, W.',
      'M\u00fcller, P.',
    ]);
  });

  it('keeps plain Muller and digraph Mueller apart while both match real-umlaut M\u00fcller', () => {
    expect(authors('Muller', PETDB)).toEqual([
      'Muller, M.',
      'Muller, T.',
      'Muller, W.',
      'M\u00fcller, P.',
    ]);
    expect(authors('Mueller', PETDB)).toEqual([
      'Mueller, P. A.',
      'Mueller, R. D.',
      'Mueller, T.',
      'M\u00fcller, P.',
    ]);
  });

  it('expands real umlauts on either side, including NFD records and multi-umlaut surnames', () => {
    const woerner = flatVocabulary(['Woerner, G.', 'Werner, R.']);
    expect(authors('W\u00f6rner', woerner)).toEqual(['Woerner, G.']);

    const waenke = flatVocabulary(['W\u00e4nke, H.', 'Wanke, H.', 'w{a}nke, H.', 'Waenke, H.']);
    expect(authors('W\u00e4nke', waenke)).toEqual([
      'Waenke, H.',
      'Wanke, H.',
      'W\u00e4nke, H.',
      'w{a}nke, H.',
    ]);
    expect(authors('Waenke', waenke)).toEqual(['Waenke, H.', 'W\u00e4nke, H.']);

    // PetDB stores `mu\u0308nker, C.` in NFD alongside `Muenker, C.`.
    const muenker = flatVocabulary(['Muenker, C.', 'mu\u0308nker, C.']);
    expect(authors('M\u00fcnker', muenker)).toEqual(['Muenker, C.', 'mu\u0308nker, C.']);
    expect(authors('Muenker', muenker)).toEqual(['Muenker, C.', 'mu\u0308nker, C.']);

    // Astromat stores all six spellings of Kr\u00e4henb\u00fchl, including mixed `Kraehenbuhl, U.`.
    const kraehenbuehl = flatVocabulary([
      'Kr\u00e4henb\u00fchl, U.',
      'Kraehenbuehl, U.',
      'Kraehenbuhl, U.',
      'Krahenbuhl, U.',
      'Kr\u00e5henb\u00fchl, U.',
      'kr\u0308ahenb\u0308uhl, U.',
    ]);
    expect(authors('Kr\u00e4henb\u00fchl', kraehenbuehl)).toEqual([
      'Kraehenbuehl, U.',
      'Kraehenbuhl, U.',
      'Krahenbuhl, U.',
      'Kr\u00e4henb\u00fchl, U.',
      'Kr\u00e5henb\u00fchl, U.',
      'kr\u0308ahenb\u0308uhl, U.',
    ]);
  });

  it.each([
    ['Fruh-Green', PETDB, ['Fruh-Green, G. L.', 'Fr\u00fch-Green, G.']],
    ['Fr\u00fch\u2013Green', PETDB, ['Fruh-Green, G. L.', 'Fr\u00fch-Green, G.']],
    ['Fruh Green', PETDB, ['Fruh-Green, G. L.', 'Fr\u00fch-Green, G.']],
    ['Gu\u00f0finnsson', PETDB, ['Gudfinnsson, G.', 'Gu\u00f0finnsson, G.']],
    ['Escartin, J.', PETDB, ['Escartin, J.', 'Escart\u00edn, J.']],
    ['Ozkan', PETDB, ['\u00d6zkan, M.']],
    ['Haugbolle', ASTROMAT, ['Haugb\u00f8lle, T.']],
    ['Hassler', ASTROMAT, ['Ha\u00dfler, K.']],
    ['Gopel', ASTROMAT, ['Gopel, C.', 'G\u00f6pel, C.']],
    ['Michel-Levy', ASTROMAT, ['michel-levy, M. C.', 'michel-l\u00e9vy, M. C.']],
  ] as const)('%s finds every way it is recorded', (input, vocabulary, names) => {
    expect(authors(input, vocabulary)).toEqual([...names].toSorted());
  });

  it.each([
    "O'Neill",
    'O\u2019Neill',
    'O\u2018Neill',
    'O\u00b4Neill',
    'O`Neill',
    'ONeill',
    'O Neill',
  ])('%s finds the name whatever stands for its apostrophe', (input) => {
    expect(authors(input, PETDB)).toEqual(['Oneill, H. S. C.']);
    expect(authors(input, ASTROMAT)).toEqual(["o'neill, C.", 'o\u2019neill, H. S. C.']);
  });

  it.each(["O'Neill, H.", 'H. O\u2019Neill', "Hugh O'Neill", "H. St. C. O'Neill"])(
    '%s finds the one with those initials',
    (input) => {
      expect(authors(input, ASTROMAT)).toEqual(['o\u2019neill, H. S. C.']);
    },
  );

  it('leaves out a comma that the record doubles', () => {
    expect(authors('Anders', ASTROMAT)).toEqual(['Anders, E.', 'Anders,, E.']);
    expect(authors('E. Anders', ASTROMAT)).toEqual(['Anders, E.', 'Anders,, E.']);
  });

  it.each([
    ['Bauer', 'Baur', ['Bauer, A.', 'Baur, H.']],
    ['Xu', 'Xue', ['Xu, Y.', 'Xue, Z.']],
    ['Yu', 'Yue', ['Yu, H.', 'Yue, L.']],
    ['Cho', 'Choe', ['Cho, M.', 'Choe, W.']],
    ['Suen', 'Sun', ['Suen, C.', 'Sun, S.']],
    ['Guest', 'Gust', ['Guest, J.', 'Gust, D.']],
  ])('keeps distinct families %s and %s apart', (one, other, names) => {
    const vocabulary = flatVocabulary(names);
    expect(authors(one, vocabulary)).toEqual([names[0]]);
    expect(authors(other, vocabulary)).toEqual([names[1]]);
  });
});

describe('particles, and names of several words', () => {
  it.each([
    ['Van Keken', 'Van Keken, P. E.'],
    ['van Keken, P.', 'Van Keken, P. E.'],
    ['P. van Keken', 'Van Keken, P. E.'],
    ['Peter van Keken', 'Van Keken, P. E.'],
    ['Peter E. van Keken', 'Van Keken, P. E.'],
    ['Le Roex', 'Le Roex, A. P.'],
    ['A. le Roex', 'Le Roex, A. P.'],
    ['Pogge von Strandmann', 'Pogge Von Strandmann, P.'],
    ['P. Pogge von Strandmann', 'Pogge Von Strandmann, P.'],
  ])('%j finds %s', (input, name) => {
    expect(authors(input, PETDB)).toEqual([name]);
  });

  it('finds a name on record in one word and in two', () => {
    expect(authors('De Paolo', PETDB)).toEqual(['De Paolo, D. J.', 'Depaolo, D. J.']);
    expect(authors('DePaolo', PETDB)).toEqual(['De Paolo, D. J.', 'Depaolo, D. J.']);
    expect(authors('D. J. DePaolo', PETDB)).toEqual(['De Paolo, D. J.', 'Depaolo, D. J.']);
    expect(authors('McKay, D.', ASTROMAT)).toEqual(['Mc Kay, D. S.', 'Mckay, D. S.']);
  });

  it('takes the whole of a name of several words before its last word', () => {
    // `Bogaard, P.` is another author.
    expect(authors('van den Bogaard', PETDB)).toEqual(['Van Den Bogaard, P.']);
    expect(authors('Bogaard', PETDB)).toContain('Bogaard, P.');
  });

  it.each(['Hearn', 'Hearn, B. C.', 'B. C. Hearn', 'Hearn, Jr., B. C.', 'B. C. Hearn, Jr.'])(
    '%j finds an author who is on record as Jr.',
    (input) => {
      expect(authors(input, PETDB)).toEqual(['Hearn, Jr., B. C.']);
    },
  );

  it('selects an author with and without the Jr., which is no part of a family name', () => {
    expect(authors('McSween', ASTROMAT)).toEqual([
      'Mcsween Jr, H. Y.',
      'Mcsween Jr., H. Y.',
      'Mcsween, H. Y.',
    ]);
  });
});

describe('more authors than one input may stand for', () => {
  const family = (count: number) =>
    flatVocabulary(
      Array.from(
        { length: count },
        (_, index) => `Li, ${String.fromCharCode(65 + (index % 26))}${index}`,
      ),
    );

  it('are 26', () => {
    expect(authors('Li', family(25))).toHaveLength(25);
    const error = refusal('Li', family(26));
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(error.data?.candidates).toHaveLength(25);
    expect(error.message).toContain('26 names');
  });
});

describe('others with the same family name', () => {
  it('are listed as similar, most values first, five at most', () => {
    const { similar } = resolveTerms('authors', ['Clayton, R. N.'], ASTROMAT);
    expect(similar.map(({ term }) => term).toSorted()).toEqual([
      'Clayton, N.',
      'Clayton, N. R.',
      'Clayton, R.',
    ]);
    const values = similar.map(({ approxValues }) => approxValues);
    expect(values).toEqual(values.toSorted((a, b) => b - a));
    expect(resolveTerms('authors', ['Smith, V.'], PETDB).similar).toHaveLength(5);
  });

  it('are nobody when the family name alone was given', () => {
    expect(resolveTerms('authors', ['Clayton'], ASTROMAT).similar).toEqual([]);
  });

  it('treat umlaut and digraph variants as one family without conflating plain and digraph', () => {
    const withMueller = flatVocabulary(['M\u00fcller, H. W.', 'Mueller, O.', 'Muller, R. A.']);
    expect(
      resolveTerms('authors', ['M\u00fcller, H.'], withMueller).similar.map(({ term }) => term),
    ).toEqual(['Mueller, O.', 'Muller, R. A.']);

    // Astromat selects both `Mueller, O.` and `Müller, O.`, so `Müller, O.` also surfaces `Muller, O.`.
    const astromatDigraph = resolveTerms('authors', ['Mueller, O.'], ASTROMAT).similar.map(
      ({ term }) => term,
    );
    expect(astromatDigraph).toContain('M\u00fcller, M.');
    expect(astromatDigraph).toContain('M\u00fcller, H. W.');
    expect(astromatDigraph).toContain('Muller, O.');

    const petdbUmlaut = resolveTerms('authors', ['M\u00fcller, R.'], PETDB).similar.map(
      ({ term }) => term,
    );
    expect(petdbUmlaut).toContain('M\u00fcller, P.');
    expect(petdbUmlaut).toContain('Muller, T.');

    const petdbDigraph = resolveTerms('authors', ['Mueller, R.'], PETDB).similar.map(
      ({ term }) => term,
    );
    expect(petdbDigraph).toContain('M\u00fcller, P.');
    expect(petdbDigraph).not.toContain('Muller, M.');
    expect(petdbDigraph).not.toContain('Muller, T.');
  });

  it('still rejects a one-letter umlaut family initial rather than matching a two-letter digraph surname', () => {
    const vocabulary = flatVocabulary(['Oe, K.']);
    expect(refusal('\u00d6', vocabulary).data?.reason).toBe('unknown_term');
  });
});

describe('text that is no author', () => {
  it.each(['Zzyzx', '-', ',', "'"])('is refused: %j', (input) => {
    expect(refusal(input, PETDB).data).toMatchObject({ reason: 'unknown_term', field: 'authors' });
  });
});
