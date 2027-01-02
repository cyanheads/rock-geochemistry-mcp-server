/**
 * @fileoverview The two staged tables as `docs/design.md` lists them: their columns in order, their
 * declared types, units, and variables, and what each column reads from a row or a measurement.
 * @module tests/services/canvas/staged-tables
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCanvasBridge } from '@/services/canvas/canvas-bridge.js';
import {
  measurementsContents,
  rowsContents,
  type TableContents,
} from '@/services/canvas/staged-tables.js';
import { reduceRecord } from '@/services/earthchem/analysis-reduction.js';
import { analysisRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import { attributeValues } from '@/services/measurements/counted-values.js';
import { buildSampleTable } from '@/services/measurements/sample-rows.js';
import { catalogVariables } from '@/services/vocabulary/variable-catalog.js';
import {
  analysis,
  analysisRow,
  measurement,
  PORTNER,
  provenance,
  rowValue,
  sampleRow,
  variable,
} from '../../helpers/builders.js';
import { ABSOLUTE_CAP_MS, openCanvas, type TestCanvas } from '../../helpers/canvas.js';
import { recorded } from '../../helpers/recorded.js';
import { recordedVocabulary } from '../../helpers/vocabularies.js';

function columnNames<T>({ columns }: TableContents<T>): string[] {
  return columns.map(({ name }) => name);
}

/** What the columns read, a row at a time. Columns without a value are left out. */
function rowsOf<T>({ columns, sources }: TableContents<T>): Record<string, unknown>[] {
  return [...sources].map((source) =>
    Object.fromEntries(
      columns.flatMap(({ name, read }) => {
        const value = read(source);
        return value === undefined ? [] : [[name, value]];
      }),
    ),
  );
}

/** Declared types by column. */
function typesOf<T>({ columns }: TableContents<T>): Record<string, string> {
  return Object.fromEntries(columns.map(({ name, type }) => [name, type]));
}

const MGO = variable('MgO');
const LA = variable('La', 'REE');

const ROW_FIELDS = [
  'sample_key',
  'sample_id',
  'name',
  'parent',
  'database',
  'sample_type',
  'substance',
  'latitude',
  'longitude',
  'geologic_age',
  'sample_comment',
  'tephra',
  'volcano',
  'volcano_number',
  'n_analyses',
  'features',
  'tectonic_settings',
  'methods',
];

const FULL_ROW = {
  features: [{ name: 'AXIAL', type: 'SEAMOUNT' }, { name: 'JUAN DE FUCA RIDGE' }],
  geologicAge: 'HOLOCENE',
  latitude: 45.95,
  longitude: -130.02,
  methods: ['EMP', 'ICPMS'],
  nAnalyses: 3,
  name: 'D516-PC75L 9.5 A',
  parent: 'D516-PC75L',
  sampleComment: 'PUMICE #3',
  sampleType: 'igneous > volcanic > mafic > BASALT',
  tectonicSettings: ['SPREADING_CENTER', 'SEAMOUNT'],
  tephra: 'PUMICE #3',
  volcano: 'BOSET-BERICHA',
  volcanoNumber: '221210',
} as const;

const FULL_ROW_COLUMNS = {
  database: 'petdb',
  features: 'AXIAL | JUAN DE FUCA RIDGE',
  geologic_age: 'HOLOCENE',
  latitude: 45.95,
  longitude: -130.02,
  methods: 'EMP | ICPMS',
  n_analyses: 3,
  name: 'D516-PC75L 9.5 A',
  parent: 'D516-PC75L',
  sample_comment: 'PUMICE #3',
  sample_type: 'igneous > volcanic > mafic > BASALT',
  substance: 'rock',
  tectonic_settings: 'SEAMOUNT | SPREADING_CENTER',
  tephra: 'PUMICE #3',
  volcano: 'BOSET-BERICHA',
  volcano_number: '221210',
};

