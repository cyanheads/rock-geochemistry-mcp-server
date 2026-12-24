/**
 * @fileoverview Runs a tool with many inputs on fake time, and draws inputs that mean something:
 * generated text names no place or variable, so a tool that is given nothing else never gets as far as
 * an answer.
 * @module tests/helpers/fuzzing
 */

import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { type FuzzReport, fuzzTool } from '@cyanheads/mcp-ts-core/testing/fuzz';
import { expect, vi } from 'vitest';
import { textOf } from './canvas.js';
import { resultOf } from './fake-database.js';
import { watch } from './fake-network.js';
import { readBack } from './markdown.js';
import { unwritten } from './tool-calls.js';

/** Any tool definition. */
export type FuzzedTool = Parameters<typeof fuzzTool>[0];

/** Longer than the 50 s a call may take, so that only a call that never ends runs into it. */
const TIMEOUT_MS = 60_000;

const blank = z.literal('');

/** A field that is blank in about this many of eight inputs. Filters that are all set exclude each other. */
export function blankIn(eighths: number, schema: z.ZodType): z.ZodType {
  const options = Array.from({ length: 8 }, (_, index) => (index < eighths ? blank : schema));
  return z.union(options as [z.ZodType, z.ZodType, ...z.ZodType[]]);
}

/** One name, or a few. */
export const oneOrMore = (...names: [string, ...string[]]) =>
  z.union([z.enum(names), z.array(z.enum(names)).max(3)]);

const DEGREES = z.number().min(-180).max(180);
const YEAR = z.number().int().min(1_960).max(2_026);

/** Numbers around the limits, blank, and as text. */
export const COUNT = z.union([
  blank,
  z.number().int().min(-2).max(30),
  z.enum(['1', '7', '100000']),
]);

/** Codes, aliases, and groups that exist, or nearly. */
export const VARIABLES = z
  .array(
    z.enum(['87Sr/86Sr', 'Cl', 'CPX[MODE]', 'FeO', 'major oxides', 'MgO', 'mgo ', 'TE:Ni', 'δ18O']),
  )
  .max(3);

/** The shared filters with names that exist, or nearly. `samples` isn't on every tool. */
export const FILTERS = {
  database: z.enum(['', 'petdb', 'astromat']),
  features: blankIn(6, oneOrMore('Loihi', 'iceland', 'mid-ocean ridge', 'Antarctic')),
  sample_types: blankIn(6, oneOrMore('basalt', 'BASALTS', 'mafic', 'CI chondrite')),
  tectonic_settings: blankIn(7, oneOrMore('spreading center', 'back-arc basin')),
  material: blankIn(5, z.enum(['any', 'rock', 'glass', 'mineral', 'inclusion', 'component'])),
  minerals: blankIn(7, oneOrMore('olivine', 'garnet')),
  components: blankIn(7, oneOrMore('chondrule', 'matrix')),
  expeditions: blankIn(7, oneOrMore('APOLLO 15', 'A112-25')),
  authors: blankIn(7, oneOrMore('O’Hara', 'Früh-Green, G.', 'Li')),
  laboratories: blankIn(7, oneOrMore('laboratoire pierre süe')),
  publication: blankIn(6, z.enum(['1', '1592', 'doi:10.1029/JB086iB10p09469'])),
  bbox: blankIn(7, z.object({ west: DEGREES, south: DEGREES, east: DEGREES, north: DEGREES })),
  near: blankIn(
    7,
    z.object({ latitude: DEGREES, longitude: DEGREES, radius_km: z.number().min(0).max(2_100) }),
  ),
  polygon: blankIn(7, z.array(z.array(DEGREES).min(2).max(2)).min(2).max(6)),
  year_from: blankIn(7, YEAR),
  year_to: blankIn(7, YEAR),
};

/**
 * The tool with its inputs drawn from `fields`. It reads them through its own schema as always, and
 * every answer is checked for the same data on both surfaces.
 */
export function drawingFrom(
  tool: FuzzedTool,
  fields: z.ZodRawShape,
): { answers(): number; readonly tool: FuzzedTool } {
  let answers = 0;
  const handler: FuzzedTool['handler'] = async (raw, ctx) => {
    const { data: input, error, success } = tool.input.safeParse(raw);
    if (!success) throw validationError(`The input is not valid: ${error.message}`);
    const answer = await tool.handler(input as never, ctx);
    const content = tool.format?.(answer as never) ?? [];
    expect(unwritten(answer, readBack(textOf({ content })))).toEqual([]);
    answers += 1;
    return answer;
  };
  return {
    answers: () => answers,
    tool: { ...tool, handler, input: z.object(fields) } as FuzzedTool,
  };
}

/** Fakes the clock and the timers, and leaves `setImmediate` for {@link fuzz} to wait with. */
export function useFuzzTimers(now: number): void {
  vi.useFakeTimers({
    now,
    toFake: ['Date', 'clearInterval', 'clearTimeout', 'setInterval', 'setTimeout'],
  });
}

/** Runs the helper on fake time, which moves on only when a call waits for it. */
export async function fuzz(tool: FuzzedTool, numRuns: number, seed: number): Promise<FuzzReport> {
  const { outcome, settled } = watch(() =>
    fuzzTool(tool, { numAdversarial: 30, numRuns, seed, timeout: TIMEOUT_MS }),
  );
  while (!settled()) {
    // One timer is the helper's own.
    if (vi.getTimerCount() > 1) await vi.advanceTimersToNextTimerAsync();
    else await new Promise((resolve) => setImmediate(resolve));
  }
  return resultOf(await outcome);
}

/** Nothing but answers and typed errors, without a stack or a path in them. */
export function expectSafe({ crashes, leaks, prototypePollution }: FuzzReport): void {
  expect(crashes).toEqual([]);
  expect(leaks).toEqual([]);
  expect(prototypePollution).toBe(false);
}
