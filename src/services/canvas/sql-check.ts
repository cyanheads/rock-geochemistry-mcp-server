/**
 * @fileoverview Checks a SELECT by the engine's own parse of it, before anything is planned: which
 * functions it calls, and how many copies of its own columns it builds a value from. DuckDB works out
 * a call on constants while it plans, where a time limit doesn't reach.
 * @module services/canvas/sql-check
 */

import { type McpError, validationError } from '@cyanheads/mcp-ts-core/errors';

/** An object in the parse, as `json_serialize_sql` writes it. */
type Node = Readonly<Record<string, unknown>>;

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nodeAt = (node: Node, key: string): Node => {
  const child = node[key];
  return isNode(child) ? child : {};
};

const listAt = (node: Node, key: string): readonly unknown[] => {
  const child = node[key];
  return Array.isArray(child) ? child : [];
};

const nameAt = (node: Node, key: string): string => String(node[key] ?? '').toLowerCase();

const names = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/));

/* ------------------------------------------------------------------ */
/* Functions                                                           */
/* ------------------------------------------------------------------ */

/** Largest count that {@link COUNTED} functions take, and largest width in a pattern. */
const MOST_REPEATS = 1_000;
/** Longest list that a {@link SERIES} function makes in an expression. */
const MOST_MEMBERS = 5_000;

const REDUCING = 'list_sum(…) adds a list up, and array_to_string(…) joins its texts.';
const TYPE_IN_TEXT = 'CAST(… AS …) takes the type written out in the SQL.';

/**
 * Functions that no query over these tables needs: they wait, take SQL or a type from a text, or
 * return far more than they are given. Where people reach for one, it says what does the same. The
 * names are those of DuckDB 2.0.
 */
const REFUSED: ReadonlyMap<string, string> = new Map([
  ['array_reduce', REDUCING],
  ['array_resize', ''],
  ['bitstring', ''],
  ['bitstring_agg', ''],
  ['combine_aggr', ''],
  ['current_query', ''],
  ['from_json', TYPE_IN_TEXT],
  ['from_json_strict', TYPE_IN_TEXT],
  ['histogram_values', 'histogram(…) works in the SELECT list, where it counts each value.'],
  ['json_execute_serialized_sql', ''],
  ['json_pretty', 'to_json(…) writes the same without the indentation.'],
  ['json_serialize_plan', ''],
  ['json_transform', TYPE_IN_TEXT],
  ['json_transform_strict', TYPE_IN_TEXT],
  ['list_reduce', REDUCING],
  ['list_resize', ''],
  ['make_type', TYPE_IN_TEXT],
  ['pg_sleep', ''],
  ['query', 'Write the SELECT itself in place of the text.'],
  ['reduce', REDUCING],
  ['repeat_row', ''],
  ['sleep_ms', ''],
  ['to_aggregate_state', ''],
  ['variant_bytes_to_variant', ''],
]);

