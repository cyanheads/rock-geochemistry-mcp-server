/**
 * @fileoverview The real server from `src/index.ts` as a child process on stdio: what a client sees
 * when it connects, with the SQL workspace on, off, and with its delete tool. No call here needs a
 * database, and the process reports any request it tries to send.
 * @module tests/integration/server.int
 */

import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { buildInstructions } from '@/mcp-server/instructions.js';
import packageJson from '../../package.json' with { type: 'json' };
import { type ServerProcess, startServer } from '../helpers/server-process.js';

interface InputField {
  readonly default?: unknown;
  readonly enum?: readonly string[];
  readonly maxItems?: number;
  readonly maximum?: number;
  readonly minItems?: number;
  readonly minimum?: number;
  readonly type?: string;
}

interface ListedTool {
  readonly annotations: Readonly<Record<string, boolean>>;
  readonly description: string;
  readonly inputSchema: {
    readonly additionalProperties?: boolean;
    readonly properties: Readonly<Record<string, InputField>>;
    readonly required?: readonly string[];
  };
  readonly name: string;
  readonly outputSchema: { readonly properties: Readonly<Record<string, unknown>> };
}

interface CallResult {
  readonly content: readonly { readonly text: string; readonly type: string }[];
  readonly isError?: boolean;
  readonly structuredContent: {
    readonly error: { readonly code: number; readonly data: { readonly reason?: string } };
  };
}

interface Greeting {
  readonly instructions: string;
  readonly serverInfo: Readonly<Record<string, string>>;
}

interface Connected {
  readonly server: ServerProcess;
  readonly tools: readonly ListedTool[];
}

async function connect(variables?: Readonly<Record<string, string>>): Promise<Connected> {
  const server = await startServer(variables);
  const { tools } = (await server.request('tools/list')) as { tools: ListedTool[] };
  return { server, tools };
}

/** Ends the server the way a client does. It never reached for a database. */
async function expectQuietEnd({ server }: Connected): Promise<void> {
  expect(await server.stop()).toEqual({ code: 0, requests: [] });
}

/**
 * One server for the tests around the call. The first test that asks for it starts it, because a
 * hook's time limit is shorter than a test's.
 */
function sharedServer(variables?: Readonly<Record<string, string>>): () => Promise<Connected> {
  let connected: Promise<Connected> | undefined;
  afterAll(async () => {
    if (connected) await expectQuietEnd(await connected);
  });
  return () => {
    connected ??= connect(variables);
    return connected;
  };
}

const callTool = async (server: ServerProcess, name: string, input: object) =>
  (await server.request('tools/call', { name, arguments: input })) as CallResult;

const instructionsOf = ({ greeting }: ServerProcess) => (greeting as Greeting).instructions;

const LOOKUP = { readOnlyHint: true, idempotentHint: true, openWorldHint: true };
const OF_CANVAS = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };

/** Every shared filter but `samples`, which `rockchem_search_samples` doesn't take. */
const FILTERS = [
  'database',
  'sample_types',
  'features',
  'tectonic_settings',
  'material',
  'minerals',
  'components',
  'bbox',
  'near',
  'polygon',
  'expeditions',
  'authors',
  'laboratories',
  'methods',
  'publication',
  'year_from',
  'year_to',
];

/** Output of every tool that takes names. */
const COMMON = ['resolved', 'similar_not_included', 'notices'];

interface Expected {
  readonly annotations: Readonly<Record<string, boolean>>;
  readonly inputs: readonly string[];
  readonly limit?: number;
  /** Besides `error`, which every tool has. */
  readonly outputs: readonly string[];
  readonly required?: readonly string[];
}

