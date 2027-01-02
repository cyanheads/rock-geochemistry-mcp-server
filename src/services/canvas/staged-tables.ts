/**
 * @fileoverview The columns of the two staged tables: what each is called, its declared type, the
 * unit and variable it holds, and where its value comes from.
 * @module services/canvas/staged-tables
 */

import { compareText, distinct } from '../measurements/order.js';
import type { RowValue, SampleRow } from '../measurements/sample-rows.js';
import { PATH_SEPARATOR } from '../resolved-query.js';
import type {
  Measurement,
  PerUnit,
  PublicationRef,
  ReducedAnalysis,
  ResolvedVariable,
} from '../types.js';
import { type NamedSeries, nameSeries, type ValueSeries } from './column-names.js';

/** One column of a staged table, filled from a source of type `T`. */
interface StagedColumn<T> {
  readonly name: string;
  /** An absent value and a blank string are both stored as NULL. */
  readonly read: (source: T) => boolean | number | string | undefined;
  /** DuckDB type, always declared. */
  readonly type: 'BOOLEAN' | 'DOUBLE' | 'INTEGER' | 'VARCHAR';
  readonly unit?: string;
  /** `ResolvedVariable.id` of the variable the column holds. */
  readonly variable?: string;
}

/** One table to stage. */
export interface TableContents<T> {
  readonly columns: readonly StagedColumn<T>[];
  readonly sources: Iterable<T>;
}

const LIST_SEPARATOR = ' | ';

function joinSorted(values: readonly (string | undefined)[]): string {
  return distinct(values).sort(compareText).join(LIST_SEPARATOR);
}

function bibcodeWithoutDoi(publication: PublicationRef | undefined): string | undefined {
  return publication?.doi === undefined ? publication?.bibcode : undefined;
}

/* ------------------------------------------------------------------ */
/* Rows: one per sample or analysis                                    */
/* ------------------------------------------------------------------ */

/** A row with its values by series. */
interface RowSource {
  readonly row: SampleRow;
  readonly values: ReadonlyMap<string, RowValue>;
}

type AnalysisRow = Extract<SampleRow, { readonly per: 'analysis' }>;

function ofAnalysis<V>(read: (row: AnalysisRow) => V): (source: RowSource) => V | undefined {
  return ({ row }) => (row.per === 'analysis' ? read(row) : undefined);
}

const ROW_COLUMNS: readonly StagedColumn<RowSource>[] = [
  { name: 'sample_key', type: 'VARCHAR', read: ({ row }) => row.sampleKey },
  { name: 'sample_id', type: 'VARCHAR', read: ({ row }) => row.sampleId },
  { name: 'name', type: 'VARCHAR', read: ({ row }) => row.name },
  { name: 'parent', type: 'VARCHAR', read: ({ row }) => row.parent },
  { name: 'database', type: 'VARCHAR', read: ({ row }) => row.database },
  { name: 'sample_type', type: 'VARCHAR', read: ({ row }) => row.sampleType },
  { name: 'substance', type: 'VARCHAR', read: ({ row }) => row.substance },
  { name: 'latitude', type: 'DOUBLE', unit: 'degrees', read: ({ row }) => row.latitude },
  { name: 'longitude', type: 'DOUBLE', unit: 'degrees', read: ({ row }) => row.longitude },
  { name: 'geologic_age', type: 'VARCHAR', read: ({ row }) => row.geologicAge },
  { name: 'sample_comment', type: 'VARCHAR', read: ({ row }) => row.sampleComment },
  { name: 'tephra', type: 'VARCHAR', read: ({ row }) => row.tephra },
  { name: 'volcano', type: 'VARCHAR', read: ({ row }) => row.volcano },
  { name: 'volcano_number', type: 'VARCHAR', read: ({ row }) => row.volcanoNumber },
  { name: 'n_analyses', type: 'INTEGER', read: ({ row }) => row.nAnalyses },
  {
    name: 'features',
    type: 'VARCHAR',
    read: ({ row }) => joinSorted(row.features.map(({ name }) => name)),
  },
  {
    name: 'tectonic_settings',
    type: 'VARCHAR',
    read: ({ row }) => joinSorted(row.tectonicSettings),
  },
  { name: 'methods', type: 'VARCHAR', read: ({ row }) => joinSorted(row.methods) },
];

