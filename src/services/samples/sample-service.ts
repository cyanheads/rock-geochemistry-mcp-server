/**
 * @fileoverview Samples of one database: finding them by name or ID, their profiles, and listings of
 * all that match a query.
 * @module services/samples/sample-service
 */

import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { readLookup, remainingMs } from '../call.js';
import { decodeEntities, decodeTrimmed } from '../earthchem/decode-markup.js';
import {
  type BoundedList,
  type EarthchemClient,
  MAX_REQUEST_SIZE,
} from '../earthchem/earthchem-client.js';
import { isSendableSampleName, type SearchFilters } from '../earthchem/earthchem-parameters.js';
import type {
  AnalysisRecord,
  LocationEntry,
  LookupEntry,
  SampleRecord,
} from '../earthchem/earthchem-schemas.js';
import { distanceKm, isInArea, planSearch, returnsMoreThan } from '../earthchem/query-planner.js';
import type { ScanService } from '../earthchem/scan-service.js';
import {
  ambiguousTerm,
  isTimeout,
  MAX_SCAN_ANALYSES,
  type ResolvedSampleRef,
  sampleResolutionTimeout,
  unknownTerm,
} from '../errors.js';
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
import { exactForm, looseForm, plainText, unaccented } from '../vocabulary/name-folding.js';
import { MIN_PARTIAL_LENGTH } from '../vocabulary/term-matching.js';
import { matchName } from '../vocabulary/vocabulary-service.js';
import {
  type AstromatVariant,
  astromatNormalizedForms,
  astromatVariants,
  foldAstromatPrefix,
  isSeparatorSensitiveForm,
} from './astromat-names.js';
import { elsewhereHint, joinedNumber, otherNameHint } from './name-parts.js';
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
   * with a name that contains the text. Where that takes a scan and the lookup found at most 100
   * samples, only these are scanned.
   *
   * @throws `too_broad` when a scan is needed and more analyses match; `ambiguous_term` for a name
   * of more than 100 samples beside nothing but a material, variables, or years, which match too
   * much to be scanned on their own; and what `find` throws.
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

/** Most samples of a name that are scanned by ID. The IDs take a third of the longest address. */
const MAX_SCANNED_SAMPLES = 100;

const LISTING_TTL_MS = 3_600_000;

/** How long the full Astromat sample lookup list is kept (shared by name normalization and ID checks). */
const ASTROMAT_CATALOG_TTL_MS = 24 * 3_600_000;

const ASTROMAT_CATALOG_KEY = 'astromat-catalog';

/** Rows kept over all cached listings, one for each sample and each paper. */
const MAX_CACHED_ROWS = 200_000;

/** Characters of a key that take about the space of one row. */
const KEY_CHARACTERS_PER_ROW = 400;

/** Pre-indexed Astromat lookup entry, keeping `entry.name` separate from `entry.sampleName`. */
interface IndexedAstromatEntry {
  readonly entry: LookupEntry;
  readonly primaryExact: string;
  readonly primaryName: string;
  readonly primaryUnaccented: string;
  readonly secondaryLoose: readonly string[];
  readonly secondaryNames: readonly string[];
  readonly secondaryUnaccented: readonly string[];
}

