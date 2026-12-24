/**
 * @fileoverview The `max_analyses` input, and the notices about a scan's values: each one with its
 * condition true and with it false. The texts are those of `docs/design.md`.
 * @module tests/mcp-server/tools/shared/scan-notices
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  maxAnalysesLimit,
  unitNotices,
  valueNotices,
} from '@/mcp-server/tools/shared/scan-notices.js';
import type { AnalysisFacts, VariableFacts } from '@/services/measurements/statistics.js';
import type { ScanStatus } from '@/services/types.js';

const status = (setAside: ScanStatus['setAside'] = []): ScanStatus => ({
  analysesRead: 10,
  analysesUsed: 10,
  database: 'petdb',
  filteredHere: [],
  matchingApprox: 10,
  setAside,
  status: 'complete',
});

const own = (overrides: Partial<VariableFacts> = {}): VariableFacts => ({
  aboveWhole: 0,
  calculated: 0,
  unequalRepeats: 0,
  units: ['wt%'],
  unlikelyUnits: [],
  variable: 'MgO',
  zeros: 0,
  ...overrides,
});

const facts = (overrides: Partial<AnalysisFacts> = {}): AnalysisFacts => ({
  averages: 0,
  reprinted: 0,
  variables: [own()],
  withoutSampleId: 0,
  ...overrides,
});

/** GARCIA, 1993: K2O entered as ppm where the paper has wt%. */
const TOO_SMALL = {
  comparedWith: { count: 39, unit: 'wt%' },
  count: 23,
  isLarger: false,
  substance: 'rock',
  unit: 'ppm',
} as const;

describe('valueNotices', () => {
  it('says nothing about ordinary values', () => {
    expect(valueNotices(status(), facts())).toEqual([]);
    // Several units are worded by each tool in its own way.
    expect(valueNotices(status(), facts({ variables: [own({ units: ['wt%', 'ng'] })] }))).toEqual(
      [],
    );
  });

  it.each<[string, Partial<AnalysisFacts>, string]>([
    [
      'reprints',
      { reprinted: 3 },
      "3 analyses repeat an earlier paper's analysis of the same sample and were counted once. rockchem_search_analyses still lists them.",
    ],
    [
      'averages',
      { averages: 2 },
      '2 of the analyses are recorded as averages, which may summarize others counted here.',
    ],
    [
      'analyses without a sample ID',
      { withoutSampleId: 5 },
      '5 analyses have no sample ID and were each treated by paper and sample name.',
    ],
    [
      'zeros',
      { variables: [own({ zeros: 4 })] },
      'Some values are zero, which may mean "not detected": 4 of MgO.',
    ],
    [
      'calculated values',
      { variables: [own({ calculated: 3 })] },
      'Some values are calculated, not measured (method CALC): 3 of MgO.',
    ],
    [
      'mass fractions above the whole',
      { variables: [own({ aboveWhole: 2 })] },
      'Some values exceed 100 wt%, which no composition can. They are recorded that way and are included: 2 of MgO.',
    ],
    [
      'units recorded wrongly',
      { variables: [own({ variable: 'K2O', unlikelyUnits: [TOO_SMALL] })] },
      'K2O in rock: 23 values recorded in ppm come out over 1,000 times smaller than the 39 recorded in wt%, so a recorded unit may be wrong. All are used as recorded. rockchem_search_analyses shows each reported_unit.',
    ],
    [
      'several values in one analysis',
      { variables: [own({ unequalRepeats: 6 })] },
      'Some analyses record more than one value of a variable without saying how they differ: 6 for MgO.',
    ],
  ])('names %s, and nothing else', (_what, found, notice) => {
    expect(valueNotices(status(), facts(found))).toEqual([notice]);
  });

  it('says that ages from astromat are of two kinds', () => {
    const ages = facts({ variables: [own({ units: ['Ma'], variable: 'AGE' })] });
    const astromat = { ...status(), database: 'astromat' } as const;
    expect(valueNotices(astromat, ages)).toEqual([
      "AGE holds crystallization ages and cosmic-ray exposure ages, and no field says which one a value is. rockchem_search_analyses shows each value's paper, method, and comment.",
    ]);
    expect(valueNotices(status(), ages)).toEqual([]);
    expect(valueNotices(astromat, facts())).toEqual([]);
    expect(
      valueNotices(astromat, facts({ variables: [own({ units: [], variable: 'AGE' })] })),
    ).toEqual([]);
  });

  it('names what was set aside, by reason', () => {
    const values = '7 values could not be read as numbers and are left out.';
    const records = '2 records from the database could not be read and are left out.';
    const unreadable = { reason: 'unreadable_number', count: 7 } as const;
    const malformed = { reason: 'malformed_record', count: 2 } as const;
    expect(valueNotices(status([unreadable]), facts())).toEqual([values]);
    expect(valueNotices(status([malformed]), facts())).toEqual([records]);
    expect(valueNotices(status([malformed, unreadable]), facts())).toEqual([values, records]);
  });

  it('names every variable of a kind in one notice', () => {
    const variables = [
      own({ zeros: 1 }),
      own({ variable: 'Ni', zeros: 2 }),
      own({ variable: 'La' }),
    ];
    expect(valueNotices(status(), facts({ variables }))).toEqual([
      'Some values are zero, which may mean "not detected": 1 of MgO, 2 of Ni.',
    ]);
  });

  it.each<[string, AnalysisFacts, ScanStatus['setAside']]>([
    ['a reprint', facts({ reprinted: 1 }), []],
    ['an average', facts({ averages: 1 }), []],
    ['an analysis without a sample ID', facts({ withoutSampleId: 1 }), []],
    ['a unit', facts({ variables: [own({ unlikelyUnits: [{ ...TOO_SMALL, count: 1 }] })] }), []],
    ['an unread value', facts(), [{ reason: 'unreadable_number', count: 1 }]],
    ['an unread record', facts(), [{ reason: 'malformed_record', count: 1 }]],
  ])('speaks of %s in the singular', (_what, found, setAside) => {
    const said = valueNotices(status(setAside), found);
    expect(said).toHaveLength(1);
    // A sentence about one thing has no plural verb for it.
    expect(said[0]).toMatch(/(?:^|: )1 /);
    expect(said[0]).not.toMatch(
      /1 (?:analyses|values|records)\b|\b1 of the analyses are|\bThey are recorded/,
    );
  });
});

