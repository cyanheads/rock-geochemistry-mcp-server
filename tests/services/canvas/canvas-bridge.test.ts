/**
 * @fileoverview Staging, describing, querying, and dropping on a real DuckDB canvas: what is stored,
 * how long it lives, what is left after a failure, and how each failure reaches the calling tool.
 * Only the clock is replaced.
 * @module tests/services/canvas/canvas-bridge
 */

import { inspect } from 'node:util';
import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CanvasBridge,
  type CanvasCall,
  createCanvasBridge,
  type StagedTables,
  type StageRequest,
} from '@/services/canvas/canvas-bridge.js';
import {
  analysis,
  analysisRow,
  measurement,
  PORTNER,
  provenance,
  rowValue,
  sampleRow,
  variable,
} from '../../helpers/builders.js';
import {
  ABSOLUTE_CAP_MS,
  brokenCanvas,
  openCanvas,
  type TestCanvas,
  TTL_MS,
} from '../../helpers/canvas.js';

const START = new Date('2026-12-23T12:00:00.000Z');
const HOUR = 3_600_000;

/** Stands for a calling tool's own wording. */
const RECOVERIES = {
  canvas_capacity_exhausted: 'The tool’s words for a full server.',
  canvas_not_found: 'The tool’s words for a canvas that is gone.',
  canvas_unavailable: 'The tool’s words for no workspace.',
  missing_table: 'The tool’s words for a missing table.',
} as const;

/** What every call of one tenant shares. */
let state: Context['state'];

function makeCall(signal?: AbortSignal): CanvasCall & { readonly ctx: Context } {
  const ctx = createMockContext(signal ? { signal } : {});
  return { ctx: Object.assign(ctx, { state }), recoveries: RECOVERIES };
}

const MGO = variable('MgO');
const LA = variable('La', 'REE');

/** Two samples, three analyses, four values. */
const REQUEST: StageRequest = {
  analyses: [
    analysis('an-1', {
      isAverage: false,
      measurements: [
        measurement('MgO', 7.5, { method: '' }),
        measurement('La', 0, { group: 'REE', unit: 'ppm' }),
      ],
      publication: PORTNER,
    }),
    analysis('an-2', { measurements: [measurement('MgO', 7.4, { repeatsAnalysis: 'an-1' })] }),
    analysis('an-3', {
      measurements: [
        {
          code: 'MgO',
          group: 'MAJ',
          problem: 'not_a_number',
          reportedValue: '',
          unit: 'wt%',
          value: null,
          variable: 'MgO',
        },
      ],
    }),
  ],
  per: 'sample',
  provenance: provenance(),
  rows: [
    sampleRow('a', {
      latitude: 0,
      longitude: -130.02,
      name: 'D516 "A" | O’Hara',
      values: [rowValue('MgO', 7.5), rowValue('La', 0, 'ppm')],
    }),
    sampleRow('b', { name: '', values: [rowValue('MgO', 6)] }),
  ],
  variables: [MGO, LA],
};

let engine: TestCanvas;
let bridge: CanvasBridge;

/** Replaces the default canvas service with one that holds this many canvases. */
async function limitTo(maxCanvases: number): Promise<void> {
  await engine.close();
  engine = openCanvas(maxCanvases);
  bridge = createCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
}

async function stage(changes: Partial<StageRequest> = {}): Promise<StagedTables> {
  const staged = await bridge.stage({ ...REQUEST, ...changes }, makeCall());
  if (!staged) throw new Error('Nothing was staged.');
  return staged;
}

function select(canvasId: string, sql: string, limit = 100) {
  return bridge.query(canvasId, sql, limit, makeCall());
}

async function failureOf(run: Promise<unknown>): Promise<McpError> {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(McpError);
  return error as McpError;
}

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] });
  state = createMockContext().state;
  engine = openCanvas();
  bridge = createCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
});

afterEach(async () => {
  vi.useRealTimers();
  await engine.close();
});

