/**
 * @fileoverview The papers of one database: how the index is read, merged, and kept, and which papers a
 * DOI or a citation number leads to. The rows are those of 25 recorded papers, picked for what they
 * lack or share. Only `fetch` is replaced: the client, its queue, and the cache are the real ones, on
 * fake timers.
 * @module tests/services/publications/publication-index
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeEntities } from '@/services/earthchem/decode-markup.js';
import {
  createEarthchemClient,
  type EarthchemClient,
} from '@/services/earthchem/earthchem-client.js';
import {
  citationsForAuthors,
  countPublications,
  createPublicationService,
  decodeRecordText,
  normalizeDoi,
  readCitationNumber,
  toPublicationRef,
} from '@/services/publications/publication-index.js';
import type { DatabaseId, Publication, PublicationIndex } from '@/services/types.js';
import { analysis, term } from '../../helpers/builders.js';
import {
  type Answer,
  finish,
  hangs,
  installFakeNetwork,
  json,
  makeCall,
  type SentRequest,
  status,
  watch,
} from '../../helpers/fake-network.js';
import { recorded, recordedText } from '../../helpers/recorded.js';

const HOUR_MS = 3_600_000;

const PARTS = {
  petdb: ['rock', 'mineral', 'inclusion'],
  astromat: ['rock', 'mineral', 'inclusion', 'component'],
} as const satisfies Record<DatabaseId, readonly string[]>;

const clients: EarthchemClient[] = [];

function serviceFor(database: DatabaseId) {
  const client = createEarthchemClient(database);
  clients.push(client);
  return createPublicationService(client);
}

/** The recorded part of the publication list that a request asks for. */
function recordedPart({ parameters, url }: SentRequest): Answer {
  const database = url.hostname.includes('astromat') ? 'astromat' : 'petdb';
  return json(recordedText(`${database}-citations-papers-${parameters.analysisTypes}`));
}

/** The recorded papers behind the network, and a service that reads them. */
function setUp(database: DatabaseId) {
  const network = installFakeNetwork();
  network.otherwise(recordedPart);
  const service = serviceFor(database);
  return { network, service };
}

async function indexOf(database: DatabaseId): Promise<PublicationIndex> {
  const { service } = setUp(database);
  const { error, value } = await finish(() => service.index(makeCall()));
  if (!value) throw error;
  return value;
}

/** Made up: the index of a list with this one row, with these fields and no others. */
async function indexOfRow(fields: Record<string, unknown>): Promise<Publication> {
  const row = { citationId: 'made-up', citationNum: 1, ...fields };
  const network = installFakeNetwork(json({ status: 'success', data: [row] }));
  network.otherwise(() => json({ status: 'success', data: [] }));
  const service = serviceFor('petdb');
  const { error, value } = await finish(() => service.index(makeCall()));
  const paper = value?.byCitationNumber.get(1);
  if (!paper) throw error;
  return paper;
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
});

afterEach(() => {
  for (const client of clients.splice(0)) client.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the index of all papers', () => {
  it.each(['petdb', 'astromat'] as const)(
    'of %s is one request for each part',
    async (database) => {
      const { network, service } = setUp(database);
      await finish(() => service.index(makeCall()));
      expect(network.requests.map(({ url }) => url.pathname)).toEqual(
        PARTS[database].map(() => '/v5/citations'),
      );
      expect(network.requests.map(({ parameters }) => parameters)).toEqual(
        PARTS[database].map((analysisTypes) => ({ analysisTypes, size: '9999' })),
      );
    },
  );

  it('has each paper once, whichever parts it is in', async () => {
    const petdb = await indexOf('petdb');
    expect([...petdb.byCitationNumber.keys()].toSorted((a, b) => a - b)).toEqual([
      55, 251, 362, 408, 501, 542, 1757, 3602, 3761, 4005, 4509, 4527, 4811, 4868,
    ]);
    const astromat = await indexOf('astromat');
    expect([...astromat.byCitationNumber.keys()].toSorted((a, b) => a - b)).toEqual([
      852, 2560, 2848, 3809, 3866, 4992, 5127, 5680, 5850, 5871, 7182,
    ]);
  });

  it('gives a paper with its full reference and the datasets of every part', async () => {
    const { byCitationNumber } = await indexOf('petdb');
    const [row] = recorded('petdb-citations-papers-inclusion').data.filter(
      ({ citationNum }) => citationNum === 3602,
    );
    expect(byCitationNumber.get(3602)).toEqual({
      citationNumber: 3602,
      citationId: row?.citationId,
      database: 'petdb',
      code: 'ANDERSON, 1974',
      title: row?.citationTitle,
      authors: ['Anderson, A.'],
      year: 1974,
      journal: 'JOURNAL OF PETROLOGY',
      volume: '15',
      pages: '243-267',
      doi: '10.1093/petrology/15.2.243',
      url: 'https://doi.org/10.1093/petrology/15.2.243',
      datasets: [
        { title: 'SUPPLEMENTARY DATA', material: 'Rock Analysis', methods: ['EMP', 'CALC'] },
        { title: 'SUPPLEMENTARY DATA', material: 'Mineral Analysis', methods: ['EMP'] },
        { title: 'SUPPLEMENTARY DATA', material: 'Inclusion Analysis', methods: ['EMP', 'CALC'] },
      ],
    });
  });

  it('gives an Astromat paper the datasets of its four parts', async () => {
    const { byCitationNumber } = await indexOf('astromat');
    expect(byCitationNumber.get(2560)?.datasets.map(({ material }) => material)).toEqual([
      'Rock Analysis',
      'Mineral Analysis',
      'Inclusion Analysis',
      'Component Analysis',
    ]);
  });
});

describe('the authors of a paper', () => {
  it('stand in its order, which the list does not keep', async () => {
    const { byCitationNumber } = await indexOf('petdb');
    // Recorded as Nielsen, Fisk, Sinton, Coombs, Christie.
    expect(byCitationNumber.get(251)?.authors).toEqual([
      'Sinton, C. W.',
      'Christie, D. M.',
      'Coombs, V. L.',
      'Nielsen, R. L.',
      'Fisk, M. R.',
    ]);
  });

  it('are written as the author vocabulary writes them', async () => {
    const { byCitationNumber } = await indexOf('petdb');
    const vocabulary = recorded('petdb-vocabularies-authors').data.map(({ name }) => name);
    expect(byCitationNumber.get(1757)?.authors).toEqual(['Hearn, Jr., B. C.', 'Mcgee, E. S.']);
    expect(vocabulary).toContain('Hearn, Jr., B. C.');
    expect(vocabulary).toContain('Sinton, C. W.');
  });

  it('take their initials from the full name, however the given name is recorded', async () => {
    const { byCitationNumber } = await indexOf('astromat');
    expect(byCitationNumber.get(3866)?.authors).toEqual([
      'Borg, L. E.',
      'Edmunson, J. E.',
      'Asmerom, Y.',
    ]);
    expect(byCitationNumber.get(5127)?.authors[0]).toBe('Wasson, J. T.');
  });

  it('keep one who has no family name on record', async () => {
    const { byCitationNumber } = await indexOf('astromat');
    expect(byCitationNumber.get(5680)?.authors).toEqual([
      'Johnson, J. E.',
      'SCRYMGOUR JM',
      'Jarosewich, E.',
      'Mason, B.',
    ]);
  });

  it('can be a group, whose name has no initials', async () => {
    // As recorded for citation 80.
    const arcyana = { sequence: 1, givenName: '', familyName: 'Arcyana', fullName: 'arcyana, ' };
    expect((await indexOfRow({ citationAuthors: [arcyana] })).authors).toEqual(['Arcyana']);
  });

  it('are none where the record names none', async () => {
    const { byCitationNumber } = await indexOf('astromat');
    expect(byCitationNumber.get(7182)?.authors).toEqual([]);
    for (const citationAuthors of [null, [], undefined]) {
      expect((await indexOfRow({ citationAuthors })).authors).toEqual([]);
    }
  });
});