describe('the table of samples', () => {
  const contents = rowsContents({
    per: 'sample',
    rows: [
      sampleRow('a', {
        ...FULL_ROW,
        nPublications: 2,
        values: [rowValue('MgO', 7.4, 'wt%', { max: 7.9, min: 7.1, n: 3 }), rowValue('La', 0)],
      }),
      sampleRow('b', { values: [rowValue('MgO', 0, 'wt%')] }),
    ],
    variables: [LA, MGO],
  });

  it('has the row fields, the joined lists, the number of papers, then four columns a variable', () => {
    expect(columnNames(contents)).toEqual([
      ...ROW_FIELDS,
      'publications',
      ...['La', 'La_n', 'La_min', 'La_max'],
      ...['MgO', 'MgO_n', 'MgO_min', 'MgO_max'],
    ]);
  });

  it('declares every type', () => {
    const { La, La_max, La_min, La_n, latitude, longitude, n_analyses, publications, ...rest } =
      typesOf(contents);
    expect([La, La_min, La_max, latitude, longitude]).toEqual(Array(5).fill('DOUBLE'));
    expect([La_n, n_analyses, publications]).toEqual(Array(3).fill('INTEGER'));
    const { MgO, MgO_max, MgO_min, MgO_n, ...text } = rest;
    expect([MgO, MgO_min, MgO_max, MgO_n]).toEqual(['DOUBLE', 'DOUBLE', 'DOUBLE', 'INTEGER']);
    expect(new Set(Object.values(text))).toEqual(new Set(['VARCHAR']));
  });

  it('reads every field of a row', () => {
    expect(rowsOf(contents)[0]).toEqual({
      ...FULL_ROW_COLUMNS,
      La: 0,
      La_max: 0,
      La_min: 0,
      La_n: 1,
      MgO: 7.4,
      MgO_max: 7.9,
      MgO_min: 7.1,
      MgO_n: 3,
      publications: 2,
      sample_id: 'a',
      sample_key: 'petdb:a',
    });
  });

  it('keeps a zero a zero and a missing value missing', () => {
    const [, row] = rowsOf(contents);
    expect(row).toMatchObject({ MgO: 0, MgO_max: 0, MgO_min: 0, MgO_n: 1, publications: 1 });
    for (const absent of ['La', 'La_n', 'La_min', 'La_max', 'latitude', 'name', 'geologic_age']) {
      expect(row).not.toHaveProperty(absent);
    }
  });

  it('marks its value columns with their variable and unit', () => {
    const marks = contents.columns.map(({ name, unit, variable: id }) => [name, id, unit]);
    expect(marks).toEqual(
      expect.arrayContaining([
        ['MgO', 'MgO', 'wt%'],
        // A count of values has no unit.
        ['MgO_n', 'MgO', undefined],
        ['MgO_min', 'MgO', 'wt%'],
        ['MgO_max', 'MgO', 'wt%'],
        ['sample_key', undefined, undefined],
        ['publications', undefined, undefined],
      ]),
    );
  });

  it('omits analysis-only columns from per-sample tables', () => {
    const names = new Set(columnNames(contents));
    for (const analysisOnly of [
      'analysis_id',
      'material',
      'laboratory',
      'is_average',
      'comment',
      'citation_number',
      'publication',
      'year',
      'doi',
      'bibcode',
      'spot',
      'heated',
      'temperature',
      'grain',
      'rim_core',
      'inclusion_size',
      'mineral_size',
    ]) {
      expect(names.has(analysisOnly)).toBe(false);
    }
  });
});

