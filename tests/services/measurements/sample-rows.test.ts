/**
 * @fileoverview Variables side by side: one row per sample or per analysis, what a reprint adds to the
 * row of its original, and the order and totals of the table. Values are made up.
 * @module tests/services/measurements/sample-rows
 */

import { describe, expect, it } from 'vitest';
import { attributeValues } from '@/services/measurements/counted-values.js';
import { buildSampleTable, type SampleTable } from '@/services/measurements/sample-rows.js';
import type { AnalysisSample, Measurement, ReducedAnalysis } from '@/services/types.js';
import { analysis, measurement, variable } from '../../helpers/builders.js';

function analysed(
  id: string,
  sampleId: string,
  measurements: readonly Measurement[],
  {
    sample,
    ...others
  }: Partial<Omit<ReducedAnalysis, 'sample'>> & {
    readonly sample?: Partial<AnalysisSample>;
  } = {},
): ReducedAnalysis {
  const base = analysis(sampleId).sample;
  return analysis(id, {
    measurements,
    publication: { citationNumber: 1, code: 'P1' },
    ...others,
    sample: { ...base, id: sampleId, key: `petdb:${sampleId}`, ...sample },
  });
}

const VARIABLES = ['MgO', 'Sr87_Sr86', 'E_Nd'].map((code) => variable(code));

async function table(
  analyses: readonly ReducedAnalysis[],
  { variables = VARIABLES, ...options }: Partial<Parameters<typeof buildSampleTable>[1]> = {},
): Promise<SampleTable> {
  const ids = variables.map(({ id }) => id);
  return buildSampleTable(attributeValues(analyses, ids), {
    per: 'sample',
    requireAll: false,
    variables,
    ...options,
  });
}

/** Each row's values by variable. */
const valuesOf = ({ rows }: SampleTable) =>
  rows.map(({ values }) => Object.fromEntries(values.map((row) => [row.variable, row.value])));

const mgo = (value: number, overrides = {}) => measurement('MgO', value, overrides);
const strontium = (value: number, overrides = {}) =>
  measurement('Sr87_Sr86', value, { unit: 'unitless', ...overrides });
const neodymium = (value: number, overrides = {}) =>
  measurement('E_Nd', value, { unit: 'unitless', ...overrides });

