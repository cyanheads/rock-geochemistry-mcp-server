/**
 * @fileoverview Puts variables side by side, one row per sample or per analysis. Pure. Values set
 * aside are left out, and so are values that repeat an earlier analysis.
 * @module services/measurements/sample-rows
 */

import { PATH_SEPARATOR } from '../resolved-query.js';
import type {
  DatabaseId,
  GeoFeature,
  PerUnit,
  PublicationRef,
  ReducedAnalysis,
  ResolvedVariable,
} from '../types.js';
import { type AttributedValue, attributeValues } from './counted-values.js';
import { compareText, rankByCount } from './order.js';
import { median } from './statistics.js';

/** A variable that was asked for, and what else answers the same input. */
export type TableVariable = Pick<ResolvedVariable, 'alternatives' | 'id'>;

/** One variable of one row. */
export interface RowValue {
  readonly max: number;
  readonly min: number;
  /** Values behind `value`. */
  readonly n: number;
  readonly unit: string;
  /** The value, or the median when there are several. */
  readonly value: number;
  /** `ResolvedVariable.id`. */
  readonly variable: string;
}

interface RowBase {
  readonly database: DatabaseId;
  readonly features: readonly GeoFeature[];
  readonly geologicAge?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  /** Method codes behind the row's values, without repeats. */
  readonly methods: readonly string[];
  /** An analysis and its reprints are one. */
  readonly nAnalyses: number;
  /** In a sample row, the name most of its analyses use. In an analysis row, that paper's name. */
  readonly name?: string;
  readonly parent?: string;
  readonly sampleId?: string;
  readonly sampleKey: string;
  /** Classification path joined with ` > `. */
  readonly sampleType?: string;
  readonly substance: string;
  readonly tectonicSettings: readonly string[];
  /** In the order the variables were asked for. Variables without a value are missing, never zero. */
  readonly values: readonly RowValue[];
}

/** One row of the table. */
export type SampleRow = RowBase &
  (
    | { readonly nPublications: number; readonly per: 'sample' }
    | {
        readonly analysisId: string;
        /** Comment on the analysis, which on some says how the sample was dissolved. */
        readonly comment?: string;
        readonly isAverage?: boolean;
        /** Laboratories behind the row's values, joined with ` | ` when there are several. */
        readonly laboratory?: string;
        /** Upstream name of the material. */
        readonly material?: string;
        readonly per: 'analysis';
        readonly publication?: PublicationRef;
      }
  );

/** The table and its totals. */
export interface SampleTable {
  /**
   * Every row, ordered by number of variables present, then `sampleKey`, `substance`, and
   * `analysisId`. With `requireAll`, only those with every variable.
   */
  readonly rows: readonly SampleRow[];
  /** Samples with a value, by variable and unit. Counted before `requireAll`. */
  readonly samplesPerVariable: readonly {
    readonly samples: number;
    readonly unit: string;
    readonly variable: string;
  }[];
  /** Samples with every variable in one substance, whether or not one analysis holds them all. */
  readonly samplesWithAll: number;
  /** Values behind `rows`, before medians. */
  readonly totalMeasurements: number;
  /** Samples with any of the variables. Counted before `requireAll`. */
  readonly totalSamples: number;
}

/** One variable in one unit: a column of the table. */
type ValueColumn = SampleTable['samplesPerVariable'][number];

/** Distinct texts, in the order first seen. Absent ones are left out. */
function distinct(texts: readonly (string | undefined)[]): string[] {
  return [...new Set(texts)].filter((text) => text !== undefined);
}

