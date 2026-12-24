/**
 * @fileoverview Count inputs: what a schema promises, what it accepts, and how a value above the cap
 * is served.
 * @module tests/mcp-server/tools/shared/count-limit
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { countLimit, offsetInput } from '@/mcp-server/tools/shared/count-limit.js';

const rows = countLimit({
  name: 'limit',
  counts: 'Statistic rows to return',
  default: 25,
  cap: 1_000,
});

/** The field as `tools/list` advertises it. */
function advertised(field: z.ZodType) {
  const { properties, required } = z.toJSONSchema(z.object({ field }), { io: 'input' });
  return { field: properties?.field as Record<string, unknown>, required };
}

describe('a count', () => {
  it('advertises a whole number of at least 1, its default, and no maximum', () => {
    const { field, required } = advertised(rows.schema);
    expect(field).toMatchObject({ type: 'integer', minimum: 1, default: 25 });
    expect(field).not.toHaveProperty('maximum');
    expect(field).not.toHaveProperty('exclusiveMaximum');
    expect(required).toBeUndefined();
  });

  it('describes what it counts, its default, and its cap', () => {
    const { description } = advertised(rows.schema).field;
    expect(description).toContain('Statistic rows to return');
    expect(description).toMatch(/\b25\b/);
    expect(description).toMatch(/\b1000\b/);
  });

  it('reads a missing or blank value as the default', () => {
    for (const unset of [undefined, '', '  ']) expect(rows.schema.parse(unset)).toBe(25);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses %s', (value) => {
    expect(rows.schema.safeParse(value).success).toBe(false);
  });

  it.each([1, 999, 1_000])('serves %i as asked, without a notice', (value) => {
    expect(rows.apply(rows.schema.parse(value))).toEqual({ value });
  });

  it.each([1_001, 50_000, Number.MAX_SAFE_INTEGER])('serves %i at the cap and says so', (value) => {
    const applied = rows.apply(rows.schema.parse(value));
    expect(applied.value).toBe(1_000);
    // The notice names the input, the requested value, and the applied one.
    expect(applied.notice).toContain('limit');
    expect(applied.notice).toContain(String(value));
    expect(applied.notice).toMatch(/\b1000\b/);
  });

  it('names its own input in the notice', () => {
    const analyses = countLimit({
      name: 'max_analyses',
      counts: 'Analyses to read',
      default: 10_000,
      cap: 20_000,
    });
    const { notice, value } = analyses.apply(30_000);
    expect(value).toBe(20_000);
    expect(notice).toContain('max_analyses');
    expect(notice).toContain('30000');
    expect(notice).toContain('20000');
  });
});

describe('an offset', () => {
  const offset = offsetInput('Statistic rows');

  it('advertises a whole number of at least 0, default 0, and no maximum', () => {
    const { field, required } = advertised(offset);
    expect(field).toMatchObject({ type: 'integer', minimum: 0, default: 0 });
    expect(field).not.toHaveProperty('maximum');
    expect(field.description).toContain('Statistic rows');
    expect(field.description).toContain('next_offset');
    expect(required).toBeUndefined();
  });

  it('starts at 0 when it is missing or blank', () => {
    for (const unset of [undefined, '', ' ']) expect(offset.parse(unset)).toBe(0);
  });

  it('takes 0 and any later start, and refuses the rest', () => {
    for (const start of [0, 25, 10_000_000]) expect(offset.parse(start)).toBe(start);
    for (const wrong of [-1, 0.5]) expect(offset.safeParse(wrong).success).toBe(false);
  });
});
