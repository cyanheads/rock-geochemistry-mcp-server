/**
 * @fileoverview When one analysis repeats another. Each condition of the design is met alone, then
 * missed by the least that misses it. The values are made up; `recorded-analyses.test.ts` runs the
 * same marks over the recorded analyses of one lunar basalt.
 * @module tests/services/measurements/reprints
 */

import { describe, expect, it } from 'vitest';
import { findReprints, type ReprintCandidate } from '@/services/measurements/reprints.js';
import { convertUnit } from '@/services/measurements/values.js';
import { measurement } from '../../helpers/builders.js';

/** Reported text, or text with its unit, or with its deviation as well. */
type Value = string | readonly [text: string, unit: string, deviation?: string];

/** One analysis of sample S as a paper of this number and year prints it. */
function analysis(
  id: string,
  paper: number,
  year: number | undefined,
  values: Readonly<Record<string, Value>>,
  overrides: Partial<ReprintCandidate> = {},
): ReprintCandidate {
  return {
    analysisId: id,
    publication: { citationNumber: paper, code: `P${paper}`, ...(year !== undefined && { year }) },
    sample: { id: 'S' },
    substance: 'rock',
    measurements: Object.entries(values).map(([code, value]) => {
      const [text, reportedUnit, deviation] = typeof value === 'string' ? [value, 'wt%'] : value;
      const converted = convertUnit(code, Number(text.replaceAll(',', '')), reportedUnit);
      return measurement(code, converted.value, {
        reportedUnit,
        reportedValue: text,
        unit: converted.unit,
        ...(deviation !== undefined && { deviation }),
      });
    }),
    ...overrides,
  };
}

/** Originals by reprint. */
async function marksOf(
  analyses: readonly ReprintCandidate[],
  requested?: readonly string[],
): Promise<Record<string, string>> {
  const marks = [...(await findReprints(analyses, requested))];
  return Object.fromEntries(marks.map(([reprint, { original }]) => [reprint, original]));
}

/** What a reprint has that its original holds already. */
async function repeatedBy(id: string, analyses: readonly ReprintCandidate[]): Promise<string[]> {
  const marks = await findReprints(analyses);
  return [...(marks.get(id)?.repeated ?? [])].toSorted();
}

const THREE = { SiO2: '45.1', TiO2: '1.63', MgO: '11.2' };
const TEN = {
  ...THREE,
  Al2O3: '8.7',
  FeOT: '22.5',
  CaO: '9.4',
  Na2O: '0.26',
  K2O: '0.03',
  P2O5: '0.07',
  MnO: '0.29',
};
const { MnO: _mno, ...NINE } = TEN;

describe('condition 1: one sample, one substance, and two papers', () => {
  const original = analysis('a', 1, 1972, THREE);

  it('is met by a later paper', async () => {
    expect(await marksOf([original, analysis('b', 2, 1973, THREE)])).toEqual({ b: 'a' });
  });

  it.each([
    ['the same paper', analysis('b', 1, 1972, THREE)],
    ['another sample', analysis('b', 2, 1973, THREE, { sample: { id: 'T' } })],
    ['another substance', analysis('b', 2, 1973, THREE, { substance: 'OLIVINE' })],
  ])('is missed by %s', async (_what, other) => {
    expect(await marksOf([original, other])).toEqual({});
  });

  it('is missed without a sample ID, since a key made from the paper is no evidence', async () => {
    const nameless = [1, 2].map((paper) =>
      analysis(`n${paper}`, paper, 1970 + paper, THREE, { sample: {} }),
    );
    expect(await marksOf(nameless)).toEqual({});
  });

  it('is missed by an analysis without a paper', async () => {
    const { publication: _paper, ...without } = analysis('b', 2, 1973, THREE);
    expect(await marksOf([original, without])).toEqual({});
  });
});

