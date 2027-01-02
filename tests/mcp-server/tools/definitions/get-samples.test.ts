/**
 * @fileoverview `rockchem_get_samples`: profiles, the line for each measured variable, inputs that lead
 * nowhere or to several samples, pages, and calls that run out of time. Profiles, lookups, and analyses
 * are recorded ones unless a test says that it made them up. The lines expected here were worked out
 * from the recordings apart from the server, by the design's rules. Every answer is also checked for
 * the same data on both surfaces.
 * @module tests/mcp-server/tools/definitions/get-samples
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSamples } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { declaredKeys, expectBothSurfaces, filledKeys } from '../../../helpers/both-surfaces.js';
import { textOf } from '../../../helpers/canvas.js';
import {
  hexId,
  installFakeDatabase,
  type RawRecord,
  rawRecords,
  rawValue,
} from '../../../helpers/fake-database.js';
import {
  type FakeNetwork,
  hangs,
  installFakeNetwork,
  json,
  type SentRequest,
  status,
} from '../../../helpers/fake-network.js';
import {
  installNamedSamples,
  lookupEntries,
  lookupEntry,
  type NamedSamples,
  namedAnalysis,
} from '../../../helpers/named-samples.js';
import { recorded, recordedEntry } from '../../../helpers/recorded.js';
import {
  type Arguments,
  asCells,
  callTool,
  expectFailure,
  holds,
  leavesAfter,
  refuse,
  sentTo,
  succeed,
  tablesOf,
} from '../../../helpers/tool-calls.js';

type Samples = z.output<typeof getSamples.output>;
type Result = Samples['results'][number];
type Line = NonNullable<Result['measured']>[number];

const { InvalidParams, NotFound, RateLimited, RequestCancelled, ServiceUnavailable, Timeout } =
  JsonRpcErrorCode;
const { ValidationError } = JsonRpcErrorCode;

const STARTED_AT = Date.parse('2026-12-23T12:00:00Z');

/* What the design words for this tool. */
const NO_TIME =
  'No time was left in this call to read its measurements. Call again with this sample alone, or name the variables you need.';
const TOO_MANY =
  'Too many analyses to read at once. Name the variables you need, or use rockchem_summarize_values with samples and a material.';
const REPRINTS =
  "3 analyses repeat an earlier paper's analysis of the same sample and were counted once. rockchem_search_analyses still lists them.";
const AVERAGES =
  '2 of the analyses are recorded as averages, which may summarize others counted here.';
const noneIn = (database: string, input: string) =>
  `No sample matches ${input} in ${database}. Try rockchem_search_samples with a shorter part of the name, or the other database.`;
const severalFor = (count: number, input: string) =>
  `${count} samples match ${input}. Call again with one of the candidate IDs.`;

const APOLLO_15555 = 'QNKEkXQBpybrwNsBFdy-';
const ALLENDE = 'WwlfCHUBT57IHjVo5rQ6';
const ALV_526_6 = '3ed01b2f00d103d14fc020557a7c6ee2';

const entriesOf = (name: string) => recorded(name).data;

/** Apollo 15555 with its 26 whole-rock analyses, and Allende with six of its analyses. */
const ASTROMAT: NamedSamples = {
  analyses: [
    ...entriesOf('astromat-search-apollo-15555-whole-rock'),
    ...entriesOf('astromat-search-allende'),
  ],
  lookup: [
    ...entriesOf('astromat-samples-lookup-match'),
    ...entriesOf('astromat-samples-lookup-allende'),
  ],
  profiles: [
    ...entriesOf('astromat-samples-profile'),
    ...entriesOf('astromat-samples-profile-allende'),
  ],
};

/** ALV-526-6, and the two samples that share the name `D516-PC75L 9.5 A`. */
const PETDB: NamedSamples = {
  analyses: entriesOf('petdb-search-names-two'),
  lookup: [...entriesOf('petdb-samples-lookup-alv-5'), ...entriesOf('petdb-samples-lookup-match')],
  profiles: [...entriesOf('petdb-samples-profile-names'), ...entriesOf('petdb-samples-profile')],
};

let network: FakeNetwork;

function useSamples(holdings: NamedSamples): void {
  ({ network } = installNamedSamples(holdings));
}

const ask = (input: Arguments) => succeed<Samples>(getSamples, input);
const fail = (input: Arguments, signal?: AbortSignal) => refuse(getSamples, input, signal);

/** Asks about Astromat and gives the result of the one input. */
async function askOne(input: Arguments) {
  const answer = await ask({ database: 'astromat', ...input });
  const [result] = answer.data.results;
  if (!result || answer.data.results.length > 1) throw new Error('Expected one result.');
  return { ...answer, result };
}

/** Requests about samples, without the vocabulary that the labels come from. */
const sent = () => sentTo(network).filter(([route]) => !route.startsWith('/vocabularies'));
const searches = () => sent().filter(([route]) => route === '/search/results');

/** Tells one line from another. */
const keyOf = ({ substance, unit, variable }: Line) => [variable, substance, unit].join(' in ');

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT });
  initDatabaseSources();
  useSamples({});
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * Every line of the 26 whole-rock analyses of 15555, three of them reprints, in order: variable, unit,
 * values, papers, analyses, median, smallest, and largest.
 */
const LINES_OF_15555 = `
MgO | wt% | 23 15 23 | 11.3 10.96 16.15
CaO | wt% | 17 13 17 | 9.4 9.14 10.4
FeO | wt% | 17 13 17 | 22.53 19.52 24.58
SiO2 | wt% | 17 13 17 | 44.56 43.7 45.86
TiO2 | wt% | 17 13 17 | 2.1 0.97 2.63
Al2O3 | wt% | 16 12 16 | 8.635 7.45 10.44
K2O | wt% | 16 12 16 | 0.04 0 0.304
Na2O | wt% | 16 12 16 | 0.26 0.22 0.35
MnO | wt% | 15 11 15 | 0.282 0.248 0.32
P2O5 | wt% | 13 9 13 | 0.06 0 0.1
Cr2O3 | wt% | 9 8 9 | 0.61 0.47 0.73
S | ppm | 5 4 5 | 500 400 700
TOTAL | wt% | 5 4 5 | 99.79 98.85 99.98
FeOT | wt% | 1 1 1 | 21.18 21.18 21.18
Cr | ppm | 7 3 7 | 4290 3451 4620
Rb | ppm | 6 4 6 | 0.93 0.279 4
Sr | ppm | 6 4 6 | 90.35 85.4 93
Nb | ppm | 5 4 5 | 8 2.34 17
Y | ppm | 5 4 5 | 20 12 23
Zr | ppm | 5 4 5 | 69 34.4 88
Ir | ppm | 4 1 4 | 0.0000166 0.00001601 0.00002204
Ni | ppm | 4 3 4 | 75.05 62 96
Os | ppm | 4 1 4 | 0.00001693 0.00001536 0.00001942
Pd | ppm | 4 1 4 | 0.0000239 0.0000121 0.00003094
Pt | ppm | 4 1 4 | 0.00008295 0.00006182 0.00008852
Re | ppm | 4 1 4 | 0.000001835 0.000001676 0.000002337
Ru | ppm | 4 1 4 | 0.000018815 0.00001828 0.0000258
Cu | ppm | 3 2 3 | 6 3 13
Ga | ppm | 3 3 3 | 3.09 2.7 4.6
Co | ppm | 2 2 2 | 72 57 87
Li | ppm | 2 2 2 | 6.24 5.5 6.98
Sc | ppm | 2 2 2 | 38.6 37.2 40
V | ppm | 2 2 2 | 233 226 240
Ag | ppm | 1 1 1 | 0.2 0.2 0.2
Ca | ppm | 1 1 1 | 4.6 4.6 4.6
Cs | ppm | 1 1 1 | 0.01 0.01 0.01
Hf | ppm | 1 1 1 | 0.972 0.972 0.972
Ta | ppm | 1 1 1 | 0.162 0.162 0.162
Th | ppm | 1 1 1 | 0.185 0.185 0.185
Ba | ppm | 2 2 2 | 25.05 20.1 30
Yb | ppm | 2 2 2 | 2.6 1 4.2
Ce | ppm | 1 1 1 | 4.94 4.94 4.94
Dy | ppm | 1 1 1 | 2.04 2.04 2.04
Er | ppm | 1 1 1 | 1.18 1.18 1.18
Eu | ppm | 1 1 1 | 0.613 0.613 0.613
Gd | ppm | 1 1 1 | 1.76 1.76 1.76
Ho | ppm | 1 1 1 | 0.434 0.434 0.434
La | ppm | 1 1 1 | 1.79 1.79 1.79
Nd | ppm | 1 1 1 | 3.82 3.82 3.82
Pr | ppm | 1 1 1 | 0.764 0.764 0.764
Sm | ppm | 1 1 1 | 1.34 1.34 1.34
Tb | ppm | 1 1 1 | 0.329 0.329 0.329
G_Os(T) | unitless | 4 1 4 | -4.5 -15 -1
Os187_Os188 | unitless | 4 1 4 | 0.128905 0.12726 0.13236
Re187_Os189 | unitless | 4 1 4 | 0.525 0.46 0.75
DELTA_Ca44 | per mil | 1 1 1 | 0.874 0.874 0.874
DELTA_Cr53 | per mil | 1 1 1 | -0.238 -0.238 -0.238
ALBITE | vol% | 3 1 3 | 2.2 2 2.3
ANORTHITE | vol% | 3 1 3 | 21.2 19.1 23.3
APATITE | vol% | 3 1 3 | 0.2 0.2 0.2
CHROMITE | vol% | 3 1 3 | 0.9 0.9 0.9
DIOPSIDE | vol% | 3 1 3 | 21.1 20.1 21.9
HYPERSTHENE | vol% | 3 1 3 | 31.8 31.4 32.4
ILMENITE | vol% | 3 1 3 | 4.4 3.9 5
OLIVINE | vol% | 3 1 3 | 18 16.6 19.1
ORTHOCLASE | vol% | 2 1 2 | 0.2 0.2 0.2
QUARTZ | vol% | 1 1 1 | 0.2 0.2 0.2`
  .trim()
  .split('\n')
  .map((line) => {
    const [variable = '', unit = '', counts = '', values = ''] = line.split(' | ');
    const [n_values, n_publications, n_analyses] = counts.split(' ').map(Number);
    const [median, min, max] = values.split(' ').map(Number);
    return { variable, unit, n_values, n_publications, n_analyses, median, min, max };
  });