describe('a row for each sample', () => {
  it('joins the medians of separate analyses', async () => {
    const { rows, totalMeasurements } = await table([
      analysed('a', 'A', [mgo(7), mgo(8)]),
      analysed('b', 'A', [mgo(12)]),
      analysed('c', 'A', [strontium(0.703)], { publication: { citationNumber: 2, code: 'P2' } }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      per: 'sample',
      sampleKey: 'petdb:A',
      sampleId: 'A',
      nAnalyses: 3,
      nPublications: 2,
      values: [
        { variable: 'MgO', unit: 'wt%', value: 8, n: 3, min: 7, max: 12 },
        { variable: 'Sr87_Sr86', unit: 'unitless', value: 0.703, n: 1, min: 0.703, max: 0.703 },
      ],
    });
    expect(totalMeasurements).toBe(4);
  });

  it('keeps substances apart', async () => {
    const { rows, totalSamples } = await table([
      analysed('a', 'A', [mgo(8)]),
      analysed('b', 'A', [mgo(48)], { substance: 'OLIVINE' }),
    ]);
    expect(rows.map(({ substance }) => substance)).toEqual(['OLIVINE', 'rock']);
    expect(totalSamples).toBe(1);
  });

  it('has the name most analyses use, and every place and setting', async () => {
    const place = (name: string) => ({ name, type: 'RIFT' });
    const { rows } = await table([
      analysed('a', 'A', [mgo(1)], { sample: { name: '15555,950', features: [place('X')] } }),
      analysed('b', 'A', [mgo(2)], {
        sample: { name: '15555', features: [place('X'), place('Y')], tectonicSettings: ['S'] },
      }),
      analysed('c', 'A', [mgo(3)], { sample: { name: '15555', latitude: 1, longitude: 2 } }),
    ]);
    expect(rows[0]).toMatchObject({
      name: '15555',
      features: [place('X'), place('Y')],
      tectonicSettings: ['S'],
      latitude: 1,
      longitude: 2,
    });
  });

  it('aggregates sampleComment, tephra, volcano, and volcanoNumber via mostCommon across partial-null analyses (#41)', async () => {
    const { rows } = await table([
      analysed('a', 'A', [mgo(1)], { sample: {} }),
      analysed('b', 'A', [mgo(2)], {
        sample: {
          sampleComment: 'RING TRENCH GROUP',
          tephra: 'A01_A8',
          volcano: 'ALUTO',
          volcanoNumber: '221270',
        },
      }),
      analysed('c', 'A', [mgo(3)], {
        sample: {
          sampleComment: 'RING TRENCH GROUP',
          volcano: 'ALUTO',
          volcanoNumber: '221270',
        },
      }),
      analysed('d', 'A', [mgo(4)], {
        sample: {
          sampleComment: 'MINOR NOTE',
          tephra: 'B02',
          volcano: 'SUSWA',
          volcanoNumber: '222110',
        },
      }),
    ]);
    // Partial-null analyses do not overwrite recorded values; ties break deterministically by compareText.
    expect(rows[0]).toMatchObject({
      sampleComment: 'RING TRENCH GROUP',
      tephra: 'A01_A8',
      volcano: 'ALUTO',
      volcanoNumber: '221270',
    });

    const { rows: empty } = await table([analysed('e', 'E', [mgo(5)])]);
    for (const field of ['sampleComment', 'tephra', 'volcano', 'volcanoNumber']) {
      expect(empty[0]).not.toHaveProperty(field);
    }
  });

  it('leaves a variable without a value out, and never makes it zero', async () => {
    expect(valuesOf(await table([analysed('a', 'A', [mgo(0)])]))).toEqual([{ MgO: 0 }]);
  });

  it('omits analysis-only fields even when the underlying analysis carries them', async () => {
    const { rows } = await table([
      analysed('a', 'A', [mgo(7, { laboratory: 'L1', method: 'EMP' })], {
        comment: 'bomb digestion',
        grain: 'PC',
        heated: false,
        inclusionSize: '21 diameter(µm)',
        isAverage: false,
        mineralSize: '0.4-2.0 mm',
        recordedMaterial: 'INCLUSION',
        rimCore: 'Rim',
        spot: 'm1_ol5',
        temperature: '1250',
      }),
    ]);
    expect(rows).toHaveLength(1);
    for (const analysisOnly of [
      'analysisId',
      'comment',
      'grain',
      'heated',
      'inclusionSize',
      'isAverage',
      'laboratory',
      'material',
      'mineralSize',
      'publication',
      'rimCore',
      'spot',
      'temperature',
    ]) {
      expect(rows[0]).not.toHaveProperty(analysisOnly);
    }
  });
});

describe('a row for each analysis', () => {
  it('keeps what was measured together, with the median of unequal repeats', async () => {
    const { rows } = await table(
      [
        analysed('b', 'A', [mgo(7, { laboratory: 'L1', method: 'EMP' }), mgo(9)], {
          comment: 'bomb digestion',
          isAverage: true,
          recordedMaterial: 'GLASS',
        }),
        analysed('a', 'A', [
          mgo(5, { laboratory: 'L1', method: 'XRF' }),
          strontium(0.7, { laboratory: 'L2', method: 'TIMS' }),
        ]),
      ],
      { per: 'analysis' },
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      analysisId: 'a',
      nAnalyses: 1,
      laboratory: 'L1 | L2',
      methods: ['XRF', 'TIMS'],
    });
    expect(rows[1]).toMatchObject({
      analysisId: 'b',
      comment: 'bomb digestion',
      isAverage: true,
      material: 'GLASS',
      values: [{ variable: 'MgO', value: 8, n: 2, min: 7, max: 9 }],
    });
  });

  it('carries spot, heating, crystal type, rim/core, and sizes, keeping false and omitting absent ones', async () => {
    const { rows } = await table(
      [
        analysed('a', 'A', [mgo(9.7)], {
          heated: true,
          inclusionSize: '45 diameter(µm)',
          rimCore: 'Rim',
          spot: 'OL4',
          temperature: '1285',
        }),
        analysed('b', 'A', [mgo(8.2)], {
          grain: 'PC',
          heated: false,
          mineralSize: '0.4-2.0 mm',
          rimCore: 'Core',
          spot: 'NMI1a',
        }),
        analysed('c', 'A', [mgo(7.1)]),
      ],
      { per: 'analysis' },
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      analysisId: 'a',
      spot: 'OL4',
      heated: true,
      temperature: '1285',
      rimCore: 'Rim',
      inclusionSize: '45 diameter(µm)',
    });
    expect(rows[0]).not.toHaveProperty('grain');
    expect(rows[0]).not.toHaveProperty('mineralSize');
    expect(rows[1]).toMatchObject({
      analysisId: 'b',
      spot: 'NMI1a',
      heated: false,
      grain: 'PC',
      rimCore: 'Core',
      mineralSize: '0.4-2.0 mm',
    });
    expect(rows[1]).not.toHaveProperty('temperature');
    for (const absent of [
      'spot',
      'heated',
      'temperature',
      'grain',
      'rimCore',
      'inclusionSize',
      'mineralSize',
    ]) {
      expect(rows[2]).not.toHaveProperty(absent);
    }
  });

  it('sorts joined laboratories deterministically by code unit while keeping methods array order (#36)', async () => {
    const { rows } = await table(
      [
        analysed('a', 'A', [
          mgo(7.5, { laboratory: 'ZHEJIANG UNIVERSITY', method: 'LA-ICPMS' }),
          strontium(0.703, {
            laboratory: 'THE SECOND INSTITUTE OF OCEANOGRAPHY',
            method: 'EMP',
          }),
        ]),
        analysed('b', 'B', [
          mgo(8.1, { laboratory: 'UNIVERSITY OF TASMANIA', method: 'XRF' }),
          strontium(0.704, { laboratory: 'MONASH UNIVERSITY', method: 'TIMS' }),
        ]),
        analysed('c', 'C', [
          mgo(8.5, { laboratory: 'oceanic lab', method: 'EMP' }),
          strontium(0.705, { laboratory: 'SPREADING LAB', method: 'LA-ICPMS' }),
        ]),
      ],
      { per: 'analysis' },
    );
    expect(rows.map((row) => (row.per === 'analysis' ? row.laboratory : undefined))).toEqual([
      'THE SECOND INSTITUTE OF OCEANOGRAPHY | ZHEJIANG UNIVERSITY',
      'MONASH UNIVERSITY | UNIVERSITY OF TASMANIA',
      // Code-unit order: uppercase 'S' (83) precedes lowercase 'o' (111).
      'SPREADING LAB | oceanic lab',
    ]);
    // Inline rows[].methods preserves existing record order.
    expect(rows[0]?.methods).toEqual(['LA-ICPMS', 'EMP']);
    expect(rows[1]?.methods).toEqual(['XRF', 'TIMS']);
  });

  it('carries sampleComment, tephra, volcano, and volcanoNumber onto per-analysis rows (#41)', async () => {
    const { rows } = await table(
      [
        analysed('a', 'A', [mgo(7.4)], {
          sample: {
            sampleComment: 'PUMICE #3',
            tephra: 'PUMICE #3',
            volcano: 'BOSET-BERICHA',
            volcanoNumber: '221210',
          },
        }),
      ],
      { per: 'analysis' },
    );
    expect(rows[0]).toMatchObject({
      sampleComment: 'PUMICE #3',
      tephra: 'PUMICE #3',
      volcano: 'BOSET-BERICHA',
      volcanoNumber: '221210',
    });
  });
});

