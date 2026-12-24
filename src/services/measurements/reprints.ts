/**
 * @fileoverview Finds analyses that one paper reprinted from another. The result depends on the input
 * alone. A long search takes turns with other work.
 * @module services/measurements/reprints
 */

import type { Measurement, PublicationRef, ReducedAnalysis } from '../types.js';
import { compareText, getOrAdd } from './order.js';
import { createTurns } from './turns.js';
import { mergeEqualRepeats } from './values.js';

/**
 * What the comparison reads. A `ReducedAnalysis` fits, but its `measurements` must hold every
 * variable of the record, not only the requested ones.
 */
export interface ReprintCandidate
  extends Pick<ReducedAnalysis, 'analysisId' | 'publication' | 'substance'> {
  readonly measurements: readonly Pick<
    Measurement,
    'deviation' | 'reportedValue' | 'unit' | 'value' | 'variable'
  >[];
  readonly sample: Pick<ReducedAnalysis['sample'], 'id'>;
}

/** One reprint. */
export interface ReprintMark {
  /** ID of the earlier analysis. */
  readonly original: string;
  /**
   * Variables the original already holds in the same unit, or that an earlier reprint of it already
   * added with the same value. The reprint contributes only the others.
   */
  readonly repeated: ReadonlySet<string>;
}

/** Shared variables that make an agreement more than chance. */
const MIN_SHARED = 3;
/** Shared variables at which one may differ, as a misprint does. */
const SHARED_WITH_ONE_DIFFERENCE = 10;
/** Significant digits that make agreement on a single value more than chance. */
const TELLING_DIGITS = 5;

/** One value with the precision its paper printed. */
interface Reading {
  readonly deviation: string | undefined;
  /** Half of the last decimal place printed, in the fixed unit. */
  readonly halfStep: number;
  readonly significantDigits: number;
  readonly value: number;
}

/** The readings of one variable in one unit. */
interface VariableReadings {
  /** Variable and unit. */
  readonly key: string;
  readonly readings: readonly Reading[];
  readonly variable: string;
}

/** An analysis ready to be compared. */
interface Comparable {
  /** What earlier reprints added to this analysis, by variable and unit. */
  readonly added: Map<string, readonly Reading[]>;
  readonly analysisId: string;
  /** The readings of `variables`, by variable and unit. */
  readonly byKey: ReadonlyMap<string, readonly Reading[]>;
  readonly citationNumber: number;
  /** Papers whose reprint of this analysis was already found. */
  readonly reprintedBy: Set<number>;
  readonly variables: readonly VariableReadings[];
  readonly year: number;
}

function toReading(value: number, reportedValue: string, deviation: string | undefined): Reading {
  const text = reportedValue.trim().replaceAll(',', '').toLowerCase();
  const [mantissa = '', exponent = '0'] = text.split('e');
  const [, fraction = ''] = mantissa.split('.');
  const digits = mantissa.replace(/[+\-.]/g, '').replace(/^0+/, '');
  // `0.23` in wt% is `2300` in ppm, exact to hundreds. A zero shows no scale and keeps its decimals.
  const scale = value === 0 ? 0 : Math.round(Math.log10(value / Number(text)));
  return {
    deviation: deviation?.trim(),
    // The margin keeps binary noise from deciding a value that falls on the half.
    halfStep: 0.5 * 10 ** (scale + Number(exponent) - fraction.length) * (1 + 1e-9),
    // The zeros that end a whole number may only hold its place.
    significantDigits: (mantissa.includes('.') ? digits : digits.replace(/0+$/, '')).length,
    value,
  };
}

function toComparable(
  { analysisId, measurements }: ReprintCandidate,
  { citationNumber, year = Number.MAX_SAFE_INTEGER }: PublicationRef,
): Comparable {
  const byKey = new Map<string, Reading[]>();
  const variables: VariableReadings[] = [];
  for (const measurement of mergeEqualRepeats(measurements)) {
    const { deviation, reportedValue, unit, value, variable } = measurement;
    if (value === null) continue;
    const reading = toReading(value, reportedValue, deviation);
    const key = JSON.stringify([variable, unit]);
    const readings = byKey.get(key);
    if (readings) {
      readings.push(reading);
    } else {
      const first = [reading];
      byKey.set(key, first);
      variables.push({ key, variable, readings: first });
    }
  }
  return {
    added: new Map(),
    analysisId,
    byKey,
    citationNumber,
    reprintedBy: new Set(),
    variables,
    year,
  };
}

