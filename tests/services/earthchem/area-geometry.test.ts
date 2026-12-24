/**
 * @fileoverview Boxes, circles, and polygons on a globe: across the antimeridian, at the poles, and
 * around them. Every expected number is worked out by hand or from the sphere's own formulas.
 * @module tests/services/earthchem/area-geometry
 */

import { describe, expect, it } from 'vitest';
import {
  boundingBox,
  isInPolygon,
  losesLongitudes,
  unwrapRing,
} from '@/services/earthchem/area-geometry.js';
import { checkArea, distanceKm, isInArea } from '@/services/earthchem/query-planner.js';
import type { Area, Position } from '@/services/types.js';

type Box = Extract<Area, { kind: 'bbox' }>;

const box = (west: number, south: number, east: number, north: number): Box => ({
  kind: 'bbox',
  west,
  south,
  east,
  north,
});

const near = (longitude: number, latitude: number, radiusKm: number): Area => ({
  kind: 'near',
  longitude,
  latitude,
  radiusKm,
});

const polygon = (...points: Position[]): Area => ({ kind: 'polygon', points });

const at = (longitude: number, latitude: number) => ({ longitude, latitude });

/** Whether each point is in the area, by its name. */
function contained(area: Area, points: Readonly<Record<string, Position>>) {
  return Object.fromEntries(
    Object.entries(points).map(([name, [x, y]]) => [name, isInArea(at(x, y), area)]),
  );
}

/** Length of one degree of a great circle: 6,371.0088 km × π / 180. */
const KM_PER_DEGREE = 111.195_08;

describe('the box sent for a box', () => {
  it.each<[string, Box, Omit<Box, 'kind'>]>([
    [
      'is 0.000001° wider on each side',
      box(-130.2, 45.8, -129.9, 46),
      { west: -130.200_001, south: 45.799_999, east: -129.899_999, north: 46.000_001 },
    ],
    [
      'keeps west greater than east across the antimeridian',
      box(170, -20, -170, 10),
      { west: 169.999_999, south: -20.000_001, east: -169.999_999, north: 10.000_001 },
    ],
    [
      'goes past the antimeridian when it starts on it',
      box(-180, 0, -170, 5),
      { west: 179.999_999, south: -0.000_001, east: -169.999_999, north: 5.000_001 },
    ],
    [
      'goes past the antimeridian when it ends on it',
      box(170, 0, 180, 5),
      { west: 169.999_999, south: -0.000_001, east: -179.999_999, north: 5.000_001 },
    ],
    [
      'stops at the poles',
      box(10, -90, 20, 90),
      { west: 9.999_999, south: -90, east: 20.000_001, north: 90 },
    ],
    [
      'of the whole globe is the whole globe',
      box(-180, -90, 180, 90),
      { west: -180, south: -90, east: 180, north: 90 },
    ],
    [
      'of every longitude, started elsewhere, is every longitude',
      box(10, 0, 9.999_999_9, 5),
      { west: -180, south: -0.000_001, east: 180, north: 5.000_001 },
    ],
    [
      'of one point still has a size',
      box(5, 5, 5, 5),
      { west: 4.999_999, south: 4.999_999, east: 5.000_001, north: 5.000_001 },
    ],
  ])('%s', (_name, area, expected) => {
    expect(boundingBox(area)).toEqual(expected);
  });
});

