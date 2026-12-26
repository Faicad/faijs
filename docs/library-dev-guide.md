# Third-Party Library Development Guide

English | [中文](library-dev-guide.zh.md)

> This guide is organized by the three layers of the faijs ecosystem — what the **library author** writes, what the **Host** (engine assembly) handles, and what **`.faijs` scripts** call. Each layer has its own section: responsibilities, interfaces, and boundaries.

> Related documents: `docs/api-contract.md` (engine contract — §7 for the three API surfaces and the Result error system), `docs/ops-api-inventory.md` (the `cad.*` script-face API manual).

---

## 1. The three layers at a glance

```mermaid
flowchart LR
  A[Library author writes] -->|exported functions + annotations + contractVersion| B[Host assembles & admits]
  B -->|registerLib: defineOp ops pass through, bare fns lifted| C[.faijs calls]
  C -->|ns.fn / cad.* + Result unwrap at statement boundary| D[Engine dispatches & bridges]
  D -->|Shape / handle / data record| C
```

| Layer | Role | Writes / does | Produces | Key interface |
|---|---|---|---|---|
| ① Library author | TS/JS library developer | Exported functions, `Result` returns, `defineOp` / `fn.outputs` / `solidOf` annotations, `contractVersion` | A plain module namespace | `@faicad/faijs/sdk` |
| ② Host | Engine assembly (app / worker) | Creates the runtime, registers libraries, provides kernel & backends | Callable namespaces (`ns.*`, `cad.*`) | `runtime.registerLib(binding, ns, { autoLift: true })` |
| ③ `.faijs` script | User / UI / AI generated code | Imports libraries and calls their functions | Geometry products & data in the value store | `ns.fn(...)` / `cad.*` |

The data flow is one direction at authoring time and another at run time: the author writes a namespace, the Host registers and admits it, and scripts call the admitted functions — the engine handles dispatch, bridging, and the statement Result boundary between them.

---

## 2. Layer 1 — what the library author writes

### 2.1 The library module

A faijs library is a plain TS/JS module namespace of exported functions. The author writes the module; they do **not** register it — that is the Host's job (§3).

```ts
import { keep, fromBrep, getBackends, CONTRACT_VERSION } from '@faicad/faijs/sdk'

export const contractVersion = CONTRACT_VERSION

export function external(params: { teeth: number; moduleSize: number; thickness: number }) {
  // ... build the gear, return a faijs Shape or a geometry handle ...
}
```

### 2.2 Exported functions return `Result`

Library functions return `Result<T>` (`ok` / `err`). The engine unwraps at the statement boundary: an `err` becomes a statement failure (`ExecutionResult.failedAt`) — **not a crash**; earlier statements keep their outputs. Bugs (unexpected exceptions) still propagate out of `execute()`.

**Error contract (P1-2):** expected business failures returned by public ops must carry a stable `E_*` code, the op name, and a non-empty `hint`. Do not throw a bare `Error` from `src/api/**` or `src/brep/**` — construct `FaijsError` / `OpError` with an `E_*` code and actionable hint (enforced by `bareThrowNewError = 0` in `scripts/quality-budgets.json`). Tests assert the code and hint, not the full prose message.

### 2.3 Return values — the three-way classification

The engine distinguishes geometry from plain data by one discriminant — the `__occtWasm` marker (`isOcctHandle` in `brep/handle-bridge.ts`). Return one of three shapes:

| Return value | Classification | Engine behavior |
|---|---|---|
| faijs `Shape` (from `solid` / `fromBrep`) | already-wrapped | passed through unchanged |
| OCCT handle: object tagged `__occtWasm: true`, or a branded number id | geometry handle | tessellated + BREP slot registered (`fromHandle`) |
| plain object, no marker | data record (e.g. sheetmetal `part`) | stored as-is — **never** tessellated as a handle |

A data record where a handle is expected fails at the SDK boundary with `E_BAD_HANDLE`, not at kernel depth. Do not invent other handle shapes.

Two return shapes sit outside the three and are worth naming, because a lifted bare function reaches them with no author intent:

| Return value | Where it lands | Consequence |
|---|---|---|
| `undefined` (a `void` function) | misses the object test, falls into `fromHandle(undefined)` | hard failure: `E_BAD_HANDLE: expected an OCCT handle (numeric id or __occtWasm-tagged object); got undefined` |
| an unresolved `Promise` | the plain-object branch — `typeof` is `'object'`, no marker | **no error**: admitted as a data record, never awaited, never rejected — the value is silently lost |

The `Promise` row is the dangerous one: nothing in the pipeline reports it. §4.5 covers how a call ends up unawaited.

