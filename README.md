# @faicad/faijs

English | [中文](README.zh.md)

Faicad CAD execution engine — a `faijs` language parser, BREP geometry operations (the `cad` namespace) plus a separate mesh namespace (`cad_mesh`, `@faicad/faijs-mesh`), and a `CadRuntime` orchestrator.

- **L0 text layer** (`src/lang/`): `faijs` = a legal subset of JavaScript that keeps only `if`/`else` (top level and function bodies); all other control flow (`for`/`while`/`do`/`switch`/`try`, etc.) is rejected at every AST position. Scripts are parsed with acorn, compiled to a zero-import ESM module, and executed by the JS VM (never `eval`/`new Function`).
- **L1 geometry layer**: the `cad` namespace is BREP-only (`src/brep/`, OCCT); mesh operations live in the separate `cad_mesh` namespace (`packages/mesh`, manifold-3d) and cross the boundary only via `cad.fromMesh` (mesh → BREP, lossy) and `cad_mesh.fromBrep` (BREP → mesh).
- **L2 orchestration** (`src/cad-runtime/`): `CadRuntime` + `HostPorts`.
- **L3 host** (`src/node-host/` / `src/browser-host/`).

Modeling capabilities beyond raw geometry (contract: `docs/api-contract.md` §12; inventory: `docs/ops-api-inventory.md` §2.5, §8.25, §8.38, §8.41):

- **Assembly constraints**: the constraint-solving layer accepts `mate` / `align` / `coincident` / `concentric` / `distance` / `angle` / `parallel` / `perpendicular` / `fixed` (plus world-anchoring `fixedPoint` / `fixedAxis` / `fixedRotation`), solved by the built-in chain solver or the CadQuery-semantics global solver (Levenberg–Marquardt); the output is per-member final poses.
- **Kinematic joints & motion queries**: single-DOF `revolute` / `prismatic` joints with limits (`assembly({ joints, drive })`; multi-DOF types are rejected explicitly, never silently downgraded); solved poses surface through `ExecutionResult.kinematics`; the pure query ops `cad.jointTrajectory`, `cad.inverseKinematics`, and `cad.mechanismDOF` complete the motion surface.
- **Appearance / materials**: `Shape` instance methods `setColor` / `setMaterial` / `setOpacity` / `setAppearance` / `getAppearance` carry a JSON-serializable `PbrAppearance` through both the mesh and BREP paths; downstream geometry inherits the first appearance-bearing input.

Units: millimeters, +Z up, angles in degrees. Contract docs: `docs/api-contract.md`, `docs/language-design.md`, `docs/sketch-contract.md`, `docs/fai-zip-format.md`.

## Entry points

| Import | Contents |
|---|---|
| `@faicad/faijs` | Full API (L0–L3, incl. Node host); the built-in `cad` library ops are re-exported here |
| `@faicad/faijs/browser` | Browser-safe subset (no `node:*`) |
| `@faicad/faijs/node` | Node host entry |
| `@faicad/faijs/sdk` | **Third-party library authoring surface** (zero heavy deps) |
| `@faicad/faijs/symbol-table` | Symbol table of the built-in `cad` library plus the extension registry a host uses to register a library's function names |

The editor extension ops are subpaths of `@faicad/faijs` (merged into core on 2026-10-13). They are **not** a standard library and not part of the faijs core language: they group the ops originally written for the 3d_editor application to satisfy that app's specific needs. Other applications should not depend on them:

| Import | Contents |
|---|---|
| `@faicad/faijs/extra` | Editor ops (`fai_drill` `fai_extrude` `fai_split` `group` `assembly` `copy` `load`) and creators (`text` `svgExtrude`), with the svg / 3D-text preview helpers |
| `@faicad/faijs/extra/browser` | Browser/worker entry — the same surface |
| `@faicad/faijs/extra/editor-ops` | The editor ops without the creators: three's basic API only, no `three/examples` — for hosts that must not bundle the addons |

## Developing a third-party library (`@faicad/faijs/sdk`)

A `.fai.js` script can `import * as gear from 'my-lib'` and call `gear.makeSpurGear(...)`; the host loads your module (`import(url)`) and registers it via `CadRuntime.registerLib(binding, module)` **before** any check/execute. Published example: `@faicad/faijs-gears` (15 gear factories, verbatim CadQuery ports).

Your module is a plain ESM file exporting functions — write it against the SDK entry:

```ts ignore-check
// my-lib.mjs
import { solid, fromBrep, keep, getBackends, CONTRACT_VERSION } from '@faicad/faijs/sdk'

// Optional but recommended: pin the runtime contract version (registerLib validates it).
export const contractVersion = CONTRACT_VERSION

// Library functions follow the faijs source signature: (inputShapes…, params) — no hidden args.
export function makeSpurGear({ module = 2, teeth_number = 24, width = 8 } = {}) {
  // Shapes you produce MUST be created through the constructors so the engine
  // recognizes them (identity table) and can union/drill/extrude them downstream.
  const mesh = buildSpurGearMesh(module, teeth_number, width)
  return solid(mesh)
}

export function cutGear(input, { module: m, teeth }) {
  const { csg } = getBackends() // kernel / csg / sdf / fonts / assets are injectable resources
  const result = cutTeeth(input, m, teeth)
  // BREP chain: register the OCCT handle so hasBrep()/brepOf()/STEP export work.
  return fromBrep(result.mesh, { solid: result.solid, faceEvolution: result.faceEvolution })
}
```

Contract points:

- **Signature form**: `(input, params)` — matches the faijs source form; the engine calls `ns.<callee>(inputs..., args)` with the args object merged, exactly like the built-in `cad.*` ops. No hidden `exec` parameter.
- **Shape identity**: every returned shape must come from `solid(mesh)` / `fromBrep(mesh, holder)` / `compound(children)`; otherwise the engine treats it as an opaque value and downstream geometry ops (union, drill, …) reject it.
- **`keep(...shapes)` / `keepHidden(...shapes)`**: call inside your function body to declare which input shapes stay visible / hidden after your op (replaces the old per-op `keep` type annotations).
- **`contractVersion`**: export it (matching `CONTRACT_VERSION`) so `registerLib` can reject incompatible versions loudly instead of silently misbehaving.
- **Brep-only**: `hasBrep(shape)` / `brepOf(shape)` let you check whether an input is on the BREP chain; a `defineOp` op runs on the BREP chain only and a non-BREP input is rejected statically, never downgraded to mesh by try/catch at runtime.

Loading is the host's job (URL → `import(url)` → `registerLib`); the SDK never loads modules itself and ships with **zero heavy runtime dependencies** (no `three`, `occt-wasm`, `manifold`, `node:*`) — enforced by a dist guard test.