describe('condition 2: everything shared agrees', () => {
  const pair = (one: Record<string, Value>, other: Record<string, Value>) =>
    marksOf([
      analysis('a', 1, 1972, { ...THREE, ...one }),
      analysis('b', 2, 1973, { ...THREE, ...other }),
    ]);

  it.each<[string, Value, Value]>([
    ['the same text', '0.26', '0.26'],
    ['one more decimal place', '0.26', '0.261'],
    ['one fewer', '0.261', '0.26'],
    ['a zero added', '45', '45.0'],
    ['no decimals against one', '45', '45.4'],
    ['an exponent', '0.0012', '1.2e-3'],
    ['another unit', '0.23', ['2300', 'ppm']],
    ['another unit with more digits', '0.23', ['2340', 'ppm']],
    ['zero', '0', '0'],
    ['a minus sign', '-3.5', '-3.52'],
  ])('at the smaller number of decimal places: %s', async (_what, one, other) => {
    expect(await pair({ X: one }, { X: other })).toEqual({ b: 'a' });
  });

  it.each<[string, Value, Value]>([
    ['the last place differs', '0.26', '0.27'],
    ['the third place rounds away', '0.26', '0.266'],
    ['equal places differ by one', '0.261', '0.262'],
    ['a whole number is one off', '45', '46'],
    ['another unit disagrees', '0.23', ['2360', 'ppm']],
    ['the sign differs', '3.5', '-3.5'],
    ['a factor of ten', '13', '1.3'],
  ])('and is missed when %s', async (_what, one, other) => {
    expect(await pair({ X: one }, { X: other })).toEqual({});
  });

  it('compares a variable within one unit only', async () => {
    // Read as percent by weight and as percent by moles, the two numbers say nothing of each other.
    expect(await pair({ X: ['5', 'mol%'] }, { X: ['9', 'wt%'] })).toEqual({ b: 'a' });
  });

  it('allows one difference among ten shared variables', async () => {
    const later = { ...TEN, K2O: '3.0' };
    expect(await marksOf([analysis('a', 1, 1972, TEN), analysis('b', 2, 1973, later)])).toEqual({
      b: 'a',
    });
  });

  it('allows none among nine', async () => {
    const later = { ...NINE, K2O: '3.0' };
    expect(await marksOf([analysis('a', 1, 1972, NINE), analysis('b', 2, 1973, later)])).toEqual(
      {},
    );
  });

  it('counts the shared variables, not all of them', async () => {
    // Ten in each, and nine in both.
    const later = { ...NINE, K2O: '3.0', NiO: '0.01' };
    expect(await marksOf([analysis('a', 1, 1972, TEN), analysis('b', 2, 1973, later)])).toEqual({});
  });

  it('allows no second difference, however many are shared', async () => {
    const later = { ...TEN, K2O: '3.0', P2O5: '0.7' };
    expect(await marksOf([analysis('a', 1, 1972, TEN), analysis('b', 2, 1973, later)])).toEqual({});
  });
});

describe('condition 3: more than chance', () => {
  const pair = (one: Record<string, Value>, other: Record<string, Value>) =>
    marksOf([analysis('a', 1, 1972, one), analysis('b', 2, 1973, other)]);

  it('is met by three shared variables, and not by two', async () => {
    expect(await pair(THREE, THREE)).toEqual({ b: 'a' });
    expect(await pair({ SiO2: '45.1', MgO: '11.2' }, { SiO2: '45.1', MgO: '11.2' })).toEqual({});
    // Three variables each, two of them shared.
    expect(await pair(THREE, { SiO2: '45.1', TiO2: '1.63', CaO: '9.4' })).toEqual({});
  });

  it('is not met by one value that three laboratories could each find', async () => {
    const laboratories = [1, 2, 3].map((paper) =>
      analysis(`l${paper}`, paper, 1970 + paper, { MnO: '0.29' }),
    );
    expect(await marksOf(laboratories)).toEqual({});
  });

  it.each<[string, Value, Value]>([
    ['in a ratio', '0.70338', '0.70338'],
    ['with a digit more in one', '0.703381', '0.70338'],
    ['in a whole number', '18747', '18747'],
    ['with a thousands separator', '187,468', '187468'],
    ['after leading zeros', '0.0012345', '0.0012345'],
    ['with zeros after the point', '10.000', '10.000'],
    ['with an exponent', '1.2345e-4', '1.2345e-4'],
  ])('is met by five significant digits %s', async (_what, one, other) => {
    expect(await pair({ X: one }, { X: other })).toEqual({ b: 'a' });
  });

  it.each<[string, Value, Value]>([
    ['both have four', '0.7033', '0.7033'],
    ['one has four', '0.70331', '0.7033'],
    ['the zeros before the first digit are counted', '0.00012', '0.00012'],
    ['the zeros only hold the place of a whole number', '10000', '10000'],
  ])('is not met when %s', async (_what, one, other) => {
    expect(await pair({ X: one }, { X: other })).toEqual({});
  });

  it('is met by an equal deviation', async () => {
    const value: Value = ['5.1', 'ppm', '0.02'];
    expect(await pair({ La: value }, { La: value })).toEqual({ b: 'a' });
    expect(await pair({ La: value }, { La: ['5.1', 'ppm', '0.03'] })).toEqual({});
    expect(await pair({ La: value }, { La: ['5.1', 'ppm'] })).toEqual({});
  });

  it('is met by a deviation equal on one variable of two, when both agree', async () => {
    const one = { La: ['5.1', 'ppm', '0.02'], Ce: ['12.4', 'ppm', '0.1'] } as const;
    expect(await pair(one, { ...one, Ce: ['12.4', 'ppm', '0.5'] })).toEqual({ b: 'a' });
  });

  it('is not met by equal deviations of values that differ', async () => {
    expect(await pair({ La: ['5.1', 'ppm', '0.02'] }, { La: ['6.1', 'ppm', '0.02'] })).toEqual({});
  });

  it('does not make up for a difference', async () => {
    // Five digits in one variable, and another that disagrees.
    expect(await pair({ X: '0.70338', MgO: '11.2' }, { X: '0.70338', MgO: '9.2' })).toEqual({});
  });
});

