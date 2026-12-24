/**
 * @fileoverview Statistic rows and the facts that notices report. Every expected number is worked by
 * hand: a type 7 quantile of n ordered values lies at position (n − 1) × p, counted from 0.
 * @module tests/services/measurements/statistics
 */

import { describe, expect, it } from 'vitest';
import {
  describeAnalyses,
  type Grouping,
  median,
  type StatisticRow,
  type StatisticsOptions,
  summarize,
} from '@/services/measurements/statistics.js';
import type { AnalysisSample, Measurement, ReducedAnalysis } from '@/services/types.js';
import { analysis, measurement } from '../../helpers/builders.js';

/** What an analysis is told apart by here. */
interface Given {
  readonly isAverage?: boolean;
  readonly material?: ReducedAnalysis['material'];
  readonly paper?: number;
  readonly repeatsAnalysis?: string;
  /** Overrides of the sample's fields. */
  readonly sample?: Partial<AnalysisSample>;
  readonly substance?: string;
  readonly year?: number;
}

/** An analysis of one sample with these values. */
function analysed(
  id: string,
  sampleId: string,
  measurements: readonly Measurement[],
  given: Given = {},
): ReducedAnalysis {
  const { paper = 1, sample, year, ...others } = given;
  return analysis(id, {
    measurements,
    publication: { citationNumber: paper, code: `P${paper}`, ...(year !== undefined && { year }) },
    ...others,
    sample: {
      features: [],
      id: sampleId,
      key: `petdb:${sampleId}`,
      keyedBy: 'id',
      tectonicSettings: [],
      typePath: [],
      ...sample,
    },
  });
}

/** One analysis of a sample of its own for each value of MgO. */
function samplesOf(...values: number[]): ReducedAnalysis[] {
  return values.map((value, index) =>
    analysed(`a${index}`, `s${index}`, [measurement('MgO', value)]),
  );
}

function rows(
  analyses: readonly ReducedAnalysis[],
  options: Partial<StatisticsOptions> = {},
): StatisticRow[] {
  return summarize(analyses, { per: 'sample', sampled: false, variables: ['MgO'], ...options });
}

function onlyRow(
  analyses: readonly ReducedAnalysis[],
  options?: Partial<StatisticsOptions>,
): StatisticRow {
  const [row, ...others] = rows(analyses, options);
  if (!row || others.length > 0) throw new Error(`${others.length + (row ? 1 : 0)} rows, not one.`);
  return row;
}

