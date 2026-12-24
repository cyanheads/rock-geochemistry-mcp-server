/**
 * @fileoverview How a name that a caller types leads to names on record, stage by stage, over whole
 * recorded vocabularies wherever the answer depends on which other names exist.
 * @module tests/services/vocabulary/term-matching
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { materialNodes } from '@/services/earthchem/query-planner.js';
import type { DatabaseId, VocabularyNode } from '@/services/types.js';
import {
  matchName,
  type NamedFilter,
  resolveTerms,
  type Vocabulary,
} from '@/services/vocabulary/vocabulary-service.js';
import { node } from '../../helpers/builders.js';
import { flatVocabulary, pathsOf, recordedVocabulary } from '../../helpers/vocabularies.js';

const PLACES = recordedVocabulary('petdb-vocabularies-geofeatures-some');
const ROCKS = recordedVocabulary('petdb-vocabularies-taxons-whole');
const SETTINGS = recordedVocabulary('petdb-vocabularies-tectonicsettings');
const LABORATORIES = recordedVocabulary('petdb-vocabularies-laboratories');
const METEORITES = recordedVocabulary('astromat-vocabularies-taxons-whole');
const FIND_PLACES = recordedVocabulary('astromat-vocabularies-geofeatures-whole');
const MISSIONS = recordedVocabulary('astromat-vocabularies-expeditions');
const ASTROMAT_LABORATORIES = recordedVocabulary('astromat-vocabularies-laboratories');

function mineralsOf(database: DatabaseId): Vocabulary {
  const { nodes } = recordedVocabulary(`${database}-vocabularies-analysistypes`);
  return {
    database,
    nodes: nodes.filter(({ path }) => path.length === 2 && path[0] === 'mineral'),
  };
}

const COMPONENTS: Vocabulary = {
  database: 'astromat',
  nodes: materialNodes(
    'component',
    'astromat',
    recordedVocabulary('astromat-vocabularies-analysistypes').nodes,
  ),
};

/** The one input, resolved. */
function lookUp(filter: NamedFilter, input: string, vocabulary: Vocabulary) {
  const { resolved, similar } = resolveTerms(filter, [input], vocabulary);
  const [term] = resolved;
  if (!term) throw new Error('One input gives one resolved term.');
  return { paths: pathsOf(term.nodes), similar, term };
}

/** What each node's own name or path leads to. A filter holds 100 names, so they go 50 at a time. */
function readBack(
  filter: NamedFilter,
  vocabulary: Vocabulary,
  wanted: readonly VocabularyNode[],
  write: (node: VocabularyNode) => string,
): { readonly nodes: readonly VocabularyNode[]; readonly wanted: VocabularyNode }[] {
  const parts = Array.from({ length: Math.ceil(wanted.length / 50) }, (_, part) =>
    wanted.slice(part * 50, (part + 1) * 50),
  );
  const resolved = parts.flatMap(
    (part) => resolveTerms(filter, part.map(write), vocabulary).resolved,
  );
  return wanted.map((node, index) => ({ wanted: node, nodes: resolved[index]?.nodes ?? [] }));
}

/** The error that refuses the inputs. */
function refusal(filter: NamedFilter, inputs: readonly string[], vocabulary: Vocabulary): McpError {
  try {
    resolveTerms(filter, inputs, vocabulary);
  } catch (error) {
    if (error instanceof McpError) return error;
    throw error;
  }
  throw new Error(`${inputs.join(', ')} was not refused.`);
}

function candidatesOf({ data }: McpError): Record<string, unknown>[] {
  return data?.candidates as Record<string, unknown>[];
}

const H = 'METEORITE > Chondrite (Ordinary) > H';
const CARBONACEOUS = 'METEORITE > Chondrite (Carbonaceous)';
const DIFFERENTIATED = 'METEORITE > Achondrite (Differentiated)';

describe('stage 1, a path', () => {
  it.each([
    'igneous > volcanic > mafic',
    'igneous:volcanic:mafic',
    'igneous>volcanic>mafic',
    'Igneous > VOLCANIC > Mafic',
    ' igneous  >  volcanic > mafic ',
    'volcanic > mafic',
  ])('reads %j', (input) => {
    expect(lookUp('sample_types', input, ROCKS).paths).toEqual(['igneous > volcanic > mafic']);
  });

  it('reads a feature under its type', () => {
    expect(lookUp('features', 'OCEAN_ISLAND > Iceland', PLACES).paths).toEqual([
      'OCEAN_ISLAND > ICELAND',
    ]);
    expect(lookUp('features', 'OCEAN_ISLAND:Iceland', PLACES).paths).toEqual([
      'OCEAN_ISLAND > ICELAND',
    ]);
  });

  it('selects every node the end of a path fits', () => {
    expect(lookUp('sample_types', 'mafic > unknown', ROCKS).paths).toEqual([
      'igneous > plutonic > mafic > UNKNOWN',
      'igneous > volcanic > mafic > UNKNOWN',
    ]);
  });

  it('selects one node for a full path, though a deeper one ends in the same names', () => {
    // `sedimentary > unknown > UNKNOWN` ends in it too.
    expect(lookUp('sample_types', 'UNKNOWN > UNKNOWN', ROCKS).paths).toEqual(['UNKNOWN > UNKNOWN']);
  });

  it('reads a name that starts with the mark between names', () => {
    expect(lookUp('sample_types', 'LUNAR > Soil > >10 MM', METEORITES).paths).toEqual([
      'LUNAR > Soil > >10 MM',
    ]);
  });

  it.each([
    ['sample_types', ROCKS],
    ['sample_types', METEORITES],
    ['features', FIND_PLACES],
    ['minerals', mineralsOf('petdb')],
    ['minerals', mineralsOf('astromat')],
    ['components', COMPONENTS],
  ] as const)('reads back every path that a %s list shows', (filter, vocabulary) => {
    const deep = vocabulary.nodes.filter(({ path }) => path.length > 1);
    expect(deep.length).toBeGreaterThan(10);
    const misread = readBack(filter, vocabulary, deep, ({ path }) => path.join(' > ')).filter(
      ({ nodes, wanted }) => nodes.length !== 1 || nodes[0] !== wanted,
    );
    expect(pathsOf(misread.map(({ wanted }) => wanted))).toEqual([]);
  });

  it('refuses a path that no node has', () => {
    const error = refusal('sample_types', ['volcanic > harzburgite'], ROCKS);
    expect(error.data).toMatchObject({ reason: 'unknown_term', input: 'volcanic > harzburgite' });
  });
});

