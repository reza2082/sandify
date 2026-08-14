import { LRUCache } from "lru-cache"
import { regionLabel } from "./regions"

// The region list in the effect editor needs to know which regions exist, but
// an option component only ever sees the effect's own state - regions are a
// function of the layer's vertices, which options never receive.
//
// The effect publishes a summary of what it found on each run, and the editor
// reads it back. Only identity and shape summaries are stored, never the full
// vertex arrays.
const registry = new LRUCache({ max: 32 })

export const publishRegions = (effectId, regions, bounds) => {
  if (!effectId) return

  const totalArea = regions.reduce((total, region) => total + region.area, 0)

  registry.set(
    effectId,
    regions.map((region) => ({
      id: region.id,
      index: region.index,
      label: regionLabel(region, bounds, totalArea),
      areaFraction: totalArea > 0 ? region.area / totalArea : 0,
      holes: region.holes.length,
      outline: outlineFor(region),
    })),
  )
}

export const readRegions = (effectId) => registry.get(effectId) || null

export const clearRegions = (effectId) => registry.delete(effectId)

// a coarse outline for the thumbnail in the region list, normalized into a unit
// box; enough to tell one region from another at 24 pixels
const outlineFor = (region, maxPoints = 40) => {
  const ring = region.outer
  const step = Math.max(1, Math.floor(ring.length / maxPoints))
  const [min, max] = region.bounds
  const width = max.x - min.x || 1
  const height = max.y - min.y || 1
  const points = []

  for (let i = 0; i < ring.length; i += step) {
    points.push([(ring[i].x - min.x) / width, (ring[i].y - min.y) / height])
  }

  return points
}
