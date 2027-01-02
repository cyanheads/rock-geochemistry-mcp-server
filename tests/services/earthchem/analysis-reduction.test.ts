/**
 * @fileoverview One recorded analysis as the server keeps it: every field of a record on each
 * database, the ways a field can be missing, and the cut to the requested variables.
 * `measurements/recorded-analyses.test.ts` covers the reprints of a whole recorded sample.
 * @module tests/services/earthchem/analysis-reduction
 */

import { describe, expect, it } from 'vitest';
import {
  finishScan,
  reduceRecord,
  requestedValues,
} from '@/services/earthchem/analysis-reduction.js';
import { analysisRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import type { DatabaseId, ReducedAnalysis } from '@/services/types.js';
import { catalogVariables } from '@/services/vocabulary/variable-catalog.js';
import { analysis, measurement, variable } from '../../helpers/builders.js';
import { type RawRecord, rawRecords, rawValue } from '../../helpers/fake-database.js';
import { startOtherWork } from '../../helpers/other-work.js';
import { recorded } from '../../helpers/recorded.js';
import { recordedVocabulary } from '../../helpers/vocabularies.js';

const namers = {
  petdb: catalogVariables(recordedVocabulary('petdb-vocabularies-variables-whole').nodes).nameOf,
  astromat: catalogVariables(recordedVocabulary('astromat-vocabularies-variables-some').nodes)
    .nameOf,
};

function reduce(raw: RawRecord, database: DatabaseId = 'petdb'): ReducedAnalysis {
  return reduceRecord(analysisRecordSchema.parse(raw), database, namers[database]);
}

/** A recorded entry by its analysis ID, in a copy that a test may change. */
function entry(fixture: string, analysisId: string): RawRecord {
  const found = recorded(fixture).data.find(({ batchId }) => batchId === analysisId);
  if (!found) throw new Error(`${fixture} has no analysis ${analysisId}.`);
  return found;
}

const melt = () => entry('petdb-search-inclusion', '1fc2a82bd2d0e144003e127a3c1c9398');
const averaged = () => entry('astromat-search-apollo-15555-whole-rock', '52931-10998-R-27');

describe('every field of a recorded analysis', () => {
  it('decodes display comments and sample entities once without changing raw average detection or IDs', () => {
    const raw = {
      batchId: 'A&amp;B',
      sampleName: 'X&gt;Y <SUB>2</SUB> &amp;lt; {o}',
      analysisComment: 'Pooled &gt;1000 μm\r\n   p<2.2 &amp;gt; m&#101;an of 2',
      variables: [],
    };
    const record = reduce(raw, 'astromat');
    expect(record.analysisId).toBe('A&amp;B');
    expect(record.sample.name).toBe('X>Y <SUB>2</SUB> &lt; {o}');
    expect(record.comment).toBe('Pooled >1000 μm\r\n   p<2.2 &gt; mean of 2');
    expect(record.isAverage).toBeUndefined();
  });

  it('decodes recorded Astromat sample entities and vocabulary-aligned sample fields (#42)', () => {
    const recorded24149 = reduce(
      entry('astromat-search-entities-24149-65500', '112113-44-R-9'),
      'astromat',
    );
    expect(recorded24149.sample.name).toBe('24149#<20UM');
    expect(recorded24149.sample.parent).toBe('24149');

    const recorded65500Gt = reduce(
      entry('astromat-search-entities-24149-65500', '75228-141-R-2'),
      'astromat',
    );
    expect(recorded65500Gt.sample.name).toBe('65500,4#>150UM');

    const recorded65500Lt = reduce(
      entry('astromat-search-entities-24149-65500', '75228-141-R-6'),
      'astromat',
    );
    expect(recorded65500Lt.sample.name).toBe('65500,4#<20UM');

    const synthetic = reduce(
      {
        batchId: 'entity-1',
        citationNum: 42,
        rootParent: 'DRAKE&CURTIS1987 &AMP; SPLIT',
        sampleExpedition: 'LEG &LT;5&GT;',
        sampleGeoFeatures: [
          { name: 'RIDGE &AMP; ARC', type: 'VOLCANIC&nbsp;ARC' },
          { name: '&nbsp;', type: 'OCEAN' },
        ],
        sampleGeologicSettings: ['BACK&AMP;ARC', '&nbsp;'],
        sampleName: '24149#&LT;20UM',
        sampleTaxon: 'LUNAR:Soil: &LT;1 MM|SPLIT &GT;150&#956;m',
        variables: [],
      },
      'astromat',
    );
    expect(synthetic.sample).toMatchObject({
      expedition: 'LEG <5>',
      features: [{ name: 'RIDGE & ARC', type: 'VOLCANIC ARC' }],
      key: 'astromat:paper:42:24149#<20UM',
      keyedBy: 'paper_and_name',
      name: '24149#<20UM',
      parent: 'DRAKE&CURTIS1987 & SPLIT',
      tectonicSettings: ['BACK&ARC'],
      typePath: ['LUNAR', 'Soil', '<1 MM', 'SPLIT >150μm'],
    });
    // Entity-only whitespace expedition or sample name becomes absent.
    const blankAfterDecode = reduce({
      batchId: 'blank-entity',
      sampleExpedition: '&nbsp;UNKNOWN&nbsp;',
      sampleName: '&nbsp;',
      rootParent: '&nbsp;',
      variables: [],
    });
    expect(blankAfterDecode.sample.name).toBeUndefined();
    expect(blankAfterDecode.sample.parent).toBeUndefined();
    expect(blankAfterDecode.sample.expedition).toBeUndefined();
  });

  it('extracts and decodes sampleComment, tephra, volcano, and volcanoNumber on PetDB and omits them on Astromat (#41)', () => {
    const ear = recorded('petdb-search-ear-tephra').data.map((raw) => reduce(raw));
    expect(ear[0]?.sample).toMatchObject({
      name: 'MER108C',
      sampleComment: 'PUMICE #3',
      tephra: 'PUMICE #3',
      volcano: 'BOSET-BERICHA',
      volcanoNumber: '221210',
    });
    // Real tephra name "NA (#3)" is not dropped as a placeholder.
    expect(ear[1]?.sample).toMatchObject({
      name: 'MER010E',
      sampleComment: 'NA (#3)',
      tephra: 'NA (#3)',
      volcano: 'CORBETTI',
      volcanoNumber: '221290',
    });
    expect(ear[2]?.sample).toMatchObject({
      name: 'WH_160210',
      volcano: 'ALUTO',
      volcanoNumber: '221270',
    });
    expect(ear[2]?.sample).not.toHaveProperty('sampleComment');
    expect(ear[2]?.sample).not.toHaveProperty('tephra');

    const harz = recorded('petdb-search-harzburgite-oman').data.map((raw) => reduce(raw));
    expect(harz[0]?.sample.sampleComment).toBe('PARTIALLY SERPENTINIZED HARZBURGITE');
    expect(harz[1]?.sample.sampleComment).toBe('HOST IS ALKALINE & APHANITIC');

    // Recorded PetDB fixture carrying NG'EJU TUFF.
    const tuff = reduce(entry('petdb-search-names-13-2', '4580f314c283c7b073dc5a959a8aeff0'));
    expect(tuff.sample.sampleComment).toBe("NG'EJU TUFF");
    expect(tuff.sample.tephra).toBe("NG'EJU TUFF");

    // Markup decoding on sampleComment preserves <1, bare &, and line breaks; entities decode once;
    // placeholders and empty tags drop cleanly on all four fields.
    const decoded = reduce({
      batchId: 's41-markup',
      sampleComment: 'COLLECTED <1 HR &amp; FRESH\n  SiO<SUB>2</SUB> &amp;gt; 50%',
      tephraName: ' NG&#39;EJU &AMP; TUFF ',
      tephraVolcanoSource: ' BOSET &AMP; BERICHA ',
      tephraVolcanoNumber: ' 221210 ',
      variables: [],
    });
    expect(decoded.sample).toMatchObject({
      sampleComment: 'COLLECTED <1 HR & FRESH\n  SiO2 &gt; 50%',
      tephra: "NG'EJU & TUFF",
      volcano: 'BOSET & BERICHA',
      volcanoNumber: '221210',
    });

    for (const placeholder of ['UNKNOWN', 'N/A', 'not given', 'nr', '&nbsp;N/A&nbsp;']) {
      const dropped = reduce({
        batchId: `ph-${placeholder}`,
        sampleComment: placeholder,
        tephraName: placeholder,
        tephraVolcanoSource: placeholder,
        tephraVolcanoNumber: placeholder,
        variables: [],
      });
      expect(dropped.sample).not.toHaveProperty('sampleComment');
      expect(dropped.sample).not.toHaveProperty('tephra');
      expect(dropped.sample).not.toHaveProperty('volcano');
      expect(dropped.sample).not.toHaveProperty('volcanoNumber');
    }
    expect(
      reduce({ batchId: 'empty-tag', sampleComment: '<sub></sub>', variables: [] }).sample,
    ).not.toHaveProperty('sampleComment');

    const astromat = reduce(averaged(), 'astromat');
    expect(astromat.sample).not.toHaveProperty('sampleComment');
    expect(astromat.sample).not.toHaveProperty('tephra');
    expect(astromat.sample).not.toHaveProperty('volcano');
    expect(astromat.sample).not.toHaveProperty('volcanoNumber');
  });

  it('limits PetDB record notes to the same method and laboratory assignment', () => {
    const raw = {
      batchId: 'MHL',
      laboratory: 'UNKNOWN',
      methodCode: 'EMP',
      analysisActionDescription: 'Corrected &gt; 3',
      variables: [
        { ...rawValue('MgO', 7.53), methodCode: 'EMP', laboratory: 'UNKNOWN' },
        { ...rawValue('MgO', 7.08), methodCode: 'EMP', laboratory: 'MANCHESTER UNIVERSITY' },
        { ...rawValue('MgO', 7.9), methodCode: 'SIMS' },
      ],
    };
    const notes = (record: RawRecord) => reduce(record).measurements.map((m) => m.methodNote);
    expect(notes(raw)).toEqual(['Corrected > 3', undefined, undefined]);
    expect(notes({ ...raw, laboratory: 'MANCHESTER UNIVERSITY' })).toEqual([
      undefined,
      'Corrected > 3',
      undefined,
    ]);
    expect(notes({ ...raw, methodCode: 'UNKNOWN', variables: [rawValue('MgO', 1)] })).toEqual([
      undefined,
    ]);
  });

  it('retains distinct notes of equal Astromat repeats without copying record notes', async () => {
    const raw = {
      batchId: 'one',
      methodCode: 'EMP',
      analysisActionDescription: 'record only',
      variables: [
        { ...rawValue('FeO', 16.2), methodCode: 'INAA', analysisActionDescription: 'a\\ b' },
        { ...rawValue('FeO', 16.2), methodCode: 'EMP', analysisActionDescription: 'c &amp; d' },
        { ...rawValue('FeO', 16.2), methodCode: 'EMP', analysisActionDescription: 'a b' },
        { ...rawValue('FeO', 16.3), methodCode: 'EMP', analysisActionDescription: 'N/A' },
        { ...rawValue('MgO', 8), methodCode: 'EMP' },
      ],
    };
    const record = reduce(raw, 'astromat');
    const [scan] = await finishScan([record], [], namers.astromat);
    expect(scan?.measurements.map(({ methodNote }) => methodNote)).toEqual([
      'a b | c & d',
      undefined,
      undefined,
    ]);
    expect(scan?.measurements[0]?.method).toBe('INAA');
    expect(record.measurements.map(({ methodNote }) => methodNote)).toEqual([
      'a b',
      'c & d',
      'a b',
      undefined,
      undefined,
    ]);
  });

  it('on PetDB, of a melt inclusion', () => {
    const { measurements, ...rest } = reduce(melt());
    expect(rest).toEqual({
      analysisId: '1fc2a82bd2d0e144003e127a3c1c9398',
      database: 'petdb',
      dataSource: 'PetDB',
      isAverage: false,
      material: { kind: 'inclusion', type: 'GLASS', hostMineral: 'OL' },
      recordedMaterial: 'INCLUSION',
      substance: 'GLASS inclusion in OL',
      spot: 'MT9-25-1',
      valueCount: 40,
      publication: {
        citationNumber: 3_894,
        citationId: '5c8e07660e3000f141dda8b83107ed6e',
        code: 'MILLER, 2019',
        doi: '10.1016/j.epsl.2019.07.002',
        title: 'ESTIMATING THE CARBON CONTENT OF THE DEEP MANTLE WITH ICELANDIC MELT INCLUSIONS',
        year: 2_019,
      },
      sample: {
        id: '7160ff3162c968e41703de4e8bbdc1a1',
        key: 'petdb:7160ff3162c968e41703de4e8bbdc1a1',
        keyedBy: 'id',
        name: 'MT9-25',
        parent: 'MIDFELL',
        longitude: -21.0477,
        latitude: 64.1801,
        typePath: ['igneous', 'volcanic', 'mafic', 'BASALT'],
        features: [
          { name: 'ATLANTIC', type: 'OCEAN' },
          { name: 'ICELAND', type: 'OCEAN_ISLAND' },
          { name: 'ICELAND', type: 'COUNTRY' },
        ],
        tectonicSettings: ['SPREADING CENTER'],
      },
    });
    expect(measurements).toHaveLength(40);
  });

  it('on Astromat, of a rock that is an average of two', () => {
    const { measurements, ...rest } = reduce(averaged(), 'astromat');
    expect(rest).toEqual({
      analysisId: '52931-10998-R-27',
      comment: 'Low-Ti',
      database: 'astromat',
      dataSource: 'Astromat',
      isAverage: true,
      material: { kind: 'whole_rock' },
      recordedMaterial: 'WHOLE ROCK',
      replicates: '2',
      substance: 'rock',
      valueCount: 3,
      publication: {
        citationNumber: 7_510,
        citationId: '3a8767ec52192613adebf15faa5a6080',
        code: 'SOSSI,2018',
        doi: '10.1073/pnas.1809060115',
        title:
          'Volatile loss following cooling and accretion of the Moon revealed by chromium isotopes',
        year: 2_018,
      },
      sample: {
        id: 'QNKEkXQBpybrwNsBFdy-',
        key: 'astromat:QNKEkXQBpybrwNsBFdy-',
        keyedBy: 'id',
        name: '15555',
        parent: '15555',
        expedition: 'APOLLO 15',
        typePath: ['LUNAR', 'BASALT', 'OLIVINE BASALT'],
        features: [{ name: 'HADLEY RILLE', type: 'LANDING SITE NAME' }],
        tectonicSettings: [],
      },
    });
    const laboratory = 'INSTITUT DE PHYSIQUE DU GLOBE';
    const method = 'MC-ICP-MS';
    const methodName = 'MULTICOLLECTOR INDUCTIVELY COUPLED PLASMA MASS SPECTROMETRY';
    expect(measurements).toEqual([
      {
        code: 'MgO',
        group: 'MAJ',
        variable: 'MgO',
        value: 11.1,
        unit: 'wt%',
        reportedValue: '11.10',
        reportedUnit: 'wt%',
        laboratory,
        method,
        methodName,
        methodNote: 'Thermo Scientific Neptune Plus',
      },
      {
        code: 'DELTA_Cr53',
        group: 'IS',
        variable: 'DELTA_Cr53',
        value: -0.238,
        unit: 'per mil',
        reportedValue: '-0.238',
        reportedUnit: 'per mil',
        deviation: '0.004',
        deviationType: '2S',
        laboratory,
        method,
        methodName,
        methodNote: 'Thermo Scientific Neptune Plus',
      },
      {
        code: 'Cr',
        group: 'TE',
        variable: 'Cr',
        value: 4_290,
        unit: 'ppm',
        reportedValue: '4290',
        reportedUnit: 'ppm',
        laboratory,
        method,
        methodName,
        methodNote: 'Thermo Scientific Neptune Plus',
      },
    ]);
  });

  it('that no recording here holds: age and texture', () => {
    // Made up: an age and a texture on a recorded analysis.
    const { sample } = reduce({
      ...melt(),
      sampleGeologicAgeAge: ' HOLOCENE ',
      sampleRockTexture: 'APHYRIC',
    });
    expect(sample).toMatchObject({ geologicAge: 'HOLOCENE', texture: 'APHYRIC' });
  });
});

/** A field of the raw record, the reduced field it fills, and what stands there without it. */
type FieldCase = readonly [
  field: string,
  read: (one: ReducedAnalysis) => unknown,
  filled: unknown,
  absent: unknown,
];

const FIELDS: readonly FieldCase[] = [
  ['analysisComment', (one) => one.comment, 'in a chondrule', undefined],
  ['analyzedMaterialName', (one) => one.recordedMaterial, 'WHOLE ROCK', undefined],
  ['calcAvg', (one) => one.isAverage, 'N', undefined],
  ['dataSource', (one) => one.dataSource, 'MetBase', undefined],
  ['grain', (one) => one.grain, 'PC', undefined],
  ['heated', (one) => one.heated, 'YES', undefined],
  ['inclusionSize', (one) => one.inclusionSize, '20-120 MICRONS', undefined],
  ['mineralSize', (one) => one.mineralSize, '0.4-2.0 mm', undefined],
  ['numberOfReplicates', (one) => one.replicates, '3', undefined],
  ['rimCore', (one) => one.rimCore, 'Core', undefined],
  ['spotId', (one) => one.spot, 'c2', undefined],
  ['temperature', (one) => one.temperature, '1250', undefined],
  ['rootParent', (one) => one.sample.parent, 'MIDFELL', undefined],
  ['sampleExpedition', (one) => one.sample.expedition, 'WFL2011', undefined],
  ['sampleGeologicAgeAge', (one) => one.sample.geologicAge, 'HOLOCENE', undefined],
  ['sampleId', (one) => one.sample.id, '7160ff3162c968e41703de4e8bbdc1a1', undefined],
  ['sampleName', (one) => one.sample.name, 'MT9-25', undefined],
  ['sampleRockTexture', (one) => one.sample.texture, 'APHYRIC', undefined],
  ['citationCode', (one) => one.publication?.code, 'MILLER, 2019', 'citation 3894'],
  ['citationId', (one) => one.publication?.citationId, '5c8e0766', undefined],
  ['citationTitle', (one) => one.publication?.title, 'A title', undefined],
  ['citationPublicationYear', (one) => one.publication?.year, 2_019, undefined],
  ['citationNum', (one) => one.publication?.citationNumber, 3_894, undefined],
];

const LISTS: readonly FieldCase[] = [
  ['sampleGeoFeatures', (one) => one.sample.features, [{ name: 'AXIAL' }], []],
  ['sampleGeologicSettings', (one) => one.sample.tectonicSettings, ['Seamount'], []],
  [
    'citationIdentifiers',
    (one) => one.publication?.doi,
    [{ identifier: '10.1016/x', identifierType: 'DOI' }],
    undefined,
  ],
  [
    'sampleGeometry',
    (one) => [one.sample.longitude, one.sample.latitude],
    { type: 'point', coordinates: [-21, 64] },
    [undefined, undefined],
  ],
];

const TYPE: FieldCase = ['sampleTaxon', (one) => one.sample.typePath, 'exotic|KIMBERLITE', []];

const FILLED: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ['calcAvg', false],
  ['heated', true],
  ['sampleGeoFeatures', [{ name: 'AXIAL' }]],
  ['citationIdentifiers', '10.1016/x'],
  ['sampleGeometry', [-21, 64]],
  ['sampleTaxon', ['exotic', 'KIMBERLITE']],
]);