describe('the datasets of a paper', () => {
  it('are one for each title and material', async () => {
    const { byCitationNumber } = await indexOf('petdb');
    expect(byCitationNumber.get(55)?.datasets).toEqual([
      {
        title: 'COMPOSITIONS OF BASALTIC GLASSES FROM ESCANABA TROUGH',
        material: 'Rock Analysis',
        methods: ['EMP'],
      },
      { title: 'ROCK MODE', material: 'Rock Analysis', methods: ['PC'] },
      {
        title: 'REPRESENTATIVE OLIVINE ANALYSES FROM ESCANABA TROUGH',
        material: 'Mineral Analysis',
        methods: ['EMP', 'CALC'],
      },
      {
        title: 'REPRESENTATIVE PLAGIOCLASE ANALYSES FROM ESCANABA TROUGH',
        material: 'Mineral Analysis',
        methods: ['EMP', 'CALC'],
      },
      {
        title: 'REPRESENTATIVE ANALYSES OF CHROMIAN SPINEL FROM ESCANABA TROUGH',
        material: 'Mineral Analysis',
        methods: ['EMP', 'CALC'],
      },
    ]);
  });

  it('without a title on record are one for each material, with the methods of all', async () => {
    const { byCitationNumber } = await indexOf('petdb');
    // Two rows titled `N/A`, one by microprobe and one by X-ray fluorescence.
    expect(byCitationNumber.get(542)?.datasets).toEqual([
      { material: 'Rock Analysis', methods: ['EMP', 'XRF'] },
    ]);
    expect(byCitationNumber.get(251)?.datasets).toEqual([
      { material: 'Rock Analysis', methods: ['EMP'] },
      { material: 'Inclusion Analysis', methods: ['EMP'] },
    ]);
  });

  it('leave out a method that is only recorded as unknown', async () => {
    const { byCitationNumber } = await indexOf('astromat');
    expect(byCitationNumber.get(5850)?.datasets).toEqual([
      { title: 'MetBase 158 Compilation', material: 'Rock Analysis', methods: [] },
    ]);
  });

  it('lose the stray spaces of their titles', async () => {
    const { byCitationNumber } = await indexOf('petdb');
    // Recorded with a space at the end.
    expect(byCitationNumber.get(4811)?.datasets[0]?.title).toBe(
      'REE AND LOI DATA FOR SUBSAMPLES FROM CORES 525 AND 527',
    );
  });
});

describe('what a paper lacks', () => {
  it.each<[DatabaseId, number, string]>([
    ['petdb', 4527, 'recorded as null, and its pages as the word'],
    ['astromat', 5850, 'recorded as N/A or not at all'],
  ])('is left out: %s citation %i, %s', async (database, citationNumber) => {
    const paper = (await indexOf(database)).byCitationNumber.get(citationNumber);
    expect(paper?.title).not.toBe('');
    for (const field of ['journal', 'volume', 'pages', 'doi', 'bibcode', 'url']) {
      expect(paper).not.toHaveProperty(field);
    }
  });

  it('is left out where only one end of a reference is filler', async () => {
    const petdb = (await indexOf('petdb')).byCitationNumber.get(4005);
    // `n/a-n/a` in the pages.
    expect(petdb).toMatchObject({ journal: 'GEOCHEMISTRY, GEOPHYSICS, GEOSYSTEMS', volume: '1' });
    expect(petdb).not.toHaveProperty('pages');
    const astromat = (await indexOf('astromat')).byCitationNumber.get(852);
    // `NOT PROVIDED` in both.
    expect(astromat?.journal).toBe('LUNAR AND PLANETARY SCIENCE CONFERENCE');
    expect(astromat).not.toHaveProperty('volume');
    expect(astromat).not.toHaveProperty('pages');
  });

  it.each([null, '', '   ', undefined])('reads the same when recorded as %j', async (nothing) => {
    const paper = await indexOfRow({
      analysisType: nothing,
      citationAuthors: null,
      citationCode: nothing,
      citationContainerTitle: nothing,
      citationIdentifiers: [
        { identifierType: 'DOI', identifier: nothing, link: 'https://doi.org/' },
        { identifierType: nothing, identifier: '1', link: nothing },
      ],
      citationPages: nothing,
      citationPublicationYear: nothing,
      citationTitle: nothing,
      citationVolume: nothing,
      datasetTitle: nothing,
      methods: null,
    });
    expect(paper).toEqual({
      authors: [],
      citationId: 'made-up',
      citationNumber: 1,
      code: 'citation 1',
      database: 'petdb',
      datasets: [{ material: '', methods: [] }],
      title: '',
    });
  });

  it('is a DOI for one whose DOI is blank, and it links nowhere', async () => {
    const { byCitationNumber, byDoi } = await indexOf('petdb');
    expect(byCitationNumber.get(55)).not.toHaveProperty('doi');
    expect(byCitationNumber.get(55)).not.toHaveProperty('url');
    expect(byDoi.has('')).toBe(false);
  });

  it('is a DOI for one with a bibcode, which it links to', async () => {
    const paper = (await indexOf('astromat')).byCitationNumber.get(2560);
    expect(paper).not.toHaveProperty('doi');
    expect(paper).toMatchObject({
      bibcode: '1983PolRe..30...93I',
      url: 'http://adsabs.harvard.edu/abs/1983PolRe..30...93I',
    });
  });
});

describe('the link of a paper', () => {
  it('goes to its DOI where it has a bibcode too', async () => {
    expect((await indexOf('astromat')).byCitationNumber.get(3866)).toMatchObject({
      bibcode: '2005GeCoA..69.5819B',
      doi: '10.1016/j.gca.2005.08.007',
      url: 'https://doi.org/10.1016/j.gca.2005.08.007',
    });
  });

  // The last is a form of Wiley's from the same years, not among the DOIs on record.
  it.each([
    '10.1130/0091-7613(1997)025<0411:TRICOT>2.3.CO;2',
    '10.1002/(sici)1520-6505(1999)8:3<87::aid-evan4>3.0.co;2-w',
    '10.1002/(SICI)1096-8644(199803)105:3<257::AID-AJPA1>3.0.CO;2-#',
  ])('carries the whole of %s', async (identifier) => {
    const { url } = await indexOfRow({
      citationIdentifiers: [{ identifierType: 'DOI', identifier }],
    });
    const link = new URL(url ?? '');
    expect(link.origin).toBe('https://doi.org');
    expect(decodeURIComponent(link.pathname)).toBe(`/${identifier.toLowerCase()}`);
  });
});

