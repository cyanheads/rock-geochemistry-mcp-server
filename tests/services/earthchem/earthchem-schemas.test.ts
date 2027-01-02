/**
 * @fileoverview How recorded API entries are read: which fields come out, and that null, blank, and
 * missing all mean "not recorded".
 * @module tests/services/earthchem/earthchem-schemas
 */

import { describe, expect, it } from 'vitest';
import {
  analysisRecordSchema,
  astromatLookupEntrySchema,
  citationRowSchema,
  envelopeSchema,
  locationEntrySchema,
  methodRowSchema,
  petdbLookupEntrySchema,
  sampleRecordSchema,
  toVocabularyEntries,
  vocabularyEntrySchema,
} from '@/services/earthchem/earthchem-schemas.js';
import { recorded, recordedEntry } from '../../helpers/recorded.js';

const SEARCHES = [
  'astromat-search-apollo-15555-whole-rock',
  'astromat-search-lunar-1971',
  'astromat-search-mineral-olivine',
  'astromat-search-rock-ci',
  'petdb-search-deviations',
  'petdb-search-inclusion',
  'petdb-search-mineral-olivine',
  'petdb-search-ratios-kimberlite',
  'petdb-search-rock-no-doi',
  'petdb-search-rock-two-variables',
];

describe('an analysis', () => {
  it.each(SEARCHES)('reads every recorded one in %s with all its values', (name) => {
    for (const raw of recorded(name).data) {
      const analysis = analysisRecordSchema.parse(raw);
      expect(analysis.batchId).toBe(raw.batchId);
      expect(analysis.variables).toHaveLength((raw.variables as unknown[]).length);
    }
  });

  it('reads the fields of a recorded PetDB analysis', () => {
    const analysis = analysisRecordSchema.parse(recordedEntry('petdb-search-rock-two-variables'));
    expect(analysis).toMatchObject({
      batchId: '009f63ac6398990162d702a10c191d58',
      analysisActionDescription: 'Cameca SX-100',
      laboratory: 'UNIVERSITY OF CALIFORNIA - DAVIS',
      methodCode: 'EMP',
      analysisType: 'Rock Analysis',
      analyzedMaterialName: 'GLASS',
      calcAvg: 'Cannot be averaged',
      citationCode: 'Portner, 2025',
      citationId: 'a6e8ad49045f0bef72fb92d7c4a97fed',
      citationIdentifiers: [
        {
          type: 'DOI',
          value: '10.1029/2025gc012229',
          link: 'https://doi.org/10.1029/2025gc012229',
        },
      ],
      citationNum: 5072,
      citationPublicationYear: 2025,
      dataSource: 'PetDB',
      rootParent: 'WFL2011-D519-PC72L',
      sampleExpedition: 'WFL2011',
      sampleGeoFeatures: [
        { type: 'OCEAN', name: 'PACIFIC' },
        { type: 'SEAMOUNT', name: 'AXIAL' },
        { type: 'SPREADING_CENTER', name: 'JUAN DE FUCA' },
      ],
      sampleGeologicSettings: ['Seamount'],
      // GeoJSON order: the longitude comes first.
      sampleGeometry: { longitude: -130, latitude: 45 },
      sampleId: '60dfcdacca68019d52acb3b2f77dcd29',
      sampleName: 'D519-PC72L 27 N',
      sampleTaxon: 'igneous:volcanic:clastic|TEPHRA',
    });
    expect(analysis.variables[0]).toMatchObject({
      variable: 'Al2O3',
      variableGroup: 'MAJ',
      // As text, so the zeros that the paper printed are kept.
      value: '15.00',
      valueMeas: 15,
      unit: 'wt%',
      displayValue: 15,
      displayUnit: 'wt%',
      methodCode: 'EMP',
      methodName: 'ELECTRON MICROPROBE',
      laboratory: 'UNIVERSITY OF CALIFORNIA - DAVIS',
      stdevType: '2S',
    });
  });

  it('reads the fields of a recorded Astromat analysis, which has no coordinates', () => {
    const analysis = analysisRecordSchema.parse(recordedEntry('astromat-search-lunar-1971'));
    expect(analysis).toMatchObject({
      batchId: '11071-3942-R-8',
      analyzedMaterialName: 'WHOLE ROCK',
      citationCode: 'WÄNKE,1971',
      citationIdentifiers: [{ type: 'BIBCODE', value: '1971LPSC....2.1187W' }],
      sampleExpedition: 'APOLLO 12',
      sampleTaxon: 'LUNAR:BASALT:OLIVINE BASALT',
    });
    expect(analysis.sampleGeometry).toBeUndefined();
    expect(analysis.sampleGeologicSettings).toEqual([]);
    expect(analysis.variables[1]).toMatchObject({
      analysisActionDescription: 'INAA and/or RNAA',
      variable: 'Pd',
      value: '3',
      unit: 'ppb',
      displayValue: 0.003,
      displayUnit: 'ppm',
    });
  });

  it('drops the placeholder that PetDB fills sampleCollection with', () => {
    const raw = recordedEntry('petdb-search-rock-no-doi');
    expect(raw.sampleCollection).toBe('Test');
    expect(JSON.stringify(analysisRecordSchema.parse(raw))).not.toContain('"Test"');
  });

  it('has no identifiers when the paper has none on record', () => {
    const raw = recordedEntry('petdb-search-rock-no-doi');
    expect(raw.citationIdentifiers).toBeNull();
    expect(analysisRecordSchema.parse(raw).citationIdentifiers).toEqual([]);
  });

  const TEXTS = [
    'analysisActionDescription',
    'analysisComment',
    'analysisType',
    'analyzedMaterialName',
    'calcAvg',
    'citationCode',
    'citationId',
    'citationTitle',
    'dataSource',
    'grain',
    'heated',
    'hostMineral',
    'inclusionMineral',
    'inclusionSize',
    'inclusionType',
    'laboratory',
    'methodCode',
    'mineralName',
    'mineralSize',
    'numberOfReplicates',
    'rimCore',
    'rootParent',
    'sampleComment',
    'sampleExpedition',
    'sampleGeologicAgeAge',
    'sampleId',
    'sampleName',
    'sampleRockTexture',
    'sampleTaxon',
    'spotId',
    'temperature',
    'tephraName',
    'tephraVolcanoNumber',
    'tephraVolcanoSource',
    'citationNum',
    'citationPublicationYear',
    'sampleGeometry',
  ] as const;

  /** Made up: no recorded analysis lacks every field at once. */
  const bare = { batchId: 'x', variables: [] };

  it('needs only its ID and its list of values', () => {
    const analysis = analysisRecordSchema.parse(bare);
    for (const field of TEXTS) expect(analysis[field]).toBeUndefined();
    expect(analysis.sampleGeoFeatures).toEqual([]);
    expect(analysis.sampleGeologicSettings).toEqual([]);
    expect(analysis.citationIdentifiers).toEqual([]);
  });

  it('reads null like a missing field, in every field', () => {
    const nulls = Object.fromEntries(
      [...TEXTS, 'sampleGeoFeatures', 'sampleGeologicSettings', 'citationIdentifiers'].map(
        (field) => [field, null],
      ),
    );
    expect(analysisRecordSchema.parse({ ...nulls, ...bare })).toEqual(
      analysisRecordSchema.parse(bare),
    );
  });

  it.each(['', ' ', '\t\n', '\u00a0'])('reads %j like a missing field', (blank) => {
    const blanks = Object.fromEntries(
      TEXTS.filter((field) => field !== 'sampleGeometry').map((field) => [field, blank]),
    );
    expect(analysisRecordSchema.parse({ ...blanks, ...bare })).toEqual(
      analysisRecordSchema.parse(bare),
    );
  });

  it('keeps the outer spaces of text that has some', () => {
    const { sampleName } = analysisRecordSchema.parse({ ...bare, sampleName: ' A-1 ' });
    expect(sampleName).toBe(' A-1 ');
  });

  it('reads a number where text is expected, and text where a number is', () => {
    // Made up: Astromat names a year both ways, and other fields could follow.
    const analysis = analysisRecordSchema.parse({
      ...bare,
      sampleName: 15555,
      citationNum: '691',
      citationPublicationYear: '1971',
    });
    expect(analysis.sampleName).toBe('15555');
    expect(analysis.citationNum).toBe(691);
    expect(analysis.citationPublicationYear).toBe(1971);
  });

  it('reads heating, temperature, grain, rimCore, and size from PetDB and Astromat records', () => {
    const petdbInclusion = analysisRecordSchema.parse({
      ...bare,
      heated: 'YES',
      temperature: '35 DEGREES CELSIUS',
      inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
      spotId: 'XL 16 MI 1',
    });
    expect(petdbInclusion).toMatchObject({
      heated: 'YES',
      temperature: '35 DEGREES CELSIUS',
      inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
      spotId: 'XL 16 MI 1',
    });

    const astromatInclusion = analysisRecordSchema.parse({
      ...bare,
      heated: 'No',
      temperature: 1285,
      rimCore: 'Rim',
      inclusionSize: '21 diameter(µm)',
    });
    expect(astromatInclusion).toMatchObject({
      heated: 'No',
      temperature: '1285',
      rimCore: 'Rim',
      inclusionSize: '21 diameter(µm)',
    });

    const mineral = analysisRecordSchema.parse({
      ...bare,
      grain: 'PC',
      rimCore: 'Core',
      mineralSize: '0.4-2.0 mm',
    });
    expect(mineral).toMatchObject({
      grain: 'PC',
      rimCore: 'Core',
      mineralSize: '0.4-2.0 mm',
    });
  });

  it('reads sampleComment, tephraName, tephraVolcanoSource, and tephraVolcanoNumber from PetDB records (#41)', () => {
    const ear = recorded('petdb-search-ear-tephra').data.map((raw) =>
      analysisRecordSchema.parse(raw),
    );
    expect(ear[0]).toMatchObject({
      sampleName: 'MER108C',
      sampleComment: 'PUMICE #3',
      tephraName: 'PUMICE #3',
      tephraVolcanoSource: 'BOSET-BERICHA',
      tephraVolcanoNumber: '221210',
    });
    expect(ear[1]).toMatchObject({
      sampleName: 'MER010E',
      sampleComment: 'NA (#3)',
      tephraName: 'NA (#3)',
      tephraVolcanoSource: 'CORBETTI',
      tephraVolcanoNumber: '221290',
    });
    expect(ear[2]).toMatchObject({
      sampleName: 'WH_160210',
      tephraVolcanoSource: 'ALUTO',
      tephraVolcanoNumber: '221270',
    });
    expect(ear[2]?.sampleComment).toBeUndefined();
    expect(ear[2]?.tephraName).toBeUndefined();

    const harz = analysisRecordSchema.parse(recordedEntry('petdb-search-harzburgite-oman'));
    expect(harz.sampleComment).toBe('PARTIALLY SERPENTINIZED HARZBURGITE');
    expect(harz.tephraName).toBeUndefined();

    // Numeric volcano number coerces to text via optionalText.
    const numeric = analysisRecordSchema.parse({ ...bare, tephraVolcanoNumber: 221270 });
    expect(numeric.tephraVolcanoNumber).toBe('221270');

    // Astromat records omit all four fields.
    const astromat = analysisRecordSchema.parse(
      recordedEntry('astromat-search-apollo-15555-whole-rock'),
    );
    expect(astromat.sampleComment).toBeUndefined();
    expect(astromat.tephraName).toBeUndefined();
    expect(astromat.tephraVolcanoSource).toBeUndefined();
    expect(astromat.tephraVolcanoNumber).toBeUndefined();
  });

  it('reads a zero as a number, never as missing', () => {
    const { variables } = analysisRecordSchema.parse({
      batchId: 'x',
      variables: [{ variable: 'Ni', value: '0', valueMeas: 0, displayValue: 0 }],
    });
    expect(variables[0]).toMatchObject({ value: '0', valueMeas: 0, displayValue: 0 });
  });

  it.each([
    ['no coordinates', { type: 'point' }],
    ['null for coordinates', { coordinates: null }],
    ['an empty list', { coordinates: [] }],
    ['one coordinate', { coordinates: [-130] }],
    ['a coordinate that is null', { coordinates: [-130, null] }],
    ['a coordinate that is blank', { coordinates: ['', 45] }],
  ])('has no position with %s', (_name, sampleGeometry) => {
    expect(analysisRecordSchema.parse({ ...bare, sampleGeometry }).sampleGeometry).toBeUndefined();
  });

  it('has a position on the equator and the prime meridian', () => {
    const { sampleGeometry } = analysisRecordSchema.parse({
      ...bare,
      sampleGeometry: { coordinates: [0, 0] },
    });
    expect(sampleGeometry).toEqual({ longitude: 0, latitude: 0 });
  });

  it('leaves out features, settings, and identifiers without a name', () => {
    const analysis = analysisRecordSchema.parse({
      ...bare,
      sampleGeoFeatures: [{ name: null, type: 'OCEAN' }, { name: 'AXIAL' }, { name: ' ' }],
      sampleGeologicSettings: [null, 'Seamount', ''],
      citationIdentifiers: [{ identifierType: 'DOI', identifier: '' }],
    });
    expect(analysis.sampleGeoFeatures).toEqual([{ name: 'AXIAL', type: undefined }]);
    expect(analysis.sampleGeologicSettings).toEqual(['Seamount']);
    expect(analysis.citationIdentifiers).toEqual([]);
  });

  it.each([
    ['no ID', { variables: [] }],
    ['a null ID', { batchId: null, variables: [] }],
    ['a blank ID', { batchId: ' ', variables: [] }],
    ['no values', { batchId: 'x' }],
    ['null values', { batchId: 'x', variables: null }],
  ])('is rejected with %s', (_name, raw) => {
    expect(analysisRecordSchema.safeParse(raw).success).toBe(false);
  });
});

