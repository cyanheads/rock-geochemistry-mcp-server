/**
 * @fileoverview The forms that names are compared in: what counts as the same spelling, what only as
 * the same name written loosely, and what stays apart.
 * @module tests/services/vocabulary/name-folding
 */

import { describe, expect, it } from 'vitest';
import { decodeEntities } from '@/services/earthchem/decode-markup.js';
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

describe('HTML character references in plainText (#42)', () => {
  it('characterizes bare ampersands, literal angle brackets, tags, and LaTeX braces staying intact', () => {
    expect(plainText('P&V')).toBe('P&V');
    expect(plainText('TEXAS A&M UNIVERSITY')).toBe('TEXAS A&M UNIVERSITY');
    expect(plainText('LUNAR > Soil: <1 MM')).toBe('LUNAR > Soil: <1 MM');
    expect(plainText('borgstr{o}m, L. H.')).toBe('borgstr{o}m, L. H.');
    expect(plainText('H<SUB>2</SUB>O')).toBe('H<SUB>2</SUB>O');
  });

  it.each([
    ['decimal author entity', 'del&#317;angelo, L. N.', 'del\u013dangelo, L. N.'],
    ['hex author entity', 'del&#x13d;angelo, L. N.', 'del\u013dangelo, L. N.'],
    ['uppercase LT entity', '24149#&LT;20UM', '24149#<20UM'],
    ['uppercase GT entity', '65500,4#&GT;150UM', '65500,4#>150UM'],
    [
      'named amp/apos/quot/nbsp',
      'A&AMP;B &apos;C&apos; &QUOT;D&QUOT; E&nbsp;F',
      'A&B \'C\' "D" E F',
    ],
    ['numeric curly apostrophe and en dash', 'O&#8217;Neill &#8211; 1', "O'Neill - 1"],
    ['numeric subscript digit', 'SiO&#8322;', 'SiO2'],
    ['fullwidth + entity combination', '２４１４９#&lt;20um', '24149#<20UM'],
  ])('matches decoded and raw forms for %s', (_what, raw, decoded) => {
    expect(exactForm(raw)).toBe(exactForm(decoded));
    expect(looseForm(raw)).toBe(looseForm(decoded));
  });

  it('decodes character references once and keeps invalid or non-entity markup literal', () => {
    expect(plainText('&amp;lt;')).toBe('&lt;');
    expect(plainText('&#0; &#xd800; &#x110000; &#9999999; &unknown;')).toBe(
      '&#0; &#xd800; &#x110000; &#9999999; &unknown;',
    );
  });

  it('scales linearly across 64x span (5k to 320k) on worst-case entity and line-break shapes', {
    timeout: 0,
  }, () => {
    const shapes: readonly (readonly [string, (n: number) => string])[] = [
      ['bare-amp', (n) => '&'.repeat(n)],
      ['open-amp', (n) => '&amp'.repeat(Math.ceil(n / 4)).slice(0, n)],
      ['open-dec', (n) => '&#123456'.repeat(Math.ceil(n / 8)).slice(0, n)],
      ['open-hex', (n) => '&#x1a2b3c'.repeat(Math.ceil(n / 9)).slice(0, n)],
      ['entity-newline', (n) => `${'&amp; x'.repeat(n)}\ny`],
      ['crlf-spaces', (n) => '  \r\n'.repeat(n)],
    ];

    function measureUs(run: () => void): number {
      const start = process.threadCpuUsage();
      run();
      const delta = process.threadCpuUsage(start);
      return delta.user + delta.system;
    }

    function medianUs(run: () => void, samples = 5): number {
      const results = Array.from({ length: samples }, () => measureUs(run)).toSorted(
        (a, b) => a - b,
      );
      return results[Math.floor(results.length / 2)] ?? 0;
    }

    const BASE = 5_000;
    const SIZES = [10_000, 20_000, 40_000, 80_000, 160_000, 320_000] as const;

    for (const [fnName, fn] of [
      ['decodeEntities', decodeEntities],
      ['plainText', plainText],
    ] as const) {
      for (const [shapeName, make] of shapes) {
        const small = make(BASE);
        const full = make(SIZES.at(-1) as number);
        // Warm up JIT/regex compilation for this function and shape.
        fn(small);
        fn(full);

        const baseProbeUs = measureUs(() => fn(small));
        const baseReps =
          baseProbeUs < 1_000 ? Math.min(40, Math.ceil(2_000 / Math.max(1, baseProbeUs))) : 1;

        let slowestBaseUs = 0;
        let lastSizeUs = 0;
        for (const size of SIZES) {
          const input = size === SIZES.at(-1) ? full : make(size);
          const baseUs =
            medianUs(() => {
              for (let i = 0; i < baseReps; i++) fn(small);
            }) / baseReps;
          if (baseUs > slowestBaseUs) slowestBaseUs = baseUs;

          const sizeProbeUs = measureUs(() => fn(input));
          const sizeReps =
            sizeProbeUs < 1_000 ? Math.min(20, Math.ceil(2_000 / Math.max(1, sizeProbeUs))) : 1;
          lastSizeUs =
            medianUs(() => {
              for (let i = 0; i < sizeReps; i++) fn(input);
            }) / sizeReps;
        }

        const spanRatio = lastSizeUs / Math.max(1, slowestBaseUs);
        // For O(n), 64x span (5k -> 320k) scales ~64x; for O(n^2), it would scale ~4096x.
        expect(spanRatio, `${fnName} ${shapeName} 64x span ratio`).toBeLessThan(256);
      }
    }
  });
});
