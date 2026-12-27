/**
 * @fileoverview `rockchem_dataframe_query` on a real canvas: rows on both surfaces, the row limit, SQL
 * as people write and paste it, and each declared failure.
 * @module tests/mcp-server/tools/definitions/dataframe-query
 */

import { DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode, validationError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataframeQuery } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { SQL_LIMITS } from '@/services/canvas/caller-sql.js';
import {
  getCanvasBridge,
  initCanvasBridge,
  type StagedTables,
} from '@/services/canvas/canvas-bridge.js';
import {
  analysis,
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
  type TestCanvas,
  textOf,
} from '../../../helpers/canvas.js';
import { readBack, tableRows } from '../../../helpers/markdown.js';

const ROWS = 2_500;
const MORE_ROWS =
  'More rows matched. Aggregate, or page with ORDER BY, LIMIT, and OFFSET in the SQL.';

let engine: TestCanvas;
/** Samples 0 to 2499, each with its number as MgO, and one measurement of `an-1`. */
let staged: StagedTables;

interface Answer {
  columns: string[];
  notices?: string[];
  row_count: number;
  rows: Record<string, unknown>[];
  truncated: boolean;
}

type Input = Parameters<typeof runToolContract<typeof dataframeQuery>>[1];

function run(sql: string, more: { canvasId?: string; limit?: number; signal?: AbortSignal } = {}) {
  const { canvasId = staged.canvasId, limit, signal } = more;
  // The schema's input type asks for a limit, and a caller may leave it out.
  const input = { canvas_id: canvasId, sql, ...(limit !== undefined && { limit }) } as Input;
  return runToolContract(dataframeQuery, input, { context: signal ? { signal } : {} });
}

/** Runs SQL that works, checks that `content[]` holds the same table, and returns the answer. */
async function answer(sql: string, limit?: number): Promise<Answer> {
  const result = await run(sql, limit === undefined ? {} : { limit });
  expect(result.isError).toBeFalsy();
  const structured = result.structuredContent as unknown as Answer;
  const text = textOf(result);
  expect(tableRows(text)).toEqual(
    structured.rows.map((row) =>
      structured.columns.map((column) => {
        const value = row[column];
        if (value === null) return '*NULL*';
        return typeof value === 'object' ? JSON.stringify(value) : String(value);
      }),
    ),
  );
  expect(text).toContain(String(structured.row_count));
  expect(text).toContain(String(structured.truncated));
  for (const notice of structured.notices ?? []) expect(readBack(text)).toContain(notice);
  return structured;
}

beforeAll(async () => {
  engine = openCanvas();
  initCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
  const tables = await getCanvasBridge().stage(
    {
      analyses: [
        analysis('an-1', {
          comment: 'A | B\n# “fresh” O’Hara',
          measurements: [measurement('MgO', 7.5)],
        }),
      ],
      per: 'sample',
      provenance: provenance(),
      rows: Array.from({ length: ROWS }, (_, index) =>
        sampleRow(String(index), {
          name: index === 0 ? 'O’Hara' : `sample ${index}`,
          values: [rowValue('MgO', index)],
        }),
      ),
      variables: [variable('MgO'), variable('La', 'REE')],
    },
    { ctx: createMockContext(), recoveries: {} },
  );
  if (!tables) throw new Error('Nothing was staged.');
  staged = tables;
});