describe('a vocabulary entry', () => {
  const readList = (list: readonly unknown[]) =>
    toVocabularyEntries(list, (entries) =>
      entries.map((entry) => vocabularyEntrySchema.parse(entry)),
    );
  const read = (name: string) => readList(recorded(name).data);

  it('keeps every level of a nested one', () => {
    const igneous = read('petdb-vocabularies-taxons').find(({ name }) => name === 'igneous');
    const volcanic = igneous?.children?.find(({ name }) => name === 'volcanic');
    const mafic = volcanic?.children?.find(({ name }) => name === 'mafic');
    expect([igneous?.values, volcanic?.values, mafic?.values]).toEqual([
      5_858_517, 3_887_874, 2_648_423,
    ]);
    expect(mafic?.children).toEqual([{ name: 'BASALT', values: 2_255_850 }]);
  });

  it('tells a parent without children from a leaf', () => {
    const carbonaceous = read('astromat-vocabularies-taxons')
      .find(({ name }) => name === 'METEORITE')
      ?.children?.find(({ name }) => name === 'Chondrite (Carbonaceous)');
    expect(carbonaceous?.children?.find(({ name }) => name === 'CI')).toEqual({
      name: 'CI',
      values: 16_722,
      children: [],
    });
    expect(read('petdb-vocabularies-expeditions')[0]).toEqual({ name: 'A112-25', values: 2_836 });
  });

  it('reads a year, which is named by a number', () => {
    // Made up in the form of the publicationYears vocabulary.
    expect(readList([{ name: 1971, docCount: 12 }])).toEqual([{ name: '1971', values: 12 }]);
  });

  it.each([null, '', '  ', undefined])('is left out when its name is %j', (name) => {
    const raw = {
      name: 'rock',
      docCount: 10,
      subValues: [
        { name, docCount: 4 },
        { name: 'GLASS', docCount: 6 },
      ],
    };
    expect(readList([raw])).toEqual([
      // Its values stay in the count of the parent.
      { name: 'rock', values: 10, children: [{ name: 'GLASS', values: 6 }] },
    ]);
  });
});

