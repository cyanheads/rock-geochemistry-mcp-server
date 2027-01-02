/**
 * @fileoverview Types shared by the services and the tools: the seam between tools and databases,
 * resolved filters, reduced analyses, samples, publications, and database status. Nothing here is
 * specific to one upstream; request and response shapes live with their client.
 * @module services/types
 */

import type { Context } from '@cyanheads/mcp-ts-core';

/* ------------------------------------------------------------------ */
/* Databases and calls                                                 */
/* ------------------------------------------------------------------ */

/** Databases a caller can choose. The `database` input, the source registry, and every row use these. */
export const DATABASE_IDS = ['petdb', 'astromat'] as const;

/** One database. */
export type DatabaseId = (typeof DATABASE_IDS)[number];

/** One list's unreadable entries. Identity distinguishes two reads from reuse of the same list. */
export interface Discarded {
  readonly count: number;
  readonly source: string;
}

/** What a service method needs from the tool call it runs in. Made once per tool call by `startCall`. */
export interface Call {
  /**
   * The handler's context. Its `signal` reaches every fetch, so inside a shared load it is replaced
   * by one that aborts only when every caller waiting on the load has gone.
   */
  readonly ctx: Context;
  /** Epoch milliseconds at which the call's time budget ends. It covers queueing, retries, and pages. */
  readonly deadline: number;
  /** Includes losses from cached dependencies, once per list. */
  readonly discarded: Set<Discarded>;
  /**
   * True for best-effort secondary lookups (such as alternative-form counts or empty-result hints)
   * that yield to required calls in the host pacer, shed immediately during a cooldown, and skip
   * retries.
   */
  readonly optional?: boolean;
}

/* ------------------------------------------------------------------ */
/* Filters as given                                                    */
/* ------------------------------------------------------------------ */

/** Values of the `material` input. */
export const MATERIALS = [
  'rock',
  'whole_rock',
  'glass',
  'mineral',
  'inclusion',
  'melt_inclusion',
  'component',
  'any',
] as const;

/** A value of the `material` input. */
export type Material = (typeof MATERIALS)[number];

/** Filters whose values are names from a vocabulary, apart from `minerals` and `components`. */
export const TERM_FILTERS = [
  'sample_types',
  'features',
  'tectonic_settings',
  'expeditions',
  'authors',
  'laboratories',
  'methods',
] as const;

/** A filter whose values are vocabulary names. */
export type TermFilter = (typeof TERM_FILTERS)[number];

/**
 * A filter under the name the caller uses for it. Errors, `resolved`, `similar_not_included`, and
 * `filtered_here` all repeat these names. `name` is the partial sample name of
 * `rockchem_search_samples`.
 */
export type FilterName =
  | TermFilter
  | 'bbox'
  | 'components'
  | 'material'
  | 'minerals'
  | 'name'
  | 'near'
  | 'polygon'
  | 'publication'
  | 'samples'
  | 'variables'
  | 'year_from'
  | 'year_to';

/** What was analyzed, as asked for. Names exist only where the material has names to choose from. */
export type MaterialSelection =
  | {
      readonly kind: 'component' | 'mineral';
      /** Names as given. Empty selects every mineral, or every component. */
      readonly names: readonly string[];
    }
  | { readonly kind: Exclude<Material, 'component' | 'mineral'> };

/** A `[longitude, latitude]` pair in decimal degrees. */
export type Position = readonly [longitude: number, latitude: number];

/** An area as given. At most one per call. Coordinates are decimal degrees. */
export type Area =
  | {
      readonly kind: 'bbox';
      readonly east: number;
      readonly north: number;
      readonly south: number;
      /** Greater than `east` when the box crosses the antimeridian. */
      readonly west: number;
    }
  | {
      readonly kind: 'near';
      readonly latitude: number;
      readonly longitude: number;
      readonly radiusKm: number;
    }
  | {
      readonly kind: 'polygon';
      /** The ring as given, closed or not. */
      readonly points: readonly Position[];
    };

