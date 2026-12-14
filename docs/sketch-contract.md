# faijs Sketch Contract

English | [中文](sketch-contract.zh.md)

> Position: this document records the contract of the sketch subsystem — the two script-face entries, the canonical geometry they exchange, the contour extraction rules, and the angle-unit convention at each face.
>
> Related documents:
> - `docs/api-contract.md` — engine and runtime contract, script-face unit constants, the dimension pass, and the `paramDims` declaration discipline
> - `docs/ops-api-inventory.md` — API manual for writing `.fai.js` code (per-op parameters, generated)

---

## 1. Two script-face entries

| Entry | Input | Processing | Product |
|---|---|---|---|
| `cad.createSketch` | `shapes` (semantic primitives) **or** `geoms` (canonical geometry), plus `constraints` | planegcs solve when constraints exist; author coordinates used directly when none (§1.1) → `extractContours` → placement | planar face; outer wire with `as:'wire'` |
| `cad.profile` / `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` | `contours` — segment loops (`ProfileLoop[]`) or already-drawn contours (`Blueprint` / `Blueprint[]`) | no solving; the coordinates are used as given | planar face on the target plane / face / surface; outer wire with `as:'wire'` |

`cad.sketch` is the **compatibility alias** of `cad.createSketch` (same callable body, not a second implementation): existing scripts need no change, but new code writes `cad.createSketch` — that is `SKETCH_OP_NAME` and the only name the skill-doc generator recognises.

`cad.createSketch` is BREP-only — the mesh path reports `E_MESH_UNSUPPORTED`. `cad.profile` and `cad.sketchOnPlane` are BREP-only with no engine gate; `cad.sketchOnFace` is engine-neutral (it also runs on the brepkit mesh chain); `cad.sketchOnSurface` declares `engines: ['occt']`.

The two entries meet at one place: a solved `cad.createSketch` hands its contours to the same placement core (`buildSketchOnPlaneWith`) that the placement entries call directly.

### 1.1 Solving is statically triggered

**The decision looks only at user-written constraints** (the `constraints` array itself), never at the merged set:

| State | Condition | Behaviour |
|---|---|---|
| `as-authored` | no user constraints (implicit `shapes` constraints do not count) | build the face from the author coordinates; **planegcs is not loaded** (no wasm asset needed), `dof = -1` |
| `solve` | at least one user constraint | implicit + user constraints merged, handed to planegcs |

- The decision is made once at the op entry (`solveModeOf`); the only branch point is `sketchFaces`. The solver is loaded lazily through a factory, so a constraint-free sketch never touches it.
- `as-authored` never reaches the diagnostic sink (`setSketchDiagnosticSink` only sees `underconstrained` / `redundant`); `dof = -1` means "not solved this time", not "the backend did not report".
- `external` (fixed external segments) only participates in the `solve` state. Given in the `as-authored` state it is ignored and exactly one `sketch:external-unused` warning is emitted through `setSketchWarningSink`; the product does not change.


---

## 2. Angle units

### 2.1 The rule

**The angle base unit is the degree.** Every angle-bearing parameter is declared `dim: 'angle'`, so a script should write a quantity — `90 * DEGREE` or `1.5708 * RADIAN`. A bare number **does not block execution**: it is read as degrees and reported as an `E_DIM_BARE_NUMBER` warning (degrees and radians differ by 57.3×, so one misread is a silent error). A value that folds to `0` is the exception: it is the same number in degrees and radians, so it needs no unit. (Length slots behave the same way: a bare number is read in the base unit, mm, plus a warning.)

Radians have three entries, and **the priority order is not negotiable**:

| Order | Criterion | Handling | Warning |
|---|---|---|---|
| 1 | explicit `* RADIAN` / `* DEGREE` | the declaration is respected, nothing is guessed | none |
| 2 | source contains `Math.PI` and no explicit unit (`Math.PI / 2`, `45 * Math.PI / 180`) | statically wrapped in `* RADIAN` | none (structural evidence is unambiguous) |
| 3 | **statically foldable bare number** whose decimal digits look like radians (`1.5708`, `0.785398`) | statically wrapped in `* RADIAN` | **`E_RADIAN_INFERRED`** |
| 4 | variable / function result / non-foldable expression | read as degrees | `E_DIM_BARE_NUMBER` (the message points at `* RADIAN`) |

