/**
 * @fileoverview Other recorded forms of requested variables (iron forms, element/oxide pairs, and
 * `E_`/`MU_` isotope anomalies) in a selection, shared across one optional scoped lookup.
 * @module mcp-server/tools/shared/iron-forms
 */

import { z } from '@cyanheads/mcp-ts-core';
import { optionalCall, readLookup } from '../../../services/call.js';
import { compareText, getOrAdd } from '../../../services/measurements/order.js';
import { omitFilters } from '../../../services/resolved-query.js';
import {
  type Call,
  type DatabaseSource,
  MASS_FRACTION_GROUPS,
  type ResolvedQuery,
  type Term,
} from '../../../services/types.js';
import { ELEMENT_NAMES } from '../../../services/vocabulary/element-names.js';
import { isCountUnavailable } from './empty-result.js';
import { areaCountNotices } from './filters.js';
import { notices } from './notices.js';
import { text } from './render.js';

const IRON_CODES: ReadonlySet<string> = new Set(['FeO', 'FeOT', 'Fe2O3', 'Fe2O3T', 'Fe', 'FeTOT']);
const MASS_FRACTIONS: ReadonlySet<string> = new Set(MASS_FRACTION_GROUPS);
const ANOMALY_GROUPS: ReadonlySet<string> = new Set(['IS', 'IR']);
const EXCLUDED_OXIDE_ELEMENTS: ReadonlySet<string> = new Set(['Fe', 'H', 'C', 'N', 'O']);
const EXCLUDED_OXYANIONS: ReadonlySet<string> = new Set(['PO4', 'SO4']);
const OXIDE_CODE = /^([A-Z][a-z]?)(?:\d*)O(?:\d*)(?:T|TOT)?$/;
const ANOMALY_CODE = /^(?:E|MU)_(([A-Z][a-z]?)\d+(?:\((?:I|T|0)\))?)$/;

/** An empty list means the count succeeded and found no other forms. */
export const ironFormsSchema = z
  .array(
    z
      .object({
        variable: z.string().describe('Variable to request for this form.'),
        approx_values: z.number().describe('Approximate number of values.'),
      })
      .describe('One form of iron.'),
  )
  .optional()
  .describe(
    'Other iron forms under the same non-variable filters. Empty if none, absent if uncounted or no iron requested. Never convert or add them.',
  );

/** An empty list means the count succeeded (or every database form was requested) with no other forms. */
export const otherFormsSchema = z
  .array(
    z
      .object({
        for_variable: z.string().describe('Requested variable that has this other recorded form.'),
        variable: z.string().describe('Variable to request for this other form.'),
        approx_values: z.number().describe('Approximate number of values.'),
      })
      .describe('One other recorded form of a requested variable.'),
  )
  .optional()
  .describe(
    'Other recorded forms (oxide/element or E_/MU_ isotope anomaly) of requested non-iron variables under the same non-variable filters. Empty if none, absent if uncounted or no pairable variable requested. Never convert or add them.',
  );

type IronForms = z.output<typeof ironFormsSchema>;
type OtherForms = z.output<typeof otherFormsSchema>;

function hasGroup(groups: readonly string[] | undefined, allowed: ReadonlySet<string>): boolean {
  return groups?.some((group) => allowed.has(group)) ?? false;
}

function codeOfTerm({ groups, term }: Term): string {
  const group = groups?.length === 1 ? groups[0] : undefined;
  if (group !== undefined && term.startsWith(`${group}:`)) {
    return term.slice(group.length + 1);
  }
  return term;
}

/**
 * Family key for a non-iron pairable variable, or `undefined` when it belongs to none.
 * - Element ↔ oxide pairs within mass-fraction groups (`MAJ`, `TE`, `REE`, `VO`, `SPEC`),
 *   excluding `Fe` (`iron_forms`), `H`, `C`, `N`, `O`, and oxyanions `PO4`/`SO4`.
 * - `E_<isotope>` ↔ `MU_<isotope>` across `IS` and `IR`, preserving optional `(I)`/`(T)`/`(0)`.
 */
