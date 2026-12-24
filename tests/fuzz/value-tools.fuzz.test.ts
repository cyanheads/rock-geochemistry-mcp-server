/**
 * @fileoverview Generated and hostile inputs through the three tools that read values, over a fake
 * database that answers from the recordings. A call may end in an answer or in a typed error, within
 * its time budget.
 *
 * Generated text names no place or variable, so each tool also runs with inputs drawn from names that
 * exist, blanks, and numbers around the limits. Those calls read analyses, and each of their answers is
 * checked for the same data on both surfaces.
 * @module tests/fuzz/value-tools.fuzz
 */

import { z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleTable } from '@/mcp-server/tools/definitions/build-sample-table.tool.js';
import { searchAnalyses } from '@/mcp-server/tools/definitions/search-analyses.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { initCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import type { DatabaseId } from '@/services/types.js';
import { ABSOLUTE_CAP_MS, openCanvas, type TestCanvas, textOf } from '../helpers/canvas.js';
import { installFakeDatabase, searchPage } from '../helpers/fake-database.js';
import { expectSafe, type FuzzedTool, fuzz, oneOrMore, useFuzzTimers } from '../helpers/fuzzing.js';
import { readBack } from '../helpers/markdown.js';
import { recorded } from '../helpers/recorded.js';
import { unwritten } from '../helpers/tool-calls.js';

const SEED = 20_261_224;

const entriesOf = (name: string, most?: number) => recorded(name).data.slice(0, most);

/** Rocks, minerals, and inclusions with every oddity the recordings have. */
const ANALYSES: Readonly<Record<DatabaseId, readonly unknown[]>> = {
  petdb: [
    ...entriesOf('petdb-search-deviations'),
    ...entriesOf('petdb-search-inclusion'),
    ...entriesOf('petdb-search-mineral-olivine'),
    ...entriesOf('petdb-search-names-13-2', 12),
    ...entriesOf('petdb-search-names-two'),
    ...entriesOf('petdb-search-no-sample-id'),
    ...entriesOf('petdb-search-ratios-kimberlite'),
  ],
  astromat: [
    ...entriesOf('astromat-search-apollo-15555-whole-rock', 8),
    ...entriesOf('astromat-search-comma-in-number'),
    ...entriesOf('astromat-search-lunar-1971'),
    ...entriesOf('astromat-search-mineral-olivine'),
  ],
};

const BLANK = z.literal('');

/** Left blank in most inputs, since filters that are all set contradict each other. */
function rarely(schema: z.ZodType): z.ZodType {
  return z.union([...Array<typeof BLANK>(11).fill(BLANK), schema]);
}

const VARIABLES = z.array(
  z.enum([
    '87Sr/86Sr',
    'AGE',
    'FeO',
    'major oxides',
    'MgO',
    'mgo ',
    'Ni',
    'REE',
    'SiO2',
    'TE:Ni',
    'δ18O',
  ]),
);
const COUNT = z.union([BLANK, z.number().int().min(1).max(30), z.enum(['0', '1', '7', '100000'])]);
const DEGREES = z.number().min(-90).max(90);
const YEAR = z.number().int().min(1_960).max(2_026);

/** Filters that either database takes. */
const SHARED = {
  minerals: rarely(oneOrMore('olivine')),
  publication: rarely(z.string()),
  year_from: rarely(YEAR),
  year_to: rarely(YEAR),
};

/** Filters whose names exist in one database or the other, some of which it has no data for. */
const FILTERS = {
  petdb: {
    ...SHARED,
    database: z.literal('petdb'),
    features: oneOrMore('Loihi', ' iceland', 'mid-ocean ridge'),
    sample_types: rarely(oneOrMore('basalt', 'BASALTS', 'igneous > volcanic > mafic')),
    samples: rarely(oneOrMore('827e245c199e5ca0723cddf1c7ce9982')),
    tectonic_settings: rarely(oneOrMore('spreading center', 'back-arc basin')),
    material: z.enum(['', 'any', 'glass', 'inclusion', 'mineral', 'rock']),
    components: rarely(oneOrMore('chondrule')),
    authors: rarely(oneOrMore('O’Hara', 'Früh-Green, G.')),
    laboratories: rarely(oneOrMore('laboratoire pierre süe')),
    bbox: rarely(z.object({ west: DEGREES, south: DEGREES, east: DEGREES, north: DEGREES })),
    near: rarely(
      z.object({
        latitude: DEGREES,
        longitude: DEGREES,
        radius_km: z.number().min(0).max(2_100),
      }),
    ),
    polygon: rarely(z.array(z.array(DEGREES).min(2).max(2)).min(2).max(6)),
  },
  astromat: {
    ...SHARED,
    database: z.literal('astromat'),
    features: rarely(oneOrMore('Algeria', 'algeria ')),
    sample_types: oneOrMore('CI chondrite', 'basalt', 'LUNAR > BASALT'),
    samples: rarely(oneOrMore('QNKEkXQBpybrwNsBFdy-')),
    tectonic_settings: rarely(oneOrMore('spreading center')),
    material: z.enum(['', 'any', 'component', 'mineral', 'rock', 'whole_rock']),
    components: rarely(oneOrMore('chondrule', 'matrix')),
    expeditions: rarely(oneOrMore('APOLLO 15', 'apollo 12')),
    authors: rarely(oneOrMore('Albarède')),
  },
};