type ExpectedLine = (typeof LINES_OF_15555)[number];

/** A line as the table above has it. A mode carries its group, since an end member can share its code. */
function asExpected({ label: _label, methods: _methods, substance: _s, variable, ...line }: Line) {
  return { variable: variable.replace(/^MODE:/, ''), ...line } as ExpectedLine;
}

const withoutPapers = ({ n_publications: _papers, ...line }: ExpectedLine) => line;
const papersOf = ({ n_publications, variable }: ExpectedLine) => `${variable}: ${n_publications}`;

describe('a sample of Astromat', () => {
  it('comes with its whole profile', async () => {
    useSamples(ASTROMAT);
    const { data, result } = await askOne({ samples: ['15555'] });
    expect(result).toMatchObject({ input: '15555', found: true });
    expect(result).not.toHaveProperty('guidance');
    expect(result).not.toHaveProperty('candidates');
    expect(result.sample).toEqual({
      id: APOLLO_15555,
      database: 'astromat',
      names: [{ name: '15555' }],
      parent: '15555',
      classifications: [{ path: 'LUNAR > BASALT > OLIVINE BASALT' }],
      features: [{ name: 'HADLEY RILLE', type: 'LANDING SITE NAME' }],
      tectonic_settings: [],
      expedition: 'APOLLO 15',
      identifiers: [
        {
          type: 'JSC-LUNAR',
          value: '15555',
          url: 'https://curator.jsc.nasa.gov/lunar/samplecatalog/sampleinfo.cfm?sample=15555',
        },
        {
          type: 'DPSC',
          value: '15555',
          url: 'http://ser.sese.asu.edu/cgi-bin/DPSC_Data.pl?search=1&mission=ANY&station=ANY&rock=15555',
        },
      ],
    });
    expect(data.deferred).toEqual([]);
  });

  it('has a line for each variable: the reprints of three papers count once', async () => {
    useSamples(ASTROMAT);
    const { result, text } = await askOne({ samples: ['15555'], limit: 100 });
    const { measured = [], scan, total_variables } = result;
    expect(measured.map(asExpected).map(withoutPapers)).toEqual(LINES_OF_15555.map(withoutPapers));
    expect(new Set(measured.map(({ substance }) => substance))).toEqual(new Set(['rock']));
    expect(total_variables).toBe(67);
    expect(result).not.toHaveProperty('next_offset');
    expect(scan).toEqual({
      database: 'astromat',
      status: 'complete',
      analyses_read: 26,
      analyses_used: 26,
      matching_approx: 26,
      filtered_here: [],
      set_aside: [],
    });
    const [, table = []] = tablesOf(text);
    expect(table).toHaveLength(67);
    const [mgo] = measured;
    expect(mgo?.label).toBe('magnesium oxide');
    expect(table[0]).toEqual({
      ...asCells({ ...mgo }, [
        'variable',
        'label',
        'substance',
        'unit',
        'n_values',
        'n_publications',
        'n_analyses',
        'median',
        'min',
        'max',
      ]),
      methods: mgo?.methods.join(', '),
    });
  });

  it('counts the papers that the values of a line come from', async () => {
    useSamples(ASTROMAT);
    const { result } = await askOne({ samples: ['15555'], limit: 100 });
    // Chappell 1973 reprints an analysis of 1972 and adds its modes, so all three albite values are its.
    expect((result.measured ?? []).map(asExpected).map(papersOf)).toEqual(
      LINES_OF_15555.map(papersOf),
    );
  });

  it('lists the methods of a line by their analyses, without the ones recorded as unknown', async () => {
    useSamples(ASTROMAT);
    const { result } = await askOne({ samples: ['15555'], variables: ['MgO'] });
    const [mgo] = result.measured ?? [];
    // Seven of the 23 are of unknown method. XRF has five, EMP four, and two more have two each.
    expect(mgo?.methods.slice(0, 2)).toEqual(['XRF', 'EMP']);
    expect(mgo?.methods.slice(2, 4).toSorted()).toEqual(['AAS', 'MC-ICP-MS']);
    expect(mgo?.methods.slice(4).toSorted()).toEqual(['CALC', 'COL', 'ICPAES']);
  });

  it('names each variable so that the variables input takes it back', async () => {
    useSamples(ASTROMAT);
    const { result } = await askOne({ samples: ['15555'], limit: 100 });
    // Olivine is a mode and an end member on Astromat, and G_Os(T) is a corrected ratio.
    const last = (result.measured ?? []).slice(-15);
    const again = await askOne({
      samples: ['15555'],
      variables: last.map(({ variable }) => variable),
    });
    expect(again.result.measured?.map(keyOf)).toEqual(last.map(keyOf));
    expect(again.result.measured?.map(({ median }) => median)).toEqual(
      last.map(({ median }) => median),
    );
  });

  it('is cited with the 17 papers behind its lines', async () => {
    useSamples(ASTROMAT);
    const { data } = await askOne({ samples: ['15555'] });
    expect(data.citation).toHaveLength(1);
    const [citation] = data.citation;
    expect(citation).toMatchObject({
      database: 'astromat',
      url: 'https://www.astromat.org',
      accessed: '2026-12-23',
      publication_count: 17,
    });
    expect(citation?.query).toContain(APOLLO_15555);
    const papers = citation?.publications ?? [];
    expect(papers).toHaveLength(17);
    // Day and Ryder have four analyses each. The others have fewer.
    expect(papers.slice(0, 2).map(({ citation_number }) => citation_number)).toEqual([112, 549]);
    expect(papers[0]).toMatchObject({ code: 'DAY,2007', year: 2007, n_analyses: 4 });
    // #40: non-DOI papers carry bibcode while DOI papers (including those with both) omit it.
    const byNum = new Map(papers.map((paper) => [paper.citation_number, paper]));
    expect(byNum.get(90)).toMatchObject({ bibcode: '1972afls.conf..206C' });
    expect(byNum.get(338)).toMatchObject({ bibcode: '1972afls.conf..131L' });
    expect(byNum.get(84)).not.toHaveProperty('bibcode');
    expect(byNum.get(112)).not.toHaveProperty('bibcode');
  });

  it('takes one request each for its name, its profile, and its analyses', async () => {
    useSamples(ASTROMAT);
    await ask({ samples: ['15555'], database: 'astromat' });
    expect(sent()).toEqual([
      ['/samples/lookup', { q: '15555' }],
      [`/samples/${APOLLO_15555}`, {}],
      ['/search/results', { sample: `id::[${APOLLO_15555}]` }],
    ]);
    for (const { url } of network.requests) expect(url.hostname).toBe('api.astromat.org');
  });

  it('is not looked up by an ID', async () => {
    useSamples(ASTROMAT);
    const { result } = await askOne({ samples: [APOLLO_15555], variables: ['MgO', 'La'] });
    expect(result).toMatchObject({ input: APOLLO_15555, found: true, total_variables: 2 });
    expect(sent()).toEqual([
      [`/samples/${APOLLO_15555}`, {}],
      ['/search/results', { sample: `id::[${APOLLO_15555}]`, variables: 'MAJ::[MgO]||REE::[La]' }],
    ]);
  });

  it('has a line for each substance and unit of a variable', async () => {
    useSamples(ASTROMAT);
    const { notices, result } = await askOne({ samples: ['Allende'] });
    const { measured = [], total_variables } = result;
    expect(total_variables).toBe(22);
    // Majors, traces, isotopes, and the rest, each by values: two analyses of whole rock have three.
    expect(measured.map(keyOf)).toEqual([
      'Al2O3 in FORSTERITE in wt%',
      'CaO in FORSTERITE in wt%',
      'Cr2O3 in FORSTERITE in wt%',
      'FeO in FORSTERITE in wt%',
      'MgO in FORSTERITE in wt%',
      'MnO in FORSTERITE in wt%',
      'Na2O in CHONDRULE inclusion in wt%',
      'SiO2 in CHONDRULE inclusion in wt%',
      'SiO2 in FORSTERITE in wt%',
      'TOTAL in FORSTERITE in wt%',
      'Br in rock in ppm',
      'I in rock in ppm',
      'B in CHONDRULE inclusion in ppm',
      'Cr in CAI inclusion in ppm',
      'Cr in SILICATE in μg',
      'Li in CHONDRULE inclusion in ppm',
      'Ti in CAI inclusion in ppm',
      'E_Cr53 in SILICATE in unitless',
      'E_Cr54 in SILICATE in unitless',
      'Mn55_Cr52 in CAI inclusion in unitless',
      'Mn55_Cr52 in SILICATE in unitless',
      'Cl in rock in ppm',
    ]);
    // An absolute mass is no concentration, and nothing is said about it: the lines show it.
    expect(measured.filter(({ variable }) => variable === 'Cr')).toMatchObject([
      { median: 460, n_values: 1 },
      { median: 163, n_values: 1 },
    ]);
    expect(measured.at(-1)).toMatchObject({ median: 360, min: 320, max: 400, n_analyses: 2 });
    expect(notices).toEqual([]);
  });
});

