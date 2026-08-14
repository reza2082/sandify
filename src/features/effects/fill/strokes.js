import Victor from "victor"
import { offsetRegion } from "@/common/clipper"
import { findBounds, subsample } from "@/common/geometry"
import { clipLinesToRegion } from "./clip"

// A stroke is a run of points the ball draws in one go.
//
//   lane        the row of the pattern it belongs to, or -1 for none. Patterns
//               declare their own rows rather than letting the connector guess
//               them: rows of fish scales overlap and a woven pattern has no
//               single direction, so a guess is wrong where it matters most.
//   reorderable whether the connector may move it or start it elsewhere. Rows
//               of a serpentined pattern may not - their order and direction
//               are the point - but a ring can be started anywhere for free.
//   border      an outline rather than fill, and therefore ground a later join
//               may travel back along.
export const makeStroke = (
  points,
  lane = -1,
  closed = false,
  options = {},
) => ({
  points,
  lane,
  closed,
  reorderable: options.reorderable ?? lane < 0,
  border: options.border ?? false,
  ...options,
})

// lanes are numbered per family so two hatch directions never interleave
export const LANE_FAMILY = 1 << 20

export const strokeLength = (stroke) => {
  let length = 0

  for (let i = 1; i < stroke.points.length; i++) {
    length += stroke.points[i].distance(stroke.points[i - 1])
  }

  return length
}

// Builds parallel lines covering a region's bounds at the given angle, plus the
// function that recovers a clipped fragment's lane from its position. Lines run
// well past the bounds so clipping decides where they start and stop.
export const hatchLines = (bounds, spacing, angle) => {
  const [min, max] = bounds
  const center = new Victor((min.x + max.x) / 2, (min.y + max.y) / 2)
  const width = max.x - min.x
  const height = max.y - min.y
  const reach = Math.hypot(width, height) / 2 + spacing
  const direction = new Victor(Math.cos(angle), Math.sin(angle))
  const normal = new Victor(-Math.sin(angle), Math.cos(angle))
  const project = (point) =>
    (point.x - center.x) * normal.x + (point.y - center.y) * normal.y

  const start = -reach
  const count = Math.max(1, Math.ceil((reach * 2) / spacing))
  const lines = []

  for (let i = 0; i <= count; i++) {
    const offset = start + i * spacing
    const base = new Victor(
      center.x + normal.x * offset,
      center.y + normal.y * offset,
    )
    const line = [
      new Victor(base.x - direction.x * reach, base.y - direction.y * reach),
      new Victor(base.x + direction.x * reach, base.y + direction.y * reach),
    ]

    line.lane = i
    lines.push(line)
  }

  const laneFor = (fragment) =>
    Math.round((project(fragment[0]) - start) / spacing)

  return { lines, laneFor, direction, normal }
}

// clips generated lines to a region, keeping their lane tags
export const clipToRegion = (lines, region, laneFor) =>
  clipLinesToRegion(lines, region, { laneFor }).map((fragment) =>
    makeStroke(fragment, fragment.lane),
  )

// Reverses every other row so the ball draws back and forth instead of
// returning to the same edge each time. Only rows that survived clipping are
// counted, so a row clipped away entirely cannot flip the direction of every
// row after it.
export const serpentine = (strokes) => {
  const order = []
  const byLane = new Map()

  for (const stroke of strokes) {
    if (stroke.lane < 0) continue

    if (!byLane.has(stroke.lane)) {
      byLane.set(stroke.lane, [])
      order.push(stroke.lane)
    }

    byLane.get(stroke.lane).push(stroke)
  }

  const result = strokes.filter((stroke) => stroke.lane < 0)

  order
    .sort((a, b) => a - b)
    .forEach((lane, index) => {
      const row = byLane.get(lane)

      if (index % 2 === 0) {
        result.push(...row)
        return
      }

      // walk the row the other way, and each of its pieces the other way too
      for (const stroke of [...row].reverse()) {
        result.push(
          makeStroke([...stroke.points].reverse(), stroke.lane, stroke.closed),
        )
      }
    })

  return result
}