describe('several analyses of one sample', () => {
  it('stay apart when one paper printed them alike', async () => {
    const grains = ['g1', 'g2', 'g3'].map((id) => analysis(id, 1, 1990, TEN));
    expect(await marksOf(grains)).toEqual({});
  });

  it('each absorb one from each later paper', async () => {
    const grains = ['g1', 'g2', 'g3'].map((id) => analysis(id, 1, 1990, TEN));
    const reprints = ['r1', 'r2', 'r3', 'r4'].map((id) => analysis(id, 2, 1995, TEN));
    // Three have an original each. The fourth has none left, and counts.
    expect(await marksOf([...grains, ...reprints])).toEqual({ r1: 'g1', r2: 'g2', r3: 'g3' });
  });

  it('absorb one from each of two papers', async () => {
    const analyses = [
      analysis('a', 1, 1972, TEN),
      analysis('b', 2, 1973, TEN),
      analysis('c', 3, 1974, TEN),
    ];
    expect(await marksOf(analyses)).toEqual({ b: 'a', c: 'a' });
  });

  it('are compared with originals, never with a reprint', async () => {
    const extra = { La: ['5.1', 'ppm'], Ce: ['12.4', 'ppm'], Nd: ['8.8', 'ppm'] } as const;
    const original = analysis('a', 1, 1972, THREE);
    const reprint = analysis('b', 2, 1973, { ...THREE, ...extra });
    // It repeats the reprint and through it the original.
    const whole = analysis('c', 3, 1974, { ...THREE, ...extra });
    expect(await marksOf([original, reprint, whole])).toEqual({ b: 'a', c: 'a' });
    // It shares nothing with the original, so there is no original to repeat.
    expect(await marksOf([original, reprint, analysis('c', 3, 1974, extra)])).toEqual({ b: 'a' });
  });
});

