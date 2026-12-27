/**
 * @fileoverview Count inputs share one policy for the advertised cap and the response above it.
 * @module mcp-server/tools/shared/count-limit
 */

import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { getServerConfig } from '../../../config/server-config.js';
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
  /** Above the cap, returns a notice or throws limit_above_cap when clamping is off. */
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
  const { clampLimits } = getServerConfig();
  return {
    schema: blankAsUnset(wholeNumber(1).default(fallback)).describe(
      `${counts}. Default ${fallback}. Maximum ${cap}. Larger counts are ${clampLimits ? 'lowered to the maximum with a notice' : 'rejected'}.`,
    ),
    apply(requested) {
      if (requested <= cap) return { value: requested };
      if (!clampLimits) {
        throw validationError(`${name} was ${requested}, above the maximum of ${cap}.`, {
          reason: 'limit_above_cap',
        });
      }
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