/** Their second argument names an aggregate, `'median'`, which is checked as if it were called. */
const NAMING = names('aggregate array_aggr array_aggregate list_aggr list_aggregate');
/** Their second argument says how long the result is. */
const COUNTED = names('approx_top_k lpad repeat rpad');
/** Their first argument is a pattern, which can ask for any width. */
const PATTERNED = names('format printf');
/** A width of four digits, or one that an argument gives, as in `%*d` and `{:{}}`. */
const WIDE = /%[^a-z%]*(?:\d{4}|\*)|\{[^}]*(?:\d{4}|\{)/i;
/** In FROM these give rows a batch at a time. In an expression they make a whole list at once. */
const SERIES = names('generate_series range');

function deniedFunction(message: string): McpError {
  return validationError(message, { reason: 'denied_function' });
}

/** The text of a literal of this kind, written out in the SQL. */
function literalOf(expression: unknown, kind: 'INTEGER' | 'STRING'): string | undefined {
  if (!isNode(expression)) return;
  const literal = nodeAt(expression, 'literal');
  return literal.kind === kind ? String(literal.text) : undefined;
}

const argumentsOf = (call: Node): unknown[] =>
  listAt(call, 'arguments').map((argument) => (isNode(argument) ? argument.expression : undefined));

const wholeNumber = (expression: unknown): number =>
  Number(literalOf(expression, 'INTEGER') ?? Number.NaN);

/**
 * The count that a {@link COUNTED} function is given, or the most it can be, as in `least(n, 60)`.
 * `undefined` for any other, and for one above the limit. A cast around `least` isn't looked into: it
 * can turn a text that `least` compared by its letters into a large number.
 */
function countOf(call: Node, index = 1): number | undefined {
  const given = argumentsOf(call)[index];
  const isCapped = isNode(given) && nameAt(given, 'function_name') === 'least';
  const counts = (isCapped ? argumentsOf(given) : [given]).map(wholeNumber);
  const count = Math.min(...counts.filter((number) => !Number.isNaN(number)));
  return count <= MOST_REPEATS ? Math.max(count, 0) : undefined;
}

/** How long a list `range(0, 12, 2)` makes. `undefined` when it is over the limit or not known. */
function membersOf(call: Node): number | undefined {
  const given = argumentsOf(call).map(wholeNumber);
  const [start = Number.NaN, end = Number.NaN, step = 1] =
    given.length === 1 ? [0, ...given] : given;
  const steps = Math.abs((end - start) / step);
  // `range` leaves its end out, and `generate_series` has it.
  const members =
    nameAt(call, 'function_name') === 'range' ? Math.ceil(steps) : Math.floor(steps) + 1;
  return members <= MOST_MEMBERS ? members : undefined;
}

function checkName(name: string): void {
  const instead = REFUSED.get(name);
  if (instead !== undefined) {
    throw deniedFunction(`${name}() is not available here.${instead && ` ${instead}`}`);
  }
}

function checkCall(call: Node, inFrom: boolean): void {
  const name = nameAt(call, 'function_name');
  checkName(name);
  if (inFrom && (name === 'histogram' || name === 'repeat')) {
    throw deniedFunction(`${name}() is not available in FROM, only in the SELECT list.`);
  }
  if (!inFrom && SERIES.has(name) && membersOf(call) === undefined) {
    throw deniedFunction(
      `${name}() makes a list here only from whole numbers written out, with at most ${MOST_MEMBERS} members. In FROM it takes any, as in FROM range(2015, 2026) AS t(year).`,
    );
  }
  if (NAMING.has(name)) {
    const aggregate = literalOf(argumentsOf(call)[1], 'STRING');
    if (aggregate === undefined) {
      throw deniedFunction(
        `${name}() takes the name of its aggregate written out here, as in ${name}(list(MgO), 'median').`,
      );
    }
    const target = aggregate.toLowerCase();
    checkName(target);
    if (COUNTED.has(target) && countOf(call, 2) === undefined) {
      throw deniedFunction(
        `${target}() takes a count of at most ${MOST_REPEATS} here: a plain number, or least(n, ${MOST_REPEATS}) around a whole number n that the SQL works out.`,
      );
    }
  }
  if (COUNTED.has(name) && countOf(call) === undefined) {
    throw deniedFunction(
      `${name}() takes a count of at most ${MOST_REPEATS} here: a plain number, or least(n, ${MOST_REPEATS}) around a whole number n that the SQL works out.`,
    );
  }
  if (PATTERNED.has(name)) {
    const pattern = literalOf(argumentsOf(call)[0], 'STRING');
    if (pattern === undefined || WIDE.test(pattern)) {
      throw deniedFunction(
        `${name}() takes a pattern written out as one text here, with widths below ${MOST_REPEATS}.`,
      );
    }
  }
}

/** Checks every call in the parse, wherever it stands. */
function checkCalls(statement: Node): void {
  const left: { readonly inFrom: boolean; readonly value: unknown }[] = [
    { inFrom: false, value: statement },
  ];
  for (let next = left.pop(); next; next = left.pop()) {
    const { inFrom, value } = next;
    if (typeof value !== 'object' || value === null) continue;
    const node = value as Node;
    if (typeof node.function_name === 'string') checkCall(node, inFrom);
    for (const [key, child] of Object.entries(node)) {
      left.push({ inFrom: node.type === 'TABLE_FUNCTION' && key === 'function', value: child });
    }
  }
}

/* ------------------------------------------------------------------ */
/* Copies                                                              */
/* ------------------------------------------------------------------ */

/** A text in a staged table, in characters. */
const TEXT = 100;
/** A number, a date, or a truth value. A text always counts for more, so the two can be told apart. */
const NUMBER = 8;
/**
 * What an aggregate such as `string_agg` is taken to build, unless its values are longer. DuckDB's
 * memory limit stops the aggregate itself. This stops functions that multiply its result.
 */
const JOINED = 5_000;
/** Longest value that a statement may build, estimated from the lengths above. */
const MOST_CHARS = 50_000;
/** Most expressions in a statement, each alias counted as what it stands for. */
const MOST_PARTS = 20_000;
/** Most tables read, each `NOT MATERIALIZED` CTE counted as what it reads. */
const MOST_TABLES = 500;
/** Columns that `*` stands for in a staged table. */
const STAGED_WIDTH = 50;

const NUMBER_TYPES = names(
  'bigint boolean date decimal double float hugeint int integer interval real smallint time timestamp tinyint ubigint uinteger usmallint utinyint',
);

/** Their result is a number, whatever they are given. */
const TO_NUMBER = names(
  '+ - * / // % ** ^ = != <> < <= > >= ~~ !~~ ~~* !~~* abs avg cbrt ceil ceiling contains corr count count_star covar_pop covar_samp cume_dist day dense_rank ends_with exp floor isnan kurtosis len length list_avg list_count list_max list_median list_min list_stddev_samp list_sum ln log log10 log2 mad mean median month ntile percent_rank pow power quarter random rank regexp_full_match regexp_matches regr_intercept regr_r2 regr_slope round row_number sem sign skewness sqrt starts_with stddev stddev_pop stddev_samp strlen strpos sum trunc var_pop var_samp variance year',
);
/** Their result is no longer than what they are given. */
const TO_AS_LONG = names(
  '|| any_value arbitrary arg_max arg_min array_to_string concat first first_value flatten greatest ifnull lag last last_value lcase lead least list_concat list_distinct list_pack list_sort list_string_agg list_value list_zip lower ltrim max max_by min min_by mode nullif quantile_cont quantile_disc rtrim string_split trim ucase unnest upper',
);
/** They join the values of many rows into one. */
const TO_JOINED = names(
  'array_agg group_concat histogram json_group_array json_group_object list listagg string_agg',
);
/** They return a part of their first argument. */
const TO_PART = names(
  'array_extract array_filter array_slice element_at filter left list_element list_extract list_filter list_slice map_extract_value regexp_extract right split_part struct_extract substr substring',
);
/** They take as long as the product of their two texts. */
const COMPARING = names(
  'damerau_levenshtein editdist3 jaro_similarity jaro_winkler_similarity levenshtein',
);
/** A struct has a column of its own for each part. */
const STRUCTS = names('row struct_insert struct_pack');

/** What an expression comes to. */
interface Size {
  /** Longest value it can give, by the estimates above. */
  readonly chars: number;
  /** Columns that a `*` in it stands for. */
  readonly columns: number;
  /** Expressions in it, itself included. */
  readonly parts: number;
}

const NOTHING: Size = { chars: 0, columns: 1, parts: 0 };

/** What a table, a subquery, or a join gives to the SELECT that reads it. */
interface Relation {
  /** Longest value by column, for the columns whose names the SQL gives. */
  readonly columns: ReadonlyMap<string, number>;
  /** Longest value of any column. It stands for every column not in `columns`. */
  readonly longest: number;
  /** Longest value of each column in order, where the SQL lists them one by one. */
  readonly places?: readonly number[];
  /** Tables read. */
  readonly tables: number;
  readonly width: number;
}

const STAGED: Relation = { columns: new Map(), longest: TEXT, tables: 1, width: STAGED_WIDTH };
const EMPTY: Relation = { columns: new Map(), longest: 0, tables: 0, width: 0 };

type Ctes = ReadonlyMap<string, Relation>;

/** Where a name in an expression is looked up. */
interface Scope {
  /** Aliases of the same SELECT. DuckDB writes the aliased expression out at each use. */
  readonly aliases: Map<string, Size>;
  readonly ctes: Ctes;
  readonly from: Relation;
  /** The SELECT around a subquery. */
  readonly outer?: Scope;
  /** Parameters of a lambda. */
  readonly params?: ReadonlySet<string>;
  /** Tables that its subqueries read. */
  tables: number;
}

function tooComplex(message: string): McpError {
  return validationError(message, { reason: 'query_too_complex' });
}

const tooLong = () =>
  tooComplex(
    'This SELECT builds one value out of more copies of its columns, texts, or lists than one query may.',
  );

function join(left: Relation, right: Relation): Relation {
  const columns = new Map(left.columns);
  for (const [name, chars] of right.columns) {
    columns.set(name, Math.max(chars, columns.get(name) ?? 0));
  }
  return {
    columns,
    longest: Math.max(left.longest, right.longest),
    tables: left.tables + right.tables,
    width: left.width + right.width,
  };
}

/** A relation under new column names, which are given by place. */
function renamed(relation: Relation, aliases: readonly unknown[]): Relation {
  if (aliases.length === 0) return relation;
  const columns = new Map(
    aliases.map((alias, place) => [
      String(alias).toLowerCase(),
      relation.places?.[place] ?? relation.longest,
    ]),
  );
  return { ...relation, columns };
}

/** Adds up what one statement comes to. */
class Copies {
  private parts = 0;

  private count(size: Size): void {
    this.parts += size.parts * size.columns;
    if (this.parts > MOST_PARTS) {
      throw tooComplex(
        `This SELECT uses its own aliases, or *, so often that it comes to more than ${MOST_PARTS} expressions.`,
      );
    }
  }

  /** @throws `query_too_complex` */
  query(node: Node, around: Ctes, outer?: Scope): Relation {
    const ctes = new Map(around);
    for (const entry of listAt(nodeAt(node, 'cte_map'), 'map')) {
      if (!isNode(entry)) continue;
      const cte = nodeAt(entry, 'value');
      const relation = renamed(
        this.query(nodeAt(cte, 'query_node'), ctes, outer),
        listAt(cte, 'aliases'),
      );
      // Any other CTE is worked out once, however often it is read.
      const inlined = cte.materialized === 'CTE_MATERIALIZE_NEVER';
      ctes.set(nameAt(entry, 'key'), { ...relation, tables: inlined ? relation.tables : 1 });
    }
    switch (node.type) {
      case 'SELECT_NODE':
        return this.select(node, ctes, outer);
      case 'RECURSIVE_CTE_NODE':
        return this.recursion(node, ctes, outer);
      default: {
        const children = [...listAt(node, 'children'), node.left, node.right].filter(isNode);
        const all = children.map((child) => this.query(child, ctes, outer)).reduce(join, EMPTY);
        const width = children.length > 0 ? all.width / children.length : 0;
        // Set operations match columns by place, so a name can stand for another query's column.
        const columns = new Map([...all.columns.keys()].map((name) => [name, all.longest]));
        return { ...all, columns, width };
      }
    }
  }

  private select(node: Node, ctes: Ctes, outer?: Scope): Relation {
    const { cte_map: _ctes, from_table, select_list, ...rest } = node;
    const from = isNode(from_table) ? this.from(from_table, ctes, outer) : EMPTY;
    const scope: Scope = { aliases: new Map(), ctes, from, tables: 0, ...(outer && { outer }) };
    const columns = new Map<string, number>();
    const places: number[] = [];
    let longest = 0;
    let width = 0;
    for (const item of Array.isArray(select_list) ? select_list : []) {
      const size = this.expression(item, scope);
      this.count(size);
      width += size.columns;
      longest = Math.max(longest, size.chars);
      places.push(size.chars);
      if (!isNode(item)) continue;
      if (item.class === 'STAR') {
        for (const [name, chars] of from.columns) {
          columns.set(name, Math.max(size.chars, chars, columns.get(name) ?? 0));
        }
      }
      const alias = nameAt(item, 'alias');
      if (alias) scope.aliases.set(alias, size);
      const name = alias || String(listAt(item, 'column_names').at(-1) ?? '').toLowerCase();
      if (name) columns.set(name, Math.max(size.chars, columns.get(name) ?? 0));
    }
    this.count(this.expression(rest, scope));
    const tables = from.tables + scope.tables;
    if (tables > MOST_TABLES) {
      throw tooComplex(
        `This SELECT reads its NOT MATERIALIZED queries so often that it comes to more than ${MOST_TABLES} tables.`,
      );
    }
    return { columns, longest, tables, width, ...(width === places.length && { places }) };
  }

  /** A text may grow by a fixed length in each round. One that contains itself twice doubles. */
  private recursion(node: Node, ctes: Ctes, outer?: Scope): Relation {
    const start = renamed(this.query(nodeAt(node, 'left'), ctes, outer), listAt(node, 'aliases'));
    const probe = 10 * TEXT;
    const columns = new Map(
      [...start.columns].map(([name, chars]) => [name, chars > NUMBER ? probe : NUMBER]),
    );
    const self: Relation = { columns, longest: probe, tables: 1, width: start.width };
    const round = this.query(
      nodeAt(node, 'right'),
      new Map(ctes).set(nameAt(node, 'cte_name'), self),
      outer,
    );
    if (round.longest >= 2 * probe) throw tooLong();
    const longest = Math.max(start.longest, round.longest < probe ? round.longest : JOINED);
    return { columns: new Map(), longest, tables: start.tables + round.tables, width: start.width };
  }

  private from(node: Node, ctes: Ctes, outer?: Scope): Relation {
    const reading = (from: Relation): Scope => ({
      aliases: new Map(),
      ctes,
      from,
      tables: 0,
      ...(outer && { outer }),
    });
    const aliases = listAt(node, 'column_name_alias');
    switch (node.type) {
      case 'EMPTY':
        return EMPTY;
      case 'BASE_TABLE':
        return renamed(ctes.get(nameAt(node, 'table_name')) ?? STAGED, aliases);
      case 'SUBQUERY':
        return renamed(this.query(nodeAt(nodeAt(node, 'subquery'), 'node'), ctes, outer), aliases);
      case 'JOIN': {
        const { left, right, ...condition } = node;
        const before = isNode(left) ? this.from(left, ctes, outer) : EMPTY;
        // What stands on the right can read the columns on the left.
        const after = isNode(right) ? this.from(right, ctes, reading(before)) : EMPTY;
        const both = join(before, after);
        const scope = reading(both);
        this.count(this.expression(condition, scope));
        return { ...both, tables: both.tables + scope.tables };
      }
      case 'SHOW_REF':
        this.query(nodeAt(node, 'query'), ctes, outer);
        return STAGED;
      case 'PIVOT': {
        const { source, ...pivoting } = node;
        const before = isNode(source) ? this.from(source, ctes, outer) : EMPTY;
        const size = this.expression(pivoting, reading(before));
        const made = listAt(node, 'pivots')
          .map((pivot) => (isNode(pivot) ? listAt(pivot, 'entries').length : 0))
          .reduce((all, entries) => all * Math.max(entries, 1), listAt(node, 'aggregates').length);
        this.count({ chars: 0, columns: 1, parts: size.parts + made });
        const longest = Math.max(before.longest, size.chars);
        return { columns: new Map(), longest, tables: before.tables, width: before.width + made };
      }
      default: {
        // A function, a list of values, or anything newer.
        const scope = reading(EMPTY);
        const size = this.expression(node, scope);
        this.count(size);
        // In FROM, a series is a column of numbers and not a list.
        const isSeries = SERIES.has(nameAt(nodeAt(node, 'function'), 'function_name'));
        const longest = isSeries ? NUMBER : Math.max(TEXT, 2 * size.chars);
        return renamed({ ...STAGED, longest, tables: 1 + scope.tables }, aliases);
      }
    }
  }

  private expression(value: unknown, scope: Scope): Size {
    if (Array.isArray(value)) return this.sum(value, scope);
    if (!isNode(value)) return NOTHING;
    const size = this.sizeOf(value, scope);
    if (size.chars > MOST_CHARS) throw tooLong();
    return size;
  }

  private sum(values: readonly unknown[], scope: Scope): Size {
    let { chars, columns, parts } = NOTHING;
    for (const value of values) {
      const size = this.expression(value, scope);
      chars += size.chars;
      columns = Math.max(columns, size.columns);
      parts += size.parts;
    }
    return { chars, columns, parts };
  }

  private sizeOf(node: Node, scope: Scope): Size {
    const children = () => {
      const all = this.sum(Object.values(node), scope);
      return { ...all, parts: all.parts + 1 };
    };
    switch (node.class) {
      // A part of the parse that holds expressions without being one.
      case undefined:
        return this.sum(Object.values(node), scope);
      case 'COLUMN_REF':
      case 'POSITIONAL_REFERENCE':
        return named(listAt(node, 'column_names'), scope);
      case 'CONSTANT': {
        const { kind, text } = nodeAt(node, 'literal');
        const shortest = kind === 'STRING' ? NUMBER + 1 : NUMBER;
        return { chars: Math.max(shortest, String(text ?? '').length), columns: 1, parts: 1 };
      }
      case 'STAR': {
        const replaced = this.sum(Object.values(node), scope);
        return {
          chars: Math.max(scope.from.longest, replaced.chars),
          columns: Math.max(scope.from.width, 1),
          parts: 1 + replaced.parts,
        };
      }
      case 'SUBQUERY': {
        const { subquery, ...rest } = node;
        const read = this.query(
          nodeAt(isNode(subquery) ? subquery : {}, 'node'),
          scope.ctes,
          scope,
        );
        scope.tables += read.tables;
        const { parts } = this.sum(Object.values(rest), scope);
        return { chars: read.longest, columns: 1, parts: 1 + parts };
      }
      case 'CASE': {
        const checks = listAt(node, 'case_checks').filter(isNode);
        const conditions = this.sum(
          checks.map(({ when_expr }) => when_expr),
          scope,
        );
        const results = [node.else_expr, ...checks.map(({ then_expr }) => then_expr)].map(
          (result) => this.expression(result, scope),
        );
        return {
          chars: Math.max(...results.map(({ chars }) => chars)),
          columns: Math.max(conditions.columns, ...results.map(({ columns }) => columns)),
          parts: results.reduce((sum, { parts }) => sum + parts, 1 + conditions.parts),
        };
      }
      case 'CAST': {
        const toNumber = NUMBER_TYPES.has(nameAt(nodeAt(node, 'type_expr'), 'type_name'));
        const from = this.expression(node.child, scope);
        const type = this.expression(node.type_expr, scope);
        const chars = toNumber ? NUMBER : Math.max(2 * from.chars, type.chars);
        return { ...from, chars, parts: 1 + from.parts + type.parts };
      }
      case 'TYPE': {
        const [member, length] = listAt(node, 'children');
        // `INTEGER[3]` takes room for three numbers even where the value is NULL.
        const isArray = nameAt(node, 'type_name') === 'array';
        const { chars, parts } = this.sum(isArray ? [member] : listAt(node, 'children'), scope);
        const times = isArray ? Number(literalOf(length, 'INTEGER') ?? MOST_CHARS) : 1;
        return { chars: Math.max(NUMBER, chars) * times, columns: 1, parts: 1 + parts };
      }
      case 'BETWEEN':
      case 'COMPARISON':
      case 'CONJUNCTION':
        return { ...children(), chars: NUMBER };
      case 'FUNCTION':
      case 'WINDOW':
        return this.call(node, scope);
      case 'OPERATOR':
        return /^(?:COMPARE_|OPERATOR_(?:IS_|NOT))/.test(String(node.type))
          ? { ...children(), chars: NUMBER }
          : children();
      default:
        return children();
    }
  }

  private call(node: Node, scope: Scope): Size {
    const { arguments: _arguments, ...rest } = node;
    const lambdas: Node[] = [];
    const given: Size[] = [];
    for (const argument of argumentsOf(node)) {
      if (isNode(argument) && argument.class === 'LAMBDA') lambdas.push(argument);
      else given.push(this.expression(argument, scope));
    }
    const others = this.sum(Object.values(rest), scope);
    const bodies = lambdas.map(({ expr, lhs }) => {
      const params = new Set([...(scope.params ?? []), ...namesIn(lhs)]);
      return this.expression(expr, { ...scope, params });
    });
    const all = [others, ...given, ...bodies];
    const chars = given.reduce((sum, size) => sum + size.chars, 0);
    const results = TO_PART.has(nameAt(node, 'function_name')) ? [] : bodies;
    return {
      // The body of a lambda is worked out for each member, taken to be as long as a number.
      chars: results.reduce(
        (sum, body) => sum * Math.max(1, body.chars / NUMBER),
        this.lengthOf(node, given, chars, scope.params !== undefined),
      ),
      columns: Math.max(...all.map(({ columns }) => columns)),
      parts: 1 + all.reduce((sum, { parts }) => sum + parts, 0),
    };
  }

  /** Longest result of a call, `chars` being the length of its arguments together. */
  private lengthOf(node: Node, given: readonly Size[], chars: number, inLambda: boolean): number {
    const name = nameAt(node, 'function_name');
    const at = (index: number) => given[index]?.chars ?? 0;
    const textAt = (index: number) => literalOf(argumentsOf(node)[index], 'STRING')?.length;
    if (TO_NUMBER.has(name)) return NUMBER;
    if (TO_AS_LONG.has(name)) return chars;
    if (TO_PART.has(name)) return at(0);
    if (TO_JOINED.has(name)) return Math.max(JOINED, chars);
    if (SERIES.has(name)) return NUMBER * (membersOf(node) ?? 1);
    if (STRUCTS.has(name)) {
      const least = inLambda ? NUMBER : TEXT;
      return given.reduce((sum, size) => sum + Math.max(least, size.chars), 0);
    }
    if (COMPARING.has(name)) {
      if (at(0) * at(1) > MOST_CHARS) throw tooLong();
      return NUMBER;
    }
    switch (name) {
      case 'replace':
        return at(0) * Math.max(1, (textAt(2) ?? at(2)) / Math.max(1, textAt(1) ?? 1));
      case 'regexp_replace':
        return at(0) * Math.max(1, textAt(2) ?? at(2));
      case 'concat_ws':
        return chars + (textAt(0) ?? at(0)) * given.length;
      case 'approx_top_k':
      case 'repeat':
        return at(0) * (countOf(node) ?? 0);
      case 'lpad':
      case 'rpad':
        return Math.max(at(0), countOf(node) ?? 0);
      case 'format':
      case 'printf':
        // A pattern can name one argument many times.
        return MOST_REPEATS / 10 + (textAt(0) ?? 0) * Math.max(1, chars - at(0));
      case 'bin':
      case 'to_base':
      case 'to_binary':
        return 8 * chars;
      case 'strftime':
        return 10 * chars;
      case 'url_encode':
        return 3 * chars;
      default:
        // Encodings and escapes can double a text.
        return given.length > 0 ? 2 * chars : TEXT;
    }
  }
}

/** Every column name in the parameters of a lambda. */
function namesIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(namesIn);
  if (!isNode(value)) return [];
  return [
    ...listAt(value, 'column_names').map((name) => String(name).toLowerCase()),
    ...Object.values(value).flatMap(namesIn),
  ];
}

/** What a name stands for. One the SQL doesn't give counts as the longest column it can be. */
function named(path: readonly unknown[], scope: Scope): Size {
  const wanted = path.map((name) => String(name).toLowerCase());
  if (wanted.some((name) => scope.params?.has(name)))
    return { chars: NUMBER, columns: 1, parts: 1 };
  let chars = 0;
  let parts = 1;
  for (let at: Scope | undefined = scope; at; at = at.outer) {
    const known = wanted.map((name) => at?.from.columns.get(name)).filter(Number.isFinite);
    chars = Math.max(chars, ...(known.length > 0 ? (known as number[]) : [at.from.longest]));
    for (const name of wanted) {
      const alias = at.aliases.get(name);
      chars = Math.max(chars, alias?.chars ?? 0);
      parts = Math.max(parts, alias?.parts ?? 0);
    }
  }
  return { chars, columns: 1, parts };
}

/**
 * Checks one statement.
 *
 * @param statement - A member of `statements` in what `json_serialize_sql` returns.
 * @throws `denied_function`, `query_too_complex`
 */
export function checkStatement(statement: unknown): void {
  if (!isNode(statement)) return;
  checkCalls(statement);
  new Copies().query(nodeAt(statement, 'node'), new Map());
}
