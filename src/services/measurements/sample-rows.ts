/**
 * @fileoverview Puts variables side by side, one row per sample or per analysis. Values set aside are
 * left out, and so are values that repeat an earlier analysis. The result depends on the input alone. A
 * long computation takes turns with other work.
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
import type { AttributedValue, AttributedValues } from './counted-values.js';
import { compareText, countEach, distinct, getOrAdd, rankByCount } from './order.js';
import { median } from './statistics.js';
import { createTurns, type Turns } from './turns.js';

/** A variable that was asked for, and what else answers the same input. */
type TableVariable = Pick<ResolvedVariable, 'alternatives' | 'id'>;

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
  readonly sampleComment?: string;
  readonly sampleId?: string;
  readonly sampleKey: string;
  /** Classification path joined with ` > `. */
  readonly sampleType?: string;
  readonly substance: string;
  readonly tectonicSettings: readonly string[];
  readonly tephra?: string;
  /** In the order the variables were asked for. Variables without a value are missing, never zero. */
  readonly values: readonly RowValue[];
  readonly volcano?: string;
  readonly volcanoNumber?: string;
}

/** One row of the table. */
export type SampleRow = RowBase &
  (
    | { readonly nPublications: number; readonly per: 'sample' }
    | {
        readonly analysisId: string;
        /** Comment on the analysis, which on some says how the sample was dissolved. */
        readonly comment?: string;
        readonly grain?: string;
        readonly heated?: boolean;
        readonly inclusionSize?: string;
        readonly isAverage?: boolean;
        /** Laboratories behind the row's values, joined with ` | ` when there are several. */
        readonly laboratory?: string;
        /** Upstream name of the material. */
        readonly material?: string;
        readonly mineralSize?: string;
        readonly per: 'analysis';
        readonly publication?: PublicationRef;
        readonly rimCore?: string;
        readonly spot?: string;
        readonly temperature?: string;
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

/** The text given most often, equal counts by name. */
function mostCommon(texts: readonly (string | undefined)[]): string | undefined {
  return rankByCount(countEach(texts))[0]?.[0];
}

/** The columns that hold values, by variable as given, then the unit most samples have. */
async function toColumns(
  values: readonly AttributedValue[],
  variables: readonly string[],
  turns: Turns,
): Promise<ValueColumn[]> {
  /** Keys of the samples by variable and unit. */
  const samples = new Map<string, Map<string, Set<string>>>();
  for (const { analysis, measurement } of values) {
    const byUnit = getOrAdd(samples, measurement.variable, () => new Map());
    getOrAdd(byUnit, measurement.unit, () => new Set()).add(analysis.sample.key);
    if (turns.isOver()) await turns.next();
  }
  return variables.flatMap((variable) => {
    const counts = [...(samples.get(variable) ?? [])].map(
      ([unit, own]) => [unit, own.size] as const,
    );
    return rankByCount(counts).map(([unit, count]) => ({ variable, unit, samples: count }));
  });
}

function toRowValues(
  values: readonly AttributedValue[],
  columns: readonly ValueColumn[],
): RowValue[] {
  /** Numbers by variable and unit. */
  const inRow = new Map<string, Map<string, number[]>>();
  for (const { measurement } of values) {
    const byUnit = getOrAdd(inRow, measurement.variable, () => new Map());
    getOrAdd(byUnit, measurement.unit, () => []).push(measurement.value);
  }
  return columns.flatMap(({ unit, variable }) => {
    const numbers = inRow.get(variable)?.get(unit);
    if (!numbers) return [];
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
  const sampleComment = mostCommon(samples.map((sample) => sample.sampleComment));
  const sampleType = mostCommon(
    samples.map(({ typePath }) => typePath.join(PATH_SEPARATOR) || undefined),
  );
  const tephra = mostCommon(samples.map((sample) => sample.tephra));
  const volcano = mostCommon(samples.map((sample) => sample.volcano));
  const volcanoNumber = mostCommon(samples.map((sample) => sample.volcanoNumber));
  const located = samples.find(
    ({ latitude, longitude }) => latitude !== undefined && longitude !== undefined,
  );
  return {
    features: [...features.values()],
    tectonicSettings: distinct(samples.flatMap((sample) => sample.tectonicSettings)),
    ...(geologicAge !== undefined && { geologicAge }),
    ...(name !== undefined && { name }),
    ...(parent !== undefined && { parent }),
    ...(sampleComment !== undefined && { sampleComment }),
    ...(sampleType !== undefined && { sampleType }),
    ...(tephra !== undefined && { tephra }),
    ...(volcano !== undefined && { volcano }),
    ...(volcanoNumber !== undefined && { volcanoNumber }),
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
  const {
    analysisId,
    comment,
    grain,
    heated,
    inclusionSize,
    isAverage,
    mineralSize,
    publication,
    recordedMaterial,
    rimCore,
    spot,
    temperature,
  } = analysis;
  const laboratories = distinct(values.map(({ measurement }) => measurement.laboratory)).sort(
    compareText,
  );
  return {
    ...base,
    per,
    analysisId,
    ...(comment !== undefined && { comment }),
    ...(grain !== undefined && { grain }),
    ...(heated !== undefined && { heated }),
    ...(inclusionSize !== undefined && { inclusionSize }),
    ...(isAverage !== undefined && { isAverage }),
    ...(laboratories.length > 0 && { laboratory: laboratories.join(' | ') }),
    ...(recordedMaterial !== undefined && { material: recordedMaterial }),
    ...(mineralSize !== undefined && { mineralSize }),
    ...(publication !== undefined && { publication }),
    ...(rimCore !== undefined && { rimCore }),
    ...(spot !== undefined && { spot }),
    ...(temperature !== undefined && { temperature }),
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

/** The values of one row. */
type RowSource = [AttributedValue, ...AttributedValue[]];

/** Adds a value to the row with this key, which its first value starts. */
function addToRow<K>(rows: Map<K, RowSource>, key: K, value: AttributedValue): void {
  const row = rows.get(key);
  if (row) row.push(value);
  else rows.set(key, [value]);
}

/** What building a row costs besides its values, in steps. */
const STEPS_PER_ROW = 10;

/**
 * Builds the table. A sample row merges a sample's analyses of one substance; its values are medians
 * and can come from different papers. An analysis row keeps values measured together. A reprint has no
 * row of its own: the variables only it holds join its original's row.
 *
 * @param values - Of the variables in `options`.
 * @param options - `variables` in the order wanted. `requireAll` keeps the rows where each has a value
 * of its own or of an alternative.
 * @throws The signal's reason once the call is cancelled.
 */
export async function buildSampleTable(
  { counted }: AttributedValues,
  options: {
    readonly per: PerUnit;
    readonly requireAll: boolean;
    readonly variables: readonly TableVariable[];
  },
  signal?: AbortSignal,
): Promise<SampleTable> {
  const { per, requireAll, variables } = options;
  const turns = createTurns(signal);
  const ids = variables.map(({ id }) => id);
  const columns = await toColumns(counted, ids, turns);
  /** By sample key, then substance. */
  const bySample = new Map<string, Map<string, RowSource>>();
  const byAnalysis = new Map<ReducedAnalysis, RowSource>();
  for (const value of counted) {
    const { sample, substance } = value.analysis;
    addToRow(
      getOrAdd(bySample, sample.key, () => new Map()),
      substance,
      value,
    );
    if (per === 'analysis') addToRow(byAnalysis, value.analysis, value);
    if (turns.isOver()) await turns.next();
  }

  const found: { present: number; row: SampleRow }[] = [];
  const sources =
    per === 'analysis'
      ? byAnalysis.values()
      : bySample.values().flatMap((bySubstance) => bySubstance.values());
  for (const values of sources) {
    const row = toRow(values, columns, per);
    const present = countAnswered(variables, row.values);
    if (!requireAll || present === variables.length) found.push({ present, row });
    if (turns.isOver(STEPS_PER_ROW + values.length)) await turns.next();
  }
  const rows = found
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

  let samplesWithAll = 0;
  let totalMeasurements = 0;
  for (const bySubstance of bySample.values()) {
    const hasAll = bySubstance.values().some((values) => {
      const measurements = values.map(({ measurement }) => measurement);
      return countAnswered(variables, measurements) === variables.length;
    });
    if (hasAll) samplesWithAll += 1;
    if (turns.isOver(STEPS_PER_ROW)) await turns.next();
  }
  for (const { values } of rows) {
    for (const { n } of values) totalMeasurements += n;
  }
  return {
    rows,
    samplesPerVariable: columns,
    samplesWithAll,
    totalMeasurements,
    totalSamples: bySample.size,
  };
}
