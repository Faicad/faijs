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

Root cause: the contour gap exceeds the closure threshold. The error carries contour/segment indices, the gap, and a repair hint. `snapTolerance` is only a movement budget for adjacent line endpoints (<= 1e-6 mm), and the residual gap after snapping must still be <= 1e-7 mm; two parametric arcs never snap.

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

Root cause: a segment is missing required fields for its `kind`.

Correct form: supply both endpoints for a line (`x1, y1, x2, y2`) or the exact fields required by the chosen arc/spline kind.