/**
 * @fileoverview The time budget of one tool call.
 * @module services/call
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { Call } from './types.js';

/**
 * Time one tool call may spend, name lookups, queueing, retries, and pages together. Clients commonly
 * give up at 60 s, so this leaves room to answer with what was read.
 */
export const CALL_BUDGET_MS = 50_000;

/** Starts the clock. Call it once, first thing in a handler, and pass the result to every service. */
export function startCall(ctx: Context): Call {
  return { ctx, deadline: Date.now() + CALL_BUDGET_MS };
}

/** Milliseconds left of the call's budget, 0 once it is spent. */
export function remainingMs(call: Call): number {
  return Math.max(0, call.deadline - Date.now());
}
