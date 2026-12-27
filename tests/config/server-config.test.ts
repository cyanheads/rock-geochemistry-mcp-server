/**
 * @fileoverview The server's own environment variables: their defaults and how strictly they are read.
 * @module tests/config/server-config
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The configuration is parsed once for each load of its module, so every test loads a new one. */
async function configWith(environment: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  return await import('@/config/server-config.js');
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('CANVAS_PROVIDER_TYPE', undefined);
  vi.stubEnv('ROCKCHEM_DATAFRAME_DROP_ENABLED', undefined);
  vi.stubEnv('ROCKCHEM_CLAMP_LIMITS', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('count limits', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['0', false],
    ['', true],
  ])('reads %s as %s', async (raw, expected) => {
    const { getServerConfig } = await configWith({ ROCKCHEM_CLAMP_LIMITS: raw });
    expect(getServerConfig().clampLimits).toBe(expected);
  });

  it('names an invalid switch', async () => {
    const { getServerConfig } = await configWith({ ROCKCHEM_CLAMP_LIMITS: 'maybe' });
    expect(() => getServerConfig()).toThrow(/ROCKCHEM_CLAMP_LIMITS/);
  });
});

describe('the SQL workspace', () => {
  it('is on unless it is turned off', async () => {
    const { getServerConfig, hasCanvas } = await configWith({});
    expect(getServerConfig()).toEqual({
      canvasProvider: 'duckdb',
      dataframeDropEnabled: false,
      clampLimits: true,
    });
    expect(hasCanvas()).toBe(true);
  });

  it('is off with none', async () => {
    const { getServerConfig, hasCanvas } = await configWith({ CANVAS_PROVIDER_TYPE: 'none' });
    expect(getServerConfig().canvasProvider).toBe('none');
    expect(hasCanvas()).toBe(false);
  });

  it('keeps its default when the variable is blank', async () => {
    const { getServerConfig } = await configWith({ CANVAS_PROVIDER_TYPE: '' });
    expect(getServerConfig().canvasProvider).toBe('duckdb');
  });

  it('refuses a provider it does not know, and names the variable', async () => {
    const { getServerConfig } = await configWith({ CANVAS_PROVIDER_TYPE: 'sqlite' });
    expect(() => getServerConfig()).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.ConfigurationError,
        message: expect.stringContaining('CANVAS_PROVIDER_TYPE'),
      }),
    );
  });
});

describe('the drop tool', () => {
  it.each([
    ['true', true],
    ['1', true],
    ['yes', true],
    ['false', false],
    ['0', false],
    ['no', false],
  ])('reads %s as %s', async (value, expected) => {
    const { getServerConfig } = await configWith({ ROCKCHEM_DATAFRAME_DROP_ENABLED: value });
    expect(getServerConfig().dataframeDropEnabled).toBe(expected);
  });

  it('refuses a value that is neither, and names the variable', async () => {
    const { getServerConfig } = await configWith({ ROCKCHEM_DATAFRAME_DROP_ENABLED: 'maybe' });
    expect(() => getServerConfig()).toThrow(
      expect.objectContaining({
        code: JsonRpcErrorCode.ConfigurationError,
        message: expect.stringContaining('ROCKCHEM_DATAFRAME_DROP_ENABLED'),
      }),
    );
  });
});
