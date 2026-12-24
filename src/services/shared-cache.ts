/**
 * @fileoverview In-process cache shared by all callers. Callers that ask for the same key at the same
 * time share one load, which is aborted only when every caller waiting on it has gone.
 * @module services/shared-cache
 */

import { timeout } from '@cyanheads/mcp-ts-core/errors';
import { remainingMs } from './call.js';
import { ranOutOfTime } from './errors.js';
import type { Call } from './types.js';

/** Limits of one cache. */
interface SharedCacheOptions<T> {
  /** Total weight kept. The least recently used entries go first. */
  readonly maxWeight: number;
  /** How long an entry is served, counted from the end of its load. */
  readonly ttlMs: number;
  /**
   * Weight of one entry. Every entry weighs 1 without it. A key made from a caller's filters can be
   * thousands of characters long, so count it too where the value can be small.
   */
  readonly weigh?: (value: T, key: string) => number;
}

/** A cache of loaded values. Values are shared, so callers must not change them in place. */
export interface SharedCache<T> {
  /**
   * Returns the cached value or loads it. A failed load is not kept, and every caller waiting on it
   * gets its error.
   *
   * @param load - Receives a call whose signal belongs to the shared load. Use that call, not the
   * caller's own, for everything the load does.
   * @throws The load's error, the caller's own abort reason as soon as its signal fires, or `Timeout`
   * when a caller that joined a running load has no time left to wait for it.
   */
  get(key: string, call: Call, load: (call: Call) => Promise<T>): Promise<T>;
}

interface Entry<T> {
  readonly expiresAt: number;
  readonly value: T;
  readonly weight: number;
}

interface Load<T> {
  readonly controller: AbortController;
  readonly promise: Promise<T>;
  waiting: number;
}

/** Creates an empty cache. */
export function createSharedCache<T>(options: SharedCacheOptions<T>): SharedCache<T> {
  const { maxWeight, ttlMs, weigh = () => 1 } = options;
  // A Map iterates in insertion order, and a hit is reinserted, so the first entry is the oldest used.
  const entries = new Map<string, Entry<T>>();
  const loads = new Map<string, Load<T>>();
  let totalWeight = 0;

  function remove(key: string, entry: Entry<T>): void {
    entries.delete(key);
    totalWeight -= entry.weight;
  }

  function read(key: string): Entry<T> | undefined {
    const entry = entries.get(key);
    if (!entry) return;
    if (entry.expiresAt <= Date.now()) {
      remove(key, entry);
      return;
    }
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function store(key: string, value: T): void {
    const replaced = entries.get(key);
    if (replaced) remove(key, replaced);
    const weight = weigh(value, key);
    if (weight > maxWeight) return;
    entries.set(key, { value, weight, expiresAt: Date.now() + ttlMs });
    totalWeight += weight;
    for (const [oldestKey, oldest] of entries) {
      if (totalWeight <= maxWeight) return;
      remove(oldestKey, oldest);
    }
  }

  async function run(
    key: string,
    call: Call,
    controller: AbortController,
    load: (call: Call) => Promise<T>,
  ): Promise<T> {
    const value = await load({
      ctx: { ...call.ctx, signal: controller.signal },
      deadline: call.deadline,
    });
    store(key, value);
    return value;
  }

  function start(key: string, call: Call, load: (call: Call) => Promise<T>): Load<T> {
    const controller = new AbortController();
    const promise = run(key, call, controller, load);
    const started: Load<T> = { controller, promise, waiting: 0 };
    loads.set(key, started);
    // An abandoned load may have been replaced already, and must not take the newer one with it.
    const settle = () => {
      if (loads.get(key) === started) loads.delete(key);
    };
    promise.then(settle, settle);
    return started;
  }

  /** @param limitMs - Longest wait. Left out for the caller whose clock the load itself runs on. */
  function wait(key: string, shared: Load<T>, signal: AbortSignal, limitMs?: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const leave = (reason: unknown) => {
        stopWaiting();
        shared.waiting -= 1;
        if (shared.waiting === 0) {
          if (loads.get(key) === shared) loads.delete(key);
          shared.controller.abort(reason);
        }
        reject(reason);
      };
      const onAbort = () => leave(signal.reason);
      const timer =
        limitMs === undefined
          ? undefined
          : setTimeout(
              () => leave(timeout('This call ran out of time while its data was being read.')),
              limitMs,
            );
      const stopWaiting = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      shared.waiting += 1;
      signal.addEventListener('abort', onAbort, { once: true });
      shared.promise.finally(stopWaiting).then(resolve, reject);
    });
  }

  async function get(key: string, call: Call, load: (call: Call) => Promise<T>): Promise<T> {
    const { signal } = call.ctx;
    signal.throwIfAborted();
    const cached = read(key);
    if (cached) return cached.value;
    const running = loads.get(key);
    try {
      return running
        ? await wait(key, running, signal, remainingMs(call))
        : await wait(key, start(key, call, load), signal);
    } catch (error) {
      // The load runs on the clock of the caller that started it. One that joined later has time left.
      if (running && ranOutOfTime(error) && !signal.aborted && remainingMs(call) > 0) {
        return get(key, call, load);
      }
      throw error;
    }
  }

  return { get };
}