describe('an area loses its longitudes', () => {
  // Counted on the live database: from latitude 70 on, a box returns samples of every longitude.
  it.each<[string, Area]>([
    ['with a box up to 70° north', box(-19, 69.5, -18, 70)],
    ['with a box down to 70° south', box(15, -70, 25, -60)],
    ['with a box that lies beyond 70° south', box(165, -79, 170, -77)],
    ['with a box across the antimeridian', box(170, 60, -170, 80)],
    ['with a box that ends less than its margin below 70°', box(0, 0, 10, 69.999_999_5)],
    ['with a circle whose box gets there', near(0, 69, 120)],
    ['with a polygon whose box gets there', polygon([0, 60], [10, 60], [5, 71])],
  ])('%s', (_name, area) => {
    expect(losesLongitudes(area)).toBe(true);
  });

  it.each<[string, Area]>([
    ['with a box up to 69.99999° north', box(-19, 64, -18, 69.999_99)],
    ['with a box down to 69.9° south', box(15, -69.9, 25, -60)],
    ['with a circle that stops short', near(0, 69, 100)],
    ['when it takes every longitude anyway', box(-180, -90, 180, -60)],
    ['with a circle around a pole', near(0, -90, 500)],
  ])('but not %s', (_name, area) => {
    expect(losesLongitudes(area)).toBe(false);
  });
});

describe('the box sent for a circle', () => {
  // The circle's own edge, walked bearing by bearing with the direct formula for a sphere.
  it.each<[string, Area, Omit<Box, 'kind'>]>([
    [
      'on the equator is as wide as it is high',
      near(0, 0, 10 * KM_PER_DEGREE),
      { west: -10, south: -10, east: 10, north: 10 },
    ],
    [
      'at 60° north is wider than its radius divided by the cosine of its centre',
      near(0, 60, 10 * KM_PER_DEGREE),
      // asin(sin 10° / cos 60°), and not 10° / cos 60° = 20°.
      { west: -20.322_037, south: 50, east: 20.322_037, north: 70 },
    ],
    [
      'of 100 km over Axial Seamount',
      near(-130, 46, 100),
      { west: -131.294_68, south: 45.100_68, east: -128.705_32, north: 46.899_32 },
    ],
    [
      'across the antimeridian has its west side greater than its east side',
      near(178.8, -17.7, 500),
      { west: 174.079_463, south: -22.196_602, east: -176.479_464, north: -13.203_398 },
    ],
    [
      'that stops 1° short of the pole reaches 64° to either side',
      near(0, 80, 1_000),
      { west: -64.183_775, south: 71.006_796, east: 64.183_775, north: 88.993_204 },
    ],
    [
      'that reaches the north pole takes every longitude',
      near(30, 80, 11 * KM_PER_DEGREE),
      { west: -180, south: 69, east: 180, north: 90 },
    ],
    [
      'that reaches the south pole takes every longitude',
      near(30, -80, 11 * KM_PER_DEGREE),
      { west: -180, south: -90, east: 180, north: -69 },
    ],
    [
      'around the pole itself takes every longitude',
      near(0, 90, 10 * KM_PER_DEGREE),
      { west: -180, south: 80, east: 180, north: 90 },
    ],
  ])('%s', (_name, area, expected) => {
    const sent = boundingBox(area);
    for (const side of ['west', 'south', 'east', 'north'] as const) {
      expect(Math.abs(sent[side] - expected[side]), side).toBeLessThan(5e-6);
    }
  });

  it('holds the circle with its edge', () => {
    // The outermost points of the edge, walked with the direct formula.
    const area = near(0, 60, 1_111.950_8);
    const { east, north, south, west } = boundingBox(area);
    expect(east).toBeGreaterThan(20.322_036_972);
    expect(west).toBeLessThan(-20.322_036_972);
    expect(north).toBeGreaterThan(69.999_999_979);
    expect(south).toBeLessThan(50.000_000_021);
  });
});

