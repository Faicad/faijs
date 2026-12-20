# faijs Compatibility Forms and Multi-Form Inputs

English | [中文](compatibility.zh.md)

> Last verified: 2026-12-19. This document is the **compatibility ledger**: it records every synonymous spelling, parameter alias, multi-form input, and legacy-data read compatibility that the current runtime actually accepts. It is **not the formal API documentation**. Formal APIs remain defined by JSDoc, `docs/api-contract.*.md`, and `docs/op-index.*.md`; formal docs do not expand compatibility names.
>
> Scope: `packages/core/src/api/`, `packages/core/src/extra/ops/`, `packages/core/src/step/`, `packages/core/src/topology/naming/`, `packages/core/src/sketch/`, `packages/core/src/units.ts`. Claims not backed by source implementation are listed separately under "Unsupported / removed" rather than inferred.

## 1. General principles

1. **There is one canonical spelling**; compatibility spellings only perform unambiguous normalization and must land on the same canonical implementation.
2. **Do not guess conflicts**: when the canonical name and an alias are both present with different values → throw `E_OPTION_CONFLICT` (primitive anchor is `E_ARGS_DUP`; sketch field is `E_SKETCHC_ALIAS_CONFLICT`; pattern rule is `E_PATTERN_MODE`), and the error message points to the canonical spelling.
3. **Aliases do not enter formal docs, prompts, or parameter tables**; they are recorded only in this ledger and compatibility tests.
4. **Op-name aliases are declared statically**: literal properties are written directly in the `createApiNamespace()` return literal in `packages/core/src/api/api-namespace.ts` (duplicate names fail at compile time); `NON_OP_SYMBOLS` in `scripts/gen-ops-api-inventory.ts` and the canonical-name filter in `role-vocab` keep them out of generated docs. The symbol table includes aliases so script static checks accept them.
5. **Exception defaults**: normalize losslessly when possible; conflicting values throw; unknown fields are not swallowed and fail via existing schema/check errors with a "canonical form" hint.

---

## 2. API function-name aliases (`cad.*`)

| Canonical name | Compatibility name | Notes / source |
|---|---|---|
| `cad.validateSolid` | `cad.checkShape` | Same implementation; `validate-solid.ts` |
| `cad.evolution` | `cad.history`, `cad.lineage` | Same implementation, returns `ShapeEvolution`; `evolution.ts` |
| `cad.containsPoint` | `cad.isInside` | Same bool test; `point-query.ts` |
| `cad.import_step` | `cad.importStep` | camelCase op-name compatibility; `api-namespace.ts` |
| `cad.subtract` | `cad.cut` | Boolean difference; `boolean.ts` |
| `cad.union` | `cad.fuse` | Boolean union; `boolean.ts` |
| `cad.createSketch` | `cad.sketch` | Historical sketch-op script key, same callable body; `api-namespace.ts` + `sketch/op-names.ts` |
| `asm.solve()` | `asm.do_assemble()` | Instance methods on the object returned by `cad.assembly()`, fully synonymous; `extra/ops/compound.ts` |

Additional notes:

- The compound returned by `cad.assembly()` also has `add_constraint()`; it is currently an ABI-compatibility no-op (constraints are actually read from `cad.assembly({ constraints })`), kept so historical compiled artifacts `ctx.<asm>.add_constraint({...})` do not crash.
- `cad.rayCast` (an alias of `castRays`) is listed as an on-demand P2 item in the plan and is **not implemented yet**.

---

## 3. Parameter-name / field aliases

### 3.1 Primitive anchor (`anchor.ts`)

| Primitive | Canonical parameter | Compatibility keys | Conflict behavior |
|---|---|---|---|
| `box` / `cylinder` / `cone` / `sphere` | `pnt` | legacy `at` for `box`/`cylinder`/`cone`; legacy `center` for `sphere` | Accepted when equal to `pnt`; different values throw `E_ARGS_DUP`; invalid values throw `E_INVALID_PNT` |

`pnt` accepts only a 3-element `[x, y, z]` array; legacy keys are read only as a runtime fallback and do not enter formal docs.

### 3.2 Oriented primitives and axes (`primitives.ts`, `option-normalize.ts`)

