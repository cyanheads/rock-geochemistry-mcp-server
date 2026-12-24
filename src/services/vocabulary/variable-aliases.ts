/**
 * @fileoverview Other ways to write a variable, and plain meanings for common codes. Every meaning
 * given here is also accepted as input.
 * @module services/vocabulary/variable-aliases
 */

import { plainText } from './name-folding.js';

/** Element symbols and names. `D` is deuterium. */
const ELEMENT_NAMES = new Map(
  'Ag silver,Al aluminum,Ar argon,As arsenic,Au gold,B boron,Ba barium,Be beryllium,Bi bismuth,Br bromine,C carbon,Ca calcium,Cd cadmium,Ce cerium,Cl chlorine,Co cobalt,Cr chromium,Cs cesium,Cu copper,D deuterium,Dy dysprosium,Er erbium,Eu europium,F fluorine,Fe iron,Ga gallium,Gd gadolinium,Ge germanium,H hydrogen,He helium,Hf hafnium,Hg mercury,Ho holmium,I iodine,In indium,Ir iridium,K potassium,Kr krypton,La lanthanum,Li lithium,Lu lutetium,Mg magnesium,Mn manganese,Mo molybdenum,N nitrogen,Na sodium,Nb niobium,Nd neodymium,Ne neon,Ni nickel,O oxygen,Os osmium,P phosphorus,Pa protactinium,Pb lead,Pd palladium,Pm promethium,Po polonium,Pr praseodymium,Pt platinum,Pu plutonium,Ra radium,Rb rubidium,Re rhenium,Rh rhodium,Ru ruthenium,S sulfur,Sb antimony,Sc scandium,Se selenium,Si silicon,Sm samarium,Sn tin,Sr strontium,Ta tantalum,Tb terbium,Te tellurium,Th thorium,Ti titanium,Tl thallium,Tm thulium,U uranium,V vanadium,W tungsten,Xe xenon,Y yttrium,Yb ytterbium,Zn zinc,Zr zirconium'
    .split(',')
    .map((entry): [string, string] => {
      const space = entry.indexOf(' ');
      return [entry.slice(0, space), entry.slice(space + 1)];
    }),
);

/** Symbols by lowercase symbol and name. */
const SYMBOLS = new Map([
  ...[...ELEMENT_NAMES].flatMap(([symbol, name]): [string, string][] => [
    [symbol.toLowerCase(), symbol],
    [name, symbol],
  ]),
  ['aluminium', 'Al'],
  ['caesium', 'Cs'],
  ['sulphur', 'S'],
]);

const LANTHANIDES = 'La Ce Pr Nd Sm Eu Gd Tb Dy Ho Er Tm Yb Lu'.split(' ');
const MAJOR_OXIDES = 'SiO2 TiO2 Al2O3 FeOT MnO MgO CaO Na2O K2O P2O5'.split(' ');

/** The usual oxide of each element, whose code says nothing to a search for the element's name. */
const OXIDES =
  'SiO2 TiO2 Al2O3 Cr2O3 MnO MgO CaO Na2O K2O P2O5 NiO CoO V2O3 ZnO BaO SrO ZrO2 HfO2 Nb2O5 Ta2O5 Sc2O3 Y2O3 La2O3 Ce2O3 Pr2O3 Nd2O3 Sm2O3 Eu2O3 Gd2O3 Dy2O3 Er2O3 Yb2O3 PbO CuO ThO2 UO2'.split(
    ' ',
  );

/** Meanings that no pattern gives. */
const NAMED_CODES = new Map([
  ...OXIDES.map((code): [string, string] => [
    code,
    `${ELEMENT_NAMES.get(code.replace(/\d*O\d*$/, ''))} oxide`,
  ]),
  ['AGE', 'age'],
  ['CO1', 'carbon monoxide'],
  ['CO2', 'carbon dioxide'],
  ['Fe2O3', 'iron(III) oxide'],
  ['Fe2O3T', 'total iron as Fe2O3'],
  ['Fe3P_FeT', 'ferric iron over total iron'],
  ['Fe3_SUMFe', 'ferric iron over total iron'],
  ['FeO', 'iron(II) oxide'],
  ['FeOT', 'total iron as FeO'],
  ['FeTOT', 'total iron as Fe'],
  ['H2O', 'water'],
  ['H2OM', 'adsorbed water, H2O-'],
  ['H2OP', 'bound water, H2O+'],
  ['He3_He4(R/Ra)', '3He/4He relative to air'],
  ['LOI', 'loss on ignition'],
  ['PRESS', 'pressure'],
  ['SO2', 'sulfur dioxide'],
  ['SO3', 'sulfur trioxide'],
  ['TEMP', 'temperature'],
]);

