/**
 * @fileoverview Every notice and empty-result text the tools send, in one place so that two tools
 * never word one condition differently. A tool adds a notice only when its condition is true.
 * @module mcp-server/tools/shared/notices
 */

import { OTHER_DATABASE_PAPERS } from '../../../services/errors.js';
import type { UnlikelyUnit } from '../../../services/measurements/statistics.js';
import type { DatabaseId, Discarded, Material } from '../../../services/types.js';

/** Picks the wording for one or for several. */
function forCount(count: number, one: string, several: string): string {
  return count === 1 ? one : several;
}

/** How many values or analyses of one variable a notice is about. */
interface VariableCount {
  readonly count: number;
  readonly variable: string;
}

/** `4 of Ta, 1 of Ni`. One notice names every variable, since a call can ask for 30 of them. */
function tally(counts: readonly VariableCount[], preposition = 'of'): string {
  return counts.map(({ count, variable }) => `${count} ${preposition} ${variable}`).join(', ');
}

/** Notices, by condition. Those with arguments take the numbers and names they report. */
export const notices = {
  /** An incomplete list can still give useful matches, even when it came from cache. */
  discardedEntries(discarded: ReadonlySet<Discarded>, citation?: number): string[] {
    const totals = new Map<string, number>();
    for (const { source, count } of discarded)
      totals.set(source, (totals.get(source) ?? 0) + count);
    return [...totals]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([source, count]) => {
        const where = citation === undefined ? source : `${source} for citation ${citation}`;
        const impact =
          citation === undefined
            ? 'The list and its total may be incomplete.'
            : 'These notes may be incomplete.';
        return `Could not read ${count} ${forCount(count, 'entry', 'entries')} in ${where}. ${impact}`;
      });
  },

  methodCodesUnavailable:
    'Only method names were searched. The publication index was unavailable, so matches by method codes may be missing.',

  /* Inputs */

  doiPath: (input: string, doi: string, ignored: string) =>
    `For publication "${input}", used DOI ${doi} and ignored the trailing path "${ignored}".`,

  /** A count above its cap was served at the cap. */
  countCapped: (count: {
    readonly applied: number;
    readonly name: string;
    readonly requested: number;
  }) => `${count.name} was ${count.requested}, above the maximum, so ${count.applied} was used.`,

  /** `material` was left out on a tool that defaults it. */
  materialDefaulted:
    'Covers rock analyses only (whole rock and glass; on Astromat also soil). Set material to mineral, inclusion, or another value for the rest.',

  /** Material is `rock` on Astromat, given or defaulted. */
  astromatRockParts:
    'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.',

  /** Material is `component`, which only Astromat has. */
  partsAsMinerals:
    'astromat files some leachates, residues, separates, and matrix as minerals without a name. Set minerals to INDETERMINATE to read those.',

  /** `sample_types` held the `mare basalt` alias on Astromat. */
  mareBasaltIncludesKreep:
    'sample_types "mare basalt" covers LUNAR > BASALT and Lunar (basalt), which includes KREEP BASALT (not a mare basalt).',

  /**
   * A name was matched by its words or a part, and what is on record says more: one name, two names of
   * one place, or every place of one type.
   */
  narrowerName: (match: {
    readonly filter: string;
    readonly input: string;
    readonly terms: readonly string[];
  }) => {
    const { filter, input, terms } = match;
    const covered = forCount(
      terms.length,
      'the only name on record that fits. The result covers that name alone.',
      'the only names on record that fit. The result covers those names alone.',
    );
    const names =
      terms.length > 3 ? `the ${terms.length} names listed in resolved` : terms.join(' and ');
    return `${filter} "${input}" was read as ${names}, ${covered}`;
  },

  /* What the values are */

  /** Rows mix whole rock and glass, and `group_by` isn't `material`. */
  wholeRockAndGlass:
    'Whole-rock and glass analyses are combined. Use group_by material to separate them.',

  /** With `per: sample`, a row rests on one sample. */
  oneSample: (row: { readonly analyses: number; readonly variable: string }) =>
    `${row.variable}: all ${row.analyses} analyses are of one sample, so this row is a single value with no spread. Set per to analysis to see the scatter.`,

  /** A scan read part of the matches. */
  sampled: (scan: { readonly matching: number; readonly read: number }) =>
    `Read ${scan.read} of about ${scan.matching} matching analyses. The figures are estimates from that sample; standard_error is given for each row with n above 1.`,

  /** Reprinted analyses were found. */
  reprinted: (count: number) =>
    forCount(
      count,
      "1 analysis repeats an earlier paper's analysis of the same sample and was counted once. rockchem_search_analyses still lists it.",
      `${count} analyses repeat an earlier paper's analysis of the same sample and were counted once. rockchem_search_analyses still lists them.`,
    ),

  /** Some analyses are recorded as averages. */
  averages: (count: number) =>
    forCount(
      count,
      '1 of the analyses is recorded as an average, which may summarize others counted here.',
      `${count} of the analyses are recorded as averages, which may summarize others counted here.`,
    ),

  /** Some analyses have no sample ID. */
  withoutSampleId: (count: number) =>
    forCount(
      count,
      '1 analysis has no sample ID and was treated by paper and sample name.',
      `${count} analyses have no sample ID and were each treated by paper and sample name.`,
    ),

  /** Values recorded with the method code `CALC`. */
  calculated: (values: readonly VariableCount[]) =>
    `Some values are calculated, not measured (method CALC): ${tally(values)}.`,

  /** Values equal to zero. */
  zeros: (values: readonly VariableCount[]) =>
    `Some values are zero, which may mean "not detected": ${tally(values)}.`,

  /** `AGE` was read from Astromat, which files both kinds under that code. */
  mixedAges:
    "AGE holds crystallization ages and cosmic-ray exposure ages, and no field says which one a value is. rockchem_search_analyses shows each value's paper, method, and comment.",

  /** Variables with rows in units that can't be converted to each other. */
  severalUnits: (variables: readonly string[]) =>
    `These have values in units that cannot be converted to each other, shown as separate rows: ${variables.join(', ')}.`,

  /** Variables whose maximum is over 100 times a median above zero. */
  farMaximum: (variables: readonly string[]) =>
    `Prefer the median to the mean for ${variables.join(', ')}: the largest value is over 100 times the median.`,

  /** Mass fractions above 100 wt%. */
  aboveWhole: (values: readonly VariableCount[]) =>
    `Some values exceed 100 wt%, which no composition can. They are recorded that way and are included: ${tally(values)}.`,

  /** Values recorded in one unit are far from those recorded in another. */
  unlikelyUnit: ({
    comparedWith,
    count,
    isLarger,
    substance,
    unit,
    variable,
  }: UnlikelyUnit & { readonly variable: string }) => {
    const size = isLarger ? 'larger' : 'smaller';
    const values = forCount(
      count,
      `1 value recorded in ${unit} comes out`,
      `${count} values recorded in ${unit} come out`,
    );
    return `${variable} in ${substance}: ${values} over 1,000 times ${size} than the ${comparedWith.count} recorded in ${comparedWith.unit}, so a recorded unit may be wrong. All are used as recorded. rockchem_search_analyses shows each reported_unit.`;
  },

  /** An iron variable was requested. */
  ironForms:
    'Iron is recorded in several forms that are not interchangeable. iron_forms lists the others.',

  /** An iron variable was requested, and the other forms couldn't be counted. */
  ironUncounted:
    'Iron is recorded in several forms that are not interchangeable: FeO, FeOT, Fe2O3, Fe2O3T, Fe, and FeTOT. The others were not counted here.',

  /** Another recorded form of a requested variable exists under the same filters. */
  otherForms:
    'Other recorded forms of these variables exist under the same filters and are left out of this result. other_forms lists them.',

  /** Other recorded forms of requested variables could not be counted. */
  otherFormsUncounted:
    'Other recorded forms of these variables could not be counted under these filters.',

  /** An unchecked citation number returned no data and could not be verified upstream. */
  citationUnchecked: (citationNumber: number) =>
    `Could not check whether citation ${citationNumber} exists in this database, so this empty result may mean an unknown citation number.`,

  /** Values were set aside as unreadable. */
  unreadable: (count: number) =>
    forCount(
      count,
      '1 value could not be read as a number and is left out.',
      `${count} values could not be read as numbers and are left out.`,
    ),

  /** Records couldn't be read at all, so they aren't in the result. */
  malformedRecords: (count: number) =>
    forCount(
      count,
      '1 record from the database could not be read and is left out.',
      `${count} records from the database could not be read and are left out.`,
    ),

  /** Analyses hold different values of one variable. The counts are of analyses. */
  unequalRepeats: (analyses: readonly VariableCount[]) =>
    `Some analyses record more than one value of a variable without saying how they differ: ${tally(analyses, 'for')}.`,

  /** Sample rows of minerals, inclusions, or components. */
  mixedGrains:
    "Each value is a median over the sample's analyses, so one row can join different grains. Set per to analysis to keep values measured together.",

  /* Groups */

  /** Terms given for the grouped filter have no row. */
  groupsWithoutValues: (terms: readonly string[]) => `No values for ${terms.join(', ')}.`,

  /** An analysis counts in several groups. */
  overlappingGroups: 'Some analyses belong to more than one group, so the groups overlap.',

  /* Areas and counts */

  /** A count was scoped by a circle or polygon. */
  boundingBoxCounts: "Counts cover the area's bounding box.",

  /** A count was scoped by an area whose longitudes the database ignores. */
  everyLongitudeCounts:
    'Counts go beyond the area, because the database counts every longitude for an area that reaches latitude 70 north or south.',

  /** `rockchem_list_terms` returned counts. */
  approximateCounts: 'Counts are values, not analyses or samples, and are approximate.',

  /** `rockchem_list_terms` left out the entries that stand for no name, such as "UNKNOWN" and "nr". */
  unnamedValues: (entries: { readonly values: number; readonly what: string }) =>
    `About ${entries.values} values have no ${entries.what} on record, so no name listed here covers them.`,

  /** `rockchem_list_terms` was given the filter whose names it lists. */
  ownFilterUnused: (list: { readonly field: string; readonly filters: readonly string[] }) =>
    `${list.filters.join(' and ')} cannot limit field ${list.field} itself, so the list and its counts are as they are without it.`,

  /** `rockchem_list_terms` was given other inputs with `field: databases`. */
  databasesOnly:
    'field databases describes every database as a whole, so query and the filters were not used.',

  /* Pages and listings */

  /** An offset at or past the last row, which returns no rows. */
  pastTheEnd: (page: { readonly offset: number; readonly total: number }) =>
    `offset ${page.offset} is past the last of ${page.total} rows. Use a smaller offset.`,

  /** A cursor led past the last match, which says nothing against the filters. */
  noMoreAnalyses: 'No more analyses match these filters. This is the last page.',

  /** A page was filtered after reading and stopped before it was full. */
  partialPage: (page: { readonly matches: number; readonly read: number }) =>
    `Read ${page.read} analyses to find ${page.matches} ${forCount(page.matches, 'match', 'matches')}. More may follow; continue with cursor.`,

  /** A sample listing came back at its request limit. */
  listingAtLimit: (limit: number) =>
    `The source returned its maximum of ${limit} entries for these filters, so samples are missing. Narrow the area, sample type, or name to see them all.`,

  /** Part of a name matched too many names to look for other samples with the same ones. */
  sharedNames:
    'In petdb several samples can have the same name. Too many names match to look for all of them, so any name other than the one given is listed with one sample and the values of all that share it. Use a longer part of the name to see each sample.',

  /** Samples with a latitude beyond 90 degrees. */
  impossibleLatitudes: (count: number) =>
    forCount(
      count,
      '1 sample has a latitude beyond 90 degrees, which no place has. Its latitude and longitude may be swapped on record.',
      `${count} samples have a latitude beyond 90 degrees, which no place has. Their latitudes and longitudes may be swapped on record.`,
    ),

  /** The samples come from the location listing. */
  coordinatesOnly: 'Samples without coordinates are not listed.',

  /** `rockchem_get_samples` left samples for a later call. */
  samplesDeferred: (samples: readonly string[]) =>
    `Not read in this call: ${samples.join(', ')}. Call again with these samples.`,

  /** A sample has more analyses than one scan reads. */
  tooManyToMeasure:
    'Too many analyses to read at once. Name the variables you need, or use rockchem_summarize_values with samples and a material.',

  /** A call ran out of time before it could read a sample's analyses. */
  noTimeToMeasure:
    'No time was left in this call to read its measurements. Call again with this sample alone, or name the variables you need.',

  /** `include_methods` covers the first papers of a page only. */
  methodsDeferred:
    'Method notes cover the first papers of the page. For those in methods_deferred, call again with publication, or with limit and offset.',

  /** Method notes that were asked for and didn't come. */
  methodsUnread: (citationNumbers: readonly string[]) =>
    `The database did not return the method notes of ${citationNumbers.join(', ')}. Call again to read them.`,

  /** No recorded journal has the words, and some begin with these initials. */
  journalInitials: (journal: string) =>
    `No journal name contains ${journal}, so it was read as initials. Check the journal of each paper.`,

  /** Titles have matching data, and the list of papers, which can be a day older, lacks them. */
  titlesUnlisted: (titles: readonly string[]) =>
    `These have matching data and no reference on record here, so they are not listed: ${titles.join('; ')}.`,

  /** A title belongs to several papers. */
  sharedTitles:
    'Papers with title_shared have a title in common with another paper, so their matching_values can include its values.',

  /* Canvas */

  /** The sample table was staged. */
  tableStaged: (tables: {
    readonly canvasId: string;
    readonly measurementsTable: string;
    readonly rowsTable: string;
  }) =>
    `The full table is staged on canvas ${tables.canvasId} as ${tables.rowsTable} and ${tables.measurementsTable}. Read the columns with rockchem_dataframe_describe, then query with rockchem_dataframe_query.`,

  /** The canvas is live and holds no table. */
  emptyCanvas:
    'No tables are staged on this canvas. Call rockchem_build_sample_table with this canvas_id to stage one.',

  /** There is no canvas here. */
  noWorkspace: 'This deployment has no SQL workspace. Page the rows with offset.',

  /** A SQL result was capped. */
  moreSqlRows: 'More rows matched. Aggregate, or page with ORDER BY, LIMIT, and OFFSET in the SQL.',
} as const;

