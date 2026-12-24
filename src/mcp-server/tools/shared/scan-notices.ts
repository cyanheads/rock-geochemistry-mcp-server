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
    'Analyses to read at most. When more match, petdb answers from this many of them, and astromat or a call with several samples fails as too_broad. Reading 10,000 takes about 35 seconds, and a larger read may run out of time first',
  default: 10_000,
  cap: MAX_SCAN_ANALYSES,
});

/** The notices about recorded units that are probably wrong, which no other field shows. */
export function unitNotices({ unlikelyUnits, variable }: VariableFacts): string[] {
  return unlikelyUnits.map((found) => notices.unlikelyUnit({ ...found, variable }));
}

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
  return [
    ...(reprinted > 0 ? [notices.reprinted(reprinted)] : []),
    ...(averages > 0 ? [notices.averages(averages)] : []),
    ...(withoutSampleId > 0 ? [notices.withoutSampleId(withoutSampleId)] : []),
    ...variables.flatMap((own) => {
      const { aboveWhole, unequalRepeats, variable, zeros } = own;
      return [
        ...(zeros > 0 ? [notices.zeros({ count: zeros, variable })] : []),
        ...(aboveWhole > 0 ? [notices.aboveWhole({ count: aboveWhole, variable })] : []),
        ...unitNotices(own),
        ...(unequalRepeats > 0
          ? [notices.unequalRepeats({ count: unequalRepeats, variable })]
          : []),
      ];
    }),
    ...(unreadable > 0 ? [notices.unreadable(unreadable)] : []),
    ...(malformed > 0 ? [notices.malformedRecords(malformed)] : []),
  ];
}