const gone = (raw: RawRecord, field: string): RawRecord => {
  const { [field]: _, ...rest } = raw;
  return rest;
};

describe.each([
  ['petdb', melt],
  ['astromat', averaged],
] as const)('a field that is not recorded on %s', (database, record) => {
  /** The recorded analysis with nothing set that could stand in for the field. */
  const base = (): RawRecord => ({
    ...record(),
    analysisType: 'Rock Analysis',
    calcAvg: null,
    citationNum: 3_894,
    numberOfReplicates: null,
  });

  it.each([...FIELDS, TYPE])('is absent, never empty text: %s', (field, read, filled, absent) => {
    expect(read(reduce({ ...base(), [field]: filled }, database))).toEqual(
      FILLED.has(field) ? FILLED.get(field) : filled,
    );
    // PetDB writes null and "" for one field, Astromat leaves keys out. Any can occur on either.
    for (const nothing of [null, '', '  ']) {
      expect(read(reduce({ ...base(), [field]: nothing }, database))).toEqual(absent);
    }
    expect(read(reduce(gone(base(), field), database))).toEqual(absent);
  });

  it.each(LISTS)('is absent when its list or object is: %s', (field, read, filled, absent) => {
    expect(read(reduce({ ...base(), [field]: filled }, database))).toEqual(
      FILLED.has(field) ? FILLED.get(field) : filled,
    );
    expect(read(reduce({ ...base(), [field]: null }, database))).toEqual(absent);
    expect(read(reduce(gone(base(), field), database))).toEqual(absent);
  });

  it('leaves no key behind that holds undefined', () => {
    // Made up: a record with nothing but what is required.
    const bare = reduce({ batchId: 'x', variables: [] }, database);
    expect(Object.entries(bare).filter(([, value]) => value === undefined)).toEqual([]);
    expect(Object.entries(bare.sample).filter(([, value]) => value === undefined)).toEqual([]);
    expect(bare).toStrictEqual({
      analysisId: 'x',
      database,
      material: { kind: 'unrecorded' },
      measurements: [],
      substance: 'unspecified material',
      valueCount: 0,
      sample: {
        key: `${database}:analysis:x`,
        keyedBy: 'analysis',
        features: [],
        tectonicSettings: [],
        typePath: [],
      },
    });
  });
});

