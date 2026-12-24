/**
 * @fileoverview What the EarthChem client asks for and what it makes of the answers, over the recorded
 * responses. `earthchem-client.failures.test.ts` covers the network and the clock.
 * @module tests/services/earthchem/earthchem-client
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
  type VocabularyField,
} from '@/services/earthchem/earthchem-client.js';
import type { SearchFilters } from '@/services/earthchem/earthchem-parameters.js';
import type { DatabaseId } from '@/services/types.js';
import { finish, installFakeNetwork, json, makeCall } from '../../helpers/fake-network.js';
import { recorded, recordedEntry, recordedText } from '../../helpers/recorded.js';

const BASALT: SearchFilters = {
  taxons: [{ path: ['igneous', 'volcanic', 'mafic', 'BASALT'], isBranch: false }],
};

const clients: EarthchemClient[] = [];

function clientFor(database: DatabaseId): EarthchemClient {
  const client = createEarthchemClient(database);
  clients.push(client);
  return client;
}

/** A success with these entries. */
function listOf(data: readonly unknown[], envelope: Record<string, unknown> = {}): Response {
  return json({ status: 'success', ...envelope, data });
}

/** A page of analyses made of copies of one recorded analysis, some of them spoiled. */
function pageOf(good: number, bad: readonly unknown[] = []): Response {
  const record = recordedEntry('petdb-search-rock-two-variables');
  const records = Array.from({ length: good }, (_, index) => ({ ...record, batchId: `b${index}` }));
  return listOf([...records, ...bad], { count: 5_000, afterKey: { batchId: 'last' } });
}

/** Made up: an analysis without the ID that every recorded one has. */
const withoutId = () => ({ batchId: null, variables: [] });

/** Made up: an analysis without a list of values. */
const withoutValues = () => ({ batchId: 'no-values' });

const unavailable = { code: JsonRpcErrorCode.ServiceUnavailable };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a page of analyses', () => {
  it('asks the search route for the filters, the size, and the next key', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-search-rock-two-variables')));
    await finish(() =>
      clientFor('petdb').searchResults(BASALT, { size: 2_000, after: 'abc' }, makeCall()),
    );
    const [request] = network.requests;
    expect(request?.url.origin).toBe('https://api.earthchem.org');
    expect(request?.url.pathname).toBe('/v5/search/results');
    expect(request?.parameters).toEqual({
      taxons: 'igneous::[volcanic::[mafic::[BASALT]]]',
      size: '2000',
      afterKey: 'abc',
    });
  });

  it('leaves the next key out of the first request', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-search-empty')));
    await finish(() => clientFor('petdb').searchResults(BASALT, { size: 5 }, makeCall()));
    expect(network.requests[0]?.parameters).not.toHaveProperty('afterKey');
  });

  it('reads the Apollo 15555 analyses, all 26', async () => {
    installFakeNetwork(json(recordedText('astromat-search-apollo-15555-whole-rock')));
    const { value } = await finish(() =>
      clientFor('astromat').searchResults(
        { sampleIds: ['QNKEkXQBpybrwNsBFdy-'] },
        { size: 200 },
        makeCall(),
      ),
    );
    expect(value?.records).toHaveLength(26);
    expect(value?.matchingApprox).toBe(26);
    expect(value?.malformedAt).toEqual([]);
    expect(value?.records.every(({ sampleId }) => sampleId === 'QNKEkXQBpybrwNsBFdy-')).toBe(true);
    expect(value?.records.at(-1)?.batchId).toBe('52931-875-R-9');
  });

  it('ends at a page shorter than asked for, although a key is there', async () => {
    // Recorded with size 200: 26 analyses and a key.
    installFakeNetwork(json(recordedText('astromat-search-apollo-15555-whole-rock')));
    const { value } = await finish(() =>
      clientFor('astromat').searchResults(
        { sampleIds: ['QNKEkXQBpybrwNsBFdy-'] },
        { size: 27 },
        makeCall(),
      ),
    );
    expect(value).not.toHaveProperty('next');
  });

  it('gives the key of the next page when the page is full', async () => {
    installFakeNetwork(json(recordedText('astromat-search-apollo-15555-whole-rock')));
    const { value } = await finish(() =>
      clientFor('astromat').searchResults(
        { sampleIds: ['QNKEkXQBpybrwNsBFdy-'] },
        { size: 26 },
        makeCall(),
      ),
    );
    expect(value?.next).toBe('52931-875-R-9');
  });

  it.each(['petdb', 'astromat'] as const)('reads an empty result from %s', async (database) => {
    installFakeNetwork(json(recordedText(`${database}-search-empty`)));
    const { value } = await finish(() =>
      clientFor(database).searchResults({ authors: ['nobody'] }, { size: 20 }, makeCall()),
    );
    expect(value).toEqual({ records: [], malformedAt: [], matchingApprox: 0 });
  });

  it.each([
    ['is null', null],
    ['is missing', undefined],
    ['has no batchId', { sampleId: 'x' }],
    ['has a blank batchId', { batchId: ' ' }],
  ])('refuses a full page whose next key %s', async (_name, afterKey) => {
    const { data } = recorded('petdb-search-rock-two-variables');
    const network = installFakeNetwork(listOf(data, { count: 9, afterKey }));
    const { error } = await finish(() =>
      clientFor('petdb').searchResults(BASALT, { size: data.length }, makeCall()),
    );
    expect(error).toMatchObject(unavailable);
    // The same request would give the same answer.
    expect(network.requests).toHaveLength(1);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['not a number', 'many'],
  ])('refuses a page whose count is %s', async (_name, count) => {
    const { data } = recorded('petdb-search-rock-two-variables');
    const network = installFakeNetwork(listOf(data, { count, afterKey: { batchId: 'x' } }));
    const { error } = await finish(() =>
      clientFor('petdb').searchResults(BASALT, { size: 200 }, makeCall()),
    );
    expect(error).toMatchObject(unavailable);
    expect(network.requests).toHaveLength(1);
  });

  it.each([0, -1, 1.5, 10_000, Number.NaN])('refuses a page size of %d', async (size) => {
    const network = installFakeNetwork();
    const { error } = await finish(async () =>
      clientFor('petdb').searchResults(BASALT, { size }, makeCall()),
    );
    expect(error).toBeInstanceOf(Error);
    expect(network.requests).toHaveLength(0);
  });
});

