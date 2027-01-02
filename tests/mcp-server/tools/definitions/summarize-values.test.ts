/**
 * @fileoverview `rockchem_summarize_values` over recorded analyses, with the real sources: statistics
 * per sample and per analysis, reprints, every way to group, scans that stop early, units, iron, each
 * notice, each declared failure, pages, and inputs as people type them. Records are recorded ones unless
 * a test says that it made them up. The numbers expected here were worked out by hand, or from the
 * recordings with a separate reading of the design's rules. Every answer is also checked for the same
 * data on both surfaces.
 * @module tests/mcp-server/tools/definitions/summarize-values
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { declaredKeys, expectBothSurfaces, filledKeys } from '../../../helpers/both-surfaces.js';
import { textOf } from '../../../helpers/canvas.js';
import {
  type FakeDatabase,
  type FakeDatabaseOptions,
  hexId,
  installFakeDatabase,
  type RawRecord,
  rawRecords,
  rawValue,
} from '../../../helpers/fake-database.js';
import {
  type Answer,
  answerAfter,
  finish,
  hangs,
  json,
  type SentRequest,
  stalls,
  status,
} from '../../../helpers/fake-network.js';
import { installNamedSamples } from '../../../helpers/named-samples.js';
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

type Summary = z.output<typeof summarizeValues.output>;
type Statistic = Summary['statistics'][number];

const { InvalidParams, NotFound, RateLimited, RequestCancelled, ServiceUnavailable, Timeout } =
  JsonRpcErrorCode;
const { ValidationError } = JsonRpcErrorCode;

/** What the design words for this tool, where more than one test needs it. */
const OVERLAP = 'Some analyses belong to more than one group, so the groups overlap.';
const SEVERAL_SINGLES =
  'Rows with n_samples 1 are a single value with no spread, however many analyses they rest on. Set per to analysis to see the scatter.';

const STARTED_AT = Date.parse('2026-12-23T12:00:00Z');

const entriesOf = (name: string) => recorded(name).data;

/** Every analysis of the nine samples that share the name `13-2`: 30, from ten papers. */
const THIRTEEN = entriesOf('petdb-search-names-13-2');

/** The features stand for any filter. The fake database matches them all with every analysis. */
const PLACE = { features: ['East Pacific Rise'] };
const MGO = { ...PLACE, material: 'rock', variables: ['MgO'] };

/** Every whole-rock analysis of Apollo sample 15555 with MgO: 26, of which three are reprints. */
const APOLLO = entriesOf('astromat-search-apollo-15555-whole-rock');
const APOLLO_MGO = {
  database: 'astromat',
  material: 'whole_rock',
  samples: ['QNKEkXQBpybrwNsBFdy-'],
  variables: ['MgO'],
};

let database: FakeDatabase;

/** A database with nothing cached of the one before it. */
function useDatabase(options: FakeDatabaseOptions): void {
  disposeDatabaseSources();
  initDatabaseSources();
  database = installFakeDatabase(options);
}

const summarize = (input: Arguments) => succeed<Summary>(summarizeValues, input);
const fail = (input: Arguments, signal?: AbortSignal) => refuse(summarizeValues, input, signal);

/** Made up: whole-rock analyses of one sample each, with these values of MgO in wt%. */
const withMgO = (...lists: readonly (readonly number[])[]) =>
  rawRecords(lists.length, (index) => ({
    variables: lists[index]?.map((value) => rawValue('MgO', value)),
  }));

/**
 * Answers a count of the variables under filters with these, by group and code. A list of all
 * variables, which has no filter, stays the recorded one.
 */
function holding(held: Readonly<Record<string, Readonly<Record<string, number>>>>) {
  const data = Object.entries(held).map(([name, codes]) => ({
    name,
    docCount: Object.values(codes).reduce((sum, count) => sum + count, 0),
    subValues: Object.entries(codes).map(([code, docCount]) => ({ name: code, docCount })),
  }));
  return ({ parameters, url }: SentRequest): Response | undefined => {
    const { size: _size, ...filters } = parameters;
    if (!url.pathname.endsWith('/variables') || Object.keys(filters).length === 0) return;
    return json({ status: 'success', data });
  };
}

/** The rows of one variable. */
const rowsOf = ({ statistics }: Summary, variable: string) =>
  statistics.filter((row) => row.variable === variable);

/** Each group with the samples and analyses behind it, and its median. */
const groupsIn = (rows: readonly Statistic[]) =>
  rows.map(({ group, median, n_analyses, n_samples }) => [group, n_samples, n_analyses, median]);

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT });
  useDatabase({});
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('soils and parts of meteorites', () => {
  // Made up: records of Astromat with a material that PetDB doesn't have.
  const of = (...materials: readonly (readonly [type: string, name: string])[]) =>
    rawRecords(materials.length, (index) => ({
      analysisType: `${materials[index]?.[0]} Analysis`,
      analyzedMaterialName: materials[index]?.[1],
      variables: [rawValue('MgO', 10 + index)],
    }));
  const LUNAR = { database: 'astromat', sample_types: ['lunar'], variables: ['MgO'] };

  it('count soil as rock, which grouping by material tells from the rest', async () => {
    useDatabase({ analyses: of(['Rock', 'WHOLE ROCK'], ['Rock', 'SOIL'], ['Rock', 'SOIL']) });
    const together = await summarize({ ...LUNAR, material: 'rock' });
    expect(together.data.statistics).toMatchObject([{ substance: 'rock', n: 3, median: 11 }]);
    const apart = await summarize({ ...LUNAR, material: 'rock', group_by: 'material' });
    expect(groupsIn(apart.data.statistics)).toEqual([
      ['soil', 2, 2, 11.5],
      ['whole_rock', 1, 1, 10],
    ]);
  });

  it('give each part of a meteorite rows of its own', async () => {
    useDatabase({
      analyses: of(['Component', 'CHONDRULE'], ['Rock', 'MATRIX'], ['Component', 'CHONDRULE']),
    });
    const { data } = await summarize({ ...LUNAR, material: 'component' });
    const parts = data.statistics.map(({ median, n, substance }) => [substance, n, median]);
    expect(parts).toEqual([
      ['CHONDRULE', 2, 11],
      ['MATRIX', 1, 11],
    ]);
  });
});

describe('the statistics of a set', () => {
  it('per sample, rest on the median of each sample', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data, text } = await summarize(MGO);
    // The medians are 2.07, 5.97, 6.26, 7.49, 7.595 (of 7.33 and 7.86), and 45.02 (of 44.25 and 45.79).
    const expected = {
      variable: 'MgO',
      database: 'petdb',
      substance: 'rock',
      unit: 'wt%',
      per: 'sample',
      n: 6,
      n_samples: 6,
      n_analyses: 8,
      n_publications: 7,
      n_reprinted: 0,
      n_averages: 0,
      median: 6.875,
      p5: 3.045,
      p25: 6.0425,
      p75: 7.56875,
      p95: 35.66375,
      mean: 12.4008333333,
      sd: 16.1059859731,
      min: 2.07,
      max: 45.02,
      n_zero: 0,
      methods: [
        { code: 'XRF', n_analyses: 5 },
        { code: 'EMP', n_analyses: 3 },
      ],
    };
    expect(data.statistics).toEqual([expected]);
    expect(data).toMatchObject({
      total_rows: 1,
      scan: [{ status: 'complete', analyses_read: 30, analyses_used: 30, matching_approx: 30 }],
    });
    expect(data).not.toHaveProperty('next_offset');
    const [[cells = {}] = []] = tablesOf(text);
    const { methods: _methods, variable: _variable, ...numbers } = expected;
    expect(cells).toMatchObject(asCells(numbers, Object.keys(numbers)));
    expect(cells['methods (n_analyses)']).toBe('XRF (5), EMP (3)');
  });

  it('per analysis, rest on every value', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await summarize({ ...MGO, per: 'analysis' });
    expect(data.statistics).toMatchObject([
      {
        per: 'analysis',
        n: 8,
        n_samples: 6,
        n_analyses: 8,
        median: 7.41,
        p5: 3.435,
        p25: 6.1875,
        p75: 16.9575,
        p95: 45.251,
        mean: 15.8775,
        sd: 18.082148063,
        min: 2.07,
        max: 45.79,
      },
    ]);
  });

  it('hold every value, one that must be an entry error and zeros too', async () => {
    useDatabase({ analyses: withMgO([0], [0], [6], [8], [900]) });
    const { data } = await summarize(MGO);
    expect(data.statistics).toMatchObject([
      { n: 5, median: 6, mean: 182.8, min: 0, max: 900, n_zero: 2 },
    ]);
  });

  it('of several variables come in the order asked for', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data, text } = await summarize({ ...MGO, variables: ['La', 'MgO', 'SiO2'] });
    expect(data.statistics.map(({ n, unit, variable }) => [variable, unit, n])).toEqual([
      ['La', 'ppm', 3],
      ['MgO', 'wt%', 6],
      ['SiO2', 'wt%', 5],
    ]);
    // A table for each, under its name.
    expect(text.match(/^## .+$/gm)).toEqual(['## La', '## MgO', '## SiO2']);
    expect(tablesOf(text)).toHaveLength(3);
  });

  it('are apart for a rock, each mineral, and each inclusion with its host', async () => {
    const analyses = [
      ...THIRTEEN,
      ...entriesOf('petdb-search-mineral-olivine'),
      ...entriesOf('petdb-search-inclusion'),
      ...entriesOf('petdb-search-ratios-kimberlite'),
    ];
    useDatabase({ analyses });
    const { data } = await summarize({ ...MGO, material: 'any' });
    expect(data.statistics.map(({ median, n, substance }) => [substance, n, median])).toEqual([
      ['rock', 6, 6.875],
      ['OLIVINE', 3, 46.69],
      // Two samples of one grade: 19.2 and 24.26.
      ['GARNET inclusion', 2, 21.73],
      // One sample each. The first has three analyses: 8.59, 8.41, and 7.19.
      ...[
        ['GARNET inclusion in DIA', 1, 17.38],
        ['GLASS inclusion in OL', 1, 9.692],
        ['GLASS inclusion in PLAG', 1, 8.41],
        ['RUTILE inclusion in DIA', 1, 0.07],
      ],
    ]);
  });
});

describe('Apollo 15 sample 15555, whole rock, MgO', () => {
  beforeEach(() => useDatabase({ analyses: APOLLO }));

  it('per analysis, has the 23 values that are no reprints', async () => {
    const { data, text } = await summarize({ ...APOLLO_MGO, per: 'analysis' });
    const expected = {
      n: 23,
      n_samples: 1,
      n_analyses: 23,
      n_publications: 15,
      n_reprinted: 3,
      n_averages: 2,
      median: 11.3,
      p5: 11.1,
      p25: 11.16,
      p75: 11.515,
      p95: 12.748,
      mean: 11.622173913,
      sd: 1.08326927955,
      min: 10.96,
      max: 16.15,
      n_zero: 0,
    };
    expect(data.total_rows).toBe(1);
    expect(data.statistics[0]).toMatchObject(expected);
    expect(data.statistics[0]).not.toHaveProperty('standard_error');
    const [[cells = {}] = []] = tablesOf(text);
    expect(cells).toMatchObject(asCells(expected, Object.keys(expected)));
  });

  it('per sample, is one number, and says that it has no spread', async () => {
    const { data, notices } = await summarize(APOLLO_MGO);
    expect(data.statistics[0]).toMatchObject({ n: 1, n_analyses: 23, median: 11.3, per: 'sample' });
    expect(data.statistics[0]).not.toHaveProperty('sd');
    expect(notices).toContain(
      'MgO: all 23 analyses are of one sample, so this row is a single value with no spread. Set per to analysis to see the scatter.',
    );
  });
});

/*
 * In 15555 three papers print an analysis that an earlier one has, each with something of its own:
 *
 * - CHAPPELL, 1973 prints one of CHAPPELL, 1972, and adds 0.76 ppm Rb and 2 vol% albite;
 * - CUTTITTA, 1973 prints one of CHRISTIAN, 1972, and adds 4.6 ppm Ga. Rb, 1.1 ppm, is in both;
 * - NAVA, 1974 prints one of SCHNETZLER, 1972, and adds nothing that is asked for here.
 */