describe('stage 3, the whole name', () => {
  it('selects every node that has it', () => {
    expect(lookUp('features', 'Iceland', PLACES).paths).toEqual([
      'COUNTRY > ICELAND',
      'OCEAN_ISLAND > ICELAND',
    ]);
    expect(lookUp('sample_types', 'basalt', ROCKS).paths).toEqual([
      'igneous > volcanic > mafic > BASALT',
      'xenolith > BASALT',
    ]);
    expect(lookUp('sample_types', 'mafic', ROCKS).paths).toEqual([
      'igneous > plutonic > mafic',
      'igneous > volcanic > mafic',
    ]);
  });

  it('selects the shallowest of a node and a descendant with its name', () => {
    expect(lookUp('sample_types', 'CM', METEORITES).paths).toEqual([`${CARBONACEOUS} > CM`]);
    expect(lookUp('sample_types', 'Lunar', METEORITES).paths).toEqual([
      'LUNAR',
      `${DIFFERENTIATED} > Lunar`,
    ]);
  });

  it('sends back both spellings of a name that differ in case', () => {
    const { term } = lookUp('tectonic_settings', 'seamount', SETTINGS);
    expect(term.nodes).toHaveLength(1);
    expect(term.nodes[0].spellings).toEqual([['SEAMOUNT'], ['Seamount']]);
    expect(term.nodes[0].approxValues).toBe(189_655 + 50_856);
  });

  it.each([
    ['a trailing space', 'north gorda', 'NORTH GORDA '],
    ['a no-break space', 'Reykjanes Fracture Zone', 'REYKJANES\u00a0FRACTURE ZONE'],
    ['an en dash', 'Esfandagheh-Hadji Abad', 'ESFANDAGHEH\u2013HADJI ABAD'],
  ])('keeps %s on record for the request', (_what, input, spelling) => {
    const { term } = lookUp('features', input, PLACES);
    expect(term.nodes).toHaveLength(1);
    expect(term.nodes[0].spellings[0]).toHaveLength(2);
    expect(term.nodes[0].spellings[0][1]).toBe(spelling);
  });

  it('is not a narrower name', () => {
    expect(lookUp('features', 'East Pacific Rise', PLACES).term.isNarrower).toBe(false);
  });
});

