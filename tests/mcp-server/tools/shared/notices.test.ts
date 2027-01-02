/**
 * @fileoverview Every notice and empty-result text against its wording in `docs/design.md`, with real
 * numbers and names in the places the design marks with braces.
 * @module tests/mcp-server/tools/shared/notices
 */

import { describe, expect, it } from 'vitest';
import { emptyTexts, notices, sampleGuidance } from '@/mcp-server/tools/shared/notices.js';

describe('notices read as the design words them', () => {
  it.each([
    [
      'materialDefaulted',
      notices.materialDefaulted,
      'Covers rock analyses only (whole rock and glass; on Astromat also soil). Set material to mineral, inclusion, or another value for the rest.',
    ],
    [
      'astromatRockParts',
      notices.astromatRockParts,
      'Leachates, residues, separates, matrix, and clasts are left out. Set material to component to read them.',
    ],
    [
      'wholeRockAndGlass',
      notices.wholeRockAndGlass,
      'Whole-rock and glass analyses are combined. Use group_by material to separate them.',
    ],
    [
      'oneSample',
      notices.oneSample({ analyses: 23, variable: 'MgO' }),
      'MgO: all 23 analyses are of one sample, so this row is a single value with no spread. Set per to analysis to see the scatter.',
    ],
    [
      'sampled',
      notices.sampled({ matching: 772_804, read: 10_000 }),
      'Read 10000 of about 772804 matching analyses. The figures are estimates from that sample; standard_error is given for each row with n above 1.',
    ],
    [
      'reprinted',
      notices.reprinted(3),
      "3 analyses repeat an earlier paper's analysis of the same sample and were counted once. rockchem_search_analyses still lists them.",
    ],
    [
      'averages',
      notices.averages(7),
      '7 of the analyses are recorded as averages, which may summarize others counted here.',
    ],
    [
      'groupsWithoutValues',
      notices.groupsWithoutValues(['CI chondrite', 'CM chondrite']),
      'No values for CI chondrite, CM chondrite.',
    ],
    [
      'overlappingGroups',
      notices.overlappingGroups,
      'Some analyses belong to more than one group, so the groups overlap.',
    ],
    [
      'unlikelyUnit',
      notices.unlikelyUnit({
        comparedWith: { count: 412, unit: 'wt%' },
        count: 33,
        isLarger: false,
        substance: 'rock',
        unit: 'ppm',
        variable: 'K2O',
      }),
      'K2O in rock: 33 values recorded in ppm come out over 1,000 times smaller than the 412 recorded in wt%, so a recorded unit may be wrong. All are used as recorded. rockchem_search_analyses shows each reported_unit.',
    ],
    [
      'unlikelyUnit, one value and larger',
      notices.unlikelyUnit({
        comparedWith: { count: 24, unit: 'ppm' },
        count: 1,
        isLarger: true,
        substance: 'SEPARATE',
        unit: 'mg/g',
        variable: 'La',
      }),
      'La in SEPARATE: 1 value recorded in mg/g comes out over 1,000 times larger than the 24 recorded in ppm, so a recorded unit may be wrong. All are used as recorded. rockchem_search_analyses shows each reported_unit.',
    ],
    [
      'withoutSampleId',
      notices.withoutSampleId(12),
      '12 analyses have no sample ID and were each treated by paper and sample name.',
    ],
    [
      'zeros',
      notices.zeros([
        { count: 4, variable: 'Ta' },
        { count: 1, variable: 'Ni' },
      ]),
      'Some values are zero, which may mean "not detected": 4 of Ta, 1 of Ni.',
    ],
    [
      'calculated',
      notices.calculated([{ count: 8, variable: 'MgO' }]),
      'Some values are calculated, not measured (method CALC): 8 of MgO.',
    ],
    [
      'severalUnits',
      notices.severalUnits(['La', 'Ce']),
      'These have values in units that cannot be converted to each other, shown as separate rows: La, Ce.',
    ],
    [
      'farMaximum',
      notices.farMaximum(['La', 'Ce']),
      'Prefer the median to the mean for La, Ce: the largest value is over 100 times the median.',
    ],
    [
      'aboveWhole',
      notices.aboveWhole([{ count: 2, variable: 'SiO2' }]),
      'Some values exceed 100 wt%, which no composition can. They are recorded that way and are included: 2 of SiO2.',
    ],
    [
      'ironForms',
      notices.ironForms,
      'Iron is recorded in several forms that are not interchangeable. iron_forms lists the others.',
    ],
    [
      'otherForms',
      notices.otherForms,
      'Other recorded forms of these variables exist under the same filters and are left out of this result. other_forms lists them.',
    ],
    [
      'otherFormsUncounted',
      notices.otherFormsUncounted,
      'Other recorded forms of these variables could not be counted under these filters.',
    ],
    [
      'citationUnchecked',
      notices.citationUnchecked(999_999),
      'Could not check whether citation 999999 exists in this database, so this empty result may mean an unknown citation number.',
    ],
    [
      'unreadable',
      notices.unreadable(9),
      '9 values could not be read as numbers and are left out.',
    ],
    [
      'unequalRepeats',
      notices.unequalRepeats([{ count: 5, variable: 'Ni' }]),
      'Some analyses record more than one value of a variable without saying how they differ: 5 for Ni.',
    ],
    [
      'mixedGrains',
      notices.mixedGrains,
      "Each value is a median over the sample's analyses, so one row can join different grains. Set per to analysis to keep values measured together.",
    ],
    ['boundingBoxCounts', notices.boundingBoxCounts, "Counts cover the area's bounding box."],
    [
      'partialPage',
      notices.partialPage({ matches: 3, read: 2_000 }),
      'Read 2000 analyses to find 3 matches. More may follow; continue with cursor.',
    ],
    [
      'listingAtLimit',
      notices.listingAtLimit(9_999),
      'The source returned its maximum of 9999 entries for these filters, so samples are missing. Narrow the area, sample type, or name to see them all.',
    ],
    ['coordinatesOnly', notices.coordinatesOnly, 'Samples without coordinates are not listed.'],
    [
      'tooManyToMeasure',
      notices.tooManyToMeasure,
      'Too many analyses to read at once. Name the variables you need, or use rockchem_summarize_values with samples and a material.',
    ],
    [
      'noTimeToMeasure',
      notices.noTimeToMeasure,
      'No time was left in this call to read its measurements. Call again with this sample alone, or name the variables you need.',
    ],
    [
      'tableStaged',
      notices.tableStaged({
        canvasId: 'AbCdEf1234',
        measurementsTable: 'measurements_k3x9q',
        rowsTable: 'samples_k3x9q',
      }),
      'The full table is staged on canvas AbCdEf1234 as samples_k3x9q and measurements_k3x9q. Read the columns with rockchem_dataframe_describe, then query with rockchem_dataframe_query.',
    ],
    [
      'emptyCanvas',
      notices.emptyCanvas,
      'No tables are staged on this canvas. Call rockchem_build_sample_table with this canvas_id to stage one.',
    ],
    [
      'noWorkspace',
      notices.noWorkspace,
      'This deployment has no SQL workspace. Page the rows with offset.',
    ],
    [
      'moreSqlRows',
      notices.moreSqlRows,
      'More rows matched. Aggregate, or page with ORDER BY, LIMIT, and OFFSET in the SQL.',
    ],
  ])('%s', (_name, notice, designed) => {
    expect(notice).toBe(designed);
  });
});

