/**
 * @fileoverview Tells an average by the words of its record. Papers often tabulate a mean beside the
 * analyses it is made from, and the databases' own fields for it are mostly left empty. Pure.
 * @module services/measurements/averages
 */

/** `averge` is on record too. */
const AVERAGE = String.raw`(?:mean|avera?ge|avg\.?)`;

/** `ORGUEIL MEAN`, `Ol average`, and `392AVG`, or `MEAN OF 15555` and `AVG. A`. */
const AVERAGE_NAME = new RegExp(String.raw`(?:^|[^a-z])${AVERAGE}$|^${AVERAGE} of\b|^avg\.? `, 'i');

/**
 * `mean of 2 analyses`, `average of multiple analyses`. Not `Na, Ca: mean of 2 analyses`, which is
 * about these two values only.
 */
const AVERAGE_OF_SEVERAL =
  /(?<![A-Z][a-z]?: *)\b(?:[Mm]ean|MEAN|[Aa]vera?ge|AVERAGE|[Aa]vg\.?|AVG\.?) (?:of|OF) (?:\d|multiple|several|replicate|duplicate)/;

/** A phrase that is or ends in the word: `wtd average`, `ref. sample, mean values`. */
const AVERAGE_PHRASE = new RegExp(
  String.raw`(?:^|[^a-z])${AVERAGE}(?: values?| composition\b.*)?\.?$|^ave\.?$`,
  'i',
);

/** What makes such a phrase about something else: `2 sigma of the mean`, `normalized to CI mean`. */
const ABOUT_ELSE = /normali[sz]ed|relative to|deviation|errors?\b|sigma|std|standard/i;

function isAverageComment(comment: string): boolean {
  return (
    AVERAGE_OF_SEVERAL.test(comment) ||
    comment
      .split(/[;,:]/)
      .map((phrase) => phrase.trim())
      .some((phrase) => AVERAGE_PHRASE.test(phrase) && !ABOUT_ELSE.test(phrase))
  );
}

/** The recorded text that can say so. */
export interface AverageWording {
  readonly comment?: string | undefined;
  /** Of the sample. */
  readonly name?: string | undefined;
  readonly spot?: string | undefined;
}

/** Whether a record's own words call it an average of several analyses or samples. */
export function isWordedAsAverage({ comment, name, spot }: AverageWording): boolean {
  return (
    [name, spot].some((text) => text !== undefined && AVERAGE_NAME.test(text)) ||
    (comment !== undefined && isAverageComment(comment))
  );
}
