/**
 * @fileoverview Samples of one database: finding them by name or ID, their profiles, and listings of
 * all that match a query.
 * @module services/samples/sample-service
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { BoundedList, EarthchemClient } from '../earthchem/earthchem-client.js';
import { isSendableSampleName, type SearchFilters } from '../earthchem/earthchem-parameters.js';
import type {
  AnalysisRecord,
  LocationEntry,
  LookupEntry,
  SampleRecord,
} from '../earthchem/earthchem-schemas.js';
import { distanceKm, isInArea, planSearch, returnsMoreThan } from '../earthchem/query-planner.js';
import type { ScanService } from '../earthchem/scan-service.js';
import { ambiguousTerm, MAX_SCAN_ANALYSES, unknownTerm } from '../errors.js';
import { compareText, countEach, distinct, rankByCount } from '../measurements/order.js';
import { countPublications } from '../publications/publication-index.js';
import {
  activeFilters,
  isNarrowed,
  omitFilters,
  PATH_SEPARATOR,
  queryKey,
} from '../resolved-query.js';
import { createSharedCache, type SharedCache } from '../shared-cache.js';
import type {
  Area,
  Call,
  DatabaseId,
  FilterName,
  ListedSample,
  ReducedAnalysis,
  ResolvedQuery,
  ResolvedSample,
  SampleListing,
  SampleMatch,
} from '../types.js';
import { plainText, unaccented } from '../vocabulary/name-folding.js';
import { MIN_PARTIAL_LENGTH } from '../vocabulary/term-matching.js';
import { matchName } from '../vocabulary/vocabulary-service.js';
import { joinedNumber, otherNameHint } from './name-parts.js';
import { toSampleProfile } from './sample-profile.js';

/** Samples of one database. */
interface SampleService {
  /**
   * Finds one sample with its profile. Input in the form of an ID is tried as one first, case
   * preserved. Otherwise, and on a miss, it is a name: samples with that very name come first, then
   * those with an equal one, then those whose name contains it. Several in the first group that has
   * any are candidates, since on PetDB one name can belong to samples from different places. A PetDB
   * name with a comma can't be checked for that, and gives the one sample the lookup names.
   *
   * @throws `upstream_busy`, `ServiceUnavailable`, `Timeout`
   */
  find(idOrName: string, call: Call): Promise<SampleMatch>;

  /**
   * Every sample that matches. A name alone uses the lookup; PetDB filters use the location listing;
   * Astromat filters, and PetDB filters the listing can't check, use a scan of up to 20,000 analyses.
   * Kept for an hour.
   *
   * A name beside filters is looked up too, and the names found go with the filters where the listing
   * takes them. Elsewhere, of the samples under the filters, those the lookup found are kept, and those
   * with a name that contains the text. Where that takes a scan and the lookup found at most five
   * samples, only these are scanned.
   *
   * @throws `too_broad` when a scan is needed and more analyses match; `ambiguous_term` for a name
   * of more than five samples beside nothing but a material, variables, or years, which match too
   * much to be listed on their own; and what `find` throws.
   */
  list(query: ResolvedQuery, call: Call): Promise<SampleListing>;

  /**
   * Resolves the `samples` filter, one result per input in the caller's order.
   *
   * @throws `unknown_term` for an input that matches nothing, `ambiguous_term` with up to ten
   * candidates and their IDs for one that matches several samples, and what `find` throws.
   */
  resolve(inputs: readonly string[], call: Call): Promise<readonly ResolvedSample[]>;
}

/** Both forms occur in Astromat. A sample name can look like the second one. */
const ID_FORM = /^(?:[\da-f]{32}|[\w-]{20})$/i;

/** Most names one lookup returns. */
const MAX_LOOKUP_NAMES = 5_000;

const MAX_CANDIDATES = 10;

/** Most names one location listing is asked for. */
const MAX_LISTED_NAMES = 200;

/**
 * Analyses read to tell which samples have a name. Few names have more, and those are read in an order
 * that has nothing to do with the sample, so another sample still shows.
 */
const MAX_NAMED_ANALYSES = 2_000;

/** Most samples of a name that are scanned by ID, one request each. */
const MAX_SCANNED_SAMPLES = 5;

const LISTING_TTL_MS = 3_600_000;

/** Rows kept over all cached listings, one for each sample and each paper. */
const MAX_CACHED_ROWS = 200_000;

