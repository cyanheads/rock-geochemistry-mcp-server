/**
 * @fileoverview Which samples a name or an ID leads to, and what is asked of the database on the way.
 * Names are recorded ones: `13-2`, which nine samples of PetDB have, and those of drill cores, with
 * their commas, tabs, and en dashes. Only `fetch` is replaced; the client, its queue, and the caches are
 * the real ones, on fake timers. `sample-service.listings.test.ts` covers the listings.
 * @module tests/services/samples/sample-service
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import { createScanService } from '@/services/earthchem/scan-service.js';
import { createSampleService } from '@/services/samples/sample-service.js';
import type { DatabaseId, ResolvedSample, SampleMatch } from '@/services/types.js';
import { createVocabularyService } from '@/services/vocabulary/vocabulary-service.js';
import type { RawRecord } from '../../helpers/fake-database.js';
import {
  answerAfter,
  finish,
  installFakeNetwork,
  json,
  makeCall,
  status,
  watch,
} from '../../helpers/fake-network.js';
import {
  analysesOfListing,
  installNamedSamples,
  lookupEntry,
  type NamedSamples,
  namedAnalysis,
} from '../../helpers/named-samples.js';
import { recorded } from '../../helpers/recorded.js';

const clients: EarthchemClient[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function serviceFor(database: DatabaseId) {
  const client = createEarthchemClient(database);
  clients.push(client);
  return createSampleService(client, createScanService(client, createVocabularyService(client)));
}

/** A database that holds these samples, and the ways to ask for one. */
function setUp(database: DatabaseId, holds: NamedSamples) {
  const { sent } = installNamedSamples(holds);
  const service = serviceFor(database);
  return {
    sent,
    async find(idOrName: string): Promise<SampleMatch> {
      const { error, value } = await finish(() => service.find(idOrName, makeCall()));
      if (!value) throw error;
      return value;
    },
    async resolve(...inputs: string[]): Promise<readonly ResolvedSample[]> {
      const { error, value } = await finish(() => service.resolve(inputs, makeCall()));
      if (!value) throw error;
      return value;
    },
    /** The error of an input the filter refuses. */
    async refusal(...inputs: string[]): Promise<McpError> {
      const { error } = await finish(() => service.resolve(inputs, makeCall()));
      if (error instanceof McpError) return error;
      throw error ?? new Error(`${inputs.join(', ')} was not refused.`);
    },
  };
}

const lookupOf = (...names: string[]) => names.flatMap((name) => recorded(name).data);

/** The nine samples named `13-2`, with the values their recorded analyses hold. They add up to 226. */
const NINE = [
  { id: '3b2ff9c47986ef61423036108826a581', parent: 'DAR0033-013', valueCount: 48 },
  { id: 'a3698e7e944317a76c50868b29c9d40d', parent: 'KOPCANA-JK', valueCount: 48 },
  { id: 'bf95b1669852932f77dc04f5ee405b7b', parent: 'AII0107-7-013', valueCount: 38 },
  { id: 'fd6d44070cecf58b893c2b16522dc191', parent: 'CYA1982-013-002', valueCount: 30 },
  { id: '3b0fb5f18680d62ba26cddb0076369c9', parent: 'WASRNDB-013', valueCount: 24 },
  { id: 'af284e7b2d9e2230c3af00065394df53', parent: 'MOA8712-013', valueCount: 22 },
  { id: '047163899243aed7e2c203ce80c5691f', parent: 'KAK820316-013', valueCount: 10 },
  { id: '7b0cb095733eb36adc06adf4db80448b', parent: 'PETDB-3267-SUKULU', valueCount: 5 },
  { id: '4dc61772515e129202c241e19132b1c1', parent: 'OLDUVAI-13-2', valueCount: 1 },
];

/** Every recorded analysis of the nine, and the lookup of the names that contain `13-2`. */
const thirteenTwo = (): NamedSamples => ({
  analyses: recorded('petdb-search-names-13-2').data,
  lookup: recorded('petdb-samples-lookup-13-2').data,
});

describe('a PetDB name that several samples have', () => {
  it('gives all of them as candidates, each with its parent, and picks none', async () => {
    const { find, sent } = setUp('petdb', thirteenTwo());
    expect(await find('13-2')).toEqual({
      outcome: 'several',
      total: 9,
      candidates: NINE.map((sample) => ({ ...sample, names: ['13-2'] })),
    });
    // The lookup would show one of the nine, and isn't asked.
    expect(sent()).toEqual([['/search/results', { sampleNames: '13-2' }]]);
  });

  it('is refused by the filter with the ID and the parent of each', async () => {
    const { refusal } = setUp('petdb', thirteenTwo());
    const error = await refusal('13-2');
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.data).toMatchObject({
      reason: 'ambiguous_term',
      field: 'samples',
      input: '13-2',
      candidates: NINE.map(({ id, parent, valueCount }) => ({
        term: '13-2',
        id,
        parent,
        approx_values: valueCount,
      })),
      recovery: { hint: expect.stringMatching(/\bid\b/) },
    });
    // The data doesn't reach a client that reads text alone.
    for (const { id, parent } of NINE) {
      expect(error.message).toContain(id);
      expect(error.message).toContain(parent);
    }
    expect(error.message).toContain('9 samples');
  });

  it('can belong to two samples of one parent', async () => {
    const { find } = setUp('petdb', { analyses: recorded('petdb-search-names-two').data });
    const parent = 'WFL2011-D516-PC75L';
    expect(await find('D516-PC75L 9.5 A')).toMatchObject({
      outcome: 'several',
      total: 2,
      candidates: [
        { id: '827e245c199e5ca0723cddf1c7ce9982', parent, valueCount: 12 },
        { id: 'ec3ef39d3c47826ce5f341b188e0ec0a', parent, valueCount: 12 },
      ],
    });
  });

  it('lists ten of more, those with most values, and says how many there are', async () => {
    const twelve = Array.from({ length: 12 }, (_, index) =>
      namedAnalysis('S-1', `id-${index}`, index + 1),
    );
    const { find, refusal } = setUp('petdb', { analyses: twelve });
    const match = await find('S-1');
    if (match.outcome !== 'several') throw new Error(`The outcome is ${match.outcome}.`);
    expect(match.total).toBe(12);
    expect(match.candidates.map(({ valueCount }) => valueCount)).toEqual([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3,
    ]);
    const error = await refusal('S-1');
    expect(error.data?.candidates).toHaveLength(10);
    expect(error.message).toContain('12 samples');
  });

  it('is found beside a name with more analyses than one request reads', async () => {
    const { refusal } = setUp('petdb', {
      analyses: [
        ...Array.from({ length: 2_000 }, () => namedAnalysis('BIG', 'aaa')),
        namedAnalysis('S-1', 'bbb', 3),
        namedAnalysis('S-1', 'zzz', 2),
      ],
    });
    // The first 2,000 analyses of the two names are all of BIG.
    const error = await refusal('BIG', 'S-1');
    expect(error.data).toMatchObject({
      reason: 'ambiguous_term',
      input: 'S-1',
      candidates: [{ id: 'bbb' }, { id: 'zzz' }],
    });
  });

  it('is found the same way for part of a name', async () => {
    const { find, sent } = setUp('petdb', {
      analyses: recorded('petdb-search-names-two').data,
      lookup: recorded('petdb-samples-lookup-match').data,
    });
    expect(await find('PC75L')).toMatchObject({ outcome: 'several', total: 2 });
    expect(sent()).toEqual([
      ['/search/results', { sampleNames: 'PC75L' }],
      ['/samples/lookup', { q: 'PC75L' }],
      ['/search/results', { sampleNames: 'D516-PC75L 9.5 A' }],
    ]);
  });

  it('is found the same way among more names than are listed', async () => {
    const { find } = setUp('petdb', {
      locations: recorded('petdb-locations-samples-13-2').data,
      lookup: recorded('petdb-samples-lookup-13-2').data,
    });
    // Thirteen names hold this text. Two samples, from two cruises, have the first of them.
    const match = await find('13-2-12');
    if (match.outcome !== 'several') throw new Error(`The outcome is ${match.outcome}.`);
    expect(match.total).toBe(14);
    expect(match.candidates.slice(0, 2)).toEqual([
      {
        id: '49124b8c93ea8a3364be45f449ec2985',
        names: ['113-2-12'],
        parent: 'BMRG08MV-113',
        valueCount: 138,
      },
      {
        id: 'ba7aa45cf16d5d4543a34d82a162d2e7',
        names: ['113-2-12'],
        parent: 'NAT1984-022',
        valueCount: 49,
      },
    ]);
  });
});