`unwrapResult` recognises a `Result` by one structural test — `typeof v.ok === 'boolean'` (`api/internal/result-unwrap.ts`). A data record carrying a boolean field named `ok` is therefore unwrapped as a Result: `ok: true` yields `v.value`, `ok: false` throws `OpError`. Never name a field `ok` in a returned data record.

### 2.4 Ops: `defineOp`

Declare the implementation and L3 metadata with `defineOp` (from `@faicad/faijs/sdk`):

```ts ignore-check
import { defineOp } from '@faicad/faijs/sdk'

export const intersect = defineOp({
  brep: (...shapes: Shape[]) => booleanBrep(shapes, 'intersect'),
  outputs: [...],             // named multi-product fields (§2.6)
  schema: { ... },            // param types for the UI panel (L3)
  slotMap: { ... },           // positional → object boxing, for brepjs-style calls
})
```

Note what is **absent**: no `keepHidden(...)` in the implementation. A boolean merges its operands, so it consumes them (§2.5) — declaring retention there would be the bug this example exists to prevent.

- **`brep`**: the only implementation slot. `defineOp` declares ops for the BREP chain (`cad`); a declaration without a `brep` function throws at construction. Mesh operations are not declared through `defineOp` — they live in the separate `cad_mesh` namespace (`@faicad/faijs-mesh`).
- **`kernel`** (not in the example above — `intersect` is `'common'`): required engine-scope declaration on every op. `'common'` means the implementation runs on both `occt` and `smlib`; `'occt'` / `'smlib'` means it is engine-exclusive (its implementation uses `occt.<method>` / `smlib.<method>` or a platform module). When the kernel is only **partially** supported, add `partial: true`: static precheck reports `partial`, while actual execution decides (no error = supported). The legacy `engines` field has been removed: passing it is rejected at construction time with a migration error; declare `kernel` (+ optional `partial`) instead.
- **`outputs`**: named multi-product fields (the only recognized multi-output contract name; array fields adopted element-by-element).
- **`schema` / `slotMap`**: L3 metadata — parameter types for the UI panel, and the positional → object boxing table for brepjs-style calls.

### 2.5 `keep` / `keepHidden` — UI-layer visibility

Which input shapes stay visible in the UI layer. There are two declaration channels, and only one of them belongs to the library author:

| Declaration site | Who writes it | Priority |
|---|---|---|
| Script statement (`part0.keep()` / `part0.keepHidden()` on its own line) | User / UI / AI | Highest — overrides the library default |
| Function body (`keep(...)` / `keepHidden(...)` inside the impl) | Library author | Default, overridden by a script statement |

Write a function-body declaration when the op **copies** instead of **merging**: `copy` / `clone` / `mirror` declare `keep(input)`, the pattern family (`linearPattern` / `circularPattern` / `gridPattern` / `rectangularPattern` / `mirrorJoin`) declares `keepHidden(input)` so the source leaves the canvas but stays exportable with `--include-hidden`. **Never declare retention in a boolean** (`union` / `subtract` / `intersect`, or the aliases `fuse` / `cut`): a boolean merges its operands into one result, so the operands are consumed. A user who wants one kept writes `part0.keep()`.

A script can never declare retention through an argument object — `{ keep: […] }` is `E_STATEMENT` at extraction time, and `a.keep(x)` / `cad.keep(a)` are rejected the same way. A keep statement takes no arguments and its receiver must be a declared variable.

### 2.6 Bare functions and `fn.outputs`

A plain exported function (no `defineOp`) is lifted into a brep-only op when registered with `{ autoLift: true }`. Declare multi-output fields with the one recognized annotation:

```ts ignore-check
interface PlanetaryOutput {
  sun: ValidSolid
  planets: ValidSolid[]
  ring: ValidSolid
}
export function planetary(params: PlanetaryParams): Result<PlanetaryOutput> {
  // ... build sun, planets, ring ...
  return ok({ sun, planets, ring })
}
;(planetary as { outputs?: string[] }).outputs = ['sun', 'planets', 'ring']
```

### 2.7 `solidOf` — explicit geometry terminal

For data-centric libraries (sheetmetal: `part` is a plain object with an embedded `solid`), provide `solidOf(part)` as the explicit geometry terminal:

```ts ignore-check
export function solidOf(part: SheetMetalPart): Result<ValidSolid> {
  return ok(part.solid!)
}
```

### 2.8 Hard constraints

