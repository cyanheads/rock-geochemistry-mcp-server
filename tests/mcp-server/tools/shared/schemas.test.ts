/**
 * @fileoverview The schema pieces that tools share: how variables and blanks are read, and how
 * `resolved`, `similar_not_included`, `scan`, and a paper are filled from service results.
 * @module tests/mcp-server/tools/shared/schemas
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import {
  blankAsUnset,
  blankItemsAsUnset,
  noticesTrailer,
  optionalVariables,
  provenanceSchema,
  publicationRefSchema,
  requiredVariables,
  resolvedSchema,
  scanSchema,
  similarSchema,
  toPublication,
  toResolved,
  toScan,
  toSimilar,
} from '@/mcp-server/tools/shared/schemas.js';
import type { ScanStatus } from '@/services/types.js';
import { node, PORTNER, provenance, query, term, variable } from '../../../helpers/builders.js';
import { readBack } from '../../../helpers/markdown.js';

/** A value as it goes over the wire, where an undefined field doesn't exist. */
function sent<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe('blanks', () => {
  it('read as unset, so a default or an optional field applies', () => {
    const text = blankAsUnset(z.string().optional());
    const choice = blankAsUnset(z.enum(['a', 'b']).default('a'));
    for (const blank of ['', '  ', '\n\t', '\u00a0']) {
      expect(text.parse(blank)).toBeUndefined();
      expect(choice.parse(blank)).toBe('a');
    }
    expect(text.parse(' as is ')).toBe('as is');
    expect(choice.parse(' b ')).toBe('b');
  });

  it('are taken out of a list, and a list of nothing else is unset', () => {
    const list = blankItemsAsUnset(z.array(z.string()).optional());
    for (const blank of [[], [''], [' ', '\t'], '']) expect(list.parse(blank)).toBeUndefined();
    expect(list.parse([' MgO', '', 'La '])).toEqual(['MgO', 'La']);
  });
});

describe('values sent in another type', () => {
  const Probe = tool('rockchem_probe', {
    description: 'Returns what it was given.',
    input: z.object({
      count: blankAsUnset(z.number().optional()).describe('A number.'),
      flag: blankAsUnset(z.boolean().default(false)).describe('A switch.'),
      names: blankItemsAsUnset(z.array(z.string().describe('A name.')).optional()).describe(
        'Names.',
      ),
      points: blankItemsAsUnset(
        z.array(z.tuple([z.number(), z.number()]).describe('A point.')).optional(),
      ).describe('Points.'),
      text: blankAsUnset(z.string().optional()).describe('Any text.'),
    }),
    output: z.object({ read: z.string().describe('The input, as JSON.') }),
    handler: (input) => ({ read: JSON.stringify(input) }),
    format: ({ read }) => [{ type: 'text', text: read }],
  });

  async function read(args: Record<string, unknown>): Promise<unknown> {
    const { structuredContent } = await runToolContract(Probe, args as never);
    const { flag, ...rest } = JSON.parse((structuredContent as { read: string }).read);
    return flag ? { flag, ...rest } : rest;
  }

  it.each([
    [{ count: '1990' }, { count: 1990 }],
    [{ count: ' -12.5 ' }, { count: -12.5 }],
    [{ flag: 'true' }, { flag: true }],
    [{ flag: 'false' }, {}],
    [{ names: 'Allende' }, { names: ['Allende'] }],
    [{ names: 'Doe, J.' }, { names: ['Doe, J.'] }],
    [{ names: 15555 }, { names: ['15555'] }],
    [{ names: [15555, ' '] }, { names: ['15555'] }],
    [{ names: '["Allende", "Orgueil"]' }, { names: ['Allende', 'Orgueil'] }],
    [{ points: '[[1, 2]]' }, { points: [[1, 2]] }],
    [{ points: [['1', '2']] }, { points: [[1, 2]] }],
  ])('reads %j as meant', async (sentAs, meant) => {
    await expect(read(sentAs)).resolves.toEqual(meant);
  });

  it('leaves text alone where the field takes text', async () => {
    for (const text of ['1990', 'true', '15555']) {
      await expect(read({ text, names: [text] })).resolves.toEqual({ text, names: [text] });
    }
    await expect(read({ text: 5072 })).resolves.toEqual({ text: '5072' });
  });

  it.each([
    { count: 'soon' },
    { count: '12 km' },
    { count: '1e3x' },
    { flag: 'maybe' },
    { points: 'here' },
  ])('refuses %j', async (args) => {
    const { isError, structuredContent } = await runToolContract(Probe, args as never);
    expect(isError).toBe(true);
    expect(structuredContent).toMatchObject({ error: { code: JsonRpcErrorCode.InvalidParams } });
  });
});

