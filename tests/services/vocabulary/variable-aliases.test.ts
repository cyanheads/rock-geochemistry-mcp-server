/**
 * @fileoverview The plain meanings of codes, and the promise that every meaning works as input. Which
 * inputs lead to which codes is in `variable-matching.test.ts`.
 * @module tests/services/vocabulary/variable-aliases
 */

import { describe, expect, it } from 'vitest';
import { variableLabel } from '@/services/vocabulary/variable-aliases.js';
import { catalogVariables } from '@/services/vocabulary/variable-catalog.js';
import { resolveVariables } from '@/services/vocabulary/vocabulary-service.js';
import { recordedVocabulary } from '../../helpers/vocabularies.js';

describe('the meaning of a code', () => {
  it.each([
    ['TE', 'Ni', 'nickel'],
    ['TE', 'Tc', 'technetium'],
    ['US', 'Ac227', 'actinium-227'],
    ['MAJ', 'FeOT', 'total iron as FeO'],
    ['MAJ', 'Fe2O3T', 'total iron as Fe2O3'],
    ['MAJ', 'LOI', 'loss on ignition'],
    ['MAJ', 'MgO', 'magnesium oxide'],
    ['MAJ', 'FeO', 'iron(II) oxide'],
    ['MAJ', 'Fe2O3', 'iron(III) oxide'],
    ['VO', 'CO1', 'carbon monoxide'],
    ['IR', 'Sr87_Sr86', '87Sr/86Sr'],
    ['IR', 'Sr87_Sr86(I)', 'initial 87Sr/86Sr'],
    ['IR', 'Sr87_Sr86(T)', 'age-corrected 87Sr/86Sr'],
    ['IR', 'E_Nd', 'epsilon neodymium'],
    ['IR', 'E_Nd(T)', 'age-corrected epsilon neodymium'],
    ['IR', 'E_Nd(0)', 'present-day epsilon neodymium'],
    ['IS', 'DELTA_O18', 'delta 18O'],
    ['IS', 'CAP_DELTA_O17', 'capital delta 17O'],
    ['IS', 'E_Cr54', 'epsilon 54Cr'],
    ['EM', 'FO[EM]', 'forsterite end member'],
    ['EM', 'FORSTERITE', 'forsterite end member'],
    ['MODE', 'OL[MODE]', 'modal olivine'],
  ])('%s:%s is %s', (group, code, label) => {
    expect(variableLabel(group, code)).toBe(label);
  });

  it('is left out where none is known', () => {
    expect(variableLabel('MAJ', 'SLFA')).toBeUndefined();
    expect(variableLabel('EM', 'JD[EM]')).toBeUndefined();
    expect(variableLabel('ORG', 'PAH')).toBeUndefined();
  });

  it('is no element for a mineral group, where a symbol means something else', () => {
    // Astromat files a mode and an end member as `Fe`.
    expect(variableLabel('MODE', 'Fe')).toBeUndefined();
    expect(variableLabel('EM', 'Si')).toBeUndefined();
  });

  it('is no isotope for a gas', () => {
    expect(variableLabel('VO', 'H2')).toBeUndefined();
    expect(variableLabel('VO', 'N2')).toBeUndefined();
    expect(variableLabel('VO', 'O2')).toBeUndefined();
  });
});

describe('every meaning works as input', () => {
  it.each(['petdb-vocabularies-variables-whole', 'astromat-vocabularies-variables-some'])(
    'in %s, for the code it describes',
    (fixture) => {
      const vocabulary = recordedVocabulary(fixture);
      const { variables } = catalogVariables(vocabulary.nodes);
      const labelled = variables.filter(({ label }) => label !== undefined);
      expect(labelled.length).toBeGreaterThan(200);
      const missed = labelled.filter(({ code, groups, label }) => {
        // In its own group, because several groups can hold one ratio.
        const [group] = groups;
        try {
          const found = resolveVariables([`${group}:${label}`], vocabulary).variables;
          return !found.some((variable) => variable.code === code);
        } catch {
          return true;
        }
      });
      expect(missed.map(({ id, label }) => `${id}: ${label}`)).toEqual([]);
    },
  );
});
