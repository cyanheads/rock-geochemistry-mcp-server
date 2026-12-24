/**
 * @fileoverview Deletes one staged table before its canvas expires.
 * @module mcp-server/tools/definitions/dataframe-drop
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { CanvasIdSchema } from '@cyanheads/mcp-ts-core/canvas';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type CanvasCall, getCanvasBridge } from '../../../services/canvas/canvas-bridge.js';
import { text } from '../shared/render.js';

const RECOVERIES = {
  canvas_not_found:
    'Nothing is left to delete. rockchem_build_sample_table stages data on a new canvas.',
  canvas_unavailable:
    'This deployment has no SQL workspace. Page rockchem_build_sample_table with offset instead.',
} as const satisfies CanvasCall['recoveries'];

/** `rockchem_dataframe_drop`. */
export const dataframeDrop = tool('rockchem_dataframe_drop', {
  description: 'Delete one table staged by rockchem_build_sample_table before its canvas expires.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },

  input: z.object({
    canvas_id: CanvasIdSchema.describe('canvas_id from rockchem_build_sample_table.'),
    table: z.string().trim().min(1).describe('Table to delete.'),
  }),

  output: z.object({
    table: z.string().describe('Table as given.'),
    dropped: z.boolean().describe('False when the canvas had no such table.'),
  }),

  errors: [
    {
      reason: 'canvas_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No live canvas has this ID',
      recovery: RECOVERIES.canvas_not_found,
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
    const dropped = await getCanvasBridge().drop(input.canvas_id, input.table, {
      ctx,
      recoveries: RECOVERIES,
    });
    return { table: input.table, dropped };
  },

  format: ({ dropped, table }) => [
    { type: 'text', text: `**Table:** ${text(table)} | **Dropped:** ${dropped}` },
  ],
});