/**
 * End members and modal minerals that PetDB records under two codes each: a short one that names its
 * group in brackets, `FO[EM]`, and the mineral's name, `FORSTERITE`.
 */
const MINERAL_CODES = [
  {
    group: 'EM',
    describe: (mineral: string) => `${mineral} end member`,
    minerals: {
      AB: 'albite',
      AN: 'anorthite',
      EN: 'enstatite',
      FA: 'fayalite',
      FO: 'forsterite',
      FS: 'ferrosilite',
      OR: 'orthoclase',
      WO: 'wollastonite',
    },
  },
  {
    group: 'MODE',
    describe: (mineral: string) => `modal ${mineral}`,
    minerals: {
      AMPH: 'amphibole',
      CPX: 'clinopyroxene',
      GAR: 'garnet',
      GM: 'groundmass',
      OL: 'olivine',
      OPX: 'orthopyroxene',
      PLAG: 'plagioclase',
      SP: 'spinel',
      VES: 'vesicles',
    },
  },
].flatMap(({ describe, group, minerals }) =>
  Object.entries(minerals).map(([short, mineral]) => ({
    codes: [`${short}[${group}]`, mineral.toUpperCase()],
    group,
    label: describe(mineral),
    // `olivine` alone isn't an alias, since it can mean the mode or the end member.
    words: group === 'EM' ? [short.toLowerCase(), mineral] : [],
  })),
);

const MINERAL_LABELS = new Map(
  MINERAL_CODES.flatMap(({ codes, group, label }) =>
    codes.map((code): [string, string] => [`${group}:${code}`, label]),
  ),
);

/** Names of a whole list of variables, by lowercase text. */
const LISTS = new Map<string, readonly string[]>([
  ...['ree', 'rare earth elements', 'lanthanides'].map((word): [string, string[]] => [
    word,
    LANTHANIDES,
  ]),
  ['major oxides', MAJOR_OXIDES],
]);

/** Codes by lowercase text. Several codes are ways to record one quantity, except in `LISTS`. */
const WORDS = new Map<string, readonly string[]>([
  ...LISTS,
  ...[...NAMED_CODES].map(([code, label]): [string, string[]] => [label.toLowerCase(), [code]]),
  ...MINERAL_CODES.flatMap(({ codes, label, words }) =>
    [label, ...words].map((word): [string, string[]] => [word, codes]),
  ),
  ...['ferric iron over total iron', 'fe3+/σfe', 'fe3+/fet', 'fe3+/fetot'].map(
    (word): [string, string[]] => [word, ['Fe3_SUMFe', 'Fe3P_FeT']],
  ),
  ['h2o+', ['H2OP']],
  ['h2o-', ['H2OM']],
  ['alumina', ['Al2O3']],
  ['r/ra', ['He3_He4(R/Ra)']],
  ['silica', ['SiO2']],
]);

/** `FeO*`, `FeOt`, `FeO(T)`, `FeO total`, `total FeO`. */
const TOTAL_IRON =
  /^(?:total (feo|fe2o3)|(feo|fe2o3) ?(?:\*|t|tot|total|\(t\)|\(tot\)|\(total\)))$/i;

/**
 * What a suffix says about an isotope quantity, and the ways to write it: `87Sr/86Sr(i)`,
 * `(87Sr/86Sr)i`, `initial 87Sr/86Sr`, and `87Sr/86Sr, initial`.
 */
