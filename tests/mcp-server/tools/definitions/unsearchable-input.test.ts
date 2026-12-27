/** @fileoverview tests/mcp-server/tools/definitions/unsearchable-input.test.ts — meaningful queries across data tools. */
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
import { installNamedSamples, lookupEntry } from '../../../helpers/named-samples.js';
import { refuse, succeed } from '../../../helpers/tool-calls.js';

beforeEach(() => {
  vi.useFakeTimers();
  initDatabaseSources();
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(['--', '.', '#E?-4123', 'D36*'])('keeps literal sample fragments in %s', async (name) => {
  installNamedSamples({ lookup: [lookupEntry(`test${name}sample`, 'sample')] });
  const { data } = await succeed<{ total: number }>(searchSamples, { name });
  expect(data.total).toBe(1);
});

it('ignores search words for database descriptions', async () => {
  installNamedSamples();
  const { data } = await succeed<{ total: number }>(listTerms, {
    field: 'databases',
    query: '---',
    samples: ['??'],
  });
  expect(data.total).toBe(2);
});

it('preserves mixed names but refuses wildcard-only names after warming Astromat', async () => {
  const { sent } = installNamedSamples({
    lookup: [
      { name: 'DaG 670', sampleName: 'DAG670', sampleId: 'large', docCount: 88 },
      { name: 'DaG 067', sampleName: 'DAR AL GANI 67', sampleId: 'small', docCount: 16 },
      { name: 'W7029', sampleName: 'W7029*A27', sampleId: 'star', docCount: 442 },
    ],
  });
  const database = 'astromat';
  const first = await succeed<{ samples: { id: string }[] }>(searchSamples, {
    database,
    name: 'Dar al Gani 67',
    limit: 1,
  });
  expect(first.data.samples.map(({ id }) => id)).toEqual(['small']);
  const mixed = await succeed<{ samples: { id: string }[] }>(searchSamples, {
    database,
    name: 'W7029*A27',
  });
  expect(mixed.data.samples.map(({ id }) => id)).toEqual(['star']);
  for (const name of ['*', '??']) {
    const failure = await refuse(searchSamples, { database, name });
    expect(failure.data.reason).toBe('unsearchable_input');
    expect(failure.message).toContain('W7029*A27');
  }
  expect(sent()).toEqual([['/samples/lookup', { q: '' }]]);
});

it('accepts Unicode words and valid publication forms, including ordinary misses', async () => {
  installNamedSamples();
  for (const args of [
    { query: 'ε54Cr' },
    { journal: 'École' },
    { publication: '#1307' },
    { doi: 'https://doi.org/10.1234/unknown' },
    { publication: 'https://example.org/papers/10.1234/unknown/full' },
  ]) {
    await succeed(searchPublications, args);
  }
  const failure = await refuse(searchAnalyses, { publication: 'wrong' });
  expect(failure.data.reason).toBe('unknown_term');
});

for (const [tool, args, field] of [
  [searchSamples, { name: '*' }, 'name'],
  [searchSamples, { name: '??', database: 'astromat' }, 'name'],
  [searchSamples, { name: '＊ ？' }, 'name'],
  [searchSamples, { name: '\u200b' }, 'name'],
  [searchAnalyses, { samples: ['13-2', '*'] }, 'samples'],
  [summarizeValues, { samples: ['...'], variables: ['MgO'] }, 'samples'],
  [buildSampleTable, { samples: ['---'], variables: ['MgO'] }, 'samples'],
  [listTerms, { field: 'variables', samples: ['??'] }, 'samples'],
  [listTerms, { field: 'variables', query: '---' }, 'query'],
  [searchPublications, { query: '!?.' }, 'query'],
  [searchPublications, { journal: '...' }, 'journal'],
  [searchPublications, { samples: ['*'] }, 'samples'],
  [searchPublications, { publication: 'wrong' }, 'publication'],
  [searchPublications, { doi: '10.1234/' }, 'publication'],
] as const) {
  it(`refuses ${JSON.stringify(args)} before any lookup`, async () => {
    const { sent } = installNamedSamples();
    const failure = await refuse(tool, args);
    expect(failure).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'unsearchable_input', field },
    });
    expect(failure.message).toContain(field);
    expect(failure.text).toContain('unsearchable_input');
    expect(failure.text).toContain(field);
    expect(failure.data.recovery?.hint).toBeTruthy();
    expect(sent()).toEqual([]);
  });
}

it('answers each invalid detail input without reading any sample or vocabulary', async () => {
  const { sent } = installNamedSamples();
  const { data, seen } = await succeed<{ results: { found: boolean; guidance: string }[] }>(
    getSamples,
    { samples: ['*', '...', '*'] },
  );
  expect(data.results.map(({ found }) => found)).toEqual([false, false]);
  for (const result of data.results) expect(result.guidance).toContain('samples');
  expect(seen).toContain('D36-1');
  expect(sent()).toEqual([]);
});

it('keeps valid misses in order and defers the sixth distinct detail input', async () => {
  const { sent } = installNamedSamples();
  const { data } = await succeed<{ results: { input: string }[]; deferred: string[] }>(getSamples, {
    samples: ['??', ' ', 'absent', '*', '...', '??', '---', 'deferred'],
  });
  expect(data.results.map(({ input }) => input)).toEqual(['??', 'absent', '*', '...', '---']);
  expect(data.deferred).toEqual(['deferred']);
  expect(sent().filter(([route]) => route === '/samples/lookup')).toEqual([
    ['/samples/lookup', { q: 'absent' }],
  ]);
});
