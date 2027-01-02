/**
 * @fileoverview How a recorded sample becomes the profile the tools show, over records of both
 * databases, and over made-up ones for the ways a field can be empty.
 * @module tests/services/samples/sample-profile
 */

import { describe, expect, it } from 'vitest';
import { sampleRecordSchema } from '@/services/earthchem/earthchem-schemas.js';
import { toSampleProfile } from '@/services/samples/sample-profile.js';
import type { DatabaseId } from '@/services/types.js';
import { recorded, recordedEntry } from '../../helpers/recorded.js';

/** A profile through the client's own schema. */
function profileOf(entry: Record<string, unknown>, database: DatabaseId = 'petdb') {
  return toSampleProfile(sampleRecordSchema.parse(entry), database);
}

/** What a profile has when the record holds nothing but an ID. */
const BARE = {
  classifications: [],
  database: 'petdb',
  features: [],
  id: 'made-up',
  identifiers: [],
  names: [],
  tectonicSettings: [],
};

describe('a recorded sample of PetDB', () => {
  it('decodes sample entities and citationCode while leaving IDs, tags, and LaTeX intact (#42)', () => {
    const entry = {
      sampleId: 'A&amp;B',
      sampleName: 'M&lt;X <SUB>2</SUB> {o}',
      rootParent: 'DRAKE&CURTIS1987 &AMP; P&V',
      sampleExpedition: 'EXP &GT;10',
      sampleGeoFeatures: [
        { name: 'NORTH &AMP; SOUTH', type: 'ARC&nbsp;ZONE' },
        { name: '&nbsp;', type: 'OCEAN' },
      ],
      sampleGeologicSettings: ['SPREADING &AMP; RIFT', '&nbsp;'],
      sampleNames: [
        { sampleName: '24149#&LT;20UM', citationCode: 'BORGSTR{O}M,1912' },
        { sampleName: '24149#<20UM', citationCode: 'BORGSTR{O}M,1912' },
        { sampleName: 'M<X <SUB>2</SUB> {o}', citationCode: 'DEL&#317;ANGELO, 1995' },
        { sampleName: '65500,4#&GT;150UM', citationCode: '<sub></sub>' },
      ],
      sampleTaxons: [
        {
          citationCode: 'BORGSTR{O}M,1912',
          name: 'Soil &LT;1 MM',
          type: 'LUNAR:REGOLITH &AMP; SOIL',
        },
        {
          citationCode: 'DEL&#317;ANGELO, 1995',
          name: '&GT;10 MM',
          type: 'LUNAR',
        },
      ],
      sampleComment: 'size &lt;5\n  SiO<SUB>2</SUB> &amp;gt; p<2.2',
    };
    expect(profileOf(entry)).toEqual({
      ...BARE,
      id: 'A&amp;B',
      parent: 'DRAKE&CURTIS1987 & P&V',
      expedition: 'EXP >10',
      features: [{ name: 'NORTH & SOUTH', type: 'ARC ZONE' }],
      tectonicSettings: ['SPREADING & RIFT'],
      names: [
        { name: '24149#<20UM', source: 'BORGSTROM,1912' },
        { name: 'M<X <SUB>2</SUB> {o}', source: 'DEL\u013dANGELO, 1995' },
        { name: '65500,4#>150UM' },
      ],
      classifications: [
        { path: 'LUNAR > REGOLITH & SOIL > Soil <1 MM', source: 'BORGSTROM,1912' },
        { path: 'LUNAR > >10 MM', source: 'DEL\u013dANGELO, 1995' },
      ],
      comment: 'size <5\n  SiO2 &gt; p<2.2',
    });
  });

  it('has every name with the paper that used it, and the depth it came from', () => {
    expect(profileOf(recordedEntry('petdb-samples-profile-names'))).toEqual({
      id: '3ed01b2f00d103d14fc020557a7c6ee2',
      database: 'petdb',
      names: [
        { name: 'ALV 526-6', source: 'GALE, 2013' },
        { name: '526-6', source: 'LANGMUIR, 1977' },
        { name: 'VG3402', source: 'MELSON, 2003' },
        { name: 'ALV-526-6', source: 'SELO, 1979' },
      ],
      parent: 'ALV0526-006',
      classifications: [{ path: 'igneous > volcanic > mafic > BASALT', source: 'GALE, 2013' }],
      features: [
        { name: 'ATLANTIC', type: 'OCEAN' },
        { name: 'MID-ATLANTIC RIDGE', type: 'SPREADING_CENTER' },
      ],
      tectonicSettings: ['SPREADING CENTER'],
      identifiers: [],
      latitude: 36.818,
      longitude: -33.244,
      elevationM: { min: -2604 },
      expedition: 'ALV0526',
    });
  });

  it('shows nothing of the placeholder that its collection holds', () => {
    const entry = recordedEntry('petdb-samples-profile-names');
    expect(entry.sampleCollection).toBe('Test');
    expect(JSON.stringify(profileOf(entry))).not.toMatch(/"Test"|collection/i);
  });

  it('is no sample under an ID that is not assigned', () => {
    expect(recorded('petdb-samples-profile-unassigned').data).toEqual([]);
  });
});