describe('staging', () => {
  it('makes two tables that share a random ending, on a canvas that lives a day', async () => {
    const staged = await stage();
    const [, ending] = /^samples_([a-z0-9]{5})$/.exec(staged.rowsTable) ?? [];
    expect(ending).toBeDefined();
    expect(staged.measurementsTable).toBe(`measurements_${ending}`);
    expect(staged.expiresAt).toBe(new Date(START.getTime() + TTL_MS).toISOString());
    const { rows } = await select(
      staged.canvasId,
      `SELECT (SELECT count(*) FROM ${staged.rowsTable})::INTEGER AS r, (SELECT count(*) FROM ${staged.measurementsTable})::INTEGER AS m`,
    );
    expect(rows).toEqual([{ r: 2, m: 4 }]);
  });

  it('names a table of analyses analyses_…', async () => {
    const staged = await stage({
      per: 'analysis',
      rows: [analysisRow('an-1', { isAverage: false, publication: PORTNER })],
    });
    expect(staged.rowsTable).toMatch(/^analyses_[a-z0-9]{5}$/);
    const { rows } = await select(
      staged.canvasId,
      `SELECT analysis_id, is_average, year, doi, MgO FROM ${staged.rowsTable}`,
    );
    expect(rows).toEqual([
      {
        analysis_id: 'an-1',
        is_average: false,
        year: 2025,
        doi: '10.1029/2025gc012229',
        MgO: null,
      },
    ]);
  });

  it('stores numbers as numbers, zeros as zeros, and text as written', async () => {
    const staged = await stage();
    const { rows } = await select(
      staged.canvasId,
      `SELECT sample_key, name, latitude, n_analyses, MgO, MgO_n, La FROM ${staged.rowsTable} ORDER BY sample_key`,
    );
    expect(rows).toEqual([
      {
        sample_key: 'petdb:a',
        name: 'D516 "A" | O’Hara',
        latitude: 0,
        n_analyses: 1,
        MgO: 7.5,
        MgO_n: 1,
        La: 0,
      },
      {
        sample_key: 'petdb:b',
        name: null,
        latitude: null,
        n_analyses: 1,
        MgO: 6,
        MgO_n: 1,
        La: null,
      },
    ]);
  });

  it('declares every type, whatever the rows hold', async () => {
    // Nothing here has a value to infer a type from.
    const staged = await stage({ analyses: [], rows: [sampleRow('a')] });
    const { rows } = await select(
      staged.canvasId,
      `SELECT typeof(MgO) AS value, typeof(MgO_n) AS n, typeof(latitude) AS latitude, typeof(name) AS name FROM ${staged.rowsTable}`,
    );
    expect(rows).toEqual([{ value: 'DOUBLE', n: 'INTEGER', latitude: 'DOUBLE', name: 'VARCHAR' }]);
    const { tables } = await bridge.describe(staged.canvasId, staged.measurementsTable, makeCall());
    expect(tables[0]).toMatchObject({ rowCount: 0 });
  });

  it('stores blank text as NULL', async () => {
    const staged = await stage();
    const { rows } = await select(
      staged.canvasId,
      `SELECT variable, method, reported_value FROM ${staged.measurementsTable} WHERE method IS NULL AND variable = 'MgO' ORDER BY analysis_id`,
    );
    expect(rows).toEqual([
      { variable: 'MgO', method: null, reported_value: '7.5' },
      { variable: 'MgO', method: null, reported_value: '7.4' },
      // The record held no text at all.
      { variable: 'MgO', method: null, reported_value: null },
    ]);
  });

  it('lets one condition select exactly the values the statistics use', async () => {
    const staged = await stage();
    const { rows } = await select(
      staged.canvasId,
      `SELECT analysis_id, variable, value FROM ${staged.measurementsTable} WHERE value IS NOT NULL AND repeats_analysis IS NULL ORDER BY variable`,
    );
    expect(rows).toEqual([
      { analysis_id: 'an-1', variable: 'La', value: 0 },
      { analysis_id: 'an-1', variable: 'MgO', value: 7.5 },
    ]);
  });

  it('joins the two tables on the sample', async () => {
    const staged = await stage({
      rows: [sampleRow('sample-an-1', { values: [rowValue('MgO', 7.5)] })],
    });
    const { rows } = await select(
      staged.canvasId,
      `SELECT s.MgO, m.reported_value FROM ${staged.rowsTable} s JOIN ${staged.measurementsTable} m USING (sample_key) WHERE m.variable = 'MgO'`,
    );
    expect(rows).toEqual([{ MgO: 7.5, reported_value: '7.5' }]);
  });

  it('puts a second build beside the first', async () => {
    const first = await stage();
    vi.setSystemTime(START.getTime() + HOUR);
    const second = await stage({ canvasId: first.canvasId, rows: [sampleRow('c')] });
    expect(second.canvasId).toBe(first.canvasId);
    expect(second.rowsTable).not.toBe(first.rowsTable);
    expect(second.expiresAt).toBe(new Date(START.getTime() + HOUR + TTL_MS).toISOString());
    const { rows } = await select(
      first.canvasId,
      `SELECT sample_key FROM ${first.rowsTable} UNION ALL SELECT sample_key FROM ${second.rowsTable} ORDER BY 1`,
    );
    expect(rows.map(({ sample_key }) => sample_key)).toEqual(['petdb:a', 'petdb:b', 'petdb:c']);
  });

  it('writes more rows than it does in one turn', async () => {
    const rows = Array.from({ length: 2_500 }, (_, index) =>
      sampleRow(String(index), { values: [rowValue('MgO', index)] }),
    );
    const staged = await stage({ analyses: [], rows });
    const found = await select(
      staged.canvasId,
      `SELECT count(*)::INTEGER AS n, sum(MgO) AS total, count(DISTINCT sample_id)::INTEGER AS ids FROM ${staged.rowsTable}`,
    );
    // 0 + 1 + … + 2499
    expect(found.rows).toEqual([{ n: 2_500, total: 3_123_750, ids: 2_500 }]);
  });
});

