/**
 * @fileoverview What an analysis measured, the substance it is merged under, and the key of its
 * sample.
 * @module tests/services/measurements/material
 */

import { describe, expect, it } from 'vitest';
import { analysisRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import {
  classifyMaterial,
  type MaterialFields,
  sampleKey,
  substanceOf,
} from '@/services/measurements/material.js';
import { recorded } from '../../helpers/recorded.js';

function fields(overrides: Partial<MaterialFields>): MaterialFields {
  return {
    analysisType: undefined,
    analyzedMaterialName: undefined,
    hostMineral: undefined,
    inclusionMineral: undefined,
    inclusionType: undefined,
    mineralName: undefined,
    ...overrides,
  };
}

const substance = (overrides: Partial<MaterialFields>) =>
  substanceOf(classifyMaterial(fields(overrides)));

const rock = (analyzedMaterialName?: string) =>
  fields({ analysisType: 'Rock Analysis', analyzedMaterialName });

describe('a rock', () => {
  it.each([
    ['WHOLE ROCK', 'whole_rock'],
    ['GLASS', 'glass'],
    ['SOIL', 'soil'],
    ['UNSPECIFIED ROCK MATERIAL AS WHOLE ROCK OR GLASS', 'unspecified_rock'],
    ['UNSPECIFIED ROCK MATERIAL, WHOLE ROCK OR GLASS', 'unspecified_rock'],
    [undefined, 'unspecified_rock'],
  ])('%s is %s, and one substance with the others', (name, kind) => {
    const material = classifyMaterial(rock(name));
    expect(material).toEqual({ kind });
    expect(substanceOf(material)).toBe('rock');
  });

  it.each([
    'LEACHATE',
    'SEPARATE',
    'MATRIX',
    'RESIDUE',
    'CLAST',
    'PRESOLAR GRAIN',
    'INSOLUBLE ORGANIC MATERIAL',
    'GROUNDMASS',
  ])('part filed as rock, %s, is a component of its own', (name) => {
    const material = classifyMaterial(rock(name));
    expect(material).toEqual({ kind: 'component', name });
    expect(substanceOf(material)).toBe(name);
  });
});

describe('a mineral', () => {
  it('is its own substance', () => {
    expect(substance({ analysisType: 'Mineral Analysis', mineralName: 'OLIVINE' })).toBe('OLIVINE');
  });

  it('is one substance in any case', () => {
    const upper = substance({ analysisType: 'Mineral Analysis', mineralName: 'NATIVE COPPER' });
    const mixed = substance({ analysisType: 'Mineral Analysis', mineralName: ' Native  Copper' });
    expect(upper).toBe('NATIVE COPPER');
    expect(mixed).toBe(upper);
  });

  it('without a name says so', () => {
    expect(substance({ analysisType: 'Mineral Analysis' })).toBe('unspecified mineral');
  });

  // Astromat records each of these pairs, the first for acid leachates of Orgueil.
  it.each(['LEACHATE', 'RESIDUE', 'MATRIX', 'SEPARATE', 'PRESOLAR GRAIN', 'CHONDRULE'])(
    'recorded as INDETERMINATE in a %s goes by that part',
    (analyzedMaterialName) => {
      const recordedAs = { analysisType: 'Mineral Analysis', analyzedMaterialName };
      expect(substance({ ...recordedAs, mineralName: 'INDETERMINATE' })).toBe(analyzedMaterialName);
      expect(substance({ ...recordedAs, mineralName: undefined })).toBe(analyzedMaterialName);
      expect(substance({ ...recordedAs, mineralName: 'OLIVINE' })).toBe('OLIVINE');
    },
  );

  it('recorded as INDETERMINATE and as nothing more stays so', () => {
    const recordedAs = { analysisType: 'Mineral Analysis', mineralName: 'INDETERMINATE' };
    expect(substance({ ...recordedAs, analyzedMaterialName: 'MINERAL' })).toBe('INDETERMINATE');
    expect(substance(recordedAs)).toBe('INDETERMINATE');
  });

  it('keeps the recorded name beside the part', () => {
    const material = classifyMaterial(
      fields({
        analysisType: 'Mineral Analysis',
        analyzedMaterialName: ' Leachate',
        mineralName: 'INDETERMINATE',
      }),
    );
    expect(material).toEqual({ kind: 'mineral', mineral: 'INDETERMINATE', part: 'Leachate' });
  });
});

describe('an inclusion', () => {
  it.each([
    [{ inclusionType: 'GLASS', hostMineral: 'PLAG' }, 'GLASS inclusion in PLAG'],
    [{ inclusionType: 'GLASS', hostMineral: 'OL' }, 'GLASS inclusion in OL'],
    [
      { inclusionType: 'MINERAL', inclusionMineral: 'GARNET', hostMineral: 'DIA' },
      'GARNET inclusion in DIA',
    ],
    [{ inclusionMineral: 'GARNET' }, 'GARNET inclusion'],
    [{ inclusionType: 'FLUID' }, 'FLUID inclusion'],
    [{ hostMineral: 'OL' }, 'unspecified inclusion in OL'],
    [{}, 'unspecified inclusion'],
  ])('%o is %s', (recordedFields, name) => {
    expect(substance({ analysisType: 'Inclusion Analysis', ...recordedFields })).toBe(name);
  });

  it('of a mineral inside a CAI is not the whole CAI', () => {
    const whole = substance({ analysisType: 'Inclusion Analysis', inclusionType: 'CAI' });
    const mineral = substance({
      analysisType: 'Inclusion Analysis',
      inclusionType: 'CAI',
      inclusionMineral: 'MELILITE',
    });
    expect(mineral).not.toBe(whole);
    expect(mineral).toContain('MELILITE');
  });
});

describe('a component, and what no type fits', () => {
  it('is named as recorded', () => {
    expect(
      substance({ analysisType: 'Component Analysis', analyzedMaterialName: 'Chondrule' }),
    ).toBe('CHONDRULE');
  });

  it.each([
    { analysisType: 'Component Analysis' },
    { analysisType: 'Other Analysis', analyzedMaterialName: 'WHOLE ROCK' },
    {},
  ])('is an unspecified material: %o', (recordedFields) => {
    expect(substance(recordedFields)).toBe('unspecified material');
  });
});

describe('recorded analyses', () => {
  it.each([
    ['petdb-search-rock-two-variables', ['rock']],
    ['astromat-search-apollo-15555-whole-rock', ['rock']],
    ['petdb-search-mineral-olivine', ['OLIVINE']],
    ['petdb-search-inclusion', ['GLASS inclusion in OL', 'GLASS inclusion in PLAG']],
    [
      'petdb-search-ratios-kimberlite',
      ['GARNET inclusion', 'GARNET inclusion in DIA', 'RUTILE inclusion in DIA'],
    ],
    ['astromat-search-lunar-1971', ['FAYALITE', 'OLIVINE', 'SPINEL', 'rock']],
  ])('%s hold these substances', (fixture, names) => {
    const found = recorded(fixture).data.map((entry) =>
      substanceOf(classifyMaterial(analysisRecordSchema.parse(entry))),
    );
    expect([...new Set(found)].toSorted()).toEqual(names);
  });
});

describe('the key of a sample', () => {
  const whole = {
    analysisId: 'a1',
    citationNumber: 90,
    database: 'astromat',
    sampleId: 'QNKEkXQBpybrwNsBFdy-',
    sampleName: '15555',
  } as const;

  it('is its ID, whatever the paper and the name', () => {
    expect(sampleKey(whole)).toEqual({ key: 'astromat:QNKEkXQBpybrwNsBFdy-', keyedBy: 'id' });
    // A split of one rock shares the ID of the rock.
    expect(
      sampleKey({ ...whole, analysisId: 'a2', citationNumber: 112, sampleName: '15555,950' }),
    ).toEqual(sampleKey(whole));
  });

  // Made up from here: no analysis among these fixtures lacks its sample ID.
  const { sampleId: _id, ...withoutId } = whole;

  it('is the paper and the name without an ID', () => {
    const key = sampleKey(withoutId);
    expect(key.keyedBy).toBe('paper_and_name');
    expect(sampleKey({ ...withoutId, analysisId: 'a2' })).toEqual(key);
    expect(sampleKey({ ...withoutId, sampleName: ' 15555 ' })).toEqual(key);
    expect(sampleKey({ ...withoutId, citationNumber: 91 }).key).not.toBe(key.key);
    expect(sampleKey({ ...withoutId, sampleName: '15556' }).key).not.toBe(key.key);
  });

  it('is the analysis itself without a name or a paper', () => {
    const { sampleName: _name, ...withoutName } = withoutId;
    const { citationNumber: _paper, ...withoutPaper } = withoutId;
    for (const less of [withoutName, withoutPaper, { ...withoutId, sampleName: ' ' }]) {
      const key = sampleKey(less);
      expect(key.keyedBy).toBe('analysis');
      expect(sampleKey({ ...less, analysisId: 'a2' }).key).not.toBe(key.key);
    }
  });

  it('never meets that of the other database', () => {
    expect(sampleKey({ ...whole, database: 'petdb' }).key).not.toBe(sampleKey(whole).key);
  });
});