export function otherFormFamily(
  code: string,
  groups: readonly string[] | undefined,
): string | undefined {
  if (hasGroup(groups, MASS_FRACTIONS)) {
    if (ELEMENT_NAMES.has(code) && !EXCLUDED_OXIDE_ELEMENTS.has(code)) return `oxide:${code}`;
    if (!EXCLUDED_OXYANIONS.has(code)) {
      const element = OXIDE_CODE.exec(code)?.[1];
      if (
        element !== undefined &&
        ELEMENT_NAMES.has(element) &&
        !EXCLUDED_OXIDE_ELEMENTS.has(element)
      ) {
        return `oxide:${element}`;
      }
    }
  }
  if (hasGroup(groups, ANOMALY_GROUPS)) {
    const match = ANOMALY_CODE.exec(code);
    if (match?.[1] !== undefined && match[2] !== undefined && ELEMENT_NAMES.has(match[2])) {
      return `anomaly:${match[1]}`;
    }
  }
  return undefined;
}

/**
 * Counts unrequested iron forms and other recorded variable forms under the same non-variable
 * filters using at most one optional scoped `/vocabularies/variables` lookup. Checks the cached
 * whole vocabulary first so non-pairable queries and queries already requesting every form in a
 * database's family make zero scoped requests.
 */
