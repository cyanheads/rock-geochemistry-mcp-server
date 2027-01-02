/**
 * @fileoverview Names of the value columns: what a code, a clash, and a second unit become, and that
 * DuckDB reads every name without quotes as the column it was made for.
 * @module tests/services/canvas/column-names
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { type DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nameSeries, type ValueSeries } from '@/services/canvas/column-names.js';
import { rowsContents } from '@/services/canvas/staged-tables.js';
import type { ResolvedVariable } from '@/services/types.js';
import { variable } from '../../helpers/builders.js';
import { openCanvas, type TestCanvas } from '../../helpers/canvas.js';
import { recorded } from '../../helpers/recorded.js';

const SUFFIXES = ['', '_n', '_min', '_max'];

/** Each variable in one unit. */
function each(variables: readonly ResolvedVariable[], unit = 'ppm'): ValueSeries[] {
  return variables.map((entry) => ({ unit, variable: entry }));
}

function names(series: readonly ValueSeries[], fixed: readonly string[] = []): string[] {
  return nameSeries(series, fixed).map(({ name }) => name);
}

/** The columns that stand beside the values, by kind of table. */
const FIXED = Object.fromEntries(
  (['sample', 'analysis'] as const).map((per) => [
    per,
    rowsContents({ per, rows: [], variables: [] }).columns.map(({ name }) => name),
  ]),
) as Record<'analysis' | 'sample', string[]>;

let engine: TestCanvas;
let canvas: CanvasInstance;

beforeAll(async () => {
  engine = openCanvas();
  canvas = await engine.canvas.acquire(undefined, createMockContext());
});

afterAll(() => engine.close());

let tables = 0;

/**
 * Puts a different number in every column a set of names stands for, then reads each column by its
 * bare name, in a list and in a condition. A name that DuckDB takes for a keyword fails, and one it
 * takes for a function or another column gives another number.
 */
async function expectReadable(series: readonly string[], fixed: readonly string[] = []) {
  const columns = series.flatMap((name) => SUFFIXES.map((suffix) => `${name}${suffix}`));
  const all = [...fixed, ...columns];
  // DuckDB compares names without case.
  expect(new Set(all.map((name) => name.toLowerCase())).size).toBe(all.length);
  for (const column of columns) {
    expect(column).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
    expect(column.length).toBeLessThanOrEqual(63);
  }
  tables += 1;
  const table = `names_${tables}`;
  await canvas.registerTable(
    table,
    [Object.fromEntries(all.map((name, index) => [name, index + 0.5]))],
    { schema: all.map((name) => ({ name, type: 'DOUBLE' })) },
  );
  const { rows } = await canvas.query(
    `SELECT ${columns.join(', ')} FROM ${table} WHERE ${columns.map((name) => `${name} IS NOT NULL`).join(' AND ')}`,
  );
  expect(rows).toHaveLength(1);
  expect(Object.values(rows[0] ?? {})).toEqual(
    columns.map((_, index) => fixed.length + index + 0.5),
  );
}

describe('a code on its own', () => {
  it.each([
    ['MgO', 'MgO'],
    ['Co', 'Co'],
    ['CO', 'CO'],
    ['Sr87_Sr86', 'Sr87_Sr86'],
    ['Sr87_Sr86(I)', 'Sr87_Sr86_I_'],
    ['He3_He4(R/Ra)', 'He3_He4_R_Ra_'],
    ["CAP_DELTA'_Ca44(I)", 'CAP_DELTAprime_Ca44_I_'],
    ["DELTA'_O17", 'DELTAprime_O17'],
    ['DELTA\u2032_O17', 'DELTAprime_O17'],
    ['DELTA_O17', 'DELTA_O17'],
    ['FO[EM]', 'FO_EM_'],
    ['CALCIO-OLIVINE ', 'CALCIO_OLIVINE_'],
  ])('%s becomes %s', (code, name) => {
    expect(names(each([variable(code)]))).toEqual([name]);
  });

  it('gets a start SQL allows when it begins with a digit', async () => {
    const [name = ''] = names(each([variable('87Sr/86Sr')]));
    expect(name).toContain('87Sr_86Sr');
    await expectReadable([name]);
  });
});