beforeEach(() => {
  initCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => engine.close());

describe('rows', () => {
  it('distinguishes SQL NULL, empty text and both literal spellings', async () => {
    const result = await run(
      "SELECT NULL AS a, '' AS b, 'NULL' AS c, '*NULL*' AS d, 0 AS z, false AS f",
    );
    expect(result.structuredContent).toMatchObject({
      rows: [{ a: null, b: '', c: 'NULL', d: '*NULL*', z: 0, f: false }],
    });
    expect(textOf(result)).toContain('| *NULL* |  | NULL | \\*NULL\\* | 0 | false |');
  });

  it('come as numbers, text, and nulls, in the order asked for', async () => {
    const found = await answer(
      `SELECT name, MgO, La FROM ${staged.rowsTable} WHERE MgO < 2 ORDER BY MgO DESC`,
    );
    expect(found).toEqual({
      columns: ['name', 'MgO', 'La'],
      row_count: 2,
      rows: [
        { name: 'sample 1', MgO: 1, La: null },
        { name: 'O’Hara', MgO: 0, La: null },
      ],
      truncated: false,
    });
  });

  it('hold wide integers and decimals as text, as the output says', async () => {
    const { rows } = await answer(
      `SELECT count(*) AS n, sum(n_analyses) AS total, 1.25::DECIMAL(5, 2) AS d, avg(MgO) AS mean, count(*)::DOUBLE AS number FROM ${staged.rowsTable}`,
    );
    // The mean of 0 to 2499.
    expect(rows).toEqual([{ n: '2500', total: '2500', d: '1.25', mean: 1_249.5, number: 2_500 }]);
    expect(dataframeQuery.output.shape.rows.description).toMatch(/BIGINT.*DECIMAL.*COUNT\(\*\)/);
  });

  it('keep lists, structures, and awkward text whole', async () => {
    const { rows } = await answer(
      `SELECT [1, 2] AS list, {'unit': 'wt%', 'n': 3} AS struct, comment, true AS yes FROM ${staged.measurementsTable}`,
    );
    expect(rows).toEqual([
      {
        list: [1, 2],
        struct: { unit: 'wt%', n: 3 },
        comment: 'A | B\n# “fresh” O’Hara',
        yes: true,
      },
    ]);
  });

  it('keep every column when a name repeats', async () => {
    const { columns, rows } = await answer(
      `SELECT a.MgO, b.MgO FROM ${staged.rowsTable} a JOIN ${staged.rowsTable} b ON b.MgO = a.MgO + 1 WHERE a.MgO = 5`,
    );
    expect(columns).toEqual(['MgO', 'MgO:1']);
    expect(rows).toEqual([{ MgO: 5, 'MgO:1': 6 }]);
  });

  it('keep a column name that is Markdown', async () => {
    const result = await run('SELECT 1 AS "a | *b*"');
    expect(result.structuredContent).toMatchObject({ columns: ['a | *b*'] });
    expect(textOf(result)).toContain('| a \\| \\*b\\* |');
  });

  it('are none, with the columns still named, when nothing matches', async () => {
    const none = { row_count: 0, rows: [], truncated: false };
    await expect(answer(`SELECT name FROM ${staged.rowsTable} WHERE MgO < 0`)).resolves.toEqual({
      ...none,
      columns: ['name'],
    });
    // Past the end.
    await expect(
      answer(`SELECT MgO FROM ${staged.rowsTable} ORDER BY MgO LIMIT 10 OFFSET ${ROWS}`),
    ).resolves.toEqual({ ...none, columns: ['MgO'] });
  });
});

describe('the row limit', () => {
  const all = () => `SELECT MgO FROM ${staged.rowsTable} ORDER BY MgO`;

  it('is 100 by default, and a cut result says how to go on', async () => {
    const found = await answer(all());
    expect(found).toMatchObject({ notices: [MORE_ROWS], row_count: 100, truncated: true });
    expect(found.rows).toHaveLength(100);
  });

  it('is the caller’s up to 2,000', async () => {
    await expect(answer(all(), 1)).resolves.toMatchObject({ row_count: 1, truncated: true });
    const most = await answer(all(), 2_000);
    expect(most.rows).toHaveLength(2_000);
    expect(most.notices).toEqual([MORE_ROWS]);
  });

  it('is 2,000 for anything more, which is said', async () => {
    const found = await answer(all(), 5_000);
    expect(found.rows).toHaveLength(2_000);
    expect(found.notices).toHaveLength(2);
    const [capped, more] = found.notices ?? [];
    for (const said of ['limit', '5000', '2000']) expect(capped).toContain(said);
    expect(more).toBe(MORE_ROWS);
  });

  it('says nothing about more rows when it returned them all', async () => {
    const exact = await answer(`${all()} LIMIT 100`, 100);
    expect(exact).toMatchObject({ row_count: 100, truncated: false });
    expect(exact.notices).toBeUndefined();
  });

  it('leaves no page out when the SQL pages', async () => {
    const pages = await Promise.all(
      [0, 1_000, 2_000].map((offset) => answer(`${all()} LIMIT 1000 OFFSET ${offset}`, 1_000)),
    );
    const values = pages.flatMap(({ rows }) => rows.map(({ MgO }) => MgO));
    expect(values).toEqual(Array.from({ length: ROWS }, (_, index) => index));
  });
});

describe('SQL as people write it', () => {
  it('works with padding, a semicolon, line breaks, a comment, and names in any case', async () => {
    const { rowsTable } = staged;
    for (const sql of [
      `  SELECT MgO FROM ${rowsTable} WHERE MgO = 3  `,
      `SELECT MgO FROM ${rowsTable} WHERE MgO = 3;\n`,
      `select "MgO"\n\tfrom ${rowsTable.toUpperCase()}\nwhere mgo = 3 -- three`,
      `WITH t AS (SELECT * FROM ${rowsTable}) SELECT MgO FROM t WHERE MgO = 3`,
      `SELECT\u00a0MgO FROM ${rowsTable} WHERE MgO = 3`,
    ]) {
      const { rows } = await answer(sql);
      expect(rows.map((row) => Object.values(row))).toEqual([[3]]);
    }
  });

  it('finds text that holds a curly apostrophe or quotes', async () => {
    const { rows } = await answer(
      `SELECT MgO FROM ${staged.rowsTable} WHERE name = 'O’Hara' UNION ALL SELECT value FROM ${staged.measurementsTable} WHERE comment LIKE '%“fresh”%'`,
    );
    expect(rows).toEqual([{ MgO: 0 }, { MgO: 7.5 }]);
  });

  it.each([
    ['curly single quotes', '= ‘sample 1’', '‘sample'],
    ['curly double quotes', '= “sample1”', '“sample1”'],
    ['a straight and a curly quote', "= 'sample 1’", 'sample 1’'],
    ['an en dash for a minus', "= 'a' AND MgO > 2 – 1", '–'],
  ])('refuses %s and shows where', async (_what, condition, shown) => {
    const result = await run(`SELECT MgO FROM ${staged.rowsTable} WHERE name ${condition}`);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_sql' } },
    });
    expect(readBack(textOf(result))).toContain(shown);
  });
});