describe('a sample of PetDB', () => {
  it('comes with every name and type by the paper that gives it, and its place', async () => {
    useSamples(PETDB);
    const { data, text } = await ask({ samples: ['ALV-526-6'] });
    const [result] = data.results;
    expect(result?.sample).toEqual({
      id: ALV_526_6,
      database: 'petdb',
      names: [
        { name: 'ALV 526-6', source: 'GALE, 2013' },
        { name: '526-6', source: 'LANGMUIR, 1977' },
        { name: 'VG3402', source: 'MELSON, 2003' },
        { name: 'ALV-526-6', source: 'SELO, 1979' },
      ],
      parent: 'ALV0526-006',
      classifications: [{ path: 'igneous > volcanic > mafic > BASALT', source: 'GALE, 2013' }],
      features: [
        { name: 'ATLANTIC', type: 'OCEAN' },
        { name: 'MID-ATLANTIC RIDGE', type: 'SPREADING_CENTER' },
      ],
      tectonic_settings: ['SPREADING CENTER'],
      latitude: 36.818,
      longitude: -33.244,
      elevation_m: { min: -2604 },
      expedition: 'ALV0526',
      identifiers: [],
    });
    // A trace element, then an age of 36 years. Both papers' values are from one analysis.
    expect(result?.measured).toEqual([
      {
        variable: 'U',
        label: 'uranium',
        substance: 'rock',
        unit: 'ppm',
        n_values: 1,
        n_publications: 1,
        n_analyses: 1,
        median: 0.13,
        min: 0.13,
        max: 0.13,
        methods: ['FIS'],
      },
      expect.objectContaining({ variable: 'AGE', unit: 'Ma', median: 0.000036, methods: ['FIS'] }),
    ]);
    expect(text).toContain('0.000036');
    const [profile = []] = tablesOf(text);
    expect(profile).toHaveLength(1);
    expect(profile[0]).toMatchObject({
      id: `\`${ALV_526_6}\``,
      latitude: '36.818',
      longitude: '-33.244',
      'elevation_m min': '-2604',
    });
  });

  it('is found in the analyses under its exact name, without a lookup', async () => {
    useSamples(PETDB);
    await ask({ samples: ['ALV-526-6'] });
    expect(sent()).toEqual([
      ['/search/results', { sampleNames: 'ALV-526-6' }],
      [`/samples/${ALV_526_6}`, {}],
      ['/search/results', { sample: `id::[${ALV_526_6}]` }],
    ]);
  });

  it('is found by its ID in two requests', async () => {
    useSamples(PETDB);
    const { data } = await ask({ samples: [ALV_526_6] });
    expect(data.results[0]?.sample?.parent).toBe('ALV0526-006');
    expect(sent()).toEqual([
      [`/samples/${ALV_526_6}`, {}],
      ['/search/results', { sample: `id::[${ALV_526_6}]` }],
    ]);
  });

  it('includes tephra, volcano, and volcano_number on PetDB profiles and omits them on Astromat (#41)', async () => {
    const merId = '046a6204f43432f0f7869ac1eab012d9';
    const suswaId = '6314e826f99be7f90ee94cefef033f16';
    useSamples({
      analyses: entriesOf('petdb-search-ear-tephra'),
      profiles: [
        recordedEntry('petdb-samples-profile-mer108c'),
        recordedEntry('petdb-samples-profile-suswa'),
      ],
    });
    const answer = await ask({ samples: [merId, suswaId] });
    const [mer, suswa] = answer.data.results;
    expect(mer?.sample).toMatchObject({
      comment: 'PUMICE #3',
      tephra: 'PUMICE #3',
      volcano: 'BOSET-BERICHA',
      volcano_number: '221210',
    });
    expect(suswa?.sample).toMatchObject({
      comment: 'RING TRENCH GROUP',
      volcano: 'SUSWA',
      volcano_number: '222110',
    });
    expect(suswa?.sample).not.toHaveProperty('tephra');
    expectBothSurfaces(getSamples, { ...answer, result: undefined as never });

    useSamples(ASTROMAT);
    const apollo = await askOne({ samples: ['15555'] });
    expect(apollo.result.sample).not.toHaveProperty('comment');
    expect(apollo.result.sample).not.toHaveProperty('tephra');
    expect(apollo.result.sample).not.toHaveProperty('volcano');
    expect(apollo.result.sample).not.toHaveProperty('volcano_number');
  });
});

/** Made up: the least that a profile holds. */
const profileOf = (sampleId: string, sampleName: string): RawRecord => ({ sampleId, sampleName });

/** Made up: a sample of PetDB with these analyses. */
function madeUp(name: string, sampleId: string, variables: readonly (readonly RawRecord[])[]) {
  return {
    analyses: variables.map((values, index) =>
      namedAnalysis(name, sampleId, 0, {
        batchId: `${sampleId}-${index}`,
        citationNum: index + 1,
        citationPublicationYear: 2_000 + index,
        variables: values,
      }),
    ),
    profiles: [profileOf(sampleId, name)],
  };
}