describe('entries that are not in the expected form', () => {
  it.each([
    ['1 of 5, on a short page', 4, 1],
    ['1 of 20, below a tenth', 19, 1],
    ['2 of 20, exactly a tenth', 18, 2],
    ['10 of 100, exactly a tenth', 90, 10],
  ])('are set aside and counted when they are %s', async (_name, good, bad) => {
    installFakeNetwork(pageOf(good, Array.from({ length: bad }, withoutId)));
    const { value } = await finish(() =>
      clientFor('petdb').searchResults(BASALT, { size: 200 }, makeCall()),
    );
    // All of them come after the good ones here.
    expect(value?.malformedAt).toEqual(Array.from({ length: bad }, () => good));
    expect(value?.records).toHaveLength(good);
  });

  it.each([
    ['2 of 5', 3, 2],
    ['3 of 20', 17, 3],
    ['11 of 100', 89, 11],
    ['all of them', 0, 4],
  ])('mean a changed API when they are %s', async (_name, good, bad) => {
    const network = installFakeNetwork(pageOf(good, Array.from({ length: bad }, withoutId)));
    const { error } = await finish(() =>
      clientFor('petdb').searchResults(BASALT, { size: 200 }, makeCall()),
    );
    expect(error).toMatchObject(unavailable);
    expect(network.requests).toHaveLength(1);
  });

  it.each([
    ['has no analysis ID', withoutId()],
    ['has a blank analysis ID', { batchId: '  ', variables: [] }],
    ['has no list of values', withoutValues()],
    ['has null for its values', { batchId: 'x', variables: null }],
    ['is null', null],
    ['is text', 'record'],
  ])('include one that %s', async (_name, bad) => {
    installFakeNetwork(pageOf(3, [bad]));
    const { value } = await finish(() =>
      clientFor('petdb').searchResults(BASALT, { size: 200 }, makeCall()),
    );
    expect(value?.malformedAt).toEqual([3]);
    expect(value?.records.map(({ batchId }) => batchId)).toEqual(['b0', 'b1', 'b2']);
  });

  it('still count toward a full page', async () => {
    installFakeNetwork(pageOf(19, [withoutId()]));
    const { value } = await finish(() =>
      clientFor('petdb').searchResults(BASALT, { size: 20 }, makeCall()),
    );
    expect(value?.next).toBe('last');
  });

  it('are logged with the database and their number', async () => {
    installFakeNetwork(pageOf(19, [withoutId()]));
    const call = makeCall();
    await finish(() => clientFor('petdb').searchResults(BASALT, { size: 200 }, call));
    expect(call.logged.filter(({ level }) => level === 'warning')).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ database: 'petdb', malformed: 1 }),
      }),
    ]);
  });
});

