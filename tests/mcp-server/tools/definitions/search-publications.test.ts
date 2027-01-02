/**
 * @fileoverview `rockchem_search_publications`: papers by title, DOI, author, journal, and year, papers
 * by what they measured, notes on methods, and pages. The papers are 16 recorded ones of PetDB and 11
 * of Astromat, picked for what they lack or share, and which of them a search should find was read from
 * the recordings. Every answer is also checked for the same data on both surfaces.
 * @module tests/mcp-server/tools/definitions/search-publications
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchPublications } from '@/mcp-server/tools/definitions/search-publications.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { declaredKeys, expectBothSurfaces, filledKeys } from '../../../helpers/both-surfaces.js';
import { installFakeDatabase, type RawRecord } from '../../../helpers/fake-database.js';
import {
  type Answer,
  type FakeNetwork,
  hangs,
  installFakeNetwork,
  json,
  type SentRequest,
  status,
} from '../../../helpers/fake-network.js';
import { recorded, recordedText } from '../../../helpers/recorded.js';
import {
  type Arguments,
  expectFailure,
  holds,
  leavesAfter,
  refuse,
  sentTo,
  succeed,
} from '../../../helpers/tool-calls.js';

type Papers = z.output<typeof searchPublications.output>;

const { InvalidParams, NotFound, RateLimited, RequestCancelled, ServiceUnavailable, Timeout } =
  JsonRpcErrorCode;
const { ValidationError } = JsonRpcErrorCode;

const STARTED_AT = Date.parse('2026-12-23T12:00:00Z');

/* What the design words for this tool. */
const NOTHING =
  'No papers match. Try fewer title words, or search by what was measured with variables and features. Not every paper has a DOI on record, so try the title if a DOI finds nothing. Papers on lunar samples, meteorites, and asteroids are in database astromat.';
const NOTHING_ASTROMAT =
  "No papers match. Try fewer title words, or search by what was measured with variables and features. Not every paper has a DOI on record, so try the title if a DOI finds nothing. Papers on Earth's rocks are in database petdb.";
const BOUNDING_BOX = "Counts cover the area's bounding box.";
const EVERY_LONGITUDE =
  'Counts go beyond the area, because the database counts every longitude for an area that reaches latitude 70 north or south.';

/** Every recorded paper of PetDB: newest first, then by citation number. */
const NEWEST_FIRST = [
  4868, 4005, 4509, 1592, 408, 55, 251, 1591, 3761, 4811, 542, 1757, 362, 501, 3602, 4527,
];

/** What the databases hold besides the recorded papers. */
interface Holdings {
  /** Answers a request itself. `undefined` leaves it to the rest. */
  readonly instead?: (request: SentRequest) => Answer | undefined;
  /** Notes by `citationId`. None for the others. */
  readonly notes?: Readonly<Record<string, string>>;
  /** Made-up rows of the rock papers. */
  readonly rows?: readonly RawRecord[];
  /** What the title vocabulary answers for any filters. */
  readonly titles?: readonly RawRecord[];
}

const LOIHI_1591 = '5129a5ddcd0dcd755232baa04c231698';
const LOIHI_1592 = 'd72fbbccd9fe64c3a14f85d225a046f4';
const NOTES = {
  [LOIHI_1591]: 'petdb-citations-methods-1591',
  [LOIHI_1592]: 'petdb-citations-methods-1592',
};
/** Titles of the papers with MgO of Loihi: 24 values in one and 30 in the other. */
const LOIHI_TITLES = recorded('petdb-vocabularies-citationtitles-loihi').data;

let network: FakeNetwork;

/** The rows of one part of the paper list, as recorded. The papers on Loihi were recorded apart. */
function partOf(database: string, part = ''): RawRecord[] {
  const { data } = recorded(`${database}-citations-papers-${part}`);
  const isLoihiPart = database === 'petdb' && part === 'rock';
  return isLoihiPart ? [...data, ...recorded('petdb-citations-papers-loihi').data] : data;
}

function usePapers({ instead, notes = {}, rows = [], titles = [] }: Holdings = {}): void {
  ({ network } = installFakeDatabase({
    other: (request) => {
      const answer = instead?.(request);
      if (answer) return answer;
      const { parameters, url } = request;
      const [, , route, id, last] = url.pathname.split('/');
      const database = url.hostname.includes('astromat') ? 'astromat' : 'petdb';
      if (last === 'methods') {
        const file = notes[id ?? ''];
        return json(file ? recordedText(file) : { status: 'success', data: [] });
      }
      if (route === 'citations') {
        const made = parameters.analysisTypes === 'rock' ? rows : [];
        const data = [...partOf(database, parameters.analysisTypes), ...made];
        return json({ status: 'success', data });
      }
      return id === 'citationTitles' ? json({ status: 'success', data: titles }) : undefined;
    },
  }));
}

const search = (input: Arguments) => succeed<Papers>(searchPublications, input);
const fail = (input: Arguments, signal?: AbortSignal) => refuse(searchPublications, input, signal);

const numbersOf = ({ publications }: Papers) =>
  publications.map(({ citation_number }) => citation_number);

/** Citation numbers that a search finds. */
async function find(input: Arguments): Promise<number[]> {
  const { data } = await search({ limit: 100, ...input });
  expect(data.total).toBe(data.publications.length);
  return numbersOf(data);
}

/** Requests, without the vocabularies that filters are looked up in. */
const sent = () =>
  sentTo(network).filter(
    ([route]) => !route.startsWith('/vocabularies') || route.endsWith('/citationTitles'),
  );

const PETDB_INDEX = ['rock', 'mineral', 'inclusion'].map((analysisTypes) => [
  '/citations',
  { analysisTypes },
]);

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT });
  initDatabaseSources();
  usePapers();
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('one paper', () => {
  it('comes with its whole reference and its datasets', async () => {
    const { data, notices, text } = await search({ publication: '3602' });
    expect(data).toEqual({
      publications: [
        {
          citation_number: 3602,
          database: 'petdb',
          code: 'ANDERSON, 1974',
          title: 'EVIDENCE FOR A PICRITIC, VOLATILE-RICH MAGMA BENEATH MT. SHASTA, CALIFORNIA',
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
            {
              title: 'SUPPLEMENTARY DATA',
              material: 'Inclusion Analysis',
              methods: ['EMP', 'CALC'],
            },
          ],
        },
      ],
      total: 1,
      resolved: {
        database: 'petdb',
        material: 'any',
        filters: [{ filter: 'publication', input: '3602', terms: ['3602'] }],
        variables: [],
      },
      similar_not_included: [],
    });
    expect(notices).toEqual([]);
    expect(text).toContain('**Papers:** 1 of 1');
    // The list of papers in its three parts, and nothing else.
    expect(sentTo(network)).toEqual(PETDB_INDEX);
  });

  it('of Astromat has its bibcode, and a link by it where there is no DOI', async () => {
    const { data } = await search({ publication: 852, database: 'astromat' });
    expect(data.publications).toMatchObject([
      {
        code: 'STODOLNA,2009',
        bibcode: '2009LPI....40.1762S',
        url: 'http://adsabs.harvard.edu/abs/2009LPI....40.1762S',
        journal: 'LUNAR AND PLANETARY SCIENCE CONFERENCE',
      },
    ]);
    // "NOT PROVIDED" is no volume, and no page.
    const [{ doi, pages, volume } = {}] = data.publications;
    expect([doi, pages, volume]).toEqual([undefined, undefined, undefined]);
    expect(sentTo(network)).toEqual([
      ...PETDB_INDEX,
      ['/citations', { analysisTypes: 'component' }],
    ]);
  });

  it('can lack nearly everything, and its text says what it lacks', async () => {
    const thesis = await search({ publication: '5850', database: 'astromat' });
    expect(thesis.data.publications).toEqual([
      {
        citation_number: 5850,
        database: 'astromat',
        code: 'BOCHSLER,1970',
        title: 'Lic.-Arbeit',
        authors: ['Bochsler, P.'],
        year: 1970,
        datasets: [{ title: 'MetBase 158 Compilation', material: 'Rock Analysis', methods: [] }],
      },
    ]);
    for (const absent of ['Published in', 'Identifiers', 'undefined', 'null']) {
      expect(thesis.text).not.toContain(absent);
    }
    const nobody = await search({ publication: '7182', database: 'astromat' });
    expect(nobody.data.publications).toMatchObject([{ authors: [] }]);
    expect(nobody.seen).toContain('none on record');
  });
});

