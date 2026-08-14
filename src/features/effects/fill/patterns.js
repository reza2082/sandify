import Victor from "victor"
import { degToRad } from "@/common/geometry"
import {
  LANE_FAMILY,
  clipToRegion,
  hatchLines,
  makeStroke,
  offsetRings,
  regionBounds,
  serpentine,
} from "./strokes"

// Every pattern receives the same context and returns lane-tagged strokes.
//
//   region   the shape being filled, with its holes
//   spacing  distance between neighbouring lines, in machine units
//   angle    fill direction in degrees
//   settings the effect's own options, for pattern-specific values
//
// `tracesBoundary` marks the patterns that draw the region's outline as part of
// their own work; those get no separate border pass, and the border-order
// control is inert for them.

const hatchStrokes = (region, spacing, angleDegrees) => {
  const { lines, laneFor } = hatchLines(
    regionBounds(region),
    spacing,
    degToRad(angleDegrees),
  )

  return serpentine(clipToRegion(lines, region, laneFor))
}

const hatch = ({ region, spacing, angle }) =>
  hatchStrokes(region, spacing, angle)

const cross = ({ region, spacing, angle, settings }) => {
  const second = angle + (settings.fillCrossAngle ?? 90)
  const first = hatchStrokes(region, spacing, angle)
  // the second direction is spaced a little wider so the crossings do not
  // pile up more sand than the first pass laid down
  const other = hatchStrokes(region, spacing * 1.35, second).map((stroke) =>
    makeStroke(stroke.points, stroke.lane + LANE_FAMILY, stroke.closed),
  )

  return [...first, ...other]
}

const concentric = ({ region, spacing }) => offsetRings(region, spacing)

const solid = ({ region, spacing }) =>
  // tighter passes so a small shape reads as filled rather than striped
  offsetRings(region, spacing * 0.62)

// Rings walked from the outside in, joined into one continuous groove. Rings
// are resampled to a common point count and blended into each other, so the
// ball spirals inward instead of lifting between rings.
const spiralFromRings = (rings, samples) => {
  if (rings.length === 0) return []
  if (rings.length === 1) return [makeStroke(rings[0], 0, true)]

  const resampled = rings.map((ring) => resampleRing(ring, samples))
  const aligned = [resampled[0]]

  for (let i = 1; i < resampled.length; i++) {
    aligned.push(rotateToNearest(resampled[i], aligned[i - 1][0]))
  }

  const points = []

  for (let i = 0; i < aligned.length - 1; i++) {
    const from = aligned[i]
    const to = aligned[i + 1]

    for (let j = 0; j < samples; j++) {
      const t = j / samples

      points.push(
        new Victor(
          from[j].x * (1 - t) + to[j].x * t,
          from[j].y * (1 - t) + to[j].y * t,
        ),
      )
    }
  }

  points.push(...aligned[aligned.length - 1])

  return [makeStroke(points, -1, false)]
}

// resamples a closed ring to exactly `count` evenly spaced points
const resampleRing = (ring, count) => {
  const lengths = [0]
  let total = 0

  for (let i = 1; i <= ring.length; i++) {
    total += ring[i % ring.length].distance(ring[i - 1])
    lengths.push(total)
  }

  if (total === 0) return new Array(count).fill(ring[0])

  const points = []
  let index = 1

  for (let i = 0; i < count; i++) {
    const target = (i / count) * total

    while (index < lengths.length - 1 && lengths[index] < target) index++

    const span = lengths[index] - lengths[index - 1]
    const t = span > 0 ? (target - lengths[index - 1]) / span : 0
    const from = ring[(index - 1) % ring.length]
    const to = ring[index % ring.length]

    points.push(
      new Victor(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t),
    )
  }

  return points
}

// rotates a ring so it starts at the point nearest an anchor, which keeps the
// blend between consecutive rings from winding up as a long diagonal
const rotateToNearest = (ring, anchor) => {
  let best = 0
  let bestDistance = Infinity

  ring.forEach((point, index) => {
    const distance = point.distance(anchor)

    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  })

  return [...ring.slice(best), ...ring.slice(0, best)]
}

const spiral = ({ region, spacing }) => {
  const rings = offsetRings(region, spacing)
    .filter((stroke) => stroke.closed)
    .map((stroke) => stroke.points)

  if (rings.length === 0) return []

  const samples = Math.max(32, Math.min(400, Math.round(rings[0].length * 1.2)))

  return spiralFromRings(rings, samples)
}

export const patterns = {
  hatch: {
    label: "Hatch",
    generate: hatch,
    tracesBoundary: false,
    usesAngle: true,
  },
  cross: {
    label: "Cross hatch",
    generate: cross,
    tracesBoundary: false,
    usesAngle: true,
    settings: ["fillCrossAngle"],
  },
  concentric: {
    label: "Concentric",
    generate: concentric,
    tracesBoundary: true,
    usesAngle: false,
  },
  spiral: {
    label: "Spiral",
    generate: spiral,
    tracesBoundary: true,
    usesAngle: false,
  },
  solid: {
    label: "Solid",
    generate: solid,
    tracesBoundary: true,
    usesAngle: false,
  },
  none: {
    label: "None",
    generate: () => [],
    tracesBoundary: true,
    usesAngle: false,
  },
}

export const patternNames = Object.keys(patterns)

export const getPattern = (name) => patterns[name] || patterns.hatch

// true when every pattern in use draws its own outline
export const tracesBoundary = (name) => getPattern(name).tracesBoundary
