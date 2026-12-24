/**
 * @fileoverview Text that no name or ID on record looks like, from a database and from a caller: it
 * stays in its place in the Markdown, reads back unchanged, and is refused with words to act on where
 * nothing can be done with it. The records are made up.
 * @module tests/mcp-server/tools/definitions/odd-text
 */

import { createHash } from 'node:crypto';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSamples } from '@/mcp-server/tools/definitions/get-samples.tool.js';
import { listTerms } from '@/mcp-server/tools/definitions/list-terms.tool.js';
import { searchAnalyses } from '@/mcp-server/tools/definitions/search-analyses.tool.js';
import { searchPublications } from '@/mcp-server/tools/definitions/search-publications.tool.js';
import { searchSamples } from '@/mcp-server/tools/definitions/search-samples.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { idSpan } from '@/mcp-server/tools/shared/render.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import {
  type FakeDatabaseOptions,
  installFakeDatabase,
  rawRecords,
} from '../../../helpers/fake-database.js';
import { json, type SentRequest } from '../../../helpers/fake-network.js';
import { recordedEntry } from '../../../helpers/recorded.js';
import {
  type Arguments,
  expectFailure,
  refuse,
  succeed,
  tablesOf,
} from '../../../helpers/tool-calls.js';

const LOIHI = { features: ['Loihi'], material: 'any' };
const ADDRESS = 'https://example.com/a_(b)?c=d|e';

let database: ReturnType<typeof installFakeDatabase>;