/** The first and last year a caller can give. They stand in for a bound that is left out. */
export const YEAR_LIMITS = { from: 1800, to: 2100 } as const;

/** Publication years, inclusive. At least one bound is set. */
export type YearRange =
  { readonly from: number; readonly to?: number } | { readonly from?: number; readonly to: number };

/**
 * One tool call's filters after blanks are dropped and contradictions refused, before any name is
 * looked up. `readFilters` in the tools' shared `filters.ts` makes it.
 */
export interface FilterInput {
  readonly area?: Area;
  readonly material: MaterialSelection;
  /** A DOI, a DOI URL, or a citation number, as given. */
  readonly publication?: string;
  /** Part of a sample name. Only `rockchem_search_samples` sets it. */
  readonly sampleName?: string;
  /** Sample names or IDs. Empty when unset. */
  readonly samples: readonly string[];
  /** Names as given, one list per filter. An unset filter has no key. */
  readonly terms: Readonly<Partial<Record<TermFilter, readonly string[]>>>;
  /** Variables as given. Empty when unset. */
  readonly variables: readonly string[];
  readonly years?: YearRange;
}

/* ------------------------------------------------------------------ */
/* Filters resolved against a database's vocabularies                  */
/* ------------------------------------------------------------------ */

/** One entry of a vocabulary, merged over the spellings that count as one term here. */
export interface VocabularyNode {
  /** Values recorded under the node, its descendants included. Approximate. */
  readonly approxValues: number;
  /** True when the vocabulary lists the node as a parent. Selecting it selects the whole branch. */
  readonly isBranch: boolean;
  /**
   * Names from the root to this node, trimmed, for display and matching. A flat vocabulary has
   * paths of one name; features are `[type, name]`; analysis types and variables are `[group, name]`.
   */
  readonly path: readonly [string, ...string[]];
  /**
   * Every upstream spelling of the path, byte for byte, spaces at the ends included. The API matches
   * exact text, so a request sends these and never `path`.
   */
  readonly spellings: readonly [readonly string[], ...(readonly string[])[]];
}

/** A name the caller gave and what it selected. */
export interface ResolvedTerm {
  readonly input: string;
  /**
   * True when the name on record says more than the input, as `ARCTIC MID-OCEAN RIDGES` does for
   * "mid-ocean ridge". The response then says which name was used.
   */
  readonly isNarrower?: boolean;
  /** More than one when several nodes share the name, as Iceland the country and the ocean island. */
  readonly nodes: readonly [VocabularyNode, ...VocabularyNode[]];
}

/** The material filter, resolved. */
export interface ResolvedMaterial {
  /** The caller's `minerals` or `components`, for the echo and for grouping. Empty otherwise. */
  readonly given: readonly ResolvedTerm[];
  readonly kind: Material;
  /**
   * Analysis types to select. A path of one name is a whole group (`rock`); two names are one
   * subtype (`rock`, `GLASS`). Empty only for `any`, which sends no material filter.
   */
  readonly nodes: readonly VocabularyNode[];
}

/**
 * Variable groups that all hold mass fractions. A code found in several of them is one variable:
 * nickel is filed in both `MAJ` and `TE`. In any other group, the group is part of the variable.
 */
export const MASS_FRACTION_GROUPS = ['MAJ', 'TE', 'REE', 'VO', 'SPEC'] as const;

/** Variable groups whose codes name isotopes, isotope ratios, anomalies, or noble gases. */
export const ISOTOPE_GROUPS = ['IR', 'IS', 'NGAS', 'US'] as const;

/** One variable a call reads. An input such as `REE` gives several. */
export interface ResolvedVariable {
  /**
   * IDs of the other variables that answer the same input: `FORSTERITE` for the `FO[EM]` of `Fo`.
   * Absent when the input means this variable alone, or a list such as `REE`.
   */
  readonly alternatives?: readonly string[];
  /** The upstream code, byte for byte: `MgO`, `Sr87_Sr86`, `FO[EM]`. */
  readonly code: string;
  /** Upstream groups that hold it. One, unless they are mass-fraction groups. */
  readonly groups: readonly [string, ...string[]];
  /**
   * The name shown to callers and the key that joins measurements to requests: the code, or
   * `GROUP:CODE` where the same code names a different variable in another group.
   */
  readonly id: string;
  /** What the caller wrote. */
  readonly input: string;
  /** Plain meaning, for codes the alias table describes. */
  readonly label?: string;
}

