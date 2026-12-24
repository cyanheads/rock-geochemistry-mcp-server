/**
 * @fileoverview The errors that several services throw: their reason, their code, their data, and a
 * message that carries the same names, since `content[]` shows the message and not the data.
 * @module tests/services/errors
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  ambiguousTerm,
  conflictingFilters,
  invalidArea,
  noFilter,
  SCOPED_COUNT_HINTS,
  tooBroad,
  tooManyVariables,
  unknownTerm,
  unsupportedFilter,
  upstreamBusy,
} from '@/services/errors.js';

describe('reasons and codes', () => {
  it.each([
    ['no_filter', JsonRpcErrorCode.ValidationError, noFilter()],
    [
      'unknown_term',
      JsonRpcErrorCode.NotFound,
      unknownTerm({ database: 'petdb', field: 'features', input: 'Icland' }),
    ],
    [
      'ambiguous_term',
      JsonRpcErrorCode.ValidationError,
      ambiguousTerm({ database: 'petdb', field: 'features', input: 'ridge', candidates: [] }),
    ],
    [
      'unsupported_filter',
      JsonRpcErrorCode.ValidationError,
      unsupportedFilter({ database: 'astromat', field: 'bbox', why: 'No coordinates.' }),
    ],
    [
      'conflicting_filters',
      JsonRpcErrorCode.ValidationError,
      conflictingFilters(['bbox', 'near'], 'Two areas.'),
    ],
    ['invalid_area', JsonRpcErrorCode.ValidationError, invalidArea('bbox', 'South above north.')],
    ['too_many_variables', JsonRpcErrorCode.ValidationError, tooManyVariables(41)],
    [
      'too_broad',
      JsonRpcErrorCode.ValidationError,
      tooBroad({ callerSetsMax: true, database: 'astromat', limit: 10, matchingApprox: 20 }),
    ],
    [
      'upstream_busy',
      JsonRpcErrorCode.RateLimited,
      upstreamBusy({ cause: new Error('429'), database: 'petdb', retryAfterSeconds: 9 }),
    ],
  ])('%s', (reason, code, error) => {
    expect(error).toMatchObject({ code, data: { reason } });
  });
});

describe('a term that matches nothing', () => {
  const error = unknownTerm({
    database: 'petdb',
    field: 'features',
    input: 'Icland',
    nearest: [
      { term: 'ICELAND', path: 'COUNTRY > ICELAND', approxValues: 140_587 },
      { term: 'IRELAND' },
    ],
  });

  it('carries the field, the input, and the nearest names as data', () => {
    expect(error.data).toMatchObject({
      field: 'features',
      input: 'Icland',
      candidates: [
        { term: 'ICELAND', path: 'COUNTRY > ICELAND', approx_values: 140_587 },
        { term: 'IRELAND' },
      ],
    });
    // The recovery is the calling tool's own.
    expect(error.data).not.toHaveProperty('recovery');
  });

  it('says the same in its message', () => {
    for (const said of [
      'Icland',
      'features',
      'petdb',
      'ICELAND',
      'COUNTRY > ICELAND',
      '140587',
      'IRELAND',
    ]) {
      expect(error.message).toContain(said);
    }
  });

  it('marks every name to be copied exactly', () => {
    expect(error.literals).toEqual(
      expect.arrayContaining(['Icland', 'ICELAND', 'COUNTRY > ICELAND', 'IRELAND']),
    );
  });

  it('claims no nearest name when there is none', () => {
    const { data, message } = unknownTerm({ database: 'petdb', field: 'authors', input: 'Zzz' });
    expect(data).toMatchObject({ candidates: [] });
    expect(message).not.toMatch(/nearest/i);
  });

  it.each([
    [
      'samples',
      'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
    ],
    [
      'publication',
      'Call rockchem_search_publications with title words as query and the same database, then use a citation_number it returns.',
    ],
  ] as const)('has a recovery of its own for %s, which has no vocabulary', (field, hint) => {
    const { data } = unknownTerm({ database: 'petdb', field, input: 'Allende' });
    expect(data).toMatchObject({ recovery: { hint } });
  });
});

describe('a term that matches several names', () => {
  it('lists every candidate in the data and in the message', () => {
    const { data, literals, message } = ambiguousTerm({
      database: 'astromat',
      field: 'samples',
      input: '1555',
      candidates: [
        { term: '15555', id: 'QNKEkXQBpybrwNsBFdy-', approxValues: 5_176 },
        { term: '15556', id: '2tOMkXQBpybrwNsBZgAH', approxValues: 0 },
      ],
    });
    expect(data).toMatchObject({
      field: 'samples',
      input: '1555',
      candidates: [
        { term: '15555', id: 'QNKEkXQBpybrwNsBFdy-', approx_values: 5_176 },
        { term: '15556', id: '2tOMkXQBpybrwNsBZgAH', approx_values: 0 },
      ],
    });
    for (const said of ['1555', '15555', 'QNKEkXQBpybrwNsBFdy-', '5176', '2tOMkXQBpybrwNsBZgAH']) {
      expect(message).toContain(said);
    }
    expect(literals).toEqual(
      expect.arrayContaining(['1555', 'QNKEkXQBpybrwNsBFdy-', '2tOMkXQBpybrwNsBZgAH']),
    );
  });

  it('says how many matched when it lists only some', () => {
    const { message } = ambiguousTerm({
      database: 'petdb',
      field: 'authors',
      input: 'Smith',
      candidates: [{ term: 'smith, a.' }, { term: 'smith, b.' }],
      total: 61,
    });
    expect(message).toContain('61');
    expect(message).toContain('among them');
  });
});

describe('a filter the database has no data for', () => {
  it('names the filter and the database', () => {
    const { data, message } = unsupportedFilter({
      database: 'astromat',
      field: 'near',
      why: 'Astromat has no coordinates, so near finds nothing there.',
    });
    expect(data).toEqual({ reason: 'unsupported_filter', field: 'near', database: 'astromat' });
    expect(message).toContain('near');
  });

  it('carries the hint for counts that a year range or a bracketed variable cannot scope', () => {
    const { data } = unsupportedFilter({
      database: 'petdb',
      field: 'variables',
      hint: SCOPED_COUNT_HINTS.variable('FO[EM]'),
      why: 'FO[EM] cannot scope a count.',
    });
    expect(data).toMatchObject({
      recovery: { hint: 'Leave out FO[EM], or read it with rockchem_search_analyses.' },
    });
    expect(SCOPED_COUNT_HINTS.years).toBe(
      'Set year_from and year_to to the same year, or leave them out.',
    );
  });
});

describe('contradictions', () => {
  it('name the inputs that contradict each other', () => {
    expect(
      conflictingFilters(['year_from', 'year_to'], 'year_from 2020 is after year_to 2010.'),
    ).toMatchObject({
      message: 'year_from 2020 is after year_to 2010.',
      data: { fields: ['year_from', 'year_to'] },
    });
  });

  it('give the count of variables and the most a call takes', () => {
    const { data, message } = tooManyVariables(43);
    expect(data).toMatchObject({ field: 'variables' });
    expect(message).toContain('43');
    expect(message).toContain('40');
  });
});

describe('more analyses than a call reads', () => {
  const advice = 'Set max_analyses to 20000 to read them all';

  it('gives the match count, and the way to read them all when that is enough', () => {
    const { data, message } = tooBroad({
      callerSetsMax: true,
      database: 'astromat',
      limit: 10_000,
      matchingApprox: 20_000,
    });
    expect(message).toContain('20000 analyses');
    expect(message).toContain(advice);
    expect(data).toMatchObject({ matching_approx: 20_000 });
  });

  it.each([
    ['even the largest value is not enough', { matchingApprox: 20_001 }],
    ['the largest value was used already', { limit: 20_000, matchingApprox: 20_000 }],
    ['the tool has no such input', { callerSetsMax: false }],
    ['the read ran out of time', { outOfTime: true }],
  ])('does not give that advice when %s', (_name, change) => {
    const { message } = tooBroad({
      callerSetsMax: true,
      database: 'astromat',
      limit: 10_000,
      matchingApprox: 15_000,
      ...change,
    });
    expect(message).toMatch(/About \d+ analyses match in astromat/);
    expect(message).not.toContain('Set max_analyses');
  });
});

it('keeps the upstream error as the cause of a busy one, and says how long to wait', () => {
  const cause = new Error('Status: 429');
  const error = upstreamBusy({ cause, database: 'astromat', retryAfterSeconds: 17 });
  expect(error.cause).toBe(cause);
  expect(error.data).toEqual({ reason: 'upstream_busy', database: 'astromat', retryAfter: 17 });
  expect(error.message).toContain('17 seconds');
});