function useDatabase(options: FakeDatabaseOptions): void {
  database = installFakeDatabase(options);
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-23T12:00:00Z') });
  disposeDatabaseSources();
  initDatabaseSources();
  useDatabase({});
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('an ID', () => {
  it.each([
    ['a`b', '``a`b``'],
    ['a``b`c', '```a``b`c```'],
    ['`a', '`` `a ``'],
    ['a`', '`` a` ``'],
    [' a ', '`  a  `'],
    ['a|b', '<code>a\\|b</code>'],
    ['a\nb', '<code>a&#10;b</code>'],
    ['a\r\n\n# b', '<code>a&#13;&#10;&#10;\\# b</code>'],
  ])('%j is written so that it stays one ID', (id, written) => {
    expect(idSpan(id)).toBe(written);
  });

  it('starts no heading and ends no cell, whatever the database holds', async () => {
    const id = 'AB`|\n\n# Heading\n\n[x](https://example.com/) `';
    useDatabase({ analyses: rawRecords(2, () => ({ sampleId: id })) });
    const analyses = await succeed<{ analyses: { sample: { id: string } }[] }>(
      searchAnalyses,
      LOIHI,
    );
    expect(analyses.data.analyses[0]?.sample.id).toBe(id);
    expect(analyses.text.match(/^#.*$/gm)).toHaveLength(2);

    const listing = await succeed<{ samples: { id: string }[] }>(searchSamples, {
      features: ['Loihi'],
      year_from: 1_999,
      year_to: 2_001,
    });
    expect(listing.data.samples.map((sample) => sample.id)).toEqual([id]);
    const [[row] = []] = tablesOf(listing.text);
    expect(row?.id).toBe(`<code>${id}</code>`);
    expect(row?.database).toBe('petdb');
  });
});

describe('a comment', () => {
  it("keeps a comment's second line inside the quote", async () => {
    const analysisComment = 'first\n\n**Notice:** second\r\n# third';
    useDatabase({ analyses: rawRecords(1, () => ({ analysisComment })) });
    const { data, text } = await succeed<{ analyses: { comment: string }[] }>(
      searchAnalyses,
      LOIHI,
    );
    expect(data.analyses[0]?.comment).toBe(analysisComment);
    const lines = text.split('\n');
    const start = lines.findIndex((line) => line.startsWith('> first'));
    expect(lines.slice(start, start + 5)).toEqual([
      '> first\\',
      '> \\',
      '> \\*\\*Notice:\\*\\* second\\',
      '> \\# third',
      '',
    ]);
  });
});

describe('an address on record', () => {
  it('of a sample is a link that shows the address', async () => {
    const profile = {
      ...recordedEntry('petdb-samples-profile'),
      sampleIdentifiers: [
        { identifierType: 'IGSN', identifier: 'IE1', link: ADDRESS },
        { identifierType: 'OTHER', identifier: 'IE2', link: 'javascript:alert(1)' },
      ],
    };
    useDatabase({
      other: ({ url }: SentRequest) =>
        /\/samples\/(?!lookup)/.test(url.pathname)
          ? json({ status: 'success', data: [profile] })
          : undefined,
    });
    const { data, text } = await succeed<{ results: { sample: { identifiers: unknown } }[] }>(
      getSamples,
      { samples: ['827e245c199e5ca0723cddf1c7ce9982'], variables: ['MgO'] },
    );
    expect(data.results[0]?.sample.identifiers).toEqual([
      { type: 'IGSN', value: 'IE1', url: ADDRESS },
      { type: 'OTHER', value: 'IE2', url: 'javascript:alert(1)' },
    ]);
    expect(text).toContain(
      `- IGSN: IE1, [https://example.com/a\\_(b)?c=d\\|e](<https://example.com/a_(b)?c=d|e>)`,
    );
    expect(text).toContain('- OTHER: IE2, javascript:alert(1)\n');
  });

  it('of a paper is a link that shows the address', async () => {
    const recorded = recordedEntry('petdb-citations-rows');
    const paper = {
      ...recorded,
      citationIdentifiers: [{ identifierType: 'BIBCODE', identifier: '2001X', link: ADDRESS }],
    };
    useDatabase({
      other: ({ url }: SentRequest) =>
        url.pathname.endsWith('/citations')
          ? json({ status: 'success', data: [paper] })
          : undefined,
    });
    const { data, text } = await succeed<{ publications: { url: string }[] }>(searchPublications, {
      publication: String(recorded.citationNum),
    });
    expect(data.publications[0]?.url).toBe(ADDRESS);
    expect(text).toContain(
      `| [https://example.com/a\\_(b)?c=d\\|e](<https://example.com/a_(b)?c=d|e>)`,
    );
  });
});

describe('a cursor put together by hand', () => {
  const HINT =
    'Repeat the call with the filters that produced this cursor, or omit cursor to start again.';
  /** The canonical form of `LOIHI`. */
  const KEY = JSON.stringify([
    'petdb',
    [],
    [[], ['OCEAN_ISLAND > LOIHI', 'SEAMOUNT > LOIHI'], [], [], [], []],
    [],
    [],
    null,
    [null, null],
    [],
    null,
  ]);
  function make(index: number, after: string): string {
    const digest = createHash('sha256').update(JSON.stringify([index, after, KEY]));
    return `${index}.${after}.${digest.digest('base64url').slice(0, 16)}`;
  }

  it('that is well formed is accepted', async () => {
    useDatabase({ analyses: rawRecords(3) });
    const after = rawRecords(1)[0]?.batchId ?? '';
    const page = await succeed<{ analyses: unknown[] }>(searchAnalyses, {
      ...LOIHI,
      cursor: make(0, after),
    });
    expect(page.data.analyses).toHaveLength(2);
  });

  it.each([
    ['a request that does not exist', make(7, '')],
    ['a key longer than any', make(0, 'z'.repeat(300))],
    ['a very long key', make(0, 'z'.repeat(100_000))],
    ['half a character', make(0, 'z\ud800')],
  ])('with %s is refused as any other', async (_what, cursor) => {
    const failure = await refuse(searchAnalyses, { ...LOIHI, cursor });
    expectFailure(failure, {
      code: JsonRpcErrorCode.InvalidParams,
      hint: HINT,
      reason: 'invalid_cursor',
    });
    const searches = database.network.requests.filter(({ url }) => /search/.test(url.pathname));
    expect(searches).toEqual([]);
  });

  it('has a length limit in the schema', () => {
    expect(JSON.stringify(searchAnalyses.input.shape.cursor.toJSONSchema({ io: 'input' }))).toMatch(
      /"maxLength":\d+/,
    );
  });
});

describe('half a character in an input', () => {
  const HALF = 'ab\ud800c';
  const rock = { variables: ['MgO'], sample_types: ['basalt'] };

  it.each<[string, Parameters<typeof refuse>[0], Arguments, string]>([
    ['a sample name', searchSamples, { name: HALF }, 'name'],
    ['a sample', getSamples, { samples: [HALF] }, 'samples'],
    ['a place', summarizeValues, { ...rock, features: [HALF] }, 'features'],
    ['a variable', summarizeValues, { ...rock, variables: [HALF] }, 'variables'],
    ['a paper', searchAnalyses, { publication: HALF }, 'publication'],
    ['title words', searchPublications, { query: HALF }, 'query'],
    ['a journal', searchPublications, { journal: HALF }, 'journal'],
    ['words of a name', listTerms, { field: 'features', query: HALF }, 'query'],
  ])('is refused in %s, before any request', async (_what, tool, input, field) => {
    const refused = await refuse(tool, input);
    expect(refused.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(refused.text).toContain(field);
    expect(refused.text).toContain('half of a character');
    expect(database.network.requests).toEqual([]);
  });

  it('is not a whole character outside the first plane', async () => {
    const { data } = await succeed<{ total: number }>(listTerms, {
      field: 'features',
      query: 'Loihi 🌋',
    });
    // The ocean island and the seamount.
    expect(data.total).toBe(2);
  });
});