describe('words of the query', () => {
  it.each([
    ['of a title', 'picritic magma', [3602]],
    ['in another order and case', 'shasta PICRITIC', [3602]],
    ['of a dataset title', 'magnesium SMAR', [4868]],
    ['of the short citation', 'GARCIA, 1993', [1591]],
    ['of the short citation, as people write it', 'Garcia 1998', [1592]],
    ['of title and citation together', 'loihi 1993', [1591]],
    ['of several papers, newest first', 'loihi', [1592, 1591]],
    // Zhang 2025 has "Mid‐OceanRidge" in its title.
    ['that stand inside a longer word', 'ridge', [4868, 542]],
    ['that never stand together', 'picritic loihi', []],
  ])('can be %s: %j', async (_what, query, numbers) => {
    expect(await find({ query })).toEqual(numbers);
  });

  it.each([
    ['an accent and an okina', 'Lōʻihi'],
    ['an accent apart from its letter', 'Lo\u0304\u02bbihi'],
    ['curly quotes', '“Loihi”'],
    ['extra spaces', '  loihi   summit '],
    ['an en dash', 'alvin–submersible'],
    ['a comma and a colon', 'Loihi, summit: lavas'],
  ])('may hold %s', async (_what, query) => {
    expect(await find({ query })).toContain(1591);
  });

  it.each(['petdb', 'astromat'])('find every paper of %s by its pasted title', async (database) => {
    const parts = database === 'petdb' ? ['rock', 'mineral'] : ['rock', 'mineral', 'component'];
    const titles = new Map(
      parts
        .flatMap((part) => partOf(database, part))
        .map((row) => [Number(row.citationNum), String(row.citationTitle)]),
    );
    expect(titles.size).toBeGreaterThan(10);
    const missed: string[] = [];
    for (const [number, title] of titles) {
      // As a PDF or a web page gives it: curly quotes, en dashes, another case, and a full stop.
      const pasted = `${title.replaceAll('"', '”').replaceAll("'", '’').replaceAll('-', '–')}.`;
      for (const query of [title, title.toLowerCase(), pasted]) {
        if (!(await find({ query, database })).includes(number)) missed.push(query);
      }
    }
    expect(missed).toEqual([]);
  });

  it('that no paper has give an empty answer that says what to try', async () => {
    const { data, notices, seen } = await search({ query: 'zzqx' });
    expect(data).toMatchObject({ publications: [], total: 0 });
    expect(data).not.toHaveProperty('next_offset');
    expect(notices).toEqual([NOTHING]);
    expect(seen).toContain(NOTHING);
  });
});

describe('a DOI or a citation number', () => {
  const DOI = '10.1093/petrology/15.2.243';

  it('echoes criteria on empty pages and reports one ignored DOI suffix for a shared paper', async () => {
    const publication = 'https://doi.org/10.2973/dsdp.proc.37.140.1977/supplement/1';
    const { data, notices, seen } = await search({
      doi: publication,
      journal: 'J Petrol',
      query: 'wrongxyz',
    });
    expect(data.total).toBe(0);
    expect(data.resolved.filters).toEqual([
      { filter: 'publication', input: publication, terms: ['362', '501'] },
      { filter: 'query', input: 'wrongxyz', terms: [] },
      { filter: 'journal', input: 'J Petrol', terms: [] },
    ]);
    const notice = notices.filter((message) => message.includes('/supplement/1'));
    expect(notice).toHaveLength(1);
    expect(notice[0]).toContain(publication);
    expect(notice[0]).toContain('used DOI 10.2973/dsdp.proc.37.140.1977');
    expect(seen).toContain('query: wrongxyz');
    expect(seen).toContain('journal: J Petrol');
    expect(seen).toContain('362; 501');
  });

  it.each([
    '/full',
    '/abstract',
    '/meta',
    '/pdf',
    '/epdf',
    '/fulltext',
    '/summary',
    '/references',
    '/figures/12',
    '/tables/1',
    '/full/html',
    '.pdf',
    ' [Table 2]',
  ])('recognizes %s without a suffix warning', async (tail) => {
    const { data, notices } = await search({ publication: DOI + tail });
    expect(numbersOf(data)).toEqual([3602]);
    expect(notices).toEqual([]);
  });

  it('echoes an unknown identifier and a recognized DOI past the last page', async () => {
    for (const publication of ['999999', '10.1038/unknown']) {
      const { data } = await search({ publication });
      expect(data.resolved.filters).toEqual([
        { filter: 'publication', input: publication, terms: [] },
      ]);
    }
    const { data } = await search({ publication: DOI, query: 'picritic', offset: 1 });
    expect(data.publications).toEqual([]);
    expect(data.resolved.filters).toEqual([
      { filter: 'publication', input: DOI, terms: ['3602'] },
      { filter: 'query', input: 'picritic', terms: [] },
    ]);
  });

  it.each([
    ['bare', DOI],
    ['in capitals', DOI.toUpperCase()],
    ['as a link', `https://doi.org/${DOI}`],
    ['as an old link', `http://dx.doi.org/${DOI}`],
    ['with its label', `doi: ${DOI}`],
    ['with its label and no space', `DOI:${DOI}`],
    ['with spaces around it', `  ${DOI} `],
    ['with a full stop', `${DOI}.`],
    ["as a publisher's address", `https://academic.oup.com/petrology/article/doi/${DOI}/1391234`],
    ['with a page after it', `https://example.com/doi/${DOI}/full`],
    ['with a file ending', `https://example.com/doi/pdf/${DOI}.pdf`],
    ['with a query after it', `https://doi.org/${DOI}?utm_source=x`],
    ['in a reference', `${DOI}, accessed 3 May 2024`],
    ['in angle brackets', `<https://doi.org/${DOI}>`],
    ['as its citation number', '3602'],
    ['as a number', 3602],
    ['as a citation', 'citation 3602'],
  ])('finds its paper %s', async (_how, publication) => {
    expect(await find({ publication })).toEqual([3602]);
  });

  it.each([
    ['with brackets', '10.1130/0091-7613(1997)025<0411:TRICOT>2.3.CO;2', 408],
    ['with brackets, encoded', '10.1130/0091-7613(1997)025%3C0411:TRICOT%3E2.3.CO;2', 408],
    ['in small letters', '10.1130/0091-7613(1997)025<0411:tricot>2.3.co;2', 408],
    ['recorded with a space inside', 'https://doi.org/10.1029/2024GL111125', 4868],
    [
      'of a publisher with its own address',
      'https://agupubs.onlinelibrary.wiley.com/doi/abs/10.1029/92JB01707',
      1591,
    ],
  ])('finds one %s', async (_how, publication, number) => {
    expect(await find({ publication })).toEqual([number]);
  });

  it('finds every paper that has the DOI', async () => {
    // Two papers of DSDP Leg 37 are on record with one DOI.
    expect(await find({ publication: '10.2973/dsdp.proc.37.140.1977' })).toEqual([362, 501]);
  });

  it('finds a paper by either of its DOIs', async () => {
    const database = 'astromat';
    // The data of Wasson are on record with the DOI of the article too.
    expect(await find({ database, publication: '10.26022/ieda/112045' })).toEqual([2848]);
    expect(await find({ database, publication: '10.1515/zna-1980-0801' })).toEqual([2848, 5127]);
  });

  it.each(['10.1016/0000-0000(99)99999-9', '999999'])(
    'that no paper has, %s, is an empty answer that points to the title',
    async (publication) => {
      const { data, notices } = await search({ publication });
      expect(data).toMatchObject({ publications: [], total: 0 });
      expect(notices).toEqual([NOTHING]);
    },
  );

  it('may be called doi', async () => {
    expect(await find({ doi: DOI })).toEqual([3602]);
  });

  it('combines with the other inputs by AND', async () => {
    expect(await find({ publication: DOI, query: 'shasta', journal: 'Petrology' })).toEqual([3602]);
    expect(await find({ publication: DOI, query: 'loihi' })).toEqual([]);
  });
});

