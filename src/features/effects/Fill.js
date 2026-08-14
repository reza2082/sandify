import { LRUCache } from "lru-cache"
import { pick } from "lodash"
import Effect from "./Effect"
import { offsetRegion } from "@/common/clipper"
import { cloneVertices, findBounds } from "@/common/geometry"
import { deriveRegions } from "./fill/regions"
import { getPattern, patternChoices } from "./fill/patterns"
import { connectStrokes } from "./fill/connect"
import { finishStrokes } from "./fill/strokes"
import { publishRegions } from "./fill/regionRegistry"

// Filling a shape produces far more points than it consumes, so the work is
// cached; the key covers every option plus a fingerprint of the incoming path.
const cache = new LRUCache({
  max: 20,
  sizeCalculation: (vertices) => Math.max(1, vertices.length),
  maxSize: 500000,
})

// A groove cannot be narrower than the ball that cuts it, and a spacing of
// nearly zero would generate lines until the browser gave up.
const MIN_SPACING = 0.25
const SPACING_FLOOR_RATIO = 1 / 2000
const MAX_STROKES = 20000
const MAX_POINTS = 250000

// Curved patterns sample along themselves at a fraction of the spacing, so the
// points a shape needs go up with the square of how fine the fill is: roughly
// its area divided by the spacing squared. This is that constant, measured
// against the heaviest of the patterns rather than guessed.
const POINTS_PER_CELL = 3

const options = {
  fillType: {
    title: "Fill",
    type: "dropdown",
    choices: patternChoices,
  },
  fillSpacing: {
    title: "Spacing",
    min: MIN_SPACING,
    step: 0.5,
  },
  fillAngle: {
    title: "Angle",
    min: 0,
    max: 360,
    step: 5,
    isVisible: (model, state) => getPattern(state.fillType).usesAngle,
  },
  fillCrossAngle: {
    title: "    Second angle",
    min: 0,
    max: 180,
    step: 5,
    isVisible: (model, state) => state.fillType === "cross",
  },
  fillWaveLength: {
    title: "\u00A0\u00A0\u00A0\u00A0Wave length",
    min: 0,
    step: 1,
    isVisible: (model, state) => usesSetting(state, "fillWaveLength"),
  },
  fillWaveDepth: {
    title: "\u00A0\u00A0\u00A0\u00A0Wave depth",
    type: "slider",
    min: 0,
    max: 3,
    step: 0.1,
    isVisible: (model, state) => usesSetting(state, "fillWaveDepth"),
  },
  fillFlowScale: {
    title: "\u00A0\u00A0\u00A0\u00A0Field size",
    type: "slider",
    min: 0.2,
    max: 4,
    step: 0.1,
    isVisible: (model, state) => usesSetting(state, "fillFlowScale"),
  },
  fillFlowTurns: {
    title: "\u00A0\u00A0\u00A0\u00A0How much it bends",
    type: "slider",
    min: 0,
    max: 3,
    step: 0.1,
    isVisible: (model, state) => usesSetting(state, "fillFlowTurns"),
  },
  fillFocusX: {
    title: "\u00A0\u00A0\u00A0\u00A0Focus across",
    type: "slider",
    min: 0,
    max: 100,
    isVisible: (model, state) => usesSetting(state, "fillFocusX"),
  },
  fillFocusY: {
    title: "\u00A0\u00A0\u00A0\u00A0Focus up",
    type: "slider",
    min: 0,
    max: 100,
    isVisible: (model, state) => usesSetting(state, "fillFocusY"),
  },
  fillScallopRadius: {
    title: "\u00A0\u00A0\u00A0\u00A0Scale size",
    min: 0,
    step: 0.5,
    isVisible: (model, state) => usesSetting(state, "fillScallopRadius"),
  },
  fillWobble: {
    title: "Wobble",
    type: "slider",
    min: 0,
    max: 1,
    step: 0.05,
  },
  fillSmooth: {
    title: "Smoothing",
    type: "slider",
    min: 0,
    max: 1,
    step: 0.05,
  },
  fillSeed: {
    title: "Random seed",
    min: 1,
    isVisible: (model, state) =>
      getPattern(state.fillType).usesSeed || state.fillWobble > 0,
  },
  fillMargin: {
    title: "Margin",
    min: 0,
    step: 0.5,
  },
  fillRule: {
    title: "Overlapping shapes",
    type: "dropdown",
    choices: { evenodd: "punch holes", nonzero: "merge" },
  },
  fillBorder: {
    title: "Border",
    type: "dropdown",
    choices: {
      auto: "auto",
      before: "before fill",
      after: "after fill",
      none: "none",
    },
    isVisible: (model, state) => !getPattern(state.fillType).tracesBoundary,
  },
  fillKeepOriginal: {
    title: "Keep original lines",
    type: "checkbox",
  },
  // declared last: the editor renders options in the order they appear here,
  // and the shape list is the tallest thing in the panel
  fillRegions: {
    title: "Shapes",
    type: "regionList",
  },
}

