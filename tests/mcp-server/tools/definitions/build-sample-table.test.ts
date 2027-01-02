/**
 * @fileoverview `rockchem_build_sample_table` over recorded analyses, with the real sources and a real
 * DuckDB canvas: rows per sample and per analysis, what is staged and read back with SQL, each notice,
 * each declared failure, pages, and inputs as people type them. Records are recorded ones unless a test
 * says that it made them up. The numbers expected here were worked out from the recordings with a
 * separate reading of the design's rules. Every answer is also checked for the same data on both
 * surfaces.
 * @module tests/mcp-server/tools/definitions/build-sample-table
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleTable } from '@/mcp-server/tools/definitions/build-sample-table.tool.js';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { initCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { declaredKeys, expectBothSurfaces, filledKeys } from '../../../helpers/both-surfaces.js';
import {
  ABSOLUTE_CAP_MS,
  brokenCanvas,
  openCanvas,
  sharingState,
  type TestCanvas,
  TTL_MS,
  textOf,
} from '../../../helpers/canvas.js';
import {
  type FakeDatabase,
  type FakeDatabaseOptions,
  hexId,
  installFakeDatabase,
  type RawRecord,
  rawRecords,
  rawValue,
} from '../../../helpers/fake-database.js';
import {
  answerAfter,
  finish,
  hangs,
  json,
  type SentRequest,
  stalls,
  status,
} from '../../../helpers/fake-network.js';
import { installNamedSamples } from '../../../helpers/named-samples.js';
import { recorded, recordedEntry } from '../../../helpers/recorded.js';
import {
  type Arguments,
  callTool,
  expectFailure,
  holds,
  leavesAfter,
  refuse,
  sentTo,
  succeed,
  tablesOf,
} from '../../../helpers/tool-calls.js';

type Table = z.output<typeof buildSampleTable.output>;
type Row = Table['rows'][number];
type Canvas = NonNullable<Table['canvas']>;

const { InvalidParams, NotFound, RateLimited, RequestCancelled, ServiceUnavailable, Timeout } =
  JsonRpcErrorCode;
const { ValidationError } = JsonRpcErrorCode;

const STARTED_AT = Date.parse('2026-12-23T12:00:00Z');

const entriesOf = (name: string) => recorded(name).data;

/** Every analysis of the nine samples that share the name `13-2`: 30, from ten papers. */
const THIRTEEN = entriesOf('petdb-search-names-13-2');

/** Every whole-rock analysis of Apollo sample 15555 with MgO: 26, of which three are reprints. */
const APOLLO = entriesOf('astromat-search-apollo-15555-whole-rock');
const APOLLO_ID = 'QNKEkXQBpybrwNsBFdy-';
const APOLLO_INPUT = { database: 'astromat', samples: [APOLLO_ID], material: 'whole_rock' };

/** The seven samples named `13-2` that have MgO, SiO2, or La. */
const [AII, KAK, WAS, KOP, MOA, CYA, DAR] = [
  'bf95b166',
  '04716389',
  '3b0fb5f1',
  'a3698e7e',
  'af284e7b',
  'fd6d4407',
  '3b2ff9c4',
].map((start) => {
  const found = THIRTEEN.find(({ sampleId }) => String(sampleId).startsWith(start));
  return `petdb:${found?.sampleId}`;
}) as [string, string, string, string, string, string, string];

let engine: TestCanvas;
let database: FakeDatabase;

/** A database with nothing cached of the one before it. */
function useDatabase(options: FakeDatabaseOptions): void {
  disposeDatabaseSources();
  initDatabaseSources();
  database = installFakeDatabase(options);
}

/** Empty scoped variable list so tests focusing on unrelated notices see no extra forms. */
function noScopedVariables({ parameters, url }: SentRequest): Response | undefined {
  const { size: _size, ...filters } = parameters;
  if (!url.pathname.endsWith('/variables') || Object.keys(filters).length === 0) return;
  return json({ status: 'success', data: [] });
}

/** A scoped variable list with one iron form and an unrelated oxide. */
function ironVocabulary({ parameters, url }: SentRequest): Response | undefined {
  if (!url.pathname.endsWith('/variables') || !parameters.geoFeatures) return;
  return json({
    status: 'success',
    data: [
      {
        name: 'MAJ',
        docCount: 28,
        subValues: [
          { name: 'Fe2O3', docCount: 20 },
          { name: 'MgO', docCount: 8 },
        ],
      },
    ],
  });
}

const build = (input: Arguments) => succeed<Table>(buildSampleTable, input);
const fail = (input: Arguments, signal?: AbortSignal) => refuse(buildSampleTable, input, signal);

/** Where an answer's tables are. */
function canvasOf({ canvas }: Table): Canvas {
  if (!canvas) throw new Error('Nothing was staged.');
  return canvas;
}

/** What the design words for a staged table. */
const staged = ({ canvas_id, measurements_table, rows_table }: Canvas) =>
  `The full table is staged on canvas ${canvas_id} as ${rows_table} and ${measurements_table}. Read the columns with rockchem_dataframe_describe, then query with rockchem_dataframe_query.`;

/** Rows of a query, through the tool that a caller would use for it. Its own tests check its text. */
async function sql(canvasId: string, query: string): Promise<Record<string, unknown>[]> {
  const result = await callTool(dataframeQuery, { canvas_id: canvasId, sql: query });
  if (result.isError) throw new Error(textOf(result));
  return (result.structuredContent as z.output<typeof dataframeQuery.output>).rows;
}

/** The value of each variable in a row, by its name. */
const valuesOf = ({ values }: Row) =>
  Object.fromEntries(values.map(({ value, variable }) => [variable, value]));

beforeAll(() => {
  engine = openCanvas();
});

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT });
  initCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
  useDatabase({});
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterAll(() => engine.close());

describe('a row for each sample', () => {
  /** The features stand for any filter. The fake database matches them all with every analysis. */
  const INPUT = {
    features: ['East Pacific Rise'],
    material: 'any',
    variables: ['MgO', 'SiO2', 'La'],
  };

  it('joins the separate analyses of a sample, those with most variables first', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await build(INPUT);
    expect(data.rows.map((row) => [row.sample_key, valuesOf(row)])).toEqual([
      [AII, { MgO: 6.26, SiO2: 50.67, La: 3.32 }],
      [KAK, { MgO: 5.97, SiO2: 50.8 }],
      [WAS, { MgO: 2.07, La: 4.48 }],
      // Two analyses each, so these are medians: of 44.25 and 45.79, and of 7.33 and 7.86.
      [KOP, { MgO: 45.02, SiO2: 42.59 }],
      [MOA, { MgO: 7.49, SiO2: 50.57 }],
      [CYA, { MgO: 7.595, SiO2: 50.385 }],
      [DAR, { La: 16.8 }],
    ]);
    expect(data).toMatchObject({
      total_rows: 7,
      total_samples: 7,
      total_measurements: 18,
      samples_with_all: 1,
      samples_per_variable: [
        { variable: 'MgO', unit: 'wt%', samples: 6 },
        { variable: 'SiO2', unit: 'wt%', samples: 5 },
        { variable: 'La', unit: 'ppm', samples: 3 },
      ],
      scan: [{ status: 'complete', analyses_read: 30, analyses_used: 30, matching_approx: 30 }],
    });
    expect(data).not.toHaveProperty('next_offset');
  });

  it('says where a sample is from and what its numbers rest on', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data, text } = await build(INPUT);
    expect(data.rows[0]).toEqual({
      sample_key: AII,
      sample_id: AII.slice('petdb:'.length),
      name: '13-2',
      parent: 'AII0107-7-013',
      database: 'petdb',
      sample_type: 'igneous > volcanic > mafic > BASALT',
      substance: 'rock',
      latitude: -37.833,
      longitude: -17.142,
      // La was measured apart from the oxides.
      n_analyses: 2,
      values: [
        { variable: 'MgO', unit: 'wt%', value: 6.26, n: 1, min: 6.26, max: 6.26 },
        { variable: 'SiO2', unit: 'wt%', value: 50.67, n: 1, min: 50.67, max: 50.67 },
        { variable: 'La', unit: 'ppm', value: 3.32, n: 1, min: 3.32, max: 3.32 },
      ],
    });
    const [perVariable, rows = []] = tablesOf(text);
    expect(perVariable).toEqual([
      { variable: 'MgO', unit: 'wt%', samples: '6' },
      { variable: 'SiO2', unit: 'wt%', samples: '5' },
      { variable: 'La', unit: 'ppm', samples: '3' },
    ]);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual({
      sample_key: AII,
      sample_id: `\`${AII.slice('petdb:'.length)}\``,
      name: '13-2',
      parent: 'AII0107-7-013',
      database: 'petdb',
      sample_type: 'igneous > volcanic > mafic > BASALT',
      substance: 'rock',
      latitude: '-37.833',
      longitude: '-17.142',
      n_analyses: '2',
      'MgO (wt%)': '6.26 (n 1)',
      'SiO2 (wt%)': '50.67 (n 1)',
      'La (ppm)': '3.32 (n 1)',
    });
    // A median comes with its range, and a variable that wasn't measured with nothing.
    expect(rows[3]).toMatchObject({
      'MgO (wt%)': '45.02 (n 2, 44.25 to 45.79)',
      'SiO2 (wt%)': '42.59 (n 2, 41.86 to 43.32)',
      'La (ppm)': '',
    });
  });

  it('counts a reprint once, and takes from it what its original lacks', async () => {
    useDatabase({ analyses: APOLLO });
    const { data } = await build({ ...APOLLO_INPUT, variables: ['MgO', 'Ga'] });
    expect(data.rows).toEqual([
      expect.objectContaining({
        sample_key: `astromat:${APOLLO_ID}`,
        // The name of eight analyses. The others give a split, such as 15555,950.
        name: '15555',
        n_analyses: 23,
        values: [
          { variable: 'MgO', unit: 'wt%', value: 11.3, n: 23, min: 10.96, max: 16.15 },
          // 4.6 ppm is in the reprint of 1973 alone.
          { variable: 'Ga', unit: 'ppm', value: 3.09, n: 3, min: 2.7, max: 4.6 },
        ],
      }),
    ]);
    expect(data).toMatchObject({ total_rows: 1, total_samples: 1, total_measurements: 26 });
    expect(data.rows[0]).not.toHaveProperty('publication');
  });

  it('cites the paper of a reprint only for what the original lacks', async () => {
    useDatabase({ analyses: APOLLO });
    const oxide = await build({ ...APOLLO_INPUT, variables: ['MgO'] });
    const both = await build({ ...APOLLO_INPUT, variables: ['MgO', 'Ga'] });
    const codes = ({ data }: typeof both) =>
      data.citation.flatMap(({ publications }) => publications.map(({ code }) => code));
    // The 26 analyses are from 17 papers, and two of those only repeat MgO that 1972 has.
    expect(oxide.data.citation[0]?.publication_count).toBe(15);
    expect(codes(oxide)).not.toContain('CUTTITTA,1973');
    expect(both.data.citation[0]?.publication_count).toBe(16);
    expect(codes(both)).toContain('CUTTITTA,1973');
  });

  it('keeps the minerals of a rock apart from it and from each other', async () => {
    // Made up: a rock, its olivine twice, and its spinel, all of one sample.
    const grain = (mineralName: string) => ({
      analysisType: 'Mineral Analysis',
      analyzedMaterialName: 'MINERAL',
      mineralName,
    });
    const kinds = [{}, grain('OLIVINE'), grain('Olivine'), grain('SPINEL')];
    const mgo = [8, 44, 46, 12];
    useDatabase({
      analyses: rawRecords(4, (index) => ({
        sampleId: hexId(9),
        variables: [rawValue('MgO', mgo[index] ?? 0)],
        ...kinds[index],
      })),
    });
    const { data } = await build({
      features: ['East Pacific Rise'],
      material: 'any',
      variables: ['MgO'],
    });
    expect(data.rows.map((row) => [row.substance, row.n_analyses, valuesOf(row).MgO])).toEqual([
      ['OLIVINE', 2, 45],
      ['SPINEL', 1, 12],
      ['rock', 1, 8],
    ]);
    expect(data).toMatchObject({
      total_rows: 3,
      total_samples: 1,
      samples_with_all: 1,
      samples_per_variable: [{ variable: 'MgO', samples: 1 }],
    });
  });
});

