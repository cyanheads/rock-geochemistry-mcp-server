/**
 * @fileoverview Runs a lookup tool as a client's call does, on fake timers, and checks that the two
 * surfaces of every answer hold the same.
 * @module tests/helpers/tool-calls
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect } from 'vitest';
import { textOf } from './canvas.js';
import { type Answer, type FakeNetwork, finish } from './fake-network.js';
import { cellsOf, readBack } from './markdown.js';

type Tool = Parameters<typeof runToolContract>[0];

/** Arguments as a client sends them, before any schema has read them. */
export type Arguments = Readonly<Record<string, unknown>>;

/** `structuredContent` of a call that worked. */
export type Structured<T> = T & { readonly notices?: readonly string[] };

/** A call that worked, on both surfaces. */
export interface Success<T> {
  readonly data: Structured<T>;
  /** Empty when the answer has none. */
  readonly notices: readonly string[];
  /** `content[]` with its Markdown undone. */
  readonly seen: string;
  /** `content[]` as sent. */
  readonly text: string;
}

/** The error of a call that failed, on both surfaces. */
export interface Failure {
  readonly code: number;
  readonly data: Readonly<Record<string, unknown>> & {
    readonly reason?: string;
    readonly recovery?: { readonly hint?: string };
  };
  readonly message: string;
  readonly text: string;
}

/** Runs the tool's whole contract and advances the clock until the call has ended. */
export async function callTool(definition: Tool, input: Arguments, signal?: AbortSignal) {
  const { error, value } = await finish(() =>
    runToolContract(definition, input as never, { context: signal ? { signal } : {} }),
  );
  if (!value) throw error;
  return value;
}

/** Runs a call that is expected to work, and checks that both of its surfaces hold the same. */
export async function succeed<T>(definition: Tool, input: Arguments): Promise<Success<T>> {
  const result = await callTool(definition, input);
  const text = textOf(result);
  if (result.isError) throw new Error(`The call failed: ${text}`);
  const data = result.structuredContent as Structured<T>;
  const seen = readBack(text);
  expect(unwritten(data, seen)).toEqual([]);
  return { data, notices: data.notices ?? [], seen, text };
}

/** Runs a call that is expected to fail. */
export async function refuse(
  definition: Tool,
  input: Arguments,
  signal?: AbortSignal,
): Promise<Failure> {
  const result = await callTool(definition, input, signal);
  const text = textOf(result);
  if (!result.isError) throw new Error(`The call worked: ${text}`);
  const { error } = result.structuredContent as { error: Omit<Failure, 'text'> };
  return { ...error, data: error.data ?? {}, text };
}

/** Never answers, and keeps each request's signal, which shows whether the request was ended. */
export function holds(signals: AbortSignal[]): Answer {
  return ({ signal }) => {
    signals.push(signal);
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  };
}

/** The signal of a caller who goes away after this many milliseconds. */
export function leavesAfter(milliseconds: number): AbortSignal {
  const caller = new AbortController();
  setTimeout(() => caller.abort(new Error('The caller has gone.')), milliseconds);
  return caller.signal;
}

/** Checks an error's code and reason, and its message, reason, and recovery on both surfaces. */
export function expectFailure(
  failure: Failure,
  expected: { readonly code: number; readonly hint: string; readonly reason: string },
): void {
  const { code, hint, reason } = expected;
  const { data, message, text } = failure;
  expect({ code: failure.code, reason: data.reason, hint: data.recovery?.hint }).toEqual({
    code,
    reason,
    hint,
  });
  // A name to copy is written as a code span.
  const plain = (words: string) => words.replaceAll('`', '');
  const seen = plain(readBack(text));
  for (const said of [message, reason, hint]) expect(seen).toContain(plain(said));
}

function escaped(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

/**
 * Paths of the values that a text lacks. A number has to stand alone, and a boolean beside its field's
 * name or in a table that has the name as a heading. A null reads "none recorded". Nothing can show an
 * empty string.
 */
export function unwritten(value: unknown, seen: string): string[] {
  // Thousands of distinct IDs on a page would otherwise each scan the full response.
  const words = new Set(seen.match(/\w+/g));
  return missingValues(value, seen, words, '');
}

function missingValues(
  value: unknown,
  seen: string,
  words: ReadonlySet<string>,
  path: string,
): string[] {
  if (value === undefined || value === '') return [];
  if (value === null && seen.includes('none recorded')) return [];
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) =>
      missingValues(item, seen, words, path === '' ? key : `${path}.${key}`),
    );
  }
  const isWritten = () => {
    if (typeof value === 'string') {
      return (
        words.has(value) || seen.includes(value) || seen.includes(value.replace(/\r\n?/g, '\n'))
      );
    }
    if (typeof value === 'number') {
      return new RegExp(`(?<![\\d.])${escaped(String(value))}(?!\\d|\\.\\d)`).test(seen);
    }
    const field = path.split('.').at(-1) ?? '';
    return (
      new RegExp(`${field}\\W+${value}`).test(seen) ||
      (value === true && seen.includes(field)) ||
      // In a table the name is the heading, and the value a cell of a row below it.
      new RegExp(`\\| ${field} \\|[^]*\\n\\|.*\\| ${value} \\|`).test(seen)
    );
  };
  return isWritten() ? [] : [`${path}: ${JSON.stringify(value)}`];
}

/** One Markdown table, its cells read back. */
export type Table = readonly Readonly<Record<string, string>>[];

/** Every Markdown table of a text, each row by its headings. */
export function tablesOf(text: string): Table[] {
  const blocks = text.split('\n\n').map((block) => block.split('\n'));
  return blocks
    .filter(([, rule = '']) => /^\|(?: --- \|)+$/.test(rule))
    .map(([headings = '', , ...rows]) =>
      rows.map((row) => {
        const cells = cellsOf(row);
        return Object.fromEntries(
          cellsOf(headings).map((name, index) => [name, cells[index] ?? '']),
        );
      }),
    );
}

/** A row as its table should show it: numbers as text, and nothing for what is absent. */
export function asCells(
  row: Readonly<Record<string, unknown>>,
  headings: readonly string[],
): Record<string, string> {
  return Object.fromEntries(headings.map((name) => [name, String(row[name] ?? '')]));
}

/** One request as the tests compare them: its route, and its parameters without the page size. */
export type SentLine = readonly [route: string, parameters: Readonly<Record<string, string>>];

/** Every request so far, in order. */
export function sentTo({ requests }: FakeNetwork): SentLine[] {
  return requests.map(({ parameters: { size: _size, ...rest }, url }) => [
    decodeURIComponent(url.pathname.replace('/v5', '')),
    rest,
  ]);
}
