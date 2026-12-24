/**
 * @fileoverview The text for a read that found nothing: which input it blames, what it asks the
 * database for that, and what it says when the database can't tell. The database is a stand-in that
 * answers with recorded counts.
 * @module tests/mcp-server/tools/shared/empty-result
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { explainEmpty } from '@/mcp-server/tools/shared/empty-result.js';
import { tooManyAuthorCitations, unsupportedFilter, upstreamBusy } from '@/services/errors.js';
import { activeFilters } from '@/services/resolved-query.js';
import type {
  DatabaseSource,
  FilterName,
  ResolvedQuery,
  ScanStatus,
  Term,
} from '@/services/types.js';
import { node, query, term, variable } from '../../../helpers/builders.js';
import { makeCall } from '../../../helpers/fake-network.js';
import { recorded } from '../../../helpers/recorded.js';

/** PetDB's recorded counts of the variables in one group. `MAJ` has the most, then `TE`, then `REE`. */
function recordedGroup(name: string): Term[] {
  const group = recorded('petdb-vocabularies-variables').data.find((entry) => entry.name === name);
  if (!group) throw new Error(`No group ${name} is recorded.`);
  return (group.subValues as { docCount: number; name: string }[]).map((entry) => ({
    approxValues: entry.docCount,
    groups: [name],
    term: entry.name,
  }));
}

const MAJOR = recordedGroup('MAJ');
const TRACE = recordedGroup('TE');
const RARE_EARTH = recordedGroup('REE');

/** A database that only counts, and remembers under which filters it was asked to. */
function counting(answer: (left: readonly FilterName[]) => readonly Term[]): {
  readonly asked: FilterName[][];
  readonly source: DatabaseSource;
} {
  const asked: FilterName[][] = [];
  const unused = () => Promise.reject(new Error('Only counts are needed here.'));
  return {
    asked,
    source: {
      id: 'petdb',
      methodNotes: unused,
      page: unused,
      publications: unused,
      requireTermField() {},
      resolve: unused,
      sample: unused,
      samples: unused,
      scan: unused,
      status: unused,
      async terms(field, scope) {
        if (field !== 'variables' || !scope) throw new Error('The variables are what is counted.');
        const left = activeFilters(scope);
        asked.push(left);
        return answer(left);
      },
      unsupportedFilters: [],
    },
  };
}

const NOTHING_READ = { analysesRead: 0, filteredHere: [] } as const;

const GENERAL =
  'No analyses match all filters together. Remove one, or call rockchem_list_terms with field variables and fewer filters to see what exists.';
/** Set `material` where the search covered less than every material. */
const blaming = (filter: string, advice = 'remove it', material?: string) => {
  const listed = material
    ? `, the other filters, and material ${material}`
    : ' and the other filters';
  return `No analyses match all filters together. ${filter} is the most restrictive; ${advice}, or call rockchem_list_terms with field variables${listed} to see what exists.`;
};
const without = (variables: string, material?: string) => {
  const listed = material
    ? `, the same filters, and material ${material}`
    : ' and the same filters';
  return `These filters match data, but none for ${variables}. rockchem_list_terms with field variables${listed} lists what was measured.`;
};

/** Glass from Iceland, classified as harzburgite, by one laboratory. */
const THREE_NAMES: ResolvedQuery = query({
  material: { kind: 'any', given: [], nodes: [] },
  terms: {
    features: [term('Iceland', ['OCEAN_ISLAND', 'ICELAND'])],
    laboratories: [term('LDEO', ['LDEO'])],
    sample_types: [term('harzburgite', ['igneous', 'plutonic', 'ultramafic', 'HARZBURGITE'])],
  },
});

const VARIABLES = {
  variables: [variable('Os', 'TE'), variable('OLIVINE', 'MODE', { id: 'MODE:OLIVINE' })],
};