describe('variables', () => {
  const twenty = Array.from({ length: 20 }, (_, index) => `X${index}`);

  it('keeps separator-only inputs for resolution within existing limits', () => {
    for (const schema of [requiredVariables, optionalVariables('Limits the values shown.')]) {
      expect(schema.parse(',')).toEqual([',']);
      expect(schema.parse([' ', ', , ', ',', ''])).toEqual([', ,', ',']);
      expect(schema.parse(Array(20).fill(','))).toHaveLength(20);
      expect(schema.safeParse(Array(21).fill(',')).success).toBe(false);
      expect(schema.safeParse(','.repeat(201)).success).toBe(false);
    }
  });

  it('are read from one text, with or without commas', async () => {
    const Probe = tool('rockchem_probe', {
      description: 'Returns what it was given.',
      input: z.object({ needed: requiredVariables, others: optionalVariables('Limits the rows.') }),
      output: z.object({ read: z.string().describe('The input, as JSON.') }),
      handler: (input) => ({ read: JSON.stringify(input) }),
      format: ({ read }) => [{ type: 'text', text: read }],
    });
    for (const [sentAs, meant] of [
      ['MgO', ['MgO']],
      [['MgO', ',', ' ', ', ,'], ['MgO']],
      ['MgO,', ['MgO']],
      ['MgO, 87Sr/86Sr,', ['MgO', '87Sr/86Sr']],
      [
        ['MgO,TiO2', 'La'],
        ['MgO', 'TiO2', 'La'],
      ],
      ['["MgO", "TiO2"]', ['MgO', 'TiO2']],
    ] as const) {
      const args = { needed: sentAs, others: sentAs } as never;
      const { structuredContent } = await runToolContract(Probe, args);
      const { read } = structuredContent as { read: string };
      expect(JSON.parse(read)).toEqual({ needed: meant, others: meant });
    }
    expect(requiredVariables.safeParse(Array(11).fill('MgO, La')).success).toBe(false);
  });

  it('are required where a tool needs one, and blanks are not one', () => {
    expect(requiredVariables.parse(['MgO'])).toEqual(['MgO']);
    for (const missing of [undefined, [], [''], [' ', ''], '']) {
      expect(requiredVariables.safeParse(missing).success).toBe(false);
    }
  });

  it('are optional where it does not', () => {
    const variables = optionalVariables('Limits the values shown.');
    for (const missing of [undefined, [], [''], '']) {
      expect(variables.parse(missing)).toBeUndefined();
    }
    expect(variables.description).toContain('Limits the values shown.');
  });

  it.each([
    ['required', requiredVariables],
    ['optional', optionalVariables('Limits the values shown.')],
  ])('hold at most 20 where they are %s', (_kind, variables) => {
    expect(variables.parse([...twenty, ' '])).toEqual(twenty);
    expect(variables.safeParse([...twenty, 'one more']).success).toBe(false);
  });

  it('keep the case and the signs that tell them apart', () => {
    const written = ['Co', 'CO', 'ε54Cr', '87Sr/86Sr', 'MAJ:Ni', 'FeO*', 'FO[EM]'];
    expect(requiredVariables.parse(written)).toEqual(written);
  });
});

