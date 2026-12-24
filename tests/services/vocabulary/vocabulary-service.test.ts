/**
 * @fileoverview The vocabularies of one database as the service reads, keeps, and shares them. Only
 * `fetch` is replaced: the client, its queue, and the cache are the real ones, on fake timers.
 * @module tests/services/vocabulary/vocabulary-service
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEarthchemClient,
  type EarthchemClient,
  type VocabularyField,
} from '@/services/earthchem/earthchem-client.js';
import type { SearchFilters } from '@/services/earthchem/earthchem-parameters.js';
import type { DatabaseId, TermField } from '@/services/types.js';
import {
  createVocabularyService,
  type NamedFilter,
  toNodes,
  toTerms,
  type VocabularyService,
} from '@/services/vocabulary/vocabulary-service.js';
import {
  type Answer,
  answerAfter,
  finish,
  installFakeNetwork,
  json,
  makeCall,
  status,
  watch,
} from '../../helpers/fake-network.js';
import { recordedText } from '../../helpers/recorded.js';
import { recordedVocabulary } from '../../helpers/vocabularies.js';

const HOUR_MS = 3_600_000;

const clients: EarthchemClient[] = [];

function serviceFor(database: DatabaseId): VocabularyService {
  const client = createEarthchemClient(database);
  clients.push(client);
  return createVocabularyService(client);
}

/** A flat vocabulary with these counts. */
function counts(values: Readonly<Record<string, number>>): Response {
  const data = Object.entries(values).map(([name, docCount]) => ({ name, docCount }));
  return json({ status: 'success', data });
}

const inYear = (publicationYear: number): SearchFilters => ({ publicationYear });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a whole vocabulary', () => {
  it('is read once and kept for 24 hours', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => json(recordedText('petdb-vocabularies-tectonicsettings')));
    const service = serviceFor('petdb');
    const read = () => finish(() => service.nodes('tectonicSettings', [], makeCall()));

    // 31 names on record, with seamount, ophiolite, and oceanic plateau each in two cases.
    expect((await read()).value).toHaveLength(28);
    await vi.advanceTimersByTimeAsync(23 * HOUR_MS);
    await read();
    expect(network.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(HOUR_MS);
    await read();
    expect(network.requests).toHaveLength(2);
  });

  it('is the same one for an empty scope and for none', async () => {
    const network = installFakeNetwork(counts({ RIFT: 1 }));
    const service = serviceFor('petdb');
    await finish(() => service.nodes('tectonicSettings', [], makeCall()));
    await finish(() => service.nodes('tectonicSettings', [{}], makeCall()));
    expect(network.requests).toHaveLength(1);
  });

  it('is separate for each field and each database', async () => {
    const network = installFakeNetwork();
    network.otherwise(({ url }) => counts({ [url.hostname]: 1 }));
    const [petdb, astromat] = [serviceFor('petdb'), serviceFor('astromat')];
    await finish(() => petdb.nodes('authors', [], makeCall()));
    await finish(() => petdb.nodes('laboratories', [], makeCall()));
    const { value } = await finish(() => astromat.nodes('authors', [], makeCall()));
    expect(value?.map(({ path }) => path[0])).toEqual(['api.astromat.org']);
    expect(network.requests.map(({ url }) => url.pathname)).toEqual([
      '/v5/vocabularies/authors',
      '/v5/vocabularies/laboratories',
      '/v5/vocabularies/authors',
    ]);
  });

  it('is read again after a failure, which is not kept', async () => {
    const network = installFakeNetwork(status(404), counts({ RIFT: 1 }));
    const service = serviceFor('petdb');
    const read = () => finish(() => service.nodes('tectonicSettings', [], makeCall()));
    expect((await read()).error).toBeDefined();
    expect((await read()).value).toHaveLength(1);
    expect(network.requests).toHaveLength(2);
  });

  it('that fills its request is refused by name, and never kept', async () => {
    const full = () =>
      counts(Object.fromEntries(Array.from({ length: 9_999 }, (_, index) => [`N${index}`, 1])));
    const network = installFakeNetwork(full(), full(), counts({ 'Doe, J.': 1 }));
    const service = serviceFor('petdb');
    const resolve = () => finish(() => service.resolveTerms('authors', ['Doe'], makeCall()));
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await resolve()).error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        message: expect.stringContaining('authors'),
      });
    }
    expect((await resolve()).value?.resolved).toHaveLength(1);
    expect(network.requests).toHaveLength(3);
  });
});

