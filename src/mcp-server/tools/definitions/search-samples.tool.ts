/**
 * @fileoverview Finds samples by part of a name, by area, or by any other shared filter.
 * @module mcp-server/tools/definitions/search-samples
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { startCall } from '../../../services/call.js';
import { getDatabaseSource } from '../../../services/database-sources.js';
import type { ListedSample, SampleListing } from '../../../services/types.js';
import { buildCitation, describeQuery, renderCitations } from '../shared/citation.js';
import { coordinateNotices } from '../shared/coordinate-notices.js';
import { countLimit, offsetInput } from '../shared/count-limit.js';
import { isPublicationOnlySearch, verifyCitation } from '../shared/empty-result.js';
import {
  filterAliases,
  filterNotices,
  readFilters,
  sampleSearchFilterFields,
} from '../shared/filters.js';
import { emptyTexts, notices } from '../shared/notices.js';
import {
  type Column,
  cell,
  idSpan,
  joinSections,
  renderResolved,
  renderSimilar,
  tableOf,
} from '../shared/render.js';
import {
  blankAsUnset,
  citationSchema,
  databaseField,
  nameInput,
  noticesEnrichment,
  noticesTrailer,
  optionalVariables,
  resolvedSchema,
  similarSchema,
  toResolved,
  toSimilar,
} from '../shared/schemas.js';
import { unsearchableInput } from '../shared/searchable-input.js';

const sampleLimit = countLimit({
  name: 'limit',
  counts: 'Samples to return',
  default: 25,
  cap: 6_000,
});

const sampleSchema = z
  .object({
    id: z
      .string()
      .optional()
      .describe('Sample ID. rockchem_get_samples and the samples filter accept it.'),
    database: databaseField,
    names: z
      .array(z.string().describe('A name.'))
      .describe(
        'Names it was found under. It can have more, which rockchem_get_samples lists, and other samples can have the same ones.',
      ),
    parent: z
      .string()
      .optional()
      .describe('Specimen, dredge haul, or drill hole the sample came from.'),
    type: z
      .string()
      .optional()
      .describe(
        'Rock or meteorite type, as a path. Only where the search had to read analyses, as with filters on astromat.',
      ),
    latitude: z.number().optional().describe('Decimal degrees.'),
    longitude: z.number().optional().describe('Decimal degrees.'),
    n_values: z
      .number()
      .describe('Values recorded for the sample: all of them, or those that match the filters.'),
    distance_km: z
      .number()
      .optional()
      .describe('Distance from the centre of near, to the nearest metre.'),
  })
  .describe('One sample.');

type SampleOutput = z.output<typeof sampleSchema>;

function toSample(sample: ListedSample): SampleOutput {
  const { distanceKm, id, latitude, longitude, parent, type } = sample;
  return {
    ...(id !== undefined && { id }),
    database: sample.database,
    names: [...sample.names],
    ...(parent !== undefined && { parent }),
    ...(type !== undefined && { type }),
    ...(latitude !== undefined && { latitude }),
    ...(longitude !== undefined && { longitude }),
    n_values: sample.valueCount,
    ...(distanceKm !== undefined && { distance_km: Number(distanceKm.toFixed(3)) }),
  };
}

const COLUMNS: readonly Column<SampleOutput>[] = [
  { heading: 'id', read: ({ id }) => idSpan(id) },
  { heading: 'names', read: ({ names }) => names.map(cell).join('; ') },
  { heading: 'parent', read: ({ parent }) => cell(parent) },
  { heading: 'type', read: ({ type }) => cell(type) },
  { heading: 'latitude', read: ({ latitude }) => cell(latitude) },
  { heading: 'longitude', read: ({ longitude }) => cell(longitude) },
  { heading: 'n_values', read: ({ n_values }) => cell(n_values) },
  { heading: 'distance_km', read: ({ distance_km }) => cell(distance_km) },
  { heading: 'database', read: ({ database }) => cell(database) },
];

/** What keeps a listing from holding every sample that matches. */
function gapNotices({ coverage, source }: SampleListing): string[] {
  const withoutCoordinates = source === 'listing' ? [notices.coordinatesOnly] : [];
  if (coverage.exact) return withoutCoordinates;
  const why =
    coverage.reason === 'limit' ? notices.listingAtLimit(coverage.limit) : notices.sharedNames;
  return [why, ...withoutCoordinates];
}

