/**
 * @fileoverview Reads the recorded API responses in `tests/fixtures/earthchem/`. Its README lists the
 * request behind each one.
 * @module tests/helpers/recorded
 */

import { readFileSync } from 'node:fs';

/** A recorded response body with a list of entries, before any schema has seen it. */
export interface RecordedList {
  afterKey?: Record<string, unknown> | null;
  count?: number;
  data: Record<string, unknown>[];
  status: string;
  totalCount?: number;
}

/** The recorded body as text, exactly as the API sent it. */
export function recordedText(name: string): string {
  return readFileSync(new URL(`../fixtures/earthchem/${name}.json`, import.meta.url), 'utf8');
}

/** The recorded body, parsed. Each call returns a fresh copy, so a test may change it. */
export function recorded(name: string): RecordedList {
  return JSON.parse(recordedText(name)) as RecordedList;
}

/** One entry of a recorded list. */
export function recordedEntry(name: string, index = 0): Record<string, unknown> {
  const entry = recorded(name).data[index];
  if (!entry) throw new Error(`${name} has no entry ${index}.`);
  return entry;
}