describe('coordinates', () => {
  it.each([
    ['one of them is null', { coordinates: [null, 64] }],
    ['there is one', { coordinates: [-21] }],
    ['there are none', { coordinates: [] }],
    ['they are blank text', { coordinates: ['', ''] }],
  ])('are both absent when %s', (_name, sampleGeometry) => {
    const { sample } = reduce({ ...melt(), sampleGeometry });
    expect(sample).not.toHaveProperty('latitude');
    expect(sample).not.toHaveProperty('longitude');
  });

  it('of zero are a place', () => {
    const { sample } = reduce({ ...melt(), sampleGeometry: { coordinates: [0, 0] } });
    expect(sample).toMatchObject({ latitude: 0, longitude: 0 });
  });
});

describe('a placeholder for nothing recorded', () => {
  it.each(['UNKNOWN', 'Unknown', 'N/A', 'not given', 'nr'])('%j is absent', (text) => {
    const raw = {
      ...melt(),
      grain: text,
      heated: text,
      inclusionSize: text,
      mineralSize: text,
      rimCore: text,
      sampleExpedition: text,
      spotId: text,
      temperature: text,
    };
    const value = { ...rawValue('MgO', 7), laboratory: text, methodCode: text };
    const one = reduce({ ...raw, variables: [value] });
    for (const field of [
      'grain',
      'heated',
      'inclusionSize',
      'mineralSize',
      'rimCore',
      'spot',
      'temperature',
    ]) {
      expect(one).not.toHaveProperty(field);
    }
    expect(one.sample).not.toHaveProperty('expedition');
    expect(one.measurements[0]).not.toHaveProperty('laboratory');
    expect(one.measurements[0]).not.toHaveProperty('method');
  });

  it('is on record: "nr" for the expedition, and "not given" for the spot', () => {
    const raw = entry('petdb-search-ratios-kimberlite', '2132856fd0e3312b44fa11a675c10b58');
    expect(raw).toMatchObject({ sampleExpedition: 'nr', spotId: 'not given' });
    const one = reduce(raw);
    expect(one).not.toHaveProperty('spot');
    expect(one.sample).not.toHaveProperty('expedition');
    expect(one.substance).toBe('RUTILE inclusion in DIA');
  });

  it('is a name where a name can be one', () => {
    // UNKNOWN is a sample type of its own in PetDB's vocabulary.
    const one = reduce({ ...melt(), sampleTaxon: 'exotic|UNKNOWN', sampleName: 'nr' });
    expect(one.sample).toMatchObject({ typePath: ['exotic', 'UNKNOWN'], name: 'nr' });
  });
});

