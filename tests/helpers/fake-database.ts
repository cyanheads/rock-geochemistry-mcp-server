/**
 * @fileoverview PetDB or Astromat behind the fake network: every route answers from the recorded
 * responses, and a search hands out the analyses a test gives it in pages, as the API does.
 * @module tests/helpers/fake-database
 */

import type { DatabaseId, FilterInput, ScanOptions } from '@/services/types.js';
import {
  type Answer,
  type FakeNetwork,
  installFakeNetwork,
  json,
  type Outcome,
  type SentRequest,
} from './fake-network.js';
import { recordedText } from './recorded.js';

/** What a promise gave, for a test that expects no failure. */
export function resultOf<T>(outcome: Outcome<T>): T {
  if ('value' in outcome) return outcome.value as T;
  throw outcome.error;
}

/** A record of `/search/results` before any schema has seen it. */
export type RawRecord = Record<string, unknown>;

/** What the database holds and how it behaves. */
export interface FakeDatabaseOptions {
  /**
   * Analyses that match a search, in the database's order. None unless set. Only the years of the
   * search are applied to them.
   */
  readonly analyses?:
    | readonly unknown[]
    | ((parameters: Readonly<Record<string, string>>) => readonly unknown[]);
  /** The count that comes with a page. The API's is approximate. Exact unless set. */
  readonly count?: (matching: number) => number;
  /** Answers other routes, by path and lookup text. `undefined` leaves the route to the recordings. */
  readonly other?: (request: SentRequest) => Answer | undefined;
  /** Stands in for the answer to a search. `index` counts searches from 0. */
  readonly search?: (page: Response, index: number) => Answer;
}

/** The network, and the searches among its requests. */
export interface FakeDatabase {
  readonly network: FakeNetwork;
  /** Parameters of every request to `/search/results`, in order. */
  searches(): Readonly<Record<string, string>>[];
}

/** Recordings of whole vocabularies, or of the largest part there is. */
const VOCABULARIES: Readonly<Record<DatabaseId, Readonly<Record<string, string>>>> = {
  petdb: {
    analysisTypes: 'analysistypes',
    authors: 'authors',
    expeditions: 'expeditions',
    geoFeatures: 'geofeatures-some',
    laboratories: 'laboratories',
    methods: 'methods',
    taxons: 'taxons-whole',
    tectonicSettings: 'tectonicsettings',
    variables: 'variables-whole',
  },
  astromat: {
    analysisTypes: 'analysistypes',
    authors: 'authors',
    expeditions: 'expeditions',
    geoFeatures: 'geofeatures-whole',
    laboratories: 'laboratories',
    taxons: 'taxons-whole',
    variables: 'variables-some',
  },
};

const SEARCH = '/v5/search/results';

/** The key a page ends with. Made up for a record without an ID, which the API never sent. */
function keyOf(record: unknown, index: number): string {
  const id = (record as RawRecord | null)?.batchId;
  return typeof id === 'string' && id !== '' ? id : `without-id-${index}`;
}

/** One page of a search: `size` records after `afterKey`, with a key on the last page too. */
export function searchPage(
  records: readonly unknown[],
  { afterKey, size }: Readonly<Record<string, string>>,
  count = records.length,
): Response {
  const start =
    afterKey === undefined
      ? 0
      : records.findIndex((record, index) => keyOf(record, index) === afterKey) + 1;
  const data = records.slice(start, start + Number(size));
  const last = start + data.length - 1;
  return json({
    status: 'success',
    count,
    ...(data.length > 0 && { afterKey: { batchId: keyOf(records[last], last) } }),
    data,
  });
}

/** The analyses from a range of years, `2016||2019`, both included. Without a range, all of them. */
function inYears(records: readonly unknown[], range: string | undefined): readonly unknown[] {
  if (range === undefined) return records;
  const [from = Number.NaN, to = Number.NaN] = range.split('||').map(Number);
  return records.filter((record) => {
    const year = Number((record as RawRecord | null)?.citationPublicationYear);
    return year >= from && year <= to;
  });
}

