/**
 * @fileoverview The forms that names are compared in: what counts as the same spelling, what only as
 * the same name written loosely, and what stays apart.
 * @module tests/services/vocabulary/name-folding
 */

import { describe, expect, it } from 'vitest';
import {
  bareForm,
  editDistance,
  exactForm,
  foldDigraphs,
  foldedBareForm,
  foldedLooseForm,
  looseForm,
  plainText,
  plainWords,
  spacedWords,
  tidySpaces,
  umlautBareForms,
} from '@/services/vocabulary/name-folding.js';

describe('the exact form', () => {
  it.each([
    ['case', 'East Pacific Rise', 'EAST PACIFIC RISE'],
    ['outer and doubled spaces', '  North   Gorda ', 'NORTH GORDA'],
    ['a no-break space', 'REYKJANES\u00a0FRACTURE ZONE', 'Reykjanes Fracture Zone'],
    ['a line break', 'East Pacific\nRise', 'East Pacific Rise'],
    ['a curly apostrophe', 'Chang\u2019e 5', "CHANG'E 5"],
    ['an acute accent for an apostrophe', 'Chang\u00b4e 5', "CHANG'E 5"],
    ['an okina', 'Hawai\u02bbi', "HAWAI'I"],
    ['a prime', 'D\u2032Orazio', "D'ORAZIO"],
    ['curly quotation marks', '\u201cAllende\u201d', '"ALLENDE"'],
    ['an en dash', 'Mid\u2013Atlantic Ridge', 'MID-ATLANTIC RIDGE'],
    ['an em dash', 'Mid\u2014Atlantic Ridge', 'MID-ATLANTIC RIDGE'],
    ['a hyphen of its own code point', 'GEORG\u2010AUGUST', 'GEORG-AUGUST'],
    ['a no-break hyphen', 'OSIRIS\u2011REx', 'OSIRIS-REX'],
    ['a minus sign', 'Mid\u2212Atlantic Ridge', 'MID-ATLANTIC RIDGE'],
    ['a fraction slash', 'H3\u20444', 'H3/4'],
    ['the two forms of an accent', 'Mu\u0308ller, P.', 'M\u00fcller, P.'],
    ['subscript digits', 'SiO\u2082', 'SiO2'],
    ['a zero-width space', 'East\u200b Pacific Rise', 'EAST PACIFIC RISE'],
    ['a soft hyphen', 'Pa\u00adcific', 'PACIFIC'],
  ])('is the same whatever the %s', (_what, typed, recorded) => {
    expect(exactForm(typed)).toBe(exactForm(recorded));
  });

  it.each([
    ['H3.4', 'H3-4'],
    ['H3-4', 'H3/4'],
    ['Galápagos', 'GALAPAGOS'],
    ['Izu Oshima', 'IZU-OSHIMA'],
    ['ALEUTIAN', 'ALEUTIANS'],
  ])('keeps %s and %s apart', (one, other) => {
    expect(exactForm(one)).not.toBe(exactForm(other));
  });
});

describe('the loose form', () => {
  it.each([
    ['accents, composed', 'Gal\u00e1pagos', 'GALAPAGOS'],
    ['accents, decomposed', 'Gala\u0301pagos', 'GALAPAGOS'],
    ['letters that hold no separate accent', 'Haugb\u00f8lle', 'HAUGBOLLE'],
    ['a sharp s', 'Ha\u00dfler', 'HASSLER'],
    ['punctuation', 'Mid Atlantic Ridge', 'MID-ATLANTIC RIDGE'],
    ['stops', 'BRGM', 'B.R.G.M.'],
    ['an underscore', 'volcanic arc', 'VOLCANIC_ARC'],
    ['a final plural', 'basalts', 'BASALT'],
    ['a plural in -es', 'gneisses', 'GNEISS'],
    ['a plural after an apostrophe', "Angela's Cones", "ANGELA'S CONE"],
  ])('is the same whatever the %s', (_what, typed, recorded) => {
    expect(looseForm(typed)).toBe(looseForm(recorded));
  });

  it('keeps a double s, which is no plural', () => {
    expect(looseForm('GNEISS')).toBe('gneiss');
  });

  it('keeps the s of a two-letter symbol', () => {
    expect(looseForm('Os')).toBe('os');
  });

  it('drops the plural of the last word only', () => {
    expect(looseForm('ANGELAS CONES')).toBe('angelascone');
  });

  it.each(['', '  ', '-', '>', '?!'])('is empty for %j', (text) => {
    expect(looseForm(text)).toBe('');
  });
});