describe('stage 4, a loose name', () => {
  it.each([
    ['features', PLACES, 'Mid Atlantic Ridge', ['SPREADING_CENTER > MID-ATLANTIC RIDGE']],
    ['features', PLACES, 'R\u00e9union', ['OCEAN_ISLAND > REUNION']],
    ['features', PLACES, 'Re\u0301union', ['OCEAN_ISLAND > REUNION']],
    ['features', PLACES, 'Hawaiʻi', ['ISLAND_GROUP > HAWAII', 'OCEAN_ISLAND > HAWAII']],
    ['features', PLACES, 'K\u012blauea', ['VOLCANO > KILAUEA']],
    ['features', PLACES, 'Camaguey', ['OPHIOLITE > CAMAG\u00dcEY']],
    ['features', PLACES, "L\u2019vinaya Past'", ["VOLCANO > L'VINAYA PAST"]],
    ['sample_types', ROCKS, 'Metabasalts', ['metamorphic > META-BASALT']],
    ['sample_types', ROCKS, 'gneisses', ['metamorphic > GNEISS']],
    ['tectonic_settings', SETTINGS, 'backarc basins', ['BACK-ARC BASIN']],
    ['expeditions', MISSIONS, 'Hayabusa 2', ['HAYABUSA2']],
    ['laboratories', LABORATORIES, 'C.N.R.S.', ['CNRS']],
  ] as const)('reads one of the %s, $2', (filter, vocabulary, input, paths) => {
    const { paths: found, term } = lookUp(filter, input, vocabulary);
    expect(found).toEqual(paths);
    expect(term.isNarrower).toBe(false);
  });

  it('selects every node with the one spelling it leads to', () => {
    expect(lookUp('features', 'Gal\u00e1pagos', PLACES).paths).toEqual([
      'FRACTURE_ZONE > GALAPAGOS',
      'ISLAND_GROUP > GALAPAGOS',
      'SPREADING_CENTER > GALAPAGOS',
    ]);
  });

  it('is ambiguous where it leads to two spellings', () => {
    const error = refusal('features', ['Izu \u014cshima'], PLACES);
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(candidatesOf(error).map(({ path }) => path)).toEqual([
      'VOLCANO > IZU-OSHIMA',
      'OCEAN_ISLAND > IZU OSHIMA',
    ]);
  });

  it('is ambiguous between a classification and its doubtful form', () => {
    // On record as `Iron, IIIAB` and, for one value, `Iron, IIIAB?`.
    const error = refusal('sample_types', ['iron IIIAB'], METEORITES);
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(candidatesOf(error).map(({ term }) => term)).toEqual(['Iron, IIIAB', 'Iron, IIIAB?']);
  });

  it.each(['H3.4', 'H3-4', 'H3/4'])('tells %s from the other two', (input) => {
    expect(lookUp('sample_types', input, METEORITES).paths).toEqual([`${H} > ${input}`]);
  });

  it('asks which of the three H34 is', () => {
    const error = refusal('sample_types', ['H34'], METEORITES);
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(candidatesOf(error).map(({ term }) => term)).toEqual(['H3.4', 'H3/4', 'H3-4']);
  });

  it('takes the hit that needs no plural dropped', () => {
    expect(lookUp('features', 'Saint-Paul', PLACES).paths).toEqual([
      'ISLAND_GROUP > SAINT PAUL',
      'OCEAN_ISLAND > SAINT PAUL',
    ]);
    expect(lookUp('features', 'Saint-Pauls', PLACES).paths).toEqual([
      'FRACTURE_ZONE > SAINT PAULS',
      'SEAMOUNT > SAINT PAULS',
    ]);
  });

  it('wins over words in a path', () => {
    // `H3 4` is all of the words of `H3-4`, `H3.4`, and `H3/4`, which is why it can't be one of them.
    expect(refusal('sample_types', ['H3 4'], METEORITES).data?.reason).toBe('ambiguous_term');
  });
});

describe('stage 5, the words of a path', () => {
  it.each([
    ['CI chondrite', `${CARBONACEOUS} > CI`],
    ['CM chondrites', `${CARBONACEOUS} > CM`],
    ['H chondrite', H],
    ['L chondrite', 'METEORITE > Chondrite (Ordinary) > L'],
    ['LL chondrites', 'METEORITE > Chondrite (Ordinary) > LL'],
    ['H3.4 chondrite', `${H} > H3.4`],
    ['H/L chondrite', 'METEORITE > Chondrite (Ordinary) > H/L'],
    ['carbonaceous chondrite', CARBONACEOUS],
    ['ordinary chondrites', 'METEORITE > Chondrite (Ordinary)'],
    ['enstatite chondrite', 'METEORITE > Chondrite (Enstatite)'],
    ['martian meteorite', `${DIFFERENTIATED} > Martian`],
    ['lunar meteorites', `${DIFFERENTIATED} > Lunar`],
    ['IIAB iron', 'METEORITE > Iron (Magmatic) > IIAB'],
    ['IIIAB iron meteorite', 'METEORITE > Iron (Magmatic) > IIIAB'],
    ['regolith breccia', 'LUNAR > BRECCIA > REGOLITH BRECCIA'],
    ['pallasite meteorite', 'METEORITE > Stony-iron (Differentiated) > Pallasite'],
  ])('reads %j as %s', (input, path) => {
    expect(lookUp('sample_types', input, METEORITES).paths).toEqual([path]);
  });

  it('needs one of the words in the name itself', () => {
    expect(lookUp('sample_types', 'volcanic basalt', ROCKS).paths).toEqual([
      'igneous > volcanic > mafic > BASALT',
    ]);
    expect(lookUp('sample_types', 'xenolith peridotite', ROCKS).paths).toEqual([
      'xenolith > PERIDOTITE',
    ]);
  });

  it('finds a laboratory by its short name, and not inside a longer word', () => {
    // "SMITHSONIAN INSTITUTION OF WASHINGTON" has the three letters too.
    const { paths, term } = lookUp('laboratories', 'MIT', LABORATORIES);
    expect(paths).toEqual(['MASSACHUSETTS INSTITUTE OF TECHNOLOGY (MIT)']);
    expect(term.isNarrower).toBe(true);
  });

  it('is ambiguous for several hits, with most values first', () => {
    const error = refusal('sample_types', ['chondrite'], METEORITES);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.ValidationError });
    expect(error.data).toMatchObject({
      reason: 'ambiguous_term',
      field: 'sample_types',
      input: 'chondrite',
    });
    expect(candidatesOf(error)).toEqual([
      {
        term: 'Chondrite (Carbonaceous)',
        path: 'METEORITE > Chondrite (Carbonaceous)',
        approx_values: 422_339,
      },
      {
        term: 'Chondrite (Ordinary)',
        path: 'METEORITE > Chondrite (Ordinary)',
        approx_values: 218_456,
      },
      {
        term: 'Chondrite (Enstatite)',
        path: 'METEORITE > Chondrite (Enstatite)',
        approx_values: 66_261,
      },
      { term: 'Chondrite (Other)', path: 'METEORITE > Chondrite (Other)', approx_values: 15_076 },
      {
        term: 'Chondrite (Ungrouped)',
        path: 'METEORITE > Chondrite (Ungrouped)',
        approx_values: 1_680,
      },
    ]);
  });

  it('puts every candidate in the message, since a client may show nothing else', () => {
    const error = refusal('features', ['rise'], PLACES);
    expect(error.message).toContain('"rise" matches 11 names for features in petdb');
    for (const { path } of candidatesOf(error)) expect(error.message).toContain(String(path));
    expect(
      candidatesOf(error)
        .slice(0, 4)
        .map(({ term }) => term),
    ).toEqual(['EAST PACIFIC RISE', 'SHATSKY RISE', 'RIO GRANDE RISE', 'MID-CAYMAN RISE']);
  });
});

