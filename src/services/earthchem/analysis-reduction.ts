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
import { decodeEntities, decodeMarkup, decodeTrimmed } from './decode-markup.js';
import type { AnalysisRecord } from './earthchem-schemas.js';
import { isValueOf, matchesValue, type ValueFilter } from './query-planner.js';

/**
 * The names from the root. PetDB writes `igneous:volcanic:mafic|BASALT` and Astromat
 * `LUNAR:BASALT:OLIVINE BASALT`.
 */
function toTypePath(taxon: string | undefined): string[] {
  return (taxon ?? '')
    .split(/[:|]/)
    .map((name) => decodeEntities(name).trim())
    .filter((name) => name !== '');
}

function toSample(record: AnalysisRecord, database: DatabaseId): AnalysisSample {
  const { batchId: analysisId, citationNum: citationNumber, sampleGeometry, sampleId } = record;
  const expedition = withoutPlaceholder(decodeTrimmed(record.sampleExpedition));
  const geologicAge = record.sampleGeologicAgeAge?.trim();
  const name = decodeTrimmed(record.sampleName);
  const parent = decodeTrimmed(record.rootParent);
  const sampleComment =
    record.sampleComment === undefined
      ? undefined
      : withoutPlaceholder(decodeMarkup(record.sampleComment));
  const tephra = withoutPlaceholder(decodeTrimmed(record.tephraName));
  const texture = record.sampleRockTexture?.trim();
  const volcano = withoutPlaceholder(decodeTrimmed(record.tephraVolcanoSource));
  const volcanoNumber = withoutPlaceholder(decodeTrimmed(record.tephraVolcanoNumber));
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
    features: record.sampleGeoFeatures.flatMap((feature) => {
      const featureName = decodeTrimmed(feature.name);
      if (featureName === undefined) return [];
      const featureType = decodeTrimmed(feature.type);
      return [
        {
          name: featureName,
          ...(featureType !== undefined && { type: featureType }),
        },
      ];
    }),
    tectonicSettings: record.sampleGeologicSettings.flatMap((setting) => {
      const decoded = decodeTrimmed(setting);
      return decoded === undefined ? [] : [decoded];
    }),
    ...sampleGeometry,
    ...(geologicAge !== undefined && { geologicAge }),
    ...(texture !== undefined && { texture }),
    ...(expedition !== undefined && { expedition }),
    ...(sampleComment !== undefined && { sampleComment }),
    ...(tephra !== undefined && { tephra }),
    ...(volcano !== undefined && { volcano }),
    ...(volcanoNumber !== undefined && { volcanoNumber }),
  };
}

/** The recorded answers that settle whether an analysis is an average. Others leave it open. */
const AVERAGE_CODES = new Map([
  ['Y', true],
  ['It is averaged', true],
  ['N', false],
]);

