/**
 * @fileoverview The samples of a database behind the fake network. The routes that take names answer as
 * the API was seen to on 2026-12-23: the lookup compares part of a name character by character, in any
 * case, and `sampleNames` takes whole names in their own case, ended by `||` and also by a comma. Any
 * other filter is taken to match everything the test gives.
 * @module tests/helpers/named-samples
 */

import { hexId, installFakeDatabase, type RawRecord, rawValue } from './fake-database.js';
import { type Answer, type FakeNetwork, json, type SentRequest } from './fake-network.js';
import { recorded } from './recorded.js';

/** What the database holds, as raw entries of each route. */
export interface NamedSamples {
  /** Analyses of `/search/results`, in the database's order. */
  readonly analyses?: readonly RawRecord[];
  /** The count that comes with a page of analyses. Exact unless set. */
  readonly count?: (matching: number) => number;
  /** Answers a request in place of the samples, as a failure does. `undefined` leaves it to them. */
  readonly instead?: (request: SentRequest) => Answer | undefined;
  /** Parents of `/locations/samples`. */
  readonly locations?: readonly RawRecord[];
  /** Entries of `/samples/lookup`. */
  readonly lookup?: readonly RawRecord[];
  /** Records of `/samples/{sampleId}`. */
  readonly profiles?: readonly RawRecord[];
}

/** One request as the tests compare them: its route, and its parameters without the page size. */
export type Sent = readonly [route: string, parameters?: Readonly<Record<string, string>>];

/** The network, and what was sent to it. */
export interface NamedSamplesNetwork {
  readonly network: FakeNetwork;
  /** Every request so far, in order. */
  sent(): Sent[];
}

function success(data: readonly unknown[]): Response {
  return json({ status: 'success', data });
}

/** Whether a sample is among those the request names, or the request names none. */
function isNamed({ sampleNames }: Readonly<Record<string, string>>, name: unknown): boolean {
  return sampleNames === undefined || sampleNames.split(/\|\||,/).includes(String(name));
}

function samplesOf(entry: RawRecord): RawRecord[] {
  return entry.samples as RawRecord[];
}

function namesOf({ name, sampleName, samples = [] }: RawRecord): string[] {
  const others = (samples as RawRecord[]).map((sample) => sample.sampleName);
  return [name, sampleName, ...others].filter((text) => typeof text === 'string');
}

/** Replaces `fetch` with the samples until `vi.unstubAllGlobals()`. */
export function installNamedSamples(holds: NamedSamples = {}): NamedSamplesNetwork {
  const { analyses = [], count, instead, locations = [], lookup = [], profiles = [] } = holds;

  const other = (request: SentRequest): Answer | undefined => {
    const answer = instead?.(request);
    if (answer) return answer;
    const { parameters, url } = request;
    const [, , route, name] = url.pathname.split('/');
    if (route === 'locations') {
      const matching = locations.flatMap((parent) => {
        const samples = samplesOf(parent).filter((one) => isNamed(parameters, one.sampleName));
        return samples.length > 0 ? [{ ...parent, samples }] : [];
      });
      return success(matching);
    }
    if (route !== 'samples') return;
    if (name === 'lookup') {
      const text = (parameters.q ?? '').toLowerCase();
      const matching = lookup.filter((entry) =>
        namesOf(entry).some((known) => known.toLowerCase().includes(text)),
      );
      return success(matching.slice(0, Number(parameters.size)));
    }
    const id = decodeURIComponent(name ?? '');
    return success(profiles.filter(({ sampleId }) => sampleId === id));
  };

  const { network } = installFakeDatabase({
    ...(count && { count }),
    analyses: (parameters) =>
      analyses.filter(
        ({ sampleId, sampleName }) =>
          isNamed(parameters, sampleName) &&
          (parameters.sample === undefined || parameters.sample.includes(`id::[${sampleId}]`)),
      ),
    other,
  });
  return {
    network,
    sent: () =>
      network.requests.map(({ parameters, url }): Sent => {
        const { size: _size, ...rest } = parameters;
        const route = decodeURIComponent(url.pathname.replace('/v5', ''));
        return Object.keys(rest).length > 0 ? [route, rest] : [route];
      }),
  };
}

/** Made up: one analysis of a sample with so many values, from which its name and parent are read. */
export function namedAnalysis(
  sampleName: string | null,
  sampleId: string | null,
  values = 1,
  overrides: RawRecord = {},
): RawRecord {
  return {
    batchId: `${sampleId ?? 'without-id'}-${sampleName ?? 'without-name'}`,
    sampleId,
    sampleName,
    analysisType: 'Rock Analysis',
    analyzedMaterialName: 'WHOLE ROCK',
    citationNum: 1,
    variables: Array.from({ length: values }, () => rawValue('MgO', 7)),
    ...overrides,
  };
}

/** Made up from a recorded listing: one analysis for each of its samples, with as many values. */
export function analysesOfListing(name: string): RawRecord[] {
  return recorded(name).data.flatMap((parent) =>
    samplesOf(parent).map(({ docCount, sampleId, sampleName }) =>
      namedAnalysis(String(sampleName), String(sampleId), Number(docCount), {
        rootParent: parent.rootParent,
      }),
    ),
  );
}

/** Made up: an entry of PetDB's lookup. */
export function lookupEntry(
  name: string,
  sampleId: string,
  docCount = 1,
  rootParent: string | null = null,
): RawRecord {
  return { name, docCount, sampleId, samples: [{ sampleName: name, rootParent }] };
}

/** Made up: entries of PetDB's lookup, each of a sample of its own, named `{prefix}0` and so on. */
export function lookupEntries(count: number, prefix: string): RawRecord[] {
  return Array.from({ length: count }, (_, index) =>
    lookupEntry(`${prefix}${index}`, hexId(index + 1)),
  );
}

/** Made up: a parent of the location listing whose samples are all at one place. */
export function locationEntry(
  rootParent: string,
  samples: readonly {
    readonly id?: string;
    readonly name: string | null;
    readonly position?: readonly [longitude: number, latitude: number] | null;
    readonly values?: number;
  }[],
): RawRecord {
  return {
    rootParent,
    samples: samples.map(({ id, name, position = [0, 0], values = 1 }) => ({
      docCount: values,
      sampleGeometry: position && { coordinates: position, type: 'point' },
      sampleId: id ?? null,
      sampleName: name,
    })),
  };
}
