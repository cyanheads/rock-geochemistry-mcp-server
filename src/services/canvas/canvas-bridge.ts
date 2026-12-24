/**
 * @fileoverview Stages tables on a DuckDB canvas with their provenance, and reads them back. It
 * works without a canvas too: staging then reports that there is none, and the rest fail as
 * `canvas_unavailable`.
 * @module services/canvas/canvas-bridge
 */

import { setImmediate } from 'node:timers/promises';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance, DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import {
  JsonRpcErrorCode,
  McpError,
  notFound,
  rateLimited,
  serviceUnavailable,
} from '@cyanheads/mcp-ts-core/errors';
import { idGenerator } from '@cyanheads/mcp-ts-core/utils';
import { type Provenance, provenanceSchema } from '../../mcp-server/tools/shared/schemas.js';
import type { SampleRow } from '../measurements/sample-rows.js';
import type { PerUnit, ReducedAnalysis, ResolvedVariable } from '../types.js';
import { type CanvasRows, createCallerSql, type SqlLimits } from './caller-sql.js';
import { type CanvasLimits, createCanvasBudget } from './canvas-budget.js';
import { measurementsContents, rowsContents, type TableContents } from './staged-tables.js';

/** Canvas failures a tool words for itself. */
type CanvasFailure =
  'canvas_capacity_exhausted' | 'canvas_not_found' | 'canvas_unavailable' | 'missing_table';

/**
 * The calling tool's context and its own recovery text for each failure it declares. The framework's
 * canvas errors arrive with a hint, which a tool's contract never replaces, so the bridge rethrows
 * them with this text and the original as `cause`. SQL errors keep the framework's hint.
 */
export interface CanvasCall {
  readonly ctx: Context;
  readonly recoveries: Readonly<Partial<Record<CanvasFailure, string>>>;
}

/** What to stage. */
export interface StageRequest {
  /** The analyses behind the rows, for the table of measurements. */
  readonly analyses: readonly ReducedAnalysis[];
  /** Stage beside earlier tables on this canvas. Unset, a new one is made. */
  readonly canvasId?: string;
  /** Names the rows table `samples_…` or `analyses_…`. */
  readonly per: PerUnit;
  readonly provenance: Provenance;
  /** Every row, not the page being returned. */
  readonly rows: readonly SampleRow[];
  /** In the order wanted. They name the value columns and tell the groups apart in a name clash. */
  readonly variables: readonly ResolvedVariable[];
}

/** Where the tables went. */
export interface StagedTables {
  readonly canvasId: string;
  /** ISO 8601. Extended each time the canvas is used. */
  readonly expiresAt: string;
  /** One row per value, with its reported form and source. */
  readonly measurementsTable: string;
  /** One row per sample or analysis, one column per variable. */
  readonly rowsTable: string;
}

/** One column of a staged table. */
interface DescribedColumn {
  /** Rows without a value, counted when the table was staged. */
  readonly missing: number;
  readonly name: string;
  /** DuckDB type. */
  readonly type: string;
  readonly unit?: string;
  /** Variable the column holds. */
  readonly variable?: string;
}

/** One staged table. */
interface DescribedTable {
  readonly columns: readonly DescribedColumn[];
  /** ISO 8601. */
  readonly createdAt: string;
  readonly name: string;
  readonly provenance: Provenance;
  readonly rowCount: number;
}

/** A canvas and its tables. */
interface CanvasDescription {
  /** ISO 8601. */
  readonly expiresAt: string;
  readonly tables: readonly DescribedTable[];
}

/** The canvas as the tools use it. */
export interface CanvasBridge {
  /**
   * Describes the staged tables. The canvas is acquired before any provenance is read, so an expired
   * one is reported as such.
   *
   * @param table - One table. Unset, every table.
   * @throws `canvas_not_found`, `missing_table`, `canvas_unavailable`
   */
  describe(
    canvasId: string,
    table: string | undefined,
    call: CanvasCall,
  ): Promise<CanvasDescription>;

  /**
   * Drops one table, and its provenance with the last table that shares it.
   *
   * @returns False when the table wasn't there.
   * @throws `canvas_not_found`, `canvas_unavailable`
   */
  drop(canvasId: string, table: string, call: CanvasCall): Promise<boolean>;