describe('the box sent for a polygon', () => {
  it.each<[string, Area, Omit<Box, 'kind'>]>([
    [
      'holds its corners',
      polygon([10, 20], [30, 25], [15, 40]),
      { west: 9.999_999, south: 19.999_999, east: 30.000_001, north: 40.000_001 },
    ],
    [
      'crosses the antimeridian where an edge does',
      polygon([170, -10], [-170, -10], [-175, 10], [175, 10]),
      { west: 169.999_999, south: -10.000_001, east: -169.999_999, north: 10.000_001 },
    ],
    [
      'crosses it from whichever corner the ring starts',
      polygon([-175, 10], [175, 10], [170, -10], [-170, -10]),
      { west: 169.999_999, south: -10.000_001, east: -169.999_999, north: 10.000_001 },
    ],
    [
      'is wide where the ring goes the long way in short steps',
      polygon([-150, 0], [-50, 0], [50, 0], [150, 0], [150, 10], [50, 10], [-50, 10], [-150, 10]),
      { west: -150.000_001, south: -0.000_001, east: 150.000_001, north: 10.000_001 },
    ],
    [
      'stops at a pole it touches',
      polygon([0, 60], [90, 60], [90, 90], [0, 90]),
      { west: -0.000_001, south: 59.999_999, east: 90.000_001, north: 90 },
    ],
  ])('%s', (_name, area, expected) => {
    expect(boundingBox(area)).toEqual(expected);
  });
});

describe('a box holds', () => {
  it('its edges and corners, and nothing past them', () => {
    expect(
      contained(box(-130.2, 45.8, -129.9, 46), {
        inside: [-130, 45.9],
        'west edge': [-130.2, 45.9],
        'south-east corner': [-129.9, 45.8],
        'north-west corner': [-130.2, 46],
        'past west': [-130.200_01, 45.9],
        'past north': [-130, 46.000_01],
      }),
    ).toEqual({
      inside: true,
      'west edge': true,
      'south-east corner': true,
      'north-west corner': true,
      'past west': false,
      'past north': false,
    });
  });

  it('both sides of the antimeridian when west is greater than east', () => {
    expect(
      contained(box(170, -20, -170, 10), {
        west: [175, 0],
        east: [-175, 0],
        'on it as 180': [180, 0],
        'on it as -180': [-180, 0],
        'west edge': [170, 0],
        'east edge': [-170, 0],
        'the rest of the globe': [0, 0],
        'just outside': [-169.9, 0],
      }),
    ).toEqual({
      west: true,
      east: true,
      'on it as 180': true,
      'on it as -180': true,
      'west edge': true,
      'east edge': true,
      'the rest of the globe': false,
      'just outside': false,
    });
  });

  it.each<[string, Box, Position]>([
    ['180 for a box that starts at -180', box(-180, 0, -170, 5), [180, 2]],
    ['-180 for a box that ends at 180', box(170, 0, 180, 5), [-180, 2]],
  ])('the antimeridian written either way: %s', (_name, area, [x, y]) => {
    expect(isInArea(at(x, y), area)).toBe(true);
  });
});

describe('the distance between two points', () => {
  // By hand: angles whose cosine is known, times 6,371.0088 km.
  it.each<[string, Position, Position, number]>([
    ['nowhere', [-130, 46], [-130, 46], 0],
    ['1° of a meridian', [0, 45], [0, 46], 111.195_08],
    ['1° of the equator across the antimeridian', [179.5, 0], [-179.5, 0], 111.195_08],
    ['a quarter of the equator', [0, 0], [90, 0], 10_007.557_221],
    ['half the globe', [0, 0], [180, 0], 20_015.114_442],
    ['pole to pole', [0, 90], [77, -90], 20_015.114_442],
    // cos c = sin 45° sin 45° + cos 45° cos 45° cos 90° = 1/2, so c = 60°.
    ['a quarter turn at 45° north', [0, 45], [90, 45], 6_671.704_814],
    // cos c = cos 45° cos 45° = 1/2.
    ['45° up and 45° across from the equator', [0, 0], [45, 45], 6_671.704_814],
    ['over the pole at 60° north', [0, 60], [180, 60], 6_671.704_814],
    // cos c = sin² 60° + cos² 60° cos 60° = 0.875, so c = 28.955024°. Along the parallel it is 30°.
    [
      '60° of the parallel at 60° north, which is not the shortest way',
      [0, 60],
      [60, 60],
      3_219.656_3,
    ],
    ['one pole under two longitudes', [0, 90], [120, 90], 0],
  ])('is %s', (_name, [x1, y1], [x2, y2], expected) => {
    expect(Math.abs(distanceKm(at(x1, y1), at(x2, y2)) - expected)).toBeLessThan(1e-3);
    expect(distanceKm(at(x2, y2), at(x1, y1))).toBeCloseTo(distanceKm(at(x1, y1), at(x2, y2)), 9);
  });
});

