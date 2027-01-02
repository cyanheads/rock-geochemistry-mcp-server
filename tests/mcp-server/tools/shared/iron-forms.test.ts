/**
 * @fileoverview Seam tests for iron and other recorded variable forms (`iron_forms` and
 * `other_forms`), pairing rules across full PetDB and Astromat vocabularies, optional priority
 * routing, shared single-request counting, and Markdown rendering.
 * @module tests/mcp-server/tools/shared/iron-forms
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  otherFormFamily,
  otherVariableForms,
  renderIronForms,
  renderOtherForms,
} from '@/mcp-server/tools/shared/iron-forms.js';
import { notices } from '@/mcp-server/tools/shared/notices.js';
import { unsupportedFilter, upstreamUnavailable } from '@/services/errors.js';
import type { Call, DatabaseSource, ResolvedQuery, Term } from '@/services/types.js';
import { toNodes, toTerms } from '@/services/vocabulary/vocabulary-service.js';
import { query, term, variable } from '../../../helpers/builders.js';
import { makeCall } from '../../../helpers/fake-network.js';
import { recorded } from '../../../helpers/recorded.js';

function fakeSource(answer: (scope: ResolvedQuery | undefined, call: Call) => readonly Term[]): {
  readonly calls: { readonly call: Call; readonly scope: ResolvedQuery | undefined }[];
  readonly source: DatabaseSource;
} {
  const calls: { readonly call: Call; readonly scope: ResolvedQuery | undefined }[] = [];
  const unused = () => Promise.reject(new Error('Only terms() is expected here.'));
  return {
    calls,
    source: {
      id: 'petdb',
      hasCitation: unused,
      methodNotes: unused,
      page: unused,
      publications: unused,
      requireTermField() {},
      resolve: unused,
      sample: unused,
      samples: unused,
      scan: unused,
      status: unused,
      async terms(field, scope, call) {
        if (field !== 'variables') throw new Error(`Unexpected field ${field}`);
        calls.push({ call, scope });
        return answer(scope, call);
      },
      unsupportedFilters: [],
    },
  };
}

function recordedVariableTerms(fixtureName: string): Term[] {
  const raw = recorded(fixtureName).data as {
    docCount: number;
    name: string;
    subValues?: { docCount: number; name: string }[];
  }[];
  const entries = raw.map(({ docCount, name, subValues }) => ({
    name,
    values: docCount,
    ...(subValues && {
      children: subValues.map((child) => ({ name: child.name, values: child.docCount })),
    }),
  }));
  return toTerms('variables', toNodes(entries));
}

describe('otherFormFamily', () => {
  it('pairs elements and multi-oxides within MASS_FRACTION_GROUPS and excludes Fe/H/C/N/O/PO4/SO4 and non-mass-fraction groups', () => {
    expect(otherFormFamily('Ni', ['MAJ', 'TE'])).toBe('oxide:Ni');
    expect(otherFormFamily('NiO', ['MAJ'])).toBe('oxide:Ni');
    expect(otherFormFamily('NiO2', ['MAJ'])).toBe('oxide:Ni');
    expect(otherFormFamily('TiO2TOT', ['MAJ'])).toBe('oxide:Ti');
    expect(otherFormFamily('V2O3T', ['MAJ'])).toBe('oxide:V');
    expect(otherFormFamily('Zr2O3', ['TE'])).toBe('oxide:Zr');
    expect(otherFormFamily('SO3T', ['MAJ'])).toBe('oxide:S');
    expect(otherFormFamily('Pr6O11', ['MAJ'])).toBe('oxide:Pr');

    // Excluded elements, oxyanions, iron codes, and non-mass-fraction groups.
    for (const code of [
      'Fe',
      'FeO',
      'FeOT',
      'Fe2O3',
      'Fe2O3T',
      'FeTOT',
      'H',
      'H2O',
      'C',
      'CO2',
      'CO3',
      'N',
      'NO3',
      'O',
      'O2',
      'PO4',
      'SO4',
      'CaCO3',
      'LOI',
      'TOTAL',
    ]) {
      expect(otherFormFamily(code, ['MAJ']), code).toBeUndefined();
    }
    expect(otherFormFamily('Si', ['EM'])).toBeUndefined();
    expect(otherFormFamily('SiO2', ['MODE'])).toBeUndefined();
    expect(otherFormFamily('Ni', undefined)).toBeUndefined();
  });

  it('pairs E_X and MU_X across IS and IR, preserves (I)/(T)/(0) and Fe isotopes, and excludes bare E_Nd', () => {
    expect(otherFormFamily('E_Ni60', ['IS'])).toBe('anomaly:Ni60');
    expect(otherFormFamily('MU_Ni60', ['IS'])).toBe('anomaly:Ni60');
    expect(otherFormFamily('E_Nd142', ['IR'])).toBe('anomaly:Nd142');
    expect(otherFormFamily('MU_Nd142', ['IS'])).toBe('anomaly:Nd142');
    expect(otherFormFamily('E_Os186(I)', ['IR'])).toBe('anomaly:Os186(I)');
    expect(otherFormFamily('MU_Os186(I)', ['IR'])).toBe('anomaly:Os186(I)');
    expect(otherFormFamily('E_Fe54', ['IS'])).toBe('anomaly:Fe54');
    expect(otherFormFamily('MU_Fe54', ['IS'])).toBe('anomaly:Fe54');

    // Bare epsilon codes without mass numbers and malformed anomaly codes never pair.
    for (const code of ['E_Nd', 'E_Nd(T)', 'E_Hf', 'E_Sr', 'E_Cd112/110', 'MU_Mg25EX', 'E_Xx99']) {
      expect(otherFormFamily(code, ['IR', 'IS']), code).toBeUndefined();
    }
    expect(otherFormFamily('E_Ni60', ['MAJ'])).toBeUndefined();
  });

  it('produces zero false positives across recorded PetDB and Astromat variable vocabularies', () => {
    for (const fixture of [
      'petdb-vocabularies-variables-whole',
      'astromat-vocabularies-variables-some',
    ]) {
      const terms = recordedVariableTerms(fixture);
      const families = new Map<string, string[]>();
      for (const { groups, term: id } of terms) {
        const fam = otherFormFamily(id, groups);
        if (!fam) continue;
        const list = families.get(fam) ?? [];
        list.push(id);
        families.set(fam, list);
      }
      // Excluded codes must never appear in any family.
      const all = [...families.values()].flat();
      for (const forbidden of [
        'Fe',
        'FeO',
        'H2O',
        'CO2',
        'PO4',
        'SO4',
        'E_Nd',
        'EM:Si',
        'MODE:SiO2',
      ]) {
        expect(all, `${fixture} ${forbidden}`).not.toContain(forbidden);
      }
    }
  });
});

describe('otherVariableForms', () => {
  const WHOLE: readonly Term[] = [
    { approxValues: 100, groups: ['MAJ'], term: 'FeO' },
    { approxValues: 500, groups: ['MAJ'], term: 'FeOT' },
    { approxValues: 20, groups: ['MAJ'], term: 'Fe2O3' },
    { approxValues: 109, groups: ['MAJ', 'TE'], term: 'Ni' },
    { approxValues: 902, groups: ['MAJ'], term: 'NiO' },
    { approxValues: 12, groups: ['MAJ'], term: 'NiO2' },
    { approxValues: 40, groups: ['TE'], term: 'Au' },
    { approxValues: 10, groups: ['MAJ'], term: 'SiO2' },
    { approxValues: 20, groups: ['MAJ', 'TE'], term: 'Si' },
    { approxValues: 15, groups: ['EM'], term: 'EM:Si' },
    { approxValues: 15, groups: ['MODE'], term: 'MODE:Fe' },
    { approxValues: 5, groups: ['IR'], term: 'E_Nd142' },
    { approxValues: 19, groups: ['IS'], term: 'MU_Nd142' },
    { approxValues: 4, groups: ['IS'], term: 'MU_W183' },
    { approxValues: 11, groups: ['IR'], term: 'E_W183' },
  ];

  const base = query({
    terms: { features: [term('Hawaii', ['OCEAN_ISLAND', 'HAWAII'])] },
    variables: [variable('FeO')],
  });

  it('routes both whole and scoped lookups as optionalCall and shares 1 scoped lookup for iron + other forms', async () => {
    const { calls, source } = fakeSource((scope) =>
      scope === undefined
        ? WHOLE
        : [
            { approxValues: 20, groups: ['MAJ'], term: 'Fe2O3' },
            { approxValues: 500, groups: ['MAJ'], term: 'FeOT' },
            { approxValues: 100, groups: ['MAJ'], term: 'FeO' },
            { approxValues: 902, groups: ['MAJ'], term: 'NiO' },
            { approxValues: 12, groups: ['MAJ'], term: 'NiO2' },
            // Scoped-only EM/MODE codes must never leak into iron_forms or other_forms.
            { approxValues: 88, groups: ['MODE'], term: 'Fe' },
            { approxValues: 77, groups: ['EM'], term: 'Si' },
          ],
    );
    const result = await otherVariableForms(
      source,
      { ...base, variables: [variable('FeO'), variable('Ni', 'TE'), variable('SiO2')] },
      makeCall(),
    );
    expect(result).toEqual({
      ironForms: [
        { variable: 'FeOT', approx_values: 500 },
        { variable: 'Fe2O3', approx_values: 20 },
      ],
      otherForms: [
        { for_variable: 'Ni', variable: 'NiO', approx_values: 902 },
        { for_variable: 'Ni', variable: 'NiO2', approx_values: 12 },
      ],
      notices: [notices.ironForms, notices.otherForms],
    });
    expect(calls.filter(({ scope }) => scope !== undefined)).toHaveLength(1);
    expect(calls.every(({ call }) => call.optional === true)).toBe(true);
  });

  it('pairs across IS/IR groups, handles group-pinned MAJ:Ni, and ignores EM:Si/EM:Fe', async () => {
    const { calls, source } = fakeSource((scope) => (scope === undefined ? WHOLE : WHOLE));

    // Cross-group IR:E_Nd142 <-> IS:MU_Nd142.
    const cross = await otherVariableForms(
      source,
      { ...base, variables: [variable('E_Nd142', 'IR')] },
      makeCall(),
    );
    expect(cross.otherForms).toEqual([
      { for_variable: 'E_Nd142', variable: 'MU_Nd142', approx_values: 19 },
    ]);

    // Group-pinned MAJ:Ni keeps for_variable as 'MAJ:Ni' and does not suggest bare 'Ni'.
    const pinned = await otherVariableForms(
      source,
      { ...base, variables: [variable('Ni', 'MAJ', { id: 'MAJ:Ni' })] },
      makeCall(),
    );
    expect(pinned.otherForms).toEqual([
      { for_variable: 'MAJ:Ni', variable: 'NiO', approx_values: 902 },
      { for_variable: 'MAJ:Ni', variable: 'NiO2', approx_values: 12 },
    ]);

    // EM:Si alongside SiO2 must NOT suppress mass-fraction Si as an other form of SiO2.
    const emAndOxide = await otherVariableForms(
      source,
      { ...base, variables: [variable('Si', 'EM', { id: 'EM:Si' }), variable('SiO2')] },
      makeCall(),
    );
    expect(emAndOxide.otherForms).toEqual([
      { for_variable: 'SiO2', variable: 'Si', approx_values: 20 },
    ]);

    // EM:Fe / MODE:Fe do not trigger iron_forms or any lookup.
    const before = calls.length;
    const modeFe = await otherVariableForms(
      source,
      { ...base, variables: [variable('Fe', 'MODE', { id: 'MODE:Fe' })] },
      makeCall(),
    );
    expect(modeFe).toEqual({ notices: [] });
    expect(calls).toHaveLength(before);
  });

  it('skips scoped lookups for singleton elements (Au), all-forms-requested families, and all 6 iron codes', async () => {
    const { calls, source } = fakeSource((scope) => {
      if (scope !== undefined) throw new Error('Scoped lookup must not run');
      return WHOLE;
    });

    // Au has no oxide in WHOLE -> omit other_forms, 0 scoped lookups.
    await expect(
      otherVariableForms(source, { ...base, variables: [variable('Au', 'TE')] }, makeCall()),
    ).resolves.toEqual({ notices: [] });

    // Si + SiO2 covers every Si form in WHOLE -> otherForms: [], 0 scoped lookups.
    await expect(
      otherVariableForms(
        source,
        { ...base, variables: [variable('Si', 'TE'), variable('SiO2')] },
        makeCall(),
      ),
    ).resolves.toEqual({ otherForms: [], notices: [] });

    // All 6 iron codes requested -> ironForms: [], 0 scoped lookups.
    await expect(
      otherVariableForms(
        source,
        {
          ...base,
          variables: ['Fe', 'FeO', 'FeOT', 'Fe2O3', 'Fe2O3T', 'FeTOT'].map((code) =>
            variable(code),
          ),
        },
        makeCall(),
      ),
    ).resolves.toEqual({ ironForms: [], notices: [] });

    expect(calls.filter(({ scope }) => scope !== undefined)).toEqual([]);
  });

  it('emits uncounted notices selectively when scoped lookup fails or has unread entries, and rethrows bugs/aborts', async () => {
    // Scoped failure with both iron + pairable variable -> both uncounted notices.
    const { source: failing } = fakeSource((scope) => {
      if (scope === undefined) return WHOLE;
      throw upstreamUnavailable({ cause: new Error('503'), database: 'petdb' });
    });
    await expect(
      otherVariableForms(
        failing,
        { ...base, variables: [variable('FeO'), variable('Ni', 'TE')] },
        makeCall(),
      ),
    ).resolves.toEqual({ notices: [notices.ironUncounted, notices.otherFormsUncounted] });

    // Scoped failure with FeO + already-complete Si/SiO2 -> iron uncounted, otherForms stays []!
    await expect(
      otherVariableForms(
        failing,
        { ...base, variables: [variable('FeO'), variable('Si', 'TE'), variable('SiO2')] },
        makeCall(),
      ),
    ).resolves.toEqual({ otherForms: [], notices: [notices.ironUncounted] });

    // unsupported_filter (e.g. Astromat methods or PetDB comma lab) degrades cleanly.
    const { source: unsupported } = fakeSource((scope) => {
      if (scope === undefined) return WHOLE;
      throw unsupportedFilter({ database: 'astromat', field: 'methods', why: 'no method counts' });
    });
    await expect(
      otherVariableForms(unsupported, { ...base, variables: [variable('Ni', 'TE')] }, makeCall()),
    ).resolves.toEqual({ notices: [notices.otherFormsUncounted] });

    // unread > 0 on scoped count omits forms and emits uncounted notice.
    const { source: unread } = fakeSource((scope, call) => {
      if (scope === undefined) return WHOLE;
      call.discarded.add({ count: 1, source: 'variables vocabulary' });
      return [{ approxValues: 902, groups: ['MAJ'], term: 'NiO' }];
    });
    await expect(
      otherVariableForms(unread, { ...base, variables: [variable('Ni', 'TE')] }, makeCall()),
    ).resolves.toEqual({ notices: [notices.otherFormsUncounted] });

    // Programmer errors rethrow untouched.
    const { source: buggy } = fakeSource((scope) => {
      if (scope === undefined) return WHOLE;
      throw new McpError(JsonRpcErrorCode.InternalError, 'Bug.');
    });
    await expect(
      otherVariableForms(buggy, { ...base, variables: [variable('Ni', 'TE')] }, makeCall()),
    ).rejects.toThrow('Bug.');
  });

  it('prefixes area count notices accurately for iron-only, other-only, and both', async () => {
    const { source } = fakeSource(() => WHOLE);
    const near = { kind: 'near', latitude: 0, longitude: -105, radiusKm: 50 } as const;

    const ironOnly = await otherVariableForms(
      source,
      { ...base, area: near, variables: [variable('FeO')] },
      makeCall(),
    );
    expect(ironOnly.notices).toEqual([
      notices.ironForms,
      `iron_forms: ${notices.boundingBoxCounts}`,
    ]);

    const otherOnly = await otherVariableForms(
      source,
      { ...base, area: near, variables: [variable('Ni', 'TE')] },
      makeCall(),
    );
    expect(otherOnly.notices).toEqual([
      notices.otherForms,
      `other_forms: ${notices.boundingBoxCounts}`,
    ]);

    const both = await otherVariableForms(
      source,
      { ...base, area: near, variables: [variable('FeO'), variable('Ni', 'TE')] },
      makeCall(),
    );
    expect(both.notices).toEqual([
      notices.ironForms,
      notices.otherForms,
      `iron_forms and other_forms: ${notices.boundingBoxCounts}`,
    ]);
  });

  it('renders iron_forms and other_forms cleanly on Markdown surface', () => {
    expect(renderIronForms(undefined)).toBe('');
    expect(renderIronForms([])).toBe('**Other forms of iron:**\nnone');
    expect(renderIronForms([{ variable: 'FeOT', approx_values: 500 }])).toBe(
      '**Other forms of iron:**\n- FeOT (about 500 values)',
    );

    expect(renderOtherForms(undefined)).toBe('');
    expect(renderOtherForms([])).toBe('**Other forms:**\nnone');
    expect(renderOtherForms([{ for_variable: 'Ni', variable: 'NiO', approx_values: 902 }])).toBe(
      '**Other forms:**\n- NiO for Ni (about 902 values)',
    );
  });
});
