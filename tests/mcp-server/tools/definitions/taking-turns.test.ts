/**
 * @fileoverview The two tools that compute over a whole scan leave room for other work while they do,
 * and stop when their caller has gone. Each call here reads a scan that is already cached, so it waits
 * for nothing outside the process, and every turn that other work gets is one the computation gave.
 * @module tests/mcp-server/tools/definitions/taking-turns
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleTable } from '@/mcp-server/tools/definitions/build-sample-table.tool.js';
import { summarizeValues } from '@/mcp-server/tools/definitions/summarize-values.tool.js';
import { disposeDatabaseSources, initDatabaseSources } from '@/services/database-sources.js';
import {
  type FakeDatabase,
  installFakeDatabase,
  rawRecords,
  rawValue,
} from '../../../helpers/fake-database.js';
import { useFuzzTimers } from '../../../helpers/fuzzing.js';
import { startOtherWork } from '../../../helpers/other-work.js';
import { type Arguments, callTool } from '../../../helpers/tool-calls.js';

/** None of them iron, which would ask the database for a count. */
const CODES = ['SiO2', 'TiO2', 'Al2O3', 'MgO', 'CaO'];

/** Made up: 2,000 analyses, each of a sample of its own, with 10,000 values together. */
const ANALYSES = rawRecords(2_000, (index) => ({
  variables: CODES.map((code, place) => rawValue(code, 1 + ((index * 7 + place) % 900) / 100)),
}));

const SCAN = { features: ['East Pacific Rise'], variables: CODES };

let database: FakeDatabase;

beforeEach(() => {
  useFuzzTimers(Date.parse('2026-12-23T12:00:00Z'));
  disposeDatabaseSources();
  initDatabaseSources();
  database = installFakeDatabase({ analyses: ANALYSES });
});

afterEach(() => {
  disposeDatabaseSources();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([
  ['rockchem_summarize_values', summarizeValues, { group_by: 'sample', per: 'analysis' }],
  // A page after the first stages nothing, so the call has no canvas to wait for.
  ['rockchem_build_sample_table', buildSampleTable, { per: 'analysis', offset: 10 }],
])('%s over a large scan', (_name, tool, options) => {
  const input: Arguments = { ...SCAN, ...options };
  const run = (signal?: AbortSignal) =>
    runToolContract(tool, input as never, { context: signal ? { signal } : {} });

  it('lets other work in before it answers', async () => {
    const first = await callTool(tool, input);
    const { length } = database.network.requests;

    const stop = startOtherWork();
    const answer = await run();
    expect(stop()).toBeGreaterThan(5);
    expect(answer.structuredContent).toEqual(first.structuredContent);
    expect(database.network.requests).toHaveLength(length);
  });

  it('stops in the middle when the call is cancelled', async () => {
    await callTool(tool, input);
    const stop = startOtherWork();
    await run();
    const whole = stop();

    const caller = new AbortController();
    const stopEarly = startOtherWork((turns) => {
      if (turns === 3) caller.abort(new Error('The caller has gone.'));
    });
    const { isError, structuredContent } = await run(caller.signal);
    const turns = stopEarly();
    expect(isError).toBe(true);
    expect(structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.RequestCancelled } });
    expect(turns).toBeLessThan(whole);
  });
});