describe('the lookups of the index', () => {
  it('lead from one DOI to all the papers that have it', async () => {
    const petdb = await indexOf('petdb');
    expect(petdb.byDoi.get('10.2973/dsdp.proc.37.140.1977')).toEqual([362, 501]);
    const astromat = await indexOf('astromat');
    expect(astromat.byDoi.get('10.1515/zna-1980-0801')).toEqual([2848, 5127]);
  });

  it('lead from both DOIs of a paper to it', async () => {
    const { byCitationNumber, byDoi } = await indexOf('astromat');
    // The dataset has a DOI of its own, and that of its article is recorded as an address.
    expect(byDoi.get('10.26022/ieda/112045')).toEqual([2848]);
    expect(byDoi.get('10.1515/zna-1980-0801')).toContain(2848);
    expect(byCitationNumber.get(2848)?.doi).toBe('10.26022/ieda/112045');
  });

  it('lead from a title, exactly as recorded, to all the papers that have it', async () => {
    const { byTitle } = await indexOf('astromat');
    expect(byTitle.get('Antarctic Meteorite Newsletter')).toEqual([3809, 4992, 5871]);
    const petdb = await indexOf('petdb');
    const titleOf = (wanted: number) =>
      recorded('petdb-citations-papers-rock').data.find(({ citationNum }) => citationNum === wanted)
        ?.citationTitle as string;
    expect(petdb.byTitle.get(titleOf(4811))).toEqual([3761, 4811]);
    expect(petdb.byTitle.get(titleOf(362))).toEqual([362]);
  });

  it('keep the spaces of a title, which the scoped counts have too', async () => {
    const title = ' TWO  SPACES ';
    installFakeNetwork(
      json({
        status: 'success',
        data: [{ citationId: 'made-up', citationNum: 7, citationTitle: title }],
      }),
    ).otherwise(() => json({ status: 'success', data: [] }));
    const service = serviceFor('petdb');
    const { value } = await finish(() => service.index(makeCall()));
    expect(value?.byTitle.get(title)).toEqual([7]);
    expect(value?.byCitationNumber.get(7)?.title).toBe('TWO SPACES');
  });
});

describe('the index, once read', () => {
  it('is kept for 24 hours', async () => {
    const { network, service } = setUp('petdb');
    const { value: first } = await finish(() => service.index(makeCall()));
    await vi.advanceTimersByTimeAsync(24 * HOUR_MS - 60_000);
    expect((await finish(() => service.index(makeCall()))).value).toBe(first);
    expect(network.requests).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await finish(() => service.index(makeCall()))).value).not.toBe(first);
    expect(network.requests).toHaveLength(6);
  });

  it('is shared by callers that ask while it is being read', async () => {
    const { network, service } = setUp('petdb');
    const { value } = await finish(() =>
      Promise.all([service.index(makeCall()), service.index(makeCall())]),
    );
    expect(value?.[0]).toBe(value?.[1]);
    expect(network.requests).toHaveLength(3);
  });

  it('still arrives when the caller that started it goes away', async () => {
    const { network, service } = setUp('petdb');
    const leaving = new AbortController();
    const first = watch(() => service.index(makeCall({ signal: leaving.signal })));
    const second = watch(() => service.index(makeCall()));
    await vi.advanceTimersByTimeAsync(500);
    leaving.abort(new Error('gone'));
    await vi.runAllTimersAsync();
    expect((await first.outcome).error).toMatchObject({ message: 'gone' });
    expect((await second.outcome).value?.byCitationNumber.size).toBe(14);
    expect(network.requests).toHaveLength(3);
  });

  it('is given up when nobody waits for it, and read anew by the next caller', async () => {
    const network = installFakeNetwork(hangs, hangs);
    network.otherwise(recordedPart);
    const service = serviceFor('petdb');
    const leaving = new AbortController();
    const only = watch(() => service.index(makeCall({ signal: leaving.signal })));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(network.requests).toHaveLength(2);
    leaving.abort(new Error('gone'));
    await vi.runAllTimersAsync();
    expect((await only.outcome).error).toMatchObject({ message: 'gone' });
    expect(network.requests.map(({ signal }) => signal.aborted)).toEqual([true, true]);

    const { value } = await finish(() => service.index(makeCall()));
    expect(value?.byCitationNumber.size).toBe(14);
    expect(network.requests).toHaveLength(5);
  });
});

describe('a part of the index that fails', () => {
  it('ends the requests for the others, and the next call reads them all', async () => {
    const network = installFakeNetwork(hangs, status(404));
    network.otherwise(recordedPart);
    const service = serviceFor('petdb');
    const { error } = await finish(() => service.index(makeCall()));
    expect(error).toBeDefined();
    // The third part was still in the queue, and is never asked for.
    expect(network.requests).toHaveLength(2);
    expect(network.requests[0]?.signal.aborted).toBe(true);

    const { value } = await finish(() => service.index(makeCall()));
    expect(value?.byCitationNumber.size).toBe(14);
    expect(network.requests.slice(2).map(({ parameters }) => parameters.analysisTypes)).toEqual([
      'rock',
      'mineral',
      'inclusion',
    ]);
  });

  it('is one that fills its request, since rows are missing then', async () => {
    const row = recorded('petdb-citations-papers-rock').data[0];
    const full = json({ status: 'success', data: Array.from({ length: 9_999 }, () => row) });
    const network = installFakeNetwork(full);
    network.otherwise(recordedPart);
    const service = serviceFor('petdb');
    const { error } = await finish(() => service.index(makeCall()));
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining('rock publications'),
    });
    expect((await finish(() => service.index(makeCall()))).value?.byCitationNumber.size).toBe(14);
  });
});

describe('a citation number', () => {
  it.each([
    ['5072', 5072],
    [' 5072 ', 5072],
    ['#5072', 5072],
    ['05072', 5072],
    ['citation 5072', 5072],
    ['Citation 5072', 5072],
    ['citation #5072', 5072],
    ['5072.', 5072],
    ['\u00a05072', 5072],
    ['0', 0],
  ])('is read from %j as %d', (text, expected) => {
    expect(readCitationNumber(text)).toBe(expected);
  });

  it.each([
    '',
    'citation',
    '-1',
    'not-a-citation',
    '5072a',
    '50 72',
    '5,072',
    '-5072',
    '5072.5',
    'Portner, 2025',
    '10.1029/2025GC012229',
    '99999999999999999999',
  ])('is not read from %j', (text) => {
    expect(readCitationNumber(text)).toBeUndefined();
  });

  it('selects its paper as given, without the index', async () => {
    const { network, service } = setUp('petdb');
    for (const input of ['5072', 'citation 5072']) {
      const { value } = await finish(() => service.resolve(input, makeCall()));
      expect(value).toEqual([{ citationNumber: 5072, input }]);
    }
    expect(network.requests).toEqual([]);
  });

  it('hasCachedCitation checks only an already-cached, unexpired index without loading /citations (#37)', async () => {
    const { network, service } = setUp('petdb');

    // Cold cache: returns false with 0 requests (never triggers /citations).
    expect(service.hasCachedCitation(4005)).toBe(false);
    expect(network.requests).toEqual([]);

    // In-flight load: still returns false synchronously without waiting or duplicating requests.
    const inflightNetwork = installFakeNetwork(hangs, hangs, hangs);
    const inflightService = serviceFor('petdb');
    const pending = watch(() => inflightService.index(makeCall()));
    expect(inflightService.hasCachedCitation(4005)).toBe(false);
    expect(inflightNetwork.requests).toHaveLength(1);
    void pending;

    // Warm cache: hits cached papers with 0 extra requests, misses unlisted papers with 0 requests.
    const warm = setUp('petdb');
    await finish(() => warm.service.index(makeCall()));
    const requestsAfterLoad = warm.network.requests.length;
    expect(warm.service.hasCachedCitation(4005)).toBe(true);
    expect(warm.service.hasCachedCitation(999_999)).toBe(false);
    expect(warm.network.requests).toHaveLength(requestsAfterLoad);

    // Expired cache (> 24h): returns false with 0 requests.
    vi.advanceTimersByTime(24 * HOUR_MS + 1);
    expect(warm.service.hasCachedCitation(4005)).toBe(false);
    expect(warm.network.requests).toHaveLength(requestsAfterLoad);
  });
});