/** Characters of a key that take about the space of one row. */
const KEY_CHARACTERS_PER_ROW = 400;

/** The coverage of a source that returned as many entries as it was asked for. */
function atLimit(limit: number): SampleListing['coverage'] {
  return { exact: false, limit, reason: 'limit' };
}

const SHARED_NAMES = {
  exact: false,
  reason: 'shared_names',
} as const satisfies SampleListing['coverage'];

/** A sample the lookup found, under the names that hold the text. */
type FoundSample = ListedSample & { readonly id: string };

/** What the lookup found for part of a name. On PetDB it gives one sample for each name. */
interface NameLookup {
  readonly coverage: SampleListing['coverage'];
  /** Every name that holds the text, byte for byte. */
  readonly recorded: readonly string[];
  /** Most values first. */
  readonly samples: readonly FoundSample[];
  readonly text: string;
}

/** What an ID or a name led to, before the profile is read. */
type Located =
  | {
      readonly id: string;
      /** Best match first. Empty when the input was an ID. */
      readonly names: readonly string[];
      readonly outcome: 'found';
      /** Set when the input was an ID, since looking for one reads the record. */
      readonly record?: SampleRecord;
    }
  | { readonly outcome: 'none' }
  | { readonly outcome: 'several'; readonly samples: readonly FoundSample[] };

/** Creates an empty cache of listings. One serves every database, so that its bound is the server's. */
export function createListingCache(): SharedCache<SampleListing> {
  return createSharedCache({
    maxWeight: MAX_CACHED_ROWS,
    ttlMs: LISTING_TTL_MS,
    weigh: ({ publications, samples }, key) => {
      const rowsOfKey = Math.floor(key.length / KEY_CHARACTERS_PER_ROW);
      return Math.max(1, samples.length + publications.length + rowsOfKey);
    },
  });
}

