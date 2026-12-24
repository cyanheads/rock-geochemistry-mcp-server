/**
 * @fileoverview The one way every tool takes a count, such as `limit` or `max_analyses`. A value
 * above the cap is served at the cap and the response says so, so a caller never has to guess the
 * largest value a tool accepts.
 * @module mcp-server/tools/shared/count-limit
 */

import { z } from '@cyanheads/mcp-ts-core';
import { notices } from './notices.js';
import { blankAsUnset } from './schemas.js';

/**
 * An integer input without an advertised maximum. `z.int()` would advertise the largest safe
 * integer, which reads as a real limit.
 */
function wholeNumber(minimum: number) {
  return z
    .number()
    .min(minimum)
    .refine(Number.isInteger, 'Send a whole number.')
    .meta({ type: 'integer' });
}

/** A count input and its cap. */
export interface CountLimit {
  /** Caps a requested value. `notice` is set exactly when the cap applied; add it to the notices. */
  apply(requested: number): { readonly notice?: string; readonly value: number };
  /** The input field. */
  readonly schema: z.ZodType<number>;
}

/**
 * Defines a count input.
 *
 * @example
 * ```ts
 * const rows = countLimit({ name: 'limit', counts: 'Statistic rows to return', default: 25, cap: 1_000 });
 * // input:   limit: rows.schema
 * // handler: const { value: limit, notice } = rows.apply(input.limit);
 * ```
 *
 * @param options - `name` is the input's name, for the notice. `counts` starts the description.
 */
export function countLimit(options: {
  readonly cap: number;
  readonly counts: string;
  readonly default: number;
  readonly name: string;
}): CountLimit {
  const { cap, counts, default: fallback, name } = options;
  return {
    schema: blankAsUnset(wholeNumber(1).default(fallback)).describe(
      `${counts}. Default ${fallback}. A larger value than ${cap} is served as ${cap}.`,
    ),
    apply(requested) {
      if (requested <= cap) return { value: requested };
      return { value: cap, notice: notices.countCapped({ name, requested, applied: cap }) };
    },
  };
}

/**
 * The `offset` input.
 *
 * @param counts - What it skips: `'Statistic rows'`.
 */
export function offsetInput(counts: string) {
  return blankAsUnset(wholeNumber(0).default(0)).describe(
    `${counts} to skip. Pass next_offset from the previous response to continue.`,
  );
}