/** True when the two are equal at the smaller number of decimal places. A half rounds either way. */
function agree(a: Reading, b: Reading): boolean {
  return Math.abs(a.value - b.value) <= Math.max(a.halfStep, b.halfStep);
}

/** True when every later reading agrees with an earlier one, so nothing is lost by leaving it out. */
function holdsAll(earlier: readonly Reading[], later: readonly Reading[]): boolean {
  return later.every((reading) => earlier.some((candidate) => agree(reading, candidate)));
}

/** True when two agreeing readings are too alike for chance: five digits, or one deviation. */
function isTelling(a: Reading, b: Reading): boolean {
  return (
    agree(a, b) &&
    ((a.significantDigits >= TELLING_DIGITS && b.significantDigits >= TELLING_DIGITS) ||
      (a.deviation !== undefined && a.deviation === b.deviation))
  );
}

/** The variables both hold in one unit, when the later analysis repeats the earlier one. */
function sharedByReprint(later: Comparable, earlier: Comparable): Set<string> | undefined {
  const pairs = later.variables.flatMap(({ key, readings, variable }) => {
    const counterpart = earlier.byKey.get(key);
    return counterpart ? [{ variable, readings, counterpart }] : [];
  });
  const shared = new Set(pairs.map(({ variable }) => variable));
  const differing = pairs.filter(({ counterpart, readings }) => !holdsAll(counterpart, readings));
  if (differing.length > (shared.size >= SHARED_WITH_ONE_DIFFERENCE ? 1 : 0)) return;
  const isBeyondChance =
    shared.size >= MIN_SHARED ||
    pairs.some(({ counterpart, readings }) =>
      counterpart.some((a) => readings.some((b) => isTelling(a, b))),
    );
  return isBeyondChance ? shared : undefined;
}

/** One variable in one unit over a group's originals, by their position. */
interface Column {
  readonly halfSteps: Float64Array;
  /** NaN, which differs from nothing, where an original has no reading or several. */
  readonly values: Float64Array;
}

/**
 * The analyses of one sample and substance that repeat no earlier one. A much-studied meteorite can
 * have thousands, so a pass over plain columns rules out nearly all of them before any two analyses
 * are compared in full.
 */
class Originals {
  /** Working space of `near`: positions still in question, and whether each differs in a variable. */
  private readonly candidates: Uint32Array;
  private readonly differing: Uint8Array;
  private readonly capacity: number;
  private readonly columns = new Map<string, Column>();
  private readonly found: Comparable[] = [];

  /** @param capacity - Most originals it will hold. */
  constructor(capacity: number) {
    this.capacity = capacity;
    this.candidates = new Uint32Array(capacity);
    this.differing = new Uint8Array(capacity);
  }

  add(original: Comparable): void {
    const position = this.found.push(original) - 1;
    for (const { key, readings } of original.variables) {
      const [reading, ...others] = readings;
      if (!reading || others.length > 0) continue;
      let column = this.columns.get(key);
      if (!column) {
        column = {
          halfSteps: new Float64Array(this.capacity),
          values: new Float64Array(this.capacity).fill(Number.NaN),
        };
        this.columns.set(key, column);
      }
      column.halfSteps[position] = reading.halfStep;
      column.values[position] = reading.value;
    }
  }

  /**
   * Originals that differ from the analysis in no more than one variable, earliest first. One that
   * differs in a second is dropped from the variables still to come, so the work falls off quickly.
   */
  near(analysis: Comparable): Comparable[] {
    const { candidates, differing, found } = this;
    let count = found.length;
    for (let i = 0; i < count; i++) candidates[i] = i;
    differing.fill(0, 0, count);
    for (const { key, readings } of analysis.variables) {
      const [reading, ...others] = readings;
      const column = this.columns.get(key);
      if (!reading || others.length > 0 || !column) continue;
      const { halfStep, value } = reading;
      const { halfSteps, values } = column;
      let kept = 0;
      for (let i = 0; i < count; i++) {
        const position = candidates[i] as number;
        const difference = Math.abs((values[position] as number) - value);
        if (difference > halfStep && difference > (halfSteps[position] as number)) {
          if (differing[position] === 1) continue;
          differing[position] = 1;
        }
        candidates[kept++] = position;
      }
      count = kept;
    }
    return Array.from(candidates.subarray(0, count), (position) => found[position] as Comparable);
  }
}