describe('a recorded sample of Astromat', () => {
  it('goes by the name of the meteorite before the name one paper used', () => {
    expect(profileOf(recordedEntry('astromat-samples-profile-allende'), 'astromat')).toEqual({
      id: 'WwlfCHUBT57IHjVo5rQ6',
      database: 'astromat',
      names: [{ name: 'Allende' }, { name: 'AILE' }],
      parent: 'Allende',
      classifications: [{ path: 'METEORITE > Chondrite (Carbonaceous) > CV > CV3' }],
      features: [{ name: 'Mexico', type: 'COUNTRY' }],
      tectonicSettings: [],
      identifiers: [
        {
          type: 'METBULL',
          value: '2278',
          url: 'https://www.lpi.usra.edu/meteor/metbull.php?code=2278',
        },
      ],
    });
  });

  it('has one name where the parent and the sample share it, and both its catalog entries', () => {
    const profile = profileOf(recordedEntry('astromat-samples-profile'), 'astromat');
    expect(profile.names).toEqual([{ name: '15555' }]);
    expect(profile.expedition).toBe('APOLLO 15');
    expect(profile.identifiers.map(({ type, value }) => [type, value])).toEqual([
      ['JSC-LUNAR', '15555'],
      ['DPSC', '15555'],
    ]);
  });
});

