/**
 * @fileoverview How the EarthChem client behaves when the network, the database, the queue, or the
 * caller's time lets it down. Only `fetch` is replaced. The queue, the retry, and every timeout are
 * the real ones, on fake timers.
 *
 * The numbers come from the design: starts at least 1 s apart, 2 requests at a time, 30 s in the queue,
 * 30 s for one attempt, one retry after 5 s, and 50 s for the whole call.
 * @module tests/services/earthchem/earthchem-client.failures
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleTable } from '@/mcp-server/tools/definitions/build-sample-table.tool.js';
import { getSamples } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { listTerms } from '@/mcp-server/tools/definitions/list-terms.tool.js';
import { searchAnalyses } from '@/mcp-server/tools/definitions/search-analyses.tool.js';
import { searchPublications } from '@/mcp-server/tools/definitions/search-publications.tool.js';
import { searchSamples } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import {
  answerAfter,
  finish,
  hangs,
  installFakeNetwork,
  json,
  makeCall,
  stalls,
  status,
  watch,
} from '../../helpers/fake-network.js';
import { recordedText } from '../../helpers/recorded.js';

const SAMPLE_ID = '827e245c199e5ca0723cddf1c7ce9982';
const profile = () => json(recordedText('petdb-samples-profile'));
const found = { sampleId: SAMPLE_ID, sampleName: 'D516-PC75L 9.5 A' };

let client: EarthchemClient;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
  client = createEarthchemClient('petdb');
});

afterEach(() => {
  client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('one retry', () => {
  it.each([408, 429, 502, 503, 504])(
    'asks once more after 5 s when the first answer is %i',
    async (code) => {
      const network = installFakeNetwork(status(code), profile());
      const { value } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
      expect(value).toMatchObject(found);
      expect(network.requests.map(({ at }) => at)).toEqual([0, 5_000]);
    },
  );

  it.each([
    ['a failed connection', () => new TypeError('fetch failed')],
    ['a page of HTML sent as a success', () => json('<html><body>Bad gateway</body></html>')],
    ['JSON that stops halfway', () => json('{"status":"success","data":[{"sampleId":"827e')],
    ['an empty body', () => json('')],
  ])('asks once more after %s', async (_name, first) => {
    const network = installFakeNetwork(first(), profile());
    const { value } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(value).toMatchObject(found);
    expect(network.requests.map(({ at }) => at)).toEqual([0, 5_000]);
  });

  it('asks the same thing the second time', async () => {
    const network = installFakeNetwork(status(503), profile());
    await finish(() => client.sample(SAMPLE_ID, makeCall()));
    const [first, second] = network.requests;
    expect(second?.url.href).toBe(first?.url.href);
  });

  it.each([
    [408, JsonRpcErrorCode.Timeout],
    [502, JsonRpcErrorCode.ServiceUnavailable],
    [503, JsonRpcErrorCode.ServiceUnavailable],
    [504, JsonRpcErrorCode.Timeout],
  ])('gives up after the second %i', async (code, expected) => {
    const network = installFakeNetwork(status(code), status(code));
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({ code: expected });
    expect(network.requests).toHaveLength(2);
  });

  it('gives up as unavailable after a second failed connection', async () => {
    const network = installFakeNetwork(
      new TypeError('fetch failed'),
      new TypeError('fetch failed'),
    );
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect(network.requests).toHaveLength(2);
  });

  it('gives up as unavailable after a second body that is not JSON, and names the database', async () => {
    const network = installFakeNetwork(json('<html>'), json('<html>'));
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('petdb'),
    });
    expect(network.requests).toHaveLength(2);
  });

  it.each([
    ['an error in place of the list', { message: 'Internal error' }],
    ['a status other than success', { status: 'error', data: [] }],
  ])('reports %s as unavailable, never as an empty answer', async (_name, body) => {
    const network = installFakeNetwork(json(body), json(body));
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ServiceUnavailable });
    expect(network.requests).toHaveLength(2);
  });
});

describe('no retry', () => {
  it.each([
    [400, JsonRpcErrorCode.InvalidParams],
    [401, JsonRpcErrorCode.Unauthorized],
    [403, JsonRpcErrorCode.Forbidden],
    [404, JsonRpcErrorCode.NotFound],
    [409, JsonRpcErrorCode.Conflict],
    [410, JsonRpcErrorCode.InvalidRequest],
    [414, JsonRpcErrorCode.InvalidRequest],
    [422, JsonRpcErrorCode.ValidationError],
    [425, JsonRpcErrorCode.Timeout],
    [500, JsonRpcErrorCode.ServiceUnavailable],
    [501, JsonRpcErrorCode.ServiceUnavailable],
    [520, JsonRpcErrorCode.ServiceUnavailable],
  ])('fails at once on %i', async (code, expected) => {
    const network = installFakeNetwork(status(code), profile());
    const { at, error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({ code: expected, data: { status: code } });
    expect(network.requests).toHaveLength(1);
    expect(at).toBe(0);
  });
});

describe('a database that asks for fewer requests', () => {
  it('waits the seconds in Retry-After instead of its own 5', async () => {
    const network = installFakeNetwork(status(429, { 'retry-after': '12' }), profile());
    const { value } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(value).toMatchObject(found);
    expect(network.requests.map(({ at }) => at)).toEqual([0, 12_000]);
  });

  it('waits until a Retry-After that is a date', async () => {
    const network = installFakeNetwork(
      status(429, { 'retry-after': 'Wed, 23 Dec 2026 12:00:20 GMT' }),
      profile(),
    );
    const { value } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(value).toMatchObject(found);
    expect(network.requests.map(({ at }) => at)).toEqual([0, 20_000]);
  });

  it('becomes upstream_busy with the seconds of the second Retry-After', async () => {
    const network = installFakeNetwork(
      status(429, { 'retry-after': '7' }),
      status(429, { 'retry-after': '40' }),
    );
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(network.requests.map(({ at }) => at)).toEqual([0, 7_000]);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_busy', retryAfter: 40, database: 'petdb' },
      message: expect.stringContaining('40 seconds'),
    });
  });

  it('turns a second Retry-After that is a date into seconds from now', async () => {
    const network = installFakeNetwork(
      status(429, { 'retry-after': 'Wed, 23 Dec 2026 12:00:10 GMT' }),
      status(429, { 'retry-after': 'Wed, 23 Dec 2026 12:00:35 GMT' }),
    );
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(network.requests.map(({ at }) => at)).toEqual([0, 10_000]);
    expect(error).toMatchObject({ data: { reason: 'upstream_busy', retryAfter: 25 } });
  });

  it.each<[string, Record<string, string>]>([
    ['has no Retry-After', {}],
    ['has one that is not a time', { 'retry-after': 'soon' }],
    ['has a blank one', { 'retry-after': '' }],
  ])('says how long the queue stays closed when the answer %s', async (_name, headers) => {
    const network = installFakeNetwork(status(429, headers), status(429, headers));
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(network.requests.map(({ at }) => at)).toEqual([0, 5_000]);
    // The queue stays closed 5 s after the first 429 and twice that after the second.
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: { reason: 'upstream_busy', retryAfter: 10 },
    });
  });

  it('does not wait for a Retry-After that is longer than the call has left', async () => {
    const network = installFakeNetwork(status(429, { 'retry-after': '20' }), profile());
    const { at, error } = await finish(() =>
      client.sample(SAMPLE_ID, makeCall({ budgetMs: 15_000 })),
    );
    expect(at).toBe(0);
    expect(network.requests).toHaveLength(1);
    expect(error).toMatchObject({ data: { reason: 'upstream_busy', retryAfter: 20 } });
  });

  it('does not wait minutes for one', async () => {
    const network = installFakeNetwork(status(429, { 'retry-after': '300' }), profile());
    const { at, error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(at).toBe(0);
    expect(network.requests).toHaveLength(1);
    expect(error).toMatchObject({ data: { reason: 'upstream_busy', retryAfter: 300 } });
  });

  it('holds back every request to that database until then', async () => {
    const network = installFakeNetwork(status(429, { 'retry-after': '10' }));
    network.otherwise(profile);
    const first = watch(() => client.sample(SAMPLE_ID, makeCall()));
    const second = watch(() => client.sample(SAMPLE_ID, makeCall()));
    await vi.runAllTimersAsync();
    expect((await first.outcome).value).toMatchObject(found);
    expect((await second.outcome).value).toMatchObject(found);
    expect(network.requests.map(({ at }) => at)).toEqual([0, 10_000, 11_000]);
  });
});

describe('the shared queue', () => {
  it('starts requests to one database a second apart', async () => {
    const network = installFakeNetwork();
    network.otherwise(profile);
    const calls = [1, 2, 3].map(() => watch(() => client.sample(SAMPLE_ID, makeCall())));
    await vi.runAllTimersAsync();
    for (const { outcome } of calls) expect((await outcome).value).toMatchObject(found);
    expect(network.requests.map(({ at }) => at)).toEqual([0, 1_000, 2_000]);
  });

  it('has at most two requests open at once', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => answerAfter(6_000, profile()));
    const calls = [1, 2, 3].map(() => watch(() => client.sample(SAMPLE_ID, makeCall())));
    await vi.runAllTimersAsync();
    for (const { outcome } of calls) expect((await outcome).value).toMatchObject(found);
    // The third has to wait for the first to finish, at 6 s.
    expect(network.requests.map(({ at }) => at)).toEqual([0, 1_000, 6_000]);
  });

  it('is separate for each database', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => json({ status: 'success', data: [] }));
    const astromat = createEarthchemClient('astromat');
    const calls = [client, astromat].map((each) => watch(() => each.sample('x', makeCall())));
    await vi.runAllTimersAsync();
    for (const { outcome } of calls) expect(await outcome).toHaveProperty('value', undefined);
    expect(network.requests.map(({ at, url }) => [at, url.origin])).toEqual([
      [0, 'https://api.earthchem.org'],
      [0, 'https://api.astromat.org'],
    ]);
    astromat.dispose();
  });

  it('turns away what it cannot start within 30 s, at once and with the seconds to wait', async () => {
    const network = installFakeNetwork();
    network.otherwise(profile);
    const calls = Array.from({ length: 60 }, () =>
      watch(() => client.sample(SAMPLE_ID, makeCall())),
    );
    await vi.advanceTimersByTimeAsync(0);
    // One starts now and 30 more follow a second apart. The next would wait 31 s.
    expect(calls.filter((call) => call.settled())).toHaveLength(30);

    await vi.runAllTimersAsync();
    const outcomes = await Promise.all(calls.map(({ outcome }) => outcome));
    expect(outcomes.slice(0, 31).every(({ value }) => value?.sampleId === SAMPLE_ID)).toBe(true);
    for (const { at, error } of outcomes.slice(31)) {
      expect(at).toBe(0);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'upstream_busy', retryAfter: 31, database: 'petdb' },
      });
    }
    expect(network.requests).toHaveLength(31);
  });

  it('turns away a request that has waited 30 s behind slow ones', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => hangs);
    // Two hold the open places until their attempts end at 30 and 31 s. The third takes the first
    // place to come free, so nothing is left for the fourth.
    const [, , , fourth] = [1, 2, 3, 4].map(() =>
      watch(() => client.sample(SAMPLE_ID, makeCall())),
    );
    await vi.runAllTimersAsync();
    const outcome = await fourth?.outcome;
    expect(outcome?.at).toBe(30_000);
    expect(outcome?.error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: {
        reason: 'upstream_busy',
        retryAfter: expect.toSatisfy((wait: unknown) => Number.isInteger(wait) && Number(wait) > 0),
      },
    });
  });

  it('drops waiting requests at shutdown without sending them', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => hangs);
    const [, , waiting] = [1, 2, 3].map(() => watch(() => client.sample(SAMPLE_ID, makeCall())));
    await vi.advanceTimersByTimeAsync(1_500);
    client.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting?.settled()).toBe(true);
    expect((await waiting?.outcome)?.error).toBeInstanceOf(Error);
    expect(network.requests).toHaveLength(2);
  });
});

describe('the time limit of one attempt', () => {
  it.each([
    ['nothing comes back', hangs],
    ['the body stops halfway', stalls],
  ])('ends the attempt after 30 s when %s, and asks again', async (_name, first) => {
    const network = installFakeNetwork(first, profile());
    const { value } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(value).toMatchObject(found);
    expect(network.requests.map(({ at }) => at)).toEqual([0, 35_000]);
    expect(network.requests[0]?.signal.aborted).toBe(true);
  });
});

describe('the time budget of the call', () => {
  const timedOut = { code: JsonRpcErrorCode.Timeout };

  it.each([0, -1])('sends nothing with %i ms left', async (budgetMs) => {
    const network = installFakeNetwork(profile());
    const { at, error } = await finish(() => client.sample(SAMPLE_ID, makeCall({ budgetMs })));
    expect(error).toMatchObject(timedOut);
    expect(at).toBe(0);
    expect(network.requests).toHaveLength(0);
  });

  it.each([
    ['before the headers', hangs],
    ['during the body', stalls],
  ])('stops an attempt that is still open when it ends, %s', async (_name, answer) => {
    const network = installFakeNetwork(answer, profile());
    const { at, error } = await finish(() =>
      client.sample(SAMPLE_ID, makeCall({ budgetMs: 10_000 })),
    );
    expect(error).toMatchObject(timedOut);
    expect(at).toBe(10_000);
    expect(network.requests).toHaveLength(1);
    expect(network.requests[0]?.signal.aborted).toBe(true);
  });

  it('does not start a wait that it could not finish', async () => {
    const network = installFakeNetwork(answerAfter(4_000, status(503)), profile());
    const { at, error } = await finish(() =>
      client.sample(SAMPLE_ID, makeCall({ budgetMs: 8_000 })),
    );
    expect(error).toMatchObject(timedOut);
    expect(at).toBeLessThanOrEqual(8_000);
    expect(network.requests).toHaveLength(1);
  });

  it('covers both attempts and the wait between them', async () => {
    const network = installFakeNetwork(hangs, hangs);
    const { at, error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject(timedOut);
    // 30 s, then 5 s of waiting, then the 15 s that are left.
    expect(at).toBe(50_000);
    expect(network.requests.map((request) => request.at)).toEqual([0, 35_000]);
  });

  it('covers the time spent in the queue', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => hangs);
    const [, , third] = [50_000, 50_000, 4_000].map((budgetMs) =>
      watch(() => client.sample(SAMPLE_ID, makeCall({ budgetMs }))),
    );
    await vi.advanceTimersByTimeAsync(4_000);
    const outcome = await third?.outcome;
    expect(outcome?.error).toMatchObject(timedOut);
    expect(outcome?.at).toBe(4_000);
    expect(network.requests).toHaveLength(2);
    await vi.runAllTimersAsync();
  });
});

describe('a caller that goes away', () => {
  const reason = new Error('The caller closed the connection.');

  it('gets its own reason and sends nothing when it had already gone', async () => {
    const network = installFakeNetwork(profile());
    const { error } = await finish(() =>
      client.sample(SAMPLE_ID, makeCall({ signal: AbortSignal.abort(reason) })),
    );
    expect(error).toBe(reason);
    expect(network.requests).toHaveLength(0);
  });

  it('leaves the queue with its own reason', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => hangs);
    const controller = new AbortController();
    for (const _ of [1, 2]) watch(() => client.sample(SAMPLE_ID, makeCall()));
    const waiting = watch(() => client.sample(SAMPLE_ID, makeCall({ signal: controller.signal })));
    await vi.advanceTimersByTimeAsync(3_000);
    controller.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(await waiting.outcome).toMatchObject({ at: 3_000, error: reason });
    expect(network.requests).toHaveLength(2);
    await vi.runAllTimersAsync();
  });

  it('is not asked for again while the client waits between attempts', async () => {
    const network = installFakeNetwork(status(503), profile());
    const controller = new AbortController();
    const waiting = watch(() => client.sample(SAMPLE_ID, makeCall({ signal: controller.signal })));
    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort(reason);
    await vi.runAllTimersAsync();
    const { at, error } = await waiting.outcome;
    expect(error).toBe(reason);
    expect(at).toBe(2_000);
    expect(network.requests).toHaveLength(1);
  });

  it.each([
    ['waits for the headers', hangs],
    ['reads the body', stalls],
  ])('stops the request at once while the client %s', async (_name, answer) => {
    const network = installFakeNetwork(answer, profile());
    const controller = new AbortController();
    const open = watch(() => client.sample(SAMPLE_ID, makeCall({ signal: controller.signal })));
    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort(reason);
    await vi.runAllTimersAsync();
    expect((await open.outcome).at).toBe(2_000);
    expect(network.requests).toHaveLength(1);
    expect(network.requests[0]?.signal.aborted).toBe(true);
  });

  it.each([
    ['waits for the headers', hangs],
    ['reads the body', stalls],
  ])('gets its own reason while the client %s', async (_name, answer) => {
    installFakeNetwork(answer, profile());
    const controller = new AbortController();
    const open = watch(() => client.sample(SAMPLE_ID, makeCall({ signal: controller.signal })));
    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort(reason);
    await vi.runAllTimersAsync();
    expect((await open.outcome).error).toBe(reason);
  });

  it('frees its place for the next request', async () => {
    const network = installFakeNetwork(hangs, hangs, profile());
    const controller = new AbortController();
    watch(() => client.sample(SAMPLE_ID, makeCall({ signal: controller.signal })));
    watch(() => client.sample(SAMPLE_ID, makeCall()));
    const next = watch(() => client.sample(SAMPLE_ID, makeCall()));
    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect((await next.outcome).value).toMatchObject(found);
    expect(network.requests.map(({ at }) => at)).toEqual([0, 1_000, 5_000]);
    await vi.runAllTimersAsync();
  });
});

describe('upstream_unavailable on database outages', () => {
  it.each([
    [500, JsonRpcErrorCode.ServiceUnavailable, 1],
    [502, JsonRpcErrorCode.ServiceUnavailable, 2],
    [503, JsonRpcErrorCode.ServiceUnavailable, 2],
    [504, JsonRpcErrorCode.Timeout, 2],
    [520, JsonRpcErrorCode.ServiceUnavailable, 1],
  ])(
    'classifies HTTP %i as upstream_unavailable while keeping code %i',
    async (code, expected, attempts) => {
      const network = installFakeNetwork(status(code), status(code));
      const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
      expect(error).toMatchObject({
        code: expected,
        message: expect.stringContaining('petdb'),
        data: {
          reason: 'upstream_unavailable',
          database: 'petdb',
          retryable: true,
          status: code,
        },
      });
      expect((error as McpError).cause).toBeInstanceOf(McpError);
      expect(network.requests).toHaveLength(attempts);
    },
  );

  it('classifies a failed network connection as upstream_unavailable without status', async () => {
    const network = installFakeNetwork(
      new TypeError('fetch failed'),
      new TypeError('fetch failed'),
    );
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('petdb'),
      data: {
        reason: 'upstream_unavailable',
        database: 'petdb',
        retryable: true,
      },
    });
    expect((error as McpError).data).not.toHaveProperty('status');
    expect(network.requests).toHaveLength(2);
  });

  it.each([
    ['an HTML maintenance page with HTTP 200', json('<html><body>Maintenance</body></html>')],
    [
      'a non-success JSON envelope with HTTP 200',
      json({ status: 'error', message: 'index_closed_exception', data: [] }),
    ],
  ])(
    'classifies %s as upstream_unavailable without leaking upstream text',
    async (_name, reply) => {
      const network = installFakeNetwork();
      network.otherwise(() => reply.clone());
      const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: expect.stringContaining('petdb'),
        data: {
          reason: 'upstream_unavailable',
          database: 'petdb',
          retryable: true,
        },
      });
      expect((error as Error).message).not.toContain('index_closed_exception');
      expect((error as Error).message).not.toContain('Maintenance');
      expect(network.requests).toHaveLength(2);
    },
  );

  it('does not classify HTTP 501 (retryable: false) as upstream_unavailable', async () => {
    const network = installFakeNetwork(status(501));
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { status: 501, retryable: false },
    });
    expect((error as McpError).data?.reason).not.toBe('upstream_unavailable');
    expect(network.requests).toHaveLength(1);
  });

  it('does not classify changedUpstream (retryable: false) as upstream_unavailable', async () => {
    const network = installFakeNetwork(
      json({ status: 'success', data: [{ sampleName: 'no-id' }] }),
    );
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { retryable: false },
    });
    expect((error as McpError).data?.reason).not.toBe('upstream_unavailable');
    expect(network.requests).toHaveLength(1);
  });

  it.each([
    [
      'HTTP 429',
      status(429, { 'retry-after': '40' }),
      JsonRpcErrorCode.RateLimited,
      'upstream_busy',
    ],
    ['HTTP 400', status(400), JsonRpcErrorCode.InvalidParams, undefined],
    ['HTTP 408', status(408), JsonRpcErrorCode.Timeout, undefined],
  ])('keeps %s out of upstream_unavailable', async (_name, reply, expectedCode, expectedReason) => {
    const network = installFakeNetwork();
    network.otherwise(() => reply.clone());
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({ code: expectedCode });
    expect((error as McpError).data?.reason).toBe(expectedReason);
  });

  it('keeps call deadline expiry as retry_deadline_exceeded, not upstream_unavailable', async () => {
    installFakeNetwork(hangs, hangs);
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'retry_deadline_exceeded' },
    });
  });

  it('keeps caller abort as the caller reason, not upstream_unavailable', async () => {
    const abortReason = new Error('caller cancelled');
    installFakeNetwork(status(503));
    const { error } = await finish(() =>
      client.sample(SAMPLE_ID, makeCall({ signal: AbortSignal.abort(abortReason) })),
    );
    expect(error).toBe(abortReason);
  });

  it('declares upstream_unavailable on all seven database-reading tools', () => {
    const dbTools = [
      summarizeValues,
      buildSampleTable,
      searchAnalyses,
      searchSamples,
      getSamples,
      searchPublications,
      listTerms,
    ];
    for (const definition of dbTools) {
      const entry = definition.errors?.find(({ reason }) => reason === 'upstream_unavailable');
      expect(entry, `${definition.name} should declare upstream_unavailable`).toMatchObject({
        reason: 'upstream_unavailable',
        code: JsonRpcErrorCode.ServiceUnavailable,
        retryable: true,
        thrownBy: 'service',
      });
      expect(entry?.recovery).toMatch(/few minutes/i);
      expect(entry?.recovery).toMatch(/database/i);
    }
  });

  it.each([
    [502, JsonRpcErrorCode.ServiceUnavailable],
    [504, JsonRpcErrorCode.Timeout],
  ])(
    'surfaces reason, retryable, and recovery hint on both error data and content[] for HTTP %i',
    async (httpStatus, expectedCode) => {
      initDatabaseSources();
      try {
        const network = installFakeNetwork();
        network.otherwise(() => status(httpStatus));
        const { value: result } = await finish(() =>
          runToolContract(getSamples, {
            database: 'petdb',
            samples: ['ALV-519-4-1'],
            limit: undefined,
          }),
        );
        expect(result?.isError).toBe(true);
        const structured = result?.structuredContent as {
          error?: {
            code?: number;
            data?: {
              database?: string;
              reason?: string;
              recovery?: { hint?: string };
              retryable?: boolean;
              status?: number;
            };
            message?: string;
          };
        };
        expect(structured.error).toMatchObject({
          code: expectedCode,
          data: {
            reason: 'upstream_unavailable',
            database: 'petdb',
            retryable: true,
            status: httpStatus,
            recovery: {
              hint: expect.stringMatching(/few minutes.*database.*sample IDs.*citation numbers/i),
            },
          },
        });
        const hint = structured.error?.data?.recovery?.hint ?? '';
        const textBlock = result?.content?.[0];
        expect(textBlock?.type).toBe('text');
        const contentText = textBlock?.type === 'text' ? textBlock.text : '';
        expect(contentText).toContain('petdb');
        expect(contentText).toContain(hint);
        expect(contentText).toContain('upstream_unavailable');
      } finally {
        disposeDatabaseSources();
      }
    },
  );
});
