/**
 * @fileoverview Statistics over the attributed values of a set of analyses, and the facts about them
 * that notices report. Values set aside and measurements that repeat an earlier analysis are left out.
 * The results depend on the input alone. A long computation takes turns with other work.
 * @module services/measurements/statistics
 */

import type { DatabaseId, Measurement, PerUnit, ReducedAnalysis } from '../types.js';
import type { AttributedValue, AttributedValues } from './counted-values.js';
import { compareText, countEach, getOrAdd, rankByCount } from './order.js';
import { createTurns, type Turns } from './turns.js';
import { isMassFraction, ppmPerUnit, roundNoise } from './values.js';

/** How to split rows beyond variable, database, substance, and unit. */
export interface Grouping {
  /**
   * The groups a measurement falls in. Several when groups overlap; `[null]` when the record lacks
   * the field; `[]` to leave the measurement out, as for a term the caller didn't name.
   *
   * `recordedIn` is the record that holds the value. For a value only a reprint has, that is the
   * reprint, with its own paper and year.
   */
  readonly groupsOf: (
    recordedIn: ReducedAnalysis,
    measurement: Measurement,
  ) => readonly (string | null)[];
  /** Groups in the caller's order. Without it, the group with most samples comes first. */
  readonly order?: readonly string[];
}

/** What to compute. */
export interface StatisticsOptions {
  readonly grouping?: Grouping;
  readonly per: PerUnit;
  /** True for a sampled scan, which adds the standard error. */
  readonly sampled: boolean;
  /** Variable IDs in the order rows are wanted. Other variables are left out. */
  readonly variables: readonly string[];
}

/** One statistic row. Percentiles interpolate linearly between order statistics (type 7). */
export interface StatisticRow {
  readonly database: DatabaseId;
  /** Absent without a grouping; null for records that lack the grouped field. */
  readonly group?: string | null;
  readonly max: number;
  readonly mean: number;
  readonly median: number;
  /** By number of analyses, most first. Values without a method aren't counted. */
  readonly methods: readonly { readonly analyses: number; readonly code: string }[];
  readonly min: number;
  /** Numbers the row is computed from: samples or values, by `per`. */
  readonly n: number;
  /** An analysis and its reprints are one. */
  readonly nAnalyses: number;
  /** Among `nAnalyses`, those recorded as averages. */
  readonly nAverages: number;
  readonly nPublications: number;
  /** Analyses left out because every value they have here is a reprint. */
  readonly nReprinted: number;
  readonly nSamples: number;
  /** Among the row's values, before sample medians, those equal to 0. */
  readonly nZero: number;
  readonly p5: number;
  readonly p25: number;
  readonly p75: number;
  readonly p95: number;
  readonly per: PerUnit;
  /** With n − 1. Absent when `n` is 1. */
  readonly sd?: number;
  /** `sd / √n`. Only for a sampled scan with an `sd`. */
  readonly standardError?: number;
  readonly substance: string;
  readonly unit: string;
  /** `ResolvedVariable.id`. */
  readonly variable: string;
}

/** The values that make one row, before anything is computed from them. */
export interface Cell {
  readonly database: DatabaseId;
  /** Undefined without a grouping. */
  readonly group: string | null | undefined;
  /** Reprints left out. Absent when there are none. */
  readonly reprinted?: ReadonlySet<ReducedAnalysis>;
  readonly substance: string;
  readonly unit: string;
  readonly values: readonly AttributedValue[];
  readonly variable: string;
}

/** A cell that values are still added to. */
interface OpenCell extends Cell {
  reprinted?: Set<ReducedAnalysis>;
  readonly values: AttributedValue[];
}

const newMap = () => new Map();
const newSet = () => new Set<never>();

/** The one group of a value when there is no grouping. */
const UNGROUPED = [undefined] as const;