describe('an input that leads to no sample', () => {
  it('suggests the full number instead of accepting a numeric suffix', async () => {
    useSamples({
      lookup: [{ name: '10044', sampleName: '10044,638', sampleId: 'moon', docCount: 1692 }],
      profiles: [profileOf('moon', '10044')],
    });
    const { result, seen } = await askOne({ samples: ['0044'] });
    expect(result.found).toBe(false);
    expect(result.guidance).toContain('10044');
    expect(seen).toContain('10044');
    expect(searches()).toEqual([]);
  });

  it.each(['NWA 208', 'NWA２０８', 'NWA ²⁰⁸', 'Northwest Africa ₂₀₈ meteorite'])(
    'suggests a longer meteorite number for %s without reading its chemistry',
    async (input) => {
      useSamples({
        lookup: [{ name: 'NWA 2086', sampleName: 'NWA 2086', sampleId: 'near', docCount: 26 }],
        profiles: [profileOf('near', 'NWA 2086')],
      });
      const { result, seen } = await askOne({ samples: [input] });
      expect(result.found).toBe(false);
      expect(result.guidance).toContain('NWA 2086');
      expect(seen).toContain('NWA 2086');
      expect(searches()).toEqual([]);
    },
  );

  it('is an answer that says what to try', async () => {
    useSamples(PETDB);
    const { data, notices, seen } = await ask({ samples: ['zzqx 99'] });
    expect(data).toEqual({
      results: [{ input: 'zzqx 99', found: false, guidance: noneIn('petdb', 'zzqx 99') }],
      deferred: [],
      resolved: { database: 'petdb', material: 'any', filters: [], variables: [] },
      similar_not_included: [],
      citation: [],
    });
    expect(notices).toEqual([]);
    expect(seen).toContain(noneIn('petdb', 'zzqx 99'));
    expect(sent().some(([route]) => /^\/samples\/(?!lookup)/.test(route))).toBe(false);
  });

  it.each([
    ['15555,950', 'A split is recorded under the name of its rock, so try 15555.'],
    [
      'A0106-A0107',
      'Samples analyzed together are recorded under one of them, so try A0106 or A0107.',
    ],
    ['ORG 01-01', 'A split is recorded under the name of its rock or meteorite, so try that name.'],
  ])('is sent to the name Astromat has for %s', async (input, hint) => {
    useSamples({ profiles: ASTROMAT.profiles ?? [] });
    const { result } = await askOne({ samples: [input] });
    expect(result).toEqual({
      input,
      found: false,
      guidance: `${noneIn('astromat', input)} ${hint}`,
    });
  });

  it('is not what an Apollo number written with a comma does', async () => {
    useSamples(ASTROMAT);
    const { result } = await askOne({ samples: ['15,555'] });
    expect(result).toMatchObject({ input: '15,555', found: true, sample: { id: APOLLO_15555 } });
  });

  it('has no such hint on PetDB, where a comma belongs to many names', async () => {
    useSamples(PETDB);
    const { data } = await ask({ samples: ['1256D-23R-1, 5-10'] });
    expect(data.results[0]?.guidance).toBe(noneIn('petdb', '1256D-23R-1, 5-10'));
  });

  it('is sent to Astromat when PetDB is asked for the number of an Apollo sample', async () => {
    useSamples(PETDB);
    const { data } = await ask({ samples: ['10017'] });
    expect(data.results[0]?.guidance).toBe(
      `${noneIn('petdb', '10017')} For Apollo sample 10017, set database to astromat and samples to 10017.`,
    );
  });

  it('can be an ID that no sample has', async () => {
    useSamples(PETDB);
    const id = 'f'.repeat(32);
    const { data } = await ask({ samples: [id] });
    expect(data.results).toEqual([{ input: id, found: false, guidance: noneIn('petdb', id) }]);
    expect(sent()[0]).toEqual([`/samples/${id}`, {}]);
  });
});

describe('an input that leads to several samples', () => {
  it('lists them with what tells them apart, most values first', async () => {
    // Nine samples from Uganda to Tonga have the very name.
    useSamples({
      analyses: entriesOf('petdb-search-names-13-2'),
      lookup: entriesOf('petdb-samples-lookup-13-2'),
      locations: entriesOf('petdb-locations-samples-13-2'),
    });
    const { data, text } = await ask({ samples: ['13-2'] });
    const [result] = data.results;
    expect(result).toMatchObject({ found: false, guidance: severalFor(9, '13-2') });
    for (const field of ['sample', 'measured', 'scan', 'total_variables', 'next_offset']) {
      expect(result).not.toHaveProperty(field);
    }
    const { candidates = [] } = result ?? {};
    expect(candidates.map(({ n_values }) => n_values)).toEqual([48, 48, 38, 30, 24, 22, 10, 5, 1]);
    expect(candidates.map(({ parent }) => parent).toSorted()).toEqual([
      'AII0107-7-013',
      'CYA1982-013-002',
      'DAR0033-013',
      'KAK820316-013',
      'KOPCANA-JK',
      'MOA8712-013',
      'OLDUVAI-13-2',
      'PETDB-3267-SUKULU',
      'WASRNDB-013',
    ]);
    for (const { names } of candidates) expect(names).toEqual(['13-2']);
    const [table = []] = tablesOf(text);
    expect(table).toEqual(
      candidates.map(({ id, n_values, names, parent }) => ({
        id: `\`${id}\``,
        names: names.join('; '),
        parent,
        n_values: String(n_values),
      })),
    );
    expect(data.citation).toEqual([]);
  });

  it('can be one rock entered twice, with one name and one parent', async () => {
    useSamples(PETDB);
    const { data } = await ask({ samples: ['D516-PC75L 9.5 A'] });
    const { candidates = [], guidance } = data.results[0] ?? {};
    expect(guidance).toBe(severalFor(2, 'D516-PC75L 9.5 A'));
    expect(new Set(candidates.map(({ parent }) => parent))).toEqual(
      new Set(['WFL2011-D516-PC75L']),
    );
    // Either ID leads to one sample.
    const again = await ask({ samples: candidates.map(({ id }) => id).slice(0, 1) });
    expect(again.data.results[0]?.input).toBe(candidates[0]?.id);
  });

  it('gives ten of them and the count of all', async () => {
    // Made up: 14 names that hold the text, none of which is it.
    useSamples({
      lookup: lookupEntries(14, 'QV-7-').map((entry, index) => ({ ...entry, docCount: index + 1 })),
    });
    const { data } = await ask({ samples: ['QV-7'] });
    const { candidates = [], guidance } = data.results[0] ?? {};
    expect(guidance).toBe(severalFor(14, 'QV-7'));
    expect(candidates.map(({ n_values }) => n_values)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5]);
  });

  it('says where the Apollo sample is, when PetDB has several names with its number', async () => {
    useSamples({ lookup: lookupEntries(2, '10017-') });
    const { data } = await ask({ samples: ['10017'] });
    expect(data.results[0]?.guidance).toBe(
      `${severalFor(2, '10017')} For Apollo sample 10017, set database to astromat and samples to 10017.`,
    );
  });
});

