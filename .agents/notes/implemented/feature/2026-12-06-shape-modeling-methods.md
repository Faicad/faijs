# Agent Note: Shape geometric-method face (chained modeling, 8 verbs)

Status: implemented

English | [中文](2026-12-06-shape-modeling-methods.zh.md)

## Problem

Chained modeling (`let result = cad.box(20, 20, 20).fillet({ edges: '|Z', radius: 2 })`) is the default authoring idiom, and both execution backends already evaluate member calls on non-bare receivers (awaiting each link's result). But Shape instances carried no geometric methods — only appearance/meta/PMI methods existed — so a geometric chain had nothing to call. The verbs existed only in functional form (`cad.fillet(shape, params)`), which made the chained idiom a runtime `TypeError` waiting to happen and left the language-level chain support without an entity-level counterpart.

## Decision

`packages/core/src/api/modeling-methods.ts` attaches the first batch of 8 high-frequency verbs as Shape instance methods: `fillet`, `chamfer`, `cut`, `join`, `intersect`, `hole`, `pocket`, `shell`. Every method delegates to the same `defineOp` function object the `cad` namespace serves (single implementation, no duplicates): `cut` → `subtract`, `join` → `union`, `hole` → `drill` (cylindrical-hole semantics), the rest name-matched. The method signature is the functional signature minus the first parameter; methods are async (engine ops) and return a new Shape, not `this`.

Attachment happens in `solid()` through a registration slot (`api/modeling-attach.ts`), not a static import: `shape → modeling-methods → op modules → define-op → shape` is a module-initialization cycle, and op modules call `defineOp` at module top level, so a static import from `shape.ts` evaluated `fillet.ts` while `define-op.ts` was mid-evaluation and hit the `DUAL_OP_META` TDZ (4 suites failed to load). The slot is zero-dependency; `modeling-methods` self-registers into it at module evaluation, and the evaluation edge lives in `api-namespace` (the `cad` namespace is always built before any op executes, so the attacher is registered before the first solid is produced). The slot passes shapes through unchanged when unregistered — direct op-module calls that bypass the cad namespace produce solids without modeling methods, the same boundary appearance methods have.

Naming isomorphism is pinned by real-engine tests (`test/api/modeling-methods.test.ts`): a chained statement and the handwritten nested form share the same statement, the same evaluation order (receiver first), and therefore the same lineage registration (the first op to register owns the anchor; later links skip registration), the same part-key role table (the last `recordOutput` wins in both forms), and the same face naming. The pins compare volume, bounding box, role-table geometry keys (never kernel hashes — occt hashes are pointer values and non-deterministic across executions), lineage node (op/inputs/outputs/provenance), and `faceNaming`, across check/vm/interpreter, including the mixed chain `.fillet(...).setColor(...)` on both backends. `ShapeModelingMethods` is exported as a type only, so the api-surface snapshot is unchanged (verified, zero drift).

Terminal semantics (refined same day, following the pins' first probe): the method face initially left its receiver live — `let part1 = part0.hole({...})` kept both `part0` and `part1` as terminals, while the functional form (`cad.drill(part0, ...)`) consumed `part0`; a chain consumed its receiver but `expandChains` output (bare member-call form) broke equivalence at the terminals layer, which the P1 expansion-equivalence pins never compared. `lineConsumes` (the single consumption oracle, `cad-runtime/live-shapes.ts`) gained a method-face rule: an assigned statement whose callee is in `CONSUMING_MODELING_METHODS` (exported by `api/modeling-methods.ts`, pinned equal to the attached method-name set) consumes its receiver. The rule sits after R1 (`keep` wins) / R2 (bare calls don't consume) / R3 (pure-data outputs don't consume), and both `computeLiveTerminals` and the consume-rule path (`ConsumeRuleOptions.consumingMethods` → `direct-executor` `markConsume`) feed it from the same source, so terminals and R-A/R-B/R-C share one oracle. Pins: three-form terminal parity (functional / bare-receiver method / chain → `[part1]`), variadic receiver+positional (`join`), expandChains terminal equivalence, `keep()` precedence, bare member call unaffected, sketch-builder receivers unaffected.

## Alternatives considered

- **Static import of the method face in `shape.ts`.** Rejected: the module-initialization cycle above made 4 test suites die on `DUAL_OP_META` TDZ; the registration slot cuts the cycle while keeping `solid()` the single attach point.
- **Duplicate method implementations on Shape.** Rejected: dual implementations drift from the op layer; delegating the same `defineOp` objects keeps chain form and functional form literally the same call.
- **Sync methods returning `this` (appearance precedent).** Rejected: geometric verbs are async engine ops that produce new shapes; returning `this` would be wrong for geometry.
- **`punchHole` for `hole`.** Rejected: `punchHole` takes a params object with an `on` selector (profile-punch form), not `(shape, params)`; `drill` matches the cylindrical-hole semantics and signature.
- **A "consuming ops" whitelist separate from the method face.** Rejected: the consume decision is knowledge of the method face, so it lives there (`CONSUMING_MODELING_METHODS`), and a pin asserts the set equals the attached method names — no second list to drift. Builder/appearance method names have zero overlap with the 8, and the receiver must be a shape variable for the rule to fire at all.

## Consequences

- The chained idiom executes end to end on the real engine with naming identical to the nested form; hosts that expand chains (see the expandChains note) get per-link statements whose geometry and naming match handwritten code exactly.
- `scripts/fix-import-extensions.mjs` now rewrites bare side-effect imports (`import './x'`) in dist too — previously only `from '...'` / `import('...')` were covered, and a bare import shipped without its `.js` extension, breaking Node ESM loading of the built package.
- Solids produced outside the runtime/namespace path (direct op-module calls) do not carry modeling methods until the namespace is built; all runtime paths attach them.
- Chain-first AI-facing documentation and example sweeps remain future work and will carry their own notes.
