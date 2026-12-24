/**
 * @fileoverview Which statements the check refuses and which it lets through, on DuckDB's own parse
 * of each. Nothing here is planned or run.
 * @module tests/services/canvas/sql-check
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkStatement } from '@/services/canvas/sql-check.js';
import { openCanvas, type TestCanvas } from '../../helpers/canvas.js';

let engine: TestCanvas;
let canvas: CanvasInstance;

beforeAll(async () => {
  engine = openCanvas();
  canvas = await engine.canvas.acquire(undefined, createMockContext());
});

afterAll(() => engine.close());

async function check(sql: string): Promise<McpError | undefined> {
  const { rows } = await canvas.query(
    `SELECT json_serialize_sql('${sql.replaceAll("'", "''")}') AS tree`,
  );
  const { error_message, statements } = JSON.parse(String(rows[0]?.tree));
  expect(error_message).toBeUndefined();
  expect(statements).toHaveLength(1);
  try {
    checkStatement(statements[0]);
    return;
  } catch (error) {
    expect(error).toBeInstanceOf(McpError);
    return error as McpError;
  }
}

const times = (count: number, text: (index: number) => string, separator = ', ') =>
  Array.from({ length: count }, (_, index) => text(index)).join(separator);

/** Puts a text through `wrap` again and again. */
function nest(count: number, wrap: (inner: string) => string, innermost: string): string {
  let text = innermost;
  for (let index = 0; index < count; index += 1) text = wrap(text);
  return text;
}

