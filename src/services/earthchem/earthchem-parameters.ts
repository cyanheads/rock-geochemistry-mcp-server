/**
 * @fileoverview The query parameters of the EarthChem API: which ones exist here, and the one form
 * each is sent in. The API answers a name or a form it doesn't know as if it weren't there, with no
 * error, so nothing outside this file writes a parameter.
 * @module services/earthchem/earthchem-parameters
 */

/** A variable: its group and code, as the vocabulary spells them. */
export interface VariableTerm {
  readonly code: string;
  readonly group: string;
}

/** A sample type: its names from the root, as the vocabulary spells them. */
export interface TaxonTerm {
  /** True for a node the vocabulary lists as a parent. It selects everything under the node. */
  readonly isBranch: boolean;
  readonly path: readonly [string, ...string[]];
}

/** A named place and its feature type. */
export interface GeoFeatureTerm {
  readonly name: string;
  readonly type: string;
}

/** A whole analysis type (`rock`), or one of its subtypes (`rock`, `GLASS`). */
export interface AnalysisTypeTerm {
  readonly group: string;
  readonly name?: string;
}

/** Edges in decimal degrees. `west` is greater than `east` across the antimeridian. */
export interface BoundingBox {
  readonly east: number;
  readonly north: number;
  readonly south: number;
  readonly west: number;
}

/**
 * Filters of one request. Terms within a filter mean "any of these"; filters combine as "all of
 * these". A filter that is set holds at least one term: an empty list throws, because leaving the
 * filter out would answer a broader question than the one asked.
 */
export interface SearchFilters {
  readonly analysisTypes?: readonly AnalysisTypeTerm[];
  readonly authors?: readonly string[];
  readonly boundingBox?: BoundingBox;
  /** One citation number. */
  readonly citation?: number;
  readonly expeditions?: readonly string[];
  readonly geoFeatures?: readonly GeoFeatureTerm[];
  readonly laboratories?: readonly string[];
  /** One year. A range is checked on the records after reading. */
  readonly publicationYear?: number;
  /** One sample ID. */
  readonly sample?: string;
  /** Exact sample names, case included. Several samples can have one name. PetDB only. */
  readonly sampleNames?: readonly string[];
  readonly taxons?: readonly TaxonTerm[];
  readonly tectonicSettings?: readonly string[];
  readonly variables?: readonly VariableTerm[];
}

/** Every query parameter this server sends. */
type ParameterName =
  | 'afterKey'
  | 'analysisTypes'
  | 'authors'
  | 'boundingBox'
  | 'citation'
  | 'expeditions'
  | 'geoFeatures'
  | 'laboratories'
  | 'publicationYears'
  | 'q'
  | 'sample'
  | 'sampleNames'
  | 'size'
  | 'taxons'
  | 'tectonicSettings'
  | 'variables';

/** Parameters ready to encode. */
export type Parameters = Partial<Record<ParameterName, string>>;

/** Means "or" between terms, on both hosts. */
const OR = '||';

/**
 * Whether a name can go inside brackets. The grammar has no escape for its own marks, so a name that
 * holds one selects nothing. Leave such a variable out of the request and pick it from the records.
 */
export function isSendableName(name: string): boolean {
  return name.trim() !== '' && !/[[\]]/.test(name) && !name.includes(OR);
}

/**
 * Writes one bracketed term: `MAJ::[MgO]`, `igneous::[volcanic::[mafic::[BASALT]]]`, or
 * `igneous::[plutonic::[]]` for a branch. Every bracket holds one name, because the hosts read a list
 * inside one differently; several terms repeat the whole form.
 */
function bracketed(path: readonly [string, ...string[]], isBranch = false): string {
  const refused = path.find((name) => !isSendableName(name));
  if (refused !== undefined) {
    throw new Error(`The EarthChem query grammar can't carry the name "${refused}".`);
  }
  const written = path.toReversed();
  const innermost = isBranch ? '' : (written.shift() ?? '');
  return written.reduce((inner, name) => `${name}::[${inner}]`, innermost);
}

function anyOf<T>(
  filter: keyof SearchFilters,
  terms: readonly T[] | undefined,
  write: (term: T) => string,
): string | undefined {
  if (terms === undefined) return;
  if (terms.length === 0) throw new Error(`The ${filter} filter is set but names nothing.`);
  return [...new Set(terms.map(write))].join(OR);
}

/** An exact name outside brackets. It may hold a comma or a bracket. */
function plain(name: string): string {
  if (name.trim() === '' || name.includes(OR)) {
    throw new Error(`The EarthChem query grammar can't carry the name "${name}".`);
  }
  return name;
}

/** Whether a sample name can be sent. The API takes a comma in one as the end of the name. */
export function isSendableSampleName(name: string): boolean {
  return name.trim() !== '' && !name.includes(',') && !name.includes(OR);
}

function sampleName(name: string): string {
  if (isSendableSampleName(name)) return name;
  throw new Error(`The EarthChem query grammar can't carry the sample name "${name}".`);
}

/** Writes the filters as parameters, unset ones left out. */
export function filterParameters(filters: SearchFilters): Parameters {
  const { boundingBox: box, citation, publicationYear, sample } = filters;
  const written: Record<string, string | undefined> = {
    analysisTypes: anyOf('analysisTypes', filters.analysisTypes, ({ group, name }) =>
      name === undefined ? plain(group) : bracketed([group, name]),
    ),
    authors: anyOf('authors', filters.authors, plain),
    boundingBox:
      box && `topLeft::[${box.west},${box.north}]${OR}bottomRight::[${box.east},${box.south}]`,
    citation: citation === undefined ? undefined : `citationNum::${citation}`,
    expeditions: anyOf('expeditions', filters.expeditions, plain),
    geoFeatures: anyOf('geoFeatures', filters.geoFeatures, ({ name, type }) =>
      bracketed([type, name]),
    ),
    laboratories: anyOf('laboratories', filters.laboratories, plain),
    publicationYears: publicationYear === undefined ? undefined : String(publicationYear),
    sample: sample === undefined ? undefined : `id::${plain(sample)}`,
    sampleNames: anyOf('sampleNames', filters.sampleNames, sampleName),
    taxons: anyOf('taxons', filters.taxons, ({ isBranch, path }) => bracketed(path, isBranch)),
    tectonicSettings: anyOf('tectonicSettings', filters.tectonicSettings, plain),
    variables: anyOf('variables', filters.variables, ({ code, group }) => bracketed([group, code])),
  } satisfies Partial<Record<ParameterName, string | undefined>>;
  return Object.fromEntries(Object.entries(written).filter(([, value]) => value !== undefined));
}

/** Joins a base URL, a path, and parameters, each value percent-encoded. */
export function requestUrl(base: string, path: string, parameters: Parameters): string {
  const query = Object.entries(parameters)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');
  return query ? `${base}${path}?${query}` : `${base}${path}`;
}
