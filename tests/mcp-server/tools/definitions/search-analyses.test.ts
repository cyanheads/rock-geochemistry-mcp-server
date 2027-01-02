/**
 * @fileoverview `rockchem_search_analyses`: analyses as the papers published them, a page at a time.
 * The analyses are recorded ones unless a test says that it made them up, and what is expected of them
 * was read from the recordings by hand. Every answer is also checked for the same data on both
 * surfaces.
 * @module tests/mcp-server/tools/definitions/search-analyses
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchAnalyses } from '@/mcp-server/tools/definitions/search-analyses.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { declaredKeys, expectBothSurfaces, filledKeys } from '../../../helpers/both-surfaces.js';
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
  status,
} from '../../../helpers/fake-network.js';
import { readBack } from '../../../helpers/markdown.js';
import { installNamedSamples } from '../../../helpers/named-samples.js';
import { recorded, recordedEntry, recordedText } from '../../../helpers/recorded.js';
import {
  type Arguments,
  asCells,
  expectFailure,
  holds,
  leavesAfter,
  refuse,
  type Success,
  sentTo,
  succeed,
  tablesOf,
} from '../../../helpers/tool-calls.js';

type Page = z.output<typeof searchAnalyses.output>;
type Analysis = Page['analyses'][number];

const { InvalidParams, NotFound, RateLimited, RequestCancelled, ServiceUnavailable, Timeout } =
  JsonRpcErrorCode;
const { ValidationError } = JsonRpcErrorCode;

const STARTED_AT = Date.parse('2026-12-23T12:00:00Z');

let database: FakeDatabase;

function useAnalyses(
  analyses: FakeDatabaseOptions['analyses'],
  options: Omit<FakeDatabaseOptions, 'analyses'> = {},
): void {
  database = installFakeDatabase({ ...options, analyses: analyses ?? [] });
}

const read = (input: Arguments) => succeed<Page>(searchAnalyses, input);
const fail = (input: Arguments, signal?: AbortSignal) => refuse(searchAnalyses, input, signal);

/** Requests other than those for the vocabularies that names are looked up in. */
const sent = () => sentTo(database.network).filter(([route]) => !route.startsWith('/vocabularies'));

/** Made up: a database that knows every sample ID it is asked for. */
function anySampleId({ url }: SentRequest): Response | undefined {
  const [, , route, id = ''] = url.pathname.split('/');
  if (route !== 'samples') return;
  if (id === 'lookup') {
    return url.searchParams.get('q') === '' ? json({ status: 'success', data: [] }) : undefined;
  }
  return json({ status: 'success', data: [{ sampleId: decodeURIComponent(id) }] });
}

const entriesOf = (name: string) => recorded(name).data;

/** Filters that every fake analysis matches. A name of a place needs the recorded vocabulary only. */
const PETDB = { features: ['Loihi'], material: 'any' };
/** An ID needs no lookup. */
const APOLLO_15555 = 'QNKEkXQBpybrwNsBFdy-';
const ASTROMAT = { database: 'astromat', samples: [APOLLO_15555], material: 'any' };

/** The one analysis of an answer. */
async function readOne(record: RawRecord, input: Arguments): Promise<Analysis> {
  useAnalyses([record]);
  const { data } = await read(input);
  expect(data.analyses).toHaveLength(1);
  return data.analyses[0] as Analysis;
}

/** Made up: a whole-rock analysis with these values. */
const withValues = (...variables: RawRecord[]): RawRecord => ({ ...rawRecords(1)[0], variables });

/** Made up: one value of a record in ppm. */
const ppm = (variable: string, value: number, group = 'TE'): RawRecord => ({
  ...rawValue(variable, value, group),
  displayUnit: 'ppm',
  unit: 'ppm',
});

const valuesOf = ({ values }: Analysis, variable: string) =>
  values.filter((value) => value.variable === variable);

