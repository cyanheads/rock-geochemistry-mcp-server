/**
 * @fileoverview What the tools over a whole scan share: the `max_analyses` input, and the notices
 * about the values a scan found.
 * @module mcp-server/tools/shared/scan-notices
 */

import { MAX_SCAN_ANALYSES } from '../../../services/errors.js';
import type { AnalysisFacts, VariableFacts } from '../../../services/measurements/statistics.js';
import type { ScanStatus } from '../../../services/types.js';
import { countLimit } from './count-limit.js';
import { notices } from './notices.js';

/** The `max_analyses` input. */
export const maxAnalysesLimit = countLimit({
  name: 'max_analyses',
  counts:
    'Analyses to read at most. When more match, petdb answers from this many of them, and astromat fails as too_broad. On petdb a call has time for 6,000 or more, depending on how many values each analysis holds, and answers from those it read',
  default: 10_000,
  cap: MAX_SCAN_ANALYSES,
});

/** The notices about recorded units that are probably wrong, which no other field shows. */
export function unitNotices({ unlikelyUnits, variable }: VariableFacts): string[] {
  return unlikelyUnits.map((found) => notices.unlikelyUnit({ ...found, variable }));
}

/** The facts that are a count for each variable. One notice names every variable of a kind. */
const COUNTED = {
  aboveWhole: notices.aboveWhole,
  calculated: notices.calculated,
  unequalRepeats: notices.unequalRepeats,
  zeros: notices.zeros,
} as const;

/**
 * The notices about a scan's values that read alike in any tool.
 *
 * @param facts - Of the analyses behind the result. Pass only the variables that the result shows.
 */
export function valueNotices(status: ScanStatus, facts: AnalysisFacts): string[] {
  const { averages, reprinted, variables, withoutSampleId } = facts;
  const setAside = new Map(status.setAside.map(({ count, reason }) => [reason, count]));
  const unreadable = setAside.get('unreadable_number') ?? 0;
  const malformed = setAside.get('malformed_record') ?? 0;
  const counted = (kind: keyof typeof COUNTED) => {
    const counts = variables.flatMap(({ [kind]: count, variable }) =>
      count > 0 ? [{ count, variable }] : [],
    );
    return counts.length > 0 ? [COUNTED[kind](counts)] : [];
  };
  const hasAges = variables.some(({ units, variable }) => variable === 'AGE' && units.length > 0);
  return [
    ...(hasAges && status.database === 'astromat' ? [notices.mixedAges] : []),
    ...(reprinted > 0 ? [notices.reprinted(reprinted)] : []),
    ...(averages > 0 ? [notices.averages(averages)] : []),
    ...counted('calculated'),
    ...(withoutSampleId > 0 ? [notices.withoutSampleId(withoutSampleId)] : []),
    ...counted('zeros'),
    ...counted('aboveWhole'),
    ...variables.flatMap(unitNotices),
    ...counted('unequalRepeats'),
    ...(unreadable > 0 ? [notices.unreadable(unreadable)] : []),
    ...(malformed > 0 ? [notices.malformedRecords(malformed)] : []),
  ];
}