describe('the other forms', () => {
  it('tidies spaces and nothing else', () => {
    expect(tidySpaces(' WILLIAMS,\u00a0 M\u2019. ')).toBe('WILLIAMS, M\u2019.');
  });

  it('gives plain text that keeps case, accents, and punctuation', () => {
    expect(plainText(' \u2078\u2077Sr/\u2078\u2076Sr \u2013 M\u00fcller\u2019s ')).toBe(
      "87Sr/86Sr - M\u00fcller's",
    );
  });

  it('gives letters and digits alone, plural kept', () => {
    expect(bareForm("O'Neill, H. S. C.")).toBe('oneillhsc');
    expect(bareForm('SAINT PAULS')).toBe('saintpauls');
  });

  it('gives words with the punctuation inside them, or without', () => {
    expect(spacedWords('H3.4 (Mid-Atlantic) basalts')).toEqual(['h3.4', 'mid-atlantic', 'basalt']);
    expect(plainWords('H3.4 (Mid-Atlantic) basalts')).toEqual([
      'h3',
      '4',
      'mid',
      'atlantic',
      'basalt',
    ]);
  });
});

describe('the edit distance', () => {
  it.each([
    ['', '', 0],
    ['', 'abc', 3],
    ['abc', '', 3],
    ['basalt', 'basalt', 0],
    ['bassalt', 'basalt', 1],
    ['kitten', 'sitting', 3],
    ['neodynium', 'neodymium', 1],
    ['ab', 'ba', 2],
  ])('from %j to %j is %i', (from, to, distance) => {
    expect(editDistance(from, to)).toBe(distance);
    expect(editDistance(to, from)).toBe(distance);
  });
});

describe('umlaut and digraph folding', () => {
  it('folds ae, oe, and ue to their base vowels without touching other vowel pairs', () => {
    expect(foldDigraphs('goettingen')).toBe('gottingen');
    expect(foldDigraphs('zuerich')).toBe('zurich');
    expect(foldDigraphs('universitaet')).toBe('universitat');
    expect(foldDigraphs('freiberg')).toBe('freiberg');
    expect(foldDigraphs('kiel')).toBe('kiel');
  });

  it('folds bare and loose forms per word without fusing across word boundaries', () => {
    expect(foldedBareForm('ETH Z\u00fcrich')).toBe(foldedBareForm('ETH Zuerich'));
    expect(foldedBareForm('UCLA Earth')).toBe('uclaearth');
    expect(foldedLooseForm('Universitaets')).toBe('universitat');
  });

  it('expands each real umlaut to plain and digraph forms while keeping plain vowels fixed', () => {
    expect(umlautBareForms('W\u00f6rner')).toEqual(['worner', 'woerner']);
    expect(umlautBareForms('Mu\u0308nker')).toEqual(['munker', 'muenker']);
    expect(umlautBareForms('M\u00dcNKER')).toEqual(['munker', 'muenker']);
    expect(umlautBareForms('Kr\u00e4henb\u00fchl')).toEqual([
      'krahenbuhl',
      'krahenbuehl',
      'kraehenbuhl',
      'kraehenbuehl',
    ]);
    expect(umlautBareForms('Kr\u00e5henb\u00fchl')).toEqual(['krahenbuhl', 'krahenbuehl']);
    expect(umlautBareForms('kr\u0308ahenb\u0308uhl')).toEqual(['krahenbuhl']);
    expect(umlautBareForms('Bauer')).toEqual(['bauer']);
    expect(umlautBareForms('Baur')).toEqual(['baur']);
    // Bounds pathological inputs with many umlauts to all-plain + all-digraph.
    expect(umlautBareForms('\u00e4\u00f6\u00fc\u00e4\u00f6')).toEqual(['aouao', 'aeoeueaeoe']);
  });
});