describe('a vocabulary', () => {
  it.each([
    ['petdb', 'variables', 'petdb-vocabularies-variables', 8],
    ['petdb', 'geoFeatures', 'petdb-vocabularies-geofeatures', 8],
    ['petdb', 'expeditions', 'petdb-vocabularies-expeditions', 13],
    ['astromat', 'taxons', 'astromat-vocabularies-taxons', 3],
    ['astromat', 'analysisTypes', 'astromat-vocabularies-analysistypes', 4],
  ] as const)('of %s is read whole: %s', async (database, field, name, entries) => {
    const network = installFakeNetwork(json(recordedText(name)));
    const { value } = await finish(() => clientFor(database).vocabulary(field, {}, makeCall()));
    expect(value).toHaveLength(entries);
    expect(network.requests[0]?.url.pathname).toBe(`/v5/vocabularies/${field}`);
    expect(network.requests[0]?.parameters).toEqual({ size: '9999' });
  });

  it('keeps names byte for byte, outer spaces included', async () => {
    installFakeNetwork(json(recordedText('astromat-vocabularies-variables')));
    const { value } = await finish(() =>
      clientFor('astromat').vocabulary('variables', {}, makeCall()),
    );
    const names = value?.flatMap(({ children = [] }) => children.map(({ name }) => name));
    expect(names).toContain('CALCIO-OLIVINE ');
    expect(names).toContain('Xe136_Xe129 ');
  });

  it('counts under the filters it is given', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-vocabularies-variables')));
    const filters = { geoFeatures: [{ type: 'OCEAN_ISLAND', name: 'ICELAND' }] };
    await finish(() => clientFor('petdb').vocabulary('variables', filters, makeCall()));
    expect(network.requests[0]?.parameters).toEqual({
      geoFeatures: 'OCEAN_ISLAND::[ICELAND]',
      size: '9999',
    });
  });

  it('is empty when nothing matches the filters', async () => {
    installFakeNetwork(listOf([]));
    const filters = { publicationYears: { from: 1800, to: 1800 } };
    const { value } = await finish(() =>
      clientFor('petdb').vocabulary('variables', filters, makeCall()),
    );
    expect(value).toEqual([]);
  });

  it('leaves out a name that is blank', async () => {
    // Astromat's inclusion types include one without a name.
    installFakeNetwork(json(recordedText('astromat-vocabularies-analysistypes')));
    const { value } = await finish(() =>
      clientFor('astromat').vocabulary('analysisTypes', {}, makeCall()),
    );
    const inclusion = value?.find(({ name }) => name === 'inclusion');
    expect(inclusion?.values).toBe(120_845);
    expect(inclusion?.children?.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['AOA', 'CAI', 'CHONDRULE', 'GLASS', 'MINERAL']),
    );
    expect(inclusion?.children?.every(({ name }) => name.trim() !== '')).toBe(true);
  });

  it('loses only the bad entry when one inside a branch has no count', async () => {
    // Made up: the recorded variables, with the count taken off one code inside MAJ.
    const body = recorded('petdb-vocabularies-variables');
    const major = body.data.find(({ name }) => name === 'MAJ') as {
      subValues: { docCount?: number; name: string }[];
    };
    const magnesia = major.subValues.find(({ name }) => name === 'MgO');
    delete magnesia?.docCount;
    installFakeNetwork(json(body));
    const { value } = await finish(() =>
      clientFor('petdb').vocabulary('variables', {}, makeCall()),
    );
    const groups = value?.map(({ name }) => name);
    expect(groups).toContain('MAJ');
    expect(value?.find(({ name }) => name === 'MAJ')?.children?.map(({ name }) => name)).toContain(
      'SiO2',
    );
  });
});