/** Ways to write one DOI. */
const WRITTEN: readonly (readonly [string, (doi: string) => string])[] = [
  ['bare', (doi) => doi],
  ['with spaces around it', (doi) => ` ${doi}\n`],
  ['in capitals', (doi) => doi.toUpperCase()],
  ['as an address', (doi) => `https://doi.org/${doi}`],
  ['as an old address', (doi) => `http://dx.doi.org/${doi}`],
  ['as an address without its scheme', (doi) => `doi.org/${doi}`],
  ['as an address in capitals', (doi) => `HTTPS://DOI.ORG/${doi.toUpperCase()}`],
  ['after a label', (doi) => `doi:${doi}`],
  ['after a label and a space', (doi) => `DOI: ${doi}`],
  ['with every mark percent-encoded', (doi) => `https://doi.org/${encodeURIComponent(doi)}`],
  ['with some marks percent-encoded', (doi) => `https://doi.org/${encodeURI(doi)}`],
  ['in an address of its publisher', (doi) => `https://onlinelibrary.wiley.com/doi/abs/${doi}`],
  [
    'in an address with a query',
    (doi) =>
      `https://agupubs.onlinelibrary.wiley.com/doi/full/${encodeURIComponent(doi)}?casa_token=x1`,
  ],
  ['as a Markdown link', (doi) => `[${doi}](https://doi.org/${doi})`],
  ['behind the text of a Markdown link', (doi) => `[The paper](https://doi.org/${doi})`],
  ['at the end of a sentence', (doi) => `The values are from https://doi.org/${doi}.`],
  ['in round brackets', (doi) => `(https://doi.org/${doi})`],
  ['in square brackets', (doi) => `[${doi}]`],
  ['in angle brackets', (doi) => `<https://doi.org/${doi}>`],
  ['in curly quotes', (doi) => `\u201c${doi}\u201d`],
  ['with en dashes', (doi) => doi.replaceAll('-', '\u2013')],
  ['broken over two lines', (doi) => `${doi.slice(0, 12)}\n${doi.slice(12)}`],
  ['with HTML entities', (doi) => doi.replaceAll('<', '&lt;').replaceAll('>', '&gt;')],
];

describe('a DOI', () => {
  // Plain, with brackets and marks that also end sentences, and with an ending of its own.
  it.each([
    ['10.1029/1999GC000025', 4005],
    ['10.1016/0012-821X(93)90060-M', 251],
    ['10.1130/0091-7613(1997)025<0411:TRICOT>2.3.CO;2', 408],
    ['10.1002/(sici)1520-6505(1999)8:3<87::aid-evan4>3.0.co;2-w', 4509],
  ])('%s finds its paper in every form', async (doi, citationNumber) => {
    const { service } = setUp('petdb');
    for (const [form, write] of WRITTEN) {
      const input = write(doi);
      const { value } = await finish(() => service.resolve(input, makeCall()));
      expect(value, form).toEqual([{ citationNumber, doi: doi.toLowerCase(), input }]);
    }
  });

  it('is the same with the old endings that hold a number sign', () => {
    const doi = '10.1130/0016-7606(1998)110<0405:TAOTSC>2.3.CO;2-#';
    for (const [form, write] of WRITTEN) {
      expect(normalizeDoi(write(doi)), form).toBe(doi.toLowerCase());
    }
  });

  it.each([
    [
      'of Wiley, as it was until 2018',
      'https://onlinelibrary.wiley.com/doi/10.1029/1999GC000025/full',
    ],
    [
      'of Wiley, for the abstract',
      'https://onlinelibrary.wiley.com/doi/10.1029/1999GC000025/abstract',
    ],
    ['to a figure', 'https://link.example.org/article/10.1029/1999GC000025/figures/3'],
    ['to a file', 'https://link.example.org/content/pdf/10.1029/1999GC000025.pdf'],
  ])('is read from an address that goes on after it, %s', async (_, input) => {
    const { service } = setUp('petdb');
    const { value } = await finish(() => service.resolve(input, makeCall()));
    expect(value).toMatchObject([{ citationNumber: 4005 }]);
  });

  it.each([
    'doi: 10.1029/1999GC000025, accessed 3 May 2020',
    'Geochem. Geophys. Geosyst., doi:10.1029/1999GC000025 (1999)',
    '10.1029/1999GC000025 [Table 2]',
  ])('is read from the text it stands in, %j', async (input) => {
    const { service } = setUp('petdb');
    const { value } = await finish(() => service.resolve(input, makeCall()));
    expect(value).toEqual([{ citationNumber: 4005, doi: '10.1029/1999gc000025', input }]);
  });

  it('records only unexpected trailing path segments for a matched DOI', async () => {
    const { service } = setUp('petdb');
    const input = 'https://doi.org/10.1029/1999GC000025%2Fsupplement?view=1';
    const { value } = await finish(() => service.resolve(input, makeCall()));
    expect(value).toEqual([
      { citationNumber: 4005, doi: '10.1029/1999gc000025', input, ignoredPath: '/supplement' },
    ]);
  });

  it('that no paper has is refused, whatever follows it', async () => {
    const { service } = setUp('petdb');
    for (const input of ['10.1029/9999GC999999/full', '10.1029/full', '10.1029/ 9999 3 May']) {
      const { error } = await finish(() => service.resolve(input, makeCall()));
      expect(error, input).toMatchObject({ data: { reason: 'unknown_term', input } });
    }
  });

  it('that is recorded with a space inside is found with and without it', async () => {
    const { service } = setUp('petdb');
    for (const input of ['10.1029/2024GL111125', '10.1029/ 2024GL111125']) {
      const { value } = await finish(() => service.resolve(input, makeCall()));
      expect(value).toEqual([{ citationNumber: 4868, doi: '10.1029/2024gl111125', input }]);
    }
  });

  it('of several papers selects all of them', async () => {
    const { service } = setUp('petdb');
    const input = 'https://doi.org/10.2973/dsdp.proc.37.140.1977';
    const { value } = await finish(() => service.resolve(input, makeCall()));
    const doi = '10.2973/dsdp.proc.37.140.1977';
    expect(value).toEqual([
      { citationNumber: 362, doi, input },
      { citationNumber: 501, doi, input },
    ]);
  });

  it('of an article and of its dataset both select the dataset', async () => {
    const { service } = setUp('astromat');
    const numbers = async (input: string) => {
      const { value } = await finish(() => service.resolve(input, makeCall()));
      return value?.map(({ citationNumber }) => citationNumber);
    };
    expect(await numbers('10.26022/IEDA/112045')).toEqual([2848]);
    expect(await numbers('10.1515/zna-1980-0801')).toEqual([2848, 5127]);
  });

  it.each([
    [
      'petdb',
      'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.',
    ],
    [
      'astromat',
      "Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on Earth's rocks are in database petdb.",
    ],
  ] as const)(
    'that %s lacks is refused with database-aware recovery (#37, #38)',
    async (database, hint) => {
      const { service } = setUp(database);
      const { error } = await finish(() => service.resolve('10.1000/not.here', makeCall()));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        message: expect.stringContaining('10.1000/not.here'),
        data: {
          reason: 'unknown_term',
          field: 'publication',
          input: '10.1000/not.here',
          recovery: { hint },
        },
      });
    },
  );

  it.each(['GOSS, 2010', 'basalt', '10.1029', 'https://doi.org/', '1.10.1029/x', 'doi:'])(
    'is not in %j, which is refused without a request',
    async (input) => {
      const { network, service } = setUp('petdb');
      const { error } = await finish(() => service.resolve(input, makeCall()));
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'unknown_term', field: 'publication', input },
      });
      expect(network.requests).toEqual([]);
    },
  );
});

