/**
 * @fileoverview Finds the variables one input stands for, and those close to it. Pure.
 * @module services/vocabulary/variable-matching
 */

import { mostValuesFirst } from '../measurements/order.js';
import { bareForm, closest, plainText } from './name-folding.js';
import { expandVariableAlias, namesList } from './variable-aliases.js';
import type { CatalogVariable, VariableCatalog } from './variable-catalog.js';

/** What an input matched. `ambiguous` holds every variable that could be meant. */
type VariableMatch =
  | {
      /** True when the input names a list, so that each variable was asked for and not any of them. */
      readonly isList?: true;
      readonly outcome: 'ambiguous' | 'found';
      readonly variables: readonly [CatalogVariable, ...CatalogVariable[]];
    }
  | { readonly outcome: 'none' };

/** `MAJ:Ni`, `MAJ > Ni`, and the upstream form `MAJ::Ni`. */
const GROUP_AND_CODE = /^([^\s:>]+)\s*(?::+|>)\s*(.+)$/;

/** The group that a code such as `FO[EM]` names in its brackets. */
const BRACKETED_GROUP = /\[(\w+)\]$/;

/** Other forms of one ratio: initial, age-corrected, present-day, juvenile, and relative to air. */
const RATIO_FORM = /\((?:I|T0?|0|JUV|R\/Ra)\)$/;

/**
 * One of several variables that share a code: the mass fraction if there is one, since that is what
 * `SiO2` means unless a group says otherwise. An end member and a mode of one mineral stay ambiguous.
 */
function choose(sharing: readonly CatalogVariable[]): VariableMatch {
  const massFraction = sharing.find(({ isMassFraction }) => isMassFraction);
  const [first, ...others] = massFraction ? [massFraction] : sharing;
  if (!first) return { outcome: 'none' };
  return { outcome: others.length > 0 ? 'ambiguous' : 'found', variables: [first, ...others] };
}

function byAlias(name: string, scope: readonly CatalogVariable[]): VariableMatch {
  const codes = expandVariableAlias(name) ?? [];
  // The codes of `Fo` are one quantity, so `FORSTERITE` is read in the group `FO[EM]` names.
  const group = codes.map((code) => BRACKETED_GROUP.exec(code)?.[1]).find(Boolean);
  const matches = codes.map((code) => {
    const sharing = scope.filter((variable) => variable.name === code);
    const inGroup = sharing.filter(({ groups }) => groups.some((held) => held === group));
    return choose(inGroup.length > 0 ? inGroup : sharing);
  });
  const ambiguous = matches.find(({ outcome }) => outcome === 'ambiguous');
  if (ambiguous) return ambiguous;
  const [first, ...others] = matches.flatMap((match) =>
    match.outcome === 'found' ? match.variables : [],
  );
  if (!first) return { outcome: 'none' };
  return {
    outcome: 'found',
    variables: [first, ...others],
    ...(namesList(name) && { isList: true }),
  };
}

/** A code in one case, with one mark between the parts of a ratio: `Ar36/Ar38tr` is `Ar36_Ar38tr`. */
function foldCode(name: string): string {
  return name.toLowerCase().replaceAll('/', '_');
}

function ignoringCase(name: string, scope: readonly CatalogVariable[]): VariableMatch {
  const wanted = foldCode(name);
  const [first, ...others] = scope.filter((variable) => foldCode(variable.name) === wanted);
  if (!first) return { outcome: 'none' };
  return others.every((other) => other.name === first.name)
    ? choose([first, ...others])
    : { outcome: 'ambiguous', variables: [first, ...others] };
}

/**
 * Looks an input up as a code as written, then in the alias table, then as a code in any case. A
 * group before the code limits all three to that group.
 */
export function matchVariable(input: string, catalog: VariableCatalog): VariableMatch {
  const text = plainText(input);
  const [, group = '', code = ''] = GROUP_AND_CODE.exec(text) ?? [];
  const inGroup = catalog.within(group);
  const name = inGroup ? code : text;
  const scope = inGroup ?? catalog.variables;
  const written = choose(scope.filter((variable) => variable.name === name));
  if (written.outcome !== 'none') return written;
  const alias = byAlias(name, scope);
  return alias.outcome === 'none' ? ignoringCase(name, scope) : alias;
}

/** `Mg#`, `Mg number`, and `Mg-number`: molar Mg over Mg and Fe. */
const MG_NUMBER = /^mg[ -]?(?:#|no\.?|number)$/i;

/**
 * The two variables that give a ratio the databases don't record: `La` and `Sm` for `La/Sm`, and
 * `MgO` and `FeOT` for `Mg#`. Ask only once the input is known to match nothing.
 *
 * @returns `undefined` for an input that isn't a ratio of two variables on record.
 */
export function inputsOfRatio(
  input: string,
  catalog: VariableCatalog,
): readonly string[] | undefined {
  const text = plainText(input);
  const parts = MG_NUMBER.test(text) ? ['MgO', 'FeOT'] : text.split(/ ?\/ ?/);
  if (parts.length !== 2) return;
  const ids = parts.flatMap((part) => {
    const match = matchVariable(part, catalog);
    return match.outcome === 'found' && match.variables.length === 1 ? [match.variables[0].id] : [];
  });
  return ids.length === 2 ? ids : undefined;
}

/**
 * The variables closest to an input that matched nothing, by edit distance to the code or its plain
 * meaning, then most values first.
 */
export function nearestVariables(
  input: string,
  catalog: VariableCatalog,
  count: number,
): CatalogVariable[] {
  const code = GROUP_AND_CODE.exec(plainText(input))?.[2] ?? input;
  const wanted = bareForm(expandVariableAlias(code)?.[0] ?? code);
  return closest(
    wanted,
    catalog.variables.toSorted(mostValuesFirst),
    ({ label, name }) => [name, ...(label ? [label] : [])].map(bareForm),
    count,
  );
}

/**
 * Variables a caller may have meant as well, most values first: other forms of a selected ratio,
 * another code with the same meaning, and the code in another group unless a group was given.
 */
export function similarVariables(
  selected: readonly CatalogVariable[],
  catalog: VariableCatalog,
  count: number,
): CatalogVariable[] {
  const taken = new Set(selected.map(({ id }) => id));
  const isClose = (candidate: CatalogVariable) =>
    selected.some(({ groups: [group], id, label, name }) => {
      if (candidate.name === name) return !id.startsWith(`${group}:`);
      return (
        candidate.name.replace(RATIO_FORM, '') === name.replace(RATIO_FORM, '') ||
        (label !== undefined && candidate.label === label)
      );
    });
  return catalog.variables
    .filter((candidate) => !taken.has(candidate.id) && isClose(candidate))
    .toSorted(mostValuesFirst)
    .slice(0, count);
}