/** Creates the sample service of the client's database. */
export function createSampleService(
  client: EarthchemClient,
  scans: ScanService,
  listings = createListingCache(),
): SampleService {
  const { database } = client;

  /** The entries that hold any of the texts, each entry once. */
  async function lookUpAny(
    texts: readonly string[],
    call: Call,
  ): Promise<Pick<BoundedList<LookupEntry>, 'complete' | 'entries'>> {
    const lists = await Promise.all(
      texts.map((text) => client.lookupSamples(text, MAX_LOOKUP_NAMES, call)),
    );
    const byContent = new Map(
      lists
        .flatMap(({ entries }) => entries)
        .map((entry) => [JSON.stringify([entry.sampleId, entry.names]), entry]),
    );
    return { complete: lists.every(({ complete }) => complete), entries: [...byContent.values()] };
  }

  /**
   * Looks up part of a name. The API compares it character by character, so the text goes out in each
   * way it may be on record. When nothing holds any of them, the names that hold the surest part of the
   * text are compared here.
   */
  async function lookUp(name: string, call: Call): Promise<NameLookup> {
    const text = name.trim();
    let { complete, entries } = await lookUpAny(spellings(text, database), call);
    const part = surestPart(text);
    if (entries.length === 0 && part !== undefined && part !== text) {
      const wider = await lookUpAny([part], call);
      complete = wider.complete;
      entries = wider.entries.filter(({ names }) => names.some((known) => holds(known, text)));
    }
    return {
      coverage: complete ? { exact: true } : atLimit(MAX_LOOKUP_NAMES),
      recorded: distinct(entries.flatMap(({ names }) => names)),
      samples: mergeEntries(entries, database),
      text,
    };
  }

  /** Analyses with one of the names. When they fill a request, each name gets one of its own. */
  async function readAnalyses(
    sampleNames: readonly string[],
    call: Call,
  ): Promise<readonly AnalysisRecord[]> {
    const { next, records } = await client.searchResults(
      { sampleNames },
      { size: MAX_NAMED_ANALYSES },
      call,
    );
    if (next === undefined || sampleNames.length === 1) return records;
    const own = await Promise.all(sampleNames.map((name) => readAnalyses([name], call)));
    return own.flat();
  }

  /** Every PetDB sample that has one of the names, as recorded, on an analysis. */
  async function readNamed(names: readonly string[], call: Call): Promise<FoundSample[]> {
    const sampleNames = names.filter(isSendableSampleName);
    if (database !== 'petdb' || sampleNames.length === 0) return [];
    const records = await readAnalyses(sampleNames, call);
    const bySample = Map.groupBy(records, ({ sampleId }) => sampleId);
    return [...bySample]
      .flatMap(([id, own]): FoundSample[] => {
        if (id === undefined) return [];
        const parent = own.find(({ rootParent }) => rootParent !== undefined)?.rootParent?.trim();
        const used = own.flatMap(({ sampleName }) => sampleName?.trim() ?? []);
        const valueCount = own.reduce((sum, { variables }) => sum + variables.length, 0);
        return [
          {
            database,
            id,
            names: distinct(used),
            valueCount,
            ...(parent !== undefined && { parent }),
          },
        ];
      })
      .toSorted(byValues);
  }

  /** The samples a name on record leads to when it isn't written as it is there. */
  async function lookUpMeant(input: string, call: Call): Promise<readonly FoundSample[]> {
    const named = await lookUp(input, call);
    const { recorded, samples } = named;
    const equal = (['exact', 'loose'] as const)
      .map((match) => recorded.filter((name) => matchName(input, name) === match))
      .find((names) => names.length > 0);
    const meant = equal ?? recorded;
    const has = ({ names }: ListedSample) => meant.some((name) => names.includes(name.trim()));
    const found = equal ? samples.filter(has) : samples;
    if (meant.length > MAX_CANDIDATES) {
      // The analyses of so many names can be more than one request reads.
      const all = await withNamesakes({ ...named, recorded: meant, samples: found }, call);
      return all.samples;
    }
    const own = await readNamed(meant, call);
    const known = new Set(own.map(({ id }) => id));
    return [...own, ...found.filter(({ id }) => !known.has(id))].toSorted(byValues);
  }

  /** Finds the samples that each input names, in the inputs' order. */
  async function locate(inputs: readonly string[], call: Call): Promise<Located[]> {
    const texts = inputs.map((input) => input.trim());
    const records = await Promise.all(
      texts.map((text) => (ID_FORM.test(text) ? client.sample(text, call) : undefined)),
    );
    const named = await readNamed(
      distinct(texts.filter((_, position) => records[position] === undefined)),
      call,
    );
    return Promise.all(
      texts.map(async (text, position): Promise<Located> => {
        const record = records[position];
        if (record) return { outcome: 'found', id: record.sampleId, names: [], record };
        const own = named.filter(({ names }) => names.includes(text));
        const [first, ...others] = own.length > 0 ? own : await lookUpMeant(text, call);
        if (!first) return { outcome: 'none' };
        if (others.length > 0) return { outcome: 'several', samples: [first, ...others] };
        return { outcome: 'found', id: first.id, names: bestFirst(first.names, text) };
      }),
    );
  }

  /**
   * A lookup with the samples it left out, for the names equal to the text only when there are too
   * many. One without coordinates that shares its name isn't in the listing, and keeps the values the
   * others leave of the name's.
   */
  async function withNamesakes(named: NameLookup, call: Call): Promise<NameLookup> {
    const { recorded, samples, text } = named;
    const sampleNames = recorded
      .filter((name) => recorded.length <= MAX_LISTED_NAMES || matchName(text, name) !== undefined)
      .filter(isSendableSampleName);
    if (database !== 'petdb' || sampleNames.length === 0) return named;
    const { complete, entries, limit } = await client.locationSamples({ sampleNames }, call);
    const foundById = new Map(samples.map((sample) => [sample.id, sample]));
    const listed = toListedSamples(entries, database).flatMap(({ id, ...sample }): FoundSample[] =>
      id === undefined
        ? []
        : [
            {
              ...sample,
              id,
              names: distinct([...(foundById.get(id)?.names ?? []), ...sample.names]),
            },
          ],
    );
    const listedIds = new Set(listed.map(({ id }) => id));
    const unlisted = samples.flatMap((sample): FoundSample[] => {
      if (listedIds.has(sample.id)) return [];
      const others = listed.filter(({ names }) =>
        names.some((name) => sample.names.includes(name)),
      );
      const valueCount = others.reduce((left, other) => left - other.valueCount, sample.valueCount);
      return [{ ...sample, valueCount: Math.max(1, valueCount) }];
    });
    return {
      ...named,
      coverage: complete ? named.coverage : atLimit(limit),
      samples: [...listed, ...unlisted].toSorted(byValues),
    };
  }

  /** Lists samples from the location listing. */
  async function readLocations(
    query: ResolvedQuery,
    filters: SearchFilters,
    named: NameLookup | undefined,
    call: Call,
  ): Promise<SampleListing> {
    const { area } = query;
    const readAt = new Date().toISOString();
    const { complete, entries, limit } = await client.locationSamples(filters, call);
    const isWider = area !== undefined && returnsMoreThan(area);
    const samples = toListedSamples(entries, database).filter(({ latitude, longitude }) => {
      if (!isWider) return true;
      if (latitude === undefined || longitude === undefined) return false;
      return isInArea({ latitude, longitude }, area);
    });
    return {
      source: 'listing',
      readAt,
      publications: [],
      coverage: complete ? (named?.coverage ?? { exact: true }) : atLimit(limit),
      samples: inOrder(samples.flatMap(namedOnly(named)), area, named?.text),
    };
  }

  /** Lists samples from their analyses. */
  async function readScan(
    query: ResolvedQuery,
    named: NameLookup | undefined,
    call: Call,
  ): Promise<SampleListing> {
    const hasVariables = query.variables.length > 0;
    const { analyses, readAt } = await scans.scan(
      query,
      {
        callerSetsMax: false,
        maxAnalyses: MAX_SCAN_ANALYSES,
        // With variables, the values to count are theirs and not all that the analyses hold.
        measurements: hasVariables ? 'requested' : 'none',
        overflow: 'refuse',
      },
      call,
    );
    const keep = namedOnly(named);
    const bySample = Map.groupBy(analyses, ({ sample }) => sample.key);
    const kept = [...bySample.values()].flatMap((own) =>
      keep(toListedSample(own, database, hasVariables)).map((sample) => ({ own, sample })),
    );
    return {
      source: 'scan',
      readAt,
      publications: countPublications(kept.flatMap(({ own }) => own)),
      coverage: named?.coverage ?? { exact: true },
      samples: inOrder(
        kept.map(({ sample }) => sample),
        query.area,
        named?.text,
      ),
    };
  }

  /** Whether one location listing answers the query, with nothing but an area left to check here. */
  function isListable(query: ResolvedQuery): boolean {
    if (database !== 'petdb' || query.samples.length > 0) return false;
    const { checks, requests } = planSearch(query);
    return requests.length === 1 && checks.every(({ check }) => check === 'area');
  }

  async function readListing(query: ResolvedQuery, call: Call): Promise<SampleListing> {
    const { sampleName } = query;
    const filters = omitFilters(query, ['name']);
    const [request] = planSearch(filters).requests;
    if (sampleName === undefined) {
      return isListable(filters)
        ? readLocations(filters, request, undefined, call)
        : readScan(filters, undefined, call);
    }

    const readAt = new Date().toISOString();
    const named = await lookUp(sampleName, call);
    const { recorded } = named;
    const isNarrow = isNarrowed(filters);
    // PetDB's lookup has every name on record. Astromat's lacks the names of splits, and the
    // analyses have them.
    const isUnknown = recorded.length === 0 && (database === 'petdb' || !isNarrow);
    if (isUnknown || activeFilters(filters).length === 0) {
      const areAllListed = database !== 'petdb' || recorded.length <= MAX_LISTED_NAMES;
      const { coverage, samples } = await withNamesakes(named, call);
      return {
        source: 'lookup',
        readAt,
        publications: [],
        coverage: coverage.exact && !areAllListed ? SHARED_NAMES : coverage,
        samples: inOrder(samples, undefined, sampleName),
      };
    }
    if (isListable(filters)) {
      if (recorded.length <= MAX_LISTED_NAMES && recorded.every(isSendableSampleName)) {
        return readLocations(filters, { ...request, sampleNames: recorded }, named, call);
      }
      if (isNarrow) return readLocations(filters, request, named, call);
    }
    const all = await withNamesakes(named, call);
    const { samples } = all;
    if (samples.length > 0 && samples.length <= MAX_SCANNED_SAMPLES) {
      const selected = samples.map(({ id, names }) => ({ id, names, input: sampleName }));
      return readScan({ ...filters, samples: selected }, all, call);
    }
    if (!isNarrow) throw ambiguous('name', sampleName, samples);
    return readScan(filters, all, call);
  }

  function ambiguous(field: FilterName, input: string, samples: readonly FoundSample[]) {
    const candidates = samples
      .slice(0, MAX_CANDIDATES)
      .map(({ id, names, parent, valueCount }) => ({
        id,
        term: names[0] ?? id,
        approxValues: valueCount,
        ...(parent !== undefined && { parent }),
      }));
    return ambiguousTerm({ candidates, database, field, input, total: samples.length });
  }

  return {
    async find(idOrName, call) {
      const [located = { outcome: 'none' }] = await locate([idOrName], call);
      if (located.outcome === 'none') return located;
      if (located.outcome === 'several') {
        const { outcome, samples } = located;
        const candidates = samples
          .slice(0, MAX_CANDIDATES)
          .map(({ id, names, parent, valueCount }) => ({
            id,
            names,
            valueCount,
            ...(parent !== undefined && { parent }),
          }));
        return { outcome, candidates, total: samples.length };
      }
      const { id, outcome } = located;
      const record = located.record ?? (await client.sample(id, call));
      if (!record) {
        throw serviceUnavailable(`${database} lists the sample ${id} but has no record of it.`);
      }
      return { outcome, sample: toSampleProfile(record, database) };
    },

    list: (query, call) =>
      listings.get(queryKey(query), call, (shared) => readListing(query, shared)),

    async resolve(inputs, call) {
      const located = await locate(inputs, call);
      return inputs.map((input, position) => {
        const match = located[position];
        if (!match || match.outcome === 'none') {
          throw unknownTerm({
            database,
            field: 'samples',
            input,
            ...(database === 'astromat' && {
              hint: `${otherNameHint(input)} rockchem_search_samples finds a name by part of it.`,
            }),
          });
        }
        if (match.outcome === 'several') throw ambiguous('samples', input, match.samples);
        return { id: match.id, input, names: match.names };
      });
    },
  };
}