| Position | Canonical name | Compatibility name | Rules |
|---|---|---|---|
| `cylinder` / `cone` orientation | `dir` | `direction`, `axis`, `direct` | Normalized to `dir`; accepts `[x,y,z]` or `{x,y,z}`; zero vector throws `E_PRIMITIVE_ZERO_DIR`; conflicting values throw `E_OPTION_CONFLICT` |
| `cylinder` / `cone` axial segments | `nRad` | `segments` | `segments` is an OpenSCAD-style compatibility key; canonical value remains `nRad` |

### 3.3 Draft (`draft.ts`)

| Position | Canonical name | Compatibility name / multi-form | Rules |
|---|---|---|---|
| Top neutral plane | `neutral` | `neutralPlane` | Pick one; conflicts throw `E_OPTION_CONFLICT` |
| `neutral` point | `point` | `origin` | Conflicts throw `E_OPTION_CONFLICT` |
| `neutral` normal | `normal` | `direction` | Conflicts throw `E_OPTION_CONFLICT`; accepts `[x,y,z]` / `{x,y,z}` |
| Draft angles | `angleRad` | single `number` or `number[]` matching `faces` length | Radians; `normal` defaults to normalized `pull` |

### 3.4 Cutting planes / plane parameters (`split-by-plane.ts`, etc.)

| API | Canonical form | Compatibility form | Rules |
|---|---|---|---|
| `cad.splitByPlane(shape, plane)` | `{ point, normal }` | `{ origin, normal }`, `{ point, direction }`, `{ origin, direction }` | `point`/`origin` are mutually exclusive synonyms; `normal`/`direction` are mutually exclusive synonyms; vectors accept `[x,y,z]` / `{x,y,z}`; conflicts throw `E_OPTION_CONFLICT` |
| `cad.split(shape, tools)` | `Shape[]` | `{ tools: Shape[] }` | Both are equivalent; other shapes fail with a message showing both forms |

The shared plane-normalization helper is `api/internal/option-normalize.ts`; `draft.neutral` and `splitByPlane.plane` use the same rules. `sectionByPlane` currently accepts its own `{ point, normal }` form and does not go through this alias helper.

### 3.5 Revolve / profile / sketch fields

| API / data | Canonical form | Compatibility form | Notes |
|---|---|---|---|
| `cad.revolve` axis point | `axisPoint` | `at` | Legacy key; `at` is an `[x,y,z]` array |
| `cad.profile` arc segment | `kind: 'centerAngleArc'` / `'centerSweepArc'` / `'centerStartEndArc'` / `'threePointArc'`, etc. | legacy `kind: 'arc'` (`ProfileArcSeg`) | Legacy form supplies endpoints `x1,y1,x2,y2`, optionally `cx,cy,r,ccw`; conflicts or self-contradiction with the current arc types throw (`profile.ts`) |
| `cad.profile` contours | `Blueprint` / `Blueprint[]` / contour array | polygon-ring array may be nested one level (outer contour + holes) | `flattenContours` / `toContourBlueprints` |
| Sketch shape fields (`createSketch` and `beginSketch` share `normalizeShape`) | `w` / `d` / `r` / `rx` / `ry` / `n` / `a1` / `a0` / `cx` / `cy` | `width`/`x`/`xLen`→`w`; `depth`/`height`/`y`/`yLen`→`d`; `radius`→`r`; `radiusX`/`a`→`rx`; `radiusY`/`b`→`ry`; `sides`→`n`; `baseAngle`→`a1`; `startAngle`/`endAngle`→`a0`/`a1`; `at: [x,y]`→`cx`/`cy` | Different values for canonical and alias throw `E_SKETCHC_ALIAS_CONFLICT` |
| Sketch hole | `mode: 's'` | `hole: true` | `hole:false` normalizes to undeclared `mode`; `hole:true` → `mode:'s'`; combining with a `mode` other than `'s'` throws `E_SKETCHC_ALIAS_CONFLICT` |
| Pattern rule mode | `mode: 'linear' \| 'polar' \| 'grid' \| 'sites'` | `kind`, `type` | All three keys accepted case-insensitively; conflicting values when co-present throw `E_PATTERN_MODE` |

### 3.6 STEP import and export (`import-step.ts`, `export-step.ts`)