describe('functions', () => {
  it.each([
    [
      'repeat',
      "SELECT repeat('x', 16000000)",
      'repeat() takes a count of at most 1000 here: a plain number, or least(n, 1000) around a whole number n that the SQL works out.',
    ],
    [
      'a length worked out in the SQL',
      "SELECT lpad(name, 10 * 10, ' ') FROM t",
      'lpad() takes a count of at most 1000 here: a plain number, or least(n, 1000) around a whole number n that the SQL works out.',
    ],
    [
      'a wide format',
      "SELECT format('{:5000}', MgO) FROM t",
      'format() takes a pattern written out as one text here, with widths below 1000.',
    ],
    [
      'a width from an argument',
      "SELECT printf('%*d', 5000, 1)",
      'printf() takes a pattern written out as one text here, with widths below 1000.',
    ],
    [
      'a pattern from a column',
      'SELECT format(name, 1) FROM t',
      'format() takes a pattern written out as one text here, with widths below 1000.',
    ],
    [
      'a long series outside FROM',
      'SELECT unnest(range(0, 10001, 2))',
      'range() makes a list here only from whole numbers written out, with at most 5000 members. In FROM it takes any, as in FROM range(2015, 2026) AS t(year).',
    ],
    [
      'a series up to a value outside FROM',
      'SELECT generate_series(1, n) FROM t',
      'generate_series() makes a list here only from whole numbers written out, with at most 5000 members. In FROM it takes any, as in FROM range(2015, 2026) AS t(year).',
    ],
    [
      'an aggregate whose name is worked out',
      "SELECT list_aggregate([1], 'su' || 'm')",
      "list_aggregate() takes the name of its aggregate written out here, as in list_aggregate(list(MgO), 'median').",
    ],
    [
      'an aggregate that is refused itself',
      "SELECT list_aggregate([1], 'BITSTRING_AGG', 0, 999999999)",
      'bitstring_agg() is not available here.',
    ],
    [
      'a counted aggregate above the cap via list_aggregate',
      "SELECT list_aggregate([1, 2, 3], 'approx_top_k', 1000000)",
      'approx_top_k() takes a count of at most 1000 here: a plain number, or least(n, 1000) around a whole number n that the SQL works out.',
    ],
    [
      'a counted aggregate above the cap via array_aggr',
      "SELECT array_aggr([1, 2, 3], 'approx_top_k', 999999)",
      'approx_top_k() takes a count of at most 1000 here: a plain number, or least(n, 1000) around a whole number n that the SQL works out.',
    ],
    [
      'a counted aggregate with an unbounded count via list_aggregate',
      "SELECT list_aggregate([1, 2, 3], 'approx_top_k', n) FROM t",
      'approx_top_k() takes a count of at most 1000 here: a plain number, or least(n, 1000) around a whole number n that the SQL works out.',
    ],
    ['a function without a substitute', 'SELECT sleep_ms(10)', 'sleep_ms() is not available here.'],
    [
      'SQL in a text',
      "SELECT * FROM query('SELECT 1')",
      'query() is not available here. Write the SELECT itself in place of the text.',
    ],
    [
      'histogram as a table',
      "SELECT * FROM histogram('t', 'MgO')",
      'histogram() is not available in FROM, only in the SELECT list.',
    ],
  ])('refuses %s, by name', async (_what, sql, message) => {
    const refused = await check(sql);
    expect(refused?.data?.reason).toBe('denied_function');
    expect(refused?.message).toBe(message);
  });

  it.each([
    ['in other letters and quotes', `SELECT "RePeat"('x', 5000)`],
    ['with a schema', "SELECT main.repeat('x', 5000)"],
    ['after a dot', "SELECT 'x'.repeat(5000)"],
    ['behind a comment', "SELECT repeat /* , 5 */ ('x', 5000)"],
    ['in WHERE', "SELECT 1 FROM t WHERE name = repeat('x', 5000)"],
    ['in ORDER BY', "SELECT 1 FROM t ORDER BY repeat('x', 5000)"],
    ['in LIMIT', "SELECT 1 FROM t LIMIT length(repeat('x', 5000))"],
    ['in a window', "SELECT sum(1) OVER (PARTITION BY repeat('x', 5000)) FROM t"],
    ['in FILTER', "SELECT count(*) FILTER (WHERE repeat('x', 5000) = name) FROM t"],
    ['in VALUES', "SELECT * FROM (VALUES (repeat('x', 5000)))"],
    ['in a CTE', "WITH a AS (SELECT repeat('x', 5000)) SELECT 1 FROM a"],
    ['in a join', "SELECT 1 FROM t a JOIN t b ON a.name = repeat('x', 5000)"],
    ['in the arguments of a table function', "SELECT * FROM range(length(repeat('x', 5000)))"],
    ['in a pivot', "SELECT * FROM t PIVOT (max(repeat('x', 5000)) FOR name IN ('a'))"],
    ['under a cap above the limit', "SELECT repeat('x', least(n, 5000)) FROM t"],
    ['under a cap inside a cast', "SELECT repeat('x', least(name, 100)::INT) FROM t"],
  ])('finds it %s', async (_where, sql) => {
    expect((await check(sql))?.data?.reason).toBe('denied_function');
  });

  it.each([
    "SELECT lpad(name, 20, ' '), rpad(name, 1000), repeat('#', 5) FROM t",
    "SELECT printf('%.2f ± %.2f', avg(MgO), stddev(MgO)) FROM t",
    "SELECT format('{:.1f}% in {}', MgO, 'the 2026 set') FROM t",
    'SELECT y.year, count(m.value) FROM range(1970, 2027) AS y(year) LEFT JOIN m USING (year) GROUP BY ALL',
    'SELECT * FROM generate_series(1, 10) AS g(i)',
    "SELECT i || '-' || (i + 1) FROM range(0, 5000) AS t(i)",
    'WITH b AS (SELECT unnest(range(0, 12, 2)) AS lo) SELECT lo, count(MgO) FROM b LEFT JOIN t ON MgO >= lo AND MgO < lo + 2 GROUP BY lo',
    'SELECT unnest(range(0, 10000, 2))',
    'SELECT unnest(generate_series(-20, 20, 5)) AS band',
    "SELECT list_aggregate(list(MgO), 'quantile_cont', 0.25) FROM t",
    "SELECT list_aggregate([1, 2, 3], 'approx_top_k', 5)",
    "SELECT list_aggregate(list(laboratory), 'approx_top_k', least(count(*)::INT, 10)) FROM m",
    'SELECT approx_top_k(laboratory, 5) FROM m',
    "SELECT floor(MgO), repeat('#', least((count(*) / 20)::INT, 60)) FROM t GROUP BY 1",
    'SELECT histogram(MgO) FROM t',
    "SELECT name FROM t WHERE name = 'repeat(x, 5000)'",
    'SELECT repeat FROM t',
  ])('lets %s through', async (sql) => {
    expect(await check(sql)).toBeUndefined();
  });
});

