/**
 * @fileoverview How a variable that a caller types leads to codes on record: pinned to a group, as
 * written, by another way to write it, and in any case. PetDB's whole list, and most of Astromat's.
 * @module tests/services/vocabulary/variable-matching
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { catalogVariables } from '@/services/vocabulary/variable-catalog.js';
import { matchVariable } from '@/services/vocabulary/variable-matching.js';
import { resolveVariables, type Vocabulary } from '@/services/vocabulary/vocabulary-service.js';
import { node } from '../../helpers/builders.js';
import { recordedVocabulary } from '../../helpers/vocabularies.js';

const PETDB = recordedVocabulary('petdb-vocabularies-variables-whole');
const ASTROMAT = recordedVocabulary('astromat-vocabularies-variables-some');

const LANTHANIDES = 'La Ce Pr Nd Sm Eu Gd Tb Dy Ho Er Tm Yb Lu'.split(' ');
const MAJOR_OXIDES = 'SiO2 TiO2 Al2O3 FeOT MnO MgO CaO Na2O K2O P2O5'.split(' ');

function codes(input: string, vocabulary: Vocabulary = PETDB): string[] {
  return resolveVariables([input], vocabulary).variables.map(({ code }) => code);
}

function similar(input: string, vocabulary: Vocabulary = PETDB): string[] {
  return resolveVariables([input], vocabulary).similar.map(({ term }) => term);
}

function refusal(inputs: readonly string[], vocabulary: Vocabulary = PETDB): McpError {
  try {
    resolveVariables(inputs, vocabulary);
  } catch (error) {
    if (error instanceof McpError) return error;
    throw error;
  }
  throw new Error(`${inputs.join(', ')} was not refused.`);
}

function candidatesOf({ data }: McpError): unknown[] {
  const candidates = data?.candidates as { term: string }[];
  return candidates.map(({ term }) => term);
}

describe('step 1, a group and a code', () => {
  it.each(['MAJ:Ni', 'MAJ::Ni', 'MAJ > Ni', 'MAJ>Ni', 'maj:Ni', 'MAJ: Ni', 'MAJ:ni', 'MAJ:nickel'])(
    'pins the group in %j',
    (input) => {
      const { variables } = resolveVariables([input], PETDB);
      expect(variables).toHaveLength(1);
      expect(variables[0]).toMatchObject({ code: 'Ni', groups: ['MAJ'], input });
    },
  );

  it('tells a mode from an end member', () => {
    expect(resolveVariables(['EM:OLIVINE'], ASTROMAT).variables[0]).toMatchObject({
      code: 'OLIVINE',
      groups: ['EM'],
      id: 'EM:OLIVINE',
    });
    expect(resolveVariables(['MODE:olivine'], ASTROMAT).variables[0]).toMatchObject({
      code: 'OLIVINE',
      groups: ['MODE'],
      id: 'MODE:OLIVINE',
    });
  });

  it.each(['XX:Ni', 'MAJ:Nd143_Nd144', 'MAJ:', ':Ni', 'IR:MgO'])('refuses %j', (input) => {
    expect(refusal([input]).data).toMatchObject({ reason: 'unknown_term', input });
  });
});

describe('a quantity made from others', () => {
  it.each([
    ['La/Sm', 'La and Sm'],
    ['Sr/Y', 'Sr and Y'],
    ['Al2O3 / TiO2', 'Al2O3 and TiO2'],
    ['Mg#', 'MgO and FeOT'],
    ['Mg number', 'MgO and FeOT'],
    ['Mg-number', 'MgO and FeOT'],
  ])('is refused with the two that give it: %s', (input, needed) => {
    const { data } = refusal([input]);
    expect(data).toMatchObject({ reason: 'unknown_term', input, candidates: [] });
    expect(data?.recovery).toEqual({
      hint: `Set variables to ${needed} in rockchem_build_sample_table, and work it out for each sample from the two.`,
    });
  });

  it.each(['a/b', 'La/zz', 'La/Sm/Yb', 'REE/Y', '/', 'Mg'.repeat(50)])(
    'has the nearest names where it is no ratio of two variables: %s',
    (input) => {
      const { data } = refusal([input]);
      expect(data).toMatchObject({ reason: 'unknown_term' });
      expect(data?.recovery).toBeUndefined();
    },
  );

  it('is itself where it is on record', () => {
    expect(codes('87Sr/86Sr')).toEqual(['Sr87_Sr86']);
  });

  it('reads total iron as each way to report it', () => {
    expect(codes('total iron')).toEqual(['FeOT', 'Fe2O3T']);
    expect(codes('Total iron', ASTROMAT)).toEqual(['FeOT', 'Fe2O3T', 'FeTOT']);
    const { variables } = resolveVariables(['total iron'], PETDB);
    // Each is wanted, so a table that requires all of them requires both.
    expect(variables.every(({ alternatives }) => alternatives === undefined)).toBe(true);
  });
});

describe('step 2, the code as written', () => {
  it.each([
    ['MgO', 'MgO'],
    [' MgO ', 'MgO'],
    ['Sr87_Sr86', 'Sr87_Sr86'],
    ['Sr87_Sr86(I)', 'Sr87_Sr86(I)'],
    ['FO[EM]', 'FO[EM]'],
    ['He3_He4(R/Ra)', 'He3_He4(R/Ra)'],
    ['C_(non-carb)', 'C_(non-carb)'],
  ])('reads %j', (input, code) => {
    expect(codes(input)).toEqual([code]);
  });

  it('comes before the table: FORSTERITE is one code, forsterite is two', () => {
    expect(codes('FORSTERITE')).toEqual(['FORSTERITE']);
    expect(codes('forsterite').toSorted()).toEqual(['FORSTERITE', 'FO[EM]'].toSorted());
  });

  it('reads the subscripts people paste', () => {
    expect(codes('SiO\u2082')).toEqual(['SiO2']);
    expect(codes('Al\u2082O\u2083')).toEqual(['Al2O3']);
  });
});

describe('carbon monoxide and cobalt', () => {
  it.each([PETDB, ASTROMAT])('are told apart in $database', (vocabulary) => {
    expect(codes('Co', vocabulary)).toEqual(['Co']);
    expect(codes('cobalt', vocabulary)).toEqual(['Co']);
    expect(codes('CO', vocabulary)).toEqual(['CO1']);
    expect(codes('carbon monoxide', vocabulary)).toEqual(['CO1']);
    // No code but `Co` is left when case is ignored.
    expect(codes('co', vocabulary)).toEqual(['Co']);
    expect(codes('CO2', vocabulary)).toEqual(['CO2']);
  });
});

describe('step 3, isotope notation', () => {
  it.each([
    ['87Sr/86Sr', 'Sr87_Sr86'],
    ['\u2078\u2077Sr/\u2078\u2076Sr', 'Sr87_Sr86'],
    ['Sr87/Sr86', 'Sr87_Sr86'],
    ['87sr/86sr', 'Sr87_Sr86'],
    ['87Sr / 86Sr', 'Sr87_Sr86'],
    ['Sr-87/Sr-86', 'Sr87_Sr86'],
    ['87Sr\u204486Sr', 'Sr87_Sr86'],
    ['143Nd/144Nd', 'Nd143_Nd144'],
    ['206Pb/204Pb', 'Pb206_Pb204'],
    ['187Os/188Os', 'Os187_Os188'],
    ['176Hf/177Hf', 'Hf176_Hf177'],
    ['207Pb/206Pb', 'Pb207_Pb206'],
    ['3He/4He', 'He3_He4'],
    ['4He/3He', 'He4_He3'],
    ['40Ar/39Ar', 'Ar40_Ar39'],
    ['87Sr/86Sr(i)', 'Sr87_Sr86(I)'],
    ['(87Sr/86Sr)i', 'Sr87_Sr86(I)'],
    ['(\u2078\u2077Sr/\u2078\u2076Sr)\u1d62', 'Sr87_Sr86(I)'],
    ['initial 87Sr/86Sr', 'Sr87_Sr86(I)'],
    ['87Sr/86Sr(t)', 'Sr87_Sr86(T)'],
  ])('reads %j as %s', (input, code) => {
    expect(codes(input)).toEqual([code]);
  });

  it.each([
    ['eNd', 'E_Nd'],
    ['epsilon Nd', 'E_Nd'],
    ['Epsilon Nd', 'E_Nd'],
    ['\u03b5Nd', 'E_Nd'],
    ['\u025bNd', 'E_Nd'],
    ['\u03b5 Nd', 'E_Nd'],
    ['\u03f5Nd', 'E_Nd'],
    ['eNd(t)', 'E_Nd(T)'],
    ['\u03b5Nd(t)', 'E_Nd(T)'],
    ['eHf', 'E_Hf'],
    ['\u03b3Os', 'G_Os'],
    ['d18O', 'DELTA_O18'],
    ['\u03b418O', 'DELTA_O18'],
    ['\u03b4\u00b9\u2078O', 'DELTA_O18'],
    ['\ud835\udeff18O', 'DELTA_O18'],
    ['delta 18O', 'DELTA_O18'],
    ['delta O18', 'DELTA_O18'],
    ['delta-18O', 'DELTA_O18'],
    ['d34S', 'DELTA_S34'],
    ['d11B', 'DELTA_B11'],
    ['\u03b4D', 'DELTA_D'],
    ['\u03bc142Nd', 'MU_Nd142'],
    ['\u00b5142Nd', 'MU_Nd142'],
  ])('reads %j as %s', (input, code) => {
    expect(codes(input)).toEqual([code]);
  });

  it.each([
    ['\u03b554Cr', 'E_Cr54'],
    ['e54Cr', 'E_Cr54'],
    ['\u03b5\u2075\u2074Cr', 'E_Cr54'],
    ['epsilon 50Ti', 'E_Ti50'],
    ['\u03b5182W', 'E_W182'],
    ['\u039417O', 'CAP_DELTA_O17'],
    ['\u220617O', 'CAP_DELTA_O17'],
    ['\u0394\u00b9\u2077O', 'CAP_DELTA_O17'],
    ['cap delta 17O', 'CAP_DELTA_O17'],
    ['capital delta 17O', 'CAP_DELTA_O17'],
    ['\u03b417O', 'DELTA_O17'],
    ['26Al/27Al', 'Al26_Al27'],
    ['D/H', 'D_H'],
  ])('reads %j on Astromat as %s', (input, code) => {
    expect(codes(input, ASTROMAT)).toEqual([code]);
  });

  it('reads D17O as both deltas', () => {
    expect(codes('D17O', ASTROMAT).toSorted()).toEqual(['CAP_DELTA_O17', 'DELTA_O17']);
  });

  it('reads the symbol of an element before a notation', () => {
    expect(codes('Dy')).toEqual(['Dy']);
    expect(codes('dy')).toEqual(['Dy']);
    expect(codes('Eu')).toEqual(['Eu']);
    expect(codes('Er')).toEqual(['Er']);
    expect(codes('Gd')).toEqual(['Gd']);
  });

  it('reads the ratio against air', () => {
    expect(codes('R/Ra')).toEqual(['He3_He4(R/Ra)']);
    expect(codes('r/ra')).toEqual(['He3_He4(R/Ra)']);
  });
});

describe('step 3, names and groups', () => {
  it.each([
    ['nickel', 'Ni'],
    ['Lanthanum', 'La'],
    ['aluminium', 'Al'],
    ['aluminum', 'Al'],
    ['sulphur', 'S'],
    ['caesium', 'Cs'],
    ['loss on ignition', 'LOI'],
    ['Water', 'H2O'],
    ['age', 'AGE'],
    ['temperature', 'TEMP'],
    ['pressure', 'PRESS'],
  ])('reads %j as %s', (input, code) => {
    expect(codes(input)).toEqual([code]);
  });

  it.each([
    ['FeO*', 'FeOT'],
    ['FeOt', 'FeOT'],
    ['FeO(T)', 'FeOT'],
    ['total iron as FeO', 'FeOT'],
    ['Fe2O3*', 'Fe2O3T'],
    ['Fe2O3t', 'Fe2O3T'],
    ['Fe\u2082O\u2083*', 'Fe2O3T'],
    ['total iron as Fe2O3', 'Fe2O3T'],
    ['FeO', 'FeO'],
    ['Fe2O3', 'Fe2O3'],
    ['iron', 'Fe'],
    ['Fe', 'Fe'],
  ])('keeps the forms of iron apart: %j is %s', (input, code) => {
    expect(codes(input)).toEqual([code]);
    expect(codes(input, ASTROMAT)).toEqual([code]);
  });

  it('reads total iron as Fe where the database has it', () => {
    expect(codes('total iron as Fe', ASTROMAT)).toEqual(['FeTOT']);
  });

  it.each([
    ['albite', 'AB'],
    ['anorthite', 'AN'],
    ['enstatite', 'EN'],
    ['fayalite', 'FA'],
    ['ferrosilite', 'FS'],
    ['forsterite', 'FO'],
    ['orthoclase', 'OR'],
    ['wollastonite', 'WO'],
  ])('reads %s and %s as both codes PetDB files the end member under', (name, short) => {
    const both = [`${short}[EM]`, name.toUpperCase()].toSorted();
    const asTyped = `${short.charAt(0)}${short.charAt(1).toLowerCase()}`;
    expect(codes(name).toSorted()).toEqual(both);
    expect(codes(asTyped).toSorted()).toEqual(both);
    for (const { groups } of resolveVariables([name], PETDB).variables) {
      expect(groups).toEqual(['EM']);
    }
  });

  it.each([
    ['Fo', PETDB, ['FO[EM]', 'FORSTERITE']],
    ['EM:forsterite', PETDB, ['FO[EM]', 'FORSTERITE']],
    // Written for both deltas where Greek letters are missing.
    ['D17O', ASTROMAT, ['CAP_DELTA_O17', 'DELTA_O17']],
  ])('gives each code of %s the others that answer it as well', (input, vocabulary, expected) => {
    const { variables } = resolveVariables([input], vocabulary);
    expect(variables.map(({ code }) => code).toSorted()).toEqual(expected.toSorted());
    for (const { code, alternatives } of variables) {
      expect(alternatives).toEqual(expected.filter((other) => other !== code));
    }
  });

  it.each(['REE', 'major oxides', 'REE:lanthanides', 'MgO', 'FO[EM]'])(
    'gives no alternatives for %s, where every code is one that was asked for',
    (input) => {
      const { variables } = resolveVariables([input], PETDB);
      expect(variables.length).toBeGreaterThan(0);
      for (const variable of variables) expect(variable).not.toHaveProperty('alternatives');
    },
  );

  it('reads an end member on Astromat, which has one code for it', () => {
    // The code is a mode there as well.
    expect(resolveVariables(['Fo'], ASTROMAT).variables).toMatchObject([
      { code: 'FORSTERITE', groups: ['EM'] },
    ]);
  });

  it.each([PETDB, ASTROMAT])('expands REE to the 14 lanthanides in $database', (vocabulary) => {
    const { variables } = resolveVariables(['REE'], vocabulary);
    expect(variables.map(({ code }) => code)).toEqual(LANTHANIDES);
    expect(variables.every(({ input }) => input === 'REE')).toBe(true);
    expect(codes('rare earth elements', vocabulary)).toEqual(LANTHANIDES);
  });

  it.each([PETDB, ASTROMAT])('expands major oxides in $database', (vocabulary) => {
    expect(codes('major oxides', vocabulary)).toEqual(MAJOR_OXIDES);
    expect(codes('Major Oxides', vocabulary)).toEqual(MAJOR_OXIDES);
  });

  it('leaves out of a group what the database lacks', () => {
    // Made up: a database that measured two of the lanthanides.
    const vocabulary: Vocabulary = {
      database: 'petdb',
      nodes: [node(['REE', 'La']), node(['REE', 'Yb'])],
    };
    expect(codes('REE', vocabulary)).toEqual(['La', 'Yb']);
  });
});

describe('step 4, the code in any case', () => {
  it.each([
    ['mgo', 'MgO'],
    ['SIO2', 'SiO2'],
    ['feot', 'FeOT'],
    ['ni', 'Ni'],
    ['e_nd', 'E_Nd'],
    ['press', 'PRESS'],
    ['olivine', 'OLIVINE'],
  ])('reads %j as %s', (input, code) => {
    expect(codes(input)).toEqual([code]);
  });

  it('is used where the element with that symbol is not on record', () => {
    // Total carbon, and no technetium.
    expect(codes('tc', ASTROMAT)).toEqual(['TC']);
  });

  it('is ambiguous where two spellings are left', () => {
    // Made up: two codes that differ in case alone.
    const vocabulary: Vocabulary = {
      database: 'petdb',
      nodes: [node(['VO', 'ABc']), node(['VO', 'AbC'], { approxValues: 9 })],
    };
    expect(codes('ABc', vocabulary)).toEqual(['ABc']);
    const error = refusal(['abc'], vocabulary);
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(candidatesOf(error).toSorted()).toEqual(['ABc', 'AbC']);
  });
});

describe('a code in several groups', () => {
  it('is one variable among the groups of mass fractions', () => {
    for (const input of ['Ni', 'nickel', 'ni']) {
      const { variables } = resolveVariables([input], PETDB);
      expect(variables).toHaveLength(1);
      expect(variables[0]).toMatchObject({ code: 'Ni', id: 'Ni' });
      expect(variables[0]?.groups.toSorted()).toEqual(['MAJ', 'TE']);
    }
    expect(resolveVariables(['Ba'], PETDB).variables[0]?.groups.toSorted()).toEqual(['REE', 'TE']);
  });

  it('means the mass fraction, and lists the mode of the same name', () => {
    const { similar: others, variables } = resolveVariables(['SiO2'], ASTROMAT);
    expect(variables).toMatchObject([{ code: 'SiO2', groups: ['MAJ'], id: 'SiO2' }]);
    expect(others.map(({ filter, term }) => [filter, term])).toEqual([['variables', 'MODE:SiO2']]);
  });

  it('is ambiguous between a mode and an end member', () => {
    const error = refusal(['olivine'], ASTROMAT);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ValidationError });
    expect(error.data).toMatchObject({ reason: 'ambiguous_term', field: 'variables' });
    expect(candidatesOf(error).toSorted()).toEqual(['EM:OLIVINE', 'MODE:OLIVINE']);
    // Each candidate is an input that works.
    expect(codes('EM:OLIVINE', ASTROMAT)).toEqual(['OLIVINE']);
  });

  it('is ambiguous for a ratio that two isotope groups hold', () => {
    const error = refusal(['206Pb/238U']);
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(candidatesOf(error)).toEqual(['IR:Pb206_U238', 'US:Pb206_U238']);
    expect(resolveVariables(['US:206Pb/238U'], PETDB).variables).toMatchObject([
      { code: 'Pb206_U238', groups: ['US'] },
    ]);
  });
});

describe('forms that were not used', () => {
  it('hold the corrected forms of a ratio, which are other variables', () => {
    expect(codes('87Sr/86Sr')).toEqual(['Sr87_Sr86']);
    expect(similar('87Sr/86Sr').toSorted()).toEqual(['Sr87_Sr86(I)', 'Sr87_Sr86(T)']);
    expect(similar('eNd')).toContain('E_Nd(T)');
    expect(similar('eNd', ASTROMAT)).toEqual(
      expect.arrayContaining(['E_Nd(0)', 'E_Nd(I)', 'E_Nd(T)']),
    );
  });

  it('hold the measured ratio when a corrected form was asked for', () => {
    expect(similar('Sr87_Sr86(I)').toSorted()).toEqual(['Sr87_Sr86', 'Sr87_Sr86(T)']);
  });

  it('hold none that was asked for as well', () => {
    const { similar: others } = resolveVariables(['Sr87_Sr86', 'Sr87_Sr86(I)'], PETDB);
    expect(others.map(({ term }) => term)).toEqual(['Sr87_Sr86(T)']);
  });

  it('are none for a plain oxide', () => {
    expect(similar('MgO')).toEqual([]);
  });
});

describe('several variables', () => {
  it('come back in the order given, a group together', () => {
    const { variables } = resolveVariables(['Yb', 'major oxides', 'REE'], PETDB);
    expect(variables.map(({ code }) => code)).toEqual([
      'Yb',
      ...MAJOR_OXIDES,
      ...LANTHANIDES.filter((code) => code !== 'Yb'),
    ]);
  });

  it('count once when asked for twice', () => {
    const { variables } = resolveVariables(['MgO', 'mgo', 'nickel', 'Ni', 'MgO'], PETDB);
    expect(variables.map(({ code, input }) => [code, input])).toEqual([
      ['MgO', 'MgO'],
      ['Ni', 'nickel'],
    ]);
  });

  /** Codes of PetDB's trace elements that are no lanthanides, enough to reach the limit. */
  const TRACE = 'Ba Rb Sr Zr Nb Y Hf Ta Th U Pb Cr V Sc Cu Zn Ga'.split(' ');

  it('are at most 40 after groups are expanded', () => {
    const inputs = ['REE', 'major oxides', ...TRACE.slice(0, 16)];
    expect(resolveVariables(inputs, PETDB).variables).toHaveLength(40);
    const error = refusal(['REE', 'major oxides', ...TRACE]);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ValidationError });
    expect(error.data).toMatchObject({ reason: 'too_many_variables', count: 41, limit: 40 });
  });

  it('count toward the limit once each', () => {
    const inputs = ['REE', 'major oxides', ...TRACE.slice(0, 16), 'MgO', 'lanthanides'];
    expect(resolveVariables(inputs, PETDB).variables).toHaveLength(40);
  });

  it('fail for one unknown among them, which is named', () => {
    expect(refusal(['MgO', 'Mg#', 'Ni']).data).toMatchObject({
      reason: 'unknown_term',
      field: 'variables',
      input: 'Mg#',
    });
  });
});

