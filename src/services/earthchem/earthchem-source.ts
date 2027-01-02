/**
 * @fileoverview PetDB or Astromat as a `DatabaseSource`, composed from the services that share its
 * client.
 * @module services/earthchem/earthchem-source
 */

import { readLookup } from '../call.js';
import { unsupportedFilter } from '../errors.js';
import {
  citationsForAuthors,
  createPublicationService,
} from '../publications/publication-index.js';
import { materialFilter } from '../resolved-query.js';
import { createListingCache, createSampleService } from '../samples/sample-service.js';
import {
  type Call,
  type DatabaseId,
  type DatabaseSource,
  type FilterName,
  MATERIALS,
  type MaterialSelection,
  type ResolvedMaterial,
  type ResolvedTerm,
  type SimilarTerm,
  TERM_FILTERS,
  type Term,
  type TermField,
  type TermFilter,
  type VocabularyNode,
} from '../types.js';
import {
  createVocabularyService,
  hasWholeMethodName,
  methodNodesFromCatalog,
  resolveMethods,
  toTerms,
} from '../vocabulary/vocabulary-service.js';
import type { EarthchemClient, VocabularyField } from './earthchem-client.js';
import { checkArea, materialNodes, needsAuthorCitations, planCounts } from './query-planner.js';
import { createScanCache, createScanService } from './scan-service.js';

/** Filters each database has no data for, and the sentence that refuses them. */
const UNSUPPORTED_FILTERS: Readonly<Record<DatabaseId, ReadonlyMap<FilterName, string>>> = {
  petdb: new Map([
    [
      'components',
      'petdb records no components such as chondrules and matrix, so components and material component are not available there.',
    ],
  ]),
  astromat: new Map([
    [
      'tectonic_settings',
      'astromat records no tectonic settings, so tectonic_settings is not available there.',
    ],
    ['bbox', 'astromat records no coordinates, so bbox is not available there.'],
    ['near', 'astromat records no coordinates, so near is not available there.'],
    ['polygon', 'astromat records no coordinates, so polygon is not available there.'],
  ]),
};

/** The vocabulary behind each listed field. */
const VOCABULARIES: Readonly<Record<TermField, VocabularyField>> = {
  authors: 'authors',
  components: 'analysisTypes',
  expeditions: 'expeditions',
  features: 'geoFeatures',
  laboratories: 'laboratories',
  materials: 'analysisTypes',
  methods: 'methods',
  minerals: 'analysisTypes',
  publication_titles: 'citationTitles',
  publication_years: 'publicationYears',
  sample_types: 'taxons',
  tectonic_settings: 'tectonicSettings',
  variables: 'variables',
};

/** Waits until all have settled, so that none runs on unwatched, then throws the first error in order. */
async function settle<const T extends readonly unknown[]>(work: T) {
  await Promise.allSettled(work);
  return Promise.all(work);
}

/** Creates the caches that the sources of all databases share. */
export function createSourceCaches() {
  return { listings: createListingCache(), scans: createScanCache() };
}

/**
 * Creates the source for the client's database. It builds the vocabulary, publication, scan, and
 * sample services from the client and keeps them for as long as it lives, since they hold caches of
 * their own beside the shared ones.
 *
 * - `resolve` refuses unsupported filters and checks the area before it looks anything up.
 * - `terms` makes the terms of `materials` itself, one for each `material` value the database holds,
 *   and refuses a field that is an unsupported filter.
 * - `status` reports the database's own totals. PetDB gives no total of samples and Astromat none of
 *   analyses.
 */