describe('stage 6, part of a name', () => {
  it('uses the one name that has it', () => {
    const { paths, term } = lookUp('expeditions', 'hayabu', MISSIONS);
    expect(paths).toEqual(['HAYABUSA2']);
    expect(term.isNarrower).toBe(true);
  });

  it('ignores accents on either side', () => {
    expect(lookUp('features', 'camag\u00fce', PLACES).paths).toEqual(['OPHIOLITE > CAMAG\u00dcEY']);
    expect(lookUp('features', 'camague', PLACES).paths).toEqual(['OPHIOLITE > CAMAG\u00dcEY']);
  });

  it('takes three characters, and not two', () => {
    expect(lookUp('expeditions', 'hay', MISSIONS).paths).toEqual(['HAYABUSA2']);
    expect(refusal('expeditions', ['ha'], MISSIONS).data?.reason).toBe('unknown_term');
  });

  // Places that PetDB has, and what is not there.
  it.each([
    ['Etna', 'VIETNAM'],
    ['Ural', 'NATURALISTE PLATEAU'],
    ['Aso', 'ATLASOVO'],
    ['ridge', 'CARTRIDGE'],
  ])('starts a word, so %s is no part of %s', (input, name) => {
    const error = refusal('expeditions', [input], flatVocabulary([name]));
    expect(error.data?.reason).toBe('unknown_term');
    expect(error.message).toContain(name);
  });

  it.each([
    ['Kerguel', 'KERGUELEN ARCHIPELAGO'],
    ['Archip', 'KERGUELEN ARCHIPELAGO'],
    ['atlan', 'MID-ATLANTIC RIDGE'],
    ['basal', 'Lunar (basalt)'],
  ])('starts a word, and %s does in %s', (input, name) => {
    expect(lookUp('expeditions', input, flatVocabulary([name])).paths).toEqual([name]);
  });

  it('is ambiguous for several hits', () => {
    const error = refusal('expeditions', ['apoll'], MISSIONS);
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(candidatesOf(error)).toHaveLength(6);
  });
});

describe('an earlier stage', () => {
  /** Made up: one name for every stage that "arc" could match at. */
  const vocabulary: Vocabulary = {
    database: 'petdb',
    nodes: [
      node(['Arc']),
      node(['Arcs']),
      node(['ARC VOLCANO']),
      node(['ARCHIPELAGO']),
      node(['Arc', 'Ridge']),
      node(['Arc > Ridge']),
    ],
  };

  function without(...names: string[]): Vocabulary {
    const nodes = vocabulary.nodes.filter(({ path }) => !names.includes(path.join('/')));
    return { ...vocabulary, nodes };
  }

  it.each([
    ['a whole name over a loose one', vocabulary, 'arc', ['Arc']],
    ['a loose name over a word', without('Arc', 'Arc/Ridge', 'Arc > Ridge'), 'arc', ['Arcs']],
    [
      'a word over a part',
      without('Arc', 'Arcs', 'Arc/Ridge', 'Arc > Ridge'),
      'arc',
      ['ARC VOLCANO'],
    ],
    [
      'a part last',
      without('Arc', 'Arcs', 'ARC VOLCANO', 'Arc/Ridge', 'Arc > Ridge'),
      'arc',
      ['ARCHIPELAGO'],
    ],
  ])('wins: %s', (_what, nodes, input, paths) => {
    expect(lookUp('expeditions', input, nodes).paths).toEqual(paths);
  });

  it('wins: a path over a whole name', () => {
    const { term } = lookUp('expeditions', 'arc > ridge', vocabulary);
    expect(term.nodes.map(({ path }) => path)).toEqual([['Arc', 'Ridge']]);
  });

  it('wins: a common name over a whole name', () => {
    // The leaf `Iron` holds the few meteorites of no group.
    expect(lookUp('sample_types', 'iron', METEORITES).paths).toEqual([
      'METEORITE > Iron (Magmatic)',
      'METEORITE > Iron (Non-magmatic)',
      'METEORITE > Iron (Ungrouped)',
    ]);
  });

  it('wins: a path over a common name', () => {
    const leaf = 'METEORITE > Iron (Ungrouped) > Unclassified/Ungrouped > Iron';
    expect(lookUp('sample_types', leaf, METEORITES).paths).toEqual([leaf]);
  });
});

