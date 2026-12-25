# faijs error cookbook

English | [中文](error-cookbook.zh.md)

> Minimal repro → root cause → correct form for faijs runtime errors. Every recipe matches the current source behavior; when a message changes, update both sides and the regression tests together.

## E_VALUE

Minimal repro:

```js
const loop = { segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }] }
```

Root cause: a value fails a range/type/domain check (it may also be an angular slot written without units).

Correct form: pass a valid value, and wrap angles explicitly:

```js
const loop = { segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: DEGREE(0), endAngle: DEGREE(180), ccw: true }] }
```

## E_SYNTAX

Minimal repro:

```js
let a = cad.box(10, 10, 10) let b = cad.box(5, 5, 5)
```

Root cause: faijs scripts are one statement per line; a second statement on the same line is rejected. Calling `cad.*` inside `forEach`/`map` callbacks is also rejected as control flow.

Correct form: split statements into lines, and use local `const` arrays with spread or `cad.pattern` for repetition:

```js
let a = cad.box(10, 10, 10)
let b = cad.box(5, 5, 5)
const legs = [a, b]
let u = cad.union(a, ...legs)
```

## E_STATEMENT

Minimal repro:

```js
for (let i = 0; i < 3; i++) { cad.box(1, 1, 1) }
```

Root cause: loops, `switch`, and `try` are not allowed in the statement DSL; use `if` for branching and pattern ops for repetition.

Correct form: write explicit statements or use `cad.pattern`.

## E_REFERENCE

Minimal repro:

```js
let b = cad.box(10, 10, 10)
let c = cad.translate(missing, [1, 0, 0])
```

Root cause: a variable is referenced before declaration or does not exist.

Correct form: declare every variable before use, with a new name at each reassignment.

## E_DIM_BARE_NUMBER

Minimal repro:

```js
let b = cad.box(10, 10, 10)
```

Root cause: a bare numeric dimension works but emits a notice because units are implicit.

Correct form: attach units explicitly:

```js
let b = cad.box(10 * MM, 10 * MM, 10 * MM)
```

## E_DIM_MISMATCH

Minimal repro:

```js
let b = cad.box(10 * MM, 0.5 * INCH, 10)
```

Root cause: a dimension mixes incompatible unit expressions or yields an invalid length.

Correct form: keep every coordinate in one consistent unit scale (mm is the internal unit):

```js
let b = cad.box(10 * MM, 12 * MM, 10 * MM)
```

## E_FILLET_NO_EDGES

Minimal repro:

```js
let f = cad.fillet(cad.box(10, 10, 10), 1)
```

Root cause: `edges` was omitted or empty; the fillet op requires an explicit edge selection.

Correct form: pass `'all'`, an array, or a selector string:

```js
let f = cad.fillet(cad.box(10, 10, 10), 1, { edges: 'all' })
```

## E_SELECTOR_EMPTY

Minimal repro:

```js
let f = cad.fillet(cad.box(10, 10, 10), 1, { edges: '>Z' })
```

Root cause: the selector matched zero entities; the error reports total edge count and the filter counts so the selector can be corrected.

Correct form: use a selector that exists on the shape, such as `'>Z or <Z or |Z'`.

## E_PROFILE_OPEN

Minimal repro:

```js
const p = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }] }] })
```

Root cause: the contour gap exceeds the closure threshold. The error carries contour/segment indices, the gap, and a repair hint. `snapTolerance` is a movement budget (<= 1e-6 mm) for adjacent line endpoints and for arc-to-arc joints (the next parametric arc is projected with `fit: 'endpoints'`); the residual gap after snapping must still be <= 1e-7 mm. `close: true` only bridges numerical gaps up to `closeMaxGap` (mm, default `0.001`); a larger gap raises `E_PROFILE_OPEN`, and reversed adjacent segments are called out explicitly.

Correct form: close the wire explicitly, or provide a repair segment (`threePointArc` / `centerStartEndArc({ fit: 'endpoints' })`) at the reported gap:

```js
const p = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 0, y2: 0 }] }] })
```

## E_PROFILE_WIRE_TRUNCATED

Minimal repro:

```js
const p = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 0, y2: 0 }] }] })
let e = cad.extrude(p, 5)
```

Root cause: `makeWire` silently truncates edges whose endpoint gap exceeds `WIRE_JOIN_TOL` (1e-7 mm), producing an open profile or a zero-solid extrusion. The guard raises `E_PROFILE_WIRE_TRUNCATED` instead of silently returning empty geometry.

Correct form: make the contour endpoints coincide within `1e-7 mm` before `profile`/`extrude`, as in the explicit closing line above.

