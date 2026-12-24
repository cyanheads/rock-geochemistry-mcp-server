#!/usr/bin/env bun
/**
 * @fileoverview Checks the live PetDB and Astromat APIs against what this server relies on: that each
 * filter form still selects what it says, that the lists read whole still fit in one request, and that
 * the rules for reading records still hold. Neither API is documented in the version used here, and
 * both answer a form they don't know with a success, so a change shows only in the numbers.
 *
 * Run it by hand, before a release or when results look wrong. It sends about 110 requests, one at a
 * time, and takes about five minutes. Lines marked `look` report something for a person to read. It
 * exits 1 when a check fails.
 *
 * @example
 * // bun run check:upstream
 * @module scripts/check-upstream
 */

import { setTimeout as pause } from 'node:timers/promises';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { startCall } from '../src/services/call.js';
import {
  disposeDatabaseSources,
  getDatabaseSource,
  initDatabaseSources,
} from '../src/services/database-sources.js';
import {
  createEarthchemClient,
  type EarthchemClient,
  MAX_REQUEST_SIZE,
  type VocabularyField,
} from '../src/services/earthchem/earthchem-client.js';
import {
  isSendableName,
  type SearchFilters,
} from '../src/services/earthchem/earthchem-parameters.js';
import { distanceKm, planSearch } from '../src/services/earthchem/query-planner.js';
import { attributeValues } from '../src/services/measurements/counted-values.js';
import { countEach } from '../src/services/measurements/order.js';
import { summarize } from '../src/services/measurements/statistics.js';
import { nodeName, nodePath } from '../src/services/resolved-query.js';
import type {
  Call,
  DatabaseId,
  FilterInput,
  Measurement,
  ReducedAnalysis,
  ResolvedQuery,
  ScanOptions,
  ScanResult,
  TermFilter,
  VocabularyNode,
} from '../src/services/types.js';
import { toNodes } from '../src/services/vocabulary/vocabulary-service.js';

/** Between two requests, on top of the client's own spacing. */
const PAUSE_MS = 1_000;

/** The databases' counts are approximate. */
const COUNT_TOLERANCE = 0.03;

let failures = 0;

function report(passed: boolean, what: string, detail = ''): void {
  if (!passed) failures += 1;
  console.log(`${passed ? 'ok  ' : 'FAIL'}  ${what}${detail && `: ${detail}`}`);
}

function look(what: string, detail: string): void {
  console.log(`look  ${what}: ${detail}`);
}

const newCall = (): Call => startCall(createMockContext());

/** Runs one group of checks. A request that fails costs only its own group. */
async function group(name: string, checks: () => Promise<void>): Promise<void> {
  console.log(`\n${name}`);
  try {
    await checks();
  } catch (error) {
    report(false, name, error instanceof Error ? error.message : String(error));
  }
}

/* ------------------------------------------------------------------ */
/* Filter forms                                                        */
/* ------------------------------------------------------------------ */

/** A filter and the vocabulary that holds its names. */
type NamedFilter = 'analysisTypes' | 'variables' | TermFilter;

const VOCABULARIES: Readonly<Record<NamedFilter, VocabularyField>> = {
  analysisTypes: 'analysisTypes',
  authors: 'authors',
  expeditions: 'expeditions',
  features: 'geoFeatures',
  laboratories: 'laboratories',
  sample_types: 'taxons',
  tectonic_settings: 'tectonicSettings',
  variables: 'variables',
};

/** A set of a few thousand analyses to try each filter in, and others for the filters it can't serve. */
const BASES = {
  petdb: {
    features: { taxons: [{ isBranch: false, path: ['exotic', 'KIMBERLITE'] }] },
    others: { geoFeatures: [{ name: 'JUAN DE FUCA', type: 'SPREADING_CENTER' }] },
  },
  astromat: {
    // Australian meteorites name one expedition. Lunar basalts come from several.
    expeditions: { taxons: [{ isBranch: true, path: ['LUNAR', 'BASALT'] }] },
    features: {
      taxons: [{ isBranch: true, path: ['METEORITE', 'Chondrite (Carbonaceous)', 'CM'] }],
    },
    others: { geoFeatures: [{ name: 'Australia', type: 'COUNTRY' }] },
  },
} as const satisfies Record<
  DatabaseId,
  { readonly [filter in NamedFilter]?: SearchFilters } & { readonly others: SearchFilters }