const FORMS = [
  { label: 'initial', suffix: '(I)', written: 'i|initial' },
  { label: 'age-corrected', suffix: '(T)', written: 't|age-corrected' },
  { label: 'present-day', suffix: '(0)', written: '0|present-day' },
  { label: 'relative to air', suffix: '(R/Ra)', written: 'r/ra' },
].map(({ label, suffix, written }) => ({
  label,
  suffix,
  patterns: [
    `^(.+?),? ?\\((?:${written})\\)$`,
    `^\\(([^()]+)\\)_?(?:${written})$`,
    `^${label} (.+)$`,
    `^(.+?),? ${label}$`,
  ].map((pattern) => new RegExp(pattern, 'i')),
}));

const GREEK_WORDS = new Map([
  ['\u0394', 'capital delta '],
  // The increment sign, which looks the same.
  ['\u2206', 'capital delta '],
  ['δ', 'delta '],
  ['ε', 'epsilon '],
  // The open e of phonetic alphabets, which some fonts use for epsilon.
  ['\u025b', 'epsilon '],
  ['γ', 'gamma '],
  ['μ', 'mu '],
]);

/** Ways to report an isotope ratio against a standard. `code` is how the codes begin. */
const NOTATIONS = [
  { code: 'CAP_DELTA', label: 'capital delta', written: 'cap(?:ital)?[ _-]?delta' },
  { code: 'DELTA', label: 'delta', written: 'delta|d' },
  { code: 'E', label: 'epsilon', written: 'epsilon|e' },
  { code: 'G', label: 'gamma', written: 'gamma|g' },
  { code: 'MU', label: 'mu', written: 'mu' },
].map(({ code, label, written }) => ({
  code,
  label,
  pattern: new RegExp(`^(?:${written})(?: ?('|prime\\b))?[ _-]*(.+)$`, 'i'),
}));

/** `Sr87` for `87Sr`, `Sr87`, `Sr-87`, and `strontium-87`. `Sr` for the element alone. */
function isotopeCode(text: string): string | undefined {
  const [, before, name = '', after] = /^(?:(\d+)[ -]?)?([a-z]+)(?:[ -]?(\d+))?$/i.exec(text) ?? [];
  const symbol = SYMBOLS.get(name.toLowerCase());
  if (symbol === undefined || (before && after)) return;
  return `${symbol}${before ?? after ?? ''}`;
}

/** `Sr87_Sr86` for `87Sr/86Sr`, `Sr87/Sr86`, and `87/86Sr`. One isotope comes back as itself. */
function isotopesCode(text: string): string | undefined {
  const [, over, under, element] = /^(\d+)\/(\d+)[ -]?([a-z]+)$/i.exec(text) ?? [];
  const parts = element ? [`${over}${element}`, `${under}${element}`] : text.split(/ ?[/_] ?/);
  const codes = parts.map(isotopeCode).filter((code) => code !== undefined);
  return parts.length <= 2 && codes.length === parts.length ? codes.join('_') : undefined;
}

/** `E_Nd` for `epsilon Nd` and `eNd`, and the plain code where no notation comes first. */
function measuredCode(text: string): string | undefined {
  // An element comes first, so that `Dy` isn't read as a delta of yttrium.
  const isotopes = isotopesCode(text);
  if (isotopes !== undefined) return isotopes;
  for (const { code, pattern } of NOTATIONS) {
    const [, prime, rest = ''] = pattern.exec(text) ?? [];
    const measured = isotopesCode(rest);
    if (measured !== undefined) {
      return `${code}${prime ? "'" : ''}_${measured === 'H2' ? 'D' : measured}`;
    }
  }
  return;
}

/** The code of an isotope quantity written in any of the usual ways, in at most one form. */
function isotopeQuantity(written: string): string | undefined {
  const text = plainText(
    written.replace(
      /[\u0394\u2206δε\u025bγμ]/g,
      (letter) => ` ${GREEK_WORDS.get(letter) ?? letter}`,
    ),
  );
  for (const { patterns, suffix } of FORMS) {
    for (const pattern of patterns) {
      const [, rest] = pattern.exec(text) ?? [];
      const code = rest && measuredCode(rest);
      if (code) return `${code}${suffix}`;
    }
  }
  return measuredCode(text);
}

