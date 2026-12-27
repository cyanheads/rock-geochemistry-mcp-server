/**
 * @fileoverview Other iron forms in a selection, independent of the values on the current page.
 * @module mcp-server/tools/shared/iron-forms
 */

import { z } from '@cyanheads/mcp-ts-core';
import { readLookup } from '../../../services/call.js';
import { omitFilters } from '../../../services/resolved-query.js';
import type { Call, DatabaseSource, ResolvedQuery, Term } from '../../../services/types.js';
import { isCountUnavailable } from './empty-result.js';
import { areaCountNotices } from './filters.js';
import { notices } from './notices.js';
import { text } from './render.js';

const IRON_CODES = new Set(['FeO', 'FeOT', 'Fe2O3', 'Fe2O3T', 'Fe', 'FeTOT']);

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

type Forms = z.output<typeof ironFormsSchema>;

/** The count covers the whole selection, even if the requested variables gave no rows. */
export async function otherIronForms(
  source: DatabaseSource,
  query: ResolvedQuery,
  call: Call,
): Promise<{ forms?: NonNullable<Forms>; notices: string[] }> {
  if (!query.variables.some(({ code }) => IRON_CODES.has(code))) return { notices: [] };
  const requested = new Set(query.variables.map(({ code }) => code));
  let terms: readonly Term[] | undefined;
  try {
    const count = await readLookup(call, (lookup) =>
      source.terms('variables', omitFilters(query, ['variables']), lookup),
    );
    // A discarded variable may itself be an iron form, even if other counts survived.
    if (count.unread === 0) terms = count.value;
  } catch (error) {
    if (call.ctx.signal.aborted || !isCountUnavailable(error)) throw error;
  }
  if (!terms) return { notices: [notices.ironUncounted] };
  const forms = terms
    .filter(({ term }) => IRON_CODES.has(term) && !requested.has(term))
    .map(({ approxValues, term }) => ({ variable: term, approx_values: approxValues }))
    .sort((a, b) => b.approx_values - a.approx_values);
  return {
    forms,
    notices:
      forms.length === 0
        ? []
        : [notices.ironForms, ...areaCountNotices(query).map((notice) => `iron_forms: ${notice}`)],
  };
}

/** Mirrors the distinction between unavailable counts and no matches. */
export function renderIronForms(forms: Forms): string {
  if (!forms) return '';
  const lines = forms.map(
    ({ approx_values, variable }) => `- ${text(variable)} (about ${approx_values} values)`,
  );
  return ['**Other forms of iron:**', ...(lines.length > 0 ? lines : ['none'])].join('\n');
}
