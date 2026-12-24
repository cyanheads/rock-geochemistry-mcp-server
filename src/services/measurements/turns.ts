/**
 * @fileoverview Splits a long computation into turns, so that other calls are answered in between and
 * a cancelled one stops.
 * @module services/measurements/turns
 */

import { setImmediate } from 'node:timers/promises';

/** Steps in one turn. A step is the work on one value, so a turn takes some milliseconds. */
const STEPS_PER_TURN = 5_000;

/**
 * Counts the steps of one computation. Its loops read
 * `if (turns.isOver(steps)) await turns.next();` after each piece of work, which costs nothing until a
 * turn is over.
 */
export interface Turns {
  /** Counts the steps just done, 1 unless given, and tells whether the turn is over. */
  isOver(steps?: number): boolean;
  /**
   * Lets other work in and starts the next turn.
   *
   * @throws The signal's reason once the call is cancelled.
   */
  next(): Promise<void>;
}

/** Starts the first turn of a computation. */
export function createTurns(signal?: AbortSignal): Turns {
  let steps = 0;
  return {
    isOver(done = 1) {
      steps += done;
      return steps >= STEPS_PER_TURN;
    },
    async next() {
      steps = 0;
      await setImmediate();
      signal?.throwIfAborted();
    },
  };
}