describe('the method notes of a paper', () => {
  async function notesOf(database: DatabaseId, body: unknown) {
    const network = installFakeNetwork(json(body));
    const service = serviceFor(database);
    const { value } = await finish(() => service.methodNotes('0a1bf96b7165', makeCall()));
    return { network, notes: value };
  }

  it('are asked for by the citation ID, in one request', async () => {
    const { network } = await notesOf('petdb', { status: 'success', data: [] });
    expect(network.requests.map(({ url }) => url.href)).toEqual([
      'https://api.earthchem.org/v5/citations/0a1bf96b7165/methods',
    ]);
  });

  it('say where and how, and leave out a row that says neither', async () => {
    const name = 'petdb-citations-methods-placeholders';
    const { notes } = await notesOf('petdb', recordedText(name));
    const rows = recorded(name).data;
    // The first of the five was calculated by a laboratory recorded as UNKNOWN, described as N/A.
    expect(rows).toHaveLength(5);
    expect(notes?.map(({ laboratory, method }) => [method, laboratory])).toEqual([
      ['ELECTRON MICROPROBE (EMP)', 'USGS DENVER'],
      ['INDUCTIVELY COUPLED PLASMA MASS SPECTROMETRY (ICPMS)', 'UNIVERSITY OF FLORIDA'],
      [
        'MULTICOLLECTOR INDUCTIVELY COUPLED PLASMA MASS SPECTROMETRY (MC-ICP-MS)',
        'UNIVERSITY OF FLORIDA',
      ],
      ['THERMAL IONIZATION MASS SPECTROMETRY (TIMS)', 'UNIVERSITY OF FLORIDA'],
    ]);
    expect(notes?.map(({ description }) => description)).toEqual(
      rows.slice(1).map((row) => row.analysisActionDescription),
    );
    expect(notes?.at(-1)?.dataset).toBe('COMPARISON OF TIMS VERSUS MC-ICPMS 87Sr/86Sr DATA');
  });

  it('keep a description whose laboratory is unknown', async () => {
    const { notes } = await notesOf('astromat', recordedText('astromat-citations-methods'));
    expect(notes).toHaveLength(3);
    expect(notes?.[0]).toMatchObject({
      method: 'ELECTRON MICROPROBE (EMP)',
      description: 'MICROPROBE DETERMINATIONS ON NONFLUX FUSED GLASSES',
    });
    expect(notes?.[0]).not.toHaveProperty('laboratory');
    expect(notes?.[1]?.laboratory).toBe('NASA JOHNSON SPACE CENTER');
  });

  it('keep a laboratory without a description', async () => {
    const row = { laboratory: 'USGS DENVER', methodCode: 'EMP', datasetTitle: 'TABLE 1' };
    for (const nothing of ['N/A', 'not given', '', null, undefined]) {
      const { notes } = await notesOf('petdb', {
        status: 'success',
        data: [{ ...row, analysisActionDescription: nothing, analysisComment: nothing }],
      });
      expect(notes).toEqual([
        { dataset: 'TABLE 1', description: '', laboratory: 'USGS DENVER', method: 'EMP' },
      ]);
    }
  });

  it('keep what a comment adds to a description, or says alone', async () => {
    const { notes } = await notesOf('astromat', {
      status: 'success',
      data: [
        { analysisActionDescription: 'from Mg cps', analysisComment: 'X microns:312' },
        { analysisActionDescription: 'N/A', analysisComment: 'MI host PLAG' },
      ],
    });
    expect(notes?.[0]?.description).toContain('from Mg cps');
    expect(notes?.[0]?.description).toContain('X microns:312');
    expect(notes?.[1]?.description).toBe('MI host PLAG');
  });

  it.each(['N/A', 'UNKNOWN', 'NOT PROVIDED', '', null, undefined])(
    'have no dataset where its title is %j',
    async (datasetTitle) => {
      const { notes } = await notesOf('petdb', {
        status: 'success',
        data: [{ laboratory: 'USGS DENVER', methodName: 'CALCULATED', datasetTitle }],
      });
      expect(notes).toEqual([{ description: '', laboratory: 'USGS DENVER', method: 'CALCULATED' }]);
    },
  );

  it('are none for a paper without any', async () => {
    const { notes } = await notesOf('petdb', { status: 'success', data: [] });
    expect(notes).toEqual([]);
  });
});

describe('the papers behind a set of analyses', () => {
  const from = (id: string, citationNumber: number) =>
    analysis(id, { publication: { citationNumber, code: `citation ${citationNumber}` } });

  it('come with most analyses first, then by citation number', () => {
    const analyses = [from('a', 9), from('b', 7), from('c', 12), from('d', 12), analysis('e')];
    expect(
      countPublications(analyses).map((use) => [use.publication.citationNumber, use.analyses]),
    ).toEqual([
      [12, 2],
      [7, 1],
      [9, 1],
    ]);
  });

  it('are none where no analysis names a paper', () => {
    expect(countPublications([analysis('a')])).toEqual([]);
  });
});

