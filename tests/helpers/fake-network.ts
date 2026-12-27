/**
 * @fileoverview A scripted stand-in for `fetch`, the only thing the client's tests replace. The queue,
 * the retry, and the timeouts around it are the real ones, run on fake timers.
 *
 * It aborts the way a real `fetch` does: the pending promise, or the body being read, rejects with the
 * signal's own reason.
 * @module tests/helpers/fake-network
 */

import { setImmediate } from 'node:timers/promises';
import { createMockContext, type MockContextLogger } from '@cyanheads/mcp-ts-core/testing';
import { vi } from 'vitest';
import type { Call } from '@/services/types.js';

/** One request as the network saw it. */
export interface SentRequest {
  /** Milliseconds between the installation of the fake and the request. */
  readonly at: number;
  readonly headers: Headers;
  /** Query parameters, decoded. */
  readonly parameters: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly url: URL;
}

/** One scripted answer. An `Error` is a connection that failed. */
export type Answer = Error | Response | ((request: SentRequest) => Promise<Response>);

function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** Never answers. */
export const hangs: Answer = ({ signal }) => untilAborted(signal);

/** Sends headers and the start of a body, then nothing more. */
export const stalls: Answer = ({ signal }) => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"status":"success","data":['));
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    },
  });
  return Promise.resolve(new Response(body, { status: 200 }));
};

/** Gives an answer after a delay. */
export function answerAfter(milliseconds: number, answer: Response): Answer {
  return async ({ signal }) => {
    const wait = new Promise((resolve) => setTimeout(resolve, milliseconds));
    await Promise.race([wait, untilAborted(signal)]);
    return answer;
  };
}

/** A successful answer with this body. */
export function json(body: unknown): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** An answer with this HTTP status. */
export function status(code: number, headers: Record<string, string> = {}): Response {
  return new Response('<html><body>upstream text</body></html>', { status: code, headers });
}

/** The fake, and what was sent to it. */
export interface FakeNetwork {
  /** Adds answers to give, one per request in order. */
  answer(...answers: readonly Answer[]): void;
  /** Gives this to every request that no scripted answer is left for. */
  otherwise(make: (request: SentRequest) => Answer): void;
  readonly requests: readonly SentRequest[];
}

/**
 * Replaces `fetch` until `vi.unstubAllGlobals()`. A request without an answer fails like a broken
 * connection, so check `requests` as well as the outcome.
 */
export function installFakeNetwork(...answers: readonly Answer[]): FakeNetwork {
  const queue = [...answers];
  const requests: SentRequest[] = [];
  const startedAt = Date.now();
  let fallback: (request: SentRequest) => Answer = ({ url }) =>
    new Error(`No answer is scripted for ${url.href}`);

  const fakeFetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const request: SentRequest = {
      at: Date.now() - startedAt,
      headers: new Headers(init.headers),
      parameters: Object.fromEntries(url.searchParams),
      signal: init.signal ?? new AbortController().signal,
      url,
    };
    requests.push(request);
    const answer = queue.shift() ?? fallback(request);
    if (answer instanceof Error) throw answer;
    return answer instanceof Response ? answer : await answer(request);
  };
  vi.stubGlobal('fetch', fakeFetch);

  return {
    requests,
    answer(...more) {
      queue.push(...more);
    },
    otherwise(make) {
      fallback = make;
    },
  };
}

/** One tool call's context and time budget. */
export function makeCall(options: { budgetMs?: number; signal?: AbortSignal } = {}): Call & {
  readonly logged: MockContextLogger['calls'];
} {
  const { budgetMs = 50_000, signal } = options;
  const ctx = createMockContext(signal ? { signal } : {});
  return {
    ctx,
    deadline: Date.now() + budgetMs,
    discarded: new Set(),
    logged: (ctx.log as MockContextLogger).calls,
  };
}

/** How a promise ended, and when. */
export type Outcome<T> =
  | { readonly at: number; readonly error: unknown; readonly value?: never }
  | { readonly at: number; readonly error?: never; readonly value: T };

/**
 * Watches a promise so that it can settle while the clock is being advanced. `at` is in milliseconds
 * from this call.
 */
export function watch<T>(start: () => Promise<T>): {
  readonly outcome: Promise<Outcome<T>>;
  settled(): boolean;
} {
  const startedAt = Date.now();
  let isSettled = false;
  const settle = <R>(result: R) => {
    isSettled = true;
    return { at: Date.now() - startedAt, ...result };
  };
  const outcome = new Promise<T>((resolve) => resolve(start())).then(
    (value) => settle({ value }),
    (error: unknown) => settle({ error }),
  );
  return { outcome, settled: () => isSettled };
}

/**
 * Starts something and advances the clock until it has ended and nothing is left to wait for. A long
 * computation takes real turns of the event loop, and can wait for the clock again after one.
 */
export async function finish<T>(start: () => Promise<T>): Promise<Outcome<T>> {
  const { outcome, settled } = watch(start);
  await vi.runAllTimersAsync();
  while (!settled()) {
    await setImmediate();
    await vi.runAllTimersAsync();
  }
  return outcome;
}