describe('a row for each analysis', () => {
  it('keeps apart what was measured apart, with its laboratory, method, and paper', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data, text } = await build({
      features: ['East Pacific Rise'],
      material: 'any',
      variables: ['MgO', 'SiO2', 'La'],
      per: 'analysis',
      limit: 20,
    });
    expect(data.rows.map((row) => [row.sample_key, valuesOf(row)])).toEqual([
      [KAK, { MgO: 5.97, SiO2: 50.8 }],
      [KOP, { MgO: 45.79, SiO2: 43.32 }],
      [KOP, { MgO: 44.25, SiO2: 41.86 }],
      [MOA, { MgO: 7.49, SiO2: 50.57 }],
      [AII, { MgO: 6.26, SiO2: 50.67 }],
      [CYA, { MgO: 7.33, SiO2: 50.07 }],
      [CYA, { MgO: 7.86, SiO2: 50.7 }],
      [WAS, { MgO: 2.07 }],
      [WAS, { La: 4.48 }],
      [DAR, { La: 16.8 }],
      [AII, { La: 3.32 }],
    ]);
    // The samples are counted as they are with a row for each.
    expect(data).toMatchObject({
      total_rows: 11,
      total_samples: 7,
      total_measurements: 18,
      samples_with_all: 1,
    });
    expect(data.rows.every(({ n_analyses }) => n_analyses === 1)).toBe(true);
    const [, , mcgill] = data.rows;
    expect(mcgill).toMatchObject({
      analysis_id: '843d1d0e32f676436c3503a0cc96eee8',
      material: 'WHOLE ROCK',
      methods: ['XRF'],
      laboratory: 'MCGILL UNIVERSITY',
      publication: { citation_number: 1751, code: 'KOPYLOVA, 2000', year: 2000 },
    });
    // A laboratory recorded as UNKNOWN is none.
    expect(data.rows[1]).not.toHaveProperty('laboratory');
    const [, rows = []] = tablesOf(text);
    expect(rows[2]).toMatchObject({
      analysis_id: `\`${mcgill?.analysis_id}\``,
      material: 'WHOLE ROCK',
      methods: 'XRF',
      laboratory: 'MCGILL UNIVERSITY',
      citation_number: '1751',
      publication: 'KOPYLOVA, 2000',
      year: '2000',
    });
  });

  it('has none for a reprint, whose own variables join the row of its original', async () => {
    useDatabase({ analyses: APOLLO });
    const { data } = await build({
      ...APOLLO_INPUT,
      variables: ['MgO', 'Ga'],
      per: 'analysis',
      limit: 50,
    });
    expect(data).toMatchObject({ total_rows: 23, total_measurements: 26 });
    const ids = data.rows.map(({ analysis_id }) => analysis_id);
    // Chappell 1973, Cuttitta 1973, and Nava 1974 print analyses of papers from 1972.
    for (const reprint of ['52931-875-R-9', '52931-1546-R-10', '52931-463-R-3']) {
      expect(ids).not.toContain(reprint);
    }
    expect(ids.slice(0, 3)).toEqual(['52931-12264-R-10', '52931-226-R-8', '52931-875-R-8']);
    // "Cannot be averaged" says nothing about whether it is an average.
    expect(data.rows[1]).not.toHaveProperty('is_average');
    expect(data.rows[1]).toMatchObject({
      name: '15555,27',
      // Of the reprint's gallium. How the original found MgO isn't recorded.
      methods: ['OES'],
      publication: { citation_number: 90, code: 'CHRISTIAN,1972', year: 1972 },
      values: [
        { variable: 'MgO', value: 11.2, n: 1 },
        { variable: 'Ga', value: 4.6, n: 1 },
      ],
    });
    const averages = data.rows.filter(({ is_average }) => is_average);
    expect(averages.map(({ analysis_id }) => analysis_id)).toEqual([
      '52931-10998-R-27',
      '52931-875-R-10',
    ]);
  });

  it('gives the median of unequal values in one analysis, and one of equal ones', async () => {
    useDatabase({
      analyses: rawRecords(2, (index) => ({
        variables:
          index === 0
            ? [rawValue('MgO', 7), rawValue('MgO', 8), rawValue('MgO', 8)]
            : [rawValue('MgO', 6), rawValue('MgO', 6)],
      })),
    });
    const { data, notices } = await build({
      features: ['East Pacific Rise'],
      variables: ['MgO'],
      per: 'analysis',
    });
    expect(data.rows.map(({ values }) => values)).toEqual([
      [{ variable: 'MgO', unit: 'wt%', value: 7.5, n: 2, min: 7, max: 8 }],
      [{ variable: 'MgO', unit: 'wt%', value: 6, n: 1, min: 6, max: 6 }],
    ]);
    expect(notices).toContain(
      'Some analyses record more than one value of a variable without saying how they differ: 1 for MgO.',
    );
  });

  it('keeps inline rows[] free of staged-only per-analysis fields', async () => {
    useDatabase({
      analyses: [
        {
          ...recordedEntry('petdb-search-inclusion', 3),
          analysisComment: 'rehomogenized',
          spotId: 'XL 16 MI 1',
          heated: 'YES',
          temperature: '1250',
          grain: 'PC',
          rimCore: 'Rim',
          inclusionSize: '82x47 μm',
          mineralSize: '0.4-2.0 mm',
          variables: [rawValue('MgO', 9.692)],
        },
      ],
    });
    for (const per of ['analysis', 'sample']) {
      const { data } = await build({
        features: ['Iceland'],
        material: 'inclusion',
        variables: ['MgO'],
        per,
      });
      expect(data.rows).toHaveLength(1);
      for (const stagedOnly of [
        'comment',
        'spot',
        'heated',
        'temperature',
        'grain',
        'rim_core',
        'inclusion_size',
        'mineral_size',
        'sample_comment',
        'tephra',
        'volcano',
        'volcano_number',
      ]) {
        expect(data.rows[0]).not.toHaveProperty(stagedOnly);
      }
    }
  });
});

describe('require_all', () => {
  const INPUT = {
    features: ['East Pacific Rise'],
    material: 'any',
    variables: ['MgO', 'SiO2', 'La'],
  };

  it('requires every variable to come from a selected laboratory before staging', async () => {
    const first = 'LABORATOIRE PIERRE SÜE';
    const second = 'UNIVERSITY OF CALIFORNIA - DAVIS';
    useDatabase({
      analyses: rawRecords(1, () => ({
        variables: [
          { ...rawValue('MgO', 7), laboratory: first },
          { ...rawValue('SiO2', 51), laboratory: second },
        ],
      })),
    });
    const input = { variables: ['MgO', 'SiO2'], require_all: true };
    const one = await build({ ...input, laboratories: [first] });
    expect(one.data.rows).toEqual([]);
    expect(one.data).not.toHaveProperty('canvas');
    const both = await build({ ...input, laboratories: [first, second] });
    expect(both.data).toMatchObject({ total_rows: 1, total_measurements: 2 });
    expect(both.data).toHaveProperty('canvas');
  });

  it('keeps the samples with every variable, and counts what is behind them', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data, notices } = await build({ ...INPUT, require_all: true });
    expect(data.rows.map((row) => [row.sample_key, valuesOf(row)])).toEqual([
      [AII, { MgO: 6.26, SiO2: 50.67, La: 3.32 }],
    ]);
    expect(data).toMatchObject({
      total_rows: 1,
      total_measurements: 3,
      // Counted before, so that it shows how much was left out.
      total_samples: 7,
      samples_with_all: 1,
      samples_per_variable: [{ samples: 6 }, { samples: 5 }, { samples: 3 }],
    });
    // The other seven papers have nothing in this table.
    expect(data.citation[0]?.publications).toEqual([
      expect.objectContaining({ code: 'HUMPHRIS, 1985', n_analyses: 2 }),
    ]);
    expect(data.citation[0]?.publication_count).toBe(1);
    expect(notices.some((notice) => notice.startsWith('No sample'))).toBe(false);
  });

  it('leaves total_samples as it was, which the text says', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data, text } = await build({ ...INPUT, require_all: true });
    expect(data).toMatchObject({ total_rows: 1, total_samples: 7 });
    expect(text).toContain('**total_samples, before require_all:** 7');
  });

  it('is off unless it is set', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await build({ ...INPUT, require_all: '' });
    expect(data.total_rows).toBe(7);
    expect(data.citation[0]?.publication_count).toBe(8);
  });

  it('leaves no row per analysis where the variables were measured apart, and says so', async () => {
    useDatabase({ analyses: THIRTEEN, other: noScopedVariables });
    const { data, notices, text } = await build({ ...INPUT, per: 'analysis', require_all: true });
    expect(data).toMatchObject({
      rows: [],
      total_rows: 0,
      total_samples: 7,
      total_measurements: 0,
      samples_with_all: 1,
      citation: [{ publications: [], publication_count: 0 }],
    });
    expect(data).not.toHaveProperty('canvas');
    expect(notices).toEqual([
      'No single analysis has every variable. samples_with_all counts the samples that have them in separate analyses. Set per to sample, leave out require_all, or request fewer variables.',
    ]);
    // The counts are still shown, and no empty table of rows.
    expect(tablesOf(text)).toHaveLength(1);
  });

  it('leaves no row per sample where none has every variable, and says so', async () => {
    useDatabase({ analyses: THIRTEEN, other: noScopedVariables });
    const { data, notices } = await build({
      ...INPUT,
      variables: ['MgO', 'La', 'LOI'],
      require_all: true,
    });
    expect(data).toMatchObject({ rows: [], total_rows: 0, samples_with_all: 0 });
    expect(data.samples_per_variable).toEqual([
      { variable: 'MgO', unit: 'wt%', samples: 6 },
      { variable: 'La', unit: 'ppm', samples: 3 },
      { variable: 'LOI', unit: 'wt%', samples: 2 },
    ]);
    expect(notices).toEqual([
      'No sample has every variable. samples_per_variable counts those that have each one. Leave out require_all, or request fewer variables.',
    ]);
  });

  it('takes either code of an end member for the one that was asked for', async () => {
    // Made up: two olivines, each with one of the codes PetDB has for forsterite, and one with neither.
    const olivines = [
      [rawValue('MgO', 48), rawValue('FO[EM]', 90, 'EM')],
      [rawValue('MgO', 45), rawValue('FORSTERITE', 85, 'EM')],
      [rawValue('MgO', 40)],
    ];
    const input = {
      features: ['East Pacific Rise'],
      material: 'any',
      variables: ['MgO', 'Fo'],
      require_all: true,
    };
    for (const per of ['sample', 'analysis']) {
      useDatabase({
        analyses: rawRecords(3, (index) => ({ variables: olivines[index] ?? [] })),
      });
      const { data, notices } = await build({ ...input, per });
      expect(data.rows.map(valuesOf)).toEqual(
        expect.arrayContaining([
          { MgO: 48, 'FO[EM]': 90 },
          { MgO: 45, FORSTERITE: 85 },
        ]),
      );
      expect(data).toMatchObject({ total_rows: 2, total_samples: 3, samples_with_all: 2 });
      expect(notices.some((notice) => notice.startsWith('No s'))).toBe(false);
    }
  });

  it('still needs both codes when both are asked for', async () => {
    const olivine = { variables: [rawValue('MgO', 48), rawValue('FO[EM]', 90, 'EM')] };
    useDatabase({ analyses: rawRecords(1, () => olivine) });
    const { data } = await build({
      features: ['East Pacific Rise'],
      material: 'any',
      variables: ['MgO', 'FO[EM]', 'FORSTERITE'],
      require_all: true,
    });
    expect(data).toMatchObject({ total_rows: 0, samples_with_all: 0 });
  });

  it('drops the notices about analyses that it left out', async () => {
    // Made up: a zero, an average, and a reported pair in samples without SiO2.
    const odd = { calcAvg: 'Y', variables: [rawValue('MgO', 0), rawValue('MgO', 1)] };
    const whole = { variables: [rawValue('MgO', 7), rawValue('SiO2', 50)] };
    useDatabase({
      analyses: rawRecords(3, (index) => (index === 0 ? whole : odd)),
      other: noScopedVariables,
    });
    const input = { features: ['East Pacific Rise'], material: 'rock', variables: ['MgO', 'SiO2'] };
    const all = await build(input);
    expect(all.notices).toEqual(
      expect.arrayContaining([
        '2 of the analyses are recorded as averages, which may summarize others counted here.',
        'Some values are zero, which may mean "not detected": 2 of MgO.',
        'Some analyses record more than one value of a variable without saying how they differ: 2 for MgO.',
      ]),
    );
    const { data, notices } = await build({ ...input, require_all: true });
    expect(data.total_rows).toBe(1);
    expect(notices).toEqual([expect.stringMatching(/^The full table is staged/)]);
  });
});