describe('markup in recorded publication text', () => {
  async function markupIndexOf(database: DatabaseId): Promise<PublicationIndex> {
    const network = installFakeNetwork(json(recordedText(`${database}-citations-issue7-markup`)));
    network.otherwise(() => json({ status: 'success', data: [] }));
    const service = serviceFor(database);
    const { error, value } = await finish(() => service.index(makeCall()));
    if (!value) throw error;
    return value;
  }

  it('characterizes toPublicationRef without a citation number and with DOI angle brackets', () => {
    expect(
      toPublicationRef({
        citationCode: undefined,
        citationId: undefined,
        citationIdentifiers: [],
        citationNum: undefined,
        citationPublicationYear: undefined,
        citationTitle: undefined,
      }),
    ).toBeUndefined();

    const ref = toPublicationRef({
      citationCode: 'PRINZ, 1976',
      citationId: 'id-408',
      citationIdentifiers: [
        { type: 'DOI', value: '10.1130/0091-7613(1997)025<0411:TRICOT>2.3.CO;2', link: undefined },
        { type: 'BIBCODE', value: '1997Geo....25..411X', link: undefined },
      ],
      citationNum: 408,
      citationPublicationYear: 1997,
      citationTitle: 'PLAIN TITLE',
    });
    expect(ref).toEqual({
      bibcode: '1997Geo....25..411X',
      citationId: 'id-408',
      citationNumber: 408,
      code: 'PRINZ, 1976',
      doi: '10.1130/0091-7613(1997)025<0411:tricot>2.3.co;2',
      title: 'PLAIN TITLE',
      year: 1997,
    });
  });

  it('keeps raw citationTitle keys in byTitle so citationTitles counts still join', async () => {
    const petdb = await markupIndexOf('petdb');
    const raw4487 = recorded('petdb-citations-issue7-markup').data.find(
      ({ citationNum }) => citationNum === 4487,
    )?.citationTitle as string;
    expect(petdb.byTitle.get(raw4487)).toEqual([4487]);

    const astromat = await markupIndexOf('astromat');
    const raw7123 = recorded('astromat-citations-issue7-markup').data.find(
      ({ citationNum }) => citationNum === 7123,
    )?.citationTitle as string;
    expect(astromat.byTitle.get(raw7123)).toEqual([7123]);
  });

  it('leaves protected angle brackets, bare ampersands, plain tildes, and sample types intact', async () => {
    const petdb = await markupIndexOf('petdb');
    expect(petdb.byCitationNumber.get(436)?.datasets[0]?.title).toBe(
      'ELECTRON MICROPROBE DATA OF <SERPENTINES> FROM OCEANIC ULTRAMAFIC ROCKS IN WEIGHT PERCENT',
    );
    expect(petdb.byCitationNumber.get(1834)?.datasets[0]?.title).toContain('(CPX P&V)');
    expect(petdb.byCitationNumber.get(3121)?.datasets[0]?.title).toContain('(BREY&KOHLER, 1990)');

    const astromat = await markupIndexOf('astromat');
    expect(astromat.byCitationNumber.get(299)?.datasets[0]?.title).toBe(
      'Results of INAA of ~50-mg samples of Apollo 17 <17mm fines',
    );
    expect(astromat.byCitationNumber.get(7878)?.datasets[0]?.title).toBe(
      'The trace element abundance of CE-5 glass beads (with diameters < 100 μm and KLD values > 0.1)',
    );

    const sampleTypes = await indexOfRow({
      analysisType: '<1 MM',
      citationTitle: 'GRAINS <1 MM AND >10 MM',
      datasetTitle: 'SIZE FRACTION >10 MM',
    });
    expect(sampleTypes.title).toBe('GRAINS <1 MM AND >10 MM');
    expect(sampleTypes.datasets[0]).toMatchObject({
      material: '<1 MM',
      title: 'SIZE FRACTION >10 MM',
    });
  });

  it('decodes PetDB HTML entities, formatting tags, and backslash escapes', async () => {
    const { byCitationNumber } = await markupIndexOf('petdb');
    expect(byCitationNumber.get(4487)?.title).toBe(
      'THE ORIGIN OF KENYA RIFT PLATEAU-TYPE FLOOD PHONOLITES: RESULTS OF HIGH-PRESSURE/HIGH-TEMPERATURE EXPERIMENTS IN THE SYSTEMS PHONOLITE-H2O AND PHONOLITE-H2O-CO2',
    );
    expect(byCitationNumber.get(4396)?.title).toBe(
      'PALAEOMAGNETISM AND K-AR AND40AR/39AR AGES IN THE ALI SABIEH AREA (REPUBLIC OF DJIBOUTI AND ETHIOPIA): CONSTRAINTS ON THE MECHANISM OF ADEN RIDGE PROPAGATION INTO SOUTHEASTERN AFAR DURING THE LAST 10 MYR',
    );
    expect(byCitationNumber.get(4548)?.title).toBe(
      'ALUMOÅKERMANITE, (CA,NA)2(AL,MG,FE2+)(SI2O7), A NEW MINERAL FROM THE ACTIVE CARBONATITE-NEPHELINITE-PHONOLITE VOLCANO OLDOINYO LENGAI, NORTHERN TANZANIA',
    );
    expect(byCitationNumber.get(3767)?.title).toBe(
      '40AR/39AR DATING, PALEOMAGNETISM, AND TEPHROCHEMISTRY OF PLIOCENE STRATA OF THE HOMINID-BEARING WORANSO-MILLE AREA, WEST-CENTRAL AFAR RIFT, ETHIOPIA',
    );
    expect(byCitationNumber.get(4813)?.title).toBe(
      'MN- AND F-BEARING RASVUMITE IN NATROCARBONATITE AT OLDOINYO LENGAI VOLCANO, TANZANIA',
    );
    expect(byCitationNumber.get(4900)?.journal).toBe('COMMUNICATIONS EARTH & ENVIRONMENT');
    expect(byCitationNumber.get(4455)?.title).toBe(
      'EARLIEST KNOWN OLDOWAN ARTIFACTS AT >2.58 MA FROM LEDI-GERARU, ETHIOPIA, HIGHLIGHT EARLY TECHNOLOGICAL DIVERSITY',
    );
    expect(byCitationNumber.get(1436)?.title).toBe(
      'DEEP POOLING OF LOW DEGREE MELTS AND VOLATILE FLUXES AT THE 85˚E SEGMENT OF THE GAKKEL RIDGE: EVIDENCE FROM OLIVINE-HOSTED MELT INCLUSIONS AND GLASSES',
    );
    expect(byCitationNumber.get(2120)?.authors).toEqual([
      'Fruh-Green, G. L.',
      'Plas, A.',
      'DelĽAngelo, L. N.',
    ]);
  });

  it('decodes Astromat HTML and LaTeX accents, math, ties, and brace wrappers', async () => {
    const { byCitationNumber } = await markupIndexOf('astromat');
    expect(byCitationNumber.get(4231)?.title).toBe(
      'Further 40Ar/39Ar evidence for the multi-collisional heating of the Kirin chondrite',
    );
    expect(byCitationNumber.get(4281)?.title).toBe(
      'Die relativen Produktionsquerschnitte für 3He und 21Ne aus Mg, Si, S und Fe in Steinmeteorite',
    );
    expect(byCitationNumber.get(5580)).toMatchObject({
      authors: ['Borgstrom, L. H.'],
      code: 'BORGSTROM,1912',
    });
    expect(byCitationNumber.get(5584)?.journal).toBe(
      'Meddelanden från Lunds universitets geologisk-mineralogiska institution. N:r 82 P.A. Norstedt & soner',
    );
    expect(byCitationNumber.get(5597)?.title).toBe(
      'NEUTRON ACTIVATION ANALYSIS OF TIN IN GEOCHEMICAL AND COSMOCHEMICAL MATERIAL USING 40 MINUTE 123 Sn.',
    );
    expect(byCitationNumber.get(5638)).toMatchObject({
      code: 'DYBCZYŃSKI,2001',
      title: 'A study on chemical composition of Baszkówka and Mt. Tazerzait chondrites',
    });
    expect(byCitationNumber.get(5638)?.authors).toEqual([
      'Dybczyński, R.',
      'Chwastowska, J.',
      'Danko, B. Z.',
      'Kulisa, K.',
      'Polkowska-motrenko, H.',
      'Samczyński, Z.',
      'Sterlińska, E. Z.',
      'Szopa, Z.',
    ]);
    expect(byCitationNumber.get(5658)?.title).toBe(
      'Studies of brazilian meteorites XV: mineralogy petrology and chemistry the São José do Rio Preto São Paulo Chondrite',
    );
    expect(byCitationNumber.get(5685)?.journal).toBe('Revista Brasileira de Geociências');
    expect(byCitationNumber.get(5737)).toMatchObject({
      authors: ['Fernández, N. L.'],
      code: 'FERNÁNDEZ,1929',
      journal: 'Memorias de la Real Sociedad Española de Historia Natural',
      title: 'El meteorito de Olmedilla de Alarcón (Cuenca)',
    });
    expect(byCitationNumber.get(5789)?.title).toBe(
      'On regular discontinuities in the composition of meteorites. Comm af',
    );
    expect(byCitationNumber.get(7123)).toMatchObject({
      journal: "Comptes Rendus de l'Académie des Sciences, Paris-Série D",
      title:
        "Mesure par spectrométrie γ de la radioactivité d'une chondrite carbonée de chute récente: Allende",
    });
    expect(byCitationNumber.get(7128)?.journal).toBe(
      'Annalen des Naturhistorischen Museums in Wien. Serie A für Mineralogie und Petrographie, Geologie und Paläontologie, Anthropologie und Prähistorie',
    );
    expect(byCitationNumber.get(7130)).toMatchObject({
      journal: "Comptes Rendus à l'Académie des Sciences, Paris-Série B",
      title:
        'La radioactivité de la météorite Tillaberi (chute du 25 avril 1970) mesurée par spectrométrie γ',
    });
    expect(byCitationNumber.get(7165)).toMatchObject({
      journal: 'Universität Köln, PhD thesis',
      title: expect.stringContaining('tiefenabhängigen'),
    });
    expect(byCitationNumber.get(7165)?.title).toContain('ungeklärten');
    expect(byCitationNumber.get(7974)?.journal).toBe('Communications Earth & Environment');
  });

  it('decodes analysis-record references in toPublicationRef and preserves identifiers', () => {
    const petdb4487 = toPublicationRef({
      citationCode: 'HAY, 1995',
      citationId: '14da92f2bdaec7f2218042a5b6124570',
      citationIdentifiers: [{ type: 'DOI', value: '10.1029/94JB02160', link: undefined }],
      citationNum: 4487,
      citationPublicationYear: 1995,
      citationTitle:
        'THE ORIGIN OF KENYA RIFT PLATEAU-TYPE FLOOD PHONOLITES: RESULTS OF HIGH-PRESSURE\\/HIGH-TEMPERATURE EXPERIMENTS IN THE SYSTEMS PHONOLITE-H<SUB>2<\\/SUB>O AND PHONOLITE-H<SUB>2<\\/SUB>O-CO<SUB>2<\\/SUB>',
    });
    expect(petdb4487?.title).toBe(
      'THE ORIGIN OF KENYA RIFT PLATEAU-TYPE FLOOD PHONOLITES: RESULTS OF HIGH-PRESSURE/HIGH-TEMPERATURE EXPERIMENTS IN THE SYSTEMS PHONOLITE-H2O AND PHONOLITE-H2O-CO2',
    );

    const astromat5580 = toPublicationRef({
      citationCode: 'BORGSTR{O}M,1912',
      citationId: 'ce15dbe62c33aa2b43532f4dbf55ae54',
      citationIdentifiers: [],
      citationNum: 5580,
      citationPublicationYear: 1912,
      citationTitle: 'Der Meteorit von St. Michel',
    });
    expect(astromat5580?.code).toBe('BORGSTROM,1912');
  });

  it('decodes author givenName when familyName is absent and decodes method-note text', async () => {
    const paper = await indexOfRow({
      citationAuthors: [{ sequence: 1, givenName: 'Bo{.z}ena' }],
    });
    expect(paper.authors).toEqual(['Bożena']);

    const network = installFakeNetwork(
      json({
        status: 'success',
        data: [
          {
            analysisActionDescription: 'H<SUB>2<\\/SUB>O &amp; $\\gamma$\nline 2',
            analysisComment: "Acad{\\'e}mie",
            datasetTitle: 'DATA 40AR\\/39AR',
            laboratory: 'LAB A &AMP; B',
            methodCode: 'EMP',
            methodName: 'MICROPROBE &GT;15KV',
          },
        ],
      }),
    );
    const service = serviceFor('petdb');
    const { value: notes } = await finish(() => service.methodNotes('made-up', makeCall()));
    expect(network.requests).toHaveLength(1);
    expect(notes).toEqual([
      {
        dataset: 'DATA 40AR/39AR',
        description: 'H2O & γ\nline 2 Académie',
        laboratory: 'LAB A & B',
        method: 'MICROPROBE >15KV (EMP)',
      },
    ]);
  });

  it('decodes hex entities, formatting tags, and edge cases while preserving literal markup', async () => {
    expect(decodeRecordText('85&#x2da;E Del&#x013D;Angelo A &#X26; B')).toBe(
      '85˚E DelĽAngelo A & B',
    );
    expect(
      decodeRecordText(
        '&lt;sub&gt;2&lt;/sub&gt; &quot;a&quot; &apos;b&apos; c&nbsp;d <i>x</i><b>y</b>',
      ),
    ).toBe('<sub>2</sub> "a" \'b\' c d xy');
    expect(decodeRecordText('{\\aa} {AA} {\\AA} $\\alpha$ $\\Delta$ \\New \\N')).toBe(
      'å Å Å α Δ \\New',
    );
    // Out-of-range, surrogate, NUL, and unknown entities stay literal without throwing.
    expect(decodeRecordText('&#0; &#xd800; &#x110000; &#9999999; &unknown;')).toBe(
      '&#0; &#xd800; &#x110000; &#9999999; &unknown;',
    );
    expect(decodeRecordText('')).toBe('');
    expect(decodeRecordText('   <sub></sub>   ')).toBe('');

    const emptyJournal = await indexOfRow({ citationContainerTitle: '<sub></sub>' });
    expect(emptyJournal).not.toHaveProperty('journal');
  });

  it('scales linearly across 64x span and doubling on worst-case markup shapes', {
    timeout: 0,
  }, () => {
    const shapes: readonly (readonly [string, (n: number) => string])[] = [
      ['open-brace', (n) => '{'.repeat(n)],
      ['open-sub', (n) => '<sub'.repeat(n)],
      ['open-amp', (n) => '&amp'.repeat(n)],
      ['open-sup-math', (n) => '$ sup '.repeat(n)],
      ['section-newline', (n) => `${'§1 x'.repeat(n)}\ny`],
      ['crlf-spaces', (n) => '  \r\n'.repeat(n)],
    ];

    function measureUs(run: () => void): number {
      const start = process.threadCpuUsage();
      run();
      const delta = process.threadCpuUsage(start);
      return delta.user + delta.system;
    }

    function medianUs(run: () => void, samples = 5): number {
      const results = Array.from({ length: samples }, () => measureUs(run)).toSorted(
        (a, b) => a - b,
      );
      return results[Math.floor(results.length / 2)] ?? 0;
    }

    const BASE = 5_000;
    const HALF = 160_000;
    const FULL = 320_000;

    for (const [name, make] of shapes) {
      const small = make(BASE);
      const half = make(HALF);
      const full = make(FULL);
      // Warm up JIT/regex compilation for this shape.
      decodeRecordText(small);
      decodeRecordText(full);

      // Repeat very fast shapes so CPU time exceeds OS thread-clock quantization noise.
      const probeUs = measureUs(() => decodeRecordText(full));
      const reps = probeUs < 2_000 ? Math.min(20, Math.ceil(4_000 / Math.max(1, probeUs))) : 1;

      // Re-time the 5k baseline right beside each larger size with equal total input bytes.
      const baseForHalfUs = medianUs(() => {
        for (let i = 0; i < 32 * reps; i++) decodeRecordText(small);
      });
      const halfUs = medianUs(() => {
        for (let i = 0; i < reps; i++) decodeRecordText(half);
      });
      const baseForFullUs = medianUs(() => {
        for (let i = 0; i < 64 * reps; i++) decodeRecordText(small);
      });
      const fullUs = medianUs(() => {
        for (let i = 0; i < reps; i++) decodeRecordText(full);
      });

      // For O(n), equal-character ratio is ~1.0; for O(n^2), 64x span would be ~64.0.
      const spanRatio = fullUs / Math.max(1, baseForFullUs);
      const halfRatio = halfUs / Math.max(1, baseForHalfUs);
      // For O(n), doubling 160k -> 320k is ~2.0; for O(n^2), it would be ~4.0.
      const doublingRatio = fullUs / Math.max(1, halfUs);

      expect(halfRatio, `${name} 32x ratio`).toBeLessThan(3);
      expect(spanRatio, `${name} 64x ratio`).toBeLessThan(3);
      expect(doublingRatio, `${name} doubling ratio`).toBeLessThan(2.9);
    }
  });
});

