/**
 * @fileoverview Reads recorded values into numbers with fixed units. Steps 1 to 3 of the pipeline
 * every tool shares: number, unit, repeats inside one analysis. Pure.
 * @module services/measurements/values
 */

import { decodeEntities, decodeMarkup } from '../earthchem/decode-markup.js';
import type { AnalysisRecord, RecordedValue } from '../earthchem/earthchem-schemas.js';
import { ISOTOPE_GROUPS, type Measurement, type NumberProblem } from '../types.js';
import { ELEMENT_NAMES } from '../vocabulary/element-names.js';
import type { VariableNamer } from '../vocabulary/vocabulary-service.js';
import { getOrAdd } from './order.js';

/** Reported text as a number, or why it has none. */
type NumberReading =
  | { readonly problem?: never; readonly value: number }
  | { readonly problem: NumberProblem; readonly value: null };

const PLAIN_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** No number has a thousands separator after a leading zero, so the comma in `0,123` is a decimal. */
const GROUPED_THOUSANDS = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/;

/** Largest relative difference between reported text and the database's reading of it. */
const READING_TOLERANCE = 1e-6;

/**
 * Reads reported text. Commas in groups of three are thousands separators. Nothing is corrected: any
 * other comma, any other text, and any disagreement with the database's own reading set the value
 * aside.
 *
 * @param sourceReading - The database's reading, `valueMeas`. Absent, the text stands alone.
 */
export function readNumber(
  reported: string | undefined,
  sourceReading: number | undefined,
): NumberReading {
  const text = reported?.trim() ?? '';
  const withoutCommas = text.replaceAll(',', '');
  const value = Number(withoutCommas);
  if (!PLAIN_NUMBER.test(withoutCommas) || !Number.isFinite(value)) {
    return { problem: 'not_a_number', value: null };
  }
  if (withoutCommas !== text && !GROUPED_THOUSANDS.test(text)) {
    return { problem: 'ambiguous_comma', value: null };
  }
  if (sourceReading !== undefined) {
    const largest = Math.max(Math.abs(value), Math.abs(sourceReading));
    if (Math.abs(value - sourceReading) > READING_TOLERANCE * largest) {
      return { problem: 'disagrees_with_source', value: null };
    }
  }
  return { value };
}

/**
 * Rounds to 12 significant digits. No measurement has as many, so only the noise of binary
 * arithmetic is lost: 700.0000000000001 becomes 700.
 */
export function roundNoise(value: number): number {
  return Number(value.toPrecision(12));
}

/** Parts per million in one of each mass-fraction unit. Micro is written with either Unicode mu. */
const PPM_PER_UNIT = new Map([
  ['wt%', 1e4],
  ['cg/g', 1e4],
  ['mg/g', 1e3],
  ['ppm', 1],
  ['\u00b5g/g', 1],
  ['\u03bcg/g', 1],
  ['ppb', 1e-3],
  ['ng/g', 1e-3],
  ['ppt', 1e-6],
  ['pg/g', 1e-6],
]);

/** Parts per million in one of a mass-fraction unit. Absent for any other unit. */
export function ppmPerUnit(recordedUnit: string | undefined): number | undefined {
  return PPM_PER_UNIT.get(recordedUnit?.trim() ?? '');
}

/** Millions of years in one of each age unit. */
const MA_PER_UNIT = new Map([
  ['Ga', 1e3],
  ['Ma', 1],
  ['ka', 1e-3],
]);

const ISOTOPE_GROUP_SET: ReadonlySet<string> = new Set(ISOTOPE_GROUPS);

/** A bare nuclide such as `La139`, `Ra226`, `Be9`, or `He4`. */
const BARE_NUCLIDE = /^([A-Z][a-z]?)\d+$/;

/** `Os` and `Os(I)` are osmium; `FeOT` and `C_TOT` aren't elements. */
function isElement(code: string): boolean {
  return ELEMENT_NAMES.has(code.replace(/\([^()]*\)$/, '').trim());
}

/**
 * Bare element or bare nuclide inside an isotope group. Parenthetical suffixes stay intact so
 * `IS:F(Mg)` (Mg fractionation) is not read as fluorine.
 */
