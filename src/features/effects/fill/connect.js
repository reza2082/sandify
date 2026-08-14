import { cloneVertex } from "@/common/geometry"

// The ball never lifts, so everything drawn has to come back as one unbroken
// path. This walks the strokes in the order the patterns laid them out and
// joins them end to end.
//
// Stroke direction is not chosen freely: a pattern that tagged its rows has
// already been serpentined, and reversing a row to save a few millimetres of
// travel would undo exactly the back-and-forth that ordering bought. Only
// untagged strokes - borders, spirals, anything drawn as one piece - are free
// to be entered from either end.
export const connectStrokes = (strokes, regions, { spacing = 1 } = {}) => {
  const vertices = []
  let pen = null

  for (const stroke of strokes) {
    if (!stroke.points || stroke.points.length < 2) continue

    const points = orient(stroke, pen)

    if (pen) {
      for (const point of join(pen, points[0], spacing)) {
        push(vertices, point)
      }
    }

    for (const point of points) {
      push(vertices, point)
    }

    pen = points[points.length - 1]
  }

  return vertices
}

// picks which end of a stroke to enter from
const orient = (stroke, pen) => {
  if (!pen || stroke.lane >= 0) return stroke.points

  const start = stroke.points[0]
  const end = stroke.points[stroke.points.length - 1]

  if (stroke.closed) {
    // a ring can be started anywhere, so begin at the point nearest the pen
    return rotateRing(stroke.points, pen)
  }

  return pen.distance(end) < pen.distance(start)
    ? [...stroke.points].reverse()
    : stroke.points
}

// re-seams a closed ring so it starts at the point nearest the pen
const rotateRing = (points, pen) => {
  const ring =
    points.length > 1 && points[0].distance(points[points.length - 1]) < 1e-9
      ? points.slice(0, -1)
      : points

  let best = 0
  let bestDistance = Infinity

  ring.forEach((point, index) => {
    const distance = pen.distance(point)

    if (distance < bestDistance) {
      bestDistance = distance
      best = index
    }
  })

  const rotated = [...ring.slice(best), ...ring.slice(0, best)]

  rotated.push(rotated[0])

  return rotated
}

// The travel move between two strokes. Anything shorter than a groove width is
// invisible in sand and is left as a straight hop.
const join = (from, to, spacing) => {
  if (from.distance(to) <= spacing * 1.5) return []

  return []
}

const push = (vertices, point) => {
  const last = vertices[vertices.length - 1]

  if (last && last.distance(point) < 1e-9) return

  vertices.push(cloneVertex(point))
}
