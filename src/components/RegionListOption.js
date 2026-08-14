import React, { useState } from "react"
import { useSelector } from "react-redux"
import Button from "react-bootstrap/Button"
import Col from "react-bootstrap/Col"
import Form from "react-bootstrap/Form"
import Row from "react-bootstrap/Row"
import { selectLayerVertices } from "@/features/layers/layersSlice"
import { readRegions } from "@/features/effects/fill/regionRegistry"
import { patterns } from "@/features/effects/fill/patterns"

// how many regions to list before asking the user to say so
const INITIAL_LIMIT = 25

// The list of shapes the fill found, each with its own settings.
//
// Options are only handed the effect's own state, but the shapes are a property
// of the layer's vertices. The fill publishes what it found on every run and
// this reads it back; subscribing to the layer's vertices both keeps that
// current and re-renders the list when the artwork changes.
const RegionListOption = ({ data, onChange }) => {
  const [expanded, setExpanded] = useState(null)
  const [showAll, setShowAll] = useState(false)

  useSelector((state) => selectLayerVertices(state, data.layerId))

  const regions = readRegions(data.id)
  const overrides = data.fillRegions || {}

  if (!regions) {
    return (
      <Row className="mb-1">
        <Col className="text-muted small">
          Shapes are listed once the fill has run.
        </Col>
      </Row>
    )
  }

  if (regions.length === 0) {
    return (
      <Row className="mb-1">
        <Col className="text-muted small">
          No closed shapes found in this layer.
        </Col>
      </Row>
    )
  }

  const update = (id, changes) => {
    const next = { ...overrides }
    const merged = { ...next[id], ...changes }

    // an empty override is the same as no override, and keeping the map sparse
    // means a change to the effect's own settings still reaches this shape
    Object.keys(merged).forEach((key) => {
      if (merged[key] === "" || merged[key] === null) delete merged[key]
    })

    if (Object.keys(merged).length === 0) {
      delete next[id]
    } else {
      next[id] = merged
    }

    onChange({ fillRegions: next })
  }

  const shown = showAll ? regions : regions.slice(0, INITIAL_LIMIT)

  return (
    <>
      <Row className="align-items-center mt-2 mb-1">
        <Col sm={7}>
          <strong>{regions.length} shapes</strong>
        </Col>
        <Col
          sm={5}
          className="text-end"
        >
          {Object.keys(overrides).length > 0 && (
            <Button
              size="sm"
              variant="outline-secondary"
              onClick={() => onChange({ fillRegions: {} })}
            >
              Reset
            </Button>
          )}
        </Col>
      </Row>

      <div className="fill-region-list">
        {shown.map((region) => {
          const override = overrides[region.id] || {}
          const isOpen = expanded === region.id
          const overridden = Object.keys(override).length > 0

          return (
            <div
              key={region.id}
              className="border-bottom py-1"
            >
              <Row className="align-items-center g-1">
                <Col xs="auto">
                  <RegionThumbnail outline={region.outline} />
                </Col>
                <Col>
                  <div
                    className="small"
                    role="button"
                    onClick={() => setExpanded(isOpen ? null : region.id)}
                  >
                    {region.label}
                    <span className="text-muted">
                      {" "}
                      {(region.areaFraction * 100).toFixed(1)}%
                      {region.holes > 0 &&
                        ` · ${region.holes} hole${region.holes > 1 ? "s" : ""}`}
                    </span>
                  </div>
                </Col>
                <Col xs={5}>
                  <Form.Select
                    size="sm"
                    value={override.fillType || ""}
                    onChange={(event) =>
                      update(region.id, { fillType: event.target.value })
                    }
                  >
                    <option value="">
                      same as above ({patterns[data.fillType]?.label})
                    </option>
                    {Object.keys(patterns).map((name) => (
                      <option
                        key={name}
                        value={name}
                      >
                        {patterns[name].label}
                      </option>
                    ))}
                  </Form.Select>
                </Col>
              </Row>

              {isOpen && (
                <Row className="g-1 mt-1 mb-1 ps-4">
                  <Col xs={4}>
                    <Form.Control
                      size="sm"
                      type="number"
                      placeholder={`angle ${data.fillAngle}`}
                      value={override.angle ?? ""}
                      onChange={(event) =>
                        update(region.id, {
                          angle: numberOrNull(event.target.value),
                        })
                      }
                    />
                  </Col>
                  <Col xs={4}>
                    <Form.Control
                      size="sm"
                      type="number"
                      placeholder={`spacing ${data.fillSpacing}`}
                      value={override.spacing ?? ""}
                      onChange={(event) =>
                        update(region.id, {
                          spacing: numberOrNull(event.target.value),
                        })
                      }
                    />
                  </Col>
                  <Col xs={4}>
                    <Form.Control
                      size="sm"
                      type="number"
                      placeholder={`margin ${data.fillMargin}`}
                      value={override.margin ?? ""}
                      onChange={(event) =>
                        update(region.id, {
                          margin: numberOrNull(event.target.value),
                        })
                      }
                    />
                  </Col>
                </Row>
              )}

              {overridden && !isOpen && (
                <div className="small text-muted ps-4">
                  {describe(override)}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {regions.length > INITIAL_LIMIT && (
        <Button
          className="mt-1"
          size="sm"
          variant="link"
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? "show fewer" : `show all ${regions.length}`}
        </Button>
      )}
    </>
  )
}

// a 24 pixel outline of the shape, which is how a user tells shape 43 from 44
const RegionThumbnail = ({ outline }) => {
  if (!outline || outline.length < 3) return null

  const points = outline
    .map(([x, y]) => `${(x * 20 + 2).toFixed(1)},${(y * 20 + 2).toFixed(1)}`)
    .join(" ")

  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <polygon
        points={points}
        fill="rgba(0,0,0,0.08)"
        stroke="currentColor"
        strokeWidth="1"
      />
    </svg>
  )
}

const numberOrNull = (value) => (value === "" ? null : parseFloat(value))

const describe = (override) =>
  Object.entries(override)
    .filter(([key]) => key !== "fillType")
    .map(([key, value]) => `${key} ${value}`)
    .join(" · ")

export default RegionListOption
