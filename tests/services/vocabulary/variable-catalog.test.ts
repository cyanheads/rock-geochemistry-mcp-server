/**
 * @fileoverview The variables of a database: which codes in several groups are one variable, what each
 * is called, and what one group holds.
 * @module tests/services/vocabulary/variable-catalog
 */

import { describe, expect, it } from 'vitest';
import { catalogVariables } from '@/services/vocabulary/variable-catalog.js';
import { node } from '../../helpers/builders.js';
import { recordedVocabulary } from '../../helpers/vocabularies.js';

const PETDB = catalogVariables(recordedVocabulary('petdb-vocabularies-variables').nodes);
const ASTROMAT = catalogVariables(recordedVocabulary('astromat-vocabularies-variables-some').nodes);

describe('one variable', () => {
  it('is a code in every mass-fraction group that holds it, counts added', () => {
    const nickel = PETDB.variables.filter(({ code }) => code === 'Ni');
    expect(nickel).toHaveLength(1);
    expect(nickel[0]).toMatchObject({
      approxValues: 37_385 + 44_271,
      groups: ['MAJ', 'TE'],
      id: 'Ni',
      isMassFraction: true,
    });
  });

  it('is a code in one group anywhere else', () => {
    const olivine = ASTROMAT.variables.filter(({ code }) => code === 'OLIVINE');
    expect(olivine.map(({ groups, id }) => [groups, id]).toSorted()).toEqual([
      [['EM'], 'EM:OLIVINE'],
      [['MODE'], 'MODE:OLIVINE'],
    ]);
  });

  it('has a name of its own', () => {
    for (const { variables } of [PETDB, ASTROMAT]) {
      const ids = variables.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('stays apart from one that differs in case', () => {
    // Made up: spellings that a merge of names by case would lose.
    const { variables } = catalogVariables([
      node(['VO', 'CO'], {
        spellings: [
          ['VO', 'CO'],
          ['VO', 'Co'],
        ],
        approxValues: 5,
      }),
    ]);
    expect(variables.map(({ code }) => code)).toEqual(['CO', 'Co']);
  });
});

describe('what one group holds', () => {
  it('is cut down to the group, in any case', () => {
    const nickel = PETDB.within('maj')?.find(({ code }) => code === 'Ni');
    expect(nickel).toMatchObject({ approxValues: 37_385, groups: ['MAJ'], isMassFraction: true });
  });

  it('is nothing for a name that is no group', () => {
    expect(PETDB.within('XX')).toBeUndefined();
    expect(PETDB.within('')).toBeUndefined();
  });
});