describe('the most restrictive filter', () => {
  it.each([
    ['features', { features: MAJOR, laboratories: TRACE, sample_types: RARE_EARTH }],
    ['sample_types', { features: RARE_EARTH, laboratories: TRACE, sample_types: MAJOR }],
    ['laboratories', { features: [], laboratories: TRACE, sample_types: [] }],
  ])('is %s when leaving it out leaves the most values', async (filter, leaving) => {
    const { asked, source } = counting((left) => {
      const gone = Object.entries(leaving).find(([name]) => !left.includes(name as FilterName));
      return gone?.[1] ?? [];
    });
    await expect(explainEmpty(source, THREE_NAMES, NOTHING_READ, makeCall())).resolves.toBe(
      blaming(filter),
    );
    // One count for each filter, with that filter alone left out.
    expect(asked.map((left) => left.toSorted()).toSorted()).toEqual([
      ['features', 'laboratories'],
      ['features', 'sample_types'],
      ['laboratories', 'sample_types'],
    ]);
  });

  it.each([
    [
      'material',
      'set it to any',
      undefined,
      { kind: 'inclusion', given: [], nodes: [node(['inclusion'], { isBranch: true })] },
    ],
    [
      'minerals',
      'replace it with material any',
      'mineral',
      {
        kind: 'mineral',
        given: [term('zircon', ['mineral', 'ZIRCON'])],
        nodes: [node(['mineral', 'ZIRCON'])],
      },
    ],
  ] as const)(
    'says how to do without %s where leaving it out means rock',
    async (filter, advice, listed, material) => {
      const { source } = counting((left) => (left.includes(filter) ? [] : MAJOR));
      const scope = query({ ...THREE_NAMES, material });
      await expect(explainEmpty(source, scope, NOTHING_READ, makeCall())).resolves.toBe(
        blaming(filter, advice, listed),
      );
    },
  );

  it('compares all values, not the most common variable', async () => {
    // Without the laboratory there are fewer of any one variable but more in all.
    const some = (counts: number[]): Term[] =>
      counts.map((approxValues, index) => ({ approxValues, term: `X${index}` }));
    const { source } = counting((left) => {
      if (!left.includes('features')) return some([100]);
      return left.includes('laboratories') ? [] : some([60, 60]);
    });
    await expect(explainEmpty(source, THREE_NAMES, NOTHING_READ, makeCall())).resolves.toBe(
      blaming('laboratories'),
    );
  });

  it('is left out when no single filter is to blame', async () => {
    const { source } = counting(() => []);
    await expect(explainEmpty(source, THREE_NAMES, NOTHING_READ, makeCall())).resolves.toBe(
      GENERAL,
    );
  });

  it('is never the only one that narrows the call, which would then be refused', async () => {
    const iceland = query({ terms: { features: [term('Iceland', ['OCEAN_ISLAND', 'ICELAND'])] } });
    const { source } = counting((left) => (left.includes('features') ? [] : MAJOR));
    const text = await explainEmpty(source, iceland, NOTHING_READ, makeCall());
    expect(text).not.toContain('features is the most restrictive');
  });
});

describe('the number of counts', () => {
  const EVERYTHING = query({
    ...VARIABLES,
    area: { kind: 'bbox', west: -25, south: 63, east: -13, north: 67 },
    material: {
      kind: 'mineral',
      given: [term('olivine', ['mineral', 'OLIVINE'])],
      nodes: [node(['mineral', 'OLIVINE'])],
    },
    publications: [{ citationNumber: 5072, input: '5072' }],
    samples: [{ id: 'a', input: 'a', names: [] }],
    terms: {
      ...THREE_NAMES.terms,
      authors: [term('Doe', ['Doe, J.'])],
      expeditions: [term('KN207', ['KN207'])],
      tectonic_settings: [term('ocean island', ['OCEAN_ISLAND'])],
    },
  });

  it.each([
    ['with variables', EVERYTHING],
    ['without variables', { ...EVERYTHING, variables: [] }],
  ])('is at most 4, however many filters are set, %s', async (_name, everything) => {
    const { asked, source } = counting(() => []);
    await expect(explainEmpty(source, everything, NOTHING_READ, makeCall())).resolves.toBe(GENERAL);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.length).toBeLessThanOrEqual(4);
  });
});