describe('the parts of a profile', () => {
  it('are every field a record can hold', () => {
    expect(
      profileOf({
        sampleId: 'made-up',
        rootParent: ' HAUL-1 ',
        sampleComment: ' PILLOW ',
        sampleElevationMax: '-2500',
        sampleElevationMin: -2604.5,
        sampleExpedition: ' EWI9309 ',
        sampleGeoFeatures: [{ name: ' ICELAND ', type: 'COUNTRY' }, { name: 'AXIAL' }],
        sampleGeologicAgeAge: ' MIOCENE ',
        sampleGeologicSettings: [' RIFT ', 'SEAMOUNT'],
        sampleGeometry: { coordinates: [0, 0], type: 'point' },
        sampleIdentifiers: [{ identifier: ' 1 ' }],
        sampleName: ' S-1 ',
        sampleRockTexture: ' APHYRIC ',
      }),
    ).toEqual({
      ...BARE,
      comment: 'PILLOW',
      elevationM: { max: -2500, min: -2604.5 },
      expedition: 'EWI9309',
      features: [{ name: 'ICELAND', type: 'COUNTRY' }, { name: 'AXIAL' }],
      geologicAge: 'MIOCENE',
      identifiers: [{ type: 'unrecorded', value: '1' }],
      latitude: 0,
      longitude: 0,
      names: [{ name: 'S-1' }],
      parent: 'HAUL-1',
      tectonicSettings: ['RIFT', 'SEAMOUNT'],
      texture: 'APHYRIC',
    });
  });

  it('keep an elevation of zero', () => {
    expect(profileOf({ sampleId: 'made-up', sampleElevationMin: 0 }).elevationM).toEqual({
      min: 0,
    });
    expect(profileOf({ sampleId: 'made-up', sampleElevationMax: 0 }).elevationM).toEqual({
      max: 0,
    });
  });

  it('orders inverted elevation bounds so min is never above max', () => {
    // Live PetDB ALV-519-4-1 records sampleElevationMin: -2690, sampleElevationMax: -2705.
    const alv = profileOf(recordedEntry('petdb-samples-profile-alv-519-4-1'));
    expect(alv.elevationM).toEqual({ min: -2705, max: -2690 });

    expect(
      profileOf({ sampleId: 'made-up', sampleElevationMin: 500, sampleElevationMax: 100 })
        .elevationM,
    ).toEqual({ min: 100, max: 500 });

    expect(
      profileOf({ sampleId: 'made-up', sampleElevationMin: 0, sampleElevationMax: -10 }).elevationM,
    ).toEqual({ min: -10, max: 0 });

    expect(
      profileOf({ sampleId: 'made-up', sampleElevationMin: -2757, sampleElevationMax: -2757 })
        .elevationM,
    ).toEqual({ min: -2757, max: -2757 });

    // Single-ended bounds stay single-ended without fabricating or swapping keys.
    expect(profileOf({ sampleId: 'made-up', sampleElevationMin: 155 }).elevationM).toEqual({
      min: 155,
    });
    expect(profileOf({ sampleId: 'made-up', sampleElevationMax: -2500 }).elevationM).toEqual({
      max: -2500,
    });
  });

  it('do not take the parent of a PetDB sample for a name', () => {
    expect(
      profileOf({ sampleId: 'made-up', rootParent: 'HOLE-1', sampleName: 'S-1' }).names,
    ).toEqual([{ name: 'S-1' }]);
  });

  it('give a name its paper once, and once for each paper', () => {
    const { names } = profileOf({
      sampleId: 'made-up',
      sampleName: 'S-1',
      sampleNames: [
        { sampleName: 'S-1', citationCode: 'DOE, 1990' },
        { sampleName: 'S-1', citationCode: 'DOE, 1990' },
        { sampleName: 'S-1', citationCode: 'ROE, 1995' },
        { sampleName: 's 1', citationCode: null },
        { sampleName: null, citationCode: 'POE, 1999' },
      ],
    });
    expect(names).toEqual([
      { name: 'S-1', source: 'DOE, 1990' },
      { name: 'S-1', source: 'ROE, 1995' },
      { name: 's 1' },
    ]);
  });

  it('give several classifications, each with its source and in the form a filter takes', () => {
    const { classifications } = profileOf({
      sampleId: 'made-up',
      sampleTaxons: [
        { citationCode: 'DOE, 1990', name: 'BASALT', type: 'igneous:volcanic:mafic' },
        { citationCode: 'DOE, 1990', name: 'BASALT', type: 'igneous:volcanic:mafic' },
        { citationCode: 'ROE, 1995', name: 'THOLEIITE', type: 'igneous:volcanic:mafic' },
        { citationCode: 'POE, 1999', name: null, type: 'igneous:volcanic' },
        { citationCode: 'POE, 1999', name: 'KIMBERLITE', type: null },
        { citationCode: 'POE, 1999', name: null, type: '' },
      ],
    });
    expect(classifications).toEqual([
      { path: 'igneous > volcanic > mafic > BASALT', source: 'DOE, 1990' },
      { path: 'igneous > volcanic > mafic > THOLEIITE', source: 'ROE, 1995' },
      { path: 'igneous > volcanic', source: 'POE, 1999' },
      { path: 'KIMBERLITE', source: 'POE, 1999' },
    ]);
  });

  // `nr` stands in 1,786 of the recorded analyses.
  it.each(['nr', 'UNKNOWN', 'N/A', 'not given'])('leave out the expedition %j', (text) => {
    expect(profileOf({ sampleId: 'made-up', sampleExpedition: text })).toEqual(BARE);
  });

  it('read tephra, volcano, and volcanoNumber on PetDB profiles and omit them on Astromat (#41)', () => {
    expect(profileOf(recordedEntry('petdb-samples-profile-mer108c'))).toMatchObject({
      id: '046a6204f43432f0f7869ac1eab012d9',
      comment: 'PUMICE #3',
      tephra: 'PUMICE #3',
      volcano: 'BOSET-BERICHA',
      volcanoNumber: '221210',
    });
    expect(profileOf(recordedEntry('petdb-samples-profile-aluto'))).toMatchObject({
      id: 'df7e3b8f524c2fc18ed20498ab896719',
      comment: 'A01_A8',
      tephra: 'A01_A8',
      volcano: 'ALUTO',
      volcanoNumber: '221270',
    });
    const suswa = profileOf(recordedEntry('petdb-samples-profile-suswa'));
    expect(suswa).toMatchObject({
      id: '6314e826f99be7f90ee94cefef033f16',
      comment: 'RING TRENCH GROUP',
      volcano: 'SUSWA',
      volcanoNumber: '222110',
    });
    expect(suswa).not.toHaveProperty('tephra');

    // Decodes HTML entities and keeps non-placeholder values like "NA (#3)" and "NG'EJU TUFF".
    expect(
      profileOf({
        sampleId: 'made-up',
        sampleComment: 'COLLECTED <1 HR &amp; FRESH\n  LINE 2',
        tephraName: ' NA (#3) ',
        tephraVolcanoSource: ' BOSET &AMP; BERICHA ',
        tephraVolcanoNumber: 221210,
      }),
    ).toMatchObject({
      comment: 'COLLECTED <1 HR & FRESH\n  LINE 2',
      tephra: 'NA (#3)',
      volcano: 'BOSET & BERICHA',
      volcanoNumber: '221210',
    });

    for (const placeholder of ['UNKNOWN', 'N/A', 'not given', 'nr', '&nbsp;nr&nbsp;']) {
      expect(
        profileOf({
          sampleId: 'made-up',
          sampleComment: placeholder,
          tephraName: placeholder,
          tephraVolcanoSource: placeholder,
          tephraVolcanoNumber: placeholder,
        }),
      ).toEqual(BARE);
    }

    const apollo = profileOf(recordedEntry('astromat-samples-profile'), 'astromat');
    expect(apollo).not.toHaveProperty('comment');
    expect(apollo).not.toHaveProperty('tephra');
    expect(apollo).not.toHaveProperty('volcano');
    expect(apollo).not.toHaveProperty('volcanoNumber');
  });
});

