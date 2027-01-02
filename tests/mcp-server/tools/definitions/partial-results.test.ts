/**
 * @fileoverview Partial listings and failed lookups through the tool contracts and HTTP client.
 * @module tests/mcp-server/tools/definitions/partial-results
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getSamples } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { listTerms } from '@/mcp-server/tools/definitions/list-terms.tool.js';
import { searchAnalyses } from '@/mcp-server/tools/definitions/search-analyses.tool.js';
import { searchPublications } from '@/mcp-server/tools/definitions/search-publications.tool.js';
import { searchSamples } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import { installFakeDatabase, rawRecords } from '../../../helpers/fake-database.js';
import { hangs, json, status } from '../../../helpers/fake-network.js';
import { installNamedSamples } from '../../../helpers/named-samples.js';
import { recorded } from '../../../helpers/recorded.js';
import { leavesAfter, refuse, succeed } from '../../../helpers/tool-calls.js';

beforeEach(() => {
  vi.useFakeTimers();
  initDatabaseSources();
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const method = { field: 'methods', query: 'EMP' };
const selection = { publication: '1307', material: 'any', max_analyses: 4, variables: ['MgO'] };
const entries = (...data: unknown[]) => json({ status: 'success', data });

it('keeps an exact empty listing and never loads codes for an unqueried method list', async () => {
  const { network } = installNamedSamples();
  const empty = await succeed(searchSamples, { bbox: { west: -1, south: -1, east: 1, north: 1 } });
  expect(empty.data).toMatchObject({ total: 0, total_is_exact: true });
  const names = await succeed(listTerms, { field: 'methods' });
  expect(names.data).toMatchObject({ total: 101 });
  expect(network.requests.map(({ url }) => url.pathname)).toEqual([
    '/v5/locations/samples',
    '/v5/vocabularies/methods',
  ]);
});

it('distinguishes a true code miss from an unavailable index', async () => {
  installFakeDatabase();
  const miss = await succeed(listTerms, { ...method, query: 'unlistedXYZ' });
  expect(miss.data).toMatchObject({ total: 0 });
  expect(miss.seen).toContain('No methods name contains');
});

it('finishes a scan with exactly as many analyses as requested', async () => {
  const database = installFakeDatabase({ analyses: rawRecords(4) });
  const result = await succeed(summarizeValues, selection);
  expect(result.data).toMatchObject({ scan: [{ status: 'complete', analyses_read: 4 }] });
  expect(database.searches()).toHaveLength(2);
});

it('propagates a gateway timeout during name resolution', async () => {
  installFakeDatabase({ other: () => status(504) });
  const failure = await refuse(searchAnalyses, { samples: ['ALV-519-4-1'], material: 'any' });
  expect(failure).toMatchObject({
    code: -32004,
    data: { status: 504, reason: 'upstream_unavailable', retryable: true },
  });
  expect(failure.text).toContain('Try again in a few minutes');
});

it('propagates a continuation outage without caching a timed estimate', async () => {
  const database = installFakeDatabase({
    analyses: rawRecords(4),
    search: (page, index) => (index === 1 || index === 2 ? status(504) : page),
  });
  const failed = await refuse(summarizeValues, selection);
  expect(failed.data).toMatchObject({ reason: 'upstream_unavailable', status: 504 });
  expect(failed.text).toContain('Try again in a few minutes');
  const next = await succeed(summarizeValues, selection);
  expect(next.data).toMatchObject({ scan: [{ status: 'complete' }] });
  expect(database.searches()).toHaveLength(5);
});

it('fails a first sample scan on a 504 and defers later failures', async () => {
  let attempts = 0;
  installNamedSamples({
    profiles: [
      ...recorded('astromat-samples-profile').data,
      ...recorded('astromat-samples-profile-allende').data,
    ],
    instead: ({ url }) => {
      if (!url.pathname.endsWith('/results')) return;
      return ++attempts === 3 ? json({ data: [], count: 0, status: 'success' }) : status(504);
    },
  });
  const input = { database: 'astromat', samples: ['QNKEkXQBpybrwNsBFdy-', 'WwlfCHUBT57IHjVo5rQ6'] };
  const failed = await refuse(getSamples, input);
  expect(failed.data).toMatchObject({ reason: 'upstream_unavailable', status: 504 });
  const next = await succeed(getSamples, input);
  expect(next.data).toMatchObject({ deferred: ['WwlfCHUBT57IHjVo5rQ6'] });
});

it('keeps name matches before slicing but surfaces the outage on a code miss', async () => {
  installFakeDatabase({
    other: ({ url }) => (url.pathname.endsWith('/citations') ? status(502) : undefined),
  });
  const failure = await refuse(listTerms, method);
  expect(failure.data).toMatchObject({
    reason: 'upstream_unavailable',
    status: 502,
    retryable: true,
  });
  expect(failure.text).toContain('Try again in a few minutes');
  for (const offset of [0, 1]) {
    const result = await succeed(listTerms, { ...method, query: 'ELECTRON MICROPROBE', offset });
    expect(result.data).toMatchObject({ total: 1 });
    expect(result.seen).toContain('method codes');
  }
});

it('never turns cancellation during code lookup into a name match', async () => {
  installFakeDatabase({
    other: ({ url }) => (url.pathname.endsWith('/citations') ? hangs : undefined),
  });
  const failure = await refuse(
    listTerms,
    { ...method, query: 'ELECTRON MICROPROBE' },
    leavesAfter(3000),
  );
  expect(failure.code).toBe(JsonRpcErrorCode.RequestCancelled);
});

it('keeps discarded parents distinct from missing samples on cold and warm pages', async () => {
  const { network } = installNamedSamples({
    locations: [
      { samples: [{ docCount: 'bad' }, { docCount: 3 }] },
      { samples: [{ docCount: 4, sampleName: 'A', sampleId: 'one' }] },
    ],
  });
  for (const offset of [0, 1]) {
    const page = await succeed(searchSamples, { publication: '1307', offset });
    expect(page.data).toMatchObject({ total: 1, total_is_exact: false });
    expect(page.seen).toContain('1 entry in sample locations');
    expect(page.seen).not.toContain('request limit');
  }
  expect(network.requests).toHaveLength(1);
});

it('distinguishes discarded analyses from set-aside measurements', async () => {
  installFakeDatabase({ analyses: [null, ...rawRecords(1)] });
  const result = await succeed(searchSamples, { database: 'astromat', publication: '1307' });
  expect(result.data).toMatchObject({ total: 1, total_is_exact: false });
  expect(result.seen).toContain('1 entry in analyses');
});

it('qualifies an empty lookup when no readable entries survive', async () => {
  installFakeDatabase({
    other: ({ url }) => (url.pathname.endsWith('/lookup') ? entries(null) : undefined),
  });
  const result = await succeed(searchSamples, { name: 'test' });
  expect(result.data).toMatchObject({ total: 0, total_is_exact: false });
  expect(result.seen).toContain('entry in sample names');
});

it('counts nested vocabulary failures, including a miss against the cached vocabulary', async () => {
  installFakeDatabase({
    other: ({ url }) =>
      url.pathname.endsWith('/taxons')
        ? entries({
            name: 'IGNEOUS',
            docCount: 1,
            subValues: [
              null,
              { name: 'VOLCANIC', docCount: 1, subValues: [null, { name: 'BASALT', docCount: 1 }] },
            ],
          })
        : undefined,
  });
  const result = await succeed(listTerms, { field: 'sample_types' });
  expect(result.seen).toContain('2 entries in taxons vocabulary');
  const miss = await refuse(searchSamples, { sample_types: ['zzzzzz'] });
  expect(miss.data.reason).toBe('unknown_term');
  expect(miss.message).toContain('2 entries');
  expect(miss.text).not.toContain('All the names');
});

it('reports a partial index on code matches and per-paper losses on notes', async () => {
  installFakeDatabase({
    other: ({ url, parameters }) => {
      if (url.pathname.endsWith('/citations'))
        return parameters.analysisTypes === 'rock'
          ? entries(null, {
              citationNum: 1307,
              citationId: 'abc',
              methods: [{ methodCode: 'EMP', methodName: 'ELECTRON MICROPROBE' }],
            })
          : entries();
      if (url.pathname.endsWith('/abc/methods')) return entries(null, { methodCode: 'EMP' });
      return;
    },
  });
  const result = await succeed(listTerms, method);
  expect(result.data).toMatchObject({ total: 1 });
  expect(result.seen).toContain('1 entry in rock publications');
  const paper = await succeed(searchPublications, { publication: '1307', include_methods: true });
  expect(paper.seen).toContain('1 entry in rock publications');
  expect(paper.seen).toContain('1 entry in method notes for citation 1307');
  expect(paper.data).not.toHaveProperty('methods_deferred');
  const missing = await refuse(searchSamples, { publication: '10.1000/unknown' });
  expect(missing.data.reason).toBe('unknown_term');
  expect(missing.message).toContain('Could not read 1 entry');
});

it('warns about missing scoped titles even if none survived, including after cache reuse', async () => {
  installFakeDatabase({
    other: ({ url }) => (url.pathname.endsWith('/citationTitles') ? entries(null) : undefined),
  });
  for (const offset of [0, 1]) {
    const result = await succeed(searchPublications, { features: ['Iceland'], offset });
    expect(result.data).toMatchObject({ total: 0 });
    expect(result.seen).toContain('1 entry in citationTitles vocabulary');
    expect(result.seen).not.toContain('No papers match');
  }
});

it('distinguishes ten percent discarded from more than ten percent', async () => {
  installFakeDatabase({
    other: ({ url }) =>
      url.pathname.endsWith('/expeditions')
        ? entries(
            null,
            null,
            ...Array.from({ length: 18 }, (_, i) => ({ name: `Station ${i}`, docCount: 1 })),
          )
        : entries(
            null,
            null,
            ...Array.from({ length: 17 }, (_, i) => ({ name: `Author ${i}`, docCount: 1 })),
          ),
  });
  const partial = await succeed(listTerms, { field: 'expeditions', limit: 9999 });
  expect(partial.data).toMatchObject({ total: 18 });
  expect(partial.seen).toContain('2 entries in expeditions vocabulary');
  const failed = await refuse(listTerms, { field: 'authors' });
  expect(failed.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
  expect(failed.data.retryable).toBe(false);
});
