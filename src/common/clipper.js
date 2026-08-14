import Victor from "victor"
import { Clipper, Clipper64, ClipType, FillRule, Path64 } from "clipper2-js"
import { findBounds, pointInPolygon, polygonArea } from "@/common/geometry"

// Clipper2 works in integers; coordinates are scaled by this factor on the way
// in and divided on the way out. Matches the value used in
// common/boundary/utils.js and machines/PolygonMachine.js.
export const CLIPPER_SCALE = 1000

// clipper2-js 1.2.4 caveats found by testing the library directly:
//
//   - Clipper.pointInPolygon() misreports (it returned IsOn for points well
//     inside and well outside a square), so containment uses our own ray
//     casting from common/geometry.
//   - Clipper64.executePolyTree() returns false and produces an empty tree, so
//     hole nesting is derived here from winding and containment instead.
//   - Clipper.InflatePaths()/ClipperOffset produce badly distorted results (a
//     square inset by 10 came back as a non-square), so offsetting is built
//     here out of Union, which is sound.
//   - open-path intersection drops most lines that cross a complex polygon, so
//     line clipping is done geometrically in effects/fill/clip.js.
//
// Union is correct and is used as-is.

export const fillRules = {
  evenodd: FillRule.EvenOdd,
  nonzero: FillRule.NonZero,
}

// converts an array of vertices to a Path64
export const verticesToPath64 = (vertices) => {
  const path = new Path64()

  for (const vertex of vertices) {
    path.push({
      x: Math.round(vertex.x * CLIPPER_SCALE),
      y: Math.round(vertex.y * CLIPPER_SCALE),
    })
  }

  return path
}

// converts a Path64 back to an array of vertices, dropping the duplicate
// points Clipper sometimes emits
export const path64ToVertices = (path) => {
  const vertices = []

  for (const point of path) {
    const vertex = new Victor(point.x / CLIPPER_SCALE, point.y / CLIPPER_SCALE)
    const last = vertices[vertices.length - 1]

    if (
      last &&
      Math.abs(last.x - vertex.x) < 1e-9 &&
      Math.abs(last.y - vertex.y) < 1e-9
    ) {
      continue
    }

    vertices.push(vertex)
  }

  return vertices
}

// A region is a closed outer ring plus zero or more hole rings, in world units.
// Rings are stored open (no repeated closing vertex).
export const makeRegion = (outer, holes = []) => ({ outer, holes })

export const regionRings = (region) => [region.outer, ...region.holes]

// unions a set of closed rings under the given fill rule; returns Paths64
export const unionRings = (rings, fillRule = FillRule.EvenOdd) => {
  const clipper = new Clipper64()
  const closed = []
  const open = []

  clipper.addSubjectPaths(rings.map((ring) => verticesToPath64(ring)))
  clipper.execute(ClipType.Union, fillRule, closed, open)

  return closed
}

// Groups a flat set of solution paths into regions. Clipper emits outer
// boundaries and holes with opposite winding, so the sign of the area
// identifies which is which; each hole is then assigned to the smallest outer
// ring that contains it.
export const pathsToRegions = (paths) => {
  const outers = []
  const holes = []

  for (const path of paths) {
    const ring =
      Array.isArray(path) && path[0] instanceof Victor
        ? path
        : path64ToVertices(path)

    if (ring.length < 3) continue

    const area = polygonArea(ring)

    if (area === 0) continue
    if (area > 0) {
      outers.push({ ring, area })
    } else {
      holes.push({ ring, area: -area })
    }
  }

  const regions = outers
    .sort((a, b) => b.area - a.area)
    .map(({ ring, area }) => ({
      ...makeRegion(ring, []),
      outerArea: area,
      bounds: findBounds(ring),
    }))

  for (const hole of holes) {
    const point = hole.ring[0]
    let owner = null

    for (const region of regions) {
      // regions are sorted largest first, so the last match is the smallest
      // ring containing the hole
      if (owner && region.outerArea >= owner.outerArea) continue

      const [min, max] = region.bounds

      if (
        point.x < min.x ||
        point.x > max.x ||
        point.y < min.y ||
        point.y > max.y
      ) {
        continue
      }

      if (pointInPolygon(point.x, point.y, region.outer)) {
        owner = region
      }
    }

    if (owner) {
      owner.holes.push(hole.ring)
    }
  }

  return regions.map((region) => makeRegion(region.outer, region.holes))
}