/** A sample the `samples` filter selected. */
export interface ResolvedSample {
  readonly id: string;
  readonly input: string;
  /** Names on record for the ID, best match first. Empty when the input was an ID. */
  readonly names: readonly string[];
}

/** A paper the `publication` filter selected. One DOI can belong to more than one. */
export interface ResolvedPublication {
  readonly citationNumber: number;
  /** Normalized. Absent when the input was a citation number, which is used as given. */
  readonly doi?: string;
  /** Unrecognized trailing path omitted to find the recorded DOI. */
  readonly ignoredPath?: string;
  readonly input: string;
}

/** A paper matched by an `authors` filter that routes through `citation=`. */
export interface AuthorCitation {
  readonly citationNumber: number;
  readonly year?: number;
}

/** A name close to a selected one that was not used. */
export interface SimilarTerm {
  readonly approxValues: number;
  readonly filter: FilterName;
  /** The name, or its path for a nested vocabulary. */
  readonly term: string;
}

/**
 * Filters resolved in one database: everything a source needs to run them and everything a response
 * echoes. Any list may be empty. `queryKey` gives its canonical form, for caches and cursors.
 */
export interface ResolvedQuery {
  readonly area?: Area;
  /**
   * Papers matched by `terms.authors` when the database can't take those author names in `authors=`.
   * Present (possibly empty) iff `authors` routes through `citation=`; absent otherwise. Narrowed
   * against `publications` and `years` at plan time.
   */
  readonly authorCitations?: readonly AuthorCitation[];
  readonly database: DatabaseId;
  readonly material: ResolvedMaterial;
  /** Method codes corresponding to `terms.methods`, populated when `/citations` was consulted. */
  readonly methodCodes?: readonly string[];
  readonly publications: readonly ResolvedPublication[];
  /** Part of a sample name, matched ignoring case. */
  readonly sampleName?: string;
  readonly samples: readonly ResolvedSample[];
  /** At most five per filter, from every resolver that ran. */
  readonly similar: readonly SimilarTerm[];
  /** An unset filter has no key. */
  readonly terms: Readonly<Partial<Record<TermFilter, readonly ResolvedTerm[]>>>;
  readonly variables: readonly ResolvedVariable[];
  readonly years?: YearRange;
}

/* ------------------------------------------------------------------ */
/* Terms                                                               */
/* ------------------------------------------------------------------ */

/** Values of the `field` input of `rockchem_list_terms` that list a vocabulary. */
export const LISTED_TERM_FIELDS = [
  'variables',
  'sample_types',
  'features',
  'tectonic_settings',
  'materials',
  'minerals',
  'components',
  'expeditions',
  'authors',
  'laboratories',
  'methods',
  'publication_years',
] as const;

/** A vocabulary a source can list. `publication_titles` serves `rockchem_search_publications` only. */
export type TermField = (typeof LISTED_TERM_FIELDS)[number] | 'publication_titles';

/** One listed name with its count under the scope asked for. */
export interface Term {
  /** Values, not analyses or samples. Approximate. */
  readonly approxValues: number;
  /** Variables only: the groups that hold the code. */
  readonly groups?: readonly string[];
  /** Variables only: plain meaning, where the alias table has one. */
  readonly label?: string;
  /** Nested vocabularies only: the names from the root, joined with ` > `. Filters accept it as input. */
  readonly path?: string;
  /** The name a filter accepts. For `publication_titles`, the exact upstream title. */
  readonly term: string;
}

/* ------------------------------------------------------------------ */
/* Reduced analyses                                                    */
/* ------------------------------------------------------------------ */

