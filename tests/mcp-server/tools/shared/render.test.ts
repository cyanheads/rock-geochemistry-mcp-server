/**
 * @fileoverview The Markdown twins of the shared output pieces: database text that looks like Markdown
 * reads back as itself, and every field of a piece is written.
 * @module tests/mcp-server/tools/shared/render
 */

import { describe, expect, it } from 'vitest';
import {
  cell,
  doiLink,
  idSpan,
  renderResolved,
  renderScan,
  renderSimilar,
  table,
  tableOf,
  text,
} from '@/mcp-server/tools/shared/render.js';
import type { ResolvedOutput, ScanOutput } from '@/mcp-server/tools/shared/schemas.js';
import { provenance } from '../../../helpers/builders.js';
import { leaves, readBack, tableRows } from '../../../helpers/markdown.js';

/** Text the databases hold, or that a paper could put in a comment. */
const AWKWARD = [
  'FO[EM]',
  'He3_He4(R/Ra)',
  "CAP_DELTA'_Ca44(I)",
  'CALCIO-OLIVINE ',
  'A | B',
  '*** NOT DETERMINED ***',
  '# 3 of 5',
  '1. crushed 2. leached',
  '- blank corrected',
  '> 99% pure',
  '<0.05 ppm',
  '<b>bold</b> &amp; <script>alert(1)</script>',
  '[click](javascript:alert(1))',
  '![x](https://example.com/a.png)',
  '`rm -rf`',
  'C:\\data\\run_1',
  'ÖGM-20, Île de la Réunion',
  '~~withdrawn~~ __init__',
  'crushed<br>then leached',
];

describe('text', () => {
  it.each(AWKWARD)('writes %s so that it reads back unchanged', (value) => {
    expect(readBack(text(value))).toBe(value);
  });

  it('leaves no Markdown syntax live', () => {
    expect(text('*a* [b](c) <i> `d`')).toBe('\\*a\\* \\[b\\](c) \\<i> \\`d\\`');
    expect(text('# heading')).toBe('\\# heading');
  });

  it('keeps ordinary names readable', () => {
    for (const name of ['Sr87_Sr86', 'igneous > volcanic > mafic', 'D516-PC75L 9.5 A']) {
      expect(text(name)).toBe(name);
    }
  });

  it('keeps line breaks inside one paragraph', () => {
    // A hard break: the item goes on, and no line starts a heading or a list of its own.
    expect(text('PILLOW LAVA\n# fresh\n- glassy')).toBe('PILLOW LAVA\\\n\\# fresh\\\n\\- glassy');
  });
});

describe('a table cell', () => {
  it('is empty for an absent value and only then', () => {
    expect(cell(null)).toBe('');
    expect(cell(undefined)).toBe('');
    expect(cell(0)).toBe('0');
    expect(cell(false)).toBe('false');
  });

  it('writes numbers as they are', () => {
    expect([13_500, 0.512_638, 1e-9, -130.02, 1e21].map(cell)).toEqual([
      '13500',
      '0.512638',
      '1e-9',
      '-130.02',
      '1e+21',
    ]);
  });

  it.each(['one\ntwo', 'one\r\ntwo', 'one\rtwo'])('writes %j on one line', (value) => {
    expect(cell(value)).toBe('one<br>two');
  });

  it('escapes each line of a value on its own', () => {
    expect(cell('a | b\n# c\n- d')).toBe('a \\| b<br>\\# c<br>\\- d');
  });
});

describe('a table', () => {
  it('has a header, a rule, and a line for each row', () => {
    expect(
      table(
        ['code', 'n'],
        [
          ['MgO', '3'],
          ['La', ''],
        ],
      ),
    ).toBe('| code | n |\n| --- | --- |\n| MgO | 3 |\n| La |  |');
  });

  it('keeps its columns whatever the values hold', () => {
    const rows = [...AWKWARD, 'first\nsecond'].map((value) => [value, 'end']);
    const written = table(
      ['value', 'last'],
      rows.map((row) => row.map(cell)),
    );
    expect(tableRows(written)).toEqual(rows);
  });

  it('has a header and no rows when there are none', () => {
    expect(table(['a'], [])).toBe('| a |\n| --- |');
  });
});

describe('a table of columns', () => {
  interface Row {
    readonly name: string;
    readonly parent?: string;
    readonly shared?: boolean;
    readonly values?: number;
  }
  const columns = (['name', 'parent', 'shared', 'values'] as const).map((heading) => ({
    heading,
    read: (row: Row) => cell(row[heading]),
  }));

  it('leaves out a column that no row fills', () => {
    expect(tableOf(columns, [{ name: 'a' }, { name: 'b', values: 2 }])).toBe(
      '| name | values |\n| --- | --- |\n| a |  |\n| b | 2 |',
    );
  });

  it('keeps one that holds only zero or false', () => {
    expect(tableOf(columns, [{ name: 'a', shared: false, values: 0 }])).toBe(
      '| name | shared | values |\n| --- | --- | --- |\n| a | false | 0 |',
    );
  });

  it('keeps the columns and the rows in the order given', () => {
    const rows = AWKWARD.map((parent, values) => ({ name: `${values}`, parent, values }));
    expect(tableRows(tableOf(columns, rows))).toEqual(
      rows.map(({ name, parent, values }) => [name, parent, String(values)]),
    );
  });
});