>;

function baseFor(database: DatabaseId, filter: NamedFilter): SearchFilters {
  const bases: { readonly [filter in NamedFilter]?: SearchFilters } = BASES[database];
  return bases[filter] ?? BASES[database].others;
}

/** The filters a query with these names would send, written by the server's own planner. */
function filtersFor(
  database: DatabaseId,
  filter: NamedFilter,
  nodes: readonly VocabularyNode[],
): SearchFilters {
  const query: ResolvedQuery = {
    database,
    material: {
      given: [],
      kind: filter === 'analysisTypes' ? 'rock' : 'any',
      nodes: filter === 'analysisTypes' ? nodes : [],
    },
    publications: [],
    samples: [],
    similar: [],
    terms:
      filter === 'analysisTypes' || filter === 'variables'
        ? {}
        : { [filter]: nodes.map((node) => ({ input: nodePath(node), nodes: [node] })) },
    variables:
      filter === 'variables'
        ? nodes.map(({ path: [variableGroup, code = ''] }) => ({
            code,
            groups: [variableGroup],
            id: code,
            input: code,
          }))
        : [],
  };
  return planSearch(query).requests[0];
}

async function checkForms(client: EarthchemClient): Promise<void> {
  const { database } = client;
  const count = async (filters: SearchFilters) => {
    await pause(PAUSE_MS);
    const { matchingApprox } = await client.searchResults(filters, { size: 1 }, newCall());
    return matchingApprox;
  };

  const filters = (Object.keys(VOCABULARIES) as NamedFilter[]).filter(
    (filter) => database === 'petdb' || filter !== 'tectonic_settings',
  );
  for (const filter of filters) {
    await group(`${database} ${filter}`, async () => {
      const base = baseFor(database, filter);
      await pause(PAUSE_MS);
      const nodes = toNodes(await client.vocabulary(VOCABULARIES[filter], base, newCall()));
      const [a, b] = nodes
        .filter(({ isBranch, path }) => !isBranch && path.every(isSendableName))
        .filter(({ path }) => !path.includes('UNKNOWN'))
        .sort((x, y) => y.approxValues - x.approxValues);
      if (!a || !b) throw new Error('fewer than two names to try');
      const within = (chosen: readonly VocabularyNode[]) =>
        count({ ...base, ...filtersFor(database, filter, chosen) });
      const [first, second, both] = [await within([a]), await within([b]), await within([a, b])];
      const most = Math.max(first, second);
      const sum = first + second;
      // An analysis has one type, so there the counts add up. Elsewhere the two can overlap.
      const isExclusive = filter === 'analysisTypes';
      const least = isExclusive ? sum * (1 - COUNT_TOLERANCE) : most;
      report(
        Math.min(first, second) > 0 && both >= least && both <= sum * (1 + COUNT_TOLERANCE),
        `${nodePath(a)} || ${nodePath(b)}`,
        `${first} and ${second}, together ${both}`,
      );
      const parent = nodes.find(
        ({ isBranch, path }) =>
          isBranch && path.length < a.path.length && path.every((name, i) => name === a.path[i]),
      );
      if (filter !== 'sample_types' || !parent) return;
      const branch = await within([parent]);
      report(branch >= first, `the branch ${nodePath(parent)}`, `${branch}, a leaf ${first}`);
    });
  }

  await group(`${database} single values`, async () => {
    const base = BASES[database].others;
    const all = await count(base);
    const page = await client.searchResults(base, { size: 5 }, newCall());
    const [record] = page.records;
    const { citationNum, citationPublicationYear, sampleId } = record ?? {};
    if (!citationNum || !citationPublicationYear || !sampleId) {
      throw new Error('the first analysis has no paper, year, or sample ID to try');
    }
    const narrower: readonly (readonly [string, SearchFilters])[] = [
      ['citation', { ...base, citation: citationNum }],
      ['publicationYears', { ...base, publicationYear: citationPublicationYear }],
      ['sample', { ...base, sample: sampleId }],
    ];
    for (const [name, narrowed] of narrower) {
      const matching = await count(narrowed);
      report(matching > 0 && matching < all, name, `${matching} of ${all}`);
    }
    const next = await client.searchResults(base, { after: page.next ?? '', size: 5 }, newCall());
    const ids = [...page.records, ...next.records].map(({ batchId }) => batchId);
    report(
      ids.length === 10 &&
        new Set(ids).size === 10 &&
        ids.every((id, i) => i === 0 || id > (ids[i - 1] ?? '')),
      'afterKey',
      'two pages of 5, in order, none twice',
    );
  });
}