describe('a reprint', () => {
  const analyses = [
    analysed('a', 'A', [mgo(11, { method: 'XRF' })]),
    analysed(
      'b',
      'A',
      [mgo(11, { repeatsAnalysis: 'a' }), strontium(0.699, { laboratory: 'L2', method: 'TIMS' })],
      { publication: { citationNumber: 2, code: 'P2' }, repeatsAnalysis: 'a' },
    ),
  ];

  it.each(['sample', 'analysis'] as const)('adds what its original lacks, per %s', async (per) => {
    const { rows, totalMeasurements } = await table(analyses, { per });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ nAnalyses: 1, methods: ['XRF', 'TIMS'] });
    expect(valuesOf(await table(analyses, { per }))).toEqual([{ MgO: 11, Sr87_Sr86: 0.699 }]);
    expect(rows[0]?.values.map(({ n }) => n)).toEqual([1, 1]);
    expect(totalMeasurements).toBe(2);
  });

  it('counts as a paper of the sample for what it adds, and not for what it repeats', async () => {
    expect((await table(analyses)).rows[0]).toMatchObject({ nAnalyses: 1, nPublications: 2 });
    const magnesium = await table(analyses, { variables: [variable('MgO')] });
    expect(magnesium.rows[0]).toMatchObject({ nAnalyses: 1, nPublications: 1 });
  });

  it('gives its value to the analysis of the original', async () => {
    const [row] = (await table(analyses, { per: 'analysis' })).rows;
    expect(row).toMatchObject({ analysisId: 'a', publication: { citationNumber: 1 } });
    const { counted, repeated } = attributeValues(analyses, ['MgO', 'Sr87_Sr86']);
    expect(
      counted.map(({ analysis: of, recordedIn }) => [of.analysisId, recordedIn.analysisId]),
    ).toEqual([
      ['a', 'a'],
      ['a', 'b'],
    ]);
    expect(repeated.map(({ recordedIn }) => recordedIn.analysisId)).toEqual(['b']);
  });
});