describe('an ID', () => {
  it.each([
    '3ed01b2f00d103d14fc020557a7c6ee2',
    // Astromat's IDs can begin or end with a mark that Markdown would read.
    'QNKEkXQBpybrwNsBFdy-',
    '_cglhCHUBT57IHjVoVr_',
  ])('%s is a code span, to be copied as it is', (id) => {
    expect(idSpan(id)).toBe(`\`${id}\``);
  });

  it('is nothing when there is none', () => {
    expect(idSpan(undefined)).toBe('');
  });
});

describe('a DOI', () => {
  it.each([
    '10.1029/2025gc012229',
    // Recorded in PetDB. The angle brackets are part of the DOI.
    '10.1130/0016-7606(1986)97<953:toedtl>2.0.co;2',
    '10.1002/(sici)1096-8644(199803)105:3<257::aid-ajpa1>3.0.co;2-p',
    '10.1016/0012-821x(74)90049-6',
  ])('links %s to its resolver', (doi) => {
    const [, label = '', url = ''] = /^\[(.*)\]\(<(.*)>\)$/.exec(doiLink(doi)) ?? [];
    expect(readBack(label)).toBe(doi);
    const { host, pathname } = new URL(readBack(url));
    expect(host).toBe('doi.org');
    expect(decodeURIComponent(pathname)).toBe(`/${doi}`);
  });
});

describe('resolved', () => {
  const resolved: ResolvedOutput = {
    database: 'petdb',
    material: 'mineral',
    filters: [
      {
        filter: 'features',
        input: 'Iceland',
        terms: ['COUNTRY > ICELAND', 'OCEAN_ISLAND > ICELAND'],
      },
      { filter: 'minerals', input: 'olivine*', terms: ['mineral > OLIVINE'] },
      { filter: 'bbox', input: 'west -25, south 63, east -13, north 67', terms: [] },
      { filter: 'year_from', input: '1990', terms: [] },
    ],
    variables: [
      { input: 'eNd', code: 'E_Nd', groups: ['IR'], label: 'epsilon neodymium' },
      { input: 'nickel', code: 'Ni', groups: ['MAJ', 'TE'] },
      { input: 'Fo', code: 'FO[EM]', groups: ['EM'], label: 'forsterite [mol%]' },
    ],
  };

  it('writes every filter value, what it selected, and every variable', () => {
    const written = readBack(renderResolved(resolved));
    for (const leaf of leaves(resolved)) expect(written).toContain(leaf);
    expect(written.split('\n')).toHaveLength(1 + 4 + 3);
  });

  it('keeps an input and its terms on one line', () => {
    const line = renderResolved(resolved)
      .split('\n')
      .find((candidate) => candidate.includes('features'));
    for (const said of ['Iceland', 'COUNTRY > ICELAND', 'OCEAN_ISLAND > ICELAND']) {
      expect(line).toContain(said);
    }
  });

  it('escapes what the caller and the database wrote', () => {
    expect(renderResolved(resolved)).toContain('olivine\\*');
    expect(renderResolved(resolved)).toContain('FO\\[EM\\]');
  });

  it('writes the database and material of a call without filters', () => {
    const bare = { database: 'astromat', material: 'any', filters: [], variables: [] } as const;
    const written = renderResolved({ ...bare, filters: [], variables: [] });
    expect(written).toContain('astromat');
    expect(written).toContain('any');
    expect(written).not.toContain('\n');
  });
});

describe('similar names', () => {
  it('are listed with their filter and count', () => {
    const similar = [
      { filter: 'features', term: 'JUAN DE FUCA RIDGE', approx_values: 72_113 },
      { filter: 'variables', term: 'Sr87_Sr86(I)', approx_values: 0 },
      { filter: 'variables', term: 'OLIVINE[MODE]', approx_values: 12 },
    ];
    const written = readBack(renderSimilar(similar));
    for (const leaf of leaves(similar)) expect(written).toContain(leaf);
  });

  it('are left out when there are none', () => {
    expect(renderSimilar([])).toBe('');
  });
});

describe('scan', () => {
  it('writes every field of a sampled scan', () => {
    const { scan } = provenance();
    const written = renderScan(scan);
    for (const leaf of leaves(scan)) expect(written).toContain(leaf);
  });

  it('has a line for each database', () => {
    const complete: ScanOutput = {
      database: 'petdb',
      status: 'complete',
      analyses_read: 12,
      analyses_used: 12,
      matching_approx: 14,
      filtered_here: [],
      set_aside: [],
    };
    const empty: ScanOutput = {
      database: 'astromat',
      status: 'empty',
      analyses_read: 0,
      analyses_used: 0,
      matching_approx: 0,
      filtered_here: [],
      set_aside: [{ reason: 'malformed_record', count: 2 }],
    };
    const lines = renderScan([complete, empty]).split('\n');
    expect(lines).toHaveLength(2);
    for (const leaf of leaves(complete)) expect(lines[0]).toContain(leaf);
    for (const leaf of leaves(empty)) expect(lines[1]).toContain(leaf);
    // Only a sampled scan was stopped.
    expect(lines.join('\n')).not.toMatch(/stopped/);
    expect(lines[0]).not.toMatch(/set aside|filtered here/);
  });
});