describe('a list that fills its request', () => {
  const entries = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ name: `name ${index}`, docCount: 1 }));

  it.each<[string, VocabularyField, readonly unknown[]]>([
    ['a flat vocabulary', 'authors', entries(9_999)],
    ['one branch', 'geoFeatures', [{ name: 'COUNTRY', docCount: 1, subValues: entries(9_999) }]],
    [
      'a branch two levels down',
      'taxons',
      [
        {
          name: 'igneous',
          docCount: 1,
          subValues: [{ name: 'volcanic', docCount: 1, subValues: entries(9_999) }],
        },
      ],
    ],
  ])('is refused by name: %s', async (_name, field, data) => {
    const network = installFakeNetwork(listOf(data));
    const { error } = await finish(() => clientFor('petdb').vocabulary(field, {}, makeCall()));
    expect(error).toMatchObject({ ...unavailable, message: expect.stringContaining(field) });
    // A list that is too long stays too long.
    expect(network.requests).toHaveLength(1);
  });

  it('is used when it is one entry short of full', async () => {
    installFakeNetwork(listOf(entries(9_998)));
    const { value } = await finish(() => clientFor('petdb').vocabulary('authors', {}, makeCall()));
    expect(value).toHaveLength(9_998);
  });

  it('is refused for a part of the publication list as well', async () => {
    const row = recordedEntry('petdb-citations-rows');
    const network = installFakeNetwork(listOf(Array.from({ length: 9_999 }, () => row)));
    const { error } = await finish(() => clientFor('petdb').citations('rock', makeCall()));
    expect(error).toMatchObject({ ...unavailable, message: expect.stringContaining('rock') });
    expect(network.requests).toHaveLength(1);
  });
});

describe('the publication list', () => {
  it('is read in one part per material, and one more on Astromat', () => {
    expect(clientFor('petdb').citationParts.toSorted()).toEqual(['inclusion', 'mineral', 'rock']);
    expect(clientFor('astromat').citationParts.toSorted()).toEqual([
      'component',
      'inclusion',
      'mineral',
      'rock',
    ]);
  });

  it('asks for one part whole', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-citations-rows')));
    const { value } = await finish(() => clientFor('petdb').citations('rock', makeCall()));
    expect(network.requests[0]?.url.pathname).toBe('/v5/citations');
    expect(network.requests[0]?.parameters).toEqual({ analysisTypes: 'rock', size: '9999' });
    expect(value).toHaveLength(7);
    expect(value?.[0]).toMatchObject({
      citationNum: 6,
      citationId: '1679091c5a880faf6fb5e6087eb1b2dc',
      citationPublicationYear: 1981,
    });
  });

  it('never asks a database for a part it does not have', async () => {
    // The route answers an unknown value with the whole list.
    const network = installFakeNetwork();
    const { error } = await finish(async () =>
      clientFor('petdb').citations('component', makeCall()),
    );
    expect(error).toBeInstanceOf(Error);
    expect(network.requests).toHaveLength(0);
  });

  it('reads the method notes by the record ID of the paper', async () => {
    const network = installFakeNetwork(json(recordedText('astromat-citations-methods')));
    const { value } = await finish(() =>
      clientFor('astromat').citationMethods('lA7qUHUBT57IHjVouzEg', makeCall()),
    );
    expect(network.requests[0]?.url.href).toBe(
      'https://api.astromat.org/v5/citations/lA7qUHUBT57IHjVouzEg/methods',
    );
    expect(value?.map(({ methodCode }) => methodCode)).toEqual(['EMP', 'INAA', 'XRF']);
  });
});