describe('a field with nothing in it', () => {
  const TEXTS = [
    'rootParent',
    'sampleComment',
    'sampleElevationMax',
    'sampleElevationMin',
    'sampleExpedition',
    'sampleGeologicAgeAge',
    'sampleName',
    'sampleRockTexture',
    'tephraName',
    'tephraVolcanoNumber',
    'tephraVolcanoSource',
  ];
  const LISTS = [
    'sampleGeoFeatures',
    'sampleGeologicSettings',
    'sampleIdentifiers',
    'sampleNames',
    'sampleTaxons',
  ];

  it.each(['petdb', 'astromat'] as const)('is absent from a profile of %s', (database) => {
    const bare = { ...BARE, database };
    expect(profileOf({ sampleId: 'made-up' }, database)).toEqual(bare);
    for (const nothing of [null, '', '  ']) {
      for (const field of TEXTS) {
        const profile = profileOf({ sampleId: 'made-up', [field]: nothing }, database);
        expect(profile, field).toStrictEqual(bare);
      }
    }
    for (const nothing of [null, []]) {
      for (const field of LISTS) {
        const profile = profileOf({ sampleId: 'made-up', [field]: nothing }, database);
        expect(profile, field).toStrictEqual(bare);
      }
    }
  });

  it.each([null, {}, { coordinates: null }, { coordinates: [] }, { coordinates: [null, 45] }])(
    'is a place recorded as %j',
    (sampleGeometry) => {
      expect(profileOf({ sampleId: 'made-up', sampleGeometry })).toStrictEqual(BARE);
    },
  );

  it('is an entry of a list whose text is missing', () => {
    expect(
      profileOf({
        sampleId: 'made-up',
        sampleGeoFeatures: [{ name: null, type: 'OCEAN' }],
        sampleGeologicSettings: [null, ''],
        sampleIdentifiers: [{ identifier: '', identifierType: 'IGSN', link: 'https://igsn.org/' }],
      }),
    ).toStrictEqual(BARE);
  });
});