## E_PROFILE_ARC_INCONSISTENT

Minimal repro:

```js
const loop = { segments: [{ kind: 'centerStartEndArc', cx: 0, cy: 0, radius: 1, startAngle: 0, endAngle: Math.PI, x3: 5, y3: 5 }] }
```

Root cause: the supplied center/radius does not match the start/end points. `fit:'strict'` rejects any mismatch; `fit:'endpoints'` allows projecting the center onto the perpendicular bisector only when the shift/radius change is <= 1e-4 mm.

Correct form: use `threePointArc` for three exact points, or `centerStartEndArc({ fit: 'endpoints' })` when endpoints are authoritative:

```js
const arc = { kind: 'threePointArc', x1: 1, y1: 0, x2: 0, y2: 1, x3: -1, y3: 0 }
```

## E_PROFILE_SEG_FIELD

Minimal repro:

```js
const seg = { kind: 'line', x1: 0, y1: 0 }
```

Root cause: a segment is missing required fields for its `kind`, or carries unsupported fields. The diagnostic lists missing and unsupported fields separately; `check()` runs the same field check for statically resolvable contours. `clockwise` carries a dedicated hint: it was replaced by boolean `ccw` with inverted polarity, and switching `kind: 'arc'` to `centerAngleArc` alone is not enough.

Correct form: supply both endpoints for a line (`x1, y1, x2, y2`) or the exact fields required by the chosen arc/spline kind:

```js
const seg = { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: 0, endAngle: Math.PI, ccw: true }
```

## E_PROFILE_SELF_INTERSECT

Minimal repro:

```js
const p = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 20 },
  { kind: 'line', x1: 20, y1: 20, x2: 0, y2: 20 },
  { kind: 'line', x1: 0, y1: 20, x2: 20, y2: 0 },
  { kind: 'line', x1: 20, y1: 0, x2: 0, y2: 0 },
] }] })
```

Root cause: a closed contour crosses itself or contains overlapping/duplicate segments; extruding it can silently produce `V=0.00` or a wrong volume. Non-adjacent segment intersections are rejected; adjacent segments sharing their joint endpoint are allowed, and a legal major arc is not rejected by itself. `check()` catches pure-line literal contours early with the source line number; all other cases are caught at `run`.

Correct form: give the segment indices and crossing point from the error, then fix the ring order, arc side (`ccw`/`direction`, or a `threePointArc` midpoint placed on the intended side), or remove the duplicated segment:

```js
const p = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },
  { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 20 },
  { kind: 'line', x1: 20, y1: 20, x2: 0, y2: 20 },
  { kind: 'line', x1: 0, y1: 20, x2: 0, y2: 0 },
] }] })
```

## E_PROFILE_ARC_DEGENERATE

Minimal repro:

```js
const loop = { segments: [{ kind: 'centerStartEndArc', cx: 0, cy: 0, x1: 10, y1: 0, x2: -10, y2: 0, direction: 'short' }] }
```

Root cause: the two endpoints are diametrically opposite (a half circle), so `short` / `long` is ambiguous. The error carries a ready-to-paste `threePointArc` repair template with the arc midpoint placed on the circle.

Correct form: replace the segment with the supplied `threePointArc` template, or use an explicit `direction: 'ccw' | 'cw'` / `ccw: true | false`:

```js
const arc = { kind: 'threePointArc', x1: 10, y1: 0, xm: 0, ym: 10, x2: -10, y2: 0 }
```

## E_EXTRUDE_UNKNOWN_OPTION

Minimal repro:

```js
let sk = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 }, { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 }, { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }] })
let s = cad.extrude(sk, { amount: 5 })
```

Root cause: an unknown non-undefined option key was passed to `extrude`; `check()` reports it as well as `run`, before `length` is read as `undefined`. The hint suggests the nearest valid key (`amount` → `length`).

Correct form: use the documented option name, such as `length`, `both: true`, or `through: true`:

```js
let sk = cad.profile({ contours: [{ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }, { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 }, { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 }, { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }] }] })
let s = cad.extrude(sk, { length: 5 * MM })
```

## E_DIM_DIVIDE_BY_UNIT

Minimal repro:

```js
let ratio = (10 + 2) / (4 * MM)
```

Root cause: the rule rejects a confirmed bare number divided by a dimensioned value. If the dividend's dimension is unknown (for example a chain containing `Math.sin`), division is allowed; `length / length` ratios are legal and pass.

Correct form: give both operands the same dimension and use the ratio as a dimensionless number, or keep units explicit on the dividend:

```js
const a = 10 * MM
const b = a * Math.sin(0.5)
const ratio = (b + a) / a
```