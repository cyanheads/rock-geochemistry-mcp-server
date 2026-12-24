/**
 * @fileoverview The variables of one database. The vocabulary files codes under groups; here a code
 * that several mass-fraction groups hold is one variable, and a code in any other group is a variable
 * of that group alone. Pure.
 * @module services/vocabulary/variable-catalog
 */

import { MASS_FRACTION_GROUPS, type VocabularyNode } from '../types.js';
import { exactForm, plainText, tidySpaces } from './name-folding.js';
import { variableLabel } from './variable-aliases.js';

/** One variable of a database. */
export interface CatalogVariable {
  /** Values recorded under all its groups. Approximate. */
  readonly approxValues: number;
  /** The upstream code, byte for byte. */
  readonly code: string;
  /** Upstream groups that hold it. More than one only for mass fractions. */
  readonly groups: readonly [string, ...string[]];
  /** `ResolvedVariable.id`: the code, or `GROUP:CODE` where the code alone means something else. */
  readonly id: string;
  /** True for the variable the code means when no group is given with it. */
  readonly isMassFraction: boolean;
  readonly label?: string;
  /** The code in plain text, for matching. */
  readonly name: string;
}

/** Every variable of a database, and the names they go by. */
export interface VariableCatalog {
  /** `ResolvedVariable.id` for the group and code of a recorded value. */
  nameOf(group: string, code: string): string;
  readonly variables: readonly CatalogVariable[];
  /**
   * The variables as one group holds them, a merged one cut down to that group.
   *
   * @param group - In any case.
   * @returns `undefined` when no group has the name.
   */
  within(group: string): readonly CatalogVariable[] | undefined;
}

const MASS_FRACTIONS: ReadonlySet<string> = new Set(MASS_FRACTION_GROUPS);

const catalogs = new WeakMap<readonly VocabularyNode[], VariableCatalog>();

/**
 * The catalog of the nodes of a `variables` vocabulary. Built once for each list, since the
 * vocabulary service keeps a list for a day and every call reads it.
 */
export function catalogVariables(nodes: readonly VocabularyNode[]): VariableCatalog {
  const known = catalogs.get(nodes);
  if (known) return known;
  const catalog = buildCatalog(nodes);
  catalogs.set(nodes, catalog);
  return catalog;
}

function buildCatalog(nodes: readonly VocabularyNode[]): VariableCatalog {
  /** Values by group, for each code as upstream spells it. */
  const holders = new Map<string, Map<string, number>>();
  for (const { approxValues, spellings } of nodes) {
    // Codes that differ in case are different variables, so each spelling stands for itself.
    for (const [group, code] of spellings) {
      if (group === undefined || code === undefined) continue;
      const byGroup = holders.get(code) ?? new Map<string, number>();
      holders.set(code, byGroup.set(group, (byGroup.get(group) ?? 0) + approxValues));
    }
  }
  const groupsByName = new Map(
    [...holders].map(([code, byGroup]) => [tidySpaces(code), [...byGroup.keys()]]),
  );

  function nameOf(group: string, code: string): string {
    const name = tidySpaces(code);
    const isElsewhere = groupsByName.get(name)?.some((other) => other !== group) ?? false;
    return isElsewhere && !MASS_FRACTIONS.has(group) ? `${group}:${name}` : name;
  }

  function describe(
    code: string,
    groups: readonly [string, ...string[]],
    id = nameOf(groups[0], code),
  ): CatalogVariable {
    const label = variableLabel(groups[0], code);
    const byGroup = holders.get(code);
    return {
      approxValues: groups.reduce((sum, group) => sum + (byGroup?.get(group) ?? 0), 0),
      code,
      groups,
      id,
      isMassFraction: MASS_FRACTIONS.has(groups[0]),
      ...(label !== undefined && { label }),
      name: plainText(code),
    };
  }

  const variables = [...holders].flatMap(([code, byGroup]) => {
    const [first, ...others] = MASS_FRACTION_GROUPS.filter((group) => byGroup.has(group));
    const alone = [...byGroup.keys()].filter((group) => !MASS_FRACTIONS.has(group));
    return [
      ...(first ? [describe(code, [first, ...others])] : []),
      ...alone.map((group) => describe(code, [group])),
    ];
  });

  function within(name: string): readonly CatalogVariable[] | undefined {
    const wanted = exactForm(name);
    const held = variables.flatMap((variable) => {
      const group = variable.groups.find((candidate) => exactForm(candidate) === wanted);
      if (group === undefined) return [];
      if (variable.groups.length === 1) return [variable];
      return [describe(variable.code, [group], `${group}:${variable.id}`)];
    });
    return held.length > 0 ? held : undefined;
  }

  return { nameOf, variables, within };
}