describe('a value that only a reprint has', () => {
  const INPUT = { ...APOLLO_MGO, per: 'analysis', variables: ['MgO', 'Rb', 'Ga', 'MODE:ALBITE'] };

  beforeEach(() => useDatabase({ analyses: APOLLO }));

  /** The one row of a variable. */
  async function rowOf(variable: string) {
    const { data } = await summarize(INPUT);
    return data.statistics.find((row) => row.variable.endsWith(variable));
  }

  it('counts with the analysis it repeats, and for the paper that prints it', async () => {
    // Of HALLIS, 2014, CUTTITTA, 1973, and CHAPPELL, 1973.
    expect(await rowOf('Ga')).toMatchObject({
      n: 3,
      n_analyses: 3,
      n_publications: 3,
      n_reprinted: 0,
      min: 2.7,
      median: 3.09,
      max: 4.6,
    });
    // Three analyses that CHAPPELL, 1973 alone prints with their minerals, one of them a reprint.
    expect(await rowOf('ALBITE')).toMatchObject({
      unit: 'vol%',
      n: 3,
      n_analyses: 3,
      n_publications: 1,
      n_reprinted: 0,
      median: 2.2,
    });
  });

  it('adds no second paper to a row that has values of its paper already', async () => {
    // HALLIS, 2014; RYDER, 2001 twice; CHRISTIAN, 1972; CHAPPELL, 1973 twice, once in a reprint.
    expect(await rowOf('Rb')).toMatchObject({
      n: 6,
      n_analyses: 6,
      n_publications: 4,
      n_reprinted: 1,
      min: 0.279,
      median: 0.93,
      max: 4,
    });
  });

  it('is in the group of the paper that prints it, and a value of both in that of the first', async () => {
    const { data } = await summarize({ ...INPUT, group_by: 'publication', limit: 100 });
    const of = (variable: string) =>
      new Map(
        data.statistics
          .filter((row) => row.variable.endsWith(variable))
          .map(({ group, max, min, n_analyses, n_publications, n_reprinted }) => [
            group,
            { max, min, n_analyses, n_publications, n_reprinted },
          ]),
      );
    const one = { n_analyses: 1, n_publications: 1, n_reprinted: 0 };
    expect(of('Ga')).toEqual(
      new Map([
        ['HALLIS,2014 (citation 7948)', { ...one, min: 3.09, max: 3.09 }],
        ['CUTTITTA,1973 (citation 109)', { ...one, min: 4.6, max: 4.6 }],
        ['CHAPPELL,1973 (citation 84)', { ...one, min: 2.7, max: 2.7 }],
      ]),
    );
    expect(of('Rb')).toEqual(
      new Map([
        ['HALLIS,2014 (citation 7948)', { ...one, min: 0.279, max: 0.279 }],
        ['RYDER,2001 (citation 549)', { ...one, n_analyses: 2, min: 3, max: 4 }],
        ['CHRISTIAN,1972 (citation 90)', { ...one, n_reprinted: 1, min: 1.1, max: 1.1 }],
        ['CHAPPELL,1973 (citation 84)', { ...one, n_analyses: 2, min: 0.54, max: 0.76 }],
      ]),
    );
    const mgo = of('MgO');
    expect(mgo.size).toBe(15);
    const reprinted = [...mgo].filter(([, row]) => row.n_reprinted > 0).map(([group]) => group);
    expect(reprinted.toSorted()).toEqual([
      'CHAPPELL,1972 (citation 7607)',
      'CHRISTIAN,1972 (citation 90)',
      'SCHNETZLER,1972 (citation 566)',
    ]);
  });

  it('is in the group of the year it was printed', async () => {
    const { data } = await summarize({ ...INPUT, group_by: 'year', limit: 100 });
    const years = (variable: string) =>
      new Map(rowsOf(data, variable).map(({ group, max, min }) => [group, [min, max]]));
    expect(years('Ga')).toEqual(
      new Map([
        ['2014', [3.09, 3.09]],
        ['1973', [2.7, 4.6]],
      ]),
    );
    expect(years('Rb')).toEqual(
      new Map([
        ['2014', [0.279, 0.279]],
        ['2001', [3, 4]],
        ['1972', [1.1, 1.1]],
        ['1973', [0.54, 0.76]],
      ]),
    );
    const early = rowsOf(data, 'MgO').filter(({ group }) => group === '1972' || group === '1973');
    // Six values of 1972, three of them printed again, and three of 1973 that are in no earlier paper.
    expect(early.map(({ group, n, n_reprinted }) => [group, n, n_reprinted])).toEqual([
      ['1972', 6, 3],
      ['1973', 3, 0],
    ]);
  });

  it('is in the group of its own method and laboratory', async () => {
    const methods = await summarize({ ...INPUT, variables: ['MgO', 'Ga'], group_by: 'method' });
    const ga = rowsOf(methods.data, 'Ga').map(({ group, median }) => [group, median]);
    expect(new Map(ga as [string, number][])).toEqual(
      new Map([
        ['ICPMS', 3.09],
        ['OES', 4.6],
        ['XRF', 2.7],
      ]),
    );
    const places = await summarize({ ...INPUT, variables: ['MgO', 'Rb'], group_by: 'laboratory' });
    // CHAPPELL, 1972 is from the Australian National University. The Rb of its reprint has no laboratory.
    const rb = rowsOf(places.data, 'Rb').map(({ group, n }) => [group, n] as const);
    expect(new Map(rb)).toEqual(
      new Map([
        [null, 3],
        ['MICHIGAN STATE UNIVERSITY', 2],
        ['OPEN UNIVERSITY', 1],
      ]),
    );
  });

  it('makes its paper a source, and nothing else does', async () => {
    const codes = ({ citation }: Summary) =>
      citation.flatMap(({ publications }) => publications.map(({ code }) => code));
    const oxide = await summarize(APOLLO_MGO);
    expect(oxide.data.citation).toMatchObject([{ publication_count: 15 }]);
    expect(codes(oxide.data)).not.toContain('CUTTITTA,1973');
    const both = await summarize({ ...APOLLO_MGO, variables: ['MgO', 'Ga'] });
    expect(both.data.citation).toMatchObject([{ publication_count: 16 }]);
    expect(codes(both.data)).toContain('CUTTITTA,1973');
  });
});

describe('groups of what the records hold', () => {
  /** Filters on a field that no test here groups by. A filter on the grouped field names the groups. */
  const INPUT = { ...MGO, features: [], authors: ['White, W. M.'] };

  beforeEach(() => useDatabase({ analyses: THIRTEEN }));

  /** The groups of MgO by a field, after a check that those with most samples come first. */
  async function groupsBy(field: string) {
    const { data, notices } = await summarize({ ...INPUT, group_by: field });
    const groups = groupsIn(data.statistics);
    const samples = groups.map(([, count]) => count as number);
    expect(samples).toEqual(samples.toSorted((a, b) => b - a));
    return { groups, notices };
  }

  /** The design leaves open which of two groups with as many samples comes first. */
  const inAnyOrder = (groups: readonly unknown[]) => expect.arrayContaining([...groups]);

  it.each([
    [
      'sample_type',
      [
        ['igneous > volcanic > mafic > BASALT', 4, 5, 6.875],
        ['igneous > plutonic > ultramafic > PERIDOTITE', 1, 2, 45.02],
        ['igneous > volcanic > mafic > THOLEIITE', 1, 1, 5.97],
      ],
    ],
    [
      'tectonic_setting',
      [
        ['SPREADING CENTER', 3, 4, 7.49],
        ['BACK-ARC BASIN', 2, 2, 4.02],
        ['INTRAPLATE CRATON', 1, 2, 45.02],
      ],
    ],
    [
      'expedition',
      [
        // The database has "nr" for the peridotite, which is no expedition.
        [null, 1, 2, 45.02],
        ['WASRNDB', 1, 1, 2.07],
        ['MOA8712', 1, 1, 7.49],
        ['KAK820316', 1, 1, 5.97],
        ['AII0107-7', 1, 1, 6.26],
        ['CYA1982', 1, 2, 7.595],
      ],
    ],
    [
      'laboratory',
      [
        // The database has "UNKNOWN" for two analyses.
        [null, 2, 2, 26.025],
        ['UNIVERSITY OF HAWAII', 2, 2, 6.73],
        ['SMITHSONIAN INSTITUTION OF WASHINGTON', 1, 1, 2.07],
        ['MCGILL UNIVERSITY', 1, 1, 44.25],
        ["INSTITUT FRANCAIS POUR L'EXPLOITATION DE LA MER", 1, 2, 7.595],
      ],
    ],
    [
      'publication',
      [
        ['WITTIG, 2008 (citation 1807)', 1, 1, 45.79],
        ['TIAN, 2008 (citation 1525)', 1, 1, 2.07],
        ['KOPYLOVA, 2000 (citation 1751)', 1, 1, 44.25],
        ['SINTON, 1999 (citation 744)', 1, 1, 7.49],
        ['SINTON, 1993 (citation 387)', 1, 1, 5.97],
        ['HUMPHRIS, 1985 (citation 91)', 1, 1, 6.26],
        ['HEKINIAN, 1989 (citation 473)', 1, 2, 7.595],
      ],
    ],
    [
      'year',
      [
        ['2008', 2, 2, 23.93],
        ['2000', 1, 1, 44.25],
        ['1999', 1, 1, 7.49],
        ['1993', 1, 1, 5.97],
        ['1989', 1, 2, 7.595],
        ['1985', 1, 1, 6.26],
      ],
    ],
  ])('%s', async (field, expected) => {
    const { groups, notices } = await groupsBy(field);
    expect(groups).toHaveLength(expected.length);
    expect(groups).toEqual(inAnyOrder(expected));
    expect(notices).not.toContain(OVERLAP);
  });

  it('feature, of which one place can have several', async () => {
    const { groups, notices } = await groupsBy('feature');
    expect(groups).toHaveLength(9);
    expect(groups.slice(0, 2)).toEqual([
      ['OCEAN > PACIFIC', 4, 5, 6.73],
      ['SPREADING_CENTER > EAST PACIFIC RISE', 2, 3, 7.5425],
    ]);
    // One peridotite, in three of the groups.
    for (const place of ['CRATON > SLAVE', 'DIATREME > JERICHO', 'COUNTRY > CANADA']) {
      expect(groups).toContainEqual([place, 1, 2, 45.02]);
    }
    expect(notices).toContain(OVERLAP);
  });

  it('method, with a sample measured by two in both, each with a value of its own', async () => {
    const { groups, notices } = await groupsBy('method');
    expect(groups).toEqual([
      ['XRF', 4, 5, 7.675],
      ['EMP', 3, 3, 5.97],
    ]);
    // Seven samples in the groups and six in all, but each value is in one group.
    expect(notices).not.toContain(OVERLAP);
    const { data } = await summarize({ ...MGO, group_by: 'method' });
    // The glass of HEKINIAN, 1989 is 7.86 by XRF and 7.33 by EMP.
    expect(data.statistics.map(({ methods }) => methods)).toEqual([
      [{ code: 'XRF', n_analyses: 5 }],
      [{ code: 'EMP', n_analyses: 3 }],
    ]);
  });

  it('material, which splits rock into its kinds', async () => {
    const { groups } = await groupsBy('material');
    expect(groups).toEqual([
      ['glass', 3, 4, 5.97],
      ['whole_rock', 2, 3, 25.64],
      [expect.stringMatching(/^unspecified/), 1, 1, 7.49],
    ]);
  });

  it('material, with a mineral in a row of its own', async () => {
    useDatabase({ analyses: [...THIRTEEN, ...entriesOf('petdb-search-mineral-olivine')] });
    const { data } = await summarize({ ...MGO, material: 'any', group_by: 'material' });
    const olivine = data.statistics.filter(({ substance }) => substance === 'OLIVINE');
    expect(olivine.map(({ median, n }) => [n, median])).toEqual([[3, 46.69]]);
    expect(data.total_rows).toBe(4);
  });

  it('sample, where samples with one name have their IDs too', async () => {
    const { groups } = await groupsBy('sample');
    const withMgO = THIRTEEN.filter(({ variables }) =>
      (variables as RawRecord[]).some(({ variable }) => variable === 'MgO'),
    );
    const ids = new Set(withMgO.map(({ sampleId }) => String(sampleId)));
    expect(groups).toHaveLength(6);
    for (const id of ids) {
      const named = groups.filter(([group]) => String(group).includes(id));
      expect(named).toHaveLength(1);
      expect(named[0]?.[0]).toContain('13-2');
    }
    expect(groups).toContainEqual([expect.stringContaining('a3698e7e'), 1, 2, 45.02]);
  });

  it('sample, by its name alone where no other has it, and by its ID where it has none', async () => {
    // Four samples of which one has no name on record.
    useDatabase({ analyses: entriesOf('petdb-search-deviations') });
    const { data } = await summarize({ ...MGO, group_by: 'sample' });
    const groups = new Map(data.statistics.map(({ group, median }) => [median, group]));
    expect(groups.get(6.3)).toBe('V30-RD8-P18');
    expect(groups.get(7.2)).toBe('V30-RD7-P1');
    expect(groups.get(5.3)).toBe('TR-89-31D-3');
    expect(groups.get(5.5)).toContain('36f36f28');
  });

  it('sample, by paper and name where it has no ID', async () => {
    useDatabase({ analyses: entriesOf('petdb-search-no-sample-id') });
    const { data } = await summarize({ ...MGO, group_by: 'sample' });
    expect(data.statistics.map(({ group }) => group).toSorted()).toEqual([
      'D524-PPC47XL- Base M',
      'D655-PPC79 250-500u 11 cm 14',
      'D655-PPC79 250-500um 17cm 10',
      'D655-PPC79 250-500um 27cm 8',
      'D878-PC58 250-500u 5 cm  1',
    ]);
  });

  it.each([
    ['sample_type', { sampleTaxons: null }],
    ['feature', { sampleGeoFeatures: null }],
    ['tectonic_setting', { sampleGeologicSettings: null }],
    ['expedition', { sampleExpedition: null }],
    ['method', {}],
    ['laboratory', {}],
    ['publication', { citationNum: null, citationCode: null }],
    ['year', { citationPublicationYear: null }],
    // A rock without a material name is unspecified rock. This is no kind of analysis at all.
    ['material', { analysisType: null, analyzedMaterialName: null }],
  ])('%s is null for records without it, and the text says so', async (field, record) => {
    useDatabase({ analyses: rawRecords(2, () => record) });
    const { data, text } = await summarize({ ...INPUT, material: 'any', group_by: field });
    expect(data.statistics).toMatchObject([{ group: null, n: 2 }]);
    expect(tablesOf(text)[0]?.map(({ group }) => group)).toEqual(['*none recorded*']);
  });

  it('a laboratory that is called "none recorded" is not one that is missing', async () => {
    // Made up.
    useDatabase({
      analyses: rawRecords(3, (index) => ({
        variables: [{ ...rawValue('MgO', 7), ...(index < 2 && { laboratory: 'none recorded' }) }],
      })),
    });
    const { data, text } = await summarize({ ...MGO, group_by: 'laboratory' });
    expect(data.statistics.map(({ group, n }) => [group, n])).toEqual([
      ['none recorded', 2],
      [null, 1],
    ]);
    const [named, missing] = tablesOf(text)[0] ?? [];
    expect(named?.group).toBe('none recorded');
    expect(missing?.group).not.toBe(named?.group);
  });

  it('names that differ in case or in spaces around them are one group', async () => {
    // Made up from the two spellings of one setting in PetDB's list.
    const settings = ['SEAMOUNT', 'Seamount', ' SEAMOUNT ', 'SEAMOUNT'];
    useDatabase({
      analyses: rawRecords(4, (index) => ({ sampleGeologicSettings: [settings[index]] })),
    });
    const { data } = await summarize({ ...MGO, group_by: 'tectonic_setting' });
    expect(data.statistics).toMatchObject([{ n: 4, n_samples: 4 }]);
    expect(data.statistics[0]?.group?.toUpperCase()).toBe('SEAMOUNT');
  });

  it('are in one order through all variables, each with the samples of its own', async () => {
    const { data } = await summarize({
      ...MGO,
      variables: ['MgO', 'La'],
      group_by: 'tectonic_setting',
    });
    expect(data.statistics.map(({ group, n, variable }) => [variable, group, n])).toEqual([
      ['MgO', 'SPREADING CENTER', 3],
      ['MgO', 'BACK-ARC BASIN', 2],
      ['MgO', 'INTRAPLATE CRATON', 1],
      // Of the two glasses from the Lau Basin, and of the basalt from the Mid-Atlantic Ridge.
      ['La', 'BACK-ARC BASIN', 2],
      ['La', 'SPREADING CENTER', 1],
    ]);
  });
});