export function createEarthchemSource(
  client: EarthchemClient,
  caches = createSourceCaches(),
): DatabaseSource {
  const { database } = client;
  const unsupported = UNSUPPORTED_FILTERS[database];
  const publications = createPublicationService(client);
  const vocabulary = createVocabularyService(client);
  const scans = createScanService(client, vocabulary, caches.scans);
  const samples = createSampleService(client, scans, caches.listings);

  /** @throws `unsupported_filter` for the first of the names that the database has no data for */
  function requireSupported(names: readonly string[]): void {
    for (const [field, why] of unsupported) {
      if (names.includes(field)) throw unsupportedFilter({ database, field, why });
    }
  }

  /** @throws `unsupported_filter` when this database has no vocabulary to list for `field`. */
  function requireTermField(field: TermField): void {
    requireSupported([field]);
    if (field === 'methods' && database === 'astromat') {
      throw unsupportedFilter({
        database,
        field: 'methods',
        hint: 'Filter astromat searches by method code or name (such as "EMP" or "TIMS") beside another narrowing filter, or list method names on database petdb.',
        why: 'astromat has no methods vocabulary to list.',
      });
    }
  }

  async function resolveMaterial(
    selection: MaterialSelection,
    call: Call,
  ): Promise<{ readonly material: ResolvedMaterial; readonly similar: readonly SimilarTerm[] }> {
    const { kind } = selection;
    if (kind === 'any') return { material: { kind, given: [], nodes: [] }, similar: [] };
    if ('names' in selection && selection.names.length > 0) {
      const filter = materialFilter(selection.kind);
      const { resolved, similar } = await vocabulary.resolveTerms(filter, selection.names, call);
      const nodes = resolved.flatMap((term) => term.nodes);
      return { material: { kind, given: resolved, nodes }, similar };
    }
    const nodes = await vocabulary.nodes('analysisTypes', {}, call);
    return {
      material: { kind, given: [], nodes: materialNodes(kind, database, nodes) },
      similar: [],
    };
  }

  function toMaterialTerms(nodes: readonly VocabularyNode[]): Term[] {
    return MATERIALS.flatMap((material) => {
      if (material === 'component' && unsupported.has('components')) return [];
      const selected = materialNodes(material, database, nodes);
      const approxValues = selected.reduce((sum, node) => sum + node.approxValues, 0);
      return selected.length > 0 ? [{ term: material, approxValues }] : [];
    });
  }

  return {
    id: database,
    unsupportedFilters: [...unsupported.keys()],

    async hasCitation(citationNumber, call) {
      if (publications.hasCachedCitation(citationNumber)) return true;
      const { malformedAt, matchingApprox, records } = await client.searchResults(
        { citations: [citationNumber] },
        { size: 1 },
        call,
      );
      return records.length > 0 || malformedAt.length > 0 || matchingApprox > 0;
    },

    methodNotes: (citationId, call) => publications.methodNotes(citationId, call),
    page: (query, request, call) => scans.page(query, request, call),
    publications: (call) => publications.index(call),
    requireTermField,
    sample: (idOrName, call) => samples.find(idOrName, call),
    samples: (query, call) => samples.list(query, call),
    scan: (query, options, call) => scans.scan(query, options, call),

    async resolve(filters, call) {
      const { area, material, publication, sampleName, years } = filters;
      const given = TERM_FILTERS.flatMap((filter) => {
        const names = filters.terms[filter];
        return names ? [{ filter, names }] : [];
      });
      requireSupported([
        ...given.map(({ filter }) => filter),
        ...(area ? [area.kind] : []),
        ...(material.kind === 'component' ? ['components'] : []),
      ]);
      if (area) checkArea(area);

      const methodInputs = filters.terms.methods;
      const vocabGiven = given.filter(({ filter }) => filter !== 'methods');

      // A name that isn't in a cached vocabulary fails here, before the sample lookups and the
      // publication index, which takes far longer to load, are asked for.
      const [ofMaterial, ofVariables, ofTerms, petdbMethodNodes] = await settle([
        resolveMaterial(material, call),
        filters.variables.length > 0
          ? vocabulary.resolveVariables(filters.variables, call)
          : { similar: [], variables: [] },
        settle(
          vocabGiven.map(async ({ filter, names }) => ({
            filter,
            ...(await vocabulary.resolveTerms(filter, names, call)),
          })),
        ),
        database === 'petdb' && methodInputs
          ? readLookup(call, (lookup) => vocabulary.nodes('methods', {}, lookup))
          : undefined,
      ]);

      let ofMethods: ReturnType<typeof resolveMethods> | undefined;
      if (methodInputs) {
        const nodes = petdbMethodNodes?.value;
        if (nodes && methodInputs.every((input) => hasWholeMethodName(input, nodes))) {
          ofMethods = resolveMethods(methodInputs, { database, nodes });
        } else {
          const {
            value: { methods },
            unread,
          } = await readLookup(call, publications.index);
          ofMethods = resolveMethods(
            methodInputs,
            {
              database,
              nodes: nodes ?? methodNodesFromCatalog(methods),
              unread: unread + (petdbMethodNodes?.unread ?? 0),
            },
            methods,
          );
        }
      }

      const terms: Partial<Record<TermFilter, readonly ResolvedTerm[]>> = Object.fromEntries([
        ...ofTerms.map(({ filter, resolved }) => [filter, resolved] as const),
        ...(ofMethods ? ([['methods', ofMethods.resolved]] as const) : []),
      ]);
      const routeAuthors =
        terms.authors !== undefined && needsAuthorCitations(database, terms.authors);
      const [foundSamples, papers, authorIndex] = await settle([
        filters.samples.length > 0 ? samples.resolve(filters.samples, call) : [],
        publication === undefined ? [] : publications.resolve(publication, call),
        routeAuthors ? publications.index(call) : undefined,
      ]);
      const authorCitations =
        routeAuthors && authorIndex && terms.authors
          ? citationsForAuthors(terms.authors, authorIndex)
          : undefined;

      return {
        database,
        material: ofMaterial.material,
        publications: papers,
        samples: foundSamples,
        similar: [...ofTerms, ...(ofMethods ? [ofMethods] : []), ofMaterial, ofVariables].flatMap(
          ({ similar }) => similar,
        ),
        terms,
        variables: ofVariables.variables,
        ...(area && { area }),
        ...(authorCitations !== undefined && { authorCitations }),
        ...(ofMethods?.methodCodes !== undefined && { methodCodes: ofMethods.methodCodes }),
        ...(sampleName !== undefined && { sampleName }),
        ...(years && { years }),
      };
    },

    async status(call) {
      const { batches, citations, dataPoints, samples: sampleCount } = await client.totals(call);
      return {
        state: 'ready',
        publications: citations,
        values: dataPoints,
        ...(batches !== undefined && { analyses: batches }),
        ...(sampleCount !== undefined && { samples: sampleCount }),
      };
    },

    async terms(field, scope, call) {
      requireTermField(field);
      const filters = scope ? planCounts(scope) : {};
      if (filters === undefined) return [];
      const nodes = await vocabulary.nodes(VOCABULARIES[field], filters, call);
      return field === 'materials' ? toMaterialTerms(nodes) : toTerms(field, nodes);
    },
  };
}