describe('the journal', () => {
  it.each([
    ['Journal of Petrology', [3602]],
    ['J Petrol', [3602]],
    ['J. Petrol.', [3602]],
    ['Bulletin of Volcanology', [1592]],
    ['Bull. Volcanol.', [1592]],
    ['Earth and Planetary Science Letters', [251]],
    ['Earth Planet. Sci. Lett.', [251]],
    ['Journal of Geophysical Research', [1591]],
    ['  journal  of geophysical   research ', [1591]],
    ['J. Geophys. Res.', [1591]],
    // Two words agree when one starts with the other, so this is "US GEOL SURV BULL" as well.
    ['Geology', [408, 55]],
    ['Geochemistry, Geophysics, Geosystems', [4005]],
    // One journal in two forms, "… SCIENCE" and "… SCIENCES (AND THE MIDDLE EAST)".
    ['Journal of African Earth Sciences', [3761, 4811]],
    ['Nature', []],
  ])('%j is the same in full and abbreviated', async (journal, numbers) => {
    expect(await find({ journal })).toEqual(numbers);
  });

  it.each([
    'Geochimica et Cosmochimica Acta',
    'Geochim. Cosmochim. Acta',
    'GEOCHIM COSMOCHIM ACTA',
    'Géochimica et Cosmochimica Acta',
    'Ge\u0301ochimica et Cosmochimica Acta',
  ])('%j is found on Astromat', async (journal) => {
    expect(await find({ database: 'astromat', journal })).toEqual([3866]);
  });

  it('that is not on record finds nothing, and says what to try', async () => {
    const { notices } = await search({ journal: 'Lithos' });
    expect(notices).toEqual([NOTHING]);
  });

  it.each([
    ['EPSL', [251]],
    ['epsl', [251]],
    ['JGR', [1591]],
    ['GRL', [4868]],
    // Of "Geochemistry, Geophysics, Geosystems".
    ['GGG', [4005]],
  ])('%j is read as initials, and a notice says so', async (journal, numbers) => {
    const { data, notices } = await search({ journal });
    expect(numbersOf(data)).toEqual(numbers);
    expect(notices).toEqual([
      `No journal name contains ${journal}, so it was read as initials. Check the journal of each paper.`,
    ]);
  });

  describe('as both databases spell the well-known ones', () => {
    /** Made-up papers in recorded journals, numbered from 90001. */
    const JOURNALS = [
      'Meteoritics &amp; Planetary Science',
      'METEORITICS & PLANETARY SCIENCE',
      'Meteoritics and Planetary Science',
      'JOURNAL OF GEOPHYSICAL RESEARCH: PLANETS',
      'J VOLCANOL GEOTHERM RES',
      'AMERIC J SCI',
      'JPN J GEOL',
      'GEOL SOC AMER BULL',
    ];

    beforeEach(() => {
      usePapers({
        rows: JOURNALS.map((citationContainerTitle, index) => ({
          ...partOf('petdb', 'rock')[0],
          citationContainerTitle,
          citationId: `made-${index}`,
          citationNum: 90_001 + index,
        })),
      });
    });

    it.each([
      ['MAPS', [1, 2, 3]],
      ['MPS', [1, 2, 3]],
      ['JGR Planets', [4]],
      ['JVGR', [5]],
      ['AJS', [6]],
      ['GSA Bulletin', [8]],
    ])('%s is read as initials', async (journal, places) => {
      const { data } = await search({ journal, limit: 100 });
      const found = numbersOf(data).toSorted((a, b) => a - b);
      expect(found).toEqual(places.map((place) => 90_000 + place));
      const encoded = data.publications.find(({ citation_number }) => citation_number === 90_001);
      if (encoded) expect(encoded.journal).toBe('Meteoritics & Planetary Science');
    });

    it('a lone J is a journal, and not every word that begins with it', async () => {
      const papers = await find({ journal: 'Japan' });
      expect(papers).toEqual([]);
    });
  });
});

describe('authors and years', () => {
  it.each([
    ['a family name', ['Hearn'], [1757]],
    ['a name with initials', ['Williams, T.'], [3761, 4811]],
    ['initials first', ['T. Williams'], [3761, 4811]],
    ['any of two authors', ['Christie', 'Hearn'], [251, 1757]],
    ['one string', 'sinton', [251]],
  ])('find papers by %s', async (_what, authors, numbers) => {
    expect(await find({ authors })).toEqual(numbers);
  });

  it('show the names that an author was read as', async () => {
    const { data } = await search({ authors: ['Hearn'] });
    expect(data.resolved.filters).toEqual([
      { filter: 'authors', input: 'Hearn', terms: ['Hearn, Jr., B. C.'] },
    ]);
    // Authors and years are matched here, so the database counts nothing.
    expect(sent()).toEqual(PETDB_INDEX);
    expect(data.publications[0]).not.toHaveProperty('matching_values');
  });

  it.each([
    [{ year_from: 1993, year_to: 1993 }, [55, 251, 1591, 3761, 4811]],
    [{ year_from: 1998, year_to: '1999' }, [4005, 4509, 1592]],
    [{ year_from: 2000 }, [4868]],
    [{ year_to: 1974 }, [3602, 4527]],
    [{ year_from: 2000, year_to: 2001 }, []],
  ])('find papers of %j, both years included', async (years, numbers) => {
    expect(await find(years)).toEqual(numbers);
    expect(sent()).toEqual(PETDB_INDEX);
  });
});