describe('a name that says more than the input', () => {
  it('is flagged: "mid-ocean ridge" as a feature', () => {
    const { paths, term } = lookUp('features', 'mid-ocean ridge', PLACES);
    expect(paths).toEqual(['SPREADING_CENTER > ARCTIC MID-OCEAN RIDGES']);
    expect(term).toMatchObject({ input: 'mid-ocean ridge', isNarrower: true });
  });

  it.each([
    ['pacific rise', 'SPREADING_CENTER > EAST PACIFIC RISE'],
    ['mid\u2013ocean ridge', 'SPREADING_CENTER > ARCTIC MID-OCEAN RIDGES'],
    ['ardoukoba', 'SPREADING_CENTER > ASAL (ARDOUKOBA) RIFT'],
  ])('is flagged: %j', (input, path) => {
    const { paths, term } = lookUp('features', input, PLACES);
    expect(paths).toEqual([path]);
    expect(term.isNarrower).toBe(true);
  });

  it('is not flagged when the input has all its words and more', () => {
    expect(lookUp('sample_types', 'CI chondrite', METEORITES).term.isNarrower).toBe(false);
    expect(lookUp('sample_types', 'volcanic basalt', ROCKS).term.isNarrower).toBe(false);
  });

  it('is not flagged for a common name', () => {
    expect(lookUp('features', 'EPR', PLACES).term.isNarrower).toBe(false);
  });
});

describe('a feature type', () => {
  it('stands for every name under it', () => {
    const { paths } = lookUp('features', 'volcanic arc', PLACES);
    expect(paths).toEqual([
      'VOLCANIC_ARC > ALEUTIAN',
      'VOLCANIC_ARC > ANDEAN',
      'VOLCANIC_ARC > CASCADES',
      'VOLCANIC_ARC > CENTRAL ANDEAN',
      'VOLCANIC_ARC > IZU-BONIN',
      'VOLCANIC_ARC > IZU-BONIN-MARIANA',
      'VOLCANIC_ARC > MARIANA',
      'VOLCANIC_ARC > PHILIPPINE',
      'VOLCANIC_ARC > SOUTHERN ANDEAN',
    ]);
  });

  it.each(['VOLCANIC_ARC', 'Volcanic Arcs'])('is read from %j too', (input) => {
    expect(lookUp('features', input, PLACES).paths).toHaveLength(9);
  });

  it('is not what a rock type is: a branch there stands for itself', () => {
    const { term } = lookUp('sample_types', 'igneous', ROCKS);
    expect(term.nodes.map(({ path }) => path)).toEqual([['igneous']]);
    expect(term.nodes[0].isBranch).toBe(true);
  });
});

describe('a filter as a whole', () => {
  it('keeps the inputs in the order given', () => {
    const { resolved } = resolveTerms('sample_types', ['dunite', 'basalt', 'gneiss'], ROCKS);
    expect(resolved.map(({ input }) => input)).toEqual(['dunite', 'basalt', 'gneiss']);
  });

  it('fails for one bad term among good ones, and names it', () => {
    const error = refusal('sample_types', ['basalt', 'MORB', 'dunite'], ROCKS);
    expect(error.data).toMatchObject({ reason: 'unknown_term', input: 'MORB' });
    expect(refusal('sample_types', ['CI', 'chondrite'], METEORITES).data).toMatchObject({
      reason: 'ambiguous_term',
      input: 'chondrite',
    });
  });

  /** Made up: a feature type with this many names. */
  function typeOf(count: number): Vocabulary {
    const names = Array.from({ length: count }, (_, index) => node(['SEAMOUNT', `S${index}`]));
    return { database: 'petdb', nodes: [node(['SEAMOUNT'], { isBranch: true }), ...names] };
  }

  it('holds 100 names, and not 101', () => {
    expect(lookUp('features', 'seamount', typeOf(100)).paths).toHaveLength(100);
    const error = refusal('features', ['seamount'], typeOf(101));
    expect(error.data?.reason).toBe('ambiguous_term');
    expect(candidatesOf(error)).toHaveLength(25);
    expect(error.message).toContain('101');
  });

  it('counts the names of all its inputs together, one name once', () => {
    const { nodes } = typeOf(100);
    const vocabulary: Vocabulary = { database: 'petdb', nodes: [...nodes, node(['RIFT', 'X'])] };
    expect(() => resolveTerms('features', ['seamount', 'S7'], vocabulary)).not.toThrow();
    expect(refusal('features', ['seamount', 'X'], vocabulary).data?.reason).toBe('ambiguous_term');
  });

  it('lists 25 candidates of more, and gives the total', () => {
    const names = Array.from({ length: 30 }, (_, index) => `DREDGE HAUL ${index}`);
    const error = refusal('expeditions', ['dredge'], flatVocabulary(names));
    expect(candidatesOf(error)).toHaveLength(25);
    expect(error.message).toContain('30 names');
  });
});

