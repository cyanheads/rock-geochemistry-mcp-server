/**
 * @fileoverview The geometry behind the area filters: bounding boxes, and polygons that may cross the
 * antimeridian. Coordinates are decimal degrees. An unwrapped longitude runs on past 180 or -180, so
 * that a shape across the antimeridian stays in one piece. Pure.
 * @module services/earthchem/area-geometry
 */

import type { Area, Position } from '../types.js';
import type { BoundingBox } from './earthchem-parameters.js';

/** Mean radius of the Earth. */
export const EARTH_RADIUS_KM = 6_371.0088;

const DEGREES_PER_RADIAN = 180 / Math.PI;

/**
 * Added to each side of a box, about 0.1 m on the ground. An area includes its edges, and the API
 * leaves out a point that lies exactly on a box's western or southern one.
 */
const BOX_MARGIN_DEG = 1e-6;

/** Decimals that keep the margin and drop the noise of binary arithmetic. */
const BOX_DECIMALS = 6;

/** From this latitude on, north and south, the API ignores the longitudes of a box. */
const POLAR_LATITUDE = 70;

/** How far from an edge a point still counts as on it, about 0.1 mm. */
const ON_EDGE_DEG = 1e-9;

/** A polygon's points with each edge joining its two the shorter way round. */
interface UnwrappedRing {
  /** True for a ring that comes back to its start a whole turn away, as one around a pole does. */
  readonly isAroundPole: boolean;
  /** Longitudes are unwrapped. */
  readonly points: readonly Position[];
}

/** The turn to add when an edge that spans more than 180 degrees is taken the other way. */
function turnBetween(from: number, to: number): number {
  const span = to - from;
  if (span > 180) return -1;
  return span < -180 ? 1 : 0;
}

/** Unwraps a ring, closed or not. */
export function unwrapRing(ring: readonly Position[]): UnwrappedRing {
  // The turn on the way to each point. The first point is reached from the last, closing the ring.
  const steps = ring.map((to, index) => turnBetween((ring.at(index - 1) ?? to)[0], to[0]));
  const [closing = 0] = steps;
  let turns = -closing;
  const points = ring.map(([longitude, latitude], index): Position => {
    turns += steps[index] ?? 0;
    return [longitude + 360 * turns, latitude];
  });
  return { isAroundPole: turns + closing !== 0, points };
}

function isOnEdge([x, y]: Position, [x1, y1]: Position, [x2, y2]: Position): boolean {
  // A point this far outside the edge's own box is not on it. That settles nearly every edge.
  const margin = 2 * ON_EDGE_DEG;
  if (x < Math.min(x1, x2) - margin || x > Math.max(x1, x2) + margin) return false;
  if (y < Math.min(y1, y2) - margin || y > Math.max(y1, y2) + margin) return false;
  const [dx, dy] = [x2 - x1, y2 - y1];
  const squaredLength = dx * dx + dy * dy;
  const along = squaredLength === 0 ? 0 : ((x - x1) * dx + (y - y1) * dy) / squaredLength;
  const nearest = Math.min(1, Math.max(0, along));
  return Math.hypot(x1 + nearest * dx - x, y1 + nearest * dy - y) <= ON_EDGE_DEG;
}

/** The even-odd rule, edges included. */
function isInside(point: Position, ring: readonly Position[]): boolean {
  const [x, y] = point;
  let isIn = false;
  for (const [index, to] of ring.entries()) {
    const from = ring.at(index - 1) ?? to;
    if (isOnEdge(point, from, to)) return true;
    const [x1, y1] = from;
    const [x2, y2] = to;
    if (y1 > y !== y2 > y && x < x1 + ((y - y1) / (y2 - y1)) * (x2 - x1)) isIn = !isIn;
  }
  return isIn;
}

function longitudeRange(points: readonly Position[]) {
  const longitudes = points.map(([longitude]) => longitude);
  return { west: Math.min(...longitudes), east: Math.max(...longitudes) };
}