const titled = (name: string, docCount: number): RawRecord => ({ name, docCount });

describe('what the papers measured', () => {
  const LOIHI_MGO = { features: ['Loihi'], variables: ['MgO'] };

  it('finds them with their values, most first', async () => {
    usePapers({ titles: LOIHI_TITLES });
    const { data, notices, seen } = await search(LOIHI_MGO);
    expect(
      data.publications.map(({ citation_number, matching_values, title_shared }) => [
        citation_number,
        matching_values,
        title_shared,
      ]),
    ).toEqual([
      [1592, 30, undefined],
      [1591, 24, undefined],
    ]);
    expect(seen).toContain('about 30');
    // Any material counts, and no other filter is added.
    expect(data.resolved.material).toBe('any');
    expect(notices).toEqual([]);
    expect(sent()).toEqual([
      [
        '/vocabularies/citationTitles',
        { geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]', variables: 'MAJ::[MgO]' },
      ],
      ...PETDB_INDEX,
    ]);
  });

  it('orders by values before years', async () => {
    usePapers({
      titles: [
        titled(String(LOIHI_TITLES[0]?.name), 90),
        titled(String(LOIHI_TITLES[1]?.name), 30),
      ],
    });
    expect(await find(LOIHI_MGO)).toEqual([1591, 1592]);
  });

  it('combines with words, years, and authors, which the database is not asked about', async () => {
    usePapers({ titles: LOIHI_TITLES });
    expect(await find({ ...LOIHI_MGO, query: 'evaluation' })).toEqual([1591]);
    expect(await find({ ...LOIHI_MGO, year_from: 1995, year_to: 2005 })).toEqual([1592]);
    expect(await find({ ...LOIHI_MGO, authors: ['Hearn'] })).toEqual([]);
    // One count serves all three: the filters it is scoped by are the same.
    const counts = sent().filter(([route]) => route.endsWith('/citationTitles'));
    expect(counts).toHaveLength(1);
    expect(Object.keys(counts[0]?.[1] ?? {}).toSorted()).toEqual(['geoFeatures', 'variables']);
  });

  it.each([
    [{ variables: 'MgO' }, { variables: 'MAJ::[MgO]' }],
    [
      { places: ['Loihi'], material: 'glass' },
      {
        geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]',
        analysisTypes: 'rock::[GLASS]',
      },
    ],
    [{ rock_types: 'harzburgite' }, { taxons: expect.stringContaining('[HARZBURGITE]') }],
  ])('is asked for with what the caller gave alone: %j', async (input, parameters) => {
    usePapers({ titles: LOIHI_TITLES });
    expect(await find(input)).toEqual([1592, 1591]);
    expect(sent()[0]).toEqual(['/vocabularies/citationTitles', parameters]);
  });

  it('that no paper measured is an empty answer', async () => {
    const { data, notices } = await search(LOIHI_MGO);
    expect(data).toMatchObject({ publications: [], total: 0 });
    expect(notices).toEqual([NOTHING]);
  });

  it('in a circle or a polygon counts its bounding box, and says so', async () => {
    usePapers({ titles: LOIHI_TITLES });
    const near = { latitude: 18.9, longitude: -155.3, radius_km: 50 };
    const circle = await search({ near });
    expect(circle.notices).toEqual([BOUNDING_BOX]);
    expect(circle.seen).toContain(BOUNDING_BOX);
    const polygon = [
      [-156, 18],
      [-155, 18],
      [-155, 19],
    ];
    expect((await search({ polygon })).notices).toEqual([BOUNDING_BOX]);
    const bbox = { west: -156, south: 18, east: -155, north: 19 };
    expect((await search({ bbox })).notices).toEqual([]);
  });

  it('in an area that reaches latitude 70 counts every longitude, and says so', async () => {
    usePapers({ titles: LOIHI_TITLES });
    const box = await search({ bbox: { west: 165, south: -79, east: 170, north: -77 } });
    expect(box.notices).toEqual([EVERY_LONGITUDE]);
    expect(box.seen).toContain(EVERY_LONGITUDE);
  });

  it('names a title that the list of papers lacks', async () => {
    const strange = 'A | *NEW* PAPER';
    usePapers({ titles: [...LOIHI_TITLES, titled(strange, 7)] });
    const { data, notices, seen } = await search(LOIHI_MGO);
    expect(numbersOf(data)).toEqual([1592, 1591]);
    expect(notices).toEqual([expect.stringContaining(strange)]);
    expect(seen).toContain(strange);
  });
});

