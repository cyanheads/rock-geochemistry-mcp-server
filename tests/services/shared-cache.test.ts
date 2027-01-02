/**
 * @fileoverview The cache that all callers share: one load for callers that ask at the same time,
 * which goes on while any of them waits, and entries that expire and make room for others.
 * @module tests/services/shared-cache
 */

import { invalidParams, JsonRpcErrorCode, McpError, timeout } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { optionalCall } from '@/services/call.js';
import { tooBroad, upstreamBusy, upstreamUnavailable } from '@/services/errors.js';
import { createSharedCache } from '@/services/shared-cache.js';
import type { Call } from '@/services/types.js';
import { makeCall, watch } from '../helpers/fake-network.js';

const HOUR_MS = 3_600_000;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

function cacheOf(options: { maxWeight?: number; weigh?: (value: string) => number } = {}) {
  return createSharedCache<string>({ maxWeight: 100, ttlMs: HOUR_MS, ...options });
}

/** A load that takes a while and fails with its signal's reason once that fires. */
function slowLoad(value: string, milliseconds: number) {
  return vi.fn(
    ({ ctx: { signal } }: Call) =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => resolve(value), milliseconds);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(signal.reason);
        });
      }),
  );
}

describe('entries', () => {
  it('reports a shared 504 to both callers without spending the second budget on a retry', async () => {
    const cache = cacheOf();
    const error = upstreamUnavailable({
      database: 'petdb',
      cause: timeout('gateway', { status: 504 }),
    });
    const load = vi.fn(async () => {
      throw error;
    });
    const outcomes = await Promise.allSettled([
      cache.get('key', makeCall(), load),
      cache.get('key', makeCall(), load),
    ]);
    expect(outcomes).toEqual([
      { status: 'rejected', reason: error },
      { status: 'rejected', reason: error },
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shares nested losses once across cold, joined and repeated reads without leaking other inputs', async () => {
    const outer = cacheOf();
    const inner = cacheOf();
    const load = async (call: Call) => {
      call.discarded.add({ source: 'sample names', count: 2 });
      return 'data';
    };
    const nested = async (call: Call) => {
      await inner.get('names', call, load);
      return inner.get('names', call, load);
    };
    const first = makeCall();
    const second = makeCall();
    first.discarded.add({ source: 'sample locations', count: 3 });
    await Promise.all([outer.get('a', first, nested), outer.get('a', second, nested)]);
    expect(first.discarded.size).toBe(2);
    expect([...second.discarded]).toEqual([{ source: 'sample names', count: 2 }]);
    const warm = makeCall();
    await outer.get('a', warm, nested);
    await inner.get('names', warm, load);
    expect([...warm.discarded]).toEqual([{ source: 'sample names', count: 2 }]);
  });

  it('are loaded once and then served', async () => {
    const cache = cacheOf();
    const load = vi.fn(async () => 'value');
    expect(await cache.get('key', makeCall(), load)).toBe('value');
    expect(await cache.get('key', makeCall(), load)).toBe('value');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('are separate for each key', async () => {
    const cache = cacheOf();
    expect(await cache.get('a', makeCall(), async () => 'first')).toBe('first');
    expect(await cache.get('b', makeCall(), async () => 'second')).toBe('second');
    expect(await cache.get('a', makeCall(), async () => 'other')).toBe('first');
  });

  it('are served until their lifetime ends, counted from the end of the load', async () => {
    const cache = cacheOf();
    const first = watch(() => cache.get('key', makeCall(), slowLoad('old', 10_000)));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await first.outcome).value).toBe('old');

    await vi.advanceTimersByTimeAsync(HOUR_MS - 1);
    expect(await cache.get('key', makeCall(), async () => 'new')).toBe('old');
    await vi.advanceTimersByTimeAsync(1);
    expect(await cache.get('key', makeCall(), async () => 'new')).toBe('new');
  });

  it('hold a value that is empty', async () => {
    const cache = cacheOf();
    const load = vi.fn(async () => '');
    await cache.get('key', makeCall(), load);
    expect(await cache.get('key', makeCall(), load)).toBe('');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('are not made from a load that failed', async () => {
    const cache = cacheOf();
    const failure = new Error('down');
    await expect(cache.get('key', makeCall(), () => Promise.reject(failure))).rejects.toBe(failure);
    expect(await cache.get('key', makeCall(), async () => 'value')).toBe('value');
  });
});

describe('the bound', () => {
  it('drops the entry used longest ago', async () => {
    const cache = cacheOf({ maxWeight: 2 });
    const load = (value: string) => async () => value;
    await cache.get('a', makeCall(), load('a1'));
    await cache.get('b', makeCall(), load('b1'));
    // Used again, so b is now the oldest.
    await cache.get('a', makeCall(), load('a2'));
    await cache.get('c', makeCall(), load('c1'));
    expect(await cache.get('a', makeCall(), load('a2'))).toBe('a1');
    expect(await cache.get('c', makeCall(), load('c2'))).toBe('c1');
    expect(await cache.get('b', makeCall(), load('b2'))).toBe('b2');
  });

  it('counts weight, not entries', async () => {
    const cache = cacheOf({ maxWeight: 10, weigh: ({ length }) => length });
    await cache.get('a', makeCall(), async () => 'xxxx');
    await cache.get('b', makeCall(), async () => 'yyyy');
    // Eight and three are more than ten, so the older of the two goes.
    await cache.get('c', makeCall(), async () => 'zzz');
    expect(await cache.get('b', makeCall(), async () => 'again')).toBe('yyyy');
    expect(await cache.get('c', makeCall(), async () => 'again')).toBe('zzz');
    expect(await cache.get('a', makeCall(), async () => 'again')).toBe('again');
  });

  it('returns a value that is too heavy to keep, and keeps the others', async () => {
    const cache = cacheOf({ maxWeight: 5, weigh: ({ length }) => length });
    await cache.get('small', makeCall(), async () => 'abc');
    const large = vi.fn(async () => 'abcdefgh');
    expect(await cache.get('large', makeCall(), large)).toBe('abcdefgh');
    expect(await cache.get('large', makeCall(), large)).toBe('abcdefgh');
    expect(large).toHaveBeenCalledTimes(2);
    expect(await cache.get('small', makeCall(), async () => 'xyz')).toBe('abc');
  });
});

describe('callers that ask at the same time', () => {
  it('share one load', async () => {
    const cache = cacheOf();
    const load = slowLoad('value', 1_000);
    const calls = [1, 2, 3].map(() => watch(() => cache.get('key', makeCall(), load)));
    await vi.advanceTimersByTimeAsync(1_000);
    for (const { outcome } of calls) expect((await outcome).value).toBe('value');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('all get the error of a load that fails', async () => {
    const cache = cacheOf();
    const failure = new Error('down');
    const load = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      throw failure;
    });
    const calls = [1, 2].map(() => watch(() => cache.get('key', makeCall(), load)));
    await vi.advanceTimersByTimeAsync(100);
    for (const { outcome } of calls) expect((await outcome).error).toBe(failure);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('callers that go away', () => {
  const reason = new Error('The caller closed the connection.');

  it('leave the load running for the ones still waiting', async () => {
    const cache = cacheOf();
    const load = slowLoad('value', 1_000);
    const first = new AbortController();
    const gone = watch(() => cache.get('key', makeCall({ signal: first.signal }), load));
    const stays = watch(() => cache.get('key', makeCall(), load));
    await vi.advanceTimersByTimeAsync(400);
    first.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(await gone.outcome).toMatchObject({ at: 400, error: reason });

    await vi.advanceTimersByTimeAsync(600);
    expect((await stays.outcome).value).toBe('value');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('stop the load when the last one has gone', async () => {
    const cache = cacheOf();
    const load = slowLoad('value', 1_000);
    const controllers = [new AbortController(), new AbortController()];
    const calls = controllers.map(({ signal }) =>
      watch(() => cache.get('key', makeCall({ signal }), load)),
    );
    await vi.advanceTimersByTimeAsync(100);
    const signal = load.mock.calls[0]?.[0].ctx.signal;
    controllers[0]?.abort(reason);
    expect(signal?.aborted).toBe(false);
    controllers[1]?.abort(reason);
    expect(signal?.aborted).toBe(true);
    for (const { outcome } of calls) expect((await outcome).error).toBe(reason);
  });

  it('do not pass an abandoned load on to the next caller', async () => {
    const cache = cacheOf();
    const controller = new AbortController();
    const gone = watch(() =>
      cache.get('key', makeCall({ signal: controller.signal }), slowLoad('old', 1_000)),
    );
    controller.abort(reason);
    const next = watch(() => cache.get('key', makeCall(), slowLoad('new', 1_000)));
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await gone.outcome).error).toBe(reason);
    expect((await next.outcome).value).toBe('new');
  });

  it('get nothing, not even a cached value, once they have gone', async () => {
    const cache = cacheOf();
    await cache.get('key', makeCall(), async () => 'value');
    const signal = AbortSignal.abort(reason);
    await expect(cache.get('key', makeCall({ signal }), async () => 'value')).rejects.toBe(reason);
  });
});

describe('the time budgets of callers that share a load', () => {
  /** A load that ends with `Timeout` when the call it was given runs out, as the client's do. */
  const boundLoad = (milliseconds: number) =>
    vi.fn(async ({ deadline }: Call) => {
      const left = deadline - Date.now();
      await new Promise((resolve) => setTimeout(resolve, Math.min(left, milliseconds)));
      if (left < milliseconds) throw timeout('The call ran out of time.');
      return 'value';
    });

  it('let one that joined late load again after the first ran out', async () => {
    const cache = cacheOf();
    const load = boundLoad(5_000);
    const first = watch(() => cache.get('key', makeCall({ budgetMs: 2_000 }), load));
    const joined = watch(() => cache.get('key', makeCall({ budgetMs: 50_000 }), load));
    await vi.advanceTimersByTimeAsync(7_000);
    expect((await first.outcome).error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(await joined.outcome).toMatchObject({ at: 7_000, value: 'value' });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('let one that joined late load again after a read was cut short by the first one\u2019s clock', async () => {
    const cache = cacheOf();
    const read = {
      callerSetsMax: false,
      database: 'astromat',
      limit: 10,
      matchingApprox: 9,
    } as const;
    const load = vi.fn(async ({ deadline }: Call) => {
      const left = deadline - Date.now();
      await new Promise((resolve) => setTimeout(resolve, Math.min(left, 5_000)));
      if (left < 5_000) throw tooBroad({ ...read, outOfTime: true });
      return 'value';
    });
    const first = watch(() => cache.get('key', makeCall({ budgetMs: 2_000 }), load));
    const joined = watch(() => cache.get('key', makeCall({ budgetMs: 50_000 }), load));
    await vi.advanceTimersByTimeAsync(7_000);
    expect((await first.outcome).error).toMatchObject({ data: { reason: 'too_broad' } });
    expect(await joined.outcome).toMatchObject({ at: 7_000, value: 'value' });
  });

  it('do not load again what is too large for anyone', async () => {
    const cache = cacheOf();
    const read = {
      callerSetsMax: false,
      database: 'astromat',
      limit: 10,
      matchingApprox: 90,
    } as const;
    const load = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      throw tooBroad({ ...read, outOfTime: false });
    });
    const callers = [0, 1].map(() => watch(() => cache.get('key', makeCall(), load)));
    await vi.advanceTimersByTimeAsync(1_000);
    for (const { outcome } of callers) {
      expect((await outcome).error).toMatchObject({ data: { reason: 'too_broad' } });
    }
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('end the wait of one whose own time runs out before the load does', async () => {
    // It joins with 5 s left, a load that has 50 s and takes 20.
    const cache = cacheOf();
    const load = boundLoad(20_000);
    const first = watch(() => cache.get('key', makeCall({ budgetMs: 50_000 }), load));
    const joined = watch(() => cache.get('key', makeCall({ budgetMs: 5_000 }), load));
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await first.outcome).value).toBe('value');
    const { at, error } = await joined.outcome;
    expect(at).toBe(5_000);
    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
  });
});

describe('peek', () => {
  it('returns cached values without starting a load, and undefined on miss or in-flight load', async () => {
    const cache = cacheOf();
    expect(cache.peek('missing')).toBeUndefined();

    const inFlight = watch(() => cache.get('pending', makeCall(), slowLoad('loaded', 1_000)));
    expect(cache.peek('pending')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await inFlight.outcome).value).toBe('loaded');
    expect(cache.peek('pending')).toBe('loaded');

    await cache.get('empty', makeCall(), async () => '');
    expect(cache.peek('empty')).toBe('');
  });

  it('drops an expired entry on peek and does not refresh LRU order', async () => {
    const cache = cacheOf({ maxWeight: 2 });
    await cache.get('a', makeCall(), async () => 'a1');
    await cache.get('b', makeCall(), async () => 'b1');
    // Peeking `a` must not promote it ahead of `b`.
    expect(cache.peek('a')).toBe('a1');
    await cache.get('c', makeCall(), async () => 'c1');
    expect(cache.peek('a')).toBeUndefined();
    expect(cache.peek('b')).toBe('b1');
    expect(cache.peek('c')).toBe('c1');

    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(cache.peek('b')).toBeUndefined();
  });
});

describe('optional-load isolation', () => {
  it('forwards optional flag to the loader and lets a joining required caller reuse a successful optional load', async () => {
    const cache = cacheOf();
    const seenOptional: (boolean | undefined)[] = [];
    const load = vi.fn(async (call: Call) => {
      seenOptional.push(call.optional);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return 'shared';
    });
    const opt = watch(() => cache.get('key', optionalCall(makeCall()), load));
    const req = watch(() => cache.get('key', makeCall(), load));
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await opt.outcome).value).toBe('shared');
    expect((await req.outcome).value).toBe('shared');
    expect(load).toHaveBeenCalledTimes(1);
    expect(seenOptional).toEqual([true]);
  });

  it.each([
    [
      'upstream_busy',
      () => upstreamBusy({ database: 'petdb', cause: new Error('shed'), retryAfterSeconds: 5 }),
    ],
    [
      'upstream_unavailable',
      () => upstreamUnavailable({ database: 'petdb', cause: new Error('503') }),
    ],
    ['timeout', () => timeout('optional timed out')],
  ])(
    'retries transparently as required when a joining required caller sees an optional load fail with %s',
    async (_name, makeError) => {
      const cache = cacheOf();
      const seenOptional: (boolean | undefined)[] = [];
      const load = vi.fn(async (call: Call) => {
        seenOptional.push(call.optional);
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (call.optional) throw makeError();
        return 'required-value';
      });
      const opt = watch(() => cache.get('key', optionalCall(makeCall()), load));
      const req1 = watch(() => cache.get('key', makeCall(), load));
      const req2 = watch(() => cache.get('key', makeCall(), load));
      await vi.advanceTimersByTimeAsync(1_000);

      expect((await opt.outcome).error).toBeInstanceOf(McpError);
      expect((await req1.outcome).value).toBe('required-value');
      expect((await req2.outcome).value).toBe('required-value');
      // One failed optional load + one shared required retry for both required callers.
      expect(load).toHaveBeenCalledTimes(2);
      expect(seenOptional).toEqual([true, undefined]);
    },
  );

  it('does not retry when a second optional caller joins a failing optional load', async () => {
    const cache = cacheOf();
    const error = upstreamBusy({
      database: 'petdb',
      cause: new Error('shed'),
      retryAfterSeconds: 5,
    });
    const load = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      throw error;
    });
    const opt1 = watch(() => cache.get('key', optionalCall(makeCall()), load));
    const opt2 = watch(() => cache.get('key', optionalCall(makeCall()), load));
    await vi.advanceTimersByTimeAsync(100);
    expect((await opt1.outcome).error).toBe(error);
    expect((await opt2.outcome).error).toBe(error);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not retry non-availability errors or aborted required callers joining an optional load', async () => {
    const cache = cacheOf();
    const badInput = invalidParams('bad parameter');
    const badLoad = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      throw badInput;
    });
    const opt = watch(() => cache.get('bad', optionalCall(makeCall()), badLoad));
    const req = watch(() => cache.get('bad', makeCall(), badLoad));
    await vi.advanceTimersByTimeAsync(100);
    expect((await opt.outcome).error).toBe(badInput);
    expect((await req.outcome).error).toBe(badInput);
    expect(badLoad).toHaveBeenCalledTimes(1);

    const abortReason = new Error('client gone');
    const controller = new AbortController();
    const slowOpt = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      throw upstreamBusy({ database: 'petdb', cause: new Error('shed'), retryAfterSeconds: 5 });
    });
    watch(() => cache.get('abort-key', optionalCall(makeCall()), slowOpt));
    const abortedReq = watch(() =>
      cache.get('abort-key', makeCall({ signal: controller.signal }), slowOpt),
    );
    await vi.advanceTimersByTimeAsync(200);
    controller.abort(abortReason);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await abortedReq.outcome).error).toBe(abortReason);
    expect(slowOpt).toHaveBeenCalledTimes(1);
  });
});
