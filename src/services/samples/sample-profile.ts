/**
 * @fileoverview Turns the API's record of a sample into the profile the tools show. Pure.
 * @module services/samples/sample-profile
 */

import { decodeMarkup } from '../earthchem/decode-markup.js';
import type { SampleRecord } from '../earthchem/earthchem-schemas.js';
import { withoutPlaceholder } from '../measurements/values.js';
import { PATH_SEPARATOR } from '../resolved-query.js';
import type { DatabaseId, SampleProfile } from '../types.js';

/** One entry for each text and source. A paper is recorded once for each time it gives the text. */
function distinctEntries<T>(entries: readonly T[]): T[] {
  return [...new Map(entries.map((entry) => [JSON.stringify(entry), entry])).values()];
}

/**
 * The sample's own names, then those the papers use. Astromat keeps the name of the rock or meteorite
 * as the parent, and one paper's name as the sample's: Allende's record is named `AILE`.
 */
function toNames(record: SampleRecord, database: DatabaseId): SampleProfile['names'] {
  const { rootParent, sampleName, sampleNames } = record;
  const used = sampleNames.flatMap(({ citationCode: source, sampleName: name }) =>
    name === undefined
      ? []
      : [{ name: name.trim(), ...(source !== undefined && { source: source.trim() }) }],
  );
  const own = [database === 'astromat' ? rootParent : undefined, sampleName]
    .flatMap((name) => (name === undefined ? [] : [{ name: name.trim() }]))
    .filter(({ name }) => !used.some((entry) => entry.name === name));
  return distinctEntries([...own, ...used]);
}

/** The path is written as the `sample_types` filter accepts it. */
function toClassifications({ sampleTaxons }: SampleRecord): SampleProfile['classifications'] {
  const classified = sampleTaxons.flatMap(({ citationCode: source, name, type }) => {
    const path = [...(type?.split(':') ?? []), name ?? '']
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .join(PATH_SEPARATOR);
    return path === '' ? [] : [{ path, ...(source !== undefined && { source: source.trim() }) }];
  });
  return distinctEntries(classified);
}

/** The profile of a sample, without what the record leaves out. */
export function toSampleProfile(record: SampleRecord, database: DatabaseId): SampleProfile {
  const { sampleElevationMax: rawMax, sampleElevationMin: rawMin } = record;
  const elevationM =
    rawMin !== undefined && rawMax !== undefined
      ? { min: Math.min(rawMin, rawMax), max: Math.max(rawMin, rawMax) }
      : rawMin !== undefined
        ? { min: rawMin }
        : rawMax !== undefined
          ? { max: rawMax }
          : undefined;
  const comment = record.sampleComment?.trim();
  const expedition = withoutPlaceholder(record.sampleExpedition);
  const geologicAge = record.sampleGeologicAgeAge?.trim();
  const parent = record.rootParent?.trim();
  const texture = record.sampleRockTexture?.trim();
  return {
    id: record.sampleId,
    database,
    names: toNames(record, database),
    classifications: toClassifications(record),
    features: record.sampleGeoFeatures.map(({ name, type }) => ({
      name: name.trim(),
      ...(type !== undefined && { type }),
    })),
    tectonicSettings: record.sampleGeologicSettings.map((setting) => setting.trim()),
    identifiers: record.sampleIdentifiers.map(({ link: url, type = 'unrecorded', value }) => ({
      type,
      value: value.trim(),
      ...(url !== undefined && { url }),
    })),
    ...record.sampleGeometry,
    ...(elevationM !== undefined && { elevationM }),
    ...(parent !== undefined && { parent }),
    ...(expedition !== undefined && { expedition }),
    ...(geologicAge !== undefined && { geologicAge }),
    ...(texture !== undefined && { texture }),
    ...(comment !== undefined && { comment: decodeMarkup(comment) }),
  };
}