// Ramer-Douglas-Peucker: drops points that sit within `epsilon` of the line
// between their neighbours.
export const simplifyRing = (points, epsilon) => {
  if (points.length < 3 || epsilon <= 0) return points

  const keep = new Uint8Array(points.length)

  keep[0] = 1
  keep[points.length - 1] = 1

  const stack = [[0, points.length - 1]]
  const epsilonSquared = epsilon * epsilon

  while (stack.length > 0) {
    const [first, last] = stack.pop()
    const from = points[first]
    const to = points[last]
    const dx = to.x - from.x
    const dy = to.y - from.y
    const lengthSquared = dx * dx + dy * dy
    let furthest = -1
    let furthestDistance = 0

    for (let i = first + 1; i < last; i++) {
      const point = points[i]
      let distance

      if (lengthSquared === 0) {
        distance = (point.x - from.x) ** 2 + (point.y - from.y) ** 2
      } else {
        const t = Math.max(
          0,
          Math.min(
            1,
            ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared,
          ),
        )

        distance =
          (point.x - (from.x + t * dx)) ** 2 +
          (point.y - (from.y + t * dy)) ** 2
      }

      if (distance > furthestDistance) {
        furthestDistance = distance
        furthest = i
      }
    }

    if (furthest > 0 && furthestDistance > epsilonSquared) {
      keep[furthest] = 1
      stack.push([first, furthest], [furthest, last])
    }
  }

  return points.filter((_, index) => keep[index])
}

const simplifyRegion = (region, epsilon) => ({
  ...region,
  outer: simplifyRing(region.outer, epsilon),
  holes: region.holes
    .map((hole) => simplifyRing(hole, epsilon))
    .filter((hole) => hole.length >= 3),
})

// Concentric rings stepping inward from a region's boundary.
//
// Each offset rounds the corners it meets, so without simplification the point
// count climbs at every level and the work grows quadratically - a country
// outline took the best part of a minute. Simplifying between levels keeps the
// shape and the cost flat.
export const offsetRings = (
  region,
  spacing,
  { firstInset = 0, maxDepth = 400, maxRings = 4000 } = {},
) => {
  const epsilon = spacing * 0.12
  const rings = []
  let current =
    firstInset === 0
      ? [simplifyRegion(region, epsilon)]
      : offsetRegion(simplifyRegion(region, epsilon), -firstInset)
  let depth = 0

  while (current.length > 0 && depth < maxDepth && rings.length < maxRings) {
    // contour rings carry their depth for reference, but unlike the rows of a
    // serpentined pattern they can be walked in any order and started anywhere
    for (const piece of current) {
      rings.push(
        makeStroke([...piece.outer], depth, true, { reorderable: true }),
      )

      for (const hole of piece.holes) {
        rings.push(makeStroke([...hole], depth, true, { reorderable: true }))
      }
    }

    depth++
    current = current
      .flatMap((piece) => offsetRegion(piece, -spacing))
      .map((piece) => simplifyRegion(piece, epsilon))
      .filter((piece) => piece.outer.length >= 3)
  }

  return rings
}

// resamples a stroke so points are no further apart than maxLength
export const resampleStroke = (stroke, maxLength) =>
  makeStroke(subsample(stroke.points, maxLength), stroke.lane, stroke.closed)

// Final pass over every generated stroke: drop the crumbs left by clipping,
// which are too short to read as a line in sand and cost a travel move each.
export const finishStrokes = (strokes, { spacing, minLength }) => {
  const floor = minLength ?? Math.max(spacing * 0.45, 0.1)

  return strokes.filter(
    (stroke) => stroke.points.length >= 2 && strokeLength(stroke) >= floor,
  )
}

// bounds of a region including its holes
export const regionBounds = (region) => findBounds(region.outer)