describe('describing', () => {
  it('gives both tables their provenance, units, variables, and time', async () => {
    const staged = await stage();
    const { expiresAt, tables } = await bridge.describe(staged.canvasId, undefined, makeCall());
    expect(expiresAt).toBe(staged.expiresAt);
    expect(tables.map(({ name }) => name)).toEqual([staged.rowsTable, staged.measurementsTable]);
    for (const table of tables) {
      expect(table.createdAt).toBe(START.toISOString());
      expect(table.provenance).toEqual(JSON.parse(JSON.stringify(provenance())));
    }
    expect(tables.map(({ rowCount }) => rowCount)).toEqual([2, 4]);
    const byName = new Map(tables[0]?.columns.map((column) => [column.name, column]));
    expect(byName.get('MgO')).toEqual({
      missing: 0,
      name: 'MgO',
      type: 'DOUBLE',
      unit: 'wt%',
      variable: 'MgO',
    });
    expect(byName.get('La_n')).toEqual({
      missing: 1,
      name: 'La_n',
      type: 'INTEGER',
      variable: 'La',
    });
    expect(byName.get('sample_key')).toEqual({ missing: 0, name: 'sample_key', type: 'VARCHAR' });
  });

  it('counts the missing values DuckDB finds, and no zero among them', async () => {
    const staged = await stage();
    const { tables } = await bridge.describe(staged.canvasId, undefined, makeCall());
    const missing = (table: number, column: string) =>
      tables[table]?.columns.find(({ name }) => name === column)?.missing;
    expect(missing(0, 'La')).toBe(1);
    expect(missing(0, 'latitude')).toBe(1);
    expect(missing(0, 'name')).toBe(1);
    expect(missing(1, 'value')).toBe(1);
    expect(missing(1, 'repeats_analysis')).toBe(3);
    expect(missing(1, 'is_average')).toBe(2);
    for (const { columns, name } of tables) {
      const counts = columns.map(
        (column) => `(count(*) - count(${column.name}))::INTEGER AS ${column.name}`,
      );
      const { rows } = await select(staged.canvasId, `SELECT ${counts.join(', ')} FROM ${name}`);
      expect(rows).toEqual([
        Object.fromEntries(columns.map((column) => [column.name, column.missing])),
      ]);
    }
  });

  it('describes one table, its name in any case', async () => {
    const staged = await stage();
    for (const name of [staged.measurementsTable, staged.measurementsTable.toUpperCase()]) {
      const { tables } = await bridge.describe(staged.canvasId, name, makeCall());
      expect(tables.map((table) => table.name)).toEqual([staged.measurementsTable]);
    }
  });

  it('keeps the provenance of each build apart, the older first', async () => {
    const first = await stage();
    vi.setSystemTime(START.getTime() + HOUR);
    const other = provenance({ scan: [] });
    const second = await stage({ canvasId: first.canvasId, provenance: other });
    const { tables } = await bridge.describe(first.canvasId, undefined, makeCall());
    expect(tables.map(({ name }) => name)).toEqual([
      first.rowsTable,
      first.measurementsTable,
      second.rowsTable,
      second.measurementsTable,
    ]);
    expect(tables.map(({ provenance: { scan } }) => scan.length)).toEqual([1, 1, 0, 0]);
  });

  it('has nothing to say of a canvas without tables', async () => {
    const { canvasId, expiresAt } = await engine.canvas.acquire(undefined, createMockContext());
    await expect(bridge.describe(canvasId, undefined, makeCall())).resolves.toEqual({
      expiresAt,
      tables: [],
    });
  });

  it('answers missing_table for a name that is not there', async () => {
    const staged = await stage();
    for (const name of ['samples_zzzzz', 'nope', `${staged.rowsTable}"; DROP TABLE x`]) {
      const error = await failureOf(bridge.describe(staged.canvasId, name, makeCall()));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'missing_table', recovery: { hint: RECOVERIES.missing_table } },
      });
      expect(error.message).toContain(name);
    }
  });
});