/** The tools of `docs/design.md`, in the order they are registered. */
const TOOLS: Readonly<Record<string, Expected>> = {
  rockchem_summarize_values: {
    annotations: LOOKUP,
    inputs: [
      'variables',
      ...FILTERS,
      'samples',
      'group_by',
      'per',
      'max_analyses',
      'limit',
      'offset',
    ],
    required: ['variables'],
    limit: 25,
    outputs: [
      'statistics',
      'total_rows',
      'scan',
      ...COMMON,
      'iron_forms',
      'other_forms',
      'citation',
      'next_offset',
    ],
  },
  rockchem_build_sample_table: {
    // Every call stages new tables, so it isn't idempotent.
    annotations: { readOnlyHint: true, openWorldHint: true },
    inputs: [
      'variables',
      ...FILTERS,
      'samples',
      'per',
      'require_all',
      'max_analyses',
      'limit',
      'offset',
      'canvas_id',
    ],
    required: ['variables'],
    limit: 10,
    outputs: [
      'rows',
      'total_rows',
      'total_samples',
      'total_measurements',
      'samples_with_all',
      'samples_per_variable',
      'iron_forms',
      'other_forms',
      'canvas',
      'scan',
      ...COMMON,
      'citation',
      'next_offset',
    ],
  },
  rockchem_search_analyses: {
    annotations: LOOKUP,
    inputs: [...FILTERS, 'samples', 'variables', 'limit', 'cursor', 'include_method_notes'],
    limit: 10,
    outputs: [
      'analyses',
      'method_notes',
      'matching_approx',
      'analyses_read',
      'filtered_here',
      ...COMMON,
      'citation',
      'next_cursor',
    ],
  },
  rockchem_search_samples: {
    annotations: LOOKUP,
    inputs: ['name', ...FILTERS, 'variables', 'limit', 'offset'],
    limit: 25,
    outputs: ['samples', 'total', 'total_is_exact', ...COMMON, 'citation', 'next_offset'],
  },
  rockchem_get_samples: {
    annotations: LOOKUP,
    inputs: ['samples', 'database', 'variables', 'limit', 'offset'],
    required: ['samples'],
    limit: 40,
    outputs: ['results', 'deferred', 'next_offset', ...COMMON, 'citation'],
  },
  rockchem_search_publications: {
    annotations: LOOKUP,
    inputs: [
      'query',
      'journal',
      ...FILTERS,
      'samples',
      'variables',
      'include_methods',
      'limit',
      'offset',
    ],
    limit: 10,
    outputs: ['publications', 'total', ...COMMON, 'next_offset', 'methods_deferred'],
  },
  rockchem_list_terms: {
    annotations: LOOKUP,
    inputs: ['field', 'query', ...FILTERS, 'samples', 'variables', 'limit', 'offset'],
    required: ['field'],
    limit: 25,
    outputs: ['field', 'terms', 'databases', 'total', ...COMMON, 'next_offset'],
  },
  rockchem_dataframe_describe: {
    annotations: OF_CANVAS,
    inputs: ['canvas_id', 'table'],
    required: ['canvas_id'],
    outputs: ['tables', 'expires_at', 'notices'],
  },
  rockchem_dataframe_query: {
    annotations: OF_CANVAS,
    inputs: ['canvas_id', 'sql', 'limit'],
    required: ['canvas_id', 'sql'],
    limit: 100,
    outputs: ['columns', 'rows', 'row_count', 'truncated', 'notices'],
  },
};

/** Its output is the two fields alone, since it has nothing to give notice of. */
const DROP: Expected = {
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputs: ['canvas_id', 'table'],
  required: ['canvas_id', 'table'],
  outputs: ['table', 'dropped'],
};

function expectAsDesigned(tool: ListedTool | undefined, expected: Expected): void {
  if (!tool) throw new Error('The tool is not listed.');
  const { additionalProperties, properties, required = [] } = tool.inputSchema;
  expect({
    annotations: tool.annotations,
    inputs: Object.keys(properties).toSorted(),
    // A misspelled input is refused, never ignored.
    additionalProperties,
    required: [...required].toSorted(),
    limit: properties.limit?.default,
    outputs: Object.keys(tool.outputSchema.properties).toSorted(),
  }).toEqual({
    annotations: expected.annotations,
    inputs: expected.inputs.toSorted(),
    additionalProperties: false,
    required: (expected.required ?? []).toSorted(),
    limit: expected.limit,
    outputs: [...expected.outputs, 'error'].toSorted(),
  });
}