/** The text given most often, equal counts by name. */
function mostCommon(texts: readonly (string | undefined)[]): string | undefined {
  const counts = new Map<string, number>();
  for (const text of texts) {
    if (text !== undefined) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return rankByCount(counts)[0]?.[0];
}

function samplesOf(values: readonly AttributedValue[]): Set<string> {
  return new Set(values.map(({ analysis }) => analysis.sample.key));
}

/** The columns that hold values, by variable as given, then the unit most samples have. */
function toColumns(
  values: readonly AttributedValue[],
  variables: readonly string[],
): ValueColumn[] {
  const byVariable = Map.groupBy(values, ({ measurement }) => measurement.variable);
  return variables.flatMap((variable) => {
    const byUnit = Map.groupBy(
      byVariable.get(variable) ?? [],
      ({ measurement }) => measurement.unit,
    );
    const counts = [...byUnit].map(([unit, inUnit]) => [unit, samplesOf(inUnit).size] as const);
    return rankByCount(counts).map(([unit, samples]) => ({ variable, unit, samples }));
  });
}

function toRowValues(
  values: readonly AttributedValue[],
  columns: readonly ValueColumn[],
): RowValue[] {
  return columns.flatMap(({ unit, variable }) => {
    const numbers = values
      .map(({ measurement }) => measurement)
      .filter((measurement) => measurement.variable === variable && measurement.unit === unit)
      .map(({ value }) => value);
    if (numbers.length === 0) return [];
    return [
      {
        variable,
        unit,
        value: median(numbers),
        n: numbers.length,
        min: Math.min(...numbers),
        max: Math.max(...numbers),
      },
    ];
  });
}

/** What the row's analyses say about their one sample. */
function describeSample(analyses: readonly ReducedAnalysis[]) {
  const samples = analyses.map(({ sample }) => sample);
  const features = new Map(
    samples
      .flatMap((sample) => sample.features)
      .map((feature) => [JSON.stringify([feature.type, feature.name]), feature]),
  );
  const geologicAge = mostCommon(samples.map((sample) => sample.geologicAge));
  const name = mostCommon(samples.map((sample) => sample.name));
  const parent = mostCommon(samples.map((sample) => sample.parent));
  const sampleType = mostCommon(
    samples.map(({ typePath }) => typePath.join(PATH_SEPARATOR) || undefined),
  );
  const located = samples.find(
    ({ latitude, longitude }) => latitude !== undefined && longitude !== undefined,
  );
  return {
    features: [...features.values()],
    tectonicSettings: distinct(samples.flatMap((sample) => sample.tectonicSettings)),
    ...(geologicAge !== undefined && { geologicAge }),
    ...(name !== undefined && { name }),
    ...(parent !== undefined && { parent }),
    ...(sampleType !== undefined && { sampleType }),
    ...(located?.latitude !== undefined && { latitude: located.latitude }),
    ...(located?.longitude !== undefined && { longitude: located.longitude }),
  };
}

function toRow(
  values: readonly [AttributedValue, ...AttributedValue[]],
  columns: readonly ValueColumn[],
  per: PerUnit,
): SampleRow {
  const [{ analysis }] = values;
  const analyses = [...new Set(values.map((value) => value.analysis))];
  const base: RowBase = {
    database: analysis.database,
    sampleKey: analysis.sample.key,
    ...(analysis.sample.id !== undefined && { sampleId: analysis.sample.id }),
    ...describeSample(analyses),
    substance: analysis.substance,
    nAnalyses: analyses.length,
    methods: distinct(values.map(({ measurement }) => measurement.method)),
    values: toRowValues(values, columns),
  };
  if (per === 'sample') {
    const papers = new Set(values.map(({ recordedIn }) => recordedIn.publication?.citationNumber));
    papers.delete(undefined);
    return { ...base, per, nPublications: papers.size };
  }
  const { analysisId, comment, isAverage, publication, recordedMaterial } = analysis;
  const laboratories = distinct(values.map(({ measurement }) => measurement.laboratory));
  return {
    ...base,
    per,
    analysisId,
    ...(comment !== undefined && { comment }),
    ...(isAverage !== undefined && { isAverage }),
    ...(laboratories.length > 0 && { laboratory: laboratories.join(' | ') }),
    ...(recordedMaterial !== undefined && { material: recordedMaterial }),
    ...(publication !== undefined && { publication }),
  };
}

/** How many of the variables have a value, their own or that of an alternative. */
function countAnswered(
  variables: readonly TableVariable[],
  values: readonly { readonly variable: string }[],
): number {
  const present = new Set(values.map(({ variable }) => variable));
  return variables.filter(({ alternatives = [], id }) =>
    [id, ...alternatives].some((code) => present.has(code)),
  ).length;
}

/**
 * Builds the table. A sample row merges a sample's analyses of one substance; its values are medians
 * and can come from different papers. An analysis row keeps values measured together. A reprint has no
 * row of its own: the variables only it holds join its original's row.
 *
 * @param options - `variables` in the order wanted. `requireAll` keeps the rows where each has a value
 * of its own or of an alternative.
 */
export function buildSampleTable(
  analyses: readonly ReducedAnalysis[],
  options: {
    readonly per: PerUnit;
    readonly requireAll: boolean;
    readonly variables: readonly TableVariable[];
  },
): SampleTable {
  const { per, requireAll, variables } = options;
  const ids = variables.map(({ id }) => id);
  const { counted } = attributeValues(analyses, ids);
  const columns = toColumns(counted, ids);
  const bySample = Map.groupBy(counted, ({ analysis }) =>
    JSON.stringify([analysis.sample.key, analysis.substance]),
  );
  const byRow =
    per === 'sample' ? bySample : Map.groupBy(counted, ({ analysis }) => analysis.analysisId);

  const rows = [...byRow.values()]
    .map((values) => {
      const row = toRow(values as [AttributedValue, ...AttributedValue[]], columns, per);
      return { row, present: countAnswered(variables, row.values) };
    })
    .filter(({ present }) => !requireAll || present === variables.length)
    .sort(
      (a, b) =>
        b.present - a.present ||
        compareText(a.row.sampleKey, b.row.sampleKey) ||
        compareText(a.row.substance, b.row.substance) ||
        (a.row.per === 'analysis' && b.row.per === 'analysis'
          ? compareText(a.row.analysisId, b.row.analysisId)
          : 0),
    )
    .map(({ row }) => row);
  const withAll = [...bySample.values()].filter((values) => {
    const measurements = values.map(({ measurement }) => measurement);
    return countAnswered(variables, measurements) === variables.length;
  });
  return {
    rows,
    samplesPerVariable: columns,
    samplesWithAll: samplesOf(withAll.flat()).size,
    totalMeasurements: rows.flatMap(({ values }) => values).reduce((total, { n }) => total + n, 0),
    totalSamples: samplesOf(counted).size,
  };
}