describe('the table of analyses', () => {
  const contents = rowsContents({
    per: 'analysis',
    rows: [
      analysisRow('a', {
        ...FULL_ROW,
        comment: 'bomb digestion',
        grain: 'PC',
        heated: false,
        inclusionSize: '21 diameter(µm)',
        isAverage: false,
        laboratory: 'LDEO | WHOI',
        material: 'GLASS',
        mineralSize: '0.4-2.0 mm',
        nAnalyses: 1,
        publication: { ...PORTNER, bibcode: '2025GeoJ...99..100P' },
        rimCore: 'Rim',
        spot: 'NMI1a',
        temperature: '1285',
        values: [rowValue('MgO', 7.4)],
      }),
      analysisRow('b', {
        heated: true,
        publication: {
          bibcode: '1973E&PSL..18..237C',
          citationNumber: 90,
          code: 'CHRISTIAN,1972',
          year: 1972,
        },
        spot: 'OL4',
        values: [rowValue('MgO', 8.1)],
      }),
      analysisRow('c'),
    ],
    variables: [MGO],
  });

  it('has the paper’s own columns in place of the number of papers', () => {
    const found = columnNames(contents);
    expect(found.slice(-4)).toEqual(['MgO', 'MgO_n', 'MgO_min', 'MgO_max']);
    expect(found.indexOf('bibcode')).toBe(found.indexOf('doi') + 1);
    expect(found.slice(0, -4).sort()).toEqual(
      [
        ...ROW_FIELDS,
        'analysis_id',
        'material',
        'spot',
        'heated',
        'temperature',
        'grain',
        'rim_core',
        'inclusion_size',
        'mineral_size',
        'laboratory',
        'is_average',
        'comment',
        'citation_number',
        'publication',
        'year',
        'doi',
        'bibcode',
      ].sort(),
    );
  });

  it('declares the types of the columns it adds', () => {
    expect(typesOf(contents)).toMatchObject({
      analysis_id: 'VARCHAR',
      bibcode: 'VARCHAR',
      citation_number: 'INTEGER',
      comment: 'VARCHAR',
      doi: 'VARCHAR',
      grain: 'VARCHAR',
      heated: 'BOOLEAN',
      inclusion_size: 'VARCHAR',
      is_average: 'BOOLEAN',
      laboratory: 'VARCHAR',
      material: 'VARCHAR',
      mineral_size: 'VARCHAR',
      publication: 'VARCHAR',
      rim_core: 'VARCHAR',
      sample_comment: 'VARCHAR',
      spot: 'VARCHAR',
      temperature: 'VARCHAR',
      tephra: 'VARCHAR',
      volcano: 'VARCHAR',
      volcano_number: 'VARCHAR',
      year: 'INTEGER',
    });
  });

  it('reads the analysis and its paper, and false as false', () => {
    const [full, heatedTrue, bare] = rowsOf(contents);
    expect(full).toMatchObject({
      ...FULL_ROW_COLUMNS,
      analysis_id: 'a',
      citation_number: 5072,
      comment: 'bomb digestion',
      doi: '10.1029/2025gc012229',
      grain: 'PC',
      heated: false,
      inclusion_size: '21 diameter(µm)',
      is_average: false,
      laboratory: 'LDEO | WHOI',
      material: 'GLASS',
      mineral_size: '0.4-2.0 mm',
      n_analyses: 1,
      publication: 'Portner, 2025',
      rim_core: 'Rim',
      spot: 'NMI1a',
      temperature: '1285',
      year: 2025,
    });
    // DOI present suppresses bibcode even when PublicationRef carries both.
    expect(full).not.toHaveProperty('bibcode');
    expect(heatedTrue).toMatchObject({
      analysis_id: 'b',
      bibcode: '1973E&PSL..18..237C',
      citation_number: 90,
      heated: true,
      publication: 'CHRISTIAN,1972',
      spot: 'OL4',
      year: 1972,
    });
    expect(heatedTrue).not.toHaveProperty('doi');
    for (const absent of [
      'is_average',
      'comment',
      'publication',
      'year',
      'doi',
      'bibcode',
      'material',
      'spot',
      'heated',
      'temperature',
      'grain',
      'rim_core',
      'inclusion_size',
      'mineral_size',
      'sample_comment',
      'tephra',
      'volcano',
      'volcano_number',
      'MgO',
    ]) {
      expect(bare).not.toHaveProperty(absent);
    }
  });
});

describe('value columns', () => {
  it('come in the order asked for, the unit of most rows first', () => {
    const rows = [
      sampleRow('a', { values: [rowValue('La', 3, 'ng')] }),
      sampleRow('b', { values: [rowValue('La', 4, 'ppm'), rowValue('MgO', 7)] }),
      sampleRow('c', { values: [rowValue('La', 5, 'ppm'), rowValue('La', 6, 'ng')] }),
      sampleRow('d', { values: [rowValue('La', 7, 'ppm')] }),
    ];
    const contents = rowsContents({ per: 'sample', rows, variables: [LA, MGO] });
    const values = contents.columns.filter(({ variable: id }) => id !== undefined);
    expect(values.map(({ name }) => name)).toEqual(
      ['La', 'La__ng', 'MgO'].flatMap((name) =>
        ['', '_n', '_min', '_max'].map((suffix) => `${name}${suffix}`),
      ),
    );
    expect(values.map(({ unit }) => unit).filter((_, index) => index % 4 === 0)).toEqual([
      'ppm',
      'ng',
      'wt%',
    ]);
    expect(rowsOf(contents).map(({ La, La__ng }) => [La, La__ng])).toEqual([
      [undefined, 3],
      [4, undefined],
      [5, 6],
      [7, undefined],
    ]);
  });

  it('are there without a unit for a variable that has no value', () => {
    const contents = rowsContents({
      per: 'sample',
      rows: [sampleRow('a', { values: [rowValue('MgO', 7)] })],
      variables: [variable('Os', 'TE'), MGO],
    });
    const osmium = contents.columns.filter(({ variable: id }) => id === 'Os');
    expect(osmium.map(({ name, type }) => [name, type])).toEqual([
      ['Os', 'DOUBLE'],
      ['Os_n', 'INTEGER'],
      ['Os_min', 'DOUBLE'],
      ['Os_max', 'DOUBLE'],
    ]);
    for (const column of osmium) expect(column).not.toHaveProperty('unit');
    expect(rowsOf(contents)[0]).not.toHaveProperty('Os');
  });

  it('hold their own variable where names clash', () => {
    const cobalt = variable('Co', 'TE');
    const monoxide = variable('CO', 'VO');
    const endMember = variable('OLIVINE', 'EM', { id: 'EM:OLIVINE' });
    const mode = variable('OLIVINE', 'MODE', { id: 'MODE:OLIVINE' });
    const contents = rowsContents({
      per: 'sample',
      rows: [
        sampleRow('a', {
          values: [
            rowValue('Co', 45, 'ppm'),
            rowValue('CO', 0.1, 'wt%'),
            rowValue('EM:OLIVINE', 88, 'mol%'),
            rowValue('MODE:OLIVINE', 12, 'vol%'),
          ],
        }),
      ],
      variables: [cobalt, monoxide, endMember, mode],
    });
    expect(rowsOf(contents)[0]).toMatchObject({
      Co__TE: 45,
      CO__VO: 0.1,
      OLIVINE__EM: 88,
      OLIVINE__MODE: 12,
    });
  });
});