describe('the original', () => {
  it('is the earlier by year, then by paper, then by analysis', async () => {
    expect(await marksOf([analysis('a', 1, 1980, THREE), analysis('b', 2, 1972, THREE)])).toEqual({
      a: 'b',
    });
    expect(await marksOf([analysis('a', 7, 1972, THREE), analysis('b', 3, 1972, THREE)])).toEqual({
      a: 'b',
    });
    const alike = [
      analysis('g2', 1, 1972, THREE),
      analysis('g1', 1, 1972, THREE),
      analysis('r', 2, 1973, THREE),
    ];
    expect(await marksOf(alike)).toEqual({ r: 'g1' });
  });

  it('has a year, where the other paper has none', async () => {
    expect(
      await marksOf([analysis('a', 1, undefined, THREE), analysis('b', 2, 1972, THREE)]),
    ).toEqual({
      a: 'b',
    });
  });

  it('is the lower number of two papers without a year', async () => {
    const undated = [analysis('a', 5, undefined, THREE), analysis('b', 4, undefined, THREE)];
    expect(await marksOf(undated)).toEqual({ a: 'b' });
  });

  it('is the same whatever the order of the input', async () => {
    const analyses = [
      analysis('a', 1, 1972, TEN),
      analysis('b', 2, 1973, { ...TEN, Rb: ['0.6', 'ppm'] }),
      analysis('c', 3, 1973, THREE),
      analysis('d', 4, undefined, { ...TEN, K2O: '3.0' }),
      analysis('e', 1, 1972, TEN),
      analysis('f', 5, 1980, { SiO2: '51.0', TiO2: '1.63', MgO: '11.2' }),
    ];
    const expected = { b: 'a', c: 'a', d: 'a' };
    expect(await marksOf(analyses)).toEqual(expected);
    expect(await marksOf(analyses.toReversed())).toEqual(expected);
    const [first, second, ...others] = analyses;
    if (!first || !second) throw new Error('Six analyses.');
    expect(await marksOf([...others, second, first])).toEqual(expected);
  });
});

describe('what a reprint repeats', () => {
  it('is every variable it shares, also the one that differs', async () => {
    const analyses = [
      analysis('a', 1, 1972, TEN),
      analysis('b', 2, 1973, { ...TEN, K2O: '3.0', Rb: ['0.6', 'ppm'] }),
    ];
    // Rubidium is new, so it counts.
    expect(await repeatedBy('b', analyses)).toEqual(Object.keys(TEN).toSorted());
  });

  it('is also what an earlier reprint added alike', async () => {
    const analyses = [
      analysis('a', 1, 1972, THREE),
      analysis('b', 2, 1973, { ...THREE, Rb: ['0.6', 'ppm'] }),
      analysis('c', 3, 1974, { ...THREE, Rb: ['0.61', 'ppm'], Sr: ['90', 'ppm'] }),
    ];
    expect(await repeatedBy('b', analyses)).toEqual(['MgO', 'SiO2', 'TiO2']);
    expect(await repeatedBy('c', analyses)).toEqual(['MgO', 'Rb', 'SiO2', 'TiO2']);
  });

  it('is not what an earlier reprint added with another value', async () => {
    const analyses = [
      analysis('a', 1, 1972, THREE),
      analysis('b', 2, 1973, { ...THREE, Rb: ['0.6', 'ppm'] }),
      analysis('c', 3, 1974, { ...THREE, Rb: ['0.9', 'ppm'] }),
    ];
    expect(await repeatedBy('c', analyses)).toEqual(['MgO', 'SiO2', 'TiO2']);
  });
});

describe('the variables a call asks for', () => {
  const original = analysis('a', 1, 1972, TEN);
  const misprint = analysis('b', 2, 1973, { ...TEN, K2O: '3.0', Rb: ['0.6', 'ppm'] });

  it('leave out no reprint that shares one, whether or not it agrees on it', async () => {
    expect(await marksOf([original, misprint], ['MgO'])).toEqual({ b: 'a' });
    expect(await marksOf([original, misprint], ['K2O'])).toEqual({ b: 'a' });
    expect(await marksOf([original, misprint], ['Rb', 'K2O'])).toEqual({ b: 'a' });
  });

  it('make a comparison needless when the two share none of them', async () => {
    expect(await marksOf([original, misprint], ['Rb'])).toEqual({});
    expect(await marksOf([original, misprint], ['Sr'])).toEqual({});
  });
});

describe('values set aside', () => {
  it('are no evidence for a reprint or against it', async () => {
    const unread = {
      ...measurement('K2O', 0, { reportedValue: 'nd' }),
      problem: 'not_a_number',
      value: null,
    } as const;
    const withUnread = (candidate: ReprintCandidate): ReprintCandidate => ({
      ...candidate,
      measurements: [...candidate.measurements, unread],
    });
    const two = { SiO2: '45.1', MgO: '11.2' };
    expect(
      await marksOf([
        withUnread(analysis('a', 1, 1972, two)),
        withUnread(analysis('b', 2, 1973, two)),
      ]),
    ).toEqual({});
    expect(
      await marksOf([analysis('a', 1, 1972, TEN), withUnread(analysis('b', 2, 1973, THREE))]),
    ).toEqual({ b: 'a' });
  });
});
