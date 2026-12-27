/**
 * @fileoverview src/mcp-server/tools/shared/searchable-input.ts — reject unusable searches before lookup.
 */
import { JsonRpcErrorCode, validationError } from '@cyanheads/mcp-ts-core/errors';
import { hasDoi, readCitationNumber } from '../../../services/publications/publication-index.js';
import { plainText } from '../../../services/vocabulary/name-folding.js';

/** Shared by tools that reject an entire search on an invalid input. */
export const unsearchableInput = {
  reason: 'unsearchable_input',
  code: JsonRpcErrorCode.ValidationError,
  when: 'A search field contains no usable name, words or identifier',
  recovery: 'Use the example for the indicated field or omit that filter.',
  thrownBy: 'service',
} as const;

const examples = {
  name: 'Include part of the name beyond * or ?, such as W7029*A27.',
  samples: 'Include a letter or number in each sample name or ID, for example D36-1.',
  journal: 'Include a letter or number, for example J Petrol.',
  query: 'Include a letter or number, for example basalt.',
  publication: 'Use a citation number such as 1307 or a DOI such as 10.1038/nature01704.',
};

/** Normalization can remove invisible characters and expose wildcard operators. */
export function hasSearchWord(input: string): boolean {
  return /[\p{L}\p{N}]/u.test(plainText(input));
}

/** Per-item guidance for detail reads, which can still return the other samples. */
export const sampleInputGuidance = `samples: ${examples.samples}`;

/** A name fragment may be literal punctuation. Word searches and sample identities cannot. */
export function checkSearchInput(field: keyof typeof examples, input: string | undefined): void {
  if (input === undefined) return;
  if (field === 'publication') {
    if (readCitationNumber(input) !== undefined || hasDoi(input)) return;
  } else if (field === 'name') {
    if (/[^*?\s]/u.test(plainText(input))) return;
  } else if (hasSearchWord(input)) return;
  throw validationError(`${field}: ${examples[field]}`, {
    reason: unsearchableInput.reason,
    field,
  });
}
