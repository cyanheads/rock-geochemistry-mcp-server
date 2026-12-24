/**
 * @fileoverview Which texts a search by words finds: whole short words, parts of long ones, plurals,
 * digits beside letters, and names as people type and paste them. The names are recorded ones.
 * @module tests/services/vocabulary/word-test
 */

import { describe, expect, it } from 'vitest';
import { wordTest } from '@/services/vocabulary/word-test.js';

/** Those of the texts that hold every word of the query. */
function found(query: string, ...texts: readonly string[]): string[] {
  return texts.filter(wordTest(query));
}

describe('a word of up to three characters', () => {
  it.each([
    ['Ni', ['Ni | nickel | MAJ', 'DELTA_Ni60'], ['uranium | U', 'NiO | nickel oxide']],
    ['arc', ['BACK-ARC BASIN', 'VOLCANIC ARC'], ['RESEARCH INSTITUTE', 'ANTARCTIC']],
    ['CI', ['METEORITE > Chondrite (Carbonaceous) > CI'], ['CIR', 'ACID']],
    ['La', ['La | lanthanum | REE'], ['VOLCANIC GLASS', 'LAVA']],
  ])('%s stands alone', (query, yes, no) => {
    expect(found(query, ...yes, ...no)).toEqual(yes);
  });

  it('ends where a digit begins, and a number where a letter does', () => {
    expect(found('Sr', 'Sr87_Sr86 | 87Sr/86Sr', 'SrO')).toEqual(['Sr87_Sr86 | 87Sr/86Sr']);
    expect(found('15', 'APOLLO 15', '2015', '155', 'ODP15A')).toEqual(['APOLLO 15', 'ODP15A']);
    expect(found('Apollo 1', 'APOLLO 11', 'APOLLO 15')).toEqual([]);
  });

  it('of three letters may be plural on either side', () => {
    expect(found('arc', 'ISLAND ARCS')).toEqual(['ISLAND ARCS']);
    expect(found('gas', 'NOBLE GASES')).toEqual(['NOBLE GASES']);
    expect(found('arcs', 'VOLCANIC ARC', 'RESEARCH')).toEqual(['VOLCANIC ARC']);
    expect(found('gases', 'NOBLE GAS', 'GASTROPOD')).toEqual(['NOBLE GAS']);
  });

  it('of two letters may not, since that is another word', () => {
    expect(found('Ni', 'Nis')).toEqual([]);
    expect(found('Os', 'Os | osmium', 'O | oxygen')).toEqual(['Os | osmium']);
  });
});

describe('a longer word', () => {
  it('may be part of another', () => {
    const minerals = ['CLINOPYROXENE', 'ORTHOPYROXENE', 'OLIVINE'];
    expect(found('pyroxene', ...minerals)).toEqual(['CLINOPYROXENE', 'ORTHOPYROXENE']);
    expect(found('mafic', 'igneous > volcanic > ultramafic')).toHaveLength(1);
  });

  it.each([
    ['basalts', 'THOLEIITIC BASALT'],
    ['pyroxenes', 'CLINOPYROXENE'],
    ['glasses', 'PILLOW RIM GLASS'],
    ['ridges', 'EAST PACIFIC RIDGE'],
    ['basalt', 'BASALTS FROM LEG 37'],
    ['gneiss', 'ORTHOGNEISS'],
  ])('%s finds %s', (query, text) => {
    expect(found(query, text)).toEqual([text]);
  });

  it('keeps an s that is no plural', () => {
    expect(found('gneiss', 'GNEI')).toEqual([]);
    expect(found('glass', 'GLAUCONITE')).toEqual([]);
  });
});

describe('a query', () => {
  it('has to have all its words there, in any order and case', () => {
    const texts = ['GOSS, 2010 | MID-ATLANTIC RIDGE BASALT', 'GOSS, 2009 | MID-ATLANTIC RIDGE'];
    expect(found('ridge Basalt 2010 goss', ...texts)).toEqual([texts[0]]);
    expect(found('goss ridge', ...texts)).toEqual(texts);
    expect(found('goss iceland', ...texts)).toEqual([]);
  });

  it('may repeat a word', () => {
    expect(found('Iceland, Iceland', 'COUNTRY > ICELAND')).toHaveLength(1);
  });

  it('is split at any punctuation, which stands for nothing itself', () => {
    expect(found('mid–ocean ridge', 'ARCTIC MID-OCEAN RIDGES')).toHaveLength(1);
    expect(found('“Mid—Atlantic” (ridge)', 'SPREADING_CENTER > MID-ATLANTIC RIDGE')).toHaveLength(
      1,
    );
    expect(found('He3_He4(R/Ra)', 'He3_He4(R/Ra) | 3He/4He relative to air')).toHaveLength(1);
    // As a pattern this would match anything.
    expect(found('.*', 'ANYTHING')).toEqual([]);
    expect(found('Fe.*', 'NiFe', 'Fe | iron')).toEqual(['Fe | iron']);
  });

  it.each(['', '   ', '?!', '—', '“”', '* | #'])(
    'without letters or digits, %j, finds nothing',
    (query) => {
      expect(found(query, '', '?!', 'BASALT')).toEqual([]);
    },
  );
});

