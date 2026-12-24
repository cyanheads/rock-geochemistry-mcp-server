/**
 * @fileoverview Recorded vocabularies as the nodes that names are matched against, and what a name led
 * to in a form that is easy to compare.
 * @module tests/helpers/vocabularies
 */

import {
  toVocabularyEntries,
  type VocabularyEntry,
  vocabularyEntrySchema,
} from '@/services/earthchem/earthchem-schemas.js';
import type { DatabaseId, VocabularyNode } from '@/services/types.js';
import { toNodes, type Vocabulary } from '@/services/vocabulary/vocabulary-service.js';
import { recorded } from './recorded.js';

/** Entries of a recorded vocabulary, through the client's own schema. */
export function recordedEntries(name: string): VocabularyEntry[] {
  return toVocabularyEntries(recorded(name).data, (list) =>
    list.map((entry) => vocabularyEntrySchema.parse(entry)),
  );
}

/** A recorded vocabulary, ready for lookups. The file's name starts with its database. */
export function recordedVocabulary(name: string): Vocabulary {
  const database: DatabaseId = name.startsWith('petdb') ? 'petdb' : 'astromat';
  return { database, nodes: toNodes(recordedEntries(name)) };
}

/** Made up: a flat vocabulary of these names, all with one value. */
export function flatVocabulary(names: readonly string[]): Vocabulary {
  return { database: 'petdb', nodes: toNodes(names.map((name) => ({ name, values: 1 }))) };
}

/** Paths from the root, joined with ` > `, in alphabetical order. */
export function pathsOf(nodes: readonly VocabularyNode[]): string[] {
  return nodes.map(({ path }) => path.join(' > ')).toSorted();
}