describe('a PetDB name with a comma', () => {
  const COMMA = '206-1256D-23R-2,15\u201319';
  const COMMA_ID = '6737717bc7ac0cb57cbedb3148ee781f';
  /** The name as it is, and with a hyphen for its en dash. */
  const LOOKUPS = [COMMA, '206-1256D-23R-2,15-19'].map((q) => ['/samples/lookup', { q }]);
  const lookup = () => lookupOf('petdb-samples-lookup-comma');

  it('finds its sample through the lookup, and is never sent among names', async () => {
    const { resolve, sent } = setUp('petdb', { lookup: lookup() });
    expect(await resolve(COMMA)).toEqual([{ id: COMMA_ID, input: COMMA, names: [COMMA] }]);
    expect(sent()).toEqual(LOOKUPS);
  });

  it('is left out of a request that asks for others', async () => {
    const { resolve, sent } = setUp('petdb', {
      analyses: recorded('petdb-search-names-two').data,
      lookup: lookup(),
    });
    const samples = await resolve(COMMA, 'ALV-526-6');
    expect(samples.map(({ id }) => id)).toEqual([COMMA_ID, '3ed01b2f00d103d14fc020557a7c6ee2']);
    expect(sent()).toEqual([['/search/results', { sampleNames: 'ALV-526-6' }], ...LOOKUPS]);
  });

  it('is left out when part of a name leads to it, beside one that can be sent', async () => {
    const { refusal, sent } = setUp('petdb', {
      analyses: [namedAnalysis('1256D-23R2-16-20', '0d3a7c97c820da848c8340e305ca80a6', 32)],
      lookup: lookup(),
    });
    const error = await refusal('1256D-23R');
    expect(error.data?.candidates).toMatchObject([
      { term: '206-1256D-23R-1, 83\u201385', approx_values: 89 },
      { term: COMMA, id: COMMA_ID, approx_values: 58 },
      { term: '1256D-23R2-16-20', approx_values: 32 },
    ]);
    expect(sent()).toEqual([
      ['/search/results', { sampleNames: '1256D-23R' }],
      ['/samples/lookup', { q: '1256D-23R' }],
      ['/samples/lookup', { q: '1256D\u201323R' }],
      ['/samples/lookup', { q: '1256D 23R' }],
      ['/search/results', { sampleNames: '1256D-23R2-16-20' }],
    ]);
  });
});

describe('the order in which an input is read', () => {
  it('finds whole separator variants before partials, including mixed separators', async () => {
    const { resolve, refusal } = setUp('petdb', {
      lookup: [
        lookupEntry('01 03', 'space'),
        lookupEntry('FR-01-03', 'partial'),
        lookupEntry('D14-10', 'hyphen'),
        lookupEntry('01-DW', 'letters'),
        lookupEntry('GL-07 D36-1', 'mixed'),
        lookupEntry('D36-1', 'first'),
      ],
      analyses: [namedAnalysis('D36-1', 'first'), namedAnalysis('D36-1', 'second')],
    });
    const samples = await resolve('01-03', 'D14 10', '01 DW', 'GL-07 D36 1');
    expect(samples.map(({ id }) => id)).toEqual(['space', 'hyphen', 'letters', 'mixed']);
    expect((await refusal('D36 1')).data).toMatchObject({
      reason: 'ambiguous_term',
      candidates: [{ id: 'first' }, { id: 'second' }],
    });
  });

  it.each([
    ['D36 16', 'HLY0102-D36-16'],
    ['D36-1', 'D36-10'],
    ['D36 1', 'D36-10'],
    ['Ｄ３６-１', 'D36-10'],
    ['36-10', 'D136-10'],
    ['36A', 'D136A'],
  ])('does not infer %s from a longer recorded name %s', async (input, name) => {
    const { refusal } = setUp('petdb', { lookup: [lookupEntry(name, 'other')] });
    expect((await refusal(input)).data).toMatchObject({ reason: 'unknown_term' });
  });

  it('keeps a unique typed fragment and distinguishes two recorded separators', async () => {
    const { resolve } = setUp('petdb', {
      lookup: [
        lookupEntry('HLY0102-D36-16', 'haul'),
        lookupEntry('01-01', 'hyphen'),
        lookupEntry('01 01', 'space'),
        lookupEntry('D37-1-2', 'section'),
        lookupEntry('R136-10-36-10', 'repeated'),
      ],
    });
    expect(
      (await resolve('D36-16', '01-01', '01 01', 'D37-1', '36-10')).map(({ id }) => id),
    ).toEqual(['haul', 'hyphen', 'space', 'section', 'repeated']);
  });

  const D516 = '827e245c199e5ca0723cddf1c7ce9982';

  it.each([
    ['petdb', D516, 'petdb-samples-profile'],
    ['astromat', 'QNKEkXQBpybrwNsBFdy-', 'astromat-samples-profile'],
  ] as const)('takes an ID of %s first, with one request', async (database, id, profile) => {
    const { find, sent } = setUp(database, { profiles: recorded(profile).data });
    expect(await find(` ${id} `)).toMatchObject({ outcome: 'found', sample: { database, id } });
    expect(sent()).toEqual([[`/samples/${id}`]]);
  });

  it('gives no names for an ID', async () => {
    const { resolve, sent } = setUp('petdb', { profiles: recorded('petdb-samples-profile').data });
    expect(await resolve(D516)).toEqual([{ id: D516, input: D516, names: [] }]);
    expect(sent()).toHaveLength(1);
  });

  it('takes an input in the form of an ID as a name when no sample has the ID', async () => {
    // A recorded name of 20 characters, as long as an ID of Astromat's.
    const name = '309-1256D-88R-1A-1-5';
    const id = '65a662ebfe8d1be614dab20721e57886';
    const { resolve, sent } = setUp('petdb', { analyses: [namedAnalysis(name, id, 6)] });
    expect(await resolve(name)).toEqual([{ id, input: name, names: [name] }]);
    expect(sent()).toEqual([[`/samples/${name}`], ['/search/results', { sampleNames: name }]]);
  });

  it('finds nothing for an ID that is not assigned', async () => {
    const { find } = setUp('petdb', {});
    expect(await find('00000000000000000000000000000000')).toEqual({ outcome: 'none' });
  });

  // Both are on record, 10 m apart on the East Pacific Rise.
  const twoCases = (): NamedSamples => ({
    analyses: [
      namedAnalysis('ARC-102B', 'cbccf404f52466bc599c6fb168c1f9f8', 9),
      namedAnalysis('ARC-102b', 'f1543ed948fae345d291eea0a5968985', 10),
    ],
    lookup: [
      lookupEntry('ARC-102B', 'cbccf404f52466bc599c6fb168c1f9f8', 9),
      lookupEntry('ARC-102b', 'f1543ed948fae345d291eea0a5968985', 10),
    ],
  });

  it('takes the very name before one that differs in case', async () => {
    const { resolve } = setUp('petdb', twoCases());
    const samples = await resolve('ARC-102B', 'ARC-102b');
    expect(samples.map(({ id }) => id)).toEqual([
      'cbccf404f52466bc599c6fb168c1f9f8',
      'f1543ed948fae345d291eea0a5968985',
    ]);
  });

  it('gives both when the input has the case of neither', async () => {
    const { find } = setUp('petdb', twoCases());
    expect(await find('arc-102b')).toMatchObject({
      outcome: 'several',
      total: 2,
      candidates: [{ names: ['ARC-102b'] }, { names: ['ARC-102B'] }],
    });
  });

  it('takes an equal name before the longer ones that contain it', async () => {
    const { find, sent } = setUp('petdb', {
      analyses: analysesOfListing('petdb-locations-samples-13-2'),
      lookup: recorded('petdb-samples-lookup-13-2').data,
    });
    // `D13-26` and `AII127-D13-2T2` hold the text too. Two samples are named `D13-2`.
    expect(await find('d13-2')).toEqual({
      outcome: 'several',
      total: 2,
      candidates: [
        {
          id: 'aa4d5d5fa6eaddd487dc314cd4babd89',
          names: ['D13-2'],
          parent: 'REV1412RR-013',
          valueCount: 42,
        },
        {
          id: 'ce285cce60d4bb1780810091bb6cabe3',
          names: ['D13-2'],
          parent: 'JCK0007-013',
          valueCount: 40,
        },
      ],
    });
    expect(sent().at(-1)).toEqual(['/search/results', { sampleNames: 'D13-2' }]);
  });

  it('takes a name equal but for its punctuation before the longer ones', async () => {
    const { resolve } = setUp('petdb', {
      analyses: analysesOfListing('petdb-locations-samples-13-2'),
      lookup: recorded('petdb-samples-lookup-13-2').data,
    });
    // `0913-2B1`, `0913-2B2`, and `0913-2B3` are on record beside it.
    expect(await resolve('0913 2B')).toMatchObject([
      { id: expect.stringMatching(/^fb6a7bfe/), names: ['0913-2B'] },
    ]);
  });

  it('gives every sample whose name contains the input when none equals it', async () => {
    const { find, sent } = setUp('petdb', {
      analyses: analysesOfListing('petdb-locations-samples-alv-5'),
      lookup: recorded('petdb-samples-lookup-alv-5').data,
    });
    expect(await find('ALV-5')).toMatchObject({
      outcome: 'several',
      total: 4,
      candidates: [
        { names: ['ALV-526-6'], parent: 'ALV0526-006', valueCount: 2 },
        { names: ['ALV-521-1'], parent: 'ALV0521-001', valueCount: 2 },
        { names: ['ALV-519-4-1'], parent: 'ALV0519-004', valueCount: 2 },
        { names: ['ALV-524-2-1C'], parent: 'ALV0524-002', valueCount: 1 },
      ],
    });
    expect(sent()).toEqual([
      ['/search/results', { sampleNames: 'ALV-5' }],
      ['/samples/lookup', { q: 'ALV-5' }],
      ['/samples/lookup', { q: 'ALV\u20135' }],
      ['/samples/lookup', { q: 'ALV 5' }],
      ['/search/results', { sampleNames: 'ALV-519-4-1||ALV-521-1||ALV-524-2-1C||ALV-526-6' }],
    ]);
  });

  it('uses the one sample that several names with the text belong to', async () => {
    const id = lookupOf('petdb-samples-lookup-alv').find(({ name }) => name === 'ALV518-3-1')
      ?.sampleId as string;
    const { resolve } = setUp('petdb', {
      analyses: [namedAnalysis('ALV 518-3-1', id, 189), namedAnalysis('ALV518-3-1', id, 719)],
      lookup: lookupOf('petdb-samples-lookup-alv'),
    });
    const [sample] = await resolve('518-3-1');
    expect(sample).toMatchObject({ id, input: '518-3-1' });
    expect(sample?.names.toSorted()).toEqual(['ALV 518-3-1', 'ALV518-3-1']);
  });
});

