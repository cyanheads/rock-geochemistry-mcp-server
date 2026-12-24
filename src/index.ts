#!/usr/bin/env node
/**
 * @fileoverview rock-geochemistry-mcp-server MCP server entry point.
 * @module index
 */

import { createApp, disabledTool } from '@cyanheads/mcp-ts-core';
import { getServerConfig, hasCanvas } from './config/server-config.js';
import { buildInstructions } from './mcp-server/instructions.js';
import { buildSampleTable } from './mcp-server/tools/definitions/build-sample-table.tool.js';
import { dataframeDescribe } from './mcp-server/tools/definitions/dataframe-describe.tool.js';
import { dataframeDrop } from './mcp-server/tools/definitions/dataframe-drop.tool.js';
import { dataframeQuery } from './mcp-server/tools/definitions/dataframe-query.tool.js';
import { getSamples } from './mcp-server/tools/definitions/get-samples.tool.js';
import { listTerms } from './mcp-server/tools/definitions/list-terms.tool.js';
import { searchAnalyses } from './mcp-server/tools/definitions/search-analyses.tool.js';
import { searchPublications } from './mcp-server/tools/definitions/search-publications.tool.js';
import { searchSamples } from './mcp-server/tools/definitions/search-samples.tool.js';
import { summarizeValues } from './mcp-server/tools/definitions/summarize-values.tool.js';
import { initCanvasBridge } from './services/canvas/canvas-bridge.js';
import { disposeDatabaseSources, initDatabaseSources } from './services/database-sources.js';

// The framework reads this variable itself, with a default of `none`. Written back, both agree.
process.env.CANVAS_PROVIDER_TYPE = getServerConfig().canvasProvider;

const noWorkspace = {
  reason: 'The SQL workspace is turned off in this deployment.',
  hint: 'CANVAS_PROVIDER_TYPE=duckdb',
};
const noDrop = {
  reason: 'Deleting staged tables is turned off in this deployment. They expire with their canvas.',
  hint: 'ROCKCHEM_DATAFRAME_DROP_ENABLED=true',
};

await createApp({
  name: 'rock-geochemistry-mcp-server',
  title: 'rock-geochemistry-mcp-server',
  description:
    'Look up the measured chemistry of rocks, minerals, and meteorites from PetDB and Astromat, with statistics, sample tables, and source papers.',
  instructions: buildInstructions({ canvas: hasCanvas() }),
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  sessionMode: 'stateless',
  skills: 'skills',
  tools: [
    summarizeValues,
    buildSampleTable,
    searchAnalyses,
    searchSamples,
    getSamples,
    searchPublications,
    listTerms,
    ...[dataframeDescribe, dataframeQuery].map((definition) =>
      hasCanvas() ? definition : disabledTool(definition, noWorkspace),
    ),
    hasCanvas() && getServerConfig().dataframeDropEnabled
      ? dataframeDrop
      : disabledTool(dataframeDrop, hasCanvas() ? noDrop : noWorkspace),
  ],
  setup(core) {
    initDatabaseSources();
    initCanvasBridge(core.canvas, core.config.canvas.absoluteCapMs);
  },
  teardown() {
    disposeDatabaseSources();
  },
});