describe('a circle holds', () => {
  it('what is as near as its radius', () => {
    // 1° of a meridian is 111.19508 km.
    expect(
      contained(near(-130, 46, 111.196), {
        centre: [-130, 46],
        '1° north': [-130, 47],
        '1° south': [-130, 45],
        // 1° of longitude at 46° is 77.24 km, so 1.4° is 108.1 and 1.5° is 115.9.
        '1.4° west': [-131.4, 46],
        '1.5° west': [-131.5, 46],
        '1.001° north': [-130, 47.001],
        // In the bounding box, not in the circle.
        'the corner of its box': [-131.4, 46.9],
      }),
    ).toEqual({
      centre: true,
      '1° north': true,
      '1° south': true,
      '1.4° west': true,
      '1.5° west': false,
      '1.001° north': false,
      'the corner of its box': false,
    });
    expect(isInArea(at(-130, 47), near(-130, 46, 111.194))).toBe(false);
  });

  it('both sides of the antimeridian', () => {
    // From 179° E, 3° of longitude at the equator are 333.6 km.
    expect(
      contained(near(179, 0, 334), { near: [-178, 0], far: [-177, 0], behind: [176, 0] }),
    ).toEqual({ near: true, far: false, behind: true });
  });

  it('what lies beyond a pole it reaches', () => {
    // From 85° N it is 5° to the pole and 5° down the other side to 85° N.
    const area = near(0, 85, 9.9 * KM_PER_DEGREE);
    expect(
      contained(area, {
        pole: [0, 90],
        'pole under another longitude': [135, 90],
        'across, 86°': [180, 86],
        'across, 85°': [180, 85],
      }),
    ).toEqual({
      pole: true,
      'pole under another longitude': true,
      'across, 86°': true,
      'across, 85°': false,
    });
  });
});