describe('a name that matches nothing', () => {
  it('gives the five nearest names, closest first', () => {
    const error = refusal('sample_types', ['bassalt'], ROCKS);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.NotFound });
    expect(error.data).toMatchObject({ reason: 'unknown_term', field: 'sample_types' });
    const candidates = candidatesOf(error);
    expect(candidates).toHaveLength(5);
    expect(candidates[0]?.term).toBe('BASALT');
    expect(error.message).toContain('Nothing in petdb matches "bassalt" for sample_types');
    for (const { term } of candidates) expect(error.message).toContain(String(term));
  });

  it('gives no path for a nearest name that several nodes share', () => {
    // `BASALT` is a rock and a xenolith, and the name selects both.
    const [nearest] = candidatesOf(refusal('sample_types', ['bassalt'], ROCKS));
    expect(nearest).not.toHaveProperty('path');
  });

  it('gives the path of a nearest name that one node has', () => {
    const [nearest] = candidatesOf(refusal('sample_types', ['kimberlit3'], ROCKS));
    expect(nearest).toEqual({
      term: 'KIMBERLITE',
      path: 'exotic > KIMBERLITE',
      approx_values: 172_997,
    });
  });

  it.each([
    ['St. Helena', 'SAINT HELENA'],
    ['Andes', 'ANDEAN'],
    ['Aleutain', 'ALEUTIAN'],
  ])('offers for %j the name on record, %s', (input, wanted) => {
    const terms = candidatesOf(refusal('features', [input], PLACES)).map(({ term }) => term);
    expect(terms).toContain(wanted);
  });

  it('has fewer nearest names where the list is shorter', () => {
    expect(candidatesOf(refusal('expeditions', ['zz'], flatVocabulary(['A', 'B'])))).toHaveLength(
      2,
    );
    const error = refusal('expeditions', ['zz'], flatVocabulary([]));
    expect(candidatesOf(error)).toEqual([]);
    expect(error.message).toBe('Nothing in petdb matches "zz" for expeditions.');
  });

  it.each(['-', '>', ':', '>>', '\u2019', '?!'])(
    'is refused, and not matched to all: %j',
    (input) => {
      expect(refusal('features', [input], PLACES).data?.reason).toBe('unknown_term');
    },
  );
});

describe('similar names that were not used', () => {
  const terms = (filter: NamedFilter, input: string, vocabulary: Vocabulary) =>
    lookUp(filter, input, vocabulary).similar.map(({ term }) => term);

  it('are those that contain the selected name', () => {
    expect(lookUp('features', 'Juan de Fuca', PLACES).similar).toEqual([
      { filter: 'features', term: 'SPREADING_CENTER > JUAN DE FUCA RIDGE', approxValues: 165_129 },
      { filter: 'features', term: 'BACK-ARC_BASIN > JUAN DE FUCA RIDGE', approxValues: 189 },
    ]);
  });

  it('are those whose words are all in the selected name', () => {
    expect(terms('features', 'Juan de Fuca Ridge', PLACES)).toContain(
      'SPREADING_CENTER > JUAN DE FUCA',
    );
    expect(terms('features', 'Kaapvaal craton', PLACES)).toEqual(['CRATON > KAAPVAAL']);
  });

  it('are at most five, most values first', () => {
    expect(terms('sample_types', 'basalt', ROCKS)).toEqual([
      'igneous > volcanic > intermediate > BASALTIC ANDESITE',
      'igneous > volcanic > mafic > ALKALI BASALT',
      'igneous > volcanic > mafic > TRACHYBASALT',
      'metamorphic > META-BASALT',
      'igneous > volcanic > intermediate > BASALTIC TRACHYANDESITE',
    ]);
  });

  it('are neither the selected names nor names under them', () => {
    expect(terms('sample_types', 'Eucrite', METEORITES)).toEqual([
      'METEORITE > Unknown/Doubtful/Discredited > Doubtful > Doubtful eucrite',
    ]);
    const { similar } = resolveTerms('features', ['Juan de Fuca', 'Juan de Fuca Ridge'], PLACES);
    expect(similar).toEqual([]);
  });

  it('hold names that have what the caller wrote, where the name used says more', () => {
    // "ridge" isn't part of a name used, so this shows what else the words could have meant.
    const { similar, term } = lookUp('tectonic_settings', 'back-arc', SETTINGS);
    expect(term.isNarrower).toBe(true);
    expect(similar).toEqual([]);
    expect(terms('tectonic_settings', 'spreading center', SETTINGS)).toEqual([
      'Oceanic spreading center',
      'OFF-AXIS SPREADING CENTER',
    ]);
  });

  it('hold no part of a longer word', () => {
    // Made up: `RAT` is in the letters of `CRATON`, and is no word of it.
    const vocabulary: Vocabulary = {
      database: 'petdb',
      nodes: [node(['CRATON', 'KAAPVAAL CRATON']), node(['SEAMOUNT', 'RAT'])],
    };
    expect(terms('features', 'Kaapvaal craton', vocabulary)).toEqual([]);
  });

  it('hold no feature type, which is not a place', () => {
    expect(terms('features', 'Sumisu Rift', PLACES)).not.toContain('RIFT');
  });
});

describe('minerals and components', () => {
  it('merges the two spellings of native copper', () => {
    const { term } = lookUp('minerals', 'native copper', mineralsOf('petdb'));
    expect(term.nodes).toHaveLength(1);
    expect(term.nodes[0]).toMatchObject({
      approxValues: 128,
      spellings: [
        ['mineral', 'NATIVE COPPER'],
        ['mineral', 'Native Copper'],
      ],
    });
  });

  it('selects a component in every group that has it', () => {
    expect(lookUp('components', 'chondrules', COMPONENTS).paths).toEqual([
      'component > CHONDRULE',
      'inclusion > CHONDRULE',
    ]);
    expect(lookUp('components', 'matrix', COMPONENTS).paths).toEqual([
      'component > MATRIX',
      'rock > MATRIX',
    ]);
  });

  it.each([
    ['CAI', ['inclusion > CAI']],
    ['CAIs', ['inclusion > CAI']],
    ['leachates', ['rock > LEACHATE']],
    ['presolar grains', ['rock > PRESOLAR GRAIN']],
    ['insoluble organic material', ['rock > INSOLUBLE ORGANIC MATERIAL']],
  ])('finds the component %s', (input, paths) => {
    expect(lookUp('components', input, COMPONENTS).paths).toEqual(paths);
  });

  it.each(['whole rock', 'glass', 'soil', 'olivine'])('has no component %s', (input) => {
    expect(refusal('components', [input], COMPONENTS).data?.reason).toBe('unknown_term');
  });
});

