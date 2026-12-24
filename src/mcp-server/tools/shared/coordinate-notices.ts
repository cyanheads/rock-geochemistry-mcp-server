/**
 * @fileoverview What to say about coordinates that no place has. They are shown as recorded.
 * @module mcp-server/tools/shared/coordinate-notices
 */

import { notices } from './notices.js';

/** A place a result shows, and the sample it is of. */
interface SamplePlace {
  readonly latitude?: number | undefined;
  readonly sampleKey: string;
}

/** One notice that counts the samples whose latitude is beyond a pole, or none. */
export function coordinateNotices(places: readonly SamplePlace[]): string[] {
  const samples = new Set(
    places.flatMap(({ latitude = 0, sampleKey }) => (Math.abs(latitude) > 90 ? [sampleKey] : [])),
  );
  return samples.size > 0 ? [notices.impossibleLatitudes(samples.size)] : [];
}
