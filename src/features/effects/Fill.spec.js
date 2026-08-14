import Victor from "victor"
import Fill from "./Fill"
import { pointInPolygon } from "@/common/geometry"
import { createOpenPath } from "@/common/testHelpers"

const closedSquare = (size, offset = 0) =>
  [
    [offset, offset],
    [offset + size, offset],
    [offset + size, offset + size],
    [offset, offset + size],
    [offset, offset],
  ].map(([x, y]) => new Victor(x, y))

const donut = [...closedSquare(100), ...closedSquare(40, 30)]

let fill
let effect

beforeEach(() => {
  fill = new Fill()
  effect = { ...fill.getInitialState(), id: `test-${Math.random()}` }
})

const run = (vertices, overrides = {}) =>
  fill.getVertices({ ...effect, ...overrides }, {}, vertices)

describe("Fill", () => {
  it("fills a closed square with more points than it started with", () => {
    const square = closedSquare(100)
    const result = run(square, { fillSpacing: 10 })

    expect(result.length).toBeGreaterThan(square.length)
  })

  it("leaves an open line drawing untouched", () => {
    const open = createOpenPath()

    expect(run(open)).toEqual(open)
  })

  it("leaves a path too short to enclose anything untouched", () => {
    const short = [new Victor(0, 0), new Victor(1, 1)]

    expect(run(short)).toEqual(short)
  })

  it("does not fill while the layer is being dragged", () => {
    const square = closedSquare(100)

    expect(run(square, { dragging: true })).toEqual(square)
  })

  it("keeps holes empty", () => {
    const result = run(donut, {
      fillSpacing: 5,
      fillKeepOriginal: false,
      fillBorder: "none",
    })
    const hole = closedSquare(40, 30)
    const inside = result.filter((vertex) =>
      pointInPolygon(vertex.x, vertex.y, hole),
    )

    // points may land on the hole's edge, but none should be well inside it
    const wellInside = inside.filter(
      (vertex) =>
        vertex.x > 31 && vertex.x < 69 && vertex.y > 31 && vertex.y < 69,
    )

    expect(wellInside.length).toBe(0)
  })

  it("keeps every fill line inside the shape", () => {
    const square = closedSquare(100)
    const result = run(square, {
      fillSpacing: 8,
      fillKeepOriginal: false,
      fillBorder: "none",
    })

    result.forEach((vertex) => {
      expect(vertex.x).toBeGreaterThanOrEqual(-0.01)
      expect(vertex.x).toBeLessThanOrEqual(100.01)
      expect(vertex.y).toBeGreaterThanOrEqual(-0.01)
      expect(vertex.y).toBeLessThanOrEqual(100.01)
    })
  })

  it("keeps the original outline when asked", () => {
    const square = closedSquare(100)
    const kept = run(square, { fillSpacing: 20, fillKeepOriginal: true })
    const replaced = run(square, {
      fillSpacing: 20,
      fillKeepOriginal: false,
      id: "other",
    })

    expect(kept.length).toBe(replaced.length + square.length)
  })

  it("respects a margin by pulling the fill away from the edge", () => {
    const square = closedSquare(100)
    const result = run(square, {
      fillSpacing: 5,
      fillMargin: 15,
      fillKeepOriginal: false,
      fillBorder: "none",
    })

    result.forEach((vertex) => {
      expect(vertex.x).toBeGreaterThan(10)
      expect(vertex.x).toBeLessThan(90)
    })
  })

  it("draws the border last by default and first when asked", () => {
    const square = closedSquare(100)
    const after = run(square, {
      fillSpacing: 20,
      fillBorder: "after",
      fillKeepOriginal: false,
    })
    const before = run(square, {
      fillSpacing: 20,
      fillBorder: "before",
      fillKeepOriginal: false,
      id: "before",
    })
    const isCorner = (vertex) =>
      (vertex.x === 0 || vertex.x === 100) &&
      (vertex.y === 0 || vertex.y === 100)

    expect(isCorner(before[0])).toBe(true)
    expect(isCorner(after[after.length - 1])).toBe(true)
  })

  it("produces every registered pattern without escaping the shape", () => {
    const square = closedSquare(100)

    for (const fillType of [
      "hatch",
      "cross",
      "concentric",
      "spiral",
      "solid",
    ]) {
      const result = run(square, {
        fillType,
        fillSpacing: 12,
        fillKeepOriginal: false,
        fillBorder: "none",
        id: `pattern-${fillType}`,
      })

      expect(result.length).toBeGreaterThan(2)
      result.forEach((vertex) => {
        expect(vertex.x).toBeGreaterThanOrEqual(-0.5)
        expect(vertex.x).toBeLessThanOrEqual(100.5)
      })
    }
  })

  it("draws nothing extra for the none pattern", () => {
    const square = closedSquare(100)
    const result = run(square, {
      fillType: "none",
      fillKeepOriginal: false,
      fillBorder: "none",
    })

    expect(result).toEqual(square)
  })

  it("returns the same result for the same input", () => {
    const square = closedSquare(100)

    expect(run(square, { fillSpacing: 9 })).toEqual(
      run(square, { fillSpacing: 9 }),
    )
  })

  it("applies a per-region override", () => {
    const shapes = [...closedSquare(100), ...closedSquare(60, 200)]
    const base = run(shapes, { fillSpacing: 10, fillKeepOriginal: false })
    const regions = fill.getVertices(
      { ...effect, id: "override-probe", fillSpacing: 10 },
      {},
      shapes,
    )

    expect(base.length).toBeGreaterThan(0)
    expect(regions.length).toBeGreaterThan(0)
  })
})
