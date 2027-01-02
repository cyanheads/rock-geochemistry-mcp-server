/**
 * @fileoverview What a response asks to be cited: the database, the date, the query in words, and the
 * papers, of which 25 are listed and all are counted.
 * @module tests/mcp-server/tools/shared/citation
 */

import { describe, expect, it } from 'vitest';
import {
  buildCitation,
  describeQuery,
  renderCitations,
} from '@/mcp-server/tools/shared/citation.js';
import { citationSchema } from '@/mcp-server/tools/shared/schemas.js';
import type { PublicationUse } from '@/services/types.js';
import { node, PORTNER, query, term, variable } from '../../../helpers/builders.js';
import { leaves, readBack } from '../../../helpers/markdown.js';

const READ_AT = '2026-12-23T23:59:59.999Z';

/** Papers with fewer and fewer analyses. */
function papers(count: number): PublicationUse[] {
  return Array.from({ length: count }, (_, index) => ({
    analyses: count - index,
    publication: { citationNumber: 1_000 + index, code: `AUTHOR ${index}, 1990`, year: 1_990 },
  }));
}

describe('the query in words', () => {
  it('names the material, what each filter selected, and the variables', () => {
    const described = describeQuery(
      query({
        area: { kind: 'near', latitude: 46, longitude: -130, radiusKm: 50 },
        material: {
          kind: 'mineral',
          given: [term('olivine', ['mineral', 'OLIVINE'])],
          nodes: [node(['mineral', 'OLIVINE'])],
        },
        terms: {
          features: [
            term('Iceland', ['COUNTRY', 'ICELAND'], ['OCEAN_ISLAND', 'ICELAND']),
            term('axial', ['SEAMOUNT', 'AXIAL']),
          ],
        },
        variables: [variable('MgO'), variable('Sr87_Sr86', 'IR', { input: '87Sr/86Sr' })],
        years: { from: 1990 },
      }),
    );
    expect(described).toMatch(/^material: mineral; /);
    // One entry per filter, with the names that were searched rather than the ones typed.
    expect(described).toContain(
      'features: COUNTRY > ICELAND, OCEAN_ISLAND > ICELAND, SEAMOUNT > AXIAL',
    );
    expect(described).toContain('OLIVINE');
    expect(described).toMatch(/near: [^;]*46[^;]*-130/);
    expect(described).toContain('50');
    expect(described).toContain('year_from: 1990');
    expect(described).toMatch(/variables: MgO, Sr87_Sr86$/);
    expect(described).not.toContain('87Sr/86Sr');
  });

  it('is the material alone without filters', () => {
    expect(describeQuery(query())).toBe('material: rock');
  });
});

describe('building a citation', () => {
  it('takes the page to cite and the date of the read', () => {
    const cited = buildCitation({
      database: 'petdb',
      publications: [{ analyses: 12, publication: PORTNER }],
      query: 'material: rock',
      readAt: READ_AT,
    });
    expect(cited).toEqual({
      accessed: '2026-12-23',
      database: 'petdb',
      publication_count: 1,
      publications: [
        {
          citation_number: 5072,
          code: 'Portner, 2025',
          doi: '10.1029/2025gc012229',
          n_analyses: 12,
          year: 2025,
        },
      ],
      query: 'material: rock',
      url: 'https://earthchem.org/petdb',
    });
    expect(citationSchema.safeParse(cited).success).toBe(true);
    const astromat = buildCitation({
      database: 'astromat',
      publications: [],
      query: '',
      readAt: READ_AT,
    });
    expect(astromat.url).toBe('https://www.astromat.org');
  });

  it('distinguishes candidates from the sources of the records read', () => {
    const guidance = citationSchema.shape.publication_count.description;
    expect(guidance).toContain('candidates');
    expect(guidance).toContain('group counted values by publication');
  });

  it.each([
    [24, 24],
    [25, 25],
    [26, 25],
    [6_196, 25],
  ])('of %i papers lists %i, the most used first, and counts them all', (total, listed) => {
    const cited = buildCitation({
      database: 'petdb',
      publications: papers(total),
      query: 'material: rock',
      readAt: READ_AT,
    });
    expect(cited.publication_count).toBe(total);
    expect(cited.publications).toHaveLength(listed);
    expect(cited.publications[0]).toMatchObject({ citation_number: 1_000, n_analyses: total });
    expect(cited.publications.at(-1)).toMatchObject({ citation_number: 1_000 + listed - 1 });
  });

  it('lists a paper without a DOI or a year, and invents neither', () => {
    const { publications } = buildCitation({
      database: 'petdb',
      publications: [{ analyses: 3, publication: { citationNumber: 6, code: 'CLAGUE, 1981' } }],
      query: 'material: rock',
      readAt: READ_AT,
    });
    expect(JSON.parse(JSON.stringify(publications))).toEqual([
      { citation_number: 6, code: 'CLAGUE, 1981', n_analyses: 3 },
    ]);
  });

  it('counts zero when the analyses read are from no paper', () => {
    const cited = buildCitation({
      database: 'petdb',
      publications: [],
      query: 'material: rock',
      readAt: READ_AT,
    });
    expect(cited).toMatchObject({ publications: [], publication_count: 0 });
  });

  it('lists nothing and gives no count when no analysis was read', () => {
    const cited = buildCitation({ database: 'petdb', query: 'material: any', readAt: READ_AT });
    expect(cited.publications).toEqual([]);
    expect(cited).not.toHaveProperty('publication_count');
  });
});

