/**
 * @fileoverview Runs the SELECT a caller sends, within what one call may take of a server that others
 * share: a result of a limited size, a limited time, and its turn.
 * @module services/canvas/caller-sql
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import {
  McpError,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { checkStatement } from './sql-check.js';

/** What one statement may take, and how many may run. */
export interface SqlLimits {
  readonly mostColumns: number;
  /**
   * Statements that run at once, each on another canvas. Each holds one of Node's four worker threads,
   * which staging needs too.
   */
  readonly mostRunning: number;
  readonly mostWaiting: number;
  /** Longest a statement runs once it has its turn. */
  readonly runMs: number;
  /** Longest wait for a turn. */
  readonly waitMs: number;
}

export const SQL_LIMITS: SqlLimits = {
  mostColumns: 500,
  mostRunning: 2,
  mostWaiting: 8,
  runMs: 30_000,
  waitMs: 20_000,
};

/** The result of one query. */
export interface CanvasRows {
  /** As the rows are keyed: DuckDB's client numbers a repeated name, `a` then `a:1`. */
  readonly columns: readonly string[];
  readonly rowCount: number;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  /** True when more rows matched than the limit. */
  readonly truncated: boolean;
}

/** Runs one SELECT on a canvas. */
export type RunCallerSql = (
  canvas: CanvasInstance,
  sql: string,
  limit: number,
  ctx: Context,
) => Promise<CanvasRows>;

const count = (value: number) => value.toLocaleString('en-US');

/* ------------------------------------------------------------------ */
/* One statement                                                       */
/* ------------------------------------------------------------------ */

/** What `json_serialize_sql` returns: the statements, or none where one is not a SELECT. */
const parseSchema = z.object({ statements: z.array(z.unknown()).default([]) });

const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

async function read(
  canvas: CanvasInstance,
  sql: string,
  limit: number,
  { mostColumns }: SqlLimits,
  signal: AbortSignal,
): Promise<CanvasRows> {
  // DuckDB reads a text only up to this character.
  if (sql.includes('\0')) {
    throw validationError('The SQL has a NUL character in it.', { reason: 'invalid_sql' });
  }
  const { rows: parses } = await canvas.query(`SELECT json_serialize_sql(${quoted(sql)}) AS tree`, {
    signal,
  });
  const { statements } = parseSchema.parse(JSON.parse(String(parses[0]?.tree)));
  if (statements.length !== 1) {
    // Not one SELECT. The canvas refuses it before it plans anything, and says why.
    await canvas.query(sql, { rowLimit: 1, signal });
    throw validationError('The SQL is not one SELECT.', { reason: 'non_select_statement' });
  }
  checkStatement(statements[0]);

  const { truncated: hasMoreColumns } = await canvas
    .query(`DESCRIBE ${sql}`, { rowLimit: mostColumns, signal })
    .catch(async (error: unknown) => {
      // What fails here fails by itself too, and then the message quotes only the caller's SQL.
      await canvas.query(sql, { rowLimit: 1, signal });
      throw error;
    });
  if (hasMoreColumns) {
    throw validationError(
      `This SELECT returns more than ${count(mostColumns)} columns, the most that one call returns.`,
      { reason: 'result_too_large' },
    );
  }
  const { columns, rows, rowCount, truncated } = await canvas.query(sql, {
    rowLimit: limit,
    signal,
  });
  return { columns, rows, rowCount, truncated: truncated === true };
}

/* ------------------------------------------------------------------ */
/* Turns                                                               */
/* ------------------------------------------------------------------ */

/**
 * Hands out turns, first come, first served. A canvas has one at a time, so that slow statements on one
 * leave a turn for the others.
 */
function createTurns({ mostRunning, mostWaiting, waitMs }: SqlLimits) {
  const running = new Set<string>();
  const waiting: { readonly canvasId: string; readonly go: () => void }[] = [];
  const canStart = (canvasId: string) => running.size < mostRunning && !running.has(canvasId);
  return {
    /** Whether a turn came. It didn't when too many wait, the wait got too long, or `signal` aborted. */
    async take(canvasId: string, signal: AbortSignal): Promise<boolean> {
      if (canStart(canvasId)) {
        running.add(canvasId);
        return true;
      }
      if (waiting.length >= mostWaiting) return false;
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const entry = { canvasId, go: () => resolve(true) };
      const giveUp = () => {
        const place = waiting.indexOf(entry);
        if (place === -1) return;
        waiting.splice(place, 1);
        resolve(false);
      };
      const late = AbortSignal.any([signal, AbortSignal.timeout(waitMs)]);
      waiting.push(entry);
      late.addEventListener('abort', giveUp, { once: true });
      try {
        return await promise;
      } finally {
        late.removeEventListener('abort', giveUp);
      }
    },

    /** Hands on the turn of a canvas. */
    give(canvasId: string): void {
      running.delete(canvasId);
      const place = waiting.findIndex((entry) => canStart(entry.canvasId));
      const [next] = place === -1 ? [] : waiting.splice(place, 1);
      if (!next) return;
      running.add(next.canvasId);
      next.go();
    },
  };
}

/**
 * Creates the function that runs every caller's SELECT, on any canvas.
 *
 * DuckDB heeds an interrupt only between steps, so a statement can outlast its time. The caller gets
 * an answer when the time is up, and the turn stays taken until the engine is done.
 *
 * It throws `result_too_large`, `query_timeout`, `query_out_of_memory`, `sql_busy`, `denied_function`,
 * `query_too_complex`, and the canvas's own SQL reasons.
 */
export function createCallerSql(limits: SqlLimits = SQL_LIMITS): RunCallerSql {
  const turns = createTurns(limits);
  return async (canvas, sql, limit, { signal }) => {
    signal.throwIfAborted();
    if (!(await turns.take(canvas.canvasId, signal))) {
      signal.throwIfAborted();
      throw serviceUnavailable(
        `No turn came free for this query. One runs at a time on a canvas, and ${limits.mostRunning} on the server.`,
        { reason: 'sql_busy', retryable: true },
      );
    }
    const timeUp = AbortSignal.timeout(limits.runMs);
    const stop = AbortSignal.any([signal, timeUp]);
    const { promise: stopped, reject } = Promise.withResolvers<never>();
    const onStop = () => reject(stop.reason);
    stop.addEventListener('abort', onStop, { once: true });
    const reading = read(canvas, sql, limit, limits, stop).finally(() =>
      turns.give(canvas.canvasId),
    );
    try {
      return await Promise.race([reading, stopped]);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof McpError && error.data?.reason === 'query_out_of_memory') {
        throw validationError(
          'The query needs more memory than one query may take.',
          { reason: 'query_out_of_memory' },
          { cause: error },
        );
      }
      if (!timeUp.aborted) throw error;
      throw timeout(
        `The query was still running after ${count(limits.runMs / 1_000)} seconds, the longest that one may take.`,
        { reason: 'query_timeout' },
      );
    } finally {
      stop.removeEventListener('abort', onStop);
    }
  };
}
