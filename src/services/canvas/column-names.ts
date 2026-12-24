/**
 * @fileoverview Names the value columns of a staged table, so that every one can be written in SQL
 * without quotes. Pure.
 * @module services/canvas/column-names
 */

import type { ResolvedVariable } from '../types.js';

/** One variable in one unit. It fills four columns: the name, and the name with each suffix. */
export interface ValueSeries {
  /** Absent when no row has a value. */
  readonly unit?: string;
  readonly variable: ResolvedVariable;
}

/** A series and the name of its first column. */
export interface NamedSeries extends ValueSeries {
  readonly name: string;
}

/** The value's own column, then those beside it. */
const SUFFIXES = ['', '_n', '_min', '_max'] as const;

/** Leaves room for a number and a suffix within the 63 characters a canvas name may have. */
const MAX_NAME_LENGTH = 56;

/** Group and unit together. The rest is the code's. */
const MAX_QUALIFIER_LENGTH = 40;

/**
 * Words DuckDB 2.0 can't read as a bare column name: the `reserved` and `type_function` categories of
 * `duckdb_keywords()`, and `recursive`, which the canvas refuses. Arsenic (`As`) and
 * indium (`In`) are among them.
 */
const KEYWORDS =
  'all analyse analyze and anti any array as asc asof asymmetric at authorization binary both by case cast check collate collation column concurrently constraint create cross default deferrable desc describe distinct do else end except false fetch for foreign freeze from full glob group having ilike in initially inner intersect into is isnull join lambda lateral leading left like limit natural not notnull null offset on only or order outer overlaps pivot pivot_longer pivot_wider placing positional primary qualify recursive references returning right select semi show similar some summarize symmetric table tablesample then to trailing true union unique unpack unpivot using variadic verbose when where window with'.split(
    ' ',
  );

/**
 * Replaces what an unquoted name can't hold with `_`, one for each run. A prime is spelled out,
 * because `DELTA'_O17` and `DELTA_O17` are different quantities.
 */
function toIdentifier(text: string): string {
  const name = text.replace(/['\u2019\u2032]/g, 'prime').replace(/[^A-Za-z0-9]+/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
}

/** `wt%` becomes `wtpct` and `µg` becomes `ug`, since `_` would hide what tells units apart. */
function unitIdentifier(unit: string): string {
  return toIdentifier(unit.replaceAll('%', 'pct').replace(/[\u00b5\u03bc]/g, 'u'));
}

/** Every column a name stands for, in the lower case that DuckDB compares names in. */
function columnsOf(name: string): string[] {
  return SUFFIXES.map((suffix) => `${name}${suffix}`.toLowerCase());
}

/**
 * The group in a variable's name. An element filed under major and trace elements goes by the trace
 * group, so that its column has one name whichever order a database lists them in.
 */
function groupName({ groups }: ResolvedVariable): string {
  return toIdentifier(groups.includes('TE') ? 'TE' : groups[0]);
}

function qualify(code: string, qualifiers: readonly string[]): string {
  const suffix = qualifiers
    .map((qualifier) => `__${qualifier}`)
    .join('')
    .slice(0, MAX_QUALIFIER_LENGTH);
  return code.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix;
}

/**
 * Names each series: the variable's code, `Sr87_Sr86`. Codes that DuckDB can't tell apart, such as
 * `Co` and `CO`, all take their group, `Co__TE`, so that neither is read for the other. So does a code
 * equal to a fixed column or an SQL keyword, `As__TE`. A variable's second unit is added,
 * `La__ng`. A code never holds a double underscore, so one always starts a qualifier.
 *
 * @param series - A variable's units one after another, the one to go without a unit suffix first.
 * @param fixed - The table's other columns.
 * @returns The series in the same order, named.
 */
export function nameSeries(
  series: readonly ValueSeries[],
  fixed: readonly string[],
): NamedSeries[] {
  const reserved = new Set([...fixed, ...KEYWORDS]);
  const variables = new Set(series.map(({ variable }) => variable));
  const uses = new Map<string, number>();
  for (const { code } of variables) {
    for (const column of columnsOf(toIdentifier(code))) {
      uses.set(column, (uses.get(column) ?? 0) + 1);
    }
  }
  const clashes = (identifier: string) =>
    columnsOf(identifier).some((column) => reserved.has(column) || (uses.get(column) ?? 0) > 1);

  const taken = new Set(reserved);
  const named = new Set<ResolvedVariable>();
  return series.map((entry) => {
    const { unit, variable } = entry;
    const code = toIdentifier(variable.code);
    const base = qualify(code, [
      ...(clashes(code) ? [groupName(variable)] : []),
      ...(named.has(variable) && unit !== undefined ? [unitIdentifier(unit)] : []),
    ]);
    named.add(variable);
    let name = base;
    for (let number = 2; columnsOf(name).some((column) => taken.has(column)); number += 1) {
      name = `${base}_${number}`;
    }
    for (const column of columnsOf(name)) taken.add(column);
    return { ...entry, name };
  });
}