describe('the table', () => {
  const analyses = [
    analysed('a', 'C', [mgo(1), strontium(0.7), neodymium(8)]),
    analysed('b', 'B', [mgo(1), strontium(0.7)]),
    analysed('c', 'B', [neodymium(9)]),
    analysed('e', 'A', [mgo(1)], { substance: 'OLIVINE' }),
    analysed('d', 'A', [mgo(2)], { substance: 'OLIVINE' }),
    analysed('f', 'A', [mgo(3)]),
  ];

  it('orders rows by variables present, then sample, substance, and analysis', async () => {
    expect(
      (await table(analyses)).rows.map(({ sampleKey, substance }) => [sampleKey, substance]),
    ).toEqual([
      ['petdb:B', 'rock'],
      ['petdb:C', 'rock'],
      ['petdb:A', 'OLIVINE'],
      ['petdb:A', 'rock'],
    ]);
    const ids = async (order: readonly ReducedAnalysis[]) => {
      const { rows } = await table(order, { per: 'analysis' });
      return rows.map((row) => row.per === 'analysis' && row.analysisId);
    };
    expect(await ids(analyses)).toEqual(['a', 'b', 'd', 'e', 'f', 'c']);
    expect(await ids(analyses.toReversed())).toEqual(await ids(analyses));
  });

  it('counts samples by variable, and those with every variable', async () => {
    expect(await table(analyses)).toMatchObject({
      samplesPerVariable: [
        { variable: 'MgO', unit: 'wt%', samples: 3 },
        { variable: 'Sr87_Sr86', unit: 'unitless', samples: 2 },
        { variable: 'E_Nd', unit: 'unitless', samples: 2 },
      ],
      samplesWithAll: 2,
      totalSamples: 3,
      totalMeasurements: 9,
    });
  });

  it('keeps only whole rows when every variable is required, and says how many samples have them', async () => {
    const perSample = await table(analyses, { requireAll: true });
    expect(perSample.rows.map(({ sampleKey }) => sampleKey)).toEqual(['petdb:B', 'petdb:C']);
    expect(perSample).toMatchObject({ samplesWithAll: 2, totalSamples: 3, totalMeasurements: 6 });
    // Sample B has all three, in two analyses.
    const perAnalysis = await table(analyses, { per: 'analysis', requireAll: true });
    expect(perAnalysis.rows).toHaveLength(1);
    expect(perAnalysis).toMatchObject({ samplesWithAll: 2, totalMeasurements: 3 });
  });

  it('gives a second unit a column of its own, and counts the variable once', async () => {
    const { rows, samplesPerVariable } = await table(
      [
        analysed('a', 'A', [mgo(1), mgo(2, { unit: 'mol%' })]),
        analysed('b', 'B', [mgo(3), strontium(0.7)]),
      ],
      { variables: [variable('MgO'), variable('Sr87_Sr86')] },
    );
    expect(samplesPerVariable.map(({ unit }) => unit)).toEqual(['wt%', 'mol%', 'unitless']);
    expect(rows.map(({ sampleKey }) => sampleKey)).toEqual(['petdb:B', 'petdb:A']);
  });

  it('is empty without values, those set aside included', async () => {
    const unread: Measurement = { ...mgo(0), problem: 'not_a_number', value: null };
    for (const nothing of [[], [analysed('a', 'A', [unread])]]) {
      expect(await table(nothing)).toEqual({
        rows: [],
        samplesPerVariable: [],
        samplesWithAll: 0,
        totalMeasurements: 0,
        totalSamples: 0,
      });
    }
  });
});
