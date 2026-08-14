import Victor from "victor"
import noise from "@/common/noise"
import { regionContains } from "@/common/clipper"
import { clipLinesToRegion } from "./clip"
import {
  LANE_FAMILY,
  hatchLines,
  makeStroke,
  regionBounds,
  serpentine,
} from "./strokes"

// The patterns that are not built from straight lines: lines that breathe,
// streamlines that follow a field, rays and rings around a point, and rows of
// overlapping arcs.

const TWO_PI = Math.PI * 2

// Parallel lines pushed sideways by a wave, so the fill reads as drawn by hand
// rather than ruled. Every line is displaced by the same field, so neighbouring
// lines swell together and never collide.
export const wave = ({ region, spacing, angle, settings, seed }) => {
  const { lines, laneFor, normal } = hatchLines(
    regionBounds(region),
    spacing,
    (angle * Math.PI) / 180,
  )
  const [min, max] = regionBounds(region)
  const diagonal = Math.hypot(max.x - min.x, max.y - min.y)
  const wavelength = settings?.fillWaveLength || 0 || diagonal * 0.28
  const depth = settings?.fillWaveDepth ?? 1
  const amplitude = spacing * 0.42 * depth
  const step = Math.max(spacing * 0.25, wavelength / 24)

  noise.seed(seed)

  const waved = lines.map((line) => {
    const [start, end] = line
    const length = start.distance(end)
    const count = Math.max(2, Math.ceil(length / step))
    const points = []

    for (let i = 0; i <= count; i++) {
      const t = i / count
      const x = start.x + (end.x - start.x) * t
      const y = start.y + (end.y - start.y) * t
      const along = t * length
      const push =
        Math.sin((along / wavelength) * TWO_PI) * 0.55 +
        noise.simplex2(along / (wavelength * 2.2), line.lane * 0.7) * 0.75

      points.push(
        new Victor(
          x + normal.x * push * amplitude,
          y + normal.y * push * amplitude,
        ),
      )
    }

    points.lane = line.lane

    return points
  })

  return serpentine(
    clipLinesToRegion(waved, region, { laneFor }).map((fragment) =>
      makeStroke(fragment, fragment.lane),
    ),
  )
}

// Evenly spaced streamlines through a smooth noise field. New lines are started
// only where nothing has been drawn within a groove width, which is what keeps
// the spacing even instead of leaving bald patches and dense knots.
export const flow = ({ region, spacing, angle, settings, seed }) => {
  const [min, max] = regionBounds(region)
  const width = max.x - min.x
  const height = max.y - min.y
  const scale = (settings?.fillFlowScale ?? 1) * 2.2
  const turns = settings?.fillFlowTurns ?? 1
  const base = (angle * Math.PI) / 180
  const step = Math.max(spacing * 0.35, 0.2)
  const separation = spacing * 0.85
  const maxSteps = Math.ceil(Math.hypot(width, height) / step) * 2
  const grid = new SeparationGrid(separation)
  const strokes = []

  noise.seed(seed)

  const fieldAt = (x, y) => {
    const n = noise.simplex2(
      ((x - min.x) / Math.max(width, 1e-6)) * scale,
      ((y - min.y) / Math.max(height, 1e-6)) * scale,
    )

    return base + n * Math.PI * turns
  }

  const trace = (from, direction) => {
    const points = []
    let x = from.x
    let y = from.y

    for (let i = 0; i < maxSteps; i++) {
      if (!regionContains(region, x, y)) break
      if (i > 0 && grid.tooClose(x, y)) break

      points.push(new Victor(x, y))

      // midpoint step, which follows a curving field far better than a
      // straight one for the same cost
      const theta = fieldAt(x, y)
      const midX = x + (Math.cos(theta) * step * direction) / 2
      const midY = y + (Math.sin(theta) * step * direction) / 2
      const midTheta = fieldAt(midX, midY)

      x += Math.cos(midTheta) * step * direction
      y += Math.sin(midTheta) * step * direction
    }

    return points
  }

  // seeds are taken on a lattice so the shape fills evenly wherever it is wide
  const seeds = []

  for (let y = min.y; y <= max.y; y += separation) {
    for (let x = min.x; x <= max.x; x += separation) {
      if (regionContains(region, x, y)) seeds.push(new Victor(x, y))
    }
  }

  for (const start of seeds) {
    if (grid.tooClose(start.x, start.y)) continue

    const forward = trace(start, 1)
    const backward = trace(start, -1)
    const points = [...backward.reverse().slice(0, -1), ...forward]

    if (points.length < 2) continue

    for (const point of points) grid.add(point.x, point.y)

    strokes.push(makeStroke(points, -1, false, { reorderable: true }))
  }

  return strokes
}

// A grid that answers "has anything been drawn near here" in constant time.
class SeparationGrid {
  constructor(separation) {
    this.separation = separation
    this.cell = Math.max(separation, 1e-6)
    this.cells = new Map()
  }

  add(x, y) {
    const key = `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`
    const bucket = this.cells.get(key)

    if (bucket) {
      bucket.push([x, y])
    } else {
      this.cells.set(key, [[x, y]])
    }
  }

