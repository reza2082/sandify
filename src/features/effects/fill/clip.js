import Victor from "victor"
import { regionContains, regionRings } from "@/common/clipper"

// Clipping a line to the inside of a shape.
//
// Clipper2 can do this in principle, but the JS port's open-path intersection
// silently returns nothing for most lines crossing a complex polygon (an Iran
// map produced 10 fragments where 52 lines genuinely crossed it), while its
// difference on the same input works. Rather than build on that, the crossings
// are computed directly: for a polyline this is a handful of segment
// intersections per region edge, which is both exact and fast enough that fills
// on a 300-shape drawing stay well under a second.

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
export const clipPolylineToRegion = (points, region) => {
  if (points.length < 2) return []

  const edges = []

  for (const ring of regionRings(region)) {
    for (let i = 0; i < ring.length; i++) {
      edges.push([ring[i], ring[(i + 1) % ring.length]])
    }
  }

  const fragments = []
  let current = null

  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]
    const to = points[i + 1]
    const crossings = []

    for (const [c, d] of edges) {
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

      if (regionContains(region, middle.x, middle.y)) {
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
export const clipLinesToRegion = (lines, region, { laneFor } = {}) => {
  const fragments = []

  for (const line of lines) {
    for (const fragment of clipPolylineToRegion(line, region)) {
      fragment.lane = laneFor ? laneFor(fragment) : line.lane

      fragments.push(fragment)
    }
  }

  return fragments
}

const last = (points) => points[points.length - 1]