describe('groups that the caller names', () => {
  const BORG_DOI = '10.1016/S0016-7037(99)00130-1';

  beforeEach(() => useDatabase({ analyses: THIRTEEN, other: holding({}) }));

  it('come in the order given, by the names given, and the rest last', async () => {
    const { data, notices } = await summarize({
      ...MGO,
      features: ['mid-atlantic ridge', 'East Pacific Rise'],
      group_by: 'feature',
    });
    expect(groupsIn(data.statistics)).toEqual([
      ['mid-atlantic ridge', 1, 1, 6.26],
      ['East Pacific Rise', 2, 3, 7.5425],
      // A search would not return these. The fake one returns them all.
      [null, 3, 4, 5.97],
    ]);
    // The one row of one sample rests on one analysis, so nothing in it is hidden.
    expect(notices).toEqual([expect.stringMatching(/^Whole-rock and glass/)]);
  });

  it('are one for a name that several places have', async () => {
    // Made up: one sample on the island, one filed under the country alone.
    const places = [
      { name: 'ICELAND', type: 'OCEAN_ISLAND' },
      { name: 'ICELAND', type: 'COUNTRY' },
    ];
    useDatabase({ analyses: rawRecords(2, (index) => ({ sampleGeoFeatures: [places[index]] })) });
    const { data } = await summarize({ ...MGO, features: ['Iceland'], group_by: 'feature' });
    expect(data.statistics).toMatchObject([{ group: 'Iceland', n: 2 }]);
  });

  it('are one for a kind of place, which stands for every place of it', async () => {
    const { data } = await summarize({
      ...MGO,
      features: ['spreading center'],
      group_by: 'feature',
    });
    // The basalts from the East Pacific Rise and the Mid-Atlantic Ridge.
    expect(groupsIn(data.statistics)).toEqual([
      ['spreading center', 3, 4, 7.49],
      [null, 3, 4, 5.97],
    ]);
  });

  it('are one for a whole branch, and overlap with a name inside it', async () => {
    const { data, notices } = await summarize({
      variables: ['MgO'],
      material: 'rock',
      sample_types: ['basalt', 'igneous > volcanic > mafic'],
      group_by: 'sample_type',
    });
    expect(groupsIn(data.statistics)).toEqual([
      ['basalt', 4, 5, 6.875],
      ['igneous > volcanic > mafic', 5, 6, 6.26],
      [null, 1, 2, 45.02],
    ]);
    expect(notices).toContain(OVERLAP);
  });

  it('have a notice for one without values, and no row', async () => {
    const { data, notices } = await summarize({
      ...MGO,
      features: ['Iceland', 'East Pacific Rise', 'Loihi'],
      group_by: 'feature',
    });
    expect(data.statistics.map(({ group }) => group)).toEqual(['East Pacific Rise', null]);
    expect(notices).toContain('No values for Iceland, Loihi.');
  });

  it('have a notice for one that lacks a variable another has', async () => {
    const { data, notices } = await summarize({
      ...MGO,
      variables: ['MgO', 'La'],
      features: ['Mid-Atlantic Ridge', 'East Pacific Rise'],
      group_by: 'feature',
    });
    const rows = data.statistics.map(({ group, variable }) => [variable, group]);
    expect(rows).toEqual([
      ['MgO', 'Mid-Atlantic Ridge'],
      ['MgO', 'East Pacific Rise'],
      ['MgO', null],
      ['La', 'Mid-Atlantic Ridge'],
      ['La', null],
    ]);
    const lacking = notices.filter((notice) => notice.startsWith('No values for'));
    expect(lacking).toEqual([expect.stringMatching(/^No values for .*La.*East Pacific Rise\.$/)]);
  });

  it('are the settings given', async () => {
    const { data } = await summarize({
      ...MGO,
      features: [],
      tectonic_settings: ['back-arc basin'],
      group_by: 'tectonic_setting',
    });
    expect(groupsIn(data.statistics)).toEqual([
      ['back-arc basin', 2, 2, 4.02],
      [null, 4, 6, 7.5425],
    ]);
  });

  it('are the laboratories given, by the values measured there', async () => {
    const { data } = await summarize({
      ...MGO,
      features: [],
      laboratories: ['Smithsonian Institution of Washington'],
      group_by: 'laboratory',
    });
    expect(data.statistics.map(({ group, median, n }) => [group, n, median])).toEqual([
      ['Smithsonian Institution of Washington', 1, 2.07],
    ]);
  });

  it('are the expeditions given', async () => {
    useDatabase({
      analyses: [...THIRTEEN, ...entriesOf('petdb-search-rock-two-variables')],
    });
    const { data } = await summarize({
      ...MGO,
      features: [],
      expeditions: ['wfl2011'],
      group_by: 'expedition',
    });
    expect(groupsIn(data.statistics)).toEqual([
      // 7.7, 7.75, 7.84, and 8.2.
      ['wfl2011', 4, 4, 7.795],
      [null, 6, 8, 6.875],
    ]);
  });

  it('are the samples given, whatever name their records have', async () => {
    const [jericho, rise] = ['a3698e7e', 'fd6d4407'].map((start) =>
      String(THIRTEEN.find(({ sampleId }) => String(sampleId).startsWith(start))?.sampleId),
    );
    const profile = recordedEntry('petdb-samples-profile');
    const profiles = [jericho, rise].map((sampleId) => ({ ...profile, sampleId }));
    installNamedSamples({ analyses: THIRTEEN, profiles });
    const { data } = await summarize({
      variables: ['MgO'],
      material: 'rock',
      samples: [rise, jericho],
      group_by: 'sample',
    });
    expect(groupsIn(data.statistics)).toEqual([
      [rise, 1, 2, 7.595],
      [jericho, 1, 2, 45.02],
    ]);
  });

  it('are one sample with all its splits', async () => {
    installNamedSamples({
      analyses: APOLLO,
      lookup: entriesOf('astromat-samples-lookup-match'),
    });
    const { data } = await summarize({ ...APOLLO_MGO, samples: [' 15555 '], group_by: 'sample' });
    expect(groupsIn(data.statistics)).toEqual([['15555', 1, 23, 11.3]]);
  });

  it('are one paper, though the database has it under two numbers', async () => {
    // Made up analyses of BORG, 1999, which Astromat lists as citations 54 and 7886 with one DOI.
    const analyses = rawRecords(4, (index) => ({ citationNum: index < 2 ? 54 : 7_886 }));
    useDatabase({
      analyses: ({ citation }) =>
        analyses.filter(({ citationNum }) => citation?.includes(`citationNum::[${citationNum}]`)),
    });
    const { data } = await summarize({
      database: 'astromat',
      variables: ['MgO'],
      material: 'whole_rock',
      publication: BORG_DOI,
      group_by: 'publication',
    });
    expect(data.statistics).toMatchObject([{ group: BORG_DOI, n: 4, n_publications: 2 }]);
    expect(database.searches()).toHaveLength(1);
  });

  it('do not come from a filter on another field', async () => {
    const { data } = await summarize({
      ...MGO,
      features: ['East Pacific Rise'],
      group_by: 'tectonic_setting',
    });
    expect(data.statistics.map(({ group }) => group)).toEqual([
      'SPREADING CENTER',
      'BACK-ARC BASIN',
      'INTRAPLATE CRATON',
    ]);
  });

  it('are the kinds and years on record for a material and a range of years', async () => {
    const rock = await summarize({ ...MGO, group_by: 'material', year_from: 1_990 });
    // Without the whole rock of 1985 and the glass of 1989.
    expect(groupsIn(rock.data.statistics)).toEqual([
      ['glass', 2, 2, 4.02],
      [expect.stringMatching(/^unspecified/), 1, 1, 7.49],
      ['whole_rock', 1, 2, 45.02],
    ]);
    const years = await summarize({ ...MGO, group_by: 'year', year_from: 1_999, year_to: 2_004 });
    expect(years.data.statistics.map(({ group }) => group).toSorted()).toEqual(['1999', '2000']);
  });
});

describe('a scan that reads part of the matches', () => {
  it('up to the maximum, says so and gives a standard error', async () => {
    // Made up. 2, 4, 4, and 10 have a mean of 5 and squares of 9, 1, 1, and 25 around it.
    useDatabase({ analyses: withMgO([2], [4], [4], [10], [500]), other: holding({}) });
    const { data, notices, text } = await summarize({ ...MGO, max_analyses: 4 });
    expect(data.scan).toMatchObject([
      {
        status: 'sampled',
        stopped_by: 'max_analyses',
        analyses_read: 4,
        analyses_used: 4,
        matching_approx: 5,
      },
    ]);
    expect(data.statistics).toMatchObject([
      { n: 4, median: 4, mean: 5, sd: 3.46410161514, standard_error: 1.73205080757 },
    ]);
    expect(tablesOf(text)[0]?.[0]?.standard_error).toBe('1.73205080757');
    expect(notices).toEqual([
      'Read 4 of about 5 matching analyses. The figures are estimates from that sample; standard_error is given for each row with n above 1.',
    ]);
  });

  it('has no standard error for a row of one number', async () => {
    useDatabase({ analyses: withMgO([2], [4]), other: holding({}) });
    const { data } = await summarize({ ...MGO, max_analyses: 1 });
    expect(data.scan).toMatchObject([{ status: 'sampled' }]);
    expect(data.statistics[0]).not.toHaveProperty('sd');
    expect(data.statistics[0]).not.toHaveProperty('standard_error');
  });

  it('is complete when the maximum is the number of matches', async () => {
    useDatabase({ analyses: withMgO([2], [4], [4], [10]), other: holding({}) });
    const { data, notices } = await summarize({ ...MGO, max_analyses: 4 });
    expect(data.scan).toMatchObject([{ status: 'complete', analyses_read: 4 }]);
    expect(data.scan[0]).not.toHaveProperty('stopped_by');
    expect(data.statistics[0]).not.toHaveProperty('standard_error');
    expect(notices).toEqual([]);
  });

  it.each<[string, NonNullable<FakeDatabaseOptions['search']>, readonly string[]]>([
    // A call has 50 s, and a page starts only with time left for one half as slow again.
    ['a first page that leaves no time for the next', (page) => answerAfter(25_000, page), []],
    // Waiting on a hanging second page spends the whole 50 s budget, leaving no time to count other_forms.
    [
      'a second page that never comes',
      (page, index) => (index === 0 ? page : hangs),
      ['Other recorded forms of these variables could not be counted under these filters.'],
    ],
  ])('ends with what it has at %s', async (_when, search, extraNotices) => {
    // Made up: 7.00 to 7.99, twenty times each.
    useDatabase({ analyses: rawRecords(2_001), other: holding({}), search });
    const { data, notices } = await summarize(MGO);
    expect(data.scan).toMatchObject([
      { status: 'sampled', stopped_by: 'time', analyses_read: 2_000, matching_approx: 2_001 },
    ]);
    const [row] = data.statistics;
    expect(row).toMatchObject({ n: 2_000, median: 7.495, mean: 7.495 });
    // The squares around the mean add up to 166.65.
    expect(row?.sd).toBeCloseTo(Math.sqrt(166.65 / 1_999), 10);
    expect(row?.standard_error).toBeCloseTo(Math.sqrt(166.65 / 1_999 / 2_000), 10);
    expect(notices).toEqual([
      'Read 2000 of about 2001 matching analyses. The figures are estimates from that sample; standard_error is given for each row with n above 1.',
      ...extraNotices,
    ]);
  });

  it('serves a maximum above 20,000 as 20,000, and says so', async () => {
    useDatabase({ analyses: withMgO([7]), other: holding({}) });
    const above = await summarize({ ...MGO, max_analyses: 50_000 });
    expect(above.notices).toEqual([
      'max_analyses was 50000, above the maximum, so 20000 was used.',
    ]);
    const at = await summarize({ ...MGO, max_analyses: 20_000 });
    expect(at.notices).toEqual([]);
  });
});

/** Made up: one value in a unit of its own, as the database converts and shows it. */
const valueIn = (variable: string, value: number, unit: string, group = 'MAJ'): RawRecord => ({
  ...rawValue(variable, value, group),
  unit,
  displayUnit: unit,
});

/** Made up: one analysis of a sample of its own for each value. */
const recordsOf = (values: readonly RawRecord[]) =>
  rawRecords(values.length, (index) => ({ variables: [values[index]] }));

describe('units', () => {
  it('that are one size apart make one row, oxides in wt% and elements in ppm', async () => {
    useDatabase({
      analyses: recordsOf([
        valueIn('MgO', 8, 'wt%'),
        valueIn('MgO', 90_000, 'ppm'),
        valueIn('MgO', 100, 'mg/g'),
        valueIn('Ni', 0.02, 'wt%', 'TE'),
        valueIn('Ni', 150, 'ppm', 'TE'),
        valueIn('Ni', 100_000, 'ppb', 'TE'),
      ]),
    });
    const { data } = await summarize({ ...MGO, variables: ['MgO', 'Ni'] });
    expect(data.statistics).toMatchObject([
      { variable: 'MgO', unit: 'wt%', n: 3, min: 8, median: 9, max: 10 },
      { variable: 'Ni', unit: 'ppm', n: 3, min: 100, median: 150, max: 200 },
    ]);
  });

  it('of time make one row in Ma', async () => {
    useDatabase({
      analyses: recordsOf([
        valueIn('AGE', 1.2, 'Ga', 'AGE'),
        valueIn('AGE', 1_100, 'Ma', 'AGE'),
        valueIn('AGE', 900_000, 'ka', 'AGE'),
      ]),
    });
    const { data } = await summarize({ ...MGO, variables: ['AGE'] });
    expect(data.statistics).toMatchObject([
      { unit: 'Ma', n: 3, min: 900, median: 1_100, max: 1_200 },
    ]);
  });

  it('that nothing converts each have a row, most numbers first', async () => {
    useDatabase({
      analyses: recordsOf([
        valueIn('La', 3, 'ng', 'REE'),
        valueIn('La', 5, 'ppm', 'REE'),
        valueIn('La', 7, 'ppm', 'REE'),
      ]),
      other: holding({}),
    });
    const { data, notices, text } = await summarize({ ...MGO, variables: ['La'] });
    expect(data.statistics.map(({ median, n, unit }) => [unit, n, median])).toEqual([
      ['ppm', 2, 6],
      ['ng', 1, 3],
    ]);
    expect(tablesOf(text)[0]?.map(({ median, unit }) => [unit, median])).toEqual([
      ['ppm', '6'],
      ['ng', '3'],
    ]);
    expect(notices).toEqual([
      'These have values in units that cannot be converted to each other, shown as separate rows: La.',
    ]);
  });

  it('of one delta value stay three', async () => {
    useDatabase({
      analyses: recordsOf([
        valueIn('DELTA_O18', 5.1, 'per mil', 'IS'),
        valueIn('DELTA_O18', 5.2, 'vs SMOW', 'IS'),
        valueIn('DELTA_O18', 5.3, 'Not Applicable', 'IS'),
      ]),
    });
    const { data } = await summarize({ ...MGO, variables: ['d18O'] });
    const rows = new Map(data.statistics.map(({ median, unit }) => [unit, median]));
    expect(rows).toEqual(
      new Map([
        ['per mil', 5.1],
        ['vs SMOW', 5.2],
        ['unitless', 5.3],
      ]),
    );
  });
});