describe('publication years', () => {
  it.each([
    ['a range', { from: 1_990, to: 1_995 }],
    ['a first year', { from: 1_990 }],
    ['a last year', { to: 1_995 }],
  ] as const)('are blamed as one filter, and left out as one: %s', async (_name, years) => {
    const { asked, source } = counting((left) =>
      left.includes('year_from') || left.includes('year_to') ? [] : MAJOR,
    );
    const dated = query({
      material: { kind: 'any', given: [], nodes: [] },
      terms: { features: [term('Iceland', ['COUNTRY', 'ICELAND'])] },
      years,
    });
    await expect(explainEmpty(source, dated, NOTHING_READ, makeCall())).resolves.toBe(
      blaming('The publication year'),
    );
    expect(asked).toEqual([['features']]);
  });
});

describe('variables that were not measured', () => {
  const measured = query({ ...THREE_NAMES, ...VARIABLES });

  it('are named when the other filters match data, after one count', async () => {
    const { asked, source } = counting((left) => (left.includes('variables') ? [] : MAJOR));
    await expect(explainEmpty(source, measured, NOTHING_READ, makeCall())).resolves.toBe(
      without('Os, MODE:OLIVINE'),
    );
    expect(asked).toEqual([['sample_types', 'features', 'laboratories']]);
  });

  it('are not to blame when nothing matches without them either', async () => {
    const { source } = counting((left) =>
      left.includes('variables') && !left.includes('features') ? TRACE : [],
    );
    await expect(explainEmpty(source, measured, NOTHING_READ, makeCall())).resolves.toBe(
      blaming('features'),
    );
  });
});

describe('records that were read and then left out here', () => {
  const circle = query({
    ...THREE_NAMES,
    ...VARIABLES,
    area: { kind: 'near', latitude: 64, longitude: -19, radiusKm: 5 },
  });

  it.each<[string, FilterName[], string[]]>([
    ['one filter', ['near'], ['near']],
    ['bracketed variables', ['variables'], ['variables']],
    ['a circle and bracketed variables', ['near', 'variables'], ['near', 'variables']],
  ])('blame no filter for good when only part was read: %s', async (_name, filteredHere, named) => {
    const { asked, source } = counting(() => MAJOR);
    const status: ScanStatus = {
      analysesRead: 10_000,
      analysesUsed: 0,
      database: 'petdb',
      filteredHere,
      matchingApprox: 772_804,
      setAside: [],
      status: 'sampled',
      stoppedBy: 'max_analyses',
    };
    const text = await explainEmpty(source, circle, status, makeCall());
    expect(text).toMatch(/^Read 10000 of about 772804 analyses, and none passed /);
    expect(text).toMatch(
      /, which can only be checked after reading\. Others may, so add a filter that narrows the search and call again\.$/,
    );
    for (const name of named) expect(text).toContain(name);
    // The rest of the matches may pass, so removing a filter is no advice here.
    expect(text).not.toContain('most restrictive');
    expect(asked).toEqual([]);
  });

  it('are explained the same way for a complete scan as for a page', async () => {
    const { asked, source } = counting(() => MAJOR);
    const status: ScanStatus = {
      analysesRead: 812,
      analysesUsed: 0,
      database: 'petdb',
      filteredHere: ['near'],
      matchingApprox: 812,
      setAside: [],
      status: 'empty',
    };
    await expect(explainEmpty(source, circle, status, makeCall())).resolves.toBe(blaming('near'));
    expect(asked).toEqual([]);
  });

  it.each<[string, FilterName[], string]>([
    ['the circle', ['near'], blaming('near')],
    ['bracketed variables', ['variables'], without('Os, MODE:OLIVINE')],
    ['two filters', ['near', 'variables'], GENERAL],
  ])('show what emptied the result without a count: %s', async (_name, filteredHere, text) => {
    const { asked, source } = counting(() => MAJOR);
    const read = { analysesRead: 812, filteredHere };
    await expect(explainEmpty(source, circle, read, makeCall())).resolves.toBe(text);
    expect(asked).toEqual([]);
  });
});

