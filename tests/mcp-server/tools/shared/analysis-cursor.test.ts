/**
 * @fileoverview The cursor of `rockchem_search_analyses`: it leads back to its position under the same
 * filters, however they were written, and is refused under any others or once anything in it changed.
 * @module tests/mcp-server/tools/shared/analysis-cursor
 */

import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '@/mcp-server/tools/shared/analysis-cursor.js';
import type { PagePosition, ResolvedQuery } from '@/services/types.js';
import { node, query, term, variable } from '../../../helpers/builders.js';

const RIDGE = term('EPR', ['SPREADING_CENTER', 'EAST PACIFIC RISE']);
const ICELAND = term('Iceland', ['COUNTRY', 'ICELAND'], ['OCEAN_ISLAND', 'ICELAND']);
const QUERY = query({
  terms: { features: [RIDGE, ICELAND] },
  variables: [variable('MgO'), variable('Ni', 'TE')],
});
/** A recorded PetDB analysis ID. */
const AFTER = '5219aa613925e25af6dae482d1e79a36';
const POSITION: PagePosition = { query: 0, after: AFTER };
const CURSOR = encodeCursor(POSITION, QUERY);

describe('a cursor under its own filters', () => {
  it.each<[string, PagePosition]>([
    ['the start of the first query', { query: 0 }],
    ['the start of a later query', { query: 3 }],
    ['after a PetDB analysis', POSITION],
    ['after an Astromat analysis', { query: 1, after: '52931-1-R-13' }],
    // Made up: no recorded ID holds a dot.
    ['after an ID with dots', { query: 12, after: '1.2.a.' }],
  ])('leads back to %s', (_where, position) => {
    expect(decodeCursor(encodeCursor(position, QUERY), QUERY)).toEqual(position);
  });

  it('is accepted when the same filters are written otherwise', () => {
    const rewritten = query({
      terms: {
        features: [
          term('iceland ', ['OCEAN_ISLAND', 'ICELAND'], ['COUNTRY', 'ICELAND']),
          term('East Pacific Rise', ['SPREADING_CENTER', 'EAST PACIFIC RISE']),
        ],
      },
      variables: [variable('Ni', 'TE', { input: 'nickel' }), variable('MgO')],
      similar: [{ approxValues: 1, filter: 'features', term: 'EAST' }],
    });
    expect(decodeCursor(CURSOR, rewritten)).toEqual(POSITION);
  });

  it('can be copied: one word that needs no quoting in JSON or Markdown', () => {
    expect(CURSOR).toMatch(/^[\w.-]+$/);
  });
});

describe('a cursor under other filters', () => {
  it.each<[string, Partial<ResolvedQuery>]>([
    ['database', { database: 'astromat' }],
    ['material', { material: { kind: 'glass', given: [], nodes: [node(['rock', 'GLASS'])] } }],
    ['one place less', { terms: { features: [RIDGE] } }],
    ['one place more', { terms: { features: [RIDGE, ICELAND, term('X', ['SEAMOUNT', 'X'])] } }],
    ['another filter', { terms: { ...QUERY.terms, sample_types: [term('X', ['igneous'])] } }],
    ['one variable less', { variables: [variable('MgO')] }],
    ['no variables', { variables: [] }],
    ['the same variable of one group', { variables: [variable('MgO'), variable('Ni', 'MAJ')] }],
    ['a year', { years: { from: 2_000 } }],
    ['a paper', { publications: [{ citationNumber: 5_072, input: '5072' }] }],
    ['a sample', { samples: [{ id: 'a', input: 'a', names: [] }] }],
    ['an area', { area: { kind: 'bbox', west: 0, south: 0, east: 1, north: 1 } }],
  ])('is refused: %s', (_what, change) => {
    expect(decodeCursor(CURSOR, { ...QUERY, ...change })).toBeUndefined();
  });

  it('is refused when only an area moved a little', () => {
    const near = (radiusKm: number) =>
      query({ area: { kind: 'near', latitude: 1, longitude: 2, radiusKm } });
    const cursor = encodeCursor(POSITION, near(100));
    expect(decodeCursor(cursor, near(100))).toEqual(POSITION);
    expect(decodeCursor(cursor, near(100.1))).toBeUndefined();
  });
});

describe('a damaged cursor is refused', () => {
  it('with any one character changed, dropped, or doubled', () => {
    const accepted = [...CURSOR].flatMap((character, index) => {
      const before = CURSOR.slice(0, index);
      const rest = CURSOR.slice(index + 1);
      const other = character === '0' ? '1' : '0';
      return [
        `${before}${other}${rest}`,
        before + rest,
        before + character + character + rest,
      ].filter(
        // Dropping or doubling one of two equal neighbours can give the cursor itself.
        (damaged) => damaged !== CURSOR && decodeCursor(damaged, QUERY) !== undefined,
      );
    });
    expect(accepted).toEqual([]);
  });

  it('cut short anywhere', () => {
    for (let length = 0; length < CURSOR.length; length += 1) {
      expect(decodeCursor(CURSOR.slice(0, length), QUERY)).toBeUndefined();
    }
  });

  it.each([
    ['another case', CURSOR.toUpperCase()],
    ['text around it', ` ${CURSOR}\n`],
    ['a leading zero', `0${CURSOR}`],
    ['a sign', `-${CURSOR}`],
    [
      'the digest of another position',
      encodeCursor({ query: 0 }, QUERY).replaceAll('..', `.${AFTER}.`),
    ],
    ['only an ID', AFTER],
    ['a number', '2'],
    ['a prototype key', '__proto__'],
    ['three made-up parts', `0.${AFTER}.AAAAAAAAAAAAAAAA`],
  ])('%s', (_what, damaged) => {
    expect(decodeCursor(damaged, QUERY)).toBeUndefined();
  });

  it('without taking long over a very long one', () => {
    expect(decodeCursor(`0.${'a.'.repeat(50_000)}`, QUERY)).toBeUndefined();
  });
});