/** Why a reported value has no number. */
export type NumberProblem =
  /** A comma that doesn't separate thousands: `54,56`. */
  | 'ambiguous_comma'
  /** The database's own reading differs from the reported text by more than 1 part in 10⁶. */
  | 'disagrees_with_source'
  /** Blank, or text that isn't a decimal or exponent number. */
  | 'not_a_number';

interface MeasurementBase {
  /** Upstream code, byte for byte. */
  readonly code: string;
  /** Reported uncertainty as text. Its unit is unreliable, so nothing is computed from it. */
  readonly deviation?: string;
  /** Recorded type of the uncertainty. */
  readonly deviationType?: string;
  /** Upstream variable group: `MAJ`, `TE`, `IR`. */
  readonly group: string;
  /** From the value, not its record: the two can differ. Placeholders such as "UNKNOWN" are absent. */
  readonly laboratory?: string;
  /** Method code, from the value. Placeholders are absent. */
  readonly method?: string;
  /** Full method name, from the value. Placeholders are absent. */
  readonly methodName?: string;
  /** Preparation or correction text. Equal repeats in scans retain all distinct notes. */
  readonly methodNote?: string;
  /**
   * ID of the earlier analysis this one reprints, set when that analysis, or an earlier reprint of
   * it, already holds the variable. Statistics and sample values leave such a measurement out.
   */
  readonly repeatsAnalysis?: string;
  /** The number's original unit, as recorded. */
  readonly reportedUnit?: string;
  /** The number as text, as recorded. An empty string when the record holds none. */
  readonly reportedValue: string;
  /**
   * Unit of `value`, fixed by the variable. Set for an unread value too, and `unrecorded` where the
   * record names no unit.
   */
  readonly unit: string;
  /** `ResolvedVariable.id` of the variable measured. */
  readonly variable: string;
}

/** One value of one variable in one analysis. `value` is null exactly when `problem` says why. */
export type Measurement = MeasurementBase &
  (
    | { readonly problem?: never; readonly value: number }
    | { readonly problem: NumberProblem; readonly value: null }
  );

/** What was analyzed, as this server classifies it. */
export type AnalyzedMaterial =
  | { readonly kind: 'glass' | 'soil' | 'unspecified_rock' | 'whole_rock' }
  | {
      readonly kind: 'mineral';
      readonly mineral?: string;
      /** What was analyzed, when no mineral was determined: `LEACHATE`, `MATRIX`. */
      readonly part?: string;
    }
  | {
      readonly kind: 'inclusion';
      /** As recorded, often a short code: `PLAG`. */
      readonly hostMineral?: string;
      /** The mineral, when the inclusion is one. */
      readonly mineral?: string;
      /** `GLASS`, `MINERAL`, `FLUID`, or a component kind such as `CHONDRULE`. */
      readonly type?: string;
    }
  | {
      readonly kind: 'component';
      /** `CHONDRULE`, `MATRIX`, and also parts filed as rock: `LEACHATE`, `SEPARATE`. */
      readonly name: string;
    }
  | { readonly kind: 'unrecorded' };

/** The substance every kind of bulk rock shares: whole rock, glass, soil, and unspecified rock. */
export const ROCK_SUBSTANCE = 'rock';

/** Values of the `per` input. */
export const PER_UNITS = ['sample', 'analysis'] as const;

/** What one number, or one table row, stands for. */
export type PerUnit = (typeof PER_UNITS)[number];

/** A named place on a sample. */
export interface GeoFeature {
  readonly name: string;
  /** Upstream feature type: `SPREADING_CENTER`, `COUNTRY`. */
  readonly type?: string;
}