/* ------------------------------------------------------------------ */
/* Lists read whole                                                    */
/* ------------------------------------------------------------------ */

/** Papers on 2026-12-23. The databases only grow. */
const PAPERS = { petdb: 3_835, astromat: 5_370 } as const satisfies Record<DatabaseId, number>;

/** From this share of the most entries one request returns, a list needs another way to be read. */
const NEARLY_FULL = 0.9;

async function checkLists(client: EarthchemClient): Promise<void> {
  const { database } = client;
  await group(`${database} publication index`, async () => {
    const papers = new Set<number>();
    for (const part of client.citationParts) {
      await pause(PAUSE_MS);
      const rows = await client.citations(part, newCall());
      for (const { citationNum } of rows) papers.add(citationNum);
      report(rows.length < MAX_REQUEST_SIZE * NEARLY_FULL, part, `${rows.length} rows`);
    }
    report(papers.size >= PAPERS[database], 'papers', String(papers.size));
  });
  await group(`${database} longest vocabulary`, async () => {
    await pause(PAUSE_MS);
    const { length } = await client.vocabulary('authors', {}, newCall());
    report(length < MAX_REQUEST_SIZE * NEARLY_FULL, 'authors', `${length} names`);
  });
}

/* ------------------------------------------------------------------ */
/* Rules for names and records                                         */
/* ------------------------------------------------------------------ */

const NO_FILTERS: FilterInput = {
  material: { kind: 'rock' },
  samples: [],
  terms: {},
  variables: [],
};

const SCAN: ScanOptions = {
  callerSetsMax: true,
  maxAnalyses: 2_000,
  measurements: 'requested',
  overflow: 'sample',
};

async function scan(
  database: DatabaseId,
  filters: Partial<FilterInput>,
  options: Partial<ScanOptions> = {},
): Promise<ScanResult> {
  await pause(PAUSE_MS);
  const source = getDatabaseSource(database);
  const call = newCall();
  const query = await source.resolve({ ...NO_FILTERS, ...filters }, call);
  return source.scan(query, { ...SCAN, ...options }, call);
}

/** The reason a call fails with, or what it returned instead. */
async function reasonOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
    return 'no error';
  } catch (error) {
    if (error instanceof McpError) return String(error.data?.reason ?? error.message);
    throw error;
  }
}