The criterion for row 3: `0 < |x| < 2π` and a non-zero digit from the 3rd decimal place on. So `1.571` / `1.5708` / `1.570796` / `0.785398` / `-1.5708` are radians; `1.5` / `2` / `1.57` are degrees; `|x| ≥ 2π` (e.g. `4π ≈ 12.566`) is **not** treated as radians — multi-turn angles must use a PI expression or `* RADIAN`. A hit still warns: the heuristic is a guess, not a declaration; `* RADIAN` is the declaration.

**Static reachability**: only statically foldable arguments reach row 3. `let a = 1.5708` followed by passing `a` is read as degrees (the warning names `a * RADIAN`) — the static pass cannot know runtime values, and guessing would turn the heuristic into hidden behaviour.

**`cad.revolve`'s `angle` is radians (brepjs-compatible) and does not take part in any of this**: that slot declares no `dim: 'angle'`, so `6.283185…` and `2 * Math.PI` are read as radians unchanged. Write `* RADIAN` when you want radians to be explicit in any angle slot that does declare one.

The unit constants are plain numbers and the angle base unit is the degree — `DEGREE = 1`, `RADIAN = 180/π` — so those two forms denote the same angle and either is accepted.

**Which unit the internals use is not part of the contract.** The sketch library, `geometry2d/` and the kernels all work in radians; each op converts once at its entry and nothing downstream sees degrees. Callers only ever write a quantity, so a future change to the internal unit is invisible to them.

### 2.2 Every angle slot

| API | Angle fields | Declared | Conversion |
|---|---|---|---|
| `cad.createSketch` `shapes[]` | `angle` (rect / roundedRect / ellipse / polygon / slot / trapezoid), `a1` `a2` (trapezoid), `a0` `a1` (arc) | `angle` | `anglesToRadians` → `angleSlotToRadians` |
| `cad.createSketch` `geoms[]` | `a0` `a1` (arc); `angle` `a0` `a1` (ellipse) | `angle` | `anglesToRadians` → `angleSlotToRadians` |
| `cad.createSketch` `constraints[]` | `value` of kind `angle` / `arcAngle` | `angle` | `anglesToRadians` → `angleSlotToRadians` |
| `cad.circleArc` / `cad.ellipseArc` | `startAngle`, `endAngle` | `angle` | `angleSlotToRadians` |
| `cad.rotate_euler` | `angles` | `angle` | — |
| `cad.wedge` | `angle` | `angle` | — |
| `cad.profile` / `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` / `cad.punchHole` | `contours[].segments[]` → `startAngle`, `endAngle` | `angle` | `contourAnglesToRadians` → `angleSlotToRadians` |
| `cad.boolean` | `options.simplifyAngularTolerance` | `angle` | `angleSlotToRadians` |

There is no "raw radians" row any more. Both of the slots that used to be undeclared — contour arc angles and `simplifyAngularTolerance` — now declare `angle` and convert at the boundary, so a bare number there is an error instead of silently wrong geometry.

### 2.3 Where the conversion happens

Each op converts once, at entry, through the unified entry point `angleSlotToRadians(value, onGuess?)` (`packages/core/src/units.ts`) — the same function used by all angle-bearing slot boundaries across the engine. A bare number matching the `isRadianByValue` heuristic is treated as radians (and a runtime notice is reported via `reportRuntimeNotice`); all others are converted from degrees via `fromBase(value, 'radian', 'angle')`.

- `cad.createSketch` → `anglesToRadians` (`packages/core/src/sketch/op.ts`), one pass over `shapes` / `geoms` / `constraints`. Each angle field passes its slot key to `angleSlotToRadians` for precise notice localization.
- The contour entries → `contourAnglesToRadians` (`packages/core/src/api/profile.ts`), one pass over `contours[].segments[]`. Notices are deduplicated per slot+value within a loop.
- `cad.boolean` `options.simplifyAngularTolerance` → `angleSlotToRadians` at the boolean op entry.
- `cad.circleArc` / `cad.ellipseArc` `startAngle` / `endAngle` → `angleSlotToRadians` at the curve-sketch op entry.

`profileSegToCurve` (`packages/core/src/geometry2d/adapt.ts`) and everything below it therefore see radians only — which is why the conversion must stay **at the op entry**: kernel-produced contours (`extractContours`, radians) reach the same helpers through non-script callers, and converting inside the helper would double-convert them.

### 2.4 Where the check runs

`check()` (dry-run) runs the dimension pass and rejects bare numbers. **The `execute()` path currently does not** — see `docs/api-contract.md` §15.3.

---

## 3. Angle-field registry