/** The recovery each reason declares, from `docs/design.md`. */
const FIX =
  'Fix the names or syntax the message points to; rockchem_dataframe_describe lists every table and column.';
const ONE_SELECT = 'Send one read-only SELECT over the tables rockchem_dataframe_describe lists.';
const OTHER_FUNCTION =
  'Leave out the function the message names, or use what it suggests, and query only the tables rockchem_dataframe_describe lists.';

describe('failures of the canvas', () => {
  type Result = Awaited<ReturnType<typeof run>>;

  function expectFailure(
    result: Result,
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

  it('canvas_not_found', async () => {
    expectFailure(await run('SELECT 1', { canvasId: 'AbCdEf1234' }), {
      code: JsonRpcErrorCode.NotFound,
      hint: 'Run rockchem_build_sample_table again to stage the data, and use the canvas_id it returns.',
      reason: 'canvas_not_found',
    });
  });

  it('missing_table, naming the table', async () => {
    const result = await run('SELECT * FROM samples_gone1');
    expectFailure(result, {
      code: JsonRpcErrorCode.NotFound,
      hint: 'Call rockchem_dataframe_describe without table to list every table on this canvas.',
      reason: 'missing_table',
    });
    expect(textOf(result)).toContain('samples_gone1');
  });

  it.each([
    ['the canvas is off', () => undefined],
    ['DuckDB cannot load', brokenCanvas],
  ])('canvas_unavailable, when %s', async (_why, makeCanvas) => {
    initCanvasBridge(makeCanvas(), ABSOLUTE_CAP_MS);
    expectFailure(await run('SELECT 1'), {
      code: JsonRpcErrorCode.ServiceUnavailable,
      hint: 'This deployment has no SQL workspace. Page rockchem_build_sample_table with offset instead.',
      reason: 'canvas_unavailable',
    });
  });
});

describe('failures of the SQL', () => {
  /** The hint on the wire follows the engine's message. The declared one is only in the contract. */
  function expectRefused(
    result: Awaited<ReturnType<typeof run>>,
    expected: { reason: string; said: string },
  ) {
    const { error } = result.structuredContent as {
      error: {
        code: number;
        data: { reason: string; recovery: { hint: string } };
        message: string;
      };
    };
    expect(result.isError).toBe(true);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: expected.reason },
    });
    expect(error.message).toContain(expected.said);
    expect(error.data.recovery.hint).not.toBe('');
    const text = readBack(textOf(result));
    expect(text).toContain(expected.said);
    expect(text).toContain(error.data.recovery.hint);
    expect(text).toContain(expected.reason);
  }

  it.each([
    ['invalid_sql', 'SELECT MgOO FROM {rows}', 'MgOO'],
    ['invalid_sql', 'SELECT nofn(MgO) FROM {rows}', 'nofn'],
    ['invalid_sql', 'SELECT FROM {rows}', 'without selection list'],
    ['invalid_sql', 'SELECT MgO, FROM WHERE {rows}', 'WHERE'],
    ['sql_execution_error', 'SELECT CAST(name AS DOUBLE) FROM {rows}', 'O’Hara'],
    ['non_select_statement', 'DROP TABLE {rows}', 'SELECT'],
    ['non_select_statement', "INSERT INTO {rows} (name) VALUES ('x')", 'SELECT'],
    ['non_select_statement', "COPY {rows} TO 'x.csv'", 'SELECT'],
    ['non_select_statement', "SET memory_limit = '9GB'", 'SELECT'],
    ['multi_statement', 'SELECT 1; DROP TABLE {rows}', 'one'],
    ['denied_function', "SELECT * FROM read_csv('/etc/hosts')", 'read_csv'],
    ['denied_function', "SELECT current_setting('memory_limit')", 'current_setting'],
    ['sql_read_only', "SELECT * FROM '/etc/hosts'", '/etc/hosts'],
    ['plan_operator_not_allowed', 'SELECT * FROM duckdb_settings()', 'DUCKDB_SETTINGS'],
  ])('%s: %s', async (reason, sql, said) => {
    expectRefused(await run(sql.replace('{rows}', staged.rowsTable)), { reason, said });
    // Whatever was tried, the table is as it was.
    const { rows } = await answer(`SELECT count(*)::INTEGER AS n FROM ${staged.rowsTable}`);
    expect(rows).toEqual([{ n: ROWS }]);
  });

  // No statement tried here reaches these two, so the engine's own answer is played back.
  it.each(['sql_parse_error', 'denied_function_in_plan'])('%s', async (reason) => {
    vi.spyOn(DuckdbProvider.prototype, 'query').mockRejectedValueOnce(
      validationError('The engine’s message.', {
        reason,
        recovery: { hint: 'The engine’s hint.' },
      }),
    );
    expectRefused(await run('SELECT 1'), { reason, said: 'The engine’s message.' });
  });

  it.each(['', '   ', '\n'])(
    'blank SQL, %j, is refused before the canvas is asked',
    async (sql) => {
      const result = await run(sql);
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
      expect(textOf(result)).toContain('sql');
    },
  );

  it.each([0, -1, 2.5])('a limit of %s is refused', async (limit) => {
    const result = await run('SELECT 1', { limit });
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.InvalidParams },
    });
    expect(textOf(result)).toContain('limit');
  });
});

