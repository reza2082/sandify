import Victor from "victor"
import { connectStrokes } from "./connect"
import { makeStroke } from "./strokes"
import { makeRegion } from "@/common/clipper"

const at = (points) => points.map(([x, y]) => new Victor(x, y))

const square = (size, offset = 0) =>
  at([
    [offset, offset],
    [offset + size, offset],
    [offset + size, offset + size],
    [offset, offset + size],
  ])

const travel = (vertices) => {
  let total = 0

  for (let i = 1; i < vertices.length; i++) {
    total += vertices[i].distance(vertices[i - 1])
  }

  return total
}

describe("connectStrokes", () => {
  it("returns one continuous path containing every stroke", () => {
    const region = makeRegion(square(100))
    const strokes = [
      makeStroke(
        at([
          [10, 10],
          [90, 10],
        ]),
        0,
      ),
      makeStroke(
        at([
          [90, 20],
          [10, 20],
        ]),
        1,
      ),
    ]
    const result = connectStrokes([{ region, strokes }], { spacing: 10 })

    expect(result.length).toBeGreaterThanOrEqual(4)
    expect(result[0].x).toBeCloseTo(10)
    expect(result[result.length - 1].x).toBeCloseTo(10)
  })

  it("keeps serpentined rows in the order and direction the pattern gave them", () => {
    const region = makeRegion(square(100))
    const rows = [0, 1, 2].map((lane) =>
      makeStroke(
        at(
          lane % 2 === 0
            ? [
                [10, 10 + lane * 10],
                [90, 10 + lane * 10],
              ]
            : [
                [90, 10 + lane * 10],
                [10, 10 + lane * 10],
              ],
        ),
        lane,
      ),
    )
    const result = connectStrokes([{ region, strokes: rows }], { spacing: 10 })

    // row 0 runs left to right, row 1 right to left, row 2 left to right
    expect(result[0].x).toBeCloseTo(10)
    expect(result[1].x).toBeCloseTo(90)
    expect(result[2].x).toBeCloseTo(90)
    expect(result[3].x).toBeCloseTo(10)
  })

  it("starts a ring at the point nearest the ball", () => {
    const region = makeRegion(square(100))
    const strokes = [
      makeStroke(
        at([
          [10, 10],
          [20, 10],
        ]),
        0,
      ),
      makeStroke([...square(80, 10), square(80, 10)[0]], -1, true),
    ]
    const result = connectStrokes([{ region, strokes }], { spacing: 5 })
    const entry = result[2]

    // the ring is seamed at the corner closest to where the fill ended
    expect(entry.distance(new Victor(20, 10))).toBeLessThan(
      entry.distance(new Victor(90, 90)),
    )
  })

  it("routes along the border rather than cutting across a concave shape", () => {
    // a C shape: a straight line between the arm tips would leave the shape
    const c = at([
      [0, 0],
      [100, 0],
      [100, 30],
      [40, 30],
      [40, 70],
      [100, 70],
      [100, 100],
      [0, 100],
    ])
    const region = makeRegion(c)
    const strokes = [
      makeStroke(
        at([
          [60, 10],
          [95, 10],
        ]),
        0,
      ),
      makeStroke(
        at([
          [95, 90],
          [60, 90],
        ]),
        1,
      ),
    ]
    const result = connectStrokes([{ region, strokes }], { spacing: 5 })
    const crossesTheGap = result.some(
      (vertex) =>
        vertex.x > 55 && vertex.y > 35 && vertex.y < 65 && vertex.x > 45,
    )

    expect(crossesTheGap).toBe(false)
  })

  it("visits a floating ring where the ball already passes nearest", () => {
    const region = makeRegion(square(100))
    const rows = [0, 1, 2, 3].map((lane) =>
      makeStroke(
        at([
          [5, 10 + lane * 25],
          [95, 10 + lane * 25],
        ]),
        lane,
      ),
    )
    const ring = {
      ...makeStroke([...square(10, 45), square(10, 45)[0]], -1, true),
      role: "floating",
    }
    const withRing = connectStrokes([{ region, strokes: [...rows, ring] }], {
      spacing: 5,
    })
    const atEnd = connectStrokes(
      [{ region, strokes: [...rows, { ...ring, role: undefined }] }],
      { spacing: 5 },
    )

    expect(travel(withRing)).toBeLessThan(travel(atEnd))
  })

  it("orders shapes so the ball does not jump back and forth between them", () => {
    const groups = [0, 200, 100].map((offset) => ({
      region: makeRegion(square(50, offset)),
      strokes: [
        makeStroke(
          at([
            [offset + 5, 25],
            [offset + 45, 25],
          ]),
          0,
        ),
      ],
    }))
    const result = connectStrokes(groups, { spacing: 5 })
    const xs = result.map((vertex) => vertex.x)

    // the middle shape is visited second, not last
    expect(Math.max(...xs.slice(0, 4))).toBeLessThan(200)
  })

  it("ignores empty strokes", () => {
    const region = makeRegion(square(100))
    const strokes = [
      makeStroke([new Victor(10, 10)], 0),
      makeStroke(
        at([
          [10, 20],
          [90, 20],
        ]),
        1,
      ),
    ]

    expect(connectStrokes([{ region, strokes }], { spacing: 5 }).length).toBe(2)
  })
})