/** Sorts values into cells. Returns the cells of each variable in the order they were first seen. */
async function toCells(
  { counted, repeated }: AttributedValues,
  grouping: Grouping | undefined,
  turns: Turns,
): Promise<ReadonlyMap<string, readonly Cell[]>> {
  const cells = new Map<string, OpenCell[]>();
  /** By variable, unit, substance, database, and last by group, of which there can be thousands. */
  const index = new Map<
    string,
    Map<string, Map<string, Map<DatabaseId, Map<Cell['group'], OpenCell>>>>
  >();
  /** By analysis and variable, for the analyses that have reprints. */
  const cellsOfOriginals = new Map<ReducedAnalysis, Map<string, Set<OpenCell>>>();
  for (const { analysis } of repeated) getOrAdd(cellsOfOriginals, analysis, newMap);
  for (const value of counted) {
    const { analysis, measurement, recordedIn } = value;
    const { database, substance } = analysis;
    const { unit, variable } = measurement;
    const byUnit = getOrAdd(index, variable, newMap);
    const byDatabase = getOrAdd(getOrAdd(byUnit, unit, newMap), substance, newMap);
    const byGroup = getOrAdd(byDatabase, database, newMap);
    const ofOriginal = cellsOfOriginals.get(analysis);
    const groups = grouping?.groupsOf(recordedIn, measurement) ?? UNGROUPED;
    for (const group of groups.length > 1 ? new Set(groups) : groups) {
      const cell = getOrAdd(byGroup, group, (): OpenCell => {
        const added = { database, group, substance, unit, values: [], variable };
        getOrAdd(cells, variable, () => []).push(added);
        return added;
      });
      cell.values.push(value);
      if (ofOriginal) getOrAdd(ofOriginal, variable, newSet).add(cell);
    }
    if (turns.isOver()) await turns.next();
  }
  // A reprint is counted wherever the value it repeats is, so in its original's groups.
  for (const { analysis, measurement, recordedIn } of repeated) {
    for (const cell of cellsOfOriginals.get(analysis)?.get(measurement.variable) ?? []) {
      if (cell.unit !== measurement.unit) continue;
      cell.reprinted ??= new Set();
      cell.reprinted.add(recordedIn);
    }
    if (turns.isOver()) await turns.next();
  }
  return cells;
}

/** Type 7: the order statistic at `(n - 1) * p`, interpolated between its neighbours. */
function quantile(ascending: readonly number[], p: number): number {
  const position = (ascending.length - 1) * p;
  const index = Math.floor(position);
  const fraction = position - index;
  const [below, above = below] = ascending.slice(index, index + 2);
  if (below === undefined || above === undefined) throw new Error('No values to summarize.');
  if (fraction === 0 || below === above) return below;
  return roundNoise(below + fraction * (above - below));
}

function describeNumbers(numbers: readonly number[]) {
  const ascending = numbers.toSorted((a, b) => a - b);
  const n = ascending.length;
  const mean = roundNoise(ascending.reduce((sum, value) => sum + value, 0) / n);
  const squares = ascending.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  return {
    n,
    median: quantile(ascending, 0.5),
    p5: quantile(ascending, 0.05),
    p25: quantile(ascending, 0.25),
    p75: quantile(ascending, 0.75),
    p95: quantile(ascending, 0.95),
    mean,
    min: quantile(ascending, 0),
    max: quantile(ascending, 1),
    ...(n > 1 && { sd: roundNoise(Math.sqrt(squares / (n - 1))) }),
  };
}

function toRow(cell: Cell, { per, sampled }: StatisticsOptions): StatisticRow {
  const { database, group, reprinted, substance, unit, variable } = cell;
  const analyses = new Set<ReducedAnalysis>();
  const methods = new Map<string, Set<ReducedAnalysis>>();
  const publications = new Set<number>();
  const valuesBySample = new Map<string, number[]>();
  for (const { analysis, measurement, recordedIn } of cell.values) {
    analyses.add(analysis);
    if (measurement.method !== undefined) {
      getOrAdd(methods, measurement.method, () => new Set()).add(analysis);
    }
    if (recordedIn.publication) publications.add(recordedIn.publication.citationNumber);
    getOrAdd(valuesBySample, analysis.sample.key, () => []).push(measurement.value);
  }
  const bySample = [...valuesBySample.values()];
  const values = bySample.flat();
  const numbers = describeNumbers(per === 'sample' ? bySample.map(median) : values);
  const { n, sd } = numbers;
  return {
    variable,
    database,
    substance,
    ...(group !== undefined && { group }),
    unit,
    per,
    ...numbers,
    ...(sampled && sd !== undefined && { standardError: roundNoise(sd / Math.sqrt(n)) }),
    nSamples: bySample.length,
    nAnalyses: analyses.size,
    nPublications: publications.size,
    nReprinted: reprinted?.size ?? 0,
    nAverages: [...analyses].filter(({ isAverage }) => isAverage === true).length,
    nZero: values.filter((value) => value === 0).length,
    methods: rankByCount(methods.entries().map(([code, by]) => [code, by.size] as const)).map(
      ([code, count]) => ({ code, analyses: count }),
    ),
  };
}

function countSamples(cells: readonly Cell[]): number {
  const samples = new Set<string>();
  for (const { values } of cells) {
    for (const { analysis } of values) samples.add(analysis.sample.key);
  }
  return samples.size;
}

/**
 * Orders the cells of one variable: groups as given, else by samples, then substance and unit by `n`.
 * Groups that weren't given go last.
 */
