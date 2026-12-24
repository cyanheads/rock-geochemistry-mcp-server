/**
 * @fileoverview What the EarthChem client takes from a database: replies up to a size, whatever the
 * pieces they come in, and IDs that can stand in a path. Only `fetch` is replaced.
 * @module tests/services/earthchem/earthchem-client.replies
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { finish, installFakeNetwork, json, makeCall } from '../../helpers/fake-network.js';

const MEGABYTE = 1_000_000;
const SAMPLE_ID = '827e245c199e5ca0723cddf1c7ce9982';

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

/** Made up: a reply that starts with this text and goes on with spaces, a megabyte at a time. */
function longReply(start: string, bytes: number) {
  const seen = { isCancelled: false, sent: 0 };
  const first = new TextEncoder().encode(start);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const size = Math.min(MEGABYTE, bytes - seen.sent);
      if (size === 0) {
        controller.close();
        return;
      }
      const piece = new Uint8Array(size).fill(0x20);
      if (seen.sent === 0) piece.set(first);
      seen.sent += size;
      controller.enqueue(piece);
    },
    cancel() {
      seen.isCancelled = true;
    },
  });
  return { response: new Response(body, { status: 200 }), seen };
}

describe('the size of a reply', () => {
  it('can be 64 MB', async () => {
    const { response } = longReply('{"status":"success","data":[]}', 64 * MEGABYTE);
    installFakeNetwork(response);
    const outcome = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(outcome.error).toBeUndefined();
  });

  it('can be no more: the read stops there, says so, and is not repeated', async () => {
    const { response, seen } = longReply('{"status":"success","data":[]}', 100 * MEGABYTE);
    const network = installFakeNetwork(response, json({ status: 'success', data: [] }));
    const { error } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringMatching(/petdb.*64 MB/),
    });
    expect(network.requests).toHaveLength(1);
    expect(seen.isCancelled).toBe(true);
    expect(seen.sent).toBeLessThan(70 * MEGABYTE);
  });

  it('says nothing about where a letter is cut between two pieces', async () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        status: 'success',
        data: [{ sampleId: SAMPLE_ID, sampleName: 'Lōʻihi 1' }],
      }),
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    installFakeNetwork(new Response(body, { status: 200 }));
    const { value } = await finish(() => client.sample(SAMPLE_ID, makeCall()));
    expect(value?.sampleName).toBe('Lōʻihi 1');
  });
});

describe('an ID that cannot stand in a path', () => {
  it.each(['.', '..', 'AB\ud800'])('%j is refused before any request', async (id) => {
    const network = installFakeNetwork(json({ status: 'success', data: [] }));
    for (const ask of [
      () => client.sample(id, makeCall()),
      () => client.citationMethods(id, makeCall()),
    ]) {
      const { error } = await finish(async () => ask());
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: expect.stringContaining('petdb'),
      });
    }
    expect(network.requests).toEqual([]);
  });

  it.each([
    ['...', '/v5/samples/...'],
    ['a/../b', '/v5/samples/a%2F..%2Fb'],
    ['15555,209', '/v5/samples/15555%2C209'],
  ])('is not %j, which is sent as %s', async (id, path) => {
    const network = installFakeNetwork(json({ status: 'success', data: [] }));
    await finish(() => client.sample(id, makeCall()));
    expect(network.requests.map(({ url }) => url.pathname)).toEqual([path]);
  });
});