describe('a clash', () => {
  const CO = variable('CO', 'VO');
  const COBALT = variable('Co', 'TE');

  it('gives cobalt and carbon monoxide both their group', () => {
    expect(names(each([COBALT, CO]))).toEqual(['Co__TE', 'CO__VO']);
    expect(names(each([CO, variable('MgO'), COBALT]))).toEqual(['CO__VO', 'MgO', 'Co__TE']);
  });

  it.each([
    ['As', 'As__TE'],
    ['In', 'In__TE'],
  ])('with an SQL keyword gives %s its group', (code, name) => {
    expect(names(each([variable(code, 'TE')]))).toEqual([name]);
    // Both databases have the two under MAJ as well, and don't agree on the order.
    const filedAs = (...groups: [string, string]) => variable(code, 'TE', { groups });
    expect(names(each([filedAs('MAJ', 'TE')]))).toEqual([name]);
    expect(names(each([filedAs('TE', 'MAJ')]))).toEqual([name]);
    // The caller asked for the values under one group.
    expect(names(each([variable(code, 'MAJ')]))).toEqual([`${code}__MAJ`]);
  });

  it('with a fixed column gives a code its group, whatever the case', () => {
    expect(names(each([variable('YEAR', 'AGE')]), FIXED.analysis)).toEqual(['YEAR__AGE']);
    expect(names(each([variable('Name', 'VO')]), FIXED.sample)).toEqual(['Name__VO']);
    // It is no clash in a table without that column.
    expect(names(each([variable('YEAR', 'AGE')]), FIXED.sample)).toEqual(['YEAR']);
    // Issue #40 and #41 fixed columns are reserved automatically.
    expect(names(each([variable('BIBCODE', 'TE')]), FIXED.analysis)).toEqual(['BIBCODE__TE']);
    expect(names(each([variable('BIBCODE', 'TE')]), FIXED.sample)).toEqual(['BIBCODE']);
    for (const fixedName of ['SAMPLE_COMMENT', 'TEPHRA', 'VOLCANO', 'VOLCANO_NUMBER']) {
      expect(names(each([variable(fixedName, 'TE')]), FIXED.sample)).toEqual([`${fixedName}__TE`]);
      expect(names(each([variable(fixedName, 'TE')]), FIXED.analysis)).toEqual([
        `${fixedName}__TE`,
      ]);
    }
  });

  it('gives one code in two groups both groups', () => {
    const endMember = variable('OLIVINE', 'EM', { id: 'EM:OLIVINE' });
    const mode = variable('OLIVINE', 'MODE', { id: 'MODE:OLIVINE' });
    expect(names(each([endMember, mode]))).toEqual(['OLIVINE__EM', 'OLIVINE__MODE']);
  });

  it('counts the columns beside a value too', async () => {
    // The count of `X` would be `X_n`, which is also a code here.
    const found = names(each([variable('X', 'TE'), variable('X_n', 'VO')]));
    expect(found).toEqual(['X__TE', 'X_n__VO']);
    await expectReadable(found);
  });

  it('that the group does not settle gets a number', async () => {
    const found = names(each([variable('Sr(I)', 'IR'), variable('Sr[I]', 'IR')]));
    expect(found[0]).toMatch(/^Sr_I_.*IR$/);
    expect(found[1]).toMatch(/^Sr_I_.*IR.*\d$/);
    await expectReadable(found);
  });
});

describe('units', () => {
  const LANTHANUM = variable('La', 'REE');

  it('mark every unit but the first', () => {
    const series = ['ppm', 'ng', 'wt%'].map((unit) => ({ unit, variable: LANTHANUM }));
    expect(names(series)).toEqual(['La', 'La__ng', 'La__wtpct']);
  });

  it.each([
    ['µg/g', 'La__ug_g'],
    ['μg/g', 'La__ug_g'],
    ['wt%', 'La__wtpct'],
  ])('write %s as in %s', (unit, name) => {
    const series = [
      { unit: 'ppm', variable: LANTHANUM },
      { unit, variable: LANTHANUM },
    ];
    expect(names(series)).toEqual(['La', name]);
  });

  it('come after the group in a clash', () => {
    const cobalt = variable('Co', 'TE');
    const series = [
      { unit: 'ppm', variable: cobalt },
      { unit: 'ng', variable: cobalt },
      { unit: 'wt%', variable: variable('CO', 'VO') },
    ];
    expect(names(series)).toEqual(['Co__TE', 'Co__TE__ng', 'CO__VO']);
  });

  it('that look alike without their signs get numbers', async () => {
    const series = ['ppm', '‰', '°', 'ε'].map((unit) => ({ unit, variable: LANTHANUM }));
    const found = names(series);
    expect(found[0]).toBe('La');
    await expectReadable(found);
  });

  it('are absent from a variable without a value, which keeps its name', () => {
    expect(nameSeries([{ variable: LANTHANUM }], [])).toEqual([
      { name: 'La', variable: LANTHANUM },
    ]);
  });
});