/**
 * The tool with inputs drawn from `fields` and the filters of one database, which it reads through its
 * own schema as always.
 */
function drawingFromEither(
  tool: FuzzedTool,
  fields: z.ZodRawShape,
): { answers(): number; readonly tool: FuzzedTool } {
  let answers = 0;
  const handler: FuzzedTool['handler'] = async (raw, ctx) => {
    const { data: input, error, success } = tool.input.safeParse(raw);
    if (!success) throw validationError(`The input is not valid: ${error.message}`);
    const answer = await tool.handler(input as never, ctx);
    const seen = readBack(textOf({ content: tool.format?.(answer as never) ?? [] }));
    const missing = unwritten(answer, seen);
    const isNull = (place: string) => place.endsWith(': null');
    expect(missing.filter((place) => !isNull(place))).toEqual([]);
    // The group of values that name none is written in words.
    if (missing.some(isNull)) expect(seen).toContain('none recorded');
    answers += 1;
    return answer;
  };
  const input = z.discriminatedUnion('database', [
    z.object({ ...FILTERS.petdb, ...fields }),
    z.object({ ...FILTERS.astromat, ...fields }),
  ]);
  return { answers: () => answers, tool: { ...tool, handler, input } as unknown as FuzzedTool };
}

let engine: TestCanvas;

beforeAll(() => {
  engine = openCanvas();
});

beforeEach(() => {
  useFuzzTimers(Date.parse('2026-12-23T12:00:00Z'));
  initDatabaseSources();
  initCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
  installFakeDatabase({
    other: ({ parameters, url }) => {
      const database = url.hostname.includes('astromat') ? 'astromat' : 'petdb';
      return url.pathname.endsWith('/search/results')
        ? searchPage(ANALYSES[database], parameters)
        : undefined;
    },
  });
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterAll(() => engine.close());

const PER = z.enum(['', 'analysis', 'sample']);

describe.each<[string, FuzzedTool, z.ZodRawShape]>([
  [
    'rockchem_summarize_values',
    summarizeValues,
    {
      variables: VARIABLES.min(1).max(3),
      group_by: z.enum([
        '',
        'expedition',
        'feature',
        'laboratory',
        'material',
        'method',
        'publication',
        'sample',
        'sample_type',
        'tectonic_setting',
        'year',
      ]),
      per: PER,
      max_analyses: COUNT,
      limit: COUNT,
      offset: COUNT,
    },
  ],
  [
    'rockchem_build_sample_table',
    buildSampleTable,
    {
      variables: VARIABLES.min(1).max(3),
      per: PER,
      require_all: z.boolean(),
      max_analyses: COUNT,
      limit: COUNT,
      offset: COUNT,
      canvas_id: rarely(z.enum(['0123456789', 'not a canvas'])),
    },
  ],
  [
    'rockchem_search_analyses',
    searchAnalyses,
    {
      variables: VARIABLES.max(3),
      limit: COUNT,
      cursor: rarely(z.enum(['0..AAAAAAAAAAAAAAAA', '10'])),
    },
  ],
])('%s', (_name, tool, fields) => {
  it('is safe with generated and hostile inputs', async () => {
    expectSafe(await fuzz(tool, 100, SEED));
  });

  it('is safe with inputs that find analyses', async () => {
    const drawn = drawingFromEither(tool, fields);
    expectSafe(await fuzz(drawn.tool, 32, SEED));
    // Enough of the calls got as far as an answer.
    expect(drawn.answers()).toBeGreaterThan(15);
  });
});
