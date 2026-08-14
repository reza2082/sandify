import Victor from "victor"
import {
  makeRegion,
  offsetRegion,
  path64ToVertices,
  regionArea,
  regionContains,
  ringsToRegions,
  verticesToPath64,
} from "./clipper"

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
