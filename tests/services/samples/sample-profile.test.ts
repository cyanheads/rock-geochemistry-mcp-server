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
  it('decodes comments once while leaving identifiers and matching text intact', () => {
    const entry = {
      sampleId: 'A&amp;B',
      sampleName: 'M&lt;X',
      sampleComment: 'size &lt;5\n  SiO<SUB>2</SUB> &amp;gt; p<2.2',
    };
    expect(profileOf(entry)).toMatchObject({
      id: 'A&amp;B',
      names: [{ name: 'M&lt;X' }],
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
