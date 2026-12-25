# faijs modelling cheat sheet (what I want to do → which op)

English | [中文](op-index.zh.md)

> The goal of this page: **read it and you can write a `.faijs` that runs**. The first half is the common-sense conventions for authoring scripts, the second half maps intents to ops. Full signatures, parameters and error codes for a single op live in `ops-api-inventory.md` (sorted by op name, 190 KB — open it only when you need an obscure parameter).
>
> Defaults and obvious usage are not repeated here; everything written here is the shape you get by writing it the obvious way. Those shapes are expected to run as written — when one does not, follow §10 instead of working around it in the script.

## 1 Read this before writing a script

- **One op per line, a variable is a part.** A script is a flat statement sequence (`let p = cad.xxx(...)`); wrapping it in `export default` is legal but unnecessary. `for` / `while` / `switch` / `try` are rejected (`if` is allowed); repeat with a pattern op, or write more lines.
- **Units are mm, +Z is up, every angle is in radians.** Bare numbers are read as mm and as radians — they run, but each one emits a notice; write `20 * MM` when you want it silent, and write degrees as `DEGREE(90)`. Predeclared constants: `MM`, `CM`, `INCH`, `DEGREE` (= π/180, callable as `DEGREE(x)`), `RADIAN` (callable as `RADIAN(x)`; `x * DEGREE` / `x * RADIAN` remain only as deprecated compatibility forms).
- **The artifact is whatever nobody consumed.** No export statement: when execution ends, every variable that is the last writer and was not consumed by a later op is a terminal part, and the host / CLI exports the terminals.
- **Ops that return a shape consume their inputs** — unless the input or the output is 2D. After `cad.union(a, b)` a further reference to `a` reports `was already consumed`; keep it with a standalone `a.keep()` line. Ops returning numbers (`volume` / `area` / `bboxMax`…) do not consume, and neither do ops whose inputs and outputs are all non-volumetric (a sketch, a face, a wire) — see §2 and §6.
- **Sketch figures are centred on `at`** (default: the sketch origin): `rect(60, 40)` spans u ∈ [−30, 30], v ∈ [−20, 20]. Primitive ops do not share this convention — see §9.
- **Chained form is the default**: write `p.fillet({...})` rather than `cad.fillet(p, {...})` (they are the same thing).
- **Three named planes** (sketch u / v against world axes; the normal is the default extrude direction):

| Plane | Sketch u | Sketch v | Face normal |
|:--|:--|:--|:--|
| `'XY'` | +X | +Y | +Z |
| `'XZ'` | +X | +Z | −Y |
| `'YZ'` | +Y | +Z | +X |

For an arbitrary frame: `cad.beginSketch({ origin: [0, 0, 10], normal: [0, 0, 1] })` (`origin` and `normal` go together).