describe('whether an analysis is an average', () => {
  it.each<[string | null, string | null, boolean | undefined]>([
    ['Y', null, true],
    ['It is averaged', null, true],
    ['N', null, false],
    ['Cannot be averaged', null, undefined],
    ['Not sure', null, undefined],
    [null, null, undefined],
    [null, '3', true],
    ['Cannot be averaged', '20', true],
    ['It is averaged', '2', true],
  ])('for the code %j with replicates %j is %j', (calcAvg, numberOfReplicates, expected) => {
    const one = reduce({ ...melt(), calcAvg, numberOfReplicates });
    expect(one.isAverage).toBe(expected);
    expect(Object.hasOwn(one, 'isAverage')).toBe(expected !== undefined);
  });

  it.each([
    ['sample name', { sampleName: 'ORGUEIL MEAN' }],
    ['comment', { analysisComment: 'batch 2 acid, averge' }],
    ['spot', { spotId: 'Ol average' }],
  ])('is told by its %s where the fields for it do not say so', (_what, words) => {
    for (const calcAvg of ['Cannot be averaged', 'N', null]) {
      expect(reduce({ ...melt(), calcAvg, ...words }).isAverage).toBe(true);
    }
  });
});

describe('heating, crystal type, rim/core, and size', () => {
  it.each<[string | null | undefined, boolean | undefined]>([
    ['YES', true],
    ['Y', true],
    ['Yes', true],
    ['yes', true],
    [' y ', true],
    ['NO', false],
    ['N', false],
    ['No', false],
    ['no', false],
    [' n ', false],
    ['UNHEATED', undefined],
    ['UNKNOWN', undefined],
    ['not given', undefined],
    ['maybe', undefined],
    ['', undefined],
    [null, undefined],
    [undefined, undefined],
  ])('parses heated %j case-insensitively as %j', (heated, expected) => {
    const one = reduce({ ...melt(), heated });
    expect(one.heated).toBe(expected);
    expect(Object.hasOwn(one, 'heated')).toBe(expected !== undefined);
  });

  it('keeps real PetDB inclusion and mineral values, trimming spaces and dropping placeholders', () => {
    const heatedInclusion = reduce({
      ...melt(),
      spotId: ' XL 16 MI 1 ',
      heated: 'YES',
      temperature: ' 35 DEGREES CELSIUS ',
      inclusionSize: ' BUBBLE: 18x18 μm; INCLUSION: 82x47 μm ',
    });
    expect(heatedInclusion).toMatchObject({
      spot: 'XL 16 MI 1',
      heated: true,
      temperature: '35 DEGREES CELSIUS',
      inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
    });

    const mineral = reduce({
      ...melt(),
      analysisType: 'Mineral Analysis',
      analyzedMaterialName: 'MINERAL',
      mineralName: 'OLIVINE',
      spotId: 'not given',
      grain: ' PC ',
      mineralSize: ' 0.4-2.0 mm ',
    });
    expect(mineral).toMatchObject({ grain: 'PC', mineralSize: '0.4-2.0 mm' });
    expect(mineral).not.toHaveProperty('spot');
    expect(mineral).not.toHaveProperty('heated');
  });

  it('keeps real Astromat inclusion and mineral values, including No and rimCore on both', () => {
    const astromatInclusion = reduce(
      {
        ...averaged(),
        analysisType: 'Inclusion Analysis',
        analyzedMaterialName: 'INCLUSION',
        inclusionType: 'GLASS',
        spotId: 'NMI1a',
        heated: 'No',
        rimCore: 'Rim',
        inclusionSize: '21 diameter(µm)',
      },
      'astromat',
    );
    expect(astromatInclusion).toMatchObject({
      spot: 'NMI1a',
      heated: false,
      rimCore: 'Rim',
      inclusionSize: '21 diameter(µm)',
    });

    const astromatMineral = reduce(
      {
        ...entry('astromat-search-mineral-olivine', '185311-6768-M-10'),
        grain: 'GROUNDMASS',
        mineralSize: '2-4 MM FRAGMENTS',
      },
      'astromat',
    );
    expect(astromatMineral).toMatchObject({
      grain: 'GROUNDMASS',
      rimCore: 'Core',
      mineralSize: '2-4 MM FRAGMENTS',
    });
  });
});

