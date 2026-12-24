/**
 * @fileoverview A real DuckDB canvas for tests, in a temporary directory of its own, and a canvas
 * whose engine can't load.
 * @module tests/helpers/canvas
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@cyanheads/mcp-ts-core';
import { CanvasRegistry, DataCanvas, DuckdbProvider } from '@cyanheads/mcp-ts-core/canvas';
import { configurationError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';

/** The framework's own lifetimes. */
export const TTL_MS = 24 * 3_600_000;
/** `CANVAS_ABSOLUTE_CAP_MS` as the framework defaults it. */
export const ABSOLUTE_CAP_MS = 7 * 24 * 3_600_000;

const engineOptions = (directory: string) => ({
  defaultRowLimit: 10_000,
  exportRootPath: directory,
  memoryLimitMb: 256,
  schemaSniffRows: 100,
  tempRootPath: directory,
});

const limits = (maxCanvases: number) => ({
  absoluteCapMs: ABSOLUTE_CAP_MS,
  maxCanvasesPerTenant: maxCanvases,
  // No timer: a canvas expires by the clock when it is next asked for.
  sweeperIntervalMs: 0,
  ttlMs: TTL_MS,
});

/** Reads the clock when asked, so that a fake one installed later counts too. */
const now = () => Date.now();

/** A canvas service and what ends it. */
export interface TestCanvas {
  readonly canvas: DataCanvas;
  close(): Promise<void>;
}

/** A working canvas service. Call `close` when the tests are done. */
export function openCanvas(maxCanvases = 500): TestCanvas {
  const directory = mkdtempSync(join(tmpdir(), 'rockchem-test-'));
  const provider = new DuckdbProvider(engineOptions(directory));
  const canvas = new DataCanvas(provider, new CanvasRegistry(provider, limits(maxCanvases), now));
  return {
    canvas,
    async close() {
      await canvas.shutdown(createMockContext());
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/**
 * A tool whose calls all see one `ctx.state`, as calls to one server do. `runToolContract` gives every
 * call a new one, where nothing an earlier call stored can be found.
 */
export function sharingState<T extends { handler: (...args: never[]) => unknown }>(
  definition: T,
  state: Context['state'],
): T {
  const { handler } = definition as unknown as {
    handler: (input: unknown, ctx: Context) => unknown;
  };
  return {
    ...definition,
    handler: (input: unknown, ctx: Context) => handler(input, Object.assign(ctx, { state })),
  };
}

/** The text of a result's `content[]`. */
export function textOf(result: { readonly content: readonly object[] }): string {
  return result.content
    .flatMap((block) => ('text' in block && typeof block.text === 'string' ? [block.text] : []))
    .join('\n');
}

/** What DuckDB's provider does where its native part isn't installed: it can't make a canvas. */
class BrokenProvider extends DuckdbProvider {
  override initCanvas(): Promise<never> {
    return Promise.reject(configurationError('Cannot load @duckdb/node-api.'));
  }

  override healthCheck(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/** A canvas service without an engine. It holds nothing to close. */
export function brokenCanvas(): DataCanvas {
  const provider = new BrokenProvider(engineOptions(tmpdir()));
  return new DataCanvas(provider, new CanvasRegistry(provider, limits(500)));
}