describe('with the default settings', () => {
  const connected = sharedServer();

  it('introduces itself under its repository name, with its version and instructions', async () => {
    const { server } = await connected();
    const { serverInfo } = server.greeting as Greeting;
    expect(serverInfo).toMatchObject({
      name: 'rock-geochemistry-mcp-server',
      title: 'rock-geochemistry-mcp-server',
      version: packageJson.version,
    });
    expect(instructionsOf(server)).toBe(buildInstructions({ canvas: true }));
  });

  it('lists the nine tools of the design and not the one that deletes', async () => {
    const { tools } = await connected();
    expect(tools.map(({ name }) => name)).toEqual(Object.keys(TOOLS));
  });

  it.each(Object.entries(TOOLS))('lists %s as the design has it', async (name, expected) => {
    const { tools } = await connected();
    expectAsDesigned(
      tools.find((tool) => tool.name === name),
      expected,
    );
  });

  it('gives a shared input the same schema on every tool', async () => {
    const { tools } = await connected();
    const list = { type: 'array', maxItems: 20 };
    const year = { type: 'integer', minimum: 1_800, maximum: 2_100 };
    const shared: Readonly<Record<string, InputField>> = {
      database: { type: 'string', enum: ['petdb', 'astromat'], default: 'petdb' },
      material: {
        type: 'string',
        enum: [
          'rock',
          'whole_rock',
          'glass',
          'mineral',
          'inclusion',
          'melt_inclusion',
          'component',
          'any',
        ],
      },
      sample_types: list,
      features: list,
      tectonic_settings: list,
      minerals: list,
      components: list,
      expeditions: list,
      authors: list,
      laboratories: list,
      methods: list,
      polygon: { type: 'array', minItems: 3, maxItems: 200 },
      publication: { type: 'string' },
      year_from: year,
      year_to: year,
      offset: { type: 'integer', minimum: 0, default: 0 },
    };
    for (const { inputSchema, name } of tools) {
      for (const [field, expected] of Object.entries(shared)) {
        const found = inputSchema.properties[field];
        if (found) expect(found, `${name} ${field}`).toMatchObject(expected);
      }
    }
  });

  it('advertises no maximum for a count, which is lowered to its cap instead', async () => {
    const { tools } = await connected();
    const counts = tools.flatMap(({ inputSchema, name }) =>
      ['limit', 'max_analyses'].flatMap((field) => {
        const found = inputSchema.properties[field];
        return found ? [[`${name} ${field}`, found.minimum, found.maximum]] : [];
      }),
    );
    // Eight tools with a limit, and the two that read a set in one scan.
    expect(counts).toHaveLength(10);
    for (const count of counts) expect(count.slice(1)).toEqual([1, undefined]);
  });

  it('lets a client choose among the values of the design', async () => {
    const { tools } = await connected();
    const choices = (name: string, field: string) =>
      tools.find((tool) => tool.name === name)?.inputSchema.properties[field];
    expect(choices('rockchem_summarize_values', 'group_by')).toMatchObject({
      default: 'none',
      enum: [
        'none',
        'material',
        'sample',
        'sample_type',
        'feature',
        'tectonic_setting',
        'method',
        'laboratory',
        'expedition',
        'publication',
        'year',
      ],
    });
    for (const name of ['rockchem_summarize_values', 'rockchem_build_sample_table']) {
      expect(choices(name, 'per')).toMatchObject({
        default: 'sample',
        enum: ['sample', 'analysis'],
      });
      expect(choices(name, 'max_analyses')).toMatchObject({ default: 10_000 });
    }
    expect(choices('rockchem_build_sample_table', 'require_all')).toMatchObject({ default: false });
    expect(choices('rockchem_search_publications', 'include_methods')).toMatchObject({
      default: false,
    });
    expect(choices('rockchem_get_samples', 'samples')).toMatchObject({ minItems: 1, maxItems: 50 });
    expect(choices('rockchem_search_analyses', 'samples')).toMatchObject({ maxItems: 50 });
    expect(choices('rockchem_list_terms', 'field')?.enum).toEqual([
      'variables',
      'sample_types',
      'features',
      'tectonic_settings',
      'materials',
      'minerals',
      'components',
      'expeditions',
      'authors',
      'laboratories',
      'methods',
      'publication_years',
      'databases',
    ]);
  });

  it('serves its guide as the one resource, byte for byte, and no prompt', async () => {
    const { server } = await connected();
    const uri = 'skill://rock-geochemistry-guide/SKILL.md';
    const file = new URL('../../skills/rock-geochemistry-guide/SKILL.md', import.meta.url);
    const { resources } = (await server.request('resources/list')) as {
      resources: { name: string; uri: string }[];
    };
    expect(resources.map((resource) => resource.uri)).toEqual([uri]);
    const { contents } = (await server.request('resources/read', { uri })) as {
      contents: { text: string }[];
    };
    expect(contents.map(({ text }) => text)).toEqual([readFileSync(file, 'utf8')]);
    expect(await server.request('prompts/list')).toMatchObject({ prompts: [] });
  });

  it.each([
    ['rockchem_summarize_values', { variables: ['MgO'] }],
    ['rockchem_build_sample_table', { variables: ['MgO'] }],
    ['rockchem_search_analyses', {}],
    ['rockchem_search_samples', {}],
    ['rockchem_search_publications', {}],
  ])('refuses %s without a filter, on both surfaces', async (name, input) => {
    const { server } = await connected();
    const { content, isError, structuredContent } = await callTool(server, name, input);
    expect(isError).toBe(true);
    // ValidationError
    expect(structuredContent.error).toMatchObject({ code: -32_007, data: { reason: 'no_filter' } });
    expect(content.map(({ text }) => text).join('\n')).toContain('reason no_filter');
  });

  it.each([
    ['rockchem_list_terms', {}, 'field'],
    ['rockchem_get_samples', {}, 'samples'],
    ['rockchem_summarize_values', { samples: ['Allende'] }, 'variables'],
    ['rockchem_search_samples', { samples: ['Allende'] }, 'samples'],
  ])('names the input that makes a call of %s invalid', async (name, input, field) => {
    const { server } = await connected();
    const { content, isError, structuredContent } = await callTool(server, name, input);
    expect(isError).toBe(true);
    // InvalidParams
    expect(structuredContent.error.code).toBe(-32_602);
    expect(content.map(({ text }) => text).join('\n')).toContain(field);
  });

  it.each([
    ['rockchem_dataframe_describe', {}],
    ['rockchem_dataframe_query', { sql: 'SELECT 1' }],
  ])('has a workspace that %s looks a canvas up in', async (name, input) => {
    const { server } = await connected();
    const { structuredContent } = await callTool(server, name, {
      canvas_id: '0123456789',
      ...input,
    });
    // NotFound
    expect(structuredContent.error).toMatchObject({
      code: -32_001,
      data: { reason: 'canvas_not_found' },
    });
  });

  it('has no tool that deletes', async () => {
    const { server } = await connected();
    await expect(
      callTool(server, 'rockchem_dataframe_drop', { canvas_id: '0123456789', table: 'samples_x' }),
    ).rejects.toThrow('rockchem_dataframe_drop not found');
  });
});