describe('the numbers of a row', () => {
  it('for one value are that value, with no spread', () => {
    const row = onlyRow(samplesOf(7.5), { sampled: true });
    expect(row).toMatchObject({
      n: 1,
      median: 7.5,
      p5: 7.5,
      p25: 7.5,
      p75: 7.5,
      p95: 7.5,
      mean: 7.5,
      min: 7.5,
      max: 7.5,
    });
    expect(row).not.toHaveProperty('sd');
    expect(row).not.toHaveProperty('standardError');
  });

  it('for two values lie on the line between them', () => {
    // The standard deviation of 10 and 20 is √50, and its error √50 / √2 = 5.
    expect(onlyRow(samplesOf(20, 10), { sampled: true })).toMatchObject({
      n: 2,
      p5: 10.5,
      p25: 12.5,
      median: 15,
      p75: 17.5,
      p95: 19.5,
      mean: 15,
      min: 10,
      max: 20,
      sd: 7.07106781187,
      standardError: 5,
    });
  });

  it('for three values: 1, 2, 6', () => {
    // Squared differences from 3 are 4, 1, and 9, so the variance is 14 / 2 = 7.
    expect(onlyRow(samplesOf(6, 1, 2), { sampled: true })).toMatchObject({
      n: 3,
      p5: 1.1,
      p25: 1.5,
      median: 2,
      p75: 4,
      p95: 5.6,
      mean: 3,
      sd: 2.64575131106,
      standardError: 1.52752523165,
    });
  });

  it('for four values: 1, 2, 3, 4', () => {
    // Squared differences from 2.5 add up to 5, so the variance is 5 / 3.
    const row = onlyRow(samplesOf(4, 2, 1, 3), { sampled: true });
    expect(row).toMatchObject({
      n: 4,
      p5: 1.15,
      p25: 1.75,
      median: 2.5,
      p75: 3.25,
      p95: 3.85,
      mean: 2.5,
      min: 1,
      max: 4,
    });
    expect(row.sd).toBeCloseTo(1.290994448736, 11);
    expect(row.standardError).toBeCloseTo(0.645497224368, 11);
  });

  it('have a standard error only for a sampled scan', () => {
    // The variance of 1 and 4 is 2 × 1.5² = 4.5.
    expect(onlyRow(samplesOf(1, 4))).not.toHaveProperty('standardError');
    expect(onlyRow(samplesOf(1, 4)).sd).toBeCloseTo(2.12132034356, 11);
  });

  it('have a spread of zero for equal values, which is not a missing one', () => {
    expect(onlyRow(samplesOf(5, 5, 5), { sampled: true })).toMatchObject({
      sd: 0,
      standardError: 0,
    });
  });

  it('leave out no outlier', () => {
    expect(onlyRow(samplesOf(0.2, 0.24, 0.26, 11))).toMatchObject({ n: 4, median: 0.25, max: 11 });
  });

  it('use zeros and negative numbers, and count the zeros', () => {
    expect(onlyRow(samplesOf(0, 4, 0))).toMatchObject({
      n: 3,
      nZero: 2,
      median: 0,
      min: 0,
      max: 4,
    });
    expect(onlyRow(samplesOf(-3, 0, 1))).toMatchObject({ nZero: 1, median: 0, min: -3 });
  });

  it('don\u2019t change with the order of the analyses', () => {
    const analyses = samplesOf(3.1, 9.7, 1.2, 4.4, 0.3);
    expect(rows(analyses.toReversed())).toEqual(rows(analyses));
  });
});

describe('the median', () => {
  it('is the middle value, or halfway between the middle two', () => {
    expect(median([9, 1, 5])).toBe(5);
    expect(median([0.3, 0.1])).toBe(0.2);
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });

  it('is of something', () => {
    expect(() => median([])).toThrow();
  });
});

describe('one value for each sample', () => {
  const analyses = [
    analysed('a1', 'A', [measurement('MgO', 1)], { paper: 1 }),
    analysed('a2', 'A', [measurement('MgO', 2)], { paper: 2 }),
    analysed('a3', 'A', [measurement('MgO', 9)], { paper: 2 }),
    analysed('b1', 'B', [measurement('MgO', 4)], { paper: 3 }),
  ];

  it('is the median of its values', () => {
    // Sample A is 2 and sample B is 4.
    expect(onlyRow(analyses)).toMatchObject({
      per: 'sample',
      n: 2,
      median: 3,
      min: 2,
      max: 4,
      nSamples: 2,
      nAnalyses: 4,
      nPublications: 3,
    });
  });

  it('is not made when every analysis is asked for', () => {
    // 1, 2, 4, 9.
    expect(onlyRow(analyses, { per: 'analysis' })).toMatchObject({
      per: 'analysis',
      n: 4,
      median: 3,
      min: 1,
      max: 9,
      nSamples: 2,
      nAnalyses: 4,
    });
  });

  it('is made from the unequal repeats of one analysis too', () => {
    const repeats = [
      analysed('a1', 'A', [measurement('MgO', 1), measurement('MgO', 3)]),
      analysed('a2', 'A', [measurement('MgO', 8)]),
    ];
    expect(onlyRow(repeats)).toMatchObject({ n: 1, median: 3, nAnalyses: 2 });
    expect(onlyRow(repeats, { per: 'analysis' })).toMatchObject({ n: 3, median: 3, nAnalyses: 2 });
  });

  it('counts zeros among the values, before the median', () => {
    const withZeros = [
      analysed('a1', 'A', [measurement('MgO', 0)]),
      analysed('a2', 'A', [measurement('MgO', 0)]),
      analysed('a3', 'A', [measurement('MgO', 5)]),
    ];
    expect(onlyRow(withZeros)).toMatchObject({ n: 1, median: 0, nZero: 2 });
  });
});

