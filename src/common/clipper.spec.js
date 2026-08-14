import Victor from "victor"
import {
  clipLinesToRegion,
  makeRegion,
  offsetRegion,
  path64ToVertices,
  regionArea,
  regionContains,
  ringsToRegions,
  verticesToPath64,
} from "./clipper"
import { pointInPolygon } from "./geometry"

const ring = (points) => points.map(([x, y]) => new Victor(x, y))

const square = (size, offset = 0) =>
  ring([
    [offset, offset],
    [offset + size, offset],
    [offset + size, offset + size],
    [offset, offset + size],
  ])

// a square wound the other way, which is how a hole is expressed
const hole = (size, offset = 0) => [...square(size, offset)].reverse()

describe("verticesToPath64 / path64ToVertices", () => {
  it("round trips vertices within clipper precision", () => {
    const original = square(50)
    const result = path64ToVertices(verticesToPath64(original))

    expect(result.length).toBe(original.length)
    result.forEach((vertex, i) => {
      expect(Math.abs(vertex.x - original[i].x)).toBeLessThan(0.001)
      expect(Math.abs(vertex.y - original[i].y)).toBeLessThan(0.001)
    })
  })
})

describe("ringsToRegions", () => {
  it("builds a single region from one ring", () => {
    const regions = ringsToRegions([square(50)])

    expect(regions.length).toBe(1)
    expect(regions[0].holes.length).toBe(0)
    expect(regionArea(regions[0])).toBeCloseTo(2500, 1)
  })

  it("keeps a hole in a donut", () => {
    const regions = ringsToRegions([square(50), hole(20, 15)])

    expect(regions.length).toBe(1)
    expect(regions[0].holes.length).toBe(1)
    expect(regionArea(regions[0])).toBeCloseTo(2500 - 400, 1)
  })

  it("separates disjoint shapes into separate regions", () => {
    const regions = ringsToRegions([square(50), square(30, 100)])

    expect(regions.length).toBe(2)
    expect(regionArea(regions[0])).toBeCloseTo(2500, 1)
    expect(regionArea(regions[1])).toBeCloseTo(900, 1)
  })
})

describe("regionContains", () => {
  const donut = ringsToRegions([square(50), hole(20, 15)])[0]

  it("is true inside the ring", () => {
    expect(regionContains(donut, 5, 5)).toBe(true)
  })

  it("is false inside the hole", () => {
    expect(regionContains(donut, 25, 25)).toBe(false)
  })

  it("is false outside the shape", () => {
    expect(regionContains(donut, 100, 100)).toBe(false)
  })
})

describe("clipLinesToRegion", () => {
  it("clips a line to the inside of a square", () => {
    const region = makeRegion(square(50))
    const line = ring([
      [-25, 25],
      [75, 25],
    ])
    const fragments = clipLinesToRegion([line], region)

    expect(fragments.length).toBe(1)

    const [start, end] = [
      fragments[0][0],
      fragments[0][fragments[0].length - 1],
    ]

    expect(Math.abs(end.x - start.x)).toBeCloseTo(50, 1)
  })

  it("leaves a hole empty", () => {
    const region = ringsToRegions([square(50), hole(20, 15)])[0]
    const line = ring([
      [-25, 25],
      [75, 25],
    ])
    const fragments = clipLinesToRegion([line], region)

    expect(fragments.length).toBe(2)

    // fragment ends sit exactly on the hole boundary, so the interior of each
    // fragment is what must stay clear of the hole
    fragments.forEach((fragment) => {
      const start = fragment[0]
      const end = fragment[fragment.length - 1]
      const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }

      expect(pointInPolygon(midpoint.x, midpoint.y, region.holes[0])).toBe(
        false,
      )
    })
  })

  it("carries lane tags through per-line clipping", () => {
    const region = makeRegion(square(50))
    const first = ring([
      [-25, 10],
      [75, 10],
    ])
    const second = ring([
      [-25, 30],
      [75, 30],
    ])

    first.lane = 3
    second.lane = 7

    const lanes = clipLinesToRegion([first, second], region).map((f) => f.lane)

    expect(lanes.sort()).toEqual([3, 7])
  })

  it("assigns lanes from geometry when batching", () => {
    const region = makeRegion(square(50))
    const lines = [10, 20, 30].map((y) =>
      ring([
        [-25, y],
        [75, y],
      ]),
    )
    const fragments = clipLinesToRegion(lines, region, {
      laneFor: (fragment) => Math.round(fragment[0].y / 10),
    })

    expect(fragments.map((f) => f.lane).sort()).toEqual([1, 2, 3])
  })
})

describe("offsetRegion", () => {
  it("shrinks a square by the given distance", () => {
    const regions = offsetRegion(makeRegion(square(100)), -10)

    expect(regions.length).toBe(1)
    expect(regionArea(regions[0])).toBeCloseTo(6400, 0)
  })

  it("returns nothing when the region is consumed", () => {
    expect(offsetRegion(makeRegion(square(100)), -60).length).toBe(0)
  })

  it("splits a shape that a shrink pinches in two", () => {
    const dumbbell = ring([
      [0, 0],
      [100, 0],
      [100, 40],
      [140, 40],
      [140, 0],
      [240, 0],
      [240, 100],
      [140, 100],
      [140, 60],
      [100, 60],
      [100, 100],
      [0, 100],
    ])
    const regions = offsetRegion(makeRegion(dumbbell), -30)

    expect(regions.length).toBe(2)
  })

  it("grows the hole of a donut as the outer ring shrinks", () => {
    const donut = ringsToRegions([square(100), hole(50, 25)])[0]
    const regions = offsetRegion(donut, -10)

    expect(regions.length).toBe(1)
    expect(regions[0].holes.length).toBe(1)
    expect(regionArea(regions[0])).toBeLessThan(regionArea(donut))
  })
})