/** How to do without a filter. Tools that read values take an unset `material` as rock. */
function withoutFilter(filter: string): string {
  if (filter === 'material') return 'set it to any';
  if (filter === 'minerals' || filter === 'components') return 'replace it with material any';
  return 'remove it';
}

/** What to list variables under. `rockchem_list_terms` covers every material unless one is given. */
function variablesUnder(filters: string, material: Material): string {
  return material === 'any'
    ? `rockchem_list_terms with field variables and ${filters}`
    : `rockchem_list_terms with field variables, ${filters}, and material ${material}`;
}

/** Texts for results with nothing in them. They go out as notices. */
export const emptyTexts = {
  /**
   * No analysis matched.
   *
   * @param cause - `mostRestrictive` is the filter whose removal leaves the most values. Leave the
   * cause out when the filters can't be counted, as when the database is busy.
   */
  noAnalyses: (cause?: { readonly material: Material; readonly mostRestrictive: string }) => {
    if (cause === undefined) {
      return 'No analyses match all filters together. Remove one, or call rockchem_list_terms with field variables and fewer filters to see what exists.';
    }
    const { material, mostRestrictive } = cause;
    const others = variablesUnder(
      'the other filters',
      mostRestrictive === 'material' ? 'any' : material,
    );
    return `No analyses match all filters together. ${mostRestrictive} is the most restrictive; ${withoutFilter(mostRestrictive)}, or call ${others} to see what exists.`;
  },

  /** A scan read part of the matches, and none of those passed the filters applied after reading. */
  noneInSample: (scan: {
    readonly filteredHere: readonly string[];
    readonly matching: number;
    readonly read: number;
  }) =>
    `Read ${scan.read} of about ${scan.matching} analyses, and none passed ${scan.filteredHere.join(' and ')}, which can only be checked after reading. Others may, so add a filter that narrows the search and call again.`,

  /** The filters match analyses, but none holds the variables. */
  noVariables: (search: { readonly material: Material; readonly variables: readonly string[] }) =>
    `These filters match data, but none for ${search.variables.join(', ')}. ${variablesUnder('the same filters', search.material)} lists what was measured.`,

  /** `rockchem_search_samples` found nothing. */
  noSamples:
    'No samples match. Try part of the name, remove one filter, or check names with rockchem_list_terms.',

  /** `rockchem_search_publications` found nothing. */
  noPublications: (database: DatabaseId) =>
    `No papers match. Try fewer title words, or search by what was measured with variables and features. Not every paper has a DOI on record, so try the title if a DOI finds nothing. ${OTHER_DATABASE_PAPERS[database]}`,

  /** `rockchem_list_terms` found no name for a query. */
  noTermsForQuery: (search: { readonly field: string; readonly query: string }) =>
    `No ${search.field} name contains ${search.query}. Try one word or a broader term.`,

  /** `rockchem_list_terms` found no place for a query in PetDB, which has coordinates. */
  placeByArea:
    'A place without a name here can still be searched: set near or bbox to its coordinates in place of features.',

  /** The query is a name in common use for what other names on record cover. */
  otherFilters: (search: {
    readonly note?: string;
    readonly query: string;
    readonly settings: string;
  }) =>
    search.note === undefined
      ? `For ${search.query}, set ${search.settings}.`
      : `For ${search.query}, set ${search.settings}. ${search.note}`,

  /** The same, under filters: a name without data there wasn't searched. */
  searchedUnderFilters:
    'Only names with data under the filters were searched. Leave the filters out to search every name.',

  /** `rockchem_list_terms` found no term under its filters. */
  noTermsForFilters: 'No data matches these filters. Remove one and call again.',
} as const;

/** `guidance` on a sample that `rockchem_get_samples` couldn't settle. */
export const sampleGuidance = {
  none: (miss: { readonly database: DatabaseId; readonly input: string }) =>
    `No sample matches ${miss.input} in ${miss.database}. Try rockchem_search_samples with a shorter part of the name, or the other database.`,
  several: (match: { readonly count: number; readonly input: string }) =>
    `${match.count} samples match ${match.input}. Call again with one of the candidate IDs.`,
} as const;
