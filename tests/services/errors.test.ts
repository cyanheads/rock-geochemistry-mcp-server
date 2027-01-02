/**
 * @fileoverview The errors that several services throw: their reason, their code, their data, and a
 * message that carries the same names, since `content[]` shows the message and not the data.
 * @module tests/services/errors
 */

import {
  JsonRpcErrorCode,
  McpError,
  serviceUnavailable,
  timeout,
} from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  ambiguousTerm,
  conflictingFilters,
  invalidArea,
  isTimeout,
  isUnavailable,
  noFilter,
  ranOutOfTime,
  sampleResolutionTimeout,
  tooBroad,
  tooManyVariables,
  unknownTerm,
  unsupportedFilter,
  upstreamBusy,
  upstreamUnavailable,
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
    [
      'upstream_unavailable',
      JsonRpcErrorCode.ServiceUnavailable,
      upstreamUnavailable({ cause: new Error('502'), database: 'petdb' }),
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

  it('says so when the names are all there are, and asks for no search among them', () => {
    const { data, message } = unknownTerm({
      areAllListed: true,
      database: 'petdb',
      field: 'tectonic_settings',
      input: 'hotspot',
      nearest: [{ term: 'TRENCH' }, { term: 'SEAMOUNT' }],
    });
    expect(message).toBe(
      'Nothing in petdb matches "hotspot" for tectonic_settings. All the names for tectonic_settings: TRENCH; SEAMOUNT.',
    );
    expect(data).toMatchObject({
      candidates: [{ term: 'TRENCH' }, { term: 'SEAMOUNT' }],
      recovery: {
        hint: 'Use the names this error lists that cover what you mean, or leave tectonic_settings out.',
      },
    });
  });

  it('claims no nearest name when there is none', () => {
    const { data, message } = unknownTerm({ database: 'petdb', field: 'authors', input: 'Zzz' });
    expect(data).toMatchObject({ candidates: [] });
    expect(message).not.toMatch(/nearest/i);
  });

  it('has a recovery of its own for samples, which has no vocabulary', () => {
    const { data } = unknownTerm({ database: 'petdb', field: 'samples', input: 'Allende' });
    expect(data).toMatchObject({
      recovery: {
        hint: 'Call rockchem_search_samples with part of the name as name, then use an id it returns. Lunar samples and meteorites need database astromat.',
      },
    });
  });

  it.each([
    [
      'petdb',
      'Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on lunar samples, meteorites, and asteroids are in database astromat.',
    ],
    [
      'astromat',
      "Call rockchem_search_publications with title words as query, then use a citation_number it returns with the database it was found in (citation numbers belong to one database). Papers on Earth's rocks are in database petdb.",
    ],
  ] as const)('has a database-aware publication recovery on %s (#37, #38)', (database, hint) => {
    const { data } = unknownTerm({ database, field: 'publication', input: '999999' });
    expect(data).toMatchObject({ recovery: { hint } });
    expect(hint).not.toContain('and the same database');

    const overridden = unknownTerm({
      database,
      field: 'publication',
      hint: 'Custom hint.',
      input: '999999',
    });
    expect(overridden.data).toMatchObject({ recovery: { hint: 'Custom hint.' } });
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

  it('carries a recovery of its own when given one', () => {
    const { data } = unsupportedFilter({
      database: 'petdb',
      field: 'variables',
      hint: 'Leave out FO[EM].',
      why: 'FO[EM] cannot scope a count.',
    });
    expect(data).toMatchObject({ recovery: { hint: 'Leave out FO[EM].' } });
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

describe('an unavailable database', () => {
  it('names the database without echoing raw upstream error text', () => {
    const cause = serviceUnavailable('index_closed_exception: [petdb-v5]');
    const error = upstreamUnavailable({ cause, database: 'petdb' });
    expect(error).toBeInstanceOf(McpError);
    expect(error.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(error.cause).toBe(cause);
    expect(error.data).toEqual({
      reason: 'upstream_unavailable',
      database: 'petdb',
      retryable: true,
    });
    expect(error.message).toContain('petdb');
    expect(error.message).not.toContain('index_closed_exception');
    expect(isUnavailable(error)).toBe(true);
  });

  it('preserves numeric HTTP status and the underlying Timeout code on HTTP 504', () => {
    const cause = timeout('Fetch failed for https://api.astromat.org/v5/metrics. Status: 504', {
      status: 504,
      statusCode: 504,
    });
    const error = upstreamUnavailable({ cause, database: 'astromat' });
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error.cause).toBe(cause);
    expect(error.data).toEqual({
      reason: 'upstream_unavailable',
      database: 'astromat',
      retryable: true,
      status: 504,
    });
    expect(error.message).toContain('astromat');
    expect(isUnavailable(error)).toBe(true);
  });

  it('preserves numeric HTTP status on ServiceUnavailable causes and omits non-numeric status', () => {
    const withStatus = upstreamUnavailable({
      cause: serviceUnavailable('Status: 502', { status: 502 }),
      database: 'petdb',
    });
    expect(withStatus.data).toEqual({
      reason: 'upstream_unavailable',
      database: 'petdb',
      retryable: true,
      status: 502,
    });

    const withoutNumericStatus = upstreamUnavailable({
      cause: serviceUnavailable('Network error', { status: 'bad' }),
      database: 'petdb',
    });
    expect(withoutNumericStatus.data).toEqual({
      reason: 'upstream_unavailable',
      database: 'petdb',
      retryable: true,
    });
  });
});

describe('a sample resolution timeout with partial progress', () => {
  it('carries resolved IDs and remaining inputs in data, message, and literals', () => {
    const cause = new Error('budget spent');
    const error = sampleResolutionTimeout({
      cause,
      database: 'petdb',
      resolved: [
        { input: 'ALV-526-6', id: '3ed01b2f00d103d14fc020557a7c6ee2' },
        { input: '15R1-80', id: '9a208cec6512cc80b702871621aa1043' },
      ],
      remaining: ['CORE-3', 'CORE-4'],
    });
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(isTimeout(error)).toBe(true);
    expect(ranOutOfTime(error)).toBe(true);
    expect(error.cause).toBe(cause);
    expect(error.data).toMatchObject({
      database: 'petdb',
      field: 'samples',
      resolved: [
        { input: 'ALV-526-6', id: '3ed01b2f00d103d14fc020557a7c6ee2' },
        { input: '15R1-80', id: '9a208cec6512cc80b702871621aa1043' },
      ],
      remaining: ['CORE-3', 'CORE-4'],
      recovery: { hint: expect.stringMatching(/resolved IDs/) },
    });
    for (const token of [
      'ALV-526-6',
      '3ed01b2f00d103d14fc020557a7c6ee2',
      '15R1-80',
      '9a208cec6512cc80b702871621aa1043',
      'CORE-3',
      'CORE-4',
    ]) {
      expect(error.message).toContain(token);
      expect(error.literals).toContain(token);
    }
  });

  it('handles zero resolved inputs cleanly', () => {
    const error = sampleResolutionTimeout({
      database: 'astromat',
      resolved: [],
      remaining: ['NWA 7034', 'Allende'],
    });
    expect(error.code).toBe(JsonRpcErrorCode.Timeout);
    expect(error.data).toMatchObject({
      resolved: [],
      remaining: ['NWA 7034', 'Allende'],
    });
    expect(error.message).not.toContain('Resolved (0)');
    expect(error.message).toContain('NWA 7034');
    expect(error.literals).toEqual(['NWA 7034', 'Allende']);
  });
});
