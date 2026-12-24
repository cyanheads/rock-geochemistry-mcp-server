/**
 * @fileoverview Statistics over reduced analyses, and the facts about them that notices report.
 * Pure. Every function leaves out values set aside and measurements that repeat an earlier analysis.
 * @module services/measurements/statistics
 */

import type { DatabaseId, Measurement, PerUnit, ReducedAnalysis } from '../types.js';
import { type AttributedValue, attributeValues } from './counted-values.js';
import { compareText, rankByCount } from './order.js';
import { ppmPerUnit, roundNoise } from './values.js';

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

/** The values that make one row. */
interface Cell {
  readonly analyses: Map<string, ReducedAnalysis>;
  readonly database: DatabaseId;
  /** Undefined without a grouping. */
  readonly group: string | null | undefined;
  /** IDs of the analyses by method code. */
  readonly methods: Map<string, Set<string>>;
  readonly publications: Set<number>;
  /** IDs of the reprints left out. */
  readonly reprinted: Set<string>;
  readonly substance: string;
  readonly unit: string;
  /** By sample key. */
  readonly values: Map<string, number[]>;
  readonly variable: string;
}

/** The entry of a map, made on first use. */
function getOrAdd<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let entry = map.get(key);
  if (entry === undefined) {
    entry = make();
    map.set(key, entry);
  }
  return entry;
}

function addToCell(cell: Cell, { analysis, measurement, recordedIn }: AttributedValue): void {
  const { analysisId, sample } = analysis;
  getOrAdd(cell.values, sample.key, () => []).push(measurement.value);
  cell.analyses.set(analysisId, analysis);
  if (recordedIn.publication) cell.publications.add(recordedIn.publication.citationNumber);
  if (measurement.method !== undefined) {
    getOrAdd(cell.methods, measurement.method, () => new Set()).add(analysisId);
  }
}

/** One analysis's variable in one unit, which is what a reprint repeats. */
function occurrenceKey({ analysis, measurement }: AttributedValue): string {
  return JSON.stringify([analysis.analysisId, measurement.variable, measurement.unit]);
}

function toCells(
  analyses: readonly ReducedAnalysis[],
  { grouping, variables }: StatisticsOptions,
): Cell[] {
  const { counted, repeated } = attributeValues(analyses, variables);
  const cells = new Map<string, Cell>();
  const cellsByOccurrence = new Map<string, Set<Cell>>();
  for (const value of counted) {
    const { database, substance } = value.analysis;
    const { unit, variable } = value.measurement;
    const groups = grouping
      ? new Set(grouping.groupsOf(value.recordedIn, value.measurement))
      : [undefined];
    for (const group of groups) {
      const key = JSON.stringify([variable, database, substance, unit, group]);
      const cell = getOrAdd(
        cells,
        key,
        (): Cell => ({
          analyses: new Map(),
          database,
          group,
          methods: new Map(),
          publications: new Set(),
          reprinted: new Set(),
          substance,
          unit,
          values: new Map(),
          variable,
        }),
      );
      addToCell(cell, value);
      getOrAdd(cellsByOccurrence, occurrenceKey(value), () => new Set()).add(cell);
    }
  }
  // A reprint is counted wherever the value it repeats is, so in its original's groups.
  for (const value of repeated) {
    for (const cell of cellsByOccurrence.get(occurrenceKey(value)) ?? []) {
      cell.reprinted.add(value.recordedIn.analysisId);
    }
  }
  return [...cells.values()];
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
  const { analyses, database, group, methods, publications, reprinted, substance, unit, variable } =
    cell;
  const bySample = [...cell.values.values()];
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
    nReprinted: reprinted.size,
    nAverages: [...analyses.values()].filter(({ isAverage }) => isAverage === true).length,
    nZero: values.filter((value) => value === 0).length,
    methods: rankByCount(methods.entries().map(([code, ids]) => [code, ids.size] as const)).map(
      ([code, count]) => ({ code, analyses: count }),
    ),
  };
}