async function inOrder(
  cells: readonly Cell[],
  { grouping, per }: StatisticsOptions,
  turns: Turns,
): Promise<Cell[]> {
  const order = grouping?.order ?? [];
  const positions = new Map(order.map((group, index) => [group, index]));
  const byGroup = Map.groupBy(cells, ({ group }) => group);
  const samplesIn = new Map<Cell['group'], number>();
  for (const [group, own] of byGroup) {
    // Alone, a group has no other to come before.
    if (byGroup.size > 1) samplesIn.set(group, countSamples(own));
    if (turns.isOver(own.length)) await turns.next();
  }
  const ranked: { cell: Cell; n: number; position: number; samples: number }[] = [];
  for (const cell of cells) {
    ranked.push({
      cell,
      n: per === 'sample' ? countSamples([cell]) : cell.values.length,
      position: positions.get(cell.group ?? '') ?? order.length,
      samples: samplesIn.get(cell.group) ?? 0,
    });
    if (turns.isOver(cell.values.length)) await turns.next();
  }
  return ranked
    .sort(
      (a, b) =>
        a.position - b.position ||
        b.samples - a.samples ||
        compareText(a.cell.group ?? '', b.cell.group ?? '') ||
        b.n - a.n ||
        compareText(a.cell.database, b.cell.database) ||
        compareText(a.cell.substance, b.cell.substance) ||
        compareText(a.cell.unit, b.cell.unit),
    )
    .map(({ cell }) => cell);
}

/**
 * Sorts values into the cells of the rows, in the order of the rows: by variable as given, then group,
 * then substance and unit by `n`. Grouped by sample, a scan has hundreds of thousands, so compute only
 * the rows that are wanted from them, with {@link toRows}.
 *
 * @throws The signal's reason once the call is cancelled.
 */
export async function arrangeCells(
  values: AttributedValues,
  options: StatisticsOptions,
  signal?: AbortSignal,
): Promise<Cell[]> {
  const turns = createTurns(signal);
  const cells = await toCells(values, options.grouping, turns);
  const arranged: Cell[][] = [];
  for (const variable of options.variables) {
    arranged.push(await inOrder(cells.get(variable) ?? [], options, turns));
  }
  return arranged.flat();
}

/**
 * Computes the rows of some cells. `per: 'sample'` takes the median of each sample's values first; a
 * sample in two groups has a value in each.
 *
 * @param options - Those the cells were arranged with.
 * @throws The signal's reason once the call is cancelled.
 */
export async function toRows(
  cells: readonly Cell[],
  options: StatisticsOptions,
  signal?: AbortSignal,
): Promise<StatisticRow[]> {
  const turns = createTurns(signal);
  const rows: StatisticRow[] = [];
  for (const cell of cells) {
    rows.push(toRow(cell, options));
    if (turns.isOver(cell.values.length)) await turns.next();
  }
  return rows;
}

/** Computes every row, in the order of {@link arrangeCells}. */
export async function summarize(
  values: AttributedValues,
  options: StatisticsOptions,
  signal?: AbortSignal,
): Promise<StatisticRow[]> {
  return toRows(await arrangeCells(values, options, signal), options, signal);
}

/**
 * Values of one variable in one substance whose recorded unit may be wrong: their median is more than
 * 1,000 times away from that of the values recorded in the usual unit.
 */
export interface UnlikelyUnit {
  /** The values recorded in the unit that most values of the variable and substance have. */
  readonly comparedWith: { readonly count: number; readonly unit: string };
  readonly count: number;
  /** Whether they come out larger, once converted, than those they are compared with. */
  readonly isLarger: boolean;
  readonly substance: string;
  /** As recorded. Units of one size go together, joined with "or". */
  readonly unit: string;
}

/** Things about one variable's values that a reader should know. */
export interface VariableFacts {
  /** Values above 100 wt%, or the same in ppm. */
  readonly aboveWhole: number;
  /** Values worked out from others, as a melt corrected for lost olivine is. */
  readonly calculated: number;
  /** Analyses that hold more than one different value of the variable in one unit. */
  readonly unequalRepeats: number;
  /** Units present, most values first. */
  readonly units: readonly string[];
  /** Mass fractions only. Ages do span such a range. */
  readonly unlikelyUnits: readonly UnlikelyUnit[];
  readonly variable: string;
  readonly zeros: number;
}

/** Things about a set of analyses that a reader should know, for the notices of both value tools. */
export interface AnalysisFacts {
  /** Analyses recorded as averages, among those whose values are used. Reprints are left out. */
  readonly averages: number;
  /** Analyses that repeat a requested value of an earlier one. */
  readonly reprinted: number;
  /** One per requested variable, in the order given. */
  readonly variables: readonly VariableFacts[];
  /** Analyses whose sample key isn't a sample ID, among those whose values are used. */
  readonly withoutSampleId: number;
}

/** The method code of a value that wasn't measured. */
const CALCULATED = 'CALC';

