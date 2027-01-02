/**
 * @fileoverview The whole pipeline over the recorded analyses of Apollo 15 sample 15555, whole rock:
 * 26 analyses, three of them reprints, and a median of 11.3 wt% MgO over the other 23.
 * @module tests/services/measurements/recorded-analyses
 */

import { describe, expect, it } from 'vitest';
import { finishScan, reduceRecord } from '@/services/earthchem/analysis-reduction.js';
import { analysisRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import { attributeValues } from '@/services/measurements/counted-values.js';
import { buildSampleTable } from '@/services/measurements/sample-rows.js';
import { describeAnalyses, summarize } from '@/services/measurements/statistics.js';
import { catalogVariables } from '@/services/vocabulary/variable-catalog.js';
import { resolveVariables } from '@/services/vocabulary/vocabulary-service.js';
import { recorded } from '../../helpers/recorded.js';
import { recordedVocabulary } from '../../helpers/vocabularies.js';

const vocabulary = recordedVocabulary('astromat-vocabularies-variables-some');
const { nameOf } = catalogVariables(vocabulary.nodes);
const records = recorded('astromat-search-apollo-15555-whole-rock').data.map((entry) =>
  analysisRecordSchema.parse(entry),
);

async function scan(...inputs: string[]) {
  const { variables } = resolveVariables(inputs, vocabulary);
  const reduced = records.map((record) => reduceRecord(record, 'astromat', nameOf));
  return finishScan(reduced, variables, nameOf);
}

/** Found by comparing the recorded values of each pair, not by the code under test. */
const REPRINTS = [
  // Cuttitta 1973 after Christian 1972: 23 of 24 shared values, and copper as 0.13 for 13.
  ['52931-1546-R-10', '52931-226-R-8'],
  // Nava 1974 after Schnetzler 1972: 11 shared, some with a decimal place more.
  ['52931-463-R-3', '52931-1924-R-1'],
  // Chappell 1973 after Chappell 1972: 13 of 13.
  ['52931-875-R-9', '52931-11228-R-1'],
];

describe('Apollo 15 sample 15555', () => {
  it('has three reprints among 26 analyses', async () => {
    const analyses = await scan('MgO');
    expect(analyses).toHaveLength(26);
    expect(
      analyses.flatMap(({ analysisId, repeatsAnalysis }) =>
        repeatsAnalysis === undefined ? [] : [[analysisId, repeatsAnalysis]],
      ),
    ).toEqual(REPRINTS);
  });

  it('has a median of 11.3 wt% MgO over the other 23', async () => {
    const values = attributeValues(await scan('MgO'), ['MgO']);
    const options = { sampled: false, variables: ['MgO'] } as const;
    const numbers = { median: 11.3, unit: 'wt%', nAnalyses: 23, nReprinted: 3, nSamples: 1 };
    expect(await summarize(values, { ...options, per: 'analysis' })).toMatchObject([
      { ...numbers, n: 23, min: 10.96, max: 16.15 },
    ]);
    expect(await summarize(values, { ...options, per: 'sample' })).toMatchObject([
      { ...numbers, n: 1 },
    ]);
    expect(await describeAnalyses(values, ['MgO'])).toMatchObject({
      reprinted: 3,
      withoutSampleId: 0,
    });
  });

  it('leaves out the misprinted copper of a reprint', async () => {
    const analyses = await scan('Cu');
    const values = analyses.flatMap(({ measurements }) => measurements);
    expect(values.filter(({ value }) => value === 0.13)).toMatchObject([
      { repeatsAnalysis: '52931-226-R-8' },
    ]);
    const options = { per: 'analysis', sampled: false, variables: ['Cu'] } as const;
    const [copper] = await summarize(attributeValues(analyses, ['Cu']), options);
    expect(copper?.min).toBeGreaterThan(0.13);
  });

  it('gives an original the elements that only its reprint has', async () => {
    const analyses = await scan('MgO', 'Ga');
    const { rows } = await buildSampleTable(attributeValues(analyses, ['MgO', 'Ga']), {
      per: 'analysis',
      requireAll: false,
      variables: [{ id: 'MgO' }, { id: 'Ga' }],
    });
    expect(rows).toHaveLength(23);
    const row = rows.find((each) => each.per === 'analysis' && each.analysisId === '52931-226-R-8');
    expect(row?.values.map(({ variable }) => variable)).toEqual(['MgO', 'Ga']);
    expect(row).toMatchObject({ publication: { citationNumber: 90, year: 1972 } });
  });
});

describe('Astromat publication 3612 MU_Nd142', () => {
  const muRecords = recorded('astromat-search-mu-nd142-3612').data.map((entry) =>
    analysisRecordSchema.parse(entry),
  );
  const byCode = (_group: string, code: string) => code;

  it('summarizes MU_Nd142 in ppm with median -9.1 across 23 samples and 31 analyses', async () => {
    const reduced = muRecords.map((record) => reduceRecord(record, 'astromat', byCode));
    const analyses = await finishScan(
      reduced,
      [{ code: 'MU_Nd142', groups: ['IS'], id: 'MU_Nd142', input: 'MU_Nd142' }],
      byCode,
    );
    const values = attributeValues(analyses, ['MU_Nd142']);
    const [row] = await summarize(values, {
      per: 'sample',
      sampled: false,
      variables: ['MU_Nd142'],
    });
    expect(row).toMatchObject({
      variable: 'MU_Nd142',
      unit: 'ppm',
      n: 23,
      nSamples: 23,
      nAnalyses: 31,
      median: -9.1,
      min: -39.55,
      max: -0.1,
    });
    const facts = await describeAnalyses(values, ['MU_Nd142']);
    expect(facts.variables).toMatchObject([
      { variable: 'MU_Nd142', aboveWhole: 0, unlikelyUnits: [], units: ['ppm'] },
    ]);
  });
});