describe('with clamping off', () => {
  const connected = sharedServer({ ROCKCHEM_CLAMP_LIMITS: 'false' });
  const scan = { samples: ['15555'], variables: ['MgO'] };

  it.each([
    ['rockchem_search_analyses', { publication: '1307' }, 'limit', 350],
    ['rockchem_search_samples', { name: '15555' }, 'limit', 6000],
    ['rockchem_list_terms', { field: 'methods' }, 'limit', 9999],
    ['rockchem_search_publications', { query: 'basalt' }, 'limit', 1000],
    ['rockchem_get_samples', { samples: ['15555'] }, 'limit', 500],
    ['rockchem_build_sample_table', scan, 'limit', 200],
    ['rockchem_summarize_values', scan, 'limit', 1000],
    ['rockchem_build_sample_table', scan, 'max_analyses', 20000],
    ['rockchem_summarize_values', scan, 'max_analyses', 20000],
    ['rockchem_dataframe_query', { canvas_id: '0123456789', sql: 'SELECT 1' }, 'limit', 2000],
  ] as const)(
    'rejects %s %s %s above the cap before any lookup',
    async (name, args, field, cap) => {
      const { server } = await connected();
      const result = await callTool(server, name, { ...args, [field]: cap + 1 });
      expect(result.structuredContent.error).toMatchObject({
        code: -32_007,
        data: { reason: 'limit_above_cap', recovery: { hint: expect.stringContaining('maximum') } },
        message: `${field} was ${cap + 1}, above the maximum of ${cap}.`,
      });
      const text = result.content.map(({ text }) => text).join('\n');
      expect(text).toContain('limit_above_cap');
      expect(text).toContain(String(cap + 1));
      expect(text).toContain(String(cap));
    },
  );

  it('passes an at-cap SQL request through to the canvas', async () => {
    const { server } = await connected();
    const result = await callTool(server, 'rockchem_dataframe_query', {
      canvas_id: '0123456789',
      sql: 'SELECT 1',
      limit: 2000,
    });
    expect(result.structuredContent.error.data.reason).toBe('canvas_not_found');
  });
});

