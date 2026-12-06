# Agent Note: Sketch solving is statically triggered, and the sketch chain has four terminals

Status: implemented

English | [中文](2026-12-06-sketch-static-trigger.zh.md)

## Problem

Every `cad.createSketch` call loaded planegcs — including the majority of sketches that carry no user constraints at all. That made the solver a hard prerequisite for a plain rectangle, cost a wasm load per process, and made "did the solver normalise my coordinates?" impossible to answer, because there was no path that deliberately did *not* solve. Three side problems fell out of the same review: the chain builder had exactly one terminal (`.extrude()`), so `.revolve()` / `.sweep()` / `.loft()` had to be spelled as separate statements; the op's name `sketch` carried no verb and read like a type next to `beginSketch`; and angles written as radians (`1.5708` in a degree-default slot) were read as degrees with only a generic bare-number warning.

## Decision

1. **The trigger is user constraints, decided once, branched once.** `solveModeOf(userConstraints)` returns `'as-authored'` when the user wrote none (implicit `shapes` constraints do not count) and `'solve'` otherwise. The branch lives only in `sketchFaces`; `as-authored` builds the face from author coordinates, never loads the solver, and reports `dof = -1` ("not solved"), which never reaches the diagnostic sink. `solveSketch` short-circuits to `{status:'as-authored', dof:-1}` on an empty constraint list.
2. **Solver injection is a factory plus an explicit write-back.** `sketchFaces` takes `solverFactory`; the resolved solver is written into the options forwarded to `solveSketch`. Without the write-back the factory would load and the solve would still throw `E_SKETCHC_NO_WASM`.
3. **`external` in the `as-authored` state is accepted, ignored, and announced.** Judged by `mode === 'as-authored' && external?.length > 0` — deliberately **not** `constraints.length === 0`, because the op passes implicit + user constraints merged, so the merged list is never empty for a `rect`. The announcement is a new, parallel channel `setSketchWarningSink` with `SketchWarning{code:'sketch:external-unused'}`; the existing `setSketchDiagnosticSink` signature is untouched, so hosts keep working.
4. **Four terminals, one table.** `extrude` / `revolve` / `sweep` / `loft` each inject the same callable body as the same-named op (`createSketchBuilder(build, options, terminals)`); the builder holds no geometry. `sk.revolve` takes **degrees** and converts, defaulting to the sketch's local X axis through its origin. Wire sketches: face terminals raise `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`; `sweep` accepts a closed hole-free wire; a wire sketch carrying holes raises the new `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` rather than silently sweeping a solid tube.
5. **Rename with one alias.** `SKETCH_OP_NAME` is `createSketch`; `cad.sketch` is registered at the assembly point as the same function object, listed in `SKETCH_OP_ALIASES`. `defineOp` gained a `deprecated?: string` field for future op-level deprecation. Doc generators (`gen-skill-docs`, `gen-ops-api-inventory`, `verify-script-face-jsdoc`) filter the alias by name; a new guard asserts the CLI's `--emit` stdout contains `### \`createSketch(\`` and neither the old heading nor `cad.sketch`, for both kernels. The guard reads stdout because the generator writes to stdout — it has no artifact in this repo to scan.
6. **Angle numeric heuristic, static only.** In a slot declared `dim: 'angle'`, a statically foldable bare number with a non-zero digit from the 3rd decimal place on (`0 < |x| < 2π`) is radians: it is wrapped in `* RADIAN` exactly like a `Math.PI` expression, and it also emits `E_RADIAN_INFERRED`. Priority is explicit unit > `Math.PI` > heuristic > read-as-degrees. Variables and other non-foldable arguments stay degrees, and their `E_DIM_BARE_NUMBER` message now names the `* RADIAN` escape. `cad.revolve`'s `angle` stays a radian slot with no `dim` declaration, so `6.283185…` keeps its brepjs meaning.

## Alternatives considered

- **Trigger on the merged constraint list.** Rejected: `shapes` expansion always contributes implicit constraints, so a plain `rect` would still solve — the exact case this work exists to remove.
- **Union the warning into `setSketchDiagnosticSink`.** Rejected: hosts narrow `status` to `underconstrained` / `redundant`; a union would break the host's existing switch for no benefit the parallel channel does not give.
- **Compare the two solve paths with a mesh checksum.** Rejected: the repo has no checksum facility, and byte equality across two float paths turns 1e-15 noise into a failure. The equivalence helper compares topology exactly (faces, triangles) and geometry with `|a-b| <= 1e-9*max(1,|a|,|b|)` — a pure relative tolerance degenerates at `bbox.z = 0`.
- **Mark the alias deprecated through `defineOp` metadata.** Rejected: an alias shares the function object, hence its metadata; only the *name* distinguishes them.
- **Allow `sk.revolve` from a closed wire, or declare `revolve`'s angle as a degree slot.** Rejected: `cad.revolve` requires a face, and declaring its angle `dim:'angle'` would read existing `≥2π` radian literals as degrees — silently changing geometry users already have.

## Consequences

- A constraint-free sketch works on a host with no solver asset; `dof = -1` now has a documented meaning.
- `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED` and `E_RADIAN_INFERRED` are new codes; hosts that switch on codes must know them.
- Naming: new code writes `cad.createSketch`; `cad.sketch` keeps working with no deprecation error, and the generated API reference never shows it.
- Verified with the sketch suite (318), lang suite (449), the new equivalence/terminal/alias/heuristic tests, `doc-sync`, core typecheck, lint and the deprecated-name guard.