async function checkNames(): Promise<void> {
  const cases: readonly {
    readonly database: DatabaseId;
    readonly expected: string;
    readonly filter: TermFilter;
    readonly input: string;
  }[] = [
    { database: 'petdb', filter: 'sample_types', input: 'Basalts', expected: 'BASALT' },
    {
      database: 'petdb',
      filter: 'features',
      input: 'mid–atlantic ridge',
      expected: 'MID-ATLANTIC RIDGE',
    },
    { database: 'petdb', filter: 'features', input: 'EPR', expected: 'EAST PACIFIC RISE' },
    {
      database: 'petdb',
      filter: 'tectonic_settings',
      input: 'island arc',
      expected: 'VOLCANIC ARC',
    },
    { database: 'astromat', filter: 'sample_types', input: 'CI chondrite', expected: 'CI' },
    { database: 'astromat', filter: 'expeditions', input: 'apollo 15', expected: 'APOLLO 15' },
  ];
  await group('names as people type them', async () => {
    for (const { database, expected, filter, input } of cases) {
      const query = await getDatabaseSource(database).resolve(
        { ...NO_FILTERS, terms: { [filter]: [input] } },
        newCall(),
      );
      const names = query.terms[filter]?.flatMap(({ nodes }) => nodes.map(nodeName));
      report(names?.includes(expected) ?? false, `${database} ${input}`, names?.join(', '));
    }
    const typed = ['⁸⁷Sr/⁸⁶Sr', 'εNd', 'mgo', 'FeO*'];
    const { similar, variables } = await getDatabaseSource('petdb').resolve(
      { ...NO_FILTERS, variables: typed },
      newCall(),
    );
    report(
      variables.length === typed.length,
      typed.join(', '),
      variables.map(({ id }) => id).join(', '),
    );
    look('close to them and not used', similar.map(({ term }) => term).join(', '));
    const unknown = getDatabaseSource('petdb').resolve(
      { ...NO_FILTERS, terms: { sample_types: ['basallt'] } },
      newCall(),
    );
    report((await reasonOf(unknown)) === 'unknown_term', 'a name that is not on record');
  });
}

async function checkMaterials(): Promise<void> {
  await group('materials', async () => {
    const client = createEarthchemClient('petdb');
    const types = toNodes(await client.vocabulary('analysisTypes', {}, newCall()));
    client.dispose();
    const known = ['GLASS', 'WHOLE ROCK', 'UNSPECIFIED ROCK MATERIAL AS WHOLE ROCK OR GLASS'];
    const rocks = types.flatMap(({ path: [root, name] }) =>
      root === 'rock' && name ? [name] : [],
    );
    report(
      rocks.length === 3 && known.every((name) => rocks.includes(name)),
      'petdb rock',
      rocks.join(', '),
    );

    const meteorite = { terms: { sample_types: ['CM chondrite'] }, variables: ['MgO'] };
    const kinds = ({ analyses }: ScanResult) => [
      ...new Set(analyses.map(({ material }) => material.kind)),
    ];
    const rock = await scan('astromat', meteorite);
    report(
      kinds(rock).every((kind) => ['glass', 'soil', 'whole_rock'].includes(kind)),
      'astromat rock leaves out the parts of a rock',
      kinds(rock).join(', '),
    );
    const parts = await scan('astromat', {
      ...meteorite,
      material: { kind: 'component', names: [] },
    });
    report(
      kinds(parts).every((kind) => ['component', 'inclusion'].includes(kind)),
      'astromat component is the parts',
      [...new Set(parts.analyses.map(({ substance }) => substance))].join(', '),
    );
    const soils = await scan('astromat', {
      terms: { expeditions: ['Apollo 17'], sample_types: ['LUNAR > SOIL'] },
      variables: ['MgO'],
    });
    report(
      kinds(soils).includes('soil'),
      'lunar soil',
      `${soils.analyses.length} analyses, ${kinds(soils).join(', ')}`,
    );
  });
}

