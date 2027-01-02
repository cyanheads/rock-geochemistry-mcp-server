/**
 * @fileoverview Schemas for the EarthChem API's responses, shared by PetDB and Astromat. They keep
 * the fields the services read and drop the rest.
 *
 * Null, a blank string, and a missing key all occur for one field and all mean "not recorded", so
 * every optional field comes out as a value or `undefined`. Text keeps its outer spaces, because the
 * API matches a name only as it wrote it.
 * @module services/earthchem/earthchem-schemas
 */

import { z } from '@cyanheads/mcp-ts-core';

/* ------------------------------------------------------------------ */
/* Fields                                                              */
/* ------------------------------------------------------------------ */

const optionalText = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((value) => {
    if (value === null || value === undefined) return;
    const text = String(value);
    return text.trim() === '' ? undefined : text;
  });

const requiredText = optionalText.pipe(z.string());

/** Text that isn't a number counts as not recorded. */
const optionalNumber = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value) => {
    if (value === null || value === undefined) return;
    if (typeof value === 'string' && value.trim() === '') return;
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  });

const requiredNumber = optionalNumber.pipe(z.number());

/** A list that may be null or missing. */
function optionalList<T extends z.ZodType>(item: T) {
  return z
    .array(item)
    .nullish()
    .transform((items) => items ?? []);
}

/** GeoJSON order: longitude first. */
const optionalPoint = z
  .object({ coordinates: z.array(optionalNumber).nullish() })
  .nullish()
  .transform((geometry) => {
    const [longitude, latitude] = geometry?.coordinates ?? [];
    return longitude === undefined || latitude === undefined ? undefined : { longitude, latitude };
  });

const geoFeatures = optionalList(z.object({ name: optionalText, type: optionalText })).transform(
  (features) => features.flatMap(({ name, type }) => (name === undefined ? [] : [{ name, type }])),
);

const settings = optionalList(optionalText).transform((names) =>
  names.filter((name) => name !== undefined),
);

const identifiers = optionalList(
  z.object({ identifier: optionalText, identifierType: optionalText, link: optionalText }),
).transform((entries) =>
  entries.flatMap(({ identifier, identifierType, link }) =>
    identifier === undefined ? [] : [{ value: identifier, type: identifierType, link }],
  ),
);

/* ------------------------------------------------------------------ */
/* Envelope                                                            */
/* ------------------------------------------------------------------ */

/** What every route wraps its answer in. An unknown ID is a success with an empty `data`. */
export const envelopeSchema = z.object({
  afterKey: z.object({ batchId: optionalText }).nullish(),
  count: optionalNumber,
  data: z.array(z.unknown()),
  /** What went wrong, when `status` isn't `success`. */
  message: optionalText,
  status: optionalText,
});

/** A parsed envelope whose entries aren't checked yet. */
export type Envelope = z.output<typeof envelopeSchema>;

/* ------------------------------------------------------------------ */
/* /metrics                                                            */
/* ------------------------------------------------------------------ */

/**
 * The database's own totals. `citations` isn't the number of papers `/citations` lists: PetDB gives
 * more here and Astromat fewer.
 */
const databaseTotalsSchema = z.object({
  /** Analyses. PetDB only. */
  batches: optionalNumber,
  citations: requiredNumber,
  /** Values. */
  dataPoints: requiredNumber,
  /** Astromat only. */
  samples: optionalNumber,
});

/** The totals of one database, as it reports them. */
export type DatabaseTotals = z.output<typeof databaseTotalsSchema>;

/** The one route whose `data` is an object, not a list. */
export const totalsEnvelopeSchema = z.object({ data: databaseTotalsSchema, status: optionalText });

/* ------------------------------------------------------------------ */
/* /search/results                                                     */
/* ------------------------------------------------------------------ */

const recordedValueSchema = z.object({
  /** Astromat records preparation on individual values. */
  analysisActionDescription: optionalText,
  /** The API's conversion of `valueMeas`, in `displayUnit`. */
  displayUnit: optionalText,
  displayValue: optionalNumber,
  laboratory: optionalText,
  methodCode: optionalText,
  methodName: optionalText,
  stdevType: optionalText,
  stdevValue: optionalText,
  unit: optionalText,
  /** The value as the paper reports it. */
  value: optionalText,
  /** The API's own reading of `value`, in `unit`. */
  valueMeas: optionalNumber,
  variable: optionalText,
  variableGroup: optionalText,
});

/** One value of one variable, as recorded. */
export type RecordedValue = z.output<typeof recordedValueSchema>;

