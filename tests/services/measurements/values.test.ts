/**
 * @fileoverview Reported text to numbers, and recorded units to one fixed unit per variable. The
 * conversions are worked by hand from the meaning of each unit.
 * @module tests/services/measurements/values
 */

import { describe, expect, it } from 'vitest';
import { analysisRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import {
  convertUnit,
  mergeEqualRepeats,
  readMeasurements,
  readNumber,
  withoutPlaceholder,
} from '@/services/measurements/values.js';
import { measurement } from '../../helpers/builders.js';
import { recorded } from '../../helpers/recorded.js';

/** Names a value by its code alone, as every code of these fixtures is. */
const byCode = (_group: string, code: string) => code;

/** A recorded analysis, through the client's own schema. */
function recordOf(fixture: string, batchId: string) {
  const entry = recorded(fixture).data.find((record) => String(record.batchId).startsWith(batchId));
  if (!entry) throw new Error(`${fixture} has no analysis ${batchId}.`);
  return analysisRecordSchema.parse(entry);
}

/** Made up: one value of one variable, with these fields and no others. */
function read(fields: Record<string, unknown>) {
  const record = analysisRecordSchema.parse({ batchId: 'made-up', variables: [fields] });
  return readMeasurements(record.variables, byCode)[0];
}

describe('a number', () => {
  it.each([
    ['11.20', 11.2],
    ['0', 0],
    ['0.00', 0],
    ['-3.5', -3.5],
    ['+3.5', 3.5],
    ['.5', 0.5],
    ['12.', 12],
    ['1.2e-3', 0.0012],
    ['1.2E+3', 1_200],
    ['7e2', 700],
    [' 45.1 ', 45.1],
  ])('is read from %j', (text, value) => {
    expect(readNumber(text, value)).toEqual({ value });
    // The database's own reading can be missing.
    expect(readNumber(text, undefined)).toEqual({ value });
  });

  it.each([
    ['187,468', 187_468],
    ['1,234.5', 1_234.5],
    ['-10,525', -10_525],
    ['1,234,567', 1_234_567],
  ])('has thousands separators in %j', (text, value) => {
    expect(readNumber(text, value)).toEqual({ value });
  });

  it.each([
    // Astromat holds this for the SiO2 of analysis 21799-12256-M-8, and reads it as 5456.
    ['54,56', 5_456],
    ['0,123', 123],
    ['1,23', 123],
    ['12,34,567', 1_234_567],
    ['1234,567', 1_234_567],
    ['1,2345', 12_345],
    [',123', 123],
    ['123,', 123],
    ['1.234,567', 1.234567],
  ])('is not guessed at in %j', (text, sourceReading) => {
    expect(readNumber(text, sourceReading)).toEqual({ problem: 'ambiguous_comma', value: null });
    expect(readNumber(text, undefined).value).toBeNull();
  });

  it.each([
    '',
    ' ',
    '<0.5',
    '< 0.5',
    '>100',
    '~3',
    '5-7',
    '5 \u00b1 1',
    '12%',
    '1 234',
    'nd',
    'n.d.',
    'bdl',
    'N/A',
    'trace',
    '-',
    '\u2013',
    '.',
    '1.2.3',
    '0x1F',
    'Infinity',
    'NaN',
    '1e999',
    'e5',
    '\u22125',
  ])('is not in %j', (text) => {
    expect(readNumber(text, undefined)).toEqual({ problem: 'not_a_number', value: null });
    // Whatever the database made of it.
    expect(readNumber(text, 5).value).toBeNull();
  });

  it('is not in a value that is missing', () => {
    expect(readNumber(undefined, 5)).toEqual({ problem: 'not_a_number', value: null });
  });

  it('is set aside when the database read the text as another', () => {
    const disagrees = { problem: 'disagrees_with_source', value: null };
    expect(readNumber('11.2', 112)).toEqual(disagrees);
    expect(readNumber('187,468', 187.468)).toEqual(disagrees);
    expect(readNumber('5', -5)).toEqual(disagrees);
    expect(readNumber('0', 0.5)).toEqual(disagrees);
    expect(readNumber('0.5', 0)).toEqual(disagrees);
  });

  it('may differ from the reading of the database by one part in a million', () => {
    expect(readNumber('1000000', 1_000_000.9)).toEqual({ value: 1_000_000 });
    expect(readNumber('1000000', 1_000_002).value).toBeNull();
    expect(readNumber('0.000001', 0.0000010000009)).toEqual({ value: 0.000001 });
    expect(readNumber('0.000001', 0.000001000002).value).toBeNull();
    expect(readNumber('-1000000', -1_000_000.9)).toEqual({ value: -1_000_000 });
  });
});

describe('a mass fraction', () => {
  /** What one of each unit is, as parts per million and as percent by weight. */
  const UNITS = [
    ['wt%', 10_000, 1],
    ['cg/g', 10_000, 1],
    ['mg/g', 1_000, 0.1],
    ['ppm', 1, 0.0001],
    ['\u00b5g/g', 1, 0.0001],
    ['\u03bcg/g', 1, 0.0001],
    ['ppb', 0.001, 1e-7],
    ['ng/g', 0.001, 1e-7],
    ['ppt', 1e-6, 1e-10],
    ['pg/g', 1e-6, 1e-10],
  ] as const;

  it.each(UNITS)('in %s is ppm for an element and wt%% otherwise', (unit, ppm, percent) => {
    expect(convertUnit('Ni', 1, unit)).toEqual({ unit: 'ppm', value: ppm });
    expect(convertUnit('MgO', 1, unit)).toEqual({ unit: 'wt%', value: percent });
    expect(convertUnit('Ni', 250, unit).value).toBeCloseTo(250 * ppm, 9);
    expect(convertUnit('Ni', 0, unit)).toEqual({ unit: 'ppm', value: 0 });
  });

  it.each(['Ni', 'La', 'S', 'F', 'U', 'Fe', 'Os(I)'])('is ppm for the element %s', (code) => {
    expect(convertUnit(code, 0.5, 'wt%')).toEqual({ unit: 'ppm', value: 5_000 });
  });

  it.each([
    'MgO',
    'FeOT',
    'Fe2O3T',
    'FeTOT',
    'H2O',
    'LOI',
    'CO2',
    'C_TOT',
    'S_(SLFI)',
    'H2',
    'CO1',
    // An isotope, though the names of variables know it as a symbol.
    'D',
  ])('is wt%% for %s', (code) => {
    expect(convertUnit(code, 500, 'ppm')).toEqual({ unit: 'wt%', value: 0.05 });
  });

  it('keeps no noise of binary arithmetic', () => {
    // 0.07 times 10,000 is 700.0000000000001 in binary.
    expect(convertUnit('Ni', 0.07, 'wt%').value).toBe(700);
    expect(convertUnit('MgO', 1.1, 'ppb').value).toBe(1.1e-7);
  });

  it('keeps 12 significant digits', () => {
    expect(convertUnit('Ni', 1.234567890123456, 'ppm').value).toBe(1.23456789012);
  });
});

describe('an age', () => {
  it.each([
    ['Ga', 4.56, 4_560],
    ['Ma', 65.5, 65.5],
    ['ka', 780, 0.78],
  ])('in %s is Ma', (unit, value, ma) => {
    expect(convertUnit('AGE', value, unit)).toEqual({ unit: 'Ma', value: ma });
  });
});

describe('any other unit', () => {
  it('is unitless where the database says Not Applicable', () => {
    expect(convertUnit('Sr87_Sr86', 0.703379, 'Not Applicable')).toEqual({
      unit: 'unitless',
      value: 0.703379,
    });
  });

  it.each([
    'ng',
    'at%',
    'mol/g',
    'cc/g',
    'ccstp/g',
    'picomol',
    'dpm/g',
    'per mil',
    'vs SMOW',
    'vol%',
    'mol%',
    '%',
    'degrees C',
  ])('stays as recorded: %s', (unit) => {
    expect(convertUnit('Ni', 1.5, unit)).toEqual({ unit, value: 1.5 });
    expect(convertUnit('MgO', 1.5, unit)).toEqual({ unit, value: 1.5 });
  });

  it('keeps the three ways to record one delta value apart', () => {
    const units = ['per mil', 'vs SMOW', 'Not Applicable'].map(
      (unit) => convertUnit('DELTA_O18', 5.5, unit).unit,
    );
    expect(new Set(units).size).toBe(3);
  });

  it('is told for a value set aside as well', () => {
    expect(convertUnit('Ni', null, 'wt%')).toEqual({ unit: 'ppm', value: null });
    expect(convertUnit('MgO', null, 'mol%')).toEqual({ unit: 'mol%', value: null });
  });
});

describe('a placeholder', () => {
  it.each([
    'UNKNOWN',
    'Unknown',
    'N/A',
    'not given',
    'nr',
    'NR',
    ' unknown ',
    'NOT PROVIDED',
    'null',
    'n/a-n/a',
    '',
    ' ',
    undefined,
  ])('means nothing was recorded: %j', (text) => {
    expect(withoutPlaceholder(text)).toBeUndefined();
  });

  it('is not part of a name', () => {
    expect(withoutPlaceholder(' XRF ')).toBe('XRF');
    expect(withoutPlaceholder('NRM')).toBe('NRM');
    expect(withoutPlaceholder('UNKNOWN LABORATORY, PARIS')).toBe('UNKNOWN LABORATORY, PARIS');
  });
});

describe('the values of a recorded analysis', () => {
  it('come from the conversion of the database', () => {
    // Reported as 1623 ppm and given as 0.1623 wt%, since the code is filed as a major element.
    const olivine = recordOf('petdb-search-mineral-olivine', '089510cab888');
    const manganese = readMeasurements(olivine.variables, byCode).filter(
      ({ code }) => code === 'Mn',
    );
    expect(manganese).toMatchObject([
      { value: 1_623, unit: 'ppm', reportedValue: '1623', reportedUnit: 'ppm', method: 'LA-ICPMS' },
      { value: 1_447, unit: 'ppm', reportedValue: '1447', reportedUnit: 'ppm', method: 'EMP' },
    ]);
  });

  it('read a thousands separator, and keep the text as reported', () => {
    const chondrite = recordOf('astromat-search-rock-ci', '182316-11973');
    const values = readMeasurements(chondrite.variables, byCode);
    expect(values.find(({ code }) => code === 'Fe')).toMatchObject({
      value: 187_468,
      unit: 'ppm',
      reportedValue: '187,468',
    });
    expect(values.some(({ problem }) => problem !== undefined)).toBe(false);
  });

  it('convert here what the database left as it was', () => {
    // Hydrogen in mg/g, chlorine in \u03bcg/g, and oxygen in a bare percent.
    const chondrite = readMeasurements(
      recordOf('astromat-search-rock-ci', '182316-8011').variables,
      byCode,
    );
    expect(chondrite.find(({ code }) => code === 'H')).toMatchObject({
      value: 20_200,
      unit: 'ppm',
    });
    expect(chondrite.find(({ code }) => code === 'Cl')).toMatchObject({ value: 698, unit: 'ppm' });
    const other = readMeasurements(
      recordOf('astromat-search-rock-ci', '182316-9865').variables,
      byCode,
    );
    expect(other.find(({ code }) => code === 'O')).toMatchObject({ value: 46.45, unit: '%' });
  });

  it('leave out a laboratory and a method that are placeholders', () => {
    const chondrite = recordOf('astromat-search-rock-ci', '182316-8011');
    for (const value of readMeasurements(chondrite.variables, byCode)) {
      expect(value).not.toHaveProperty('laboratory');
      expect(value).not.toHaveProperty('method');
    }
    const olivine = recordOf('petdb-search-mineral-olivine', '017341d4a8ca');
    const methods = readMeasurements(olivine.variables, byCode).map(({ method }) => method);
    expect(methods.toSorted()).toEqual(['CALC', 'EMP', 'EMP', 'EMP']);
  });

  it('carry a deviation as text, with its type', () => {
    const { variables } = recordOf('petdb-search-deviations', 'f32edf2f92a8');
    const recordedDeviations = variables.flatMap(({ stdevValue }) => stdevValue ?? []);
    expect(recordedDeviations.length).toBeGreaterThan(0);
    const read = readMeasurements(variables, byCode).flatMap(({ deviation }) => deviation ?? []);
    expect(read).toEqual(recordedDeviations);
    for (const deviation of read) expect(typeof deviation).toBe('string');
  });

  it('are named by the group and the code together', () => {
    const { variables } = recordOf('petdb-search-inclusion', '1fc2a82bd2d0');
    const values = readMeasurements(variables, (group, code) => `${group}/${code}`);
    expect(values.filter(({ code }) => code === 'Cl').map(({ variable }) => variable)).toEqual([
      'VO/Cl',
      'VO/Cl',
    ]);
  });
});

describe('a recorded value with a field missing', () => {
  /** Made up: whole, every field that a value is read from. */
  const whole = {
    variable: 'Ni',
    variableGroup: 'TE',
    value: '120',
    unit: 'ppb',
    valueMeas: 120,
    displayValue: 0.12,
    displayUnit: 'ppm',
  };

  it('is read from its own number and unit without a conversion of the database', () => {
    expect(read({ ...whole, displayValue: null, displayUnit: null })).toMatchObject({
      value: 0.12,
      unit: 'ppm',
    });
    const { displayUnit: _unit, ...withoutUnit } = whole;
    expect(read(withoutUnit)).toMatchObject({ value: 0.12, unit: 'ppm' });
    const { displayValue: _value, ...withoutValue } = whole;
    expect(read(withoutValue)).toMatchObject({ value: 0.12, unit: 'ppm' });
  });

  it('is read without the reading of the database', () => {
    const { valueMeas: _reading, ...without } = whole;
    expect(read(without)).toMatchObject({ value: 0.12, unit: 'ppm' });
  });

  it('has no reported unit where none is recorded', () => {
    const { unit: _unit, ...without } = whole;
    const value = read(without);
    expect(value).toMatchObject({ value: 0.12, unit: 'ppm' });
    expect(value).not.toHaveProperty('reportedUnit');
  });

  it('has a unit of its own where neither names one, and is pooled with nothing', () => {
    const value = read({ variable: 'Ni', variableGroup: 'TE', value: '120', valueMeas: 120 });
    expect(value).toMatchObject({ value: 120, unit: 'unrecorded' });
  });

  it('is left out without a code or a group', () => {
    expect(read({ ...whole, variable: null })).toBeUndefined();
    expect(read({ ...whole, variableGroup: '' })).toBeUndefined();
  });

  it('is set aside without its text', () => {
    expect(read({ ...whole, value: null })).toMatchObject({
      problem: 'not_a_number',
      reportedValue: '',
      unit: 'ppm',
      value: null,
    });
  });
});

describe('a value that is set aside', () => {
  it('keeps its text and says why', () => {
    // Made up: the design names this text and the reading the API gives it.
    const value = read({
      variable: 'SiO2',
      variableGroup: 'MAJ',
      value: '54,56',
      unit: 'wt%',
      valueMeas: 5_456,
      displayValue: 5_456,
      displayUnit: 'wt%',
    });
    expect(value).toMatchObject({
      problem: 'ambiguous_comma',
      reportedValue: '54,56',
      reportedUnit: 'wt%',
      unit: 'wt%',
      value: null,
    });
  });
});

describe('repeats inside one analysis', () => {
  it('are one when equal after conversion, whichever group or unit they were recorded in', () => {
    const measurements = [
      measurement('Ni', 100, { group: 'TE', unit: 'ppm', reportedUnit: 'ppm' }),
      measurement('Ni', 100, {
        group: 'MAJ',
        unit: 'ppm',
        reportedUnit: 'wt%',
        reportedValue: '0.01',
      }),
    ];
    expect(mergeEqualRepeats(measurements)).toEqual([measurements[0]]);
  });

  it('are all kept when they differ', () => {
    const { variables } = recordOf('astromat-search-rock-ci', '182316-3567');
    const values = readMeasurements(variables, byCode);
    const kept = mergeEqualRepeats(values);
    // Rubidium is 2.26 and 2.13 by two methods, zinc 307 by both.
    expect(kept.filter(({ code }) => code === 'Rb').map(({ value }) => value)).toEqual([
      2.26, 2.13,
    ]);
    expect(kept.filter(({ code }) => code === 'Zn').map(({ value }) => value)).toEqual([307]);
    expect(kept.find(({ code }) => code === 'Zn')?.method).toBe('ICPMS');
  });

  it('are kept apart by unit and by variable', () => {
    const measurements = [
      measurement('DELTA_O18', 5, { unit: 'per mil' }),
      measurement('DELTA_O18', 5, { unit: 'unitless' }),
      measurement('DELTA_O17', 5, { unit: 'per mil' }),
    ];
    expect(mergeEqualRepeats(measurements)).toHaveLength(3);
  });

  it('keep every value that was set aside', () => {
    const unread = read({ variable: 'MgO', variableGroup: 'MAJ', value: 'nd', unit: 'wt%' });
    if (!unread) throw new Error('A value without a number is still a value.');
    expect(mergeEqualRepeats([unread, unread])).toHaveLength(2);
  });
});
