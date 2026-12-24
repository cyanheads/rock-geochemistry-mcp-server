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
import { finish, installFakeNetwork, makeCall, status } from '../../helpers/fake-network.js';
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
      ['/search/results', { sampleNames: '1256D-23R2-16-20' }],
    ]);
  });
});

describe('the order in which an input is read', () => {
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