/** Cached full Astromat sample lookup catalog (~9,232 entries). */
interface AstromatCatalog {
  readonly byId: ReadonlyMap<string, LookupEntry>;
  readonly entries: readonly IndexedAstromatEntry[];
}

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
  | Extract<SampleMatch, { outcome: 'none' }>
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
  const astromatCatalogCache = createSharedCache<AstromatCatalog>({
    maxWeight: 1,
    ttlMs: ASTROMAT_CATALOG_TTL_MS,
  });
  let astromatCatalogWarmUntil = 0;

  /**
   * Loads and caches the full Astromat `/samples/lookup?q=&size=9999` list for 24 hours. Fails
   * non-retryably without caching if the response reaches the 9,999 cap.
   */
  function getAstromatCatalog(call: Call): Promise<AstromatCatalog> {
    return astromatCatalogCache.get(ASTROMAT_CATALOG_KEY, call, async (shared) => {
      const { complete, entries } = await client.lookupSamples('', MAX_REQUEST_SIZE, shared);
      if (!complete || entries.length >= MAX_REQUEST_SIZE) {
        throw serviceUnavailable(
          `astromat sample lookup reached ${MAX_REQUEST_SIZE} entries, so some samples are missing.`,
          { retryable: false },
        );
      }
      const byId = new Map<string, LookupEntry>();
      const indexed: IndexedAstromatEntry[] = [];
      for (const entry of entries) {
        byId.set(entry.sampleId, entry);
        const [primaryName = '', ...secondaryNames] = entry.names;
        indexed.push({
          entry,
          primaryExact: exactForm(primaryName),
          primaryName,
          primaryUnaccented: unaccented(primaryName),
          secondaryNames,
          secondaryLoose: secondaryNames.map(looseForm),
          secondaryUnaccented: secondaryNames.map(unaccented),
        });
      }
      astromatCatalogWarmUntil = Date.now() + ASTROMAT_CATALOG_TTL_MS;
      return { byId, entries: indexed };
    });
  }

  /** The entries that hold any of the texts, each entry once. */
  async function lookUpAny(
    texts: readonly string[],
    call: Call,
  ): Promise<Pick<BoundedList<LookupEntry>, 'complete' | 'entries'>> {
    const lists = await Promise.all(
      texts.map((text) => client.lookupSamples(text, MAX_LOOKUP_NAMES, call)),
    );
    return {
      complete: lists.every(({ complete }) => complete),
      entries: uniqueEntries(lists.flatMap(({ entries }) => entries)),
    };
  }

  /**
   * Looks up part of a name. The API compares it character by character, so the text goes out in each
   * way it may be on record. On Astromat, Meteoritical Bulletin / noise-stripped / Apollo variants,
   * lookup misses, and warm calls match against the 24 h cached catalog so cold and warm results stay
   * identical while plain non-variant queries finish in one `/samples/lookup` request. On PetDB,
   * misses fall back to `surestPart` filtered locally by the full input.
   */
  async function lookUp(name: string, call: Call, requireDirectMatch = false): Promise<NameLookup> {
    const text = name.trim();
    let complete = true;
    let entries: readonly LookupEntry[];
    if (database === 'astromat') {
      const variants = astromatVariants(text);
      const fromCatalog = async () =>
        searchAstromatCatalog(await getAstromatCatalog(call), text, variants, requireDirectMatch);
      if (Date.now() < astromatCatalogWarmUntil || variants.length > 0) {
        entries = await fromCatalog();
      } else {
        ({ complete, entries } = await lookUpAny(spellings(text, database), call));
        const rank = nameRanker(text, database);
        const needsCatalog =
          entries.length === 0 ||
          ((requireDirectMatch || /\d/.test(plainText(text))) &&
            !entries.some(({ names }) => names.some((known) => rank(known) >= 3)));
        if (complete && needsCatalog) entries = await fromCatalog();
      }
    } else {
      ({ complete, entries } = await lookUpAny(spellings(text, database), call));
      const plain = plainText(text);
      const exact = exactForm(plain);
      const part = surestPart(plain);
      let coveredByWider = false;
      if (entries.length === 0 && part !== undefined && part !== plain) {
        const wider = await lookUpAny([part], call);
        coveredByWider = wider.complete;
        complete &&= wider.complete;
        const matches = containsAnyForm([text]);
        entries = wider.entries.filter(({ names }) => names.some(matches));
      }
      const key = separatorKey(text);
      const parts = plain.split(/[- ]/);
      if (
        !coveredByWider &&
        parts.length > 1 &&
        parts.some((segment) => /[\p{L}\p{N}]/u.test(segment)) &&
        !entries.some(({ names }) => names.some((known) => exactForm(known) === exact))
      ) {
        // One intact component covers mixed separators without enumerating their permutations.
        const anchor = parts.reduce((best, segment) =>
          segment.length > best.length ? segment : best,
        );
        const variants = [plain.replaceAll(' ', '-'), plain.replaceAll('-', ' ')];
        if (parts.length > 2) variants.push(anchor);
        const other = await lookUpAny(
          distinct(variants.filter((variant) => variant !== plain)),
          call,
        );
        complete &&= other.complete;
        const extra = other.entries.filter(({ names }) =>
          names.some((known) => {
            const candidate = separatorKey(known);
            return requireDirectMatch ? candidate === key : candidate.includes(key);
          }),
        );
        entries = uniqueEntries([...entries, ...extra]);
      }
    }
    return {
      coverage: complete ? { exact: true } : atLimit(MAX_LOOKUP_NAMES),
      recorded: distinct(entries.flatMap(({ names }) => names)),
      samples: mergeEntries(entries, database),
      text,
    };
  }

  /** Analyses with one of the names. When they fill a request, each name gets one sequentially. */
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
    const own: AnalysisRecord[] = [];
    for (const name of sampleNames) {
      call.ctx.signal.throwIfAborted();
      own.push(...(await readAnalyses([name], call)));
    }
    return own;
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
        const parent = decodeTrimmed(
          own.find(({ rootParent }) => rootParent !== undefined)?.rootParent,
        );
        const valueCount = own.reduce((sum, { variables }) => sum + variables.length, 0);
        return [
          {
            database,
            id,
            names: distinct(own.map(({ sampleName }) => decodeTrimmed(sampleName))),
            valueCount,
            ...(parent !== undefined && { parent }),
          },
        ];
      })
      .toSorted(byValues);
  }

  /** The samples a name on record leads to when it isn't written as it is there. */
  async function lookUpMeant(input: string, call: Call): Promise<readonly FoundSample[]> {
    const named = await lookUp(input, call, true);
    const { recorded, samples } = named;
    const rank = nameRanker(input, database);
    const bestRank = recorded.reduce((best, name) => Math.max(best, rank(name)), 0);
    const equal = bestRank > 0 ? recorded.filter((name) => rank(name) === bestRank) : undefined;
    const meant = equal ?? recorded;
    const has = ({ names }: ListedSample) =>
      meant.some((name) => names.includes(decodeEntities(name).trim()));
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

  /** Turns a list of candidate samples for one input into a {@link Located} outcome. */
  function toLocated(samples: readonly FoundSample[], text: string): Located {
    const [first] = samples;
    if (!first) return { outcome: 'none' };
    if (samples.length > 1) return { outcome: 'several', samples };
    if (extendsNumber(text, first.names, database)) {
      return { outcome: 'none', suggestions: first.names };
    }
    return { outcome: 'found', id: first.id, names: bestFirst(first.names, text, database) };
  }

  /** Finds one sample for `find()`, reading `/samples/{id}` directly when ID-shaped. */
  async function locateOne(idOrName: string, call: Call): Promise<Located> {
    const text = idOrName.trim();
    if (ID_FORM.test(text)) {
      const record = await client.sample(text, call);
      if (record) return { outcome: 'found', id: record.sampleId, names: [], record };
    }
    const named = await readNamed([text], call);
    const decodedText = decodeEntities(text).trim();
    const own = named.filter(({ names }) => names.includes(decodedText));
    return toLocated(own.length > 0 ? own : await lookUpMeant(text, call), text);
  }

  /**
   * Resolves a list of inputs for the `samples` filter: deduplicates while preserving order,
   * batch-checks IDs (`/locations/samples` on PetDB, 24 h cached catalog on Astromat) with
   * `/samples/{id}` fallback only for misses, falls back to name lookup for ID-shaped names, and
   * resolves remaining names sequentially so 50 inputs never overflow `maxQueueDepth: 50`.
   *
   * On budget exhaustion, throws a structured `Timeout` carrying `resolved` and `remaining`.
   */
  async function locateBatch(inputs: readonly string[], call: Call): Promise<Located[]> {
    if (inputs.length === 0) return [];
    const texts = inputs.map((input) => input.trim());
    const uniqueTexts = distinct(texts);
    const firstInput = new Map<string, string>();
    for (const input of inputs) {
      const text = input.trim();
      if (!firstInput.has(text)) firstInput.set(text, input);
    }

    const outcomes = new Map<string, Located>();

    const throwPartialTimeout = (cause?: unknown): never => {
      call.ctx.signal.throwIfAborted();
      const resolved: ResolvedSampleRef[] = [];
      const remaining: string[] = [];
      for (const text of uniqueTexts) {
        const match = outcomes.get(text);
        const input = firstInput.get(text) ?? text;
        if (match?.outcome === 'found') {
          resolved.push({ input, id: match.id });
        } else {
          remaining.push(input);
        }
      }
      throw sampleResolutionTimeout({ cause, database, remaining, resolved });
    };

    const ensureTime = (): void => {
      call.ctx.signal.throwIfAborted();
      if (remainingMs(call) === 0) throwPartialTimeout();
    };

    try {
      const idTexts = uniqueTexts.filter((text) => ID_FORM.test(text));

      if (database === 'petdb') {
        if (idTexts.length >= 2) {
          ensureTime();
          const { entries } = await client.locationSamples({ sampleIds: idTexts }, call);
          const listedIds = new Set(
            entries.flatMap(({ samples }) =>
              samples.flatMap(({ sampleId }) => (sampleId === undefined ? [] : [sampleId])),
            ),
          );
          for (const id of idTexts) {
            if (listedIds.has(id)) outcomes.set(id, { outcome: 'found', id, names: [] });
          }
        }
      } else {
        const singleColdId =
          uniqueTexts.length === 1 &&
          idTexts.length === 1 &&
          Date.now() >= astromatCatalogWarmUntil;
        if (!singleColdId && (idTexts.length > 0 || uniqueTexts.length > 1)) {
          // Astromat: check all IDs against the shared 24 h cached catalog, falling back to
          // `/samples/{id}` only for misses (and warming the catalog for any multi-name batch).
          ensureTime();
          const catalog = await getAstromatCatalog(call);
          for (const id of idTexts) {
            if (catalog.byId.has(id)) outcomes.set(id, { outcome: 'found', id, names: [] });
          }
        }
      }

      for (const id of idTexts) {
        if (outcomes.has(id)) continue;
        ensureTime();
        const record = await client.sample(id, call);
        if (record) {
          outcomes.set(id, { outcome: 'found', id: record.sampleId, names: [], record });
        }
      }

      const unresolvedForNamed = uniqueTexts.filter((text) => !outcomes.has(text));
      if (database === 'petdb' && unresolvedForNamed.length > 0) {
        ensureTime();
        const named = await readNamed(unresolvedForNamed, call);
        for (const text of unresolvedForNamed) {
          const decodedText = decodeEntities(text).trim();
          const own = named.filter(({ names }) => names.includes(decodedText));
          if (own.length > 0) outcomes.set(text, toLocated(own, text));
        }
      }

      // Resolve remaining unique names sequentially so concurrency stays bounded well below
      // `maxQueueDepth: 50`. Fail fast on the first unknown/ambiguous input in caller order.
      for (const text of uniqueTexts) {
        const existing = outcomes.get(text);
        if (existing) {
          if (existing.outcome !== 'found') break;
          continue;
        }
        ensureTime();
        const located = toLocated(await lookUpMeant(text, call), text);
        outcomes.set(text, located);
        if (located.outcome !== 'found') break;
      }
    } catch (error) {
      call.ctx.signal.throwIfAborted();
      if (isTimeout(error)) throwPartialTimeout(error);
      throw error;
    }

    return texts.map((text) => outcomes.get(text) ?? { outcome: 'none' });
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
      samples: inOrder(samples.flatMap(namedOnly(named, database)), area, named?.text, database),
    };
  }

  /** Lists samples from their analyses. */
  async function readScan(
    query: ResolvedQuery,
    named: NameLookup | undefined,
    call: Call,
  ): Promise<SampleListing> {
    const countsFilteredValues =
      query.variables.length > 0 ||
      (query.terms.methods?.length ?? 0) > 0 ||
      (query.terms.laboratories?.length ?? 0) > 0;
    const { analyses, readAt, status } = await scans.scan(
      query,
      {
        callerSetsMax: false,
        maxAnalyses: MAX_SCAN_ANALYSES,
        // The record's total includes values from other methods and laboratories.
        measurements: countsFilteredValues ? 'requested' : 'none',
        overflow: 'refuse',
      },
      call,
    );
    for (const { reason, count } of status.setAside) {
      if (reason === 'malformed_record') call.discarded.add({ source: 'analyses', count });
    }
    const keep = namedOnly(named, database);
    const bySample = Map.groupBy(analyses, ({ sample }) => sample.key);
    const kept = [...bySample.values()].flatMap((own) =>
      keep(toListedSample(own, database, countsFilteredValues)).map((sample) => ({ own, sample })),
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
        database,
      ),
    };
  }

  async function readListing(query: ResolvedQuery, call: Call): Promise<SampleListing> {
    const { sampleName } = query;
    const unnamed = omitFilters(query, ['name']);
    const plan = planSearch(unnamed);
    if (plan.isEmpty) {
      return {
        coverage: { exact: true },
        publications: [],
        readAt: new Date().toISOString(),
        samples: [],
        source: 'scan',
      };
    }
    const { checks, filters } = plan;
    // A listing has coordinates, and no analyses to check anything else on; PetDB honors `methods`
    // directly when no variable filter requires checking which method measured which variable.
    const isListable =
      database === 'petdb' &&
      checks.every(
        ({ check }) => check === 'area' || (check === 'methods' && query.variables.length === 0),
      );
    if (sampleName === undefined) {
      return isListable
        ? readLocations(unnamed, filters, undefined, call)
        : readScan(unnamed, undefined, call);
    }

    const readAt = new Date().toISOString();
    const named = await lookUp(sampleName, call);
    const { recorded } = named;
    const isNarrow = isNarrowed(unnamed);
    // PetDB's lookup has every name on record. Astromat's lacks the names of splits, and the
    // analyses have them.
    const isUnknown = recorded.length === 0 && (database === 'petdb' || !isNarrow);
    if (isUnknown || activeFilters(unnamed).length === 0) {
      const areAllListed = database !== 'petdb' || recorded.length <= MAX_LISTED_NAMES;
      const { coverage, samples } = await withNamesakes(named, call);
      return {
        source: 'lookup',
        readAt,
        publications: [],
        coverage: coverage.exact && !areAllListed ? SHARED_NAMES : coverage,
        samples: inOrder(samples, undefined, sampleName, database),
      };
    }
    if (isListable) {
      if (recorded.length <= MAX_LISTED_NAMES && recorded.every(isSendableSampleName)) {
        return readLocations(unnamed, { ...filters, sampleNames: recorded }, named, call);
      }
      if (isNarrow) return readLocations(unnamed, filters, named, call);
    }
    const all = await withNamesakes(named, call);
    const { samples } = all;
    if (samples.length > 0 && samples.length <= MAX_SCANNED_SAMPLES) {
      const selected = samples.map(({ id, names }) => ({ id, names, input: sampleName }));
      return readScan({ ...unnamed, samples: selected }, all, call);
    }
    if (!isNarrow) throw ambiguous('name', sampleName, samples);
    return readScan(unnamed, all, call);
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
    const elsewhere = field === 'samples' ? elsewhereHint(input, database) : undefined;
    return ambiguousTerm({
      candidates,
      database,
      field,
      input,
      total: samples.length,
      ...(elsewhere && { elsewhere }),
    });
  }

  return {
    async find(idOrName, call) {
      const located = await locateOne(idOrName, call);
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
      const { value: located, unread } = await readLookup(call, (lookup) =>
        locateBatch(inputs, lookup),
      );
      return inputs.map((input, position) => {
        const match = located[position];
        if (!match || match.outcome === 'none') {
          const hint =
            database === 'astromat'
              ? `${otherNameHint(input)} rockchem_search_samples finds a name by part of it.`
              : elsewhereHint(input, database);
          throw unknownTerm({
            database,
            field: 'samples',
            unread,
            input,
            ...(match?.suggestions && { nearest: match.suggestions.map((term) => ({ term })) }),
            ...(hint && { hint }),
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

/** Alternate queries can return the same record. Preserve distinct names sharing an ID. */
function uniqueEntries(entries: readonly LookupEntry[]): LookupEntry[] {
  const byContent = new Map(
    entries.map((entry) => [JSON.stringify([entry.sampleId, entry.names]), entry]),
  );
  return [...byContent.values()];
}

/** A separator can vary without removing a decimal point or joining two numbers. */
function separatorKey(name: string): string {
  return exactForm(name).replaceAll('-', ' ');
}

/** A unique fragment is useful unless it cuts through a number in the sample designation. */
function extendsNumber(input: string, names: readonly string[], database: DatabaseId): boolean {
  if (!/\d/.test(plainText(input))) return false;
  const forms = database === 'astromat' ? [input, ...astromatNormalizedForms(input)] : [input];
  const numbers = forms.map(nameRuns).filter((form) => /^\d|\d$/.test(form));
  let longer = false;
  for (const name of names) {
    const known = ` ${nameRuns(name)} `;
    for (const wanted of numbers) {
      if (!known.includes(wanted)) continue;
      // Spaces in nameRuns mark digit boundaries, including later occurrences in the same name.
      const bounded = wanted.replace(/^\d/, ' $&').replace(/\d$/, '$& ');
      if (known.includes(bounded)) return false;
      longer = true;
    }
  }
  return longer;
}

/** The longest number in a name, else its longest plain word: what is written in one way only. */
function surestPart(name: string): string | undefined {
  const longest = (runs: readonly string[] | null) =>
    runs?.reduce((best, run) => (run.length > best.length ? run : best));
  return [name.match(/\d+/g), name.match(/[a-z]+/gi)]
    .map(longest)
    .find((run) => run !== undefined && run.length >= MIN_PARTIAL_LENGTH);
}

function nameRuns(words: string): string {
  const joined = unaccented(words).replace(/(?<=\p{L})'(?=\p{L})/gu, '');
  return (joined.match(/\p{L}+|\p{N}+/gu) ?? []).join(' ');
}

/**
 * Whether a name contains a text, whatever the case, accents, spaces, and punctuation of the two.
 * Numbers keep apart: `9.5` is in `9,5 A` and not in `95 A`. An apostrophe between letters is part of
 * its word: `ONeill` is in `O'NEILL 2217`.
 */
function containsAnyForm(forms: readonly string[]): (name: string) => boolean {
  const wanted = forms.map(nameRuns).filter(Boolean);
  return (name) => {
    const runs = nameRuns(name);
    return wanted.some((form) => runs.includes(form));
  };
}

/**
 * Searches the cached Astromat lookup catalog: for plain non-variant inputs, matches accent-exact
 * `entry.name` first (mirroring Astromat's `/samples/lookup` so cold and warm results agree and
 * `BEREBA` stays distinct from `Béréba`), falling through to accent-folded + variant matching on
 * `entry.name` when no direct match exists. A whole secondary name beats a primary fragment
 * while a primary whole name wins over potential typos in the secondary field.
 */
function searchAstromatCatalog(
  catalog: AstromatCatalog,
  text: string,
  variants: readonly AstromatVariant[],
  requireDirectMatch: boolean,
): LookupEntry[] {
  const forms = [text, ...variants.map(({ form }) => form)];
  const rank = nameRanker(text, 'astromat');
  const withAliases = (entries: LookupEntry[]) => {
    if (entries.some(({ names: [name] }) => name !== undefined && rank(name) > 0)) return entries;
    const keys = new Set(forms.map(looseForm));
    keys.delete('');
    const existing = new Set(entries);
    const aliases = catalog.entries.filter(
      ({ entry, secondaryLoose, secondaryNames }) =>
        !existing.has(entry) &&
        secondaryLoose.some((key) => keys.has(key)) &&
        secondaryNames.some((name) => rank(name) > 0),
    );
    return [...entries, ...aliases.map(({ entry }) => entry)];
  };
  if (variants.length === 0) {
    const rawExact = exactForm(text);
    if (rawExact !== '') {
      const primaryExact = catalog.entries
        .filter(({ primaryExact: exact }) => exact.includes(rawExact))
        .map(({ entry }) => entry);
      if (primaryExact.length > 0) {
        if (!requireDirectMatch) return withAliases(primaryExact);
        if (primaryExact.some(({ names }) => names.some((known) => rank(known) >= 3))) {
          return primaryExact;
        }
      }
    }
  }

  const rawFolded = unaccented(text);
  const matchers = [
    ...(rawFolded !== '' ? [{ folded: rawFolded, prefixOnly: false }] : []),
    ...variants.map(({ form, prefixOnly }) => ({
      folded: foldAstromatPrefix(form),
      prefixOnly,
    })),
  ];
  const matchesFolded = (target: string) =>
    matchers.some(({ folded, prefixOnly }) =>
      prefixOnly ? target.startsWith(folded) : target.includes(folded),
    );

  const primaryFolded = catalog.entries
    .filter(({ primaryUnaccented }) => matchesFolded(primaryUnaccented))
    .map(({ entry }) => entry);
  if (primaryFolded.length > 0) return withAliases(primaryFolded);

  const matchesForm = containsAnyForm(forms.filter((form) => !isSeparatorSensitiveForm(form)));
  const primaryHolds = catalog.entries
    .filter(({ primaryName }) => matchesForm(primaryName))
    .map(({ entry }) => entry);
  if (primaryHolds.length > 0) return withAliases(primaryHolds);

  const secondaryFolded = catalog.entries
    .filter(({ secondaryUnaccented }) => secondaryUnaccented.some(matchesFolded))
    .map(({ entry }) => entry);
  if (secondaryFolded.length > 0) return secondaryFolded;

  return catalog.entries
    .filter(({ secondaryNames }) => secondaryNames.some(matchesForm))
    .map(({ entry }) => entry);
}

/**
 * Ranks how closely each recorded name matches `input`: raw exact (4) > raw loose (3) > Astromat
 * normalized exact (2) > Astromat normalized loose (1, excluding separator-sensitive single-letter
 * prefixes) > none (0). Normalizes `input` once across all comparisons.
 */
function nameRanker(input: string, database: DatabaseId): (name: string) => number {
  const normalized =
    database === 'astromat'
      ? astromatNormalizedForms(input).map((form) => ({
          form,
          separatorSensitive: isSeparatorSensitiveForm(form),
        }))
      : [];
  return (name) => {
    const raw = matchName(input, name);
    if (raw === 'exact') return 4;
    if (raw === 'loose') return 3;
    let best = 0;
    for (const { form, separatorSensitive } of normalized) {
      const match = matchName(form, name);
      if (match === 'exact') return 2;
      if (match === 'loose' && !separatorSensitive) best = Math.max(best, 1);
    }
    return best;
  };
}

/** Names equal to the input first, then those alike, then normalized matches, then the rest. */
function bestFirst(names: readonly string[], input: string, database: DatabaseId): string[] {
  const rank = nameRanker(input, database);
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
    const parent = decodeTrimmed(own.find((entry) => entry.parent !== undefined)?.parent);
    return {
      database,
      id,
      names: distinct(own.flatMap(({ names }) => names).map(decodeTrimmed)),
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
function namedOnly(
  named: NameLookup | undefined,
  database: DatabaseId,
): (sample: ListedSample) => ListedSample[] {
  if (!named) return (sample) => [sample];
  const namesById = new Map(named.samples.map(({ id, names }) => [id, names]));
  const variants = database === 'astromat' ? astromatVariants(named.text) : [];
  const matchesForm = containsAnyForm([
    named.text,
    ...variants.map(({ form }) => form).filter((form) => !isSeparatorSensitiveForm(form)),
  ]);
  const prefixes = variants.map(({ form, prefixOnly }) => ({
    prefixOnly,
    target: foldAstromatPrefix(form),
  }));
  const matchesNamed = (name: string) => {
    if (matchesForm(name)) return true;
    if (prefixes.length === 0) return false;
    const folded = unaccented(name);
    return prefixes.some(({ prefixOnly, target }) =>
      prefixOnly ? folded.startsWith(target) : folded.includes(target),
    );
  };
  return (sample) => {
    const found = sample.id === undefined ? undefined : namesById.get(sample.id);
    if (!found && !sample.names.some(matchesNamed)) return [];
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
  database: DatabaseId,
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
  const rank = nameRanker(name, database);
  const rankBySample = new Map(
    samples.map((sample) => [
      sample,
      sample.names.reduce((best, known) => Math.max(best, rank(known)), 0),
    ]),
  );
  return samples.toSorted(
    (a, b) => (rankBySample.get(b) ?? 0) - (rankBySample.get(a) ?? 0) || byValues(a, b),
  );
}

/** The samples of a location listing, unordered. */
function toListedSamples(entries: readonly LocationEntry[], database: DatabaseId): ListedSample[] {
  return entries.flatMap(({ rootParent, samples }) => {
    const parent = decodeTrimmed(rootParent);
    return samples.map(({ docCount, sampleGeometry, sampleId, sampleName }) => {
      const decodedName = decodeTrimmed(sampleName);
      return {
        database,
        names: decodedName === undefined ? [] : [decodedName],
        valueCount: docCount,
        ...(sampleId !== undefined && { id: sampleId }),
        ...(parent !== undefined && { parent }),
        ...sampleGeometry,
      };
    });
  });
}

/** One sample from its analyses, the names most of them use first. */
function toListedSample(
  analyses: readonly ReducedAnalysis[],
  database: DatabaseId,
  countsFilteredValues: boolean,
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
        sum + (countsFilteredValues ? measurements.length : valueCount),
      0,
    ),
    ...(id !== undefined && { id }),
    ...(parent !== undefined && { parent }),
    ...(type && { type: type.join(PATH_SEPARATOR) }),
    ...(located?.latitude !== undefined && { latitude: located.latitude }),
    ...(located?.longitude !== undefined && { longitude: located.longitude }),
  };
}
