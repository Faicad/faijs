# Agent Note: Sketch syntax for AI-authored scripts — positional params, aliases, cursor pen, handle refs

Status: implemented

English | [中文](2026-12-05-sketch-ai-syntax.zh.md)

## Problem

The sketch entries were designed around object literals (`sk.rect({ w: 60, d: 40 })`), while every prior an AI model brings to a CAD script is CadQuery/FreeCAD shaped: `rect(w, h)`, `circle(r)`, `Workplane('XY')`. Three consequences were measured, not assumed:

1. **A guessed field name produced an error that did not name the guess.** `sk.rect({ width: 60, height: 40 })` failed with `E_SKETCHC_SHAPE_BAD_PARAM: rect.w must be a positive number, got undefined` — it says what is missing, never that `width` was written.
2. **`faijs check` stayed silent on the same script** (`✓ OK`, `statements: 3`, `plan: rect×1`), so the only signal arrived at execution time. Meanwhile the metadata extractor already carried the member-call arguments (`positional: [{w: 60, d: 40}]`), so nothing new was needed on the AST side.
3. **Hand-written outlines fell apart.** `line` / `polyline` / `arc` / `bspline` expand with `constraints: []`; four lines plus a `horizontal` and one `length` solved to `dof=14`, the corners drifted, and contour extraction died with `E_SKETCHC_NO_CONTOUR`.

Two smaller friction points sat on the same path: constraints are addressed by string tag (`{ kind: 'length', of: { tag: 'g0.0' } }`), so the author maintains derived-geometry indices by hand; and a sketch cannot extrude itself, so the frequent mistake is `cad.extrude(sk, …)` on an un-built builder (`E_SKETCH_BUILDER_UNBUILT`).

## Decision

Six sugar items, all lowering to the one existing op path (`cad.sketch` → `expandShapes` → planegcs → `sketchFaces`). No new geometry path, no new canonical type, no second normalization.