describe('a vocabulary under filters', () => {
  it('is kept for an hour', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => counts({ RIFT: 1 }));
    const service = serviceFor('petdb');
    const read = () => finish(() => service.nodes('tectonicSettings', [inYear(1999)], makeCall()));
    await read();
    await vi.advanceTimersByTimeAsync(HOUR_MS - 60_000);
    await read();
    expect(network.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await read();
    expect(network.requests).toHaveLength(2);
  });

  it('never stands in for the whole one', async () => {
    const network = installFakeNetwork(counts({ RIFT: 1 }), counts({ RIFT: 50, TRENCH: 2 }));
    const service = serviceFor('petdb');
    await finish(() => service.nodes('tectonicSettings', [inYear(1999)], makeCall()));
    const { value } = await finish(() => service.nodes('tectonicSettings', [], makeCall()));
    expect(value).toHaveLength(2);
    expect(network.requests[0]?.parameters).toEqual({ publicationYears: '1999', size: '9999' });
    expect(network.requests[1]?.parameters).toEqual({ size: '9999' });
  });

  it('is one and the same for filters in another order', async () => {
    const network = installFakeNetwork(counts({ RIFT: 1 }));
    const service = serviceFor('petdb');
    const scopes: SearchFilters[] = [
      { authors: ['Doe, J.', 'Roe, R.'], publicationYear: 1999 },
      { publicationYear: 1999, authors: ['Roe, R.', 'Doe, J.'] },
    ];
    for (const scope of scopes) {
      const { value } = await finish(() => service.nodes('tectonicSettings', [scope], makeCall()));
      expect(value).toHaveLength(1);
    }
    expect(network.requests).toHaveLength(1);
  });

  it('is another for filters with another value', async () => {
    const network = installFakeNetwork(counts({ RIFT: 1 }), counts({ RIFT: 2 }));
    const service = serviceFor('petdb');
    await finish(() => service.nodes('tectonicSettings', [inYear(1999)], makeCall()));
    const { value } = await finish(() =>
      service.nodes('tectonicSettings', [inYear(2000)], makeCall()),
    );
    expect(value?.[0]?.approxValues).toBe(2);
    expect(network.requests).toHaveLength(2);
  });

  it('can have no names at all', async () => {
    installFakeNetwork(json(recordedText('petdb-search-empty')));
    const service = serviceFor('petdb');
    const { value } = await finish(() => service.nodes('authors', [inYear(1800)], makeCall()));
    expect(value).toEqual([]);
  });

  it('makes room by its names, 150,000 in all, the one used longest ago first', async () => {
    const names = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [`N${index}`, 1]));
    const network = installFakeNetwork();
    network.otherwise(() => counts(names));
    const service = serviceFor('petdb');
    const read = (year: number) =>
      finish(() => service.nodes('authors', [inYear(year)], makeCall()));
    for (let year = 1; year <= 29; year++) await read(year);
    await read(1);
    expect(network.requests).toHaveLength(29);
    // Year 1 was used again, so year 2 goes.
    await read(30);
    await read(1);
    expect(network.requests).toHaveLength(30);
    await read(2);
    expect(network.requests).toHaveLength(31);
  });

  it('keeps many short ones', async () => {
    const network = installFakeNetwork();
    network.otherwise(() => counts({ RIFT: 1 }));
    const service = serviceFor('petdb');
    const read = (year: number) =>
      finish(() => service.nodes('tectonicSettings', [inYear(year)], makeCall()));
    for (let year = 1; year <= 300; year++) await read(year);
    await read(1);
    expect(network.requests).toHaveLength(300);
  });
});