export async function otherVariableForms(
  source: DatabaseSource,
  query: ResolvedQuery,
  call: Call,
): Promise<{
  ironForms?: NonNullable<IronForms>;
  otherForms?: NonNullable<OtherForms>;
  notices: string[];
}> {
  const ironRequested = new Set<string>();
  const requestedFamilies = new Map<
    string,
    { readonly codes: Set<string>; readonly firstId: string }
  >();
  for (const { code, groups, id } of query.variables) {
    if (IRON_CODES.has(code) && hasGroup(groups, MASS_FRACTIONS)) {
      ironRequested.add(code);
      continue;
    }
    const family = otherFormFamily(code, groups);
    if (family === undefined) continue;
    getOrAdd(requestedFamilies, family, () => ({ codes: new Set(), firstId: id })).codes.add(code);
  }

  const wantsIron = ironRequested.size > 0;
  if (!wantsIron && requestedFamilies.size === 0) return { notices: [] };

  let pairableInDb = false;
  let unrequestedOther: ReadonlySet<string> | undefined;
  if (requestedFamilies.size > 0) {
    let wholeTerms: readonly Term[] | undefined;
    try {
      const whole = await readLookup(optionalCall(call), (lookup) =>
        source.terms('variables', undefined, lookup),
      );
      wholeTerms = whole.value;
    } catch (error) {
      if (call.ctx.signal.aborted || !isCountUnavailable(error)) throw error;
    }
    if (wholeTerms !== undefined) {
      const codesByFamily = new Map<string, Set<string>>();
      const candidates = new Map<string, string>();
      for (const entry of wholeTerms) {
        const code = codeOfTerm(entry);
        const family = otherFormFamily(code, entry.groups);
        if (family === undefined) continue;
        const req = requestedFamilies.get(family);
        if (!req) continue;
        getOrAdd(codesByFamily, family, () => new Set()).add(code);
        if (!req.codes.has(code)) candidates.set(entry.term, family);
      }
      pairableInDb = [...codesByFamily.values()].some((codes) => codes.size > 1);
      unrequestedOther = new Set(
        [...candidates]
          .filter(([, family]) => (codesByFamily.get(family)?.size ?? 0) > 1)
          .map(([term]) => term),
      );
    } else {
      pairableInDb = true;
    }
  }

  const needsScopedForIron = wantsIron && [...IRON_CODES].some((code) => !ironRequested.has(code));
  const needsScopedForOther =
    pairableInDb && (unrequestedOther === undefined || unrequestedOther.size > 0);
  if (!needsScopedForIron && !needsScopedForOther) {
    return {
      ...(wantsIron && { ironForms: [] }),
      ...(pairableInDb && { otherForms: [] }),
      notices: [],
    };
  }

  let scopedTerms: readonly Term[] | undefined;
  try {
    const count = await readLookup(optionalCall(call), (lookup) =>
      source.terms('variables', omitFilters(query, ['variables']), lookup),
    );
    // A discarded variable may itself be an iron or other form, even if other counts survived.
    if (count.unread === 0) scopedTerms = count.value;
  } catch (error) {
    if (call.ctx.signal.aborted || !isCountUnavailable(error)) throw error;
  }

  if (!scopedTerms) {
    return {
      ...(wantsIron && !needsScopedForIron && { ironForms: [] }),
      ...(pairableInDb && !needsScopedForOther && { otherForms: [] }),
      notices: [
        ...(needsScopedForIron ? [notices.ironUncounted] : []),
        ...(needsScopedForOther ? [notices.otherFormsUncounted] : []),
      ],
    };
  }

  const ironForms = wantsIron
    ? needsScopedForIron
      ? scopedTerms
          .filter((entry) => {
            const code = codeOfTerm(entry);
            return (
              IRON_CODES.has(code) &&
              hasGroup(entry.groups, MASS_FRACTIONS) &&
              !ironRequested.has(code)
            );
          })
          .map(({ approxValues, term }) => ({ variable: term, approx_values: approxValues }))
          .sort((a, b) => b.approx_values - a.approx_values || compareText(a.variable, b.variable))
      : []
    : undefined;

  const otherForms = pairableInDb
    ? needsScopedForOther
      ? scopedTerms
          .flatMap((entry) => {
            const code = codeOfTerm(entry);
            const family = otherFormFamily(code, entry.groups);
            if (family === undefined) return [];
            const req = requestedFamilies.get(family);
            if (!req || req.codes.has(code)) return [];
            if (unrequestedOther && !unrequestedOther.has(entry.term)) return [];
            return [
              {
                for_variable: req.firstId,
                variable: entry.term,
                approx_values: entry.approxValues,
              },
            ];
          })
          .sort((a, b) => b.approx_values - a.approx_values || compareText(a.variable, b.variable))
      : []
    : undefined;

  const hasIron = (ironForms?.length ?? 0) > 0;
  const hasOther = (otherForms?.length ?? 0) > 0;
  const areaPrefix =
    hasIron && hasOther
      ? 'iron_forms and other_forms'
      : hasIron
        ? 'iron_forms'
        : hasOther
          ? 'other_forms'
          : undefined;

  return {
    ...(ironForms && { ironForms }),
    ...(otherForms && { otherForms }),
    notices: [
      ...(hasIron ? [notices.ironForms] : []),
      ...(hasOther ? [notices.otherForms] : []),
      ...(areaPrefix === undefined
        ? []
        : areaCountNotices(query).map((notice) => `${areaPrefix}: ${notice}`)),
    ],
  };
}

/** Mirrors the distinction between unavailable counts and no matches. */
export function renderIronForms(forms: IronForms): string {
  if (!forms) return '';
  const lines = forms.map(
    ({ approx_values, variable }) => `- ${text(variable)} (about ${approx_values} values)`,
  );
  return ['**Other forms of iron:**', ...(lines.length > 0 ? lines : ['none'])].join('\n');
}

/** Mirrors the distinction between unavailable counts and no matches. */
export function renderOtherForms(forms: OtherForms): string {
  if (!forms) return '';
  const lines = forms.map(
    ({ approx_values, for_variable, variable }) =>
      `- ${text(variable)} for ${text(for_variable)} (about ${approx_values} values)`,
  );
  return ['**Other forms:**', ...(lines.length > 0 ? lines : ['none'])].join('\n');
}