describe('a title of several papers', () => {
  const NEWSLETTER = 'Antarctic Meteorite Newsletter';
  const SHARED_BY_ALL = { database: 'astromat', variables: ['Fe'] };

  it('gives each of them the count of all, and says that it is shared', async () => {
    usePapers({ titles: [titled(NEWSLETTER, 12), titled('Lic.-Arbeit', 40)] });
    const { data, notices, text } = await search(SHARED_BY_ALL);
    expect(text.match(/\*\*title_shared:\*\*/g)).toHaveLength(3);
    expect(
      data.publications.map(({ citation_number, matching_values, title_shared }) => [
        citation_number,
        matching_values,
        title_shared,
      ]),
    ).toEqual([
      [5850, 40, undefined],
      [4992, 12, true],
      [5871, 12, true],
      [3809, 12, true],
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('title_shared');
    expect(notices[0]).toContain('matching_values');
  });

  it('is said of no paper on a page without one', async () => {
    usePapers({ titles: [titled(NEWSLETTER, 12), titled('Lic.-Arbeit', 40)] });
    const { data, notices } = await search({ ...SHARED_BY_ALL, limit: 1 });
    expect(numbersOf(data)).toEqual([5850]);
    expect(notices).toEqual([]);
  });

  it('matters only where values are counted', async () => {
    const { data, notices } = await search({ query: NEWSLETTER, database: 'astromat' });
    // The volume of 1988 has the words too.
    expect(numbersOf(data)).toEqual([4992, 5871, 3809, 7182]);
    for (const paper of data.publications) expect(paper).not.toHaveProperty('title_shared');
    expect(notices).toEqual([]);
  });

  it('is one title in any case, as the counts take it', async () => {
    // Made up: two papers whose titles differ in case alone. Each count is of both.
    const paper = (citationNum: number, citationTitle: string): RawRecord => ({
      citationId: `made-up-${citationNum}`,
      citationNum,
      citationTitle,
      citationCode: `DOE, ${1_990 + citationNum}`,
      citationPublicationYear: 1_990 + citationNum,
      analysisType: 'Rock Analysis',
    });
    usePapers({
      rows: [paper(1, 'Basalts of the Moon'), paper(2, 'BASALTS OF THE MOON')],
      titles: [titled('Basalts of the Moon', 9), titled('BASALTS OF THE MOON', 9)],
    });
    const { data } = await search({ variables: 'MgO' });
    expect(data.publications.map((one) => [one.citation_number, one.title_shared])).toEqual([
      [2, true],
      [1, true],
    ]);
  });
});

describe('notes on methods', () => {
  const methodRequests = () => sent().filter(([route]) => route.endsWith('/methods'));

  it('come with laboratory, dataset, and description where the paper has them', async () => {
    usePapers({ notes: NOTES });
    const { data, notices, text } = await search({ query: 'loihi', include_methods: true });
    const [later, earlier] = data.publications;
    // Rows that say neither where nor how are no notes.
    expect(earlier?.method_notes?.map(({ laboratory }) => laboratory).toSorted()).toEqual([
      'UNIVERSITY OF HAWAII',
      'UNIVERSITY OF WASHINGTON',
      'WASHINGTON STATE UNIVERSITY',
    ]);
    for (const code of ['EMP', 'ICPAES', 'ICPMS']) {
      expect(earlier?.method_notes?.filter(({ method }) => method.includes(code))).toHaveLength(1);
    }
    expect(later?.method_notes).toHaveLength(3);
    expect(later?.method_notes?.filter(({ laboratory }) => laboratory !== undefined)).toMatchObject(
      [
        {
          laboratory: 'UNIVERSITY OF HAWAII',
          description: 'VG SECTOR 54 FITTED WITH A WARP FILTER',
        },
      ],
    );
    expect(later?.method_notes?.map(({ description }) => description)).toContain('KNUDSEN CELL');
    expect(text).toContain('Method notes (3)');
    expect(data).not.toHaveProperty('methods_deferred');
    expect(notices).toEqual([]);
    // By the paper's own ID, not by its citation number.
    expect(methodRequests().map(([route]) => route)).toEqual([
      `/citations/${LOIHI_1592}/methods`,
      `/citations/${LOIHI_1591}/methods`,
    ]);
  });

  it('are neither read nor mentioned unless asked for', async () => {
    usePapers({ notes: NOTES });
    const { data, seen } = await search({ query: 'loihi' });
    for (const paper of data.publications) expect(paper).not.toHaveProperty('method_notes');
    expect(seen).not.toContain('Method notes');
    expect(methodRequests()).toEqual([]);
  });

  it('are an empty list for a paper that has none', async () => {
    const { data, text } = await search({ publication: '3602', include_methods: 'true' });
    expect(data.publications[0]?.method_notes).toEqual([]);
    expect(text).toContain('Method notes (0)');
  });

  it('are read for the first five papers, and the others are named', async () => {
    usePapers({ notes: NOTES });
    const { data, notices, seen } = await search({ year_from: 1900, include_methods: true });
    expect(numbersOf(data)).toEqual(NEWEST_FIRST.slice(0, 10));
    expect(data.publications.map(({ method_notes }) => method_notes?.length)).toEqual([
      0,
      0,
      0,
      3,
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const later = ['55', '251', '1591', '3761', '4811'];
    expect(data.methods_deferred).toEqual(later);
    // The list has the numbers, up to 495 of them, so the notice doesn't repeat them.
    expect(notices).toEqual([
      'Method notes cover the first papers of the page. For those in methods_deferred, call again with publication, or with limit and offset.',
    ]);
    expect(seen).toContain(`methods_deferred: ${later.join(', ')}`.replace(':', ':**'));
    expect(methodRequests()).toHaveLength(5);
  });

  it('are all read on a page of five', async () => {
    const { data, notices } = await search({ year_from: 1900, include_methods: true, limit: 5 });
    expect(data).not.toHaveProperty('methods_deferred');
    expect(notices).toEqual([]);
  });

  it.each([
    ['fails to return', () => status(500)],
    ['never returns', () => hangs],
  ])('that the database %s are deferred, and the search still answers', async (_how, answer) => {
    usePapers({
      notes: NOTES,
      instead: ({ url }) =>
        url.pathname.includes(LOIHI_1592) && url.pathname.endsWith('/methods')
          ? answer()
          : undefined,
    });
    const { data, notices } = await search({ query: 'loihi', include_methods: true });
    expect(numbersOf(data)).toEqual([1592, 1591]);
    expect(data.methods_deferred).toEqual(['1592']);
    expect(data.publications[0]).not.toHaveProperty('method_notes');
    expect(data.publications[1]?.method_notes).toHaveLength(3);
    expect(notices).toEqual([expect.stringContaining('1592')]);
  });
});

describe('pages', () => {
  it('hold ten papers unless told otherwise, from one reading of the list', async () => {
    const first = await search({ year_from: 1900 });
    expect(numbersOf(first.data)).toEqual(NEWEST_FIRST.slice(0, 10));
    expect(first.data).toMatchObject({ total: 16, next_offset: 10 });
    expect(first.text).toContain('10 of 16');
    const last = await search({ year_from: 1900, offset: 10 });
    expect(numbersOf(last.data)).toEqual(NEWEST_FIRST.slice(10));
    expect(last.data).not.toHaveProperty('next_offset');
    expect(sent()).toEqual(PETDB_INDEX);
  });

  it('give every paper once', async () => {
    const numbers: number[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data }: Awaited<ReturnType<typeof search>> = await search({
        year_from: 1900,
        limit: 3,
        offset,
      });
      expect(data.total).toBe(16);
      numbers.push(...numbersOf(data));
      offset = data.next_offset;
    }
    expect(numbers).toEqual(NEWEST_FIRST);
  });

  it('past the last paper say so, and are no empty search', async () => {
    const { data, notices } = await search({ year_from: 1900, offset: 16 });
    expect(data).toMatchObject({ publications: [], total: 16 });
    expect(data).not.toHaveProperty('next_offset');
    expect(notices).toEqual(['offset 16 is past the last of 16 rows. Use a smaller offset.']);
    expect(numbersOf((await search({ year_from: 1900, offset: 15 })).data)).toEqual([4527]);
  });

  it('hold at most 1,000 papers, and a larger limit says so', async () => {
    usePapers({
      rows: Array.from({ length: 1_010 }, (_, index) => ({
        citationId: `made-up-${index}`,
        citationNum: 10_000 + index,
        citationTitle: `MADE UP ${index}`,
        citationCode: 'DOE, 2020',
        citationPublicationYear: 2_020,
      })),
    });
    const over = await search({ year_from: 2_020, year_to: 2_020, limit: 1_001 });
    expect(over.data).toMatchObject({ total: 1_010, next_offset: 1_000 });
    expect(over.data.publications).toHaveLength(1_000);
    expect(over.notices).toEqual(['limit was 1001, above the maximum, so 1000 was used.']);
    const at = await search({ year_from: 2_020, year_to: 2_020, limit: 1_000, offset: '1000' });
    expect(at.data.publications).toHaveLength(10);
    expect(at.notices).toEqual([]);
  });

  it.each([{ limit: 0 }, { limit: -5 }, { limit: 2.5 }, { offset: -1 }])(
    'are refused with %j, before any request',
    async (page) => {
      const failure = await fail({ query: 'loihi', ...page });
      expect(failure.code).toBe(InvalidParams);
      expect(failure.text).toContain(Object.keys(page)[0]);
      expect(sentTo(network)).toEqual([]);
    },
  );
});

describe('inputs that a call cannot run with', () => {
  it.each([
    ['nothing', {}],
    ['blanks', { query: ' ', publication: '', journal: '\t', authors: [''], features: [] }],
    ['a database', { database: 'astromat' }],
    ['what to add to the papers', { include_methods: true, limit: 5 }],
  ])('no_filter for %s alone', async (_what, input) => {
    const failure = await fail(input);
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Pass query, publication, authors, journal, a year, or a content filter such as features with variables.',
      reason: 'no_filter',
    });
    expect(sentTo(network)).toEqual([]);
  });

  const UNSUPPORTED =
    'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.';
  const CONFLICT = 'Keep one of the inputs this error names and call this tool again.';
  const box = { west: -156, south: 18, east: -155, north: 19 };
  const near = { latitude: 18.9, longitude: -155.3, radius_km: 50 };

  it.each([
    ['unsupported_filter', { database: 'astromat', near }, UNSUPPORTED],
    ['unsupported_filter', { database: 'astromat', tectonic_settings: ['arc'] }, UNSUPPORTED],
    ['unsupported_filter', { components: ['chondrule'] }, UNSUPPORTED],
    ['conflicting_filters', { bbox: box, near }, CONFLICT],
    ['conflicting_filters', { minerals: ['olivine'], material: 'glass' }, CONFLICT],
    ['conflicting_filters', { query: 'loihi', year_from: 2000, year_to: 1990 }, CONFLICT],
    [
      'invalid_area',
      { bbox: { ...box, south: 60 } },
      'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.',
    ],
  ])('%s from the input alone, %j', async (reason, input, hint) => {
    expectFailure(await fail(input), { code: ValidationError, hint, reason });
    expect(sentTo(network)).toEqual([]);
  });

  it('unknown_term, before the list of papers is read', async () => {
    const failure = await fail({ query: 'loihi', features: ['Zqland'] });
    expectFailure(failure, {
      code: NotFound,
      hint: 'Call rockchem_list_terms with field features and part of the name as query, or leave features out and set near or bbox to the coordinates of the place. Lunar samples and meteorites need database astromat.',
      reason: 'unknown_term',
    });
    expect(failure.data).toMatchObject({ field: 'features', input: 'Zqland' });
    expect(sent()).toEqual([]);
  });

  it('ambiguous_term, with its candidates', async () => {
    const failure = await fail({ features: ['Antarctic'] });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
      reason: 'ambiguous_term',
    });
    const { candidates } = failure.data as unknown as { candidates: { path: string }[] };
    expect(candidates.length).toBeGreaterThan(1);
    for (const { path } of candidates) expect(failure.text).toContain(path);
    expect(sent()).toEqual([]);
  });

  it('too_many_variables', async () => {
    const elements = 'Ni Cr V Sc Co Cu Zn Ga Rb Sr Y Zr Nb Ba Hf Ta Th U'.split(' ');
    const failure = await fail({ variables: ['REE', 'major oxides', ...elements] });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Request fewer variables, or split them across several calls to this tool.',
      reason: 'too_many_variables',
    });
    expect(sent()).toEqual([]);
  });

  it('a variable in square brackets, which no count can be scoped by', async () => {
    const failure = await fail({ features: ['Loihi'], variables: ['OL[MODE]'] });
    expect(failure).toMatchObject({
      code: ValidationError,
      data: { reason: 'unsupported_filter' },
    });
    expect(failure.data.recovery?.hint).toBe(
      'Leave out OL[MODE], or read it with rockchem_search_analyses.',
    );
    expect(sent()).toEqual([]);
  });
});