describe('a sample without an ID', () => {
  // Recorded: five of the Axial Seamount glasses have null for their sample ID.
  const glasses = () => recorded('petdb-search-no-sample-id').data;

  it('is known by its paper and its name', () => {
    const samples = glasses().map((raw) => reduce(raw).sample);
    expect(samples.map(({ keyedBy }) => keyedBy)).toEqual(Array(5).fill('paper_and_name'));
    expect(samples.every((sample) => !('id' in sample))).toBe(true);
    expect(new Set(samples.map(({ key }) => key)).size).toBe(5);
    expect(samples[1]?.name).toBe('D524-PPC47XL- Base M');
  });

  it('is one sample over the analyses of one paper, and another in another paper', () => {
    const [raw] = glasses();
    const key = (changes: RawRecord) => reduce({ ...raw, ...changes }).sample.key;
    expect(key({ batchId: 'other' })).toBe(key({}));
    expect(key({ citationNum: 6 })).not.toBe(key({}));
    expect(key({ sampleName: 'D655' })).not.toBe(key({}));
  });

  it('is known by the analysis when it has no name or no paper', () => {
    // Made up: the recorded entry without its name, or without its paper.
    const [raw] = glasses();
    for (const field of ['sampleName', 'citationNum']) {
      const first = reduce({ ...raw, [field]: null }).sample;
      const second = reduce({ ...raw, [field]: null, batchId: 'other' }).sample;
      expect(first.keyedBy).toBe('analysis');
      expect(second.key).not.toBe(first.key);
    }
  });
});