  /**
   * Runs one read-only `SELECT`.
   *
   * @param limit - Most rows to return, already capped.
   * @throws `canvas_not_found`, `missing_table`, `canvas_unavailable`, and the reasons of
   * `createCallerSql`
   */
  query(canvasId: string, sql: string, limit: number, call: CanvasCall): Promise<CanvasRows>;

  /**
   * Stages the rows and the measurements as two tables with explicit schemas, and stores their
   * provenance for as long as a canvas can live. Where the canvases held leave no room, the least
   * recently used ones that nobody used in the last minutes are dropped first.
   *
   * @returns `undefined` where there is no canvas, so the caller returns its rows alone.
   * @throws `canvas_not_found`, `canvas_capacity_exhausted`
   */
  stage(request: StageRequest, call: CanvasCall): Promise<StagedTables | undefined>;
}

/**
 * What `ctx.state` keeps for the two tables of one build. It is written after both, so a table
 * without one is still being staged.
 */
const frameSchema = z.object({
  createdAt: z.string(),
  provenance: provenanceSchema,
  tables: z.array(
    z.object({
      name: z.string(),
      rowCount: z.number(),
      columns: z.array(
        z.object({
          name: z.string(),
          type: z.string(),
          unit: z.string().exactOptional(),
          variable: z.string().exactOptional(),
          missing: z.number(),
        }),
      ),
    }),
  ),
});

type Frame = z.output<typeof frameSchema>;

function frameKey(canvasId: string, suffix: string): string {
  return `frame/${canvasId}/${suffix}`;
}

const SUFFIX_LENGTH = 5;
const SUFFIX_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** The part of a table's name that the two tables of one build share. */
function suffixOf(table: string): string | undefined {
  return /^(?:samples|analyses|measurements)_([a-z0-9]{5})$/.exec(table)?.[1];
}

/** Rows written before other requests get a turn, and a cancelled call is noticed. */
const ROWS_PER_TURN = 1_000;

/** Registers one table with its declared schema, and counts each column's missing values on the way. */
async function stageTable<T>(
  instance: CanvasInstance,
  name: string,
  { columns, sources }: TableContents<T>,
  signal: AbortSignal,
): Promise<Frame['tables'][number]> {
  const counted = columns.map((column) => ({ column, missing: 0 }));
  async function* rows() {
    let written = 0;
    for (const source of sources) {
      const row: Record<string, unknown> = {};
      for (const count of counted) {
        const value = count.column.read(source);
        if (value === undefined || value === '') count.missing += 1;
        else row[count.column.name] = value;
      }
      yield row;
      written += 1;
      if (written % ROWS_PER_TURN === 0) await setImmediate();
    }
  }
  const { rowCount } = await instance.registerTable(name, rows(), {
    schema: columns.map((column) => ({ name: column.name, type: column.type })),
    signal,
  });
  return {
    name,
    rowCount,
    columns: counted.map(({ column: { read: _read, ...declared }, missing }) => ({
      ...declared,
      missing,
    })),
  };
}

/** Whether the canvas asked for isn't there any more. */
function isGone(error: unknown): boolean {
  return error instanceof McpError && error.data?.reason === 'canvas_not_found';
}

/** The framework's canvas errors that the calling tool words. */
const REWORDED = ['canvas_capacity_exhausted', 'canvas_not_found', 'missing_table'] as const;

const AT_CAPACITY = 'This server holds as many staged tables as it can right now.';

/** The error as a cause. A cause's data is logged, so the canvas ID is taken out of it. */
function withoutCanvasId(error: McpError): McpError {
  if (error.data?.canvasId === undefined) return error;
  const { canvasId: _canvasId, ...data } = error.data;
  const copy = new McpError(error.code, error.message, data, { cause: error.cause });
  if (error.stack !== undefined) copy.stack = error.stack;
  return copy;
}

/** Gives a canvas error the calling tool's recovery. Any other error comes back as it is. */
function reword(error: unknown, { recoveries }: CanvasCall): unknown {
  if (!(error instanceof McpError)) return error;
  const { code, data = {}, literals, message } = error;
  const reason = REWORDED.find((known) => known === data.reason);
  if (!reason) return error;
  const hint = recoveries[reason];
  return new McpError(
    code,
    reason === 'canvas_capacity_exhausted' ? AT_CAPACITY : message,
    {
      reason,
      ...(data.tableName !== undefined && { tableName: data.tableName }),
      ...(data.retryable !== undefined && { retryable: data.retryable }),
      ...(hint !== undefined && { recovery: { hint } }),
    },
    { cause: withoutCanvasId(error), ...(literals && { literals }) },
  );
}

