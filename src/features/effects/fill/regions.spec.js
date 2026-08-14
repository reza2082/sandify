import Victor from "victor"
import { deriveRegions, extractLoops, regionId, regionLabel } from "./regions"
import { findBounds } from "@/common/geometry"
import {
  createFigure8,
  createOpenPath,
  createSquare,
} from "@/common/testHelpers"

const ring = (points) => points.map(([x, y]) => new Victor(x, y))

const closedSquare = (size, offset = 0) =>
  ring([
    [offset, offset],
    [offset + size, offset],
    [offset + size, offset + size],
    [offset, offset + size],
    [offset, offset],
  ])

describe("extractLoops", () => {
  it("finds one loop in a closed square", () => {
    expect(extractLoops(closedSquare(50), 0.01).length).toBe(1)
  })

  it("finds two loops in a figure 8", () => {
    expect(extractLoops(createFigure8(30), 0.5).length).toBe(2)
  })

  it("discards a retraced spur and its vertices", () => {
    const spur = [
      ...closedSquare(50),
      new Victor(100, 0),
      new Victor(150, 0),
      new Victor(100, 0),
    ]
    const loops = extractLoops(spur, 0.01)

    expect(loops.length).toBe(1)
    loops[0].forEach((vertex) => expect(vertex.x).toBeLessThanOrEqual(50))
  })

  it("finds nothing in an open path", () => {
    expect(extractLoops(createOpenPath(), 0.01).length).toBe(0)
  })
})

describe("deriveRegions", () => {
  it("derives a single region from a square", () => {
    const regions = deriveRegions(closedSquare(50))

    expect(regions.length).toBe(1)
    expect(regions[0].area).toBeCloseTo(2500, 0)
    expect(regions[0].holes.length).toBe(0)
  })

  it("keeps the hole of a donut empty", () => {
    const donut = [...closedSquare(50), ...closedSquare(20, 15)]
    const regions = deriveRegions(donut)

    expect(regions.length).toBe(1)
    expect(regions[0].holes.length).toBe(1)
    expect(regions[0].area).toBeCloseTo(2500 - 400, 0)
  })

  it("returns regions largest first", () => {
    const shapes = [...closedSquare(20, 100), ...closedSquare(50)]
    const regions = deriveRegions(shapes)

    expect(regions.length).toBe(2)
    expect(regions[0].area).toBeGreaterThan(regions[1].area)
  })

  it("drops slivers below the minimum area fraction", () => {
    const shapes = [...closedSquare(100), ...closedSquare(0.5, 200)]
    const regions = deriveRegions(shapes)

    expect(regions.length).toBe(1)
  })

  it("returns nothing for an open line drawing", () => {
    expect(deriveRegions(createOpenPath()).length).toBe(0)
  })

  it("returns nothing for a path too short to enclose anything", () => {
    expect(deriveRegions([new Victor(0, 0), new Victor(1, 1)]).length).toBe(0)
  })

  it("measures elongation for a long thin region", () => {
    const bar = ring([
      [0, 0],
      [100, 0],
      [100, 10],
      [0, 10],
      [0, 0],
    ])

    expect(deriveRegions(bar)[0].elongation).toBeGreaterThan(3)
  })

  it("measures a square as more circular than a thin bar", () => {
    const square = deriveRegions(closedSquare(50))[0]
    const bar = deriveRegions(
      ring([
        [0, 0],
        [100, 0],
        [100, 10],
        [0, 10],
        [0, 0],
      ]),
    )[0]

    expect(square.circularity).toBeGreaterThan(bar.circularity)
  })
})

describe("regionId", () => {
  const idsFor = (vertices) => {
    const regions = deriveRegions(vertices)
    const bounds = findBounds(vertices)
    const total = regions.reduce((sum, region) => sum + region.area, 0)

    return regions.map((region) => regionId(region, bounds, total))
  }

  it("is unchanged when the artwork is scaled", () => {
    const shapes = [...closedSquare(50), ...closedSquare(20, 100)]
    const scaled = shapes.map(
      (vertex) => new Victor(vertex.x * 3, vertex.y * 3),
    )

    expect(idsFor(scaled)).toEqual(idsFor(shapes))
  })

  it("is unchanged when the artwork is moved", () => {
    const shapes = [...closedSquare(50), ...closedSquare(20, 100)]
    const moved = shapes.map(
      (vertex) => new Victor(vertex.x + 40, vertex.y - 15),
    )

    expect(idsFor(moved)).toEqual(idsFor(shapes))
  })

  it("differs between different regions", () => {
    const ids = idsFor([...closedSquare(50), ...closedSquare(20, 100)])

    expect(new Set(ids).size).toBe(2)
  })
})

describe("regionLabel", () => {
  it("describes size and position", () => {
    const vertices = [...closedSquare(50), ...closedSquare(10, 100)]
    const regions = deriveRegions(vertices)
    const bounds = findBounds(vertices)
    const total = regions.reduce((sum, region) => sum + region.area, 0)

    expect(regionLabel(regions[0], bounds, total)).toContain("large")
    expect(regionLabel(regions[1], bounds, total)).toContain("small")
  })
})

describe("deriveRegions on shape vertices", () => {
  it("treats a closed square shape as fillable", () => {
    expect(deriveRegions(createSquare(40)).length).toBe(1)
  })
})
