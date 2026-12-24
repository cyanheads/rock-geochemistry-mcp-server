/**
 * @fileoverview Which canvases the budget drops for a new build, and when it finds no room.
 * @module tests/services/canvas/canvas-budget
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CANVAS_LIMITS,
  type CanvasBudget,
  createCanvasBudget,
} from '@/services/canvas/canvas-budget.js';

const MINUTE = 60_000;

let budget: CanvasBudget;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T12:00:00.000Z'), toFake: ['Date'] });
  budget = createCanvasBudget({ keptMs: 10 * MINUTE, mostCanvases: 3, mostRows: 100 });
});

afterEach(() => {
  vi.useRealTimers();
});

const pass = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);

/** Stages a table, and returns the canvases that made room, or `undefined` when there was none. */
function hold(canvasId: string, rows: number, table = `t_${canvasId}`): string[] | undefined {
  const claim = budget.claim(rows);
  claim?.keep({ canvasId, rowsByTable: new Map([[table, rows]]), tenantId: 'default' });
  return claim?.dropped.map((held) => held.canvasId);
}

describe('makes room', () => {
  it('by dropping the least recently used canvas first, and no more than it needs', () => {
    hold('a', 30);
    pass(1);
    hold('b', 30);
    pass(1);
    hold('c', 30);
    pass(20);
    budget.touch('a');
    pass(11);
    expect(hold('d', 30)).toEqual(['b']);
    expect(hold('e', 60)).toEqual(['c', 'a']);
  });

  it('for the number of canvases as for their rows', () => {
    hold('a', 1);
    pass(1);
    hold('b', 1);
    hold('c', 1);
    pass(10);
    expect(hold('d', 1)).toEqual(['a']);
  });

  it('naming the tables and the tenant of what it drops', () => {
    hold('a', 90, 'samples_ab12c');
    pass(10);
    expect(budget.claim(20)?.dropped).toEqual([
      { canvasId: 'a', tables: ['samples_ab12c'], tenantId: 'default' },
    ]);
  });

  it('only from canvases that nobody used in the last ten minutes', () => {
    hold('a', 90);
    pass(9);
    expect(hold('b', 20)).toBeUndefined();
    pass(1);
    expect(hold('b', 20)).toEqual(['a']);
  });

  it('dropping nothing when even all idle canvases are not enough', () => {
    hold('idle', 40);
    pass(10);
    hold('fresh', 50);
    expect(hold('c', 60)).toBeUndefined();
    expect(hold('d', 10)).toEqual([]);
  });

  it('without dropping the canvas that the build stages on', () => {
    hold('a', 50);
    pass(1);
    hold('b', 50);
    pass(10);
    expect(budget.claim(10, 'a')?.dropped.map(({ canvasId }) => canvasId)).toEqual(['b']);
  });
});

describe('counts', () => {
  it('a claim at once, so two builds cannot take the same room', () => {
    expect(budget.claim(60)).toBeDefined();
    expect(budget.claim(60)).toBeUndefined();
  });

  it('a claim that is still being staged as in use, however long it takes', () => {
    budget.claim(60);
    pass(60);
    expect(budget.claim(60)).toBeUndefined();
  });

  it('nothing for a cancelled claim', () => {
    budget.claim(90)?.cancel();
    expect(hold('a', 90)).toEqual([]);
    budget.claim(10, 'a')?.cancel();
    expect(hold('b', 10)).toEqual([]);
  });

  it('nothing for a table or a canvas that is gone', () => {
    hold('a', 90);
    budget.forgetTable('a', 't_a');
    expect(hold('b', 90)).toEqual([]);
    budget.forget('b');
    expect(hold('c', 90)).toEqual([]);
  });

  it('a build larger than the budget when it is the only one', () => {
    expect(hold('a', 500)).toEqual([]);
    expect(hold('b', 1)).toBeUndefined();
    pass(10);
    expect(hold('b', 500)).toEqual(['a']);
  });
});

it('holds the largest build beside others by default', () => {
  // 20,000 analyses with 40 values each, and a row for each analysis.
  expect(CANVAS_LIMITS.mostRows).toBeGreaterThan(20_000 * 41);
});