describe('several inputs', () => {
  it('give a result each, in their order: found, none, and several', async () => {
    useSamples({ ...PETDB, profiles: PETDB.profiles ?? [] });
    const { data, notices } = await ask({ samples: ['ALV-526-6', 'zzqx', 'D516-PC75L 9.5 A'] });
    expect(data.results.map(({ found, input }) => [input, found])).toEqual([
      ['ALV-526-6', true],
      ['zzqx', false],
      ['D516-PC75L 9.5 A', false],
    ]);
    expect(data.results.map(({ candidates }) => candidates?.length)).toEqual([
      undefined,
      undefined,
      2,
    ]);
    expect(data.deferred).toEqual([]);
    expect(notices).toEqual([]);
    expect(data.citation[0]?.query).toContain(ALV_526_6);
  });

  it('are read once when one is given twice', async () => {
    useSamples(ASTROMAT);
    const { data } = await ask({
      samples: ['Allende', ' Allende ', 'Allende'],
      database: 'astromat',
    });
    expect(data.results.map(({ input }) => input)).toEqual(['Allende']);
    expect(searches()).toHaveLength(1);
  });

  it('that name one sample cite its analyses once', async () => {
    useSamples(ASTROMAT);
    const { data } = await ask({ samples: ['15555', APOLLO_15555], database: 'astromat' });
    expect(data.results.map(({ sample }) => sample?.id)).toEqual([APOLLO_15555, APOLLO_15555]);
    expect(data.citation[0]?.publications[0]).toMatchObject({ n_analyses: 4 });
    expect(data.citation[0]?.publication_count).toBe(17);
  });

  it('are cited together: the papers of both samples', async () => {
    useSamples(ASTROMAT);
    const { data } = await ask({ samples: ['15555', 'Allende'], database: 'astromat' });
    // Allende's six analyses are of five papers, none of them among the 17 of 15555.
    expect(data.citation[0]?.publication_count).toBe(22);
  });

  it('above five are deferred, with a notice that names them', async () => {
    useSamples({});
    const samples = ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'];
    const { data, notices, seen } = await ask({ samples });
    expect(data.results.map(({ input }) => input)).toEqual(samples.slice(0, 5));
    expect(data.deferred).toEqual(['q6', 'q7']);
    const said = 'Not read in this call: q6, q7. Call again with these samples.';
    expect(notices).toEqual([said]);
    expect(seen).toContain(said);
  });

  it('may be fifty', async () => {
    useSamples({});
    const samples = Array.from({ length: 50 }, (_, index) => `q${index}`);
    const { data } = await ask({ samples });
    expect(data.deferred).toEqual(samples.slice(5));
  });

  it.each([
    ['fifty-one', Array.from({ length: 51 }, (_, index) => `q${index}`)],
    ['none', []],
    ['blanks', ['', '  ']],
    ['a blank string', ' '],
    ['nothing', undefined],
  ])('are refused when they are %s, before any request', async (_what, samples) => {
    const failure = await fail({ samples });
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain('samples');
    expect(sentTo(network)).toEqual([]);
  });
});

describe('the variables asked for', () => {
  it('are the only lines, and one without values is named', async () => {
    useSamples(ASTROMAT);
    const { data, notices, result } = await askOne({
      samples: ['15555'],
      variables: ['MgO', 'FeOT', 'Au'],
    });
    expect(result.measured?.map(asExpected).map(withoutPapers)).toEqual(
      LINES_OF_15555.filter(({ variable }) => ['MgO', 'FeOT'].includes(variable)).map(
        withoutPapers,
      ),
    );
    expect(result.total_variables).toBe(2);
    expect(data.resolved.variables.map(({ code, label }) => [code, label])).toEqual([
      ['MgO', 'magnesium oxide'],
      ['FeOT', 'total iron as FeO'],
      ['Au', 'gold'],
    ]);
    expect(notices).toContain('15555: No values for Au.');
  });

  it('can all be missing, which is no failure', async () => {
    useSamples(ASTROMAT);
    const { notices, result } = await askOne({ samples: ['15555'], variables: 'Au' });
    expect(result).toMatchObject({ found: true, measured: [], total_variables: 0 });
    expect(result.sample?.id).toBe(APOLLO_15555);
    expect(notices).toContain('15555: No values for Au.');
    expect(notices.join(' ')).not.toContain('past the last');
  });

  it('may be a group, a list in one string, and no more than what is sent', async () => {
    useSamples(ASTROMAT);
    const { result } = await askOne({ samples: ['15555'], variables: 'REE' });
    // Ce, Dy, Er, Eu, Gd, Ho, La, Nd, Pr, Sm, Tb, and Yb. Nobody measured Tm or Lu.
    expect(result.total_variables).toBe(12);
    const both = await askOne({ samples: ['Allende'], variables: 'MgO, TiO2' });
    expect(both.data.resolved.variables.map(({ code }) => code)).toEqual(['MgO', 'TiO2']);
    expect(searches().at(-1)?.[1]).toEqual({
      sample: `id::[${ALLENDE}]`,
      variables: 'MAJ::[MgO]||MAJ::[TiO2]',
    });
  });

  it.each([
    ['mgo', 'MgO'],
    [' MgO ', 'MgO'],
    ['nickel', 'Ni'],
    ['Sr87/Sr86', 'Sr87_Sr86'],
    ['δ18O', 'DELTA_O18'],
    ['delta 18O', 'DELTA_O18'],
  ])('are read as people write them: %j', async (written, code) => {
    useSamples(PETDB);
    const { data } = await ask({ samples: [ALV_526_6], variables: [written] });
    expect(data.resolved.variables.map((variable) => variable.code)).toEqual([code]);
  });

  it('bring the names of the corrected forms that were left out', async () => {
    useSamples(PETDB);
    const { data } = await ask({ samples: [ALV_526_6], variables: ['Sr87_Sr86'] });
    expect(data.similar_not_included.map(({ term }) => term)).toEqual(
      expect.arrayContaining(['Sr87_Sr86(I)']),
    );
  });

  it('that are unknown fail the call, before any sample is asked for', async () => {
    useSamples(ASTROMAT);
    const failure = await fail({ samples: ['15555'], variables: ['MgO', 'Zqo2'] });
    expectFailure(failure, {
      code: NotFound,
      hint: 'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
      reason: 'unknown_term',
    });
    expect(failure.data).toMatchObject({ field: 'variables', input: 'Zqo2' });
    expect(sent()).toEqual([]);
  });

  it('that fit two variables fail with both', async () => {
    useSamples(ASTROMAT);
    const failure = await fail({
      samples: ['15555'],
      database: 'astromat',
      variables: ['olivine'],
    });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
      reason: 'ambiguous_term',
    });
    expect(failure.data).toMatchObject({ field: 'variables', input: 'olivine' });
    for (const candidate of ['EM:OLIVINE', 'MODE:OLIVINE']) {
      expect(failure.text).toContain(candidate);
    }
    expect(sent()).toEqual([]);
  });

  it('may be 40 once groups are expanded, and no more', async () => {
    useSamples(PETDB);
    // The 14 lanthanides, ten major oxides, and 16 elements.
    const forty = [
      'REE',
      'major oxides',
      ...'Ni Cr V Sc Co Cu Zn Ga Rb Sr Y Zr Nb Hf Ta Th'.split(' '),
    ];
    const { data } = await ask({ samples: [ALV_526_6], variables: forty });
    expect(data.resolved.variables).toHaveLength(40);
    const before = sent().length;
    const failure = await fail({ samples: [ALV_526_6], variables: [...forty, 'U'] });
    expectFailure(failure, {
      code: ValidationError,
      hint: 'Request fewer variables, or split them across several calls to this tool.',
      reason: 'too_many_variables',
    });
    expect(sent()).toHaveLength(before);
  });

  it('are at most 20 inputs, and blanks among them are none', async () => {
    useSamples(PETDB);
    const failure = await fail({ samples: ['ALV'], variables: Array(21).fill('MgO') });
    expect(failure.code).toBe(InvalidParams);
    expect(sentTo(network)).toEqual([]);
    const { data } = await ask({ samples: [ALV_526_6], variables: ['', ' '] });
    expect(data.resolved.variables).toEqual([]);
    expect(data.results[0]?.total_variables).toBe(2);
  });
});

/** Made up: potassium of one analysis, filed in this unit. */
function potassium(value: string, unit: string): RawRecord[] {
  const number = Number(value);
  return [
    {
      ...rawValue('K2O', number),
      value,
      unit,
      displayUnit: unit,
    },
  ];
}