describe('resolved', () => {
  it('echoes every filter with what it selected', () => {
    const resolved = toResolved(
      query({
        area: { kind: 'bbox', west: 170, south: -10, east: -170, north: 10.5 },
        publications: [
          { citationNumber: 5072, doi: '10.1029/2025gc012229', input: 'doi:10.1029/2025GC012229' },
          { citationNumber: 7001, doi: '10.1029/2025gc012229', input: 'doi:10.1029/2025GC012229' },
        ],
        sampleName: 'ALV',
        samples: [
          { id: '827e245c', input: 'd516', names: ['D516-PC75L 9.5 A', 'D516'] },
          { id: 'QNKEkXQBpybrwNsBFdy-', input: 'QNKEkXQBpybrwNsBFdy-', names: [] },
        ],
        terms: {
          sample_types: [term('basalts', ['igneous', 'volcanic', 'mafic', 'BASALT'])],
          features: [term('Iceland', ['COUNTRY', 'ICELAND'], ['OCEAN_ISLAND', 'ICELAND'])],
          authors: [term('Doe', ['Doe, J.'], ['Doe, K. L.'])],
        },
        years: { from: 1990, to: 2000 },
      }),
    );
    expect(resolved).toMatchObject({ database: 'petdb', material: 'rock', variables: [] });
    // Three name filters, two samples, the area, one paper by its DOI, two years, and a name.
    expect(resolved.filters).toHaveLength(10);
    expect(resolved.filters).toEqual(
      expect.arrayContaining([
        {
          filter: 'sample_types',
          input: 'basalts',
          terms: ['igneous > volcanic > mafic > BASALT'],
        },
        {
          filter: 'features',
          input: 'Iceland',
          terms: ['COUNTRY > ICELAND', 'OCEAN_ISLAND > ICELAND'],
        },
        { filter: 'authors', input: 'Doe', terms: ['Doe, J.', 'Doe, K. L.'] },
        // One DOI can belong to more than one citation number, and all are used.
        { filter: 'publication', input: 'doi:10.1029/2025GC012229', terms: ['5072', '7001'] },
        { filter: 'year_from', input: '1990', terms: [] },
        { filter: 'year_to', input: '2000', terms: [] },
        { filter: 'name', input: 'ALV', terms: [] },
      ]),
    );
    const samples = resolved.filters.filter(({ filter }) => filter === 'samples');
    expect(samples.map(({ input }) => input)).toEqual(['d516', 'QNKEkXQBpybrwNsBFdy-']);
    expect(samples[0]?.terms.join()).toContain('827e245c');
    expect(samples[0]?.terms.join()).toContain('D516-PC75L 9.5 A');
    expect(samples[1]?.terms).toEqual(['QNKEkXQBpybrwNsBFdy-']);
    expect(resolvedSchema.safeParse(resolved).success).toBe(true);
  });

  it.each([
    [
      { kind: 'bbox', west: 170, south: -10, east: -170, north: 10.5 },
      ['170', '-10', '-170', '10.5'],
    ],
    [{ kind: 'near', latitude: 46, longitude: -130.02, radiusKm: 0.5 }, ['46', '-130.02', '0.5']],
    [
      {
        kind: 'polygon',
        points: [
          [-130, 45],
          [-129, 45],
          [-129, 46.25],
        ],
      },
      ['-130', '-129', '45', '46.25'],
    ],
  ] as const)('spells out the area $kind', (area, numbers) => {
    const { filters } = toResolved(query({ area }));
    expect(filters).toEqual([{ filter: area.kind, input: expect.any(String), terms: [] }]);
    for (const number of numbers) expect(filters[0]?.input).toContain(number);
  });

  it.each([
    ['mineral', 'minerals', 'olivine', 'OLIVINE'],
    ['component', 'components', 'CAIs', 'CAI'],
  ] as const)('echoes the names of a %s under %s', (kind, filter, input, name) => {
    const resolved = toResolved(
      query({
        material: { kind, given: [term(input, [kind, name])], nodes: [node([kind, name])] },
      }),
    );
    expect(resolved.material).toBe(kind);
    expect(resolved.filters).toEqual([{ filter, input, terms: [`${kind} > ${name}`] }]);
  });

  it('gives each variable of a group its own line under the name the caller wrote', () => {
    const { variables } = toResolved(
      query({
        variables: [
          variable('La', 'REE', { input: 'REE' }),
          variable('Ce', 'REE', { input: 'REE' }),
          variable('Ni', 'MAJ', { groups: ['MAJ', 'TE'] }),
          variable('OLIVINE', 'MODE', { id: 'MODE:OLIVINE', input: 'MODE:OLIVINE' }),
          variable('E_Nd', 'IR', { input: 'εNd', label: 'epsilon neodymium' }),
        ],
      }),
    );
    expect(sent(variables)).toEqual([
      { input: 'REE', code: 'La', groups: ['REE'] },
      { input: 'REE', code: 'Ce', groups: ['REE'] },
      { input: 'Ni', code: 'Ni', groups: ['MAJ', 'TE'] },
      { input: 'MODE:OLIVINE', code: 'MODE:OLIVINE', groups: ['MODE'] },
      { input: 'εNd', code: 'E_Nd', groups: ['IR'], label: 'epsilon neodymium' },
    ]);
  });
});