describe('unitNotices', () => {
  it('says which way the values differ, once for each unit', () => {
    const tooLarge = {
      ...TOO_SMALL,
      count: 2,
      isLarger: true,
      substance: 'OLIVINE',
      unit: 'ppb or ng/g',
    };
    const said = unitNotices(own({ variable: 'K2O', unlikelyUnits: [TOO_SMALL, tooLarge] }));
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('smaller than the 39 recorded in wt%');
    expect(said[1]).toMatch(
      /^K2O in OLIVINE: 2 values recorded in ppb or ng\/g come out .* larger/,
    );
  });

  it('says nothing when the units agree', () => {
    expect(unitNotices(own({ units: ['wt%', 'ng'], zeros: 3 }))).toEqual([]);
  });
});

describe('max_analyses', () => {
  const { schema } = maxAnalysesLimit;

  it('is 10,000 unless given, and any whole number from 1', () => {
    for (const unset of [undefined, '', '  ']) expect(schema.parse(unset)).toBe(10_000);
    expect(schema.parse(1)).toBe(1);
    expect(schema.parse(50_000)).toBe(50_000);
    expect(schema.parse('500')).toBe(500);
    for (const wrong of [0, -1, 2.5, 'many']) expect(schema.safeParse(wrong).success).toBe(false);
  });

  it('is served as 20,000 above that, with both numbers named', () => {
    expect(maxAnalysesLimit.apply(20_000)).toEqual({ value: 20_000 });
    const { notice, value } = maxAnalysesLimit.apply(20_001);
    expect(value).toBe(20_000);
    for (const said of ['max_analyses', '20001', '20000']) expect(notice).toContain(said);
  });

  it('is described with its default, its cap, and what a call has time for', () => {
    const { properties } = z.toJSONSchema(z.object({ max_analyses: schema }), { io: 'input' });
    const described = properties?.max_analyses as { description?: string; maximum?: number };
    expect(described.maximum).toBeUndefined();
    expect(described.description).toMatch(/Default 10000\b/);
    expect(described.description).toMatch(/\b20000\b/);
    expect(described.description).toMatch(/On petdb a call has time for 6,000 or more/);
  });
});