describe('lifetime', () => {
  it('ends a day after the last use, and every call then says that the canvas is gone', async () => {
    const { canvasId, rowsTable } = await stage();
    vi.setSystemTime(START.getTime() + 23 * HOUR);
    await select(canvasId, 'SELECT 1');
    vi.setSystemTime(START.getTime() + 46 * HOUR);
    const { expiresAt } = await bridge.describe(canvasId, undefined, makeCall());
    expect(expiresAt).toBe(new Date(START.getTime() + 70 * HOUR).toISOString());

    vi.setSystemTime(START.getTime() + 70 * HOUR + 1);
    for (const run of [
      // Never missing_table: the canvas is asked for before the provenance is read.
      () => bridge.describe(canvasId, rowsTable, makeCall()),
      () => bridge.describe(canvasId, undefined, makeCall()),
      () => select(canvasId, `SELECT * FROM ${rowsTable}`),
      () => bridge.drop(canvasId, rowsTable, makeCall()),
      () => bridge.stage({ ...REQUEST, canvasId }, makeCall()),
    ]) {
      await expect(run()).rejects.toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'canvas_not_found', recovery: { hint: RECOVERIES.canvas_not_found } },
      });
    }
  });

  it('keeps the provenance for as long as a canvas in use can live, and no longer', async () => {
    const { canvasId, rowsTable } = await stage();
    const key = `frame/${canvasId}/${rowsTable.slice('samples_'.length)}`;
    for (let hours = 20; hours * HOUR < ABSOLUTE_CAP_MS; hours += 20) {
      vi.setSystemTime(START.getTime() + hours * HOUR);
      const { tables } = await bridge.describe(canvasId, undefined, makeCall());
      expect(tables).toHaveLength(2);
    }
    vi.setSystemTime(START.getTime() + ABSOLUTE_CAP_MS - 1);
    await expect(state.get(key)).resolves.not.toBeNull();
    vi.setSystemTime(START.getTime() + ABSOLUTE_CAP_MS + 1_000);
    await expect(state.get(key)).resolves.toBeNull();
    await expect(bridge.describe(canvasId, undefined, makeCall())).rejects.toMatchObject({
      data: { reason: 'canvas_not_found' },
    });
  });
});

describe('dropping', () => {
  async function frames(canvasId: string): Promise<number> {
    const { items } = await state.list(`frame/${canvasId}/`);
    return items.length;
  }

  it('keeps the provenance until the last table that shares it goes', async () => {
    const { canvasId, measurementsTable, rowsTable } = await stage();
    await expect(frames(canvasId)).resolves.toBe(1);
    await expect(bridge.drop(canvasId, rowsTable, makeCall())).resolves.toBe(true);
    const { tables } = await bridge.describe(canvasId, undefined, makeCall());
    expect(tables.map(({ name }) => name)).toEqual([measurementsTable]);
    expect(tables[0]?.provenance.citation).toHaveLength(1);

    await expect(bridge.drop(canvasId, measurementsTable, makeCall())).resolves.toBe(true);
    await expect(frames(canvasId)).resolves.toBe(0);
    await expect(bridge.describe(canvasId, undefined, makeCall())).resolves.toMatchObject({
      tables: [],
    });
  });

  it('leaves other builds alone', async () => {
    const first = await stage();
    const second = await stage({ canvasId: first.canvasId });
    await bridge.drop(first.canvasId, first.rowsTable, makeCall());
    await bridge.drop(first.canvasId, first.measurementsTable, makeCall());
    const { tables } = await bridge.describe(first.canvasId, undefined, makeCall());
    expect(tables.map(({ name }) => name)).toEqual([second.rowsTable, second.measurementsTable]);
  });

  it('takes a name in any case and answers false for one that is not there', async () => {
    const { canvasId, rowsTable } = await stage();
    await expect(bridge.drop(canvasId, 'samples_zzzzz', makeCall())).resolves.toBe(false);
    await expect(bridge.drop(canvasId, 'nope', makeCall())).resolves.toBe(false);
    await expect(bridge.drop(canvasId, rowsTable.toUpperCase(), makeCall())).resolves.toBe(true);
    await expect(bridge.drop(canvasId, rowsTable, makeCall())).resolves.toBe(false);
    await expect(frames(canvasId)).resolves.toBe(1);
  });
});