describe('what is said about a sample', () => {
  it('names one whose latitude no place has', async () => {
    const sampleId = hexId(9);
    const { analyses } = madeUp('J-1', sampleId, [[rawValue('MgO', 7)]]);
    const place = { sampleGeometry: { coordinates: [84.9, 99.85], type: 'point' } };
    useSamples({ analyses, profiles: [{ ...profileOf(sampleId, 'J-1'), ...place }] });
    const { data, notices } = await ask({ samples: ['J-1'] });
    expect(data.results[0]?.sample).toMatchObject({ latitude: 99.85, longitude: 84.9 });
    expect(notices).toEqual([
      'J-1: 1 sample has a latitude beyond 90 degrees, which no place has. Its latitude and longitude may be swapped on record.',
    ]);
  });

  it('starts with its input, and leaves out what its lines show', async () => {
    useSamples(ASTROMAT);
    const { data, notices } = await askOne({ samples: ['15555'], limit: 100 });
    // K2O and P2O5 have zeros among their values, and none of it is said.
    const zeros = data.results[0]?.measured?.filter(({ min }) => min === 0);
    expect(zeros?.map(({ variable }) => variable)).toEqual(['K2O', 'P2O5']);
    expect(notices.toSorted()).toEqual([`15555: ${AVERAGES}`, `15555: ${REPRINTS}`].toSorted());
  });

  it('is said of each sample that it is true of', async () => {
    useSamples(ASTROMAT);
    const { notices } = await ask({ samples: ['Allende', '15555'], database: 'astromat' });
    expect(notices.filter((notice) => notice.startsWith('Allende'))).toEqual([]);
    expect(notices).toHaveLength(2);
  });

  it('tells of a unit that is over 1,000 times off', async () => {
    // Garcia 1993 has 0.57 of a glass from Loihi in ppm where it means wt%.
    useSamples(
      madeUp('1801-20', hexId(1), [
        potassium('0.49', 'wt%'),
        potassium('0.52', 'wt%'),
        potassium('0.50', 'wt%'),
        potassium('0.57', 'ppm'),
      ]),
    );
    const { data, notices, seen } = await ask({ samples: ['1801-20'] });
    // Nothing is corrected: the four values are 0.000057, 0.49, 0.5, and 0.52 wt%.
    expect(data.results[0]?.measured).toMatchObject([
      { variable: 'K2O', unit: 'wt%', n_values: 4, median: 0.495, min: 0.000057, max: 0.52 },
    ]);
    const said =
      '1801-20: K2O in rock: 1 value recorded in ppm comes out over 1,000 times smaller than the 3 recorded in wt%, so a recorded unit may be wrong. All are used as recorded. rockchem_search_analyses shows each reported_unit.';
    expect(notices).toEqual([said]);
    expect(seen).toContain(said);
  });

  it('says nothing of units that agree', async () => {
    useSamples(
      madeUp('1801-20', hexId(1), [
        potassium('0.49', 'wt%'),
        potassium('0.52', 'wt%'),
        potassium('5700', 'ppm'),
      ]),
    );
    const { data, notices } = await ask({ samples: ['1801-20'] });
    expect(data.results[0]?.measured).toMatchObject([{ median: 0.52, min: 0.49, max: 0.57 }]);
    expect(notices).toEqual([]);
  });

  it('counts what could not be read, and leaves it out', async () => {
    // Recorded: an analysis that has 54,56 for SiO2. Made up: a record without an ID.
    const analysis = recordedEntry('astromat-search-comma-in-number');
    const sampleId = String(analysis.sampleId);
    useSamples({
      analyses: [analysis, { sampleId, sampleName: 'X', variables: [] }],
      profiles: [profileOf(sampleId, 'X')],
    });
    const { notices, result } = await askOne({ samples: [sampleId], limit: 100 });
    expect(result.scan).toMatchObject({ status: 'complete', analyses_read: 1, analyses_used: 1 });
    expect(result.scan?.set_aside.toSorted((a, b) => a.reason.localeCompare(b.reason))).toEqual([
      { reason: 'malformed_record', count: 1 },
      { reason: 'unreadable_number', count: 1 },
    ]);
    expect(result.measured?.map(({ variable }) => variable)).not.toContain('SiO2');
    expect(notices.toSorted()).toEqual([
      `${sampleId}: 1 record from the database could not be read and is left out.`,
      `${sampleId}: 1 value could not be read as a number and is left out.`,
    ]);
  });
});

/** Made up: a sample with one analysis of so many variables, which no vocabulary has. */
function wideSample(name: string, sampleId: string, count: number) {
  const values = Array.from({ length: count }, (_, index) =>
    rawValue(`QX${String(index).padStart(3, '0')}`, index + 0.5),
  );
  return madeUp(name, sampleId, [values]);
}

describe('pages', () => {
  it('hold 40 lines of each sample unless told otherwise', async () => {
    useSamples(ASTROMAT);
    const { data, text } = await ask({ samples: ['15555', 'Allende'], database: 'astromat' });
    const [long, short] = data.results;
    expect(long?.measured).toHaveLength(40);
    expect(long).toMatchObject({ total_variables: 67, next_offset: 40 });
    expect(short?.measured).toHaveLength(22);
    expect(short).not.toHaveProperty('next_offset');
    expect(data.next_offset).toBe(40);
    expect(text).toContain('40 of 67 lines');
    expect(text).toContain('22 of 22 lines');
  });

  it('give every line of two samples of different lengths once, from one reading', async () => {
    useSamples(ASTROMAT);
    const inputs = { samples: ['15555', 'Allende'], database: 'astromat', limit: 10 };
    const lines = new Map<string, string[]>([
      ['15555', []],
      ['Allende', []],
    ]);
    const offsets: number[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      offsets.push(offset);
      const { data, notices }: Awaited<ReturnType<typeof ask>> = await ask({ ...inputs, offset });
      for (const { input, measured = [], next_offset, total_variables = 0 } of data.results) {
        lines.get(input)?.push(...measured.map(keyOf));
        // A sample has a next page of its own only while it has lines left.
        expect(next_offset).toBe(offset + 10 < total_variables ? offset + 10 : undefined);
      }
      expect(notices.join(' ')).not.toContain('past the last');
      offset = data.next_offset;
    }
    expect(offsets).toEqual([0, 10, 20, 30, 40, 50, 60]);
    for (const [input, count] of [
      ['15555', 67],
      ['Allende', 22],
    ] as const) {
      expect(lines.get(input)).toHaveLength(count);
      expect(new Set(lines.get(input)).size).toBe(count);
    }
    expect(searches()).toHaveLength(2);
  });

  it('end with the last line, and an offset past it says so', async () => {
    useSamples(ASTROMAT);
    const last = await askOne({ samples: ['15555'], offset: 66 });
    expect(last.result.measured?.map(({ variable }) => variable)).toEqual(['MODE:QUARTZ']);
    expect(last.data).not.toHaveProperty('next_offset');
    expect(last.notices.join(' ')).not.toContain('past the last');

    const past = await askOne({ samples: ['15555'], offset: '67' });
    expect(past.result).toMatchObject({ measured: [], total_variables: 67 });
    expect(past.data).not.toHaveProperty('next_offset');
    expect(past.notices).toContain('offset 67 is past the last of 67 rows. Use a smaller offset.');
  });

  it('hold at most 500 lines, and a larger limit says so', async () => {
    useSamples(wideSample('WIDE', hexId(1), 520));
    const over = await ask({ samples: ['WIDE'], limit: 501 });
    const said = 'limit was 501, above the maximum, so 500 was used.';
    expect(over.notices).toEqual([said]);
    expect(over.seen).toContain(said);
    expect(over.data.results[0]?.measured).toHaveLength(500);
    expect(over.data).toMatchObject({ next_offset: 500 });
    const at = await ask({ samples: ['WIDE'], limit: '500', offset: 500 });
    expect(at.notices).toEqual([]);
    expect(at.data.results[0]?.measured).toHaveLength(20);
  });

  it.each([{ limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: 'all' }, { offset: -1 }])(
    'are refused with %j, before any request',
    async (page) => {
      const failure = await fail({ samples: ['WIDE'], ...page });
      expect(failure.code).toBe(InvalidParams);
      expect(failure.text).toContain(Object.keys(page)[0]);
      expect(sentTo(network)).toEqual([]);
    },
  );

  it('hold all 2,500 lines of five samples with 500 each', async () => {
    const wide = [1, 2, 3, 4, 5].map((index) => wideSample(`WIDE-${index}`, hexId(index), 500));
    useSamples({
      analyses: wide.flatMap(({ analyses }) => analyses),
      profiles: wide.flatMap(({ profiles }) => profiles),
    });
    // Not through `succeed`, which looks for each of the 27,500 values in the whole text.
    const result = await callTool(getSamples, {
      samples: wide.map(({ profiles }) => String(profiles[0]?.sampleName)),
      limit: 500,
    });
    const { results } = result.structuredContent as Samples;
    const tables = tablesOf(textOf(result)).filter((table) => 'median' in (table[0] ?? {}));
    expect(results.map(({ measured }) => measured?.length)).toEqual([500, 500, 500, 500, 500]);
    expect(tables.map((table) => table.map((row) => [row.variable, row.median]))).toEqual(
      results.map(({ measured = [] }) =>
        measured.map(({ median, variable }) => [variable, String(median)]),
      ),
    );
  });
});