describe('the staged tables', () => {
  const THREE = {
    features: ['East Pacific Rise'],
    material: 'any',
    variables: ['MgO', 'SiO2', 'La'],
  };

  it('are named on both surfaces, with a random ending and the time they last', async () => {
    useDatabase({ analyses: THIRTEEN, other: noScopedVariables });
    const { data, notices, text } = await build(THREE);
    const { canvas_id, expires_at, measurements_table, rows_table } = canvasOf(data);
    expect(rows_table).toMatch(/^samples_[0-9a-z]{5}$/);
    expect(measurements_table).toBe(rows_table.replace('samples_', 'measurements_'));
    expect(Date.parse(expires_at)).toBeGreaterThanOrEqual(STARTED_AT + TTL_MS);
    expect(Date.parse(expires_at)).toBeLessThan(STARTED_AT + TTL_MS + 60_000);
    expect(notices).toEqual([staged(canvasOf(data))]);
    // Names to copy into SQL stand in code spans, without a backslash.
    expect(text).toContain(`\`${canvas_id}\``);
    expect(text).toContain(`\`${rows_table}\``);
    expect(text).toContain(`\`${measurements_table}\``);

    const perAnalysis = await build({ ...THREE, per: 'analysis' });
    expect(canvasOf(perAnalysis.data).rows_table).toMatch(/^analyses_[0-9a-z]{5}$/);
  });

  it('hold every row, not the page alone, with four columns for each variable', async () => {
    useDatabase({ analyses: THIRTEEN });
    const whole = await build(THREE);
    const { data } = await build({ ...THREE, limit: 2 });
    expect(data.rows).toHaveLength(2);
    const { canvas_id, rows_table } = canvasOf(data);
    const rows = await sql(
      canvas_id,
      `SELECT * EXCLUDE (features, tectonic_settings, methods) FROM ${rows_table} ORDER BY sample_key`,
    );
    const expected = whole.data.rows.map(({ values, ...row }) => {
      const columns = THREE.variables.flatMap((variable) => {
        const { max, min, n, value } = values.find((one) => one.variable === variable) ?? {};
        return [
          [variable, value ?? null],
          [`${variable}_n`, n ?? null],
          [`${variable}_min`, min ?? null],
          [`${variable}_max`, max ?? null],
        ];
      });
      // Only the Canadian peridotite has values from two papers.
      const publications = row.sample_key === KOP ? 2 : 1;
      return {
        geologic_age: null,
        sample_comment: null,
        tephra: null,
        volcano: null,
        volcano_number: null,
        ...row,
        publications,
        ...Object.fromEntries(columns),
      };
    });
    expect(rows).toEqual(
      expected.toSorted((a, b) => (String(a.sample_key) < String(b.sample_key) ? -1 : 1)),
    );
  });

  it('hold each value as it was recorded, with its method, laboratory, and paper', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await build(THREE);
    const { canvas_id, measurements_table } = canvasOf(data);
    const rows = await sql(
      canvas_id,
      `SELECT analysis_id, sample_key, variable, variable_group, value, unit, reported_value, reported_unit, method, laboratory, citation_number, publication, year, repeats_analysis FROM ${measurements_table}`,
    );
    // Straight from the recording: these are in wt% and ppm there too, so nothing is converted.
    const expected = THIRTEEN.flatMap((record) =>
      (record.variables as RawRecord[])
        .filter(({ variable }) => THREE.variables.includes(String(variable)))
        .map((value) => ({
          analysis_id: record.batchId,
          sample_key: `petdb:${record.sampleId}`,
          variable: value.variable,
          variable_group: value.variableGroup,
          value: Number(value.value),
          unit: value.unit,
          reported_value: value.value,
          reported_unit: value.unit,
          method: value.methodCode,
          laboratory: value.laboratory === 'UNKNOWN' ? null : value.laboratory,
          citation_number: record.citationNum,
          publication: record.citationCode,
          year: record.citationPublicationYear,
          repeats_analysis: null,
        })),
    );
    expect(expected).toHaveLength(18);
    const order = (list: readonly Readonly<Record<string, unknown>>[]) =>
      list.toSorted((a, b) =>
        `${a.analysis_id}${a.variable}` < `${b.analysis_id}${b.variable}` ? -1 : 1,
      );
    expect(order(rows)).toEqual(order(expected));
  });

  it('mark the values of reprints, so that SQL gives the numbers of the rows', async () => {
    useDatabase({ analyses: APOLLO });
    const { data } = await build({ ...APOLLO_INPUT, variables: ['MgO', 'Ga'], per: 'analysis' });
    const { canvas_id, measurements_table, rows_table } = canvasOf(data);
    await expect(
      sql(
        canvas_id,
        `SELECT analysis_id, variable, value, repeats_analysis FROM ${measurements_table} WHERE repeats_analysis IS NOT NULL ORDER BY analysis_id`,
      ),
    ).resolves.toEqual([
      // The gallium of 52931-1546-R-10 isn't here, because its original has none.
      {
        analysis_id: '52931-1546-R-10',
        variable: 'MgO',
        value: 11.2,
        repeats_analysis: '52931-226-R-8',
      },
      {
        analysis_id: '52931-463-R-3',
        variable: 'MgO',
        value: 12.22,
        repeats_analysis: '52931-1924-R-1',
      },
      {
        analysis_id: '52931-875-R-9',
        variable: 'MgO',
        value: 10.96,
        repeats_analysis: '52931-11228-R-1',
      },
    ]);
    await expect(
      sql(
        canvas_id,
        `SELECT variable, median(value) AS median, count(*)::INTEGER AS n FROM ${measurements_table} WHERE value IS NOT NULL AND repeats_analysis IS NULL GROUP BY variable ORDER BY variable DESC`,
      ),
    ).resolves.toEqual([
      { variable: 'MgO', median: 11.3, n: 23 },
      { variable: 'Ga', median: 3.09, n: 3 },
    ]);
    await expect(
      sql(
        canvas_id,
        `SELECT count(*)::INTEGER AS n, median(MgO) AS median, max(Ga) AS ga FROM ${rows_table}`,
      ),
    ).resolves.toEqual([{ n: 23, median: 11.3, ga: 4.6 }]);
  });

  it('keep converted values beside the reported ones, and those no one can read', async () => {
    useDatabase({ analyses: entriesOf('astromat-search-rock-ci') });
    const { data, notices } = await build({
      database: 'astromat',
      sample_types: ['CI chondrite'],
      material: 'whole_rock',
      variables: ['La', 'Ni'],
    });
    const { canvas_id, measurements_table } = canvasOf(data);
    await expect(
      sql(
        canvas_id,
        `SELECT publication, value, unit, reported_value, reported_unit FROM ${measurements_table} WHERE variable = 'Ni' OR publication LIKE 'FRIED%' ORDER BY value, publication`,
      ),
    ).resolves.toEqual(
      [
        ['FRIEDRICH,2002', 0.236, 'ppm', '236', 'ppb'],
        ['PALME,2021', 3, 'ppm', '3', 'ppm'],
        ['LAURETTA,2024', 10_525, 'ppm', '10,525', 'ppm'],
        ['ANDERS,1989', 11_000, 'ppm', '11.0', 'mg/g'],
        ['KALLEMEYN,2021', 11_200, 'ppm', '11.2', 'mg/g'],
        ['ZHU 朱,2025', 11_857, 'ppm', '11,857', 'ppm'],
        ['PHELAN,2022', 12_300, 'ppm', '1.23', 'wt%'],
      ].map(([publication, value, unit, reported_value, reported_unit]) => ({
        publication,
        value,
        unit,
        reported_value,
        reported_unit,
      })),
    );
    expect(notices.join(' ')).not.toContain('could not be read');

    useDatabase({ analyses: entriesOf('astromat-search-comma-in-number') });
    const comma = await build({
      database: 'astromat',
      sample_types: ['KREEP basalt'],
      material: 'mineral',
      variables: ['MgO', 'SiO2'],
    });
    const on = canvasOf(comma.data);
    await expect(
      sql(
        on.canvas_id,
        `SELECT variable, value, unit, reported_value, reported_unit FROM ${on.measurements_table} ORDER BY variable`,
      ),
    ).resolves.toEqual([
      { variable: 'MgO', value: 29.15, unit: 'wt%', reported_value: '29.15', reported_unit: 'wt%' },
      { variable: 'SiO2', value: null, unit: 'wt%', reported_value: '54,56', reported_unit: 'wt%' },
    ]);
    expect(comma.data.total_measurements).toBe(1);
    expect(comma.notices).toContain('1 value could not be read as a number and is left out.');
  });

  /** Made up: one trace element in ppm. */
  const trace = (variable: string, value: number) => ({
    ...rawValue(variable, value, 'TE'),
    unit: 'ppm',
    displayUnit: 'ppm',
  });

  it('have a column for each variable that SQL takes without quotes, one without values too', async () => {
    // Made up: indium, whose symbol is a word of SQL, and an isotope ratio.
    const ratio = {
      ...rawValue('Sr87_Sr86', 0.7025, 'IR'),
      unit: 'Not Applicable',
      displayUnit: 'Not Applicable',
    };
    useDatabase({ analyses: rawRecords(1, () => ({ variables: [trace('In', 0.07), ratio] })) });
    const { data } = await build({ ...THREE, variables: ['In', '87Sr/86Sr', 'La'] });
    const { canvas_id, rows_table } = canvasOf(data);
    await expect(
      sql(canvas_id, `SELECT In__TE, In__TE_n, Sr87_Sr86, La, La_n FROM ${rows_table}`),
    ).resolves.toEqual([{ In__TE: 0.07, In__TE_n: 1, Sr87_Sr86: 0.7025, La: null, La_n: null }]);
    expect(data.samples_per_variable).toEqual([
      { variable: 'In', unit: 'ppm', samples: 1 },
      { variable: 'Sr87_Sr86', unit: 'unitless', samples: 1 },
    ]);
  });

  it('call arsenic As__TE, as the guide in skills/ tells people to write it', async () => {
    // Like cobalt, which the design writes Co__TE, both databases have it under MAJ and TE.
    useDatabase({ analyses: rawRecords(1, () => ({ variables: [trace('As', 0.2)] })) });
    const { data } = await build({ ...THREE, variables: ['As'] });
    const { canvas_id, rows_table } = canvasOf(data);
    const [row = {}] = await sql(canvas_id, `SELECT * FROM ${rows_table}`);
    expect(Object.keys(row).filter((name) => name.startsWith('As'))).toEqual([
      'As__TE',
      'As__TE_n',
      'As__TE_min',
      'As__TE_max',
    ]);
  });

  it('hold no more than the rows do after require_all', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await build({ ...THREE, require_all: true });
    const { canvas_id, measurements_table, rows_table } = canvasOf(data);
    await expect(sql(canvas_id, `SELECT sample_key FROM ${rows_table}`)).resolves.toEqual([
      { sample_key: AII },
    ]);
    await expect(
      sql(
        canvas_id,
        `SELECT DISTINCT sample_key, count(*) OVER ()::INTEGER AS n FROM ${measurements_table}`,
      ),
    ).resolves.toEqual([{ sample_key: AII, n: 3 }]);
  });

  it('stand beside those of an earlier call, each with its own filters', async () => {
    // One state for all calls, as one server has it. The description of a table is kept there.
    const { state } = createMockContext();
    const table = sharingState(buildSampleTable, state);
    useDatabase({ analyses: THIRTEEN });
    const first = await succeed<Table>(table, THREE);
    const canvas = canvasOf(first.data);
    useDatabase({ analyses: APOLLO });
    vi.setSystemTime(STARTED_AT + 3_600_000);
    const second = await succeed<Table>(table, {
      ...APOLLO_INPUT,
      variables: ['MgO'],
      canvas_id: ` ${canvas.canvas_id} `,
    });
    const beside = canvasOf(second.data);
    expect(beside.canvas_id).toBe(canvas.canvas_id);
    expect(beside.rows_table).not.toBe(canvas.rows_table);
    // Using the canvas extends it.
    expect(Date.parse(beside.expires_at)).toBeGreaterThanOrEqual(STARTED_AT + 3_600_000 + TTL_MS);
    await expect(
      sql(
        canvas.canvas_id,
        `SELECT database, count(*)::INTEGER AS n FROM (SELECT database, MgO FROM ${canvas.rows_table} UNION ALL SELECT database, MgO FROM ${beside.rows_table}) WHERE MgO IS NOT NULL GROUP BY database ORDER BY database`,
      ),
    ).resolves.toEqual([
      { database: 'astromat', n: 1 },
      { database: 'petdb', n: 6 },
    ]);
    const described = await succeed<z.output<typeof dataframeDescribe.output>>(
      sharingState(dataframeDescribe, state),
      { canvas_id: canvas.canvas_id },
    );
    expect(
      described.data.tables.map(({ citation, filters, name, row_count }) => [
        name,
        row_count,
        filters,
        citation,
      ]),
    ).toEqual([
      [canvas.rows_table, 7, first.data.resolved, first.data.citation],
      [canvas.measurements_table, 18, first.data.resolved, first.data.citation],
      [beside.rows_table, 1, second.data.resolved, second.data.citation],
      [beside.measurements_table, 26, second.data.resolved, second.data.citation],
    ]);
  });

  it('are not made for a later page, whatever canvas is named', async () => {
    useDatabase({ analyses: THIRTEEN, other: noScopedVariables });
    const { data, notices } = await build({ ...THREE, offset: 5, canvas_id: 'AbCdEf1234' });
    expect(data.rows).toHaveLength(2);
    expect(data).not.toHaveProperty('canvas');
    expect(notices).toEqual([]);
  });

  it('are not made for an empty table', async () => {
    const { data, notices } = await build(THREE);
    expect(data).toMatchObject({ rows: [], total_rows: 0 });
    expect(data).not.toHaveProperty('canvas');
    expect(notices.join(' ')).not.toMatch(/canvas|dataframe|workspace/);
  });

  it('stage spot, heated, temperature, grain, rim_core, inclusion_size, and mineral_size on analyses and measurements tables only', async () => {
    const { state } = createMockContext();
    const buildShared = sharingState(buildSampleTable, state);
    const describeShared = sharingState(dataframeDescribe, state);
    const baseInclusion = recordedEntry('petdb-search-inclusion', 3);
    const records: RawRecord[] = [
      {
        ...baseInclusion,
        batchId: 'inc-heated-yes',
        sampleId: hexId(11),
        spotId: 'XL 16 MI 1',
        heated: 'YES',
        temperature: '35 DEGREES CELSIUS',
        inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
        variables: [rawValue('MgO', 9.69)],
      },
      {
        ...baseInclusion,
        batchId: 'inc-heated-no',
        sampleId: hexId(12),
        spotId: 'NMI1a',
        heated: 'No',
        rimCore: 'Rim',
        inclusionSize: '21 diameter(µm)',
        variables: [rawValue('MgO', 8.42)],
      },
      {
        ...recordedEntry('petdb-search-mineral-olivine', 2),
        batchId: 'min-pc-null',
        sampleId: hexId(13),
        spotId: 'not given',
        grain: 'PC',
        rimCore: 'Core',
        mineralSize: '0.4-2.0 mm',
        heated: 'UNHEATED',
        variables: [rawValue('MgO', 48.1)],
      },
    ];
    useDatabase({ analyses: records });

    const perAnalysis = await succeed<Table>(buildShared, {
      features: ['Iceland'],
      material: 'any',
      variables: ['MgO'],
      per: 'analysis',
    });
    const analysisCanvas = canvasOf(perAnalysis.data);
    const expected = [
      {
        analysis_id: 'inc-heated-no',
        spot: 'NMI1a',
        heated: false,
        temperature: null,
        grain: null,
        rim_core: 'Rim',
        inclusion_size: '21 diameter(µm)',
        mineral_size: null,
      },
      {
        analysis_id: 'inc-heated-yes',
        spot: 'XL 16 MI 1',
        heated: true,
        temperature: '35 DEGREES CELSIUS',
        grain: null,
        rim_core: null,
        inclusion_size: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
        mineral_size: null,
      },
      {
        analysis_id: 'min-pc-null',
        spot: null,
        heated: null,
        temperature: null,
        grain: 'PC',
        rim_core: 'Core',
        inclusion_size: null,
        mineral_size: '0.4-2.0 mm',
      },
    ];

    for (const table of [analysisCanvas.rows_table, analysisCanvas.measurements_table]) {
      await expect(
        sql(
          analysisCanvas.canvas_id,
          `SELECT analysis_id, spot, heated, temperature, grain, rim_core, inclusion_size, mineral_size FROM ${table} ORDER BY analysis_id`,
        ),
      ).resolves.toEqual(expected);
      await expect(
        sql(analysisCanvas.canvas_id, `SELECT analysis_id FROM ${table} WHERE heated = true`),
      ).resolves.toEqual([{ analysis_id: 'inc-heated-yes' }]);
      await expect(
        sql(analysisCanvas.canvas_id, `SELECT analysis_id FROM ${table} WHERE heated = false`),
      ).resolves.toEqual([{ analysis_id: 'inc-heated-no' }]);
      await expect(
        sql(analysisCanvas.canvas_id, `SELECT analysis_id FROM ${table} WHERE heated IS NULL`),
      ).resolves.toEqual([{ analysis_id: 'min-pc-null' }]);
    }

    const described = await succeed<z.output<typeof dataframeDescribe.output>>(describeShared, {
      canvas_id: analysisCanvas.canvas_id,
    });
    for (const table of described.data.tables) {
      const byName = new Map(table.columns.map((col) => [col.name, col]));
      expect(byName.get('heated')).toMatchObject({ type: 'BOOLEAN', missing: 1 });
      expect(byName.get('spot')).toMatchObject({ type: 'VARCHAR', missing: 1 });
      expect(byName.get('temperature')).toMatchObject({ type: 'VARCHAR', missing: 2 });
      expect(byName.get('grain')).toMatchObject({ type: 'VARCHAR', missing: 2 });
      expect(byName.get('rim_core')).toMatchObject({ type: 'VARCHAR', missing: 1 });
      expect(byName.get('inclusion_size')).toMatchObject({ type: 'VARCHAR', missing: 1 });
      expect(byName.get('mineral_size')).toMatchObject({ type: 'VARCHAR', missing: 2 });
    }

    // per: 'sample' keeps samples_<id> unchanged while measurements_<id> still carries the 7 columns.
    const perSample = await succeed<Table>(buildShared, {
      features: ['Iceland'],
      material: 'any',
      variables: ['MgO'],
      per: 'sample',
    });
    const sampleCanvas = canvasOf(perSample.data);
    const sampleDesc = await succeed<z.output<typeof dataframeDescribe.output>>(describeShared, {
      canvas_id: sampleCanvas.canvas_id,
    });
    const sampleCols = new Set(
      sampleDesc.data.tables
        .find((table) => table.name === sampleCanvas.rows_table)
        ?.columns.map(({ name }) => name),
    );
    for (const absent of [
      'spot',
      'heated',
      'temperature',
      'grain',
      'rim_core',
      'inclusion_size',
      'mineral_size',
    ]) {
      expect(sampleCols.has(absent)).toBe(false);
    }
    await expect(
      sql(
        sampleCanvas.canvas_id,
        `SELECT analysis_id, spot, heated, temperature, grain, rim_core, inclusion_size, mineral_size FROM ${sampleCanvas.measurements_table} ORDER BY analysis_id`,
      ),
    ).resolves.toEqual(expected);
  });
});