interface BridgeLimits {
  readonly canvases?: CanvasLimits;
  readonly sql?: SqlLimits;
}

/**
 * Creates the bridge.
 *
 * @param canvas - `core.canvas`. Absent when the provider is `none`.
 * @param maxLifetimeMs - The canvas's absolute lifetime, `CANVAS_ABSOLUTE_CAP_MS`, which the stored
 * provenance shares.
 * @param limits - Set in tests. Unset, `CANVAS_LIMITS` and `SQL_LIMITS`.
 */
export function createCanvasBridge(
  canvas: DataCanvas | undefined,
  maxLifetimeMs: number,
  limits: BridgeLimits = {},
): CanvasBridge {
  const budget = createCanvasBudget(limits.canvases);
  const runCallerSql = createCallerSql(limits.sql);
  let engineWorks = false;

  /**
   * Whether a failure to acquire means that there is no SQL workspace. Only making a canvas loads
   * DuckDB. Looking one up doesn't, so without DuckDB's native part every ID is unknown.
   */
  async function meansNoWorkspace(service: DataCanvas, error: unknown): Promise<boolean> {
    if (!(error instanceof McpError)) return false;
    if (error.code === JsonRpcErrorCode.ConfigurationError) return true;
    if (error.data?.reason !== 'canvas_not_found') return false;
    engineWorks ||= await service.healthCheck();
    return !engineWorks;
  }

  /** Acquires a canvas, a new one without an ID. `undefined` where there is no SQL workspace. */
  async function acquire(
    canvasId: string | undefined,
    call: CanvasCall,
  ): Promise<CanvasInstance | undefined> {
    if (!canvas) return;
    const { ctx } = call;
    if (canvasId !== undefined) budget.touch(canvasId);
    try {
      return await canvas.acquire(canvasId, ctx, { signal: ctx.signal });
    } catch (error) {
      if (canvasId !== undefined && isGone(error)) budget.forget(canvasId);
      if (!(await meansNoWorkspace(canvas, error))) throw reword(error, call);
      ctx.log.warning('The SQL workspace is unavailable.', { error: (error as McpError).message });
      return;
    }
  }

  /** Drops a canvas and what is stored for its tables. */
  async function dropCanvas(
    canvasId: string,
    tables: readonly string[],
    tenantId: string | undefined,
    { requestId, state, tenantId: caller, timestamp }: Context,
  ): Promise<void> {
    const suffixes = new Set(tables.map(suffixOf).filter((suffix) => suffix !== undefined));
    await Promise.allSettled([
      canvas?.drop(canvasId, {
        requestId,
        timestamp,
        ...(tenantId !== undefined && { tenantId }),
      }),
      // Another tenant's provenance can't be reached from here. It expires by itself.
      ...(tenantId === caller
        ? [...suffixes].map((suffix) => state.delete(frameKey(canvasId, suffix)))
        : []),
    ]);
  }

  /** Runs one step on a canvas that has to be there. */
  async function onCanvas<T>(
    canvasId: string,
    call: CanvasCall,
    step: (instance: CanvasInstance) => Promise<T>,
  ): Promise<T> {
    const instance = await acquire(canvasId, call);
    if (!instance) {
      const hint = call.recoveries.canvas_unavailable;
      throw serviceUnavailable('This server cannot stage or query tables.', {
        reason: 'canvas_unavailable',
        ...(hint !== undefined && { recovery: { hint } }),
      });
    }
    try {
      return await step(instance);
    } catch (error) {
      throw reword(error, call);
    }
  }

  return {
    async describe(canvasId, table, call) {
      const { ctx, recoveries } = call;
      const description = await onCanvas(canvasId, call, async (instance) => {
        const staged = await instance.describe({ signal: ctx.signal });
        const wanted = new Set(
          staged
            .map(({ name }) => name)
            .filter((name) => table === undefined || name === table.toLowerCase()),
        );
        const suffixes = new Set(
          [...wanted].map(suffixOf).filter((suffix) => suffix !== undefined),
        );
        const frames = await Promise.all(
          [...suffixes].map((suffix) => ctx.state.get(frameKey(canvasId, suffix), frameSchema)),
        );
        const tables = frames
          .filter((frame) => frame !== null)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .flatMap(({ createdAt, provenance, tables: pair }) =>
            pair
              .filter(({ name }) => wanted.has(name))
              .map((entry) => ({ ...entry, createdAt, provenance })),
          );
        return { expiresAt: instance.expiresAt, tables };
      });
      if (table !== undefined && description.tables.length === 0) {
        const hint = recoveries.missing_table;
        throw notFound(
          `No table named "${table}" is staged on this canvas.`,
          {
            reason: 'missing_table',
            tableName: table,
            ...(hint !== undefined && { recovery: { hint } }),
          },
          { literals: [table] },
        );
      }
      return description;
    },

    drop(canvasId, table, call) {
      const { ctx } = call;
      const name = table.toLowerCase();
      const suffix = suffixOf(name);
      return onCanvas(canvasId, call, async (instance) => {
        if (suffix === undefined || !(await instance.drop(name))) return false;
        budget.forgetTable(canvasId, name);
        const left = await instance.describe({ signal: ctx.signal });
        if (!left.some((other) => suffixOf(other.name) === suffix)) {
          await ctx.state.delete(frameKey(canvasId, suffix));
        }
        return true;
      });
    },

    query(canvasId, sql, limit, call) {
      return onCanvas(canvasId, call, (instance) => runCallerSql(instance, sql, limit, call.ctx));
    },

    async stage({ analyses, canvasId, per, provenance, rows, variables }, call) {
      const { ctx } = call;
      const existing = canvasId === undefined ? undefined : await acquire(canvasId, call);
      if (!canvas || (canvasId !== undefined && !existing)) return;
      const measurementCount = analyses.reduce((sum, one) => sum + one.measurements.length, 0);
      const claim = budget.claim(rows.length + measurementCount, canvasId);
      if (!claim) {
        const hint = call.recoveries.canvas_capacity_exhausted;
        throw rateLimited(AT_CAPACITY, {
          reason: 'canvas_capacity_exhausted',
          retryable: true,
          ...(hint !== undefined && { recovery: { hint } }),
        });
      }
      await Promise.all(
        claim.dropped.map((held) => dropCanvas(held.canvasId, held.tables, held.tenantId, ctx)),
      );
      let instance = existing;
      try {
        instance ??= await acquire(undefined, call);
      } finally {
        if (!instance) claim.cancel();
      }
      if (!instance) return;
      const suffix = idGenerator.generateRandomString(SUFFIX_LENGTH, SUFFIX_CHARACTERS);
      const rowsTable = `${per === 'sample' ? 'samples' : 'analyses'}_${suffix}`;
      const measurementsTable = `measurements_${suffix}`;
      try {
        const frame: Frame = {
          createdAt: new Date().toISOString(),
          provenance,
          tables: [
            await stageTable(
              instance,
              rowsTable,
              rowsContents({ per, rows, variables }),
              ctx.signal,
            ),
            await stageTable(
              instance,
              measurementsTable,
              measurementsContents(analyses),
              ctx.signal,
            ),
          ],
        };
        await ctx.state.set(frameKey(instance.canvasId, suffix), frame, {
          ttl: Math.ceil(maxLifetimeMs / 1_000),
        });
        claim.keep({
          canvasId: instance.canvasId,
          rowsByTable: new Map(frame.tables.map(({ name, rowCount }) => [name, rowCount])),
          tenantId: ctx.tenantId,
        });
      } catch (error) {
        claim.cancel();
        // Nobody has the ID of a canvas made for this call, so it goes whole.
        await Promise.allSettled(
          instance.isNew
            ? [canvas?.drop(instance.canvasId, ctx)]
            : [rowsTable, measurementsTable].map((name) => instance.drop(name)),
        );
        throw reword(error, call);
      }
      const { canvasId: id, expiresAt } = instance;
      return { canvasId: id, expiresAt, measurementsTable, rowsTable };
    },
  };
}

let bridge: CanvasBridge | undefined;

/** Creates the shared bridge. Called from `setup()`. */
export function initCanvasBridge(...options: Parameters<typeof createCanvasBridge>): void {
  bridge = createCanvasBridge(...options);
}

/** The shared bridge. */
export function getCanvasBridge(): CanvasBridge {
  if (!bridge) throw new Error('The canvas bridge is not initialized. Call initCanvasBridge().');
  return bridge;
}