describe('a sample with more analyses than one call reads', () => {
  /** Made up: two samples, one of them with 2,001 analyses. */
  const studied = (count: number): NamedSamples => ({
    analyses: [
      ...rawRecords(2_001, () => ({ sampleId: hexId(1), sampleName: 'MUCH' })),
      ...madeUp('LITTLE', hexId(2), [[rawValue('MgO', 8)]]).analyses,
    ],
    // The count comes with the first page, so it decides before the rest is read.
    count: (matching) => (matching > 1 ? count : matching),
    profiles: [profileOf(hexId(1), 'MUCH'), profileOf(hexId(2), 'LITTLE')],
  });

  it.each(['petdb', 'astromat'])('comes with its profile alone on %s', async (database) => {
    useSamples(studied(20_001));
    const { data, notices } = await ask({ samples: [hexId(1), hexId(2)], database });
    const [much, little] = data.results;
    expect(much).toMatchObject({ found: true, sample: { id: hexId(1) }, measured: [] });
    for (const field of ['scan', 'total_variables', 'next_offset']) {
      expect(much).not.toHaveProperty(field);
    }
    expect(notices).toEqual([`${hexId(1)}: ${TOO_MANY}`]);
    // The next sample is read all the same, and nothing is deferred.
    expect(little?.measured).toMatchObject([{ variable: 'MgO', median: 8 }]);
    expect(data.deferred).toEqual([]);
    expect(searches()).toHaveLength(2);
  });

  it('is read whole at the limit', async () => {
    useSamples(studied(20_000));
    const { data, notices } = await ask({ samples: [hexId(1)] });
    // The MgO values run from 7 to 7.99 by hundredths, over and over.
    expect(data.results[0]?.measured).toMatchObject([
      { variable: 'MgO', n_values: 2_001, n_analyses: 2_001, min: 7, max: 7.99 },
    ]);
    expect(data.results[0]?.scan).toMatchObject({ status: 'complete', analyses_read: 2_001 });
    expect(notices).toEqual([]);
  });
});

/** Whether a request is about Allende, the second sample of a call. */
const isAboutAllende = ({ parameters, url }: SentRequest) =>
  [parameters.q, parameters.sample, decodeURIComponent(url.pathname)].some(
    (part) => part?.includes('Allende') || part?.includes(ALLENDE),
  );

const isSearch = ({ url }: SentRequest) => url.pathname.endsWith('/search/results');

/** Checks that no request is sent once a call has ended. */
async function expectQuiet(): Promise<void> {
  const { length } = network.requests;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(network.requests).toHaveLength(length);
}

describe('a call whose time runs out', () => {
  it('gives the first sample with its profile alone, and defers the rest', async () => {
    // The profile is recorded, and no page of analyses ever comes.
    installFakeDatabase({ search: () => hangs });
    const { data, notices } = await ask({
      samples: [APOLLO_15555, 'Allende'],
      database: 'astromat',
    });
    expect(data.results).toHaveLength(1);
    const [first] = data.results;
    expect(first).toMatchObject({ input: APOLLO_15555, found: true, measured: [] });
    expect(first?.sample?.id).toBe(APOLLO_15555);
    expect(first).not.toHaveProperty('scan');
    expect(first).not.toHaveProperty('total_variables');
    expect(data.deferred).toEqual(['Allende']);
    expect(notices).toContain(`${APOLLO_15555}: ${NO_TIME}`);
    expect(notices.join(' ')).not.toContain('Too many analyses');
  });

  it('after the first sample keeps it whole, and defers the one it was reading', async () => {
    const signals: AbortSignal[] = [];
    useSamples({
      ...ASTROMAT,
      instead: (request) =>
        isAboutAllende(request) && isSearch(request) ? holds(signals) : undefined,
    });
    const { data, notices } = await ask({
      samples: ['15555', 'Allende', 'Orgueil'],
      database: 'astromat',
      limit: 100,
    });
    expect(data.results.map(({ input }) => input)).toEqual(['15555']);
    expect(data.results[0]?.measured).toHaveLength(67);
    expect(data.deferred).toEqual(['Allende', 'Orgueil']);
    expect(notices).toContain(
      'Not read in this call: Allende, Orgueil. Call again with these samples.',
    );
    expect(notices.join(' ')).not.toContain('No time was left');
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every(({ aborted }) => aborted)).toBe(true);
    await expectQuiet();
  });

  it('on PetDB is not answered from the pages read by then', async () => {
    // Made up: 2,001 analyses, and the second page never comes.
    useSamples({
      analyses: rawRecords(2_001, () => ({ sampleId: hexId(1), sampleName: 'MUCH' })),
      profiles: [profileOf(hexId(1), 'MUCH')],
      instead: ({ parameters }) => (parameters.afterKey ? hangs : undefined),
    });
    const { data, notices } = await ask({ samples: [hexId(1)] });
    expect(data.results[0]).toMatchObject({ found: true, measured: [] });
    expect(data.results[0]).not.toHaveProperty('scan');
    expect(notices).toEqual([`${hexId(1)}: ${NO_TIME}`]);
  });

  it('before any sample is found is a timeout, within the 50 seconds of a call', async () => {
    useSamples({
      ...ASTROMAT,
      instead: ({ url }) => (/lookup/.test(url.href) ? hangs : undefined),
    });
    const failure = await fail({ samples: ['15555'], database: 'astromat' });
    expect(failure.code).toBe(Timeout);
    expect(Math.max(...network.requests.map(({ at }) => at))).toBeLessThan(50_000);
    await expectQuiet();
  });
});

describe('a database that stops answering', () => {
  it.each([
    ['a server error', () => status(500)],
    ['a gateway error', () => status(503)],
    ['a broken connection', () => new Error('socket hang up')],
    ['a request for fewer requests', () => status(429, { 'retry-after': '30' })],
  ])('after the first sample, by %s, defers the rest', async (_what, answer) => {
    useSamples({
      ...ASTROMAT,
      instead: (request) => (isAboutAllende(request) ? answer() : undefined),
    });
    const { data, notices } = await ask({
      samples: ['15555', 'Allende'],
      database: 'astromat',
      limit: 100,
    });
    expect(data.results.map(({ input, measured }) => [input, measured?.length])).toEqual([
      ['15555', 67],
    ]);
    expect(data.deferred).toEqual(['Allende']);
    expect(notices).toContain('Not read in this call: Allende. Call again with these samples.');
    await expectQuiet();
  });

  it.each([
    ['a server error', () => status(500)],
    // An answer of another form is no sign that the sample is unknown.
    ['an error page', () => json('<html>')],
  ])('before it, by %s, fails the call', async (_what, answer) => {
    network = installFakeNetwork();
    network.otherwise(answer);
    const failure = await fail({ samples: ['15555'], database: 'astromat' });
    expect(failure.code).toBe(ServiceUnavailable);
    expect(network.requests.length).toBeLessThanOrEqual(2);
    await expectQuiet();
  });

  it('that is busy says when to call again', async () => {
    network = installFakeNetwork();
    network.otherwise(() => status(429, { 'retry-after': '12' }));
    const failure = await fail({ samples: ['ALV-526-6'], variables: ['MgO'] });
    expectFailure(failure, {
      code: RateLimited,
      hint: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
      reason: 'upstream_busy',
    });
    expect(failure.data).toMatchObject({ retryAfter: 12, retryable: true });
  });

  it('ends its requests when the caller goes away, even after the first sample', async () => {
    const signals: AbortSignal[] = [];
    useSamples({
      ...ASTROMAT,
      instead: (request) =>
        isAboutAllende(request) && isSearch(request) ? holds(signals) : undefined,
    });
    const failure = await fail(
      { samples: ['15555', 'Allende'], database: 'astromat' },
      leavesAfter(20_000),
    );
    expect(failure.code).toBe(RequestCancelled);
    expect(failure.text).toContain('The caller has gone.');
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(Date.now() - STARTED_AT).toBe(20_000);
    await expectQuiet();
  });
});