/**
 * Records what a reprint adds to its original.
 * @returns The variables another reprint had already added with the same values.
 */
function addToOriginal(
  reprint: Comparable,
  original: Comparable,
  shared: ReadonlySet<string>,
): string[] {
  const alreadyAdded: string[] = [];
  for (const { key, readings, variable } of reprint.variables) {
    if (shared.has(variable)) continue;
    const added = original.added.get(key) ?? [];
    if (holdsAll(added, readings)) alreadyAdded.push(variable);
    else original.added.set(key, [...added, ...readings]);
  }
  return alreadyAdded;
}

/** Matches an analysis with the first original it repeats, and records it there. */
function markReprint(
  later: Comparable,
  originals: Originals,
  requested: ReadonlySet<string> | undefined,
): ReprintMark | undefined {
  for (const original of originals.near(later)) {
    if (original.citationNumber === later.citationNumber) continue;
    if (original.reprintedBy.has(later.citationNumber)) continue;
    const shared = sharedByReprint(later, original);
    if (!shared || (requested && shared.isDisjointFrom(requested))) continue;
    original.reprintedBy.add(later.citationNumber);
    const alreadyAdded = addToOriginal(later, original, shared);
    return { original: original.analysisId, repeated: new Set([...shared, ...alreadyAdded]) };
  }
  return;
}

/**
 * Finds the reprints in a set, by the design's three conditions: same sample and substance in
 * different papers, agreement on everything shared, and agreement that chance can't explain. An
 * original absorbs at most one analysis from each later paper, and is never a reprint itself.
 *
 * Analyses without a sample ID or without a paper are never matched. A paper without a year comes
 * after every dated one. Pass only analyses that count: a reprint whose original is filtered out
 * afterwards would lose its values.
 *
 * @param requested - Variable IDs. Only analyses that share one of them are matched, whether or not
 * they agree on it: the one value allowed to differ is a misprint, and it is left out too. Leave
 * this out when every variable was asked for.
 * @returns Marks by the reprint's analysis ID.
 * @throws The signal's reason once the call is cancelled.
 */
export async function findReprints(
  analyses: readonly ReprintCandidate[],
  requested?: readonly string[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, ReprintMark>> {
  const turns = createTurns(signal);
  const requestedSet = requested && new Set(requested);
  type Printing = readonly [ReprintCandidate, PublicationRef];
  /** Analyses with their papers, by sample ID and substance. */
  const bySample = new Map<string, Map<string, Printing[]>>();
  for (const analysis of analyses) {
    const { measurements, publication, sample, substance } = analysis;
    if (sample.id === undefined || !publication) continue;
    if (requestedSet && !measurements.some(({ variable }) => requestedSet.has(variable))) continue;
    const bySubstance = getOrAdd(bySample, sample.id, () => new Map());
    getOrAdd(bySubstance, substance, () => []).push([analysis, publication]);
    if (turns.isOver()) await turns.next();
  }

  const marks = new Map<string, ReprintMark>();
  for (const printings of bySample.values().flatMap((bySubstance) => bySubstance.values())) {
    // A reprint is in another paper than its original, so a sample from one paper has none.
    if (new Set(printings.map(([, { citationNumber }]) => citationNumber)).size === 1) {
      if (turns.isOver(printings.length)) await turns.next();
      continue;
    }
    const group: Comparable[] = [];
    for (const [analysis, publication] of printings) {
      group.push(toComparable(analysis, publication));
      if (turns.isOver(analysis.measurements.length)) await turns.next();
    }
    const originals = new Originals(group.length);
    group.sort(
      (a, b) =>
        a.year - b.year ||
        a.citationNumber - b.citationNumber ||
        compareText(a.analysisId, b.analysisId),
    );
    for (const analysis of group) {
      const mark = markReprint(analysis, originals, requestedSet);
      if (mark) marks.set(analysis.analysisId, mark);
      else originals.add(analysis);
      // The pass over the originals takes about a step for every hundred of them.
      if (turns.isOver(analysis.variables.length + group.length / 100)) await turns.next();
    }
  }
  return marks;
}