beforeEach(() => {
  vi.useFakeTimers({ now: STARTED_AT });
  initDatabaseSources();
  useAnalyses([]);
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('an analysis', () => {
  it('of a rock on PetDB has its sample, its values, and its paper', async () => {
    const analysis = await readOne(recordedEntry('petdb-search-names-two', 2), PETDB);
    expect(analysis).toEqual({
      analysis_id: '34f30a5e1b19dbefb9f470d27d277b43',
      database: 'petdb',
      sample: {
        id: '3ed01b2f00d103d14fc020557a7c6ee2',
        name: 'ALV-526-6',
        parent: 'ALV0526-006',
        type: 'igneous > volcanic > mafic > BASALT',
        latitude: 36.818,
        longitude: -33.244,
      },
      material: 'WHOLE ROCK',
      values: [
        {
          variable: 'AGE',
          group: 'AGE',
          value: 0.000036,
          unit: 'Ma',
          reported_value: '0.000036',
          reported_unit: 'Ma',
          deviation: '0.000012',
          method: 'FIS',
        },
        {
          variable: 'U',
          group: 'TE',
          value: 0.13,
          unit: 'ppm',
          reported_value: '0.13',
          reported_unit: 'ppm',
          method: 'FIS',
        },
      ],
      publication: {
        citation_number: 519,
        code: 'SELO, 1979',
        year: 1979,
        title: 'CHRONOLOGIE DES EVENEMENTS VOLCANIQUES DE LA ZONE FAMOUS',
      },
    });
  });

  it('of a mineral on Astromat has the mineral, the spot, and the comment', async () => {
    const analysis = await readOne(recordedEntry('astromat-search-mineral-olivine', 1), ASTROMAT);
    expect(analysis).toMatchObject({
      analysis_id: '182074-4733-M-2',
      database: 'astromat',
      sample: {
        id: 'cAliCHUBT57IHjVoF70a',
        name: 'MURCHISON',
        parent: 'Murchison',
        type: 'METEORITE > Chondrite (Carbonaceous) > CM > CM2',
      },
      material: 'MINERAL',
      mineral: 'OLIVINE',
      spot: 'Ch27, G1',
      comment: 'in type I chondrule',
      publication: {
        citation_number: 2886,
        code: 'SCHRADER,2017',
        doi: '10.1016/j.gca.2017.07.031',
      },
    });
    // Astromat has no coordinates, and no inclusion was analyzed.
    expect(analysis.sample).not.toHaveProperty('latitude');
    expect(analysis.sample).not.toHaveProperty('longitude');
    expect(analysis).not.toHaveProperty('inclusion');
  });

  it.each([
    [
      'a mineral in a host',
      'petdb-search-ratios-kimberlite',
      0,
      { type: 'MINERAL', mineral: 'RUTILE', host_mineral: 'DIA' },
    ],
    ['a mineral without its host', 'petdb-search-ratios-kimberlite', 2, { mineral: 'GARNET' }],
    ['glass in a host', 'petdb-search-inclusion', 3, { type: 'GLASS', host_mineral: 'OL' }],
  ])('of an inclusion has what is recorded: %s', async (_what, file, index, inclusion) => {
    const analysis = await readOne(recordedEntry(file, index), PETDB);
    expect(analysis.inclusion).toEqual(inclusion);
    expect(analysis.material).toBe('INCLUSION');
    expect(analysis).not.toHaveProperty('mineral');
  });

  it.each<[string, string, number, Pick<Analysis, 'is_average' | 'replicates'>]>([
    ['"It is averaged"', 'astromat-search-lunar-1971', 3, { is_average: true, replicates: '20' }],
    [
      'replicates and another code',
      'petdb-search-names-13-2',
      6,
      { is_average: true, replicates: '5' },
    ],
    ['"N"', 'petdb-search-deviations', 3, { is_average: false }],
    ['"Cannot be averaged"', 'astromat-search-lunar-1971', 4, {}],
    ['nothing', 'petdb-search-deviations', 0, {}],
  ])('is an average or not as the record settles it: %s', async (_what, file, index, expected) => {
    const analysis = await readOne(recordedEntry(file, index), PETDB);
    const { is_average, replicates } = analysis;
    expect({ is_average, replicates }).toEqual({
      is_average: undefined,
      replicates: undefined,
      ...expected,
    });
  });

  it('leaves out placeholders for what was not recorded', async () => {
    const rock = await readOne(recordedEntry('astromat-search-apollo-15555-whole-rock'), ASTROMAT);
    // The record has method "Unknown" and laboratory "UNKNOWN" on this value.
    const [magnesium] = valuesOf(rock, 'MgO');
    expect(magnesium).toEqual({
      variable: 'MgO',
      group: 'MAJ',
      value: 11.3,
      unit: 'wt%',
      reported_value: '11.3',
      reported_unit: 'wt%',
    });
    // Its spot is "not given".
    const inclusion = await readOne(recordedEntry('petdb-search-ratios-kimberlite'), PETDB);
    expect(inclusion).not.toHaveProperty('spot');
  });

  it('without a sample ID or a sample name has the other one', async () => {
    const unidentified = await readOne(recordedEntry('petdb-search-no-sample-id'), PETDB);
    expect(unidentified.sample).not.toHaveProperty('id');
    expect(unidentified.sample.name).toBe('D655-PPC79 250-500um 17cm 10');
    const unnamed = await readOne(recordedEntry('petdb-search-deviations', 2), PETDB);
    expect(unnamed.sample).not.toHaveProperty('name');
    expect(unnamed.sample.id).toBe('36f36f287a849fede78fa5c71967358b');
  });

  it('with nothing but an ID and an empty list of values is listed as that', async () => {
    // Made up: the least that is a record.
    useAnalyses([{ batchId: 'bare', variables: [] }]);
    const { data, seen } = await read(PETDB);
    expect(data.analyses).toEqual([
      { analysis_id: 'bare', database: 'petdb', sample: {}, values: [] },
    ]);
    expect(seen).toContain('No values are recorded.');
    expect(data.citation[0]).toMatchObject({ publications: [], publication_count: 0 });
  });

  it('renders false booleans explicitly on both surfaces', async () => {
    useAnalyses([recordedEntry('petdb-search-deviations', 3)]);
    const { data, text } = await read(PETDB);
    expect(data.analyses[0]?.is_average).toBe(false);
    expect(text).toContain('**is_average:** false');
  });

  it('returns and formats heating, temperature, grain, rim_core, and sizes from PetDB and Astromat records', async () => {
    const petdbHeated = {
      ...recordedEntry('petdb-search-inclusion', 3),
      batchId: '003ad51d0fdac0a5474a8fc895ec60d3',
      spotId: 'XL 16 MI 1',
      heated: 'YES',
      temperature: '35 DEGREES CELSIUS',
      inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
    };
    const petdbUnheated = {
      ...recordedEntry('petdb-search-inclusion', 3),
      batchId: '00291677cb48a9fc4afd0075e0bb46d9',
      spotId: 'OPX2MI1',
      heated: 'NO',
      inclusionSize: '45',
    };
    const petdbMineral = {
      ...recordedEntry('petdb-search-mineral-olivine', 2),
      spotId: 'not given',
      grain: 'PC',
      mineralSize: '0.4-2.0 mm',
      heated: 'UNHEATED',
    };
    useAnalyses([petdbHeated, petdbUnheated, petdbMineral]);
    const petdb = await read(PETDB);
    expect(petdb.data.analyses[0]).toMatchObject({
      spot: 'XL 16 MI 1',
      heated: true,
      temperature: '35 DEGREES CELSIUS',
      inclusion_size: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
    });
    expect(petdb.data.analyses[1]).toMatchObject({
      spot: 'OPX2MI1',
      heated: false,
      inclusion_size: '45',
    });
    expect(petdb.data.analyses[1]).not.toHaveProperty('temperature');
    expect(petdb.data.analyses[2]).toMatchObject({
      grain: 'PC',
      mineral_size: '0.4-2.0 mm',
    });
    expect(petdb.data.analyses[2]).not.toHaveProperty('spot');
    expect(petdb.data.analyses[2]).not.toHaveProperty('heated');
    expect(petdb.text).toContain('**heated:** true');
    expect(petdb.text).toContain('**heated:** false');
    expect(petdb.text).toContain('**temperature:** 35 DEGREES CELSIUS');
    expect(petdb.text).toContain('**grain:** PC');
    expect(petdb.text).toContain('**mineral_size:** 0.4-2.0 mm');
    expectBothSurfaces(searchAnalyses, petdb);

    const astromatNo = {
      ...recordedEntry('astromat-search-mineral-olivine', 1),
      batchId: '100351-11141-I-21',
      analysisType: 'Inclusion Analysis',
      analyzedMaterialName: 'INCLUSION',
      inclusionType: 'GLASS',
      spotId: 'NMI1a',
      heated: 'No',
      rimCore: 'Rim',
      inclusionSize: '21 diameter(µm)',
    };
    const astromatMineral = {
      ...recordedEntry('astromat-search-mineral-olivine', 2),
      grain: 'GROUNDMASS',
      mineralSize: '2-4 MM FRAGMENTS',
    };
    useAnalyses([astromatNo, astromatMineral]);
    const astromat = await read(ASTROMAT);
    expect(astromat.data.analyses[0]).toMatchObject({
      spot: 'NMI1a',
      heated: false,
      rim_core: 'Rim',
      inclusion_size: '21 diameter(µm)',
    });
    expect(astromat.data.analyses[1]).toMatchObject({
      grain: 'GROUNDMASS',
      rim_core: 'Core',
      mineral_size: '2-4 MM FRAGMENTS',
    });
    expect(astromat.text).toContain('**heated:** false');
    expect(astromat.text).toContain('**rim_core:** Rim');
    expect(astromat.text).toContain('**rim_core:** Core');
    expectBothSurfaces(searchAnalyses, astromat);
  });

  it('describes grain using only PC, XC, and GM codes', () => {
    const description = searchAnalyses.output.shape.analyses.element.shape.grain.description ?? '';
    expect(description).toContain('PC');
    expect(description).toContain('phenocryst');
    expect(description).toContain('XC');
    expect(description).toContain('xenocryst');
    expect(description).toContain('GM');
    expect(description).toContain('groundmass');
  });
});

describe('a value', () => {
  /** Garnet in diamond, with ratios, trace elements, and oxides. */
  const JACOB = recordedEntry('petdb-search-ratios-kimberlite', 1);
  /** Glass in olivine, measured by ion probe and electron probe. */
  const MILLER = recordedEntry('petdb-search-inclusion', 3);

  it('has its uncertainty as recorded, with its kind, method, and laboratory', async () => {
    const analysis = await readOne(JACOB, PETDB);
    expect(valuesOf(analysis, 'Rb')).toEqual([
      {
        variable: 'Rb',
        group: 'TE',
        value: 0.19,
        unit: 'ppm',
        reported_value: '0.19',
        reported_unit: 'ppm',
        deviation: '0.07',
        deviation_type: '2S-REL',
        method: 'LA-ICPMS',
        laboratory: 'INSTITUT DE PHYSIQUE DU GLOBE',
      },
    ]);
    // Values of one analysis have methods and laboratories of their own.
    expect(valuesOf(analysis, 'MnO')).toMatchObject([
      { method: 'EMP', laboratory: 'DE BEERS GEOSCIENCE CENTRE' },
    ]);
    expect(valuesOf(analysis, 'MnO')[0]).not.toHaveProperty('deviation');
  });

  it('that is a ratio is unitless, beside "Not Applicable" as recorded', async () => {
    const analysis = await readOne(JACOB, PETDB);
    expect(valuesOf(analysis, 'Sr87_Sr86')).toMatchObject([
      {
        group: 'IR',
        value: 0.703379,
        unit: 'unitless',
        reported_unit: 'Not Applicable',
        deviation: '0.000078',
        deviation_type: '2S-ABS',
      },
    ]);
  });

  it('is in ppm for an element and in wt% for an oxide, beside the number and unit recorded', async () => {
    const analysis = await readOne(MILLER, PETDB);
    expect(valuesOf(analysis, 'S')).toMatchObject([
      { value: 1_310, unit: 'ppm', reported_value: '0.131', reported_unit: 'wt%' },
    ]);
    expect(valuesOf(analysis, 'H2O')).toMatchObject([
      { value: 0.0000041, unit: 'wt%', reported_value: '0.041', reported_unit: 'ppm' },
    ]);
    // Chlorine was measured twice, in two units. Both are shown.
    expect(valuesOf(analysis, 'Cl')).toMatchObject([
      { value: 100, unit: 'ppm', reported_value: '0.01', reported_unit: 'wt%', method: 'EMP' },
      { value: 34.25, unit: 'ppm', reported_value: '34.25', reported_unit: 'ppm', method: 'SIMS' },
    ]);
  });

  it('in a unit that cannot be converted stays as recorded', async () => {
    const analysis = await readOne(recordedEntry('astromat-search-lunar-1971', 3), ASTROMAT);
    const endMembers = analysis.values.filter(({ group }) => group === 'EM');
    expect(endMembers).toMatchObject([
      { value: 48.6, unit: 'mol%', reported_unit: 'mol%' },
      { value: 51.4, unit: 'mol%', reported_unit: 'mol%' },
    ]);
  });

  it('without an uncertainty has none, though its kind is recorded', async () => {
    // The recorded uncertainties are blank and of the kind "2S".
    const analysis = await readOne(recordedEntry('petdb-search-names-two'), PETDB);
    expect(analysis.values).toHaveLength(12);
    for (const value of analysis.values) {
      expect(value).not.toHaveProperty('deviation');
      expect(value.deviation_type).toBe('2S');
    }
  });

  it('of zero is a value', async () => {
    const analysis = await readOne(JACOB, PETDB);
    expect(valuesOf(analysis, 'K2O')).toMatchObject([{ value: 0, reported_value: '0' }]);
    expect(valuesOf(analysis, 'K2O')[0]).not.toHaveProperty('problem');
  });

  it('that cannot be read is shown as recorded, with its problem and no number', async () => {
    const analysis = await readOne(recordedEntry('astromat-search-comma-in-number'), ASTROMAT);
    expect(valuesOf(analysis, 'SiO2')).toEqual([
      {
        variable: 'SiO2',
        group: 'MAJ',
        unit: 'wt%',
        reported_value: '54,56',
        reported_unit: 'wt%',
        method: 'EMP',
        laboratory: 'CALIFORNIA INSTITUTE OF TECHNOLOGY',
        problem: 'ambiguous_comma',
      },
    ]);
    // The rest of the analysis is read.
    expect(valuesOf(analysis, 'MgO')).toMatchObject([{ value: 29.15 }]);
  });

  it.each([
    ['not_a_number', { value: '<0.05', valueMeas: 0.05, displayValue: 0.05 }],
    ['disagrees_with_source', { value: '7.65', valueMeas: 76.5, displayValue: 76.5 }],
  ])('has the problem %s', async (problem, change) => {
    // Made up: neither was among the recorded values.
    const analysis = await readOne(withValues({ ...rawValue('MgO', 7), ...change }), PETDB);
    expect(analysis.values).toEqual([
      {
        variable: 'MgO',
        group: 'MAJ',
        unit: 'wt%',
        reported_value: change.value,
        reported_unit: 'wt%',
        problem,
      },
    ]);
  });

  it('with a comma for thousands is read as one number', async () => {
    // Made up: a thousands separator, as the design reads it.
    const nickel = { ...ppm('Ni', 187_468), value: '187,468' };
    const analysis = await readOne(withValues(nickel), PETDB);
    expect(analysis.values).toMatchObject([{ value: 187_468, reported_value: '187,468' }]);
    expect(analysis.values[0]).not.toHaveProperty('problem');
  });
});

describe('variables', () => {
  const GLASS = recordedEntry('petdb-search-inclusion', 3);

  it('limit the values shown to those asked for, by any of their names', async () => {
    useAnalyses([GLASS]);
    const { data } = await read({ ...PETDB, variables: ['nickel', 'mgo', 'Chlorine'] });
    const [analysis] = data.analyses;
    // The analysis has 40 values, two of them of chlorine and none of nickel.
    expect(
      analysis?.values.map(({ reported_value, variable }) => [variable, reported_value]),
    ).toEqual([
      ['Cl', '0.01'],
      ['Cl', '34.25'],
      ['MgO', '9.692'],
    ]);
    expect(data.resolved.variables.map(({ code, input }) => [input, code])).toEqual([
      ['nickel', 'Ni'],
      ['mgo', 'MgO'],
      ['Chlorine', 'Cl'],
    ]);
    // They also limit the search. Chlorine can be filed under several groups.
    expect(database.searches()).toEqual([
      {
        geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]',
        size: '11',
        variables: expect.stringMatching(/^(?=.*MAJ::\[MgO\])(?=.*TE::\[Ni\])(?=.*VO::\[Cl\])/),
      },
    ]);
  });

  it('left out, show every value of each analysis', async () => {
    const analysis = await readOne(GLASS, PETDB);
    expect(analysis.values).toHaveLength((GLASS.variables as unknown[]).length);
    expect(database.searches()[0]).not.toHaveProperty('variables');
  });

  it('pinned to a group show the values of that group alone', async () => {
    // Made up: nickel in both of the groups that hold it.
    useAnalyses([withValues(ppm('Ni', 90, 'MAJ'), ppm('Ni', 91, 'TE'))]);
    const pinned = await read({ ...PETDB, variables: ['TE:Ni'] });
    expect(pinned.data.analyses[0]?.values).toMatchObject([{ group: 'TE', value: 91 }]);
    const either = await read({ ...PETDB, variables: ['Ni'] });
    expect(either.data.analyses[0]?.values).toMatchObject([
      { group: 'MAJ', value: 90 },
      { group: 'TE', value: 91 },
    ]);
  });

  it('name corrected forms of a ratio that were not included', async () => {
    useAnalyses([recordedEntry('petdb-search-ratios-kimberlite', 1)]);
    const { data } = await read({ ...PETDB, variables: ['87Sr/86Sr'] });
    expect(data.analyses[0]?.values).toMatchObject([{ variable: 'Sr87_Sr86' }]);
    const similar = data.similar_not_included.filter(({ filter }) => filter === 'variables');
    expect(similar.map(({ term }) => term)).toEqual(
      expect.arrayContaining([expect.stringContaining('Sr87_Sr86(')]),
    );
  });
});

describe('the two surfaces', () => {
  it('filters each page by the value laboratory, including when variables are omitted', async () => {
    const laboratory = 'UNIVERSITY OF CALIFORNIA - DAVIS';
    useAnalyses(
      rawRecords(7, (index) => ({
        variables: [
          { ...rawValue('FeO', 12), laboratory: 'UNKNOWN' },
          { ...rawValue('MgO', 7), laboratory: index % 2 ? laboratory : 'OTHER' },
        ],
      })),
    );
    const pages = await walk({ ...PETDB, laboratories: [laboratory], limit: 1 });
    expect(idsOf(...pages)).toEqual([hexId(2), hexId(4), hexId(6)]);
    for (const page of pages) {
      for (const row of page.data.analyses) {
        expect(row.values).toMatchObject([{ variable: 'MgO', laboratory }]);
      }
      expect(page.text).not.toContain('FeO');
    }
  });

  it('links only retained notes, per page, with the default output unchanged', async () => {
    const input = { database: 'astromat', publication: '549', material: 'any', limit: 1 };
    useAnalyses(
      rawRecords(3, (index) => ({
        analysisComment: 'Pooled &gt;1000 μm',
        variables: [
          { ...rawValue('MgO', 8), analysisActionDescription: 'Glass &amp; powder' },
          { ...rawValue('FeO', 12), analysisActionDescription: index ? 'Fused' : 'Glass & powder' },
          { ...rawValue('TiO2', 1), analysisActionDescription: 'N/A' },
        ],
      })),
    );
    const ordinary = await read(input);
    expect(ordinary.text).not.toContain('method_note');
    expect(ordinary.data).not.toHaveProperty('method_notes');
    expect(ordinary.data.analyses[0]?.values[0]).not.toHaveProperty('method_note_id');
    const pages = await walk({ ...input, include_method_notes: true });
    expect(pages).toHaveLength(3);
    const first = { id: 1, text: 'Glass & powder' };
    expect(pages[0]?.data.method_notes).toEqual([first]);
    for (const page of pages.slice(1)) {
      expect(page.data.method_notes).toEqual([first, { id: 2, text: 'Fused' }]);
      expect(page.data.analyses[0]?.values.map((v) => v.method_note_id)).toEqual([1, 2, undefined]);
      expect(page.data.analyses[0]?.comment).toBe('Pooled >1000 μm');
      expectBothSurfaces(searchAnalyses, page);
    }
    const noNotes = await read({ ...input, variables: ['TiO2'], include_method_notes: true });
    expect(noNotes.data.method_notes).toEqual([]);
    expect(noNotes.text).toContain('No method notes');
    expect(
      searchAnalyses.input.safeParse({ ...input, include_method_notes: 'false' }).success,
    ).toBe(false);
  });

  /** Made up from recorded parts, so that together they fill every field. */
  const everyField = (): RawRecord[] => {
    const [oxide = {}] = recordedEntry('petdb-search-deviations', 3).variables as RawRecord[];
    return [
      {
        ...recordedEntry('petdb-search-deviations', 3),
        analysisActionDescription: 'Powdered sample',
        analysisComment: 'Fresh core of a pillow',
        rimCore: 'Core',
        mineralSize: '0.5-1 mm',
        sampleComment: 'PUMICE #3\nSECOND LINE',
        tephraName: 'PUMICE #3',
        tephraVolcanoSource: 'BOSET-BERICHA',
        tephraVolcanoNumber: '221210',
      },
      {
        ...recordedEntry('petdb-search-ratios-kimberlite', 1),
        citationIdentifiers: [{ identifierType: 'BIBCODE', identifier: '1973E&PSL..18..237C' }],
        heated: 'YES',
        temperature: '1250',
        inclusionSize: '82x47 μm',
      },
      {
        ...recordedEntry('petdb-search-names-13-2', 6),
        spotId: 'Grain 4, rim',
        variables: [{ ...oxide, value: '54,56', valueMeas: 5_456, displayValue: 5_456 }],
      },
      recordedEntry('petdb-search-inclusion', 3),
    ];
  };

  it('hold the same on an answer that fills every field', async () => {
    useAnalyses(everyField(), { count: () => 4_321 });
    const answer = await read({
      features: ['Juan de Fuca', 'mid-ocean ridge'],
      include_method_notes: true,
      material: 'any',
      variables: ['eNd', 'MgO', 'Rb', 'FO[EM]'],
      year_from: 1_970,
      year_to: 2_025,
      limit: 3,
    });
    const { data, notices } = answer;
    const declared = declaredKeys(z.toJSONSchema(searchAnalyses.output));
    // Neither of the two databases states a licence.
    expect(filledKeys({ ...data, notices: undefined }).filter((key) => key !== 'notices')).toEqual(
      declared.filter((key) => key !== 'citation.[].license'),
    );
    expect(notices.length).toBeGreaterThan(0);
    expectBothSurfaces(searchAnalyses, answer);
  });

  it('hold the same on an answer with nothing optional', async () => {
    // Made up: the least that is a record.
    useAnalyses([{ batchId: 'bare', variables: [] }]);
    const answer = await read(PETDB);
    expect(answer.notices).toEqual([]);
    expect(answer.data).not.toHaveProperty('next_cursor');
    expectBothSurfaces(searchAnalyses, answer);
  });

  it('show each analysis under a heading, with its values in a table', async () => {
    useAnalyses([
      recordedEntry('petdb-search-ratios-kimberlite', 1),
      recordedEntry('petdb-search-names-two', 2),
    ]);
    const { data, text } = await read(PETDB);
    expect(text.match(/^## .*$/gm)).toEqual([
      '## Analysis `5219aa613925e25af6dae482d1e79a36`',
      '## Analysis `34f30a5e1b19dbefb9f470d27d277b43`',
    ]);
    const tables = tablesOf(text);
    expect(tables).toHaveLength(2);
    for (const [index, { values }] of data.analyses.entries()) {
      const headings = Object.keys(tables[index]?.[0] ?? {});
      expect(tables[index]).toEqual(values.map((value) => asCells(value, headings)));
    }
  });

  it('keep text that is Markdown as it was written', async () => {
    const odd = 'a | b *c* [d](https://example.com)\n# e\n\n- `f`\n| --- |';
    // Made up: each text field of a record as an author could have typed it.
    const marked = (record: RawRecord): RawRecord => ({
      ...record,
      sampleName: `name ${odd}`,
      rootParent: `parent ${odd}`,
      sampleComment: `sample_comment ${odd}`,
      tephraName: `tephra ${odd}`,
      tephraVolcanoSource: `volcano ${odd}`,
      tephraVolcanoNumber: `vnum ${odd}`,
      analysisComment: `comment ${odd}`,
      analyzedMaterialName: `material ${odd}`,
      spotId: `spot ${odd}`,
      temperature: `temp ${odd}`,
      grain: `grain ${odd}`,
      rimCore: `rim ${odd}`,
      inclusionSize: `incsize ${odd}`,
      mineralSize: `minsize ${odd}`,
      numberOfReplicates: `replicates ${odd}`,
      citationCode: `code ${odd}`,
      citationTitle: `title ${odd}`,
      citationIdentifiers: [{ identifierType: 'BIBCODE', identifier: `1973E&PSL..${odd}` }],
      variables: [
        {
          ...rawValue('MgO', 7),
          value: `<${odd}`,
          stdevValue: `deviation ${odd}`,
          stdevType: `kind ${odd}`,
          methodCode: `method ${odd}`,
          laboratory: `laboratory ${odd}`,
        },
      ],
    });
    const records = rawRecords(2).map(marked);
    useAnalyses(records);
    const { data, seen, text } = await read(PETDB);
    const [first] = data.analyses;
    expect(first).toMatchObject({
      sample: {
        name: `name ${odd}`,
        parent: `parent ${odd}`,
        sample_comment: `sample_comment ${odd}`,
        tephra: `tephra ${odd}`,
        volcano: `volcano ${odd}`,
        volcano_number: `vnum ${odd}`,
      },
      comment: `comment ${odd}`,
      spot: `spot ${odd}`,
      temperature: `temp ${odd}`,
      grain: `grain ${odd}`,
      rim_core: `rim ${odd}`,
      inclusion_size: `incsize ${odd}`,
      mineral_size: `minsize ${odd}`,
      publication: { bibcode: `1973E&PSL..${odd}` },
    });
    // Line breaks and double spaces in a title are its layout on the page it was copied from.
    const title = 'title a | b *c* [d](https://example.com) # e - `f` | --- |';
    expect(first?.publication?.title).toBe(title);
    expect(seen).toContain(title);
    // Nothing in it became a heading, a table, or a quotation that ends early.
    expect(text.match(/^#+ .*$/gm)).toHaveLength(2);
    const tables = tablesOf(text);
    expect(tables).toHaveLength(2);
    expect(tables[0]).toEqual([
      expect.objectContaining({
        reported_value: `<${odd}`,
        deviation: `deviation ${odd}`,
        deviation_type: `kind ${odd}`,
        method: `method ${odd}`,
        laboratory: `laboratory ${odd}`,
      }),
    ]);
    const quotation = text.split('\n\n').find((block) => block.startsWith('> '));
    expect(readBack(quotation ?? '')).toContain(`comment ${odd}`);
  });

  it('link a DOI that holds brackets', async () => {
    useAnalyses([recordedEntry('astromat-search-comma-in-number')]);
    const { data, text } = await read(ASTROMAT);
    expect(data.analyses[0]?.publication?.doi).toBe('10.1016/0012-821x(71)90050-1');
    const [, target = ''] = /\]\(<?(https:\/\/doi\.org\/[^\s>]*?)>?\)(?=\n|$| )/.exec(text) ?? [];
    expect(decodeURIComponent(target.replaceAll('\\', ''))).toBe(
      'https://doi.org/10.1016/0012-821x(71)90050-1',
    );
  });

  it('includes plain escaped bibcode without a link only for non-DOI papers and preserves publication schema order (#40)', async () => {
    const schema = z.toJSONSchema(searchAnalyses.output) as unknown as {
      properties: {
        analyses: {
          items: {
            properties: {
              publication: { properties: Record<string, unknown> };
              values: { items: { properties: { unit: { description: string } } } };
            };
          };
        };
      };
    };
    const pubKeys = Object.keys(schema.properties.analyses.items.properties.publication.properties);
    expect(pubKeys).toEqual(['citation_number', 'code', 'year', 'title', 'doi', 'bibcode']);
    // #34 unit schema description reflects isotope-group behavior.
    const unitDesc =
      schema.properties.analyses.items.properties.values.items.properties.unit.description;
    expect(unitDesc).toMatch(/isotope/i);
    expect(unitDesc).toMatch(/nuclides/i);

    useAnalyses(APOLLO);
    const answer = await read({ ...APOLLO_MGO, limit: 30 });
    const { data, text } = answer;
    const christian = data.analyses.find(({ publication }) => publication?.citation_number === 90);
    expect(christian?.publication).toMatchObject({
      bibcode: '1972afls.conf..206C',
      citation_number: 90,
      code: 'CHRISTIAN,1972',
      year: 1972,
    });
    expect(christian?.publication).not.toHaveProperty('doi');

    // Paper 84 (CHAPPELL,1973) has both DOI and BIBCODE upstream -> bibcode must stay absent.
    const chappell = data.analyses.find(({ publication }) => publication?.citation_number === 84);
    expect(chappell?.publication?.doi).toBe('10.1016/0012-821x(73)90062-9');
    expect(chappell?.publication).not.toHaveProperty('bibcode');

    const citedByNum = new Map(
      data.citation[0]?.publications.map((paper) => [paper.citation_number, paper]),
    );
    expect(citedByNum.get(90)).toMatchObject({ bibcode: '1972afls.conf..206C' });
    expect(citedByNum.get(109)).toMatchObject({ bibcode: '1973LPSC....4.1081C' });
    expect(citedByNum.get(84)).not.toHaveProperty('bibcode');
    expect(citedByNum.get(112)).not.toHaveProperty('bibcode');

    const christianPubLine =
      text.split('\n').find((line) => line.includes('**Publication:** CHRISTIAN,1972')) ?? '';
    expect(christianPubLine).toContain('**bibcode:** 1972afls.conf..206C');
    expect(christianPubLine).not.toContain('http');
    expect(christianPubLine).not.toContain('](');
    expectBothSurfaces(searchAnalyses, answer);
  });

  it('returns PetDB sample_comment, tephra, volcano, and volcano_number separately from analysis comment and omits them on Astromat (#41)', async () => {
    const earRecords = entriesOf('petdb-search-ear-tephra');
    const merWithAnalysisComment = {
      ...earRecords[0],
      analysisComment: 'Analysis-level note',
      sampleComment: 'PUMICE #3\nCollected <1 hr & fresh',
    };
    useAnalyses([merWithAnalysisComment, ...earRecords.slice(1)]);
    const petdbAnswer = await read(PETDB);
    const [mer, mer010e, aluto, suswa] = petdbAnswer.data.analyses;
    expect(mer?.comment).toBe('Analysis-level note');
    expect(mer?.sample).toMatchObject({
      name: 'MER108C',
      sample_comment: 'PUMICE #3\nCollected <1 hr & fresh',
      tephra: 'PUMICE #3',
      volcano: 'BOSET-BERICHA',
      volcano_number: '221210',
    });
    expect(mer010e?.sample).toMatchObject({
      name: 'MER010E',
      sample_comment: 'NA (#3)',
      tephra: 'NA (#3)',
      volcano: 'CORBETTI',
      volcano_number: '221290',
    });
    expect(aluto?.sample).toMatchObject({
      name: 'WH_160210',
      volcano: 'ALUTO',
      volcano_number: '221270',
    });
    expect(aluto?.sample).not.toHaveProperty('sample_comment');
    expect(aluto?.sample).not.toHaveProperty('tephra');
    expect(suswa?.sample).toMatchObject({
      name: 'KS/94/49',
      sample_comment: 'RING TRENCH GROUP',
      volcano: 'SUSWA',
      volcano_number: '222110',
    });
    expect(suswa?.sample).not.toHaveProperty('tephra');
    expectBothSurfaces(searchAnalyses, petdbAnswer);

    // Astromat analyses omit all four fields.
    useAnalyses(APOLLO.slice(0, 2));
    const astromatAnswer = await read(ASTROMAT);
    for (const analysis of astromatAnswer.data.analyses) {
      expect(analysis.sample).not.toHaveProperty('sample_comment');
      expect(analysis.sample).not.toHaveProperty('tephra');
      expect(analysis.sample).not.toHaveProperty('volcano');
      expect(analysis.sample).not.toHaveProperty('volcano_number');
    }
  });
});

/** Every page from the first to the last, each asked for with the cursor of the one before. */
async function walk(input: Arguments): Promise<Success<Page>[]> {
  const pages: Success<Page>[] = [];
  let cursor: string | undefined;
  do {
    if (pages.length > 100) throw new Error('The walk has no end.');
    const page = await read({ ...input, ...(cursor !== undefined && { cursor }) });
    pages.push(page);
    cursor = page.data.next_cursor;
  } while (cursor !== undefined);
  return pages;
}

const idsOf = (...pages: Success<Page>[]) =>
  pages.flatMap(({ data }) => data.analyses.map(({ analysis_id }) => analysis_id));

const readIn = (pages: readonly Success<Page>[]) =>
  pages.reduce((sum, { data }) => sum + data.analyses_read, 0);

/** The 26 whole-rock analyses of Apollo 15555 with MgO, three of them reprints. */
const APOLLO = entriesOf('astromat-search-apollo-15555-whole-rock');
const APOLLO_IDS = APOLLO.map(({ batchId }) => batchId);
const APOLLO_MGO = {
  database: 'astromat',
  samples: [APOLLO_15555],
  material: 'whole_rock',
  variables: ['MgO'],
};

describe('pages', () => {
  it('start with ten analyses in the order of the database, and say how to go on', async () => {
    useAnalyses(APOLLO, { count: () => 31 });
    const { data, notices, seen } = await read(APOLLO_MGO);
    expect(data.analyses.map(({ analysis_id }) => analysis_id)).toEqual(APOLLO_IDS.slice(0, 10));
    // The count is the database's own, right or not.
    expect(data).toMatchObject({ analyses_read: 10, filtered_here: [], matching_approx: 31 });
    expect(seen).toContain(`\`${data.next_cursor}\``);
    expect(notices).toEqual([]);
    // One request for analyses, for one more than is shown, which tells whether anything follows.
    expect(sent()).toEqual([
      [`/samples/${APOLLO_15555}`, {}],
      [
        '/search/results',
        {
          analysisTypes: 'rock::[WHOLE ROCK]',
          sample: `id::[${APOLLO_15555}]`,
          variables: 'MAJ::[MgO]',
        },
      ],
    ]);
    expect(database.searches()[0]?.size).toBe('11');
  });

  it('cite the papers on the page, those with most analyses first', async () => {
    useAnalyses(APOLLO);
    const { data } = await read(APOLLO_MGO);
    const [citation] = data.citation;
    expect(citation).toMatchObject({
      database: 'astromat',
      url: 'https://www.astromat.org',
      accessed: '2026-12-23',
      publication_count: 6,
    });
    expect(
      citation?.publications.map(({ citation_number, n_analyses }) => [
        citation_number,
        n_analyses,
      ]),
    ).toEqual([[112, 4], [7510, 2], ...[109, 572, 7607, 7948].map((number) => [number, 1])]);
    expect(citation?.publications[0]).toEqual({
      citation_number: 112,
      code: 'DAY,2007',
      year: 2007,
      doi: '10.1126/science.1133355',
      n_analyses: 4,
    });
  });

  it.each([3, 13, 25, 26, 100])('hold every analysis once, %i at a time', async (limit) => {
    useAnalyses(APOLLO);
    const pages = await walk({ ...APOLLO_MGO, limit });
    // Reprints among them, and nothing says which.
    expect(idsOf(...pages)).toEqual(APOLLO_IDS);
    expect(readIn(pages)).toBe(26);
    expect(pages).toHaveLength(Math.ceil(26 / limit));
    expect(pages.flatMap(({ notices }) => notices)).toEqual([]);
    expect(pages.at(-1)?.data).not.toHaveProperty('next_cursor');
  });

  it('can change their size on the way', async () => {
    useAnalyses(APOLLO);
    const first = await read({ ...APOLLO_MGO, limit: 5 });
    const second = await read({ ...APOLLO_MGO, limit: 50, cursor: first.data.next_cursor });
    expect(idsOf(first, second)).toEqual(APOLLO_IDS);
    expect(second.data).not.toHaveProperty('next_cursor');
  });

  /** Made up: analyses of three samples. */
  const SIZES = { 'sample-a-23456789012': 5, 'sample-b-23456789012': 0, 'sample-c-23456789012': 7 };
  const bySample = ({ sample = '' }: Readonly<Record<string, string>>): RawRecord[] =>
    Object.entries(SIZES)
      .filter(([id]) => sample.includes(`id::[${id}]`))
      .flatMap(([id, count]) =>
        rawRecords(count, (index) => ({ batchId: `${id}-${index}`, sampleId: id })),
      );
  const samples = Object.keys(SIZES);
  const several = { database: 'astromat', samples };
  const threeSamples = () => useAnalyses(bySample, { other: anySampleId });

  it.each([1, 4, 5, 6, 12])(
    'go from one sample to the next without a gap or a repeat, %i at a time',
    async (limit) => {
      threeSamples();
      const pages = await walk({ ...several, limit });
      expect(idsOf(...pages)).toEqual([
        ...Array.from({ length: 5 }, (_, index) => `sample-a-23456789012-${index}`),
        ...Array.from({ length: 7 }, (_, index) => `sample-c-23456789012-${index}`),
      ]);
      expect(readIn(pages)).toBe(12);
    },
  );

  it('count the matches of every sample, whichever the page holds', async () => {
    threeSamples();
    const first = await read({ ...several, limit: 3 });
    expect(first.data.matching_approx).toBe(12);
    expect(database.searches()).toHaveLength(1);
    const rest = await read({ ...several, limit: 100, cursor: first.data.next_cursor });
    expect(rest.data).toMatchObject({ analyses_read: 9, matching_approx: 12 });
  });

  it('cover both papers that share a DOI', async () => {
    useAnalyses(
      ({ citation }) =>
        [362, 501]
          .filter((number) => citation?.includes(`citationNum::[${number}]`))
          .flatMap((number) =>
            rawRecords(2, (index) => ({ batchId: `${number}-${index}`, citationNum: number })),
          ),
      {
        other: ({ parameters, url }) =>
          url.pathname.endsWith('/citations')
            ? json(recordedText(`petdb-citations-papers-${parameters.analysisTypes}`))
            : undefined,
      },
    );
    const pages = await walk({ doi: '10.2973/dsdp.proc.37.140.1977', limit: 3 });
    expect(idsOf(...pages)).toEqual(['362-0', '362-1', '501-0', '501-1']);
    expect(pages[0]?.data.resolved.filters[0]?.terms).toEqual(['362', '501']);
  });
});

describe('limit', () => {
  const many = () => rawRecords(750);

  it('is ten by default, and 350 at most without a word', async () => {
    useAnalyses(many());
    expect((await read(PETDB)).data.analyses).toHaveLength(10);
    const { data, notices } = await read({ ...PETDB, limit: 350 });
    expect(data.analyses).toHaveLength(350);
    expect(notices).toEqual([]);
  });

  it('above 350 is served at 350, with a notice', async () => {
    useAnalyses(many());
    const { data, notices, seen } = await read({ ...PETDB, limit: 351 });
    expect(data.analyses).toHaveLength(350);
    expect(data).toHaveProperty('next_cursor');
    expect(notices).toEqual(['limit was 351, above the maximum, so 350 was used.']);
    expect(seen).toContain(notices[0]);
    // The page after it takes the same limit.
    const pages = await walk({ ...PETDB, limit: 5_000 });
    expect(pages.map((page) => page.data.analyses.length)).toEqual([350, 350, 50]);
  });

  it.each([0, -1, 2.5, 'ten'])('of %s is refused before anything is asked for', async (limit) => {
    const failure = await fail({ ...PETDB, limit });
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain('limit');
    expect(sentTo(database.network)).toEqual([]);
  });
});

describe('a cursor', () => {
  const HINT =
    'Repeat the call with the filters that produced this cursor, or omit cursor to start again.';

  async function firstCursor(input: Arguments = { ...APOLLO_MGO, limit: 4 }): Promise<string> {
    const { data } = await read(input);
    if (data.next_cursor === undefined) throw new Error('This page has no cursor.');
    return data.next_cursor;
  }

  /** Checks that a call is refused for its cursor, and that it asks for no analyses. */
  async function expectRefused(input: Arguments): Promise<void> {
    const before = database.searches().length;
    expectFailure(await fail(input), { code: InvalidParams, hint: HINT, reason: 'invalid_cursor' });
    expect(database.searches()).toHaveLength(before);
  }

  beforeEach(() => useAnalyses(APOLLO, { other: anySampleId }));

  it.each<[string, Arguments]>([
    ['another variable', { variables: ['FeO'] }],
    ['one variable more', { variables: ['MgO', 'FeO'] }],
    ['no variables', { variables: [] }],
    ['another material', { material: 'any' }],
    ['no material', { material: '' }],
    ['another sample', { samples: ['WwlfCHUBT57IHjVo5rQ6'] }],
    ['a filter more', { sample_types: ['basalt'] }],
    ['a year', { year_from: 1_970 }],
  ])('is refused with %s', async (_what, change) => {
    await expectRefused({ ...APOLLO_MGO, ...change, cursor: await firstCursor() });
  });

  it('of one database is refused by the other', async () => {
    // A basalt is on record in both.
    const input = { sample_types: ['basalt'], variables: ['MgO'], material: 'whole_rock' };
    const cursor = await firstCursor({ ...input, database: 'astromat' });
    await expectRefused({ ...input, database: 'petdb', cursor });
    const { data } = await read({ ...input, database: 'astromat', cursor });
    expect(data.analyses[0]?.analysis_id).toBe(APOLLO_IDS[10]);
  });

  it.each<[string, (cursor: string) => string]>([
    ['cut short', (cursor) => cursor.slice(0, -1)],
    ['cut at its start', (cursor) => cursor.slice(1)],
    ['longer', (cursor) => `${cursor}A`],
    ['with another position', (cursor) => cursor.replace('52931-1-R-16', '52931-1-R-15')],
    ['with an index before it', (cursor) => `0.${cursor}`],
    ['in another case', (cursor) => cursor.toLowerCase()],
    ['an offset', () => '10'],
    ['an analysis ID', () => '52931-1-R-16'],
    ['made up', () => 'eyJvZmZzZXQiOjEwfQ=='],
  ])('is refused when it is %s', async (_how, damage) => {
    await expectRefused({ ...APOLLO_MGO, cursor: damage(await firstCursor()) });
  });

  it('is good with the same filters written otherwise', async () => {
    const cursor = await firstCursor();
    const { data } = await read({
      database: 'astromat',
      samples: APOLLO_15555,
      material: 'whole_rock',
      variables: 'mgo, ',
      features: [''],
      cursor: `  ${cursor}\n`,
    });
    expect(data.analyses[0]?.analysis_id).toBe(APOLLO_IDS[4]);
  });

  it('that is blank starts from the beginning', async () => {
    const { data } = await read({ ...APOLLO_MGO, cursor: ' ' });
    expect(data.analyses[0]?.analysis_id).toBe(APOLLO_IDS[0]);
  });

  it('can be used again, with the same page', async () => {
    const cursor = await firstCursor();
    const page = await read({ ...APOLLO_MGO, cursor });
    const again = await read({ ...APOLLO_MGO, cursor });
    expect(again.data).toEqual(page.data);
  });
});

const LAST_PAGE = 'No more analyses match these filters. This is the last page.';

describe('filters that are applied after reading', () => {
  /** All 30 analyses of the nine samples named `13-2`, from Uganda to Tonga. */
  const NINE = entriesOf('petdb-search-names-13-2');
  const idsAt = (...places: number[]) => places.map((place) => NINE[place]?.batchId);

  /** 182 km from the analyses of Sukulu in Uganda, and 267 km from the one of Olduvai. */
  const near = { latitude: -1, longitude: 34, radius_km: 200 };

  beforeEach(() => useAnalyses(NINE));

  it.each<[string, Arguments, readonly number[]]>([
    ['a circle', { near }, [0, 4, 7, 26]],
    ['a wider circle', { near: { ...near, radius_km: 270 } }, [0, 4, 6, 7, 26]],
    [
      // Two samples are east of it, one is west.
      'a polygon over the antimeridian',
      {
        polygon: [
          [176, -25],
          [-175, -25],
          [-175, -10],
          [176, -10],
        ],
      },
      [1, 3, 11, 12, 13, 14, 18, 19, 28],
    ],
    ['a variable in square brackets', { features: ['Loihi'], variables: ['CPX[MODE]'] }, [9]],
  ])('keep what matches and name themselves: %s', async (_what, filters, places) => {
    const { data } = await read({ ...filters, material: 'any', limit: 50 });
    expect(data.analyses.map(({ analysis_id }) => analysis_id)).toEqual(idsAt(...places));
    const names = Object.keys(filters).filter((name) => name !== 'features');
    expect(data.filtered_here).toEqual(names);
    expect(data).toMatchObject({ analyses_read: 30, matching_approx: 30 });
    expect(data).not.toHaveProperty('next_cursor');
  });

  it('are not sent, but for the box around an area and the group of a code in brackets', async () => {
    await read({ near, material: 'any' });
    await read({ features: ['Loihi'], material: 'any', variables: ['CPX[MODE]', 'MgO'] });
    const geoFeatures = 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]';
    expect(database.searches()).toEqual([
      { boundingBox: expect.stringMatching(/^topLeft::\[32\.2/), size: '500' },
      { geoFeatures, size: '500', variables: 'MODE||MAJ::[MgO]' },
    ]);
  });

  it.each<[string, Arguments, Readonly<Record<string, string>>]>([
    [
      'a box',
      { bbox: { west: 30, south: -5, east: 36, north: 1 } },
      { boundingBox: expect.stringMatching(/^topLeft::\[(?:30|29\.9)/) },
    ],
    [
      'a range of years',
      { features: ['Loihi'], year_from: 2_001, year_to: 2_008 },
      { geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]', publicationYears: '2001||2008' },
    ],
  ])('do not include %s, which is sent', async (_what, filters, parameters) => {
    const { data } = await read({ ...filters, material: 'any' });
    expect(database.searches()).toEqual([{ ...parameters, size: '11' }]);
    expect(data.filtered_here).toEqual([]);
  });

  it('keep the count of what was read right over all pages, and say when nothing is left', async () => {
    const pages = await walk({ near, material: 'any', limit: 2 });
    expect(pages.map((page) => idsOf(page))).toEqual([idsAt(0, 4), idsAt(7, 26), []]);
    // Each page counts what it passed over: 5, then 22, then the last 3.
    expect(pages.map(({ data }) => data.analyses_read)).toEqual([5, 22, 3]);
    expect(pages.map(({ notices }) => notices)).toEqual([[], [], [LAST_PAGE]]);
    expect(pages.at(-1)?.seen).toContain(LAST_PAGE);
  });

  it('give pages that are short or empty after 2,000 records, and say how to go on', async () => {
    // Made up: 4,500 analyses, one of which is inside the circle.
    const analyses = rawRecords(4_500, (index) => ({
      sampleGeometry: { coordinates: index === 2_345 ? [34, -1] : [0, 60], type: 'point' },
    }));
    useAnalyses(analyses);
    const pages = await walk({ ...PETDB, near });
    expect(pages.map(({ data }) => [data.analyses.length, data.analyses_read])).toEqual([
      [0, 2_000],
      [1, 2_000],
      [0, 500],
    ]);
    expect(pages.map(({ notices }) => notices)).toEqual([
      ['Read 2000 analyses to find 0 matches. More may follow; continue with cursor.'],
      ['Read 2000 analyses to find 1 match. More may follow; continue with cursor.'],
      [LAST_PAGE],
    ]);
    expect(pages[0]?.seen).toContain(pages[0]?.notices[0]);
    expect(idsOf(...pages)).toEqual([analyses[2_345]?.batchId]);
    // An empty page that isn't the last is no reason to look for a filter to blame.
    expect(sent().every(([route]) => route === '/search/results')).toBe(true);
  });

  it('give a short page when time runs out, and the next one goes on from there', async () => {
    // Made up: every answer takes 16 s, so that a third doesn't fit into 50.
    useAnalyses(rawRecords(1_600), { search: (page) => answerAfter(16_000, page) });
    const { data, notices } = await read({ ...PETDB, near });
    expect(data).toMatchObject({ analyses: [], analyses_read: 1_000 });
    expect(notices).toEqual([
      'Read 1000 analyses to find 0 matches. More may follow; continue with cursor.',
    ]);
    const rest = await read({ ...PETDB, near, cursor: data.next_cursor });
    expect(rest.data.analyses_read).toBe(600);
    expect(rest.notices).toEqual([LAST_PAGE]);
  });
});

describe('notices', () => {
  const ROCK_ONLY =
    'Covers rock analyses only (whole rock and glass; on Astromat also soil). Set material to mineral, inclusion, or another value for the rest.';
  const PARTS_LEFT_OUT =
    'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.';

  it.each<[string, Arguments, readonly string[]]>([
    ['PetDB without a material', { features: ['Loihi'] }, [ROCK_ONLY]],
    ['PetDB with rock', { features: ['Loihi'], material: 'rock' }, []],
    ['PetDB with minerals', { features: ['Loihi'], minerals: ['olivine'] }, []],
    [
      'Astromat without a material',
      { database: 'astromat', samples: [APOLLO_15555] },
      [ROCK_ONLY, PARTS_LEFT_OUT],
    ],
    [
      'Astromat with rock',
      { database: 'astromat', samples: [APOLLO_15555], material: 'rock' },
      [PARTS_LEFT_OUT],
    ],
    ['Astromat with whole rock', APOLLO_MGO, []],
  ])('say what the material leaves out: %s', async (_where, input, expected) => {
    useAnalyses(APOLLO);
    const { notices, seen } = await read(input);
    expect(notices).toEqual(expected);
    for (const notice of expected) expect(seen).toContain(notice);
  });

  it('name a place that says more than what was asked for', async () => {
    useAnalyses(rawRecords(1));
    const { notices } = await read({ features: ['mid-ocean ridge'], material: 'any' });
    expect(notices).toEqual([
      'features "mid-ocean ridge" was read as SPREADING_CENTER > ARCTIC MID-OCEAN RIDGES, the only name on record that fits. The result covers that name alone.',
    ]);
  });

  it.each([
    [1, '1 record from the database could not be read and is left out.'],
    [2, '2 records from the database could not be read and are left out.'],
  ])('count records that cannot be read: %i', async (count, notice) => {
    // Made up: analyses without their list of values. More than one in ten would be another matter.
    const analyses = rawRecords(20).map((record, index) =>
      index < count ? { ...record, variables: null } : record,
    );
    useAnalyses(analyses);
    const { data, notices, seen } = await read({ ...PETDB, limit: 20 });
    expect(data.analyses).toHaveLength(20 - count);
    expect(data.analyses_read).toBe(20 - count);
    expect(notices).toEqual([notice]);
    expect(seen).toContain(notice);
  });

  it('count a record that cannot be read on one page only', async () => {
    const analyses = rawRecords(9).map((record, index) =>
      index === 4 ? { ...record, variables: null } : record,
    );
    useAnalyses(analyses);
    for (const limit of [1, 2, 3, 4, 5]) {
      const pages = await walk({ ...PETDB, limit });
      expect(idsOf(...pages)).toHaveLength(8);
      expect(readIn(pages)).toBe(8);
      expect(pages.flatMap(({ notices }) => notices)).toEqual([
        '1 record from the database could not be read and is left out.',
      ]);
    }
  });
});

describe('a latitude that no place has', () => {
  it('is shown as recorded, and its sample is counted once', async () => {
    const swapped = {
      sampleGeometry: { coordinates: [84.9, 99.85], type: 'point' },
      sampleId: hexId(7),
    };
    useAnalyses(rawRecords(3, (index) => (index < 2 ? swapped : {})));
    const { data, notices } = await read({ features: ['Loihi'] });
    expect(data.analyses[0]?.sample).toMatchObject({ latitude: 99.85, longitude: 84.9 });
    expect(notices).toContain(
      '1 sample has a latitude beyond 90 degrees, which no place has. Its latitude and longitude may be swapped on record.',
    );
  });
});

describe('when nothing matches', () => {
  /** Made up: how many values the database has under the filters of a count. */
  function useCounts(countOf: (parameters: Readonly<Record<string, string>>) => number): void {
    useAnalyses([], {
      other: ({ parameters, url }) => {
        const { size: _size, ...filters } = parameters;
        const isCount = url.pathname.endsWith('/variables') && Object.keys(filters).length > 0;
        if (!isCount) return;
        const docCount = countOf(filters);
        const major = { name: 'MAJ', docCount, subValues: [{ name: 'MgO', docCount }] };
        return json({ status: 'success', data: docCount > 0 ? [major] : [] });
      },
    });
  }

  it('the filter whose removal leaves the most values is named', async () => {
    useCounts(({ geoFeatures, taxons }) => (geoFeatures && taxons ? 0 : taxons ? 20 : 500));
    const { data, notices, seen } = await read({
      features: ['Iceland'],
      sample_types: ['harzburgite'],
      material: 'any',
    });
    expect(data).toMatchObject({ analyses: [], analyses_read: 0, matching_approx: 0 });
    expect(data).not.toHaveProperty('next_cursor');
    expect(notices).toEqual([
      'No analyses match all filters together. sample_types is the most restrictive; remove it, or call rockchem_list_terms with field variables and the other filters to see what exists.',
    ]);
    expect(seen).toContain(notices[0]);
  });

  it('variables that were not measured are named', async () => {
    useCounts(({ variables }) => (variables ? 0 : 500));
    const { notices } = await read({ ...PETDB, variables: ['Os', 'Re'] });
    expect(notices).toEqual([
      'These filters match data, but none for Os, Re. rockchem_list_terms with field variables and the same filters lists what was measured.',
    ]);
  });

  it.each<[string, Arguments, string]>([
    [
      'a circle',
      { near: { latitude: 0, longitude: 0, radius_km: 1 } },
      'No analyses match all filters together. near is the most restrictive; remove it, or call rockchem_list_terms with field variables and the other filters to see what exists.',
    ],
    [
      'a variable in square brackets',
      { features: ['Loihi'], variables: ['CPX[MODE]'] },
      'These filters match data, but none for CPX[MODE]. rockchem_list_terms with field variables and the same filters lists what was measured.',
    ],
  ])('what was read and dropped here shows which filter did it: %s', async (_what, input, text) => {
    useAnalyses(rawRecords(3));
    const { data, notices } = await read({ ...input, material: 'any' });
    expect(data).toMatchObject({ analyses: [], analyses_read: 3 });
    expect(notices).toEqual([text]);
    // Nothing more is asked for.
    expect(sent()).toHaveLength(1);
  });

  it('and nothing is left without the years, the years are blamed', async () => {
    useAnalyses([], {
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.publicationYears
          ? json({ status: 'success', data: [] })
          : undefined,
    });
    const { notices } = await read({
      ...PETDB,
      sample_types: ['harzburgite'],
      year_from: 1_801,
      year_to: 1_900,
    });
    expect(notices).toEqual([
      expect.stringMatching(/The publication year is the most restrictive; remove it, or call /),
    ]);
  });

  it('and the counts cannot be had, the answer is still an empty one', async () => {
    useAnalyses([], {
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/variables') && parameters.geoFeatures ? status(503) : undefined,
    });
    const { data, notices } = await read({ ...PETDB, variables: ['Os'] });
    expect(data.analyses).toEqual([]);
    expect(notices).toEqual([
      'No analyses match all filters together. Remove one, or call rockchem_list_terms with field variables and fewer filters to see what exists.',
    ]);
  });

  it('every other notice still comes with it', async () => {
    useAnalyses([]);
    const { notices } = await read({ features: ['Loihi'], limit: 500, year_from: 1_900 });
    expect(notices).toEqual([
      'limit was 500, above the maximum, so 350 was used.',
      expect.stringContaining('Covers rock analyses only'),
      expect.stringContaining('No analyses match all filters together.'),
    ]);
  });
});

/** The recorded papers on Lōʻihi, 1591 and 1592, behind the route that lists every paper. */
const loihiPapers: FakeDatabaseOptions = {
  other: ({ parameters, url }) => {
    if (!url.pathname.endsWith('/citations')) return;
    return json(
      parameters.analysisTypes === 'rock'
        ? recordedText('petdb-citations-papers-loihi')
        : { status: 'success', data: [] },
    );
  },
};

describe('inputs as clients send them', () => {
  beforeEach(() => useAnalyses(rawRecords(12)));

  it('blanks are unset', async () => {
    const { data } = await read({
      features: ['Loihi', ' '],
      database: '',
      material: ' ',
      sample_types: [''],
      tectonic_settings: [],
      minerals: '',
      components: [' ', ''],
      samples: [],
      bbox: '',
      near: '',
      polygon: [],
      expeditions: '',
      authors: [''],
      laboratories: [],
      publication: ' ',
      year_from: '',
      year_to: ' ',
      variables: ['', ' '],
      limit: '',
      cursor: '',
    });
    expect(data.analyses).toHaveLength(10);
    expect(data.resolved).toEqual({
      database: 'petdb',
      material: 'rock',
      filters: [
        { filter: 'features', input: 'Loihi', terms: ['OCEAN_ISLAND > LOIHI', 'SEAMOUNT > LOIHI'] },
      ],
      variables: [],
    });
    expect(sent()).toEqual([
      [
        '/search/results',
        { analysisTypes: 'rock', geoFeatures: 'OCEAN_ISLAND::[LOIHI]||SEAMOUNT::[LOIHI]' },
      ],
    ]);
  });

  it('text reads as a list, a number, or several variables', async () => {
    const { data } = await read({
      features: 'Loihi',
      material: 'any',
      variables: 'MgO, TiO2',
      limit: '3',
      year_from: '2000',
      year_to: '2000',
    });
    expect(data.analyses).toHaveLength(3);
    expect(data.resolved.variables.map(({ code }) => code)).toEqual(['MgO', 'TiO2']);
    expect(database.searches()[0]).toMatchObject({
      publicationYears: '2000||2000',
      size: '4',
      variables: 'MAJ::[MgO]||MAJ::[TiO2]',
    });
  });

  it.each([
    ['rock_types', ['harzburgite'], 'sample_types'],
    ['taxons', ['harzburgite'], 'sample_types'],
    ['places', ['Loihi'], 'features'],
    ['locations', ['Loihi'], 'features'],
    ['doi', '1591', 'publication'],
  ])('%s is the filter %s', async (alias, value, filter) => {
    useAnalyses(rawRecords(1), loihiPapers);
    const { data } = await read({ [alias]: value });
    expect(data.resolved.filters.map((echo) => echo.filter)).toEqual([filter]);
  });

  const HADJI = 'OPHIOLITE > ESFANDAGHEH–HADJI ABAD';
  const LOIHI = ['OCEAN_ISLAND > LOIHI', 'SEAMOUNT > LOIHI'];

  it.each<[string, string, string, readonly string[]]>([
    ['another case and spaces', 'features', '  loihi ', LOIHI],
    ['the letters of Hawaiian', 'features', 'Lōʻihi', LOIHI],
    ['a curly quote for an okina', 'features', 'Lo‘ihi', LOIHI],
    ['an accent in one character', 'features', 'Camag\u00fcey', ['OPHIOLITE > CAMAGÜEY']],
    ['an accent of its own', 'features', 'Camagu\u0308ey', ['OPHIOLITE > CAMAGÜEY']],
    ['no accent', 'features', 'Camaguey', ['OPHIOLITE > CAMAGÜEY']],
    ['a hyphen for a dash', 'features', 'Esfandagheh-Hadji Abad', [HADJI]],
    ['the dash itself', 'features', 'esfandagheh–hadji abad', [HADJI]],
    ['a curly apostrophe', 'features', 'Adrar N’Ajjer', ["VOLCANIC_FIELD > ADRAR N'AJJER"]],
    ['a curly apostrophe', 'authors', 'O’Hara', ["o'hara, M. J."]],
    ['an accent of its own', 'authors', 'Boe\u0308s, X.', ['Boës, X.']],
    // Recorded in both spellings.
    ['no accent', 'authors', 'Fruh-Green', ['Fruh-Green, G. L.', 'Früh-Green, G.']],
    ['another case', 'laboratories', 'laboratoire pierre süe', ['LABORATOIRE PIERRE SÜE']],
    [
      'plain hyphens',
      'laboratories',
      'Georg-August-Universität Göttingen',
      ['GEORG‐AUGUST‐UNIVERSITÄT GÖTTINGEN'],
    ],
    [
      'a plural',
      'sample_types',
      'Harzburgites',
      ['igneous > plutonic > ultramafic > HARZBURGITE', 'xenolith > HARZBURGITE'],
    ],
    ['a path', 'sample_types', 'igneous>volcanic > mafic', ['igneous > volcanic > mafic']],
  ])('a name with %s is found: %s %s', async (_how, filter, input, terms) => {
    if (filter === 'laboratories') {
      useAnalyses(
        rawRecords(12, () => ({
          variables: [{ ...rawValue('MgO', 7), laboratory: input }],
        })),
      );
    }
    if (filter === 'authors') {
      const rows = [
        {
          citationId: 'cit-ohara',
          citationNum: 9_001,
          citationCode: "O'HARA, 1990",
          citationTitle: 'Paper 1',
          citationPublicationYear: 1_990,
          citationIdentifiers: [],
          citationAuthors: [
            { sequence: 1, familyName: "O'Hara", fullName: "o'hara, m. j.", givenName: 'M J' },
          ],
          methods: [],
        },
        {
          citationId: 'cit-boes',
          citationNum: 9_002,
          citationCode: 'BOES, 1991',
          citationTitle: 'Paper 2',
          citationPublicationYear: 1_991,
          citationIdentifiers: [],
          citationAuthors: [
            { sequence: 1, familyName: 'Boës', fullName: 'boës, x.', givenName: 'X' },
          ],
          methods: [],
        },
        {
          citationId: 'cit-fruh',
          citationNum: 9_003,
          citationCode: 'FRUH-GREEN, 1992',
          citationTitle: 'Paper 3',
          citationPublicationYear: 1_992,
          citationIdentifiers: [],
          citationAuthors: [
            {
              sequence: 1,
              familyName: 'Fruh-Green',
              fullName: 'fruh-green, g. l.',
              givenName: 'G L',
            },
          ],
          methods: [],
        },
      ];
      useAnalyses(rawRecords(12), {
        other: ({ parameters, url }) =>
          url.pathname.endsWith('/citations')
            ? json({ status: 'success', data: parameters.analysisTypes === 'rock' ? rows : [] })
            : undefined,
      });
    }
    const { data } = await read({ [filter]: [input], material: 'any' });
    expect(data.resolved.filters).toEqual([{ filter, input: input.trim(), terms }]);
    expect(data.analyses).toHaveLength(10);
  });

  it.each([
    ['87Sr/86Sr', 'Sr87_Sr86'],
    ['εNd', 'E_Nd'],
    ['δ18O', 'DELTA_O18'],
    ['FeO*', 'FeOT'],
    ['total iron as FeO', 'FeOT'],
    [' osmium ', 'Os'],
  ])('the variable %s is %s', async (input, code) => {
    const { data } = await read({ ...PETDB, variables: [input] });
    expect(data.resolved.variables).toMatchObject([{ input: input.trim(), code }]);
  });

  it.each([
    '10.1029/92jb01707',
    '10.1029/92JB01707',
    'https://doi.org/10.1029/92JB01707',
    'http://dx.doi.org/10.1029/92JB01707',
    ' doi: 10.1029/92JB01707 ',
    'https://agupubs.onlinelibrary.wiley.com/doi/full/10.1029/92JB01707',
    '10.1029/92JB01707/full',
    'Garcia et al., https://doi.org/10.1029/92JB01707, accessed 3 May 2026',
    '1591',
    1_591,
    'citation 1591',
  ])('the paper %s is found', async (publication) => {
    useAnalyses(rawRecords(1), loihiPapers);
    const { data } = await read({ publication });
    expect(data.resolved.filters).toEqual([
      { filter: 'publication', input: String(publication).trim(), terms: ['1591'] },
    ]);
    expect(database.searches()).toMatchObject([{ citation: 'citationNum::[1591]' }]);
  });

  it.each([
    ['as recorded', 'ALV-526-6'],
    ['in another case', 'alv-526-6'],
    ['with en dashes', 'ALV–526–6'],
    ['with spaces around it', ' ALV-526-6 '],
    ['as an ID', '3ed01b2f00d103d14fc020557a7c6ee2'],
  ])('a sample is found %s', async (_how, sample) => {
    const { network } = installNamedSamples({
      analyses: entriesOf('petdb-search-names-two'),
      lookup: entriesOf('petdb-samples-lookup-alv-5'),
      profiles: entriesOf('petdb-samples-profile-names'),
    });
    const { data } = await read({ samples: [sample], material: 'any' });
    expect(data.analyses.map(({ analysis_id }) => analysis_id)).toEqual([
      '34f30a5e1b19dbefb9f470d27d277b43',
    ]);
    expect(network.requests.at(-1)?.parameters).toMatchObject({
      sample: 'id::[3ed01b2f00d103d14fc020557a7c6ee2]',
    });
  });

  it.each(['15555', ' 15555 ', 15_555])(
    'a lunar rock is found by its number: %j',
    async (sample) => {
      const { sent: requests } = installNamedSamples({
        analyses: APOLLO,
        lookup: entriesOf('astromat-samples-lookup-match'),
      });
      const { data } = await read({ ...APOLLO_MGO, samples: [sample] });
      expect(data.analyses.map(({ analysis_id }) => analysis_id)).toEqual(APOLLO_IDS.slice(0, 10));
      expect(requests().filter(([route]) => !route.startsWith('/vocabularies'))).toEqual([
        ['/samples/lookup', { q: '15555' }],
        ['/search/results', expect.objectContaining({ sample: `id::[${APOLLO_15555}]` })],
      ]);
    },
  );

  it('a mineral or a component sets the material', async () => {
    const olivine = await read({ minerals: 'olivine' });
    expect(olivine.data.resolved.material).toBe('mineral');
    const parts = await read({ database: 'astromat', components: ['chondrule'] });
    expect(parts.data.resolved.material).toBe('component');
    expect(database.searches().map(({ analysisTypes }) => analysisTypes)).toEqual([
      'mineral::[OLIVINE]',
      // Both groups have the name.
      expect.stringMatching(/^(?=.*component::\[CHONDRULE\])(?=.*inclusion::\[CHONDRULE\])/),
    ]);
  });
});

const HINTS = {
  no_filter:
    'Add at least one of sample_types, features, tectonic_settings, samples, minerals, components, an area, expeditions, authors, laboratories, methods, or publication. rockchem_list_terms lists the names each one accepts.',
  unknown_term:
    'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
  ambiguous_term:
    'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms.',
  unsupported_filter:
    'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.',
  conflicting_filters: 'Keep one of the inputs this error names and call this tool again.',
  invalid_area:
    'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.',
  too_many_variables: 'Request fewer variables, or split them across several calls to this tool.',
  upstream_busy: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
  upstream_unavailable:
    'Try again in a few minutes, or switch database if the other one covers what you need (sample IDs and citation numbers differ between databases).',
} as const;

describe('failures', () => {
  it.each([
    ['nothing', {}],
    ['blanks', { features: [''], samples: ' ' }],
    ['a material', { material: 'glass' }],
    ['a mineral material without a name', { material: 'mineral' }],
    ['years', { year_from: 2_000, year_to: 2_000 }],
    ['variables', { variables: ['MgO'] }],
    ['a database', { database: 'astromat' }],
  ])('no_filter for %s alone', async (_what, input) => {
    const reason = 'no_filter';
    expectFailure(await fail(input), { code: ValidationError, hint: HINTS[reason], reason });
    expect(sentTo(database.network)).toEqual([]);
  });

  it.each<['conflicting_filters' | 'invalid_area' | 'unsupported_filter', Arguments, string]>([
    [
      'unsupported_filter',
      { database: 'astromat', near: { latitude: 0, longitude: 0, radius_km: 5 } },
      'near',
    ],
    [
      'unsupported_filter',
      { database: 'astromat', tectonic_settings: ['volcanic arc'] },
      'tectonic_settings',
    ],
    ['unsupported_filter', { components: ['chondrule'] }, 'components'],
    [
      'conflicting_filters',
      {
        bbox: { west: 0, south: 0, east: 1, north: 1 },
        near: { latitude: 0, longitude: 0, radius_km: 5 },
      },
      'bbox',
    ],
    ['conflicting_filters', { minerals: ['olivine'], material: 'rock' }, 'minerals'],
    ['conflicting_filters', { minerals: ['olivine'], components: ['matrix'] }, 'components'],
    ['conflicting_filters', { features: ['Loihi'], year_from: 2_010, year_to: 2_000 }, 'year_from'],
    ['invalid_area', { bbox: { west: 0, south: 60, east: 1, north: 50 } }, 'south'],
    [
      'invalid_area',
      {
        polygon: [
          [0, 0],
          [1, 1],
          [0, 0],
        ],
      },
      'polygon',
    ],
    [
      'invalid_area',
      {
        polygon: [
          [0, 80],
          [120, 80],
          [-120, 80],
        ],
      },
      'pole',
    ],
  ])('%s from the input alone, %j', async (reason, input, named) => {
    const failure = await fail(input);
    expectFailure(failure, { code: ValidationError, hint: HINTS[reason], reason });
    expect(failure.message).toContain(named);
    expect(sentTo(database.network)).toEqual([]);
  });

  it.each<[string, Arguments, readonly string[]]>([
    ['a sample type', { sample_types: ['hartzburgite'] }, ['hartzburgite', 'HARZBURGITE']],
    ['a variable', { features: ['Loihi'], variables: ['MgO', 'Mgg'] }, ['Mgg', 'MgO']],
  ])('unknown_term with the nearest names: %s', async (_what, input, named) => {
    const reason = 'unknown_term';
    const failure = await fail(input);
    expectFailure(failure, { code: NotFound, hint: HINTS[reason], reason });
    for (const name of named) expect(failure.text).toContain(name);
    expect(sent()).toEqual([]);
  });

  it('unknown_term for one of several places names it, and offers an area', async () => {
    const failure = await fail({ features: ['Loihi', 'Atlantis Deep'] });
    expectFailure(failure, {
      code: NotFound,
      hint: 'Call rockchem_list_terms with field features and part of the name as query, or leave features out and set near or bbox to the coordinates of the place. Lunar samples and meteorites need database astromat.',
      reason: 'unknown_term',
    });
    expect(failure.text).toContain('Atlantis Deep');
    expect(sent()).toEqual([]);
  });

  it('unknown_term for a sample or a paper says which tool finds one', async () => {
    installNamedSamples({});
    expectFailure(await fail({ samples: ['Alende'] }), {
      code: NotFound,
      hint: 'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
      reason: 'unknown_term',
    });
    useAnalyses([], loihiPapers);
    expectFailure(await fail({ publication: '10.1029/93JB01707' }), {
      code: NotFound,
      hint: 'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.',
      reason: 'unknown_term',
    });
    expect(database.searches()).toEqual([]);
  });

  it.each<[string, Arguments]>([
    ['a place', { features: ['Antarctic'] }],
    ['a mineral', { minerals: ['chlor'] }],
  ])('ambiguous_term with its candidates: %s', async (_what, input) => {
    const reason = 'ambiguous_term';
    const failure = await fail(input);
    expectFailure(failure, { code: ValidationError, hint: HINTS[reason], reason });
    const { candidates } = failure.data as unknown as { candidates: { path: string }[] };
    expect(candidates.length).toBeGreaterThan(1);
    for (const { path } of candidates) expect(failure.text).toContain(path);
    expect(sent()).toEqual([]);
  });

  it('ambiguous_term for a name that nine samples have gives each ID and parent', async () => {
    installNamedSamples({ analyses: entriesOf('petdb-search-names-13-2') });
    const failure = await fail({ samples: ['13-2'] });
    expect(failure).toMatchObject({ code: ValidationError, data: { reason: 'ambiguous_term' } });
    const { candidates } = failure.data as unknown as {
      candidates: { id: string; parent: string }[];
    };
    expect(candidates).toHaveLength(9);
    for (const { id, parent } of candidates) {
      expect(failure.text).toContain(id);
      expect(failure.text).toContain(parent);
    }
  });

  it('too_many_variables', async () => {
    const elements = 'Ni Cr V Sc Co Cu Zn Ga Rb Sr Y Zr Nb Ba Hf Ta Th U'.split(' ');
    const reason = 'too_many_variables';
    // 14 lanthanides, 10 oxides, and 18 elements are 42.
    const failure = await fail({ ...PETDB, variables: ['REE', 'major oxides', ...elements] });
    expectFailure(failure, { code: ValidationError, hint: HINTS[reason], reason });
    const { data } = await read({
      ...PETDB,
      variables: ['REE', 'major oxides', ...elements.slice(2)],
    });
    expect(data.resolved.variables).toHaveLength(40);
    expect(database.searches()).toHaveLength(1);
  });

  it('upstream_busy when the database asks for fewer requests, with the wait', async () => {
    useAnalyses([], { search: () => status(429, { 'retry-after': '12' }) });
    const reason = 'upstream_busy';
    const failure = await fail(PETDB);
    expectFailure(failure, { code: RateLimited, hint: HINTS[reason], reason });
    expect(failure.data).toMatchObject({ retryAfter: 12, retryable: true });
  });

  it('upstream_busy for the calls that would wait too long, while the others are answered', async () => {
    useAnalyses(rawRecords(1));
    await read(PETDB);
    // Requests start a second apart, and none waits more than 30.
    const { value: results = [] } = await finish(() =>
      Promise.all(
        Array.from({ length: 45 }, (_, index) =>
          runToolContract(searchAnalyses, { ...PETDB, limit: index + 1 } as never),
        ),
      ),
    );
    const refused = results.filter(({ isError }) => isError);
    expect(refused.length).toBeGreaterThan(10);
    expect(results.length - refused.length).toBeGreaterThanOrEqual(30);
    for (const { structuredContent } of refused) {
      const { error } = structuredContent as {
        error: { code: number; data: { reason: string; retryAfter: number } };
      };
      expect(error).toMatchObject({ code: RateLimited, data: { reason: 'upstream_busy' } });
      expect(error.data.retryAfter).toBeGreaterThan(0);
    }
    // The first call, and one request for each that was answered.
    expect(database.searches()).toHaveLength(1 + results.length - refused.length);
  });

  it.each<[string, () => Answer, number, number]>([
    ['a server error', () => status(500), ServiceUnavailable, 1],
    ['a gateway error, tried twice', () => status(503), ServiceUnavailable, 2],
    ['no answer', () => hangs, Timeout, 2],
    // An answer of another form is no empty page.
    ['an error page', () => json('<html>'), ServiceUnavailable, 2],
  ])('%s fails the call, and nothing is started later', async (_what, answer, code, most) => {
    useAnalyses([], { search: answer });
    const failure = await fail(PETDB);
    expect(failure.code).toBe(code);
    expect(database.searches().length).toBeLessThanOrEqual(most);
    const { length } = database.network.requests;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(database.network.requests).toHaveLength(length);
    expect(Date.now() - STARTED_AT).toBeLessThanOrEqual(600_000 + 50_000);
  });

  it('a page that needs several requests fails when one of them does', async () => {
    useAnalyses(rawRecords(1_200), {
      search: (page, index) => (index === 0 ? page : status(503)),
    });
    const near = { latitude: 0, longitude: 0, radius_km: 1 };
    const failure = await fail({ ...PETDB, near });
    expect(failure.code).toBe(ServiceUnavailable);
  });

  it('a cancelled call ends then, and ends its request', async () => {
    const signals: AbortSignal[] = [];
    useAnalyses([], { search: () => holds(signals) });
    const failure = await fail(PETDB, leavesAfter(5_000));
    expect(failure.code).toBe(RequestCancelled);
    expect(failure.text).toContain('The caller has gone.');
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    expect(Date.now() - STARTED_AT).toBe(5_000);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(signals).toHaveLength(1);
  });

  it.each([
    ['features', Array(21).fill('Loihi')],
    ['samples', Array(51).fill('Allende')],
    ['variables', Array(21).fill('MgO')],
    ['material', 'granite'],
    ['database', 'georoc'],
    ['year_from', 1_700],
    ['near', { latitude: 91, longitude: 0, radius_km: 5 }],
  ])('a value that %s cannot take is refused under its name', async (field, value) => {
    const failure = await fail({ ...PETDB, [field]: value });
    expect(failure.code).toBe(InvalidParams);
    expect(failure.text).toContain(field);
    expect(sentTo(database.network)).toEqual([]);
  });
});

describe('unsafe authors and PetDB comma laboratories (#2 and #3)', () => {
  it('routes PetDB comma author via citation= and preserves cursor across author spellings', async () => {
    useAnalyses(rawRecords(3));
    const first = await read({ authors: ['White, W. M.'], material: 'any', limit: 2 });
    expect(first.data.analyses).toHaveLength(2);
    expect(first.data.next_cursor).toBeDefined();
    expect(first.text).toContain('White, W. M.');
    expect(database.searches()[0]?.citation).toBe('citationNum::[54]');
    expect(database.searches()[0]?.authors).toBeUndefined();

    // Same author written in another form accepts the cursor.
    const second = await read({
      authors: ['W. M. White'],
      material: 'any',
      limit: 2,
      cursor: first.data.next_cursor,
    });
    expect(second.data.analyses).toHaveLength(1);

    // Different author rejects the cursor.
    const badCursor = await fail({
      authors: ['De Min, A.'],
      material: 'any',
      cursor: first.data.next_cursor,
    });
    expectFailure(badCursor, {
      code: InvalidParams,
      reason: 'invalid_cursor',
      hint: 'Repeat the call with the filters that produced this cursor, or omit cursor to start again.',
    });
  });

  it('routes Astromat brace and paren authors via citation= while keeping CJK without parens direct', async () => {
    const zhuRow = {
      citationId: 'cit-3580',
      citationNum: 3_580,
      citationCode: 'ZHU, 2020',
      citationTitle: 'Meteorite study',
      citationPublicationYear: 2_020,
      citationIdentifiers: [],
      citationAuthors: [
        { sequence: 1, familyName: 'Zhu (朱柯)', fullName: 'zhu (朱柯), k.', givenName: 'K' },
      ],
      methods: [],
    };
    useAnalyses(rawRecords(2), {
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/citations')
          ? json({ status: 'success', data: parameters.analysisTypes === 'rock' ? [zhuRow] : [] })
          : undefined,
    });
    const direct = await read({
      database: 'astromat',
      authors: ['Zhu 朱, K. 柯.'],
      material: 'any',
    });
    expect(direct.data.analyses).toHaveLength(2);
    expect(database.searches()[0]?.authors).toBe('Zhu 朱, K. 柯.');
    expect(database.searches()[0]?.citation).toBeUndefined();
    expect(database.network.requests.some(({ url }) => url.pathname.endsWith('/citations'))).toBe(
      false,
    );

    const routed = await read({
      database: 'astromat',
      authors: ['Zhu (朱柯), K.'],
      material: 'any',
    });
    expect(routed.data.analyses).toHaveLength(2);
    expect(routed.text).toContain('Zhu (朱柯), K.');
    expect(database.searches()[1]?.citation).toBe('citationNum::[3580]');
    expect(database.searches()[1]?.authors).toBeUndefined();
  });

  it('filters PetDB comma laboratory locally on both surfaces and refuses un-narrowed calls', async () => {
    const COMMA_LAB = 'CEREGE, Université Aix-Marseille III';
    useAnalyses([
      {
        ...rawRecords(1)[0],
        batchId: hexId(1),
        variables: [{ ...rawValue('MgO', 7.1), laboratory: COMMA_LAB }],
      },
      {
        ...rawRecords(1)[0],
        batchId: hexId(2),
        variables: [{ ...rawValue('MgO', 8.2), laboratory: 'OTHER LAB' }],
      },
    ]);
    const page = await read({
      features: ['Loihi'],
      laboratories: [COMMA_LAB],
      material: 'any',
    });
    expect(page.data.analyses.map(({ analysis_id }) => analysis_id)).toEqual([hexId(1)]);
    expect(page.data.filtered_here).toEqual(['laboratories']);
    expect(page.text).toContain('**filtered_here:** laboratories');
    expect(database.searches()[0]?.laboratories).toBeUndefined();

    const unnarrowed = await fail({ laboratories: [COMMA_LAB], material: 'any' });
    expectFailure(unnarrowed, {
      code: ValidationError,
      reason: 'unsupported_filter',
      hint: 'Add another narrowing filter such as features, sample_types, authors, an area, or publication beside this laboratory.',
    });
  });

  it('fails as too_broad when PetDB author matches over 400 papers', async () => {
    const rows = Array.from({ length: 401 }, (_, i) => ({
      citationId: `cit-${i + 1}`,
      citationNum: i + 1,
      citationCode: `WHITE, ${1970 + (i % 40)}`,
      citationTitle: `Paper ${i + 1}`,
      citationPublicationYear: 1_970 + (i % 40),
      citationIdentifiers: [],
      citationAuthors: [
        { sequence: 1, familyName: 'White', fullName: 'white, w. m.', givenName: 'W M' },
      ],
      methods: [],
    }));
    useAnalyses(rawRecords(1), {
      other: ({ parameters, url }) =>
        url.pathname.endsWith('/citations')
          ? json({ status: 'success', data: parameters.analysisTypes === 'rock' ? rows : [] })
          : undefined,
    });
    const broad = await fail({ authors: ['White, W. M.'], material: 'any' });
    expectFailure(broad, {
      code: ValidationError,
      reason: 'too_broad',
      hint: 'Add author initials, fewer authors, or a year_from/year_to range to narrow the papers to 400 or fewer.',
    });
    expect(database.searches()).toEqual([]);
  });
});

describe('methods filter (#9)', () => {
  const ICELAND_TIMS = entriesOf('petdb-search-iceland-tims');
  const AUSTRALIA_METHODS = entriesOf('astromat-search-australia-methods');

  it('sends PetDB methods upstream, keeps only TIMS measurements per value, and drops mismatched analyses', async () => {
    useAnalyses(ICELAND_TIMS, {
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

    const page = await read({ features: ['Iceland'], methods: ['TIMS'], limit: 10 });
    expect(database.searches()[0]?.methods).toBe('THERMAL IONIZATION MASS SPECTROMETRY');
    expect(page.data.filtered_here).toEqual(['methods']);
    expect(page.text).toContain('**filtered_here:** methods');
    expect(page.data.analyses).toHaveLength(5);
    for (const item of page.data.analyses) {
      expect(item.values.length).toBeGreaterThan(0);
      expect(item.values.every(({ method }) => method === 'TIMS')).toBe(true);
    }
    expectBothSurfaces(searchAnalyses, page);

    // Hekla holds SiO2 by ICP-OES and Th/U by TIMS -> asking for SiO2 + TIMS drops every record.
    const empty = await read({
      features: ['Iceland'],
      methods: ['TIMS'],
      variables: ['SiO2'],
    });
    expect(empty.data.analyses).toEqual([]);
    expect(empty.notices).toContainEqual(
      expect.stringContaining('methods is the most restrictive'),
    );
  });

  it('omits Astromat methods upstream, filters EMP values locally, and refuses methods alone', async () => {
    useAnalyses(AUSTRALIA_METHODS);
    const page = await read({
      database: 'astromat',
      features: ['Australia'],
      methods: ['EMP'],
      limit: 2,
    });
    expect(database.searches()[0]?.methods).toBeUndefined();
    expect(page.data.filtered_here).toEqual(['methods']);
    expect(page.data.analyses).toHaveLength(2);
    for (const item of page.data.analyses) {
      expect(item.values.length).toBeGreaterThan(0);
      expect(item.values.every(({ method }) => method === 'EMP')).toBe(true);
    }
    expectBothSurfaces(searchAnalyses, page);

    const unnarrowed = await fail({ database: 'astromat', methods: ['EMP'] });
    expectFailure(unnarrowed, {
      code: ValidationError,
      reason: 'unsupported_filter',
      hint: 'Add another narrowing filter such as features, sample_types, authors, expeditions, samples, or publication beside methods on astromat.',
    });
  });
});

describe('unknown citation number (#37)', () => {
  const PETDB_PUB_HINT =
    'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.';
  const ASTROMAT_PUB_HINT =
    "Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on Earth's rocks are in database petdb.";

  it.each(['7455', 'citation 999999', '0999999', '#999999'])(
    'reuses a publication-only /search/results read and throws unknown_term with 0 extra probes for %j',
    async (publication) => {
      useAnalyses([]);
      const failure = await fail({ database: 'petdb', publication, material: 'any' });
      expectFailure(failure, { code: NotFound, hint: PETDB_PUB_HINT, reason: 'unknown_term' });
      expect(failure.data).toMatchObject({ field: 'publication', input: publication });
      // Main /search/results page only — zero duplicate probe and zero explainEmpty vocab counts.
      expect(database.searches()).toHaveLength(1);
      expect(
        database.network.requests.some(
          ({ parameters, url }) =>
            url.pathname.endsWith('/vocabularies/variables') &&
            Object.keys(parameters).some((key) => key !== 'size'),
        ),
      ).toBe(false);
    },
  );

  it('probes /search/results on filtered empty page and throws unknown_term before explainEmpty', async () => {
    useAnalyses([], {
      other: ({ parameters, url }) => {
        if (url.pathname.endsWith('/vocabularies/variables') && parameters.analysisTypes) {
          throw new Error('explainEmpty must not run for an unknown citation');
        }
        return;
      },
    });
    const failure = await fail({ publication: '999999' });
    expectFailure(failure, { code: NotFound, hint: PETDB_PUB_HINT, reason: 'unknown_term' });
    expect(failure.data).toMatchObject({ field: 'publication', input: '999999' });
    expect(database.searches()).toEqual([
      { analysisTypes: 'rock', citation: 'citationNum::[999999]', size: '11' },
      { citation: 'citationNum::[999999]', size: '1' },
    ]);
  });

  it('keeps normal empty result when citation exists in /search/results (including Astromat /citations-absent 575)', async () => {
    useAnalyses((parameters) =>
      parameters.analysisTypes === undefined && parameters.citation === 'citationNum::[1307]'
        ? recorded('petdb-search-citation-1307').data
        : [],
    );
    const petdbEmpty = await read({ publication: '1307', material: 'inclusion' });
    expect(petdbEmpty.data.analyses).toEqual([]);
    expect(petdbEmpty.notices).toContainEqual(
      expect.stringContaining('No analyses match all filters together.'),
    );

    disposeDatabaseSources();
    initDatabaseSources();
    useAnalyses((parameters) =>
      parameters.geoFeatures === undefined && parameters.citation === 'citationNum::[575]'
        ? recorded('astromat-search-citation-575').data
        : [],
    );
    const astromatEmpty = await read({
      database: 'astromat',
      features: ['Australia'],
      material: 'any',
      publication: '575',
    });
    expect(astromatEmpty.data.analyses).toEqual([]);
    expect(astromatEmpty.notices).toContainEqual(
      expect.stringContaining('No analyses match all filters together.'),
    );
    expect(database.searches().at(-1)).toEqual({ citation: 'citationNum::[575]', size: '1' });

    // Confirm Astromat unknown citation uses PetDB-pointing recovery hint.
    disposeDatabaseSources();
    initDatabaseSources();
    useAnalyses([]);
    const astromatMissing = await fail({
      database: 'astromat',
      publication: '999999',
      material: 'any',
    });
    expectFailure(astromatMissing, {
      code: NotFound,
      hint: ASTROMAT_PUB_HINT,
      reason: 'unknown_term',
    });
  });

  it('skips citation probe on cursor empty last page and keeps noMoreAnalyses', async () => {
    useAnalyses((parameters) => (parameters.afterKey ? [] : rawRecords(3)));
    const first = await read({ publication: '999999', material: 'any', limit: 2 });
    expect(first.data.analyses).toHaveLength(2);
    expect(first.data.next_cursor).toBeDefined();

    // Next page after the last record is empty.
    const last = await read({
      publication: '999999',
      material: 'any',
      limit: 2,
      cursor: first.data.next_cursor,
    });
    expect(last.data.analyses).toEqual([]);
    expect(last.notices).toEqual(['No more analyses match these filters. This is the last page.']);
    expect(database.searches()).toHaveLength(2);
  });

  it('makes zero citation probes when analysesRead > 0, malformed > 0, DOI resolved, or index caches citation', async () => {
    // 1. Local filter dropped all read records (analysesRead > 0).
    useAnalyses(rawRecords(2));
    const filteredOut = await read({
      publication: '999999',
      material: 'any',
      near: { latitude: -80, longitude: 0, radius_km: 1 },
    });
    expect(filteredOut.data.analyses).toEqual([]);
    expect(filteredOut.data.analyses_read).toBe(2);
    expect(database.searches()).toHaveLength(1);

    // 2. Malformed-only page (malformed > 0, analysesRead === 0).
    disposeDatabaseSources();
    initDatabaseSources();
    useAnalyses([{ ...rawRecords(1)[0], batchId: null }]);
    const malformedOnly = await read({ publication: '999999', material: 'any' });
    expect(malformedOnly.data.analyses).toEqual([]);
    expect(malformedOnly.notices).toContain(
      '1 record from the database could not be read and is left out.',
    );
    expect(database.searches()).toHaveLength(1);

    // 3. DOI-resolved empty page makes 0 probes and warms index so citation 6 also makes 0 probes.
    disposeDatabaseSources();
    initDatabaseSources();
    useAnalyses([]);
    const byDoi = await read({ publication: '10.1029/JB086iB10p09469', material: 'rock' });
    expect(byDoi.data.analyses).toEqual([]);
    expect(database.searches()).toHaveLength(1);

    const cachedNum = await read({ publication: '6', material: 'rock' });
    expect(cachedNum.data.analyses).toEqual([]);
    expect(database.searches()).toHaveLength(2);
  });

  it('appends citationUnchecked notice on transient probe failure on both surfaces', async () => {
    useAnalyses([], {
      search: (page, index) => (index >= 1 ? status(503) : page),
    });
    const answer = await read({ publication: 'citation 999999' });
    const unchecked =
      'Could not check whether citation 999999 exists in this database, so this empty result may mean an unknown citation number.';
    expect(answer.data.analyses).toEqual([]);
    expect(answer.notices).toContain(unchecked);
    expect(answer.seen).toContain(unchecked);
    expectBothSurfaces(searchAnalyses, answer);
  });

  it('rethrows caller cancellation during citation probe', async () => {
    const signals: AbortSignal[] = [];
    useAnalyses([], {
      search: (page, index) => (index >= 1 ? holds(signals) : page),
    });
    const failure = await fail({ publication: '999999' }, leavesAfter(5_000));
    expect(failure.code).toBe(RequestCancelled);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
  });
});

it('is declared as the design says', () => {
  expect(searchAnalyses.annotations).toEqual({
    readOnlyHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });
  expect(
    searchAnalyses.errors?.map(({ code, reason, recovery }) => [reason, code, recovery]),
  ).toEqual([
    [
      'limit_above_cap',
      ValidationError,
      'Lower the requested count to the stated maximum or less.',
    ],
    ['no_filter', ValidationError, HINTS.no_filter],
    ['unknown_term', NotFound, HINTS.unknown_term],
    ['ambiguous_term', ValidationError, HINTS.ambiguous_term],
    ['unsupported_filter', ValidationError, HINTS.unsupported_filter],
    ['conflicting_filters', ValidationError, HINTS.conflicting_filters],
    ['invalid_area', ValidationError, HINTS.invalid_area],
    ['too_many_variables', ValidationError, HINTS.too_many_variables],
    [
      'too_broad',
      ValidationError,
      'Add author initials, fewer authors, or a year_from/year_to range to narrow the papers to 400 or fewer.',
    ],
    [
      'invalid_cursor',
      InvalidParams,
      'Repeat the call with the filters that produced this cursor, or omit cursor to start again.',
    ],
    ['upstream_busy', RateLimited, HINTS.upstream_busy],
    ['upstream_unavailable', ServiceUnavailable, HINTS.upstream_unavailable],
    [
      'unsearchable_input',
      ValidationError,
      'Use the example for the indicated field or omit that filter.',
    ],
  ]);
});