/**
 * Codes an input stands for, by the alias table and the isotope patterns: `87Sr/86Sr` gives
 * `Sr87_Sr86`, `Fo` gives `FO[EM]` and `FORSTERITE`, `REE` gives the 14 lanthanides.
 *
 * The codes aren't checked against a vocabulary. The caller drops those the database lacks, and
 * treats an input whose codes are all lacking as unknown.
 *
 * @param input - Called only after the input failed to match a code as written. A match that ignores
 * case comes after this one, because it would take `CO` for cobalt, and `forsterite` for one of its
 * two codes.
 * @returns `undefined` when nothing in the table fits.
 */
export function expandVariableAlias(input: string): readonly string[] | undefined {
  const text = plainText(input);
  // Both databases write carbon monoxide `CO1`.
  if (text === 'CO') return ['CO1'];
  const word = WORDS.get(text.toLowerCase());
  if (word) return word;
  const [, before, after] = TOTAL_IRON.exec(text) ?? [];
  const iron = (before ?? after)?.toLowerCase();
  if (iron) return [iron === 'feo' ? 'FeOT' : 'Fe2O3T'];
  // Where Greek letters are missing, `D17O` is written for both deltas, so it stands for both.
  const readings = /^D\d+[A-Za-z]/.test(text)
    ? ['delta', 'capital delta'].map((delta) => `${delta} ${text.slice(1)}`)
    : [text];
  const codes = readings.map(isotopeQuantity).filter((code) => code !== undefined);
  return codes.length > 0 ? codes : undefined;
}

/** Whether an input names a list of variables, each wanted, and not one quantity with several codes. */
export function namesList(input: string): boolean {
  return LISTS.has(plainText(input).toLowerCase());
}

/** Groups whose codes name isotopes. Elsewhere `H2` and `N2` are gases. */
const ISOTOPE_GROUPS: ReadonlySet<string> = new Set(['IR', 'IS', 'NGAS', 'US']);

/** Groups in which an element symbol isn't the element's concentration. */
const MINERAL_GROUPS: ReadonlySet<string> = new Set(['EM', 'MODE']);

const ISOTOPE_CODE =
  /^(?:(?<notation>CAP_DELTA|DELTA|E|G|MU)(?<prime>'?)_)?(?<symbol>[A-Z][a-z]?)(?<mass>\d*)(?:_(?<underSymbol>[A-Z][a-z]?)(?<underMass>\d*))?(?<suffix>\((?:I|T|0)\))?$/;

/** The meaning of an isotope code or an element symbol. */
function isotopeLabel(group: string, code: string): string | undefined {
  const { mass, notation, prime, suffix, symbol, underMass, underSymbol } =
    ISOTOPE_CODE.exec(code)?.groups ?? {};
  const element = ELEMENT_NAMES.get(symbol ?? '');
  if (element === undefined || (underSymbol && !ELEMENT_NAMES.has(underSymbol))) return;
  const ratio = underSymbol && `${mass}${symbol}/${underMass}${underSymbol}`;
  const form = FORMS.find((known) => known.suffix === suffix);
  const inForm = (meaning: string) => (form ? `${form.label} ${meaning}` : meaning);
  const against = NOTATIONS.find((known) => known.code === notation);
  if (against) {
    const measured = ratio ?? (mass ? `${mass}${symbol}` : element);
    return inForm(`${against.label} ${prime ? 'prime ' : ''}${measured}`);
  }
  if (ratio) return inForm(ratio);
  if (suffix || MINERAL_GROUPS.has(group)) return;
  if (!mass) return element;
  return ISOTOPE_GROUPS.has(group) && symbol !== 'D' ? `${element}-${mass}` : undefined;
}

/**
 * Plain meaning of a code: "epsilon neodymium" for `E_Nd`, "total iron as FeO" for `FeOT`.
 *
 * @returns `undefined` for a code the table doesn't describe.
 */
export function variableLabel(group: string, code: string): string | undefined {
  const name = plainText(code);
  return (
    NAMED_CODES.get(name) ?? MINERAL_LABELS.get(`${group}:${name}`) ?? isotopeLabel(group, name)
  );
}