describe('failures', () => {
  const isTitles = ({ url }: SentRequest) => url.pathname.endsWith('/citationTitles');
  const isMineralPart = ({ parameters, url }: SentRequest) =>
    url.pathname === '/v5/citations' && parameters.analysisTypes === 'mineral';

  /** Checks that no request is sent once a call has ended. */
  async function expectQuiet(): Promise<void> {
    const { length } = network.requests;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(network.requests).toHaveLength(length);
  }

  it.each([
    ['a part of the list of papers', isMineralPart, { query: 'loihi' }],
    ['the counts by title', isTitles, { variables: 'MgO' }],
  ])('of %s fail the call: no part of an answer is given for the whole', async (_, is, input) => {
    usePapers({ titles: LOIHI_TITLES, instead: (one) => (is(one) ? status(500) : undefined) });
    expect((await fail(input)).code).toBe(ServiceUnavailable);
    await expectQuiet();

    disposeDatabaseSources();
    initDatabaseSources();
    usePapers({ titles: LOIHI_TITLES, instead: (one) => (is(one) ? hangs : undefined) });
    expect((await fail(input)).code).toBe(Timeout);
    expect(Math.max(...network.requests.map(({ at }) => at))).toBeLessThan(50_000);
    await expectQuiet();
  });

  it('of a busy database say when to call again', async () => {
    network = installFakeNetwork();
    network.otherwise(() => status(429, { 'retry-after': '12' }));
    const failure = await fail({ query: 'loihi' });
    expectFailure(failure, {
      code: RateLimited,
      hint: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
      reason: 'upstream_busy',
    });
    expect(failure.data.retryable).toBe(true);
    // The parts of the list are asked for one after another, so the wait can be past the first 12 s.
    expect(failure.data.retryAfter).toBeGreaterThanOrEqual(12);
  });

  it.each([
    ['the list of papers', isMineralPart],
    ['notes', ({ url }: SentRequest) => url.pathname.endsWith('/methods')],
  ])('by a caller who goes away while %s are read end the requests', async (_what, is) => {
    const signals: AbortSignal[] = [];
    usePapers({ instead: (one) => (is(one) ? holds(signals) : undefined) });
    const failure = await fail({ query: 'loihi', include_methods: true }, leavesAfter(10_000));
    expect(failure.code).toBe(RequestCancelled);
    expect(failure.text).toContain('The caller has gone.');
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every(({ aborted }) => aborted)).toBe(true);
    expect(Date.now() - STARTED_AT).toBe(10_000);
    await expectQuiet();
  });
});