/** Recorded heating answers (lowercased) that settle whether an inclusion was rehomogenized. */
const HEATED_CODES = new Map([
  ['yes', true],
  ['y', true],
  ['no', false],
  ['n', false],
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
  const grain = withoutPlaceholder(record.grain);
  const heated = HEATED_CODES.get(record.heated?.trim().toLowerCase() ?? '');
  const inclusionSize = withoutPlaceholder(record.inclusionSize);
  const mineralSize = withoutPlaceholder(record.mineralSize);
  const publication = toPublicationRef(record);
  const recordedMaterial = record.analyzedMaterialName?.trim();
  const replicates = withoutPlaceholder(record.numberOfReplicates);
  const rimCore = withoutPlaceholder(record.rimCore);
  const spot = withoutPlaceholder(record.spotId);
  const temperature = withoutPlaceholder(record.temperature);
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
    measurements: readMeasurements(
      record.variables,
      nameVariable,
      database === 'petdb' ? record : undefined,
    ),
    valueCount: record.variables.length,
    ...(recordedMaterial !== undefined && { recordedMaterial }),
    ...(spot !== undefined && { spot }),
    ...(heated !== undefined && { heated }),
    ...(temperature !== undefined && { temperature }),
    ...(grain !== undefined && { grain }),
    ...(rimCore !== undefined && { rimCore }),
    ...(inclusionSize !== undefined && { inclusionSize }),
    ...(mineralSize !== undefined && { mineralSize }),
    ...(isAverage !== undefined && { isAverage }),
    ...(replicates !== undefined && { replicates }),
    ...(comment !== undefined && { comment: decodeMarkup(comment) }),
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
  filter?: ValueFilter,
): readonly Measurement[] {
  const selected = filter ? values.filter((value) => matchesValue(value, filter)) : values;
  if (variables.length === 0) return selected;
  return selected.flatMap((value) =>
    variables
      .filter((variable) => isValueOf(value, variable))
      .map(({ id }) => (id === value.variable ? value : { ...value, variable: id })),
  );
}

/**
 * Finds the reprints in a scan, then cuts every analysis down to the requested variables,
 * laboratories and methods, merging equal repeats. When `filter` is set, analyses left
 * with zero matching values are dropped after reprint matching.
 *
 * @param analyses - Every analysis that counts, each with all the values of its record, since that is
 * what a reprint is recognized by. Leave none out before `findReprints`: a reprint needs its original
 * in the set.
 * @returns The analyses ordered by ID.
 * @throws The signal's reason once the call is cancelled.
 */
export async function finishScan(
  analyses: readonly ReducedAnalysis[],
  variables: readonly ResolvedVariable[],
  nameVariable: VariableNamer,
  signal?: AbortSignal,
  filter?: ValueFilter,
): Promise<ReducedAnalysis[]> {
  const requested = variables.flatMap(({ code, groups }) =>
    groups.map((group) => nameVariable(group, code)),
  );
  const marks = await findReprints(analyses, variables.length > 0 ? requested : undefined, signal);
  const turns = createTurns(signal);
  const values = new Map<string, readonly Measurement[]>();
  for (const { analysisId, measurements } of analyses) {
    const kept = requestedValues(measurements, variables, filter);
    values.set(analysisId, mergeEqualRepeats(kept));
    if (turns.isOver(measurements.length)) await turns.next();
  }
  const representatives = await markRepeatedValues(
    values,
    marks,
    nameVariable,
    turns,
    filter !== undefined,
  );
  return analyses
    .flatMap((analysis) => {
      const own = values.get(analysis.analysisId) ?? [];
      if (filter && own.length === 0) return [];
      const repeatsAnalysis = representatives.get(analysis.analysisId);
      return [
        {
          ...analysis,
          measurements: own,
          ...(repeatsAnalysis !== undefined && { repeatsAnalysis }),
        },
      ];
    })
    .sort((a, b) => compareText(a.analysisId, b.analysisId));
}

/**
 * Sets `repeatsAnalysis` on the values of each reprint that its original, or an earlier surviving
 * reprint of it, already holds. When `dropsEmpty` is true and an original kept zero values, the
 * first surviving reprint stands in as the group's representative so no `repeatsAnalysis` points to
 * a dropped analysis.
 *
 * @param values - The requested values by analysis ID. Those of the reprints are replaced.
 * @returns Analysis-level `repeatsAnalysis` target for each surviving reprint that has a surviving
 * representative.
 */
async function markRepeatedValues(
  values: Map<string, readonly Measurement[]>,
  marks: ReadonlyMap<string, ReprintMark>,
  nameVariable: VariableNamer,
  turns: Turns,
  dropsEmpty: boolean,
): Promise<ReadonlyMap<string, string>> {
  /** Units of the values an original and its reprints hold so far, by original and variable. */
  const held = new Map<string, Map<string, Set<string>>>();
  const hold = (original: string, { unit, variable }: Measurement) => {
    const byVariable = getOrAdd(held, original, () => new Map());
    getOrAdd(byVariable, variable, () => new Set()).add(unit);
  };
  const seenOriginals = new Set<string>();
  const groupRep = new Map<string, string>();
  const repeatsByReprint = new Map<string, string>();
  for (const { original } of marks.values()) {
    if (seenOriginals.has(original)) continue;
    seenOriginals.add(original);
    const own = values.get(original) ?? [];
    for (const value of own) hold(original, value);
    if (!dropsEmpty || own.length > 0) groupRep.set(original, original);
    if (turns.isOver(own.length)) await turns.next();
  }
  for (const [reprint, { original, repeated }] of marks) {
    const own = values.get(reprint) ?? [];
    if (dropsEmpty && own.length === 0) continue;
    const rep = groupRep.get(original);
    if (rep === undefined) {
      // The original lost all its values. The first surviving reprint represents the group.
      groupRep.set(original, reprint);
      for (const value of own) hold(original, value);
      if (turns.isOver(own.length)) await turns.next();
      continue;
    }
    repeatsByReprint.set(reprint, rep);
    const marked = own.map((value) => {
      const comparedAs = nameVariable(value.group, value.code);
      // Require the original (or an earlier surviving reprint) to actually hold this variable and
      // unit after group pinning and filtering; otherwise the reprint's value counts.
      const isRepeat =
        repeated.has(comparedAs) &&
        held.get(original)?.get(value.variable)?.has(value.unit) === true;
      return isRepeat ? { ...value, repeatsAnalysis: rep } : value;
    });
    for (const value of own) hold(original, value);
    values.set(reprint, marked);
    if (turns.isOver(own.length)) await turns.next();
  }
  return repeatsByReprint;
}