describe('rows that are never pooled', () => {
  it('are one for each substance', () => {
    const mixed = [
      analysed('a', 'A', [measurement('MgO', 8)]),
      analysed('b', 'A', [measurement('MgO', 48)], { substance: 'OLIVINE' }),
      analysed('c', 'A', [measurement('MgO', 0.1)], { substance: 'PLAGIOCLASE' }),
      analysed('d', 'A', [measurement('MgO', 7)], { substance: 'GLASS inclusion in OL' }),
      analysed('e', 'A', [measurement('MgO', 6)], { substance: 'GLASS inclusion in PLAG' }),
    ];
    expect(rows(mixed).map(({ median: middle, n, substance }) => [substance, n, middle])).toEqual([
      ['GLASS inclusion in OL', 1, 7],
      ['GLASS inclusion in PLAG', 1, 6],
      ['OLIVINE', 1, 48],
      ['PLAGIOCLASE', 1, 0.1],
      ['rock', 1, 8],
    ]);
  });

  it('are one for each unit', () => {
    const units = ['per mil', 'vs SMOW', 'unitless', 'per mil'].map((unit, index) =>
      analysed(`a${index}`, `s${index}`, [measurement('DELTA_O18', 5 + index, { unit })]),
    );
    const found = rows(units, { variables: ['DELTA_O18'] });
    expect(found.map(({ median: middle, n, unit }) => [unit, n, middle])).toEqual([
      ['per mil', 2, 6.5],
      ['unitless', 1, 7],
      ['vs SMOW', 1, 6],
    ]);
  });

  it('are one for each database', () => {
    const [one, other] = samplesOf(1, 3);
    if (!one || !other) throw new Error('Two analyses.');
    const both = rows([one, { ...other, database: 'astromat' }]);
    expect(both.map(({ database, median: middle }) => [database, middle])).toEqual([
      ['astromat', 3],
      ['petdb', 1],
    ]);
  });

  it('are one for each form of iron', () => {
    const forms = ['FeO', 'FeOT', 'Fe2O3', 'Fe2O3T', 'Fe', 'FeTOT'];
    const irons = [
      analysed(
        'a',
        'A',
        forms.map((code, index) => measurement(code, index + 1)),
      ),
    ];
    const found = rows(irons, { variables: forms });
    expect(found.map(({ median: middle, variable }) => [variable, middle])).toEqual(
      forms.map((code, index) => [code, index + 1]),
    );
  });
});

describe('the order of rows', () => {
  it('is that of the variables, then the row with more numbers', () => {
    const analyses = [
      analysed('a', 'A', [measurement('MgO', 8), measurement('SiO2', 50)]),
      analysed('b', 'B', [measurement('MgO', 47)], { substance: 'OLIVINE' }),
      analysed('c', 'C', [measurement('MgO', 48)], { substance: 'OLIVINE' }),
    ];
    const found = rows(analyses, { variables: ['SiO2', 'MgO', 'TiO2'] });
    // Nobody measured TiO2, so it has no row.
    expect(found.map(({ substance, variable }) => [variable, substance])).toEqual([
      ['SiO2', 'rock'],
      ['MgO', 'OLIVINE'],
      ['MgO', 'rock'],
    ]);
  });

  it('is empty for no analyses, and for none with the variable', () => {
    expect(rows([])).toEqual([]);
    expect(rows(samplesOf(1), { variables: ['SiO2'] })).toEqual([]);
  });
});

describe('values that are not used', () => {
  it('are those set aside', () => {
    const unread: Measurement = {
      ...measurement('MgO', 0, { reportedValue: '54,56' }),
      problem: 'ambiguous_comma',
      value: null,
    };
    const analyses = [...samplesOf(1, 3), analysed('x', 'X', [unread])];
    expect(onlyRow(analyses)).toMatchObject({ n: 2, median: 2, nAnalyses: 2, nZero: 0 });
    expect(rows([analysed('x', 'X', [unread])])).toEqual([]);
  });
});

