/**
 * @fileoverview Runs one read-only `SELECT` over the tables on a canvas.
 * @module mcp-server/tools/definitions/dataframe-query
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type CanvasCall, getCanvasBridge } from '../../../services/canvas/canvas-bridge.js';
import { countLimit } from '../shared/count-limit.js';
import { notices } from '../shared/notices.js';
import { cell, table } from '../shared/render.js';
import { noticesEnrichment, noticesTrailer } from '../shared/schemas.js';

const RECOVERIES = {
  canvas_not_found:
    'Run rockchem_build_sample_table again to stage the data, and use the canvas_id it returns.',
  missing_table:
    'Call rockchem_dataframe_describe without table to list every table on this canvas.',
  canvas_unavailable:
    'This deployment has no SQL workspace. Page rockchem_build_sample_table with offset instead.',
} as const satisfies CanvasCall['recoveries'];

const rowLimit = countLimit({ name: 'limit', counts: 'Rows to return', default: 100, cap: 2_000 });

/** A list or struct is written as JSON. */
function sqlCell(value: unknown): string {
  switch (typeof value) {
    case 'boolean':
    case 'number':
    case 'string':
      return cell(value);
    default:
      return value === null ? '*NULL*' : cell(JSON.stringify(value));
  }
}

/** `rockchem_dataframe_query`. */
export const dataframeQuery = tool('rockchem_dataframe_query', {
  description:
    'Run one read-only SELECT in DuckDB SQL over the tables on a canvas. Join, aggregate, and correlate; column names and units come from rockchem_dataframe_describe.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    canvas_id: CanvasIdSchema.describe('canvas_id from rockchem_build_sample_table.'),
    sql: z
      .string()
      .trim()
      .min(1)
      .max(20_000)
      .describe(
        'One SELECT. In a measurements table, WHERE value IS NOT NULL AND repeats_analysis IS NULL keeps the values that the statistics use.',
      ),
    limit: rowLimit.schema,
  }),

  output: z.object({
    columns: z
      .array(z.string().describe('A column name.'))
      .describe(
        'Columns in order, named as the rows are keyed. A repeated name gets a number, a:1.',
      ),
    rows: z
      .array(z.looseObject({}).describe('One row, keyed by column.'))
      .describe(
        'In the text table, italic NULL means SQL NULL and a blank cell means empty text. DuckDB returns BIGINT, HUGEINT, and DECIMAL values as strings, COUNT(*) and the SUM of integers among them, and also NaN and Infinity. CAST to DOUBLE gives a number.',
      ),
    row_count: z.number().describe('Rows returned.'),
    truncated: z.boolean().describe('True when more rows matched than were returned.'),
  }),

  enrichment: noticesEnrichment,
  enrichmentTrailer: noticesTrailer,

  errors: [
    {
      reason: 'limit_above_cap',
      code: JsonRpcErrorCode.ValidationError,
      when: 'limit exceeds its maximum and clamping is disabled',
      recovery: 'Lower the requested count to the stated maximum or less.',
      thrownBy: 'service',
    },
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No live canvas has this ID',
      recovery: RECOVERIES.canvas_not_found,
      thrownBy: 'service',
    },
    {
      reason: 'missing_table',
      code: JsonRpcErrorCode.NotFound,
      when: 'The SQL names a table that is not on the canvas',
      recovery: RECOVERIES.missing_table,
      thrownBy: 'service',
    },
    {
      reason: 'canvas_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'This deployment has no SQL workspace',
      recovery: RECOVERIES.canvas_unavailable,
      thrownBy: 'service',
    },
    {
      reason: 'invalid_sql',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SELECT names an unknown column or function, or is not valid',
      recovery:
        'Fix the names or syntax the message points to; rockchem_dataframe_describe lists every table and column.',
      thrownBy: 'service',
    },
    {
      reason: 'sql_parse_error',
      code: JsonRpcErrorCode.ValidationError,
      when: 'DuckDB cannot parse the SQL',
      recovery:
        'Fix the names or syntax the message points to; rockchem_dataframe_describe lists every table and column.',
      thrownBy: 'service',
    },
    {
      reason: 'sql_execution_error',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SELECT fails on the data it reads, as with a cast that does not fit',
      recovery:
        'Fix the names or syntax the message points to; rockchem_dataframe_describe lists every table and column.',
      thrownBy: 'service',
    },
    {
      reason: 'non_select_statement',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL is not a SELECT',
      recovery: 'Send one read-only SELECT over the tables rockchem_dataframe_describe lists.',
      thrownBy: 'service',
    },
    {
      reason: 'multi_statement',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL holds more than one statement',
      recovery: 'Send one read-only SELECT over the tables rockchem_dataframe_describe lists.',
      thrownBy: 'service',
    },
    {
      reason: 'denied_function',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL calls a function that is not available here, such as one that reads files or engine settings or runs SQL from a string',
      recovery:
        'Leave out the function the message names, or use what it suggests, and query only the tables rockchem_dataframe_describe lists.',
      thrownBy: 'service',
    },
    {
      reason: 'query_too_complex',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SELECT multiplies its own columns, aliases, or subqueries beyond what one query may',
      recovery:
        'Use each column and alias fewer times in one expression, or aggregate with GROUP BY before combining values.',
      thrownBy: 'service',
    },
    {
      reason: 'result_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The result holds more than 500 columns',
      recovery:
        'Select at most 500 columns. Name the columns you need instead of selecting every column.',
      thrownBy: 'service',
    },
    {
      reason: 'query_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The SELECT ran for 30 seconds without finishing',
      recovery:
        'Filter with WHERE before joining, and join on a key such as sample_key, so that fewer rows are combined.',
      thrownBy: 'service',
    },
    {
      reason: 'query_out_of_memory',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SELECT needs more memory than one query may take',
      recovery:
        'Filter with WHERE before joining, join on a key such as sample_key, and collect fewer values into one list or text.',
      thrownBy: 'service',
    },
    {
      reason: 'sql_busy',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'Other queries, on this canvas or on others, held every turn too long',
      retryable: true,
      recovery: 'Repeat the same rockchem_dataframe_query call in a few seconds.',
      thrownBy: 'service',
    },
    {
      reason: 'denied_function_in_plan',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The query plan reaches a function that is not allowed',
      recovery: 'Send one read-only SELECT over the tables rockchem_dataframe_describe lists.',
      thrownBy: 'service',
    },
    {
      reason: 'sql_read_only',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL writes, or names a file',
      recovery: 'Send one read-only SELECT over the tables rockchem_dataframe_describe lists.',
      thrownBy: 'service',
    },
    {
      reason: 'plan_operator_not_allowed',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The query plan needs an operation that is not allowed',
      recovery: 'Send one read-only SELECT over the tables rockchem_dataframe_describe lists.',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const { notice, value: limit } = rowLimit.apply(input.limit);
    const { columns, rowCount, rows, truncated } = await getCanvasBridge().query(
      input.canvas_id,
      input.sql,
      limit,
      { ctx, recoveries: RECOVERIES },
    );
    const said = [...(notice ? [notice] : []), ...(truncated ? [notices.moreSqlRows] : [])];
    if (said.length > 0) ctx.enrich({ notices: said });
    return { columns: [...columns], rows: [...rows], row_count: rowCount, truncated };
  },

  format: ({ columns, row_count, rows, truncated }) => [
    {
      type: 'text',
      text: [
        `**Rows:** ${row_count} | **Truncated:** ${truncated}`,
        table(
          columns.map(cell),
          rows.map((row) => columns.map((column) => sqlCell(row[column]))),
        ),
      ].join('\n\n'),
    },
  ],
});