describe('querying', () => {
  it('returns up to the limit and says whether more matched', async () => {
    const { canvasId, measurementsTable } = await stage();
    const sql = `SELECT variable FROM ${measurementsTable}`;
    await expect(select(canvasId, sql, 3)).resolves.toMatchObject({ rowCount: 3, truncated: true });
    await expect(select(canvasId, sql, 4)).resolves.toMatchObject({
      rowCount: 4,
      truncated: false,
    });
  });

  it('names repeated columns as the rows are keyed', async () => {
    const { canvasId } = await stage();
    const { columns, rows } = await select(canvasId, 'SELECT 1 AS a, 2 AS a, 3 AS b, 4 AS a');
    expect(columns).toEqual(['a', 'a:1', 'b', 'a:2']);
    expect(rows).toEqual([{ a: 1, 'a:1': 2, b: 3, 'a:2': 4 }]);
  });

  it('gives a missing table the calling tool’s hint', async () => {
    const { canvasId } = await stage();
    const error = await failureOf(select(canvasId, 'SELECT * FROM samples_gone1'));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: {
        reason: 'missing_table',
        recovery: { hint: RECOVERIES.missing_table },
        tableName: 'samples_gone1',
      },
    });
    expect(error.message).toContain('samples_gone1');
  });

  it('leaves SQL errors with the hint that follows the engine’s message', async () => {
    const { canvasId, rowsTable } = await stage();
    const error = await failureOf(select(canvasId, `SELECT MgOO FROM ${rowsTable}`));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'invalid_sql', recovery: { hint: expect.any(String) } },
    });
    expect(error.message).toContain('MgOO');
    for (const hint of Object.values(RECOVERIES)) {
      expect(JSON.stringify(error.data)).not.toContain(hint);
    }
  });
});

describe('capacity', () => {
  it('refuses a canvas over the limit in the calling tool’s words, and still takes an old one', async () => {
    await limitTo(1);
    const first = await stage();
    const error = await failureOf(bridge.stage(REQUEST, makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: {
        reason: 'canvas_capacity_exhausted',
        recovery: { hint: RECOVERIES.canvas_capacity_exhausted },
        retryable: true,
      },
    });
    await expect(stage({ canvasId: first.canvasId })).resolves.toMatchObject({
      canvasId: first.canvasId,
    });
  });
});

