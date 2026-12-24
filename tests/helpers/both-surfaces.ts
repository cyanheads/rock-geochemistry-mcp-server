/**
 * @fileoverview Checks that `content[]` holds everything `structuredContent` does. It goes by the
 * values of a real answer, so it needs one that fills every optional field.
 * @module tests/helpers/both-surfaces
 */

import type { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect } from 'vitest';
import { leaves, readBack, tableRows } from './markdown.js';
import type { Success } from './tool-calls.js';

type Tool = Parameters<typeof runToolContract>[0];

type Path = readonly (number | string)[];

/** Stand-ins that occur in no answer. */
const OTHER_TEXT = 'zqother17';
const OTHER_NUMBER = 918_273.5;

function placesIn(value: unknown, path: Path = []): { path: Path; value: unknown }[] {
  if (value === null || typeof value !== 'object') return [{ path, value }];
  const isList = Array.isArray(value);
  return Object.entries(value).flatMap(([key, item]) =>
    placesIn(item, [...path, isList ? Number(key) : key]),
  );
}

/** Every list that holds something. */
function listsIn(value: unknown, path: Path = []): Path[] {
  if (value === null || typeof value !== 'object') return [];
  const isList = Array.isArray(value);
  return [
    ...(isList && value.length > 0 ? [path] : []),
    ...Object.entries(value).flatMap(([key, item]) =>
      listsIn(item, [...path, isList ? Number(key) : key]),
    ),
  ];
}

/** A copy of the answer with something done to the holder of the last key on the path. */
function changed(
  answer: object,
  path: Path,
  change: (holder: Record<number | string, unknown>, key: number | string) => void,
): object {
  const copy = structuredClone(answer) as Record<number | string, unknown>;
  const holder = path
    .slice(0, -1)
    .reduce((at, key) => at[key] as Record<number | string, unknown>, copy);
  change(holder, path.at(-1) as number | string);
  return copy;
}

function otherThan(value: unknown): unknown {
  if (typeof value === 'number') return OTHER_NUMBER;
  return typeof value === 'boolean' ? !value : OTHER_TEXT;
}

/**
 * Checks the surfaces of one answer against each other:
 *
 * - each value, and each notice, stands in the text once its Markdown is read back;
 * - with any one value changed, the text shows the new one, so none is there only by coincidence;
 * - with any entry of a list taken away, or a null left out, the text differs.
 */
export function expectBothSurfaces(
  tool: Tool,
  { data, text }: Pick<Success<object>, 'data' | 'text'> & { readonly result?: never },
): void {
  const { notices = [], ...answer } = data;
  const read = readBack(text);
  for (const value of [...leaves(answer), ...notices]) expect(read).toContain(value);

  const format = (value: object) => {
    const blocks = tool.format?.(value as never) ?? [];
    return blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  };
  const written = format(answer);
  expect(text.startsWith(written), 'content[] starts with the formatted answer').toBe(true);

  const unseen = placesIn(answer).flatMap(({ path, value }) => {
    const other = otherThan(value);
    const now = format(
      changed(answer, path, (holder, key) => {
        holder[key] = other;
      }),
    );
    const isSeen =
      typeof other === 'boolean' ? now !== written : readBack(now).includes(`${other}`);
    return isSeen ? [] : [path.join('.')];
  });
  expect(unseen, 'fields that the text leaves out').toEqual([]);

  const nulls = placesIn(answer).filter(({ value }) => value === null);
  const silent = [
    ...listsIn(answer).map((path) =>
      changed(answer, path, (holder, key) => {
        holder[key] = (holder[key] as unknown[]).slice(1);
      }),
    ),
    ...nulls.map(({ path }) =>
      changed(answer, path, (holder, key) => {
        delete holder[key];
      }),
    ),
  ].filter((less) => format(less) === written);
  expect(silent, 'entries and nulls that the text leaves out').toEqual([]);
}

/** Every key an answer fills, however deep, with `[]` for a place in a list. */
export function filledKeys(answer: object): string[] {
  const keys = placesIn(answer).map(({ path }) =>
    path.map((key) => (typeof key === 'number' ? '[]' : key)).join('.'),
  );
  return [...new Set(keys)].toSorted();
}

/** Every key a schema can give, in the same form. `$ref` isn't followed: no output uses one. */
export function declaredKeys(schema: unknown, path: readonly string[] = []): string[] {
  const { anyOf, items, properties } = schema as {
    anyOf?: unknown[];
    items?: unknown;
    properties?: Record<string, unknown>;
  };
  const branches = [
    ...(anyOf ?? []).flatMap((branch) => declaredKeys(branch, path)),
    ...(items ? declaredKeys(items, [...path, '[]']) : []),
    ...Object.entries(properties ?? {}).flatMap(([key, value]) =>
      declaredKeys(value, [...path, key]),
    ),
  ];
  return branches.length > 0 ? [...new Set(branches)].toSorted() : [path.join('.')];
}

/** The body rows of every table in a text, as cells by their column's heading, read back. */
export function tablesIn(markdown: string): Record<string, string>[][] {
  return markdown
    .split('\n\n')
    .map((section) => section.slice(section.indexOf('| ')))
    .filter((section) => /^\|.*\|\n\|(?: --- \|)+(?:\n|$)/.test(section))
    .map((section) => {
      const heading = section.slice(0, section.indexOf('\n'));
      // Read like a body row, by giving it a rule of its own.
      const [headings = []] = tableRows(`| --- |\n${heading}`);
      return tableRows(section).map((cells) =>
        Object.fromEntries(headings.map((name, index) => [name, cells[index] ?? ''])),
      );
    });
}
