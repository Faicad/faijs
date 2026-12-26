# faijs FAQ

English | [中文](faq.zh.md)

> Frequently asked questions about the faijs API surface. Each answer is self-contained; for the authoritative contract see [api-contract.md](api-contract.md) and [library-dev-guide.md](library-dev-guide.md).

## Q1: What does `compatOp` mean?

One sentence: **`compatOp` wraps a library function that has only a BREP implementation — it takes kernel handles and returns `Result` — into a faijs statement op.** It is not a second implementation path parallel to `defineOp`, but a thin adapter layer built on top of it (implementation: `packages/core/src/api/internal/compat-op.ts`).

Background — the three op classes (see `AGENTS.md`):

| Class | Form | Engine | Examples |
|---|---|---|---|
| op (`defineOp`) | `defineOp({ naming, brep, ... })` | BREP chain only — `brep` is the only implementation slot | `box`, `union`, `fillet` |
| **compat op** | `compatOp(fn, spec)` | BREP chain only — adapts a kernel-handle / `Result`-returning function on top of `defineOp` | `fuse`, `cut`, `extrude` |
| pure projection | plain re-export, not an op | — | `Sketcher`, `ok`/`err`, `getFaces` |

Why it exists: `defineOp` expects an implementation that returns a Shape product, while the brepjs-shaped library functions take kernel handles and return `Result`. `compatOp` is the single adapter for that shape of function. (`cad` is BREP-only; mesh operations live in the separate `cad_mesh` namespace — `defineOp` has no mesh slot.)

Engine kernels: the mechanism itself is kernel-neutral. The adapter calls through `getBrepApi()` — the engine-neutral `BrepEngineApi` L1 contract — and registered engines are `occt` (the default), `brepkit`, and `brep_mock` (`BREP_ENGINE_IDS` in `brep/engine/types.ts`). Whether an op is restricted to one kernel is declared solely via `spec.kernel` (`'common' | 'occt' | 'smlib'`, optionally with `partial: true`; a "platform op" when not `'common'`). `'common'` runs on any engine; `'occt'` / `'smlib'` require that kernel, with the deprecated `brepkit` engine still accepted for `'occt'` via the legacy compatibility exception. The removed `engines` field is rejected at declaration time (and by `assertLibConforms` / library admission) with a migration error pointing at `kernel`. Dispatching an op under a non-matching kernel fails statically with `E_BREP_UNSUPPORTED` (no runtime fallback).

It does only two things (everything else is owned by `defineOp`):

1. **Spec pass-through**: `CompatSpec` directly extends `Omit<DualOpOptions, 'mesh' | 'brep'>`; `kernel`/`partial`/`outputs`/`slotMap`/`schema`/`naming` auto-sync — single source of truth, no self-invented fields.
2. **Adapter construction** (the two bridging steps `defineOp` cannot share):
   - **Call + unwrap**: the library function is called and the result goes through the shared `unwrapResult` — `err` becomes an `OpError` carrying the op name and `BrepError` code; async library functions are supported (awaited before unwrap).
   - **adoptOut (adoption)**: top-level kernel handles in the product (or fields named by `outputs`) are adopted into faijs `Shape` via `adoptEntity` (finalizer unregistered + `fromHandle`), passing through the caller's `segments` tessellation density.

After that, `defineOp` owns the rest: the `kernel` check against the current BREP engine, `DUAL_OP_META` mounting, `assertLibConforms` validation. A compatOp product is therefore structurally identical to a `defineOp` product.

Practical consequences for script developers: `cad.fuse(...)`, `cad.cut(...)`, `cad.extrude(...)` are compatOp-wrapped ops running on the BREP chain (the only chain of `cad`); under an engine not allowed by their `kernel` they fail statically with `E_BREP_UNSUPPORTED` (no runtime fallback). Library developers writing a third-party op use `defineOp` when they implement it against the BREP chain themselves and `compatOp` when they wrap a kernel-handle / `Result` function; mesh operations are declared in the separate `cad_mesh` namespace, not through `defineOp`. Functions registered via `registerLib` are lifted through `compatOp` automatically (`admitCompatLib`), so a bare library function cannot bypass the statement-level boundary contract.

## Q2: What is the difference between a pure projection and an op?

In one sentence: **an op is an operation the execution engine dispatches and executes; a pure projection is just a re-export/wrapper at the TS layer — it is not an op and never enters the execution chain.**

| | op (dual-op / compat op) | pure projection |
|---|---|---|
| Essence | an operation object produced by `defineOp`/`compatOp`, carries `DUAL_OP_META` | a re-exported plain function/class, no op metadata |
| Execution | executed by the faijs VM, statement-level dispatch | a plain synchronous function call |
| Engine check | the `kernel` tag is checked statically against the current BREP engine before execution; no runtime fallback | no engine check |
| Result boundary | auto-unwrapped at statement boundary (`err` → `failedAt`) | no statement boundary; Result returned as-is to the caller |
| Symbol table | listed in `symbol-table.generated.ts` as a legal `cad.<name>` op | not in the op symbol table; scripts (`.faijs`) generally cannot see it |
| Examples | `box`, `union`, `fuse`, `extrude`, `fillet` | `Sketcher`/`Blueprint`/`draw` DSL, `ok`/`err`/`isErr`, `getFaces`/`getEdges` |

Why the distinction matters: the `cad` namespace contains things that are not geometric operations — queries, combinators, DSL constructors. Their common traits:

