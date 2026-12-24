/**
 * @fileoverview Texts longer than any name on record. Matching a name takes work for each of its
 * characters against thousands of names, and nothing else runs meanwhile, so every tool refuses a text
 * past its limit before it looks anything up.
 * @module tests/mcp-server/tools/definitions/long-inputs
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleTable } from '@/mcp-server/tools/definitions/build-sample-table.tool.js';
import { getSamples } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { listTerms } from '@/mcp-server/tools/definitions/list-terms.tool.js';
import { searchAnalyses } from '@/mcp-server/tools/definitions/search-analyses.tool.js';
import { searchPublications } from '@/mcp-server/tools/definitions/search-publications.tool.js';
import { searchSamples } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { type FakeDatabase, installFakeDatabase } from '../../../helpers/fake-database.js';
import { refuse } from '../../../helpers/tool-calls.js';

const NAME = 200;
/** A title or an address with a DOI in it. */
const TEXT = 500;

/** The filters every tool shares, but `samples` and `publication`, which two tools don't have. */
const SHARED = [
  'sample_types',
  'features',
  'tectonic_settings',
  'minerals',
  'components',
  'expeditions',
  'authors',
  'laboratories',
] as const;

let database: FakeDatabase;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-23T12:00:00Z') });
  disposeDatabaseSources();
  initDatabaseSources();
  database = installFakeDatabase({});
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const CASES = [
  ...[summarizeValues, buildSampleTable, searchAnalyses].map((tool) => ({
    tool,
    needs: { variables: ['MgO'] },
    lists: [...SHARED, 'samples', 'variables'],
    texts: { publication: TEXT },
  })),
  {
    tool: searchSamples,
    needs: {},
    lists: [...SHARED, 'variables'],
    texts: { name: NAME, publication: TEXT },
  },
  { tool: getSamples, needs: { samples: ['15555'] }, lists: ['samples', 'variables'], texts: {} },
  {
    tool: searchPublications,
    needs: {},
    lists: [...SHARED, 'samples', 'variables'],
    texts: { journal: NAME, publication: TEXT, query: TEXT },
  },
  {
    tool: listTerms,
    needs: { field: 'features' },
    lists: [...SHARED, 'samples', 'variables'],
    texts: { publication: TEXT, query: NAME },
  },
];

describe.each(CASES)('$tool.name', ({ lists, needs, texts, tool }) => {
  it.each([
    ...lists.map((field) => ({ field, limit: NAME, isList: true })),
    ...Object.entries(texts).map(([field, limit]) => ({ field, limit, isList: false })),
  ])('refuses more than $limit characters in $field, before any request', async (input) => {
    const { field, isList, limit } = input;
    const long = 'x'.repeat(limit + 1);
    const refused = await refuse(tool, { ...needs, [field]: isList ? ['MgO', long] : long });
    expect(refused.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(refused.text).toContain(field);
    expect(refused.text).toContain(`${limit} characters`);
    expect(database.network.requests).toEqual([]);
  });
});

it('looks a name up that is as long as the limit', async () => {
  const refused = await refuse(summarizeValues, {
    variables: ['MgO'],
    features: ['x'.repeat(NAME)],
  });
  expect(refused.data.reason).toBe('unknown_term');
});
