/**
 * @fileoverview Describes the tables staged on a canvas: columns, units, missing counts, and where
 * the rows came from.
 * @module mcp-server/tools/definitions/dataframe-describe
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type CanvasCall, getCanvasBridge } from '../../../services/canvas/canvas-bridge.js';
import { renderCitations } from '../shared/citation.js';
import { notices } from '../shared/notices.js';
import { cell, renderResolved, renderScan, table } from '../shared/render.js';
import {
  blankAsUnset,
  noticesEnrichment,
  noticesTrailer,
  provenanceSchema,
} from '../shared/schemas.js';

const RECOVERIES = {
  canvas_not_found:
    'Run rockchem_build_sample_table again to stage the data, and use the canvas_id it returns.',
  missing_table: 'Omit table to list every table on this canvas.',
  canvas_unavailable:
    'This deployment has no SQL workspace. Page rockchem_build_sample_table with offset instead.',
} as const satisfies CanvasCall['recoveries'];

const describedTable = z
  .object({
    name: z.string().describe('Table name, for SQL.'),
    row_count: z.number().describe('Rows in the table.'),
    columns: z
      .array(
        z
          .object({
            name: z.string().describe('Column name, usable in SQL without quotes.'),
            type: z.string().describe('DuckDB type.'),
            unit: z.string().optional().describe('Unit of the values.'),
            variable: z
              .string()
              .optional()
              .describe(
                'Variable the column holds. A _n column counts the values behind the row, and _min and _max are their range.',
              ),
            missing: z.number().describe('Rows without a value.'),
          })
          .describe('One column.'),
      )
      .describe('Columns in order.'),
    ...provenanceSchema.shape,
    created_at: z.string().describe('When the table was staged, ISO 8601.'),
  })
  .describe('One staged table.');

/** `rockchem_dataframe_describe`. */
export const dataframeDescribe = tool('rockchem_dataframe_describe', {
  description:
    'Describe the tables staged on a canvas by rockchem_build_sample_table: columns with units and missing counts, row counts, the filters used, whether the scan was complete, and the citation. In a measurements table, method_note holds preparation and correction notes. Read this before writing SQL.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    canvas_id: CanvasIdSchema.describe('canvas_id from rockchem_build_sample_table.'),
    table: blankAsUnset(z.string().optional()).describe('One table. Unset, every table.'),
  }),

  output: z.object({
    tables: z.array(describedTable).describe('Staged tables, oldest first.'),
    expires_at: z
      .string()
      .describe(
        'When the canvas and its tables expire, ISO 8601. Using the canvas extends it. A busy server can drop a canvas sooner, after 10 minutes without use.',
      ),
  }),

  enrichment: noticesEnrichment,
  enrichmentTrailer: noticesTrailer,

  errors: [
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
      when: 'The canvas has no table of this name',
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
  ],

  async handler(input, ctx) {
    const { expiresAt, tables } = await getCanvasBridge().describe(input.canvas_id, input.table, {
      ctx,
      recoveries: RECOVERIES,
    });
    if (tables.length === 0) ctx.enrich({ notices: [notices.emptyCanvas] });
    return {
      tables: tables.map(({ columns, createdAt, name, provenance, rowCount }) => ({
        name,
        row_count: rowCount,
        columns: [...columns],
        ...provenance,
        created_at: createdAt,
      })),
      expires_at: expiresAt,
    };
  },

  format: ({ expires_at, tables }) => {
    const sections = tables.map(
      ({ citation, columns, created_at, filters, name, row_count, scan }) =>
        [
          `## \`${name}\``,
          `**Rows:** ${row_count} | **Staged:** ${created_at}`,
          // Code spans, because an escaped underscore in a name would be copied into SQL.
          table(
            ['Column', 'Type', 'Unit', 'Variable', 'Missing'],
            columns.map((column) => [
              `\`${column.name}\``,
              cell(column.type),
              cell(column.unit),
              cell(column.variable),
              cell(column.missing),
            ]),
          ),
          renderResolved(filters),
          renderScan(scan),
          renderCitations(citation),
        ].join('\n\n'),
    );
    const heading = `**Tables:** ${tables.length} | **Canvas expires:** ${expires_at}`;
    return [{ type: 'text', text: [heading, ...sections].join('\n\n') }];
  },
});