describe('a build that does not finish', () => {
  const GONE = new Error('The caller went away.');

  /** Rows of which reading one calls something, the way a caller goes away at any moment. */
  function rowsThat(count: number, at: number, act: () => void): StageRequest['rows'] {
    return Array.from({ length: count }, (_, index) => {
      const row = sampleRow(String(index));
      return index === at
        ? {
            ...row,
            get sampleKey() {
              act();
              return row.sampleKey;
            },
          }
        : row;
    });
  }

  it('leaves no canvas behind when it had made one', async () => {
    await limitTo(1);
    const caller = new AbortController();
    const run = bridge.stage(
      { ...REQUEST, rows: rowsThat(3_000, 1_500, () => caller.abort(GONE)) },
      makeCall(caller.signal),
    );
    await expect(run).rejects.toBe(GONE);
    // The only slot is free again.
    await expect(stage()).resolves.toMatchObject({ canvasId: expect.any(String) });
  });

  it('leaves the tables of an earlier canvas, and none of its own', async () => {
    const first = await stage();
    const caller = new AbortController();
    const run = bridge.stage(
      {
        ...REQUEST,
        canvasId: first.canvasId,
        rows: rowsThat(3_000, 1_500, () => caller.abort(GONE)),
      },
      makeCall(caller.signal),
    );
    await expect(run).rejects.toBe(GONE);
    await expect(tablesOn(first.canvasId)).resolves.toEqual(
      [first.rowsTable, first.measurementsTable].sort(),
    );
  });

  it('takes back its first table when the second fails', async () => {
    const first = await stage();
    const broken = analysis('an-9', { measurements: [measurement('MgO', 1)] });
    const run = bridge.stage(
      {
        ...REQUEST,
        analyses: [
          {
            ...broken,
            get comment(): string {
              throw new Error('Unreadable.');
            },
          },
        ],
        canvasId: first.canvasId,
      },
      makeCall(),
    );
    await expect(run).rejects.toThrow('Unreadable.');
    await expect(tablesOn(first.canvasId)).resolves.toHaveLength(2);
  });

  it('takes back both tables when their provenance cannot be stored', async () => {
    const first = await stage();
    const call = makeCall();
    vi.spyOn(call.ctx.state, 'set').mockRejectedValueOnce(new Error('Storage is down.'));
    const run = bridge.stage({ ...REQUEST, canvasId: first.canvasId }, call);
    await expect(run).rejects.toThrow('Storage is down.');
    await expect(tablesOn(first.canvasId)).resolves.toHaveLength(2);
  });

  it('starts nothing for a caller who has already gone', async () => {
    await limitTo(1);
    await expect(bridge.stage(REQUEST, makeCall(AbortSignal.abort()))).rejects.toThrow();
    await expect(stage()).resolves.toBeDefined();
  });

  /** Every table DuckDB has, described or not. */
  async function tablesOn(canvasId: string): Promise<string[]> {
    const instance = await engine.canvas.acquire(canvasId, createMockContext());
    return (await instance.describe()).map(({ name }) => name).sort();
  }
});

describe('room for a new canvas', () => {
  const MINUTE = 60_000;
  /** One build of REQUEST stages two rows and four measurements. */
  const BUILD = 6;

  function holding(mostCanvases: number, mostRows: number): void {
    bridge = createCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS, {
      canvases: { keptMs: 10 * MINUTE, mostCanvases, mostRows },
    });
  }
  const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);
  const refusalOf = async (canvasId: string) =>
    (await failureOf(bridge.describe(canvasId, undefined, makeCall()))).data?.reason;

  it.each([
    ['canvases', 2, 1_000],
    ['rows', 100, 2 * BUILD],
  ])(
    'comes from the canvas unused for longest when the %s are at their limit',
    async (_what, canvases, rows) => {
      holding(canvases, rows);
      const first = await stage();
      const second = await stage();
      later(5);
      await select(first.canvasId, `SELECT 1 FROM ${first.rowsTable}`);
      later(10);
      const third = await stage();
      await expect(refusalOf(second.canvasId)).resolves.toBe('canvas_not_found');
      for (const { canvasId } of [first, third]) {
        await expect(bridge.describe(canvasId, undefined, makeCall())).resolves.toMatchObject({
          tables: [{}, {}],
        });
      }
    },
  );

  it('takes the provenance of a dropped canvas with it', async () => {
    holding(1, 1_000);
    const first = await stage();
    await expect(state.list()).resolves.toMatchObject({ items: [{}] });
    later(10);
    const second = await stage();
    const { items } = await state.list();
    expect(items.map(({ key }) => key)).toEqual([expect.stringContaining(second.canvasId)]);
    expect(items[0]?.key).not.toContain(first.canvasId);
  });

  it('is refused while every canvas was used in the last ten minutes', async () => {
    holding(1, 1_000);
    const first = await stage();
    later(9);
    const refused = await failureOf(stage());
    expect(refused).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      message: 'This server holds as many staged tables as it can right now.',
      data: {
        reason: 'canvas_capacity_exhausted',
        retryable: true,
        recovery: { hint: RECOVERIES.canvas_capacity_exhausted },
      },
    });
    // The canvas that is there still takes tables.
    await expect(stage({ canvasId: first.canvasId })).resolves.toBeDefined();
  });

  it('goes to one of two builds that start together', async () => {
    holding(1, 1_000);
    const [one, other] = await Promise.allSettled([stage(), stage()]);
    expect([one.status, other.status]).toEqual(['fulfilled', 'rejected']);
  });

  it('comes back when a build fails, a table is dropped, or a canvas expires', async () => {
    holding(1, BUILD);
    const call = makeCall();
    vi.spyOn(call.ctx.state, 'set').mockRejectedValueOnce(new Error('Storage is down.'));
    await expect(bridge.stage(REQUEST, call)).rejects.toThrow('Storage is down.');
    const first = await stage();
    await bridge.drop(first.canvasId, first.measurementsTable, makeCall());
    await bridge.drop(first.canvasId, first.rowsTable, makeCall());
    await expect(stage({ canvasId: first.canvasId })).resolves.toBeDefined();
    vi.setSystemTime(START.getTime() + TTL_MS + 1);
    await expect(refusalOf(first.canvasId)).resolves.toBe('canvas_not_found');
    await expect(stage()).resolves.toBeDefined();
  });
});