- **Named plane mapping**: `plane:'XZ'` maps section-local `(u,v)` to world `(x=u, z=v)`, so a section with `v >= 0` falls on the +Z half-side; `plane:'XY'` maps to `(x=u, y=v)`.
- **`revolve` start phase**: θ is measured from +Y toward +Z (the same convention as STEP `AXIS2_PLACEMENT_3D`'s `atan2(z,y)`), and the `revolve` start generatrix sits at θ=90°. With the start generatrix pointing along +Z, θ=90°; to align a model with sector gaps or spokes to that reference, the angular compensation is `-90°`.

## 2 Sketch → solid (the default way to make a part)

Any part with a well-defined section starts as a sketch: `cad.beginSketch(plane)` returns a builder, figure methods append to the profile in order, and a terminal method yields the solid. The whole chain as one statement is the idiom.

```js
// Flange: Φ80 disc, Φ20 centre bore, four Φ8 bolt holes, centre boss
let flange = cad.beginSketch('XY')
  .circle(40)
  .circle(10, { hole: true })
  .circle(4, { at: [28, 0], pattern: { mode: 'polar', count: 4 }, hole: true })
  .extrude(8)
let boss = cad.beginSketch({ origin: [0, 0, 8], normal: [0, 0, 1] }).circle(14).extrude(10)
let part = flange.join(boss)
```

| Figure method | Positional order | Notes |
|:--|:--|:--|
| `rect(w, d)` | width, depth | rectangle |
| `roundedRect(w, d, r)` | width, depth, radius | same radius on all four corners |
| `circle(r)` | radius | |
| `ellipse(rx, ry)` | both semi-axes | |
| `polygon(n, r)` | sides, circumradius | a vertex points at +u when n = 6 |
| `slot(w, d)` | straight length, slot width | obround, half-round ends |
| `trapezoid(w, h, a1)` | bottom, height, bottom-left angle (radians) | |
| `line(from, to)` · `polyline(pts)` · `arc(cx, cy, r, a0, a1)` · `bspline(pts)` | | pen figures for custom outlines |
| `moveTo` · `lineTo` · `arcTo(r, x, y)` · `close()` | | cursor pen |
| `point(x, y)` | | participates in constraints, never in the outline |

- Every figure accepts `{ at: [u, v], hole: true }`; `hole: true` is `mode: 's'` (a hole). **Holes are decided by containment**: a loop inside another loop is a hole, no extra declaration needed.
- Several instances of one figure: `{ pattern: { mode: 'linear' | 'grid' | 'polar', ... } }` (polar spreads over the full circle by default) or `{ sites: [[u, v], ...] }` (absolute table); the two are mutually exclusive. The mode tag may be written `mode`, `kind` or `type` — all three are the same slot.
- Terminals (yield the solid straight away): `.extrude(height)` along the face normal; `.revolve(angleRad)` about the sketch local X axis; `.sweep(spine)`; `.loft(otherSection)`. `.build()` yields the flat face only, to be handed to `cad.extrude` / `cad.revolve` / `cad.sweep`.
- **A sketch is 2D, so it is never consumed**: the same `f` can be extruded twice (`cad.extrude(f, 10)` then `cad.extrude(f, 6)`). Once it feeds a solid it is hidden automatically (`hiddenSource: 'implicit'`), so the source outline is not drawn on top of the body; write `f.keep()` on its own line to bring it back.
- For an **open** curve (a sweep spine or path) write `cad.wire([[x, y, z], ...])` or `cad.wireFromEdges([...])`.

## 3 Extrude / revolve / sweep / loft

| I want to… | Write |
|:--|:--|
| Extrude a face by a length | `cad.extrude(face, { length: 12 })`, or `cad.extrude(face, [0, 0, 12])`; default is the face normal |
| Extrude both ways | `cad.extrude(face, { length: 8, backwardLength: 4 })` |
| Extrude up to a face | `cad.extrude(face, { upTo: '>Z', baseFeature: base })` |
| Extrude backwards | `cad.extrude(face, { length: 12, mode: 'backward' })` |
| Revolve into a body | `cad.revolve(profile, { axis: [0, 0, 1], angle: Math.PI / 2 })` (radians, default 2π) |
| Sweep a constant section along a path | `cad.sweep(section, spine)` |
| Skin between two sections | `cad.loft([sec1, sec2])` |

- The `revolve` section plane **must contain the axis**: with the axis perpendicular to the section the profile just spins in its own plane and is rejected with `E_REVOLVE_ZERO_THICKNESS`. To revolve about Z, draw the section on `'XZ'` or `'YZ'`.
- `sweep` takes a face or a closed wire as the section and a wire as the spine; G0 corners are mitred automatically, no manual corner filling.

## 4 Modifying: booleans, fillets, shells, holes

```js
let plate = cad.beginSketch('XY').rect(60, 40).extrude(10)
let p2 = plate.fillet({ edges: '|Z', radius: 3 })    // four vertical edges, R3
let p3 = p2.cut(cad.cylinder(4, 30))                 // through hole
```

| I want to… | Write |
|:--|:--|
| Merge | `a.join(b)` · `cad.union(a, b)` |
| Subtract | `a.cut(b, c)` · `cad.subtract(a, b, c)` (the first one is the body) |
| Intersect | `a.intersect(b)` · `cad.intersect(a, b)` |
| Generic boolean (body list + tool list + operation) | `cad.boolean([a, b], [tool], 'common')` (CadQuery family; the operation is `'union'` / `'cut'` / `'common'`) |
| Cut by a plane | `cad.splitByPlane(p, { point: [0, 0, 5], normal: [0, 0, 1] })` → `{ positive, negative }` |
| Round | `a.fillet({ edges: '\|Z', radius: 3 })`; variable radius `cad.filletVariable(a, '\|Z', 1, 4)` |
| Chamfer | `a.chamfer({ edges: '>Z', type: 'equal', width: 1 })` |
| Shell | `a.shell({ openFaces: '>Z', thickness: 2 })` (the result is still a solid) |
| Drill along +Z | `a.hole({ at: [20, 0], radius: 3 })` (through by default, `depth` for blind) |
| Pocket | `a.pocket({ profile: cad.wire([...], { closed: true }), depth: 3 })`, or extrude a sketch and subtract |

**Referring to faces / edges**: CadQuery selector strings, never indices.

| Selector | Selects |
|:--|:--|
| `'>Z'` / `'<Z'` | faces whose normal points +Z / −Z; on edges, the ones at max / min Z |
| `'\|Z'` | faces: normal parallel to Z; edges: vertical edges parallel to Z |
| `'#Z'` | perpendicular to Z |
| `'>Z[0]'` | the first when several are tied |
| `'%PLANE'` · `'%CYLINDER'` | filter by surface type |
| `'X' 'Y' 'Z' 'XY' 'XZ' 'YZ'` | directions; combine with `and` / `or` / `not` / `except` |

- The named views `front` / `back` / `left` / `right` / `top` / `bottom` follow CadQuery (`top` = max +Y, not +Z) — when unsure, write the axis-explicit form such as `'>Z'`.
- Seam edges are not part of the candidate set: a cylindrical hole wall carries a seam edge that belongs to no pair of faces, and it is skipped when the selector expands. `'|Z'` on a part that already has holes therefore selects exactly the outer vertical edges — fillet before or after drilling, both work.

## 5 Patterns, mirroring, transforms

| I want to… | Write |
|:--|:--|
| Linear pattern | `cad.linearPattern(p, [1, 0, 0], 4, 20)` (direction, count incl. original, spacing) |
| Circular pattern | `cad.circularPattern(p, [0, 0, 1], 6)` (full circle by default; about `center`, origin by default) |
| Grid pattern | `cad.gridPattern(p, [1, 0, 0], [0, 1, 0], 3, 2, 20, 20)` |
| Translate (pure translation) | `cad.translate(p, [10, 0, 0])` (also `{ offset }` / `(dx, dy, dz)`) |
| Rotate (axis-angle) | `cad.rotate(p, DEGREE(30), { axis: [0, 0, 1], at: [0, 0, 0] })` — the angle is the second positional argument (radians) |
| Rotate (Euler / arbitrary orientation) | Compose per-axis `cad.rotate` calls (X/Y/Z once each), or `cad.place(p, { rotation: [x,y,z,w], position })` with a quaternion; legacy `rotate_euler` is deprecated |
| Place (rigid rotation + translation) | `cad.place(p, { rotation: [x,y,z,w], position: [10, 0, 0] })` — rotate about local origin, then translate; no scale |
| Scale (pure scaling) | `cad.scale(p, 2)` (uniform) or `cad.scale(p, [2, 1.5, 0.5], { center: [0, 0, 0] })`; `[s,s,s]` is equivalent to scalar; legacy `scale3d` is a deprecated alias |
| Full affine transform | `cad.applyMatrix(p, matrix)` — translate + rotate + scale + shear fallback |
| Mirror | `cad.mirror(p, { normal: [1, 0, 0], at: [0, 0, 0] })` (`at` is a point on the mirror plane, origin by default) |
| Mirror into one body | `cad.mirrorJoin(p, { normal: [1, 0, 0] })` |
| Sit on a table / centre it | `cad.alignTo(p, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })` (anchor `min`/`center`/`max` plus a target coordinate; omitted axes stay put, all axes in one pass) |

Circular patterns and `rotate` pivot about an axis through the **origin** by default, not the part centre. To spin a part about itself, pass `center` / `at` (or combine `place` rotation/position), or move the part near the origin first.

## 6 Measurement

| I want to… | Write |
|:--|:--|
| Volume / area / curve length | `cad.volume(p)` · `cad.area(face)` · `cad.length(curve)` |
| Bounding box / centre of mass | `cad.bboxMin(p)` · `cad.bboxMax(p)` · `cad.centerOfMass(p)` |
| Section area | `cad.area(cad.sectionByPlane(p, { point: [0, 0, 5], normal: [0, 0, 1], as: 'faces' }))` |
| Exact section segments (LINE/arc params, angles in radians) | `cad.sections(p, { plane: { axis: 'z' }, levels: [1] }).levels[0].rings[0].segments` |
| Band cross-section profiles (prismatic reverse modelling) | `cad.bandProfiles(p, { axis: 'z' })` · `cad.formatBandProfilesSummary(bp)` · `cad.sliceBandProfiles(bp, { band: 0 })` |
| Face / edge / vertex counts | `cad.faceCount(p)` · `cad.edgeCount(p)` · `cad.vertexCount(p)` |
| Validity | `cad.isValid(p)` |

Measuring a shape into a variable does not create a part, and measuring does not consume its input. **Taking a section does not eat the body either**: `cad.sectionByPlane(p, …)` yields 2D geometry (curves, or a planar face) — it is not a part and does not consume `p`, which stays a usable solid terminal; write `sec.keep()` if you want the section face drawn.

## 7 Import, export, drawings

- Scripts **do not write files**: the host / CLI exports terminals (`faijs run x.faijs --out y.step`, also `stl` / `3mf`).
- When you need text or bytes: `cad.exportStep(p)` · `cad.exportStl(p, { ascii: true })` · `cad.export3mf(p)` · `cad.exportBrep(p)`.
- Reading geometry: `cad.import_step({ path })` · `cad.import_brep(text)`; profiles from files `cad.svgExtrude(...)` · `cad.dxfExtrude(...)`; read-only assembly placement metadata `cad.stepPlacements(shape)` (kernel/`faceDetails` are already world coordinates — never multiply `location` again); the canonical export name is `cad.exportStep(shape, { path })`.
- Boolean-diff diagnosis: `cad.booleanDiagnose(a, b)` (bidirectional cut, sliver/tolerance attribution, inputs not consumed).
- Raster / drawing: `cad.toPNG(...)` · `cad.toSVG(...)` · `cad.projectView(...)` · `cad.projectSheet(...)`.

## 8 Assembly, topology, repair

| I want to… | Write |
|:--|:--|
| Group / assemble | `cad.group([a, b])` · `cad.assembly({ ... })` · `cad.compound([...])` |
| Walk sub-shapes | `cad.iterShapes(p)` · `cad.shapeInfo(p)` · `cad.faceDetails(p)` (analytic surface normal/radius/axis) · `cad.edgeDetails(p)` (exact edge curve params) |
| Validate / repair | `cad.validateSolid(p)` · `cad.heal(p)` · `cad.fixShape(p)` · `cad.sew(...)` |

## 9 Primitives (last resort)

**A primitive's position parameter is `pnt`, its construction origin**: `box` / `wedge` means the minimum corner, `cylinder` / `cone` the centre of the base circle, `sphere` the centre. This is exactly FreeCAD's `Part.makeBox/makeCylinder/makeSphere` `pnt` — there is no second alignment rule and no default-alignment table.

To centre a part or put it on a face, use `alignTo` instead of hand-computing a `pnt` offset:

```js
let b = cad.box(40, 30, 20)                     // corner at the origin: 0..40 / 0..30 / 0..20
let onTable = cad.alignTo(b, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })  // centred in XY, base on z=0
let c = cad.cylinder(5, 20)                     // base centre at the origin: x/y in -5..5, z in 0..20
```

For "centred on the origin" you may also pass `pnt` directly: `cad.box(40, 30, 20, { pnt: [-20, -15, -10] })`. A sketch extrusion of the same part is easier to align:

When a primitive really is what you want:

| Need | op |
|:--|:--|
| Box | `cad.box(w, d, h)` |
| Cylinder / cone | `cad.cylinder(r, h)` · `cad.cone(rBottom, rTop, h)` |
| Sphere / ellipsoid | `cad.sphere(r)` · `cad.ellipsoid(...)` |
| Torus / wedge | `cad.torus(...)` · `cad.wedge(...)` |
| Helix / screw | `cad.helix(...)` · `cad.screw({ spec: 'M16', length: 40 })` |
| Text | `cad.text({ text: 'faijs', size: 20, depth: 3 })` |

## 10 When it does not run, or you cannot find it

1. `faijs check x.faijs` dry-runs the script: no execution, no kernel, but field and argument errors are reported up front.
2. Errors carry a `hint` and a `docsRef` (the error is the documentation) — read the fix it hands you.
3. Search the manual by keyword: `rg "section" docs/ops-api-inventory.md`.
4. Nothing there → it is a **capability gap or a bug**, worth an issue: "obvious code that does not run" is what the engine has to fix, not something the script author should work around.
5. Boolean gate in STEP compare: when both whole-shape and per-member cuts degenerate, FA-1 defaults to axial perturbation retries (6-direction voting) and emits `booleanDiff.method:'perturbed'` with `perturbation` evidence; inconsistent perturbation keeps `status:'unavailable'` with `degenerateReason:'perturbation-inconsistent'`. `--no-boolean-perturbation` (`booleanPerturbation:false`) keeps the old `degenerateReason:'degenerate-tangent'` and the degenerate audit-channel marker.

## 11 Traps that used to exist (all fixed 2026-12-14)

Each of these used to fail without telling you how to fix it. Every one is now either accepted outright or reports an error that names the fix.

| You would probably write | What happens now |
|:--|:--|
| `cad.beginSketch('XZ', { as: 'wire' }).moveTo([0, 0]).lineTo([80, 0]).build()` | works: an open chain is assembled **in the order you wrote it** and comes back as a wire (it is not closed for you; a break is reported with both end points) |
| `fillet({ edges: '\|Z' })` on a part that already has holes | works: seam edges are never candidates, so the fillet lands on the four outer vertical edges |
| `cad.rotate(p, { axis: [0, 0, 1], angle: 30 })` | `E_ARGS_FORM` naming the angle slot and printing the correct call — no hang |
| `pattern: { kind: 'polar', count: 4 }` | works: `mode` / `kind` / `type` are aliases; a misspelt key reports `E_ARGS_UNKNOWN_KEY` with the allowed keys |
| `pocket(...)` that would cut nothing, or with an open profile | `E_PROFILE_OPEN` for an open profile, `E_POCKET_NO_MATERIAL` when it would cut nothing — never the input handed back unchanged |