1. **No engine-computed geometric product** — e.g. `getFaces(shape)` only lists sub-shapes of an existing shape; `ok`/`err` are Result utilities unrelated to geometry.
2. **Not an operation wrapper** — no `defineOp`/`compatOp` metadata, no statement-level Result boundary and no engine check, so the op machinery does not apply.
3. **Aimed at TS library developers, not `.faijs` scripts** — pure projections belong to the TS compatibility surface: imported directly from `@faicad/faijs/*` subpaths, executed on call, without statement-level unwrap.

Rule of thumb: something the engine must compute at statement-execution time on the BREP chain is an op (`defineOp` or `compatOp`); something that merely exposes existing capability under another name (re-export, query, utility, DSL) is a pure projection — just re-export it, never wrap it in an op.

## Q3: Why is the volume of a sweep (`cad.sweep` / `cad.pipe`) noticeably small?

**The spine must not be a polyline.** The kernel derives the section orientation from the **spine tangent**; a polyline spine keeps one direction per segment and skips the turns, so the volume is discounted by **2/π ≈ 0.6366** (uniform across N-segment sampling — denser sampling does not help; a two-segment 90° polyline is worse and keeps only 1/2).

- Supported shapes: **a single straight segment**, or **a single true arc**;
- A true arc is written with `cad.wireFromEdges([arc])` — `cad.circleArc` yields **one edge**, and `wireFromEdges` accepts a single edge:
  ```js
  let spine = cad.wireFromEdges([cad.circleArc([0,-10,0], [1,0,0], 10, DEGREE(0), DEGREE(90))])
  let part  = cad.sweep(cad.box(4,4,0.1), spine)
  ```
- This mistake is now **caught**: `sweep` / `sweepRaw` / `pipe` reconcile `area × spine length` before returning and throw `E_SWEEP_VOLUME_MISMATCH` above 5% deviation (tunable via `setSweepVolumeTolerance`).

## Q4: `cad.revolve` returns a "flat sheet" with volume 0, yet `shapeType` still says solid?

The section plane **does not contain the revolve axis**. A contour lying in a plane perpendicular to the axis sweeps out a zero-thickness planar ring — volume is always 0, while topologically it is still a closed sheet, so the type query answers `solid`; do not use it as a criterion.

- Fix: move the contour into a **plane containing the axis** (XZ around Z). Note `cad.profile` **only takes `contours` and has no `plane` parameter** (contours always live in XY), so use `cad.rotate(pr, DEGREE(90), { axis: [1, 0, 0] })` (use `rotate` / `place` / `applyMatrix`);
- `cad.revolve` now has a built-in zero-thickness guard and throws `E_REVOLVE_ZERO_THICKNESS` instead of returning a "solid" with volume 0.

## Q5: Why is `faceRef` unavailable after a multi-input `cad.union`?

With **3 or more inputs**, `union` switches to a single kernel merge (`fuseAll`). Geometry stays correct (no dropped operands or non-manifold edges as in the chained path), but **the kernel's fuseAll produces no face-evolution table** ⇒ no `roleTable` ⇒ `faceRef` degrades to nameless.

- Geometry correctness comes first: this is a deliberate trade-off, not a defect;
- Need face names? Chain pairwise `cad.union(a, b)` instead (each step runs `*WithHistory`), or `unifySameDomain` on the chained path before querying faces.

## Q6: How should a geometry acceptance report be read?

| Case | Report status | Can mark EQUIVALENT | Required action |
| --- | --- | --- | --- |
| bbox / volume / COM / topology pass and boolean `OK` | `EQUIVALENT` | yes | Store normally |
| geometric metrics pass, boolean `SLIVER_SUSPECT` | `GEOMETRY_EQUIVALENT_UNVERIFIED` | no | Inspect `residualOverArea`, `suspectCause`, and source STEP tolerances; after manual review still do not auto-upgrade |
| geometric metrics pass, boolean `DEGENERATE_SUSPECT` / `UNAVAILABLE` / `TIMEOUT` | `GEOMETRY_EQUIVALENT_UNVERIFIED` | no | Inspect `booleanPerturbation` and `suspectCause`; split solids member-by-member if needed |
| any bbox / volume / COM / topology mismatch | `DIFFERENT` | no | Fix the first differing face/member; never hide it with perturbed booleans |

Reports record `engineVersion` and effective `compareOptions` (`linearTolerance`, `volumeRelativeTolerance`, `booleanVolumeTolerance`, `booleanSliverFactor`, `booleanMode`, `pairingStrategy`, `poseMode`) in the header, so a stale report is distinguishable from a fresh run.

## Q7: Are kernel coordinates local or world coordinates?

`import_step` produces shapes whose kernel handles already bake the XCAF placement transform: `faceDetails` / `edgeDetails` coordinates (`location`, `normal`, `axis`, `p1`/`p2`) and all kernel measurements are in **world coordinates**. Do **not** multiply `location` from `faijs:assemblyMembers` (or `cad.stepPlacements`) onto kernel query output — that would double-transform. `cad.stepPlacements(shape)` only reads metadata, returning `location` as a 3×4 row-major array `[r00,r01,r02,tx,r10,r11,r12,ty,r20,r21,r22,tz]` (or an empty array when no assembly metadata exists). Text parsers that read local coordinates from STEP text must map placements themselves (faijs-step `analyze_geom.mjs --world`) before comparing with kernel queries.