describe('several inputs', () => {
  it('send one request for all their names, and come back in their order', async () => {
    const id = '827e245c199e5ca0723cddf1c7ce9982';
    const { resolve, sent } = setUp('petdb', {
      analyses: [
        ...recorded('petdb-search-names-two').data,
        ...recorded('petdb-search-names-endash').data,
      ],
      profiles: recorded('petdb-samples-profile').data,
    });
    expect(await resolve('ALV-526-6', id, '15R1\u201380', ' ALV-526-6')).toEqual([
      { id: '3ed01b2f00d103d14fc020557a7c6ee2', input: 'ALV-526-6', names: ['ALV-526-6'] },
      { id, input: id, names: [] },
      { id: '9a208cec6512cc80b702871621aa1043', input: '15R1\u201380', names: ['15R1\u201380'] },
      { id: '3ed01b2f00d103d14fc020557a7c6ee2', input: ' ALV-526-6', names: ['ALV-526-6'] },
    ]);
    expect(sent()).toEqual([
      [`/samples/${id}`],
      ['/search/results', { sampleNames: 'ALV-526-6||15R1\u201380' }],
    ]);
  });

  it('are refused for the one that matches nothing', async () => {
    const { refusal } = setUp('petdb', { analyses: recorded('petdb-search-names-two').data });
    expect((await refusal('ALV-526-6', 'zzqxnosuchsample')).data).toMatchObject({
      reason: 'unknown_term',
      input: 'zzqxnosuchsample',
    });
  });

  it('are refused for the one that matches several samples', async () => {
    const { analyses = [] } = thirteenTwo();
    const { refusal } = setUp('petdb', {
      analyses: [...analyses, ...recorded('petdb-search-names-two').data],
    });
    expect((await refusal('ALV-526-6', '13-2')).data).toMatchObject({
      reason: 'ambiguous_term',
      input: '13-2',
    });
  });
});