/** A sample as one analysis records it. */
export interface AnalysisSample {
  readonly expedition?: string;
  readonly features: readonly GeoFeature[];
  readonly geologicAge?: string;
  readonly id?: string;
  /**
   * Merge key: from the ID, else paper and name, else the analysis itself. It starts with the
   * database, so keys from two databases never meet.
   */
  readonly key: string;
  /** What `key` was made from. Anything but `id` is counted in a notice. */
  readonly keyedBy: 'analysis' | 'id' | 'paper_and_name';
  readonly latitude?: number;
  readonly longitude?: number;
  /** The name this paper used. */
  readonly name?: string;
  /** The specimen, dredge haul, or drill hole the sample came from. */
  readonly parent?: string;
  /** Sample description, markup decoded. PetDB only. */
  readonly sampleComment?: string;
  readonly tectonicSettings: readonly string[];
  /** Tephra bed name. PetDB only. */
  readonly tephra?: string;
  readonly texture?: string;
  /** Classification from the root: `['igneous', 'volcanic', 'mafic', 'BASALT']`. Empty when unrecorded. */
  readonly typePath: readonly string[];
  /** Source volcano of a tephra sample. PetDB only. */
  readonly volcano?: string;
  /** Smithsonian volcano number, as text. PetDB only. */
  readonly volcanoNumber?: string;
}

/** The paper an analysis came from, as its record cites it. */
export interface PublicationRef {
  readonly bibcode?: string;
  /** Upstream record string that `methodNotes` takes. Not the citation number. */
  readonly citationId?: string;
  readonly citationNumber: number;
  /** Short citation: `GOSS, 2010`. */
  readonly code: string;
  /** Normalized: lowercase, no resolver prefix. */
  readonly doi?: string;
  readonly title?: string;
  readonly year?: number;
}

/** A paper and how many analyses a response used from it. */
export interface PublicationUse {
  readonly analyses: number;
  readonly publication: PublicationRef;
}

/** One analysis with the fields the tools use, its values read and converted. */
export interface ReducedAnalysis {
  readonly analysisId: string;
  readonly comment?: string;
  readonly database: DatabaseId;
  /** Compilation the record came from: `PetDB`, `MetBase`. */
  readonly dataSource?: string;
  /** Crystal type on mineral analyses, as recorded: `PC`, `XC`, `GM`, `PHENOCRYST`, `GROUNDMASS`. */
  readonly grain?: string;
  /** Whether an inclusion was rehomogenized. True or false only where the record says so. */
  readonly heated?: boolean;
  /** Inclusion size as free text, as recorded. */
  readonly inclusionSize?: string;
  /** True or false only where the record says so. "Cannot be averaged" and unlisted codes are absent. */
  readonly isAverage?: boolean;
  readonly material: AnalyzedMaterial;
  /**
   * From a scan: the requested variables, or all of them when none were requested, with equal
   * repeats inside the analysis as one. From a page: every matching value as recorded.
   */
  readonly measurements: readonly Measurement[];
  /** Mineral size as free text, as recorded. */
  readonly mineralSize?: string;
  /** Absent when the record names no paper. */
  readonly publication?: PublicationRef;
  /** Upstream name of the material: `WHOLE ROCK`. */
  readonly recordedMaterial?: string;
  /** ID of the earlier analysis this one reprints. Set by scans only. */
  readonly repeatsAnalysis?: string;
  /** Number of replicates, as recorded. */
  readonly replicates?: string;
  /** Crystal position on Astromat mineral and inclusion analyses, as recorded: `Rim`, `Core`. */
  readonly rimCore?: string;
  readonly sample: AnalysisSample;
  readonly spot?: string;
  /** `rock`, or the mineral, component, or inclusion in capitals: `OLIVINE`, `GLASS inclusion in PLAG`. */
  readonly substance: string;
  /** Rehomogenization temperature paired with `heated`, as recorded. */
  readonly temperature?: string;
  /** Values the record holds, whichever were requested. */
  readonly valueCount: number;
}

/* ------------------------------------------------------------------ */
/* Scans and pages                                                     */
/* ------------------------------------------------------------------ */

/** Records or values a scan left out, by reason. */
export interface SetAside {
  /** Values for `unreadable_number`, records for `malformed_record`. */
  readonly count: number;
  readonly reason: 'malformed_record' | 'unreadable_number';
}