describe('notices the design describes without quoting', () => {
  it('names the requested and the applied value of a capped count', () => {
    const notice = notices.countCapped({ applied: 200, name: 'limit', requested: 5_000 });
    for (const said of ['limit', '5000', '200']) expect(notice).toContain(said);
  });

  it('says once that counts are values and approximate', () => {
    expect(notices.approximateCounts).toMatch(/values, not analyses or samples/);
    expect(notices.approximateCounts).toMatch(/approximate/);
  });

  it('names every sample left for a later call', () => {
    const notice = notices.samplesDeferred(['15555', 'Allende', 'D516-PC75L 9.5 A']);
    for (const sample of ['15555', 'Allende', 'D516-PC75L 9.5 A']) expect(notice).toContain(sample);
  });

  it('points to the list of papers whose method notes were left out', () => {
    expect(notices.methodsDeferred).toContain('methods_deferred');
    expect(notices.methodsDeferred).toContain('publication');
  });

  it('explains title_shared', () => {
    expect(notices.sharedTitles).toContain('title_shared');
    expect(notices.sharedTitles).toContain('matching_values');
  });

  it('counts the records that could not be read, apart from unreadable values', () => {
    const notice = notices.malformedRecords(3);
    expect(notice).toMatch(/^3 records .*left out/);
    expect(notice).not.toMatch(/values/);
  });

  it('warns that the mare basalt alias pulls in KREEP BASALT', () => {
    expect(notices.mareBasaltIncludesKreep).toBe(
      'sample_types "mare basalt" covers LUNAR > BASALT and Lunar (basalt), which includes KREEP BASALT (not a mare basalt).',
    );
  });
});

