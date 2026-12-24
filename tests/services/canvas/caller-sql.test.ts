/**
 * @fileoverview Running a SELECT on a real DuckDB canvas: what comes back, and the limits on its
 * size, its time, and how many run at once. The limits are small ones, so nothing waits long.
 * @module tests/services/canvas/caller-sql
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCallerSql,
  type RunCallerSql,
  SQL_LIMITS,
  type SqlLimits,
} from '@/services/canvas/caller-sql.js';
import { openCanvas, type TestCanvas } from '../../helpers/canvas.js';

/** Counts for far longer than any limit here, and heeds an interrupt. */
const ENDLESS = 'SELECT count(*) AS n FROM range(100000000000000) AS t(i) WHERE i % 7 = 3';

let engine: TestCanvas;
let canvas: CanvasInstance;

beforeAll(async () => {
  engine = openCanvas();
  canvas = await engine.canvas.acquire(undefined, createMockContext());
  await canvas.registerTable(
    'rocks',
    Array.from({ length: 50 }, (_, i) => ({ name: `r${i}`, n: i, MgO: i / 4 })),
  );
});

afterAll(() => engine.close());

const runner = (limits: Partial<SqlLimits> = {}) => createCallerSql({ ...SQL_LIMITS, ...limits });

function run(
  sql: string,
  { limit = 100, on = runner(), signal = new AbortController().signal } = {},
) {
  return on(canvas, sql, limit, createMockContext({ signal }));
}

async function failureOf(running: Promise<unknown>): Promise<McpError> {
  const error = await running.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(McpError);
  return error as McpError;
}

describe('rows', () => {
  it('come in the order asked for, with whether there are more', async () => {
    const sql = 'SELECT name, n::DOUBLE AS n FROM rocks ORDER BY n DESC';
    expect(await run(sql, { limit: 2 })).toEqual({
      columns: ['name', 'n'],
      rowCount: 2,
      rows: [
        { name: 'r49', n: 49 },
        { name: 'r48', n: 48 },
      ],
      truncated: true,
    });
    expect(await run(sql, { limit: 50 })).toMatchObject({ rowCount: 50, truncated: false });
  });

  it('are none, with the columns, when nothing matches', async () => {
    expect(await run('SELECT name, MgO FROM rocks WHERE n < 0')).toEqual({
      columns: ['name', 'MgO'],
      rowCount: 0,
      rows: [],
      truncated: false,
    });
  });

  it.each([
    [
      'a repeated name',
      "SELECT 1::DOUBLE AS a, 2::DOUBLE AS a, 'x' AS a",
      { a: 1, 'a:1': 2, 'a:2': 'x' },
    ],
    [
      'names the measuring uses',
      'SELECT 1::DOUBLE AS bytes, 2::DOUBLE AS c0, 3::DOUBLE AS q',
      { bytes: 1, c0: 2, q: 3 },
    ],
    [
      'a name with quotes and a line break',
      'SELECT 1::DOUBLE AS "a ""b""\n\'c\'"',
      { 'a "b"\n\'c\'': 1 },
    ],
    ['an unnamed expression', 'SELECT 1::DOUBLE + 1', { '(CAST(1 AS DOUBLE) + 1)': 2 }],
    [
      'lists, structs, and NULL',
      "SELECT [1.5::DOUBLE, NULL] AS l, {a: 'x'} AS s, NULL AS z",
      { l: [1.5, null], s: { a: 'x' }, z: null },
    ],
    ['a statement with a comment and a semicolon', "SELECT 'it''s' AS a; -- done", { a: "it's" }],
    [
      'a pivot',
      "SELECT * FROM (SELECT name, n::DOUBLE AS n FROM rocks WHERE n < 2) PIVOT (sum(n) FOR name IN ('r0', 'r1'))",
      { r0: 0, r1: 1 },
    ],
    ['a statement that starts with FROM', 'FROM rocks SELECT name WHERE n = 3', { name: 'r3' }],
    [
      'a bar as long as a count',
      "SELECT repeat('#', least((count(*) / 10)::INT, 60)) AS bar FROM rocks",
      { bar: '#####' },
    ],
    [
      'an aggregate named for a list',
      "SELECT list_aggregate(list(MgO), 'median') AS m FROM rocks",
      { m: 6.125 },
    ],
  ])('keep %s', async (_what, sql, row) => {
    const { columns, rows } = await run(sql);
    expect(rows).toEqual([row]);
    expect(columns).toEqual(Object.keys(row));
  });

  it('describe a table', async () => {
    const { rows } = await run('DESCRIBE rocks');
    expect(rows.map(({ column_name }) => column_name)).toEqual(['name', 'n', 'MgO']);
  });
});

