/**
 * @fileoverview `rockchem_dataframe_drop` on a real canvas: what it deletes, what it reports, and its
 * declared failures.
 * @module tests/mcp-server/tools/definitions/dataframe-drop
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataframeDrop } from '@/mcp-server/tools/definitions/dataframe-drop.tool.js';
import {
  type CanvasCall,
  getCanvasBridge,
  initCanvasBridge,
  type StagedTables,
} from '@/services/canvas/canvas-bridge.js';
import { provenance, sampleRow, variable } from '../../../helpers/builders.js';
import {
  ABSOLUTE_CAP_MS,
  brokenCanvas,
  openCanvas,
  sharingState,
  type TestCanvas,
  TTL_MS,
  textOf,
} from '../../../helpers/canvas.js';
import { readBack } from '../../../helpers/markdown.js';

const START = new Date('2026-12-23T12:00:00.000Z');

let engine: TestCanvas;
let state: Context['state'];
let staged: StagedTables;

type Input = Parameters<typeof runToolContract<typeof dataframeDrop>>[1];

function run(input: Input) {
  return runToolContract(sharingState(dataframeDrop, state), input);
}

function call(): CanvasCall {
  return { ctx: Object.assign(createMockContext(), { state }), recoveries: {} };
}

async function tablesLeft(): Promise<string[]> {
  const { tables } = await getCanvasBridge().describe(staged.canvasId, undefined, call());
  return tables.map(({ name }) => name);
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
      analyses: [],
      per: 'sample',
      provenance: provenance(),
      rows: [sampleRow('a')],
      variables: [variable('MgO')],
    },
    call(),
  );
  if (!tables) throw new Error('Nothing was staged.');
  staged = tables;
});

describe('deleting', () => {
  it('removes one table and says so on both surfaces', async () => {
    const { canvasId, measurementsTable, rowsTable } = staged;
    const result = await run({ canvas_id: canvasId, table: rowsTable });
    expect(result.structuredContent).toEqual({ table: rowsTable, dropped: true });
    expect(readBack(textOf(result))).toContain(rowsTable);
    expect(textOf(result)).toContain('true');
    await expect(tablesLeft()).resolves.toEqual([measurementsTable]);
  });

  it('answers false the second time, and for a table that never was', async () => {
    const { canvasId, rowsTable } = staged;
    await run({ canvas_id: canvasId, table: rowsTable });
    for (const table of [rowsTable, 'samples_zzzzz', '*nope*', '“samples_abcde”']) {
      const result = await run({ canvas_id: canvasId, table });
      expect(result.structuredContent).toEqual({ table, dropped: false });
      expect(readBack(textOf(result))).toContain(table);
      expect(textOf(result)).toContain('false');
    }
    await expect(tablesLeft()).resolves.toHaveLength(1);
  });

  it('finds a table however its name is padded or cased', async () => {
    const { canvasId, measurementsTable, rowsTable } = staged;
    for (const table of [` ${rowsTable}\n`, measurementsTable.toUpperCase()]) {
      const result = await run({ canvas_id: canvasId, table });
      expect(result.structuredContent).toMatchObject({ dropped: true });
    }
    await expect(tablesLeft()).resolves.toEqual([]);
  });

  it('leaves the canvas to stage on again', async () => {
    const { canvasId, measurementsTable, rowsTable } = staged;
    for (const table of [rowsTable, measurementsTable]) await run({ canvas_id: canvasId, table });
    const again = await getCanvasBridge().stage(
      {
        analyses: [],
        canvasId,
        per: 'sample',
        provenance: provenance(),
        rows: [sampleRow('b')],
        variables: [variable('La', 'REE')],
      },
      call(),
    );
    expect(again?.canvasId).toBe(canvasId);
    await expect(tablesLeft()).resolves.toHaveLength(2);
  });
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

  it('canvas_not_found, when nothing is left to delete', async () => {
    const gone = {
      code: JsonRpcErrorCode.NotFound,
      hint: 'Nothing is left to delete. rockchem_build_sample_table stages data on a new canvas.',
      reason: 'canvas_not_found',
    };
    expectFailure(await run({ canvas_id: 'AbCdEf1234', table: staged.rowsTable }), gone);
    vi.setSystemTime(START.getTime() + TTL_MS + 1);
    expectFailure(await run({ canvas_id: staged.canvasId, table: staged.rowsTable }), gone);
  });

  it.each([
    ['the canvas is off', () => undefined],
    ['DuckDB cannot load', brokenCanvas],
  ])('canvas_unavailable, when %s', async (_why, makeCanvas) => {
    initCanvasBridge(makeCanvas(), ABSOLUTE_CAP_MS);
    expectFailure(await run({ canvas_id: staged.canvasId, table: staged.rowsTable }), {
      code: JsonRpcErrorCode.ServiceUnavailable,
      hint: 'This deployment has no SQL workspace. Page rockchem_build_sample_table with offset instead.',
      reason: 'canvas_unavailable',
    });
  });

  it.each(['', '  '])('a table named %j is refused, and nothing is deleted', async (table) => {
    const result = await run({ canvas_id: staged.canvasId, table });
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(textOf(result)).toContain('table');
    await expect(tablesLeft()).resolves.toHaveLength(2);
  });
});

it('is declared as the design says', () => {
  expect(dataframeDrop.annotations).toMatchObject({
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
  expect(dataframeDrop.errors?.map(({ reason }) => reason).sort()).toEqual([
    'canvas_not_found',
    'canvas_unavailable',
  ]);
});