describe('a value', () => {
  it('has the method and laboratory it was measured with, not those of its record', () => {
    // Recorded: an ion-probe analysis whose major elements are by electron microprobe.
    const raw = melt();
    expect(raw).toMatchObject({
      methodCode: 'SIMS',
      laboratory: 'NERC EDINBURGH ION MICROPROBE FACILITY',
    });
    const { measurements } = reduce(raw);
    const how = (code: string) =>
      measurements
        .filter((value) => value.code === code)
        .map(({ laboratory, method }) => [method, laboratory]);
    expect(how('FeO')).toEqual([['EMP', 'UNIVERSITY OF CAMBRIDGE']]);
    expect(how('Li')).toEqual([['SIMS', 'NERC EDINBURGH ION MICROPROBE FACILITY']]);
    expect(how('Cl')).toEqual([
      ['EMP', 'UNIVERSITY OF CAMBRIDGE'],
      ['SIMS', 'NERC EDINBURGH ION MICROPROBE FACILITY'],
    ]);
  });

  it('without a method has none, whatever its record says', () => {
    const [raw] = recorded('petdb-search-rock-two-variables').data;
    const value = { ...rawValue('MgO', 7), methodCode: null, laboratory: '' };
    const [one] = reduce({ ...raw, variables: [value] }).measurements;
    expect(one).not.toHaveProperty('method');
    expect(one).not.toHaveProperty('methodName');
    expect(one).not.toHaveProperty('laboratory');
  });

  it('carries methodName alongside method code and omits placeholder methodName', () => {
    const [raw = {}] = recorded('petdb-search-iceland-tims').data;
    const { measurements } = reduce(raw);
    expect(measurements).toContainEqual(
      expect.objectContaining({
        code: 'MU_Nd142',
        method: 'TIMS',
        methodName: 'THERMAL IONIZATION MASS SPECTROMETRY',
      }),
    );
    expect(measurements).toContainEqual(
      expect.objectContaining({
        code: 'Nd143_Nd144(I)',
        method: 'TIMS-ID',
        methodName: 'THERMAL IONIZATION MASS SPECTROMETRY ISOTOPE DILUTION',
      }),
    );
    const placeholder = {
      ...rawValue('MgO', 7),
      methodCode: 'Unknown',
      methodName: 'UNKNOWN',
    };
    const [stripped] = reduce({ ...raw, variables: [placeholder] }).measurements;
    expect(stripped).not.toHaveProperty('method');
    expect(stripped).not.toHaveProperty('methodName');
  });

  it('that no reader can be sure of keeps its text and has no number', () => {
    // Recorded: SiO2 of an Apollo 14 pyroxene as "54,56", which the API reads as 5456.
    const [raw = {}] = recorded('astromat-search-comma-in-number').data;
    const { measurements, valueCount } = reduce(raw, 'astromat');
    expect(measurements.filter(({ problem }) => problem !== undefined)).toEqual([
      expect.objectContaining({
        code: 'SiO2',
        problem: 'ambiguous_comma',
        reportedUnit: 'wt%',
        reportedValue: '54,56',
        unit: 'wt%',
        value: null,
      }),
    ]);
    expect(valueCount).toBe(11);
    expect(measurements).toHaveLength(11);
  });
});

describe('the values that were asked for', () => {
  const values = [
    measurement('SiO2', 50),
    measurement('Ni', 100, { group: 'MAJ', unit: 'ppm' }),
    measurement('Ni', 101, { group: 'TE', unit: 'ppm' }),
  ];
  const nickel = variable('Ni', 'MAJ', { groups: ['MAJ', 'TE'] });
  const major = variable('Ni', 'MAJ', { id: 'MAJ:Ni', input: 'MAJ:Ni' });
  const told = (...variables: Parameters<typeof requestedValues>[1][number][]) =>
    requestedValues(values, variables).map((one) => [one.variable, one.group, one.value]);

  it('are all of them when none was named', () => {
    expect(requestedValues(values, [])).toEqual(values);
  });

  it('are those of the variable, in every group it stands for', () => {
    expect(told(nickel)).toEqual([
      ['Ni', 'MAJ', 100],
      ['Ni', 'TE', 101],
    ]);
  });

  it('are those of one group, under the name the caller will see, when it is pinned', () => {
    expect(told(major)).toEqual([['MAJ:Ni', 'MAJ', 100]]);
  });

  it('come under each of two variables that both hold them', () => {
    expect(told(nickel, major).toSorted()).toEqual([
      ['MAJ:Ni', 'MAJ', 100],
      ['Ni', 'MAJ', 100],
      ['Ni', 'TE', 101],
    ]);
  });

  it('are none in an analysis that holds none', () => {
    expect(told(variable('MgO'))).toEqual([]);
  });
});

/**
 * Made up: analyses of one sample, each in a paper of its own, a year apart, in the order given.
 */
function printings(...variables: RawRecord[][]): ReducedAnalysis[] {
  return rawRecords(variables.length, (index) => ({
    citationNum: index + 1,
    citationPublicationYear: 1_990 + index,
    sampleId: 'one',
    variables: variables[index],
  })).map((raw) => reduce(raw));
}

const majors = () => [rawValue('SiO2', 50.1), rawValue('CaO', 11.2), rawValue('MgO', 7.51)];