function recordedAnswer({ parameters, url }: SentRequest): Response | undefined {
  const database: DatabaseId = url.hostname.includes('astromat') ? 'astromat' : 'petdb';
  const [, , route, name] = url.pathname.split('/');
  switch (route) {
    case 'vocabularies': {
      const file = VOCABULARIES[database][name ?? ''];
      return file === undefined
        ? undefined
        : json(recordedText(`${database}-vocabularies-${file}`));
    }
    case 'citations':
      // The recorded rows are those of the rock papers.
      return json(
        parameters.analysisTypes === 'rock'
          ? recordedText(`${database}-citations-rows`)
          : { status: 'success', data: [] },
      );
    case 'metrics':
      return json(recordedText(`${database}-metrics-totals`));
    case 'samples': {
      const profile = recordedText(`${database}-samples-profile`);
      if (name === 'lookup') return;
      return json(
        profile.includes(`"${decodeURIComponent(name ?? '')}"`)
          ? profile
          : recordedText('petdb-samples-profile-unassigned'),
      );
    }
    default:
      return;
  }
}

/** Replaces `fetch` with the database until `vi.unstubAllGlobals()`. */
export function installFakeDatabase(options: FakeDatabaseOptions = {}): FakeDatabase {
  const { analyses = [], count = (matching) => matching, other, search } = options;
  const network = installFakeNetwork();
  const isSearch = ({ url }: SentRequest) => url.pathname === SEARCH;
  network.otherwise((request) => {
    const { parameters, url } = request;
    const answer = other?.(request);
    if (answer) return answer;
    if (!isSearch(request)) {
      return recordedAnswer(request) ?? new Error(`Nothing is recorded for ${url.href}`);
    }
    const held = typeof analyses === 'function' ? analyses(parameters) : analyses;
    const matching = inYears(held, parameters.publicationYears);
    const page = searchPage(matching, parameters, count(matching.length));
    return search?.(page, network.requests.filter(isSearch).length - 1) ?? page;
  });
  return {
    network,
    searches: () => network.requests.filter(isSearch).map(({ parameters }) => parameters),
  };
}

/** An analysis ID that sorts by its number, in PetDB's form. */
export function hexId(number: number): string {
  return number.toString(16).padStart(32, '0');
}

/** Made up: one value of a record in wt%. */
export function rawValue(variable: string, value: number, variableGroup = 'MAJ'): RawRecord {
  return {
    variableGroup,
    variable,
    value: String(value),
    unit: 'wt%',
    valueMeas: value,
    displayValue: value,
    displayUnit: 'wt%',
  };
}

/**
 * Made up: whole-rock analyses in the order of their IDs, each of a sample of its own, with MgO.
 *
 * @param make - Fields to set on the analysis with this index.
 */
export function rawRecords(count: number, make: (index: number) => RawRecord = () => ({})) {
  return Array.from({ length: count }, (_, index): RawRecord & { batchId: string } => ({
    batchId: hexId(index + 1),
    sampleId: hexId(index + 1_000_000),
    analysisType: 'Rock Analysis',
    analyzedMaterialName: 'WHOLE ROCK',
    citationNum: 1,
    citationPublicationYear: 2_000,
    variables: [rawValue('MgO', 7 + (index % 100) / 100)],
    ...make(index),
  }));
}

/** Filters as a tool passes them on, with any material and nothing else set. */
export function filterInput(overrides: Partial<FilterInput> = {}): FilterInput {
  return { material: { kind: 'any' }, samples: [], terms: {}, variables: [], ...overrides };
}

/** A scan as `rockchem_summarize_values` runs it. */
export function scanOptions(overrides: Partial<ScanOptions> = {}): ScanOptions {
  return {
    callerSetsMax: true,
    maxAnalyses: 10_000,
    measurements: 'requested',
    overflow: 'sample',
    ...overrides,
  };
}