describe('samples', () => {
  it('reads one sample', async () => {
    const network = installFakeNetwork(json(recordedText('astromat-samples-profile')));
    const { value } = await finish(() =>
      clientFor('astromat').sample('QNKEkXQBpybrwNsBFdy-', makeCall()),
    );
    expect(network.requests[0]?.url.href).toBe(
      'https://api.astromat.org/v5/samples/QNKEkXQBpybrwNsBFdy-',
    );
    expect(value).toMatchObject({ sampleName: '15555', sampleExpedition: 'APOLLO 15' });
  });

  it('finds nothing under an ID that no sample has', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-samples-profile-unassigned')));
    const outcome = await finish(() => clientFor('petdb').sample('0'.repeat(32), makeCall()));
    expect(outcome).toHaveProperty('value', undefined);
    expect(network.requests).toHaveLength(1);
  });

  it('refuses a sample record without its ID', async () => {
    installFakeNetwork(listOf([{ sampleName: 'made up' }]));
    const { error } = await finish(() => clientFor('petdb').sample('x', makeCall()));
    expect(error).toMatchObject(unavailable);
    // For the log alone: which field is missing.
    expect(String((error as Error).cause)).toContain('sampleId');
  });

  it('keeps what the database says went wrong, for the log alone', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => json({ status: 'error', message: 'index_closed_exception', data: [] }));
    const { error } = await finish(() => clientFor('petdb').sample('x', makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', database: 'petdb', retryable: true },
    });
    // The upstream detail stays on the cause chain (wrapped by withRetry and upstreamUnavailable).
    const causes: string[] = [];
    for (
      let current: unknown = (error as Error).cause;
      current instanceof Error;
      current = current.cause
    ) {
      causes.push(String(current));
    }
    expect(causes.join('\n')).toContain('index_closed_exception');
    expect((error as Error).message).not.toContain('index_closed_exception');
  });

  it('writes an ID into the path as one segment', async () => {
    const network = installFakeNetwork(listOf([]));
    await finish(() => clientFor('petdb').sample('a/b?c=d#e', makeCall()));
    expect(network.requests[0]?.url.href).toBe(
      'https://api.earthchem.org/v5/samples/a%2Fb%3Fc%3Dd%23e',
    );
  });

  it('looks a name up in PetDB, with the parent of each match', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-samples-lookup-match')));
    const { value } = await finish(() =>
      clientFor('petdb').lookupSamples('D516-PC75L 9.5 A', 200, makeCall()),
    );
    expect(network.requests[0]?.url.pathname).toBe('/v5/samples/lookup');
    expect(network.requests[0]?.parameters).toEqual({ q: 'D516-PC75L 9.5 A', size: '200' });
    expect(value).toEqual({
      complete: true,
      limit: 200,
      entries: [
        {
          sampleId: '827e245c199e5ca0723cddf1c7ce9982',
          names: ['D516-PC75L 9.5 A'],
          parent: 'WFL2011-D516-PC75L',
          values: 24,
        },
      ],
    });
  });

  it('looks a name up in Astromat, with both names of each match', async () => {
    installFakeNetwork(json(recordedText('astromat-samples-lookup-several')));
    const { value } = await finish(() =>
      clientFor('astromat').lookupSamples('1555', 20, makeCall()),
    );
    expect(value?.complete).toBe(true);
    expect(value?.entries.map(({ names, values }) => [names, values])).toEqual([
      [['15555', '15555,209_01'], 5_176],
      [['15556', '15556-WR'], 1_514],
      [['15557', '15557, 157'], 397],
      [['15558', '15558,2'], 1],
      [['71555', '71555,1'], 33],
    ]);
  });

  it.each(['petdb', 'astromat'] as const)('finds no match in %s', async (database) => {
    installFakeNetwork(json(recordedText(`${database}-samples-lookup-none`)));
    const { value } = await finish(() =>
      clientFor(database).lookupSamples('zzqxnosuchsample', 200, makeCall()),
    );
    expect(value).toEqual({ complete: true, limit: 200, entries: [] });
  });

  it('says that a lookup which filled its size may be missing some', async () => {
    installFakeNetwork(json(recordedText('astromat-samples-lookup-several')));
    const { value } = await finish(() =>
      clientFor('astromat').lookupSamples('1555', 5, makeCall()),
    );
    expect(value).toMatchObject({ complete: false, limit: 5 });
  });

  it.each([
    ['a curly apostrophe', 'Chang’e 5'],
    ['an en dash', 'D516–PC75L'],
    ['an accent as one character', 'Vig\u00e1rano'],
    ['an accent as two characters', 'Viga\u0301rano'],
    ['characters that mean something in a query', 'A&B=C+D #1 100%'],
  ])('sends the lookup text unchanged with %s', async (_name, text) => {
    const network = installFakeNetwork(listOf([]));
    await finish(() => clientFor('petdb').lookupSamples(text, 10, makeCall()));
    expect(network.requests[0]?.parameters.q).toBe(text);
  });
});

