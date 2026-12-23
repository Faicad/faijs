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

Boundary: if both sides are parametric arcs, do not rely on `snapTolerance`; use `threePointArc` or `centerStartEndArc({ fit: 'endpoints' })` with exact endpoints. A residual gap above `WIRE_JOIN_TOL` (1e-7 mm) is rejected as `E_PROFILE_OPEN`/`E_PROFILE_WIRE_TRUNCATED`.