1. **`contractVersion`**: match the runtime's (`assertContractVersion`); a library exporting `defineOp` ops is rejected without it.
2. **No engine internals**: no access to engine-internal mutable state (`currentStmt` / `script` / `outputCache` / `brepChain`), no DAG queries or mutation of published `Shape`s.
3. **Handle ownership**: once a returned handle is adopted by the engine, do not `delete()` it afterward (return = transfer). A handle is a number allocated from `0`, so `0` is a valid handle — see the engine-boundary contract in `docs/api-contract.md` §8.6.
4. **No kernel bootstrapping**: no `initOcctWasm()` / `setOcctWasmInitFn()` calls and no `import 'occt-wasm'` (`initBrepkitWasm()` is a deprecated legacy loader) — starting a kernel belongs to the Host (§3.1.1). A host-role package's own `test-setup.ts` is the sole exception.
5. **No raw kernel slot**: never read `getBackends().kernel.*`; take `getBrepApi()` (common engine face) or `occt.<method>` / `smlib.<method>` engine namespaces as §2.11 lays out.
6. **Op composition inside a library function**: nested `defineOp` calls are supported. A nested product does not register its own lineage node, and its handle lives in the enclosing statement's function-BREP domain — do not hold it after the library function returns. Every geometry input must carry a PartName (`nameOf(shape) !== undefined`); lineage N1 rejects anonymous inputs. Prefer calling the op (`cad.extrude`, `cad.subtract`, `cad.sweep`, …) over re-implementing its geometry through the kernel; use `getBrepApi()` only where no op exists (`fillet` / `chamfer` / `shell` selectors), for an arbitrary matrix transform, or for post-boolean naming propagation.

### 2.9 Every export is script-face API

Admission walks `Object.entries(ns)` — there is no notion of an internal or host-only export (§3.3). Constants, `contractVersion`, re-exported helpers and host-side lifecycle functions are all reachable from `.faijs`, and every export that is a function is subject to lifting, with the return-value contract of §2.3. Keep host-only helpers (reset / flush / collect callbacks, caches) in a separate module that the library imports, and export from the library only what a script is meant to call.

### 2.10 What the author produces

A plain module namespace: exported functions, optional annotations (`fn.outputs` on bare functions), optional `defineOp` declarations, and `contractVersion`. The Host receives this namespace as-is — it never rewrites the author's code.

### 2.11 Kernel access and the `kernel` declaration

Library code never reaches for a kernel by id and never reads a raw kernel slot. There are three access paths, and which one your code uses **is** its engine declaration:

| Your code is | Kernel access | Must declare | Must not |
|---|---|---|---|
| a common op / common library | `getBrepApi()` or `cad.*` ops | `kernel: 'common'` | `occt.*` / `smlib.*` symbols |
| an engine-exclusive op / library | `occt.<method>` / `smlib.<method>` namespaces (never common `cad` capabilities copied into them) | `kernel: 'occt'` / `kernel: 'smlib'` (+ `partial: true` when only partially supported) | putting generic cad capabilities into an engine namespace |
| a data / declaration library | nothing | nothing | any kernel symbol at all |

`getBrepApi()` is the common BREP engine face (`BrepEngineApi`). `occt` and `smlib` are statically generated reserved namespaces exposing only engine-exclusive methods (never generic `cad` capabilities) — using one makes the op engine-bound, so it must declare `kernel: 'occt'` / `'smlib'`. The runtime rejects mixed-engine use (`E_ENGINE_MISMATCH`). Whether an op is common or engine-specific is declared via `kernel`; `partial: true` marks partial support without a condition DSL.

#### Two levels — a positioning property and an implementation fact

The two levels answer different questions, so they are **not** a coarse and a fine version of the same thing:

- **Library level — a positioning property.** Written in the library's own `package.json` under `faijs.lib`, and read from there at admission — both when the Host auto-loads the library from a script `import` and when it registers the namespace explicitly with `packageName`. It answers "can this library exist on this engine at all?", judged from the library's semantic baseline (`conformsTo`) rather than by enumerating what its functions call: `faijs-freecad`'s geometry has to agree with FreeCAD, and FreeCAD's geometry is defined by OCCT, so it can only run there — a constraint no per-function `kernel` tag can express.
- **Function level — an implementation fact** (`kernel` / `partial`). It answers "which kernel does *this function's* implementation touch, and is support partial?". `defineOp` accepts `kernel: 'common' | 'occt' | 'smlib'` and optional `partial: boolean`.

```json
{
  "faijs": {
    "autoLift": false,
    "lib": {
      "role": "library",
      "conformsTo": "cadquery",
      "platform": ["occt"]
    }
  }
}
```

