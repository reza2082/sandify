import Victor from "victor"
import { cloneVertex } from "@/common/geometry"
import { clipPolylineToRegion } from "./clip"

// Joining the fills into one path.
//
// The ball never lifts, so every move between two strokes is drawn in the sand
// exactly like the strokes themselves. A hop across the middle of a finished
// fill leaves a groove straight through the design and stays there. So a join
// is only allowed over three kinds of ground: sand that has not been filled
// yet, the shape's own border - where a groove already runs - and, between
// genuinely separate shapes, the empty table.
//
// Length is never the reason to refuse a route. A long walk hidden in the
// border costs time; a short line across the drawing costs the drawing.

// joins shorter than this many groove widths are too small to show
const FREE_HOP = 1.5

// how close a join may come to an already drawn fill line
const CLEARANCE = 0.5

// a detour may be this many times longer than the straight line it replaces
const MAX_DETOUR = 40

// how near a stroke end must be to a border before a walk along it counts as a
// route rather than a jump
const BORDER_REACH = 1.5

// Remembers where the ball has already drawn, so a join can be told whether it
// would cross finished work. Only fill lines count: the border is a groove the
// ball is welcome to travel back along.
class Sand {
  constructor(cell) {
    this.cell = Math.max(cell, 1e-6)
    this.cells = new Map()
  }