async function checkScans(): Promise<void> {
  await group('scans', async () => {
    const ridge = { terms: { features: ['East Pacific Rise'] }, variables: ['MgO'] };
    const sampled = await scan('petdb', ridge, { maxAnalyses: 500 });
    report(
      sampled.status.status === 'sampled' && sampled.status.matchingApprox >= 9_000,
      'East Pacific Rise, MgO in rock, at most 500',
      `${sampled.status.status}, read ${sampled.status.analysesRead} of about ${sampled.status.matchingApprox}`,
    );
    const lunar = { terms: { sample_types: ['LUNAR > BASALT'] }, variables: ['MgO'] };
    report(
      (await reasonOf(scan('astromat', lunar, { maxAnalyses: 100 }))) === 'too_broad',
      'more than the maximum on astromat is refused',
    );

    const axial = { kind: 'near', latitude: 45.95, longitude: -130, radiusKm: 15 } as const;
    const years = { from: 2010, to: 2020 };
    const { analyses, status } = await scan('petdb', { area: axial, variables: ['MgO'], years });
    report(
      analyses.length > 0 &&
        analyses.every(({ publication, sample: { latitude = 0, longitude = 0 } }) => {
          const year = publication?.year ?? 0;
          return (
            year >= years.from &&
            year <= years.to &&
            distanceKm(axial, { latitude, longitude }) <= axial.radiusKm
          );
        }),
      'a circle and a range of years, checked after reading',
      `${status.analysesUsed} of ${status.analysesRead}`,
    );
  });

  await group('Apollo 15 sample 15555, MgO in whole rock', async () => {
    const { analyses } = await scan('astromat', {
      material: { kind: 'whole_rock' },
      samples: ['15555'],
      variables: ['MgO'],
    });
    const reprints = analyses.filter(({ repeatsAnalysis }) => repeatsAnalysis !== undefined);
    report(analyses.length >= 26, 'analyses', String(analyses.length));
    report(
      reprints.length >= 3,
      'reprints',
      reprints
        .map(({ publication, repeatsAnalysis }) => `${publication?.code} of ${repeatsAnalysis}`)
        .join('; '),
    );
    const variables = ['MgO'];
    const values = attributeValues(analyses, variables);
    const [row] = await summarize(values, { per: 'analysis', sampled: false, variables });
    report(
      row !== undefined && row.median > 11 && row.median < 11.6,
      'median, 11.3 wt% on 2026-12-23',
      `${row?.median} ${row?.unit} over ${row?.n}`,
    );
  });
}

/* ------------------------------------------------------------------ */
/* Samples that share a name                                           */
/* ------------------------------------------------------------------ */

/** PetDB's lookup names one sample for each name, so the others are asked for by exact name. */
async function checkSharedNames(client: EarthchemClient): Promise<void> {
  await group('petdb samples named 13-2', async () => {
    const [shared, other] = ['13-2', 'ALV-526-6'];
    const idsOf = (list: readonly { readonly sampleId?: string | undefined }[]) =>
      new Set(list.map(({ sampleId }) => sampleId));
    const listOf = async (sampleNames: readonly string[]) => {
      await pause(PAUSE_MS);
      const { entries } = await client.locationSamples({ sampleNames }, newCall());
      return entries.flatMap(({ samples }) => samples);
    };
    const { entries } = await client.lookupSamples(shared, MAX_REQUEST_SIZE, newCall());
    const equal = entries.filter(({ names }) => names.includes(shared));
    report(equal.length === 1, 'the lookup gives a name once', String(equal.length));

    const listed = await listOf([shared]);
    const values = listed.reduce((sum, { docCount }) => sum + docCount, 0);
    report(idsOf(listed).size >= 9, 'samples in the location listing', String(idsOf(listed).size));
    report(
      values === equal[0]?.values,
      "their values add up to the lookup's",
      `${values} of ${equal[0]?.values}`,
    );
    const both = await listOf([shared, other]);
    report(
      idsOf(both).size === idsOf(listed).size + idsOf(await listOf([other])).size,
      'two names select the samples of both',
      String(idsOf(both).size),
    );

    await pause(PAUSE_MS);
    const { records } = await client.searchResults(
      { sampleNames: [shared] },
      { size: 2_000 },
      newCall(),
    );
    report(
      idsOf(records).size >= idsOf(listed).size,
      'samples among the analyses',
      String(idsOf(records).size),
    );
    report(
      records.every(({ sampleName }) => sampleName?.trim() === shared),
      'every analysis has the name',
    );
  });
}

/* ------------------------------------------------------------------ */
/* Boxes                                                               */
/* ------------------------------------------------------------------ */