describe('iron', () => {
  const FORMS =
    'Iron is recorded in several forms that are not interchangeable. iron_forms lists the others.';
  const UNCOUNTED =
    'Iron is recorded in several forms that are not interchangeable: FeO, FeOT, Fe2O3, Fe2O3T, Fe, and FeTOT. The others were not counted here.';
  const IRON = { ...MGO, variables: ['FeO'] };
  const HELD = { MAJ: { FeO: 100, FeOT: 500, Fe2O3: 20, MgO: 900, FeCO3: 4 } };

  /** What was asked about variables under filters, which no list of names is. */
  const counts = () =>
    sentTo(database.network).filter(
      ([route, filters]) => route === '/vocabularies/variables' && Object.keys(filters).length > 0,
    );

  it('has a row for each form that was asked for, and none is converted', async () => {
    useDatabase({ analyses: THIRTEEN, other: holding(HELD) });
    const { data } = await summarize({ ...MGO, variables: ['FeO', 'FeOT'] });
    expect(data.statistics.map(({ median, n, variable }) => [variable, n, median])).toEqual([
      // 5.13, and 7.88 of 8.2, 7.88, and 5.95.
      ['FeO', 2, 6.505],
      // 8.36, 9.69 of 9.67 and 9.71, 11.86, and 13.99.
      ['FeOT', 4, 10.775],
    ]);
  });

  it('lists the other forms with their counts, after one more request', async () => {
    useDatabase({ analyses: THIRTEEN, other: holding(HELD) });
    const { data, notices, text } = await summarize(IRON);
    expect(data.iron_forms).toHaveLength(2);
    expect(data.iron_forms).toEqual(
      expect.arrayContaining([
        { variable: 'FeOT', approx_values: 500 },
        { variable: 'Fe2O3', approx_values: 20 },
      ]),
    );
    expect(notices).toEqual([FORMS]);
    for (const said of ['FeOT', '500', 'Fe2O3', '20']) expect(text).toContain(said);
    // The same filters, without the variable.
    expect(counts()).toEqual([
      [
        '/vocabularies/variables',
        { analysisTypes: 'rock', geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]' },
      ],
    ]);
  });

  it.each([
    ['years', { year_from: 1_990, year_to: 2_020 }, { publicationYears: '1990||2020' }],
    // The count goes without variables, so one that can't scope a count is no obstacle.
    ['a variable whose code has brackets', { variables: ['FeO', 'OL[MODE]'] }, {}],
  ])('is counted under %s', async (_name, input, sent) => {
    useDatabase({ analyses: THIRTEEN, other: holding(HELD) });
    const { data, notices } = await summarize({ ...IRON, ...input });
    expect(data.iron_forms).toHaveLength(2);
    expect(notices).toContain(FORMS);
    expect(counts()).toMatchObject([['/vocabularies/variables', sent]]);
    expect(counts()[0]?.[1]).not.toHaveProperty('variables');
  });

  it('adds up a form that the database files in two groups', async () => {
    useDatabase({
      analyses: withMgO([7]).map((record) => ({ ...record, variables: [rawValue('FeO', 9)] })),
      other: holding({ MAJ: { Fe: 30, FeO: 1 }, TE: { Fe: 12 } }),
    });
    const { data } = await summarize({
      database: 'astromat',
      material: 'whole_rock',
      sample_types: ['CI chondrite'],
      variables: ['FeO'],
    });
    expect(data.iron_forms).toEqual([{ variable: 'Fe', approx_values: 42 }]);
  });

  it('is listed when the form asked for has no values', async () => {
    useDatabase({ other: holding({ MAJ: { FeOT: 40 } }) });
    const { data, notices } = await summarize(IRON);
    expect(data).toMatchObject({
      statistics: [],
      iron_forms: [{ variable: 'FeOT', approx_values: 40 }],
    });
    expect(notices).toEqual([expect.stringMatching(/^These filters match data, but none/), FORMS]);
  });

  it('has an empty list, and no notice to look there, when there is no other form', async () => {
    useDatabase({ analyses: THIRTEEN, other: holding({ MAJ: { FeO: 100, MgO: 900 } }) });
    const { data, notices } = await summarize(IRON);
    expect(data.iron_forms).toEqual([]);
    expect(notices).not.toContain(FORMS);
    expect(notices).not.toContain(UNCOUNTED);
  });

  it('keeps the median but omits an incomplete iron count on cold and warm reads', async () => {
    useDatabase({
      analyses: THIRTEEN,
      other: ({ parameters, url }) => {
        if (!url.pathname.endsWith('/variables') || !parameters.geoFeatures) return;
        return json({
          status: 'success',
          data: [
            {
              name: 'MAJ',
              docCount: 25,
              subValues: [
                { name: 'FeOT', docCount: 20 },
                { name: 'Fe2O3', docCount: 'bad' },
              ],
            },
          ],
        });
      },
    });
    for (const offset of [0, 1]) {
      const { data, notices, text } = await summarize({ ...IRON, offset });
      if (!offset) expect(data.statistics[0]?.median).toBe(6.505);
      expect(data).not.toHaveProperty('iron_forms');
      expect(notices).toContain(UNCOUNTED);
      expect(text).toContain(UNCOUNTED);
    }
  });

  it('is not counted for a non-pairable variable', async () => {
    useDatabase({ analyses: THIRTEEN, other: holding(HELD) });
    const { data, notices, text } = await summarize({ ...MGO, variables: ['Sr87_Sr86'] });
    expect(data).not.toHaveProperty('iron_forms');
    expect(data).not.toHaveProperty('other_forms');
    for (const notice of notices) expect(notice).not.toContain('Iron');
    expect(text.toLowerCase()).not.toContain('iron');
    expect(counts()).toEqual([]);
  });

  it('is counted for the box around a circle, and says so', async () => {
    useDatabase({
      analyses: rawRecords(1, () => ({
        sampleGeometry: { coordinates: [-105, 0] },
        variables: [rawValue('FeO', 9)],
      })),
      other: holding(HELD),
    });
    const near = { latitude: 0, longitude: -105, radius_km: 50 };
    const { data, notices } = await summarize({ ...IRON, near });
    expect(data.iron_forms).toHaveLength(2);
    expect(notices).toEqual([
      FORMS,
      expect.stringContaining("Counts cover the area's bounding box."),
    ]);
    const { near: _near, ...elsewhere } = { ...IRON, near };
    expect((await summarize(elsewhere)).notices).toEqual([FORMS]);
  });

  it('is counted at every longitude for a box that reaches latitude 70, and says so', async () => {
    const places = [
      [167, -77.5],
      [-126, -77],
    ];
    useDatabase({
      analyses: rawRecords(2, (index) => ({
        sampleGeometry: { coordinates: places[index] },
        variables: [rawValue('FeO', 9 + index)],
      })),
      other: holding(HELD),
    });
    const bbox = { west: 165, south: -79, east: 170, north: -77 };
    const { data, notices } = await summarize({ ...IRON, bbox });
    // The database returned both analyses, and one is in the box.
    expect(data.scan[0]).toMatchObject({ analyses_used: 1, filtered_here: ['bbox'] });
    expect(data.statistics[0]).toMatchObject({ median: 9, n: 1 });
    expect(notices).toEqual([
      FORMS,
      'iron_forms: Counts go beyond the area, because the database counts every longitude for an area that reaches latitude 70 north or south.',
    ]);
  });

  it.each([
    ['is down', () => status(503)],
    ['asks for fewer requests', () => status(429, { 'retry-after': '20' })],
    ['does not answer', () => hangs],
  ])('is left uncounted when the database %s, and the statistics stand', async (_how, answer) => {
    useDatabase({
      analyses: THIRTEEN,
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? answer() : undefined,
    });
    const { data, notices } = await summarize(IRON);
    expect(data.statistics).toMatchObject([{ variable: 'FeO', n: 2, median: 6.505 }]);
    expect(data).not.toHaveProperty('iron_forms');
    expect(notices).toEqual([UNCOUNTED]);
  });
});