describe('a sample record', () => {
  it('reads the recorded PetDB one', () => {
    const sample = sampleRecordSchema.parse(recordedEntry('petdb-samples-profile'));
    expect(sample).toMatchObject({
      sampleId: '827e245c199e5ca0723cddf1c7ce9982',
      rootParent: 'WFL2011-D516-PC75L',
      sampleGeometry: { longitude: -129.957603, latitude: 45.991971 },
      sampleNames: [{ sampleName: 'D516-PC75L 9.5 A', citationCode: 'Portner, 2025' }],
      sampleTaxons: [
        { name: 'TEPHRA', type: 'igneous:volcanic:clastic', citationCode: 'Portner, 2025' },
      ],
      sampleIdentifiers: [],
    });
    expect(sample.sampleElevationMin).toBeUndefined();
    expect(sample.sampleComment).toBeUndefined();
  });

  it('reads the recorded Astromat one, which has identifiers and no list of names', () => {
    const sample = sampleRecordSchema.parse(recordedEntry('astromat-samples-profile'));
    expect(sample.sampleIdentifiers.map(({ type, value }) => [type, value])).toEqual([
      ['JSC-LUNAR', '15555'],
      ['DPSC', '15555'],
    ]);
    expect(sample.sampleNames).toEqual([]);
    expect(sample.sampleTaxons).toEqual([
      { name: 'OLIVINE BASALT', type: 'LUNAR:BASALT', citationCode: undefined },
    ]);
  });

  it('keeps an elevation of zero and one below the sea', () => {
    const sample = sampleRecordSchema.parse({
      sampleId: 'x',
      sampleElevationMax: 0,
      sampleElevationMin: -2_500,
    });
    expect(sample).toMatchObject({ sampleElevationMax: 0, sampleElevationMin: -2_500 });
  });

  it('reads tephra fields on recorded PetDB sample profiles and omits them on Astromat (#41)', () => {
    const mer = sampleRecordSchema.parse(recordedEntry('petdb-samples-profile-mer108c'));
    expect(mer).toMatchObject({
      sampleId: '046a6204f43432f0f7869ac1eab012d9',
      sampleComment: 'PUMICE #3',
      tephraName: 'PUMICE #3',
      tephraVolcanoSource: 'BOSET-BERICHA',
      tephraVolcanoNumber: '221210',
    });
    const suswa = sampleRecordSchema.parse(recordedEntry('petdb-samples-profile-suswa'));
    expect(suswa).toMatchObject({
      sampleComment: 'RING TRENCH GROUP',
      tephraVolcanoSource: 'SUSWA',
      tephraVolcanoNumber: '222110',
    });
    expect(suswa.tephraName).toBeUndefined();

    const numeric = sampleRecordSchema.parse({ sampleId: 'x', tephraVolcanoNumber: 221270 });
    expect(numeric.tephraVolcanoNumber).toBe('221270');

    const apollo = sampleRecordSchema.parse(recordedEntry('astromat-samples-profile'));
    expect(apollo.sampleComment).toBeUndefined();
    expect(apollo.tephraName).toBeUndefined();
    expect(apollo.tephraVolcanoSource).toBeUndefined();
    expect(apollo.tephraVolcanoNumber).toBeUndefined();
  });
});