describe('reprints', () => {
  /** A 1972 analysis, its 1973 reprint with rubidium added, and an analysis of another sample. */
  const analyses = [
    analysed('a', 'A', [measurement('MgO', 11), measurement('K2O', 0.03, { method: 'XRF' })], {
      paper: 90,
      year: 1972,
    }),
    analysed(
      'b',
      'A',
      [
        measurement('MgO', 11, { repeatsAnalysis: 'a' }),
        measurement('K2O', 3, { repeatsAnalysis: 'a' }),
        measurement('Rb', 0.6, { unit: 'ppm', method: 'IDMS', laboratory: 'LAB B' }),
      ],
      { paper: 109, year: 1973, repeatsAnalysis: 'a' },
    ),
    analysed('c', 'B', [measurement('MgO', 7), measurement('Rb', 1, { unit: 'ppm' })], {
      paper: 91,
      year: 1973,
    }),
  ];

  it('count once with their original', () => {
    expect(onlyRow(analyses)).toMatchObject({
      n: 2,
      median: 9,
      nAnalyses: 2,
      nPublications: 2,
      nReprinted: 1,
    });
    expect(onlyRow(analyses, { per: 'analysis' })).toMatchObject({ n: 2, nReprinted: 1 });
  });

  it('are left out with a misprint too', () => {
    expect(onlyRow(analyses, { variables: ['K2O'] })).toMatchObject({
      n: 1,
      median: 0.03,
      nReprinted: 1,
    });
  });

  it('add the variables their original lacks, from the paper that prints them', () => {
    const { groups, row } = withGroups((of) => String(of.publication?.year), ['Rb']);
    expect(row).toMatchObject({ n: 2, median: 0.8, nAnalyses: 2, nPublications: 2, nReprinted: 0 });
    // The original of 1972 has no rubidium, so nothing is of that year.
    expect(groups).toEqual([['1973', 0.8]]);
  });

  it('add a paper to the count only for what they add', () => {
    // Another analysis from the paper of the reprint, 109.
    const other = analysed('d', 'C', [measurement('Rb', 2, { unit: 'ppm' })], {
      paper: 109,
      year: 1973,
    });
    const rubidium = onlyRow([...analyses.slice(0, 2), other], { variables: ['Rb'] });
    expect(rubidium).toMatchObject({ n: 2, nAnalyses: 2, nPublications: 1 });
    // Its magnesium repeats the original's, which is from paper 90.
    expect(onlyRow(analyses.slice(0, 2))).toMatchObject({ nAnalyses: 1, nPublications: 1 });
  });

  it('add them with the method and the laboratory of the reprint', () => {
    expect(withGroups((_of, value) => value.method ?? null, ['Rb']).groups).toEqual([
      [null, 1],
      ['IDMS', 0.6],
    ]);
    expect(withGroups((_of, value) => value.laboratory ?? null, ['Rb']).groups).toEqual([
      [null, 1],
      ['LAB B', 0.6],
    ]);
  });

  it('are counted in the groups of the value they repeat', () => {
    const byYear = rows(analyses, {
      grouping: { groupsOf: (of) => [String(of.publication?.year)] },
    });
    expect(byYear.map(({ group, nReprinted }) => [group, nReprinted])).toEqual([
      ['1972', 1],
      ['1973', 0],
    ]);
  });

  it('need their original in the set', () => {
    expect(() => rows(analyses.slice(1))).toThrow(/b repeats a/);
  });

  function withGroups(
    groupOf: (of: ReducedAnalysis, value: Measurement) => string | null,
    variables: readonly string[],
  ) {
    const grouping: Grouping = { groupsOf: (of, value) => [groupOf(of, value)] };
    return {
      row: onlyRow(analyses, { variables }),
      groups: rows(analyses, { variables, grouping }).map(({ group, median: middle }) => [
        group,
        middle,
      ]),
    };
  }
});