it('stops when the caller goes away', async () => {
  const caller = new AbortController();
  const running = run(
    // Far more work than a test would wait for.
    'SELECT count(*) FROM range(1000000000) a, range(1000000) b WHERE a.range % 7 = b.range % 5',
    { signal: caller.signal },
  );
  caller.abort();
  const result = await running;
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
});

describe('the limits of one query', () => {
  const { ServiceUnavailable, Timeout, ValidationError } = JsonRpcErrorCode;

  it('return 2,000 whole rows of a measurements table', async () => {
    const { row_count, rows } = await answer(
      `SELECT m.* FROM ${staged.measurementsTable} m, range(2000)`,
      2_000,
    );
    expect(row_count).toBe(2_000);
    expect(rows.at(-1)).toEqual(rows[0]);
  });

  it('returns wide rows through the requested limit on both surfaces', async () => {
    const result = await run(
      "SELECT repeat('é', 1000) || repeat('y', 1000) AS v FROM range(3000)",
      { limit: 2_000 },
    );
    const value = `${'é'.repeat(1000)}${'y'.repeat(1000)}`;
    expect(result.structuredContent).toMatchObject({ row_count: 2_000, truncated: true });
    const rows = (result.structuredContent as unknown as Answer).rows;
    expect(rows).toHaveLength(2_000);
    expect(rows.every((row) => row.v === value)).toBe(true);
    expect(textOf(result).split(`| ${value} |`)).toHaveLength(2_001);
  });

  it.each([
    [
      'more than 500 columns',
      `SELECT ${Array.from({ length: 501 }, (_, i) => i).join(', ')}`,
      'result_too_large',
      'This SELECT returns more than 500 columns, the most that one call returns.',
      'Select at most 500 columns. Name the columns you need instead of selecting every column.',
    ],
    [
      'a function that is not available',
      "SELECT lpad('x', 5000, 'y')",
      'denied_function',
      'lpad() takes a count of at most 1000 here: a plain number, or least(n, 1000) around a whole number n that the SQL works out.',
      OTHER_FUNCTION,
    ],
    [
      'a SELECT that needs too much memory',
      'SELECT len(list(i)) FROM range(100000000) AS t(i)',
      'query_out_of_memory',
      'The query needs more memory than one query may take.',
      'Filter with WHERE before joining, join on a key such as sample_key, and collect fewer values into one list or text.',
    ],
    [
      'a SELECT that multiplies its own columns',
      `SELECT 1 AS a0, ${Array.from({ length: 16 }, (_, i) => `a${i} + a${i} AS a${i + 1}`).join(', ')}`,
      'query_too_complex',
      'This SELECT uses its own aliases, or *, so often that it comes to more than 20000 expressions.',
      'Use each column and alias fewer times in one expression, or aggregate with GROUP BY before combining values.',
    ],
  ])('refuse %s, with what to do instead', async (_what, sql, reason, message, hint) => {
    const result = await run(sql, { limit: 2_000 });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: ValidationError, message, data: { reason, recovery: { hint } } },
    });
    const text = readBack(textOf(result));
    expect(text).toContain(message);
    expect(text).toContain(hint);
  });

  it('refuse SQL of more than 20,000 characters', async () => {
    const padded = (length: number) => `SELECT 1 AS a --${'x'.repeat(length - 16)}`;
    expect((await run(padded(20_000))).isError).toBeFalsy();
    const result = await run(padded(20_001));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/sql/);
  });

  it.each([
    [
      'the time is up',
      { runMs: 50 },
      { code: Timeout, reason: 'query_timeout' },
      /still running after/,
      /Filter with WHERE before joining/,
    ],
    [
      'as many run as may',
      { mostRunning: 0, mostWaiting: 0 },
      { code: ServiceUnavailable, reason: 'sql_busy' },
      /No turn came free/,
      /in a few seconds/,
    ],
  ])('say so when %s', async (_when, limits, { code, reason }, message, hint) => {
    initCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS, { sql: { ...SQL_LIMITS, ...limits } });
    const result = await run('SELECT count(*) FROM range(100000000000000) AS t(i) WHERE i % 7 = 3');
    expect(result.structuredContent).toMatchObject({ error: { code, data: { reason } } });
    expect(textOf(result)).toMatch(message);
    expect(textOf(result)).toMatch(hint);
  });
});