const COLUMNS_BY_UNIT: Readonly<Record<PerUnit, readonly StagedColumn<RowSource>[]>> = {
  sample: [
    ...ROW_COLUMNS,
    {
      name: 'publications',
      type: 'INTEGER',
      read: ({ row }) => (row.per === 'sample' ? row.nPublications : undefined),
    },
  ],
  analysis: [
    { name: 'analysis_id', type: 'VARCHAR', read: ofAnalysis((row) => row.analysisId) },
    ...ROW_COLUMNS,
    { name: 'material', type: 'VARCHAR', read: ofAnalysis((row) => row.material) },
    { name: 'spot', type: 'VARCHAR', read: ofAnalysis((row) => row.spot) },
    { name: 'heated', type: 'BOOLEAN', read: ofAnalysis((row) => row.heated) },
    { name: 'temperature', type: 'VARCHAR', read: ofAnalysis((row) => row.temperature) },
    { name: 'grain', type: 'VARCHAR', read: ofAnalysis((row) => row.grain) },
    { name: 'rim_core', type: 'VARCHAR', read: ofAnalysis((row) => row.rimCore) },
    { name: 'inclusion_size', type: 'VARCHAR', read: ofAnalysis((row) => row.inclusionSize) },
    { name: 'mineral_size', type: 'VARCHAR', read: ofAnalysis((row) => row.mineralSize) },
    { name: 'laboratory', type: 'VARCHAR', read: ofAnalysis((row) => row.laboratory) },
    { name: 'is_average', type: 'BOOLEAN', read: ofAnalysis((row) => row.isAverage) },
    { name: 'comment', type: 'VARCHAR', read: ofAnalysis((row) => row.comment) },
    {
      name: 'citation_number',
      type: 'INTEGER',
      read: ofAnalysis((row) => row.publication?.citationNumber),
    },
    { name: 'publication', type: 'VARCHAR', read: ofAnalysis((row) => row.publication?.code) },
    { name: 'year', type: 'INTEGER', read: ofAnalysis((row) => row.publication?.year) },
    { name: 'doi', type: 'VARCHAR', read: ofAnalysis((row) => row.publication?.doi) },
    {
      name: 'bibcode',
      type: 'VARCHAR',
      read: ofAnalysis((row) => bibcodeWithoutDoi(row.publication)),
    },
  ],
};

function seriesKey(variable: string, unit: string): string {
  return JSON.stringify([variable, unit]);
}

/**
 * The units each variable's values come in, the one with most rows first. A variable without a value
 * has one series all the same, so that its columns are there to query.
 */
function listSeries(
  variables: readonly ResolvedVariable[],
  rows: readonly SampleRow[],
): ValueSeries[] {
  const rowsByUnit = new Map(variables.map(({ id }) => [id, new Map<string, number>()]));
  for (const { values } of rows) {
    for (const { unit, variable } of values) {
      const counts = rowsByUnit.get(variable);
      counts?.set(unit, (counts.get(unit) ?? 0) + 1);
    }
  }
  return variables.flatMap((variable): ValueSeries[] => {
    const counts = [...(rowsByUnit.get(variable.id) ?? [])].sort(([, a], [, b]) => b - a);
    return counts.length > 0 ? counts.map(([unit]) => ({ unit, variable })) : [{ variable }];
  });
}

function seriesColumns(series: NamedSeries): StagedColumn<RowSource>[] {
  const { name, unit } = series;
  const variable = series.variable.id;
  const key = unit === undefined ? undefined : seriesKey(variable, unit);
  const read =
    (field: 'max' | 'min' | 'n' | 'value') =>
    ({ values }: RowSource) =>
      key === undefined ? undefined : values.get(key)?.[field];
  const measured = { type: 'DOUBLE', variable, ...(unit !== undefined && { unit }) } as const;
  return [
    { name, ...measured, read: read('value') },
    { name: `${name}_n`, type: 'INTEGER', variable, read: read('n') },
    { name: `${name}_min`, ...measured, read: read('min') },
    { name: `${name}_max`, ...measured, read: read('max') },
  ];
}