it.each([
  ['reprinted', notices.reprinted(1)],
  ['averages', notices.averages(1)],
  ['withoutSampleId', notices.withoutSampleId(1)],
  ['unreadable', notices.unreadable(1)],
  ['malformedRecords', notices.malformedRecords(1)],
])('%s speaks of one thing in the singular', (_name, notice) => {
  expect(notice).toMatch(/^1 /);
  expect(notice).not.toMatch(/\b(1 analyses|1 values|1 records|are|were|have|exceed|They|them)\b/);
});

describe('texts of an empty result', () => {
  it.each([
    [
      'no analysis, with the filter to remove',
      emptyTexts.noAnalyses({ material: 'rock', mostRestrictive: 'features' }),
      'No analyses match all filters together. features is the most restrictive; remove it, or call rockchem_list_terms with field variables, the other filters, and material rock to see what exists.',
    ],
    [
      'no analysis, where every material was searched',
      emptyTexts.noAnalyses({ material: 'any', mostRestrictive: 'features' }),
      'No analyses match all filters together. features is the most restrictive; remove it, or call rockchem_list_terms with field variables and the other filters to see what exists.',
    ],
    [
      'no analysis, because of the material',
      emptyTexts.noAnalyses({ material: 'glass', mostRestrictive: 'material' }),
      'No analyses match all filters together. material is the most restrictive; set it to any, or call rockchem_list_terms with field variables and the other filters to see what exists.',
    ],
    [
      'no analysis, when the filters cannot be counted',
      emptyTexts.noAnalyses(),
      'No analyses match all filters together. Remove one, or call rockchem_list_terms with field variables and fewer filters to see what exists.',
    ],
    [
      'nothing usable in a sampled scan',
      emptyTexts.noneInSample({ filteredHere: ['near'], matching: 772_804, read: 10_000 }),
      'Read 10000 of about 772804 analyses, and none passed near, which can only be checked after reading. Others may, so add a filter that narrows the search and call again.',
    ],
    [
      'analyses, but none with the variables',
      emptyTexts.noVariables({ material: 'rock', variables: ['Os', 'Re'] }),
      'These filters match data, but none for Os, Re. rockchem_list_terms with field variables, the same filters, and material rock lists what was measured.',
    ],
    [
      'analyses of any material, but none with the variables',
      emptyTexts.noVariables({ material: 'any', variables: ['Os'] }),
      'These filters match data, but none for Os. rockchem_list_terms with field variables and the same filters lists what was measured.',
    ],
    [
      'no sample',
      emptyTexts.noSamples,
      'No samples match. Try part of the name, remove one filter, or check names with rockchem_list_terms.',
    ],
    [
      'no paper on petdb',
      emptyTexts.noPublications('petdb'),
      'No papers match. Try fewer title words, or search by what was measured with variables and features. Not every paper has a DOI on record, so try the title if a DOI finds nothing. Papers on lunar samples, meteorites, and asteroids are in database astromat.',
    ],
    [
      'no paper on astromat',
      emptyTexts.noPublications('astromat'),
      "No papers match. Try fewer title words, or search by what was measured with variables and features. Not every paper has a DOI on record, so try the title if a DOI finds nothing. Papers on Earth's rocks are in database petdb.",
    ],
    [
      'no term for a query',
      emptyTexts.noTermsForQuery({ field: 'features', query: 'Icland' }),
      'No features name contains Icland. Try one word or a broader term.',
    ],
    [
      'other filters without a note',
      emptyTexts.otherFilters({
        query: 'MORB',
        settings: 'sample_types to basalt and tectonic_settings to mid-ocean ridge',
      }),
      'For MORB, set sample_types to basalt and tectonic_settings to mid-ocean ridge.',
    ],
    [
      'other filters with a follow-up note',
      emptyTexts.otherFilters({
        note: 'PetDB does not record MORB subtypes; separate them by La/Sm with variables La and Sm in rockchem_build_sample_table.',
        query: 'N-MORB',
        settings: 'sample_types to basalt and tectonic_settings to mid-ocean ridge',
      }),
      'For N-MORB, set sample_types to basalt and tectonic_settings to mid-ocean ridge. PetDB does not record MORB subtypes; separate them by La/Sm with variables La and Sm in rockchem_build_sample_table.',
    ],
    [
      'no term under the filters',
      emptyTexts.noTermsForFilters,
      'No data matches these filters. Remove one and call again.',
    ],
    [
      'a sample that matches nothing',
      sampleGuidance.none({ database: 'petdb', input: 'Allende' }),
      'No sample matches Allende in petdb. Try rockchem_search_samples with a shorter part of the name, or the other database.',
    ],
    [
      'a sample that matches several',
      sampleGuidance.several({ count: 20, input: 'D516' }),
      '20 samples match D516. Call again with one of the candidate IDs.',
    ],
  ])('%s', (_name, text, designed) => {
    expect(text).toBe(designed);
  });
});