/** A ring unwrapped, and its westernmost and easternmost longitudes. */
type RingShape = Pick<UnwrappedRing, 'points'> & ReturnType<typeof longitudeRange>;

const shapes = new WeakMap<readonly Position[], RingShape>();

/** The shape of a ring. Built once for each, since a call asks one ring about thousands of points. */
function shapeOf(ring: readonly Position[]): RingShape {
  const known = shapes.get(ring);
  if (known) return known;
  const { points } = unwrapRing(ring);
  const shape = { points, ...longitudeRange(points) };
  shapes.set(ring, shape);
  return shape;
}

/** Whether a point is in a polygon, edges included, by the even-odd rule. */
export function isInPolygon([longitude, latitude]: Position, ring: readonly Position[]): boolean {
  const { east, points, west } = shapeOf(ring);
  // The point is tried at each turn where the unwrapped ring could hold it.
  let turn = Math.ceil((west - ON_EDGE_DEG - longitude) / 360);
  for (; longitude + 360 * turn <= east + ON_EDGE_DEG; turn++) {
    if (isInside([longitude + 360 * turn, latitude], points)) return true;
  }
  return false;
}

/** The area's edges, `east` unwrapped so that it is never less than `west`. */
function edgesOf(area: Area): BoundingBox {
  switch (area.kind) {
    case 'bbox': {
      const { east, north, south, west } = area;
      return { west, south, north, east: west > east ? east + 360 : east };
    }
    case 'near': {
      const { latitude, longitude, radiusKm } = area;
      const radius = radiusKm / EARTH_RADIUS_KM;
      const south = latitude - radius * DEGREES_PER_RADIAN;
      const north = latitude + radius * DEGREES_PER_RADIAN;
      if (south <= -90 || north >= 90) return { west: -180, south, east: 180, north };
      // The circle is widest poleward of its centre, where the meridians are closer together.
      const halfWidth =
        Math.asin(Math.sin(radius) / Math.cos(latitude / DEGREES_PER_RADIAN)) * DEGREES_PER_RADIAN;
      return { west: longitude - halfWidth, south, east: longitude + halfWidth, north };
    }
    case 'polygon': {
      const latitudes = area.points.map(([, latitude]) => latitude);
      const { points } = unwrapRing(area.points);
      return {
        ...longitudeRange(points),
        south: Math.min(...latitudes),
        north: Math.max(...latitudes),
      };
    }
    default:
      return area satisfies never;
  }
}

function wrapLongitude(longitude: number): number {
  if (longitude > 180) return longitude - 360;
  return longitude < -180 ? longitude + 360 : longitude;
}

/** The box to request for an area. It holds the whole area, edges included. */
export function boundingBox(area: Area): BoundingBox {
  const edges = edgesOf(area);
  const west = edges.west - BOX_MARGIN_DEG;
  const east = edges.east + BOX_MARGIN_DEG;
  const isWholeCircle = east - west >= 360;
  const round = (degrees: number) => Number(degrees.toFixed(BOX_DECIMALS));
  return {
    west: isWholeCircle ? -180 : round(wrapLongitude(west)),
    south: round(Math.max(-90, edges.south - BOX_MARGIN_DEG)),
    east: isWholeCircle ? 180 : round(wrapLongitude(east)),
    north: round(Math.min(90, edges.north + BOX_MARGIN_DEG)),
  };
}

/**
 * Whether the API ignores the longitudes of an area's box. It does so for the whole box as soon as
 * an edge touches latitude 70, and then returns and counts samples all around the globe.
 */
export function losesLongitudes(area: Area): boolean {
  const { east, north, south, west } = boundingBox(area);
  const takesEveryLongitude = west === -180 && east === 180;
  return !takesEveryLongitude && (north >= POLAR_LATITUDE || south <= -POLAR_LATITUDE);
}
