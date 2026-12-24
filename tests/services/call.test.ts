/**
 * @fileoverview The clock of one tool call.
 * @module tests/services/call
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { remainingMs, startCall } from '@/services/call.js';

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

it('gives a call 50 s from its start', () => {
  const ctx = createMockContext();
  const call = startCall(ctx);
  expect(call.ctx).toBe(ctx);
  expect(new Date(call.deadline).toISOString()).toBe('2026-12-23T12:00:50.000Z');
  expect(remainingMs(call)).toBe(50_000);
});

it('counts down to zero and stays there', () => {
  const call = startCall(createMockContext());
  vi.advanceTimersByTime(49_999);
  expect(remainingMs(call)).toBe(1);
  vi.advanceTimersByTime(1);
  expect(remainingMs(call)).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(remainingMs(call)).toBe(0);
});
