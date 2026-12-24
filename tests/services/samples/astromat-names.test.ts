/**
 * @fileoverview Astromat sample name normalization: all 74 Meteoritical Bulletin dense-collection-area
 * abbreviations (bidirectional), trailing `meteorite` stripping, `Apollo <5-digit>` stripping, and
 * guards for single-letter/short prefixes.
 * @module tests/services/samples/astromat-names
 */

import { describe, expect, it } from 'vitest';
import {
  astromatNormalizedForms,
  astromatVariants,
  foldAstromatPrefix,
  isSeparatorSensitiveForm,
  METEORITE_REGIONS,
} from '@/services/samples/astromat-names.js';

describe('METEORITE_REGIONS inventory', () => {
  it('covers all 74 Meteoritical Bulletin dense-collection-area regions on Astromat with unique codes', () => {
    expect(METEORITE_REGIONS).toHaveLength(74);
    const codes = METEORITE_REGIONS.map(({ code }) => code.toLowerCase());
    expect(new Set(codes).size).toBe(74);
  });

  it('round-trips every single region bidirectionally', () => {
    for (const region of METEORITE_REGIONS) {
      const [fullName] = region.fullNames;
      const sampleFull = `${fullName} 99001`;
      const fromFull = astromatNormalizedForms(sampleFull);
      const expectedCode =
        region.join === 'hyphen' || region.join === 'hyphen-or-space'
          ? `${region.code}-99001`
          : `${region.code} 99001`;
      expect(fromFull, `${fullName} -> ${expectedCode}`).toContain(expectedCode);

      const fromCode = astromatNormalizedForms(expectedCode);
      expect(fromCode, `${expectedCode} -> ${sampleFull}`).toContain(sampleFull);
    }
  });
});

describe('Meteoritical Bulletin abbreviations and guards', () => {
  it.each([
    ['Northwest Africa 7034', 'NWA 7034'],
    ['Allan Hills 84001', 'ALH 84001'],
    ['Allan Hills A76001', 'ALHA76001'],
    ['Allan Hills 85-1', 'ALH85-1'],
    ['Yamato 791197', 'Y-791197'],
    ['Yamato-791197', 'Y-791197'],
    ['Asuka 881020', 'A-881020'],
    ['Asuka 09004', 'A 09004'],
    ['Elephant Moraine 87711', 'EET 87711'],
    ['Elephant Moraine A79001', 'EETA79001'],
    ['Reckling Peak A78001', 'RKPA78001'],
    ['Meteorite Hills A78001', 'META78001'],
    ['Derrick Peak A78001', 'DRPA78001'],
    ['Bates Nunataks A78001', 'BTNA78001'],
    ['Mount Baldr A76001', 'MBRA76001'],
    ['Mt. Baldr A76001', 'MBRA76001'],
    ['Outpost Nunatak A80301', 'OTTA80301'],
    ['Purgatory Peak A77006', 'PGPA77006'],
    ['LaPaz Icefield 02205', 'LAP 02205'],
    ['La Paz Icefield 02205', 'LAP 02205'],
    ['Mount Prestrud 95400', 'PRE 95400'],
    ['Mt. Prestrud 95400', 'PRE 95400'],
    ['El M\u00e9dano 301', 'EM 301'],
    ['El Medano 301', 'EM 301'],
    ['Bowden N\u00e9v\u00e9 85800', 'BOW 85800'],
    ['Bowden Neve 85800', 'BOW 85800'],
    ["Abar al 'Uj 012", 'AaU 012'],
    ['Abar al Uj 012', 'AaU 012'],
    ["D'Angelo Bluff 06004", 'DNG 06004'],
    ['Al Huqf 011', 'AH 011'],
    ['Sandford Cliffs 03472', 'SAN 03472'],
    ['Caleta el Cobre 022', 'CeC 022'],
    ['Belgica 7901', 'B-7901'],
  ])('contracts %s to include %s', (input, expected) => {
    expect(astromatNormalizedForms(input)).toContain(expected);
  });

  it.each([
    ['CeC 025', 'Caleta el Cobre 025'],
    ['ALHA76001', 'Allan Hills A76001'],
    ['ALH A76001', 'Allan Hills A76001'],
    ['A-881020', 'Asuka 881020'],
    ['A 09004', 'Asuka 09004'],
    ['A 09004', 'A-09004'],
    ['A-881020', 'A 881020'],
    ['B-7904', 'Belgica 7904'],
    ['Y-791197', 'Yamato 791197'],
    ['SAN 03472', 'Sandford Cliffs 03472'],
    ['AH 011', 'Al Huqf 011'],
  ])('expands %s to include %s', (input, expected) => {
    expect(astromatNormalizedForms(input)).toContain(expected);
  });

  it('does not confuse Allan Hills 84001 with ALHA84001', () => {
    const forms = astromatNormalizedForms('Allan Hills 84001');
    expect(forms).toContain('ALH 84001');
    expect(forms).not.toContain('ALHA84001');
  });

  it.each([
    'A0002',
    'A0219',
    'C0002',
    'B 7904',
    'B7904',
    'Y791197',
    'San Angelo',
    'San Carlos',
    'Al Haggounia 001',
    'Yamato A',
    'Yamato B',
    'ALLAN HILLS METEORITE COLLECTION FIELD',
    'APOLLO 15',
    'APOLLO 17',
    'Apollo 13017',
    'meteorite',
    '   ',
  ])('leaves guarded input %j untransformed', (input) => {
    expect(astromatNormalizedForms(input)).toEqual([]);
  });

  it('marks region expansions as prefixOnly and preserves trailing space on bare prefixes', () => {
    const asukaBare = astromatVariants('Asuka');
    expect(asukaBare).toEqual([
      { form: 'A-', prefixOnly: true },
      { form: 'A ', prefixOnly: true },
    ]);
    expect(foldAstromatPrefix('A ')).toBe('a ');
    expect(foldAstromatPrefix('A-')).toBe('a-');
    expect(isSeparatorSensitiveForm('A 09004')).toBe(true);
    expect(isSeparatorSensitiveForm('A-881020')).toBe(true);
    expect(isSeparatorSensitiveForm('B-7904')).toBe(true);
    expect(isSeparatorSensitiveForm('Y-791197')).toBe(true);
    expect(isSeparatorSensitiveForm('NWA 7034')).toBe(false);
  });
});

describe('noise-word stripping', () => {
  it('strips standalone trailing meteorite and composes with region abbreviation', () => {
    expect(astromatNormalizedForms('murchison meteorite')).toEqual(['murchison']);
    expect(astromatNormalizedForms('Northwest Africa 7034 meteorite')).toEqual(
      expect.arrayContaining(['Northwest Africa 7034', 'NWA 7034']),
    );
  });

  it('strips Apollo before 5-digit Apollo numbers (with or without comma) only', () => {
    expect(astromatNormalizedForms('Apollo 15555')).toEqual(['15555']);
    expect(astromatNormalizedForms('Apollo 15,555')).toEqual(['15,555', '15555']);
    expect(astromatNormalizedForms('Apollo 62231')).toEqual(['62231']);
    expect(astromatNormalizedForms('Apollo 70215')).toEqual(['70215']);
    expect(astromatNormalizedForms('APOLLO 15')).toEqual([]);
    expect(astromatNormalizedForms('APOLLO 17')).toEqual([]);
  });
});