describe('notices', () => {
  /** The notices of a call, with no extra forms in the scoped vocabulary unless the test asks for them. */
  async function said(input: Arguments, analyses: readonly unknown[]) {
    useDatabase({ analyses, other: holding({}) });
    return (await summarize(input)).notices;
  }

  it('none when nothing calls for one', async () => {
    await expect(said(MGO, withMgO([7], [8], [0.08]))).resolves.toEqual([]);
  });

  it('the material was filled in', async () => {
    const DEFAULTED =
      'Covers rock analyses only (whole rock and glass; on Astromat also soil). Set material to mineral, inclusion, or another value for the rest.';
    const { material: _material, ...input } = MGO;
    await expect(said(input, withMgO([7]))).resolves.toEqual([DEFAULTED]);
    await expect(said({ ...input, material: ' ' }, withMgO([7]))).resolves.toEqual([DEFAULTED]);
    await expect(said({ ...input, minerals: ['olivine'] }, withMgO([7]))).resolves.toEqual([]);
  });

  it('a name on record says more than the one given', async () => {
    await expect(said({ ...MGO, features: ['mid-ocean ridge'] }, withMgO([7]))).resolves.toEqual([
      'features "mid-ocean ridge" was read as SPREADING_CENTER > ARCTIC MID-OCEAN RIDGES, the only name on record that fits. The result covers that name alone.',
    ]);
  });

  it('parts of a meteorite are left out of its rock', async () => {
    const input = { database: 'astromat', sample_types: ['CI chondrite'], variables: ['La'] };
    const CI = entriesOf('astromat-search-rock-ci');
    const LEFT_OUT =
      'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.';
    await expect(said({ ...input, material: 'rock' }, CI)).resolves.toContain(LEFT_OUT);
    await expect(said(input, CI)).resolves.toContain(LEFT_OUT);
    await expect(said({ ...input, material: 'whole_rock' }, CI)).resolves.not.toContain(LEFT_OUT);
    await expect(said(MGO, withMgO([7]))).resolves.not.toContain(LEFT_OUT);
  });

  it('whole rock and glass are in one set', async () => {
    const COMBINED =
      'Whole-rock and glass analyses are combined. Use group_by material to separate them.';
    const of = (...materials: readonly string[]) =>
      rawRecords(materials.length, (index) => ({ analyzedMaterialName: materials[index] }));
    const both = of('WHOLE ROCK', 'GLASS');
    await expect(said(MGO, both)).resolves.toEqual([COMBINED]);
    await expect(said({ ...MGO, group_by: 'year' }, both)).resolves.toEqual([COMBINED]);
    await expect(said({ ...MGO, group_by: 'material' }, both)).resolves.toEqual([]);
    await expect(said(MGO, of('GLASS', 'GLASS'))).resolves.toEqual([]);
    // The glass has another variable.
    const [rock, glass] = both;
    const apart = [rock, { ...glass, variables: [rawValue('SiO2', 50)] }];
    await expect(said(MGO, apart)).resolves.toEqual([]);
    // Both were asked for, and still no row has both materials.
    const oxides = { ...MGO, variables: ['MgO', 'SiO2'] };
    await expect(said(oxides, apart)).resolves.toEqual([]);
    const byYear = [
      { ...rock, citationPublicationYear: 1990 },
      { ...glass, citationPublicationYear: 2000 },
    ];
    await expect(said({ ...MGO, group_by: 'year' }, byYear)).resolves.toEqual([]);
  });

  it('one sample is behind the only row of a variable', async () => {
    const one = (variable: string, analyses: number) =>
      `${variable}: all ${analyses} analyses are of one sample, so this row is a single value with no spread. Set per to analysis to see the scatter.`;
    const record = { sampleId: 'a'.repeat(32) };
    const pair = [7, 8].map((value, index) => ({
      ...rawRecords(2)[index],
      ...record,
      variables: [rawValue('MgO', value), rawValue('SiO2', 40 + value)],
    }));
    const input = { ...MGO, variables: ['MgO', 'SiO2'] };
    await expect(said(input, pair)).resolves.toEqual([one('MgO', 2), one('SiO2', 2)]);
    await expect(said({ ...input, per: 'analysis' }, pair)).resolves.toEqual([]);
    // One analysis has no scatter to see.
    await expect(said(MGO, pair.slice(0, 1))).resolves.toEqual([]);
    await expect(said(MGO, [...pair, ...withMgO([7], [8], [9]).slice(2)])).resolves.toEqual([]);
  });

  it('one sample is behind one of several rows', async () => {
    const input = { ...MGO, group_by: 'tectonic_setting' };
    // The peridotite from Jericho has two analyses, and its setting to itself.
    await expect(said(input, THIRTEEN)).resolves.toContain(SEVERAL_SINGLES);
    await expect(said({ ...input, per: 'analysis' }, THIRTEEN)).resolves.not.toContain(
      SEVERAL_SINGLES,
    );
    // Here every row has one sample, and every sample one analysis.
    const once = said({ ...MGO, group_by: 'sample' }, withMgO([7], [8]));
    await expect(once).resolves.toEqual([]);
  });

  it('one sample is behind the only row of a page, not of the variable', async () => {
    // Made up: two samples with two analyses each, so not all of MgO is from one.
    const analyses = rawRecords(4, (index) => ({ sampleId: hexId(index < 2 ? 7 : 8) }));
    const input = { ...MGO, group_by: 'sample' };
    await expect(said(input, analyses)).resolves.toEqual([SEVERAL_SINGLES]);
    await expect(said({ ...input, limit: 1 }, analyses)).resolves.toEqual([SEVERAL_SINGLES]);
  });

  it('reprints, averages, and a calculated value, as recorded for Apollo 15555', async () => {
    await expect(said({ ...APOLLO_MGO, per: 'analysis' }, APOLLO)).resolves.toEqual([
      "3 analyses repeat an earlier paper's analysis of the same sample and were counted once. rockchem_search_analyses still lists them.",
      '2 of the analyses are recorded as averages, which may summarize others counted here.',
      // Klaver, 2021: a composition corrected for lost olivine.
      'Some values are calculated, not measured (method CALC): 1 of MgO.',
    ]);
  });

  it('a variable has no values', async () => {
    await expect(said({ ...MGO, variables: ['MgO', 'La', 'Ni'] }, withMgO([7]))).resolves.toEqual([
      'No values for La, Ni.',
    ]);
  });

  it('analyses have no sample ID', async () => {
    const analyses = entriesOf('petdb-search-no-sample-id');
    await expect(said({ ...MGO, material: 'glass' }, analyses)).resolves.toEqual([
      '5 analyses have no sample ID and were each treated by paper and sample name.',
    ]);
  });

  it('values are zero', async () => {
    await expect(said(MGO, withMgO([0], [0], [6], [7], [8]))).resolves.toEqual([
      'Some values are zero, which may mean "not detected": 2 of MgO.',
    ]);
  });

  it('values are calculated', async () => {
    // Klaver, 2021 gives 15555 a composition corrected for lost olivine, beside the measured ones.
    const calculated = { ...rawValue('MgO', 16.15), methodCode: 'CALC' };
    const analyses = recordsOf([calculated, { ...rawValue('MgO', 11.3), methodCode: 'XRF' }]);
    await expect(said(MGO, analyses)).resolves.toEqual([
      'Some values are calculated, not measured (method CALC): 1 of MgO.',
    ]);
  });

  it('several variables have one thing to say, once', async () => {
    const analyses = rawRecords(2, (index) => ({
      variables: [rawValue('MgO', 0), rawValue('SiO2', index), rawValue('CaO', 9)],
    }));
    const input = { ...MGO, variables: ['MgO', 'SiO2', 'CaO'] };
    await expect(said(input, analyses)).resolves.toEqual([
      'Some values are zero, which may mean "not detected": 2 of MgO, 1 of SiO2.',
    ]);
  });

  it('the largest is over 100 times the median, and not when it is 100 times', async () => {
    const FAR =
      'Prefer the median to the mean for MgO: the largest value is over 100 times the median.';
    await expect(said(MGO, withMgO([0.05], [0.05], [5.1]))).resolves.toEqual([FAR]);
    await expect(said(MGO, withMgO([0.05], [0.05], [5]))).resolves.toEqual([]);
    // Nothing is a multiple of a median of zero.
    await expect(said(MGO, withMgO([0], [0], [5]))).resolves.not.toContain(FAR);
  });

  it('values exceed 100 wt%, in either unit, and not at 100', async () => {
    await expect(said(MGO, withMgO([100], [101], [250]))).resolves.toEqual([
      'Some values exceed 100 wt%, which no composition can. They are recorded that way and are included: 2 of MgO.',
    ]);
    const nickel = [900_000, 1_000_000, 1_200_000, 1_300_000];
    await expect(
      said(
        { ...MGO, variables: ['Ni'] },
        recordsOf(nickel.map((value) => valueIn('Ni', value, 'ppm', 'TE'))),
      ),
    ).resolves.toEqual([
      'Some values exceed 100 wt%, which no composition can. They are recorded that way and are included: 2 of Ni.',
    ]);
  });

  it('one analysis has several values, unless they are equal', async () => {
    await expect(said(MGO, withMgO([7, 8], [6, 9], [5, 5], [7]))).resolves.toEqual([
      'Some analyses record more than one value of a variable without saying how they differ: 2 for MgO.',
    ]);
  });

  it('a recorded unit is probably wrong', async () => {
    // Made up after the K2O of Lōʻihi, which one paper has as 0.57 ppm and others as wt%.
    const potash = (wrong: number) =>
      recordsOf(
        Array.from({ length: 5 }, (_, index) =>
          index < wrong ? valueIn('K2O', 0.57, 'ppm') : valueIn('K2O', 0.49, 'wt%'),
        ),
      );
    const input = { ...MGO, variables: ['K2O'] };
    await expect(said(input, potash(2))).resolves.toEqual([
      'K2O in rock: 2 values recorded in ppm come out over 1,000 times smaller than the 3 recorded in wt%, so a recorded unit may be wrong. All are used as recorded. rockchem_search_analyses shows each reported_unit.',
    ]);
    await expect(said(input, potash(0))).resolves.toEqual([]);
    // They are used as recorded: 0.000057 twice, and 0.49 three times.
    useDatabase({ analyses: potash(2) });
    const { data } = await summarize(input);
    expect(data.statistics).toMatchObject([{ n: 5, min: 0.000057, median: 0.49, max: 0.49 }]);
  });

  it('values and records could not be read', async () => {
    const comma = { ...rawValue('MgO', 5_456), value: '54,56' };
    // Two of 30 are few enough to be odd records, and no sign that the API has changed.
    const analyses = rawRecords(30, (index) => {
      if (index < 2) return { variables: [comma] };
      if (index === 2) return { variables: 'none' };
      return index === 3 ? { batchId: null } : {};
    });
    useDatabase({ analyses, other: holding({}) });
    const { data, notices } = await summarize(MGO);
    expect(notices).toEqual([
      '2 values could not be read as numbers and are left out.',
      '2 records from the database could not be read and are left out.',
    ]);
    expect(data.statistics).toMatchObject([{ n: 26 }]);
    expect(data.scan[0]?.set_aside).toEqual(
      expect.arrayContaining([
        { reason: 'unreadable_number', count: 2 },
        { reason: 'malformed_record', count: 2 },
      ]),
    );
  });

  it('no value could be read at all', async () => {
    const comma = { ...rawValue('MgO', 5_456), value: '54,56' };
    useDatabase({ analyses: rawRecords(2, () => ({ variables: [comma] })), other: holding({}) });
    const { data, notices } = await summarize(MGO);
    expect(data).toMatchObject({ statistics: [], total_rows: 0 });
    expect(notices).toEqual([
      'No values for MgO.',
      '2 values could not be read as numbers and are left out.',
    ]);
  });
});

describe('an empty result', () => {
  const INPUT = { ...MGO, sample_types: ['harzburgite'] };

  /** Answers a count of variables under filters with this many values of MgO. */
  const countsOf =
    (count: (filters: Readonly<Record<string, string>>) => number) => (request: SentRequest) => {
      const values = count(request.parameters);
      return holding(values > 0 ? { MAJ: { MgO: values } } : {})(request);
    };

  it('names the filter whose removal leaves most', async () => {
    useDatabase({
      other: countsOf(({ geoFeatures, taxons }) => {
        if (geoFeatures && taxons) return 0;
        return taxons ? 40 : 90_000;
      }),
    });
    const { data, notices } = await summarize(INPUT);
    expect(data).toMatchObject({
      statistics: [],
      total_rows: 0,
      scan: [{ status: 'empty', analyses_read: 0, analyses_used: 0 }],
      citation: [{ publications: [], publication_count: 0 }],
    });
    expect(notices).toEqual([
      'No analyses match all filters together. sample_types is the most restrictive; remove it, or call rockchem_list_terms with field variables, the other filters, and material rock to see what exists.',
    ]);
  });

  it.each(['variables', 'features', 'sample_types'])(
    'does not rank filters on an incomplete count without %s',
    async (omitted) => {
      useDatabase({
        other: (request) => {
          const { geoFeatures, taxons } = request.parameters;
          if (!request.url.pathname.endsWith('/variables') || !(geoFeatures || taxons)) return;
          const gone = !geoFeatures ? 'features' : !taxons ? 'sample_types' : 'variables';
          if (gone !== omitted) return countsOf(() => (gone === 'variables' ? 0 : 40))(request);
          return json({
            status: 'success',
            data: [
              {
                name: 'MAJ',
                docCount: 90_000,
                subValues: [
                  { name: 'FeO', docCount: 1 },
                  { name: 'MgO', docCount: 'bad' },
                ],
              },
            ],
          });
        },
      });
      for (const offset of [0, 1]) {
        const { data, notices, seen } = await summarize({ ...INPUT, offset });
        expect(data).toMatchObject({ statistics: [], total_rows: 0, scan: [{ analyses_read: 0 }] });
        expect(notices).toContain(
          'No analyses match all filters together. Remove one, or call rockchem_list_terms with field variables and fewer filters to see what exists.',
        );
        expect(seen).not.toContain('most restrictive');
      }
    },
  );

  it('says when it is the variables that are missing', async () => {
    useDatabase({ other: countsOf(() => 1_200) });
    const { notices } = await summarize({ ...INPUT, variables: ['Os', 'Ir'] });
    expect(notices).toEqual([
      'These filters match data, but none for Os, Ir. rockchem_list_terms with field variables, the same filters, and material rock lists what was measured.',
    ]);
  });

  it('says when it is the years that leave nothing', async () => {
    useDatabase({
      analyses: withMgO([7], [8]),
      // Nothing under the years, whatever else is left out.
      other: countsOf(({ publicationYears }) => (publicationYears === undefined ? 1_200 : 0)),
    });
    const { data, notices } = await summarize({ ...MGO, year_from: 1_970, year_to: 1_980 });
    expect(data.scan).toMatchObject([
      { status: 'empty', analyses_read: 0, analyses_used: 0, filtered_here: [] },
    ]);
    expect(notices).toEqual([
      expect.stringMatching(
        /^No analyses match all filters together\. The publication year is the most restrictive; remove it,/,
      ),
    ]);
  });

  it('says when only part was read, and none of that passed', async () => {
    useDatabase({ analyses: withMgO([7], [8], [9]), other: holding({}) });
    // None of the records has coordinates.
    const { features: _features, ...anywhere } = MGO;
    const { data, notices } = await summarize({
      ...anywhere,
      max_analyses: 2,
      near: { latitude: 0, longitude: 0, radius_km: 10 },
    });
    expect(data.scan).toMatchObject([{ status: 'sampled', analyses_used: 0 }]);
    expect(notices).toEqual([
      expect.stringMatching(
        /^Read 2 of about 3 analyses, and none passed .+, which can only be checked after reading\. Others may, so add a filter that narrows the search and call again\.$/,
      ),
    ]);
  });

  it('has the general text when nothing can be counted', async () => {
    useDatabase({
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? status(503) : undefined,
    });
    const { data, notices } = await summarize(INPUT);
    expect(data.statistics).toEqual([]);
    expect(notices).toEqual([
      'No analyses match all filters together. Remove one, or call rockchem_list_terms with field variables and fewer filters to see what exists.',
      'Other recorded forms of these variables could not be counted under these filters.',
    ]);
  });
});

describe('both surfaces', () => {
  /** Made up: seven analyses around latitude 0, longitude 0, and one far away. */
  function ridgeRecord(index: number): RawRecord {
    const place = index < 4 ? 'JUAN DE FUCA' : 'ICELAND';
    const feature = { name: place, type: index < 4 ? 'SPREADING_CENTER' : 'COUNTRY' };
    return {
      citationCode: `PAPER${index % 2}, 2000`,
      citationIdentifiers:
        index % 2 === 0
          ? [{ identifierType: 'DOI', identifier: '10.1000/0' }]
          : [{ identifierType: 'BIBCODE', identifier: '2000JGR...105.1234P' }],
      citationNum: index % 2,
      sampleGeoFeatures: index === 5 ? null : [feature],
      sampleGeometry: { coordinates: index === 6 ? [40, 40] : [0, 0] },
      variables: [
        { ...rawValue('FeO', 8 + index), methodCode: 'EMP' },
        // Text that isn't a number, which is set aside.
        ...(index === 0 ? [{ ...rawValue('MgO', 1), value: '<0.1' }] : [rawValue('MgO', index)]),
      ],
    };
  }

  it('hold every field of an answer that fills them all', async () => {
    const analyses: RawRecord[] = rawRecords(12, ridgeRecord);
    // Made up: no analysis ID, so it can't be read.
    analyses.splice(3, 0, { ...rawRecords(1)[0], batchId: null });
    useDatabase({ analyses });
    const answer = await summarize({
      features: ['Juan de Fuca', 'Iceland'],
      group_by: 'feature',
      limit: 3,
      max_analyses: 8,
      near: { latitude: 0, longitude: 0, radius_km: 100 },
      variables: ['FeO', 'MgO'],
    });
    const declared = declaredKeys(z.toJSONSchema(summarizeValues.output));
    expect(declared.filter((key) => !filledKeys(answer.data).includes(key))).toEqual([]);
    expect(answer.data.statistics.map(({ group }) => group)).toContain(null);
    expectBothSurfaces(summarizeValues, answer);
  });

  it('hold a sparse answer, and an empty one', async () => {
    useDatabase({ analyses: rawRecords(1, () => ({ citationNum: null })), other: holding({}) });
    const filters = { features: 'Loihi', material: 'whole_rock', variables: 'MgO' };
    const sparse = await summarize(filters);
    // The record names no paper.
    expect(sparse.data.statistics).toMatchObject([{ n_analyses: 1, n_publications: 0 }]);
    expect(sparse.data.statistics[0]).not.toHaveProperty('sd');
    expect(sparse.data.statistics[0]).not.toHaveProperty('group');
    expect(sparse.data.notices).toBeUndefined();
    expectBothSurfaces(summarizeValues, sparse);

    useDatabase({ other: holding({}) });
    const empty = await summarize({ ...filters, variables: 'TiO2' });
    expect(empty.data).toMatchObject({
      statistics: [],
      total_rows: 0,
      scan: [{ status: 'empty' }],
    });
    expect(empty.notices).toHaveLength(1);
    expectBothSurfaces(summarizeValues, empty);
  });

  it('keep a name from the database that is Markdown', async () => {
    const laboratory = 'A | B *x* [y](z)\n# 1 `c`';
    useDatabase({
      analyses: rawRecords(2, () => ({ variables: [{ ...rawValue('MgO', 7), laboratory }] })),
    });
    const { data, text } = await summarize({
      features: 'Loihi',
      group_by: 'laboratory',
      variables: 'MgO',
    });
    expect(data.statistics.map(({ group }) => group)).toEqual([laboratory]);
    expect(tablesOf(text)[0]?.map(({ group }) => group)).toEqual([laboratory]);
  });

  it.each([
    ['feature', { sampleGeoFeatures: [{ name: '*A* | [b](c)', type: '# D_E' }] }],
    ['tectonic_setting', { sampleGeologicSettings: ['1. `RIFT` | <b>x</b>'] }],
    ['expedition', { sampleExpedition: '_LEG_ | 2 & 3' }],
    ['sample', { sampleName: '~~7|8~~\\' }],
    ['publication', { citationCode: 'O*NEIL* | CO, 1979', citationNum: 9 }],
  ])('keep Markdown in the name of a %s', async (field, record) => {
    useDatabase({ analyses: rawRecords(1, () => record) });
    const input = { ...MGO, features: [], authors: ['White, W. M.'], group_by: field };
    const { data, text } = await summarize(input);
    const [group] = data.statistics.map((row) => row.group);
    const [written] = Object.values(record).flat();
    const name = typeof written === 'object' ? `${written.type} > ${written.name}` : written;
    expect(group).toContain(name);
    expect(tablesOf(text)[0]?.map((cells) => cells.group)).toEqual([group]);
  });
});