| Position | Canonical form | Compatibility form | Rules |
|---|---|---|---|
| Assembly import | `assembly: true` | `as: 'assembly'` | Both request XCAF assembly import and return a structured compound; conflicting values throw `E_OPTION_CONFLICT` |
| Op name | `cad.import_step` | `cad.importStep` | See §2 |
| `heal` | `heal: 'auto'` / `true` / `false` / `{ maxTolerance?, sew?, unifySameDomain?, fixOrientation? }` | Top-level legacy keys `maxTolerance` / `sew` / `unifySameDomain` / `fixOrientation` are merged into heal config when `heal` is present | Without `heal`, top-level legacy keys have no independent effect; other values throw `E_ARGS` |
| Export | `exportStep(shape, options?)` | No alias; fixed return/write-file form | `exportStepInfo` has no aliases |

### 3.7 Assembly constraints (`extra/ops/compound.ts`, `api/assembly/normalize.ts`)

| Position | Canonical form | Compatibility form |
|---|---|---|
| Constraint type | `type: 'mate'` | legacy `type: 'face_mate'`; fields `fixedPartName`/`fixedFace`/`movingPartName`/`movingFace` are reordered into `mate`'s `a`/`b` |
| Face entity reference | `{ part, face: { topoRef } }` | legacy snapshot `{ part, face: { surfaceType?, center, normal } }` (for persisted historical scripts) |
| Edge entity reference | `{ part, edge: { topoRef } }` | legacy snapshot `{ part, edge: { axis: { origin, direction } } }` |
| Member names / member list | `members: Shape[]` or positional arguments | Historical IR may pass a string member-name array (resolved via `keep()`) |
| Solve method | `solve()` | `do_assemble()` |

Assembly angle constraints use the mutually-exclusive `valueDeg` / `valueRad` fields (the old bare `value` field is removed; both filled reports `E_ANGLE_UNIT_CONFLICT`, neither reports `E_ANGLE_MISSING`). The solver runs in radians internally; `parallel`/`perpendicular` use 0 / π.

---

## 4. Multi-form inputs (one parameter accepts multiple data formats)

### 4.1 Generic positional form / object form

- `api/internal/dual-form-args.ts`: when the first argument is a plain object (not a Shape, array, or handle), it is mapped by the object form; otherwise positional form follows the parameter table order. For example `cad.box(10, 20, 30, ...)` and `cad.box({ width, depth, height, ... })` (exact parameter tables follow generated projections).
- Slot type validation recognizes only `number` / `angle` / `vec3` (array form) / `object`; object `{x,y,z}` is accepted only at `option-normalize` vector normalization points (`draft.neutral`, `cylinder/cone.dir`, `splitByPlane.plane`, etc.), not universally for every vec slot.

### 4.2 Boolean operands and boolean op

Covers `cad.union` / `cad.subtract` / `cad.intersect` / `cad.cut` / `cad.fuse` / `cad.boolean`:

| Form | Example / rules |
|---|---|
| Scalar | `cad.union(a, b)` |
| Array and one-level nested arrays | `cad.union([a, b])`, `cad.union([[a, b], c])` (recursively flattened) |
| Variadic / `...spread` | `cad.subtract(base, t1, t2)`, `const ts=[...]; cad.subtract(base, ...ts)` (front end requires statically evaluable array/parameter) |
| Single-element `[base]` | Boolean union/intersection itself requires at least two operands and throws; subtraction accepts it |
| Object bundle | `subtract({ base, tools })`, `union({ shapes: [...] })`, `boolean({ base \| args, tools, kind, options })` |
| Empty tool array | `subtract(base, [])` returns the original part and reports `I_BOOLEAN_EMPTY_TOOLS`; `union/intersect` with zero inputs throw |
| Operation type string | `cad.boolean(..., kind)` is case-insensitive; `subtract` / `cut` → difference; `unite` / `union` / `fuse` → union; `intersect` / `common` → intersection (both OCCT originals `fuse` / `cut` / `common` and script verbs are accepted) |

### 4.3 Extrude `cad.extrude`

- Positional form: `cad.extrude(face, 10)` (length, forward) or `cad.extrude(face, [x,y,z])` (vector = direction × length).
- Object form: `cad.extrude(face, { length, normal, mode, upTo, backwardLength, backwardUpTo, both, through, combine, baseFeature, ... })`.
- `upTo` multi-form (`api/up-to.ts`): face selector or `'first'\|'last'\|'next'` string / legacy `{ plane: { point, normal } }` / `FaceTopoRef` with `hint` / canonical `{ kind: 'distance'\|'face'\|'selector'\|'extent'\|'plane', ... }`; `upTo` targets currently support planes only, and non-planar face/selector targets throw `E_UP_TO_NONPLANAR_TARGET` (there is no numeric form; use `length` for a length).
- `through` multi-form: `true`, `'forward'\|'backward'\|'both'`, `{ direction?, margin? }`; requires `combine:'cut'` and a `baseFeature`; `through` is mutually exclusive with `length`/`both`/`upTo`, and conflicts throw `E_EXTRUDE_THROUGH_CONFLICT`.

