/**
 * @fileoverview Reduces API records to the analyses a page or a scan returns: the fields the tools
 * use, the values that were asked for, and the reprint marks. The results depend on the input alone.
 * @module services/earthchem/analysis-reduction
 */

import { isWordedAsAverage } from '../measurements/averages.js';
import { classifyMaterial, sampleKey, substanceOf } from '../measurements/material.js';
import { compareText, getOrAdd } from '../measurements/order.js';
import { findReprints, type ReprintMark } from '../measurements/reprints.js';
import { createTurns, type Turns } from '../measurements/turns.js';
import { mergeEqualRepeats, readMeasurements, withoutPlaceholder } from '../measurements/values.js';
import { toPublicationRef } from '../publications/publication-index.js';
import type {
  AnalysisSample,
  DatabaseId,
  Measurement,
  ReducedAnalysis,
  ResolvedVariable,
} from '../types.js';
import type { VariableNamer } from '../vocabulary/vocabulary-service.js';
import type { AnalysisRecord } from './earthchem-schemas.js';
import { isValueOf } from './query-planner.js';

/**
 * The names from the root. PetDB writes `igneous:volcanic:mafic|BASALT` and Astromat
 * `LUNAR:BASALT:OLIVINE BASALT`.
 */
function toTypePath(taxon: string | undefined): string[] {
  return (taxon ?? '')
    .split(/[:|]/)
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

function toSample(record: AnalysisRecord, database: DatabaseId): AnalysisSample {
  const { batchId: analysisId, citationNum: citationNumber, sampleGeometry, sampleId } = record;
  const expedition = withoutPlaceholder(record.sampleExpedition);
  const geologicAge = record.sampleGeologicAgeAge?.trim();
  const name = record.sampleName?.trim();
  const parent = record.rootParent?.trim();
  const texture = record.sampleRockTexture?.trim();
  return {
    ...sampleKey({
      analysisId,
      database,
      ...(citationNumber !== undefined && { citationNumber }),
      ...(sampleId !== undefined && { sampleId }),
      ...(name !== undefined && { sampleName: name }),
    }),
    ...(sampleId !== undefined && { id: sampleId }),
    ...(name !== undefined && { name }),
    ...(parent !== undefined && { parent }),
    typePath: toTypePath(record.sampleTaxon),
    features: record.sampleGeoFeatures.map((feature) => ({
      name: feature.name.trim(),
      ...(feature.type !== undefined && { type: feature.type }),
    })),
    tectonicSettings: record.sampleGeologicSettings.map((setting) => setting.trim()),
    ...sampleGeometry,
    ...(geologicAge !== undefined && { geologicAge }),
    ...(texture !== undefined && { texture }),
    ...(expedition !== undefined && { expedition }),
  };
}

/** The recorded answers that settle whether an analysis is an average. Others leave it open. */
const AVERAGE_CODES = new Map([
  ['Y', true],
  ['It is averaged', true],
  ['N', false],
]);

/** One replicate, or none, is no average. */
function hasReplicates(replicates: string | undefined): boolean {
  return replicates !== undefined && !(Number(replicates) <= 1);
}

/**
 * Reduces one record, keeping every value as recorded, whichever were requested.
 *
 * @param nameVariable - From `VocabularyService.variableNamer`.
 */
export function reduceRecord(
  record: AnalysisRecord,
  database: DatabaseId,
  nameVariable: VariableNamer,
): ReducedAnalysis {
  const material = classifyMaterial(record);
  const comment = record.analysisComment?.trim();
  const dataSource = record.dataSource?.trim();
  const publication = toPublicationRef(record);
  const recordedMaterial = record.analyzedMaterialName?.trim();
  const replicates = withoutPlaceholder(record.numberOfReplicates);
  const spot = withoutPlaceholder(record.spotId);
  const isAverage =
    hasReplicates(replicates) ||
    isWordedAsAverage({ comment, name: record.sampleName?.trim(), spot }) ||
    AVERAGE_CODES.get(record.calcAvg?.trim() ?? '');
  return {
    analysisId: record.batchId,
    database,
    sample: toSample(record, database),
    material,
    substance: substanceOf(material),
    measurements: readMeasurements(record.variables, nameVariable),
    valueCount: record.variables.length,
    ...(recordedMaterial !== undefined && { recordedMaterial }),
    ...(spot !== undefined && { spot }),
    ...(isAverage !== undefined && { isAverage }),
    ...(replicates !== undefined && { replicates }),
    ...(comment !== undefined && { comment }),
    ...(dataSource !== undefined && { dataSource }),
    ...(publication !== undefined && { publication }),
  };
}

/**
 * The values of the requested variables under the variables' own IDs, or every value when no variable
 * was requested. A value of two of them, as nickel is of `Ni` and `MAJ:Ni`, comes back under each.
 */
export function requestedValues(
  values: readonly Measurement[],
  variables: readonly ResolvedVariable[],
): readonly Measurement[] {
  if (variables.length === 0) return values;
  return values.flatMap((value) =>
    variables
      .filter((variable) => isValueOf(value, variable))
      .map(({ id }) => (id === value.variable ? value : { ...value, variable: id })),
  );
}

/**
 * Finds the reprints in a scan, then cuts every analysis down to the requested variables, with equal
 * repeats inside an analysis as one.
 *
 * @param analyses - Every analysis that counts, each with all the values of its record, since that is
 * what a reprint is recognized by. Leave none out afterwards: a reprint needs its original in the set.
 * @returns The analyses ordered by ID.
 * @throws The signal's reason once the call is cancelled.
 */
export async function finishScan(
  analyses: readonly ReducedAnalysis[],
  variables: readonly ResolvedVariable[],
  nameVariable: VariableNamer,
  signal?: AbortSignal,
): Promise<ReducedAnalysis[]> {
  const requested = variables.flatMap(({ code, groups }) =>
    groups.map((group) => nameVariable(group, code)),
  );
  const marks = await findReprints(analyses, variables.length > 0 ? requested : undefined, signal);
  const turns = createTurns(signal);
  const values = new Map<string, readonly Measurement[]>();
  for (const { analysisId, measurements } of analyses) {
    values.set(analysisId, mergeEqualRepeats(requestedValues(measurements, variables)));
    if (turns.isOver(measurements.length)) await turns.next();
  }
  await markRepeatedValues(values, marks, nameVariable, turns);
  return analyses
    .map((analysis) => {
      const original = marks.get(analysis.analysisId)?.original;
      return {
        ...analysis,
        measurements: values.get(analysis.analysisId) ?? [],
        ...(original !== undefined && { repeatsAnalysis: original }),
      };
    })
    .sort((a, b) => compareText(a.analysisId, b.analysisId));
}

/**
 * Sets `repeatsAnalysis` on the values of each reprint that its original, or an earlier reprint of
 * it, already holds.
 *
 * @param values - The requested values by analysis ID. Those of the reprints are replaced.
 */
async function markRepeatedValues(
  values: Map<string, readonly Measurement[]>,
  marks: ReadonlyMap<string, ReprintMark>,
  nameVariable: VariableNamer,
  turns: Turns,
): Promise<void> {
  /** Units of the values an original and its reprints hold so far, by original and variable. */
  const held = new Map<string, Map<string, Set<string>>>();
  const hold = (original: string, { unit, variable }: Measurement) => {
    const byVariable = getOrAdd(held, original, () => new Map());
    getOrAdd(byVariable, variable, () => new Set()).add(unit);
  };
  for (const { original } of marks.values()) {
    if (held.has(original)) continue;
    const own = values.get(original) ?? [];
    for (const value of own) hold(original, value);
    if (turns.isOver(own.length)) await turns.next();
  }
  for (const [reprint, { original, repeated }] of marks) {
    const own = values.get(reprint) ?? [];
    const marked = own.map((value) => {
      const comparedAs = nameVariable(value.group, value.code);
      // Reprints are compared with nickel as one variable. For a request pinned to one group, the
      // original may hold it in another group only, and then the reprint's value counts.
      const isRepeat =
        repeated.has(comparedAs) &&
        (comparedAs === value.variable ||
          held.get(original)?.get(value.variable)?.has(value.unit) === true);
      return isRepeat ? { ...value, repeatsAnalysis: original } : value;
    });
    for (const value of own) hold(original, value);
    values.set(reprint, marked);
    if (turns.isOver(own.length)) await turns.next();
  }
}
