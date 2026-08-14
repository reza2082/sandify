import Victor from "victor"
import { regionRings } from "@/common/clipper"

// Clipping a line to the inside of a shape.
//
// Clipper2 can do this in principle, but the JS port's open-path intersection
// silently returns nothing for most lines crossing a complex polygon (an Iran
// map produced 10 fragments where 52 lines genuinely crossed it), while its
// difference on the same input works. Rather than build on that, the crossings
// are computed directly.
//
// Done naively that is every segment against every edge, which on a finely
// spaced fill is tens of millions of tests. The edges are indexed instead: by
// cell for finding crossings, and by row for deciding what is inside, so each
// segment only ever meets the handful of edges near it.

// how many cells across the shape's bounding box the edge index uses
const GRID = 48

class RegionIndex {
  constructor(region) {
    this.edges = []

    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (const ring of regionRings(region)) {
      for (let i = 0; i < ring.length; i++) {
        const from = ring[i]
        const to = ring[(i + 1) % ring.length]

        this.edges.push([from, to])
        minX = Math.min(minX, from.x)
        minY = Math.min(minY, from.y)
        maxX = Math.max(maxX, from.x)
        maxY = Math.max(maxY, from.y)
      }
    }

    this.minX = minX
    this.minY = minY
    this.maxX = maxX
    this.maxY = maxY
    this.cellX = Math.max((maxX - minX) / GRID, 1e-9)
    this.cellY = Math.max((maxY - minY) / GRID, 1e-9)
    this.cells = new Map()
    this.rows = new Map()

    this.edges.forEach((edge, index) => {
      const [from, to] = edge
      const x0 = this.columnOf(Math.min(from.x, to.x))
      const x1 = this.columnOf(Math.max(from.x, to.x))
      const y0 = this.rowOf(Math.min(from.y, to.y))
      const y1 = this.rowOf(Math.max(from.y, to.y))

      for (let y = y0; y <= y1; y++) {
        push(this.rows, y, index)

        for (let x = x0; x <= x1; x++) {
          push(this.cells, `${x},${y}`, index)
        }
      }
    })
  }

  columnOf(x) {
    return Math.max(0, Math.min(GRID, Math.floor((x - this.minX) / this.cellX)))
  }

  rowOf(y) {
    return Math.max(0, Math.min(GRID, Math.floor((y - this.minY) / this.cellY)))
  }

  // the edges that could possibly cross this segment
  near(from, to) {
    const x0 = this.columnOf(Math.min(from.x, to.x))
    const x1 = this.columnOf(Math.max(from.x, to.x))
    const y0 = this.rowOf(Math.min(from.y, to.y))
    const y1 = this.rowOf(Math.max(from.y, to.y))
    const found = new Set()

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const bucket = this.cells.get(`${x},${y}`)

        if (bucket) for (const index of bucket) found.add(index)
      }
    }

    return found
  }

  // Ray casting, but only against the edges that span this point's row. The
  // winding count answers outer and holes together: a point inside the shape
  // crosses an odd number of edges, one inside a hole an even number.
  contains(x, y) {
    if (x < this.minX || x > this.maxX || y < this.minY || y > this.maxY) {
      return false
    }

    const bucket = this.rows.get(this.rowOf(y))

    if (!bucket) return false

    let inside = false

    for (const index of bucket) {
      const [from, to] = this.edges[index]

      if (
        from.y > y !== to.y > y &&
        x < ((to.x - from.x) * (y - from.y)) / (to.y - from.y) + from.x
      ) {
        inside = !inside
      }
    }

    return inside
  }
}

// One index per shape, kept for as long as the shape itself. Joins are tested
// one at a time, and rebuilding the index for each of them cost more than the
// index saves.
const indexes = new WeakMap()

export const indexFor = (region) => {
  let index = indexes.get(region)

  if (!index) {
    index = new RegionIndex(region)
    indexes.set(region, index)
  }

  return index
}

const push = (map, key, value) => {
  const bucket = map.get(key)

  if (bucket) {
    bucket.push(value)
  } else {
    map.set(key, [value])
  }
}

// Where two segments cross, as a fraction along the first. Returns null for
// parallel or non-crossing segments.
const crossingAt = (a, b, c, d) => {
  const rx = b.x - a.x
  const ry = b.y - a.y
  const sx = d.x - c.x
  const sy = d.y - c.y
  const denominator = rx * sy - ry * sx

  if (denominator === 0) return null

  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denominator
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denominator

  if (t < 0 || t > 1 || u < 0 || u > 1) return null

  return t
}

// Splits a polyline into the runs that lie inside a region. Runs are returned
// in the order they occur along the line, so a pattern's own direction is
// preserved.
export const clipPolylineToRegion = (points, region, index) => {
  if (points.length < 2) return []

  const edges = index || indexFor(region)
  const fragments = []
  let current = null

  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]
    const to = points[i + 1]
    const crossings = []

    for (const edge of edges.near(from, to)) {
      const [c, d] = edges.edges[edge]
      const t = crossingAt(from, to, c, d)

      if (t !== null) crossings.push(t)
    }

    crossings.sort((a, b) => a - b)

    // the segment is cut into spans by its crossings; each span is entirely
    // inside or entirely outside, so its midpoint decides
    const cuts = [0, ...crossings, 1]

    for (let j = 0; j < cuts.length - 1; j++) {
      const start = cuts[j]
      const end = cuts[j + 1]

      if (end - start < 1e-12) continue

      const at = (t) =>
        new Victor(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)
      const middle = at((start + end) / 2)

      if (edges.contains(middle.x, middle.y)) {
        const head = at(start)
        const tail = at(end)

        if (current && last(current).distance(head) < 1e-9) {
          current.push(tail)
        } else {
          current = [head, tail]
          fragments.push(current)
        }
      } else {
        current = null
      }
    }
  }

  return fragments.filter((fragment) => fragment.length >= 2)
}

// Clips many lines at once, tagging each fragment with the row it came from.
// The edge index is built once and shared, which is most of why a finely
// spaced fill on a complex drawing finishes at all.
export const clipLinesToRegion = (lines, region, { laneFor } = {}) => {
  const index = indexFor(region)
  const fragments = []

  for (const line of lines) {
    for (const fragment of clipPolylineToRegion(line, region, index)) {
      fragment.lane = laneFor ? laneFor(fragment) : line.lane

      fragments.push(fragment)
    }
  }

  return fragments
}

const last = (points) => points[points.length - 1]