async function checkBoxes(client: EarthchemClient): Promise<void> {
  await group('petdb boxes', async () => {
    const outside = async (south: number, north: number) => {
      await pause(PAUSE_MS);
      const boundingBox = { west: -19, south, east: -18, north };
      const { entries } = await client.locationSamples({ boundingBox }, newCall());
      const longitudes = entries.flatMap(({ samples }) =>
        samples.flatMap(({ sampleGeometry }) => sampleGeometry?.longitude ?? []),
      );
      // A box can return samples up to 0.0004° beyond its eastern edge.
      const strays = longitudes.filter((longitude) => longitude < -19 || longitude > -17.999);
      return { all: longitudes.length, strays: strays.length };
    };
    const below = await outside(64, 69.9);
    report(
      below.all > 0 && below.strays === 0,
      'one up to 69.9° keeps to its longitudes',
      `${below.all} samples`,
    );
    const beyond = await outside(69.5, 70);
    report(
      beyond.strays > 0,
      'one up to 70° does not, which counts say in a notice',
      `${beyond.strays} of ${beyond.all} samples outside`,
    );
  });
}

/* ------------------------------------------------------------------ */
/* Survey of what records hold                                         */
/* ------------------------------------------------------------------ */

/** Units a value can come back in when it is one of the kinds the server converts, or has none. */
const FIXED_UNITS = new Set(['Ma', 'ppm', 'unitless', 'wt%']);

function survey(name: string, analyses: readonly ReducedAnalysis[]): void {
  const values = analyses.flatMap(({ measurements }) => measurements);
  const tally = (list: readonly string[]) =>
    [...countEach(list)].map(([text, count]) => `${text} (${count})`).join(', ') || 'none';
  const show = ({ code, reportedUnit, reportedValue }: Measurement) =>
    `${code} "${reportedValue}" ${reportedUnit}`;
  look(name, `${analyses.length} analyses, ${values.length} values`);
  look(
    '  could not be read',
    tally(values.filter(({ problem }) => problem !== undefined).map(show)),
  );
  look(
    '  units left as recorded',
    tally(
      values
        .filter(({ unit }) => !FIXED_UNITS.has(unit))
        .map(({ code, unit }) => `${code} ${unit}`),
    ),
  );
  look(
    '  units converted',
    tally(
      values
        .filter(({ reportedUnit, unit }) => FIXED_UNITS.has(unit) && reportedUnit !== unit)
        .map(({ reportedUnit, unit }) => `${reportedUnit} to ${unit}`),
    ),
  );
  look('  no sample ID', String(analyses.filter(({ sample }) => sample.keyedBy !== 'id').length));
  look('  substances', tally(analyses.map(({ substance }) => substance)));
}

async function surveyRecords(): Promise<void> {
  const any = { material: { kind: 'any' } } as const;
  const sets: readonly (readonly [string, DatabaseId, Partial<FilterInput>])[] = [
    ['kimberlites', 'petdb', { ...any, terms: { sample_types: ['kimberlite'] } }],
    [
      'Iceland, ages and gases',
      'petdb',
      { ...any, terms: { features: ['Iceland'] }, variables: ['AGE:AGE', 'CO2', 'H2O', '3He/4He'] },
    ],
    [
      'Allende',
      'astromat',
      { ...any, samples: ['Allende'], variables: ['Os', 'Ir', 'H2O', 'Δ17O'] },
    ],
    [
      'shergottites',
      'astromat',
      { ...any, terms: { sample_types: ['shergottite'] }, variables: ['AGE:AGE', 'Re', 'Os'] },
    ],
  ];
  for (const [name, database, filters] of sets) {
    await group(`${database} ${name}`, async () => {
      const { analyses } = await scan(database, filters, { maxAnalyses: 4_000 });
      survey(name, analyses);
    });
  }
}

/* ------------------------------------------------------------------ */

initDatabaseSources();
for (const database of ['petdb', 'astromat'] as const) {
  const client = createEarthchemClient(database);
  await checkForms(client);
  await checkLists(client);
  if (database === 'petdb') {
    await checkSharedNames(client);
    await checkBoxes(client);
  }
  client.dispose();
}
await checkNames();
await checkMaterials();
await checkScans();
await surveyRecords();
disposeDatabaseSources();
console.log(failures === 0 ? '\nEvery check passed.' : `\n${failures} failed.`);
process.exitCode = failures === 0 ? 0 : 1;
