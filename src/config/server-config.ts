/**
 * @fileoverview Server-specific environment variables. Transport, logging, auth, and canvas limits
 * use the framework's own.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  canvasProvider: z
    .enum(['duckdb', 'none'])
    .default('duckdb')
    .describe('SQL workspace for staged tables. none turns it off.'),
  clampLimits: z
    .stringbool()
    .default(true)
    .describe('Serve counts above the maximum at the cap with a notice. Set false to reject them.'),
  dataframeDropEnabled: z
    .stringbool()
    .default(false)
    .describe('Registers rockchem_dataframe_drop.'),
});

/** Parsed server configuration. */
type ServerConfig = z.output<typeof ServerConfigSchema>;

let config: ServerConfig | undefined;

/**
 * The server's configuration, parsed on first use. Tool registration, the instructions, and the
 * canvas all read `canvasProvider` from here: the framework's own default for the same variable is
 * `none`, so `src/index.ts` writes this value back to the environment before `createApp()`.
 */
export function getServerConfig(): ServerConfig {
  config ??= parseEnvConfig(ServerConfigSchema, {
    canvasProvider: 'CANVAS_PROVIDER_TYPE',
    clampLimits: 'ROCKCHEM_CLAMP_LIMITS',
    dataframeDropEnabled: 'ROCKCHEM_DATAFRAME_DROP_ENABLED',
  });
  return config;
}

/** Whether this deployment has a SQL workspace, so that no text names a tool that isn't there. */
export function hasCanvas(): boolean {
  return getServerConfig().canvasProvider === 'duckdb';
}