describe('groups', () => {
  const FIELDS: Record<
    string,
    (of: ReducedAnalysis, value: Measurement) => readonly (string | null)[]
  > = {
    material: ({ material }) => [material.kind],
    sample: ({ sample }) => [sample.key],
    sample_type: ({ sample }) => [sample.typePath.join(' > ') || null],
    feature: ({ sample }) =>
      sample.features.length > 0 ? sample.features.map(({ name }) => name) : [null],
    tectonic_setting: ({ sample }) =>
      sample.tectonicSettings.length > 0 ? sample.tectonicSettings : [null],
    method: (_of, { method }) => [method ?? null],
    laboratory: (_of, { laboratory }) => [laboratory ?? null],
    expedition: ({ sample }) => [sample.expedition ?? null],
    publication: ({ publication }) => [publication?.code ?? null],
    year: ({ publication }) => [publication?.year === undefined ? null : `${publication.year}`],
  };

  const analyses = [
    analysed('a', 'A', [measurement('MgO', 8, { method: 'XRF', laboratory: 'LAB A' })], {
      paper: 1,
      year: 1999,
      material: { kind: 'glass' },
      sample: {
        expedition: 'E1',
        features: [{ name: 'JUAN DE FUCA' }, { name: 'AXIAL' }],
        tectonicSettings: ['SPREADING CENTER'],
        typePath: ['igneous', 'BASALT'],
      },
    }),
    analysed('b', 'B', [measurement('MgO', 6, { method: 'EMP' })], {
      paper: 2,
      sample: { features: [{ name: 'JUAN DE FUCA' }] },
    }),
    analysed('c', 'C', [measurement('MgO', 4, { method: 'EMP' })], { paper: 2 }),
  ];

  /** Group, numbers, and median, in the order of the rows: most samples first, then by name. */
  it.each<[string, readonly [string | null, number, number][]]>([
    [
      'material',
      [
        ['whole_rock', 2, 5],
        ['glass', 1, 8],
      ],
    ],
    [
      'sample',
      [
        ['petdb:A', 1, 8],
        ['petdb:B', 1, 6],
        ['petdb:C', 1, 4],
      ],
    ],
    [
      'sample_type',
      [
        [null, 2, 5],
        ['igneous > BASALT', 1, 8],
      ],
    ],
    [
      'feature',
      [
        ['JUAN DE FUCA', 2, 7],
        [null, 1, 4],
        ['AXIAL', 1, 8],
      ],
    ],
    [
      'tectonic_setting',
      [
        [null, 2, 5],
        ['SPREADING CENTER', 1, 8],
      ],
    ],
    [
      'method',
      [
        ['EMP', 2, 5],
        ['XRF', 1, 8],
      ],
    ],
    [
      'laboratory',
      [
        [null, 2, 5],
        ['LAB A', 1, 8],
      ],
    ],
    [
      'expedition',
      [
        [null, 2, 5],
        ['E1', 1, 8],
      ],
    ],
    [
      'publication',
      [
        ['P2', 2, 5],
        ['P1', 1, 8],
      ],
    ],
    [
      'year',
      [
        [null, 2, 5],
        ['1999', 1, 8],
      ],
    ],
  ])('by %s', (field, expected) => {
    const groupsOf = FIELDS[field];
    if (!groupsOf) throw new Error(`No field ${field}.`);
    const found = rows(analyses, { grouping: { groupsOf } });
    expect(found.map(({ group, median: middle, n }) => [group, n, middle])).toEqual(expected);
  });

  it('have no field in a row when nothing was grouped', () => {
    expect(onlyRow(analyses)).not.toHaveProperty('group');
  });

  it('hold a sample measured by two methods in both, with a value in each', () => {
    const twice = [
      analysed('a', 'A', [measurement('MgO', 8, { method: 'XRF' })]),
      analysed('b', 'A', [
        measurement('MgO', 9, { method: 'EMP' }),
        measurement('MgO', 11, { method: 'EMP' }),
      ]),
    ];
    const found = rows(twice, { grouping: { groupsOf: FIELDS.method ?? (() => []) } });
    expect(found.map(({ group, median: middle, n }) => [group, n, middle])).toEqual([
      ['EMP', 1, 10],
      ['XRF', 1, 8],
    ]);
    expect(onlyRow(twice)).toMatchObject({ n: 1, median: 9 });
  });

  it('come in the order given, whatever their size', () => {
    const grouping: Grouping = {
      groupsOf: ({ sample }) => [sample.key === 'petdb:A' ? 'CM chondrite' : 'CI chondrite'],
      order: ['CM chondrite', 'CI chondrite'],
    };
    expect(rows(analyses, { grouping }).map(({ group }) => group)).toEqual([
      'CM chondrite',
      'CI chondrite',
    ]);
  });

  it('that a caller gave have no row without values, and leave out what none of them holds', () => {
    const grouping: Grouping = {
      groupsOf: ({ sample }) => (sample.key === 'petdb:A' ? ['basalt'] : []),
      order: ['komatiite', 'basalt'],
    };
    const found = rows(analyses, { grouping });
    expect(found.map(({ group, n }) => [group, n])).toEqual([['basalt', 1]]);
  });

  it('that overlap each hold the analysis once', () => {
    const grouping: Grouping = {
      // A term given twice over, and one inside the other.
      groupsOf: ({ sample }) =>
        sample.key === 'petdb:A' ? ['basalt', 'mafic', 'mafic'] : ['mafic'],
      order: ['mafic', 'basalt'],
    };
    const found = rows(analyses, { grouping, per: 'analysis' });
    expect(found.map(({ group, n, nAnalyses }) => [group, n, nAnalyses])).toEqual([
      ['mafic', 3, 3],
      ['basalt', 1, 1],
    ]);
  });

  it('are ordered within each variable', () => {
    const uneven = [
      analysed('a', 'A', [measurement('MgO', 1), measurement('SiO2', 50)], { year: 1990 }),
      analysed('b', 'B', [measurement('MgO', 2)], { year: 1980 }),
      analysed('c', 'C', [measurement('MgO', 3)], { year: 1980 }),
      analysed('d', 'D', [measurement('SiO2', 51)], { year: 1990 }),
    ];
    const found = rows(uneven, {
      variables: ['MgO', 'SiO2'],
      grouping: { groupsOf: FIELDS.year ?? (() => []) },
    });
    expect(found.map(({ group, variable }) => [variable, group])).toEqual([
      ['MgO', '1980'],
      ['MgO', '1990'],
      ['SiO2', '1990'],
    ]);
  });

  it('tell a group named "null" from the records without the field', () => {
    const grouping: Grouping = {
      groupsOf: ({ sample }) => [sample.key === 'petdb:A' ? 'null' : null],
    };
    expect(rows(analyses, { grouping }).map(({ group, n }) => [group, n])).toEqual([
      [null, 2],
      ['null', 1],
    ]);
  });
});

