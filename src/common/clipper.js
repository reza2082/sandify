import Victor from "victor"
import Offset from "polygon-offset"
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
//     square inset by 10 came back as a non-square), so offsetting goes through
//     the polygon-offset package.
//
// Union and open-path clipping are correct and are used as-is.

export const fillRules = {
  evenodd: FillRule.EvenOdd,
  nonzero: FillRule.NonZero,
}

// number of segments used to round a convex corner when offsetting
const OFFSET_ARC_SEGMENTS = 5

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
export const offsetRegion = (region, delta) => {
  if (delta === 0) return [region]

  const closeRing = (ring) => {
    const points = ring.map((vertex) => [vertex.x, vertex.y])
    const first = points[0]
    const last = points[points.length - 1]

    if (first[0] !== last[0] || first[1] !== last[1]) {
      points.push([first[0], first[1]])
    }

    return points
  }

  const input = regionRings(region).map(closeRing)
  const offset = new Offset(undefined, OFFSET_ARC_SEGMENTS)
  let result

  try {
    const data = offset.data(input.length === 1 ? input[0] : input)

    result = delta < 0 ? data.padding(-delta) : data.margin(delta)
  } catch {
    return []
  }

  if (!result || result.length === 0) return []

  const rings = result
    .map((ring) => ring.map(([x, y]) => new Victor(x, y)))
    .map((ring) => {
      const first = ring[0]
      const last = ring[ring.length - 1]

      // drop the repeated closing vertex; rings are stored open
      if (
        ring.length > 1 &&
        Math.abs(first.x - last.x) < 1e-9 &&
        Math.abs(first.y - last.y) < 1e-9
      ) {
        return ring.slice(0, -1)
      }

      return ring
    })
    .filter((ring) => ring.length >= 3)

  // polygon-offset does not guarantee consistent winding, so nesting is
  // resolved with even-odd, which depends on containment rather than direction.
  // Normalizing every ring to a positive winding first would merge a grown hole
  // into its own outer ring and lose it.
  return ringsToRegions(rings, FillRule.EvenOdd)
}

// Clips open polylines to the inside of a region.
//
// All lines are clipped in a single Clipper pass, which is dramatically faster
// than one pass per line on artwork with many regions. Clipper does not report
// which subject a solution fragment came from, so the caller supplies `laneFor`
// to recover each fragment's row from its geometry. Without it, lines are
// clipped one at a time so their `lane` tags survive.
export const clipLinesToRegion = (lines, region, { laneFor } = {}) => {
  const usable = lines.filter((line) => line.length >= 2)

  if (usable.length === 0) return []

  const clipPaths = regionRings(region).map((ring) => verticesToPath64(ring))
  const fragments = []

  const runClip = (subjects) => {
    const clipper = new Clipper64()
    const closed = []
    const open = []

    clipper.addOpenSubjectPaths(subjects.map((line) => verticesToPath64(line)))
    clipper.addClipPaths(clipPaths)
    clipper.execute(ClipType.Intersection, FillRule.EvenOdd, closed, open)

    return open
  }

  if (laneFor) {
    for (const path of runClip(usable)) {
      const fragment = path64ToVertices(path)

      if (fragment.length < 2) continue

      fragment.lane = laneFor(fragment)
      fragments.push(fragment)
    }
  } else {
    for (const line of usable) {
      for (const path of runClip([line])) {
        const fragment = path64ToVertices(path)

        if (fragment.length < 2) continue

        fragment.lane = line.lane
        fragments.push(fragment)
      }
    }
  }

  return fragments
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