describe('a canvas', () => {
  const INPUT = { features: ['East Pacific Rise'], material: 'any', variables: ['MgO'] };
  const NO_WORKSPACE = 'This deployment has no SQL workspace. Page the rows with offset.';
  const NOT_FOUND = {
    code: NotFound,
    reason: 'canvas_not_found',
    hint: 'Omit canvas_id to start a new canvas, or pass one an earlier rockchem_build_sample_table call returned.',
  };

  it('that no call returned is not found', async () => {
    useDatabase({ analyses: THIRTEEN });
    expectFailure(await fail({ ...INPUT, canvas_id: 'AbCdEf1234' }), NOT_FOUND);
  });

  it('is gone a day after its last use', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await build(INPUT);
    const { canvas_id } = canvasOf(data);
    vi.setSystemTime(Date.now() + TTL_MS - 60_000);
    await build({ ...INPUT, canvas_id });
    vi.setSystemTime(Date.now() + TTL_MS + 1);
    expectFailure(await fail({ ...INPUT, canvas_id }), NOT_FOUND);
  });

  it('is refused where the server holds as many as it can, and an earlier one still takes a table', async () => {
    const small = openCanvas(1);
    try {
      initCanvasBridge(small.canvas, ABSOLUTE_CAP_MS);
      useDatabase({ analyses: THIRTEEN });
      const { canvas_id } = canvasOf((await build(INPUT)).data);
      const failure = await fail(INPUT);
      expectFailure(failure, {
        code: RateLimited,
        reason: 'canvas_capacity_exhausted',
        hint: 'Try again in a few minutes, when canvases that are no longer used make room, or pass the canvas_id of an earlier rockchem_build_sample_table call.',
      });
      expect(failure.data.retryable).toBe(true);
      const { data } = await build({ ...INPUT, canvas_id });
      expect(canvasOf(data).canvas_id).toBe(canvas_id);
    } finally {
      await small.close();
    }
  });

  it.each([
    ['whose native part cannot load', brokenCanvas],
    ['that the server was started without', () => undefined],
  ])('%s leaves the rows alone, and a notice says to page them', async (_which, make) => {
    initCanvasBridge(make(), ABSOLUTE_CAP_MS);
    useDatabase({ analyses: THIRTEEN, other: noScopedVariables });
    for (const more of [{}, { canvas_id: 'AbCdEf1234' }]) {
      const { data, notices, text } = await build({ ...INPUT, ...more, limit: 4 });
      expect(data).toMatchObject({ total_rows: 6, next_offset: 4 });
      expect(data).not.toHaveProperty('canvas');
      expect(notices).toEqual([NO_WORKSPACE]);
      expect(text).not.toMatch(/dataframe/i);
    }
    const next = await build({ ...INPUT, limit: 4, offset: 4 });
    expect(next.data.rows).toHaveLength(2);
  });

  describe('turned off with CANVAS_PROVIDER_TYPE=none', () => {
    beforeEach(() => {
      vi.resetModules();
      vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it('is named nowhere, and neither is a dataframe tool', async () => {
      const { buildSampleTable: tool } = await import(
        '@/mcp-server/tools/definitions/build-sample-table.tool.js'
      );
      const sources = await import('@/services/database-sources.js');
      const bridge = await import('@/services/canvas/canvas-bridge.js');
      sources.initDatabaseSources();
      bridge.initCanvasBridge(undefined, ABSOLUTE_CAP_MS);
      try {
        expect(tool.description).toMatch(/Page through the rows with offset\.$/);
        const contract = JSON.stringify([
          tool.description,
          z.toJSONSchema(tool.input, { io: 'input' }),
          z.toJSONSchema(tool.output),
          tool.errors,
        ]);
        expect(contract).not.toMatch(/dataframe/i);
        useDatabase({ analyses: THIRTEEN, other: noScopedVariables });
        const { data, notices, text } = await succeed<Table>(tool, { ...INPUT, limit: 4 });
        expect(data).toMatchObject({ total_rows: 6, next_offset: 4 });
        expect(data).not.toHaveProperty('canvas');
        expect(notices).toEqual([NO_WORKSPACE]);
        expect(text).not.toMatch(/dataframe/i);
      } finally {
        sources.disposeDatabaseSources();
      }
    });
  });
});

describe('pages', () => {
  /** Made up: 205 samples of one analysis each, whose IDs go up with their MgO. */
  const MANY = rawRecords(205, (index) => ({ variables: [rawValue('MgO', (index + 1) / 10)] }));
  const INPUT = { features: ['East Pacific Rise'], material: 'rock', variables: ['MgO'] };
  const mgoOf = ({ rows }: Table) => rows.map((row) => valuesOf(row).MgO);
  /** MgO of these samples, counted from 1. */
  const upTo = (first: number, last: number) =>
    Array.from({ length: last - first + 1 }, (_, index) => (first + index) / 10);

  beforeEach(() => useDatabase({ analyses: MANY, other: noScopedVariables }));

  it.each([
    ['10 rows by default', {}, 10],
    ['as many as asked for', { limit: 3 }, 3],
    ['200 at the cap', { limit: 200 }, 200],
  ])('hold %s, and say where the next one starts', async (_which, more, rows) => {
    const { data, notices } = await build({ ...INPUT, ...more });
    expect(mgoOf(data)).toEqual(upTo(1, rows));
    expect(data).toMatchObject({ total_rows: 205, next_offset: rows });
    expect(notices).toEqual([staged(canvasOf(data))]);
  });

  it('hold 200 rows when more are asked for, and a notice says so', async () => {
    const { data, notices } = await build({ ...INPUT, limit: 1_000 });
    expect(data.rows).toHaveLength(200);
    expect(data.next_offset).toBe(200);
    expect(notices).toContain('limit was 1000, above the maximum, so 200 was used.');
  });

  it('hold every row once from the first to the last, all from one search', async () => {
    const seen: (number | undefined)[] = [];
    let offset: number | undefined = 0;
    for (let page = 0; offset !== undefined && page < 9; page += 1) {
      const { data }: { data: Table } = await build({ ...INPUT, limit: 60, offset });
      seen.push(...mgoOf(data));
      offset = data.next_offset;
    }
    expect(offset).toBeUndefined();
    expect(seen).toEqual(upTo(1, 205));
    expect(database.searches()).toHaveLength(1);
  });

  it('end without a next one, also when the last is full', async () => {
    for (const input of [
      { limit: 5, offset: 200 },
      { limit: 60, offset: 200 },
    ]) {
      const { data } = await build({ ...INPUT, ...input });
      expect(mgoOf(data)).toEqual(upTo(201, 205));
      expect(data).not.toHaveProperty('next_offset');
    }
  });

  it.each([205, 9_000])('are empty from offset %i of 205, and say so', async (offset) => {
    const { data, notices } = await build({ ...INPUT, offset });
    expect(data).toMatchObject({ rows: [], total_rows: 205, total_measurements: 205 });
    expect(data).not.toHaveProperty('next_offset');
    expect(notices).toEqual([
      `offset ${offset} is past the last of 205 rows. Use a smaller offset.`,
    ]);
  });

  it.each([
    ['limit', 0],
    ['limit', -5],
    ['limit', 2.5],
    ['offset', -1],
    ['max_analyses', 0],
  ])('refuse the %s %d', async (name, value) => {
    const failure = await fail({ ...INPUT, [name]: value });
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain(name);
    expect(database.network.requests).toEqual([]);
  });
});

describe('what is sent', () => {
  const INPUT = { features: ['East Pacific Rise'], variables: ['MgO'] };

  it('is one search with the filters given, after the names are looked up', async () => {
    useDatabase({ analyses: THIRTEEN });
    await build(INPUT);
    expect(sentTo(database.network).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
      [
        '/search/results',
        {
          analysisTypes: 'rock',
          geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]',
          variables: 'MAJ::[MgO]',
        },
      ],
      ['/vocabularies/analysisTypes', {}],
      ['/vocabularies/geoFeatures', {}],
      ['/vocabularies/variables', {}],
      [
        '/vocabularies/variables',
        {
          analysisTypes: 'rock',
          geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]',
        },
      ],
    ]);
  });

  it('is nothing more for another unit of rows, for whole rows only, or for the statistics', async () => {
    useDatabase({ analyses: THIRTEEN });
    await build(INPUT);
    const { length } = database.network.requests;
    await build({ ...INPUT, per: 'analysis' });
    await build({ ...INPUT, require_all: true, limit: 1 });
    await succeed(summarizeValues, INPUT);
    expect(database.network.requests).toHaveLength(length);
  });

  it('is the range of years, open or closed', async () => {
    useDatabase({ analyses: THIRTEEN });
    await build({ ...INPUT, year_from: 2_008, year_to: 2_008 });
    const { data } = await build({ ...INPUT, year_from: 2_008 });
    expect(database.searches().map(({ publicationYears }) => publicationYears)).toEqual([
      '2008||2008',
      '2008||2100',
    ]);
    // Tian and Wittig are from 2008. Hulett and Deino are later, and have no MgO.
    expect(data.rows.map((row) => row.sample_key)).toEqual([WAS, KOP]);
    expect(data.scan).toEqual([
      {
        database: 'petdb',
        status: 'complete',
        analyses_read: 11,
        analyses_used: 11,
        matching_approx: 11,
        filtered_here: [],
        set_aside: [],
      },
    ]);
  });
});