interface ScanCounts {
  /** Records read. */
  readonly analysesRead: number;
  /** Left after the filters applied here. */
  readonly analysesUsed: number;
  readonly database: DatabaseId;
  /** Filters applied after reading, under the caller's names. */
  readonly filteredHere: readonly FilterName[];
  /** The database's own count, which is approximate. */
  readonly matchingApprox: number;
  /** Reasons with a count above zero. */
  readonly setAside: readonly SetAside[];
}

/** What a scan read and what it didn't. */
export type ScanStatus = ScanCounts &
  (
    | { readonly status: 'complete' }
    /** Everything that matches was read, and no analysis was left to use. */
    | { readonly status: 'empty' }
    /** Part of what matches was read. `analysesUsed` can still be 0. */
    | { readonly status: 'sampled'; readonly stoppedBy: 'max_analyses' | 'time' }
  );

/** How to run a scan. Every field is part of the cache key except `callerSetsMax`. */
export interface ScanOptions {
  /** True when the tool has a `max_analyses` input, so a `too_broad` message may suggest raising it. */
  readonly callerSetsMax: boolean;
  /** Most analyses to read, already capped. */
  readonly maxAnalyses: number;
  /** `none` leaves `measurements` empty, for listings that need only samples and counts. */
  readonly measurements: 'none' | 'requested';
  /**
   * What more matches than `maxAnalyses` do. `sample` reads that many where the database's order
   * makes a partial read fair, and fails as `too_broad` elsewhere. `refuse` always fails.
   */
  readonly overflow: 'refuse' | 'sample';
}

/** A finished scan. Shared by callers through the cache, so never change it in place. */
export interface ScanResult {
  /** Analyses that passed every filter, reprints included and marked, ordered by ID. */
  readonly analyses: readonly ReducedAnalysis[];
  /** ISO 8601 instant of the first upstream read. */
  readonly readAt: string;
  readonly status: ScanStatus;
}

/** Where a page of analyses starts. */
export interface PagePosition {
  /** ID of the last analysis returned or passed over. Absent at the start of a query. */
  readonly after?: string;
}

/** What `DatabaseSource.page` reads. */
export interface PageRequest {
  readonly limit: number;
  readonly position: PagePosition;
}

/** One page of individual analyses, in the database's order. */
export interface AnalysisPage {
  readonly analyses: readonly ReducedAnalysis[];
  /** Records read to fill the page. */
  readonly analysesRead: number;
  readonly filteredHere: readonly FilterName[];
  /** Records left out because they couldn't be read. Not in `analysesRead`. */
  readonly malformed: number;
  /** The database's own count for the whole query, which is approximate. */
  readonly matchingApprox: number;
  /** Set exactly when more may follow. */
  readonly next?: PagePosition;
  /** ISO 8601 instant of the first upstream read. */
  readonly readAt: string;
}

/* ------------------------------------------------------------------ */
/* Samples                                                             */
/* ------------------------------------------------------------------ */

/** A sample in a listing. */
export interface ListedSample {
  readonly database: DatabaseId;
  /** From the centre of `near`, when that is the area. */
  readonly distanceKm?: number;
  readonly id?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  /** Every name the source gave, without repeats. */
  readonly names: readonly string[];
  readonly parent?: string;
  /** Classification path joined with ` > `. From scans only. */
  readonly type?: string;
  /** Values under the filters, approximate where the source counts them. */
  readonly valueCount: number;
}

/** Samples that match a query, complete unless `coverage` says otherwise. */
export interface SampleListing {
  /** Whether every matching sample is listed, and if not, why. */
  readonly coverage:
    | { readonly exact: true }
    /** The source returned as many entries as it was asked for, which is `limit`. */
    | { readonly exact: false; readonly limit: number; readonly reason: 'limit' }
    /** Too many names to look for other samples with them, so only one equal to `sampleName` is sure. */
    | { readonly exact: false; readonly reason: 'shared_names' };
  /** Papers read, for the citation. Empty when no analysis was read. */
  readonly publications: readonly PublicationUse[];
  /** ISO 8601 instant of the upstream read. */
  readonly readAt: string;
  /**
   * By distance with `near`. Else those whose name equals `sampleName` first, then by `valueCount`
   * descending, then ID.
   */
  readonly samples: readonly ListedSample[];
  /**
   * How the samples were found: by name, from the location listing (which leaves out samples without
   * coordinates), or from a scan of analyses.
   */
  readonly source: 'listing' | 'lookup' | 'scan';
}