describe('a variable that nothing fits', () => {
  it.each(['neodynium', 'Neodymuim'])('gives the nearest by plain meaning: %s', (input) => {
    const error = refusal([input]);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.NotFound });
    const candidates = candidatesOf(error);
    expect(candidates).toHaveLength(5);
    expect(candidates).toContain('Nd');
  });

  it('gives the nearest codes', () => {
    expect(candidatesOf(refusal(['TiO3']))).toContain('TiO2');
  });

  it.each(['LREE', 'Mg number', 'La/Yb', 'K2O/TiO2', 'Eu/Eu*', 'trace elements', '-', '/', '87Sr'])(
    'refuses %j, and matches no part of a code',
    (input) => {
      expect(refusal([input]).data).toMatchObject({ reason: 'unknown_term', input });
    },
  );

  it('refuses part of a code, though a term with it would be found', () => {
    expect(refusal(['Sr87']).data?.reason).toBe('unknown_term');
  });

  it('gives candidates that work as input', () => {
    for (const input of ['LREE', 'oliv', 'spinle', 'E_Ndd', 'Sr/Y']) {
      for (const candidate of candidatesOf(refusal([input], ASTROMAT))) {
        expect(() => resolveVariables([String(candidate)], ASTROMAT)).not.toThrow();
      }
    }
  });
});

describe('every code on record', () => {
  it.each([PETDB, ASTROMAT])('is found in $database under its group', (vocabulary) => {
    const all = vocabulary.nodes.filter(({ path }) => path.length === 2);
    const catalog = catalogVariables(vocabulary.nodes);
    const missed = all.filter(({ path: [group, code] }) => {
      const match = matchVariable(`${group}:${code}`, catalog);
      if (match.outcome !== 'found') return true;
      return match.variables.length !== 1 || match.variables[0].code.trim() !== code;
    });
    expect(missed.map(({ path }) => path.join(':'))).toEqual([]);
  });

  it('keeps a trailing space for the request', () => {
    const { variables } = resolveVariables(['calcio-olivine'], ASTROMAT);
    expect(variables).toMatchObject([{ code: 'CALCIO-OLIVINE ' }]);
  });
});