/** `rockchem_search_samples`. */
export const searchSamples = tool('rockchem_search_samples', {
  description:
    "Find samples in an area, of a rock type, from a paper, or by part of a name, with coordinates and the number of values each has. Use rockchem_get_samples for one sample's classification and measurements.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    name: blankAsUnset(nameInput.optional()).describe(
      'Part of a sample name, in any case, such as "ALV-526" or "Allende". It can stand alone or go with other filters. PetDB tries spaces for hyphens and vice versa on a whole-name miss. Include text beyond wildcards, e.g. "W7029*A27".',
    ),
    ...sampleSearchFilterFields,
    variables: optionalVariables('Only samples with data for any of these.'),
    limit: sampleLimit.schema,
    offset: offsetInput('Samples'),
  }),
  inputAliases: filterAliases,

  output: z.object({
    samples: z
      .array(sampleSchema)
      .describe(
        'Samples by distance with near. Else those named exactly as name first, then by n_values, largest first.',
      ),
    total: z.number().describe('Samples found.'),
    total_is_exact: z
      .boolean()
      .describe(
        'False when matching samples may be missing, including unreadable entries. A notice says why.',
      ),
    resolved: resolvedSchema,
    similar_not_included: similarSchema,
    citation: z
      .array(citationSchema)
      .describe(
        'What to cite, by database. Papers are listed only where the search had to read analyses.',
      ),
    next_offset: z
      .number()
      .optional()
      .describe(
        'offset of the next samples, with every other input unchanged. Absent on the last page.',
      ),
  }),

  enrichment: noticesEnrichment,
  enrichmentTrailer: noticesTrailer,

  errors: [
    {
      reason: 'limit_above_cap',
      code: JsonRpcErrorCode.ValidationError,
      when: 'limit exceeds its maximum and clamping is disabled',
      recovery: 'Lower the requested count to the stated maximum or less.',
      thrownBy: 'service',
    },
    {
      reason: 'no_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither name nor a narrowing filter is set',
      recovery:
        'Add name, or at least one of sample_types, features, tectonic_settings, minerals, components, an area, expeditions, authors, laboratories, methods, or publication. rockchem_list_terms lists the names each filter accepts.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_term',
      code: JsonRpcErrorCode.NotFound,
      when: 'A filter or variable matches no name in this database',
      recovery:
        'Call rockchem_list_terms with this field and part of the name as query, then use a name it returns. Lunar samples and meteorites need database astromat.',
      thrownBy: 'service',
    },
    {
      reason: 'ambiguous_term',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A filter or variable matches several names, or name matches many samples and nothing else narrows the search',
      recovery:
        'Pass one of the candidates listed in this error, or its full path from rockchem_list_terms. For name, use a longer part of it, or add a filter such as sample_types or an area.',
      thrownBy: 'service',
    },
    {
      reason: 'unsupported_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The database has no data for a filter: areas and tectonic settings on Astromat, components on PetDB',
      recovery:
        'Remove the filter this error names, or change database. rockchem_list_terms with field databases shows what each one covers.',
      thrownBy: 'service',
    },
    {
      reason: 'conflicting_filters',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Two inputs contradict each other: two areas, minerals with a rock material, or year_from after year_to',
      recovery: 'Keep one of the inputs this error names and call this tool again.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_area',
      code: JsonRpcErrorCode.ValidationError,
      when: 'south is above north, or a polygon has fewer than three distinct points or goes around a pole',
      recovery:
        'Send west, south, east, and north in decimal degrees, or a polygon of at least three [longitude, latitude] points, then call this tool again. Use bbox or near for an area around a pole.',
      thrownBy: 'service',
    },
    {
      reason: 'too_many_variables',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More than 40 variables after groups are expanded',
      recovery: 'Request fewer variables, or split them across several calls to this tool.',
      thrownBy: 'service',
    },
    {
      reason: 'too_broad',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The samples can only be found by reading analyses, and more match than one call reads',
      recovery:
        'Narrow with name, a more specific sample_types, or material. rockchem_list_terms with field sample_types lists narrower types: pass your other filters, and the type you gave as query.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_busy',
      code: JsonRpcErrorCode.RateLimited,
      when: 'The shared request queue is full, its wait is too long, or the database asked for fewer requests',
      retryable: true,
      recovery: 'Wait the seconds in retryAfter, then repeat the same rockchem call.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The database is down, unreachable, or returned a 5xx or unreadable reply',
      retryable: true,
      recovery:
        'Try again in a few minutes, or switch database if the other one covers what you need (sample IDs and citation numbers differ between databases).',
      thrownBy: 'service',
    },
    unsearchableInput,
  ],

  async handler(input, ctx) {
    const call = startCall(ctx);
    const { offset } = input;
    const { filters, materialDefaulted } = readFilters(input, {
      defaultMaterial: 'any',
      requireNarrowing: true,
    });
    const limit = sampleLimit.apply(input.limit);

    const source = getDatabaseSource(input.database);
    const query = await source.resolve(filters, call);
    const listing = await source.samples(query, call);
    const { publications, readAt, samples } = listing;
    const citationNotice =
      samples.length === 0 && call.discarded.size === 0
        ? await verifyCitation(source, query, call, {
            alreadyProbedAlone: listing.source === 'scan' && isPublicationOnlySearch(query),
          })
        : undefined;
    const page = samples.slice(offset, offset + limit.value);
    const nextOffset = offset + limit.value;

    const said = [
      ...(limit.notice === undefined ? [] : [limit.notice]),
      ...filterNotices(query, { materialDefaulted }),
      ...notices.discardedEntries(call.discarded),
      ...(call.discarded.size === 0 && samples.length === 0 ? [emptyTexts.noSamples] : []),
      ...(citationNotice === undefined ? [] : [citationNotice]),
      ...(samples.length > 0 && page.length === 0
        ? [notices.pastTheEnd({ offset, total: samples.length })]
        : []),
      ...coordinateNotices(
        page.map(({ latitude, id, names }) => ({ latitude, sampleKey: id ?? names.join('; ') })),
      ),
      ...gapNotices(listing),
    ];
    if (said.length > 0) ctx.enrich({ notices: said });

    return {
      samples: page.map(toSample),
      total: samples.length,
      total_is_exact: listing.coverage.exact && call.discarded.size === 0,
      resolved: toResolved(query),
      similar_not_included: toSimilar(query.similar),
      citation: [
        buildCitation({
          database: query.database,
          publications: listing.source === 'scan' ? publications : undefined,
          query: describeQuery(query),
          readAt,
        }),
      ],
      ...(nextOffset < samples.length && { next_offset: nextOffset }),
    };
  },

  format: (result) => {
    const { citation, next_offset, resolved, samples, similar_not_included } = result;
    const counts = [
      `**Samples:** ${samples.length} of ${result.total}`,
      `**total_is_exact:** ${result.total_is_exact}`,
      ...(next_offset === undefined ? [] : [`**next_offset:** ${next_offset}`]),
    ];
    const sections = [
      renderResolved(resolved),
      counts.join(' | '),
      samples.length > 0 ? tableOf(COLUMNS, samples) : '',
      renderSimilar(similar_not_included),
      renderCitations(citation),
    ];
    return [{ type: 'text', text: joinSections(sections) }];
  },
});