describe('an input that matches nothing', () => {
  it('is no error for a sample asked about, after one lookup', async () => {
    const { find, sent } = setUp('petdb', thirteenTwo());
    expect(await find('zzqxnosuchsample')).toEqual({ outcome: 'none' });
    expect(sent()).toEqual([
      ['/search/results', { sampleNames: 'zzqxnosuchsample' }],
      ['/samples/lookup', { q: 'zzqxnosuchsample' }],
    ]);
  });

  it.each([
    ['15555,950', 'A split is recorded under the name of its rock, so try 15555.'],
    [
      'A0106-A0107',
      'Samples analyzed together are recorded under one of them, so try A0106 or A0107.',
    ],
    ['ORG 01-01', 'A split is recorded under the name of its rock or meteorite, so try that name.'],
  ])('is refused on Astromat with the name to try for %s', async (input, hint) => {
    const { refusal } = setUp('astromat', {});
    expect((await refusal(input)).data).toMatchObject({
      reason: 'unknown_term',
      recovery: { hint: `${hint} rockchem_search_samples finds a name by part of it.` },
    });
  });

  it('is refused by the filter with the way to an ID', async () => {
    const { refusal } = setUp('petdb', {});
    expect(await refusal('zzqxnosuchsample')).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message: expect.stringContaining('zzqxnosuchsample'),
      data: {
        reason: 'unknown_term',
        field: 'samples',
        input: 'zzqxnosuchsample',
        recovery: {
          hint: 'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
        },
      },
    });
  });

  it('leads to Astromat from PetDB where it has the form of an Apollo number', async () => {
    const { refusal } = setUp('petdb', {});
    expect((await refusal('15555,950')).data).toMatchObject({
      reason: 'unknown_term',
      recovery: { hint: 'For Apollo sample 15555, set database to astromat and samples to 15555.' },
    });
  });

  it('leads there also where the number is part of names in PetDB', async () => {
    // Recorded names. The first is a kimberlite's, the second an age determination's.
    const entries = [
      lookupEntry('10017-KES-02', 'dc4219fed8298853b2041e906fe37929', 26, 'PETDB-2227-LENTIIRA'),
      lookupEntry('CAMS100173', '47b3e1099a8a5fc25bfa85e6f7a88413', 1, 'KIB01-122'),
    ];
    const { refusal } = setUp('petdb', { lookup: entries });
    const { data } = await refusal('10017');
    expect(data).toMatchObject({ reason: 'ambiguous_term', candidates: [{}, {}] });
    expect(data?.recovery).toEqual({
      hint: 'Pass the id of the sample you mean. rockchem_search_samples with the same text as name shows where each one is from. For Apollo sample 10017, set database to astromat and samples to 10017.',
    });
  });

  it('is told apart from a database that fails', async () => {
    installFakeNetwork().otherwise(() => status(404));
    const service = serviceFor('petdb');
    const { error, value } = await finish(() => service.find('13-2', makeCall()));
    expect(value).toBeUndefined();
    expect(error).toBeInstanceOf(McpError);
  });

  it('is an analysis without a sample ID, which no filter can select', async () => {
    const { find } = setUp('petdb', { analyses: [namedAnalysis('S-1', null)] });
    expect(await find('S-1')).toEqual({ outcome: 'none' });
  });

  it('is told apart from a sample the database names and has no record of', async () => {
    const { find } = setUp('petdb', { analyses: [namedAnalysis('S-1', 'lost-id')] });
    await expect(find('S-1')).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('lost-id'),
    });
  });
});

describe('a name as people write it', () => {
  // Recorded names of drill cores, of dives, and of the samples one of them can be taken for. The last
  // is from an analysis of a diamond.
  const names = (): NamedSamples => {
    const lookup = [
      ...lookupOf(
        'petdb-samples-lookup-endash',
        'petdb-samples-lookup-alv',
        'petdb-samples-lookup-match',
        'petdb-samples-lookup-comma',
      ),
      ...recorded('petdb-samples-lookup-13-2').data.filter(({ name }) => name === '13-2'),
      lookupEntry('\u00d6GM-20', '83029fe10aae6f0e5e4ca663c633bbb3', 7, 'CARA-\u00d6GM-20'),
    ];
    return {
      analyses: lookup.map(({ docCount, name, sampleId }) =>
        namedAnalysis(String(name), String(sampleId), Number(docCount)),
      ),
      lookup,
    };
  };

  it.each([
    ['in another case', 'd516-pc75l 9.5 a', 'D516-PC75L 9.5 A'],
    ['with spaces around it', '  D516-PC75L 9.5 A ', 'D516-PC75L 9.5 A'],
    ['with a double space', 'D516-PC75L  9.5 A', 'D516-PC75L 9.5 A'],
    ['with a no-break space', 'D516-PC75L\u00a09.5 A', 'D516-PC75L 9.5 A'],
    ['with an en dash for its hyphen', 'D516\u2013PC75L 9.5 A', 'D516-PC75L 9.5 A'],
    ['with an en dash for its hyphen, and short numbers', '13\u20132', '13-2'],
    ['in curly quotes', '\u201cD516-PC75L 9.5 A\u201d', 'D516-PC75L 9.5 A'],
    ['with a hyphen for its en dash', '206-1256D-23R-2,15-19', '206-1256D-23R-2,15\u201319'],
    ['with a hyphen for its en dash, and short numbers', '15R1-80', '15R1\u201380'],
    ['with spaces for its tabs', '114R/2 54-56', '114R/2\t54\u201356'],
    ['with spaces for its tabs, and short numbers', '12R/8 71-79', '12R/8\t71\u201379'],
    ['without the tab at its end', '176r/2 22-25', '176R/2\t22\u201325'],
    ['with its accent apart from the letter', 'O\u0308GM-20', '\u00d6GM-20'],
  ])('finds the sample %s', async (_, input, name) => {
    const { resolve } = setUp('petdb', names());
    const [sample] = await resolve(input);
    expect(sample?.names).toEqual([name]);
    expect(sample?.input).toBe(input);
  });

  it('finds the sample it equals, and not a longer name that contains it', async () => {
    const { resolve } = setUp('petdb', names());
    // On record are `1801-5` with an en dash, and `ALV1801-5`, another sample.
    const [sample] = await resolve('1801-5');
    expect(sample).toEqual({
      id: 'fdea35086b1cb85703eec6e735c8660c',
      input: '1801-5',
      names: ['1801\u20135'],
    });
  });

  it('keeps the numbers of a name apart', async () => {
    const { find } = setUp('petdb', names());
    expect(await find('D516-PC75L 95 A')).toEqual({ outcome: 'none' });
  });
});

describe('a sample of Astromat', () => {
  const several = (): NamedSamples => ({
    lookup: recorded('astromat-samples-lookup-several').data,
    profiles: recorded('astromat-samples-profile').data,
  });

  it('is found by its name with one lookup and its record', async () => {
    const { find, sent } = setUp('astromat', several());
    expect(await find('15555')).toMatchObject({
      outcome: 'found',
      sample: { id: 'QNKEkXQBpybrwNsBFdy-', database: 'astromat' },
    });
    // Names go with one sample here, so the analyses aren't asked.
    expect(sent()).toEqual([
      ['/samples/lookup', { q: '15555' }],
      ['/samples/QNKEkXQBpybrwNsBFdy-'],
    ]);
  });

  it('has the name that was asked for first', async () => {
    const { resolve } = setUp('astromat', several());
    const id = 'QNKEkXQBpybrwNsBFdy-';
    expect(await resolve('15555')).toEqual([
      { id, input: '15555', names: ['15555', '15555,209_01'] },
    ]);
    expect(await resolve('15555,209_01')).toEqual([
      { id, input: '15555,209_01', names: ['15555,209_01', '15555'] },
    ]);
  });

  it('is one of five for part of a name', async () => {
    const { find } = setUp('astromat', several());
    const match = await find('1555');
    if (match.outcome !== 'several') throw new Error(`The outcome is ${match.outcome}.`);
    expect(match.total).toBe(5);
    expect(match.candidates.map(({ names: [name], valueCount }) => [name, valueCount])).toEqual([
      ['15555', 5176],
      ['15556', 1514],
      ['15557', 397],
      ['71555', 33],
      ['15558', 1],
    ]);
  });

  it('is found by its number with the comma that some write in it', async () => {
    const { find, resolve } = setUp('astromat', several());
    expect(await resolve('15,555')).toMatchObject([
      { id: 'QNKEkXQBpybrwNsBFdy-', input: '15,555' },
    ]);
    // A split that the lookup lacks stays one.
    expect(await find('15,555,950')).toEqual({ outcome: 'none' });
  });

  it('is not found by the name of a split that the lookup lacks', async () => {
    const { find } = setUp('astromat', several());
    expect(await find('15555,950')).toEqual({ outcome: 'none' });
  });

  it.each(["D'Orbigny", 'D\u2019Orbigny', "d'orbigny", 'D\u00b4Orbigny'])(
    'is found by %s, whatever stands for its apostrophe',
    async (input) => {
      // Made up after the analyses of that meteorite.
      const entry = { name: "D'Orbigny", docCount: 1, sampleId: 'id-1', sampleName: "D'ORBIGNY" };
      const { resolve } = setUp('astromat', { lookup: [entry as RawRecord] });
      expect(await resolve(input)).toMatchObject([{ id: 'id-1' }]);
    },
  );
});