A degrees value reaches the radian internals only when its field is registered. `SHAPE_ANGLE_KEYS`, `GEOM_ANGLE_KEYS` and `ANGLE_VALUE_CONSTRAINTS` (`packages/core/src/sketch/op.ts`) are the registry `anglesToRadians` walks, keyed by shape / geom / constraint kind.

| Semantic shape kind (`shapes[]`) | Angle fields |
|---|---|
| `rect`, `roundedRect`, `ellipse`, `polygon`, `slot` | `angle` |
| `trapezoid` | `angle`, `a1`, `a2` |
| `arc` | `a0`, `a1` |

| Canonical geom kind (`geoms[]`) | Angle fields |
|---|---|
| `arc` | `a0`, `a1` |
| `ellipse` | `angle`, `a0`, `a1` |

| Constraint kind (`constraints[]`) | Angle field |
|---|---|
| `angle`, `arcAngle` | `value` |

**A kind that gains an angle field must register it.** An unregistered field is skipped by `anglesToRadians`, so a degrees value is consumed as radians — no error, wrong geometry. Nothing checks the registry against the shape declarations, so adding an angle field to a shape kind means adding it here in the same change.

The instance fields of `shapes[]` (`pattern.step`, `overrides[].angle`) convert in the same pass (`anglesToRadians` → `convertInstanceAngles`).

---

## 3.1 Instances: `pattern` / `sites` / `overrides`

A shape entry may stand for **several instances** (design and the rejected alternatives: `docs/plans/2026-12-04-sketch-pattern-sites.md`):

| Field | Meaning |
|:--|:--|
| `pattern` | Rule-based: `linear` (`dir`/`count`/`spacing`), `grid` (`x`/`y`, each `count`/`spacing`, x is the inner axis), `polar` (`center`/`count`/`step`; full circle by default, instances rotate with it unless `rotate:false`) |
| `sites` | Explicit position table: `[x, y][]` in absolute sketch coordinates, in table order |
| `overrides` | Per-instance exceptions (a list): `{ index, skip?, angle? }`; `index` lives only inside this entry, `angle` is an **additional** rotation |

The mode tag may be written `mode`, `kind` or `type` — the three are aliases of one slot (`sketch/pattern-spec.ts` is the single table the runtime, the static check and the `check`-time instance counter all read). Spelling two of them with the same value is accepted; two different values → `E_ARGS_CONFLICT`. An unknown mode value → `E_SKETCH_PATTERN_MODE`, a key that belongs to no mode → `E_ARGS_UNKNOWN_KEY` with the allowed keys of that mode listed. Both are reported at `check` time as well, so a typo does not wait for execution.

Three hard rules: `pattern` and `sites` are **mutually exclusive**; both only attach to the 8 region shapes (never to pen shapes or `close` — a chain has no unique instance order); a `skip`ped instance number is **never reused** (dropping one instance must not rename the others).

**Instance identity = the tag of that instance's first derived geom** (`m3.0`, `oil.4`) — no second separator. `ExpandedShapes.sites` is the only place downstream reads identity/position from; single-instance entries stay out of the table (their position is `cx/cy` already).

---

## 4. Canonical ellipse

The canonical ellipse requires `major ≥ minor`. `toFreeCadGeoms` (`packages/core/src/sketch/project.ts`) normalizes the input pair: when `rx < ry` the radii swap and the axis direction turns by `+π/2`, giving `major = max(rx, ry)`, `minor = min(rx, ry)` and `rot = angle + π/2` (otherwise `rot = angle`). The focal distance is `c = √(major² − minor²)` and the two foci sit at `(cx ∓ c·cos rot, cy ∓ c·sin rot)` — focus 1 on the **minus** end.

**The major axis is undirected, so `angleXU` only carries meaning modulo π — and the two sides of the solver boundary differ by exactly that π:**

| Side | `angleXU` |
|---|---|
| Push side — `toFreeCadGeoms` writes it | `rot` |
| Read-back side — the planegcs backend recomputes it from the solved foci as `atan2(f1 − centre)` | `rot ± π` |

Both denote the same ellipse. `rx=10, ry=20, angle=30°` (degrees on the script face) normalizes to `major=20, minor=10, rot=120°` and reads back as `angleXU = −60°`; `135°` and `−45°` are likewise one axis.

Two consequences for callers:

1. **Never compare `angleXU` against the input `angle` numerically** — compare modulo π.
2. `fromFreeCadGeoms` maps back as `rx = majorRadius`, `ry = minorRadius`, `angle = angleXU`, so the `angle` a round trip returns is the read-back value, not the value that went in.

---

## 5. Contour extraction

### 5.1 `cad.createSketch` — closed loops, or one open chain for `as:'wire'`

`extractContours` (`packages/core/src/sketch/contour.ts`) chains solved geometry into loops and **keeps closed chains and self-closed circles only; open chains are dropped from the loop set**. Two endpoints join at `JOIN_TOL = 1e-7`, and construction geometry is excluded up front. When nothing closes:

- under `as:'face'` (the default) the op fails with `E_SKETCHC_NO_CONTOUR`, and the message points at `as:'wire'` as the way to keep an open chain.
- under `as:'wire'` the op falls back to `chainOpenSegments` (`OPEN_CHAIN_TOL = 1e-6`): segments are strung together **in the order the author wrote them**, one segment may be reversed to meet its predecessor, and nothing is sorted, supplemented or closed. Self-closing primitives are skipped. A chain that cannot be continued reports `E_SKETCHC_DISJOINT` with both end points of the break, so a single gap shows up as that gap and not as "no contour".

An open chain never closes itself: if you meant a loop, write the closing segment. Use `as:'wire'` when the product is a spine or a path, not a face.

### 5.2 The placement entries — contours as given

The placement entries neither solve nor re-chain: `toContourBlueprints` turns each `ProfileLoop` (or drawn `Blueprint`) into one contour and `organiseBlueprints` classifies them (nested = hole, disjoint = separate island) without testing whether a chain closes. Under `as:'face'` an open chain makes no face. Under `as:'wire'`:

- `cad.sketchOnPlane` / `cad.sketchOnFace` / `cad.sketchOnSurface` take the **first** entry — a single chain, open or closed, comes back as that chain, so an open chain becomes an open wire (the sweep-spine path); with multiple disjoint chains only the first is returned, so a multi-part open path has to be joined into one chain first.
- `cad.profile` takes the outer ring of the **largest-area** island and drops hole rings.

Both entries now accept an open chain under `as:'wire'`, but they get there differently: `cad.createSketch` derives the chain from solved geometry (§5.1, author order preserved), while `cad.sketchOnPlane` passes the contour you gave straight through and never asks whether it closes.

### 5.3 Pen chains carry an implicit coincidence

`expandShapes` appends a `coincident` constraint for **every pair of consecutive pen segments whose endpoints already coincide** (≤ 1e-9), including the wrap-around pair when a chain closes on itself and the internal joints of one `polyline`. The pair is only constrained when the coordinates are already equal, so no geometry and no author intent changes: a deliberate gap stays a gap. When the author also wrote the same pair, the solver reports `redundant` (geometry is still produced), not a conflict.

Without it, a hand-written outline has no junction constraints at all (`line`/`polyline`/`arc`/`bspline` expand with `constraints: []`), so any constraint set weaker than a full dimensioning lets the corners drift and contour extraction ends in `E_SKETCHC_NO_CONTOUR`.

---

## 6. Chained builder (`cad.beginSketch`) — same op path, same geometry

`cad.beginSketch({ plane?, as? })` returns a **builder object**: every primitive-method call appends one `shapes[]` entry (order = contour order), and `.build()` hands the accumulated `{shapes,constraints,plane,as}` to the same op path as `cad.createSketch`. The chained and object forms are therefore **literally equivalent** (same `expandShapes` → same planegcs solve → same `sketchFaces`); the builder holds no geometry logic.