describe('reprints', () => {
  it('are recognized by the whole analysis, before it is cut to what was asked for', async () => {
    // One shared value of three digits could be chance. The other two variables settle it.
    const [first, second] = await finishScan(
      printings(majors(), majors()),
      [variable('MgO')],
      namers.petdb,
    );
    expect(first).not.toHaveProperty('repeatsAnalysis');
    expect(second?.repeatsAnalysis).toBe(first?.analysisId);
    expect(second?.measurements).toEqual([
      expect.objectContaining({ variable: 'MgO', repeatsAnalysis: first?.analysisId }),
    ]);
    expect(first?.measurements.map((value) => value.variable)).toEqual(['MgO']);
  });

  it('are not made of analyses that share one rounded value and nothing else', async () => {
    const analyses = await finishScan(
      printings([rawValue('MgO', 7.51)], [rawValue('MgO', 7.51)]),
      [variable('MgO')],
      namers.petdb,
    );
    expect(analyses.map(({ repeatsAnalysis }) => repeatsAnalysis)).toEqual([undefined, undefined]);
  });

  it('are none where the two share nothing that was asked for', async () => {
    // Only analyses that share a requested variable are compared.
    const withNickel = [...majors(), rawValue('Ni', 0.01, 'TE')];
    const analyses = await finishScan(
      printings(majors(), withNickel),
      [variable('Ni', 'TE')],
      namers.petdb,
    );
    expect(analyses[1]).not.toHaveProperty('repeatsAnalysis');
  });

  it('count for what their original lacks', async () => {
    const withNickel = [...majors(), rawValue('Ni', 0.01, 'TE')];
    const nickel = variable('Ni', 'TE', { groups: ['MAJ', 'TE'] });
    const [, reprint] = await finishScan(
      printings(majors(), withNickel),
      [variable('MgO'), nickel],
      namers.petdb,
    );
    expect(
      reprint?.measurements.map((value) => [value.variable, value.repeatsAnalysis !== undefined]),
    ).toEqual([
      ['MgO', true],
      ['Ni', false],
    ]);
  });

  describe('with nickel filed under another group than the one asked for', () => {
    const filed = (...groups: string[]) => [
      ...majors(),
      ...groups.map((group) => rawValue('Ni', 0.01, group)),
    ];
    const pinned = variable('Ni', 'MAJ', { id: 'MAJ:Ni', input: 'MAJ:Ni' });
    const free = variable('Ni', 'MAJ', { groups: ['MAJ', 'TE'] });
    /** For each printing, its values and whether an earlier printing already gave each. */
    const told = async (requested: typeof pinned) => {
      const analyses = await finishScan(
        printings(filed('TE'), filed('MAJ'), filed('MAJ', 'TE')),
        [requested],
        namers.petdb,
      );
      return analyses.map(({ measurements }) =>
        measurements.map(({ group, repeatsAnalysis, variable: id }) =>
          [id, group, repeatsAnalysis === undefined ? 'counts' : 'repeats'].join(' '),
        ),
      );
    };

    it('count once as one variable', async () => {
      expect(await told(free)).toEqual([['Ni TE counts'], ['Ni MAJ repeats'], ['Ni MAJ repeats']]);
    });

    it('count once as the pinned one, at the first printing that has it', async () => {
      // The original holds nickel under TE only, so the first reprint is where MAJ:Ni comes from.
      expect(await told(pinned)).toEqual([[], ['MAJ:Ni MAJ counts'], ['MAJ:Ni MAJ repeats']]);
    });
  });
});

