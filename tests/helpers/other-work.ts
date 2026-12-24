/**
 * @fileoverview Stands for the other calls that a process has to answer, for tests of long
 * computations. It counts turns of the event loop, so it needs the real `setImmediate`.
 * @module tests/helpers/other-work
 */

/**
 * Starts work that queues itself again each time it runs.
 *
 * @param onTurn - Called with the number of turns so far.
 * @returns A function that ends the work and gives the number of turns it got.
 */
export function startOtherWork(onTurn: (turns: number) => void = () => {}): () => number {
  let turns = 0;
  const work = () => {
    turns += 1;
    onTurn(turns);
    next = setImmediate(work);
  };
  let next = setImmediate(work);
  return () => {
    clearImmediate(next);
    return turns;
  };
}