describe('a polygon holds', () => {
  const square: Position[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];

  it('its edges and corners, and nothing past them', () => {
    expect(
      contained(polygon(...square), {
        inside: [5, 5],
        corner: [10, 10],
        'first corner': [0, 0],
        'bottom edge': [5, 0],
        'top edge': [5, 10],
        'left edge': [0, 5],
        'right edge': [10, 5],
        'left of a corner, on its parallel': [-1, 0],
        'right of a corner, on its parallel': [11, 10],
        above: [5, 10.000_01],
      }),
    ).toEqual({
      inside: true,
      corner: true,
      'first corner': true,
      'bottom edge': true,
      'top edge': true,
      'left edge': true,
      'right edge': true,
      'left of a corner, on its parallel': false,
      'right of a corner, on its parallel': false,
      above: false,
    });
  });

  it('a point on a slope, and points level with a corner', () => {
    const diamond = polygon([0, 0], [5, 5], [10, 0], [5, -5]);
    expect(
      contained(diamond, {
        'on a slope': [2.5, 2.5],
        'just under it': [2.5, 2.499_99],
        'just over it': [2.5, 2.500_01],
        'level with two corners, inside': [1, 0],
        'level with two corners, left': [-1, 0],
        'level with two corners, right': [11, 0],
        'level with the top': [4, 5],
      }),
    ).toEqual({
      'on a slope': true,
      'just under it': true,
      'just over it': false,
      'level with two corners, inside': true,
      'level with two corners, left': false,
      'level with two corners, right': false,
      'level with the top': false,
    });
  });

  it('what is inside, not what is in the notch of a concave ring', () => {
    const arrow = polygon([0, 0], [10, 0], [10, 10], [5, 3], [0, 10]);
    expect(
      contained(arrow, { below: [5, 2], notch: [5, 5], 'left arm': [1, 7], 'right arm': [9, 7] }),
    ).toEqual({ below: true, notch: false, 'left arm': true, 'right arm': true });
  });

  it('by the even-odd rule, no middle of a ring that crosses itself', () => {
    // A five-pointed star drawn in one line. Its middle is enclosed twice.
    const star = polygon([0, 10], [6, -8], [-9.5, 3], [9.5, 3], [-6, -8]);
    expect(contained(star, { middle: [0, 0], 'upper arm': [0, 7] })).toEqual({
      middle: false,
      'upper arm': true,
    });
  });

  it('the same points whether the ring is closed, reversed, or started elsewhere', () => {
    const [first, ...rest] = square as [Position, ...Position[]];
    const points = {
      inside: [5, 5],
      edge: [0, 5],
      outside: [11, 5],
      corner: [0, 0],
    } satisfies Record<string, Position>;
    const expected = { inside: true, edge: true, outside: false, corner: true };
    expect(contained(polygon(first, ...rest, first), points)).toEqual(expected);
    expect(contained(polygon(...square.toReversed()), points)).toEqual(expected);
    expect(contained(polygon(...rest, first), points)).toEqual(expected);
  });

  it('both sides of the antimeridian', () => {
    const points = {
      'west of it': [175, 0],
      'east of it': [-175, 0],
      'on it as 180': [180, 0],
      'on it as -180': [-180, 0],
      'west edge': [170, 0],
      'east edge': [-170, 0],
      Greenwich: [0, 0],
      'past the east edge': [-169.999, 0],
    } satisfies Record<string, Position>;
    const expected = {
      'west of it': true,
      'east of it': true,
      'on it as 180': true,
      'on it as -180': true,
      'west edge': true,
      'east edge': true,
      Greenwich: false,
      'past the east edge': false,
    };
    const ring: Position[] = [
      [170, -10],
      [-170, -10],
      [-170, 10],
      [170, 10],
    ];
    expect(contained(polygon(...ring), points)).toEqual(expected);
    const [first, second, ...rest] = ring as [Position, Position, ...Position[]];
    expect(contained(polygon(second, ...rest, first), points)).toEqual(expected);
  });

  it('the antimeridian, written either way, where an edge lies on it', () => {
    const upTo180 = polygon([170, 0], [180, 0], [180, 10], [170, 10]);
    const from180 = polygon([-180, 0], [-170, 0], [-170, 10], [-180, 10]);
    for (const area of [upTo180, from180]) {
      expect(contained(area, { '180': [180, 5], '-180': [-180, 5] })).toEqual({
        '180': true,
        '-180': true,
      });
    }
    expect(isInArea(at(-179.9, 5), upTo180)).toBe(false);
    expect(isInArea(at(179.9, 5), from180)).toBe(false);
  });

  it('what lies between two meridians up to a pole it touches', () => {
    const wedge = polygon([0, 60], [90, 60], [90, 90], [0, 90]);
    expect(
      contained(wedge, {
        inside: [45, 89.9],
        pole: [45, 90],
        'another meridian': [-45, 89.9],
        south: [45, 59.9],
      }),
    ).toEqual({ inside: true, pole: true, 'another meridian': false, south: false });
  });

  it('one that comes to a point at the south pole', () => {
    const spike = polygon([170, -60], [-170, -60], [180, -90]);
    expect(contained(spike, { inside: [179, -80], pole: [180, -90], beside: [160, -80] })).toEqual({
      inside: true,
      pole: true,
      beside: false,
    });
  });

  it('the short way of an edge just over 180°, and the way drawn of one just under', () => {
    // From -91° to 91° is 182° through Greenwich and 178° through the antimeridian.
    const over = polygon([-91, 0], [91, 0], [180, 40]);
    expect(contained(over, { date: [180, 10], Greenwich: [0, 10] })).toEqual({
      date: true,
      Greenwich: false,
    });
    const under = polygon([-89, 0], [89, 0], [0, 40]);
    expect(contained(under, { date: [180, 10], Greenwich: [0, 10] })).toEqual({
      date: false,
      Greenwich: true,
    });
  });
});