describe('copies', () => {
  const TOO_LONG =
    'This SELECT builds one value out of more copies of its columns, texts, or lists than one query may.';
  const doubling = (from: string) =>
    nest(16, (inner) => `SELECT v || v AS v FROM (${inner})`, from);
  const LONG = 'x'.repeat(500);

  it.each([
    ['a text joined to itself in each subquery', doubling('SELECT name AS v FROM t')],
    ['one read by place', nest(16, (inner) => `SELECT #1 || #1 FROM (${inner})`, "SELECT 'x'")],
    [
      'one read as every column',
      nest(16, (inner) => `SELECT COLUMNS(*) || COLUMNS(*) FROM (${inner})`, "SELECT 'x'"),
    ],
    [
      'one renamed in FROM',
      nest(16, (inner) => `SELECT a || a FROM (${inner}) AS s(a)`, "SELECT 'x'"),
    ],
    [
      'one kept in CTEs',
      `WITH a0(v) AS (SELECT name FROM t), ${times(16, (i) => `a${i + 1}(v) AS (SELECT v || v FROM a${i})`)} SELECT v FROM a16`,
    ],
    [
      'one read sideways',
      `SELECT v16 FROM (SELECT name AS v0 FROM t)${times(16, (i) => `, (SELECT v${i} || v${i} AS v${i + 1})`, '')}`,
    ],
    [
      'one behind a UNION',
      nest(
        16,
        (inner) => `SELECT v || v AS v FROM (SELECT 'x' AS v UNION ALL ${inner})`,
        'SELECT name FROM t',
      ),
    ],
    ['one from a function without arguments', doubling('SELECT uuid()::VARCHAR AS v')],
    [
      'nested replacements',
      `SELECT ${nest(3, (inner) => `replace(${inner}, 'x', '${LONG}')`, 'name')} FROM t`,
    ],
    ['nested encodings', `SELECT ${nest(24, (inner) => `hex(${inner})`, 'name')} FROM t`],
    ['lists as texts', `SELECT ${nest(27, (inner) => `[${inner}]::VARCHAR`, 'name')} FROM t`],
    [
      'nested lambdas',
      `SELECT ${nest(9, (inner) => `list_transform([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], x -> ${inner})`, '1')}`,
    ],
    [
      'nested list comprehensions',
      `SELECT ${nest(9, (inner) => `[${inner} for x in [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]]`, '1')}`,
    ],
    [
      'structs of structs',
      nest(12, (inner) => `SELECT {a: v, b: v} AS v FROM (${inner})`, 'SELECT MgO + 1 AS v FROM t'),
    ],
    [
      'a pattern that names one argument 3,000 times',
      `SELECT format('${'{0}'.repeat(3000)}', name) FROM t`,
    ],
    [
      'a comparison of two joined texts',
      "SELECT levenshtein(string_agg(name, ','), string_agg(name, ',')) FROM t",
    ],
    ['a large array type', 'SELECT NULL::STRUCT(a INTEGER[999][999])'],
    [
      'a text that doubles in each round',
      "WITH RECURSIVE r AS (SELECT 'x' AS v UNION ALL SELECT v || v FROM r) SELECT v FROM r",
    ],
  ])('refuses %s', async (_what, sql) => {
    const refused = await check(sql);
    expect(refused?.data?.reason).toBe('query_too_complex');
    expect(refused?.message).toBe(TOO_LONG);
  });

  it.each([
    [
      'aliases that each use the one before twice',
      `SELECT MgO + 1 AS a0, ${times(16, (i) => `a${i} + a${i} AS a${i + 1}`)} FROM t`,
    ],
    [
      'such an alias used often in WHERE',
      `SELECT MgO + 1 AS a0, ${times(10, (i) => `a${i} + a${i} AS a${i + 1}`)} FROM t WHERE ${times(20, () => 'a10 > 1', ' AND ')}`,
    ],
    ['thousands of stars', `SELECT ${times(6_000, () => '*')} FROM t`],
    ['stars of stars', nest(16, (inner) => `SELECT *, * FROM (${inner})`, 'SELECT 1 AS a')],
    [
      'a wide pivot',
      `SELECT * FROM t PIVOT (sum(v) FOR a IN (${times(200, (i) => `${i}`)}) b IN (${times(200, (i) => `${i}`)}))`,
    ],
  ])('refuses %s', async (_what, sql) => {
    const refused = await check(sql);
    expect(refused?.data?.reason).toBe('query_too_complex');
    expect(refused?.message).toMatch(/comes to more than 20000 expressions\.$/);
  });

  it.each([
    ['in FROM', (i: number) => `SELECT x.v FROM a${i} x, a${i} y`],
    [
      'in the SELECT list',
      (i: number) => `SELECT (SELECT v FROM a${i}) + (SELECT v FROM a${i}) AS v`,
    ],
  ])('refuses NOT MATERIALIZED queries that read each other twice %s', async (_where, body) => {
    const refused = await check(
      `WITH a0 AS (SELECT MgO AS v FROM t), ${times(12, (i) => `a${i + 1} AS NOT MATERIALIZED (${body(i)})`)} SELECT count(*) FROM a12`,
    );
    expect(refused?.data?.reason).toBe('query_too_complex');
    expect(refused?.message).toMatch(/comes to more than 500 tables\.$/);
  });

  const OXIDES = ['SiO2', 'TiO2', 'Al2O3', 'FeOT', 'MnO', 'MgO', 'CaO', 'Na2O', 'K2O', 'P2O5'];
  it.each([
    [
      'the same CTEs when each is worked out once',
      `WITH a0 AS (SELECT MgO AS v FROM t), ${times(20, (i) => `a${i + 1} AS (SELECT x.v FROM a${i} x, a${i} y)`)} SELECT count(*) FROM a20`,
    ],
    [
      'numbers that build on each other in subqueries',
      nest(20, (inner) => `SELECT v + v AS v FROM (${inner})`, 'SELECT MgO AS v FROM t'),
    ],
    [
      'oxides recalculated to 100% and classed',
      `WITH a AS (SELECT *, ${OXIDES.join(' + ')} AS total FROM t), b AS (SELECT *, ${OXIDES.map((oxide) => `100 * ${oxide} / total AS ${oxide}_n`).join(', ')} FROM a), c AS (SELECT *, 100 * (MgO_n / 40.304) / (MgO_n / 40.304 + 0.85 * FeOT_n / 71.844) AS mg_no, CASE WHEN SiO2_n < 52 THEN 'basic' ELSE 'other' END AS class FROM b) SELECT class, count(*), round(avg(mg_no), 1) FROM c GROUP BY class`,
    ],
    [
      'every pair of ten oxides correlated',
      `SELECT ${OXIDES.flatMap((a) => OXIDES.map((b) => `corr(${a}, ${b}) AS ${a}_${b}`)).join(', ')} FROM t`,
    ],
    [
      'ten text columns joined and cleaned',
      `SELECT lower(trim(regexp_replace(concat_ws(' | ', ${times(10, (i) => `c${i}`)}), ' +', ' ', 'g'))) FROM t`,
    ],
    [
      'a filtered list comprehension over a group',
      'SELECT [round(x, 2) for x in list(value) if x > 1] FROM m GROUP BY sample_key',
    ],
    [
      'two lists multiplied',
      'SELECT list_sum(list_transform(list_zip(list(MgO), list(SiO2)), p -> p[1] * p[2])) FROM t',
    ],
    [
      'the papers of each laboratory, in one text',
      "SELECT string_agg(line, chr(10)) FROM (SELECT laboratory || ': ' || string_agg(DISTINCT publication, ', ') AS line FROM m GROUP BY laboratory)",
    ],
    [
      'rows as JSON',
      'SELECT to_json(list({name: name, MgO: MgO, Ni: Ni, lat: latitude, lon: longitude, type: sample_type, setting: tectonic_settings})) FROM t',
    ],
    [
      'rows as CSV',
      `SELECT string_agg(concat_ws(',', ${times(16, (i) => `c${i}`)}), chr(10)) FROM t`,
    ],
    [
      'a list built with a lambda and joined',
      "SELECT array_to_string(list_transform(list(DISTINCT publication), p -> '- ' || p), chr(10)) FROM m",
    ],
    ['3,000 numbers in IN', `SELECT 1 FROM t WHERE n IN (${times(3_000, (i) => `${i}`)})`],
    [
      'a path that grows by a step in each round',
      "WITH RECURSIVE p(d, path) AS (SELECT 1, 'a' UNION ALL SELECT d + 1, path || ' > ' || d FROM p WHERE d < 9) SELECT * FROM p",
    ],
    [
      'a pivot of ten variables',
      `SELECT * FROM m PIVOT (avg(value) FOR variable IN (${OXIDES.map((oxide) => `'${oxide}'`).join(', ')}))`,
    ],
    [
      'three tables side by side',
      'SELECT * FROM t a JOIN t b USING (sample_key) JOIN t c USING (sample_key)',
    ],
    [
      '60 nested CASEs',
      `SELECT ${nest(60, (inner) => `CASE WHEN MgO > 1 THEN ${inner} ELSE 'x' END`, "'y'")} FROM t`,
    ],
    ['two names compared', 'SELECT a.name FROM t a, t b WHERE levenshtein(a.name, b.name) < 3'],
    ['DESCRIBE', 'DESCRIBE t'],
    ['SUMMARIZE', 'SUMMARIZE t'],
  ])('lets %s through', async (_what, sql) => {
    expect(await check(sql)).toBeUndefined();
  });
});