describe('notices', () => {
  const PLACE = { features: ['East Pacific Rise'] };
  const MGO = { ...PLACE, material: 'rock', variables: ['MgO'] };

  /** The notices of a call, without the one about the staged table or unrelated scoped forms. */
  async function said(input: Arguments, analyses: readonly unknown[]) {
    useDatabase({ analyses, other: noScopedVariables });
    const { data, notices } = await build(input);
    const [first, ...others] = notices;
    expect(first).toBe(staged(canvasOf(data)));
    return others;
  }

  /** Made up: whole-rock analyses of one sample each, with these values of MgO in wt%. */
  const withMgO = (...lists: readonly (readonly number[])[]) =>
    rawRecords(lists.length, (index) => ({
      variables: lists[index]?.map((value) => rawValue('MgO', value)),
    }));

  it('none but where the table is, when nothing calls for one', async () => {
    await expect(said(MGO, withMgO([7], [8], [0.05]))).resolves.toEqual([]);
  });

  it('the material was filled in', async () => {
    const DEFAULTED =
      'Covers rock analyses only (whole rock and glass; on Astromat also soil). Set material to mineral, inclusion, or another value for the rest.';
    const { material: _material, ...input } = MGO;
    await expect(said(input, withMgO([7]))).resolves.toEqual([DEFAULTED]);
    await expect(said({ ...input, material: ' ' }, withMgO([7]))).resolves.toEqual([DEFAULTED]);
    await expect(
      said({ ...input, minerals: ['olivine'], per: 'analysis' }, withMgO([7])),
    ).resolves.toEqual([]);
  });

  it('a name on record says more than the one given', async () => {
    await expect(said({ ...MGO, features: ['mid-ocean ridge'] }, withMgO([7]))).resolves.toEqual([
      'features "mid-ocean ridge" was read as SPREADING_CENTER > ARCTIC MID-OCEAN RIDGES, the only name on record that fits. The result covers that name alone.',
    ]);
  });

  it('parts of a meteorite are left out of its rock', async () => {
    const input = { database: 'astromat', sample_types: ['CI chondrite'], variables: ['La'] };
    const CI = entriesOf('astromat-search-rock-ci');
    const LEFT_OUT =
      'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.';
    // Anders, 1989: "literature mean values".
    const AVERAGE = expect.stringMatching(/^1 of the analyses is recorded as an average/);
    await expect(said({ ...input, material: 'rock' }, CI)).resolves.toEqual([LEFT_OUT, AVERAGE]);
    await expect(said(input, CI)).resolves.toEqual([
      expect.stringMatching(/^Covers rock analyses only/),
      LEFT_OUT,
      AVERAGE,
    ]);
    await expect(said({ ...input, material: 'whole_rock' }, CI)).resolves.toEqual([AVERAGE]);
  });

  it('whole rock and glass are in one row', async () => {
    const MERGED =
      'Whole-rock and glass analyses of one sample are combined in its row. Set material to whole_rock or glass, or per to analysis, to keep them apart.';
    const pair = (sampleIds: readonly string[]) =>
      rawRecords(2, (index) => ({
        analyzedMaterialName: index === 0 ? 'WHOLE ROCK' : 'GLASS',
        sampleId: sampleIds[index],
      }));
    const one = pair([hexId(7), hexId(7)]);
    await expect(said(MGO, one)).resolves.toEqual([MERGED]);
    await expect(said({ ...MGO, per: 'analysis' }, one)).resolves.toEqual([]);
    // Two samples, one of each: no row merges them.
    await expect(said(MGO, pair([hexId(7), hexId(8)]))).resolves.toEqual([]);
    // The glass has another variable, so nothing of it is in the row.
    const [rock, glass] = one;
    await expect(
      said(MGO, [rock, { ...glass, variables: [rawValue('SiO2', 50)] }]),
    ).resolves.toEqual([]);
  });

  it('a row can join different grains', async () => {
    const GRAINS =
      "Each value is a median over the sample's analyses, so one row can join different grains. Set per to analysis to keep values measured together.";
    const olivine = entriesOf('petdb-search-mineral-olivine');
    const input = { ...PLACE, minerals: ['olivine'], variables: ['MgO'] };
    await expect(said(input, olivine)).resolves.toEqual([GRAINS]);
    await expect(said({ ...input, per: 'analysis' }, olivine)).resolves.toEqual([]);
    await expect(
      said(
        { ...PLACE, material: 'inclusion', variables: ['MgO'] },
        entriesOf('petdb-search-inclusion'),
      ),
    ).resolves.toEqual([GRAINS]);
  });

  it('part of the matches was read, up to the maximum', async () => {
    const analyses = withMgO([7], [8], [9]);
    await expect(said({ ...MGO, max_analyses: 2 }, analyses)).resolves.toEqual([
      'Read 2 of about 3 matching analyses, so the table holds a sample of them.',
    ]);
    await expect(said({ ...MGO, max_analyses: 3 }, analyses)).resolves.toEqual([]);
  });

  it('reading stopped early enough to stage the table', async () => {
    // Each page takes 13 s. After two, a third would fit in the 50 s of a call, and leave too little.
    useDatabase({ analyses: rawRecords(6_001), search: (page) => answerAfter(13_000, page) });
    const { data } = await build(MGO);
    expect(data.scan).toMatchObject([{ analyses_read: 4_000, stopped_by: 'time' }]);
    expect(data.canvas).toBeDefined();
  });

  it('part of the matches was read before time ran out', async () => {
    useDatabase({
      analyses: rawRecords(2_001),
      // The first page takes 25 s, so there is no time left for one more.
      search: (page, index) => (index === 0 ? answerAfter(25_000, page) : page),
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures
          ? json({ status: 'success', data: [] })
          : undefined,
    });
    const { data, notices } = await build(MGO);
    expect(data.scan).toMatchObject([{ status: 'sampled', stopped_by: 'time' }]);
    expect(data.total_rows).toBe(2_000);
    expect(notices).toEqual([
      staged(canvasOf(data)),
      'Read 2000 of about 2001 matching analyses, so the table holds a sample of them.',
    ]);
  });

  it('max_analyses was above its cap', async () => {
    await expect(said({ ...MGO, max_analyses: 50_000 }, withMgO([7]))).resolves.toEqual([
      'max_analyses was 50000, above the maximum, so 20000 was used.',
    ]);
    await expect(said({ ...MGO, max_analyses: 20_000 }, withMgO([7]))).resolves.toEqual([]);
  });

  it('reprints, averages, and a calculated value, as recorded for Apollo 15555', async () => {
    await expect(said({ ...APOLLO_INPUT, variables: ['MgO'] }, APOLLO)).resolves.toEqual([
      "3 analyses repeat an earlier paper's analysis of the same sample and were counted once. rockchem_search_analyses still lists them.",
      '2 of the analyses are recorded as averages, which may summarize others counted here.',
      // Klaver, 2021: a composition corrected for lost olivine.
      'Some values are calculated, not measured (method CALC): 1 of MgO.',
    ]);
  });

  it('a variable has no values', async () => {
    await expect(said({ ...MGO, variables: ['MgO', 'La', 'Ni'] }, withMgO([7]))).resolves.toEqual([
      'No values for La, Ni.',
    ]);
  });

  it('analyses have no sample ID', async () => {
    const analyses = entriesOf('petdb-search-no-sample-id');
    await expect(said({ ...MGO, material: 'glass' }, analyses)).resolves.toEqual([
      '5 analyses have no sample ID and were each treated by paper and sample name.',
    ]);
  });

  it('values are zero, above 100 wt%, or several in one analysis', async () => {
    const analyses = withMgO([0], [0], [101], [250], [7, 8], [6, 9], [5, 5]);
    await expect(said(MGO, analyses)).resolves.toEqual([
      'Some values are zero, which may mean "not detected": 2 of MgO.',
      'Some values exceed 100 wt%, which no composition can. They are recorded that way and are included: 2 of MgO.',
      'Some analyses record more than one value of a variable without saying how they differ: 2 for MgO.',
    ]);
  });

  it('values stand in units that nothing converts, each in a column of its own', async () => {
    // Made up: 5 ppm of lanthanum in two samples, and an absolute mass in one of them.
    const mass = { ...rawValue('La', 3, 'REE'), unit: 'ng', displayUnit: 'ng' };
    const share = { ...rawValue('La', 5, 'REE'), unit: 'ppm', displayUnit: 'ppm' };
    useDatabase({
      analyses: rawRecords(2, (index) => ({ variables: index === 0 ? [share, mass] : [share] })),
    });
    const { data, notices, text } = await build({ ...MGO, variables: ['La'] });
    expect(notices).toContain(
      'These have values in units that cannot be converted to each other, each kept as its own value: La.',
    );
    expect(data.samples_per_variable).toEqual([
      { variable: 'La', unit: 'ppm', samples: 2 },
      { variable: 'La', unit: 'ng', samples: 1 },
    ]);
    expect(tablesOf(text)[1]?.map((row) => [row['La (ppm)'], row['La (ng)']])).toEqual([
      ['5 (n 1)', '3 (n 1)'],
      ['5 (n 1)', ''],
    ]);
    const { canvas_id, rows_table } = canvasOf(data);
    await expect(
      sql(canvas_id, `SELECT La, La__ng FROM ${rows_table} ORDER BY sample_key`),
    ).resolves.toEqual([
      { La: 5, La__ng: 3 },
      { La: 5, La__ng: null },
    ]);
  });

  it('a recorded unit is probably wrong', async () => {
    // Made up after the K2O of Lōʻihi, which one paper has as 0.57 ppm and others as wt%.
    const inPpm = { ...rawValue('K2O', 0.57), unit: 'ppm', displayUnit: 'ppm' };
    const analyses = (wrong: number) =>
      rawRecords(5, (index) => ({ variables: [index < wrong ? inPpm : rawValue('K2O', 0.49)] }));
    const input = { ...MGO, variables: ['K2O'] };
    await expect(said(input, analyses(2))).resolves.toEqual([
      'K2O in rock: 2 values recorded in ppm come out over 1,000 times smaller than the 3 recorded in wt%, so a recorded unit may be wrong. All are used as recorded. rockchem_search_analyses shows each reported_unit.',
    ]);
    await expect(said(input, analyses(0))).resolves.toEqual([]);
  });

  it('values and records could not be read', async () => {
    const comma = { ...rawValue('MgO', 5_456), value: '54,56' };
    // Two of 30 are few enough to be odd records, and no sign that the API has changed.
    const analyses = rawRecords(30, (index) => {
      if (index < 2) return { variables: [comma] };
      if (index === 2) return { variables: 'none' };
      return index === 3 ? { batchId: null } : {};
    });
    await expect(said(MGO, analyses)).resolves.toEqual([
      '2 values could not be read as numbers and are left out.',
      '2 records from the database could not be read and are left out.',
    ]);
  });

  it('no value could be read at all', async () => {
    const comma = { ...rawValue('MgO', 5_456), value: '54,56' };
    useDatabase({
      analyses: rawRecords(2, () => ({ variables: [comma] })),
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures
          ? json({ status: 'success', data: [] })
          : undefined,
    });
    const { data, notices } = await build(MGO);
    expect(data).toMatchObject({ rows: [], total_rows: 0, total_samples: 0 });
    expect(data).not.toHaveProperty('canvas');
    expect(notices).toEqual([
      'No values for MgO.',
      '2 values could not be read as numbers and are left out.',
    ]);
  });

  it('nothing about one sample or a far maximum, which concern statistics', async () => {
    await expect(said({ ...APOLLO_INPUT, variables: ['La'] }, APOLLO)).resolves.toEqual([]);
    // The largest is over 100 times the median.
    await expect(said(MGO, withMgO([0.05], [0.05], [20]))).resolves.toEqual([]);
  });

  it('lists unrequested iron forms without changing the selected columns', async () => {
    useDatabase({ analyses: THIRTEEN, other: ironVocabulary });
    const { data, text } = await build({ ...MGO, variables: ['FeO', 'FeOT'] });
    expect(data.samples_per_variable.map(({ variable }) => variable)).toEqual(['FeO', 'FeOT']);
    expect(data.iron_forms).toEqual([{ variable: 'Fe2O3', approx_values: 20 }]);
    expect(text).toContain('Fe2O3 (about 20 values)');
    expect(text).toContain('iron_forms lists the others');
  });

  it('keeps iron counts on an exhausted page and omits them for other elements', async () => {
    useDatabase({ analyses: THIRTEEN, other: ironVocabulary });
    const past = await build({ ...MGO, variables: ['FeO'], offset: 99 });
    expect(past.data.rows).toEqual([]);
    expect(past.data.iron_forms).toEqual([{ variable: 'Fe2O3', approx_values: 20 }]);
    expect(past.text).toContain('Other forms of iron');
    expect((await build(MGO)).data).not.toHaveProperty('iron_forms');
  });

  it('distinguishes no other iron forms from unavailable counts', async () => {
    const input = { ...MGO, variables: ['FeO', 'Fe2O3'] };
    useDatabase({ analyses: THIRTEEN, other: ironVocabulary });
    const none = await build(input);
    expect(none.data.iron_forms).toEqual([]);
    expect(none.text).toContain('**Other forms of iron:**\nnone');
    useDatabase({
      analyses: THIRTEEN,
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? status(503) : undefined,
    });
    const unavailable = await build(input);
    expect(unavailable.data).not.toHaveProperty('iron_forms');
    expect(unavailable.text).toContain('The others were not counted here.');
    expect(unavailable.data.rows).toEqual(none.data.rows);
  });

  it.each([403, 404, 422, 429, 500, 501, 502, 504, 'partial', 'html', 'hang', 'stall'] as const)(
    'keeps the table when the additional iron lookup returns %s',
    async (failure) => {
      useDatabase({
        analyses: THIRTEEN,
        other: ({ parameters, url }) => {
          if (!url.pathname.endsWith('/variables') || !parameters.geoFeatures) return;
          if (failure === 'html') return new Response('<html>Unavailable</html>');
          if (failure === 'hang') return hangs;
          if (failure === 'stall') return stalls;
          if (failure !== 'partial') return status(failure);
          return json({
            status: 'success',
            data: [{ name: 'MAJ', docCount: 12, subValues: [{ name: 'FeOT', docCount: 'bad' }] }],
          });
        },
      });
      const { data, text, notices } = await build({ ...MGO, variables: ['FeO'] });
      expect(data.total_rows).toBe(2);
      expect(data.canvas).toBeDefined();
      expect(data).not.toHaveProperty('iron_forms');
      expect(text).toContain('The others were not counted here.');
      expect(notices).toContainEqual(expect.stringContaining('The others were not counted here.'));
    },
  );

  it('keeps an empty table when the optional iron count and explanation both get a 404', async () => {
    useDatabase({
      analyses: [],
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? status(404) : undefined,
    });
    const { data, text } = await build({ ...MGO, variables: ['FeO'] });
    expect(data.rows).toEqual([]);
    expect(data).not.toHaveProperty('iron_forms');
    expect(text).toContain('The others were not counted here.');
    expect(text).toContain('No analyses match all filters together.');
  });

  it('propagates cancellation during the optional iron count', async () => {
    const caller = new AbortController();
    const signals: AbortSignal[] = [];
    useDatabase({
      analyses: THIRTEEN,
      other: ({ parameters, url }) => {
        if (!url.pathname.endsWith('/variables') || !parameters.geoFeatures) return;
        queueMicrotask(() => caller.abort());
        return holds(signals);
      },
    });
    const failure = await fail({ ...MGO, variables: ['FeO'] }, caller.signal);
    expect(failure.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });
});

describe('a latitude that no place has', () => {
  const swapped = (...latitudes: readonly number[]) =>
    rawRecords(latitudes.length, (index) => ({
      sampleGeometry: { coordinates: [84.9, latitudes[index]], type: 'point' },
    }));

  it('is counted over the whole table, also past the rows shown', async () => {
    useDatabase({ analyses: swapped(12, 99.85, -99.85) });
    for (const per of ['sample', 'analysis']) {
      const { data, notices } = await build({
        features: ['Iceland'],
        variables: ['MgO'],
        limit: 1,
        per,
      });
      expect(data.rows).toHaveLength(1);
      expect(notices).toContain(
        '2 samples have a latitude beyond 90 degrees, which no place has. Their latitudes and longitudes may be swapped on record.',
      );
    }
  });

  it('is shown as recorded', async () => {
    useDatabase({ analyses: swapped(99.85) });
    const { data } = await build({ features: ['Iceland'], variables: ['MgO'] });
    expect(data.rows[0]).toMatchObject({ latitude: 99.85, longitude: 84.9 });
  });
});

describe('an empty table', () => {
  const INPUT = {
    features: ['East Pacific Rise'],
    sample_types: ['harzburgite'],
    material: 'rock',
    variables: ['MgO'],
  };

  /** Answers a count of variables under filters with this many values. Lists without filters stay. */
  function countsOf(count: (parameters: Readonly<Record<string, string>>) => number) {
    return ({ parameters, url }: SentRequest): Response | undefined => {
      const { size: _size, ...filters } = parameters;
      if (!url.pathname.endsWith('/variables') || Object.keys(filters).length === 0) return;
      const values = count(filters);
      const subValues = [{ name: 'MgO', docCount: values }];
      return json({
        status: 'success',
        data: values > 0 ? [{ name: 'MAJ', docCount: values, subValues }] : [],
      });
    };
  }

  it('names the filter whose removal leaves most', async () => {
    useDatabase({
      other: countsOf(({ geoFeatures, taxons }) => {
        if (geoFeatures && taxons) return 0;
        return taxons ? 40 : 90_000;
      }),
    });
    const { data, notices, seen } = await build(INPUT);
    expect(data).toMatchObject({
      rows: [],
      total_rows: 0,
      total_samples: 0,
      total_measurements: 0,
      samples_with_all: 0,
      samples_per_variable: [],
      scan: [{ status: 'empty', analyses_read: 0, analyses_used: 0 }],
      citation: [{ publications: [], publication_count: 0 }],
    });
    expect(data).not.toHaveProperty('canvas');
    expect(notices).toEqual([
      'No analyses match all filters together. sample_types is the most restrictive; remove it, or call rockchem_list_terms with field variables, the other filters, and material rock to see what exists.',
    ]);
    expect(seen).toContain(notices[0]);
  });

  it('says when it is the variables that are missing', async () => {
    useDatabase({ other: countsOf(({ variables }) => (variables ? 0 : 500)) });
    const { notices } = await build({ ...INPUT, variables: ['MgO', 'La'] });
    expect(notices).toEqual([
      'These filters match data, but none for MgO, La. rockchem_list_terms with field variables, the same filters, and material rock lists what was measured.',
    ]);
  });

  it('says when it is the years that leave nothing', async () => {
    useDatabase({
      analyses: THIRTEEN,
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.publicationYears
          ? json({ status: 'success', data: [] })
          : undefined,
    });
    const { data, notices } = await build({ ...INPUT, year_from: 1_900, year_to: 1_950 });
    expect(data.scan).toMatchObject([{ status: 'empty', analyses_read: 0, analyses_used: 0 }]);
    expect(notices).toEqual([
      'No analyses match all filters together. The publication year is the most restrictive; remove it, or call rockchem_list_terms with field variables, the other filters, and material rock to see what exists.',
    ]);
  });

  it('says when only part was read, and none of that passed', async () => {
    useDatabase({ analyses: THIRTEEN, other: countsOf(() => 0) });
    const near = { latitude: -80, longitude: 0, radius_km: 1 };
    const { data, notices } = await build({ ...INPUT, max_analyses: 10, near });
    expect(data.scan).toMatchObject([{ status: 'sampled', analyses_used: 0 }]);
    expect(notices).toEqual([
      'Read 10 of about 30 analyses, and none passed near, which can only be checked after reading. Others may, so add a filter that narrows the search and call again.',
    ]);
  });
});

describe('inputs as clients send them', () => {
  const INPUT = { features: ['East Pacific Rise'], variables: ['MgO'] };

  /** Vocabulary paths behind each filter, and what the search was asked for. */
  async function understood(input: Arguments) {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await build(input);
    const [search = {}] = database.searches();
    return { data, filters: data.resolved.filters, search };
  }

  it('blanks are unset', async () => {
    const { data, filters, search } = await understood({
      ...INPUT,
      database: '',
      sample_types: [],
      features: ['', 'East Pacific Rise', '  '],
      tectonic_settings: '',
      material: '',
      minerals: [''],
      components: [],
      samples: [' '],
      bbox: '',
      near: '',
      polygon: [],
      expeditions: '',
      authors: [''],
      laboratories: ' ',
      publication: ' ',
      year_from: '',
      year_to: '',
      per: '',
      require_all: '',
      max_analyses: '',
      limit: '',
      offset: '',
      canvas_id: '',
    });
    expect(filters.map(({ filter }) => filter)).toEqual(['features']);
    expect(data.rows).toHaveLength(6);
    expect(data.canvas).toBeDefined();
    expect(search).toEqual({
      analysisTypes: 'rock',
      geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]',
      size: '2000',
      variables: 'MAJ::[MgO]',
    });
  });

  it('a value in another type has the one meaning it can have', async () => {
    const { data, search } = await understood({
      features: 'East Pacific Rise',
      variables: 'MgO, SiO2',
      require_all: 'true',
      limit: '2',
      offset: '1',
      max_analyses: '30',
    });
    expect(search.variables).toBe('MAJ::[MgO]||MAJ::[SiO2]');
    expect(data.total_rows).toBe(5);
    // The five samples with both, by their IDs.
    expect(data.rows.map(({ sample_key }) => sample_key)).toEqual([KOP, MOA]);
    expect(data.next_offset).toBe(3);
  });

  it.each([
    ['rock_types', 'harzburgite', 'sample_types'],
    ['taxons', 'harzburgite', 'sample_types'],
    ['places', 'Iceland', 'features'],
    ['locations', 'Iceland', 'features'],
    ['doi', '10.1029/JB086iB10p09469', 'publication'],
  ])('%s is the filter %s', async (alias, value, filter) => {
    const { filters } = await understood({ variables: ['MgO'], [alias]: value });
    expect(filters.map((echo) => [echo.filter, echo.input])).toEqual([[filter, value]]);
  });

  it.each([
    ['another case', { features: ['east pacific rise'] }, 'geoFeatures', 'EAST PACIFIC RISE'],
    ['extra spaces', { features: ['  East   Pacific Rise '] }, 'geoFeatures', 'EAST PACIFIC RISE'],
    ['an en dash', { features: ['Mid–Atlantic Ridge'] }, 'geoFeatures', 'MID-ATLANTIC RIDGE'],
    ['its accent composed', { features: ['Camag\u00fcey'] }, 'geoFeatures', 'CAMAGÜEY'],
    ['its accent apart', { features: ['Camagu\u0308ey'] }, 'geoFeatures', 'CAMAGÜEY'],
    ['no accent', { features: ['Camaguey'] }, 'geoFeatures', 'CAMAGÜEY'],
    [
      'a curly apostrophe',
      { database: 'astromat', authors: ['O’Hara, M. J.'] },
      'authors',
      "o'hara, M. J.",
    ],
    [
      'a lone initial',
      { database: 'astromat', authors: ["O'Hara, M."] },
      'authors',
      "o'hara, M. J.",
    ],
    [
      'accents in either form',
      { laboratories: ['laboratoire pierre su\u0308e'] },
      'laboratories',
      'LABORATOIRE PIERRE SÜE',
    ],
    ['a plural', { sample_types: ['harzburgites'] }, 'taxons', 'HARZBURGITE'],
    ['a path', { sample_types: ['igneous > volcanic > mafic'] }, 'taxons', 'mafic::[]'],
  ])('a name is found when it is written with %s', async (_how, input, parameter, name) => {
    const { search } = await understood({ ...input, variables: ['MgO'] });
    expect(search[parameter]).toContain(name);
  });

  it.each([
    ['87Sr/86Sr', 'IR::[Sr87_Sr86]', 'Sr87_Sr86'],
    ['⁸⁷Sr/⁸⁶Sr', 'IR::[Sr87_Sr86]', 'Sr87_Sr86'],
    ['εNd', 'IR::[E_Nd]', 'E_Nd'],
    ['total iron as FeO', 'MAJ::[FeOT]', 'FeOT'],
    ['mgo', 'MAJ::[MgO]', 'MgO'],
    [' MAJ:MgO ', 'MAJ::[MgO]', 'MgO'],
    ['magnesium oxide', 'MAJ::[MgO]', 'MgO'],
  ])('the variable %s is read as %s', async (input, sent, code) => {
    const { data, search } = await understood({ ...INPUT, variables: [input] });
    expect(search.variables).toBe(sent);
    expect(data.resolved.variables.map((variable) => variable.code)).toEqual([code]);
  });

  it('one variable written in several ways is one', async () => {
    const { data } = await understood({
      ...INPUT,
      variables: ['MgO', 'mgo', 'MAJ:MgO', 'magnesium oxide', 'SiO2'],
      require_all: true,
    });
    expect(data.total_rows).toBe(5);
    expect(data.samples_per_variable).toEqual([
      { variable: 'MgO', unit: 'wt%', samples: 6 },
      { variable: 'SiO2', unit: 'wt%', samples: 5 },
    ]);
    expect(data.rows[0]?.values.map(({ variable }) => variable)).toEqual(['MgO', 'SiO2']);
  });

  it('a code in brackets is picked here from the analyses with any of its group', async () => {
    const { data, search } = await understood({ ...INPUT, variables: ['OL[MODE]', 'MgO'] });
    expect(search).toHaveProperty('variables', 'MODE||MAJ::[MgO]');
    expect(data.scan).toMatchObject([
      { analyses_read: 30, analyses_used: 9, matching_approx: 30, filtered_here: ['variables'] },
    ]);
    expect(data.rows).toHaveLength(6);
    // The peridotite from Jericho. Its modes were counted apart from its oxides.
    expect(data.rows[0]).toMatchObject({ sample_key: KOP, n_analyses: 3 });
    const { canvas_id, rows_table } = canvasOf(data);
    await expect(
      sql(canvas_id, `SELECT MgO, OL_MODE_ FROM ${rows_table} WHERE OL_MODE_ IS NOT NULL`),
    ).resolves.toEqual([{ MgO: 45.02, OL_MODE_: 74.6 }]);
  });

  it('a sample on Astromat is found by its name, and its splits come with it', async () => {
    installNamedSamples({
      analyses: APOLLO,
      lookup: entriesOf('astromat-samples-lookup-match'),
    });
    const { data } = await build({ ...APOLLO_INPUT, samples: 15_555, variables: 'MgO' });
    expect(data.rows).toMatchObject([{ sample_id: APOLLO_ID, name: '15555', n_analyses: 23 }]);
  });

  it.each([
    ['no variable', { ...INPUT, variables: [] }, 'variables'],
    ['blank variables', { ...INPUT, variables: [' '] }, 'variables'],
    ['no variables at all', { features: ['Iceland'] }, 'variables'],
    ['21 variables', { ...INPUT, variables: Array(21).fill('MgO') }, 'variables'],
    ['another unit of rows', { ...INPUT, per: 'grain' }, 'per'],
    ['a switch that is neither', { ...INPUT, require_all: 'maybe' }, 'require_all'],
    ['a canvas ID that cannot be one', { ...INPUT, canvas_id: 'a b' }, 'canvas_id'],
  ])('%s is refused by name, and nothing is sent', async (_what, input, field) => {
    const failure = await fail(input);
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain(field);
    expect(database.network.requests).toEqual([]);
  });
});