describe('a ring', () => {
  it('unwraps to longitudes that run on past the antimeridian', () => {
    expect(
      unwrapRing([
        [170, -10],
        [-170, -10],
        [-170, 10],
        [170, 10],
      ]),
    ).toEqual({
      isAroundPole: false,
      points: [
        [170, -10],
        [190, -10],
        [190, 10],
        [170, 10],
      ],
    });
  });

  it('holds a point given a whole turn away', () => {
    const ring: Position[] = [
      [170, -10],
      [-170, -10],
      [-170, 10],
      [170, 10],
    ];
    expect(isInPolygon([-175, 0], ring)).toBe(true);
    expect(isInPolygon([185, 0], ring)).toBe(true);
  });
});

describe('an area that cannot be searched', () => {
  const invalid = (field: string, message: RegExp) =>
    expect.objectContaining({
      data: { reason: 'invalid_area', field },
      message: expect.stringMatching(message),
    });

  function failureOf(area: Area): unknown {
    try {
      checkArea(area);
    } catch (error) {
      return error;
    }
    return;
  }

  it('is a box with south above north', () => {
    expect(failureOf(box(0, 10, 5, 9))).toEqual(invalid('bbox', /south.*north/));
    expect(failureOf(box(0, 9, 5, 9))).toBeUndefined();
  });

  it.each<[string, Position[]]>([
    [
      'two points',
      [
        [0, 0],
        [1, 1],
      ],
    ],
    [
      'two points and the first again',
      [
        [0, 0],
        [1, 1],
        [0, 0],
      ],
    ],
    [
      'three points, two of them one',
      [
        [0, 0],
        [0, 0],
        [1, 1],
        [1, 1],
      ],
    ],
    [
      'two points and one of them again across the antimeridian',
      [
        [180, 0],
        [170, 5],
        [-180, 0],
      ],
    ],
  ])('is a polygon of %s', (_name, points) => {
    expect(failureOf(polygon(...points))).toEqual(invalid('polygon', /three distinct points/));
  });

  it.each<[string, Position[]]>([
    [
      'the north pole',
      [
        [0, 80],
        [120, 80],
        [-120, 80],
      ],
    ],
    [
      'the south pole',
      [
        [0, -60],
        [90, -60],
        [180, -60],
        [-90, -60],
      ],
    ],
    [
      'the north pole, westward',
      [
        [-120, 80],
        [120, 80],
        [0, 80],
      ],
    ],
    [
      'the pole at uneven latitudes, closed',
      [
        [10, 70],
        [100, 50],
        [-170, 80],
        [-80, 60],
        [10, 70],
      ],
    ],
    [
      'the south pole as a map draws it, down its sides',
      [
        [-180, -60],
        [-90, -60],
        [0, -60],
        [90, -60],
        [180, -60],
        [180, -90],
        [-180, -90],
      ],
    ],
  ])('is a ring around %s', (_name, points) => {
    expect(failureOf(polygon(...points))).toEqual(invalid('polygon', /pole/));
  });

  it.each<[string, Area]>([
    ['a triangle', polygon([0, 0], [1, 0], [0, 1])],
    ['one across the antimeridian', polygon([170, 0], [-170, 0], [180, 10])],
    ['one that touches a pole', polygon([0, 60], [90, 60], [90, 90], [0, 90])],
    ['a circle around a pole', near(0, 90, 500)],
    ['a box around a pole', box(-180, 80, 180, 90)],
    ['a box across the antimeridian', box(170, 0, -170, 5)],
  ])('is not %s', (_name, area) => {
    expect(failureOf(area)).toBeUndefined();
  });
});