describe('a vocabulary under several sets of filters', () => {
  it('adds the counts up by name', async () => {
    const network = installFakeNetwork(
      counts({ RIFT: 3, SEAMOUNT: 10 }),
      counts({ RIFT: 4, Seamount: 5, TRENCH: 1 }),
    );
    const service = serviceFor('petdb');
    const { value } = await finish(() =>
      service.nodes('tectonicSettings', [inYear(1999), inYear(2000)], makeCall()),
    );
    expect(value?.map(({ approxValues, path }) => [path[0], approxValues])).toEqual([
      ['RIFT', 7],
      ['SEAMOUNT', 15],
      ['TRENCH', 1],
    ]);
    expect(value?.[0]?.spellings).toEqual([['RIFT']]);
    expect(value?.[1]?.spellings).toEqual([['SEAMOUNT'], ['Seamount']]);
    expect(network.requests).toHaveLength(2);
  });

  it('adds up a nested one at every level', async () => {
    const part = (values: number) => ({
      name: 'MAJ',
      docCount: values,
      subValues: [{ name: 'MgO', docCount: values }],
    });
    installFakeNetwork(
      json({ status: 'success', data: [part(2)] }),
      json({ status: 'success', data: [part(5)] }),
    );
    const { value } = await finish(() =>
      serviceFor('petdb').nodes('variables', [inYear(1), inYear(2)], makeCall()),
    );
    expect(value?.map(({ approxValues, path }) => [path, approxValues])).toEqual([
      [['MAJ'], 7],
      [['MAJ', 'MgO'], 7],
    ]);
  });

  it('asks only for the sets it has not read, and leaves those it has as they were', async () => {
    const network = installFakeNetwork(counts({ RIFT: 3 }), counts({ RIFT: 4 }));
    const service = serviceFor('petdb');
    const read = (...years: number[]) =>
      finish(() => service.nodes('tectonicSettings', years.map(inYear), makeCall()));
    await read(1999);
    expect((await read(1999, 2000)).value?.[0]?.approxValues).toBe(7);
    expect((await read(1999)).value?.[0]?.approxValues).toBe(3);
    expect(network.requests).toHaveLength(2);
  });

  it('fails as a whole when one of them does', async () => {
    const network = installFakeNetwork(counts({ RIFT: 3 }), status(404));
    const { error } = await finish(() =>
      serviceFor('petdb').nodes('tectonicSettings', [inYear(1), inYear(2)], makeCall()),
    );
    expect(error).toBeInstanceOf(McpError);
    expect(network.requests).toHaveLength(2);
  });
});