describe('the methods of a row', () => {
  it('are counted by analysis, most first', () => {
    const analyses = [
      analysed('a', 'A', [
        measurement('MgO', 1, { method: 'EMP' }),
        measurement('MgO', 2, { method: 'EMP' }),
      ]),
      analysed('b', 'B', [measurement('MgO', 1, { method: 'XRF' })]),
      analysed('c', 'C', [measurement('MgO', 1, { method: 'XRF' })]),
      analysed('d', 'D', [measurement('MgO', 1)]),
    ];
    expect(onlyRow(analyses).methods).toEqual([
      { code: 'XRF', analyses: 2 },
      { code: 'EMP', analyses: 1 },
    ]);
  });
});

describe('analyses without a sample ID', () => {
  // Made up: no analysis among these fixtures lacks its sample ID.
  const keyed = (id: string, key: string, keyedBy: AnalysisSample['keyedBy'], value: number) => {
    const { sample, ...others } = analysed(id, 'unused', [measurement('MgO', value)]);
    const { id: _id, ...withoutId } = sample;
    return { ...others, sample: { ...withoutId, key, keyedBy } };
  };
  const analyses = [
    keyed('a', 'petdb:paper:1:D516', 'paper_and_name', 1),
    keyed('b', 'petdb:paper:1:D516', 'paper_and_name', 3),
    keyed('c', 'petdb:paper:2:D516', 'paper_and_name', 8),
    keyed('d', 'petdb:analysis:d', 'analysis', 10),
    analysed('e', 'E', [measurement('MgO', 6)]),
  ];

  it('are merged by paper and name, and counted for the notice', () => {
    // 2, 8, 10, and 6.
    expect(onlyRow(analyses)).toMatchObject({ n: 4, nSamples: 4, nAnalyses: 5, median: 7 });
    expect(describeAnalyses(analyses, ['MgO']).withoutSampleId).toBe(4);
  });
});