/* ------------------------------------------------------------------ */
/* Names                                                               */
/* ------------------------------------------------------------------ */

/**
 * The ways a name may be on record, the text itself first. PetDB writes most names with hyphens and
 * single spaces, the range at the end of some with an en dash (`15R1\u201380`), a tab before some of
 * those ranges, and two spaces in many names without one. Astromat writes Apollo numbers without the
 * comma of `15,555`.
 */
function spellings(name: string, database: DatabaseId): string[] {
  const plain = plainText(name);
  if (database !== 'petdb') return distinct([name, plain, joinedNumber(plain)]);
  const withRange = plain.replace(/-(?=[^-]*$)/, '\u2013');
  const tabbed = withRange === plain ? [] : [withRange.replace(' ', '\t')];
  return distinct([name, plain, withRange, plain.replace(' ', '  '), ...tabbed]);
}

/** The longest number in a name, else its longest plain word: what is written in one way only. */
function surestPart(name: string): string | undefined {
  const longest = (runs: readonly string[] | null) =>
    runs?.reduce((best, run) => (run.length > best.length ? run : best));
  return [name.match(/\d+/g), name.match(/[a-z]+/gi)]
    .map(longest)
    .find((run) => run !== undefined && run.length >= MIN_PARTIAL_LENGTH);
}

