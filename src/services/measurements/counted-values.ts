/**
 * @fileoverview Sorts out which values statistics and tables use. A value set aside is never used. A
 * value that a reprint shares with its original is left out, and a value only the reprint holds counts
 * under the original. Pure.
 * @module services/measurements/counted-values
 */

import type { Measurement, ReducedAnalysis } from '../types.js';

/** A measurement that has a number. */
type NumberedMeasurement = Extract<Measurement, { readonly value: number }>;

/** A value and the analysis it belongs to. */
export interface AttributedValue {
  /** The analysis itself or, for a reprint, the original it reprints. */
  readonly analysis: ReducedAnalysis;
  readonly measurement: NumberedMeasurement;
  /** The analysis whose record holds the value. */
  readonly recordedIn: ReducedAnalysis;
}

/** The readable values of some variables. */
export interface AttributedValues {
  /** Values to use, in the order of the analyses, so that those of one record stand together. */
  readonly counted: readonly AttributedValue[];
  /** Values left out because the original, or an earlier reprint of it, holds them. */
  readonly repeated: readonly AttributedValue[];
}

function hasNumber(measurement: Measurement): measurement is NumberedMeasurement {
  return measurement.value !== null;
}

/**
 * Collects the readable values of the given variables.
 *
 * @param variables - Variable IDs. Other variables are left out.
 * @throws when a reprint's original isn't among the analyses. A scan marks reprints only within the
 * set it returns.
 */
export function attributeValues(
  analyses: readonly ReducedAnalysis[],
  variables: readonly string[],
): AttributedValues {
  const wanted = new Set(variables);
  const byId = new Map(analyses.map((analysis) => [analysis.analysisId, analysis]));
  const counted: AttributedValue[] = [];
  const repeated: AttributedValue[] = [];
  for (const recordedIn of analyses) {
    const values = recordedIn.measurements
      .filter(({ variable }) => wanted.has(variable))
      .filter(hasNumber);
    if (values.length === 0) continue;
    const { analysisId, repeatsAnalysis } = recordedIn;
    const analysis = repeatsAnalysis === undefined ? recordedIn : byId.get(repeatsAnalysis);
    if (!analysis) {
      throw new Error(`Analysis ${analysisId} repeats ${repeatsAnalysis}, which isn't in the set.`);
    }
    for (const measurement of values) {
      const list = measurement.repeatsAnalysis === undefined ? counted : repeated;
      list.push({ analysis, measurement, recordedIn });
    }
  }
  return { counted, repeated };
}