describe('what the notices report', () => {
  const facts = (analyses: readonly ReducedAnalysis[], variable = 'MgO') => {
    const { variables, ...whole } = describeAnalyses(analyses, [variable]);
    const [only] = variables;
    if (!only) throw new Error('One variable gives one set of facts.');
    return { ...whole, ...only };
  };

  it('counts averages among the analyses used', () => {
    const analyses = [
      analysed('a', 'A', [measurement('MgO', 1)], { isAverage: true }),
      analysed('b', 'A', [measurement('MgO', 1, { repeatsAnalysis: 'a' })], {
        isAverage: true,
        paper: 2,
        repeatsAnalysis: 'a',
      }),
      analysed('c', 'C', [measurement('MgO', 1)], { isAverage: false }),
      analysed('d', 'D', [measurement('SiO2', 1)], { isAverage: true }),
    ];
    expect(facts(analyses)).toMatchObject({ averages: 1, reprinted: 1 });
    expect(onlyRow(analyses).nAverages).toBe(1);
  });

  it('counts calculated values, and none that a reprint repeats', () => {
    const calculated = { method: 'CALC' };
    const analyses = [
      analysed('a', 'A', [measurement('MgO', 16.15, calculated)]),
      analysed('b', 'A', [measurement('MgO', 16.15, { ...calculated, repeatsAnalysis: 'a' })], {
        paper: 2,
        repeatsAnalysis: 'a',
      }),
      analysed('c', 'C', [measurement('MgO', 11, { method: 'XRF' }), measurement('MgO', 12)]),
      analysed('d', 'D', [measurement('CO2', 1, calculated)]),
    ];
    expect(facts(analyses).calculated).toBe(1);
    expect(facts(analyses, 'CO2').calculated).toBe(1);
  });

  it('counts analyses that hold several values, not equal ones', () => {
    const analyses = [
      analysed('a', 'A', [measurement('MgO', 1), measurement('MgO', 2)]),
      analysed('b', 'B', [measurement('MgO', 1), measurement('MgO', 1)]),
      analysed('c', 'C', [measurement('MgO', 1), measurement('SiO2', 2)]),
      // Two units can't be compared, so nothing says that they differ.
      analysed('d', 'D', [measurement('MgO', 1), measurement('MgO', 2, { unit: 'mol%' })]),
    ];
    expect(facts(analyses).unequalRepeats).toBe(1);
  });

  it('counts mass fractions above the whole, in either unit', () => {
    const analyses = samplesOf(99, 100, 100.1);
    expect(facts(analyses).aboveWhole).toBe(1);
    const nickel = [999_999, 1_000_000, 1_000_001].map((value, index) =>
      analysed(`n${index}`, `s${index}`, [measurement('Ni', value, { unit: 'ppm' })]),
    );
    expect(facts(nickel, 'Ni').aboveWhole).toBe(1);
    // An age is no share of anything.
    const age = [analysed('a', 'A', [measurement('AGE', 4_560, { unit: 'Ma' })])];
    expect(facts(age, 'AGE').aboveWhole).toBe(0);
  });

  it('gives the zeros, and the units by number of values', () => {
    const analyses = [
      ...samplesOf(0, 0, 5),
      analysed('x', 'X', [measurement('MgO', 3, { unit: 'mol%' })]),
    ];
    expect(facts(analyses)).toMatchObject({ zeros: 2, units: ['wt%', 'mol%'] });
  });

  describe('values far from the rest that were recorded in another unit', () => {
    /** One analysis of its own for each number, all recorded in one unit. */
    const recorded = (
      reportedUnit: string,
      values: readonly number[],
      { code = 'K2O', substance = 'rock', unit = 'wt%' } = {},
    ) =>
      values.map((value, index) =>
        analysed(
          `${substance}-${reportedUnit}-${index}`,
          `${substance}-${reportedUnit}-${index}`,
          [measurement(code, value, { reportedUnit, unit })],
          { substance },
        ),
      );

    it('are counted by unit, with the unit most values have', () => {
      // 0.57 wt% of K2O filed as 0.57 ppm, as in GARCIA, 1993, beside values filed as wt%.
      const analyses = [
        ...recorded('wt%', [0.49, 0.5, 0.52]),
        ...recorded('ppm', [0.000057, 0.00006]),
      ];
      expect(facts(analyses, 'K2O').unlikelyUnits).toEqual([
        {
          comparedWith: { count: 3, unit: 'wt%' },
          count: 2,
          isLarger: false,
          substance: 'rock',
          unit: 'ppm',
        },
      ]);
    });

    it('are also those that come out larger', () => {
      const analyses = [
        ...recorded('ppm', [0.08, 0.09, 0.1], { code: 'S', unit: 'ppm' }),
        ...recorded('wt%', [900, 1_000], { code: 'S', unit: 'ppm' }),
      ];
      expect(facts(analyses, 'S').unlikelyUnits).toMatchObject([
        { comparedWith: { count: 3, unit: 'ppm' }, count: 2, isLarger: true, unit: 'wt%' },
      ]);
    });

    it('differ by more than 1,000 times in the median, not in one value', () => {
      const ratio = (value: number) =>
        facts([...recorded('wt%', [1, 1, 1]), ...recorded('ppm', [value])], 'K2O').unlikelyUnits
          .length;
      expect(ratio(0.001)).toBe(0);
      expect(ratio(0.000999)).toBe(1);
      const oneOff = [...recorded('wt%', [1, 1, 1]), ...recorded('ppm', [0.00001, 1, 1])];
      expect(facts(oneOff, 'K2O').unlikelyUnits).toEqual([]);
    });

    it('are compared by the size of the unit, whatever it is called', () => {
      const analyses = [
        ...recorded('ppb', [0.5, 0.5], { code: 'Ir', unit: 'ppm' }),
        ...recorded('ng/g', [0.0001], { code: 'Ir', unit: 'ppm' }),
      ];
      expect(facts(analyses, 'Ir').unlikelyUnits).toEqual([]);
      const micro = [
        ...recorded('wt%', [1, 1, 1, 1]),
        ...recorded('ppm', [0.0001, 0.0001]),
        ...recorded('\u00b5g/g', [0.0001]),
      ];
      expect(facts(micro, 'K2O').unlikelyUnits).toMatchObject([
        { count: 3, unit: 'ppm or \u00b5g/g' },
      ]);
    });

    it('are compared within one substance', () => {
      const analyses = [
        ...recorded('wt%', [10, 10], { substance: 'FELDSPAR' }),
        ...recorded('ppm', [0.001], { substance: 'OLIVINE' }),
      ];
      expect(facts(analyses, 'K2O').unlikelyUnits).toEqual([]);
    });

    it('leave out zeros, ages, and units with no size', () => {
      const zeros = [...recorded('wt%', [1, 1]), ...recorded('ppm', [0, 0])];
      expect(facts(zeros, 'K2O').unlikelyUnits).toEqual([]);
      const ages = [
        ...recorded('Ma', [100, 120], { code: 'AGE', unit: 'Ma' }),
        ...recorded('ka', [0.01], { code: 'AGE', unit: 'Ma' }),
      ];
      expect(facts(ages, 'AGE').unlikelyUnits).toEqual([]);
      const moles = [...recorded('wt%', [1, 1]), ...recorded('mol%', [0.0001], { unit: 'mol%' })];
      expect(facts(moles, 'K2O').unlikelyUnits).toEqual([]);
    });
  });

  it('has an entry for a variable without values', () => {
    expect(facts([], 'MgO')).toEqual({
      aboveWhole: 0,
      averages: 0,
      calculated: 0,
      reprinted: 0,
      unlikelyUnits: [],
      unequalRepeats: 0,
      units: [],
      variable: 'MgO',
      withoutSampleId: 0,
      zeros: 0,
    });
  });
});