| Item | Rule |
|---|---|
| Entry arguments | `cad.beginSketch()` (plane `'XY'`), `cad.beginSketch('XY')`, `cad.beginSketch({ plane: 'XY', as: 'wire' })`, `cad.beginSketch({ origin: [0,0,90], normal: [0,1,0] })`. Exactly one positional argument (the plane); `as` stays in the options object. An object holding both `plane`/`as` and `origin`+`normal`, or a second argument next to a frame → `E_SKETCH_BUILDER_BAD_ARGS` |
| Methods | `rect` / `roundedRect` / `circle` / `ellipse` / `polygon` / `slot` / `trapezoid` / `line` / `polyline` / `arc` / `bspline` / `point` / `close` / `constraint` / `build` — method name **is** `shapes[].kind`; params are that kind's object literal minus `kind` |
| Cursor pen | `moveTo(x, y)`, `lineTo(x, y)`, `arcTo(r, x, y, ccw?)` (each also takes the point as `[x, y]`), then `close()`. The cursor is builder state: `lineTo` emits `{kind:'line', from: cursor, to}`, `arcTo` emits the `arc` whose centre lies on the `ccw` side of the chord. `lineTo`/`arcTo` before `moveTo`, or after a `close()` (which clears the cursor) → `E_SKETCH_BUILDER_NO_CURSOR`. A radius below half the chord → `E_SKETCH_BUILDER_BAD_ARGS`. Junction constraints are not emitted here — the implicit coincidence in §5.3 adds them |
| Positional params | `sk.rect(60, 40)` = `sk.rect({ w: 60, d: 40 })`. Order per kind: `rect`/`slot` `w,d`; `roundedRect` `w,d,r`; `circle` `r`; `ellipse` `rx,ry`; `polygon` `n,r`; `trapezoid` `w,h,a1`; `line` `from,to`; `polyline`/`bspline` `pts`; `arc` `cx,cy,r,a0,a1`; `point` `x,y`. A trailing object is options (`circle(5, { at: [10,10] })`); a missing positional → `E_SKETCHC_SHAPE_BAD_PARAM: rect.d is required (got 1 positional argument)` |
| Field aliases | `width`/`x`/`xLen` → `w`, `depth`/`height`/`y`/`yLen` → `d` (rect/roundedRect/slot); `radius` → `r` (circle/arc); `radiusX`/`a` → `rx`, `radiusY`/`b` → `ry`; `sides` → `n`; `baseAngle` → `a1` (trapezoid); `startAngle`/`endAngle` → `a0`/`a1` (arc); `at: [x, y]` → `cx`/`cy`. Aliases are normalized once in `normalizeShape`; a main name and an alias holding different values → `E_SKETCHC_ALIAS_CONFLICT` |
| `mode` | **not rewritten by the builder**: the sketch default `mode:'a'` (join the contour) applies. `'s'` is *subtract* (a hole) and must be asked for explicitly — an `'s'` shape outside any outer contour fails with `E_SKETCHC_SUBTRACT_NOT_CONTAINED` |
| `hole: true` | readable spelling of `mode: 's'`: `normalizeShape` sets `mode:'s'` and drops the flag, so hole identity is still decided by contour containment. `hole: false` normalizes to "no `mode` declared"; `hole` together with a different `mode` → `E_SKETCHC_ALIAS_CONFLICT`; a non-boolean `hole` → `E_SKETCHC_SHAPE_BAD_PARAM` |
| Terminals (four) | `sk.extrude(10)` = `sk.build()` then `cad.extrude(face, {length:10})`; `sk.revolve(360)` = `cad.revolve(face, {angle: 2π, axis: the sketch's local X axis, at: the sketch origin})` (**takes degrees**, converts internally); `sk.sweep(spine)` = `cad.sweep(section, spine)`; `sk.loft(other)` = `cad.loft([first, second])` (un-built builders inside `others` are built for you). All four go through the **same callable body as the same-named op** and return a solid `Shape` (the chain ends there); any shape method afterwards → `E_SKETCH_BUILDER_BUILT`; a missing or malformed argument → `E_SKETCH_BUILDER_BAD_ARGS`. A terminal exists only when the host injected it (editor hosts may omit them) |
| Terminals × `as:'wire'` | Face terminals (`extrude` / `revolve` / `loft`) on an `as:'wire'` sketch → `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`. `sweep` accepts a **closed, hole-free** wire (`cad.sweep` already takes a closed wire as its section); with holes (`mode:'s'` or `hole:true`) → `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` — a wire carries the outer loop only, holes do not take part in face building, so letting it through would silently produce a solid tube. An open chain can neither be a terminal product nor a section (`E_SKETCHC_NO_CONTOUR`), but it can be the `spine` of someone else's sweep |
| Handle references | A shape method returns an object that is **both** the builder (chaining keeps working) and that shape's reference: `let r = sk.rect(60, 40)` → `r.of` is `{ shape: 'g0' }`, and `r.corner(k)` / `r.edge(k)` / `r.center()` / `r.radius(k)` / `r.start()` / `r.end()` / `r.mid()` / `r.vertex(k)` return the serializable `{ of: { shape, handle, index? } }`. The builder gives every shape an explicit `g<N>` tag (same numbering the auto allocator would produce); a user-written `tag` is reused and the counter skips taken names. `at` / `sites` accept a reference (resolved to **declared** coordinates before expansion); a constraint's `of`/`a`/`b` accepts one too (`edge(k)` → `{ tag: '<shape>.<k>' }`, `start`/`end`/`mid`/`center` → `{ tag, at }`). Index is per handle kind, not the flat `shapeHandles` index: `rect` corners run bottom-left → bottom-right → top-right → top-left (mathematical axes, y up). Wrong index → `E_SKETCHC_HANDLE_BAD_INDEX`; a point handle used as a constraint element → `E_SKETCHC_HANDLE_NOT_AN_ELEMENT`; unknown tag → `E_SKETCHC_REF_UNKNOWN_SHAPE`; referencing a shape that only appears later (or is itself placed by a reference) → `E_SKETCHC_REF_NOT_SETTLED`; two shapes sharing a tag → `E_SKETCHC_DUPLICATE_TAG`. String tags keep working everywhere |
| `pattern` / `sites` / `overrides` | live inside the shape's own params (no `.pattern()` method — it would invent "which one does this apply to" semantics) |
| `.build()` | async, idempotent (calling it twice re-builds from the same shapes); empty builder → `E_SKETCH_BUILDER_EMPTY`; adding shapes after a build → `E_SKETCH_BUILDER_BUILT` |
| Misuse | passing the builder to a geometry op → `E_SKETCH_BUILDER_UNBUILT: sketch builder has no geometry yet — call sk.build() first`; an unknown method name → `E_SKETCH_BUILDER_UNKNOWN`; a builder created but never built at end of run → `E_SKETCH_BUILDER_UNBUILT` **warning** (execution still succeeds) |
| Statement visibility | the sketch chain is the default idiom — `let f = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true }).extrude(10)` executes as-is on both backends. A statement-position chain registers **no metadata at all** (not even its first call); `check` warns per line `chained statement (line N): metadata invisible; UI hosts should expandChains`, and a host that needs per-step feature nodes calls `expandChains(code)` (env-agnostic face) first, then `check` / `execute` on the expanded one-call-per-line code, whose statements register normally. The split form (`let sk = cad.beginSketch('XY')`, then `sk.rect(60, 40)` as its own statement) still registers one node per statement (`callee=rect`, `receiver=sk`) |
| `check` limits | `check` now validates the **builder path** (§6.1): unknown fields, missing positional arguments, alias conflicts, `close` chains, duplicate tags and handle references are all reported before execution. It still does **not** solve (no planegcs, no wasm, no face) and does **not** evaluate expressions: an argument that comes from a variable/expression marks that builder dynamic and is skipped rather than guessed. Object-form `cad.createSketch({ shapes: [...] })` stays execution-time validated |
| `sketch:` line | `faijs check` prints `  sketch: rect 60×40, circle r5 (hole), slot ?` after `plan:` — one entry per builder call in statement order, `?` when the arguments are dynamic |