describe('flat vocabularies', () => {
  it.each([
    ['Chang\u2019e 5', "CHANG'E 5"],
    ['chang\u00b4e 5', "CHANG'E 5"],
    ['Change 5', "CHANG'E 5"],
    ['OSIRIS\u2011REx', 'OSIRIS-REX'],
    ['Osiris Rex', 'OSIRIS-REX'],
    ['Apollo 15', 'APOLLO 15'],
  ])('finds the mission %j', (input, name) => {
    expect(lookUp('expeditions', input, MISSIONS).paths).toEqual([name]);
  });

  it('asks which Apollo mission', () => {
    const error = refusal('expeditions', ['Apollo'], MISSIONS);
    expect(candidatesOf(error)).toHaveLength(6);
    // A flat name has no path to show.
    expect(candidatesOf(error)[0]).not.toHaveProperty('path');
  });

  it.each([
    ['Woods Hole', 'WOODS HOLE'],
    ['Lamont\u2013Doherty', 'LAMONT-DOHERTY EARTH OBSERVATORY OF COLUMBIA UNIVERSITY'],
    ['Oregon State', 'OREGON STATE UNIVERSITY'],
    ['St Mary\u2019s University', "ST. MARY'S UNIVERSITY"],
    ['CEREGE, Universite Aix-Marseille III', 'CEREGE, Universit\u00e9 Aix-Marseille III'],
    [
      'Georg-August-Universitat Gottingen',
      'GEORG\u2010AUGUST\u2010UNIVERSIT\u00c4T G\u00d6TTINGEN',
    ],
    ['guilin university of technology', 'GUILIN UNIVERSITY OF TECHNOLOGY'],
  ])('finds the PetDB laboratory %j', (input, name) => {
    expect(lookUp('laboratories', input, LABORATORIES).paths).toEqual([name]);
  });

  it.each([
    [
      "Institut de planetologie et d'astrosphysique de Grenoble-IPAG",
      'INSTITUT DE PLAN\u00c9TOLOGIE ET D\u2019ASTROSPHYSIQUE DE GRENOBLE-IPAG',
    ],
    ['Otto von Guericke University Magdeburg', 'OTTO VON GUERICKE UNIVERSITY MAGDEBURG'],
    ['KFA Julich', 'KFA J\u00dcLICH'],
    ['Universite Paris-Saclay', 'UNIVERSIT\u00c9 PARIS-SACLAY'],
    ['Rikkyo University', 'RIKKYO UNIVERSITY'],
    ['Chinese Academy of Sciences', 'CHINESE ACADEMY OF SCIENCES'],
    [
      "Centre Europ\u00e9en de Recherche et d'Enseignement des G\u00e9osciences de l'Environnement",
      'CENTRE EUROPE\u00b4EN DE RECHERCHE ET D\u2019ENSEIGNEMENT DES GE\u00b4OSCIENCES DE L\u2019ENVIRONNEMENT',
    ],
  ])('finds the Astromat laboratory %j', (input, name) => {
    expect(lookUp('laboratories', input, ASTROMAT_LABORATORIES).paths).toEqual([name]);
  });

  it('asks which of two laboratories that differ in stops alone', () => {
    // On record as `B.R.G.M.` and `BRGM`, and both can be typed as they are.
    expect(refusal('laboratories', ['B R G M'], LABORATORIES).data?.reason).toBe('ambiguous_term');
    expect(lookUp('laboratories', 'brgm', LABORATORIES).paths).toEqual(['BRGM']);
    expect(lookUp('laboratories', 'b.r.g.m.', LABORATORIES).paths).toEqual(['B.R.G.M.']);
  });
});

describe('comparing two names', () => {
  it.each([
    ['15555', ' 15555 ', 'exact'],
    ['allende', 'ALLENDE', 'exact'],
    ['D516\u2013PC75L', 'D516-PC75L', 'exact'],
    ['D516 PC75L', 'D516-PC75L', 'loose'],
    ['Vigarano', 'Vig\u00e1rano', 'loose'],
    ['15555,950', '15555', undefined],
    ['1555', '15555', undefined],
    ['-', '?', undefined],
  ] as const)('%j and %j match as %s', (input, name, how) => {
    expect(matchName(input, name)).toBe(how);
  });
});

/** Every recorded name leads back to its own node, typed as it stands. */
describe('every name on record', () => {
  const flat = [
    ['tectonic_settings', SETTINGS],
    ['laboratories', LABORATORIES],
    ['laboratories', ASTROMAT_LABORATORIES],
    ['expeditions', MISSIONS],
    ['expeditions', recordedVocabulary('petdb-vocabularies-expeditions')],
  ] as const;

  it.each(flat)('is found in %s when typed in lower case', (filter, vocabulary) => {
    const missed = readBack(filter, vocabulary, vocabulary.nodes, ({ path }) =>
      path[0].toLowerCase(),
    ).filter(({ nodes, wanted }) => !nodes.includes(wanted));
    expect(pathsOf(missed.map(({ wanted }) => wanted))).toEqual([]);
  });
});