### 4.4 Planes / named planes / coordinate frames

- Plane input in `plane-frame.ts` and `sketch-on-plane.ts`:
  - Named-plane strings: `'XY'`, `'YZ'`, `'ZX'`, etc. (and corresponding reverse names), parsed by `namedPlane`.
  - `{ plane }` / `{ name }` (`name` is the legacy spelling, accepted at runtime).
  - Frame object: `{ origin, normal, xAxis }` (`origin` may also be a 3-element array or object vector).
  - Named plane plus offset: `{ plane, origin?, offset? }`.
- Coordinate frame `cad.sketchOnPlane` also accepts existing fields such as `point`/`normal`; the types in `sketch-on-plane.ts` are authoritative.

### 4.5 Sketch (`cad.createSketch` and the `cad.beginSketch` chained builder)

- `cad.beginSketch()` / `cad.beginSketch('XY')` / `cad.beginSketch({ plane, as })` / `cad.beginSketch({ origin, normal })`.
- Builder methods accept **positional arguments** and object literals:
  - `sk.rect(60, 40)` = `sk.rect({ w: 60, d: 40 })`; `sk.circle(5, { at:[10,10] })`.
  - Order: `rect`/`slot` `w,d`; `roundedRect` `w,d,r`; `circle` `r`; `ellipse` `rx,ry`; `polygon` `n,r`; `trapezoid` `w,h,a1`; `line` `from,to`; `polyline`/`bspline` `pts`; `arc` `cx,cy,r,a0,a1`; `point` `x,y`.
- Cursor methods `moveTo(x,y)`, `lineTo(x,y)`, `arcTo(r,x,y,ccw?)` points may be `[x,y]` or two numbers.
- `cad.sketch` is the compatibility function name for `cad.createSketch`; both object-style `shapes[]` and the chained builder go through `normalizeShape` alias normalization.

### 4.6 `cad.sections`

`cad.sections` parameter multi-forms (`api/sections/contract.ts`):

- `plane`: choose one of `{ axis: 'x'|'y'|'z' }` (offset comes from levels) or `{ point: [x,y,z], normal: [x,y,z] }`; giving both or neither throws `E_SECTIONS_BAD_PLANE`.
- `levels`: single number, number array, `{ from, to, count }`, `{ from, to, step }` (`expandLevels`).
- Arc segments in the result carry both standard fields `{ cx, cy, r, startDeg, endDeg, ccw }` and derived read-only fields `{ x1, y1, x2, y2, xm, ym, sweepDeg }`, plus the radian equivalent fields `startRad`, `endRad`, `sweepRad` (recorded outputs carry both degree and radian forms; inputs elsewhere stay in radians).
- `profileFromRings(set, { exact: true })` converts `sections` output directly back into profile contours, avoiding manual arc-parameter transcription.

### 4.7 Selectors and topology references