it('fills similar_not_included', () => {
  const similar = toSimilar([
    { approxValues: 72_113, filter: 'features', term: 'JUAN DE FUCA RIDGE' },
    { approxValues: 0, filter: 'variables', term: 'Sr87_Sr86(I)' },
  ]);
  expect(similar).toEqual([
    { filter: 'features', term: 'JUAN DE FUCA RIDGE', approx_values: 72_113 },
    { filter: 'variables', term: 'Sr87_Sr86(I)', approx_values: 0 },
  ]);
  expect(similarSchema.safeParse(similar).success).toBe(true);
});

describe('scan', () => {
  const counts = {
    analysesRead: 4_000,
    analysesUsed: 3_900,
    database: 'petdb',
    filteredHere: ['year_from', 'near'],
    matchingApprox: 9_331,
    setAside: [{ count: 3, reason: 'unreadable_number' }],
  } as const;

  it('says what stopped a sampled read', () => {
    const scan = toScan({ ...counts, status: 'sampled', stoppedBy: 'time' });
    expect(scan).toEqual({
      database: 'petdb',
      status: 'sampled',
      stopped_by: 'time',
      analyses_read: 4_000,
      analyses_used: 3_900,
      matching_approx: 9_331,
      filtered_here: ['year_from', 'near'],
      set_aside: [{ reason: 'unreadable_number', count: 3 }],
    });
    expect(scanSchema.safeParse(scan).success).toBe(true);
  });

  it.each(['complete', 'empty'] as const)('has no stopped_by when it is %s', (status) => {
    const scan = toScan({ ...counts, status } satisfies ScanStatus);
    expect(scan).toMatchObject({ status });
    expect(scan).not.toHaveProperty('stopped_by');
  });
});

it('fills a paper, without the fields the database lacks', () => {
  expect(sent(toPublication(PORTNER))).toEqual({
    citation_number: 5072,
    code: 'Portner, 2025',
    doi: '10.1029/2025gc012229',
    year: 2025,
  });
  expect(sent(toPublication({ citationNumber: 6, code: 'CLAGUE, 1981' }))).toEqual({
    citation_number: 6,
    code: 'CLAGUE, 1981',
  });
});

it('emits bibcode only when doi is absent and omits the key when doi is present (#40)', () => {
  const noDoi = toPublication({
    bibcode: '1972afls.conf..206C',
    citationNumber: 90,
    code: 'CHRISTIAN,1972',
    year: 1972,
  });
  expect(noDoi).toEqual({
    bibcode: '1972afls.conf..206C',
    citation_number: 90,
    code: 'CHRISTIAN,1972',
    year: 1972,
  });
  expect(noDoi).not.toHaveProperty('doi');
  expect(publicationRefSchema.safeParse(noDoi).success).toBe(true);

  const both = toPublication({
    bibcode: '1973E&PSL..18..237C',
    citationNumber: 84,
    code: 'CHAPPELL,1973',
    doi: '10.1016/0012-821x(73)90062-9',
    year: 1973,
  });
  expect(both).toEqual({
    citation_number: 84,
    code: 'CHAPPELL,1973',
    doi: '10.1016/0012-821x(73)90062-9',
    year: 1973,
  });
  expect(both).not.toHaveProperty('bibcode');
  expect(publicationRefSchema.shape.bibcode.description).toMatch(/no DOI/i);
});

it('reads provenance back from storage as it was written', () => {
  expect(provenanceSchema.parse(sent(provenance()))).toEqual(sent(provenance()));
  expect(provenanceSchema.safeParse({ ...provenance(), scan: [{}] }).success).toBe(false);
});

describe('notices in content[]', () => {
  it('are one line each, as they read in structuredContent', () => {
    const said = ['La has values in several units.', 'No values for [CI] *chondrite*.'];
    const written = noticesTrailer.notices.render(said);
    expect(written.split('\n')).toHaveLength(2);
    expect(readBack(written).split('\n')).toEqual(said.map((notice) => `- ${notice}`));
  });

  it('are nothing when there are none', () => {
    expect(noticesTrailer.notices.render(undefined)).toBe('');
    expect(noticesTrailer.notices.render([])).toBe('');
  });
});
