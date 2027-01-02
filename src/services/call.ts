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
const CALL_BUDGET_MS = 50_000;

/** Starts the clock. Call it once, first thing in a handler, and pass the result to every service. */
export function startCall(ctx: Context): Call {
  return { ctx, deadline: Date.now() + CALL_BUDGET_MS, discarded: new Set() };
}

/** Milliseconds left of the call's budget, 0 once it is spent. */
export function remainingMs(call: Call): number {
  return Math.max(0, call.deadline - Date.now());
}

/**
 * Marks a call as best-effort optional work on the same budget and loss tracker. Optional requests
 * yield to required calls in the host pacer, shed immediately during a cooldown, and skip retries.
 */
export function optionalCall(call: Call): Call {
  return { ...call, optional: true };
}

/** Isolates a lookup's losses from other filters resolving in parallel on the same clock. */
export async function readLookup<T>(call: Call, read: (lookup: Call) => Promise<T>) {
  const lookup: Call = { ...call, discarded: new Set() };
  const value = await read(lookup);
  let unread = 0;
  for (const loss of lookup.discarded) {
    call.discarded.add(loss);
    unread += loss.count;
  }
  return { value, unread };
}