describe('an answer with everything in it', () => {
  const MARKDOWN = 'A | *b* _c_ [d](https://example.com) `e` <f>\n# 1. g';
  /** Made up: a paper whose every text holds Markdown. */
  const RICH: RawRecord = {
    citationId: 'made-up',
    citationNum: 99_001,
    citationCode: 'O*NEIL* | CO, 1979',
    citationTitle: MARKDOWN,
    citationPublicationYear: 1979,
    citationContainerTitle: 'J | *PETROL*',
    citationVolume: '_7_',
    citationPages: '1-*2*',
    citationIdentifiers: [
      { identifierType: 'DOI', identifier: '10.1130/0091-7613(1997)025<0411:x|y>2.3.co;2' },
      { identifierType: 'BIBCODE', identifier: '1979J*PT..|.7....1O' },
    ],
    citationAuthors: [
      { sequence: 1, familyName: "O'Neil*", givenName: 'A B', fullName: "o'neil*, a. b." },
    ],
    datasetTitle: '# TABLE 1 | *a*',
    datasetCode: '1',
    datasetNum: 1,
    analysisType: 'Rock Analysis',
    methods: [{ methodCode: 'E*M*P' }],
  };
  const NOTE = {
    status: 'success',
    data: [
      {
        analysisActionDescription: `${MARKDOWN}; 15 kV`,
        datasetTitle: '# TABLE 1 | *a*',
        laboratory: 'LAB | _X_',
        methodName: 'ELECTRON *MICROPROBE*',
        methodCode: 'EMP',
      },
    ],
  };

  /** @param second - Title of a second paper, whose notes the database fails to return. */
  const askForAll = (second: string) => {
    usePapers({
      rows: [
        RICH,
        { ...RICH, citationId: 'made-up-2', citationNum: 99_002, citationTitle: second },
      ],
      titles: [titled(MARKDOWN, 12), titled(second, 11)],
      instead: ({ url }) => {
        if (!url.pathname.endsWith('/methods')) return;
        return url.pathname.includes('made-up-2') ? status(500) : json(NOTE);
      },
    });
    return search({
      features: ['Loihi'],
      variables: ['Sr87_Sr86'],
      include_methods: true,
      year_from: 1_900,
    });
  };

  it('has all of it on both surfaces, whatever Markdown the database holds', async () => {
    // Not with a shared title, whose `true` is written as words. Its own test reads those.
    const answer = await askForAll('ANOTHER');
    const [paper] = answer.data.publications;
    expect(paper).toMatchObject({
      code: 'O*NEIL* | CO, 1979',
      // A few titles on record are broken over two lines. They come as one.
      title: MARKDOWN.replaceAll('\n', ' '),
      journal: 'J | *PETROL*',
      volume: '_7_',
      pages: '1-*2*',
      authors: ["O'Neil*, A. B."],
      datasets: [{ title: '# TABLE 1 | *a*', methods: ['E*M*P'] }],
      matching_values: 12,
      method_notes: [{ laboratory: 'LAB | _X_', description: `${MARKDOWN}; 15 kV` }],
    });
    expect(answer.data.methods_deferred).toEqual(['99002']);
    expectBothSurfaces(searchPublications, { ...answer, result: undefined as never });
  });

  it('fills every field that this tool can fill', async () => {
    const all = await askForAll(MARKDOWN);
    const first = await search({ year_from: 1_900, limit: 1 });
    const filled = new Set(
      [all.data, first.data].flatMap(({ notices: _notices, ...answer }) => filledKeys(answer)),
    );
    const declared = declaredKeys(z.toJSONSchema(searchPublications.output, { io: 'output' }));
    expect(declared.filter((key) => !filled.has(key))).toEqual([]);
  });
});

it('is declared as the design says', () => {
  expect(searchPublications.name).toBe('rockchem_search_publications');
  expect(searchPublications.annotations).toEqual({
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });
  expect(searchPublications.inputAliases).toEqual({
    rock_types: 'sample_types',
    taxons: 'sample_types',
    places: 'features',
    locations: 'features',
    doi: 'publication',
  });
  expect(searchPublications.errors?.map(({ code, reason }) => [reason, code])).toEqual([
    ['limit_above_cap', ValidationError],
    ['no_filter', ValidationError],
    ['unknown_term', NotFound],
    ['ambiguous_term', ValidationError],
    ['unsupported_filter', ValidationError],
    ['conflicting_filters', ValidationError],
    ['invalid_area', ValidationError],
    ['too_many_variables', ValidationError],
    ['upstream_busy', RateLimited],
    ['upstream_unavailable', ServiceUnavailable],
    ['unsearchable_input', ValidationError],
  ]);
});

describe('decoded publication markup', () => {
  const PETDB_MARKUP = recorded('petdb-citations-issue7-markup').data;
  const ASTROMAT_MARKUP = recorded('astromat-citations-issue7-markup').data;

  it('characterizes raw vocabulary author matching on PetDB citation 2120', async () => {
    usePapers({ rows: PETDB_MARKUP });
    const { data } = await search({ authors: ['del&#317;angelo, L. N.'] });
    expect(numbersOf(data)).toEqual([2120]);
  });

  it('characterizes raw citationTitle scoped counts joining PetDB citation 4487', async () => {
    const raw4487 = PETDB_MARKUP.find(({ citationNum }) => citationNum === 4487)
      ?.citationTitle as string;
    usePapers({ rows: PETDB_MARKUP, titles: [titled(raw4487, 17)] });
    const { data, notices } = await search({ variables: ['MgO'] });
    expect(
      data.publications.map(({ citation_number, matching_values }) => [
        citation_number,
        matching_values,
      ]),
    ).toEqual([[4487, 17]]);
    expect(notices).toEqual([]);
  });

  it('finds PetDB citation 4487 by phonolite-H2O with decoded title on both surfaces', async () => {
    usePapers({ rows: PETDB_MARKUP });
    const answer = await search({ database: 'petdb', query: 'phonolite-H2O' });
    expect(numbersOf(answer.data)).toEqual([4487]);
    expect(answer.data.publications[0]?.title).toBe(
      'THE ORIGIN OF KENYA RIFT PLATEAU-TYPE FLOOD PHONOLITES: RESULTS OF HIGH-PRESSURE/HIGH-TEMPERATURE EXPERIMENTS IN THE SYSTEMS PHONOLITE-H2O AND PHONOLITE-H2O-CO2',
    );
    expect(answer.text).toContain('PHONOLITE-H2O AND PHONOLITE-H2O-CO2');
    expect(answer.text).not.toContain('<SUB>');
    expectBothSurfaces(searchPublications, { ...answer, result: undefined as never });
  });

  it('decodes DelĽAngelo while still matching the raw PetDB author vocabulary entry', async () => {
    usePapers({ rows: PETDB_MARKUP });
    const answer = await search({ authors: ['del&#317;angelo, L. N.'] });
    expect(numbersOf(answer.data)).toEqual([2120]);
    expect(answer.data.resolved.filters).toEqual([
      { filter: 'authors', input: 'del&#317;angelo, L. N.', terms: ['delĽangelo, L. N.'] },
    ]);
    expect(answer.data.publications[0]?.authors).toContain('DelĽAngelo, L. N.');
    const [, paperSection = ''] = answer.text.split('## ');
    expect(paperSection).toContain('DelĽAngelo, L. N.');
    expect(paperSection).not.toContain('&#317;');
    expectBothSurfaces(searchPublications, { ...answer, result: undefined as never });
  });

  it('matches decoded Astromat authors, codes, titles, and journals on both surfaces', async () => {
    usePapers({
      instead: ({ parameters, url }) => {
        if (url.pathname !== '/v5/citations') return;
        return json({
          status: 'success',
          data: parameters.analysisTypes === 'rock' ? ASTROMAT_MARKUP : [],
        });
      },
    });

    const borgstrom = await search({ database: 'astromat', authors: ['borgstr{o}m, L. H.'] });
    expect(numbersOf(borgstrom.data)).toEqual([5580]);
    expect(borgstrom.data.publications[0]).toMatchObject({
      authors: ['Borgstrom, L. H.'],
      code: 'BORGSTROM,1912',
    });
    expectBothSurfaces(searchPublications, { ...borgstrom, result: undefined as never });

    const saoJose = await search({ database: 'astromat', query: 'São José' });
    expect(numbersOf(saoJose.data)).toEqual([5658]);
    expect(saoJose.data.publications[0]?.title).toContain('São José do Rio Preto São Paulo');
    expectBothSurfaces(searchPublications, { ...saoJose, result: undefined as never });

    const academie = await search({ database: 'astromat', journal: 'Académie des Sciences' });
    expect(numbersOf(academie.data)).toEqual([7130, 7123]);
    expect(academie.data.publications[1]?.title).toContain('spectrométrie γ');
    expectBothSurfaces(searchPublications, { ...academie, result: undefined as never });
  });

  it('matches and displays decoded journals and unlisted titles', async () => {
    usePapers({
      rows: PETDB_MARKUP,
      titles: [titled('UNLISTED H<SUB>2<\\/SUB>O &AMP; 40AR\\/39AR', 5)],
    });
    const journalHit = await search({ journal: 'Communications Earth & Environment' });
    expect(numbersOf(journalHit.data)).toEqual([4900]);
    expect(journalHit.data.publications[0]?.journal).toBe('COMMUNICATIONS EARTH & ENVIRONMENT');
    expect(journalHit.text).not.toContain('&AMP;');

    const unlistedHit = await search({ variables: ['MgO'] });
    expect(unlistedHit.notices).toContainEqual(expect.stringContaining('UNLISTED H2O & 40AR/39AR'));
    expect(unlistedHit.notices.join('\n')).not.toContain('<SUB>');
  });
});