describe('method catalog derived from /citations (#9)', () => {
  it('extracts code <-> name pairs per database and skips Unknown placeholders', async () => {
    const astromat = await indexOf('astromat');
    const names = astromat.methods.map(({ name }) => name);
    expect(names).not.toContain('Unknown');
    expect(names).not.toContain('UNKNOWN');
    expect(astromat.methods).toContainEqual(
      expect.objectContaining({
        name: 'ELECTRON MICROPROBE',
        codes: ['EMP'],
      }),
    );

    const petdb = await indexOf('petdb');
    expect(petdb.methods).toContainEqual(
      expect.objectContaining({
        name: 'X-RAY FLUORESCENCE',
        codes: ['XRF'],
      }),
    );
  });

  it('preserves multi-name codes such as Astromat GRAV and MN-CR as separate entries', async () => {
    const rows = [
      {
        citationId: 'c1',
        citationNum: 1,
        citationCode: 'A, 2020',
        citationTitle: 'Paper 1',
        citationIdentifiers: [],
        citationAuthors: [],
        methods: [
          { methodCode: 'GRAV', methodName: 'GRAVIMETRY' },
          { methodCode: 'GRAV', methodName: 'Gravity Core' },
          { methodCode: 'MN-CR', methodName: 'MANGANESE-CHROMIUM AGE DETERMINATION' },
          { methodCode: 'MN-CR', methodName: 'MANGANESE-CHROIMIUM AGE DETERMINATION' },
          { methodCode: 'Unknown', methodName: 'Unknown' },
          { methodCode: 'Unknown', methodName: 'UNKNOWN' },
        ],
      },
    ];
    const network = installFakeNetwork();
    network.otherwise(({ parameters }) =>
      json({ status: 'success', data: parameters.analysisTypes === 'rock' ? rows : [] }),
    );
    const service = serviceFor('astromat');
    const { value } = await finish(() => service.index(makeCall()));
    const byName = new Map((value?.methods ?? []).map((entry) => [entry.name, entry.codes]));
    expect(byName.get('GRAVIMETRY')).toEqual(['GRAV']);
    expect(byName.get('Gravity Core')).toEqual(['GRAV']);
    expect(byName.get('MANGANESE-CHROMIUM AGE DETERMINATION')).toEqual(['MN-CR']);
    expect(byName.get('MANGANESE-CHROIMIUM AGE DETERMINATION')).toEqual(['MN-CR']);
    expect(byName.size).toBe(4);
  });

  it('decodes HTML character references in method catalog names while keeping spellings raw (#42)', async () => {
    const rows = [
      {
        citationId: 'c1',
        citationNum: 1,
        citationCode: 'A, 2020',
        citationTitle: 'Paper 1',
        citationIdentifiers: [],
        citationAuthors: [],
        methods: [
          { methodCode: 'EMP', methodName: 'MICROPROBE &GT;15KV' },
          { methodCode: 'XRF', methodName: 'XRF &AMP; ICP' },
        ],
      },
      {
        citationId: 'c2',
        citationNum: 2,
        citationCode: 'B, 2021',
        citationTitle: 'Paper 2',
        citationIdentifiers: [],
        citationAuthors: [],
        methods: [{ methodCode: 'EMP', methodName: 'MICROPROBE >15KV' }],
      },
    ];
    const network = installFakeNetwork();
    network.otherwise(({ parameters }) =>
      json({ status: 'success', data: parameters.analysisTypes === 'rock' ? rows : [] }),
    );
    const service = serviceFor('astromat');
    const { value } = await finish(() => service.index(makeCall()));
    const byName = new Map((value?.methods ?? []).map((entry) => [entry.name, entry]));
    expect(byName.get('MICROPROBE >15KV')).toEqual({
      codes: ['EMP'],
      count: 2,
      name: 'MICROPROBE >15KV',
      spellings: ['MICROPROBE &GT;15KV', 'MICROPROBE >15KV'],
    });
    expect(byName.get('XRF & ICP')).toEqual({
      codes: ['XRF'],
      count: 1,
      name: 'XRF & ICP',
      spellings: ['XRF &AMP; ICP'],
    });
  });
});

