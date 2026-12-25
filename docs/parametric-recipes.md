# faijs parametric recipes

English | [中文](parametric-recipes.zh.md)

> Verified modelling recipes with runnable snippets and applicability boundaries.

## Multi-corner fillet plate: box minus (box minus cylinder)

Applicability: quick subtraction-fillet tool for plates with concentric corner rounds (053 / 057). The outer box and tool box share the same top/bottom faces so the subtraction leaves a clean concave radius.

```js
let base = cad.box(60, 40, 5)
let tool = cad.box(60, 40, 5, { pnt: [0, 0, 5] })
let cyl = cad.cylinder(6, 20, { pnt: [10, 10, 0] })
let cutTool = cad.subtract(tool, cyl)
let plate = cad.subtract(base, cutTool)
```

Boundary: the cylinder must penetrate both top and bottom of the tool volume; if the plate is later unioned with other solids, run the fillet before the union.

## Exact STEP-arc rebuild: threePointArc or centerStartEndArc({ fit: 'endpoints' })

Applicability: rebuilding a contour whose endpoints are exact STEP values while the supplied center/radius is rounded (041 A[1]). `threePointArc` takes three exact points; `centerStartEndArc` with `fit: 'endpoints'` keeps the supplied center/radius and moves line endpoints only when the residual stays within `1e-7 mm`.

```js
let loop = { segments: [
  { kind: 'line', x1: 25.375, y1: 240, x2: 24.38001178996, y2: 239.9 },
  { kind: 'threePointArc', x1: 24.38001178996, y1: 239.9, x2: 24.38001178996, y2: 240.9, x3: 23.380011789959, y3: 239.9 },
] }
const profile = cad.profile({ contours: [loop] })
```

Boundary: if both sides are parametric arcs, `snapTolerance` (up to `1e-6 mm`) can project the next arc with `fit: 'endpoints'` only when the residual stays within `1e-7 mm`; for larger hand-rounded centres use `threePointArc` or `centerStartEndArc({ fit: 'endpoints' })` with exact endpoints. `close: true` only bridges numerical gaps up to `closeMaxGap` (default `0.001 mm`); a larger gap is rejected as `E_PROFILE_OPEN`. Self-intersecting or overlapping closed contours are rejected with `E_PROFILE_SELF_INTERSECT`.

## Closed slot from centre points: `slotSegments`

Applicability: a stadium / capsule slot defined by two cap centres and a radius. `slotSegments` returns the closed CCW four-segment ring (two tangent lines and two `threePointArc` half-circles); the centres must be more than `2 * r` apart. Segments are plain data and never consume handles; `segLine(x1, y1, x2, y2)` builds a single line segment in the same style.

```js
const capDist = 20 * MM
const r = 5 * MM
const slot = cad.profile({ contours: [{ segments: cad.slotSegments(0, 0, capDist, 0, r) }] })
const plate = cad.extrude(slot, { length: 4 * MM })
let lineSeg = cad.segLine(0, 0, 10 * MM, 0)
```

Boundary: equal centres (a full circle) or overlapping caps raise `E_VALUE`; use `threePointArc` pairs around one centre for a round hole. The resulting profile is a 2D terminal reusable by multiple `extrude` calls.

## Tooling from bounds or axis endpoints: `box({ from, to })` and `cylinder(radius, { from, to })`

Applicability: cutters written from drawing intervals (`[z0, z1]`, `[x0, x1]`) or hole entrance/exit points, avoiding manual `pnt + size` arithmetic and `cylinder → rotate → alignTo` chains. `from`/`to` are diagonal corners for a box (reversed components raise `E_BOX_INVERTED_BOUNDS`) and axis endpoints for a cylinder (coincident endpoints raise `E_CYLINDER_ZERO_AXIS`).

```js
const slotTool = cad.box({ from: [0, -0.1 * MM, -10 * MM], to: [10 * MM, 0.76 * MM, 10 * MM] })
const holeTool = cad.cylinder(2 * MM, { from: [5 * MM, -32.4 * MM, 0], to: [5 * MM, -27.4 * MM, 0] })
```

Boundary: do not mix `{ from, to }` with positional `width/depth/height` or `height/dir/pnt` options (`E_ARGS_FORM`). `segments` only affects the preview mesh; pass `--linear-deflection` / `--angular-deflection` to CLI `run` when exported STL density matters.