- Face selector strings: `>X`, `<X`, `>Y`, `<Y`, `>Z`, `<Z`; `+X/-X/+Y/-Y/+Z/-Z` are equivalent aliases; indexed suffixes such as `>Z[-2]` are supported; the six CadQuery named views `front/back/left/right/top/bottom` map to the corresponding axis selectors (`cadquery-selectors/face.ts`).
- Many face-accepting ops (`shell.openFaces`, `draft.faces`, edges of `fillet`/`chamfer`, etc.) accept selector strings, string arrays, and `FaceTopoRef`/`EdgeTopoRef` arrays; the mesh chain allows 1-based ordinals in specific positions (each op's validation is authoritative).
- Topology reference V1→V2 data compatibility (`topology/naming/migrate.ts`): legacy `role` prefixes (such as `box:top` / `cylinder:lateral` / `extrude:face_3`) are stripped on read to `top` / `lateral` / `face_3`; `origin` is kept as-is; migration is idempotent. Bare hash arrays in legacy `RoleEntry` tables are also read and normalized as `{ hashes }`.

### 4.8 Assembly / group

- `cad.group` / `cad.assembly` member forms:
  - Object form: `cad.group({ name?, members? })`, `cad.assembly({ name?, members, constraints, joints, drive, memberColors, solver })`; `members` is a Shape array, and historical IR may pass string member names.
  - Positional arguments: `cad.group(a, b, c)`, `cad.assembly(a, b, c)`.
  - Direct array: `cad.assembly([a, b])` → normalized into `members`.
  - The constraint set may be empty; an empty constraint object is also compatible.
  - **`new Map()` is not supported, and neither is a `{ partA: shape, partB: shape }` member map**. The source `normalizeGroupCall` handles only arrays / object member arrays / positional arguments; a map form would be a new requirement, not an existing compatibility form.
- Four `EntityRef` forms: `{ part, face }`, `{ part, edge }`, `{ part, point }`, `{ part, faceIndex }` (1-based, debug shorthand); `face`/`edge` additionally accept `{ topoRef }` or the legacy snapshots above.

### 4.9 External data / resources / text and history compatibility

| Position | Compatibility form | Notes |
|---|---|---|
| `cad.svg_extrude` / `cad.dxf_extrude` | `params.svg` / `params.dxf` may be an **asset key** (recommended) or the full SVG/DXF text | `extra/ops/svg-extrude.ts`, `dxf-extrude.ts` |
| `cad.text` | `cad.text({ text, size, depth, ... })`; compatible with `cad.text(part0, { text, size, depth, ... })` (input ignored) | `extra/ops/text.ts` |
| `cad.load` | Only the single `load` function; `loadFile`/`loadUrl`/`loadByKey` have been removed and are no longer accepted | `extra/ops/load.ts` comment |
| `fai_drill` thread | New descriptive string `thread: 'M16-6H↧18'`; legacy three keys `screwSystem` + `screwSpecIdx` + `screwThread` (still work when used alone; combining with `thread` throws `E_ARG`) | `extra/ops/fai_drill.ts` |
| PMI external read-in | Legacy `kind` values `note`/`techNote`/`surfaceFinish`; `textureDirection`→`lay`, `method`→`productionMethod`; ASME GD&T `circularity`→`roundness`, `concentricity`→`coaxiality`, `profileLine`→`lineProfile`, `profileSurface`→`surfaceProfile`; `theoreticalExact:true`→`dimType:'theoreticallyExactDimension'` | `api/pmi/kind-alias.ts` read-only migration; no legacy write-back |
| Unit/angle syntax | `DEGREE(x)` (recommended); deprecated legacy multiplier forms `x * DEGREE` / `x * RADIAN` still run; `RADIAN(x)` returns x | Current default angle unit is radians; both `DEGREE`/`RADIAN` are callable; `x / RADIAN` statically reports `E_DIM_DIVIDE_BY_UNIT`; `setUnits({ angle: 'degree' })` wraps bare angle arguments as `DEGREE(<source>)` |

---

## 5. Explicitly unsupported / removed (do not treat as compatibility forms)

- The old primitive `at`/`align`/`centered` contract has been removed: `at` is only a runtime legacy key for `pnt`; legacy parameters such as `align`/`centered`/`size` throw `E_ARGS_REMOVED` (`primitives.ts`).
- `loadFile` / `loadUrl` / `loadByKey` have been removed; use `cad.load` exclusively.
- `cad.classifyPoint` four-state classification, `cad.castRays` L1 bridging, and the `cad.rayCast` alias are on-demand P2 items in the plan and are not implemented yet.
- `cad.assembly` `Map` / key-value member maps are not an existing capability (see §4.8).
- Do not tell users about unimplemented aliases such as `cad.rayCast`; new compatibility names must first add equivalence tests and conflict tests and update this ledger.

## 6. Maintenance checklist

Confirm each item when adding or changing a compatibility form:

1. There is only one canonical implementation; aliases/multi-forms ultimately collapse to canonical parameters.
2. Alias conflicts throw existing error codes with a canonical-spelling hint; synchronize `E_OPTION_CONFLICT` / `E_ARGS_DUP` / `E_SKETCHC_ALIAS_CONFLICT`.
3. Aliases do not enter JSDoc, prompts, `ops-api-inventory`, `api-contract`, or `api.d.ts`; this ledger and compatibility tests are exceptions.
4. Op-name aliases are declared statically in `api-namespace.ts` and added to the generator hide list so duplicate names fail at compile time.
5. Add equivalence tests (same result as the canonical form) and conflict tests; historical data migration is read-only and idempotent.
6. Update this ledger in sync.