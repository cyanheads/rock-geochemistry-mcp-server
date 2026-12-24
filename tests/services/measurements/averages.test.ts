/**
 * @fileoverview Averages that only a record's words give away. Every text is on record in PetDB or
 * Astromat unless a test says that it was made up.
 * @module tests/services/measurements/averages
 */

import { describe, expect, it } from 'vitest';
import { isWordedAsAverage } from '@/services/measurements/averages.js';

describe('a comment that says average', () => {
  it.each([
    'average',
    'Ave.',
    'wtd average',
    'weighted mean average',
    'C1, mean',
    'CV, Allende average',
    'average,CV3. n=2 for Cu data',
    'batch 2 acid, averge',
    'Site A average, n=3 for Cu data',
    'Average of 6 high silica',
    'average composition of sub-grains,see table 1,2 for mixed sample data',
    'Analysis-remarks: avg. of 2 analyses; Sample weight (mg): 1166.0;',
    'Analysis-remarks: average of multiple analyses;',
    'Analysis-remarks: literature mean values;',
    'Sample-remarks: 8,16; Analysis-remarks: exterior + interior, mean of 2 analyses;',
    'Sample-remarks: HM 196; Analysis-remarks: dark clast; Data-remarks: average of 42 analyses;',
  ])('%s', (comment) => {
    expect(isWordedAsAverage({ comment })).toBe(true);
  });

  it.each([
    'average blank corrected',
    'normalized to the CI chondritic average',
    // Two values of many are averages.
    'Sample-remarks: ASU 556.2; Data-remarks: Na, Ca: mean of 2 analyses; Sample weight (mg): 26.45;',
    // Made up from here.
    'errors are 2 sigma of the mean',
    'standard error of the mean',
    'mean grain size 0.2 mm',
    'by means of fusion',
    '',
  ])('but not %s', (comment) => {
    expect(isWordedAsAverage({ comment })).toBe(false);
  });
});

describe('a name that says average', () => {
  it.each([
    'ORGUEIL MEAN',
    'ALLENDE, MEAN',
    'NWA 1670\n  AVERAGE',
    'MEAN OF 15555',
    'AVERAGE',
    'PHJ-AVERAGE',
    'AAK-08-825-2AVERAGE',
    '392AVG',
    'BKT-3_AVG',
    'AVG. A',
  ])('of a sample: %s', (name) => {
    expect(isWordedAsAverage({ name })).toBe(true);
  });

  it('of a spot', () => {
    expect(isWordedAsAverage({ spot: 'Ol average' })).toBe(true);
    expect(isWordedAsAverage({ spot: '75R_5W_27-30_PYX4_traverse4_01may20-286' })).toBe(false);
  });

  // The first is on record. The others were made up.
  it.each(['AVERY', 'MEANDER-3', 'MEAN CREEK 4', 'OMEAN', '15555'])('but not %s', (name) => {
    expect(isWordedAsAverage({ name })).toBe(false);
  });
});

it('nothing recorded says nothing', () => {
  expect(isWordedAsAverage({})).toBe(false);
});
