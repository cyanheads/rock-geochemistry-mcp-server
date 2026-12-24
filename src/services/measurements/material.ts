/**
 * @fileoverview Classifies what an analysis measured and which sample it belongs to. Pure.
 * @module services/measurements/material
 */

import type { AnalysisRecord } from '../earthchem/earthchem-schemas.js';
import {
  type AnalysisSample,
  type AnalyzedMaterial,
  type DatabaseId,
  ROCK_SUBSTANCE,
} from '../types.js';

/** The fields of a record that say what was analyzed. */
export type MaterialFields = Pick<
  AnalysisRecord,
  | 'analysisType'
  | 'analyzedMaterialName'
  | 'hostMineral'
  | 'inclusionMineral'
  | 'inclusionType'
  | 'mineralName'
>;

/** A name as recorded, apart from the stray spaces that two spellings of one name can differ by. */
function recordedName(text: string | undefined): string | undefined {
  return text?.trim().replace(/\s+/g, ' ') || undefined;
}

function classifyRock(name: string | undefined): AnalyzedMaterial {
  switch (name) {
    case 'WHOLE ROCK':
      return { kind: 'whole_rock' };
    case 'GLASS':
      return { kind: 'glass' };
    case 'SOIL':
      return { kind: 'soil' };
    default:
      // PetDB words it two ways: `UNSPECIFIED ROCK MATERIAL, WHOLE ROCK OR GLASS`, and with "AS".
      return name === undefined || name.startsWith('UNSPECIFIED ROCK')
        ? { kind: 'unspecified_rock' }
        : { kind: 'component', name };
  }
}

/** What Astromat records in place of a mineral that nobody determined. */
const UNDETERMINED = 'INDETERMINATE';

function isDetermined(mineral: string | undefined): mineral is string {
  return mineral !== undefined && mineral.toUpperCase() !== UNDETERMINED;
}

/**
 * Classifies the material. Parts that Astromat files as rock but that aren't the rock's composition,
 * such as `LEACHATE` and `SEPARATE`, are components. A type this server doesn't know, such as
 * PetDB's `Other Analysis`, is `unrecorded`.
 */
export function classifyMaterial(fields: MaterialFields): AnalyzedMaterial {
  const name = recordedName(fields.analyzedMaterialName);
  switch (fields.analysisType) {
    case 'Rock Analysis':
      return classifyRock(name);
    case 'Component Analysis':
      return name === undefined ? { kind: 'unrecorded' } : { kind: 'component', name };
    case 'Mineral Analysis': {
      const mineral = recordedName(fields.mineralName);
      const isPart =
        !isDetermined(mineral) && name !== undefined && name.toUpperCase() !== 'MINERAL';
      return {
        kind: 'mineral',
        ...(mineral !== undefined && { mineral }),
        ...(isPart && { part: name }),
      };
    }
    case 'Inclusion Analysis': {
      const type = recordedName(fields.inclusionType);
      const mineral = recordedName(fields.inclusionMineral);
      const hostMineral = recordedName(fields.hostMineral);
      return {
        kind: 'inclusion',
        ...(type !== undefined && { type }),
        ...(mineral !== undefined && { mineral }),
        ...(hostMineral !== undefined && { hostMineral }),
      };
    }
    default:
      return { kind: 'unrecorded' };
  }
}

/** The mineral or the kind, or both where they differ: a mineral in a CAI isn't the whole CAI. */
function inclusionName(inclusion: { readonly mineral?: string; readonly type?: string }): string {
  const mineral = inclusion.mineral?.toUpperCase();
  const type = inclusion.type?.toUpperCase();
  if (mineral === undefined) return type ?? 'unspecified';
  return type === undefined || type === 'MINERAL' || type === mineral
    ? mineral
    : `${type} ${mineral}`;
}

/**
 * The substance that analyses are merged and summarized under: `rock` for every bulk rock, else the
 * mineral, the component, or the inclusion with its host: `OLIVINE`, `CHONDRULE`,
 * `GLASS inclusion in PLAG`. Names are in capitals, as nearly all are recorded, so that `Native
 * Copper` and `NATIVE COPPER` are one. An inclusion that is a mineral goes by the mineral, so garnet and
 * olivine in diamond stay apart: `GARNET inclusion in DIA`. An undetermined mineral goes by the part of
 * the rock it was taken as, such as `LEACHATE`. What the record doesn't name is `unspecified`.
 */
export function substanceOf(material: AnalyzedMaterial): string {
  switch (material.kind) {
    case 'whole_rock':
    case 'glass':
    case 'soil':
    case 'unspecified_rock':
      return ROCK_SUBSTANCE;
    case 'mineral':
      return (material.part ?? material.mineral)?.toUpperCase() ?? 'unspecified mineral';
    case 'component':
      return material.name.toUpperCase();
    case 'inclusion': {
      const kind = `${inclusionName(material)} inclusion`;
      const host = material.hostMineral?.toUpperCase();
      return host === undefined ? kind : `${kind} in ${host}`;
    }
    case 'unrecorded':
      return 'unspecified material';
    default:
      return material satisfies never;
  }
}

/** What a sample's merge key is made from. */
export interface SampleKeyFields {
  readonly analysisId: string;
  readonly citationNumber?: number;
  readonly database: DatabaseId;
  readonly sampleId?: string;
  readonly sampleName?: string;
}

/**
 * The merge key: database and sample ID, else database, paper, and name, else the analysis. A
 * sample ID holds no colon, so the three forms can't collide.
 */
export function sampleKey(fields: SampleKeyFields): Pick<AnalysisSample, 'key' | 'keyedBy'> {
  const { analysisId, citationNumber, database, sampleId } = fields;
  if (sampleId !== undefined) return { key: `${database}:${sampleId}`, keyedBy: 'id' };
  const name = recordedName(fields.sampleName);
  if (citationNumber !== undefined && name !== undefined) {
    return { key: `${database}:paper:${citationNumber}:${name}`, keyedBy: 'paper_and_name' };
  }
  return { key: `${database}:analysis:${analysisId}`, keyedBy: 'analysis' };
}
