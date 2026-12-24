/**
 * @fileoverview Small valid values of the service types, for tests that need one with a few fields
 * set. The names and numbers are taken from recorded responses.
 * @module tests/helpers/builders
 */

import type { Provenance } from '@/mcp-server/tools/shared/schemas.js';
import type { RowValue, SampleRow } from '@/services/measurements/sample-rows.js';
import type {
  Measurement,
  PublicationRef,
  ReducedAnalysis,
  ResolvedQuery,
  ResolvedTerm,
  ResolvedVariable,
  VocabularyNode,
} from '@/services/types.js';

/** A vocabulary node whose upstream spelling is its path. */
export function node(
  path: readonly [string, ...string[]],
  overrides: Partial<VocabularyNode> = {},
): VocabularyNode {
  return { path, spellings: [path], approxValues: 1, isBranch: false, ...overrides };
}

/** A name and the nodes it selected. */
export function term(
  input: string,
  ...paths: [readonly [string, ...string[]], ...(readonly [string, ...string[]])[]]
): ResolvedTerm {
  const [first, ...rest] = paths;
  return { input, nodes: [node(first), ...rest.map((path) => node(path))] };
}

/** A variable in one group, asked for by its code. */
export function variable(
  code: string,
  group = 'MAJ',
  overrides: Partial<ResolvedVariable> = {},
): ResolvedVariable {
  return { code, groups: [group], id: code, input: code, ...overrides };
}

/** A query with no filter but the material: PetDB rock. */
export function query(overrides: Partial<ResolvedQuery> = {}): ResolvedQuery {
  return {
    database: 'petdb',
    material: { kind: 'rock', given: [], nodes: [node(['rock'], { isBranch: true })] },
    publications: [],
    samples: [],
    similar: [],
    terms: {},
    variables: [],
    ...overrides,
  };
}

/** The recorded paper behind the Axial Seamount glasses. */
export const PORTNER: PublicationRef = {
  citationNumber: 5072,
  code: 'Portner, 2025',
  doi: '10.1029/2025gc012229',
  year: 2025,
};

/** One value of a row, alone in its analysis unless `overrides` says more. */
export function rowValue(
  id: string,
  value: number,
  unit = 'wt%',
  overrides: Partial<RowValue> = {},
): RowValue {
  return { variable: id, value, unit, n: 1, min: value, max: value, ...overrides };
}

type SampleTableRow = Extract<SampleRow, { readonly per: 'sample' }>;
type AnalysisTableRow = Extract<SampleRow, { readonly per: 'analysis' }>;

const rowBase = {
  database: 'petdb',
  features: [],
  methods: [],
  nAnalyses: 1,
  substance: 'rock',
  tectonicSettings: [],
  values: [],
} as const;

/** One row of a table with a row per sample. */
export function sampleRow(id: string, overrides: Partial<SampleTableRow> = {}): SampleTableRow {
  return {
    ...rowBase,
    per: 'sample',
    nPublications: 1,
    sampleKey: `petdb:${id}`,
    sampleId: id,
    ...overrides,
  };
}

/** One row of a table with a row per analysis. */
export function analysisRow(
  id: string,
  overrides: Partial<AnalysisTableRow> = {},
): AnalysisTableRow {
  return { ...rowBase, per: 'analysis', analysisId: id, sampleKey: `petdb:${id}`, ...overrides };
}

/** One value read from a record. */
export function measurement(
  code: string,
  value: number,
  overrides: Partial<Omit<Measurement, 'problem' | 'value'>> = {},
): Measurement {
  return {
    code,
    group: 'MAJ',
    reportedUnit: 'wt%',
    reportedValue: String(value),
    unit: 'wt%',
    value,
    variable: code,
    ...overrides,
  };
}

/** One whole-rock analysis of a sample that has nothing but an ID. */
export function analysis(id: string, overrides: Partial<ReducedAnalysis> = {}): ReducedAnalysis {
  return {
    analysisId: id,
    database: 'petdb',
    material: { kind: 'whole_rock' },
    measurements: [],
    sample: {
      features: [],
      id: `sample-${id}`,
      key: `petdb:sample-${id}`,
      keyedBy: 'id',
      tectonicSettings: [],
      typePath: [],
    },
    substance: 'rock',
    valueCount: 0,
    ...overrides,
  };
}

/** Provenance of a complete scan of one place and one variable. */
export function provenance(overrides: Partial<Provenance> = {}): Provenance {
  return {
    filters: {
      database: 'petdb',
      material: 'rock',
      filters: [
        { filter: 'features', input: 'Axial', terms: ['SEAMOUNT > AXIAL'] },
        { filter: 'year_from', input: '2000', terms: [] },
      ],
      variables: [
        { input: 'eNd', code: 'E_Nd', groups: ['IR'], label: 'epsilon neodymium' },
        { input: 'MgO', code: 'MgO', groups: ['MAJ'] },
      ],
    },
    scan: [
      {
        database: 'petdb',
        status: 'sampled',
        stopped_by: 'time',
        analyses_read: 4_000,
        analyses_used: 3_900,
        matching_approx: 9_331,
        filtered_here: ['year_from'],
        set_aside: [{ reason: 'unreadable_number', count: 3 }],
      },
    ],
    citation: [
      {
        database: 'petdb',
        url: 'https://earthchem.org/petdb',
        accessed: '2026-12-23',
        query: 'material: rock; features: SEAMOUNT > AXIAL; variables: E_Nd, MgO',
        publications: [
          {
            citation_number: 5_072,
            code: 'Portner, 2025',
            year: 2_025,
            doi: '10.1029/2025gc012229',
            n_analyses: 12,
          },
          { citation_number: 6, code: 'CLAGUE, 1981' },
        ],
        publication_count: 31,
      },
    ],
    ...overrides,
  };
}