describe('decodeEntities (#42)', () => {
  it('decodes named, decimal, and hex references case-insensitively in one pass', () => {
    expect(
      decodeEntities(
        '24149#&LT;20UM 65500,4#&GT;150UM del&#317;angelo del&#x13d;angelo A&AMP;B &apos;x&apos; &quot;y&quot; a&nbsp;b &#X26;',
      ),
    ).toBe('24149#<20UM 65500,4#>150UM del\u013dangelo del\u013dangelo A&B \'x\' "y" a b &');
    expect(decodeEntities('&amp;lt; &amp;#317;')).toBe('&lt; &#317;');
  });

  it('leaves formatting tags, literal angle brackets, bare ampersands, LaTeX, and invalid refs untouched', () => {
    const intact = [
      'H<SUB>2</SUB>O <b>bold</b>',
      'LUNAR > Soil: <1 MM',
      'P&V M&D TEXAS A&M UNIVERSITY DRAKE&CURTIS1987 conglomerate&breccia',
      'borgstr{o}m, L. H. $\\gamma$',
      '&#0; &#xd800; &#x110000; &#9999999; &unknown;',
    ];
    for (const sample of intact) expect(decodeEntities(sample)).toBe(sample);
  });
});

describe('umlaut-preserving author index keys', () => {
  it('keeps plain-vowel papers separate from umlaut/digraph selections while matching NFD and decoded entities', async () => {
    const rows = [
      {
        citationId: 'c1',
        citationNum: 101,
        citationCode: 'WAENKE, 1974',
        citationTitle: 'Digraph paper',
        citationPublicationYear: 1_974,
        citationIdentifiers: [],
        citationAuthors: [
          { sequence: 1, familyName: 'Waenke', fullName: 'waenke, h.', givenName: 'H' },
        ],
        methods: [],
      },
      {
        citationId: 'c2',
        citationNum: 102,
        citationCode: 'WANKE-UMLAUT, 1975',
        citationTitle: 'Umlaut paper',
        citationPublicationYear: 1_975,
        citationIdentifiers: [],
        citationAuthors: [
          { sequence: 1, familyName: 'Wänke', fullName: 'wänke, h.', givenName: 'H' },
        ],
        methods: [],
      },
      {
        citationId: 'c3',
        citationNum: 103,
        citationCode: 'WANKE-PLAIN, 1976',
        citationTitle: 'Plain-vowel paper',
        citationPublicationYear: 1_976,
        citationIdentifiers: [],
        citationAuthors: [
          { sequence: 1, familyName: 'Wanke', fullName: 'wanke, h.', givenName: 'H' },
        ],
        methods: [],
      },
      {
        citationId: 'c4',
        citationNum: 104,
        citationCode: 'MUNKER, 2001',
        citationTitle: 'NFC umlaut paper',
        citationPublicationYear: 2_001,
        citationIdentifiers: [],
        citationAuthors: [
          { sequence: 1, familyName: 'Münker', fullName: 'münker, c.', givenName: 'C' },
        ],
        methods: [],
      },
      {
        citationId: 'c5',
        citationNum: 105,
        citationCode: 'DELLANGELO, 2003',
        citationTitle: 'HTML entity author paper',
        citationPublicationYear: 2_003,
        citationIdentifiers: [],
        citationAuthors: [
          {
            sequence: 1,
            familyName: 'Del&#317;Angelo',
            fullName: 'del&#317;angelo, l. n.',
            givenName: 'L N',
          },
        ],
        methods: [],
      },
    ];
    const network = installFakeNetwork();
    network.otherwise(({ parameters }) =>
      json({ status: 'success', data: parameters.analysisTypes === 'rock' ? rows : [] }),
    );
    const service = serviceFor('astromat');
    const { value: index } = await finish(() => service.index(makeCall()));
    if (!index) throw new Error('expected index');

    // Digraph query resolves to Waenke + Wänke only, never pulling in plain-vowel Wanke.
    const digraphResolved = [term('Waenke, H.', ['Waenke, H.']), term('Waenke, H.', ['Wänke, H.'])];
    expect(
      citationsForAuthors(digraphResolved, index).map(({ citationNumber }) => citationNumber),
    ).toEqual([101, 102]);

    // Umlaut query resolving all three returns all three.
    const umlautResolved = [
      term('Wänke, H.', ['Waenke, H.']),
      term('Wänke, H.', ['Wänke, H.']),
      term('Wänke, H.', ['Wanke, H.']),
    ];
    expect(
      citationsForAuthors(umlautResolved, index).map(({ citationNumber }) => citationNumber),
    ).toEqual([101, 102, 103]);

    // NFD-decomposed umlaut matches NFC paper, and decoded non-umlaut entity still matches.
    expect(
      citationsForAuthors([term('mu\u0308nker, C.', ['mu\u0308nker, C.'])], index).map(
        ({ citationNumber }) => citationNumber,
      ),
    ).toEqual([104]);
    expect(
      citationsForAuthors([term('del&#317;angelo, L. N.', ['del&#317;angelo, L. N.'])], index).map(
        ({ citationNumber }) => citationNumber,
      ),
    ).toEqual([105]);
  });
});
