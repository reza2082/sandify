import Victor from "victor"
import { getPattern, patternNames, patterns } from "./patterns"
import { finishStrokes } from "./strokes"
import { makeRegion, ringsToRegions } from "@/common/clipper"
import { pointInPolygon } from "@/common/geometry"

const ring = (points) => points.map(([x, y]) => new Victor(x, y))

const square = (size, offset = 0) =>
  ring([
    [offset, offset],
    [offset + size, offset],
    [offset + size, offset + size],
    [offset, offset + size],
  ])

const hole = (size, offset = 0) => [...square(size, offset)].reverse()

const generate = (name, overrides = {}) =>
  getPattern(name).generate({
    region: makeRegion(square(100)),
    spacing: 10,
    angle: 0,
    settings: {},
    seed: 1,
    ...overrides,
  })

const drawable = patternNames.filter((name) => name !== "none")

describe("every pattern", () => {
  it.each(drawable)("%s produces strokes inside the shape", (name) => {
    const strokes = generate(name)

    expect(strokes.length).toBeGreaterThan(0)

    strokes.forEach((stroke) => {
      expect(stroke.points.length).toBeGreaterThanOrEqual(2)
      stroke.points.forEach((point) => {
        expect(point.x).toBeGreaterThanOrEqual(-0.5)
        expect(point.x).toBeLessThanOrEqual(100.5)
        expect(point.y).toBeGreaterThanOrEqual(-0.5)
        expect(point.y).toBeLessThanOrEqual(100.5)
      })
    })
  })

  it.each(drawable)("%s leaves a hole empty", (name) => {
    const donut = ringsToRegions([square(100), hole(40, 30)])[0]
    const strokes = generate(name, { region: donut })

    strokes.forEach((stroke) => {
      stroke.points.forEach((point) => {
        // points may land on the hole's edge; well inside it is the failure
        const wellInside =
          point.x > 32 && point.x < 68 && point.y > 32 && point.y < 68

        expect(
          wellInside && pointInPolygon(point.x, point.y, donut.holes[0]),
        ).toBe(false)
      })
    })
  })

  it.each(drawable)("%s repeats exactly for the same seed", (name) => {
    const first = generate(name)
    const second = generate(name)

    expect(first.length).toBe(second.length)
    expect(first[0].points[0].x).toBeCloseTo(second[0].points[0].x, 9)
  })

  it("declares whether it draws its own outline", () => {
    expect(patterns.concentric.tracesBoundary).toBe(true)
    expect(patterns.spiral.tracesBoundary).toBe(true)
    expect(patterns.hatch.tracesBoundary).toBe(false)
  })

  it("falls back to hatch for an unknown name", () => {
    expect(getPattern("nonsense")).toBe(patterns.hatch)
  })

  it("draws nothing for none", () => {
    expect(generate("none").length).toBe(0)
  })
})

describe("hatch", () => {
  it("lays one row per spacing across the shape", () => {
    const lanes = new Set(generate("hatch").map((stroke) => stroke.lane))

    // a 100 unit square at spacing 10 holds about ten rows
    expect(lanes.size).toBeGreaterThanOrEqual(9)
    expect(lanes.size).toBeLessThanOrEqual(12)
  })

  it("runs its rows along the given angle", () => {
    const strokes = generate("hatch", { angle: 90 })

    strokes.forEach((stroke) => {
      const start = stroke.points[0]
      const end = stroke.points[stroke.points.length - 1]

      expect(Math.abs(end.x - start.x)).toBeLessThan(0.01)
    })
  })

  it("draws its rows back and forth", () => {
    const strokes = generate("hatch")
    const directions = strokes.map((stroke) =>
      Math.sign(stroke.points[stroke.points.length - 1].x - stroke.points[0].x),
    )

    // consecutive rows alternate, so no two neighbours share a direction
    for (let i = 1; i < directions.length; i++) {
      expect(directions[i]).toBe(-directions[i - 1])
    }
  })
})

describe("cross", () => {
  it("lays two families that never share a row", () => {
    const strokes = generate("cross")
    const lanes = strokes.map((stroke) => stroke.lane)
    const families = new Set(lanes.map((lane) => (lane >= 1 << 20 ? 1 : 0)))

    expect(families.size).toBe(2)
  })
})

describe("concentric", () => {
  it("steps inward until the shape is used up", () => {
    const strokes = generate("concentric", { spacing: 20 })

    expect(strokes.length).toBeGreaterThanOrEqual(2)
    strokes.forEach((stroke) => expect(stroke.closed).toBe(true))
  })
})

describe("spiral", () => {
  it("draws a convex shape as a single unbroken stroke", () => {
    const strokes = generate("spiral", { spacing: 15 })

    expect(strokes.length).toBe(1)
    expect(strokes[0].closed).toBe(false)
    expect(strokes[0].points.length).toBeGreaterThan(20)
  })

  it("starts a second spiral where a shape pinches in two", () => {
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
    const strokes = generate("spiral", {
      region: makeRegion(dumbbell),
      spacing: 15,
    })

    expect(strokes.length).toBeGreaterThan(1)
  })
})

describe("finishStrokes", () => {
  const strokes = () => [
    {
      points: ring([
        [0, 0],
        [50, 0],
      ]),
      lane: 0,
      closed: false,
    },
    {
      points: ring([
        [0, 10],
        [0.2, 10],
      ]),
      lane: 1,
      closed: false,
    },
  ]

  it("drops crumbs too short to read as a line", () => {
    expect(finishStrokes(strokes(), { spacing: 10 }).length).toBe(1)
  })

  it("roughens a line when asked, keeping it inside the shape", () => {
    const region = makeRegion(square(100))
    const straight = [
      {
        points: ring([
          [5, 50],
          [95, 50],
        ]),
        lane: 0,
        closed: false,
      },
    ]
    const wobbled = finishStrokes(straight, {
      spacing: 10,
      wobble: 1,
      seed: 3,
      region,
    })
    const ys = wobbled.flatMap((stroke) =>
      stroke.points.map((point) => point.y),
    )

    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0)
    ys.forEach((y) => expect(y).toBeLessThanOrEqual(100))
  })

  it("smooths a line into more points than it started with", () => {
    const angular = [
      {
        points: ring([
          [0, 0],
          [50, 40],
          [100, 0],
        ]),
        lane: 0,
        closed: false,
      },
    ]
    const smoothed = finishStrokes(angular, { spacing: 10, smooth: 1 })

    expect(smoothed[0].points.length).toBeGreaterThan(3)
  })
})