describe('pages', () => {
  /** Made up: as many samples, each a group of its own, S000 and so on. */
  const samples = (count: number) =>
    rawRecords(count, (index) => ({ sampleName: `S${String(index).padStart(3, '0')}` }));
  const INPUT = { ...MGO, group_by: 'sample' };

  it.each([
    [{}, 25, 25],
    [{ limit: 1 }, 1, 1],
    [{ limit: 59 }, 59, 59],
    [{ limit: 60 }, 60, undefined],
    [{ limit: 1_000 }, 60, undefined],
    [{ limit: 10, offset: 50 }, 10, undefined],
    [{ limit: 10, offset: 55 }, 5, undefined],
  ])('of %j hold %i of 60 rows, with the next at %s', async (page, rows, next) => {
    useDatabase({ analyses: samples(60), other: holding({}) });
    const { data, notices, text } = await summarize({ ...INPUT, ...page });
    expect(data.statistics).toHaveLength(rows);
    expect(data.total_rows).toBe(60);
    expect(data.next_offset).toBe(next);
    expect(text.includes('next_offset')).toBe(next !== undefined);
    expect(notices).toEqual([]);
  });

  it('hold every row once from the first to the last, all from one search', async () => {
    useDatabase({ analyses: samples(60), other: holding({}) });
    const groups: unknown[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const { data }: { data: Summary } = await summarize({ ...INPUT, limit: 17, offset });
      groups.push(...data.statistics.map(({ group }) => group));
      offset = data.next_offset;
    }
    expect(groups).toHaveLength(60);
    expect(new Set(groups)).toEqual(new Set(samples(60).map(({ sampleName }) => sampleName)));
    expect(database.searches()).toHaveLength(1);
  });

  it('hold 1,000 rows when more are asked for, and a notice says so', async () => {
    useDatabase({ analyses: samples(1_001), other: holding({}) });
    // Read directly: a search of the text for each of 20,000 numbers takes too long.
    const result = await callTool(summarizeValues, { ...INPUT, limit: 5_000 });
    const data = result.structuredContent as Summary & { notices: string[] };
    expect(data.statistics).toHaveLength(1_000);
    expect(data).toMatchObject({ total_rows: 1_001, next_offset: 1_000 });
    expect(data.notices).toEqual(['limit was 5000, above the maximum, so 1000 was used.']);
    const [rows = []] = tablesOf(textOf(result));
    expect(rows.map(({ group }) => group)).toEqual(data.statistics.map(({ group }) => group));
    expect(textOf(result)).toContain('limit was 5000');
  });

  it.each([60, 9_000])('are empty from offset %i of 60, and say so', async (offset) => {
    useDatabase({ analyses: samples(60), other: holding({}) });
    const { data, notices } = await summarize({ ...INPUT, offset });
    expect(data).toMatchObject({ statistics: [], total_rows: 60 });
    expect(data).not.toHaveProperty('next_offset');
    expect(notices).toEqual([
      `offset ${offset} is past the last of 60 rows. Use a smaller offset.`,
    ]);
  });

  it.each([
    ['limit', 0],
    ['limit', -5],
    ['limit', 2.5],
    ['offset', -1],
    ['offset', 0.5],
    ['max_analyses', 0],
    ['max_analyses', -10],
  ])('refuse %s %d by name, and send nothing', async (field, value) => {
    const failure = await fail({ ...INPUT, [field]: value });
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain(field);
    expect(database.network.requests).toEqual([]);
  });
});

describe('what is sent', () => {
  it('is one search with the filters given, after the names are looked up', async () => {
    useDatabase({ analyses: THIRTEEN });
    await summarize({ ...MGO, tectonic_settings: ['spreading center'], variables: ['MgO', 'La'] });
    const requests = sentTo(database.network);
    const searches = requests.filter(([route]) => route === '/search/results');
    expect(searches).toEqual([
      [
        '/search/results',
        {
          analysisTypes: 'rock',
          geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]',
          tectonicSettings: expect.stringContaining('SPREADING CENTER'),
          variables: 'MAJ::[MgO]||REE::[La]',
        },
      ],
    ]);
    // Whole lists of names asked for once each, plus at most 1 scoped variable lookup for other_forms.
    const lists = requests.filter(([route]) => route !== '/search/results');
    const whole = lists.filter(([, filters]) => Object.keys(filters).length === 0);
    const scoped = lists.filter(([, filters]) => Object.keys(filters).length > 0);
    for (const [route] of whole) expect(route).toMatch(/^\/vocabularies\//);
    expect(new Set(whole.map(([route]) => route)).size).toBe(whole.length);
    expect(scoped).toHaveLength(1);
    expect(scoped[0]?.[0]).toBe('/vocabularies/variables');
  });

  it('is nothing more to group, to page, or to count values', async () => {
    useDatabase({ analyses: THIRTEEN });
    await summarize(MGO);
    const { length } = database.network.requests;
    const again = [
      { per: 'analysis' },
      { group_by: 'publication' },
      { group_by: 'publication', limit: 2, offset: 4 },
      { group_by: 'feature', per: 'analysis' },
    ];
    for (const input of again) await summarize({ ...MGO, ...input });
    expect(database.network.requests).toHaveLength(length);
  });

  it('is the range of years, so that only analyses of those years are read', async () => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await summarize({ ...MGO, year_from: 1_999, year_to: 2_008 });
    // SINTON, 1999, KOPYLOVA, 2000, TIAN, 2008, and WITTIG, 2008 have 7.49, 44.25, 2.07, and 45.79.
    expect(data.statistics).toMatchObject([{ n: 3, n_analyses: 4, median: 7.49 }]);
    expect(data.scan).toMatchObject([
      { analyses_read: 17, filtered_here: [], matching_approx: 17, status: 'complete' },
    ]);
    expect(database.searches()).toMatchObject([{ publicationYears: '1999||2008' }]);
  });
});

describe('inputs as clients send them', () => {
  const INPUT = { ...PLACE, variables: ['MgO'] };

  /** What was made of the input: the filters in use, and what the search was asked for. */
  async function understood(input: Arguments) {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await summarize(input);
    const [search = {}] = database.searches();
    return { data, filters: data.resolved.filters, search };
  }

  it('blanks are unset', async () => {
    const { data, filters, search } = await understood({
      ...INPUT,
      database: '',
      sample_types: [],
      features: ['', 'East Pacific Rise', '  '],
      tectonic_settings: '',
      material: '',
      minerals: [''],
      components: [],
      samples: [' '],
      bbox: '',
      near: '',
      polygon: [],
      expeditions: '',
      authors: [''],
      laboratories: ' ',
      publication: ' ',
      year_from: '',
      year_to: '',
      group_by: ' ',
      per: '',
      max_analyses: '',
      limit: '',
      offset: '',
    });
    expect(filters.map(({ filter }) => filter)).toEqual(['features']);
    expect(data.statistics).toMatchObject([{ per: 'sample', n: 6 }]);
    expect(data.statistics[0]).not.toHaveProperty('group');
    expect(search).toEqual({
      analysisTypes: 'rock',
      geoFeatures: 'SPREADING_CENTER::[EAST PACIFIC RISE]',
      size: '2000',
      variables: 'MAJ::[MgO]',
    });
  });

  it('a value in another type has the one meaning it can have', async () => {
    const { data, search } = await understood({
      features: 'East Pacific Rise',
      variables: 'MgO, SiO2',
      limit: '1',
      offset: '1',
      max_analyses: '30',
    });
    expect(search.variables).toBe('MAJ::[MgO]||MAJ::[SiO2]');
    expect(data.statistics.map(({ variable }) => variable)).toEqual(['SiO2']);
    expect(data.total_rows).toBe(2);
  });

  it.each([
    ['rock_types', 'harzburgite', 'sample_types'],
    ['taxons', 'harzburgite', 'sample_types'],
    ['places', 'Iceland', 'features'],
    ['locations', 'Iceland', 'features'],
    ['doi', '10.1029/JB086iB10p09469', 'publication'],
  ])('%s is the filter %s', async (alias, value, filter) => {
    const { filters } = await understood({ variables: ['MgO'], [alias]: value });
    expect(filters.map((echo) => [echo.filter, echo.input])).toEqual([[filter, value]]);
  });

  it.each([
    ['another case', { features: ['east pacific rise'] }, 'geoFeatures', 'EAST PACIFIC RISE'],
    ['extra spaces', { features: ['  East   Pacific Rise '] }, 'geoFeatures', 'EAST PACIFIC RISE'],
    ['an en dash', { features: ['Mid–Atlantic Ridge'] }, 'geoFeatures', 'MID-ATLANTIC RIDGE'],
    ['its accent composed', { features: ['Camag\u00fcey'] }, 'geoFeatures', 'CAMAGÜEY'],
    ['its accent apart', { features: ['Camagu\u0308ey'] }, 'geoFeatures', 'CAMAGÜEY'],
    ['no accent', { features: ['Camaguey'] }, 'geoFeatures', 'CAMAGÜEY'],
    [
      'a curly apostrophe',
      { database: 'astromat', authors: ['O’Hara, M. J.'] },
      'authors',
      "o'hara, M. J.",
    ],
    ['a plural', { sample_types: ['harzburgites'] }, 'taxons', 'HARZBURGITE'],
    ['a path', { sample_types: ['igneous > volcanic > mafic'] }, 'taxons', 'mafic::[]'],
  ])('a name is found when it is written with %s', async (_how, input, parameter, name) => {
    const { search } = await understood({ ...input, variables: ['MgO'] });
    expect(search[parameter]).toContain(name);
  });

  it.each([
    ['tectonic_setting', 'tectonic_settings', 'back–arc  Basin', 4.02],
    ['feature', 'features', 'mid–Atlantic ridge', 6.26],
    ['sample_type', 'sample_types', ' Tholeiites', 5.97],
    ['laboratory', 'laboratories', 'Institut français pour l’exploitation de la mer', 7.595],
  ])('a %s is a group under the name as typed', async (field, filter, typed, median) => {
    useDatabase({ analyses: THIRTEEN });
    const { data } = await summarize({
      variables: ['MgO'],
      material: 'rock',
      [filter]: [typed],
      group_by: field,
    });
    expect(data.statistics[0]).toMatchObject({ group: typed.trim(), median });
    expect(data.statistics.slice(1).map(({ group }) => group)).toEqual(
      field === 'laboratory' ? [] : [null],
    );
  });

  it.each([
    ['87Sr/86Sr', 'IR::[Sr87_Sr86]', 'Sr87_Sr86'],
    ['⁸⁷Sr/⁸⁶Sr', 'IR::[Sr87_Sr86]', 'Sr87_Sr86'],
    ['εNd', 'IR::[E_Nd]', 'E_Nd'],
    ['total iron as FeO', 'MAJ::[FeOT]', 'FeOT'],
    ['mgo', 'MAJ::[MgO]', 'MgO'],
    [' MAJ:MgO ', 'MAJ::[MgO]', 'MgO'],
    ['magnesium oxide', 'MAJ::[MgO]', 'MgO'],
  ])('the variable %s is read as %s', async (input, sent, code) => {
    const { data, search } = await understood({ ...INPUT, variables: [input] });
    expect(search.variables).toBe(sent);
    expect(data.resolved.variables.map((variable) => variable.code)).toEqual([code]);
  });

  it('one variable written in several ways has one row', async () => {
    const { data } = await understood({
      ...INPUT,
      variables: ['MgO', 'mgo', 'MAJ:MgO', 'magnesium oxide'],
    });
    expect(data.statistics).toMatchObject([{ variable: 'MgO', n: 6, n_analyses: 8 }]);
  });

  it('a code in brackets is picked here from the analyses with any of its group', async () => {
    const { data, search } = await understood({ ...INPUT, variables: ['OL[MODE]', 'MgO'] });
    expect(search).toHaveProperty('variables', 'MODE||MAJ::[MgO]');
    expect(data.scan).toMatchObject([
      { analyses_read: 30, analyses_used: 9, matching_approx: 30, filtered_here: ['variables'] },
    ]);
    expect(data.statistics.map(({ median, n, variable }) => [variable, n, median])).toEqual([
      ['OL[MODE]', 1, 74.6],
      ['MgO', 6, 6.875],
    ]);
  });

  it.each([
    ['no variable', { ...INPUT, variables: [] }, 'variables'],
    ['blank variables', { ...INPUT, variables: [' '] }, 'variables'],
    ['no variables at all', { ...PLACE }, 'variables'],
    ['21 variables', { ...INPUT, variables: Array(21).fill('MgO') }, 'variables'],
    ['a field that nothing is grouped by', { ...INPUT, group_by: 'grain' }, 'group_by'],
    ['another unit of rows', { ...INPUT, per: 'paper' }, 'per'],
  ])('%s is refused by name, and nothing is sent', async (_what, input, field) => {
    const failure = await fail(input);
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain(field);
    expect(database.network.requests).toEqual([]);
  });
});