// unions rings and returns hole-aware regions
export const ringsToRegions = (rings, fillRule = FillRule.EvenOdd) =>
  pathsToRegions(unionRings(rings, fillRule))

// Offsets a region by `delta` (negative shrinks). Returns the resulting
// regions, which may be more than one when shrinking pinches a shape in two,
// or none when the region disappears entirely.
//
// Every edge is moved sideways by `delta` and the corners are reconnected: a
// corner that opens up gets an arc, and a corner that folds over is left to
// cross itself. That leaves a self-intersecting outline, which a union under
// the positive rule cleans up by keeping only the parts still wound the right
// way - the standard construction, and the reason the crossings do not matter.
export const offsetRegion = (region, delta) => {
  if (delta === 0) return [region]

  // an outer ring is wound one way and a hole the other, which is what makes a
  // single formula shrink the shape and grow its holes at the same time
  const rings = [orient(region.outer, true)]

  for (const hole of region.holes) {
    rings.push(orient(hole, false))
  }

  const offset = rings
    .map((ring) => rawOffsetRing(ring, delta))
    .filter((ring) => ring.length >= 3)

  if (offset.length === 0) return []

  const clipper = new Clipper64()
  const closed = []
  const open = []

  clipper.addSubjectPaths(offset.map((ring) => verticesToPath64(ring)))
  clipper.execute(ClipType.Union, FillRule.Positive, closed, open)

  return pathsToRegions(closed)
}

// returns the ring wound counter-clockwise (positive area) or clockwise
const orient = (ring, positive) => {
  const area = polygonArea(ring)

  return area > 0 === positive ? ring : [...ring].reverse()
}

// number of segments used to round a corner that opens up when offset
const ARC_SEGMENTS = 6

const rawOffsetRing = (ring, delta) => {
  const count = ring.length
  const result = []
  const normals = []

  for (let i = 0; i < count; i++) {
    const from = ring[i]
    const to = ring[(i + 1) % count]
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = Math.hypot(dx, dy)

    normals.push(length > 0 ? { x: dy / length, y: -dx / length } : null)
  }

  for (let i = 0; i < count; i++) {
    const normal = normals[i]

    if (!normal) continue

    const from = ring[i]
    const to = ring[(i + 1) % count]

    result.push(
      new Victor(from.x + normal.x * delta, from.y + normal.y * delta),
      new Victor(to.x + normal.x * delta, to.y + normal.y * delta),
    )

    // does the next edge turn away from this one, leaving a gap to bridge?
    let next = normals[(i + 1) % count]
    let step = 1

    while (!next && step < count) {
      next = normals[(i + 1 + step) % count]
      step++
    }

    if (!next) continue

    const cross = normal.x * next.y - normal.y * next.x

    if (cross * delta <= 0) continue

    const startAngle = Math.atan2(normal.y, normal.x)
    let sweep = Math.atan2(next.y, next.x) - startAngle

    while (sweep > Math.PI) sweep -= Math.PI * 2
    while (sweep < -Math.PI) sweep += Math.PI * 2

    for (let step = 1; step < ARC_SEGMENTS; step++) {
      const angle = startAngle + (sweep * step) / ARC_SEGMENTS

      result.push(
        new Victor(
          to.x + Math.cos(angle) * delta,
          to.y + Math.sin(angle) * delta,
        ),
      )
    }
  }

  return result
}

// true if the point lies inside the region (inside the outer ring and outside
// every hole)
export const regionContains = (region, x, y) => {
  if (!pointInPolygon(x, y, region.outer)) return false

  return !region.holes.some((hole) => pointInPolygon(x, y, hole))
}

// area of a region with its holes removed
export const regionArea = (region) =>
  Math.abs(polygonArea(region.outer)) -
  region.holes.reduce((total, hole) => total + Math.abs(polygonArea(hole)), 0)

// perimeter of a region's outer ring plus its holes
export const regionPerimeter = (region) =>
  regionRings(region).reduce((total, ring) => {
    let length = 0

    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % ring.length]

      length += Math.hypot(b.x - a.x, b.y - a.y)
    }

    return total + length
  }, 0)

// exported for tests that need the raw clipper area of a ring
export const path64Area = (path) =>
  Clipper.area(path) / (CLIPPER_SCALE * CLIPPER_SCALE)