describe('names as people write them', () => {
  it.each([
    ['in another case', 'alv-526-6'],
    ['with spaces around it', '  ALV-526-6 '],
    ['with en dashes', 'ALV–526–6'],
    ['with no-break hyphens', 'ALV\u2011526\u20116'],
    ['with spaces for hyphens', 'ALV 526 6'],
  ])('lead to one sample %s', async (_how, name) => {
    useSamples(PETDB);
    const { data } = await ask({ samples: [name] });
    expect(data.results.map(({ found, sample }) => [found, sample?.id])).toEqual([
      [true, ALV_526_6],
    ]);
    // Strings are trimmed, and otherwise the input comes back as given.
    expect(data.results[0]?.input).toBe(name.trim());
  });

  it.each([
    ['a curly apostrophe', 'O’Neill 2217', "O'NEILL 2217"],
    ['a straight one', "O'Neill 2217", "O'NEILL 2217"],
    ['an accent in one letter', 'Réunion 2217', 'REUNION-2217'],
    ['an accent apart from its letter', 'Re\u0301union 2217', 'REUNION-2217'],
    // The names that hold the longest number are compared without punctuation and accents.
    ['no apostrophe', 'ONeill 2217', "O'NEILL 2217"],
    ['an okina', 'Lōʻihi 2217', 'LOIHI-2217'],
  ])('lead to the sample on record with %s', async (_how, name, onRecord) => {
    // Made up: no recorded lookup has a name with an apostrophe.
    useSamples({
      lookup: [lookupEntry(onRecord, hexId(1))],
      profiles: [profileOf(hexId(1), onRecord)],
    });
    const { data } = await ask({ samples: [name] });
    expect(data.results[0]?.sample?.id).toBe(hexId(1));
  });

  it('need no list for one, and may be a number', async () => {
    useSamples(ASTROMAT);
    for (const samples of ['15555', 15_555, [15_555], ['', '15555', ' ']]) {
      const { data } = await ask({ samples, database: 'astromat', variables: '', limit: '5' });
      expect(data.results.map(({ found, input }) => [input, found])).toEqual([['15555', true]]);
      expect(data.results[0]?.measured).toHaveLength(5);
    }
  });

  it('on Astromat fit in any case', async () => {
    useSamples(ASTROMAT);
    const { result } = await askOne({ samples: ['  aLLENDE '] });
    expect(result.sample?.id).toBe(ALLENDE);
  });
});

describe('an answer with everything in it', () => {
  const MARKDOWN = 'A | *b* _c_ [d](https://example.com) `e` <f>\n# 1. g';

  /** Made up from the recorded profile of ALV-526-6: each field that it lacks, in Markdown. */
  const RICH: RawRecord = {
    ...recordedEntry('petdb-samples-profile-names'),
    sampleComment: MARKDOWN,
    sampleElevationMax: -2_590.5,
    sampleGeologicAgeAge: '1.2 | 3 *Ma*',
    sampleRockTexture: '# glassy\naphyric',
    sampleExpedition: '[ALV0526]',
    tephraName: 'PUMICE | #3 *bed*',
    tephraVolcanoSource: 'BOSET & BERICHA',
    tephraVolcanoNumber: '221210',
    rootParent: 'ALV*0526*|006',
    sampleName: MARKDOWN,
    sampleNames: [{ sampleName: MARKDOWN, citationCode: 'O*NEIL* | CO, 1979' }],
    sampleGeoFeatures: [{ name: '_MAR_ | 2', type: 'SPREADING_CENTER' }],
    sampleGeologicSettings: ['- SPREADING CENTER'],
    sampleIdentifiers: [
      { identifierType: 'IGSN', identifier: 'IE[1]|2', link: 'https://example.com/a_(b)' },
      { identifierType: 'OTHER', identifier: '*7*' },
    ],
  };

  const askForAll = () => {
    const [analysis] = entriesOf('petdb-search-names-two').filter(
      ({ sampleId }) => sampleId === ALV_526_6,
    );
    useSamples({
      ...PETDB,
      analyses: [
        ...(PETDB.analyses ?? []),
        {
          ...analysis,
          batchId: hexId(8),
          citationNum: 5072,
          citationCode: 'Portner, 2025',
          citationPublicationYear: 2025,
          citationIdentifiers: [{ identifierType: 'DOI', identifier: '10.1029/2025gc012229' }],
          variables: [{ ...rawValue('U', 2, 'TE'), unit: 'ppm', displayUnit: 'ppm' }],
        },
        {
          ...analysis,
          batchId: hexId(9),
          citationNum: 90,
          citationCode: 'CHRISTIAN,1972',
          citationPublicationYear: 1972,
          citationIdentifiers: [{ identifierType: 'BIBCODE', identifier: '1973E&PSL..18..237C' }],
          variables: [
            { ...rawValue('U', 1, 'TE'), unit: 'ppm', displayUnit: 'ppm' },
            { ...rawValue('U', 5_456, 'TE'), value: '54,56', unit: 'ppm', displayUnit: 'ppm' },
            { ...rawValue('Sr87_Sr86', 0.703, 'IR'), unit: 'Not Applicable' },
          ],
        },
      ],
      profiles: [RICH],
    });
    return ask({
      samples: [ALV_526_6, 'D516-PC75L 9.5 A', 'zzqx', 'q4', 'q5', 'q|6*'],
      // One in square brackets is sent as its whole group, so they are picked from the records here.
      variables: ['U', 'Sr87_Sr86', 'OL[MODE]'],
      limit: 1,
    });
  };

  it('has all of it on both surfaces, whatever Markdown the database holds', async () => {
    const answer = await askForAll();
    const { data, notices } = answer;
    const [result] = data.results;
    expect(result?.sample).toMatchObject({
      names: [{ name: MARKDOWN, source: 'O*NEIL* | CO, 1979' }],
      comment: MARKDOWN,
      parent: 'ALV*0526*|006',
      elevation_m: { min: -2_604, max: -2_590.5 },
      identifiers: [
        { type: 'IGSN', value: 'IE[1]|2', url: 'https://example.com/a_(b)' },
        { type: 'OTHER', value: '*7*' },
      ],
    });
    const [profile = []] = tablesOf(answer.text);
    expect(profile[0]).toMatchObject({
      comment: MARKDOWN,
      geologic_age: '1.2 | 3 *Ma*',
      texture: '# glassy\naphyric',
      expedition: '[ALV0526]',
      tephra: 'PUMICE | #3 *bed*',
      volcano: 'BOSET & BERICHA',
      volcano_number: '221210',
    });
    expect(data.deferred).toEqual(['q|6*']);
    expect(notices).toEqual([
      'Not read in this call: q|6*. Call again with these samples.',
      `${ALV_526_6}: No values for OL[MODE].`,
      `${ALV_526_6}: 1 value could not be read as a number and is left out.`,
    ]);
    expect(result?.scan?.filtered_here).toEqual(['variables']);
    expect(searches()).toContainEqual([
      '/search/results',
      { sample: `id::[${ALV_526_6}]`, variables: 'TE::[U]||IR::[Sr87_Sr86]||MODE' },
    ]);
    expectBothSurfaces(getSamples, { ...answer, result: undefined as never });
  });

  it('fills every field that this tool can fill', async () => {
    const { data } = await askForAll();
    const { notices: _notices, ...answer } = data;
    const filled = new Set(filledKeys(answer));
    const declared = declaredKeys(z.toJSONSchema(getSamples.output, { io: 'output' }));
    // This tool takes no filters, and a scan that stops early gives no lines at all.
    expect(declared.filter((key) => !filled.has(key))).toEqual([
      'resolved.filters.[].filter',
      'resolved.filters.[].input',
      'resolved.filters.[].terms.[]',
      'results.[].scan.stopped_by',
    ]);
  });
});

it('is declared as the design says', () => {
  expect(getSamples.name).toBe('rockchem_get_samples');
  expect(getSamples.annotations).toEqual({
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });
  expect(getSamples.errors?.map(({ code, reason }) => [reason, code])).toEqual([
    ['limit_above_cap', ValidationError],
    ['unknown_term', NotFound],
    ['ambiguous_term', ValidationError],
    ['too_many_variables', ValidationError],
    ['upstream_busy', RateLimited],
    ['upstream_unavailable', ServiceUnavailable],
  ]);
});