/**
 * One analysis. Only its ID and its list of values are required. `variables` holds every value of
 * the analysis, whichever ones the request named.
 */
export const analysisRecordSchema = z.object({
  /** PetDB records preparation against this analysis's method and laboratory. */
  analysisActionDescription: optionalText,
  analysisComment: optionalText,
  /** `Rock Analysis`, `Mineral Analysis`, `Inclusion Analysis`, `Component Analysis`. */
  analysisType: optionalText,
  /** The rock subtype or the component: `WHOLE ROCK`, `MATRIX`. Else `MINERAL` or `INCLUSION`. */
  analyzedMaterialName: optionalText,
  batchId: requiredText,
  calcAvg: optionalText,
  citationCode: optionalText,
  citationId: optionalText,
  citationIdentifiers: identifiers,
  citationNum: optionalNumber,
  citationPublicationYear: optionalNumber,
  citationTitle: optionalText,
  dataSource: optionalText,
  grain: optionalText,
  heated: optionalText,
  hostMineral: optionalText,
  inclusionMineral: optionalText,
  inclusionSize: optionalText,
  inclusionType: optionalText,
  laboratory: optionalText,
  methodCode: optionalText,
  mineralName: optionalText,
  mineralSize: optionalText,
  numberOfReplicates: optionalText,
  rimCore: optionalText,
  rootParent: optionalText,
  sampleComment: optionalText,
  sampleExpedition: optionalText,
  sampleGeoFeatures: geoFeatures,
  sampleGeologicAgeAge: optionalText,
  sampleGeologicSettings: settings,
  sampleGeometry: optionalPoint,
  sampleId: optionalText,
  sampleName: optionalText,
  sampleRockTexture: optionalText,
  /** `igneous:volcanic:mafic|BASALT` on PetDB, `LUNAR:BASALT:OLIVINE BASALT` on Astromat. */
  sampleTaxon: optionalText,
  spotId: optionalText,
  temperature: optionalText,
  tephraName: optionalText,
  tephraVolcanoNumber: optionalText,
  tephraVolcanoSource: optionalText,
  variables: z.array(recordedValueSchema),
});

/** One analysis, as recorded. */
export type AnalysisRecord = z.output<typeof analysisRecordSchema>;

/* ------------------------------------------------------------------ */
/* /vocabularies/{field}                                               */
/* ------------------------------------------------------------------ */

/** One name in a vocabulary. */
export interface VocabularyEntry {
  /**
   * Present on a parent, and then possibly empty: Astromat lists `CI` as a parent without children.
   * Absent on a leaf.
   */
  readonly children?: readonly VocabularyEntry[];
  /** Byte for byte, outer spaces included. Never blank. */
  readonly name: string;
  /** Values recorded under the name. Approximate. */
  readonly values: number;
}

/** One level of a vocabulary. The entries under it are parsed on their own, by the same schema. */
export const vocabularyEntrySchema = z.object({
  docCount: requiredNumber,
  name: optionalText,
  subValues: z.array(z.unknown()).nullish(),
});

/**
 * Reads a vocabulary level by level. A nameless entry can't be asked for, so it is left out. Its
 * values stay in its parent's count.
 *
 * @param parse - Parses the entries of one list, leaving out malformed ones, so that a bad name
 * costs neither its siblings nor its parent.
 */
export function toVocabularyEntries(
  list: readonly unknown[],
  parse: (list: readonly unknown[]) => readonly z.output<typeof vocabularyEntrySchema>[],
): VocabularyEntry[] {
  return parse(list).flatMap(({ docCount, name, subValues }) =>
    name === undefined
      ? []
      : [
          {
            name,
            values: docCount,
            ...(subValues && { children: toVocabularyEntries(subValues, parse) }),
          },
        ],
  );
}

/* ------------------------------------------------------------------ */
/* /samples/lookup                                                     */
/* ------------------------------------------------------------------ */

/** A sample whose name holds the lookup text. */
export interface LookupEntry {
  /** The name that matched first, then the others the entry gives, without repeats. */
  readonly names: readonly string[];
  /** PetDB only. */
  readonly parent?: string;
  readonly sampleId: string;
  /** Values recorded for the sample. Approximate. */
  readonly values: number;
}

function toLookupEntry(
  entry: { docCount: number; name: string | undefined; sampleId: string },
  otherNames: readonly (string | undefined)[],
  parent: string | undefined,
): LookupEntry {
  const names = [entry.name, ...otherNames].filter((name) => name !== undefined);
  return {
    sampleId: entry.sampleId,
    names: [...new Set(names)],
    values: entry.docCount,
    ...(parent !== undefined && { parent }),
  };
}

