/**
 * @fileoverview `rockchem_dataframe_describe` on a real canvas: what both surfaces say of the staged
 * tables, how a table is named, and each declared failure with its recovery.
 * @module tests/mcp-server/tools/definitions/dataframe-describe
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataframeDescribe } from '@/mcp-server/tools/definitions/dataframe-describe.tool.js';
import {
  getCanvasBridge,
  initCanvasBridge,
  type StagedTables,
} from '@/services/canvas/canvas-bridge.js';
import {
  analysis,
  analysisRow,
  measurement,
  provenance,
  rowValue,
  sampleRow,
  variable,
} from '../../../helpers/builders.js';
import {
  ABSOLUTE_CAP_MS,
  brokenCanvas,
  openCanvas,
  sharingState,
  type TestCanvas,
  TTL_MS,
  textOf,
} from '../../../helpers/canvas.js';
import { leaves, readBack, tableRows } from '../../../helpers/markdown.js';

const START = new Date('2026-12-23T12:00:00.000Z');

let engine: TestCanvas;
let state: Context['state'];
let staged: StagedTables;

type Input = Parameters<typeof runToolContract<typeof dataframeDescribe>>[1];

function run(input: Input) {
  return runToolContract(sharingState(dataframeDescribe, state), input);
}

interface Described {
  expires_at: string;
  notices?: string[];
  tables: {
    columns: { missing: number; name: string; type: string; unit?: string; variable?: string }[];
    name: string;
    row_count: number;
  }[];
}

beforeAll(() => {
  engine = openCanvas();
});

afterAll(async () => {
  vi.useRealTimers();
  await engine.close();
});

beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] });
  state = createMockContext().state;
  initCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
  const tables = await getCanvasBridge().stage(
    {
      analyses: [analysis('an-1', { measurements: [measurement('MgO', 7.5)] })],
      per: 'sample',
      provenance: provenance(),
      rows: [
        sampleRow('a', {
          latitude: 0,
          values: [rowValue('MgO', 7.5), rowValue('FO[EM]', 0, 'mol%')],
        }),
        sampleRow('b', { values: [rowValue('MgO', 6)] }),
      ],
      variables: [variable('MgO'), variable('FO[EM]', 'EM')],
    },
    { ctx: Object.assign(createMockContext(), { state }), recoveries: {} },
  );
  if (!tables) throw new Error('Nothing was staged.');
  staged = tables;
});

describe('the staged tables', () => {
  it('come with columns, units, missing counts, filters, scan, and citation', async () => {
    const result = await run({ canvas_id: staged.canvasId });
    expect(result.isError).toBeFalsy();
    const { filters, scan, citation } = JSON.parse(JSON.stringify(provenance()));
    expect(result.structuredContent).toMatchObject({
      expires_at: new Date(START.getTime() + TTL_MS).toISOString(),
      tables: [
        { name: staged.rowsTable, row_count: 2 },
        { name: staged.measurementsTable, row_count: 1 },
      ].map((table) => ({
        ...table,
        citation,
        created_at: START.toISOString(),
        filters,
        scan,
      })),
    });
    const { notices, tables } = result.structuredContent as unknown as Described;
    expect(notices).toBeUndefined();
    const columns = tables[0]?.columns ?? [];
    expect(columns.find(({ name }) => name === 'MgO')).toEqual({
      missing: 0,
      name: 'MgO',
      type: 'DOUBLE',
      unit: 'wt%',
      variable: 'MgO',
    });
    // A zero is a value; the second sample has none.
    expect(columns.find(({ name }) => name === 'FO_EM_')).toEqual({
      missing: 1,
      name: 'FO_EM_',
      type: 'DOUBLE',
      unit: 'mol%',
      variable: 'FO[EM]',
    });
    expect(columns.find(({ name }) => name === 'sample_key')).toEqual({
      missing: 0,
      name: 'sample_key',
      type: 'VARCHAR',
    });
  });

  it('are the same in content[], down to each column', async () => {
    const result = await run({ canvas_id: staged.canvasId });
    const structured = result.structuredContent as unknown as Described;
    const text = textOf(result);
    for (const leaf of leaves(structured)) expect(readBack(text)).toContain(leaf);

    const [, ...sections] = text.split(/^## /m);
    expect(sections).toHaveLength(2);
    for (const [index, section] of sections.entries()) {
      const table = structured.tables[index];
      expect(section.split('\n')[0]).toBe(`\`${table?.name}\``);
      expect(tableRows(section)).toEqual(
        table?.columns.map(({ missing, name, type, unit = '', variable: id = '' }) => [
          `\`${name}\``,
          type,
          unit,
          id,
          String(missing),
        ]),
      );
    }
  });

  it('can be used in SQL by the names given', async () => {
    const { tables } = (await run({ canvas_id: staged.canvasId }))
      .structuredContent as unknown as Described;
    for (const { columns, name, row_count } of tables) {
      const { rowCount } = await getCanvasBridge().query(
        staged.canvasId,
        `SELECT ${columns.map((column) => column.name).join(', ')} FROM ${name}`,
        100,
        { ctx: createMockContext(), recoveries: {} },
      );
      expect(rowCount).toBe(row_count);
    }
  });

  it('reports non-DOI bibcode in citation (#40) and staged sample_comment/tephra/volcano/volcano_number/bibcode columns (#41) on both surfaces', async () => {
    const prov = provenance({
      citation: [
        {
          database: 'astromat',
          url: 'https://www.astromat.org',
          accessed: '2026-12-23',
          query: 'material: whole_rock; samples: 15555',
          publications: [
            {
              citation_number: 90,
              code: 'CHRISTIAN,1972',
              year: 1972,
              bibcode: '1973E&PSL..18..237C',
              n_analyses: 1,
            },
          ],
          publication_count: 1,
        },
      ],
    });
    const analysisStaged = await getCanvasBridge().stage(
      {
        analyses: [analysis('an-bib', { measurements: [measurement('MgO', 11.3)] })],
        per: 'analysis',
        provenance: prov,
        rows: [analysisRow('an-bib', { values: [rowValue('MgO', 11.3)] })],
        variables: [variable('MgO')],
      },
      { ctx: Object.assign(createMockContext(), { state }), recoveries: {} },
    );
    if (!analysisStaged) throw new Error('Expected staged tables.');

    const result = await run({ canvas_id: analysisStaged.canvasId });
    expect(result.isError).toBeFalsy();
    const described = result.structuredContent as unknown as Described & {
      tables: {
        citation: { publications: { bibcode?: string }[] }[];
        columns: { name: string; type: string }[];
      }[];
    };
    expect(described.tables[0]?.citation[0]?.publications[0]?.bibcode).toBe('1973E&PSL..18..237C');
    const colNames = (index: number) =>
      described.tables[index]?.columns.map(({ name }) => name) ?? [];
    for (const col of ['sample_comment', 'tephra', 'volcano', 'volcano_number', 'bibcode']) {
      expect(colNames(0)).toContain(col);
      expect(colNames(1)).toContain(col);
    }
    const text = textOf(result);
    expect(readBack(text)).toContain('1973E&PSL..18..237C');
    const bibLine = text.split('\n').find((line) => line.includes('CHRISTIAN,1972')) ?? '';
    expect(bibLine).not.toContain('http');
    expect(bibLine).not.toContain('](');
    for (const leaf of leaves(described)) expect(readBack(text)).toContain(leaf);
  });
});

describe('one table', () => {
  const written = (name: string) => [
    name,
    `  ${name}\n`,
    name.toUpperCase(),
    ` ${name.toUpperCase()} `,
  ];

  it('is found however its name is padded or cased', async () => {
    for (const table of written(staged.measurementsTable)) {
      const { structuredContent } = await run({ canvas_id: staged.canvasId, table });
      const { tables } = structuredContent as unknown as Described;
      expect(tables.map(({ name }) => name)).toEqual([staged.measurementsTable]);
    }
  });

  it('is every table when the name is blank', async () => {
    for (const table of ['', '   ']) {
      const { structuredContent } = await run({ canvas_id: staged.canvasId, table });
      expect((structuredContent as unknown as Described).tables).toHaveLength(2);
    }
  });
});

it('says on both surfaces that a canvas is empty and what stages a table', async () => {
  const { canvasId } = await engine.canvas.acquire(undefined, createMockContext());
  const result = await run({ canvas_id: canvasId });
  const notice =
    'No tables are staged on this canvas. Call rockchem_build_sample_table with this canvas_id to stage one.';
  expect(result.structuredContent).toEqual({
    expires_at: new Date(START.getTime() + TTL_MS).toISOString(),
    notices: [notice],
    tables: [],
  });
  expect(readBack(textOf(result))).toContain(notice);
});

describe('failures', () => {
  function expectFailure(
    result: Awaited<ReturnType<typeof run>>,
    expected: { code: JsonRpcErrorCode; hint: string; reason: string },
  ) {
    const { code, hint, reason } = expected;
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code, data: { reason, recovery: { hint } } },
    });
    const text = readBack(textOf(result));
    expect(text).toContain(hint);
    expect(text).toContain(reason);
  }

  it('canvas_not_found, for an ID nobody has and for a canvas that expired', async () => {
    const gone = {
      code: JsonRpcErrorCode.NotFound,
      hint: 'Run rockchem_build_sample_table again to stage the data, and use the canvas_id it returns.',
      reason: 'canvas_not_found',
    };
    expectFailure(await run({ canvas_id: 'AbCdEf1234' }), gone);
    vi.setSystemTime(START.getTime() + TTL_MS + 1);
    expectFailure(await run({ canvas_id: staged.canvasId, table: staged.rowsTable }), gone);
  });

  it.each(['samples_zzzzz', '“samples_abcde”', 'measurements'])(
    'missing_table, naming %s',
    async (table) => {
      const result = await run({ canvas_id: staged.canvasId, table });
      expectFailure(result, {
        code: JsonRpcErrorCode.NotFound,
        hint: 'Omit table to list every table on this canvas.',
        reason: 'missing_table',
      });
      expect(textOf(result)).toContain(table);
    },
  );

  it.each([
    ['the canvas is off', () => undefined],
    ['DuckDB cannot load', brokenCanvas],
  ])('canvas_unavailable, when %s', async (_why, makeCanvas) => {
    initCanvasBridge(makeCanvas(), ABSOLUTE_CAP_MS);
    expectFailure(await run({ canvas_id: staged.canvasId }), {
      code: JsonRpcErrorCode.ServiceUnavailable,
      hint: 'This deployment has no SQL workspace. Page rockchem_build_sample_table with offset instead.',
      reason: 'canvas_unavailable',
    });
  });

  it('a canvas_id that cannot be one is refused before the canvas is asked', async () => {
    for (const canvas_id of ['', 'samples_abcde', `${staged.canvasId}x`]) {
      const result = await run({ canvas_id });
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(textOf(result)).toContain('canvas_id');
    }
  });
});

it('is declared as the design says', () => {
  expect(dataframeDescribe.annotations).toMatchObject({
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
  expect(dataframeDescribe.errors?.map(({ reason }) => reason).sort()).toEqual([
    'canvas_not_found',
    'canvas_unavailable',
    'missing_table',
  ]);
});