function isBareElementOrNuclide(code: string): boolean {
  const trimmed = code.trim();
  if (ELEMENT_NAMES.has(trimmed)) return true;
  const match = BARE_NUCLIDE.exec(trimmed);
  return match !== null && ELEMENT_NAMES.has(match[1] ?? '');
}

/**
 * Whether `code` in `group` is a mass fraction whose mass units (`wt%`, `ppm`, `ppb`, `ppt`, etc.)
 * convert to one fixed unit. Outside isotope groups every code converts; inside isotope groups
 * (`IS`, `IR`, `US`, `NGAS`) only bare elements and bare nuclides are mass fractions, while
 * anomalies, deltas, ratios, and activities keep recorded mass units unchanged.
 */
export function isMassFraction(code: string, group: string): boolean {
  return !ISOTOPE_GROUP_SET.has(group) || isBareElementOrNuclide(code);
}

/** The variable's fixed unit, and what one of the given unit is in it. */
function fixedUnit(code: string, recordedUnit: string | undefined, group?: string) {
  const unit = recordedUnit?.trim() || 'unrecorded';
  const ppm = ppmPerUnit(unit);
  if (ppm !== undefined) {
    if (group !== undefined && ISOTOPE_GROUP_SET.has(group)) {
      return isBareElementOrNuclide(code) ? { unit: 'ppm', factor: ppm } : { unit };
    }
    return isElement(code) ? { unit: 'ppm', factor: ppm } : { unit: 'wt%', factor: ppm / 1e4 };
  }
  const ma = MA_PER_UNIT.get(unit);
  if (ma !== undefined) return { unit: 'Ma', factor: ma };
  return { unit: unit === 'Not Applicable' ? 'unitless' : unit };
}

/**
 * Converts to the variable's fixed unit: mass fractions to `ppm` for an element symbol (or a bare
 * element / bare nuclide in an isotope group) and `wt%` otherwise, ages to `Ma`, `Not Applicable`
 * to `unitless`. Non-mass-fraction codes in isotope groups (`IS`, `IR`, `US`, `NGAS`) keep recorded
 * mass units and values unchanged. Any other unit comes back as recorded, and a missing one as
 * `unrecorded`. Converted mass fractions and ages are rounded to 12 significant digits, also when
 * the database had already converted them.
 *
 * @param code - Upstream code. Outside isotope groups, a suffix in parentheses doesn't stop it from
 * being an element.
 * @param value - Null for a value set aside, which still gets the unit it would have had.
 * @param group - Upstream variable group (`MAJ`, `TE`, `IS`, `IR`, `US`, `NGAS`, etc.).
 */
export function convertUnit<T extends number | null>(
  code: string,
  value: T,
  recordedUnit: string | undefined,
  group?: string,
): { readonly unit: string; readonly value: T extends number ? number : null };
export function convertUnit(
  code: string,
  value: number | null,
  recordedUnit: string | undefined,
  group?: string,
) {
  const { factor, unit } = fixedUnit(code, recordedUnit, group);
  const convertible = value !== null && factor !== undefined;
  return { unit, value: convertible ? roundNoise(value * factor) : value };
}

/** Text the databases use for "not recorded". */
const PLACEHOLDERS = new Set([
  'unknown',
  'n/a',
  'not given',
  'not provided',
  'nr',
  // Page ranges, with no pages or neither end on record.
  'null',
  'n/a-n/a',
]);

/**
 * Drops the placeholders the databases use for "not recorded", such as "UNKNOWN", "N/A", and "nr", in
 * any case. For fields that describe, never for the name of a sample, place, or author. Other text is
 * trimmed.
 */
export function withoutPlaceholder(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed && !PLACEHOLDERS.has(trimmed.toLowerCase()) ? trimmed : undefined;
}

/**
 * The number in its fixed unit. It starts from the database's conversion, which covers units that
 * aren't converted here. Where that is missing, it starts from the reported number and unit.
 */