it('is declared as the design says', () => {
  expect(dataframeQuery.annotations).toMatchObject({
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
  const declared = Object.fromEntries(
    (dataframeQuery.errors ?? []).map(({ code, reason, recovery }) => [reason, { code, recovery }]),
  );
  const { NotFound, ServiceUnavailable, Timeout, ValidationError } = JsonRpcErrorCode;
  expect(declared).toEqual({
    limit_above_cap: {
      code: ValidationError,
      recovery: 'Lower the requested count to the stated maximum or less.',
    },
    canvas_not_found: { code: NotFound, recovery: expect.any(String) },
    canvas_unavailable: { code: ServiceUnavailable, recovery: expect.any(String) },
    denied_function: { code: ValidationError, recovery: OTHER_FUNCTION },
    denied_function_in_plan: { code: ValidationError, recovery: ONE_SELECT },
    invalid_sql: { code: ValidationError, recovery: FIX },
    missing_table: { code: NotFound, recovery: expect.any(String) },
    multi_statement: { code: ValidationError, recovery: ONE_SELECT },
    non_select_statement: { code: ValidationError, recovery: ONE_SELECT },
    plan_operator_not_allowed: { code: ValidationError, recovery: ONE_SELECT },
    query_out_of_memory: { code: ValidationError, recovery: expect.stringMatching(/WHERE/) },
    query_timeout: { code: Timeout, recovery: expect.stringMatching(/WHERE/) },
    query_too_complex: { code: ValidationError, recovery: expect.stringMatching(/GROUP BY/) },
    result_too_large: { code: ValidationError, recovery: expect.stringMatching(/columns/) },
    sql_busy: { code: ServiceUnavailable, recovery: expect.stringMatching(/seconds/) },
    sql_execution_error: { code: ValidationError, recovery: FIX },
    sql_parse_error: { code: ValidationError, recovery: FIX },
    sql_read_only: { code: ValidationError, recovery: ONE_SELECT },
  });
});