/** Orders the groups of one variable: as given, else by samples. Groups that weren't given go last. */
function groupComparison(cells: readonly Cell[], order: readonly string[] = []) {
  const samples = new Map<string, Set<string>>();
  const keyOf = ({ group, variable }: Cell) => JSON.stringify([variable, group]);
  for (const cell of cells) {
    const keys = getOrAdd(samples, keyOf(cell), () => new Set());
    for (const sample of cell.values.keys()) keys.add(sample);
  }
  const position = new Map(order.map((group, index) => [group, index]));
  const positionOf = ({ group }: Cell) => position.get(group ?? '') ?? order.length;
  const samplesIn = (cell: Cell) => samples.get(keyOf(cell))?.size ?? 0;
  return (a: Cell, b: Cell) =>
    positionOf(a) - positionOf(b) ||
    samplesIn(b) - samplesIn(a) ||
    compareText(a.group ?? '', b.group ?? '');
}

/**
 * Computes every row, ordered by variable as given, then group, then substance and unit by `n`.
 * `per: 'sample'` takes the median of each sample's values first; a sample in two groups has a value
 * in each.
 */
export function summarize(
  analyses: readonly ReducedAnalysis[],
  options: StatisticsOptions,
): StatisticRow[] {
  const cells = toCells(analyses, options);
  const variableIndex = new Map(options.variables.map((variable, index) => [variable, index]));
  const indexOf = ({ variable }: Cell) => variableIndex.get(variable) ?? 0;
  const compareGroups = groupComparison(cells, options.grouping?.order);
  return cells
    .map((cell) => ({ cell, row: toRow(cell, options) }))
    .sort(
      (a, b) =>
        indexOf(a.cell) - indexOf(b.cell) ||
        compareGroups(a.cell, b.cell) ||
        b.row.n - a.row.n ||
        compareText(a.row.database, b.row.database) ||
        compareText(a.row.substance, b.row.substance) ||
        compareText(a.row.unit, b.row.unit),
    )
    .map(({ row }) => row);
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
  // A zero is as likely in one unit as in another.
  const sized = values.flatMap(({ analysis: { substance }, measurement }) => {
    const { reportedUnit = '', value } = measurement;
    const size = ppmPerUnit(reportedUnit);
    return size !== undefined && value > 0
      ? [{ size, substance, unit: reportedUnit.trim(), value }]
      : [];
  });
  return [...Map.groupBy(sized, ({ substance }) => substance)].flatMap(([substance, own]) => {
    const [usual, ...others] = [...Map.groupBy(own, ({ size }) => size).values()]
      .map((group) => {
        const units = new Map<string, number>();
        for (const { unit } of group) units.set(unit, (units.get(unit) ?? 0) + 1);
        return {
          count: group.length,
          median: median(group.map(({ value }) => value)),
          unit: rankByCount(units)
            .map(([unit]) => unit)
            .join(' or '),
        };
      })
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
  const units = new Map<string, number>();
  const byRecord = new Map<string, Set<number>>();
  for (const { measurement, recordedIn } of values) {
    const { unit, value } = measurement;
    units.set(unit, (units.get(unit) ?? 0) + 1);
    getOrAdd(byRecord, JSON.stringify([recordedIn.analysisId, unit]), () => new Set()).add(value);
  }
  const withSeveral = [...byRecord].filter(([, different]) => different.size > 1);
  return {
    variable,
    aboveWhole: values.filter(
      ({ measurement: { unit, value } }) => value > (WHOLE.get(unit) ?? Number.POSITIVE_INFINITY),
    ).length,
    calculated: values.filter(({ measurement }) => measurement.method === CALCULATED).length,
    unequalRepeats: withSeveral.length,
    units: rankByCount(units).map(([unit]) => unit),
    unlikelyUnits: findUnlikelyUnits(values),
    zeros: values.filter(({ measurement }) => measurement.value === 0).length,
  };
}

/** Counts what the notices report. */
export function describeAnalyses(
  analyses: readonly ReducedAnalysis[],
  variables: readonly string[],
): AnalysisFacts {
  const { counted, repeated } = attributeValues(analyses, variables);
  const used = [...new Set(counted.map(({ analysis }) => analysis))];
  const byVariable = Map.groupBy(counted, ({ measurement }) => measurement.variable);
  return {
    averages: used.filter(({ isAverage }) => isAverage === true).length,
    reprinted: new Set(repeated.map(({ recordedIn }) => recordedIn)).size,
    variables: variables.map((variable) =>
      describeVariable(variable, byVariable.get(variable) ?? []),
    ),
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
