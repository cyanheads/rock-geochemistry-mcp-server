/**
 * @fileoverview The hint for a sample name that Astromat doesn't have.
 * @module tests/services/samples/name-parts
 */

import { describe, expect, it } from 'vitest';
import { joinedNumber, otherNameHint } from '@/services/samples/name-parts.js';

describe('the comma that some write in an Apollo number', () => {
  it.each([
    ['15,555', '15555'],
    ['10,049', '10049'],
    ['15,555,950', '15555,950'],
  ])('is taken out of %s', (written, recorded) => {
    expect(joinedNumber(written)).toBe(recorded);
  });

  it.each([
    '15555,950',
    '15555',
    '15555,9',
    '15,5555',
    '15,55',
    '1,555',
    'ALH 84001,65',
    'NWA 482',
  ])('is not in %s', (name) => {
    expect(joinedNumber(name)).toBe(name);
  });
});

describe('the name to try instead', () => {
  it.each([
    ['15555,950', '15555'],
    ['15,555,950', '15555'],
    ['ALH 84001,65', 'ALH 84001'],
    ['15555 , 950', '15555'],
  ])('of the split %s is its rock', (input, rock) => {
    expect(otherNameHint(input)).toBe(
      `A split is recorded under the name of its rock, so try ${rock}.`,
    );
  });

  it.each([
    ['A0106-A0107', 'A0106 or A0107'],
    ['A0106\u2013A0107', 'A0106 or A0107'],
    ['A0106 + A0107', 'A0106 or A0107'],
    ['A0106 and A0107', 'A0106 or A0107'],
    ['12002/12004/12009', '12002 or 12004 or 12009'],
  ])('of %s is any one of them', (input, names) => {
    expect(otherNameHint(input)).toBe(
      `Samples analyzed together are recorded under one of them, so try ${names}.`,
    );
  });

  it.each(['ORG 01-01', 'ORG-1', 'Y-86029', 'Orgueil', '01-01', 'Sutter-Brown', ',950', ''])(
    'of %s is not in it',
    (input) => {
      expect(otherNameHint(input)).toBe(
        'A split is recorded under the name of its rock or meteorite, so try that name.',
      );
    },
  );
});