// true when the pattern in use exposes this setting
const usesSetting = (state, key) =>
  (getPattern(state.fillType).settings || []).includes(key)

export default class Fill extends Effect {
  constructor() {
    super("fill")
    this.label = "Fill"
    this.description =
      "Fills the closed shapes in a layer with a pattern. Imported SVG artwork is drawn as outlines only; this finds the shapes those outlines enclose - keeping any holes empty - and lays a pattern inside each one, connected into a single continuous path."
    this.randomizable = false
  }

  getInitialState() {
    return {
      ...super.getInitialState(),
      fillType: "hatch",
      fillSpacing: 4,
      fillAngle: 0,
      fillCrossAngle: 90,
      fillWaveLength: 0,
      fillWaveDepth: 1,
      fillFlowScale: 1,
      fillFlowTurns: 1,
      fillFocusX: 50,
      fillFocusY: 50,
      fillScallopRadius: 0,
      fillWobble: 0,
      fillSmooth: 0,
      fillSeed: 1,
      fillMargin: 0,
      fillRule: "evenodd",
      fillBorder: "auto",
      fillKeepOriginal: true,
      fillRegions: {},
    }
  }

  getOptions() {
    return options
  }

  getVertices(effect, layer, vertices) {
    if (!vertices || vertices.length < 4) return vertices

    // dragging the layer should never pay for a full fill
    if (effect.dragging || layer?.dragging) return vertices

    const key = this.cacheKey(effect, vertices)
    const cached = cache.get(key)

    if (cached) return cloneVertices(cached)

    const filled = this.buildFill(effect, vertices)

    if (filled.length > 1) cache.set(key, filled)

    return cloneVertices(filled)
  }

  buildFill(effect, vertices) {
    const bounds = findBounds(vertices)
    const diagonal = Math.hypot(
      bounds[1].x - bounds[0].x,
      bounds[1].y - bounds[0].y,
    )
    const spacing = Math.max(
      effect.fillSpacing ?? 4,
      MIN_SPACING,
      diagonal * SPACING_FLOOR_RATIO,
    )
    const regions = deriveRegions(vertices, { fillRule: effect.fillRule })
    const totalArea = regions.reduce((total, region) => total + region.area, 0)

    publishRegions(effect.id, regions, bounds)

    // not filled artwork - a line drawing, or a path that encloses nothing
    if (regions.length === 0) return vertices

    const groups = []
    let strokeCount = 0
    let points = 0

    for (const region of regions) {
      if (strokeCount > MAX_STROKES || points > MAX_POINTS) break

      const settings = this.settingsFor(effect, region, totalArea)
      const pattern = getPattern(settings.fillType)

      // a margin can pinch a region into several pieces; each is filled
      for (const piece of settings.regions) {
        const filled = pattern.generate({
          region: piece,
          spacing: settings.spacing,
          angle: settings.angle,
          settings: effect,
          seed: effect.fillSeed ?? 1,
        })
        const kept = finishStrokes(filled, {
          spacing: settings.spacing,
          wobble: effect.fillWobble ?? 0,
          smooth: effect.fillSmooth ?? 0,
          seed: effect.fillSeed ?? 1,
          region: piece,
        })
        const bordered = this.applyBorder(kept, settings, pattern, piece)

        if (bordered.length === 0) continue

        for (const stroke of bordered) points += stroke.points.length
        strokeCount += bordered.length
        groups.push({ region: piece, strokes: bordered })
      }
    }

    if (groups.length === 0) return vertices

    const connected = connectStrokes(groups, { spacing })

    return effect.fillKeepOriginal ? [...vertices, ...connected] : connected
  }