### 6.1 `check`-time validation

`faijs check` runs `lang/check-sketch.ts` over the statements of every builder opened with `cad.beginSketch`:

- **fields** — an unknown field fails with `E_SKETCHC_SHAPE_UNKNOWN_FIELD` plus a suggestion (`did you mean "height"`); the accepted set comes from `SHAPE_FIELDS` / `SHAPE_ALIASES`, i.e. the same declaration that normalizes at run time;
- **arity and values** — the same `shapeFromArgs` + `normalizeShape` as execution, so `E_SKETCHC_SHAPE_BAD_PARAM` and `E_SKETCHC_ALIAS_CONFLICT` fire before the run;
- **cross-shape** — the accumulated list is expanded incrementally with `expandShapes` (tags, `close` chains, handle references), so the statement that fails is the one just added;
- **method names** — `sk.rectt(...)` → `E_SKETCH_BUILDER_UNKNOWN`.

No solver, no wasm, no face: `check` stays a dry run that also works on a host without planegcs. An argument that comes from a variable or expression is reported as `kind ?` and left to execution — check never guesses a number.

**Dynamic arguments are handled per field, not per shape** (`lang/static-args.ts`): a shape whose only reference is positional (`{ at: r.corner(2) }`) still gets its literal fields validated and its digest keeps them — `circle r5 (hole)`, not `circle ?` — and `plan` still counts it as one instance. Only a reference in a positional argument itself, or in `sites`/`pattern` (the fields that decide the count), makes the whole entry opaque. A field that is a variable and also *required* degrades only that slot: `rect({ w: 60, d: depth })` prints `rect 60×?` and passes.