describe('callers that wait for one vocabulary', () => {
  const slow = (answer = counts({ RIFT: 1 })): Answer => answerAfter(5_000, answer);
  const reason = new Error('The caller closed the connection.');

  it('share one request, whatever they look up in it', async () => {
    const network = installFakeNetwork(slow(json(recordedText('petdb-vocabularies-variables'))));
    const service = serviceFor('petdb');
    const waiting = [
      watch(() => service.resolveVariables(['MgO'], makeCall())),
      watch(() => service.resolveVariables(['nickel'], makeCall())),
      watch(() => service.variableNamer(makeCall())),
    ];
    await vi.runAllTimersAsync();
    for (const { outcome } of waiting) expect((await outcome).error).toBeUndefined();
    expect(network.requests).toHaveLength(1);
  });

  it('get it although one of them goes away', async () => {
    const network = installFakeNetwork(slow());
    const service = serviceFor('petdb');
    const leaver = new AbortController();
    const first = watch(() =>
      service.nodes('tectonicSettings', [], makeCall({ signal: leaver.signal })),
    );
    const second = watch(() => service.nodes('tectonicSettings', [], makeCall()));
    await vi.advanceTimersByTimeAsync(2_000);
    leaver.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect((await first.outcome).error).toBe(reason);
    expect(second.settled()).toBe(false);
    expect(network.requests[0]?.signal.aborted).toBe(false);
    await vi.runAllTimersAsync();
    expect((await second.outcome).value).toHaveLength(1);
    expect(network.requests).toHaveLength(1);
  });

  it('end the request when all of them have gone, and the next caller starts anew', async () => {
    const network = installFakeNetwork(slow(), counts({ RIFT: 1 }));
    const service = serviceFor('petdb');
    const leavers = [new AbortController(), new AbortController()];
    const waiting = leavers.map(({ signal }) =>
      watch(() => service.nodes('tectonicSettings', [], makeCall({ signal }))),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    for (const leaver of leavers) leaver.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    for (const { outcome } of waiting) expect((await outcome).error).toBe(reason);
    expect(network.requests[0]?.signal.aborted).toBe(true);
    const { value } = await finish(() => service.nodes('tectonicSettings', [], makeCall()));
    expect(value).toHaveLength(1);
    expect(network.requests).toHaveLength(2);
  });
});

describe('a filter', () => {
  it.each<[NamedFilter, string, string, VocabularyField, string]>([
    ['sample_types', 'basalt', 'petdb-vocabularies-taxons', 'taxons', 'BASALT'],
    ['features', 'Iceland', 'petdb-vocabularies-geofeatures', 'geoFeatures', 'ICELAND'],
    [
      'tectonic_settings',
      'trench',
      'petdb-vocabularies-tectonicsettings',
      'tectonicSettings',
      'TRENCH',
    ],
    ['expeditions', 'a112 25', 'petdb-vocabularies-expeditions', 'expeditions', 'A112-25'],
    ['authors', 'Niu', 'petdb-vocabularies-authors', 'authors', 'Niu, Y.'],
    ['laboratories', 'Woods Hole', 'petdb-vocabularies-laboratories', 'laboratories', 'WOODS HOLE'],
    ['minerals', 'olivine', 'petdb-vocabularies-analysistypes', 'analysisTypes', 'OLIVINE'],
  ])('%s is looked up in its own vocabulary', async (filter, input, fixture, field, name) => {
    const network = installFakeNetwork(json(recordedText(fixture)));
    const service = serviceFor('petdb');
    const { value } = await finish(() => service.resolveTerms(filter, [input], makeCall()));
    expect(network.requests[0]?.url.pathname).toBe(`/v5/vocabularies/${field}`);
    expect(value?.resolved[0]?.nodes[0].path.at(-1)).toBe(name);
  });

  it('minerals finds a mineral and nothing of another group', async () => {
    installFakeNetwork(json(recordedText('astromat-vocabularies-analysistypes')));
    const service = serviceFor('astromat');
    const { value } = await finish(() => service.resolveTerms('minerals', ['glass'], makeCall()));
    // Glass is a rock, an inclusion, and a mineral on record.
    expect(value?.resolved[0]?.nodes.map(({ path }) => path)).toEqual([['mineral', 'GLASS']]);
    const { error } = await finish(() =>
      service.resolveTerms('minerals', ['chondrule'], makeCall()),
    );
    expect(error).toMatchObject({ data: { reason: 'unknown_term', field: 'minerals' } });
  });

  it('components finds every part that is not the whole rock', async () => {
    installFakeNetwork(json(recordedText('astromat-vocabularies-analysistypes')));
    const { value } = await finish(() =>
      serviceFor('astromat').resolveTerms('components', ['chondrule', 'CAI', 'clast'], makeCall()),
    );
    expect(value?.resolved.map(({ nodes }) => nodes.map(({ path }) => path.join('/')))).toEqual([
      ['component/CHONDRULE', 'inclusion/CHONDRULE'],
      ['inclusion/CAI'],
      ['component/CLAST', 'rock/CLAST'],
    ]);
  });

  it('components is refused on PetDB, which records none', async () => {
    installFakeNetwork(json(recordedText('petdb-vocabularies-analysistypes')));
    const { error } = await finish(() =>
      serviceFor('petdb').resolveTerms('components', ['chondrule'], makeCall()),
    );
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsupported_filter', field: 'components' },
    });
  });

  it('names the database it looked in', async () => {
    installFakeNetwork(json(recordedText('astromat-vocabularies-expeditions')));
    const { error } = await finish(() =>
      serviceFor('astromat').resolveTerms('expeditions', ['ALVIN'], makeCall()),
    );
    expect(error).toMatchObject({ message: expect.stringContaining('astromat') });
  });
});

