/**
 * @fileoverview Generated and hostile inputs through the four tools that look up terms, samples, and
 * papers, over a fake database that answers from the recordings. A call may end in an answer or in a
 * typed error, within its time budget. Each tool also runs with inputs drawn from names that exist.
 * @module tests/fuzz/lookup-tools.fuzz
 */

import { z } from '@cyanheads/mcp-ts-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSamples } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { listTerms } from '@/mcp-server/tools/definitions/list-terms.tool.js';
import { searchPublications } from '@/mcp-server/tools/definitions/search-publications.tool.js';
import { searchSamples } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import type { RawRecord } from '../helpers/fake-database.js';
import { type Answer, json, type SentRequest } from '../helpers/fake-network.js';
import {
  blankIn,
  COUNT,
  drawingFrom,
  expectSafe,
  FILTERS,
  type FuzzedTool,
  fuzz,
  oneOrMore,
  useFuzzTimers,
  VARIABLES,
} from '../helpers/fuzzing.js';
import { installNamedSamples } from '../helpers/named-samples.js';
import { recorded } from '../helpers/recorded.js';

const SEED = 20_261_224;

const entriesOf = (...names: string[]): RawRecord[] => names.flatMap((name) => recorded(name).data);

const APOLLO_15555 = 'QNKEkXQBpybrwNsBFdy-';

/** Both databases in one, since no name of a sample is in both. */
const SAMPLES = {
  analyses: entriesOf(
    'astromat-search-apollo-15555-whole-rock',
    'astromat-search-lunar-1971',
    'petdb-search-inclusion',
    'petdb-search-names-13-2',
    'petdb-search-names-two',
    'petdb-search-no-sample-id',
  ),
  locations: entriesOf('petdb-locations-samples-13-2', 'petdb-locations-samples-alv-5'),
  lookup: entriesOf(
    'astromat-samples-lookup-allende',
    'astromat-samples-lookup-several',
    'petdb-samples-lookup-13-2',
    'petdb-samples-lookup-alv-5',
    'petdb-samples-lookup-endash',
  ),
  profiles: entriesOf(
    'astromat-samples-profile',
    'astromat-samples-profile-allende',
    'petdb-samples-profile',
    'petdb-samples-profile-names',
  ),
};

const PAPERS = ['component', 'inclusion', 'mineral', 'rock'];
const TITLES = recorded('petdb-vocabularies-citationtitles-loihi').data;
const NOTES = recorded('petdb-citations-methods-1592').data;

/** The routes of papers, which the samples know nothing of. */
function papers({ parameters, url }: SentRequest): Answer | undefined {
  const [, , route, name, last] = url.pathname.split('/');
  const database = url.hostname.includes('astromat') ? 'astromat' : 'petdb';
  const list = (data: readonly unknown[]) => json({ status: 'success', data });
  if (last === 'methods') return list(NOTES);
  if (name === 'citationTitles') return list(TITLES);
  if (name === 'publicationYears') return list(entriesOf('petdb-vocabularies-publicationyears'));
  if (route !== 'citations') return;
  const part = parameters.analysisTypes ?? '';
  const isRecorded = PAPERS.includes(part) && !(database === 'petdb' && part === 'component');
  const loihi = database === 'petdb' && part === 'rock' ? ['petdb-citations-papers-loihi'] : [];
  return list(isRecorded ? entriesOf(`${database}-citations-papers-${part}`, ...loihi) : []);
}

beforeEach(() => {
  useFuzzTimers(Date.parse('2026-12-24T12:00:00Z'));
  initDatabaseSources();
  installNamedSamples({ ...SAMPLES, instead: papers });
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Names of samples as people write them, and an ID. */
const SAMPLE_NAMES = oneOrMore('15555', '15555,950', 'allende', '13-2', 'ALV–526–6', APOLLO_15555);
const PAGE = { limit: COUNT, offset: COUNT };

describe.each<[string, FuzzedTool, z.ZodRawShape]>([
  [
    'rockchem_list_terms',
    listTerms,
    {
      ...FILTERS,
      ...PAGE,
      field: z.enum([
        'variables',
        'sample_types',
        'features',
        'tectonic_settings',
        'materials',
        'minerals',
        'components',
        'expeditions',
        'authors',
        'laboratories',
        'publication_years',
        'databases',
      ]),
      query: blankIn(3, z.enum(['basalt', 'δ18O', 'Ni', "O'Hara", '?!', 'olivine  ', 'ICELAND'])),
      samples: blankIn(7, SAMPLE_NAMES),
      variables: blankIn(5, VARIABLES),
    },
  ],
  [
    'rockchem_search_samples',
    searchSamples,
    {
      ...FILTERS,
      ...PAGE,
      name: blankIn(2, z.enum(['13-2', 'alv-5', 'ALV–5', '1555', 'Allende', '|', '–'])),
      variables: blankIn(6, VARIABLES),
    },
  ],
  [
    'rockchem_get_samples',
    getSamples,
    {
      ...PAGE,
      database: FILTERS.database,
      samples: SAMPLE_NAMES,
      variables: blankIn(6, VARIABLES),
    },
  ],
  [
    'rockchem_search_publications',
    searchPublications,
    {
      ...FILTERS,
      ...PAGE,
      query: blankIn(3, z.enum(['loihi', 'Lōʻihi seamount', 'antarctic meteorite', 'the', '“'])),
      journal: blankIn(6, z.enum(['J PETROL', 'Earth and Planetary Science Letters', 'of'])),
      samples: blankIn(7, SAMPLE_NAMES),
      variables: blankIn(6, VARIABLES),
      include_methods: z.union([z.boolean(), z.enum(['true', 'false', ''])]),
    },
  ],
])('%s', (_name, tool, fields) => {
  it('is safe with generated and hostile inputs', async () => {
    expectSafe(await fuzz(tool, 100, SEED));
  });

  it('is safe with inputs that find something', async () => {
    const drawn = drawingFrom(tool, fields);
    expectSafe(await fuzz(drawn.tool, 120, SEED));
    // Enough of the calls got as far as an answer.
    expect(drawn.answers()).toBeGreaterThan(20);
  });
});