| Field | Meaning | Values |
|---|---|---|
| `role` | the library's role in the system | `library` (default) / `host` / `declaration` / `adapter` |
| `conformsTo` | **semantic baseline**: whose geometry semantics this library matches | `faijs` (native) / `cadquery` / `freecad` / `openscad` / … |
| `platform` | legacy library-level engine constraint kept for positioning/guards (`brepkit` deprecated) | `['occt']` / `['smlib']` / `[]` (common) |

Judge `platform` with one question: **does the capability L1 does not cover sit on the construction main path, or on a branch?**

| Library | Where the beyond-L1 capability sits | `platform` |
|---|---|---|
| gears | capping, tooth cutting, point projection — every gear goes through them | `['occt']` |
| fasteners | ruled thread surfaces, taper counterbores — two branches only | `[]` (common), with `kernel: 'occt'` on those two branches' ops |
| sheetmetal | all modeling and unfolding run directly on the OCCT kernel (`src/kernel/*`, exact BREP build/analysis/unfold) | `['occt']` |

Two checks run at assembly time:

- `platform` containing `occt` ⟹ the package must declare an `occt-wasm` `peerDependency` (**one-directional**). The reverse does not hold: `faijs-fasteners` has that peer yet declares a neutral platform, so a peer can never be used to infer `platform`.
- `platform` must agree with where the beyond-L1 capability actually sits, with `conformsTo` giving the semantic reason for it.

#### Function level — the annotation records the exceptions

An op declares its kernel in `defineOp`; a bare function can carry the same annotation on the function object. `kernel` is mandatory in intent for every op: no declaration means `'common'` only for legacy compatibility, not as a neutral "all engines" promise.

```ts ignore-check
export const buildThread = defineOp({
  name: 'buildThread',
  kernel: 'occt',
  brep: async (ctx, params) => { /* ... */ },
})
```

**The effective kernel is the op's `kernel` (`'common' | 'occt' | 'smlib'`), with optional `partial: true` for partially supported ops.** Execution decides partial support: no error means supported. The legacy `engines` field is rejected; `brepkit` remains accepted only as a deprecated engine id with the legacy `kernel: 'occt'` compatibility exception.

Two consequences worth knowing before you declare:

- The effective engine set is resolved at admission, which only exists on the **lifted** path, and a library-level `platform` is injected into bare functions only. So a declaration that cannot be honoured is refused at registration, never silently dropped: a removed `engines` field on any bare function (always rejected), a `fn.kernel` or non-empty `platform` declaration while the library is admitted `autoLift: false`, and a non-empty `platform` when the library also exports a `defineOp` op that carries no `kernel` of its own. Declare `"faijs": { "autoLift": true }` in the library's `package.json` (or register with `autoLift: true`) so the declaration has somewhere to land.
- A declaration covers a whole function. Where the platform dependency forks on a parameter, declare the conservative value (the function is platform-bound) or split it into two functions — there is no per-call-site declaration.

#### The Host's query surface

Both questions a caller can have are answered from the same single declaration, so the two views can never disagree with each other or with the dispatcher:

| Query | Answers |
|---|---|
| `runtime.describeLib(binding)` | the library's `{ role, conformsTo, platform }` plus per-function `{ kernel, partial, outputs }` |
| `runtime.libsUnder(engineId)` | given an engine, which functions are callable and which are statically rejected, each rejection carrying its reason |

The built-in `cad` face is a registered binding, so both queries cover it too — `runtime.libsUnder('smlib')` answers which built-in ops an smlib host can call; `brepkit` is deprecated but still accepted (`docs/api-contract.md` §7.12).

#### Prohibited in library code

1. `import 'occt-wasm'` / `import 'brepkit-wasm'`, and calling `initOcctWasm()` / `setOcctWasmInitFn()` (`initBrepkitWasm()` is a deprecated legacy loader). Booting a kernel belongs to the Host (§3.1.1); a library that does it creates a second kernel instance that collides with the Host's. A host-role package's own `test-setup.ts` is the sole exception.
2. Reading `getBackends().kernel.*`. That slot is `@internal` and holds whatever the current engine put there — take the common face (`getBrepApi()`) or an engine namespace (`occt.<method>` / `smlib.<method>`) instead.
3. Resolving an engine yourself with `getBrepEngine(id)` / `getActiveBrepEngine()`. Those are assembly-time and diagnostic APIs; a library states its engine requirement through a declaration and lets the Host resolve it.

#### Neutral-face helpers