/** A sample that could be the one asked for. */
export interface SampleCandidate {
  readonly id: string;
  readonly names: readonly string[];
  /** Tells samples with one name apart. PetDB only. */
  readonly parent?: string;
  readonly valueCount: number;
}

/** Everything recorded about one sample apart from its measurements. */
export interface SampleProfile {
  /** One entry for each classification, with the paper that gave it where known. */
  readonly classifications: readonly { readonly path: string; readonly source?: string }[];
  readonly comment?: string;
  readonly database: DatabaseId;
  /** Metres relative to sea level; negative below it. At least one bound is set. */
  readonly elevationM?: { readonly max?: number; readonly min?: number };
  readonly expedition?: string;
  readonly features: readonly GeoFeature[];
  readonly geologicAge?: string;
  readonly id: string;
  /** Identifiers in other catalogs: `METBULL`, `JSC-LUNAR`. */
  readonly identifiers: readonly {
    readonly type: string;
    readonly url?: string;
    readonly value: string;
  }[];
  readonly latitude?: number;
  readonly longitude?: number;
  /** One entry for each name, with the paper that used it where known. */
  readonly names: readonly { readonly name: string; readonly source?: string }[];
  readonly parent?: string;
  readonly tectonicSettings: readonly string[];
  /** Tephra bed name. PetDB only. */
  readonly tephra?: string;
  readonly texture?: string;
  /** Source volcano of a tephra sample. PetDB only. */
  readonly volcano?: string;
  /** Smithsonian volcano number, as text. PetDB only. */
  readonly volcanoNumber?: string;
}

/** What a sample name or ID led to. */
export type SampleMatch =
  | { readonly outcome: 'found'; readonly sample: SampleProfile }
  | { readonly outcome: 'none'; readonly suggestions?: readonly string[] }
  | {
      readonly outcome: 'several';
      /** Up to ten, most values first. */
      readonly candidates: readonly SampleCandidate[];
      /** How many matched in all. */
      readonly total: number;
    };

/* ------------------------------------------------------------------ */
/* Publications                                                        */
/* ------------------------------------------------------------------ */

/** One dataset of a paper. */
export interface PublicationDataset {
  /** Material analyzed, as recorded: `Rock Analysis`. */
  readonly material: string;
  /** Method codes. */
  readonly methods: readonly string[];
  readonly title?: string;
}

/** One paper with its full reference. */
export interface Publication extends PublicationRef {
  /** `Family, G. N.` in the paper's order. */
  readonly authors: readonly string[];
  readonly citationId: string;
  readonly database: DatabaseId;
  readonly datasets: readonly PublicationDataset[];
  readonly journal?: string;
  readonly pages?: string;
  readonly title: string;
  /** DOI link, else the bibcode's. */
  readonly url?: string;
  readonly volume?: string;
}

/** Analytical method code ↔ name pairs seen in one database's publication rows. */
export interface MethodCatalogEntry {
  /** Method codes observed for this name, most frequent first. */
  readonly codes: readonly string[];
  /** Citation rows referencing this method name. */
  readonly count: number;
  /** Full method name as recorded, trimmed with single spaces. */
  readonly name: string;
  /** Every raw upstream spelling of `name`, byte for byte. */
  readonly spellings: readonly [string, ...string[]];
}

