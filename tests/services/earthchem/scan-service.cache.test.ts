/**
 * @fileoverview Which scans are served from the cache and which read again, seen from the network.
 * `shared-cache.test.ts` covers the cache itself.
 * @module tests/services/earthchem/scan-service.cache
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { analysisRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import { createScanCache, createScanService } from '@/services/earthchem/scan-service.js';
import type { Call, ResolvedQuery, ScanOptions } from '@/services/types.js';
import { createVocabularyService } from '@/services/vocabulary/vocabulary-service.js';
import { query, term, variable } from '../../helpers/builders.js';
import {
  type FakeDatabaseOptions,
  hexId,
  installFakeDatabase,
  rawRecords,
  scanOptions,
} from '../../helpers/fake-database.js';
import {
  after as answerAfter,
  finish,
  hangs,
  makeCall,
  status,
  watch,
} from '../../helpers/fake-network.js';

const HOUR_MS = 3_600_000;

const clients: EarthchemClient[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const place = (name: string) => term(name, ['SPREADING_CENTER', name]);

const samples = (...ids: string[]) => ids.map((id) => ({ id, input: id, names: [] }));

/**
 * Scans of one PetDB, with a count of the searches they send.
 *
 * @param replaced - Parts of the client to replace, for a scan too large to parse in a test.
 */
function setUp(
  holds: FakeDatabaseOptions = {},
  replaced: Partial<EarthchemClient> = {},
  cache = createScanCache(),
) {
  const fake = installFakeDatabase({ analyses: rawRecords(3), ...holds });
  const real = createEarthchemClient('petdb');
  clients.push(real);
  const client = { ...real, ...replaced };
  const service = createScanService(client, createVocabularyService(client), cache);
  const scan = (
    overrides: Partial<ResolvedQuery> = {},
    options: Partial<ScanOptions> = {},
    call: Call = makeCall(),
  ) =>
    service.scan(
      query({ terms: { features: [place('A')] }, variables: [variable('MgO')], ...overrides }),
      scanOptions(options),
      call,
    );
  return { fake, scan, sent: () => fake.searches().length };
}