describe('the table of measurements', () => {
  const full = analysis('an-1', {
    comment: 'PILLOW LAVA',
    dataSource: 'PetDB',
    grain: 'PC',
    heated: false,
    inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
    isAverage: true,
    material: { kind: 'inclusion', hostMineral: 'OLIVINE', type: 'GLASS' },
    measurements: [
      measurement('MgO', 7.4, {
        deviation: '0.05',
        deviationType: '2SD',
        laboratory: 'LDEO',
        method: 'EMP',
        methodNote: 'glass disks',
        repeatsAnalysis: 'an-0',
      }),
      measurement('La', 0, {
        group: 'REE',
        reportedUnit: 'ppb',
        reportedValue: '0.00',
        unit: 'ppm',
      }),
      {
        code: 'Ni',
        group: 'TE',
        problem: 'not_a_number',
        reportedValue: '<5',
        unit: 'ppm',
        value: null,
        variable: 'Ni',
      },
    ],
    mineralSize: '0.4-2.0 mm',
    publication: { ...PORTNER, bibcode: '2025GeoJ...99..100P' },
    recordedMaterial: 'INCLUSION',
    rimCore: 'Rim',
    sample: {
      expedition: 'KN207',
      features: [{ name: 'AXIAL', type: 'SEAMOUNT' }, { name: 'JUAN DE FUCA RIDGE' }],
      geologicAge: 'HOLOCENE',
      id: 's-1',
      key: 'petdb:s-1',
      keyedBy: 'id',
      latitude: 0,
      longitude: -130.02,
      name: 'D516',
      parent: 'D516-PC75L',
      sampleComment: 'PUMICE #3',
      tectonicSettings: ['SPREADING_CENTER', 'SEAMOUNT'],
      tephra: 'PUMICE #3',
      typePath: ['igneous', 'volcanic', 'mafic', 'BASALT'],
      volcano: 'BOSET-BERICHA',
      volcanoNumber: '221210',
    },
    spot: 'XL 16 MI 1',
    substance: 'GLASS inclusion in OLIVINE',
    temperature: '1250',
  });
  const contents = measurementsContents([
    full,
    analysis('an-2'),
    analysis('an-3', {
      material: { kind: 'mineral', mineral: 'OLIVINE' },
      measurements: [measurement('MgO', 48.1)],
    }),
  ]);
  // The sources can be read once.
  const rows = rowsOf(contents);

  it('has the columns of the design, in its order', () => {
    expect(columnNames(contents)).toEqual([
      'analysis_id',
      'repeats_analysis',
      'database',
      'sample_key',
      'sample_id',
      'sample_name',
      'parent',
      'sample_type',
      'material',
      'substance',
      'mineral',
      'host_mineral',
      'spot',
      'heated',
      'temperature',
      'grain',
      'rim_core',
      'inclusion_size',
      'mineral_size',
      'variable',
      'variable_group',
      'value',
      'unit',
      'reported_value',
      'reported_unit',
      'deviation',
      'deviation_type',
      'is_average',
      'method',
      'method_note',
      'laboratory',
      'comment',
      'latitude',
      'longitude',
      'features',
      'tectonic_settings',
      'geologic_age',
      'expedition',
      'sample_comment',
      'tephra',
      'volcano',
      'volcano_number',
      'citation_number',
      'publication',
      'year',
      'doi',
      'bibcode',
      'data_source',
    ]);
  });

  it('declares every type', () => {
    const types = typesOf(contents);
    expect(types).toMatchObject({
      citation_number: 'INTEGER',
      grain: 'VARCHAR',
      heated: 'BOOLEAN',
      inclusion_size: 'VARCHAR',
      is_average: 'BOOLEAN',
      latitude: 'DOUBLE',
      longitude: 'DOUBLE',
      mineral_size: 'VARCHAR',
      rim_core: 'VARCHAR',
      spot: 'VARCHAR',
      temperature: 'VARCHAR',
      // As recorded, so text.
      deviation: 'VARCHAR',
      reported_value: 'VARCHAR',
      value: 'DOUBLE',
      year: 'INTEGER',
    });
    expect(Object.values(types).filter((type) => type !== 'VARCHAR')).toHaveLength(7);
  });

  it('has one row a value, and none for an analysis without values', () => {
    expect(rows.map(({ analysis_id, variable: id }) => [analysis_id, id])).toEqual([
      ['an-1', 'MgO'],
      ['an-1', 'La'],
      ['an-1', 'Ni'],
      ['an-3', 'MgO'],
    ]);
  });

  it('reads the value, its analysis, its sample, and its paper', () => {
    expect(rows[0]).toEqual({
      analysis_id: 'an-1',
      citation_number: 5072,
      comment: 'PILLOW LAVA',
      data_source: 'PetDB',
      database: 'petdb',
      deviation: '0.05',
      deviation_type: '2SD',
      doi: '10.1029/2025gc012229',
      expedition: 'KN207',
      features: 'AXIAL | JUAN DE FUCA RIDGE',
      geologic_age: 'HOLOCENE',
      grain: 'PC',
      heated: false,
      host_mineral: 'OLIVINE',
      inclusion_size: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
      is_average: true,
      laboratory: 'LDEO',
      latitude: 0,
      longitude: -130.02,
      material: 'INCLUSION',
      method: 'EMP',
      method_note: 'glass disks',
      mineral_size: '0.4-2.0 mm',
      parent: 'D516-PC75L',
      publication: 'Portner, 2025',
      repeats_analysis: 'an-0',
      reported_unit: 'wt%',
      reported_value: '7.4',
      rim_core: 'Rim',
      sample_comment: 'PUMICE #3',
      sample_id: 's-1',
      sample_key: 'petdb:s-1',
      sample_name: 'D516',
      sample_type: 'igneous > volcanic > mafic > BASALT',
      spot: 'XL 16 MI 1',
      substance: 'GLASS inclusion in OLIVINE',
      tectonic_settings: 'SEAMOUNT | SPREADING_CENTER',
      temperature: '1250',
      tephra: 'PUMICE #3',
      unit: 'wt%',
      value: 7.4,
      variable: 'MgO',
      variable_group: 'MAJ',
      volcano: 'BOSET-BERICHA',
      volcano_number: '221210',
      year: 2025,
    });
    expect(rows[0]).not.toHaveProperty('bibcode');
  });

  it('keeps a zero, and has no value where the text was no number', () => {
    const [, zero, unread] = rows;
    expect(zero).toMatchObject({
      reported_unit: 'ppb',
      reported_value: '0.00',
      unit: 'ppm',
      value: 0,
    });
    expect(unread).toMatchObject({ reported_value: '<5', unit: 'ppm', variable_group: 'TE' });
    expect(unread).not.toHaveProperty('value');
    expect(unread).not.toHaveProperty('reported_unit');
  });

  it('names a mineral, and a host only for an inclusion', () => {
    const [inGlass, , , mineral] = rows;
    expect(inGlass).not.toHaveProperty('mineral');
    expect(mineral).toMatchObject({ mineral: 'OLIVINE' });
    expect(mineral).not.toHaveProperty('host_mineral');
    const [garnet] = rowsOf(
      measurementsContents([
        analysis('an-4', {
          material: { kind: 'inclusion', hostMineral: 'DIA', mineral: 'GARNET', type: 'MINERAL' },
          measurements: [measurement('MgO', 21)],
        }),
      ]),
    );
    expect(garnet).toMatchObject({ host_mineral: 'DIA', mineral: 'GARNET' });
  });
});