The neutral face also keeps library code from re-deriving engine dialect: `shapeType(handle)` returns the lower-case `ShapeType` union; `isCompoundHandle(kernel, handle)` and `getSolids(kernel, handle)` classify a boolean result that legally wraps several solids (a through-cut splits one solid into two). Do not `toUpperCase()` the type, and do not reject a multi-solid compound only because a downstream kernel call needs one solid — that is a caller decision, not a classification.

---

## 3. Layer 2 — what the Host handles

### 3.1 Host responsibilities

The Host (a Node host or browser worker) assembles the engine and makes libraries callable:

1. Provides the engine: BREP kernel, backends, fonts/assets — via `createRuntime(ports, libs?, options?)`. Mesh ports (`csg` / `sdf` / `meshNamespace`) come from `@faicad/faijs-mesh`, not from core.
2. Registers libraries with `runtime.registerLib(binding, ns, { autoLift: true })`.
3. Provides the `cad` namespace (built-in ops) and hosts the value store.

### 3.1.1 Assembling the engine — kernel, BREP engine, and backends

`createRuntime(ports, libs?, options?)` creates a *runtime instance*; it does **not** by itself provide a geometry kernel. A usable Host must additionally initialize the OCCT wasm kernel, register the BREP engine, and push the backend configuration into the global runtime state. Without these, bare calls to the ① TS-compat face (`box`, `union`, …) and script-face booleans fail.

A complete, copy-pasteable bootstrap:

```ts
import { createRuntime, createNodePorts, initOcctWasm } from '@faicad/faijs/node'
import { registerOcctBrepEngine, OCCT_BREP_ENGINE_ID } from '@faicad/faijs/brep/engine/adapters/occt'
import { getBrepEngine, getActiveBrepEngineId } from '@faicad/faijs/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION } from '@faicad/faijs/runtime-state'

// One-time Host bootstrap. Call once at startup, before any geometry op.
// Order matters: kernel -> engine registration -> backend config.
export async function assembleHost(): Promise<void> {
  // 1. Boot the OCCT wasm kernel.
  await initOcctWasm()

  // 2. Register the OCCT BREP engine into the engine registry.
  await registerOcctBrepEngine()

  // 3. Read the registered engine back and push the full backend config.
  const eng = await getBrepEngine(OCCT_BREP_ENGINE_ID)
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: {
      brepEngineId: getActiveBrepEngineId() ?? OCCT_BREP_ENGINE_ID,
    },
    kernel: { brep: eng.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: undefined,
  })
}
```

After `assembleHost()`, create a runtime for script execution (② script face) or call the ① TS-compat flat functions directly — the ① face needs no runtime once the kernel/engine/backends are configured:

```ts ignore-check
import * as F from '@faicad/faijs'
import { createRuntime, createNodePorts } from '@faicad/faijs/node'
import * as gear from 'my-gear-lib'

// ② script face: run .faijs
const runtime = createRuntime(createNodePorts(), 'auto')
runtime.registerLib('gear', gear, { autoLift: true })
await runtime.execute('let g = gear.external({ teeth: 20, moduleSize: 2, thickness: 10 })')

// ① TS-compat face: bare function calls (no runtime needed after assembleHost())
const a = await F.box(10, 10, 10)
const b = await F.union(a, await F.translate(a, [5, 0, 0]))
```

#### Three pitfalls (observed empirically)

1. **`createRuntime` without `registerOcctBrepEngine` → `[faijs/bridge] BREP engine API not available: BREP operations require an initialized engine`.** Script-face calls get a kernel via the brep chain automatically, but bare ①-face calls do not. Always run `assembleHost()` first.
2. **`configureBackends` missing `config.brepEngineId` → `E_BREP_UNSUPPORTED: op 'sweep' requires engine occt (current=<none>)`.** The `config` field is a *getter* at `runtime.ts`; copying a snippet that only sets `config: { mode: 'brep' }` leaves `brepEngineId` `undefined`, and the first platform op is rejected before execution. Neutral ops are not rejected, but they lose the engine fact too: `hasNativeHistory` answers "no" for an unknown engine, so a boolean op silently takes the plain L1 route and drops face evolution and role-table propagation. Always pass `brepEngineId` together with `mode` — the runtime derives it from the registry, so only hand-rolled configs (tests) can miss it.
3. **`defineOp`-wrapped functions return `Promise<Shape>`, not `Result`.** The ①-face ops (`box`, `union`, `volume`, …) are `defineOp` wrappers; calling them yields a `Shape` (or a promise of one), **not** a `Result`. Testing such a value with `isErr(x)` gives a false positive — `isErr` checks `ok === false`, but a `Shape` has no `ok` field. Only values *you* return from your own library functions carry a `Result`.