describe('a finished scan', () => {
  it('retains the first laboratory and method when equal repeats disagree about provenance', async () => {
    const [first] = await finishScan(
      printings([
        { ...rawValue('FeO', 16.2), methodCode: 'INAA', laboratory: 'A' },
        { ...rawValue('FeO', 16.2), methodCode: 'EMP', laboratory: 'B' },
      ]),
      [],
      namers.petdb,
    );
    expect(first?.measurements).toMatchObject([{ value: 16.2, method: 'INAA', laboratory: 'A' }]);
  });

  it('uses the recorded comment for average classification and preserves internal whitespace', () => {
    const raw = { batchId: 'one', variables: [], analysisComment: 'p<2.2, HT\r\n   mean of 2' };
    expect(reduce(raw)).toMatchObject({ comment: 'p<2.2, HT\r\n   mean of 2', isAverage: true });
  });

  it('is in the order of the analysis IDs', async () => {
    const given = [analysis('b'), analysis('10'), analysis('a')];
    const analyses = await finishScan(given, [], namers.petdb);
    expect(analyses.map(({ analysisId }) => analysisId)).toEqual(['10', 'a', 'b']);
  });

  it('has equal repeats inside an analysis as one, and unequal ones apart', async () => {
    const [one] = await finishScan(
      printings([rawValue('Ni', 0.01, 'MAJ'), rawValue('Ni', 0.01, 'TE'), rawValue('Ni', 0.02)]),
      [variable('Ni', 'MAJ', { groups: ['MAJ', 'TE'] })],
      namers.petdb,
    );
    // Nickel is in ppm: 0.01 wt% is 100.
    expect(one?.measurements.map(({ unit, value }) => [value, unit])).toEqual([
      [100, 'ppm'],
      [200, 'ppm'],
    ]);
  });

  it('keeps an analysis that holds nothing that was asked for, and its count of values', async () => {
    const [one] = await finishScan(printings(majors()), [variable('TiO2')], namers.petdb);
    expect(one).toMatchObject({ measurements: [], valueCount: 3 });
  });

  it('has every variable when none was named', async () => {
    const [one] = await finishScan(printings(majors()), [], namers.petdb);
    expect(one?.measurements.map((value) => value.variable)).toEqual(['SiO2', 'CaO', 'MgO']);
  });

  it('filters measurements per value after findReprints and drops analyses with 0 kept values', async () => {
    // Original and reprint share SiO2/CaO (ICP-OES) and Th (TIMS): full analysis settles reprint
    // before per-value method filtering cuts each down to TIMS alone.
    const icp = {
      methodCode: 'ICP-OES',
      methodName: 'INDUCTIVELY COUPLED PLASMA OPTICAL EMISSION SPECTROMETRY',
    };
    const tims = { methodCode: 'TIMS', methodName: 'THERMAL IONIZATION MASS SPECTROMETRY' };
    const shared = () => [
      { ...rawValue('SiO2', 50.1), ...icp },
      { ...rawValue('CaO', 11.2), ...icp },
      { ...rawValue('Th', 4.6, 'TE'), ...tims },
    ];
    const timsOnly = {
      methods: {
        codes: new Set(['tims']),
        names: new Set(['thermal ionization mass spectrometry']),
      },
    };

    const [first, second] = await finishScan(
      printings(shared(), shared()),
      [variable('Th', 'TE')],
      namers.petdb,
      undefined,
      timsOnly,
    );
    expect(first).not.toHaveProperty('repeatsAnalysis');
    expect(second?.repeatsAnalysis).toBe(first?.analysisId);
    expect(second?.measurements).toEqual([
      expect.objectContaining({
        variable: 'Th',
        method: 'TIMS',
        repeatsAnalysis: first?.analysisId,
      }),
    ]);

    // Asking for SiO2 + TIMS on recorded Iceland TIMS analyses drops multi-method analyses whose
    // SiO2 was measured by ICP-OES (and drops every record that has no TIMS SiO2).
    const icelandTims = recorded('petdb-search-iceland-tims').data.map((raw) => reduce(raw));
    const filteredAll = await finishScan(icelandTims, [], namers.petdb, undefined, timsOnly);
    expect(filteredAll).toHaveLength(5);
    for (const item of filteredAll) {
      expect(item.measurements.length).toBeGreaterThan(0);
      expect(item.measurements.every(({ method }) => method === 'TIMS')).toBe(true);
    }
    const filteredSiO2 = await finishScan(
      icelandTims,
      [variable('SiO2')],
      namers.petdb,
      undefined,
      timsOnly,
    );
    expect(filteredSiO2).toEqual([]);
  });

  it('drops dangling repeatsAnalysis and keeps reprint values when methodFilter drops the original or its compared variable', async () => {
    const xrf = { methodCode: 'XRF', methodName: 'X-RAY FLUORESCENCE' };
    const icpms = {
      methodCode: 'ICPMS',
      methodName: 'INDUCTIVELY COUPLED PLASMA MASS SPECTROMETRY',
    };
    const tims = { methodCode: 'TIMS', methodName: 'THERMAL IONIZATION MASS SPECTROMETRY' };
    const timsOnly = {
      methods: {
        codes: new Set(['tims']),
        names: new Set(['thermal ionization mass spectrometry']),
      },
    };
    const sharedMajors = () => [
      { ...rawValue('SiO2', 50.1), ...xrf },
      { ...rawValue('MgO', 7.2), ...xrf },
      { ...rawValue('CaO', 10.3), ...xrf },
    ];
    const orig = [
      ...sharedMajors(),
      { ...rawValue('Sr87_Sr86', 0.703_12, 'IR'), unit: 'unitless', ...icpms },
      { ...rawValue('Nd143_Nd144', 0.513_01, 'IR'), unit: 'unitless', ...tims },
    ];
    const reprint = [
      ...sharedMajors(),
      { ...rawValue('Sr87_Sr86', 0.703_12, 'IR'), unit: 'unitless', ...tims },
    ];

    // Case 5a: original dropped entirely by methodFilter, reprint survives -> no dangling
    // repeatsAnalysis on the surviving reprint or its value.
    const srOnly = await finishScan(
      printings(orig, reprint),
      [variable('Sr87_Sr86', 'IR')],
      namers.petdb,
      undefined,
      timsOnly,
    );
    expect(srOnly).toHaveLength(1);
    expect(srOnly[0]).not.toHaveProperty('repeatsAnalysis');
    expect(srOnly[0]?.measurements).toHaveLength(1);
    expect(srOnly[0]?.measurements[0]).not.toHaveProperty('repeatsAnalysis');

    // Case 5a with a second surviving reprint: first surviving reprint becomes representative and
    // second points to it instead of the dropped original.
    const twoReprints = await finishScan(
      printings(orig, reprint, reprint),
      [variable('Sr87_Sr86', 'IR')],
      namers.petdb,
      undefined,
      timsOnly,
    );
    expect(twoReprints).toHaveLength(2);
    expect(twoReprints[0]).not.toHaveProperty('repeatsAnalysis');
    expect(twoReprints[0]?.measurements[0]).not.toHaveProperty('repeatsAnalysis');
    expect(twoReprints[1]?.repeatsAnalysis).toBe(twoReprints[0]?.analysisId);
    expect(twoReprints[1]?.measurements[0]?.repeatsAnalysis).toBe(twoReprints[0]?.analysisId);

    // Case 5b: original survives with Nd143_Nd144 (TIMS) while losing Sr87_Sr86 (ICP-MS); reprint
    // keeps Sr87_Sr86 (TIMS) and its measurement counts rather than repeating a dropped value.
    const srAndNd = await finishScan(
      printings(orig, reprint),
      [variable('Sr87_Sr86', 'IR'), variable('Nd143_Nd144', 'IR')],
      namers.petdb,
      undefined,
      timsOnly,
    );
    expect(srAndNd).toHaveLength(2);
    expect(srAndNd[0]?.measurements.map(({ variable: id }) => id)).toEqual(['Nd143_Nd144']);
    expect(srAndNd[1]?.repeatsAnalysis).toBe(srAndNd[0]?.analysisId);
    expect(srAndNd[1]?.measurements).toHaveLength(1);
    expect(srAndNd[1]?.measurements[0]).toMatchObject({ variable: 'Sr87_Sr86', method: 'TIMS' });
    expect(srAndNd[1]?.measurements[0]).not.toHaveProperty('repeatsAnalysis');
  });
});

describe('the end of a large scan', () => {
  /** Made up: 1,500 samples, each in two papers that print the same three values. */
  const analyses = Array.from({ length: 3_000 }, (_, index) => {
    const pair = index % 1_500;
    return analysis(`${index}`, {
      measurements: ['SiO2', 'CaO', 'MgO'].map((code, place) =>
        measurement(code, 1 + ((pair * 7 + place) % 900) / 100),
      ),
      publication:
        index < 1_500 ? { citationNumber: 1, code: 'P1' } : { citationNumber: 2, code: 'P2' },
      sample: analysis(`${pair}`).sample,
    });
  });
  const finishAll = (signal?: AbortSignal) =>
    finishScan(analyses, [variable('MgO')], namers.petdb, signal);

  it('lets other work in', async () => {
    const stop = startOtherWork();
    const finished = await finishAll();
    expect(stop()).toBeGreaterThan(2);
    expect(finished.filter(({ repeatsAnalysis }) => repeatsAnalysis !== undefined)).toHaveLength(
      1_500,
    );
  });

  it('stops in the middle when the call is cancelled', async () => {
    const stop = startOtherWork();
    await finishAll();
    const whole = stop();

    const caller = new AbortController();
    const gone = new Error('The caller has gone.');
    const stopEarly = startOtherWork(() => caller.abort(gone));
    await expect(finishAll(caller.signal)).rejects.toBe(gone);
    expect(stopEarly()).toBeLessThan(whole);
  });
});