function readValue(code: string, group: string, entry: RecordedValue) {
  const { displayUnit, displayValue, unit, value, valueMeas } = entry;
  const reading = readNumber(value, valueMeas);
  if (reading.problem) {
    return { ...convertUnit(code, null, displayUnit ?? unit, group), problem: reading.problem };
  }
  return displayValue === undefined || displayUnit === undefined
    ? convertUnit(code, reading.value, unit, group)
    : convertUnit(code, displayValue, displayUnit, group);
}

/** Decodes HTML character references and drops "not recorded" placeholders. */
function decodedField(text: string | undefined): string | undefined {
  return text === undefined ? undefined : withoutPlaceholder(decodeEntities(text));
}

/** Some preparation descriptions escape an ordinary space. */
function preparation(text: string | undefined): string | undefined {
  return text === undefined
    ? undefined
    : withoutPlaceholder(decodeMarkup(text.replaceAll('\\ ', ' ')));
}

/**
 * Reads every value of one record, in the record's order. Entries without a code or a group are
 * skipped. Laboratory and method placeholders such as "UNKNOWN" and "not given" become absent.
 *
 * @param nameVariable - From `VocabularyService.variableNamer`.
 * @param petdb - PetDB ties a note to the record's method and lab. Astromat gives it per value.
 */
export function readMeasurements(
  values: readonly RecordedValue[],
  nameVariable: VariableNamer,
  petdb?: Pick<AnalysisRecord, 'analysisActionDescription' | 'methodCode' | 'laboratory'>,
): Measurement[] {
  const recordNote = preparation(petdb?.analysisActionDescription);
  const recordMethod = withoutPlaceholder(petdb?.methodCode);
  const recordLab = decodedField(petdb?.laboratory);
  return values.flatMap((entry): Measurement[] => {
    const { stdevType, stdevValue, unit: reportedUnit, variable: code, variableGroup } = entry;
    if (code === undefined || variableGroup === undefined) return [];
    const laboratory = decodedField(entry.laboratory);
    const method = withoutPlaceholder(entry.methodCode);
    const methodName = decodedField(entry.methodName);
    let methodNote: string | undefined;
    if (!petdb) {
      methodNote = preparation(entry.analysisActionDescription);
    } else if (method !== undefined && method === recordMethod && laboratory === recordLab) {
      methodNote = recordNote;
    }
    return [
      {
        code,
        group: variableGroup,
        variable: nameVariable(variableGroup, code),
        ...readValue(code, variableGroup, entry),
        reportedValue: entry.value ?? '',
        ...(reportedUnit !== undefined && { reportedUnit }),
        ...(stdevValue !== undefined && { deviation: stdevValue }),
        ...(stdevType !== undefined && { deviationType: stdevType }),
        ...(method !== undefined && { method }),
        ...(methodName !== undefined && { methodName }),
        ...(methodNote !== undefined && { methodNote }),
        ...(laboratory !== undefined && { laboratory }),
      },
    ];
  });
}

/**
 * Merges repeats inside one analysis: measurements of one variable with the same value and unit
 * after conversion become the first of them with all distinct notes. Different values and values
 * set aside are kept as they are.
 */
export function mergeEqualRepeats<
  T extends Pick<Measurement, 'unit' | 'value' | 'variable' | 'methodNote'>,
>(measurements: readonly T[]): readonly T[] {
  // Most analyses hold every variable once, and then there is nothing to compare.
  if (new Set(measurements.map(({ variable }) => variable)).size === measurements.length) {
    return measurements;
  }
  /** Values by variable and unit. */
  const seen = new Map<string, Map<string, Map<number, number>>>();
  const kept: T[] = [];
  const notes = new Map<number, Set<string>>();
  for (const measurement of measurements) {
    const { methodNote, unit, value, variable } = measurement;
    if (value === null) {
      kept.push(measurement);
      continue;
    }
    const byUnit = getOrAdd(seen, variable, () => new Map());
    const values = getOrAdd(byUnit, unit, () => new Map());
    const index = getOrAdd(values, value, () => kept.push(measurement) - 1);
    if (methodNote !== undefined) getOrAdd(notes, index, () => new Set()).add(methodNote);
  }
  if (!notes.size) return kept;
  return kept.map((measurement, index) => {
    const distinct = notes.get(index);
    return distinct ? { ...measurement, methodNote: [...distinct].join(' | ') } : measurement;
  });
}