### 3.2 Registering a library

```ts ignore-check
import { createRuntime, createNodePorts } from '@faicad/faijs'
import * as gear from 'my-gear-lib'

const runtime = createRuntime(createNodePorts(), 'auto')
runtime.registerLib('gear', gear, { autoLift: true })
```

The `binding` (`'gear'`) is the name scripts import and call: `gear.external({ ... })` in `.faijs`.

Registration is identical for a faijs-native library (consumes core `Shape`s, calls core ops internally, like `sheetmetal`) and a brepjs-shaped library (consumes brepjs-shaped `Shape`s): `registerLib(binding, ns, { autoLift: true })`, with no extra flag. Every shape argument reaches the library unchanged — the engine rewrites nothing on the way in — so a library that needs a kernel handle reads it off the shape itself via `brepOf` (`@faicad/faijs/sdk`).

### 3.3 Admission — what happens to each export

With `{ autoLift: true }`, the Host's admission step processes every export of the namespace:

| Export kind | What happens |
|---|---|
| `defineOp`-declared function (carries `DUAL_OP_META`) | Passes through with its spec intact — no rewriting |
| Bare function | Lifted into a brep-only op; `fn.outputs` (if present) becomes its `outputs` spec |
| `contractVersion` | Validated against the runtime's (`assertLibConforms`) — mismatch rejects the library |
| Other values (constants, data) | Registered as-is for script access |

Lifting is decided once for the whole namespace, not per export: `autoLift ?? !hasDualOp(ns)`. A namespace containing at least one `defineOp` function is inferred `false` — so in a **mixed** library (one dual-op plus plain helpers) the helpers are *not* lifted, while in an all-bare-function library they are. Pass `autoLift` explicitly when a namespace mixes the two kinds, rather than relying on the inference.

### 3.4 Engine boundary behavior (Host has no knowledge of it)

When a script calls an admitted function, the engine itself handles the boundary mechanics — the Host writes none of this:

1. **Engine check**: the op's `kernel` (`'common' | 'occt' | 'smlib'`) is checked statically against the current BREP engine before execution; no runtime fallback.
2. **Pass-through**: faijs `Shape` arguments reach the library unchanged, as they are (no rewriting on the way in).
3. **Call + unwrap**: the function runs; a `Result` `err` is unwrapped into a statement failure.
4. **Adopt**: geometry products cross back as faijs `Shape`s (tessellation + BREP slot); plain data passes through (§2.3).

### 3.5 What the Host produces

Callable namespaces: `gear.*` (third-party) and `cad.*` (built-in), both usable from `.faijs` with the same statement-level semantics.

### 3.6 Opting out of lifting — data and declaration libraries

A library whose functions return data or only register declarations (kinematics, annotations, metadata, colours) must not be lifted. Every lifted function is wrapped into a brep-only op, so its product crosses `wrapBrepOne`, where a `void` or primitive return becomes `E_BAD_HANDLE` (§2.3). Three ways to keep a library unlifted:

| Mechanism | Written by | Keyed on | Applies to |
|---|---|---|---|
| `registerLib(binding, ns, { autoLift: false })` | Host | the binding name | host-registered libraries |
| `libLoader.options.autoLiftFor = (name) => (name === 'my-lib' ? false : undefined)` | Host | the import specifier as written in the script (`packageName ?? specifier`) | libraries auto-loaded from `import` statements |
| `"faijs": { "autoLift": false }` in the library's `package.json` | Library author | the package name | browser hosts — `createBrowserLibLoader` picks it up from build-time `lib-meta.json` or via `prefetchMeta()` |

Return `undefined` — not `false` — from `autoLiftFor` for every library you do not mean to affect: `undefined` falls back to `options.autoLift` and then to the inference.

With lifting off, the namespace is injected as-is. Functions stay synchronous, may return `void` or any value, and behave as ordinary JS to the script. The library gives up the boundary services that lifting provides: no `Result` unwrapping (the script receives the `Result` record itself), no multi-output adoption through `fn.outputs`, and no platform gating (§4.4).

---

## 4. Layer 3 — what `.faijs` calls

### 4.1 Call forms

Top-level call arguments are full expressions (`lang/parser.ts`) — **`.faijs` is a true JS subset at the call site**:

- **Positional arguments of any form, in any mix**: literals (`addHole(p, 'root', 15, 15, 4)`), arrays, declared variables, member access (`hem(p0.solid, spec)`), nested namespace queries, runtime expressions.
- **Multiple object arguments are kept as-is**: `tabAndSlot(p, tabSpec, slotSpec)` works — no overwrite, no merge. The *last* plain object is the options slot (op options only — retention is never one of them, §2.5); earlier objects are positional data.