describe('size', () => {
  const letters = (count: number) => `SELECT repeat('x', ${count}) AS v FROM rocks`;

  it('counts names and values up to the limit, and refuses a byte more', async () => {
    // Each row holds the name `v` and 99 letters.
    const on = runner({ mostBytes: 1_000 });
    expect(await run(letters(99), { limit: 10, on })).toMatchObject({
      rowCount: 10,
      truncated: true,
    });
    const refused = await failureOf(run(letters(99), { limit: 11, on }));
    expect(refused).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'These 11 rows hold 1,100 bytes, and one call returns at most 1,000.',
      data: { reason: 'result_too_large' },
    });
  });

  it('counts a letter outside ASCII as the bytes it takes', async () => {
    const sql = "SELECT repeat('é', 50) AS v";
    expect((await run(sql, { on: runner({ mostBytes: 101 }) })).rows).toEqual([
      { v: 'é'.repeat(50) },
    ]);
    const refused = await failureOf(run(sql, { on: runner({ mostBytes: 100 }) }));
    expect(refused.data?.reason).toBe('result_too_large');
  });

  it('refuses a result over 4 MB and says what it holds', async () => {
    const refused = await failureOf(
      run("SELECT repeat('x', 1000) || repeat('y', 1000) AS v FROM rocks a, rocks b", {
        limit: 2_000,
      }),
    );
    expect(refused.message).toBe(
      'These 2,000 rows hold 4,002,000 bytes, and one call returns at most 4,000,000.',
    );
    expect(refused.data?.reason).toBe('result_too_large');
  });

  it('refuses more than 500 columns', async () => {
    const wide = (count: number) =>
      `SELECT ${Array.from({ length: count }, (_, i) => `${i}`).join(', ')}`;
    expect((await run(wide(500))).columns).toHaveLength(500);
    const refused = await failureOf(run(wide(501)));
    expect(refused.message).toBe(
      'This SELECT returns more than 500 columns, the most that one call returns.',
    );
    expect(refused.data?.reason).toBe('result_too_large');
  });
});