describe('methods filter (#9)', () => {
  it('sends PetDB methods on /vocabularies/citationTitles and refuses Astromat methods as unsupported_filter', async () => {
    const titleRequests: Readonly<Record<string, string>>[] = [];
    usePapers({
      instead: ({ parameters, url }) => {
        if (url.pathname === '/v5/vocabularies/citationTitles') {
          titleRequests.push(parameters);
          return json({ status: 'success', data: [] });
        }
        return;
      },
    });
    const petdb = await search({ methods: ['ELECTRON MICROPROBE'] });
    expect(petdb.data.resolved.filters).toEqual([
      { filter: 'methods', input: 'ELECTRON MICROPROBE', terms: ['ELECTRON MICROPROBE'] },
    ]);
    expect(titleRequests[0]).toMatchObject({ methods: 'ELECTRON MICROPROBE' });

    const astroErr = await fail({ database: 'astromat', methods: ['EMP'] });
    expectFailure(astroErr, {
      code: ValidationError,
      reason: 'unsupported_filter',
      hint: 'Leave out methods when counting terms on astromat, or filter analyses with rockchem_search_analyses or rockchem_summarize_values beside another narrowing filter.',
    });
  });
});

describe('digraph author separation in search_publications', () => {
  it('does not leak plain-vowel papers when searching by a digraph surname', async () => {
    const authorRows: RawRecord[] = [
      {
        citationId: 'c-waenke',
        citationNum: 91_001,
        citationCode: 'WAENKE, 1974',
        citationTitle: 'Digraph Wanke',
        citationPublicationYear: 1_974,
        citationIdentifiers: [],
        citationAuthors: [
          { sequence: 1, familyName: 'Waenke', fullName: 'waenke, h.', givenName: 'H' },
        ],
        analysisType: 'Rock Analysis',
        methods: [],
      },
      {
        citationId: 'c-wanke-umlaut',
        citationNum: 91_002,
        citationCode: 'WANKE, 1975',
        citationTitle: 'Umlaut Wanke',
        citationPublicationYear: 1_975,
        citationIdentifiers: [],
        citationAuthors: [
          { sequence: 1, familyName: 'Wänke', fullName: 'wänke, h.', givenName: 'H' },
        ],
        analysisType: 'Rock Analysis',
        methods: [],
      },
      {
        citationId: 'c-wanke-plain',
        citationNum: 91_003,
        citationCode: 'WANKE, 1976',
        citationTitle: 'Plain Wanke',
        citationPublicationYear: 1_976,
        citationIdentifiers: [],
        citationAuthors: [
          { sequence: 1, familyName: 'Wanke', fullName: 'wanke, h.', givenName: 'H' },
        ],
        analysisType: 'Rock Analysis',
        methods: [],
      },
    ];
    usePapers({
      instead: ({ parameters, url }) => {
        if (url.pathname === '/v5/vocabularies/authors') {
          return json({
            status: 'success',
            data: [
              { name: 'Waenke, H.', docCount: 10 },
              { name: 'Wänke, H.', docCount: 20 },
              { name: 'Wanke, H.', docCount: 30 },
            ],
          });
        }
        if (url.pathname === '/v5/citations') {
          return json({
            status: 'success',
            data: parameters.analysisTypes === 'rock' ? authorRows : [],
          });
        }
        return;
      },
    });

    // Astromat authors vocab holds Waenke, H., Wänke, H., and Wanke, H.
    expect(await find({ database: 'astromat', authors: ['Waenke, H.'] })).toEqual([91_002, 91_001]);
    expect(await find({ database: 'astromat', authors: ['Wänke, H.'] })).toEqual([
      91_003, 91_002, 91_001,
    ]);
  });
});

describe('database-aware empty notice (#38)', () => {
  it('points petdb misses to astromat and astromat misses to petdb on both surfaces without probing /search/results', async () => {
    const petdbMiss = await search({ query: 'Ryugu' });
    expect(petdbMiss.data).toMatchObject({ publications: [], total: 0 });
    expect(petdbMiss.notices).toEqual([NOTHING]);
    expect(petdbMiss.seen).toContain(NOTHING);

    const astromatMiss = await search({ database: 'astromat', query: 'Gakkel' });
    expect(astromatMiss.data).toMatchObject({ publications: [], total: 0 });
    expect(astromatMiss.notices).toEqual([NOTHING_ASTROMAT]);
    expect(astromatMiss.seen).toContain(NOTHING_ASTROMAT);

    // Unknown citation numbers stay total: 0 with no /search/results probe.
    const petdbUnknownCitation = await search({ publication: '999999' });
    expect(petdbUnknownCitation.data).toMatchObject({ publications: [], total: 0 });
    expect(petdbUnknownCitation.notices).toEqual([NOTHING]);

    const astromatUnknownCitation = await search({
      database: 'astromat',
      publication: '999999',
    });
    expect(astromatUnknownCitation.data).toMatchObject({ publications: [], total: 0 });
    expect(astromatUnknownCitation.notices).toEqual([NOTHING_ASTROMAT]);

    expect(sentTo(network).some(([route]) => route === '/search/results')).toBe(false);
  });

  it('keeps "the same database" in the tool description for reading values of a returned paper', () => {
    expect(searchPublications.description).toContain('the same database');
  });
});