/**
 * Whether a name contains a text, whatever the case, accents, spaces, and punctuation of the two.
 * Numbers keep apart: `9.5` is in `9,5 A` and not in `95 A`. An apostrophe between letters is part of
 * its word: `ONeill` is in `O'NEILL 2217`.
 */
function holds(name: string, text: string): boolean {
  const runs = (words: string) => {
    const joined = unaccented(words).replace(/(?<=\p{L})'(?=\p{L})/gu, '');
    return (joined.match(/\p{L}+|\p{N}+/gu) ?? []).join(' ');
  };
  const wanted = runs(text);
  return wanted !== '' && runs(name).includes(wanted);
}

/** Names equal to the input first, then those alike, then the rest. */
function bestFirst(names: readonly string[], input: string): string[] {
  const rank = (name: string) => [undefined, 'loose', 'exact'].indexOf(matchName(input, name));
  return names.toSorted((a, b) => rank(b) - rank(a));
}

/**
 * Puts together the entries of one sample. PetDB has one entry for each name, with one sample's ID
 * and the values of every sample that has the name.
 */
function mergeEntries(entries: readonly LookupEntry[], database: DatabaseId): FoundSample[] {
  const mostValuesFirst = entries.toSorted((a, b) => b.values - a.values);
  const bySample = Map.groupBy(mostValuesFirst, ({ sampleId }) => sampleId);
  const samples = [...bySample].map(([id, own]): FoundSample => {
    const parent = own.find((entry) => entry.parent !== undefined)?.parent?.trim();
    return {
      database,
      id,
      names: distinct(own.flatMap(({ names }) => names).map((name) => name.trim())),
      valueCount: own.reduce((sum, { values }) => sum + values, 0),
      ...(parent !== undefined && { parent }),
    };
  });
  return samples.toSorted(byValues);
}

/**
 * Keeps a listed sample, for `flatMap`, when the lookup found it or a name of its own holds the text,
 * and puts the names it was found under first. Neither test is enough alone: a listing gives one name
 * of each sample, and the lookup gives one sample for each name. Without a lookup, all are kept.
 */
function namedOnly(named: NameLookup | undefined): (sample: ListedSample) => ListedSample[] {
  if (!named) return (sample) => [sample];
  const namesById = new Map(named.samples.map(({ id, names }) => [id, names]));
  return (sample) => {
    const found = sample.id === undefined ? undefined : namesById.get(sample.id);
    if (!found && !sample.names.some((name) => holds(name, named.text))) return [];
    return [{ ...sample, names: distinct([...(found ?? []), ...sample.names]) }];
  };
}

/* ------------------------------------------------------------------ */
/* Rows                                                                */
/* ------------------------------------------------------------------ */

function byValues(a: ListedSample, b: ListedSample): number {
  return b.valueCount - a.valueCount || compareText(a.id ?? '', b.id ?? '');
}

/**
 * Adds the distance from the centre of a circle, and orders by it. Else samples whose name equals the
 * one searched for come first, then those with most values.
 */
function inOrder(
  samples: readonly ListedSample[],
  area: Area | undefined,
  name: string | undefined,
): readonly ListedSample[] {
  if (area?.kind === 'near') {
    return samples
      .flatMap((sample) => {
        const { latitude, longitude } = sample;
        if (latitude === undefined || longitude === undefined) return [];
        return [{ ...sample, distanceKm: distanceKm(area, { latitude, longitude }) }];
      })
      .toSorted((a, b) => a.distanceKm - b.distanceKm || byValues(a, b));
  }
  if (name === undefined) return samples.toSorted(byValues);
  const isNamed = ({ names }: ListedSample) => names.some((known) => matchName(name, known));
  const [named = [], others = []] = [true, false].map((wanted) =>
    samples.filter((sample) => isNamed(sample) === wanted),
  );
  return [...named.toSorted(byValues), ...others.toSorted(byValues)];
}

/** The samples of a location listing, unordered. */
function toListedSamples(entries: readonly LocationEntry[], database: DatabaseId): ListedSample[] {
  return entries.flatMap(({ rootParent, samples }) =>
    samples.map(({ docCount, sampleGeometry, sampleId, sampleName }) => ({
      database,
      names: sampleName === undefined ? [] : [sampleName.trim()],
      valueCount: docCount,
      ...(sampleId !== undefined && { id: sampleId }),
      ...(rootParent !== undefined && { parent: rootParent.trim() }),
      ...sampleGeometry,
    })),
  );
}

/** One sample from its analyses, the names most of them use first. */
function toListedSample(
  analyses: readonly ReducedAnalysis[],
  database: DatabaseId,
  hasVariables: boolean,
): ListedSample {
  const samples = analyses.map(({ sample }) => sample);
  const uses = countEach(samples.map(({ name }) => name));
  const id = samples[0]?.id;
  const parent = samples.find((sample) => sample.parent !== undefined)?.parent;
  const type = samples.find(({ typePath }) => typePath.length > 0)?.typePath;
  const located = samples.find(({ latitude }) => latitude !== undefined);
  return {
    database,
    names: rankByCount(uses).map(([name]) => name),
    valueCount: analyses.reduce(
      (sum, { measurements, valueCount }) =>
        sum + (hasVariables ? measurements.length : valueCount),
      0,
    ),
    ...(id !== undefined && { id }),
    ...(parent !== undefined && { parent }),
    ...(type && { type: type.join(PATH_SEPARATOR) }),
    ...(located?.latitude !== undefined && { latitude: located.latitude }),
    ...(located?.longitude !== undefined && { longitude: located.longitude }),
  };
}