describe('without a workspace', () => {
  it.each([
    ['the canvas is off', () => undefined],
    ['DuckDB cannot load', brokenCanvas],
  ])('stages nothing and refuses the rest when %s', async (_why, makeCanvas) => {
    const none = createCanvasBridge(makeCanvas(), ABSOLUTE_CAP_MS);
    await expect(none.stage(REQUEST, makeCall())).resolves.toBeUndefined();
    for (const run of [
      () => none.describe('AbCdEf1234', undefined, makeCall()),
      () => none.query('AbCdEf1234', 'SELECT 1', 10, makeCall()),
      () => none.drop('AbCdEf1234', 'samples_abcde', makeCall()),
    ]) {
      await expect(run()).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'canvas_unavailable', recovery: { hint: RECOVERIES.canvas_unavailable } },
      });
    }
  });

  it('is not what an unknown ID means where the engine works', async () => {
    const error = await failureOf(bridge.describe('AbCdEf1234', undefined, makeCall()));
    expect(error.data).toMatchObject({ reason: 'canvas_not_found' });
  });
});

describe('a canvas ID, which gives access to its tables,', () => {
  /** Everything a logger could print of an error, its causes included. */
  function printed(error: McpError): string {
    return inspect(error, { depth: Number.POSITIVE_INFINITY, showHidden: true });
  }

  it('is in no error and in no cause', async () => {
    const { canvasId, rowsTable } = await stage();
    const run = (sql: string) => select(canvasId, sql);
    const failures = [
      await failureOf(run('SELECT * FROM samples_gone1')),
      await failureOf(run(`SELECT nope FROM ${rowsTable}`)),
      await failureOf(run(`SELEC * FROM ${rowsTable}`)),
      await failureOf(run(`SELECT CAST(sample_key AS DOUBLE) FROM ${rowsTable}`)),
      await failureOf(run(`DROP TABLE ${rowsTable}`)),
      await failureOf(run("SELECT * FROM read_csv('/etc/hosts')")),
      await failureOf(bridge.describe(canvasId, 'samples_gone1', makeCall())),
    ];
    vi.setSystemTime(START.getTime() + TTL_MS + 1);
    // The framework's own error holds it.
    const original = engine.canvas.acquire(canvasId, createMockContext());
    expect(printed(await failureOf(original))).toContain(canvasId);
    failures.push(
      await failureOf(bridge.describe(canvasId, undefined, makeCall())),
      await failureOf(run('SELECT 1')),
      await failureOf(bridge.stage({ ...REQUEST, canvasId }, makeCall())),
    );
    for (const error of failures) expect(printed(error)).not.toContain(canvasId);
  });

  it('is not logged either', async () => {
    const id = 'AbCdEf1234';
    const call = makeCall();
    const broken = createCanvasBridge(brokenCanvas(), ABSOLUTE_CAP_MS);
    await failureOf(broken.describe(id, undefined, call));
    await failureOf(bridge.describe(id, undefined, call));
    expect(inspect((call.ctx.log as MockContextLogger).calls, { depth: 9 })).not.toContain(id);
  });

  it('still leaves the original error as the cause', async () => {
    const { canvasId } = await stage();
    const error = await failureOf(select(canvasId, 'SELECT * FROM samples_gone1'));
    expect(error.cause).toBeInstanceOf(McpError);
    expect((error.cause as McpError).data).toMatchObject({ reason: 'missing_table' });
  });
});