  key(x, y) {
    return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`
  }

  add(points) {
    for (const point of points) {
      const key = this.key(point.x, point.y)
      const bucket = this.cells.get(key)

      if (bucket) {
        bucket.push(point)
      } else {
        this.cells.set(key, [point])
      }
    }
  }

  // true if anything already drawn lies within `radius` of this point
  near(point, radius) {
    const cx = Math.floor(point.x / this.cell)
    const cy = Math.floor(point.y / this.cell)
    const radiusSquared = radius * radius

    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        const bucket = this.cells.get(`${x},${y}`)

        if (!bucket) continue

        for (const drawn of bucket) {
          const dx = drawn.x - point.x
          const dy = drawn.y - point.y

          if (dx * dx + dy * dy <= radiusSquared) return true
        }
      }
    }

    return false
  }
}

// walks a straight line in steps, asking whether it would spoil finished fill
const spoilsFill = (from, to, sand, clearance, step) => {
  const length = from.distance(to)
  const count = Math.max(2, Math.ceil(length / step))

  for (let i = 1; i < count; i++) {
    const t = i / count
    const point = new Victor(
      from.x + (to.x - from.x) * t,
      from.y + (to.y - from.y) * t,
    )

    if (sand.near(point, clearance)) return true
  }

  return false
}

// true if the whole segment lies within the shape
const staysInside = (from, to, region) => {
  const fragments = clipPolylineToRegion([from, to], region)

  if (fragments.length !== 1) return false

  const fragment = fragments[0]
  const covered = fragment[0].distance(fragment[fragment.length - 1])

  return covered >= from.distance(to) - 1e-6
}

// The walk around a shape's own border between two points. Both ways round are
// offered and the shorter is taken, because on a shape with holes the short way
// is often the one that goes around a hole lying between the two ends.
//
// A walk is only offered when both ends genuinely sit on the ring being walked.
// Snapping a point that lies deep inside the shape onto its nearest border
// vertex does not produce a route - it produces a jump to the border and
// another one back, which is precisely the teleport this is here to prevent.
const alongBorder = (from, to, region, tolerance) => {
  let best = null

  for (const ring of [region.outer, ...region.holes]) {
    const start = nearestIndex(ring, from)
    const end = nearestIndex(ring, to)

    if (start.index === end.index) continue
    if (start.distance > tolerance || end.distance > tolerance) continue

    for (const forward of [true, false]) {
      const path = walkRing(ring, start.index, end.index, forward)
      const length = pathLength(path)

      if (!best || length < best.length) best = { path, length }
    }
  }

  return best
}

const nearestIndex = (ring, point) => {
  let index = 0
  let distance = Infinity

  ring.forEach((vertex, i) => {
    const d = vertex.distance(point)

    if (d < distance) {
      distance = d
      index = i
    }
  })

  return { index, distance }
}

const walkRing = (ring, start, end, forward) => {
  const path = []
  const step = forward ? 1 : -1
  let index = start

  for (let i = 0; i <= ring.length; i++) {
    path.push(ring[index])

    if (index === end) break

    index = (index + step + ring.length) % ring.length
  }

  return path
}

const pathLength = (points) => {
  let length = 0

  for (let i = 1; i < points.length; i++) {
    length += points[i].distance(points[i - 1])
  }

  return length
}

// Chooses how to get from one stroke to the next.
const routeJoin = (from, to, region, sand, spacing) => {
  const straight = from.distance(to)

  if (straight <= spacing * FREE_HOP) return []

  const clearance = spacing * CLEARANCE
  const inside = region && staysInside(from, to, region)

  if (inside && !spoilsFill(from, to, sand, clearance, spacing * 0.5)) {
    return []
  }

  if (!region) return []

  const border = alongBorder(from, to, region, spacing * BORDER_REACH)

  if (border && border.length <= straight * MAX_DETOUR) {
    return border.path
  }

  return []
}

// orders a run of strokes greedily, nearest first, from where the ball is
const nearestOrder = (strokes, pen) => {
  const remaining = [...strokes]
  const ordered = []
  let current = pen

  while (remaining.length > 0) {
    let best = 0
    let bestDistance = Infinity

    remaining.forEach((stroke, index) => {
      if (!current) {
        bestDistance = 0
        best = 0
        return
      }

      // A ring is entered wherever the ball happens to be nearest, so the
      // distance that matters is to the ring itself, not to the seam where its
      // point list happens to start - two neighbouring contours can be a
      // groove apart yet have their seams on opposite sides of the shape.
      const candidates = stroke.closed
        ? [nearestIndex(stroke.points, current).distance]
        : endsOf(stroke).map((end) => current.distance(end))

      for (const distance of candidates) {
        if (distance < bestDistance) {
          bestDistance = distance
          best = index
        }
      }
    })

    const [stroke] = remaining.splice(best, 1)

    ordered.push(stroke)

    // a ring is re-seamed when it is drawn, so it ends where it was entered
    current = stroke.closed
      ? stroke.points[
          nearestIndex(stroke.points, current ?? stroke.points[0]).index
        ]
      : stroke.points[stroke.points.length - 1]
  }

  return ordered
}

const endsOf = (stroke) => [
  stroke.points[0],
  stroke.points[stroke.points.length - 1],
]

// Orders the strokes of one shape. Rows keep the order and direction the
// pattern gave them - that back-and-forth is the whole point of serpentining,
// and reversing a row to save a few millimetres would undo it. Everything
// untagged (borders, rings, a spiral drawn in one piece) is free to be
// reordered, and is taken nearest first.
const orderGroup = (strokes, pen) => {
  const floating = strokes.filter((stroke) => stroke.role === "floating")
  const fixed = strokes.filter((stroke) => stroke.role !== "floating")
  const ordered = []
  let run = []
  let runIsFree = null
  let current = pen

  const flush = () => {
    if (run.length === 0) return

    const sorted = runIsFree ? nearestOrder(run, current) : run

    ordered.push(...sorted)
    current = sorted[sorted.length - 1].points.slice(-1)[0]
    run = []
  }

  for (const stroke of fixed) {
    const free = stroke.reorderable

    if (runIsFree !== null && free !== runIsFree) flush()

    runIsFree = free
    run.push(stroke)
  }

  flush()

  for (const stroke of floating) {
    insertWhereNearest(ordered, stroke)
  }

  return ordered
}

// Drops a stroke into the sequence at the point where the ball already passes
// closest to it. A ring around a hole sits in the middle of the fill; slotting
// it in beside the nearest row turns a trip across the shape into a step
// sideways.
const insertWhereNearest = (ordered, stroke) => {
  if (ordered.length === 0) {
    ordered.push(stroke)
    return
  }

  let best = 0
  let bestDistance = Infinity

  ordered.forEach((existing, index) => {
    const exit = existing.points[existing.points.length - 1]
    const { distance } = nearestIndex(stroke.points, exit)

    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  })

  ordered.splice(best + 1, 0, stroke)
}

// orders the shapes themselves, nearest first
const orderGroups = (groups) => {
  const remaining = [...groups]
  const ordered = []
  let pen = null

  while (remaining.length > 0) {
    let best = 0

    if (pen) {
      let bestDistance = Infinity

      remaining.forEach((group, index) => {
        const anchor = group.strokes[0]?.points[0]

        if (!anchor) return

        const distance = pen.distance(anchor)

        if (distance < bestDistance) {
          bestDistance = distance
          best = index
        }
      })
    }

    const [group] = remaining.splice(best, 1)

    ordered.push(group)

    const last = group.strokes[group.strokes.length - 1]

    if (last) pen = last.points[last.points.length - 1]
  }

  return ordered
}

// Walks every shape's strokes in order and returns one continuous path.
// `groups` is a list of { region, strokes }.
export const connectStrokes = (groups, { spacing = 1 } = {}) => {
  const vertices = []
  const sand = new Sand(spacing)
  let pen = null

  for (const group of orderGroups(groups.filter((g) => g.strokes.length > 0))) {
    for (const stroke of orderGroup(group.strokes, pen)) {
      if (!stroke.points || stroke.points.length < 2) continue

      const points = orient(stroke, pen)

      if (pen) {
        for (const point of routeJoin(
          pen,
          points[0],
          group.region,
          sand,
          spacing,
        )) {
          push(vertices, point)
        }
      }

      for (const point of points) {
        push(vertices, point)
      }

      // the border is ground a later join may travel back along, so only the
      // fill itself is remembered as spoilable
      if (!stroke.border) sand.add(points)

      pen = points[points.length - 1]
    }
  }

  return vertices
}

// picks which end of a stroke to enter from
const orient = (stroke, pen) => {
  if (!pen || !stroke.reorderable) return stroke.points

  if (stroke.closed) return rotateRing(stroke.points, pen)

  const [start, end] = endsOf(stroke)

  return pen.distance(end) < pen.distance(start)
    ? [...stroke.points].reverse()
    : stroke.points
}

// re-seams a closed ring so it starts at the point nearest the pen; a ring can
// be started anywhere for free
const rotateRing = (points, pen) => {
  const ring =
    points.length > 1 && points[0].distance(points[points.length - 1]) < 1e-9
      ? points.slice(0, -1)
      : points
  const best = nearestIndex(ring, pen)
  const rotated = [...ring.slice(best), ...ring.slice(0, best)]

  rotated.push(rotated[0])

  return rotated
}

const push = (vertices, point) => {
  const last = vertices[vertices.length - 1]

  if (last && last.distance(point) < 1e-9) return

  vertices.push(cloneVertex(point))
}