describe('when the database cannot count', () => {
  it.each([
    [
      'it is busy',
      upstreamBusy({ cause: new Error('429'), database: 'petdb', retryAfterSeconds: 9 }),
    ],
    ['it is down', new McpError(JsonRpcErrorCode.ServiceUnavailable, 'PetDB answered 503.')],
    ['the time is up', new McpError(JsonRpcErrorCode.Timeout, 'The call ran out of time.')],
    [
      'a variable has square brackets',
      unsupportedFilter({
        database: 'petdb',
        field: 'variables',
        why: 'FO[EM] cannot scope counts.',
      }),
    ],
    [
      'omitting years exceeds the author citation limit',
      tooManyAuthorCitations({ count: 401, database: 'petdb' }),
    ],
  ])('because %s, the text names no filter', async (_why, failure) => {
    const { source } = counting(() => {
      throw failure;
    });
    await expect(explainEmpty(source, THREE_NAMES, NOTHING_READ, makeCall())).resolves.toBe(
      GENERAL,
    );
  });

  it('one failed count of several is enough', async () => {
    const { source } = counting((left) => {
      if (!left.includes('sample_types')) {
        throw upstreamBusy({ cause: undefined, database: 'petdb', retryAfterSeconds: 1 });
      }
      return left.includes('features') ? [] : MAJOR;
    });
    await expect(explainEmpty(source, THREE_NAMES, NOTHING_READ, makeCall())).resolves.toBe(
      GENERAL,
    );
  });

  it('a mistake in this server is not hidden', async () => {
    for (const failure of [
      new TypeError('x is not a function'),
      new McpError(JsonRpcErrorCode.InternalError, 'Broken.'),
    ]) {
      const { source } = counting(() => {
        throw failure;
      });
      await expect(explainEmpty(source, THREE_NAMES, NOTHING_READ, makeCall())).rejects.toBe(
        failure,
      );
    }
  });
});

it('recomputes author citations when omitting years or publication and drops them with authors', async () => {
  const seen: { readonly authors: boolean; readonly citations: number; readonly years: boolean }[] =
    [];
  const unused = () => Promise.reject(new Error('Only counts are needed here.'));
  const source: DatabaseSource = {
    id: 'petdb',
    methodNotes: unused,
    page: unused,
    publications: unused,
    requireTermField() {},
    resolve: unused,
    sample: unused,
    samples: unused,
    scan: unused,
    status: unused,
    async terms(_field, scope) {
      if (!scope) return [];
      seen.push({
        authors: scope.terms.authors !== undefined,
        citations: scope.authorCitations?.length ?? 0,
        years: scope.years !== undefined,
      });
      return scope.years === undefined && (scope.authorCitations?.length ?? 0) > 0 ? MAJOR : [];
    },
    unsupportedFilters: [],
  };
  const scope = query({
    authorCitations: [{ citationNumber: 54, year: 1977 }],
    material: { kind: 'any', given: [], nodes: [] },
    publications: [{ citationNumber: 5072, input: '5072' }],
    terms: { authors: [term('White, W. M.', ['White, W. M.'])] },
    years: { from: 2020, to: 2025 },
  });
  await expect(explainEmpty(source, scope, NOTHING_READ, makeCall())).resolves.toBe(
    blaming('The publication year'),
  );
  // Omitting years keeps authorCitations; omitting authors drops authorCitations; omitting publication keeps authorCitations.
  expect(seen).toContainEqual({ authors: true, citations: 1, years: false });
  expect(seen).toContainEqual({ authors: false, citations: 0, years: true });
});

it('ends with the call when the caller goes away', async () => {
  const caller = new AbortController();
  const failure = new McpError(JsonRpcErrorCode.Timeout, 'The request was cancelled.');
  const { source } = counting(() => {
    caller.abort();
    throw failure;
  });
  await expect(
    explainEmpty(source, THREE_NAMES, NOTHING_READ, makeCall({ signal: caller.signal })),
  ).rejects.toBe(failure);
});