describe('the name of a recorded value', () => {
  async function namerFor(database: DatabaseId, fixture: string) {
    installFakeNetwork(json(recordedText(fixture)));
    const { value } = await finish(() => serviceFor(database).variableNamer(makeCall()));
    if (!value) throw new Error('No namer.');
    return value;
  }

  it('is the code, whichever mass-fraction group holds it', async () => {
    const nameOf = await namerFor('petdb', 'petdb-vocabularies-variables-whole');
    expect(nameOf('MAJ', 'Ni')).toBe('Ni');
    expect(nameOf('TE', 'Ni')).toBe('Ni');
    expect(nameOf('REE', 'Ba')).toBe('Ba');
    expect(nameOf('IR', 'Sr87_Sr86')).toBe('Sr87_Sr86');
    expect(nameOf('AGE', 'AGE')).toBe('AGE');
  });

  it('has the group where the code alone means something else', async () => {
    const nameOf = await namerFor('astromat', 'astromat-vocabularies-variables-some');
    expect(nameOf('MAJ', 'SiO2')).toBe('SiO2');
    expect(nameOf('MODE', 'SiO2')).toBe('MODE:SiO2');
    expect(nameOf('EM', 'OLIVINE')).toBe('EM:OLIVINE');
    expect(nameOf('MODE', 'OLIVINE')).toBe('MODE:OLIVINE');
  });

  it('is the code for one that the vocabulary lacks', async () => {
    const nameOf = await namerFor('petdb', 'petdb-vocabularies-variables');
    expect(nameOf('NEW', 'Xy2')).toBe('Xy2');
  });

  it('is the one that a request for the same variable gets', async () => {
    const { nodes } = recordedVocabulary('astromat-vocabularies-variables-some');
    installFakeNetwork(json(recordedText('astromat-vocabularies-variables-some')));
    const service = serviceFor('astromat');
    const { value: nameOf } = await finish(() => service.variableNamer(makeCall()));
    const inputs = ['Ni', 'SiO2', 'EM:OLIVINE', 'MODE:OLIVINE', 'eNd', 'Fo', 'CALCIO-OLIVINE'];
    const { value } = await finish(() => service.resolveVariables(inputs, makeCall()));
    for (const { code, groups, id } of value?.variables ?? []) {
      expect(groups.map((group) => nameOf?.(group, code))).toEqual(groups.map(() => id));
      expect(nodes.some(({ spellings }) => spellings[0][1] === code)).toBe(true);
    }
    expect(value?.variables).toHaveLength(7);
  });
});

describe('listed terms', () => {
  const list = (field: Exclude<TermField, 'materials'>, fixture: string) =>
    toTerms(field, recordedVocabulary(fixture).nodes);

  it('give a path where names are nested, and none where they are flat', () => {
    expect(list('sample_types', 'petdb-vocabularies-taxons')).toContainEqual({
      term: 'KIMBERLITE',
      path: 'exotic > KIMBERLITE',
      approxValues: 172_997,
    });
    expect(list('tectonic_settings', 'petdb-vocabularies-tectonicsettings')).toContainEqual({
      term: 'TRENCH',
      approxValues: 5_456,
    });
  });

  it('list a variable once, with its groups, its values together, and its meaning', () => {
    const terms = list('variables', 'petdb-vocabularies-variables');
    expect(terms.filter(({ term }) => term === 'Ni')).toEqual([
      { term: 'Ni', groups: ['MAJ', 'TE'], label: 'nickel', approxValues: 37_385 + 44_271 },
    ]);
    expect(terms.find(({ term }) => term === 'E_Nd')?.label).toBe('epsilon neodymium');
    // A group isn't a variable.
    expect(terms.some(({ term }) => term === 'MAJ')).toBe(false);
  });

  it('list the minerals and the components apart from the rest of the analysis types', () => {
    const minerals = list('minerals', 'astromat-vocabularies-analysistypes');
    expect(minerals.every(({ path }) => path?.startsWith('mineral > '))).toBe(true);
    const components = list('components', 'astromat-vocabularies-analysistypes');
    expect(components.map(({ path }) => path).toSorted()).toEqual([
      'component > CHONDRULE',
      'component > CLAST',
      'component > MATRIX',
      'component > SEPARATE',
      'inclusion > AOA',
      'inclusion > CAI',
      'inclusion > CHONDRULE',
      'rock > CLAST',
      'rock > GROUNDMASS',
      'rock > INSOLUBLE ORGANIC MATERIAL',
      'rock > INTERSTITIAL',
      'rock > LEACHATE',
      'rock > MATRIX',
      'rock > MESOSTASIS',
      'rock > PRESOLAR GRAIN',
      'rock > RESIDUE',
      'rock > SEPARATE',
      'rock > VEIN',
    ]);
  });

  it('list each spelling of a title, since a title joins to papers by its exact text', () => {
    const nodes = toNodes([
      { name: 'Basalts of the EPR', values: 3 },
      { name: 'BASALTS OF THE EPR ', values: 4 },
    ]);
    expect(toTerms('publication_titles', nodes).map(({ term }) => term)).toEqual([
      'Basalts of the EPR',
      'BASALTS OF THE EPR ',
    ]);
  });
});