describe('DuckDB staging of spot, heating, crystal type, rim/core, and size', () => {
  let engine: TestCanvas;

  beforeAll(() => {
    engine = openCanvas();
  });

  afterAll(() => engine.close());

  it('stores true, false, and NULL for heated alongside spot, temperature, grain, rim_core, and sizes', async () => {
    const bridge = createCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
    const call = { ctx: createMockContext(), recoveries: {} };
    const rows = [
      analysisRow('heated-yes', {
        spot: 'XL 16 MI 1',
        heated: true,
        temperature: '35 DEGREES CELSIUS',
        inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
        values: [rowValue('MgO', 9.2)],
      }),
      analysisRow('heated-no', {
        spot: 'NMI1a',
        heated: false,
        rimCore: 'Rim',
        inclusionSize: '21 diameter(µm)',
        values: [rowValue('MgO', 8.4)],
      }),
      analysisRow('heated-null', {
        grain: 'PC',
        rimCore: 'Core',
        mineralSize: '0.4-2.0 mm',
        values: [rowValue('MgO', 48.1)],
      }),
    ];
    const analyses = [
      analysis('heated-yes', {
        spot: 'XL 16 MI 1',
        heated: true,
        temperature: '35 DEGREES CELSIUS',
        inclusionSize: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
        measurements: [measurement('MgO', 9.2, { methodNote: 'glass | fused' })],
      }),
      analysis('heated-no', {
        spot: 'NMI1a',
        heated: false,
        rimCore: 'Rim',
        inclusionSize: '21 diameter(µm)',
        measurements: [measurement('MgO', 8.4)],
      }),
      analysis('heated-null', {
        grain: 'PC',
        rimCore: 'Core',
        mineralSize: '0.4-2.0 mm',
        measurements: [measurement('MgO', 48.1)],
      }),
    ];
    const staged = await bridge.stage(
      { analyses, per: 'analysis', provenance: provenance(), rows, variables: [MGO] },
      call,
    );
    if (!staged) throw new Error('Expected staged tables.');

    const expected = [
      {
        analysis_id: 'heated-no',
        spot: 'NMI1a',
        heated: false,
        temperature: null,
        grain: null,
        rim_core: 'Rim',
        inclusion_size: '21 diameter(µm)',
        mineral_size: null,
      },
      {
        analysis_id: 'heated-null',
        spot: null,
        heated: null,
        temperature: null,
        grain: 'PC',
        rim_core: 'Core',
        inclusion_size: null,
        mineral_size: '0.4-2.0 mm',
      },
      {
        analysis_id: 'heated-yes',
        spot: 'XL 16 MI 1',
        heated: true,
        temperature: '35 DEGREES CELSIUS',
        grain: null,
        rim_core: null,
        inclusion_size: 'BUBBLE: 18x18 μm; INCLUSION: 82x47 μm',
        mineral_size: null,
      },
    ];

    const notes = await bridge.query(
      staged.canvasId,
      `SELECT method_note FROM ${staged.measurementsTable} ORDER BY analysis_id`,
      10,
      call,
    );
    expect(notes.rows).toEqual([
      { method_note: null },
      { method_note: null },
      { method_note: 'glass | fused' },
    ]);

    for (const table of [staged.rowsTable, staged.measurementsTable]) {
      const all = await bridge.query(
        staged.canvasId,
        `SELECT analysis_id, spot, heated, temperature, grain, rim_core, inclusion_size, mineral_size FROM ${table} ORDER BY analysis_id`,
        10,
        call,
      );
      expect(all.rows).toEqual(expected);

      const onlyTrue = await bridge.query(
        staged.canvasId,
        `SELECT analysis_id FROM ${table} WHERE heated = true`,
        10,
        call,
      );
      expect(onlyTrue.rows).toEqual([{ analysis_id: 'heated-yes' }]);

      const onlyFalse = await bridge.query(
        staged.canvasId,
        `SELECT analysis_id FROM ${table} WHERE heated = false`,
        10,
        call,
      );
      expect(onlyFalse.rows).toEqual([{ analysis_id: 'heated-no' }]);

      const onlyNull = await bridge.query(
        staged.canvasId,
        `SELECT analysis_id FROM ${table} WHERE heated IS NULL`,
        10,
        call,
      );
      expect(onlyNull.rows).toEqual([{ analysis_id: 'heated-null' }]);
    }
  });

  it('sorts and deduplicates joined features, tectonic_settings, and methods for GROUP BY while keeping method_note and sample_type order (#36)', async () => {
    const bridge = createCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
    const call = { ctx: createMockContext(), recoveries: {} };
    const s1 = sampleRow('s1', {
      features: [
        { name: 'GAKKEL RIDGE', type: 'SPREADING_CENTER' },
        { name: 'ARCTIC', type: 'OCEAN' },
      ],
      methods: ['LA-ICPMS', 'EMP'],
      sampleType: 'igneous > volcanic > mafic > BASALT',
      tectonicSettings: ['oceanic spreading center', 'SPREADING CENTER'],
      values: [rowValue('MgO', 8.1)],
    });
    const s2 = sampleRow('s2', {
      features: [
        { name: 'ARCTIC', type: 'OCEAN' },
        { name: 'GAKKEL RIDGE', type: 'SPREADING_CENTER' },
      ],
      methods: ['EMP', 'LA-ICPMS'],
      sampleType: 'igneous > volcanic > mafic > BASALT',
      tectonicSettings: ['SPREADING CENTER', 'oceanic spreading center'],
      values: [rowValue('MgO', 8.2)],
    });
    const s3 = sampleRow('s3', {
      features: [
        { name: 'OMAN', type: 'COUNTRY' },
        { name: 'OMAN', type: 'OPHIOLITE' },
      ],
      methods: ['XRF', 'EMP', 'XRF'],
      tectonicSettings: ['OPHIOLITE'],
      values: [rowValue('MgO', 44.5)],
    });
    const s4 = sampleRow('s4', {
      features: [
        { name: 'LAU', type: 'BACK-ARC_BASIN' },
        { name: 'PACIFIC', type: 'OCEAN' },
        { name: 'LAU', type: 'SPREADING_CENTER' },
      ],
      methods: ['EMP'],
      tectonicSettings: ['BACK-ARC BASIN'],
      values: [rowValue('MgO', 7.3)],
    });
    const analyses = [
      analysis('an-1', {
        measurements: [measurement('MgO', 8.1, { methodNote: 'second note | first note' })],
        sample: {
          features: s1.features,
          id: 's1',
          key: 'petdb:s1',
          keyedBy: 'id',
          tectonicSettings: ['oceanic spreading center', 'SPREADING CENTER', 'SPREADING CENTER'],
          typePath: ['igneous', 'volcanic', 'mafic', 'BASALT'],
        },
      }),
      analysis('an-2', {
        measurements: [measurement('MgO', 8.2)],
        sample: {
          features: s2.features,
          id: 's2',
          key: 'petdb:s2',
          keyedBy: 'id',
          tectonicSettings: ['SPREADING CENTER', 'oceanic spreading center'],
          typePath: ['igneous', 'volcanic', 'mafic', 'BASALT'],
        },
      }),
      analysis('an-3', {
        measurements: [measurement('MgO', 44.5)],
        sample: {
          features: s3.features,
          id: 's3',
          key: 'petdb:s3',
          keyedBy: 'id',
          tectonicSettings: ['OPHIOLITE', 'OPHIOLITE'],
          typePath: ['igneous', 'plutonic', 'ultramafic', 'HARZBURGITE'],
        },
      }),
      analysis('an-4', {
        measurements: [measurement('MgO', 7.3)],
        sample: {
          features: s4.features,
          id: 's4',
          key: 'petdb:s4',
          keyedBy: 'id',
          tectonicSettings: ['BACK-ARC BASIN'],
          typePath: ['igneous', 'volcanic', 'mafic', 'BASALT'],
        },
      }),
    ];
    const staged = await bridge.stage(
      {
        analyses,
        per: 'sample',
        provenance: provenance(),
        rows: [s1, s2, s3, s4],
        variables: [MGO],
      },
      call,
    );
    if (!staged) throw new Error('Expected staged tables.');

    const byFeature = await bridge.query(
      staged.canvasId,
      `SELECT features, count(*)::INTEGER AS n FROM ${staged.rowsTable} GROUP BY 1 ORDER BY 1`,
      10,
      call,
    );
    expect(byFeature.rows).toEqual([
      { features: 'ARCTIC | GAKKEL RIDGE', n: 2 },
      { features: 'LAU | PACIFIC', n: 1 },
      { features: 'OMAN', n: 1 },
    ]);

    const byMethod = await bridge.query(
      staged.canvasId,
      `SELECT methods, count(*)::INTEGER AS n FROM ${staged.rowsTable} GROUP BY 1 ORDER BY 1`,
      10,
      call,
    );
    expect(byMethod.rows).toEqual([
      { methods: 'EMP', n: 1 },
      { methods: 'EMP | LA-ICPMS', n: 2 },
      { methods: 'EMP | XRF', n: 1 },
    ]);

    // Code-unit order puts uppercase 'S' (83) before lowercase 'o' (111).
    const bySetting = await bridge.query(
      staged.canvasId,
      `SELECT tectonic_settings, count(*)::INTEGER AS n FROM ${staged.measurementsTable} GROUP BY 1 ORDER BY 1`,
      10,
      call,
    );
    expect(bySetting.rows).toEqual([
      { tectonic_settings: 'BACK-ARC BASIN', n: 1 },
      { tectonic_settings: 'OPHIOLITE', n: 1 },
      { tectonic_settings: 'SPREADING CENTER | oceanic spreading center', n: 2 },
    ]);

    // method_note stays in source order (#28) and sample_type stays in hierarchy order.
    const preserved = await bridge.query(
      staged.canvasId,
      `SELECT sample_type, method_note FROM ${staged.measurementsTable} WHERE analysis_id = 'an-1'`,
      10,
      call,
    );
    expect(preserved.rows).toEqual([
      {
        method_note: 'second note | first note',
        sample_type: 'igneous > volcanic > mafic > BASALT',
      },
    ]);
  });

  it('stages bibcode only without a DOI (#40) and stages sample_comment, tephra, volcano, and volcano_number (#41)', async () => {
    const bridge = createCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
    const call = { ctx: createMockContext(), recoveries: {} };
    const noDoiPaper = {
      bibcode: '1973E&PSL..18..237C',
      citationNumber: 90,
      code: 'CHRISTIAN,1972',
      year: 1972,
    };
    const bothPaper = {
      bibcode: '2007Sci...315..217D',
      citationNumber: 112,
      code: 'DAY,2007',
      doi: '10.1126/science.1133355',
      year: 2007,
    };
    const rows = [
      analysisRow('aluto-1', {
        publication: noDoiPaper,
        sampleComment: 'A01_A8\nLINE 2',
        tephra: 'A01_A8',
        values: [rowValue('MgO', 0.12)],
        volcano: 'ALUTO',
        volcanoNumber: '221270',
      }),
      analysisRow('apollo-1', {
        database: 'astromat',
        publication: bothPaper,
        values: [rowValue('MgO', 11.3)],
      }),
    ];
    const analyses = [
      analysis('aluto-1', {
        measurements: [measurement('MgO', 0.12)],
        publication: noDoiPaper,
        sample: {
          features: [],
          id: 'df7e',
          key: 'petdb:df7e',
          keyedBy: 'id',
          sampleComment: 'A01_A8\nLINE 2',
          tectonicSettings: [],
          tephra: 'A01_A8',
          typePath: [],
          volcano: 'ALUTO',
          volcanoNumber: '221270',
        },
      }),
      analysis('apollo-1', {
        database: 'astromat',
        measurements: [measurement('MgO', 11.3)],
        publication: bothPaper,
      }),
    ];
    const staged = await bridge.stage(
      { analyses, per: 'analysis', provenance: provenance(), rows, variables: [MGO] },
      call,
    );
    if (!staged) throw new Error('Expected staged tables.');

    for (const table of [staged.rowsTable, staged.measurementsTable]) {
      const queried = await bridge.query(
        staged.canvasId,
        `SELECT analysis_id, doi, bibcode, sample_comment, tephra, volcano, volcano_number FROM ${table} ORDER BY analysis_id`,
        10,
        call,
      );
      expect(queried.rows).toEqual([
        {
          analysis_id: 'aluto-1',
          bibcode: '1973E&PSL..18..237C',
          doi: null,
          sample_comment: 'A01_A8\nLINE 2',
          tephra: 'A01_A8',
          volcano: 'ALUTO',
          volcano_number: '221270',
        },
        {
          analysis_id: 'apollo-1',
          bibcode: null,
          doi: '10.1126/science.1133355',
          sample_comment: null,
          tephra: null,
          volcano: null,
          volcano_number: null,
        },
      ]);

      const filtered = await bridge.query(
        staged.canvasId,
        `SELECT analysis_id FROM ${table} WHERE volcano = 'ALUTO'`,
        10,
        call,
      );
      expect(filtered.rows).toEqual([{ analysis_id: 'aluto-1' }]);
    }
  });

  it('merges flipped feature and method orders on recorded PetDB Gakkel Ridge and Oman records (#36)', async () => {
    const bridge = createCanvasBridge(engine.canvas, ABSOLUTE_CAP_MS);
    const call = { ctx: createMockContext(), recoveries: {} };
    const nameOf = catalogVariables(
      recordedVocabulary('petdb-vocabularies-variables-whole').nodes,
    ).nameOf;
    const gakkel = recorded('petdb-search-gakkel-ridge-glass').data.map((raw) =>
      reduceRecord(analysisRecordSchema.parse(raw), 'petdb', nameOf),
    );
    const oman = recorded('petdb-search-harzburgite-oman').data.map((raw) =>
      reduceRecord(analysisRecordSchema.parse(raw), 'petdb', nameOf),
    );
    const analyses = [...gakkel, ...oman];
    const vars = [
      variable('MgO'),
      variable('Cr2O3'),
      variable('H2O'),
      variable('Ba', 'TE'),
      variable('La', 'REE'),
    ];
    const table = await buildSampleTable(
      attributeValues(
        analyses,
        vars.map(({ id }) => id),
      ),
      {
        per: 'sample',
        requireAll: false,
        variables: vars,
      },
    );
    const staged = await bridge.stage(
      { analyses, per: 'sample', provenance: provenance(), rows: table.rows, variables: vars },
      call,
    );
    if (!staged) throw new Error('Expected staged tables.');

    const byFeature = await bridge.query(
      staged.canvasId,
      `SELECT features, count(*)::INTEGER AS n FROM ${staged.rowsTable} WHERE features IS NOT NULL GROUP BY 1 ORDER BY 1`,
      10,
      call,
    );
    expect(byFeature.rows).toEqual([
      { features: 'ARCTIC | GAKKEL RIDGE', n: 4 },
      { features: 'LIBYA | WAU EN NAMUS', n: 1 },
      { features: 'OMAN', n: 1 },
    ]);

    const byMethod = await bridge.query(
      staged.canvasId,
      `SELECT methods, count(*)::INTEGER AS n FROM ${staged.rowsTable} WHERE features = 'ARCTIC | GAKKEL RIDGE' GROUP BY 1 ORDER BY 1`,
      10,
      call,
    );
    expect(byMethod.rows).toEqual([
      { methods: 'EMP', n: 1 },
      { methods: 'EMP | FTIR | LA-ICPMS', n: 1 },
      { methods: 'FTIR | LA-ICPMS', n: 2 },
    ]);
  });
});