describe('a lookup entry', () => {
  it('gathers the names and the parent that PetDB nests', () => {
    // Made up from the recorded shape: one sample under two names, the first without a parent.
    const entry = petdbLookupEntrySchema.parse({
      name: 'A-1',
      docCount: 7,
      sampleId: 'x',
      samples: [
        { sampleName: 'A-1', rootParent: null },
        { sampleName: 'A 1 GLASS', rootParent: 'DREDGE 4' },
        { sampleName: null, rootParent: 'DREDGE 4' },
      ],
    });
    expect(entry).toEqual({
      sampleId: 'x',
      names: ['A-1', 'A 1 GLASS'],
      parent: 'DREDGE 4',
      values: 7,
    });
  });

  it('gives one name when both of Astromat’s are the same', () => {
    const entry = astromatLookupEntrySchema.parse({
      name: '15555',
      sampleName: '15555',
      docCount: 1,
      sampleId: 'x',
    });
    expect(entry).toEqual({ sampleId: 'x', names: ['15555'], values: 1 });
  });
});

describe('the other lists', () => {
  it('puts the authors of a paper in the order of the paper', () => {
    // PetDB lists them as 4, 3, 1, 2.
    const row = citationRowSchema.parse(recordedEntry('petdb-citations-rows'));
    expect(row.citationAuthors.map(({ familyName }) => familyName)).toEqual([
      'Clague',
      'Frey',
      'Thompson',
      'Rindge',
    ]);
    expect(row.methods).toEqual([{ methodCode: 'EMP', methodName: 'ELECTRON MICROPROBE' }]);
  });

  it.each(['petdb-citations-rows', 'astromat-citations-rows'])('reads every row of %s', (name) => {
    for (const raw of recorded(name).data) {
      expect(citationRowSchema.parse(raw)).toMatchObject({
        citationId: raw.citationId,
        citationNum: raw.citationNum,
      });
    }
  });

  it('puts an author without a place in the order last', () => {
    const row = citationRowSchema.parse({
      citationId: 'x',
      citationNum: 1,
      citationAuthors: [{ familyName: 'Unnumbered' }, { familyName: 'First', sequence: 1 }],
    });
    expect(row.citationAuthors.map(({ familyName }) => familyName)).toEqual([
      'First',
      'Unnumbered',
    ]);
  });

  it('reads method notes, a blank comment as none', () => {
    const note = methodRowSchema.parse(recordedEntry('astromat-citations-methods'));
    expect(note).toMatchObject({
      methodCode: 'EMP',
      analysisActionDescription: 'MICROPROBE DETERMINATIONS ON NONFLUX FUSED GLASSES',
    });
    expect(note.analysisComment).toBeUndefined();
  });

  it('reads every parent of the recorded location listing', () => {
    for (const raw of recorded('petdb-locations-samples-axial').data) {
      const parent = locationEntrySchema.parse(raw);
      expect(parent.samples).toHaveLength(raw.sampleCount as number);
    }
  });

  it('reads the envelope of an empty search, whose next key is null', () => {
    expect(envelopeSchema.parse(recorded('petdb-search-empty'))).toMatchObject({
      count: 0,
      data: [],
      afterKey: null,
    });
  });
});