it('keeps the series in order and as they were', () => {
  const series = each([variable('MgO'), variable('La', 'REE'), variable('Sr87_Sr86', 'IR')]);
  expect(nameSeries(series, FIXED.sample)).toEqual(
    series.map((entry) => ({ ...entry, name: entry.variable.code })),
  );
});

it('keeps a name and its suffixes within 63 characters', async () => {
  const long = 'CAP_DELTA_'.repeat(9);
  const found = names([
    ...['ppm', `per ${'mille '.repeat(12)}`].map((unit) => ({ unit, variable: variable(long) })),
    { unit: 'ppm', variable: variable(`${long}2`) },
  ]);
  await expectReadable(found);
});

describe('a code that is one of DuckDB’s keywords', () => {
  let instance: DuckDBInstance;
  let connection: DuckDBConnection;
  /** What each keyword is named, alone in its call. */
  let found: string[];

  beforeAll(async () => {
    instance = await DuckDBInstance.create(':memory:');
    connection = await instance.connect();
    const reader = await connection.runAndReadAll('SELECT keyword_name FROM duckdb_keywords()');
    const keywords = [...new Set(reader.getRows().map(([keyword]) => String(keyword)))];
    expect(keywords.length).toBeGreaterThan(400);
    expect(keywords).toEqual(expect.arrayContaining(['as', 'in', 'select', 'all', 'glob']));
    found = keywords.flatMap((keyword) => names(each([variable(keyword, 'TE')]), FIXED.sample));
  });

  afterAll(() => {
    connection.closeSync();
    instance.closeSync();
  });

  it('is read without quotes', async () => {
    const columns = found.flatMap((name) => SUFFIXES.map((suffix) => `${name}${suffix}`));
    await connection.run(
      `CREATE TABLE t AS SELECT ${columns.map((name, index) => `${index} AS "${name}"`).join(', ')}`,
    );
    const reader = await connection.runAndReadAll(
      `SELECT ${columns.join(', ')} FROM t WHERE ${columns.map((name) => `${name} IS NOT NULL`).join(' AND ')}`,
    );
    expect(reader.getRows()).toEqual([columns.map((_, index) => index)]);
  });

  it('gets a name the canvas stages', async () => {
    // The canvas refuses some names itself, and a refused name fails the whole table.
    const row = Object.fromEntries(found.map((name) => [name, 1]));
    const schema = found.map((name) => ({ name, type: 'DOUBLE' as const }));
    await expect(canvas.registerTable('keywords', [row], { schema })).resolves.toMatchObject({
      rowCount: 1,
    });
  });
});

describe('without quotes DuckDB reads', () => {
  describe.each(['petdb', 'astromat'])('every code recorded in %s', (database) => {
    const variables = recorded(`${database}-vocabularies-variables`).data.flatMap(
      ({ name: group, subValues }) =>
        (subValues as { name: string }[]).map(({ name: code }) =>
          variable(code, group as string, { id: `${group}:${code}` }),
        ),
    );

    it.each(['sample', 'analysis'] as const)('in one %s table', async (per) => {
      expect(variables.length).toBeGreaterThanOrEqual(40);
      await expectReadable(names(each(variables), FIXED[per]), FIXED[per]);
    });

    it('on its own', async () => {
      const alone = variables.flatMap((entry) => names(each([entry]), FIXED.analysis));
      // Two codes that differ in case alone get one name here, and a table holds it once.
      const once = new Map(alone.map((name) => [name.toLowerCase(), name]));
      await expectReadable([...once.values()], FIXED.analysis);
    });
  });
});