```js
import * as gear from 'my-gear-lib'
let g1 = gear.external({ teeth: 20, moduleSize: 2, thickness: 10 })
let b0 = cad.box(30, 30, 5)
let u1 = cad.union(g1, b0)
```

### 4.2 Statement-boundary behavior

Every statement that calls a library op is a boundary: the `Result` is unwrapped (`err` → `ExecutionResult.failedAt`, earlier statements keep their outputs), and a script-level `keep` / `keepHidden` statement overrides any function-body declaration (§2.5).

### 4.3 Call matrix

1. **The object-form entry is a recommended style, not a requirement.** Spec-object parameters stay idiomatic, but string-id / scalar / array first parameters are callable too.
2. **Record *fields* are readable in the script** (`hem(u1.solid, …)` — member access is a runtime-evaluated expression). Whole-record passing still works.
3. **Library `err` results are statement failures, not crashes** — `OpError` → `ExecutionResult.failedAt`; earlier statements keep their outputs.

Verified against `@faicad/sheetmetal` (whole-package registration, `{ autoLift: true }`) — every signature shape is callable now:

| Callable | Example |
|---|---|
| spec-object functions | `author(spec)`, `hem(p, spec)` |
| string-id / scalar / array functions | `addHole(p, 'root', 15, 15, 4)`, `allowance(p, 0.44)` |
| member access on variables | `hem(p0.solid, { kFactor: 0.44 })` |
| multiple object arguments | `tabAndSlot(p, tabSpec, slotSpec)` |
| geometry terminal | `unfoldSolid(s1)` — consumes the input `Shape` directly (no view adapter) |

`solidOf` remains as an explicit terminal for the TS compat face and library-side use; on the script face it is no longer *required* — member access (`p.solid`) reaches the field directly.
### 4.4 Platform ops and the `kernel` declaration

An op whose implementation statically imports a platform module (`occt-kernel/*`) or uses the `occt` / `smlib` namespace is an **engine-bound op**. It must declare its kernel in `defineOp`:

```ts ignore-check
import { defineOp } from '@faicad/faijs/sdk'
import { occt } from './my-occt-only-helper' // engine-bound implementation

export const myOp = defineOp({
  name: 'myOp',
  kernel: 'occt', // 'common' | 'occt' | 'smlib'
  // partial: true, // optional: partially supported; execution decides (no error = supported)
  brep: async (ctx, ...args) => { /* ... */ },
})
```

Rules (checked by `assertLibConforms` + the `check-platform-imports.mjs` CI guard):

1. **`kernel` is the engine-scope declaration** — `'common'` (both occt and smlib), `'occt'`, or `'smlib'`. Missing `kernel` is backfilled from the cad kernel map; there is no "undeclared = neutral = all engines" promise.
2. **`partial: true` marks partial support** — no condition DSL: static precheck reports `partial`, actual execution decides (no error = supported).
3. **No generic cad capabilities in engine namespaces** — `occt.<method>` / `smlib.<method>` contain only engine-exclusive APIs; generic capabilities belong to `cad` (abuse is rejected with `E_USE_CAD_OP`).
4. **Engine mismatch fails at execution/precheck** — using both namespaces in one script, or calling an op under an unsupported engine, fails before touching the kernel (`E_ENGINE_MISMATCH` / `BrepUnsupportedError`). `brep_mock` is exempt (test stand-in).
5. **Library `defineOp` ops obey the same rule** — declare `kernel` in `defineOp`; the legacy `engines` field is rejected at construction. `brepkit` remains accepted only via the deprecated `kernel: 'occt'` compatibility exception.

### 4.5 Library calls outside a statement position

Three places where a library call behaves differently than §4.1 suggests. The local function ABI itself (injected namespace bindings, outer-reference injection, verbatim body) is specified in `docs/language-design.md` §6.2.