describe('without a SQL workspace', () => {
  // The delete tool needs the workspace, whatever its own switch says.
  const connected = sharedServer({
    CANVAS_PROVIDER_TYPE: 'none',
    ROCKCHEM_DATAFRAME_DROP_ENABLED: 'true',
  });

  it('lists the seven tools that need none, with the same schemas', async () => {
    const { tools } = await connected();
    const expected = Object.entries(TOOLS).slice(0, 7);
    expect(tools.map(({ name }) => name)).toEqual(expected.map(([name]) => name));
    for (const [index, [, each]] of expected.entries()) expectAsDesigned(tools[index], each);
  });

  it('names no dataframe tool in the greeting or the tool list', async () => {
    const { server, tools } = await connected();
    expect(JSON.stringify({ tools, greeting: server.greeting })).not.toMatch(/dataframe/i);
    expect(instructionsOf(server)).toBe(buildInstructions({ canvas: false }));
    expect(tools.find(({ name }) => name === 'rockchem_build_sample_table')?.description).toMatch(
      / Page through the rows with offset\.$/,
    );
  });

  it.each(['describe', 'query', 'drop'])('has no rockchem_dataframe_%s', async (name) => {
    const { server } = await connected();
    await expect(callTool(server, `rockchem_dataframe_${name}`, {})).rejects.toThrow(
      `rockchem_dataframe_${name} not found`,
    );
  });
});

describe('with the tool that deletes switched on', () => {
  const connected = sharedServer({ ROCKCHEM_DATAFRAME_DROP_ENABLED: 'true' });

  it('lists it last, and names it nowhere else', async () => {
    const { server, tools } = await connected();
    const names = tools.map(({ name }) => name);
    expect(names).toEqual([...Object.keys(TOOLS), 'rockchem_dataframe_drop']);
    expectAsDesigned(tools.at(-1), DROP);
    expect(JSON.stringify({ tools: tools.slice(0, -1), greeting: server.greeting })).not.toMatch(
      /dataframe_drop/,
    );
  });

  it('has it look the canvas up', async () => {
    const { server } = await connected();
    const { structuredContent } = await callTool(server, 'rockchem_dataframe_drop', {
      canvas_id: '0123456789',
      table: 'samples_x',
    });
    // NotFound
    expect(structuredContent.error).toMatchObject({
      code: -32_001,
      data: { reason: 'canvas_not_found' },
    });
  });
});