1. **Positional params and field aliases (A1).** `sk.rect(60, 40)` = `sk.rect({ w: 60, d: 40 })`; per-kind order lives in one table (`SHAPE_POSITIONAL_FIELDS`). Aliases (`width`/`x`/`xLen` → `w`, `depth`/`height`/`y`/`yLen` → `d`, `radius` → `r`, `radiusX`/`a` → `rx`, `sides` → `n`, `baseAngle` → `a1`, `startAngle`/`endAngle` → `a0`/`a1`, `at: [x,y]` → `cx/cy`) are normalized once in `normalizeShape`, called at `expandShapes` entry **and** in `op.brep` before the degree→radian conversion (an alias has to become `a0` to be converted). A main name and an alias holding different values → `E_SKETCHC_ALIAS_CONFLICT`; never “pick one”. A missing positional argument → `E_SKETCHC_SHAPE_BAD_PARAM: rect.d is required (got 1 positional argument)`.
2. **Entry positional plane (A1b).** `cad.beginSketch('XY')`, mirroring CadQuery's `Workplane('XY')`. The entry's only unambiguous argument is the plane, so exactly one positional argument is allowed; `as` stays in the options object. The argument is interpreted by a fixed, first-match order (absent → string → object with `plane`/`as` → object with `origin`+`normal` → error). An object that matches two forms at once (`{ plane, origin }`) is rejected with `E_SKETCH_BUILDER_BAD_ARGS` naming both keys. `cad.sketch` deliberately gets no positional plane: its subject is `shapes`/`geoms` (exclusive), with `plane` a sibling field — there is no “first identifiable argument”.
3. **Implicit coincidence for pen chains (A3).** At the end of `expandShapes`, adjacent pen segments whose endpoint coordinates already coincide (≤ 1e-9) get a `coincident` constraint — including the wrap-around joint when a chain closes on itself and the gap line that `close` itself emits, because that line is a pen segment too. Only already-coincident pairs are touched, so no geometry and no author intent changes; an author-written constraint on the same pair is reported as redundant, not conflicting.
4. **Cursor pen (A2).** `moveTo` / `lineTo` / `arcTo` / `close`: the builder keeps a cursor and emits `line`/`arc` shapes plus the joining `coincident` itself. `lineTo` before `moveTo` → `E_SKETCH_BUILDER_NO_CURSOR`; `close()` still only closes the immediately preceding pen chain.
5. **`hole: true` and a terminal `extrude` (A5).** `hole: true` is the readable spelling of `mode: 's'` (semantics unchanged: hole identity still comes from contour containment plus `E_SKETCHC_SUBTRACT_NOT_CONTAINED`). `sk.extrude(10)` builds via `build()` and then calls the same `cad.extrude` op, returning a `Shape`; on an `as: 'wire'` builder it fails with `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`.
6. **Handle references (A4).** A shape method returns a serializable reference (`{ of: { shape: 'g0', handle: 'corner', index: 0 } }`) with accessors `corner`/`edge`/`center`/`radius`/`start`/`end`/`mid`/`vertex`, resolved after tag assignment. Accessors index **within their kind** (unlike `shapeHandles`' flat index) and reuse `shapeHandles` for the geometry; `rect` corners run bottom-left → bottom-right → top-right → top-left. `at`, `sites`, and constraint `of` accept a reference; string tags keep working.
7. **`check`-time sketch validation and examples (A6).** A pure `checkSketchStatements` validates shape arguments with the same `normalizeShape` + `expandShapes` (no solver, no wasm), and `faijs check` gains a `sketch:` line. Unknown field names get a “did you mean" repair, which is the joint payoff of A1 and A6. Every kind gains a runnable `@example`, since examples are the only part that reaches the online manual automatically.

## Alternatives considered

- **Copy CadQuery's face-level booleans (`mode: 'i'/'r'`, `Sketch.cut`)** for holes. Rejected: faijs already decides hole identity by contour containment and verifies it; a face-level boolean would be a second, silent rule for the same word and is exactly the "surprising success" the current `E_SKETCHC_UNSUPPORTED_MODE` guards against.
- **Auto-connect pen segments by proximity (snap to the previous endpoint)**. Rejected: it rewrites author coordinates, so a deliberately open gap would silently close. Only exact coincidence is constrained.
- **Keep object literals only and improve the error text instead.** Rejected as insufficient: the alias *is* the prior; error text can explain one mistake at a time, a wide entry prevents the whole class.
- **Give `cad.sketch` and `cad.sketchOnPlane` a positional plane too.** Rejected: neither has a single identifiable first argument (`shapes` vs `geoms`; `contours` vs `plane`), so a positional form would invent a rule the signature does not have.
- **Return a builder-shaped object from `extrude` (fluent), or add `sk.solid()`**. Rejected: a terminal that returns a `Shape` matches `cad.extrude` and makes "builder already built" a single, explainable state.
- **Make handle references a string tag under the hood (`g0.c0`)**. Rejected: the tag vocabulary belongs to derived geometry (`g0.0`), and a second namespace inside the same string space is how the `tag` bookkeeping becomes unreadable. A structured, serializable object keeps `check` able to see it.

## Testing

- S1: `rect({width,height})` and `rect(60,40)` expand to identical geometry; alias conflict and missing positional raise the documented codes; `beginSketch('XY')` / `beginSketch()` / `beginSketch({origin,normal})` / `beginSketch('XY',{as:'wire'})` all work, while `beginSketch('XY','wire')` and `{plane,origin}` fail with `E_SKETCH_BUILDER_BAD_ARGS`.
- S2: four `line`s with one `horizontal` + one `length` now close and build a 2400 face; a hand-written `coincident` on the same pair solves as redundant.
- S3: cursor-drawn rectangle equals `rect(60,40)` in area and face count; `lineTo` without `moveTo` raises `E_SKETCH_BUILDER_NO_CURSOR`.
- S4: `circle(5, {hole:true})` inside `rect(60,40)` gives 2400 − 25π; `sk.extrude(10)` returns a 24000-volume solid and locks the builder; a wire builder refuses the terminal.
- S5: `circle(3, {at: rect.corner(0)})` places the hole centre at (−30,−20); `of: rect.edge(0)` solves like `of: {tag:'g0.0'}`; `sites: [rect.corner(0), rect.corner(2)]` yields 2 instances.
- S6: the S1-4 wrong script fails `faijs check` with `E_SKETCHC_SHAPE_BAD_PARAM` plus `did you mean "w"`, a correct script prints a `sketch:` line, and `check` never loads planegcs.

## Risks

- Alias coverage is per kind; a kind added later without registering in `SHAPE_ALIASES` / `SHAPE_POSITIONAL_FIELDS` silently loses the sugar. The tables are the only declaration, and the `check` repair message reads from them, so the omission shows up as a worse message rather than wrong geometry.
- `rect`'s `x`/`y` aliases mean *size*, not centre (matching the width/depth family); a script that means centre must use `at`. Mixing them raises `E_SKETCHC_ALIAS_CONFLICT` instead of silently picking one.

## Consequences

All six items landed on the one op path (`cad.sketch` → `expandShapes` → planegcs → `sketchFaces`), with the acceptance cases above as tests. What changed in practice, and what it now costs:

- **Tags are assigned by the builder, not by the allocator.** Handle references need a tag before expansion, so `cad.beginSketch` stamps every shape with an explicit `g<N>`. The numbering matches what the allocator would have produced in the same order, so stored scripts and their `g0.0`-style derived tags are unchanged; a user-written `tag` wins and the counter skips taken names. Two shapes sharing a tag now fail early with `E_SKETCHC_DUPLICATE_TAG` — previously an ambiguity nothing checked.
- **A shape method's return value is a reference view, not a bare builder.** It proxies the builder, so `sk.rect(60,40).circle(5)` still chains, while `let r = sk.rect(60,40)` keeps `r.corner(0)`. The cost is one Proxy per shape (cached per tag) and a rule to remember: the view is a *builder*, so `cad.extrude(view, …)` still raises `E_SKETCH_BUILDER_UNBUILT` rather than being treated as geometry.
- **`check` got a new stage (`sketch`) and can now fail where it used to stay silent.** Field names, arity, alias conflicts, `close` chains, duplicate tags and references are checked without the solver; the accepted-field table (`SHAPE_FIELDS`) is diagnostics-only, and runtime stays lenient about unknown keys because hosts attach display metadata to these objects. A builder whose arguments come from variables is deliberately skipped (digest shows `kind ?`) — check still refuses to guess. References are dropped **field by field**, so `{ at: r.corner(2) }` still validates `r` and still counts as one instance in `plan`; only a reference in a positional argument or in `sites`/`pattern` makes the entry opaque.
- **`plan` counts positional calls.** `sk.rect(60, 40)` used to fold to `rect×?` because `positional[0]` is a number; the count now goes through `shapeFromArgs`, the same positional table execution uses.
- **A corner-anchored hole is half outside the profile.** `sk.circle(3, { at: r.corner(0), hole: true })` measures as `area + 4.5π`, not `area − 9π`: `E_SKETCHC_SUBTRACT_NOT_CONTAINED` only rejects a hole that is *entirely* outside, and partial containment is still unchecked. The plan's original S5-1 arithmetic assumed full containment and was corrected in the test; tightening the containment judgement is left as a separate decision because it would reject scripts that currently run.
- **The online manual now teaches the builder.** Thirteen per-kind examples and three end-to-end chains live on the `cad.sketch` JSDoc, which is the only part of the documentation that reaches model prompts automatically; `skill-docs-examples` fails if any of them stops being generated into the `## Sketch` section.