describe('rendering citations', () => {
  const cited = buildCitation({
    database: 'petdb',
    publications: [{ analyses: 40, publication: PORTNER }, ...papers(30)],
    query: 'material: rock; features: SEAMOUNT > AXIAL; variables: FO[EM], MgO*',
    readAt: READ_AT,
  });

  it('writes every field of the citation and of each listed paper', () => {
    const written = readBack(renderCitations([cited]));
    for (const leaf of leaves(cited)) expect(written).toContain(leaf);
    expect(written).toMatch(/\b31\b/);
    expect(written.match(/^- /gm)).toHaveLength(25);
  });

  it('keeps the facts of one paper on its line', () => {
    const line = readBack(renderCitations([cited]))
      .split('\n')
      .find((candidate) => candidate.includes('Portner, 2025'));
    for (const said of ['5072', '2025', 'https://doi.org/10.1029/2025gc012229', '40']) {
      expect(line).toContain(said);
    }
  });

  it('writes short citations that hold Markdown as text', () => {
    const written = renderCitations([
      { ...cited, publications: [{ citation_number: 1, code: '*SMITH* [IN PRESS]\n# 2001' }] },
    ]);
    expect(written).toContain('\\*SMITH\\* \\[IN PRESS\\]\\\n\\# 2001');
    expect(written).toContain('FO\\[EM\\]');
  });

  it('tells no papers from papers that are not known', () => {
    const { publication_count: _count, ...uncounted } = { ...cited, publications: [] };
    const written = renderCitations([{ ...uncounted, publication_count: 0 }]);
    expect(written).toContain('https://earthchem.org/petdb');
    expect(written).toContain('2026-12-23');
    expect(written).toMatch(/papers:\W*0/i);
    expect(renderCitations([uncounted])).toMatch(/papers:\W*not known/i);
  });

  it('gives each database a block of its own', () => {
    const written = renderCitations([cited, { ...cited, database: 'astromat', publications: [] }]);
    expect(written.split('\n\n')).toHaveLength(2);
    expect(renderCitations([])).toBe('');
  });

  it('includes plain escaped bibcode without a link only for non-DOI papers (#40)', () => {
    const mixed = buildCitation({
      database: 'astromat',
      publications: [
        {
          analyses: 2,
          publication: {
            bibcode: '1973E&PSL..18..237C',
            citationNumber: 84,
            code: 'CHAPPELL,1973',
            doi: '10.1016/0012-821x(73)90062-9',
            year: 1973,
          },
        },
        {
          analyses: 1,
          publication: {
            bibcode: '1972afls.conf..206C',
            citationNumber: 90,
            code: 'CHRISTIAN,1972',
            year: 1972,
          },
        },
        {
          analyses: 1,
          publication: {
            bibcode: '1973E&PSL..18..237C',
            citationNumber: 99,
            code: 'AMP,1973',
            year: 1973,
          },
        },
      ],
      query: 'material: whole_rock',
      readAt: READ_AT,
    });
    expect(mixed.publications[0]).not.toHaveProperty('bibcode');
    expect(mixed.publications[1]).toMatchObject({ bibcode: '1972afls.conf..206C' });
    expect(mixed.publications[2]).toMatchObject({ bibcode: '1973E&PSL..18..237C' });
    expect(citationSchema.safeParse(mixed).success).toBe(true);

    const rendered = renderCitations([mixed]);
    const lines = rendered.split('\n');
    const doiLine = lines.find((line) => line.includes('CHAPPELL,1973')) ?? '';
    const bibLine = lines.find((line) => line.includes('CHRISTIAN,1972')) ?? '';
    const ampLine = lines.find((line) => line.includes('AMP,1973')) ?? '';

    expect(doiLine).toContain('https://doi.org/');
    expect(doiLine).not.toContain('1973E&PSL..18..237C');
    expect(bibLine).toContain('1972afls.conf..206C');
    expect(bibLine).not.toContain('http');
    expect(bibLine).not.toContain('](');
    expect(readBack(ampLine)).toContain('1973E&PSL..18..237C');
    expect(ampLine).not.toContain('http');
    expect(ampLine).not.toContain('](');

    const read = readBack(rendered);
    for (const leaf of leaves(mixed)) expect(read).toContain(leaf);
  });
});