  // resolves the settings for one region: its own overrides layered over the
  // effect-wide defaults
  settingsFor(effect, region, totalArea) {
    const override = effect.fillRegions?.[region.id] || {}
    const margin = override.margin ?? effect.fillMargin ?? 0
    const inset = margin > 0 ? offsetRegion(region, -margin) : [region]

    return {
      // a margin larger than the region leaves nothing to fill
      regions: inset.length > 0 ? inset : [],
      fillType: override.fillType ?? effect.fillType,
      spacing: Math.max(
        override.spacing ?? effect.fillSpacing ?? 4,
        MIN_SPACING,
        this.spacingFloor(region, totalArea),
      ),
      angle: override.angle ?? effect.fillAngle ?? 0,
      border: override.border ?? effect.fillBorder ?? "auto",
    }
  }

  // The finest a shape may be filled before the path stops being something a
  // table could draw. Each shape gets a share of the point budget in proportion
  // to its size, and the spacing is raised until the fill fits that share.
  //
  // The cost is measured against the shape's bounding box rather than its area,
  // because a pattern is generated across the box and only then clipped: rings
  // around a focus cover the whole box even when the shape they land in is a
  // sliver. Judging by area let a tiger at a quarter of a millimetre ask for a
  // million points and two and a half minutes.
  spacingFloor(region, totalArea) {
    if (!(totalArea > 0) || !(region.area > 0)) return 0

    const [min, max] = region.bounds
    const boxArea = (max.x - min.x) * (max.y - min.y)
    const share = MAX_POINTS * (region.area / totalArea)

    if (!(boxArea > 0) || !(share > 0)) return 0

    return Math.sqrt(boxArea / (POINTS_PER_CELL * share))
  }

  // The groove drawn second is the one that survives where two cross, so
  // whether the border comes before or after the fill changes how the edge
  // reads: last gives a crisp outline, first leaves it nibbled.
  //
  // Left to itself, that choice is made per ring rather than for the shape as a
  // whole. A hole sits in the middle of the fill, so going back for it once the
  // fill is down means dragging the ball across finished work; drawn first, the
  // ball reaches it over sand that has yet to be filled and leaves no mark. The
  // outer ring has no such problem - it can always be reached along the edge -
  // so it is kept for last, where it reads as a crisp outline.
  applyBorder(strokes, settings, pattern, region) {
    if (pattern.tracesBoundary) return strokes

    const order = settings.border

    if (order === "none") return strokes

    const outer = ringStroke(region.outer)
    const holes = region.holes.map(ringStroke)

    if (order === "before") return [outer, ...holes, ...strokes]
    if (order === "after") return [...strokes, outer, ...holes]

    // left to itself, each hole is drawn wherever the ball already passes
    // nearest to it, and the outer edge is saved for last
    return [
      ...holes.map((hole) => ({ ...hole, role: "floating" })),
      ...strokes,
      outer,
    ]
  }

  cacheKey(effect, vertices) {
    const opts = pick(effect, Object.keys(this.getOptions()))
    const last = vertices[vertices.length - 1]
    const middle = vertices[Math.floor(vertices.length / 2)]

    // a fingerprint rather than the path itself; hashing every vertex on each
    // keystroke would cost more than the fill it protects
    const signature = [
      vertices.length,
      vertices[0].x.toFixed(3),
      vertices[0].y.toFixed(3),
      middle.x.toFixed(3),
      middle.y.toFixed(3),
      last.x.toFixed(3),
      last.y.toFixed(3),
    ].join(",")

    return JSON.stringify({
      signature,
      opts,
      regions: effect.fillRegions || {},
    })
  }
}

// one of the region's rings, drawn as a closed stroke
const ringStroke = (ring) => ({
  points: [...ring, ring[0]],
  lane: -1,
  closed: true,
  reorderable: true,
  border: true,
})