/** Every paper in one database, with the lookups the tools need. */
export interface PublicationIndex {
  /** Citation numbers by umlaut-preserving bare form of each decoded author name. */
  readonly byAuthor: ReadonlyMap<string, readonly number[]>;
  readonly byCitationNumber: ReadonlyMap<number, Publication>;
  /** Citation numbers by normalized DOI. */
  readonly byDoi: ReadonlyMap<string, readonly number[]>;
  /** Citation numbers by exact upstream title, the key that joins scoped title counts. */
  readonly byTitle: ReadonlyMap<string, readonly number[]>;
  /** Named analytical methods with their observed codes, derived from `/citations`. */
  readonly methods: readonly MethodCatalogEntry[];
}

/** How a paper measured one dataset. Third-party text. */
export interface MethodNote {
  /** Title of the dataset. */
  readonly dataset?: string;
  readonly description: string;
  readonly laboratory?: string;
  readonly method: string;
}

/* ------------------------------------------------------------------ */
/* Database status                                                     */
/* ------------------------------------------------------------------ */

/** One database's coverage and totals. Fixed text comes from `DATABASE_INFO`. */
export interface DatabaseStatus {
  /** Absent where the database gives no such total. */
  readonly analyses?: number;
  readonly publications: number;
  /** Absent where the database gives no such total. */
  readonly samples?: number;
  readonly state: 'ready';
  /** Approximate. */
  readonly values: number;
}

/* ------------------------------------------------------------------ */
/* The seam                                                            */
/* ------------------------------------------------------------------ */

/**
 * One database behind the tools. Tools hold this interface only, so a database with a different
 * upstream fits in without changing them.
 *
 * Any method that reads can throw `upstream_busy` (`RateLimited`), `ServiceUnavailable`, or
 * `Timeout`. The reasons listed below are those a method adds.
 */
export interface DatabaseSource {
  /**
   * Whether `citationNumber` exists in this database. Checks any cached publication index without
   * loading it, otherwise probes the database's analysis records.
   */
  hasCitation(citationNumber: number, call: Call): Promise<boolean>;
  readonly id: DatabaseId;

  /** Method notes of one paper, by `PublicationRef.citationId`. Empty when it has none. */
  methodNotes(citationId: string, call: Call): Promise<readonly MethodNote[]>;

  /** Reads one page of analyses in the database's order. Reprints aren't marked. */
  page(query: ResolvedQuery, request: PageRequest, call: Call): Promise<AnalysisPage>;

  /** Every paper in the database. The first call in 24 hours takes about 15 seconds. */
  publications(call: Call): Promise<PublicationIndex>;

  /**
   * Checks that this database can list `field`, synchronously before any upstream work runs.
   * @throws `unsupported_filter`
   */
  requireTermField(field: TermField): void;

  /**
   * Looks up every name in the filters. Of analyses, only those of a PetDB sample given by name are
   * requested, since its lookup shows one of the samples that share a name.
   * @throws `unsupported_filter`, `invalid_area`, `unknown_term`, `ambiguous_term`,
   * `too_many_variables`
   */
  resolve(filters: FilterInput, call: Call): Promise<ResolvedQuery>;

  /** Finds one sample by ID or name. A miss is a result, not an error. */
  sample(idOrName: string, call: Call): Promise<SampleMatch>;

  /**
   * Lists every sample that matches.
   * @throws `too_broad` where the listing needs a scan and too many analyses match
   */
  samples(query: ResolvedQuery, call: Call): Promise<SampleListing>;

  /**
   * Reads all matching analyses up to `options.maxAnalyses`, with reprints marked.
   * @throws `too_broad`
   */
  scan(query: ResolvedQuery, options: ScanOptions, call: Call): Promise<ScanResult>;

  /** Coverage totals. */
  status(call: Call): Promise<DatabaseStatus>;

  /**
   * Lists a vocabulary with counts, unordered: for the whole database, or under a scope. An area
   * counts its bounding box.
   * @throws `unsupported_filter` when the scope holds a variable whose code has square brackets, since
   * only its whole group can be counted
   */
  terms(field: TermField, scope: ResolvedQuery | undefined, call: Call): Promise<readonly Term[]>;
  /** Filters this database has no data for. `resolve` refuses them. */
  readonly unsupportedFilters: readonly FilterName[];
}