describe('the location listing', () => {
  const box: SearchFilters = {
    boundingBox: { west: -130.2, north: 46, east: -129.9, south: 45.8 },
  };

  it('asks for every parent in the box', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-locations-samples-axial')));
    const { value } = await finish(() => clientFor('petdb').locationSamples(box, makeCall()));
    expect(network.requests[0]?.url.pathname).toBe('/v5/locations/samples');
    expect(network.requests[0]?.parameters).toEqual({
      boundingBox: 'topLeft::[-130.2,46]||bottomRight::[-129.9,45.8]',
      size: '9999',
    });
    expect(value?.entries).toHaveLength(200);
    expect(value?.entries[0]).toEqual({
      rootParent: 'ALV1411-001',
      samples: [
        {
          sampleId: '6d390dcb6eaca31079e9876887a36006',
          sampleName: 'VG8023',
          sampleGeometry: { longitude: -130.02, latitude: 45.95 },
          docCount: 43,
        },
        {
          sampleId: '086188439a1f20760e30c07624ed6674',
          sampleName: 'VG8024',
          sampleGeometry: { longitude: -130.02, latitude: 45.95 },
          docCount: 9,
        },
      ],
    });
  });

  it('is complete when it comes back with fewer entries than asked for', async () => {
    // 200 parents with 205 samples, against a request for 9,999.
    installFakeNetwork(json(recordedText('petdb-locations-samples-axial')));
    const { value } = await finish(() => clientFor('petdb').locationSamples(box, makeCall()));
    expect(value).toMatchObject({ complete: true, limit: 9_999 });
  });

  it('is complete when nothing is there', async () => {
    installFakeNetwork(listOf([], { count: 0, totalCount: 0 }));
    const { value } = await finish(() => clientFor('petdb').locationSamples(box, makeCall()));
    expect(value).toEqual({ complete: true, entries: [], limit: 9_999 });
  });

  it.each([
    ['parents', 9_999, 1],
    ['samples', 3_333, 3],
  ])('is incomplete when it reaches the size asked for in %s', async (_name, parents, each) => {
    const samples = Array.from({ length: each }, () => ({ sampleId: 'x', docCount: 1 }));
    installFakeNetwork(
      listOf(Array.from({ length: parents }, (_, index) => ({ rootParent: `p${index}`, samples }))),
    );
    const { value } = await finish(() => clientFor('petdb').locationSamples(box, makeCall()));
    expect(value).toMatchObject({ complete: false, limit: 9_999 });
  });

  it('is never asked of Astromat, which has no such route', async () => {
    const network = installFakeNetwork();
    const { error } = await finish(async () =>
      clientFor('astromat').locationSamples(box, makeCall()),
    );
    expect(error).toBeInstanceOf(Error);
    expect(network.requests).toHaveLength(0);
  });
});

describe('database totals', () => {
  it('gives analyses and no samples for PetDB', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-metrics-totals')));
    const { value } = await finish(() => clientFor('petdb').totals(makeCall()));
    expect(network.requests[0]?.url.href).toBe('https://api.earthchem.org/v5/metrics');
    expect(value).toMatchObject({ batches: 772_804, citations: 3_897, dataPoints: 7_351_000 });
    expect(value?.samples).toBeUndefined();
  });

  it('gives samples and no analyses for Astromat', async () => {
    installFakeNetwork(json(recordedText('astromat-metrics-totals')));
    const { value } = await finish(() => clientFor('astromat').totals(makeCall()));
    expect(value).toMatchObject({ samples: 9_157, citations: 5_303, dataPoints: 2_585_771 });
    expect(value?.batches).toBeUndefined();
  });
});

describe('methods vocabulary', () => {
  it('reads PetDB /vocabularies/methods', async () => {
    const network = installFakeNetwork(json(recordedText('petdb-vocabularies-methods')));
    const { value } = await finish(() => clientFor('petdb').vocabulary('methods', {}, makeCall()));
    expect(network.requests[0]?.url.pathname).toBe('/v5/vocabularies/methods');
    expect(value).toHaveLength(103);
    expect(value?.map(({ name }) => name)).toContain('THERMAL IONIZATION MASS SPECTROMETRY');
  });

  it('never asks Astromat for /vocabularies/methods', async () => {
    const network = installFakeNetwork();
    const { error } = await finish(async () =>
      clientFor('astromat').vocabulary('methods', {}, makeCall()),
    );
    expect(error).toBeInstanceOf(Error);
    expect(network.requests).toHaveLength(0);
  });
});