describe('names as people type and paste them', () => {
  it.each(['Réunion', 'Re\u0301union', 'REUNION', 'reunion'])(
    '%s finds the island with its accent and without',
    (query) => {
      const names = ['OCEAN_ISLAND > REUNION', 'Île de la Réunion', 'Île de la Re\u0301union'];
      expect(found(query, ...names)).toEqual(names);
    },
  );

  it.each(['Lōʻihi', 'Lo\u0304\u02bbihi', 'Lo‘ihi', 'Lo’ihi', "Lo'ihi", 'Lo`ihi', 'loihi'])(
    '%s finds the seamount, whose apostrophe is part of the word',
    (query) => {
      const names = ['SEAMOUNT > LOIHI', 'LŌʻIHI GLASSES', "LO'IHI"];
      expect(found(query, ...names)).toEqual(names);
    },
  );

  it.each([
    ['O’Hara', "o'hara, M. J."],
    ['OHara', "o'hara, M. J."],
    ['Guðfinnsson', 'Gudfinnsson, G.'],
    ['Jorgensen', 'Jørgensen, J.'],
    ['Gruen', 'Gruen, G.'],
    ['Weiss', 'Weiß, S.'],
    // Copied from a web page, with a soft hyphen and a no-break space.
    ['Garbe\u00ad-Schönberg,\u00a0D.', 'Garbe-Schönberg, D.'],
  ])('%s finds %s', (query, author) => {
    expect(found(query, author)).toEqual([author]);
  });
});

describe('laboratory umlaut and digraph folding', () => {
  const labFound = (query: string, ...texts: readonly string[]) =>
    texts.filter(wordTest(query, { foldUmlauts: true }));

  it('matches umlauts, digraphs, and plain vowels in both directions when opted in', () => {
    const labs = [
      'ETH ZUERICH',
      'GEORG\u2010AUGUST\u2010UNIVERSIT\u00c4T G\u00d6TTINGEN',
      'UNIVERSITAET GOETTINGEN',
      'KFA J\u00dcLICH',
    ];
    expect(labFound('ETH Z\u00fcrich', ...labs)).toEqual(['ETH ZUERICH']);
    expect(labFound('ETH Zurich', ...labs)).toEqual(['ETH ZUERICH']);
    expect(labFound('G\u00f6ttingen', ...labs)).toEqual([
      'GEORG\u2010AUGUST\u2010UNIVERSIT\u00c4T G\u00d6TTINGEN',
      'UNIVERSITAET GOETTINGEN',
    ]);
    expect(labFound('KFA Juelich', ...labs)).toEqual(['KFA J\u00dcLICH']);
  });

  it('keeps folded short words whole and 4-letter prefixes word-initial', () => {
    expect(
      labFound('sue', 'LABORATOIRE PIERRE S\u00dcE', 'U.S. GEOLOGICAL SURVEY', 'SURFACE LAB'),
    ).toEqual(['LABORATOIRE PIERRE S\u00dcE']);
    expect(labFound('zuer', 'ETH ZUERICH', 'ETH Z\u00dcRICH', 'AZURITE LAB')).toEqual([
      'ETH ZUERICH',
      'ETH Z\u00dcRICH',
    ]);
    expect(labFound('juel', 'KFA J\u00dcLICH', 'AJULIA LAB')).toEqual(['KFA J\u00dcLICH']);
  });

  it('stays off by default so author and other queries never conflate plain vowels with digraphs', () => {
    expect(found('Baur', 'Bauer, A.', 'Baur, H.')).toEqual(['Baur, H.']);
    expect(found('Gust', 'Guest, J.', 'Gust, D.')).toEqual(['Gust, D.']);
    expect(found('ETH Z\u00fcrich', 'ETH ZUERICH')).toEqual([]);
  });
});
