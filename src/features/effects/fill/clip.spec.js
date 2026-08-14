import Victor from "victor"
import { clipLinesToRegion, clipPolylineToRegion } from "./clip"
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

const across = (y) =>
  ring([
    [-25, y],
    [75, y],
  ])

describe("clipPolylineToRegion", () => {
  it("keeps the part of a line inside a square", () => {
    const fragments = clipPolylineToRegion(across(25), makeRegion(square(50)))

    expect(fragments.length).toBe(1)
    expect(fragments[0][0].x).toBeCloseTo(0, 6)
    expect(fragments[0][fragments[0].length - 1].x).toBeCloseTo(50, 6)
  })

  it("splits a line around a hole", () => {
    const donut = ringsToRegions([square(50), hole(20, 15)])[0]
    const fragments = clipPolylineToRegion(across(25), donut)

    expect(fragments.length).toBe(2)
    fragments.forEach((fragment) => {
      const start = fragment[0]
      const end = fragment[fragment.length - 1]
      const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }

      expect(pointInPolygon(middle.x, middle.y, donut.holes[0])).toBe(false)
    })
  })

  it("returns nothing for a line that misses the shape", () => {
    expect(
      clipPolylineToRegion(across(500), makeRegion(square(50))).length,
    ).toBe(0)
  })

  it("keeps a line that lies entirely inside", () => {
    const inside = ring([
      [10, 25],
      [40, 25],
    ])
    const fragments = clipPolylineToRegion(inside, makeRegion(square(50)))

    expect(fragments.length).toBe(1)
    expect(fragments[0][0].x).toBeCloseTo(10, 6)
  })

  it("follows a bending polyline through the shape as one fragment", () => {
    const bent = ring([
      [-10, 10],
      [25, 25],
      [60, 40],
    ])
    const fragments = clipPolylineToRegion(bent, makeRegion(square(50)))

    expect(fragments.length).toBe(1)
    expect(fragments[0].length).toBeGreaterThan(2)
  })

  it("clips every line that crosses a many-sided shape", () => {
    // a circle approximated with many edges, the case the clipper2 port failed
    const circle = []

    for (let i = 0; i < 300; i++) {
      const angle = (i / 300) * Math.PI * 2

      circle.push(
        new Victor(50 + 40 * Math.cos(angle), 50 + 40 * Math.sin(angle)),
      )
    }

    const region = makeRegion(circle)
    let crossed = 0

    for (let y = 15; y < 85; y += 5) {
      const fragments = clipPolylineToRegion(
        ring([
          [-50, y],
          [150, y],
        ]),
        region,
      )

      expect(fragments.length).toBe(1)
      crossed++
    }

    expect(crossed).toBe(14)
  })
})

describe("clipLinesToRegion", () => {
  it("carries lane tags from the source lines", () => {
    const first = across(10)
    const second = across(30)

    first.lane = 3
    second.lane = 7

    const lanes = clipLinesToRegion(
      [first, second],
      makeRegion(square(50)),
    ).map((fragment) => fragment.lane)

    expect(lanes.sort()).toEqual([3, 7])
  })

  it("derives lanes from geometry when given a lane function", () => {
    const lines = [10, 20, 30].map(across)
    const fragments = clipLinesToRegion(lines, makeRegion(square(50)), {
      laneFor: (fragment) => Math.round(fragment[0].y / 10),
    })

    expect(fragments.map((fragment) => fragment.lane).sort()).toEqual([1, 2, 3])
  })
})
