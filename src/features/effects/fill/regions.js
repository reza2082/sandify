import convexHull from "convexhull-js"
import {
  fillRules,
  regionArea,
  regionPerimeter,
  ringsToRegions,
} from "@/common/clipper"
import { findBounds, polygonArea, snapToGrid } from "@/common/geometry"

// Fraction of the total filled area below which a piece is considered a
// boolean sliver and dropped.
const DEFAULT_MIN_AREA_FRACTION = 0.00025

// A shape is only treated as filled artwork if its closed loops enclose at
// least this fraction of its bounding box. Line drawings fall below it.
const MIN_ENCLOSED_FRACTION = 0.02

// Extracts the elementary closed loops from a single polyline.
//
// Imported SVGs arrive as one path: SVGImport merges every subpath into an
// Eulerian trail, and the Chinese Postman step duplicates bridge edges, so the
// pen retraces its steps between shapes. Handing that whole polyline to a fill
// rule as one closed path gives unusable results, because adjacent shapes that
// share a merged border checkerboard under even-odd and wind arbitrarily under
// nonzero.
//
// Walking the path with a stack instead recovers one closed ring per pen-down
// loop: whenever the path returns to a vertex it has already visited, the piece
// between the two visits is a loop. Retraced bridges come back as zero-area
// loops and are discarded, taking their vertices with them.
export const extractLoops = (vertices, tolerance) => {
  const loops = []
  const stack = []
  const seen = new Map()
  const areaEpsilon = 4 * tolerance * tolerance

  const keyFor = (vertex) =>
    `${snapToGrid(vertex.x, tolerance).toFixed(4)},${snapToGrid(vertex.y, tolerance).toFixed(4)}`

  for (const vertex of vertices) {
    const key = keyFor(vertex)
    const start = seen.get(key)

    if (start === undefined) {
      seen.set(key, stack.length)
      stack.push({ vertex, key })
      continue
    }

    const loop = stack.slice(start).map((entry) => entry.vertex)

    if (loop.length >= 3 && Math.abs(polygonArea(loop)) > areaEpsilon) {
      loops.push(loop)
    }

    // everything after the first visit is consumed by the loop
    for (let i = start + 1; i < stack.length; i++) {
      seen.delete(stack[i].key)
    }

    stack.length = start + 1
  }

  return loops
}

// PCA orientation and elongation of a ring, plus circularity and solidity.
// These drive automatic fill selection the same way PathGenerator's analyzer
// used them.
export const measureRegion = (region) => {
  const ring = region.outer
  const area = regionArea(region)
  const perimeter = regionPerimeter(region)
  let sumX = 0
  let sumY = 0

  for (const vertex of ring) {
    sumX += vertex.x
    sumY += vertex.y
  }

  const centroid = { x: sumX / ring.length, y: sumY / ring.length }
  let xx = 0
  let yy = 0
  let xy = 0

  for (const vertex of ring) {
    const dx = vertex.x - centroid.x
    const dy = vertex.y - centroid.y

    xx += dx * dx
    yy += dy * dy
    xy += dx * dy
  }

  xx /= ring.length
  yy /= ring.length
  xy /= ring.length

  // closed-form eigenvalues of the 2x2 covariance matrix
  const trace = xx + yy
  const determinant = xx * yy - xy * xy
  const discriminant = Math.sqrt(Math.max(0, (trace * trace) / 4 - determinant))
  const major = trace / 2 + discriminant
  const minor = trace / 2 - discriminant
  const orientation = 0.5 * Math.atan2(2 * xy, xx - yy)
  const elongation = minor > 1e-12 ? Math.sqrt(major / minor) : Infinity
  const circularity =
    perimeter > 0 ? (4 * Math.PI * area) / (perimeter * perimeter) : 0
  const hull = convexHull(ring.map((vertex) => ({ x: vertex.x, y: vertex.y })))
  const hullArea = Math.abs(polygonArea(hull))
  const solidity = hullArea > 0 ? area / hullArea : 1
  const bounds = findBounds(ring)

  return {
    area,
    perimeter,
    centroid,
    bounds,
    orientation,
    elongation,
    circularity: Math.min(circularity, 1),
    solidity: Math.min(solidity, 1),
  }
}

// Derives the fillable regions of a vertex path.
//
// Returns an empty array whenever the input is not filled artwork — an open
// line drawing, a path too short to enclose anything, or a shape whose loops
// enclose almost nothing. Callers treat that as "leave the path alone".
export const deriveRegions = (
  vertices,
  {
    fillRule = "evenodd",
    minAreaFraction = DEFAULT_MIN_AREA_FRACTION,
    minArea = 0,
  } = {},
) => {
  if (!vertices || vertices.length < 4) return []

  const bounds = findBounds(vertices)
  const width = bounds[1].x - bounds[0].x
  const height = bounds[1].y - bounds[0].y
  const diagonal = Math.hypot(width, height)

  if (diagonal <= 0) return []

  const tolerance = Math.max(diagonal * 1e-4, 1e-6)
  const loops = extractLoops(vertices, tolerance)

  if (loops.length === 0) return []

  const regions = ringsToRegions(
    loops,
    fillRules[fillRule] ?? fillRules.evenodd,
  )

  if (regions.length === 0) return []

  const measured = regions.map((region) => ({
    ...region,
    ...measureRegion(region),
  }))
  const totalArea = measured.reduce((total, region) => total + region.area, 0)
  const boxArea = width * height

  // a line drawing whose ends happen to meet encloses almost nothing
  if (boxArea > 0 && totalArea < boxArea * MIN_ENCLOSED_FRACTION) return []

  const threshold = Math.max(totalArea * minAreaFraction, minArea)

  return measured
    .filter((region) => region.area > threshold)
    .sort((a, b) => b.area - a.area)
    .map((region, index) => ({
      ...region,
      index,
      id: regionId(region, bounds, totalArea),
    }))
}

// A key that survives resizing and moving the layer, so per-region settings
// stick to the region the user chose them for. Position is normalized to the
// artwork's bounding box and size is expressed as a length ratio (the square
// root of the area fraction), which quantizes evenly across the wide range of
// region sizes in a map.
export const regionId = (region, bounds, totalArea) => {
  const width = bounds[1].x - bounds[0].x || 1
  const height = bounds[1].y - bounds[0].y || 1
  const u = (region.centroid.x - bounds[0].x) / width
  const v = (region.centroid.y - bounds[0].y) / height
  const size = totalArea > 0 ? Math.sqrt(region.area / totalArea) : 0
  const round = (value) => Math.round(value * 1000)

  return `r${round(u)}_${round(v)}_${round(size)}`
}

// Human-readable label for a region, in the spirit of PathGenerator's
// generated names ("large centre", "small upper left").
export const regionLabel = (region, bounds, totalArea) => {
  const width = bounds[1].x - bounds[0].x || 1
  const height = bounds[1].y - bounds[0].y || 1
  const u = (region.centroid.x - bounds[0].x) / width
  const v = (region.centroid.y - bounds[0].y) / height
  const fraction = totalArea > 0 ? region.area / totalArea : 0
  const size = fraction > 0.25 ? "large" : fraction > 0.05 ? "medium" : "small"
  const vertical = v > 0.66 ? "upper" : v < 0.33 ? "lower" : ""
  const horizontal = u > 0.66 ? "right" : u < 0.33 ? "left" : ""
  const place = [vertical, horizontal].filter(Boolean).join(" ") || "centre"

  return `${size} ${place}`
}