/** The table with one row per sample or analysis, and four columns for each variable and unit. */
export function rowsContents(options: {
  readonly per: PerUnit;
  readonly rows: readonly SampleRow[];
  readonly variables: readonly ResolvedVariable[];
}): TableContents<RowSource> {
  const { per, rows, variables } = options;
  const fixed = COLUMNS_BY_UNIT[per];
  const series = nameSeries(
    listSeries(variables, rows),
    fixed.map(({ name }) => name),
  );
  return {
    columns: [...fixed, ...series.flatMap(seriesColumns)],
    sources: rows.map((row) => ({
      row,
      values: new Map(row.values.map((value) => [seriesKey(value.variable, value.unit), value])),
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Measurements: one row per value                                     */
/* ------------------------------------------------------------------ */

/** One value and the analysis it belongs to. */
interface MeasurementSource {
  readonly analysis: ReducedAnalysis;
  readonly measurement: Measurement;
}

function mineralOf({ material }: ReducedAnalysis): string | undefined {
  return material.kind === 'mineral' || material.kind === 'inclusion'
    ? material.mineral
    : undefined;
}

const MEASUREMENT_COLUMNS: readonly StagedColumn<MeasurementSource>[] = [
  { name: 'analysis_id', type: 'VARCHAR', read: ({ analysis }) => analysis.analysisId },
  {
    name: 'repeats_analysis',
    type: 'VARCHAR',
    read: ({ measurement }) => measurement.repeatsAnalysis,
  },
  { name: 'database', type: 'VARCHAR', read: ({ analysis }) => analysis.database },
  { name: 'sample_key', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.key },
  { name: 'sample_id', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.id },
  { name: 'sample_name', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.name },
  { name: 'parent', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.parent },
  {
    name: 'sample_type',
    type: 'VARCHAR',
    read: ({ analysis }) => analysis.sample.typePath.join(PATH_SEPARATOR),
  },
  { name: 'material', type: 'VARCHAR', read: ({ analysis }) => analysis.recordedMaterial },
  { name: 'substance', type: 'VARCHAR', read: ({ analysis }) => analysis.substance },
  { name: 'mineral', type: 'VARCHAR', read: ({ analysis }) => mineralOf(analysis) },
  {
    name: 'host_mineral',
    type: 'VARCHAR',
    read: ({ analysis: { material } }) =>
      material.kind === 'inclusion' ? material.hostMineral : undefined,
  },
  { name: 'spot', type: 'VARCHAR', read: ({ analysis }) => analysis.spot },
  { name: 'heated', type: 'BOOLEAN', read: ({ analysis }) => analysis.heated },
  { name: 'temperature', type: 'VARCHAR', read: ({ analysis }) => analysis.temperature },
  { name: 'grain', type: 'VARCHAR', read: ({ analysis }) => analysis.grain },
  { name: 'rim_core', type: 'VARCHAR', read: ({ analysis }) => analysis.rimCore },
  { name: 'inclusion_size', type: 'VARCHAR', read: ({ analysis }) => analysis.inclusionSize },
  { name: 'mineral_size', type: 'VARCHAR', read: ({ analysis }) => analysis.mineralSize },
  { name: 'variable', type: 'VARCHAR', read: ({ measurement }) => measurement.variable },
  { name: 'variable_group', type: 'VARCHAR', read: ({ measurement }) => measurement.group },
  { name: 'value', type: 'DOUBLE', read: ({ measurement }) => measurement.value ?? undefined },
  { name: 'unit', type: 'VARCHAR', read: ({ measurement }) => measurement.unit },
  { name: 'reported_value', type: 'VARCHAR', read: ({ measurement }) => measurement.reportedValue },
  { name: 'reported_unit', type: 'VARCHAR', read: ({ measurement }) => measurement.reportedUnit },
  { name: 'deviation', type: 'VARCHAR', read: ({ measurement }) => measurement.deviation },
  { name: 'deviation_type', type: 'VARCHAR', read: ({ measurement }) => measurement.deviationType },
  { name: 'is_average', type: 'BOOLEAN', read: ({ analysis }) => analysis.isAverage },
  { name: 'method', type: 'VARCHAR', read: ({ measurement }) => measurement.method },
  { name: 'method_note', type: 'VARCHAR', read: ({ measurement }) => measurement.methodNote },
  { name: 'laboratory', type: 'VARCHAR', read: ({ measurement }) => measurement.laboratory },
  { name: 'comment', type: 'VARCHAR', read: ({ analysis }) => analysis.comment },
  {
    name: 'latitude',
    type: 'DOUBLE',
    unit: 'degrees',
    read: ({ analysis }) => analysis.sample.latitude,
  },
  {
    name: 'longitude',
    type: 'DOUBLE',
    unit: 'degrees',
    read: ({ analysis }) => analysis.sample.longitude,
  },
  {
    name: 'features',
    type: 'VARCHAR',
    read: ({ analysis }) => joinSorted(analysis.sample.features.map(({ name }) => name)),
  },
  {
    name: 'tectonic_settings',
    type: 'VARCHAR',
    read: ({ analysis }) => joinSorted(analysis.sample.tectonicSettings),
  },
  { name: 'geologic_age', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.geologicAge },
  { name: 'expedition', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.expedition },
  {
    name: 'sample_comment',
    type: 'VARCHAR',
    read: ({ analysis }) => analysis.sample.sampleComment,
  },
  { name: 'tephra', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.tephra },
  { name: 'volcano', type: 'VARCHAR', read: ({ analysis }) => analysis.sample.volcano },
  {
    name: 'volcano_number',
    type: 'VARCHAR',
    read: ({ analysis }) => analysis.sample.volcanoNumber,
  },
  {
    name: 'citation_number',
    type: 'INTEGER',
    read: ({ analysis }) => analysis.publication?.citationNumber,
  },
  { name: 'publication', type: 'VARCHAR', read: ({ analysis }) => analysis.publication?.code },
  { name: 'year', type: 'INTEGER', read: ({ analysis }) => analysis.publication?.year },
  { name: 'doi', type: 'VARCHAR', read: ({ analysis }) => analysis.publication?.doi },
  {
    name: 'bibcode',
    type: 'VARCHAR',
    read: ({ analysis }) => bibcodeWithoutDoi(analysis.publication),
  },
  { name: 'data_source', type: 'VARCHAR', read: ({ analysis }) => analysis.dataSource },
];

function* listMeasurements(analyses: readonly ReducedAnalysis[]): Generator<MeasurementSource> {
  for (const analysis of analyses) {
    for (const measurement of analysis.measurements) yield { analysis, measurement };
  }
}

/** The table with one row per value, values set aside and reprinted ones included and marked. */
export function measurementsContents(
  analyses: readonly ReducedAnalysis[],
): TableContents<MeasurementSource> {
  return { columns: MEASUREMENT_COLUMNS, sources: listMeasurements(analyses) };
}
