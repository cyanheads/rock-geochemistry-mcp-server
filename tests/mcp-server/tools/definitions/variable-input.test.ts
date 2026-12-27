/** @fileoverview tests/mcp-server/tools/definitions/variable-input.test.ts — variable resolution across data tools. */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildSampleTable } from '@/mcp-server/tools/definitions/build-sample-table.tool.js';
import { getSamples } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { listTerms } from '@/mcp-server/tools/definitions/list-terms.tool.js';
import { searchAnalyses } from '@/mcp-server/tools/definitions/search-analyses.tool.js';
import { searchPublications } from '@/mcp-server/tools/definitions/search-publications.tool.js';
import { searchSamples } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { installFakeDatabase } from '../../../helpers/fake-database.js';
import { refuse } from '../../../helpers/tool-calls.js';

beforeEach(() => {
  vi.useFakeTimers();
  initDatabaseSources();
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  [searchAnalyses, { publication: '1307' }],
  [searchSamples, { publication: '1307' }],
  [searchPublications, { publication: '1307' }],
  [listTerms, { field: 'materials' }],
  [getSamples, { samples: ['D36-1'] }],
  [summarizeValues, { publication: '1307' }],
  [buildSampleTable, { publication: '1307' }],
] as const)('refuses comma-only variables on case %#', async (tool, args) => {
  installFakeDatabase();
  const failure = await refuse(tool, { ...args, variables: [' ', ', , '] });
  expect(failure).toMatchObject({
    code: JsonRpcErrorCode.NotFound,
    data: { reason: 'unknown_term', input: ', ,', field: 'variables' },
  });
  expect(failure.text).toContain(', ,');
  expect(failure.text).toContain('unknown_term');
  expect(failure.data.recovery?.hint).toBeTruthy();
});
