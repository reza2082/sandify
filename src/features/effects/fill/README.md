# Fill

Draws a pattern inside the closed shapes of a layer.

Imported SVG artwork reaches sandify as outlines: `SVGImport` linearizes every
element and merges the lot into one Eulerian trail, so a filled drawing arrives
as the boundary of its shapes and nothing else. This effect finds the shapes
those outlines enclose, lays a pattern inside each one, and hands back a single
continuous path — the ball never lifts, so everything drawn, travel included,
has to be one unbroken line.

## The pieces

| File | What it does |
|---|---|
| `regions.js` | Recovers the closed shapes from a flat vertex path, with holes and measurements |
| `clip.js` | Cuts a polyline down to the part inside a shape |
| `strokes.js` | Rows, serpentine ordering, contour offsets, wobble and smoothing |
| `patterns.js` | The pattern registry, and the contour-based fills |
| `organic.js` | The patterns that are not built from straight lines |
| `connect.js` | Orders the strokes and joins them into one path |
| `regionRegistry.js` | Publishes what was found, so the editor can list the shapes |

`../Fill.js` is the effect itself: options, caching, and the per-shape settings.

## How shapes are recovered

The incoming path is one polyline containing bridges the Eulerian merge
introduced, traversed twice. Handing that to a fill rule as a single closed path
gives nonsense — adjacent shapes that share a merged border checkerboard under
even-odd and wind arbitrarily under nonzero.

So the path is walked with a stack instead (`extractLoops`). Every time the pen
returns to a vertex it has already visited, the piece between the two visits is
a closed loop. Bridges are retraced end to end, enclose no area, and drop out on
their own. The loops are then composited with a fill rule — even-odd by default,
because after a merge the winding of a ring is not trustworthy and even-odd
depends only on containment.

## Travel

A move between two strokes is drawn in the sand exactly like the strokes. Three
kinds of ground are legal: sand not yet filled, the shape's own border where a
groove already runs, and open table between separate shapes. Where a straight
line would leave the shape, the ball walks the border instead. Length is never
the reason to refuse a route.

Rows are declared by the pattern, never guessed from geometry — rows of fish
scales overlap and a woven pattern has no single direction. Every other row is
drawn in reverse so the ball works back and forth.

## Working around clipper2-js

Three parts of `clipper2-js@1.2.4` are unusable, verified against the library
directly. `common/clipper.js` documents each and works around it:

- `pointInPolygon` misreports — it returned "on the edge" for points well inside
  and well outside a square.
- `executePolyTree` returns false and leaves the tree empty, so hole nesting is
  derived from winding and containment.
- `InflatePaths`/`ClipperOffset` distort badly — a square inset by 10 came back
  as a non-square — so offsetting is built out of `Union`, which is sound.
- Open-path intersection drops most lines crossing a complex polygon: an Iran
  map produced 10 fragments where 52 lines genuinely crossed it. Line clipping
  is computed directly in `clip.js`, over an indexed set of edges.

`Union` is correct and is used as-is.

## Limits

A fill can ask for far more points than a table could draw, so each shape gets a
share of a point budget in proportion to its size and its spacing is raised
until the fill fits. Only unreasonable settings meet this. Results are cached
against the options and a fingerprint of the incoming path, and nothing is
computed at all while a layer is being dragged.