const lookupFields = { docCount: requiredNumber, name: optionalText, sampleId: requiredText };

/** PetDB nests the names under `samples`. */
export const petdbLookupEntrySchema = z
  .object({
    ...lookupFields,
    samples: optionalList(z.object({ rootParent: optionalText, sampleName: optionalText })),
  })
  .transform((entry) =>
    toLookupEntry(
      entry,
      entry.samples.map(({ sampleName }) => sampleName),
      entry.samples.find(({ rootParent }) => rootParent !== undefined)?.rootParent,
    ),
  );

/** Astromat's entries are flat, with one `sampleName` that can name a split: `15555,209_01`. */
export const astromatLookupEntrySchema = z
  .object({ ...lookupFields, sampleName: optionalText })
  .transform((entry) => toLookupEntry(entry, [entry.sampleName], undefined));

/* ------------------------------------------------------------------ */
/* /samples/{sampleId}                                                 */
/* ------------------------------------------------------------------ */

/** Everything recorded about one sample apart from its values. */
export const sampleRecordSchema = z.object({
  rootParent: optionalText,
  sampleComment: optionalText,
  /** Metres. */
  sampleElevationMax: optionalNumber,
  sampleElevationMin: optionalNumber,
  sampleExpedition: optionalText,
  sampleGeoFeatures: geoFeatures,
  sampleGeologicAgeAge: optionalText,
  sampleGeologicSettings: settings,
  sampleGeometry: optionalPoint,
  sampleId: requiredText,
  sampleIdentifiers: identifiers,
  sampleName: optionalText,
  /** PetDB only: every name with the paper that used it. */
  sampleNames: optionalList(z.object({ citationCode: optionalText, sampleName: optionalText })),
  sampleRockTexture: optionalText,
  /** `type` is the path above `name`, joined with `:`. Only PetDB names the paper. */
  sampleTaxons: optionalList(
    z.object({ citationCode: optionalText, name: optionalText, type: optionalText }),
  ),
  tephraName: optionalText,
  tephraVolcanoNumber: optionalText,
  tephraVolcanoSource: optionalText,
});

/** One sample's record. */
export type SampleRecord = z.output<typeof sampleRecordSchema>;

/* ------------------------------------------------------------------ */
/* /locations/samples                                                  */
/* ------------------------------------------------------------------ */

/** One parent with all its matching samples. */
export const locationEntrySchema = z.object({
  rootParent: optionalText,
  samples: optionalList(
    z.object({
      /** Values under the request's filters. Approximate. */
      docCount: requiredNumber,
      sampleGeometry: optionalPoint,
      sampleId: optionalText,
      sampleName: optionalText,
    }),
  ),
});

/** One parent of a location listing. */
export type LocationEntry = z.output<typeof locationEntrySchema>;

/* ------------------------------------------------------------------ */
/* /citations                                                          */
/* ------------------------------------------------------------------ */

const authorsInOrder = optionalList(
  z.object({
    familyName: optionalText,
    fullName: optionalText,
    givenName: optionalText,
    sequence: optionalNumber,
  }),
).transform((authors) =>
  // PetDB lists them out of order.
  authors.toSorted((a, b) => (a.sequence ?? Infinity) - (b.sequence ?? Infinity)),
);

/** One dataset of one paper, for one analysis type. A paper has as many rows as those make. */
export const citationRowSchema = z.object({
  analysisType: optionalText,
  citationAuthors: authorsInOrder,
  citationCode: optionalText,
  citationContainerTitle: optionalText,
  citationId: requiredText,
  citationIdentifiers: identifiers,
  citationNum: requiredNumber,
  citationPages: optionalText,
  citationPublicationYear: optionalNumber,
  citationTitle: optionalText,
  citationVolume: optionalText,
  datasetTitle: optionalText,
  methods: optionalList(z.object({ methodCode: optionalText, methodName: optionalText })),
});

/** One row of the publication list. */
export type CitationRow = z.output<typeof citationRowSchema>;

/** One method of one dataset, from `/citations/{citationId}/methods`. */
export const methodRowSchema = z.object({
  analysisActionDescription: optionalText,
  analysisComment: optionalText,
  analysisType: optionalText,
  datasetTitle: optionalText,
  laboratory: optionalText,
  methodCode: optionalText,
  methodName: optionalText,
});

/** One method note. */
export type MethodRow = z.output<typeof methodRowSchema>;
