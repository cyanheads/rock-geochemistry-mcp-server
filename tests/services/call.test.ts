/**
 * @fileoverview The clock of one tool call.
 * @module tests/services/call
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { optionalCall, readLookup, remainingMs, startCall } from '@/services/call.js';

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

it('isolates lookup losses from parallel work while forwarding them to the parent call', async () => {
  const call = startCall(createMockContext());
  call.discarded.add({ source: 'other', count: 5 });
  const result = await readLookup(call, async (lookup) => {
    expect(lookup.deadline).toBe(call.deadline);
    expect(lookup.discarded).not.toBe(call.discarded);
    lookup.discarded.add({ source: 'vocab', count: 2 });
    return 'ok';
  });
  expect(result).toEqual({ value: 'ok', unread: 2 });
  expect(call.discarded.size).toBe(2);
});

it('marks a call as optional while sharing the same context, deadline, and loss set', async () => {
  const call = startCall(createMockContext());
  const optional = optionalCall(call);
  expect(optional.optional).toBe(true);
  expect(call.optional).toBeUndefined();
  expect(optional.ctx).toBe(call.ctx);
  expect(optional.deadline).toBe(call.deadline);
  expect(optional.discarded).toBe(call.discarded);

  await readLookup(optional, async (lookup) => {
    expect(lookup.optional).toBe(true);
    lookup.discarded.add({ source: 'vocab', count: 1 });
  });
  expect(call.discarded.size).toBe(1);
});