describe('Astromat meteorite names, accents, and shared catalog (#5)', () => {
  const astromatEntry = (
    name: string,
    sampleId: string,
    docCount = 10,
    sampleName: string = name,
  ): RawRecord => ({ name, docCount, sampleId, sampleName });

  /** Realistic Astromat catalog: matches `entry.name` only, case-insensitive, accent-sensitive. */
  const catalogEntries = (): RawRecord[] => [
    astromatEntry('NWA 7034', 'id-nwa-7034', 120),
    astromatEntry('ALH 84001', 'edq9lnQBpybrwNsB-kAp', 7662, 'ALH 84001,121'),
    astromatEntry('ALHA84001', 'Fdo9l3QBpybrwNsB9O9i', 459, 'ALHA 84001'),
    astromatEntry('ALHA76001', '8gmZCHUBT57IHjVoydjr', 221, 'ALLAN HILLS A76001'),
    astromatEntry('ALH85-1', 'id-alh85-1', 12),
    astromatEntry(
      'ALLAN HILLS METEORITE COLLECTION FIELD',
      'adf4532558460c05f4a53ff8c9aca02e',
      8,
      'ALH-9-02',
    ),
    astromatEntry('Y-791197', 'id-y-791197', 400),
    astromatEntry('Yamato A', '6Rns4IYB_AwVtctyEE72', 2),
    astromatEntry('Yamato B', '6hns4IYB_AwVtctyEU4E', 2),
    astromatEntry('A-881020', 'id-a-881020', 80, 'ASUKA 881020'),
    astromatEntry('A 09004', 'qwrmCHUBT57IHjVobVyw', 17),
    astromatEntry('A0002', 'id-ryugu-a0002', 50),
    astromatEntry('C0002', 'id-ryugu-c0002', 50),
    astromatEntry('B-7901', 'xAmdCHUBT57IHjVoduaR', 119),
    astromatEntry('B-7904', 'xwmdCHUBT57IHjVod-af', 5330),
    astromatEntry('BELGICA 7904', 'dgsrXIYB_AwVtcty69rB', 67, 'B 7904'),
    astromatEntry('Murchison', 'id-murchison', 3000),
    astromatEntry('Murchison Downs', 'id-murchison-downs', 20),
    astromatEntry('15555', 'QNKEkXQBpybrwNsBFdy-', 5176, '15555,209_01'),
    astromatEntry('APOLLO 15', 'CgwGYIYB_AwVtctytB3h', 5),
    astromatEntry('APOLLO 17', 'CwwGYIYB_AwVtctytB3m', 5),
    astromatEntry('Saint-S\u00e9verin', 'id-severin', 200, 'ST SEVERIN'),
    astromatEntry('Kr\u00e4henberg', 'id-krahenberg', 90),
    astromatEntry('BEREBA', 'Rdq6lnQBpybrwNsBYjqm', 4),
    astromatEntry('B\u00e9r\u00e9ba', 'JQlgCHUBT57IHjVoFbUd', 601, 'B\u00c9R\u00c9BA'),
    astromatEntry('CALETA EL COBRE 025', 'VQI38YUB_AwVtctyrRsc', 14),
    astromatEntry('CeC 022', '45cc1f1ddb743f2a7b00db8b42124f29', 2032, 'CALETA EL COBRE'),
    astromatEntry('SAN 03472', 'id-san-03472', 5),
    astromatEntry('San Angelo', 'id-san-angelo', 15),
    astromatEntry('AH 011', 'id-ah-011', 5),
    astromatEntry('Al Haggounia 001', 'id-al-haggounia', 50),
    astromatEntry('EET 87711', 'id-eet-87711', 20, 'EET\u00a087747_EET-10-1'),
    astromatEntry('EET 87747', 'id-eet-87747', 10),
    astromatEntry('A\u00efr', 'id-air', 25),
    astromatEntry('Fairfield', 'id-fairfield', 100),
    astromatEntry('N\u00e4s', 'id-nas', 15),
    astromatEntry('Nashville (stone)', 'id-nashville', 200),
  ];

  function setUpRealisticAstromat(entries: readonly RawRecord[] = catalogEntries()) {
    return setUp('astromat', {
      instead(request) {
        if (!request.url.pathname.endsWith('/samples/lookup')) return;
        const q = (request.parameters.q ?? '').toLowerCase();
        const size = Number(request.parameters.size);
        const matches = entries.filter((entry) => String(entry.name).toLowerCase().includes(q));
        return json({ status: 'success', data: matches.slice(0, size) });
      },
    });
  }

  it('checks recorded aliases before number prefixes on cold, warm and batch calls', async () => {
    const { resolve, refusal } = setUpRealisticAstromat([
      astromatEntry('DaG 067', 'small', 16, 'DAR AL GANI 67'),
      astromatEntry('DaG 670', 'large', 88, 'DAG670'),
      astromatEntry('SaU 562', 'other'),
      astromatEntry('SaU 005', 'padded'),
      astromatEntry('NWA 2086', 'near'),
    ]);
    expect(await resolve('Dar al Gani 67')).toMatchObject([{ id: 'small' }]);
    expect(await resolve('DaG６７', 'NWA ２０８６')).toMatchObject([
      { id: 'small' },
      { id: 'near' },
    ]);
    expect(await resolve('DaG67', 'DaG 67 meteorite', 'SaU 005')).toMatchObject([
      { id: 'small' },
      { id: 'small' },
      { id: 'padded' },
    ]);
    for (const input of [
      'NWA 208',
      'Northwest Africa 208',
      'NWA208',
      'SaU5',
      'Sayh al Uhaymir 5',
      'SaU５',
      'Sayh al Uhaymir ⁵ meteorite',
    ]) {
      const error = await refusal(input);
      expect(error.data).toMatchObject({ reason: 'unknown_term' });
      expect(error.message).toContain(input.includes('208') ? 'NWA 2086' : 'SaU 562');
    }
  });

  it('keeps whole Apollo numbers and never guesses missing leading digits', async () => {
    const { resolve, refusal } = setUpRealisticAstromat([astromatEntry('12016', 'apollo')]);
    expect(await resolve('12016', 'Apollo 12,016')).toMatchObject([
      { id: 'apollo' },
      { id: 'apollo' },
    ]);
    for (const input of ['2016', '２０１６', '2016 meteorite']) {
      expect((await refusal(input)).data).toMatchObject({ reason: 'unknown_term' });
    }
  });

  it.each([
    ['NWA7034', 'id-nwa-7034'],
    ['ALH84001', 'edq9lnQBpybrwNsB-kAp'],
    ['BEREBA', 'Rdq6lnQBpybrwNsBYjqm'],
    ['B\u00e9r\u00e9ba', 'JQlgCHUBT57IHjVoFbUd'],
    ['APOLLO 15', 'CgwGYIYB_AwVtctytB3h'],
    ['APOLLO 17', 'CwwGYIYB_AwVtctytB3m'],
    ['A0002', 'id-ryugu-a0002'],
    ['C0002', 'id-ryugu-c0002'],
    ['Yamato A', '6Rns4IYB_AwVtctyEE72'],
    ['Yamato B', '6hns4IYB_AwVtctyEU4E'],
    ['ALLAN HILLS METEORITE COLLECTION FIELD', 'adf4532558460c05f4a53ff8c9aca02e'],
    ['BELGICA 7904', 'dgsrXIYB_AwVtcty69rB'],
    ['B-7904', 'xwmdCHUBT57IHjVod-af'],
    ['San Angelo', 'id-san-angelo'],
    ['Al Haggounia 001', 'id-al-haggounia'],
  ])('preserves exact and existing Astromat matches for %s', async (input, id) => {
    const { resolve } = setUpRealisticAstromat();
    expect(await resolve(input)).toMatchObject([{ id, input }]);
  });

  it.each([
    ['Northwest Africa 7034', 'id-nwa-7034'],
    ['Allan Hills 84001', 'edq9lnQBpybrwNsB-kAp'],
    ['Allan Hills A76001', '8gmZCHUBT57IHjVoydjr'],
    ['Allan Hills 85-1', 'id-alh85-1'],
    ['Yamato 791197', 'id-y-791197'],
    ['Asuka 881020', 'id-a-881020'],
    ['Asuka 09004', 'qwrmCHUBT57IHjVobVyw'],
    ['Belgica 7901', 'xAmdCHUBT57IHjVoduaR'],
    ['murchison meteorite', 'id-murchison'],
    ['Northwest Africa 7034 meteorite', 'id-nwa-7034'],
    ['Apollo 15555', 'QNKEkXQBpybrwNsBFdy-'],
    ['Apollo 15,555', 'QNKEkXQBpybrwNsBFdy-'],
    ['Severin', 'id-severin'],
    ['Krahenberg', 'id-krahenberg'],
    ['CeC 025', 'VQI38YUB_AwVtctyrRsc'],
    ['Caleta el Cobre 022', '45cc1f1ddb743f2a7b00db8b42124f29'],
    ['Sandford Cliffs 03472', 'id-san-03472'],
    ['Al Huqf 011', 'id-ah-011'],
    ['air', 'id-air'],
    ['nas', 'id-nas'],
  ])('resolves normalized or unaccented Astromat name %s', async (input, id) => {
    const { resolve } = setUpRealisticAstromat();
    expect(await resolve(input)).toMatchObject([{ id, input }]);
  });

  it('ranks normalized exact name ahead of split names for Apollo 15555', async () => {
    const { resolve } = setUpRealisticAstromat();
    expect(await resolve('Apollo 15555')).toEqual([
      { id: 'QNKEkXQBpybrwNsBFdy-', input: 'Apollo 15555', names: ['15555', '15555,209_01'] },
    ]);
  });

  it('does not match Ryugu A0002 for Asuka 0002', async () => {
    const { find } = setUpRealisticAstromat();
    expect(await find('Asuka 0002')).toEqual({ outcome: 'none' });
  });

  it('prioritizes entry.name over upstream typos in entry.sampleName', async () => {
    const { resolve } = setUpRealisticAstromat();
    expect(await resolve('Elephant Moraine 87747')).toMatchObject([{ id: 'id-eet-87747' }]);
  });

  it('keeps BEREBA and B\u00e9r\u00e9ba distinct even when the 24 h catalog is already warm', async () => {
    const { resolve, sent } = setUpRealisticAstromat();
    // Warm the 24 h catalog via a miss.
    await resolve('Northwest Africa 7034');
    const afterWarm = sent().length;
    expect(await resolve('BEREBA')).toMatchObject([{ id: 'Rdq6lnQBpybrwNsBYjqm' }]);
    expect(await resolve('B\u00e9r\u00e9ba')).toMatchObject([{ id: 'JQlgCHUBT57IHjVoFbUd' }]);
    // Warm catalog serves subsequent lookups with zero upstream requests.
    expect(sent().length).toBe(afterWarm);
  });

  it('throws non-retryable ServiceUnavailable and does not cache when the catalog hits 9,999 entries', async () => {
    const full = Array.from({ length: 9_999 }, (_, index) =>
      astromatEntry(`S-${index}`, `id-${index}`),
    );
    const { refusal, sent } = setUpRealisticAstromat(full);
    const first = await refusal('Northwest Africa 7034');
    expect(first.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(first.data?.retryable).toBe(false);
    const callsAfterFirst = sent().filter(
      ([route, params]) => route === '/samples/lookup' && params?.q === '',
    ).length;
    expect(callsAfterFirst).toBe(1);

    // Not cached: a second call tries the upstream again instead of serving a cached error or list.
    const second = await refusal('Northwest Africa 7034');
    expect(second.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    const callsAfterSecond = sent().filter(
      ([route, params]) => route === '/samples/lookup' && params?.q === '',
    ).length;
    expect(callsAfterSecond).toBe(2);
  });

  it('isolates one caller abort from concurrent callers awaiting the shared Astromat catalog load', async () => {
    const catalog = catalogEntries();
    installFakeNetwork().otherwise((request) => {
      if (request.parameters.q === '') {
        return answerAfter(2_000, json({ status: 'success', data: catalog }));
      }
      return json({ status: 'success', data: [] });
    });
    const service = serviceFor('astromat');
    const abortA = new AbortController();
    const first = watch(() =>
      service.resolve(['Northwest Africa 7034'], makeCall({ signal: abortA.signal })),
    );
    const second = watch(() => service.resolve(['Allan Hills 84001'], makeCall()));

    await vi.advanceTimersByTimeAsync(1_500);
    abortA.abort(new Error('caller cancelled'));
    await vi.runAllTimersAsync();

    const [outcomeA, outcomeB] = await Promise.all([first.outcome, second.outcome]);
    expect(outcomeA.error).toMatchObject({ message: 'caller cancelled' });
    expect(outcomeB.value).toMatchObject([{ id: 'edq9lnQBpybrwNsB-kAp' }]);
  });
});

describe('batch ID resolution, deduplication, and partial timeout (#10)', () => {
  it('checks 50 PetDB IDs in one /locations/samples request and falls back to /samples/{id} only for misses', async () => {
    const locations = recorded('petdb-locations-samples-50-ids').data;
    const listedIds = locations.flatMap((parent) =>
      (parent.samples as RawRecord[]).map((sample) => String(sample.sampleId)),
    );
    expect(listedIds).toHaveLength(50);

    const coordlessId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const unknownId = '00000000000000000000000000000000';
    const coordlessProfile = {
      ...recorded('petdb-samples-profile').data[0],
      sampleId: coordlessId,
      sampleGeometry: null,
    };

    const { resolve, sent } = setUp('petdb', {
      profiles: [coordlessProfile as RawRecord],
      instead(request) {
        if (!request.url.pathname.endsWith('/locations/samples')) return;
        const param = request.parameters.sample ?? '';
        const filtered = locations.flatMap((parent) => {
          const samples = (parent.samples as RawRecord[]).filter((sample) =>
            param.includes(`id::[${sample.sampleId}]`),
          );
          return samples.length > 0 ? [{ ...parent, samples }] : [];
        });
        return json({ status: 'success', data: filtered });
      },
    });

    // 50 listed IDs: 1 single /locations/samples request, 0 /samples/{id} requests.
    const fifty = await resolve(...listedIds);
    expect(fifty.map(({ id }) => id)).toEqual(listedIds);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.[0]).toBe('/locations/samples');

    // 49 listed IDs + 1 coordinate-less ID: 1 /locations/samples + 1 /samples/{id} fallback.
    const before = sent().length;
    const mixed = await resolve(...listedIds.slice(0, 49), coordlessId);
    expect(mixed.map(({ id }) => id)).toEqual([...listedIds.slice(0, 49), coordlessId]);
    expect(
      sent()
        .slice(before)
        .map(([route]) => route),
    ).toEqual(['/locations/samples', `/samples/${coordlessId}`]);

    // Unknown ID fails with unknown_term after checking /samples/{id} and name fallback.
    const { refusal } = setUp('petdb', {
      instead(request) {
        if (request.url.pathname.endsWith('/locations/samples')) {
          return json({ status: 'success', data: [] });
        }
        return;
      },
    });
    const err = await refusal(listedIds[0] as string, unknownId);
    expect(err.data).toMatchObject({ reason: 'unknown_term', field: 'samples' });
  });

  it('checks 50 Astromat IDs from the shared cached catalog (1 cold, 0 warm) and resolves ID-shaped names', async () => {
    const fiftyEntries: RawRecord[] = Array.from({ length: 50 }, (_, index) => ({
      name: `Sample-${index}`,
      docCount: 10,
      sampleId: `astromatID${String(index).padStart(10, '0')}`,
      sampleName: `Sample-${index}`,
    }));
    const idShaped = recorded('astromat-samples-lookup-id-shaped-name').data;
    const missingFromCatalogId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const missingProfile = {
      ...recorded('astromat-samples-profile').data[0],
      sampleId: missingFromCatalogId,
    };

    const { resolve, sent } = setUp('astromat', {
      lookup: [...fiftyEntries, ...idShaped],
      profiles: [missingProfile as RawRecord],
    });

    const ids = fiftyEntries.map((entry) => String(entry.sampleId));
    // Cold: 1 request (/samples/lookup?q=&size=9999) for all 50 IDs.
    const first = await resolve(...ids);
    expect(first.map(({ id }) => id)).toEqual(ids);
    expect(sent()).toEqual([['/samples/lookup', { q: '' }]]);

    // Warm: 0 requests for all 50 IDs.
    const second = await resolve(...ids);
    expect(second.map(({ id }) => id)).toEqual(ids);
    expect(sent()).toHaveLength(1);

    // ID-shaped name CE6C0200YJFM001EGP01 misses catalog ID & /samples/{id}, resolves via name!
    const beforeIdShaped = sent().length;
    const resolvedIdShaped = await resolve('CE6C0200YJFM001EGP01', missingFromCatalogId);
    expect(resolvedIdShaped).toMatchObject([
      { id: '36112f6a79bbda2596f48ed732fa8682', input: 'CE6C0200YJFM001EGP01' },
      { id: missingFromCatalogId, input: missingFromCatalogId, names: [] },
    ]);
    expect(sent().slice(beforeIdShaped)).toEqual([
      ['/samples/CE6C0200YJFM001EGP01'],
      [`/samples/${missingFromCatalogId}`],
    ]);
  });

  it('deduplicates repeated inputs while preserving caller order and raw inputs', async () => {
    const locations = recorded('petdb-locations-samples-50-ids').data;
    const listedIds = locations
      .flatMap((parent) => (parent.samples as RawRecord[]).map((sample) => String(sample.sampleId)))
      .slice(0, 3);
    const [id0, id1] = listedIds as [string, string];

    const { resolve, sent } = setUp('petdb', {
      instead(request) {
        if (!request.url.pathname.endsWith('/locations/samples')) return;
        const param = request.parameters.sample ?? '';
        const filtered = locations.flatMap((parent) => {
          const samples = (parent.samples as RawRecord[]).filter((sample) =>
            param.includes(`id::[${sample.sampleId}]`),
          );
          return samples.length > 0 ? [{ ...parent, samples }] : [];
        });
        return json({ status: 'success', data: filtered });
      },
    });

    const result = await resolve(id0, ` ${id1} `, id0, id1, ` ${id0}`);
    expect(result).toEqual([
      { id: id0, input: id0, names: [] },
      { id: id1, input: ` ${id1} `, names: [] },
      { id: id0, input: id0, names: [] },
      { id: id1, input: id1, names: [] },
      { id: id0, input: ` ${id0}`, names: [] },
    ]);
    expect(sent()).toHaveLength(1);
  });

  it('bounds concurrency so 50 PetDB names never trip upstream_busy and fails with partial-progress Timeout', async () => {
    // 50 distinct PetDB names with hyphens (each triggers /samples/lookup for hyphen + en-dash = 2 requests, ~2 s).
    // With a 50 s budget, ~16 resolve before timeout; never overflows maxQueueDepth: 50 (no upstream_busy).
    const names = Array.from({ length: 50 }, (_, index) => `CORE-${index + 1}`);
    const lookup = names.map((name, index) =>
      lookupEntry(name.replaceAll('-', '\u2013'), String(index + 1).padStart(32, 'a'), 5),
    );
    const analyses = names.map((name, index) =>
      namedAnalysis(name.replaceAll('-', '\u2013'), String(index + 1).padStart(32, 'a'), 5),
    );

    const { refusal } = setUp('petdb', { analyses, lookup });
    const error = await refusal(...names);
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    const resolved = error.data?.resolved as { input: string; id: string }[] | undefined;
    const remaining = error.data?.remaining as string[] | undefined;
    expect(Array.isArray(resolved)).toBe(true);
    expect(Array.isArray(remaining)).toBe(true);
    expect((resolved?.length ?? 0) > 0).toBe(true);
    expect((remaining?.length ?? 0) > 0).toBe(true);
    expect((resolved?.length ?? 0) + (remaining?.length ?? 0)).toBe(50);
    // Message and literals carry both resolved IDs and remaining inputs.
    for (const item of resolved ?? []) {
      expect(error.message).toContain(item.input);
      expect(error.message).toContain(item.id);
      expect(error.literals).toContain(item.id);
    }
    for (const left of remaining ?? []) {
      expect(error.message).toContain(left);
      expect(error.literals).toContain(left);
    }
  });

  it('returns empty with zero requests for an empty samples list and propagates caller abort untouched', async () => {
    const { resolve, sent } = setUp('petdb', {});
    expect(await resolve()).toEqual([]);
    expect(sent()).toEqual([]);

    installFakeNetwork().otherwise(() => answerAfter(5_000, json({ status: 'success', data: [] })));
    const service = serviceFor('petdb');
    const abort = new AbortController();
    const pending = watch(() =>
      service.resolve(['CORE-1', 'CORE-2'], makeCall({ signal: abort.signal })),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    abort.abort(new Error('user aborted'));
    await vi.runAllTimersAsync();
    const outcome = await pending.outcome;
    expect(outcome.error).toMatchObject({ message: 'user aborted' });
  });

  it('resolves Astromat ID-shaped name CE6C0200YJFM001EGP01 in find() too', async () => {
    const idShaped = recorded('astromat-samples-lookup-id-shaped-name').data;
    const profile = {
      ...recorded('astromat-samples-profile').data[0],
      sampleId: '36112f6a79bbda2596f48ed732fa8682',
      sampleName: 'CE6C0200YJFM001EGP01',
    };
    const { find } = setUp('astromat', { lookup: idShaped, profiles: [profile as RawRecord] });
    expect(await find('CE6C0200YJFM001EGP01')).toMatchObject({
      outcome: 'found',
      sample: { id: '36112f6a79bbda2596f48ed732fa8682' },
    });
  });
});

describe('PetDB partial names with swapped separators (#33)', () => {
  it('keeps ALV-2384 ambiguous with all 4 recorded candidates using 3 lookups', async () => {
    const { refusal, sent } = setUp('petdb', {
      lookup: recorded('petdb-samples-lookup-2384').data,
    });
    const error = await refusal('ALV-2384');
    expect(error.data).toMatchObject({
      reason: 'ambiguous_term',
      field: 'samples',
      input: 'ALV-2384',
    });
    const candidateNames = (
      (error.data?.candidates as readonly { readonly term: string }[]) ?? []
    ).map(({ term }) => term);
    expect(candidateNames.toSorted()).toEqual([
      'ALV 2384-10',
      'ALV 2384-3',
      'ALV 2384-9',
      'ALV2384-001',
    ]);
    const lookups = sent().filter(([route]) => route === '/samples/lookup');
    expect(lookups).toEqual([
      ['/samples/lookup', { q: 'ALV-2384' }],
      ['/samples/lookup', { q: 'ALV\u20132384' }],
      ['/samples/lookup', { q: '2384' }],
    ]);
  });

  it('returns all 3 ALV-1647 candidates in find(), rejecting ALV1389-1647, using 3 lookups', async () => {
    const { find, sent } = setUp('petdb', {
      lookup: recorded('petdb-samples-lookup-1647').data,
    });
    const match = await find('ALV-1647');
    expect(match.outcome).toBe('several');
    if (match.outcome !== 'several') throw new Error(`unexpected outcome ${match.outcome}`);
    expect(match.total).toBe(3);
    expect(match.candidates.flatMap(({ names }) => names).toSorted()).toEqual([
      'ALV 1647 1A',
      'ALV 1647 3C',
      'ALV 1647 3E',
    ]);
    const lookups = sent().filter(([route]) => route === '/samples/lookup');
    expect(lookups).toEqual([
      ['/samples/lookup', { q: 'ALV-1647' }],
      ['/samples/lookup', { q: 'ALV\u20131647' }],
      ['/samples/lookup', { q: '1647' }],
    ]);
  });

  it('falls back to separator variants when surestPart truncates at 5,000 entries', async () => {
    const filler = Array.from({ length: 5_000 }, (_, index) =>
      lookupEntry(`OTHER-2384-${index}`, `fill-${index}`, 1),
    );
    const { resolve, sent } = setUp('petdb', {
      lookup: [...filler, lookupEntry('ALV 2384', 'whole-id', 50)],
    });
    const [sample] = await resolve('ALV-2384');
    expect(sample).toEqual({ id: 'whole-id', input: 'ALV-2384', names: ['ALV 2384'] });
    const lookups = sent().filter(([route]) => route === '/samples/lookup');
    expect(lookups).toEqual([
      ['/samples/lookup', { q: 'ALV-2384' }],
      ['/samples/lookup', { q: 'ALV\u20132384' }],
      ['/samples/lookup', { q: '2384' }],
      ['/samples/lookup', { q: 'ALV 2384' }],
    ]);
  });

  it('applies surestPart to plainText so fullwidth inputs resolve consistently without extra lookups', async () => {
    const { refusal, sent } = setUp('petdb', {
      lookup: recorded('petdb-samples-lookup-2384').data,
    });
    const error = await refusal('ＡＬＶ-２３８４');
    expect(error.data).toMatchObject({ reason: 'ambiguous_term' });
    expect(error.data?.candidates).toHaveLength(4);
    expect(sent().filter(([route]) => route === '/samples/lookup')).toEqual([
      ['/samples/lookup', { q: 'ＡＬＶ-２３８４' }],
      ['/samples/lookup', { q: 'ALV-2384' }],
      ['/samples/lookup', { q: 'ALV\u20132384' }],
      ['/samples/lookup', { q: '2384' }],
    ]);

    const { find, sent: sentPlain } = setUp('petdb', { lookup: [] });
    expect(await find('１８３９')).toEqual({ outcome: 'none' });
    // `1839` was already sent as `plain` in spellings(); surestPart(plain) === plain does not re-send it.
    expect(sentPlain().filter(([route]) => route === '/samples/lookup')).toEqual([
      ['/samples/lookup', { q: '１８３９' }],
      ['/samples/lookup', { q: '1839' }],
    ]);
  });
});

describe('HTML character references in sample names (#42)', () => {
  it('characterizes live bare-ampersand PetDB samples staying intact', async () => {
    const { resolve } = setUp('petdb', {
      lookup: recorded('petdb-samples-lookup-amp').data,
    });
    const [pv, md, xh] = await resolve('P&V', 'M&D', 'X-HORIZON/7&8');
    expect(pv?.names).toEqual(['P&V']);
    expect(md?.names).toEqual(['M&D']);
    expect(xh?.names).toEqual(['X-HORIZON/7&8']);
  });

  it('resolves decoded and raw Astromat entity sample names on both cold and warm catalog', async () => {
    const lookup = [
      ...recorded('astromat-samples-lookup-24149').data,
      ...recorded('astromat-samples-lookup-65500').data,
    ];
    for (const [input, id, expectedName] of [
      ['24149#<20UM', 'UdlLlnQBpybrwNsBrm9k', '24149#<20UM'],
      ['24149#&LT;20UM', 'UdlLlnQBpybrwNsBrm9k', '24149#<20UM'],
      ['２４１４９#&lt;20um', 'UdlLlnQBpybrwNsBrm9k', '24149#<20UM'],
      ['65500,4#>150UM', '1djelHQBpybrwNsBqme0', '65500,4#>150UM'],
      ['65500,4#&GT;150UM', '1djelHQBpybrwNsBqme0', '65500,4#>150UM'],
    ] as const) {
      const { resolve } = setUp('astromat', { lookup });
      const [sample] = await resolve(input);
      expect(sample).toEqual({
        id,
        input,
        names: [expectedName, expectedName.startsWith('24149') ? '24149' : '65500'],
      });
    }

    // Normal input without entities sends one lookup, zero extra requests.
    const { resolve, sent } = setUp('astromat', { lookup });
    const [plainSample] = await resolve('24149');
    expect(plainSample?.names).toEqual(['24149', '24149#<20UM']);
    expect(sent()).toEqual([['/samples/lookup', { q: '24149' }]]);
  });

  it('matches entity-bearing PetDB sample names in readNamed, lookUpMeant, and find while sending raw upstream names', async () => {
    const rawName = 'X-100&LT;20UM';
    const rawParent = 'PARENT&AMP;1';
    const holds: NamedSamples = {
      analyses: [
        namedAnalysis(rawName, 'id-a', 12, { rootParent: rawParent }),
        namedAnalysis(rawName, 'id-b', 8, { rootParent: 'PARENT&AMP;2' }),
      ],
      lookup: [lookupEntry(rawName, 'id-a', 20, rawParent)],
    };

    // Raw input hits readNamed directly and keeps both namesakes with decoded names and parents.
    const rawRun = setUp('petdb', holds);
    expect(await rawRun.find(rawName)).toEqual({
      outcome: 'several',
      total: 2,
      candidates: [
        { id: 'id-a', names: ['X-100<20UM'], parent: 'PARENT&1', valueCount: 12 },
        { id: 'id-b', names: ['X-100<20UM'], parent: 'PARENT&2', valueCount: 8 },
      ],
    });
    expect(rawRun.sent()).toEqual([['/search/results', { sampleNames: rawName }]]);

    // Decoded input AND swapped-separator decoded input resolve via lookUpMeant, sending raw sampleNames=.
    for (const input of ['X-100<20UM', 'X 100<20UM']) {
      const decodedRun = setUp('petdb', holds);
      const error = await decodedRun.refusal(input);
      expect(error.data).toMatchObject({
        reason: 'ambiguous_term',
        candidates: [
          { id: 'id-a', parent: 'PARENT&1', term: 'X-100<20UM' },
          { id: 'id-b', parent: 'PARENT&2', term: 'X-100<20UM' },
        ],
      });
      expect(decodedRun.sent().at(-1)).toEqual(['/search/results', { sampleNames: rawName }]);
    }

    // Single unique PetDB sample with entity resolves on both raw and decoded inputs in locateBatch.
    const uniqueHolds: NamedSamples = {
      analyses: [namedAnalysis(rawName, 'id-a', 12, { rootParent: rawParent })],
      lookup: [lookupEntry(rawName, 'id-a', 12, rawParent)],
    };
    const batch = setUp('petdb', uniqueHolds);
    expect(await batch.resolve(rawName, 'X-100<20UM')).toEqual([
      { id: 'id-a', input: rawName, names: ['X-100<20UM'] },
      { id: 'id-a', input: 'X-100<20UM', names: ['X-100<20UM'] },
    ]);
  });
});