describe('failures', () => {
  const PLACE = { features: ['East Pacific Rise'] };
  const MGO = { ...PLACE, variables: ['MgO'] };
  const BOX = { west: -110, south: -10, east: -100, north: 10 };
  const NEAR = { latitude: 0, longitude: -105, radius_km: 50 };
  const UNSUPPORTED =
    'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.';
  const CONFLICTING = 'Keep one of the inputs this error names and call this tool again.';
  const INVALID_AREA =
    'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.';

  it.each([
    ['variables alone', {}],
    ['blanks', { features: [' '], publication: '' }],
    ['a material', { material: 'glass' }],
    ['years', { year_from: 2_000, year_to: 2_010 }],
    ['a database', { database: 'astromat' }],
  ])('no_filter for %s', async (_what, input) => {
    expectFailure(await fail({ variables: ['MgO'], ...input }), {
      code: ValidationError,
      reason: 'no_filter',
      hint: 'Add at least one of sample_types, features, tectonic_settings, samples, minerals, components, an area, expeditions, authors, laboratories, methods, or publication. rockchem_list_terms lists the names each one accepts.',
    });
    expect(database.network.requests).toEqual([]);
  });

  it.each([
    ['unsupported_filter', { ...MGO, components: ['chondrule'] }, UNSUPPORTED, /components/],
    [
      'unsupported_filter',
      { variables: ['MgO'], database: 'astromat', bbox: BOX },
      UNSUPPORTED,
      /bbox/,
    ],
    [
      'unsupported_filter',
      { variables: ['MgO'], database: 'astromat', tectonic_settings: ['seamount'] },
      UNSUPPORTED,
      /tectonic_settings/,
    ],
    ['conflicting_filters', { ...MGO, bbox: BOX, near: NEAR }, CONFLICTING, /bbox.*near/],
    [
      'conflicting_filters',
      { ...MGO, minerals: ['olivine'], material: 'glass' },
      CONFLICTING,
      /minerals.*glass/,
    ],
    [
      'conflicting_filters',
      { ...MGO, year_from: 2_010, year_to: 2_000 },
      CONFLICTING,
      /year_from.*year_to/,
    ],
    ['invalid_area', { ...MGO, bbox: { ...BOX, south: 20 } }, INVALID_AREA, /south/],
    [
      'invalid_area',
      {
        ...MGO,
        polygon: [
          [0, 0],
          [1, 1],
          [0, 0],
        ],
      },
      INVALID_AREA,
      /three/,
    ],
    [
      'invalid_area',
      {
        ...MGO,
        polygon: [
          [0, 80],
          [120, 80],
          [-120, 80],
        ],
      },
      INVALID_AREA,
      /pole/,
    ],
  ])('%s from the input alone, %j', async (reason, input, hint, named) => {
    const failure = await fail(input);
    expectFailure(failure, { code: ValidationError, reason, hint });
    expect(failure.message).toMatch(named);
    expect(database.network.requests).toEqual([]);
  });

  it.each([
    [
      'a sample type',
      { sample_types: ['hartzburgite'] },
      'HARZBURGITE',
      'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
    ],
    [
      'a place among known ones',
      { features: ['Iceland', 'Icelund'] },
      'ICELAND',
      'Call rockchem_list_terms with field features and part of the name as query, or leave features out and set near or bbox to the coordinates of the place. Lunar samples and meteorites need database astromat.',
    ],
    [
      'a variable',
      { ...PLACE, variables: ['MgO', 'Mgg'] },
      'Mg',
      'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
    ],
  ])('unknown_term for %s, with the nearest names', async (_what, input, nearest, hint) => {
    useDatabase({ analyses: THIRTEEN });
    const failure = await fail({ ...MGO, features: [], ...input });
    expectFailure(failure, { code: NotFound, reason: 'unknown_term', hint });
    expect(failure.data.candidates).toContainEqual(expect.objectContaining({ term: nearest }));
    expect(failure.text).toContain(nearest);
    expect(database.searches()).toEqual([]);
  });

  it('unknown_term for a paper and for a sample, each with a hint of its own', async () => {
    const paper = await fail({ variables: ['MgO'], publication: '10.1234/nothing' });
    expectFailure(paper, {
      code: NotFound,
      reason: 'unknown_term',
      hint: 'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.',
    });
    installNamedSamples({});
    const sample = await fail({ variables: ['MgO'], samples: ['zzqx'] });
    expectFailure(sample, {
      code: NotFound,
      reason: 'unknown_term',
      hint: 'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
    });
    expect(sample.message).toContain('zzqx');
  });

  it('ambiguous_term for a mineral, with its candidates', async () => {
    const failure = await fail({ ...MGO, minerals: ['chlor'] });
    expectFailure(failure, {
      code: ValidationError,
      reason: 'ambiguous_term',
      hint: 'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
    });
    const { candidates } = failure.data as unknown as { candidates: { term: string }[] };
    expect(candidates.length).toBeGreaterThan(1);
    for (const { term } of candidates) expect(failure.text).toContain(term);
    expect(database.searches()).toEqual([]);
  });

  it('ambiguous_term for a name of nine samples, with the ID and the parent of each', async () => {
    installNamedSamples({ analyses: THIRTEEN });
    const failure = await fail({ variables: ['MgO'], samples: ['13-2'] });
    expect(failure).toMatchObject({ code: ValidationError, data: { reason: 'ambiguous_term' } });
    const { candidates } = failure.data as unknown as { candidates: { id: string }[] };
    const ids = new Set(THIRTEEN.map(({ sampleId }) => String(sampleId)));
    expect(new Set(candidates.map(({ id }) => id))).toEqual(ids);
    for (const { rootParent, sampleId } of THIRTEEN) {
      expect(failure.text).toContain(sampleId);
      expect(failure.text).toContain(rootParent);
    }
  });

  it('too_many_variables for 41, and not for 40', async () => {
    // 14 lanthanides and 10 oxides, with 16 more.
    const elements = 'Ni Cr V Sc Co Cu Zn Ga Rb Sr Y Zr Nb Ba Hf Ta'.split(' ');
    const variables = ['REE', 'major oxides', ...elements];
    useDatabase({ analyses: THIRTEEN });
    const failure = await fail({ ...PLACE, variables: [...variables, 'Th'] });
    expectFailure(failure, {
      code: ValidationError,
      reason: 'too_many_variables',
      hint: 'Request fewer variables, or split them across several calls to this tool.',
    });
    expect(failure.message).toContain('41');
    expect(database.searches()).toEqual([]);
    const { data } = await build({ ...PLACE, variables });
    expect(data.resolved.variables).toHaveLength(40);
    // They have 33, 30, 26, 22, 21, 20, and 10 of the 40. The other two samples have none.
    expect(data.rows.map(({ sample_key }) => sample_key)).toEqual([
      AII,
      DAR,
      KOP,
      WAS,
      CYA,
      MOA,
      KAK,
    ]);
  });

  const TOO_BROAD = {
    code: ValidationError,
    reason: 'too_broad',
    hint: 'Narrow with a more specific sample_types, samples, or material. rockchem_list_terms with field sample_types lists narrower types: pass your other filters, and the type you gave as query.',
  };

  it.each([
    [12_000, true],
    [90_000, false],
  ])(
    'too_broad on Astromat for %i analyses, read no further than the count',
    async (matching, enough) => {
      useDatabase({ analyses: rawRecords(2_001), count: () => matching });
      const failure = await fail({
        database: 'astromat',
        sample_types: ['LUNAR'],
        variables: ['MgO'],
      });
      expectFailure(failure, TOO_BROAD);
      expect(failure.message).toContain(String(matching));
      expect(failure.message.includes('Set max_analyses to 20000 to read them all.')).toBe(enough);
      expect(failure.data.out_of_time).toBe(false);
      expect(database.searches()).toHaveLength(1);
    },
  );

  it('none on PetDB when two samples together are over the maximum, but a sample', async () => {
    const [one, two] = [hexId(7), hexId(8)];
    const both = [...rawRecords(4)].map((record, index) => ({
      ...record,
      sampleId: index < 2 ? one : two,
      sampleName: null,
    }));
    const profile = recordedEntry('petdb-samples-profile');
    installNamedSamples({
      analyses: both,
      profiles: [one, two].map((sampleId) => ({ ...profile, sampleId })),
    });
    const input = { variables: ['MgO'], samples: [one, two] };
    const part = await build({ ...input, max_analyses: 3 });
    expect(part.data.scan).toMatchObject([
      { status: 'sampled', analyses_read: 3, matching_approx: 4 },
    ]);
    const { data } = await build({ ...input, max_analyses: 4 });
    expect(data.rows.map((row) => [row.sample_id, row.n_analyses])).toEqual([
      [one, 2],
      [two, 2],
    ]);
  });

  it('upstream_busy with the wait, when the database asks for fewer requests', async () => {
    useDatabase({ search: () => status(429, { 'retry-after': '12' }) });
    const failure = await fail(MGO);
    expectFailure(failure, {
      code: RateLimited,
      reason: 'upstream_busy',
      hint: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
    });
    expect(failure.data).toMatchObject({ retryAfter: 12, retryable: true });
  });

  it('upstream_busy when others fill the queue, and the calls ahead of it still get their tables', async () => {
    useDatabase({ analyses: rawRecords(1) });
    await build(MGO);
    // Requests start a second apart, and none waits more than 30 s for its turn.
    const years = Array.from({ length: 34 }, (_, index) => 1_960 + index);
    const { value: results = [] } = await finish(() =>
      Promise.all(
        years.map((year) =>
          runToolContract(buildSampleTable, {
            ...MGO,
            year_from: year,
            year_to: year,
            offset: 1,
          } as never),
        ),
      ),
    );
    const failed = results.filter(({ isError }) => isError);
    expect(failed.length).toBeGreaterThan(0);
    expect(results.length - failed.length).toBeGreaterThanOrEqual(30);
    for (const result of failed) {
      expect(result.structuredContent).toMatchObject({
        error: { code: RateLimited, data: { reason: 'upstream_busy', retryable: true } },
      });
      const { data } = (result.structuredContent as { error: { data: { retryAfter: number } } })
        .error;
      expect(data.retryAfter).toBeGreaterThan(0);
      expect(textOf(result)).toContain(`${data.retryAfter} seconds`);
    }
  });

  it.each([
    ['a server error', () => status(500), ServiceUnavailable],
    ['no answer', () => hangs, Timeout],
    ['a body that stops', () => stalls, Timeout],
    ['an error page', () => json('<html>'), ServiceUnavailable],
  ])(
    '%s fails the call, is no empty table, and starts nothing more',
    async (_what, answer, code) => {
      useDatabase({ search: () => answer() });
      const failure = await fail(MGO);
      expect(failure.code).toBe(code);
      const { length } = database.network.requests;
      await vi.advanceTimersByTimeAsync(600_000);
      expect(database.network.requests).toHaveLength(length);
      expect(database.searches().length).toBeLessThanOrEqual(2);
      for (const { signal } of database.network.requests.slice(-1)) {
        if (code === Timeout) expect(signal.aborted).toBe(true);
      }
    },
  );

  it('a second page that finds the database down fails the call, rather than half a table', async () => {
    useDatabase({
      analyses: rawRecords(2_001),
      search: (page, index) => (index === 0 ? page : status(503)),
    });
    expect((await fail(MGO)).code).toBe(ServiceUnavailable);
  });

  it('a call cancelled while analyses are read ends then, with nothing left running', async () => {
    const signals: AbortSignal[] = [];
    useDatabase({ search: () => holds(signals) });
    const failure = await fail(MGO, leavesAfter(8_000));
    expect(failure.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(Date.now() - STARTED_AT).toBe(8_000);
    const { length } = database.network.requests;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(database.network.requests).toHaveLength(length);
  });
});

it('is declared as the design says', () => {
  expect(buildSampleTable.name).toBe('rockchem_build_sample_table');
  expect(buildSampleTable.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
  expect(buildSampleTable.description).toBe(
    'Build a table with the requested variables side by side, for plots, correlations, and SQL. One row per sample merges its separate analyses. Set per to analysis for one row per analysis, which keeps values measured together, such as one garnet grain or one split of a rock, with its laboratory, method, and paper. Reports other recorded forms (iron forms, oxide/element pairs, and E_/MU_ isotope anomalies) under the same non-variable filters. Returns a preview and stages the full table, plus one row per measurement, on a canvas that rockchem_dataframe_describe and rockchem_dataframe_query read. The measurement rows name the paper of each value, by sample_key, with method_note when recorded.',
  );
  expect(buildSampleTable.errors?.map(({ code, reason }) => [reason, code])).toEqual([
    ['limit_above_cap', ValidationError],
    ['no_filter', ValidationError],
    ['unknown_term', NotFound],
    ['ambiguous_term', ValidationError],
    ['unsupported_filter', ValidationError],
    ['conflicting_filters', ValidationError],
    ['invalid_area', ValidationError],
    ['too_many_variables', ValidationError],
    ['too_broad', ValidationError],
    ['upstream_busy', RateLimited],
    ['upstream_unavailable', ServiceUnavailable],
    ['canvas_not_found', NotFound],
    ['canvas_capacity_exhausted', RateLimited],
    ['unsearchable_input', ValidationError],
  ]);
});

describe('both surfaces', () => {
  /** Made up on a recorded glass of Axial Seamount, so that every field of a row has something in it. */
  const GLASS = recordedEntry('petdb-search-rock-two-variables');
  const MARKED = 'D|519 *27* [N](x)\n# `a` _b_ <br> \\ 1.';

  const measured = (variable: string, value: number, more: RawRecord = {}): RawRecord => ({
    ...rawValue(variable, value),
    laboratory: 'UC | DAVIS *new*',
    methodCode: 'EMP',
    ...more,
  });

  const FULL: readonly RawRecord[] = [
    {
      ...GLASS,
      batchId: hexId(1),
      sampleName: MARKED,
      rootParent: 'WFL|2011*',
      sampleGeologicAgeAge: 'Late | *Pleistocene*, < 1',
      calcAvg: 'Y',
      citationCode: 'Portner | *Dreyer*, 2025',
      variables: [
        measured('MgO', 7.84),
        measured('MgO', 7.9),
        measured('SiO2', 49.94, { methodCode: 'X_R_F', laboratory: 'Lab [2]' }),
      ],
    },
    {
      ...GLASS,
      batchId: hexId(2),
      citationNum: 5073,
      citationCode: 'Other, 1972',
      citationPublicationYear: 1972,
      citationIdentifiers: [{ identifierType: 'BIBCODE', identifier: '1972LPSC....3..100O' }],
      variables: [measured('MgO', 7.7), measured('SiO2', 50)],
    },
    { ...GLASS, batchId: hexId(3), variables: [measured('MgO', 7.7, { value: '7,71' })] },
    { ...GLASS, batchId: hexId(4), variables: null },
    { ...GLASS, batchId: hexId(5), sampleGeometry: { coordinates: [0, 0], type: 'point' } },
    { ...GLASS, batchId: hexId(6), variables: [measured('MgO', 7.6), measured('SiO2', 50.1)] },
  ];

  const RICH = {
    features: ['Juan de Fuca'],
    near: { latitude: 45.95, longitude: -130, radius_km: 500 },
    year_from: 1_970,
    year_to: 2_030,
    variables: ['MgO', 'SiO2', 'eNd', 'FeO'],
    per: 'analysis',
    max_analyses: 4,
    limit: 2,
  };

  it('hold the same when every field is there', async () => {
    useDatabase({
      analyses: [
        ...FULL,
        { ...GLASS, batchId: hexId(7), variables: [measured('MgO', 7.6), measured('SiO2', 50.1)] },
      ],
      other: ({ parameters, url }) => {
        if (!url.pathname.endsWith('/variables') || !parameters.geoFeatures) return;
        return json({
          status: 'success',
          data: [
            {
              name: 'MAJ',
              docCount: 38,
              subValues: [
                { name: 'Fe2O3', docCount: 20 },
                { name: 'Mg', docCount: 10 },
                { name: 'MgO', docCount: 8 },
              ],
            },
          ],
        });
      },
    });
    const answer = await build({ ...RICH, max_analyses: 5 });
    const { data } = answer;
    expect(data).toMatchObject({
      total_rows: 3,
      next_offset: 2,
      scan: [
        {
          status: 'sampled',
          stopped_by: 'max_analyses',
          filtered_here: ['near'],
          set_aside: expect.arrayContaining([
            { reason: 'unreadable_number', count: 1 },
            { reason: 'malformed_record', count: 1 },
          ]),
        },
      ],
    });
    expect(data.rows[0]).toMatchObject({
      name: MARKED,
      parent: 'WFL|2011*',
      geologic_age: 'Late | *Pleistocene*, < 1',
      is_average: true,
      methods: ['EMP', 'X_R_F'],
      laboratory: 'Lab [2] | UC | DAVIS *new*',
      publication: {
        citation_number: 5072,
        code: 'Portner | *Dreyer*, 2025',
        year: 2025,
        doi: '10.1029/2025gc012229',
      },
    });
    // Nothing is missing but a licence, which only GEOROC has.
    const declared = declaredKeys(buildSampleTable.output.toJSONSchema());
    const filled = new Set(filledKeys(data));
    expect(declared.filter((key) => !filled.has(key) && key !== 'citation.[].license')).toEqual([]);
    expectBothSurfaces(buildSampleTable, answer as never);
    expectBothSurfaces(buildSampleTable, (await build({ ...RICH, per: 'sample' })) as never);
  });

  it('hold the text of the databases as it is written there', async () => {
    useDatabase({ analyses: FULL });
    const { text } = await build(RICH);
    const [, [row] = []] = tablesOf(text);
    expect(row).toMatchObject({
      name: MARKED,
      parent: 'WFL|2011*',
      geologic_age: 'Late | *Pleistocene*, < 1',
      methods: 'EMP, X_R_F',
      laboratory: 'Lab [2] | UC | DAVIS *new*',
      publication: 'Portner | *Dreyer*, 2025',
    });
  });

  it('filters measurements per value with methods on both surfaces (#9)', async () => {
    const icelandTims = recorded('petdb-search-iceland-tims').data;
    useDatabase({ analyses: icelandTims });
    const answer = await build({
      features: ['Iceland'],
      variables: ['Th', 'SiO2'],
      methods: ['THERMAL IONIZATION MASS SPECTROMETRY'],
      per: 'analysis',
    });
    expect(database.searches()[0]?.methods).toBe('THERMAL IONIZATION MASS SPECTROMETRY');
    expect(answer.data.scan[0]?.filtered_here).toEqual(['methods']);
    // Only Hekla has Th by TIMS; its SiO2 is ICP-OES and must not appear in the row.
    expect(answer.data.total_rows).toBe(1);
    expect(answer.data.rows[0]?.methods).toEqual(['TIMS']);
    expect(answer.data.rows[0]?.values.map(({ variable }) => variable)).toEqual(['Th']);
    expectBothSurfaces(buildSampleTable, answer as never);
  });

  it('hold the same when a record has almost nothing', async () => {
    // Made up: an analysis with a value and an ID, and no sample, paper, or place.
    useDatabase({
      analyses: [
        { batchId: hexId(1), analysisType: 'Rock Analysis', variables: [rawValue('MgO', 0)] },
      ],
    });
    for (const per of ['sample', 'analysis']) {
      const answer = await build({ features: ['East Pacific Rise'], variables: ['MgO'], per });
      const [row] = answer.data.rows;
      expect(row).toEqual({
        ...(per === 'analysis' && { analysis_id: hexId(1), methods: [] }),
        sample_key: expect.stringContaining(hexId(1)),
        database: 'petdb',
        substance: 'rock',
        n_analyses: 1,
        values: [{ variable: 'MgO', unit: 'wt%', value: 0, n: 1, min: 0, max: 0 }],
      });
      expectBothSurfaces(buildSampleTable, answer as never);
    }
  });
});

describe('other recorded variable forms (#35), bibcode column (#40), and unknown citation (#37)', () => {
  const OTHER_NOTICE =
    'Other recorded forms of these variables exist under the same filters and are left out of this result. other_forms lists them.';
  const OTHER_UNCOUNTED =
    'Other recorded forms of these variables could not be counted under these filters.';
  const IRON_NOTICE =
    'Iron is recorded in several forms that are not interchangeable. iron_forms lists the others.';
  const PETDB_PUB_HINT =
    'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.';

  const scopedVariableRequests = () =>
    sentTo(database.network).filter(
      ([route, filters]) => route === '/vocabularies/variables' && Object.keys(filters).length > 0,
    );

  it('shares 1 scoped lookup for iron_forms and other_forms, works across require_all/offset/empty/brackets, and degrades cleanly (#35)', async () => {
    const hawaiiOlivineVocab = recorded('petdb-vocabularies-variables-olivine-hawaii');
    useDatabase({
      analyses: rawRecords(2, (index) => ({
        analysisType: 'Mineral Analysis',
        analyzedMaterialName: 'OLIVINE',
        variables: [
          rawValue('FeO', 10 + index),
          ...(index === 0
            ? [{ ...rawValue('Ni', 2500, 'TE'), unit: 'ppm', displayUnit: 'ppm' }]
            : []),
        ],
      })),
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures
          ? json(hawaiiOlivineVocab)
          : undefined,
    });
    const both = await build({
      features: ['East Pacific Rise'],
      minerals: ['olivine'],
      variables: ['FeO', 'Ni'],
      require_all: true,
    });
    expect(scopedVariableRequests()).toHaveLength(1);
    expect(both.data.total_rows).toBe(1);
    expect(both.data.iron_forms).toEqual([{ variable: 'FeOT', approx_values: 57 }]);
    expect(both.data.other_forms).toEqual([
      { for_variable: 'Ni', variable: 'NiO', approx_values: 902 },
    ]);
    expect(both.notices).toContain(IRON_NOTICE);
    expect(both.notices).toContain(OTHER_NOTICE);
    expect(both.text).toContain('**Other forms:**\n- NiO for Ni (about 902 values)');
    expectBothSurfaces(buildSampleTable, both as never);

    // Offset past end and bracketed variable FO[EM].
    const past = await build({
      features: ['East Pacific Rise'],
      minerals: ['olivine'],
      variables: ['Ni', 'FO[EM]'],
      offset: 99,
    });
    expect(past.data.other_forms).toEqual([
      { for_variable: 'Ni', variable: 'NiO', approx_values: 902 },
    ]);

    // 503 failure keeps staged table and emits otherFormsUncounted.
    useDatabase({
      analyses: rawRecords(1, () => ({ variables: [rawValue('Ni', 200, 'TE')] })),
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? status(503) : undefined,
    });
    const degraded = await build({ features: ['East Pacific Rise'], variables: ['Ni'] });
    expect(degraded.data.total_rows).toBe(1);
    expect(degraded.data.canvas).toBeDefined();
    expect(degraded.data).not.toHaveProperty('other_forms');
    expect(degraded.notices).toContain(OTHER_UNCOUNTED);
  });

  it('renders plain escaped bibcode column after doi only for non-DOI rows and omits column when all rows have DOI (#40)', async () => {
    useDatabase({ analyses: APOLLO });
    const answer = await build({
      ...APOLLO_INPUT,
      variables: ['MgO'],
      per: 'analysis',
      limit: 25,
    });
    const [, rowsTable = []] = tablesOf(answer.text);
    const christianRow = rowsTable.find((row) => row.citation_number === '90');
    const chappellRow = rowsTable.find((row) => row.citation_number === '84');
    expect(christianRow).toBeDefined();
    expect(christianRow?.bibcode).toBe('1972afls.conf..206C');
    expect(christianRow?.doi).toBe('');
    expect(chappellRow).toBeDefined();
    expect(chappellRow?.bibcode).toBe('');
    expect(chappellRow?.doi).toContain('10.1016/0012-821x(73)90062-9');
    // Plain escaped text — no link on bibcode.
    expect(answer.text).not.toContain('[1972afls.conf..206C](');
    // Column ordering: bibcode immediately follows doi.
    const tableHeader =
      answer.text.split('\n').find((line) => line.startsWith('| analysis_id |')) ?? '';
    expect(tableHeader).toContain('| doi | bibcode |');
    expectBothSurfaces(buildSampleTable, answer as never);

    // When every row on the page has a DOI, bibcode column is omitted.
    useDatabase({ analyses: [recordedEntry('petdb-search-rock-two-variables')] });
    const doiOnly = await build({
      features: ['Juan de Fuca'],
      variables: ['MgO'],
      per: 'analysis',
    });
    const doiHeader =
      doiOnly.text.split('\n').find((line) => line.startsWith('| analysis_id |')) ?? '';
    expect(doiHeader).toContain('| doi |');
    expect(doiHeader).not.toContain('| bibcode |');
  });

  it('verifies unknown citation on empty scan before other_forms/explainEmpty using full call budget (#37)', async () => {
    useDatabase({
      analyses: [],
      other: ({ parameters, url }) => {
        if (
          url.pathname.endsWith('/vocabularies/variables') &&
          Object.keys(parameters).some((key) => key !== 'size')
        ) {
          throw new Error('Scoped variable counts must not run for an unknown citation');
        }
        return;
      },
    });
    const failure = await fail({ variables: ['MgO'], publication: '999999' });
    expectFailure(failure, { code: NotFound, hint: PETDB_PUB_HINT, reason: 'unknown_term' });
    expect(failure.data).toMatchObject({ field: 'publication', input: '999999' });
    expect(database.searches()).toEqual([
      {
        analysisTypes: 'rock',
        citation: 'citationNum::[999999]',
        size: '2000',
        variables: 'MAJ::[MgO]',
      },
      { citation: 'citationNum::[999999]', size: '1' },
    ]);

    // require_all: true emptying rows when analysesRead > 0 must NOT trigger a citation probe.
    useDatabase({ analyses: rawRecords(1, () => ({ variables: [rawValue('MgO', 7)] })) });
    const noAll = await build({
      publication: '999999',
      variables: ['MgO', 'La'],
      require_all: true,
    });
    expect(noAll.data.rows).toEqual([]);
    expect(database.searches()).toHaveLength(1);

    // Transient probe outage degrades to citationUnchecked on both surfaces.
    useDatabase({
      analyses: [],
      search: (page, index) => (index >= 1 ? status(503) : page),
      other: noScopedVariables,
    });
    const unchecked = await build({ variables: ['MgO'], publication: '#999999' });
    const notice =
      'Could not check whether citation 999999 exists in this database, so this empty result may mean an unknown citation number.';
    expect(unchecked.data.rows).toEqual([]);
    expect(unchecked.notices).toContain(notice);
    expect(unchecked.seen).toContain(notice);
    expectBothSurfaces(buildSampleTable, unchecked as never);

    // Cancellation during probe rethrows RequestCancelled.
    const signals: AbortSignal[] = [];
    useDatabase({
      analyses: [],
      search: (page, index) => (index >= 1 ? holds(signals) : page),
    });
    const cancelled = await fail({ variables: ['MgO'], publication: '999999' }, leavesAfter(6_000));
    expect(cancelled.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });
});