describe('failures', () => {
  const BOX = { west: -110, south: -10, east: -100, north: 10 };
  const NEAR = { latitude: 0, longitude: -105, radius_km: 50 };
  const UNSUPPORTED =
    'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.';
  const CONFLICTING = 'Keep one of the inputs this error names and call this tool again.';
  const INVALID_AREA =
    'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.';

  it.each([
    ['variables alone', {}],
    ['blanks and a material', { features: ['', ' '], samples: [], material: 'glass' }],
    ['years', { year_from: 2_000, year_to: 2_010 }],
    ['a database', { database: 'astromat' }],
    ['a field to group by', { group_by: 'feature' }],
  ])('no_filter for %s, and nothing is sent', async (_what, input) => {
    expectFailure(await fail({ variables: ['MgO'], ...input }), {
      code: ValidationError,
      reason: 'no_filter',
      hint: 'Add at least one of sample_types, features, tectonic_settings, samples, minerals, components, an area, expeditions, authors, laboratories, methods, or publication. rockchem_list_terms lists the names each one accepts.',
    });
    expect(database.network.requests).toEqual([]);
  });

  const LUNAR = { variables: ['MgO'], database: 'astromat' };
  const PLACED = { ...PLACE, variables: ['MgO'] };
  it.each([
    ['unsupported_filter', { ...PLACED, components: ['chondrule'] }, UNSUPPORTED, /components/],
    ['unsupported_filter', { ...LUNAR, bbox: BOX }, UNSUPPORTED, /bbox/],
    [
      'unsupported_filter',
      { ...LUNAR, tectonic_settings: ['seamount'] },
      UNSUPPORTED,
      /tectonic_settings/,
    ],
    ['conflicting_filters', { ...PLACED, bbox: BOX, near: NEAR }, CONFLICTING, /bbox.*near/],
    [
      'conflicting_filters',
      { ...PLACED, minerals: ['olivine'], material: 'glass' },
      CONFLICTING,
      /minerals.*glass/,
    ],
    [
      'conflicting_filters',
      { ...PLACED, year_from: 2_010, year_to: 2_000 },
      CONFLICTING,
      /year_from.*year_to/,
    ],
    ['invalid_area', { ...PLACED, bbox: { ...BOX, south: 20 } }, INVALID_AREA, /south/],
    [
      'invalid_area',
      {
        ...PLACED,
        polygon: [
          [0, 80],
          [120, 80],
          [-120, 80],
        ],
      },
      INVALID_AREA,
      /pole/,
    ],
  ])('%s from the input alone, %j', async (reason, input, hint, named) => {
    const failure = await fail(input);
    expectFailure(failure, { code: ValidationError, reason, hint });
    expect(failure.message).toMatch(named);
    expect(database.network.requests).toEqual([]);
  });

  it.each([
    [
      'a sample type',
      { sample_types: ['hartzburgite'] },
      'HARZBURGITE',
      'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
    ],
    [
      'a place among known ones',
      { features: ['Iceland', 'Icelund'] },
      'ICELAND',
      'Call rockchem_list_terms with field features and part of the name as query, or leave features out and set near or bbox to the coordinates of the place. Lunar samples and meteorites need database astromat.',
    ],
    [
      'a variable',
      { ...PLACE, variables: ['MgO', 'Mgg'] },
      'Mg',
      'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
    ],
  ])('unknown_term for %s, with the nearest names', async (_what, input, nearest, hint) => {
    const failure = await fail({ ...MGO, features: [], ...input });
    expectFailure(failure, { code: NotFound, reason: 'unknown_term', hint });
    expect(failure.data.candidates).toContainEqual(expect.objectContaining({ term: nearest }));
    expect(failure.text).toContain(nearest);
    expect(database.searches()).toEqual([]);
  });

  it('unknown_term for a paper and for a sample, each with a hint of its own', async () => {
    const paper = await fail({ variables: ['MgO'], publication: '10.1234/nothing' });
    expectFailure(paper, {
      code: NotFound,
      reason: 'unknown_term',
      hint: 'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.',
    });
    installNamedSamples({});
    const sample = await fail({ variables: ['MgO'], samples: ['zzqx'] });
    expectFailure(sample, {
      code: NotFound,
      reason: 'unknown_term',
      hint: 'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
    });
    expect(sample.message).toContain('zzqx');
  });

  it('ambiguous_term for a mineral, with its candidates', async () => {
    const failure = await fail({ ...PLACED, minerals: ['chlor'] });
    expectFailure(failure, {
      code: ValidationError,
      reason: 'ambiguous_term',
      hint: 'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
    });
    const { candidates } = failure.data as unknown as { candidates: { term: string }[] };
    expect(candidates.length).toBeGreaterThan(1);
    for (const { term } of candidates) expect(failure.text).toContain(term);
    expect(database.searches()).toEqual([]);
  });

  it('too_many_variables for 41, and not for 40', async () => {
    // 14 lanthanides and 10 oxides, with 16 more.
    const elements = 'Ni Cr V Sc Co Cu Zn Ga Rb Sr Y Zr Nb Ba Hf Ta'.split(' ');
    const variables = ['REE', 'major oxides', ...elements];
    useDatabase({ analyses: THIRTEEN });
    const failure = await fail({ ...PLACE, variables: [...variables, 'Th'] });
    expectFailure(failure, {
      code: ValidationError,
      reason: 'too_many_variables',
      hint: 'Request fewer variables, or split them across several calls to this tool.',
    });
    expect(failure.message).toContain('41');
    expect(database.searches()).toEqual([]);
    const { data } = await summarize({ ...PLACE, variables, limit: 100 });
    expect(data.resolved.variables).toHaveLength(40);
  });

  const TOO_BROAD = {
    code: ValidationError,
    reason: 'too_broad',
    hint: 'Narrow with a more specific sample_types, samples, or material. rockchem_list_terms with field sample_types lists narrower types: pass your other filters, and the type you gave as query.',
  };

  it.each([
    [12_000, true],
    [90_000, false],
  ])(
    'too_broad on Astromat for %i analyses, read no further than the count',
    async (matching, enough) => {
      useDatabase({ analyses: rawRecords(2_001), count: () => matching });
      const failure = await fail({ ...LUNAR, sample_types: ['LUNAR'] });
      expectFailure(failure, TOO_BROAD);
      expect(failure.message).toContain(String(matching));
      expect(failure.message.includes('Set max_analyses to 20000 to read them all.')).toBe(enough);
      expect(database.searches()).toHaveLength(1);
    },
  );

  it('too_broad on Astromat when time runs out, since the part read is one end of the list', async () => {
    useDatabase({
      analyses: rawRecords(2_001),
      search: (page, index) => (index === 0 ? answerAfter(25_000, page) : page),
    });
    const failure = await fail({ ...LUNAR, sample_types: ['LUNAR'] });
    expectFailure(failure, TOO_BROAD);
    expect(failure.data.out_of_time).toBe(true);
  });

  it('upstream_busy with the wait, when the database asks for fewer requests', async () => {
    useDatabase({ search: () => status(429, { 'retry-after': '12' }) });
    const failure = await fail(MGO);
    expectFailure(failure, {
      code: RateLimited,
      reason: 'upstream_busy',
      hint: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
    });
    expect(failure.data).toMatchObject({ retryAfter: 12, retryable: true });
  });

  it('upstream_busy when others fill the queue, and the calls ahead of it still get answers', async () => {
    useDatabase({ analyses: rawRecords(1) });
    await summarize(MGO);
    // Requests start a second apart, and none waits more than 30 s for its turn.
    const years = Array.from({ length: 34 }, (_, index) => 1_960 + index);
    const { value: results = [] } = await finish(() =>
      Promise.all(
        years.map((year) =>
          runToolContract(summarizeValues, { ...MGO, year_from: year, year_to: year } as never),
        ),
      ),
    );
    const failed = results.filter(({ isError }) => isError);
    expect(failed.length).toBeGreaterThan(0);
    expect(results.length - failed.length).toBeGreaterThanOrEqual(30);
    for (const result of failed) {
      const { error } = result.structuredContent as {
        error: { code: number; data: { reason: string; retryAfter: number } };
      };
      expect(error).toMatchObject({ code: RateLimited, data: { reason: 'upstream_busy' } });
      expect(error.data.retryAfter).toBeGreaterThan(0);
      expect(textOf(result)).toContain(`${error.data.retryAfter} seconds`);
    }
  });

  it.each<[string, () => Answer, number]>([
    ['a server error', () => status(500), ServiceUnavailable],
    ['no answer', () => hangs, Timeout],
    ['a body that stops', () => stalls, Timeout],
    ['an error page', () => json('<html>'), ServiceUnavailable],
  ])(
    '%s fails the call, is no empty result, and starts nothing more',
    async (_what, answer, code) => {
      useDatabase({ search: () => answer() });
      const failure = await fail(MGO);
      expect(failure.code).toBe(code);
      const { length } = database.network.requests;
      await vi.advanceTimersByTimeAsync(600_000);
      expect(database.network.requests).toHaveLength(length);
      if (code === Timeout) expect(database.network.requests.at(-1)?.signal.aborted).toBe(true);
    },
  );

  it('a second page that finds the database down fails the call, rather than a sample', async () => {
    useDatabase({
      analyses: rawRecords(2_001),
      search: (page, index) => (index === 0 ? page : status(503)),
    });
    expect((await fail(MGO)).code).toBe(ServiceUnavailable);
  });

  it('a call cancelled while analyses are read ends then, with nothing left running', async () => {
    const signals: AbortSignal[] = [];
    useDatabase({ search: () => holds(signals) });
    const failure = await fail(MGO, leavesAfter(8_000));
    expect(failure.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(Date.now() - STARTED_AT).toBe(8_000);
    const { length } = database.network.requests;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(database.network.requests).toHaveLength(length);
  });

  it('a call cancelled while iron is counted is cancelled too, not answered without the count', async () => {
    const signals: AbortSignal[] = [];
    useDatabase({
      analyses: THIRTEEN,
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? holds(signals) : undefined,
    });
    const failure = await fail({ ...MGO, variables: ['FeO'] }, leavesAfter(9_000));
    expect(failure.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });
});

describe('PetDB comma laboratory with iron variables', () => {
  it('filters locally and emits ironUncounted instead of crashing countOtherIron', async () => {
    const COMMA_LAB = 'CEREGE, Université Aix-Marseille III';
    useDatabase({
      analyses: [
        ...rawRecords(2, (index) => ({
          batchId: hexId(index + 1),
          sampleId: hexId(index + 100),
          variables: [{ ...rawValue('FeO', 8.5 + index), laboratory: COMMA_LAB }],
        })),
        ...rawRecords(1, () => ({
          batchId: hexId(3),
          sampleId: hexId(103),
          variables: [{ ...rawValue('FeO', 15), laboratory: 'OTHER LAB' }],
        })),
      ],
    });
    const { data, notices, text } = await summarize({
      ...PLACE,
      material: 'rock',
      variables: ['FeO'],
      laboratories: [COMMA_LAB],
    });
    expect(data.scan[0]?.filtered_here).toEqual(['laboratories']);
    expect(data.statistics).toHaveLength(1);
    expect(data.statistics[0]?.n_analyses).toBe(2);
    expect(data.iron_forms).toBeUndefined();
    expect(notices).toContain(
      'Iron is recorded in several forms that are not interchangeable: FeO, FeOT, Fe2O3, Fe2O3T, Fe, and FeTOT. The others were not counted here.',
    );
    expect(text).toContain('laboratories');
    expect(database.searches()[0]?.laboratories).toBeUndefined();
  });
});

describe('methods filter (#9)', () => {
  it('filters PetDB values to TIMS, preserves group_by method, and checks both surfaces', async () => {
    const icelandTims = recorded('petdb-search-iceland-tims').data;
    useDatabase({
      analyses: icelandTims,
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/citations')
          ? json({
              status: 'success',
              data:
                parameters.analysisTypes === 'rock'
                  ? [
                      {
                        citationId: 'c1',
                        citationNum: 4954,
                        citationCode: 'PETERS, 2025',
                        citationTitle: 'TIMS Paper',
                        citationPublicationYear: 2_025,
                        citationIdentifiers: [],
                        citationAuthors: [],
                        methods: [
                          {
                            methodCode: 'TIMS',
                            methodName: 'THERMAL IONIZATION MASS SPECTROMETRY',
                          },
                        ],
                      },
                    ]
                  : [],
            })
          : undefined,
    });
    const answer = await summarize({
      features: ['Iceland'],
      variables: ['Th'],
      methods: ['TIMS'],
      group_by: 'method',
    });
    expect(database.searches()[0]?.methods).toBe('THERMAL IONIZATION MASS SPECTROMETRY');
    expect(answer.data.scan[0]?.filtered_here).toEqual(['methods']);
    expect(answer.data.statistics).toHaveLength(1);
    expect(answer.data.statistics[0]).toMatchObject({
      variable: 'Th',
      group: 'TIMS',
      n_analyses: 1,
      methods: [{ code: 'TIMS', n_analyses: 1 }],
    });
    expectBothSurfaces(summarizeValues, answer);
  });

  it('filters Astromat methods locally and emits ironUncounted for iron variables', async () => {
    const australia = recorded('astromat-search-australia-methods').data;
    useDatabase({ analyses: australia });
    const answer = await summarize({
      database: 'astromat',
      features: ['Australia'],
      material: 'any',
      variables: ['FeO'],
      methods: ['EMP'],
    });
    expect(database.searches()[0]?.methods).toBeUndefined();
    expect(answer.data.scan[0]?.filtered_here).toEqual(['methods']);
    expect(answer.data.statistics.length).toBeGreaterThan(0);
    expect(answer.data.iron_forms).toBeUndefined();
    expect(answer.notices).toContain(
      'Iron is recorded in several forms that are not interchangeable: FeO, FeOT, Fe2O3, Fe2O3T, Fe, and FeTOT. The others were not counted here.',
    );
    expectBothSurfaces(summarizeValues, answer);
  });
});

describe('other recorded variable forms (#35) and unit description (#34)', () => {
  const OTHER_NOTICE =
    'Other recorded forms of these variables exist under the same filters and are left out of this result. other_forms lists them.';
  const OTHER_UNCOUNTED =
    'Other recorded forms of these variables could not be counted under these filters.';
  const IRON_NOTICE =
    'Iron is recorded in several forms that are not interchangeable. iron_forms lists the others.';

  const scopedVariableRequests = () =>
    sentTo(database.network).filter(
      ([route, filters]) => route === '/vocabularies/variables' && Object.keys(filters).length > 0,
    );

  it('reports NiO for Ni in Hawaii olivine using recorded scoped counts on both surfaces', async () => {
    const hawaiiOlivineVocab = recorded('petdb-vocabularies-variables-olivine-hawaii');
    useDatabase({
      analyses: rawRecords(2, () => ({
        analysisType: 'Mineral Analysis',
        analyzedMaterialName: 'OLIVINE',
        variables: [{ ...rawValue('Ni', 2500, 'TE'), unit: 'ppm', displayUnit: 'ppm' }],
      })),
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures
          ? json(hawaiiOlivineVocab)
          : undefined,
    });
    const answer = await summarize({
      features: ['East Pacific Rise'],
      minerals: ['olivine'],
      variables: ['Ni'],
    });
    expect(answer.data.other_forms).toEqual([
      { for_variable: 'Ni', variable: 'NiO', approx_values: 902 },
    ]);
    expect(answer.notices).toContain(OTHER_NOTICE);
    expect(answer.text).toContain('**Other forms:**\n- NiO for Ni (about 902 values)');
    expect(scopedVariableRequests()).toHaveLength(1);
    expectBothSurfaces(summarizeValues, answer);
  });

  it('reports MU_Ni60 for E_Ni60 on Astromat and pairs iron isotope anomalies E_Fe54/MU_Fe54', async () => {
    useDatabase({
      analyses: rawRecords(1, () => ({
        variables: [{ ...rawValue('E_Ni60', 0.12, 'IS'), unit: 'epsilon', displayUnit: 'epsilon' }],
      })),
      other: holding({
        IS: { E_Ni60: 3, MU_Ni60: 116 },
      }),
    });
    const ni60 = await summarize({
      database: 'astromat',
      sample_types: ['CI chondrite'],
      material: 'whole_rock',
      variables: ['E_Ni60'],
    });
    expect(ni60.data.other_forms).toEqual([
      { for_variable: 'E_Ni60', variable: 'MU_Ni60', approx_values: 116 },
    ]);
    expect(ni60.notices).toContain(OTHER_NOTICE);
    expectBothSurfaces(summarizeValues, ni60);

    // E_Fe54 is an isotope anomaly (not in the subset fixture, so supplied via whole+scoped vocab).
    useDatabase({
      analyses: rawRecords(1, () => ({
        variables: [{ ...rawValue('E_Fe54', 0.08, 'IS'), unit: 'epsilon', displayUnit: 'epsilon' }],
      })),
      other: ({ url }) =>
        url.pathname.endsWith('/variables')
          ? json({
              status: 'success',
              data: [
                {
                  name: 'IS',
                  docCount: 23,
                  subValues: [
                    { name: 'E_Fe54', docCount: 5 },
                    { name: 'MU_Fe54', docCount: 18 },
                  ],
                },
              ],
            })
          : undefined,
    });
    const fe54 = await summarize({
      database: 'astromat',
      sample_types: ['CI chondrite'],
      material: 'whole_rock',
      variables: ['E_Fe54'],
    });
    expect(fe54.data).not.toHaveProperty('iron_forms');
    expect(fe54.data.other_forms).toEqual([
      { for_variable: 'E_Fe54', variable: 'MU_Fe54', approx_values: 18 },
    ]);
  });

  it('shares at most one scoped variable request for iron_forms and other_forms together, with combined area prefix', async () => {
    useDatabase({
      analyses: rawRecords(1, () => ({
        sampleGeometry: { coordinates: [-105, 0] },
        variables: [
          rawValue('FeO', 9),
          { ...rawValue('Ni', 200, 'TE'), unit: 'ppm', displayUnit: 'ppm' },
        ],
      })),
      other: holding({
        MAJ: { FeO: 100, FeOT: 500, NiO: 902, NiO2: 12 },
        TE: { Ni: 109 },
      }),
    });
    const answer = await summarize({
      ...PLACE,
      material: 'rock',
      near: { latitude: 0, longitude: -105, radius_km: 50 },
      variables: ['FeO', 'Ni'],
    });
    expect(scopedVariableRequests()).toHaveLength(1);
    expect(answer.data.iron_forms).toEqual([{ variable: 'FeOT', approx_values: 500 }]);
    expect(answer.data.other_forms).toEqual([
      { for_variable: 'Ni', variable: 'NiO', approx_values: 902 },
      { for_variable: 'Ni', variable: 'NiO2', approx_values: 12 },
    ]);
    expect(answer.notices).toEqual([
      IRON_NOTICE,
      OTHER_NOTICE,
      "iron_forms and other_forms: Counts cover the area's bounding box.",
    ]);
    expectBothSurfaces(summarizeValues, answer);
  });

  it('makes 0 scoped requests for non-pairable variables and when all database forms are requested', async () => {
    useDatabase({
      analyses: rawRecords(1, () => ({ variables: [rawValue('Sr87_Sr86', 0.703, 'IR')] })),
    });
    for (const nonPairable of ['Sr87_Sr86', 'H2O', 'CO2', 'E_Nd', 'Au']) {
      useDatabase({ analyses: rawRecords(1) });
      const res = await summarize({ ...PLACE, material: 'rock', variables: [nonPairable] });
      expect(res.data, nonPairable).not.toHaveProperty('other_forms');
      expect(res.text, nonPairable).not.toContain('**Other forms:**');
      expect(scopedVariableRequests(), nonPairable).toEqual([]);
    }

    // Astromat has Ni and NiO (no NiO2): requesting both needs 0 scoped requests and yields [].
    useDatabase({ analyses: rawRecords(1) });
    const allRequested = await summarize({
      database: 'astromat',
      sample_types: ['CI chondrite'],
      material: 'whole_rock',
      variables: ['Ni', 'NiO'],
    });
    expect(allRequested.data.other_forms).toEqual([]);
    expect(allRequested.text).toContain('**Other forms:**\nnone');
    expect(allRequested.notices).not.toContain(OTHER_NOTICE);
    expect(allRequested.notices).not.toContain(OTHER_UNCOUNTED);
    expect(scopedVariableRequests()).toEqual([]);

    // Non-mass-fraction EM:Si and MODE:SiO2 never pair.
    useDatabase({ analyses: rawRecords(1) });
    const nonMassFraction = await summarize({
      database: 'astromat',
      sample_types: ['CI chondrite'],
      material: 'whole_rock',
      variables: ['EM:Si', 'MODE:SiO2'],
    });
    expect(nonMassFraction.data).not.toHaveProperty('other_forms');
    expect(scopedVariableRequests()).toEqual([]);
  });

  it('deduplicates multi-oxide families by first requested variable in caller order and sorts by approx_values desc', async () => {
    useDatabase({
      analyses: rawRecords(1, () => ({
        variables: [rawValue('NiO', 0.2), rawValue('Ni', 1500, 'TE')],
      })),
      other: holding({
        MAJ: { NiO: 100, NiO2: 50, Cr2O3: 50, CrO3: 200 },
        TE: { Ni: 40, Cr: 10 },
      }),
    });
    const answer = await summarize({
      ...PLACE,
      material: 'rock',
      variables: ['NiO', 'Ni', 'Cr'],
    });
    expect(answer.data.other_forms).toEqual([
      { for_variable: 'Cr', variable: 'CrO3', approx_values: 200 },
      { for_variable: 'Cr', variable: 'Cr2O3', approx_values: 50 },
      { for_variable: 'NiO', variable: 'NiO2', approx_values: 50 },
    ]);
  });

  it('works on empty scans, offset past end, and bracketed variables; degrades cleanly on failures and rethrows abort', async () => {
    // Empty scan with pairable variable.
    useDatabase({
      other: holding({ MAJ: { NiO: 902 } }),
    });
    const empty = await summarize({ ...PLACE, material: 'rock', variables: ['Ni'] });
    expect(empty.data.statistics).toEqual([]);
    expect(empty.data.other_forms).toEqual([
      { for_variable: 'Ni', variable: 'NiO', approx_values: 902 },
    ]);
    expect(empty.notices).toContain(OTHER_NOTICE);

    // Offset past end + bracketed variable FO[EM].
    useDatabase({
      analyses: rawRecords(1, () => ({
        variables: [rawValue('Ni', 100, 'TE'), rawValue('FO[EM]', 88, 'EM')],
      })),
      other: holding({ MAJ: { NiO: 45 } }),
    });
    const past = await summarize({
      ...PLACE,
      material: 'rock',
      variables: ['Ni', 'FO[EM]'],
      offset: 99,
    });
    expect(past.data.other_forms).toEqual([
      { for_variable: 'Ni', variable: 'NiO', approx_values: 45 },
    ]);

    // 503 failure -> omit other_forms, emit otherFormsUncounted.
    useDatabase({
      analyses: rawRecords(1, () => ({ variables: [rawValue('Ni', 100, 'TE')] })),
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? status(503) : undefined,
    });
    const down = await summarize({ ...PLACE, material: 'rock', variables: ['Ni'] });
    expect(down.data.statistics).toHaveLength(1);
    expect(down.data).not.toHaveProperty('other_forms');
    expect(down.notices).toContain(OTHER_UNCOUNTED);

    // Caller cancellation rethrows.
    const signals: AbortSignal[] = [];
    useDatabase({
      analyses: rawRecords(1, () => ({ variables: [rawValue('Ni', 100, 'TE')] })),
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? holds(signals) : undefined,
    });
    const cancelled = await fail(
      { ...PLACE, material: 'rock', variables: ['Ni'] },
      leavesAfter(9_000),
    );
    expect(cancelled.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });

  it('updates statistics[].unit description for isotope-group handling (#34)', () => {
    const schema = z.toJSONSchema(summarizeValues.output) as unknown as {
      properties: {
        statistics: { items: { properties: { unit: { description: string } } } };
      };
    };
    const unitDesc = schema.properties.statistics.items.properties.unit.description;
    expect(unitDesc).toMatch(/isotope/i);
    expect(unitDesc).toMatch(/nuclides/i);
  });
});

describe('unknown citation number (#37)', () => {
  const PETDB_PUB_HINT =
    'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.';
  const ASTROMAT_PUB_HINT =
    "Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on Earth's rocks are in database petdb.";

  it('throws unknown_term before otherVariableForms and explainEmpty with 0 scoped vocab requests', async () => {
    useDatabase({
      analyses: [],
      other: ({ parameters, url }) => {
        if (
          url.pathname.endsWith('/vocabularies/variables') &&
          Object.keys(parameters).some((key) => key !== 'size')
        ) {
          throw new Error('Scoped variable counts must not run for an unknown citation');
        }
        return;
      },
    });
    const failure = await fail({ variables: ['MgO'], publication: 'citation 999999' });
    expectFailure(failure, { code: NotFound, hint: PETDB_PUB_HINT, reason: 'unknown_term' });
    expect(failure.data).toMatchObject({ field: 'publication', input: 'citation 999999' });
    expect(database.searches()).toEqual([
      {
        analysisTypes: 'rock',
        citation: 'citationNum::[999999]',
        size: '2000',
        variables: 'MAJ::[MgO]',
      },
      { citation: 'citationNum::[999999]', size: '1' },
    ]);
  });

  it('keeps Astromat /citations-absent citation 575 working and rejects unknown Astromat citation', async () => {
    useDatabase({
      analyses: recorded('astromat-search-citation-575').data,
    });
    const valid = await summarize({
      database: 'astromat',
      variables: ['Li'],
      publication: '575',
      material: 'any',
    });
    expect(valid.data.statistics.length).toBeGreaterThan(0);
    expect(database.searches()).toHaveLength(1);

    useDatabase({ analyses: [] });
    const missing = await fail({
      database: 'astromat',
      variables: ['MgO'],
      publication: '999999',
    });
    expectFailure(missing, { code: NotFound, hint: ASTROMAT_PUB_HINT, reason: 'unknown_term' });
  });

  it('makes 0 citation probes on sampled-empty, malformed-only, DOI-resolved, or cached citations', async () => {
    // 1. sampled with analysesUsed === 0 (analysesRead > 0).
    useDatabase({ analyses: withMgO([7], [8], [9]), other: holding({}) });
    const sampled = await summarize({
      publication: '999999',
      material: 'rock',
      variables: ['MgO'],
      max_analyses: 2,
      near: { latitude: 0, longitude: 0, radius_km: 10 },
    });
    expect(sampled.data.scan[0]).toMatchObject({ status: 'sampled', analyses_used: 0 });
    expect(database.searches()).toHaveLength(1);

    // 2. malformed-only empty scan (setAside.length > 0).
    useDatabase({ analyses: [{ ...rawRecords(1)[0], batchId: null }], other: holding({}) });
    const malformed = await summarize({
      publication: '999999',
      material: 'rock',
      variables: ['MgO'],
    });
    expect(malformed.data.scan[0]).toMatchObject({ status: 'empty', analyses_read: 0 });
    expect(database.searches()).toHaveLength(1);

    // 3. DOI-resolved empty scan warms index -> subsequent cached citation 6 under another material makes 0 probes.
    useDatabase({ analyses: [], other: holding({}) });
    await summarize({ publication: '10.1029/JB086iB10p09469', variables: ['MgO'] });
    expect(database.searches()).toHaveLength(1);
    await summarize({ publication: '6', material: 'whole_rock', variables: ['MgO'] });
    expect(database.searches()).toHaveLength(2);
  });

  it('degrades to citationUnchecked on transient probe outage and rethrows cancellation', async () => {
    useDatabase({
      analyses: [],
      search: (page, index) => (index >= 1 ? status(503) : page),
      other: holding({}),
    });
    const answer = await summarize({ variables: ['MgO'], publication: '0999999' });
    const unchecked =
      'Could not check whether citation 999999 exists in this database, so this empty result may mean an unknown citation number.';
    expect(answer.data.statistics).toEqual([]);
    expect(answer.notices).toContain(unchecked);
    expect(answer.seen).toContain(unchecked);
    expectBothSurfaces(summarizeValues, answer);

    const signals: AbortSignal[] = [];
    useDatabase({
      analyses: [],
      search: (page, index) => (index >= 1 ? holds(signals) : page),
    });
    const cancelled = await fail({ variables: ['MgO'], publication: '999999' }, leavesAfter(6_000));
    expect(cancelled.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });
});

it('is declared as the design says', () => {
  expect(summarizeValues.name).toBe('rockchem_summarize_values');
  expect(summarizeValues.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  expect(summarizeValues.description).toBe(
    'Summarize measured values of one or more variables over a filtered set of analyses: median, mean, spread, and percentiles, with sample, analysis, and paper counts. Answers "what is the typical MgO in East Pacific Rise basalts" and compares groups with group_by. Each mineral, inclusion kind, and component gets its own row. Results use one value per sample unless per is analysis, which shows the scatter within one much-studied sample. They cover rock material unless material says otherwise, state when a large set was sampled, and report other recorded variable forms under the same non-variable filters.',
  );
  expect(summarizeValues.errors?.map(({ code, reason }) => [reason, code])).toEqual([
    ['limit_above_cap', ValidationError],
    ['no_filter', ValidationError],
    ['unknown_term', NotFound],
    ['ambiguous_term', ValidationError],
    ['unsupported_filter', ValidationError],
    ['conflicting_filters', ValidationError],
    ['invalid_area', ValidationError],
    ['too_many_variables', ValidationError],
    ['too_broad', ValidationError],
    ['upstream_busy', RateLimited],
    ['upstream_unavailable', ServiceUnavailable],
    ['unsearchable_input', ValidationError],
  ]);
});