describe('refusals', () => {
  it.each([
    ['an unknown column', 'SELECT MgOO FROM rocks', 'invalid_sql', /MgOO/],
    ['a value that does not cast', 'SELECT name::DOUBLE FROM rocks', 'sql_execution_error', /r0/],
    ['a second statement', 'SELECT 1; SELECT 2', 'multi_statement', /exactly one/],
    ['a write', 'DROP TABLE rocks', 'non_select_statement', /SELECT/],
    [
      'a write in a CTE',
      'WITH a AS (DELETE FROM rocks RETURNING *) SELECT * FROM a',
      'plan_operator_not_allowed',
      /DELETE/,
    ],
    [
      'a pivot whose columns are not named',
      'PIVOT rocks ON name USING sum(n)',
      'non_select_statement',
      /SELECT/,
    ],
    ['a NUL character', 'SELECT 1 \0, 2', 'invalid_sql', /NUL/],
    [
      'a function that is not available',
      "SELECT repeat('x', 5000)",
      'denied_function',
      /repeat\(\)/,
    ],
    [
      'more values in one list than fit in memory',
      'SELECT len(list(i)) FROM range(100000000) AS t(i)',
      'query_out_of_memory',
      /^The query needs more memory than one query may take\.$/,
    ],
    [
      'a count that least() compared as text',
      "SELECT repeat('x', least(name, 100)) FROM rocks",
      'invalid_sql',
      /repeat/,
    ],
  ])('%s', async (_what, sql, reason, message) => {
    const refused = await failureOf(run(sql));
    expect(refused.data?.reason).toBe(reason);
    expect(refused.message).toMatch(message);
  });

  it('quote only the SQL that was sent', async () => {
    for (const sql of ['SELECT name::DOUBLE FROM rocks', 'SELECT MgOO FROM rocks']) {
      const { data, message } = await failureOf(run(sql));
      expect(`${message} ${JSON.stringify(data)}`).not.toMatch(/bytes|\bc0\b|query\(|DESCRIBE/);
    }
  });
});

describe('time and turns', () => {
  it('ends a query when its time is up', async () => {
    const refused = await failureOf(run(ENDLESS, { on: runner({ runMs: 50 }) }));
    expect(refused).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      message: 'The query was still running after 0.05 seconds, the longest that one may take.',
      data: { reason: 'query_timeout' },
    });
  });

  it('lets the next one go when a caller leaves', async () => {
    const on: RunCallerSql = runner({ mostRunning: 1 });
    const caller = new AbortController();
    const left = run(ENDLESS, { on, signal: caller.signal }).catch((error: unknown) => error);
    const next = run('SELECT 1::DOUBLE AS a', { on });
    caller.abort(new Error('The caller left.'));
    expect(await left).toEqual(new Error('The caller left.'));
    expect((await next).rows).toEqual([{ a: 1 }]);
  });

  it('takes as many as may run and wait, and refuses the next', async () => {
    const on = runner({ mostRunning: 1, mostWaiting: 1 });
    const caller = new AbortController();
    const { signal } = caller;
    const running = run(ENDLESS, { on, signal }).catch(() => 'ended');
    const waiting = run(ENDLESS, { on, signal }).catch(() => 'ended');
    const refused = await failureOf(run('SELECT 1', { on }));
    expect(refused).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message:
        'No turn came free for this query. One runs at a time on a canvas, and 1 on the server.',
      data: { reason: 'sql_busy', retryable: true },
    });
    caller.abort();
    expect(await Promise.all([running, waiting])).toEqual(['ended', 'ended']);
    expect((await run('SELECT 1::DOUBLE AS a', { on })).rows).toEqual([{ a: 1 }]);
  });

  it('leaves a turn for another canvas, whatever waits on this one', async () => {
    const on = runner({ mostRunning: 2, mostWaiting: 2 });
    const caller = new AbortController();
    const { signal } = caller;
    const slow = [1, 2, 3].map(() => run(ENDLESS, { on, signal }).catch(() => 'ended'));
    const other = await engine.canvas.acquire(undefined, createMockContext());
    const { rows } = await on(other, 'SELECT 1::DOUBLE AS a', 10, createMockContext());
    expect(rows).toEqual([{ a: 1 }]);
    caller.abort();
    expect(await Promise.all(slow)).toEqual(['ended', 'ended', 'ended']);
  });

  it('hands a turn past one whose canvas is still at work', async () => {
    const on = runner({ mostRunning: 2 });
    const [first, second] = [new AbortController(), new AbortController()];
    const [one, two] = await Promise.all(
      [1, 2].map(() => engine.canvas.acquire(undefined, createMockContext())),
    );
    const slow = (canvasOf: CanvasInstance | undefined, { signal }: AbortController) =>
      on(canvasOf as CanvasInstance, ENDLESS, 10, createMockContext({ signal })).catch(
        () => 'ended',
      );
    const running = [slow(one, first), slow(two, second)];
    // The first in line needs canvas one, which stays at work when canvas two is done.
    const held = slow(one, first);
    const next = run('SELECT 1::DOUBLE AS a', { on });
    second.abort();
    expect((await next).rows).toEqual([{ a: 1 }]);
    first.abort();
    expect(await Promise.all([...running, held])).toEqual(['ended', 'ended', 'ended']);
  });

  it('refuses one that has waited as long as it may', async () => {
    const on = runner({ mostRunning: 1, waitMs: 20 });
    const caller = new AbortController();
    const running = run(ENDLESS, { on, signal: caller.signal }).catch(() => 'ended');
    expect((await failureOf(run('SELECT 1', { on }))).data?.reason).toBe('sql_busy');
    caller.abort();
    await running;
  });

  it('gives the turn back after a query that fails', async () => {
    const on = runner({ mostRunning: 1, mostWaiting: 0 });
    await failureOf(run('SELECT MgOO FROM rocks', { on }));
    expect((await run('SELECT 1::DOUBLE AS a', { on })).rows).toEqual([{ a: 1 }]);
  });
});