1. **A user function body reads top-level script variables (read-only).** The body resolves top-level `const` / `let` variables and top-level functions **at call time** (forward references supported: the function may be defined before the declaration and called after it); a top-level `let` changed between two calls is picked up by later calls. An assignment to a top-level name inside the body lands in a local binding — the top-level value stays untouched, and other calls of the same function are unaffected; same-name local declarations (block-level or inside nested functions) shadow the top-level binding per JS scoping rules. Parameter default expressions referencing top-level variables are unsupported (defaults evaluate before the injection).
2. **Op / local-function calls in a body's direct scope are awaited.** Both execution backends inject `await` for `ns.fn(…)` and top-level local-function calls in the body's direct scope (array elements, arguments, template positions included), matching the statement-boundary await semantics. Two exceptions — do not rely on them: calls inside **synchronous nested functions** within the body are not injected (the VM backend hands on pending Promises while the interpreter backend awaits — the two backends disagree there); top-level variable references in parameter defaults evaluate before the injection (see item 1).
3. **A namespace binding is not a top-level identifier.** It is bound where the statement transform rewrites a call into `await __ns.<binding>.<fn>(…)`. In any other top-level value position — `let ms = [anim.driver('a', 1)]` — the name stays unbound and fails with `anim is not defined`. Write such an array literal inline as the call argument instead.

A script cannot repair (2) by awaiting by hand: `await` in an argument position is rejected at parse time with `E_VALUE: unsupported value expression: AwaitExpression`.


---

## 5. End-to-end walkthrough

One function crossing all three layers, step by step:

1. **Author writes** (`Layer 1`): `planetary` returns `Result<{ sun, planets, ring }>` and carries `fn.outputs = ['sun', 'planets', 'ring']` (§2.6).
2. **Host registers** (`Layer 2`): `registerLib('gear', gear, { autoLift: true })` — `planetary` is lifted into a brep-only op with `outputs: ['sun', 'planets', 'ring']`; `contractVersion` is validated (§3.3).
3. **Script calls** (`Layer 3`): `let p0 = gear.planetary({ ratio: 4 })` — the engine dispatches, passes shape inputs through, calls `planetary`, unwraps the `Result`; retention comes from the function body's own `keep()` or from a script-level `part.keep()` statement, never from the call's arguments (§2.5).
4. **Products return**: `p0.sun` / `p0.planets` / `p0.ring` are adopted as faijs `Shape`s (or data records), stored in the value store — usable by later statements (`cad.union(p0.sun, b0)`).

Each step belongs to exactly one layer: author writes, Host admits, script calls, engine bridges.

---

## 6. Porting an existing brepjs library

Already wrote a brepjs library? Porting is mostly mechanical — faijs shares the brepjs conventions (positional params, `Result` returns, the DSL):

1. **Change imports**: `from 'brepjs'` → `from '@faicad/faijs'` (including `package.json`).
2. **Remove `registerKernel` calls** — faijs manages the kernel (single-instance); the host provides it.
3. **Remove `pinned` arrays / finalizer workarounds** — the adoption lifecycle (call → unwrap → adopt) is handled by the engine; the library no longer manages disposal.
4. **Register the namespace**: `runtime.registerLib('mylib', myNamespace, { autoLift: true })`.
5. **Add `fn.outputs` / `solidOf` where needed** (§2.6 / §2.7).

A returned handle keeps borrowed-view semantics (not owned, not disposed) until the engine adopts it, so ownership transfer on return is the whole contract — the borrowed-view notion is self-contained in brepjs's own conventions. For engine-boundary questions, Layer 1 (§2.3 return classification, §2.6 `outputs`, §2.7 `solidOf`, §2.8 hard constraints) is authoritative.

---

## 7. Unit and measurement utilities

### 7.1 Angle parameters

faijs angles are radian-native since 2026-12-18. Library authors exposing an angle-bearing parameter use the value directly; nothing guesses units from numeric patterns and the static layer never rewrites values:

```ts
function myOp(params: { angle: number }) {
  // params.angle is already radians; scripts write degrees explicitly as DEGREE(x)
  return params.angle
}
```

Declare the slot as `angle: 'angle'` in `paramDims` (or as appropriate for the op); the static dimension layer reads bare numbers as radians by default (silently, no warning). `setUnits({ angle: 'degree' })` is an explicit opt-in bridge that wraps bare angle arguments as `DEGREE(<source>)` for scripts declaring it at top level, and only a bare `Math.PI` expression raises `E_DIM_BARE_NUMBER` (read as the default degree angle). See `docs/api-contract.md` §15.3–§15.5 for the full contract.

### 7.2 Measurement mode

Library authors do not need to interact with the measurement system directly — the runtime's `afterStatement` hook handles snapshot collection. However, libraries that wish to expose custom measurement values (e.g. mass, moment of inertia) can use `reportRuntimeNotice` to surface diagnostics that merge into `ExecutionResult.infos`.

The `setMeasureMode` / `getMeasureMode` API and the `ShapeMeasurement` / `MeasureMode` / `MeasureSpec` types are exported from `@faicad/faijs` for host-side use (CI pipelines, auditing tools). See `docs/api-contract.md` §18 for the full contract.