describe('a basalt named for where it erupts', () => {
  it.each([
    ['MORB', 'mid-ocean ridge'],
    ['MORBs', 'mid-ocean ridge'],
    ['Mid\u2013Ocean Ridge Basalt', 'mid-ocean ridge'],
    ['OIB', 'ocean island'],
    ['ocean island basalts', 'ocean island'],
    ['IAB', 'volcanic arc'],
    ['arc basalt', 'volcanic arc'],
  ])('%s is no name on record, and the error says which two filters it is', (input, setting) => {
    const error = refusal('sample_types', [input], ROCKS);
    expect(error.data).toMatchObject({
      reason: 'unknown_term',
      recovery: {
        hint: `Set sample_types to basalt and tectonic_settings to ${setting}, then call this tool again.`,
      },
    });
    // What the hint names is on record.
    expect(lookUp('tectonic_settings', setting, SETTINGS).paths).not.toEqual([]);
    expect(lookUp('sample_types', 'basalt', ROCKS).paths).not.toEqual([]);
  });

  it('is a group of iron meteorites on Astromat, where IAB is on record', () => {
    expect(lookUp('sample_types', 'IAB', METEORITES).paths).toEqual([
      'METEORITE > Iron (Non-magmatic) > IAB Complex',
    ]);
  });

  it('gets no such hint on Astromat, which has no tectonic settings', () => {
    expect(refusal('sample_types', ['MORB'], METEORITES).data).not.toHaveProperty('recovery');
  });
});

describe('a mineral that is recorded under a wider name', () => {
  const MINERALS = {
    astromat: recordedVocabulary('astromat-vocabularies-analysistypes'),
    petdb: recordedVocabulary('petdb-vocabularies-analysistypes'),
  };
  const mineralsOf = (database: 'astromat' | 'petdb') => ({
    database,
    nodes: MINERALS[database].nodes.filter(
      ({ path }) => path.length === 2 && path[0] === 'mineral',
    ),
  });

  it.each([
    ['petdb', 'pyrope', 'garnet'],
    ['petdb', 'Almandine', 'garnet'],
    ['petdb', 'grossular', 'garnet'],
    ['petdb', 'labradorite', 'plagioclase'],
    ['petdb', 'bytownite', 'plagioclase'],
    ['petdb', 'forsterite', 'olivine'],
    ['petdb', 'fayalite', 'olivine'],
    ['petdb', 'hypersthene', 'orthopyroxene'],
    ['petdb', 'hedenbergite', 'clinopyroxene'],
    ['astromat', 'pyrope', 'garnet'],
    ['astromat', 'labradorite', 'plagioclase'],
  ] as const)('on %s, %s is searched as %s', (database, input, wider) => {
    const vocabulary = mineralsOf(database);
    const { data, message } = refusal('minerals', [input], vocabulary);
    expect(data).toMatchObject({
      reason: 'unknown_term',
      recovery: { hint: `Set minerals to ${wider}, then call this tool again.` },
    });
    // Not PYRITE, which is close to pyrope in spelling alone.
    expect(message).not.toContain('Nearest');
    expect(lookUp('minerals', wider, vocabulary).paths).toEqual([
      `mineral > ${wider.toUpperCase()}`,
    ]);
  });

  it.each(['forsterite', 'fayalite', 'bytownite', 'hedenbergite', 'hypersthene', 'majorite'])(
    '%s is on record in Astromat, and means itself there',
    (input) => {
      expect(lookUp('minerals', input, mineralsOf('astromat')).paths).toEqual([
        `mineral > ${input.toUpperCase()}`,
      ]);
    },
  );
});

describe('a place that a mission went to', () => {
  const FEATURES = recordedVocabulary('astromat-vocabularies-geofeatures-whole');

  it.each([
    ['Apollo 15', 'APOLLO 15'],
    ['Hadley\u2013Apennine', 'APOLLO 15'],
    ['taurus littrow', 'APOLLO 17'],
    ['Fra Mauro', 'APOLLO 14'],
    ['Descartes Highlands', 'APOLLO 16'],
    ['Mare Tranquillitatis', 'APOLLO 11'],
    ['Chang\u2019e-5', "CHANG'E 5"],
    ['Ryugu', 'HAYABUSA2'],
    ['Bennu', 'OSIRIS-REX'],
    ['Mare Crisium', 'LUNA 24'],
  ])('%s is no feature, and the error names its expedition', (input, expedition) => {
    expect(refusal('features', [input], FEATURES).data).toMatchObject({
      reason: 'unknown_term',
      recovery: { hint: `Set expeditions to ${expedition}, then call this tool again.` },
    });
    expect(lookUp('expeditions', expedition, MISSIONS).paths).toEqual([expedition]);
  });

  it('is found itself where it is on record', () => {
    expect(lookUp('features', 'Shorty Crater', FEATURES).paths).toEqual(['CRATER > SHORTY CRATER']);
  });
});

it('SNC is the three kinds of Martian meteorite that its letters stand for', () => {
  expect(lookUp('sample_types', 'SNC', METEORITES).paths).toEqual([
    'METEORITE > Achondrite (Differentiated) > Martian > Martian (chassignite)',
    'METEORITE > Achondrite (Differentiated) > Martian > Martian (nakhlite)',
    'METEORITE > Achondrite (Differentiated) > Martian > Martian (shergottite)',
  ]);
});