/** The whole in each unit a mass fraction is reported in. */
const WHOLE = new Map([
  ['wt%', 100],
  ['ppm', 1e6],
]);

/**
 * How far apart the medians of two recorded units may lie. A wt% filed as ppm is off by 10,000, and
 * trace elements do differ by a few hundred between the rocks measured in ppb and those in ppm.
 */
const UNIT_TOLERANCE = 1_000;

/** Compares the values by the size of their recorded unit, within each substance. */
function findUnlikelyUnits(values: readonly AttributedValue[]): UnlikelyUnit[] {
  // A zero is as likely in one unit as in another, and non-mass-fraction codes keep raw mass units.
  const sized = values.flatMap(({ analysis: { substance }, measurement }) => {
    const { code, group, reportedUnit = '', value } = measurement;
    if (!isMassFraction(code, group)) return [];
    const size = ppmPerUnit(reportedUnit);
    return size !== undefined && value > 0
      ? [{ size, substance, unit: reportedUnit.trim(), value }]
      : [];
  });
  return [...Map.groupBy(sized, ({ substance }) => substance)].flatMap(([substance, own]) => {
    const bySize = Map.groupBy(own, ({ size }) => size);
    // One size alone has no other to be compared with.
    if (bySize.size === 1) return [];
    const [usual, ...others] = [...bySize.values()]
      .map((group) => ({
        count: group.length,
        median: median(group.map(({ value }) => value)),
        unit: rankByCount(countEach(group.map(({ unit }) => unit)))
          .map(([unit]) => unit)
          .join(' or '),
      }))
      .sort((a, b) => b.count - a.count || compareText(a.unit, b.unit));
    if (!usual) return [];
    return others.flatMap((other) => {
      const isLarger = other.median > usual.median;
      const [low, high] = isLarger ? [usual, other] : [other, usual];
      if (high.median <= UNIT_TOLERANCE * low.median) return [];
      const comparedWith = { count: usual.count, unit: usual.unit };
      return [{ comparedWith, count: other.count, isLarger, substance, unit: other.unit }];
    });
  });
}

function describeVariable(variable: string, values: readonly AttributedValue[]): VariableFacts {
  const units = countEach(values.map(({ measurement }) => measurement.unit));
  // The values of one record stand together. One that stands alone has nothing to differ from.
  const repeats = values.filter(
    ({ recordedIn }, index) =>
      recordedIn === values[index - 1]?.recordedIn || recordedIn === values[index + 1]?.recordedIn,
  );
  const byRecord = new Map<ReducedAnalysis, Map<string, Set<number>>>();
  for (const { measurement, recordedIn } of repeats) {
    const byUnit = getOrAdd(byRecord, recordedIn, newMap);
    getOrAdd(byUnit, measurement.unit, () => new Set()).add(measurement.value);
  }
  const withSeveral = [...byRecord.values()]
    .flatMap((byUnit) => [...byUnit.values()])
    .filter((different) => different.size > 1);
  return {
    variable,
    aboveWhole: values.filter(
      ({ measurement: { code, group, unit, value } }) =>
        isMassFraction(code, group) && value > (WHOLE.get(unit) ?? Number.POSITIVE_INFINITY),
    ).length,
    calculated: values.filter(({ measurement }) => measurement.method === CALCULATED).length,
    unequalRepeats: withSeveral.length,
    units: rankByCount(units).map(([unit]) => unit),
    unlikelyUnits: findUnlikelyUnits(values),
    zeros: values.filter(({ measurement }) => measurement.value === 0).length,
  };
}

/**
 * Counts what the notices report.
 *
 * @param variables - Those to give facts about. The other counts are over all the values.
 * @throws The signal's reason once the call is cancelled.
 */
export async function describeAnalyses(
  { counted, repeated }: AttributedValues,
  variables: readonly string[],
  signal?: AbortSignal,
): Promise<AnalysisFacts> {
  const turns = createTurns(signal);
  const used = [...new Set(counted.map(({ analysis }) => analysis))];
  const byVariable = Map.groupBy(counted, ({ measurement }) => measurement.variable);
  const facts: VariableFacts[] = [];
  for (const variable of variables) {
    const own = byVariable.get(variable) ?? [];
    facts.push(describeVariable(variable, own));
    if (turns.isOver(own.length)) await turns.next();
  }
  return {
    averages: used.filter(({ isAverage }) => isAverage === true).length,
    reprinted: new Set(repeated.map(({ recordedIn }) => recordedIn)).size,
    variables: facts,
    withoutSampleId: used.filter(({ sample }) => sample.keyedBy !== 'id').length,
  };
}

/** The median. The array may be in any order and isn't changed. @throws on an empty array. */
export function median(values: readonly number[]): number {
  return quantile(
    values.toSorted((a, b) => a - b),
    0.5,
  );
}