describe('a second scan of the same set', () => {
  it('gets the first result, read time included, without a request', async () => {
    const { scan, sent } = setUp();
    const first = await finish(() => scan());
    await vi.advanceTimersByTimeAsync(60_000);
    const second = await finish(() => scan());
    expect(second.value).toEqual(first.value);
    expect(second.value?.readAt).toBe('2026-12-23T12:00:00.000Z');
    expect(sent()).toBe(1);
  });

  it.each<[string, Partial<ResolvedQuery>, Partial<ResolvedQuery>]>([
    [
      'names in another order',
      { terms: { features: [place('A'), place('B')] } },
      { terms: { features: [place('B'), place('A')] } },
    ],
    [
      'two inputs that together select what one did',
      { terms: { features: [term('both', ['X', 'A'], ['X', 'B'])] } },
      { terms: { features: [term('b', ['X', 'B']), term('a', ['X', 'A'])] } },
    ],
    [
      'variables in another order',
      { variables: [variable('MgO'), variable('CaO')] },
      { variables: [variable('CaO'), variable('MgO')] },
    ],
    [
      'samples in another order, one twice',
      { samples: samples('a', 'b') },
      { samples: samples('b', 'a', 'b') },
    ],
  ])('takes no request when it is written with %s', async (_name, one, other) => {
    const { scan, sent } = setUp();
    const first = await finish(() => scan(one));
    const requests = sent();
    const second = await finish(() => scan(other));
    expect(second.value).toEqual(first.value);
    expect(sent()).toBe(requests);
  });

  it('takes no request when only the advice in an error would differ', async () => {
    const { scan, sent } = setUp();
    await finish(() => scan());
    await finish(() => scan({}, { callerSetsMax: false }));
    expect(sent()).toBe(1);
  });

  it('reads again after an hour', async () => {
    const { scan, sent } = setUp();
    await finish(() => scan());
    await vi.advanceTimersByTimeAsync(HOUR_MS - 1_000);
    await finish(() => scan());
    expect(sent()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    const { value } = await finish(() => scan());
    expect(sent()).toBe(2);
    // The first scan took a second, waiting for its turn behind the variable names.
    expect(value?.readAt).toBe('2026-12-23T13:00:01.000Z');
  });
});

describe('a scan that is not the same', () => {
  it.each<[string, Partial<ResolvedQuery>, Partial<ScanOptions>]>([
    ['other filters', { terms: { features: [place('B')] } }, {}],
    ['one filter more', { years: { from: 1_990 } }, {}],
    ['other variables', { variables: [variable('CaO')] }, {}],
    ['one variable more', { variables: [variable('MgO'), variable('CaO')] }, {}],
    ['every variable', { variables: [] }, {}],
    ['the same code in other groups', { variables: [variable('MgO', 'TE')] }, {}],
    ['another maximum', {}, { maxAnalyses: 9_999 }],
    ['no measurements', {}, { measurements: 'none' }],
    ['no use for a sample', {}, { overflow: 'refuse' }],
  ])('is read by itself: %s', async (_name, overrides, options) => {
    const { scan, sent } = setUp();
    await finish(() => scan());
    await finish(() => scan(overrides, options));
    expect(sent()).toBe(2);
  });

  it('has only its own variables', async () => {
    const { scan } = setUp();
    await finish(() => scan());
    const { value } = await finish(() => scan({ variables: [variable('CaO')] }));
    expect(value?.analyses.flatMap(({ measurements }) => measurements)).toEqual([]);
  });
});

describe('a scan stopped by time', () => {
  it('is kept, so that the pages of one answer come from the same analyses', async () => {
    const { scan, sent } = setUp({
      analyses: rawRecords(9_000),
      search: (page, index) => (index < 2 ? answerAfter(16_000, page) : page),
    });
    const first = await finish(() => scan());
    expect(first.value?.status).toMatchObject({ status: 'sampled', stoppedBy: 'time' });
    const requests = sent();
    // The database is fast now, and a new read would get further.
    const second = await finish(() => scan());
    expect(second.value).toEqual(first.value);
    expect(sent()).toBe(requests);
  });
});

describe('a scan that failed', () => {
  it('is not kept', async () => {
    const { scan, sent } = setUp({ search: (page, index) => (index < 2 ? status(503) : page) });
    expect((await finish(() => scan())).error).toBeDefined();
    expect(sent()).toBe(2);
    expect((await finish(() => scan())).value?.analyses).toHaveLength(3);
    expect(sent()).toBe(3);
  });
});

describe('two callers at once', () => {
  it('share one read', async () => {
    const { scan, sent } = setUp({ search: (page) => answerAfter(5_000, page) });
    const [one, other] = [watch(() => scan()), watch(() => scan())];
    await vi.runAllTimersAsync();
    expect((await one.outcome).value?.analyses).toHaveLength(3);
    expect((await other.outcome).value).toEqual((await one.outcome).value);
    expect(sent()).toBe(1);
  });

  it.each(['first', 'second'])(
    'share a read that goes on for one when the %s goes away',
    async (leaving) => {
      const { fake, scan, sent } = setUp({ search: (page) => answerAfter(5_000, page) });
      const caller = new AbortController();
      const goes = () => scan({}, {}, makeCall({ signal: caller.signal }));
      const stays = () => scan();
      const [one, other] =
        leaving === 'first' ? [watch(goes), watch(stays)] : [watch(stays), watch(goes)];
      const [gone, waiting] = leaving === 'first' ? [one, other] : [other, one];
      await vi.advanceTimersByTimeAsync(3_000);
      const reason = new Error('gone');
      caller.abort(reason);
      await vi.advanceTimersByTimeAsync(0);
      expect(gone.settled()).toBe(true);
      expect(waiting.settled()).toBe(false);
      await vi.runAllTimersAsync();
      expect((await gone.outcome).error).toBe(reason);
      expect((await waiting.outcome).value?.analyses).toHaveLength(3);
      expect(fake.network.requests.at(-1)?.signal.aborted).toBe(false);
      expect(sent()).toBe(1);
    },
  );

  it('end the read when both go away, and leave nothing behind', async () => {
    const { fake, scan, sent } = setUp({
      search: (page, index) => (index === 0 ? hangs : page),
    });
    const callers = [new AbortController(), new AbortController()];
    const running = callers.map(({ signal }) => watch(() => scan({}, {}, makeCall({ signal }))));
    await vi.advanceTimersByTimeAsync(3_000);
    const request = fake.network.requests.at(-1);
    callers[0]?.abort(new Error('gone'));
    await vi.advanceTimersByTimeAsync(0);
    expect(request?.signal.aborted).toBe(false);
    callers[1]?.abort(new Error('gone too'));
    await vi.runAllTimersAsync();
    expect(request?.signal.aborted).toBe(true);
    expect(
      (await Promise.all(running.map(({ outcome }) => outcome))).map(({ error }) => error),
    ).toEqual([new Error('gone'), new Error('gone too')]);
    expect(sent()).toBe(1);
    expect((await finish(() => scan())).value?.analyses).toHaveLength(3);
    expect(sent()).toBe(2);
  });
});

describe('the size of the cache', () => {
  /** Reads sets of 20,000 analyses without values. The client is replaced: parsing takes seconds. */
  function setUpLarge() {
    const blank = analysisRecordSchema.parse({ batchId: 'x', variables: [] });
    const records = Array.from({ length: 20_000 }, (_, index) => ({
      ...blank,
      batchId: hexId(index),
    }));
    const searchResults = vi.fn<EarthchemClient['searchResults']>(
      async (_filters, { after: key, size }) => {
        const start = key === undefined ? 0 : Number.parseInt(key, 16) + 1;
        const page = records.slice(start, start + size);
        const next = page.length === size ? page.at(-1)?.batchId : undefined;
        return {
          malformedAt: [],
          matchingApprox: records.length,
          records: page,
          ...(next !== undefined && { next }),
        };
      },
    );
    const cache = createScanCache();
    const petdb = setUp({}, { searchResults }, cache);
    const astromat = setUp({}, { searchResults, database: 'astromat' }, cache);
    return async (name: string, database: 'astromat' | 'petdb' = 'petdb') => {
      searchResults.mockClear();
      const { scan } = database === 'petdb' ? petdb : astromat;
      const { value } = await finish(() =>
        scan({ database, terms: { features: [place(name)] } }, { maxAnalyses: 20_000 }),
      );
      expect(value?.analyses).toHaveLength(20_000);
      return searchResults.mock.calls.length > 0 ? 'read' : 'kept';
    };
  }

  // Such a set is 28 MB at the design's 1.4 KB for each analysis, so seven fit in 200 MB.
  it('is bounded at about 200 MB over both databases, the least recently used scans leaving first', async () => {
    const read = setUpLarge();
    for (const name of ['a', 'b', 'c', 'd']) expect(await read(name)).toBe('read');
    for (const name of ['a', 'b', 'c']) expect(await read(name, 'astromat')).toBe('read');
    // All seven are there. Used again, the first is no longer the oldest.
    expect(await read('a')).toBe('kept');
    expect(await read('d', 'astromat')).toBe('read');
    expect(await read('c')).toBe('kept');
    expect(await read('a')).toBe('kept');
    expect(await read('d', 'astromat')).toBe('kept');
    expect(await read('b')).toBe('read');
  });
});