  tooClose(x, y) {
    const cx = Math.floor(x / this.cell)
    const cy = Math.floor(y / this.cell)
    const limit = this.separation * this.separation

    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        const bucket = this.cells.get(`${i},${j}`)

        if (!bucket) continue

        for (const [px, py] of bucket) {
          const dx = px - x
          const dy = py - y

          if (dx * dx + dy * dy < limit) return true
        }
      }
    }

    return false
  }
}

// where a focused pattern radiates from
const focusOf = (region, settings) => {
  const [min, max] = regionBounds(region)
  const x = settings?.fillFocusX
  const y = settings?.fillFocusY

  return new Victor(
    min.x + (max.x - min.x) * ((x ?? 50) / 100),
    min.y + (max.y - min.y) * ((y ?? 50) / 100),
  )
}

// Rays from a focus. The number of rays doubles each time the radius doubles,
// so the fill stays evenly dense instead of crowding at the middle and thinning
// out at the edge.
export const radial = ({ region, spacing, settings }) => {
  const focus = focusOf(region, settings)
  const [min, max] = regionBounds(region)
  const reach = Math.max(
    focus.distance(new Victor(min.x, min.y)),
    focus.distance(new Victor(max.x, min.y)),
    focus.distance(new Victor(min.x, max.y)),
    focus.distance(new Victor(max.x, max.y)),
  )
  const lines = []
  let inner = spacing
  let band = 0

  while (inner < reach) {
    const outer = Math.min(inner * 2, reach)
    const count = Math.max(4, Math.round((TWO_PI * inner) / spacing))
    const offset = band % 2 === 0 ? 0 : Math.PI / count

    for (let i = 0; i < count; i++) {
      const theta = offset + (i / count) * TWO_PI
      const line = [
        new Victor(
          focus.x + Math.cos(theta) * inner,
          focus.y + Math.sin(theta) * inner,
        ),
        new Victor(
          focus.x + Math.cos(theta) * outer,
          focus.y + Math.sin(theta) * outer,
        ),
      ]

      line.lane = band
      lines.push(line)
    }

    inner = outer
    band++

    if (band > 64) break
  }

  return serpentine(
    clipLinesToRegion(lines, region).map((fragment) =>
      makeStroke(fragment, fragment.lane),
    ),
  )
}

// Rings around a focus, clipped to the shape - a stone dropped in the sand.
export const ripple = ({ region, spacing, settings }) => {
  const focus = focusOf(region, settings)
  const [min, max] = regionBounds(region)
  const reach = Math.max(
    focus.distance(new Victor(min.x, min.y)),
    focus.distance(new Victor(max.x, min.y)),
    focus.distance(new Victor(min.x, max.y)),
    focus.distance(new Victor(max.x, max.y)),
  )
  const lines = []
  let ring = 0

  for (let radius = spacing * 0.5; radius <= reach; radius += spacing) {
    const count = Math.max(24, Math.round((TWO_PI * radius) / (spacing * 0.35)))
    const points = []

    for (let i = 0; i <= count; i++) {
      const theta = (i / count) * TWO_PI

      points.push(
        new Victor(
          focus.x + Math.cos(theta) * radius,
          focus.y + Math.sin(theta) * radius,
        ),
      )
    }

    points.lane = ring
    lines.push(points)
    ring++

    if (ring > 4000) break
  }

  return clipLinesToRegion(lines, region).map((fragment) =>
    makeStroke(fragment, fragment.lane),
  )
}

// Rows of overlapping arcs: fish scales, roof tiles, peacock feathers. Built
// along the fill direction rather than by rotating the shape, so the angle
// control comes for free.
export const scallop = ({ region, spacing, angle, settings }) => {
  const [min, max] = regionBounds(region)
  const theta = (angle * Math.PI) / 180
  const direction = new Victor(Math.cos(theta), Math.sin(theta))
  const normal = new Victor(-Math.sin(theta), Math.cos(theta))
  const center = new Victor((min.x + max.x) / 2, (min.y + max.y) / 2)
  const reach = Math.hypot(max.x - min.x, max.y - min.y) / 2 + spacing
  const radius = Math.max(
    settings?.fillScallopRadius || spacing * 2.5,
    spacing * 0.9,
  )
  const steps = Math.max(8, Math.round((Math.PI * radius) / (spacing * 0.35)))
  const lines = []
  let row = 0

  for (let offset = -reach; offset <= reach; offset += radius) {
    const shift = row % 2 === 0 ? 0 : radius
    let arc = 0

    for (let along = -reach + shift; along <= reach; along += radius * 2) {
      const base = new Victor(
        center.x + direction.x * along + normal.x * offset,
        center.y + direction.y * along + normal.y * offset,
      )
      const points = []

      // half a circle, opening away from the row above
      for (let i = 0; i <= steps; i++) {
        const t = Math.PI + (i / steps) * Math.PI
        const dx = Math.cos(t) * radius
        const dy = Math.sin(t) * radius

        points.push(
          new Victor(
            base.x + direction.x * dx + normal.x * dy,
            base.y + direction.y * dx + normal.y * dy,
          ),
        )
      }

      points.lane = row
      lines.push(points)
      arc++

      if (arc > 2000) break
    }

    row++

    if (row > 2000) break
  }

  return serpentine(
    clipLinesToRegion(lines, region).map((fragment) =>
      makeStroke(fragment, fragment.lane),
    ),
  )
}

// two hatch families crossing each other
export const crossFamily = LANE_FAMILY
