# faijs API Contract (Current Design Intent)

English | [中文](api-contract.zh.md)

> Position: This document records the **current** API contract of faijs — layering and package structure, engine/library responsibility boundaries, naming rules, statement model, syntax, terminal detection, execution, geometry engine slots, host injection and consumption surface.
>
> **This document covers the standing interface contract only: it does not track development plans or defects, and it does not reference `docs/plans/` documents.**
>
> Related documents:
> - `docs/language-design.md` — `.faijs` language and incremental execution contract
> - `docs/ops-api-inventory.md` — API manual for writing `.faijs` code (AI/user side, generated file)

---

## 1. Architecture Layers and Package Structure

faijs is an **npm workspaces monorepo**. The root package `@faicad/faijs-monorepo` is a private aggregator; the public package name `@faicad/faijs` is `packages/core` (the engine, L3 API surface, and all `cad` namespace ops). Former separate packages (`faijs-sketch`, `faijs-extra`, `faijs-draw`) were merged into core on 2026-10-13.

| Package | Package name | Responsibility |
|---|---|---|
| `packages/core` | `@faicad/faijs` | **Engine + L3 API surface**: parse / validate / schedule / bookkeep / resources, plus every op in the `cad` namespace (assembly and boolean included) in `core/src/api/` |
| `packages/cam` | `@faicad/cam` | CAM declarative-library port (surfacing / roughing / G-code / simulator) |
| `packages/faijs-gears` | `@faicad/faijs-gears` | Gear factories (CadQuery ports) |
| `packages/faijs-fasteners` | `@faicad/faijs-fasteners` | Fastener factories |
| `packages/faijs-viewer` | `@faicad/faijs-viewer` | Viewer helpers |
| `packages/sheetmetal` | `@faicad/sheetmetal` | Sheet-metal operations |
| `packages/cq-compat-compare` | `@faicad/cq-compat-compare` | CadQuery compatibility comparison |
| `packages/fixtures` | `@faicad/faijs-fixtures` | Private, data only |
| `packages/tests` | `@faicad/faijs-tests` | Private, integration tests |
| `packages/demo` | `@faicad/faijs-demo` | Private, vite demo |

Dependencies are one-directional and acyclic: `faijs-gears / faijs-fasteners / sheetmetal / cam / faijs-viewer / cq-compat-compare → core`, `tests → fixtures`, `demo → core`. **core has no internal dependencies.**

```
┌──────────────────────────────────────────────────────────────┐
│ L0  text layer  packages/core/src/lang/                      │
│   parser (acorn + syntax gate)   codegen (debug re-print)    │
│   compile (to zero-import ESM)   allocate-id (partN)         │
│   keep (retention directives)   internal statement model     │
├──────────────────────────────────────────────────────────────┤
│ L0+ anchor  packages/core/src/runtime-state.ts (no imports)  │
│   Backends / keep sink / Shape identity tables / contract ver│
├──────────────────────────────────────────────────────────────┤
│ L1  geometry library  packages/core/src/api/ (L3 API 面)      │
│   primitives transform drill extrude knurl                   │
│   chamfer fillet boolean split compound copy geom reconcile  │
├──────────────────────────────────────────────────────────────┤
│ L1' engine core  packages/core/src/{mesh,brep,topology}/     │
│   brep/engine registry | topology | 2D geometry | measures  │
├──────────────────────────────────────────────────────────────┤
│ L2  orchestration  packages/core/src/cad-runtime/            │
│   CadRuntime (execute/append/update/check — text in, result out)│
│   ModuleExecutor (module load + incremental + persistent ctx)│
│   direct-executor (op engine check)   terminal-dag          │
│   module-resolver (on-demand library resolution)             │
├──────────────────────────────────────────────────────────────┤
│ L3  Host  node-host (fs/CLI)   browser-host (worker/fetch)   │
└──────────────────────────────────────────────────────────────┘
```

### 1.1 Entry export surface

The package `@faicad/faijs` (= `packages/core`) exposes many subpath exports (the `exports` field of `package.json`). The primary host-facing entries:

| Entry | Contents | Notes |
|---|---|---|
| `@faicad/faijs` | Full API (L0–L3, incl. Node host); the built-in `cad` library ops are assembled and injected by `createRuntime` | Unified host entry; **the package name must not change** |
| `/browser` | Browser-safe surface (no node-host) | Preferred entry for hosts (3d_editor) |
| `/sdk` | **Third-party library authoring surface**, zero heavy dependencies | The only entry a library author should depend on |
| `/api` | L3 library function namespace (platform ops) | `cad` is assembled and injected by `createRuntime` |
| `/csg` | CSG / Manifold data exchange | Browser-safe |
| `/sdf` | SDF runtime templates and types | Browser-safe |
| `/node` | Node-only: `createNodePorts` / CLI / FsAssetResolver | Must not enter browser builds |
| `/module-resolver` | Third-party library version resolution | See §10.4 |
| `/sketch` | Sketch subsystem (planegcs solver, shapes, constraints) | Merged from former `@faicad/faijs-sketch` |
| `/extra` | Editor ops and creators (`fai_drill`, `text`, `svgExtrude`, …) | Merged from former `@faicad/faijs-extra` |

The package also exposes fine-grained subpaths (`@faicad/faijs/runtime-state`, `/shape`, `/identity`, `/lang/*`, `/brep/*`, `/mesh/*`, `/topology/*`, `/occt-kernel/*`, `/smlib-kernel/*`, `/primitives/*`, `/geometry2d`, `/units`, `/env-agnostic`, `/export`, `/script-globals`, `/weapp`, and so on) for library authors to import on demand.

**Rule**: a static import of node-host inside a browser build 404s — Node-only code must be imported from `/node`. The runtime export surface of the primary entries is guarded by snapshot comparison between `scripts/api-surface-snapshot.mjs` and `scripts/api-surface-snapshot.json`.

### 1.2 Responsibility boundaries (engine / library split)

- **Engine = parse + validate + schedule + bookkeep + resources; library = all geometry.**
- **To decide where a function belongs, ask "is it a geometry algorithm?", not "who imports it today?"** If the engine currently calls a geometry function, that is a defect to clean up — not a reason to move the function into the engine.
- **The engine has zero function knowledge**: parser / compile / runtime must not branch on function names or classify functions. The engine knows only one uniform concept, "library function", and function information can only be data (`LibNamespace`).
- faijs has exactly one responsibility: execute a script and produce a 3D model (`ExecutionResult`). The host has exactly two: generate a correct script, and call faijs to execute it.
- 🔴 **All geometry changes must go through script statements**; the host only consumes `ExecutionResult` and must not re-derive terminal detection or implement its own DAG leaf filtering.

---

## 2. Iron Rules (written into the contract; no implementation may violate them)

- **R-1 The engine embeds no geometry.** All geometry operations are implemented by libraries; the engine only schedules, bookkeeps and supplies resources.
- **R-2 A library function signature is exactly what the source says.** Implicit injection is forbidden: `cad.box(10, 20, 30)` compiles to `cad.box(10, 20, 30)`, no more and no fewer parameters; no appending a trailing parameter at compile time, no `rest.pop()` to obtain context.
- **R-3 User source text is never executed directly.** acorn parse (syntax gate) → engine compiles into a zero-import module → JS VM dynamic import. The security boundary is the syntax gate plus engine-generated output; **user text is never eval'd**.
- **R-4 Naming and terminal semantics are owned by the engine.** `partN` allocation, DAG leaf detection and consumption validation all live inside the engine; the host does not reimplement them.
- **R-5 Coordinate space**: millimeters (mm), +Z up, angles in **radians** (script-face default is radians; write `DEGREE(x)` for degrees; per-API notes in `docs/sketch-contract.md` §2). Every `cad.*` input and output is a world-space `Shape`.
- **R-6 The BREP chain is per part.** Whether a part is still BREP is decided solely by whether `solidCache` holds a handle for it; there is no global flag, and sibling parts never contaminate each other.
- **R-7 Static dispatch, no runtime fallback.** An exception on the BREP path is a bug — surface it, never catch it and silently switch to mesh. An engine that cannot serve the op is rejected statically or raises a clear error; **never fake an API**.
- **R-8 keep is the only coupling point between faijs and the UI.** faijs defines no features, UI forms, icons or edit panels — those belong to the upper-layer application (3d_editor).
- **R-9 Terminology: op vs. feature.** At the **faijs layer**, op = an operation that returns a geometric entity (`Shape` / `CompoundShape`). At the **host layer (3d_editor)**, op = any operation / any function call, and feature = the generic CAD term implemented by one or more ops / function calls. The engine has zero function knowledge (§1.2) and sees only "a library function call returning a geometric entity"; feature semantics, like UI forms / icons / edit panels, belong to the upper-layer application (see R-8). The user's exact words (zh) are quoted in the Chinese version (§2 R-9).

---

## 3. Naming Contract (StmtId and PartName)

Each statement carries two **orthogonal identifiers**:

| Key | Meaning | Allocation rule | Use |
|---|---|---|---|
| **StmtId (`sN`)** | Identity of a statement, order-stable | Assigned in statement order at parse time, `s1, s2, …` (parameter statements occupy the leading range) | Timeline node key, incremental plan cache key, diff key |
| **PartName (`partN`)** | Variable name; a statement may have 0 to many | `derivePartName` (see §3.1) | Key of `ExecutionResult.outputs/compounds`, execution ctx variable key, terminal id |

**Invariants**:

- The statement id is always a StmtId (`sN`), **never a variable name**; variable names exist only in the statement's declared outputs.
- The declared outputs are always explicit: single output = `[name]`; split = `[front, back]`; void op = `[]`.
- `TerminalShape.id` is a PartName, not a StmtId.

### 3.1 `derivePartName` naming rules

**The single rule: always allocate a new name, incrementing `partN` by output count.** Input-name reuse (name-preserving reassignment for translate/drill and friends) and the `_vM` version suffix have both been removed.

| Case | Variable name | Example |
|---|---|---|
| No assignment (add_constraint / do_assemble) | None (R0) | `assem1.add_constraint({ … })` |
| Has an assignment (including single-input/single-output) | A new name, one `partN` per output | `let part3 = cad.drill(part0, { diameter: 5 })` |
| split (1→2) | Two consecutive new names | `const { front: part1, back: part2 } = cad.split(part0, { cutMode: 'plane' })` |
| Equal multi-input/multi-output (Shape[] batch) | Disabled (R4), throws | — |

The model number N is the maximum `partN` found by a lexical scan of the code text, plus 1 (no parsing, so in-progress code is allowed).

**`partN` constrains UI-generated code only.** AI-written or hand-written code may use any **legal JS identifier** (`const shaft = cad.cylinder({ … })`); the engine treats both identically.

> ⚠️ **Naming admonition (hard rule).** `partN` is produced by exactly ONE component — `derivePartName` in `lang/allocate-id.ts`, the UI's own code generator. It is a **UI-layer detail that may change at any time and MUST NOT be depended upon by any other code**:
> - The engine, the FCStd→faijs translator (`packages/faijs-freecad`), any other code generator, and tests must **never assume, emit, or pattern-match** a `partN` variable name (no `/\^part\d+\$/` matching, no overwriting a source name with a counter).
> - Code generators must use caller/source-provided names (e.g. the FCStd object's own `obj.name`, sanitized to a legal identifier), not `partN`. The translator's variable names are the FCStd source names; the aggregate root alias is `assembly`, not `part_out`.
> - The engine treats every legal identifier identically — there is no canonical `partN` form anywhere except inside `derivePartName`.

---

## 4. Statement and Script Model

A `.faijs` script is a sequence of statements, one operation per line (the flat format, §5). The engine parses the text into an internal representation; **that representation is an implementation detail — it is not part of this interface contract and may change at any time**. The contract-facing statement model is the code itself: variable names (`PartName`), the called function, the positional argument list (every argument position accepts the full expression forms — literals, variable references, member access, nested queries, runtime expressions), the trailing options object, and the declared outputs (§3, §5).

`Shape` (`packages/core/src/mesh/types.ts`) is the core geometry type: `{ positions: Float32Array; indices: Uint32Array }` (triangle mesh, world space). `CompoundShape` is `{ kind: 'compound', children: Shape[] }`.

### 4.1 Terminals

```ts
import type { PartName } from '@faicad/faijs'

export interface TerminalShape {
  id: PartName                // identified by variable name, not statement id
  kind?: 'shape' | 'compound' | 'value'
  hidden?: boolean            // kept but not rendered; undefined means visible
}
```

`ExecutionResult.terminals` carries these; an explicit `return [...]` in the code overrides the DAG-derived terminal set.

---

## 5. Syntax Contract (`.faijs` legal JS subset)

`.faijs` must be a **legal subset of JavaScript** — any JS parser (acorn) parses it without error. Load flow: acorn parse (syntax gate) → the engine compiles the parsed script into a module → JS VM dynamic import for execution; **user text is never eval'd** (R-3).

**Forbidden everywhere (2026-12-11 control-flow narrowing)**: all control flow except `if`/`else` — `for`/`for-in`/`for-of`/`while`/`do-while`/`switch`/`try`/`catch`/`finally`/`throw`/`labeled`/`break`/`continue` — rejected at **every AST position** (top level, function bodies, comprehension/arrow bodies), regardless of security policy; plus dynamic `import()`, `eval`/`new Function`/`new`, `export` — reported as `E_CONTROL_FLOW` / `E_SYNTAX` / `E_VALUE` / `E_REFERENCE` / `E_IMPORT` / `E_ARG`, surfaced through `check()`.

**Pure data arrows in argument values (2026-12-25)**: arrows passed as op argument values (or as top-level `.map` callbacks on declared arrays) are recorded as `expr-ref` and evaluated on both backends when they satisfy: `!async`, expression body or controlled block body (`const`/`let`, `if`/`else`, `return`, pure expression statements), identifier or simple destructuring params (no defaults, rest, computed keys, methods/getters), and only whitelisted synchronous pure calls (`Math.<pure>` except `random`, `DEGREE`/`RADIAN`/`toRadians`/`parseInt`/`parseFloat`/`isNaN`/`isFinite`, with the global root unshadowed by params or top-level declarations). Violations raise `E_VALUE` with a `pure data arrow` hint at `check()`/extract time. Calling a registered namespace (`cad.*`, third-party libs) inside a HOF callback is implicit control flow and raises `E_CONTROL_FLOW` first (whole-AST scan precedes arrow whitelist). Native method calls, user function calls, nested array HOFs, `await`, `Math.random` remain rejected.

**Allowed**: top-level `import` (third-party libraries, not control flow), top-level function definitions, `if`/`else` blocks (top level and function bodies), array comprehensions (`map`/`filter`/`flatMap` arrows) for array generation, **local function calls** (bare-identifier callee from the script's own function set, four forms: assignment / re-assignment / destructuring / side-effect), **positional arguments as full expressions** (literals `cad.box(10, 20, 30)`, member access `cad.hem(p0.solid, …)`, multiple object arguments kept as-is — no overwrite, no merge), **runtime expressions** (`ExprIR` in argument values, evaluated at runtime instead of folded), statically foldable expressions (binary / template literal / ternary), arbitrary callee destructuring, member method chains (`asm1.add_constraint({ … })`).

**Function bodies** are opaque: only `if`/`else` is legal inside them (2026-12-11 narrowing — loops/switch/try/jump statements are rejected everywhere, so a body cannot loop forever); `eval`/`new`/dynamic `import()`/`import`/`export`/`class`/`with` remain forbidden, and a body may not call another local function (v1). Local calls bind positional-plus-named: positional inputs map to the first `M` parameters, the trailing object's keys to the remaining parameters by name (unknown key or collision → `E_ARG`), unbound parameters are `undefined`. Editing a body invalidates every caller through the `bodyHash` key (§7.5).

Flat format (UI recording, one operation per line):

```js
import * as mech from 'my-cad-lib'
const size = 20
function makeGear(count, pitch) {              // body: if/else + flat statements (no loops)
  let hub = cad.box(pitch, pitch, pitch)
  if (count > 8) return cad.union(hub, cad.box(pitch, pitch, pitch))
  return hub
}
let part0 = cad.box(size, size, size)
let part3 = cad.drill(part0, { diameter: 5 })
const { front: part1, back: part2 } = cad.split(part0, { cutMode: 'plane' })
let part4 = cad.group({ members: [part0, part1] })
let part5 = mech.makeHeadstock({ length: 120 })
let part6 = makeGear({ count: 8, pitch: 5 })
```

**Language subset boundaries (static pre-check)**:
- Supported declaration forms: single declarations and initialized multi-declarators `const/let a = expr, b = expr;` (declarations without initializers are rejected with `E_STATEMENT`); object shorthand and destructuring are supported within the existing rules.
- Explicitly unsupported: `for`, `while`, `do`, `try/catch/finally`, `class`, `new`, `eval`, `with`; use data-driven operators instead: `fai.locations`, `fai.repeated`, `cad.pattern`, `cad.sections`.
- `faijs check` (and `fai_run.mjs --check`) covers: syntax, security gates, undeclared references, dimension/angle rules, unknown ops/namespaces (against registered libs). It does not cover: geometric executability, boolean/kernel runtime failures, numerical singularities — those still require an actual run.

The **keep directive is its own statement** (`part0.keep()` / `part0.keepHidden()`) — it is never nested inside an argument object; see §6. Code text is the single source of truth; the internal representation compiled from it is an implementation detail, and re-printing text from it is debug-only (see §13.3 PS). One operation is one line of code is a flat-format convention.

---

## 6. Terminal Detection Contract (keep-driven)

**Core semantics**: whether a variable becomes a terminal is whether it "is consumed". Consumed → not a terminal.

A retention declaration has exactly **two channels**, and neither of them is an argument:

| Channel | Written as | Who writes it | Scope |
|---|---|---|---|
| **Script statement** | `part0.keep()` / `part0.keepHidden()` / `part0.hide()` on its own line | the script author | **Global** — it means "this variable is never consumed" (`keep`, `keepHidden`) or "hide it but do not freeze it" (`hide`), independent of line order; it also wins over a library default |
| **Function body** | `keep(...)` / `keepHidden(...)` inside a library implementation | the library author | The **executed statement** — the declaration lands on the line whose op is running |

Three script-level verbs, two independent bits (`kept` × `hidden`):

| Statement | `kept` | `hidden` | Meaning |
|---|---|---|---|
| `a.keep()` | `true` | `false` | Never consumed, stays visible |
| `a.keepHidden()` | `true` | `true` | Never consumed, kept off the canvas (still exportable with `--include-hidden`) |
| `a.hide()` | `false` | `true` | **Only** changes visibility — consumption still applies (`hide` is not `keepHidden`) |

```js
let part3 = cad.drill(part0, { diameter: 8 })
part0.keep()          // part0 survives, visible; written on its own line, after the consumer
```

```ts ignore-check
export function group(params) {
  keep(...params.members)
  return compound(params.members)
}
```

**A `keep` / `keepHidden` / `hide` key inside an argument object is rejected**, not silently honoured — `cad.drill(a, { diameter: 8, keep: ['a'] })` raises `E_STATEMENT` at extraction time with a message pointing at `<var>.keep()`. This covers the trailing options slot of every op **and** `cad.assembly({ …, keep: [a] })`: assembly members are retained by the library's own `keep(...members)`, so a script neither needs nor may write a `keep` key there.

### 6.1 The `consumes()` decision chain (R1 → R2 → R3 → R6 → R5, short-circuiting)

| Rule | Condition | Result |
|---|---|---|
| **R1** | Variable ∈ the function-body registration for this line, **or** named by any script-level `keep` / `keepHidden` statement (`hide` registers `kept: false` and therefore never matches) | **Not consumed** |
| **R2** | The statement has no assignment (`hasAssignment === false`) | **Consumes** nothing — a bare call, read-only or self-assigning alike, never consumes (P25 rule 1) |
| **R3** | The statement assigns and every output is non-geometric | **Consumes** no input at all |
| **R6** | The variable itself is **non-volumetric** (`face` / `shell` / `wire` / `edge` / `vertex`, or a `compound` without volumetric members), **or** every output of the statement is known and non-volumetric | **Not consumed** — a sketch/face/wire is never "used up" |
| **R5** | Default | **Consumed** (a variable reference anywhere in the positional slot — including `ExprIR` member chains — or in args) |

Additional rules: a reference inside a nested call is a read-only query and does not consume; a member call's `receiver` sits in the functional first-parameter position — it is consumed when the statement's assignment produces geometry (`let part1 = part0.hole({ … })`), while a bare call (R2) or a pure-data return (`let m = part0.getMeta()`, R3) consumes nothing; a positional literal or a non-trailing object argument consumes nothing (only variable references and expression identifiers count as consumption).

R3 is an objective default that requires **zero signature knowledge**: a function returning non-geometry cannot have swallowed geometry into its result, so inputs of third-party measurement/query functions are not eaten by mistake. R2 sits before R3 because a bare call has no outputs to inspect: measurement/screenshot calls written without assignment (`cad.projectView(part0, 'front')`) must not eat their input.

**In-place writeback registration (rule 2).** A modification-class bare call (`cad.fai_drill(part0, …)`) writes its geometry result back into the first shape-position argument (a member call into its receiver) under a runtime guard (both the return value and the target's current value are geometry). The executed line is recorded (`inplaceWrites`, line → target name) and moves that variable's **last writer** to the bare-call line: a consumption *before* the bare call (of the old value) cannot cancel the new value's terminal status, while a consumption *after* it still does.

`hidden` merges the two channels with **script statement > function-body registration**, and within one channel the **last declaration wins**: `computeLiveShapes` first lays down the function-body registrations (line by line, in statement order), then overlays every script-level declaration in source order. "Last wins" covers **both** bits: `a.keepHidden()` … `a.keep()` ends visible, `a.hide()` … `a.keep()` ends visible, `a.keep()` … `a.hide()` revokes the protection (the variable is consumed again). A variable named twice therefore always ends with the declaration of its last statement — one deterministic owner.

`hidden` also has **two sources**, reported as `hiddenSource` on the terminal:

| `hiddenSource` | Produced by | Written back to `.faijs`? |
|---|---|---|
| `'declared'` | `a.keepHidden()` / `a.hide()` | n/a — the statement is already in the text |
| `'implicit'` | **R7** (see §6.7) — a non-volumetric intermediate absorbed by a volumetric statement | **Never** — it exists only in this run's output; the script text is not rewritten |

### 6.7 Non-volumetric products (R6) and implicit hiding (R7)

The discriminator is `Shape`'s topological kind, owned by one entry point (`getShapeKind`, `@faicad/faijs/shape-kind`), not by "does the handle contain a solid" probes scattered across call sites.

```ts
type ShapeKind = 'vertex' | 'edge' | 'wire' | 'face' | 'shell' | 'solid' | 'compsolid' | 'compound'
```

Resolution order (first hit wins, cached in a `WeakMap` — shapes are immutable): ① the BREP handle (`kernel.shapeType`, synchronous, authoritative) → ② the mesh slot (`meshFace` ⇒ `face`, `meshSolid` ⇒ `solid`) → ③ the field snapshot written at construction. Two derived tables:

| Derivation | Rule | Consumers |
|---|---|---|
| Volumetric `isVolumetric(s)` | `solid` / `compsolid` ⇒ true; `face` / `shell` / `wire` / `edge` / `vertex` ⇒ false; `compound` ⇒ all members volumetric (**empty group ⇒ false**) | R6 consume decision, R7 implicit hiding, CLI 2D filter |
| Display channel `displayChannel(s)` | `wire` / `edge` / `vertex` ⇒ `wireframe`; everything else ⇒ `mesh` | preview |

**R6 — a non-volumetric product is never consumed.** `cad.extrude(f, 10)` followed by `cad.extrude(f, 6)` no longer reports `already consumed`: a sketch is an input you can reuse, and `sectionByPlane(body, …)` no longer eats `body`. Volumetric consumption (R5) is unchanged — `cad.union(a, b)` still consumes both solids.

**R7 — implicit hiding.** When a volumetric statement reads a non-volumetric variable, that variable (and its non-volumetric derivation chain, in both directions: ancestors **and** descendants) is marked `hidden: true, hiddenSource: 'implicit'`. It stays readable by later statements — hiding is a display fact, not a lifetime fact.

```js
const f = cad.beginSketch('XY').rect(60, 40).build()
const w = cad.outerWire(f)          // non-volumetric derived from non-volumetric
const face = cad.faceFromWire(w)
const plate = cad.extrude(face, 10) // absorbs `face` → face, w and f all end up implicitly hidden
```

An explicit statement **truncates** the propagation at that variable (it is handled by its declaration and the walk does not continue through it): prefixing `f.keep()` above leaves `f` visible while `w` / `face` stay hidden. Undecidable values (`volumetricOf → undefined`) are never touched — a solid is never hidden by guesswork.

### 6.8 Export switches are asymmetric

`--include-2d` and `--include-hidden` are **not** the same switch:

| Switch | Restores declared-hidden terminals | Restores 2D terminals | Notes |
|---|---|---|---|
| `--include-hidden` | yes | **no** | Diagnostics only: it does not change "2D cannot land in a part" |
| `--include-2d` | yes (implied) | yes | Since R7 an unconsumed sketch *is* hidden, so releasing 2D without releasing hidden would release nothing. STEP only — STL cannot express 2D geometry |

The CLI also prints why a sketch disappeared (`Hidden N intermediate 2D terminal(s) absorbed by a solid: …`) instead of silently writing one file less.

### 6.2 Terminal computation

For each shape variable (compound variables included), take its "last writer P"; if no statement after P consumes it, it is a terminal. A variable with no producer (manually injected by the host) counts as a terminal.

- An explicit `return [...]` in the code takes priority over DAG detection.
- `hidden` carries a field only when explicitly `true`; visible normalizes to `undefined` (matching the host's `setNodeVisible(scopedId, !terminal.hidden)`).

### 6.3 Static validation of keep statements

A keep statement is validated at extraction time, and violations surface through `CheckResult.errors` with `stage: 'parse'`:

| Written form | Outcome |
|---|---|
| `part0.keep()` / `part0.keepHidden()` / `part0.hide()` | Accepted — registers a declaration for `part0` |
| `part0.keep(x)` (any argument) | `E_STATEMENT`: "keep() takes no arguments" |
| `cad.keep(part0)` / `ns.keep(part0)` (namespace callee) | `E_STATEMENT`: declare on the variable, not through the namespace |
| `part0.keep()` where `part0` is undeclared | `E_REFERENCE` — under the default `strict` security policy the scanner rejects the unknown identifier first with `E_SECURITY` / `SEC_FREE_IDENT` |
| `{ …, keep: […] }` / `{ …, keepHidden: true }` / `{ …, hide: true }` in any argument object | `E_STATEMENT` at extraction (see §6) |
| `cad.extrude(f, 10).keep()` (chained) | `E_STATEMENT` — declarations live on variables, on their own line |

### 6.4 Terminals and execution products

`ExecutionResult.outputs` contains **all** Shape variables (intermediate results included) — they simply do not enter terminals; `brepSolids` and topology are extracted **per terminal**. Non-geometric DAG leaves (measurements, plain objects) go into `activeValues`, not `terminals`.

### 6.5 One-line rule (added 2026-11-14)

**Geometry-operator inputs are always consumed** — after `cad.union(a, b)`, both `a` and `b` are consumed; feeding either variable to another operator reports `was already consumed`. **To retain one, write `<var>.keep()` (visible) or `<var>.keepHidden()` (hidden) explicitly** — do not rely on "I will need it later" intent (R5 reads references, not intent).

The one exception is the shape's dimensionality, not the author's intent: **non-volumetric inputs (sketches, faces, wires, edges) are never consumed** (R6) — `cad.extrude(f, 10)` twice, `cad.sectionByPlane(body, …)`, `cad.outerWire(f)` and `cad.sketchOnFace({ on: base, … })` all leave their input alive. `hide()` does **not** create such an exception: it only changes visibility and the entity is consumed exactly as before.

Consumption is advisory by default (`consumeRule: 'warn'`): a reference after a consuming statement emits a `[consume-rule:warn]` notice and the run continues without releasing the handle; only `consumeRule: 'error'` throws `E_USE_AFTER_CONSUME`. `keep()` / `keepHidden()` keep a variable alive/visible — they are not geometry clones. `check()` runs the same static consume pre-check and reports non-blocking `W_USE_AFTER_CONSUME` warnings carrying producer, consume and reuse line numbers.

### 6.6 Terminal lifecycle and measurement timing

When a shape variable is consumed by a subsequent geometry op, its BREP handle is **no longer guaranteed to be accessible** — `brepSolids.get(name)` returns `undefined` for consumed variables. The runtime does not emit any warning for this. To measure intermediate shapes, follow one of these patterns (in priority order):

**a) Measure before consuming** — call a non-consuming measurement op on the intermediate shape **before** it enters a consuming op:

```js
import * as cad from '@faicad/faijs'
let part0 = cad.box(10, 10, 10)
let vol = cad.measureVolume(part0)        // measure BEFORE union
let part1 = cad.union(part0, other)       // part0 now consumed
```

**b) Wrap with `keep()` in a library function** — retain the input inside the library body so it survives the consuming op:

```js
import { keep } from '@faicad/faijs/sdk'

export const unionKeep = (...ms) => {
  keep(...ms)                    // ms survive this call
  return cad.union(...ms)
}
```

**c) Use `setName` and measure via `executeScript({ includeOutputs: true })`** — for Node.js hosts, the `includeOutputs` option returns all named shape variables (including consumed ones' pre-failure state), and `brepSolids` provides kernel handles for direct measurement:

```js
import { executeScript } from '@faicad/faijs/node'

const result = await executeScript(code, { includeOutputs: true })
const shape = result.activeValues.get('part0')
const { kernel, solid } = result.brepSolids.get('part0')
const vol = kernel.getVolume(solid)
```

**Diagnostic info**: when `includeOutputs` is enabled and a consumed terminal was previously measured, a diagnostic info is appended to `diagnostics`: `terminal '<name>' consumed by <op>; measure before consuming or wrap with keep()`.

---

## 7. Execution Contract (`CadRuntime`)

### 7.1 Factory

```ts ignore-check
createRuntime(ports: HostPorts, libs?: Record<string, LibNamespace>, options?: CadRuntimeOptions): CadRuntime
```

Execution is **BREP-only**: there is no execution mode and no second implementation slot. `cad` supports only BREP, not mesh — there is no BREP/mesh switch inside `cad`. Every `cad` op runs on the single BREP chain; an op that cannot run on the current engine raises (`BrepUnsupportedError` → `failedAt`) and nothing switches paths automatically. Mesh modelling is a separate face — the `cad_mesh` namespace (`@faicad/faijs-mesh`, §8.1); `options` carries execution backend / security settings, not a mode. Topology is BREP-only as well: mesh has no topology support at all (no face/edge/vertex topology, no `TopoRef`, no topology rows or fake topology); only BREP shapes produced by `cad` carry topology.

**`cad` is built-in**: `createRuntime` itself assembles and injects the `cad` namespace via `registerLib('cad', createApiNamespace(), { default: true })` — the host does **not** register `cad`. The `cad` binding name (and `cad_mesh`) is reserved (`E_CAD_RESERVED`); hosts cannot register or override it. Third-party libraries are always registered through `runtime.registerLib(binding, ns)` or passed via the `libs` argument to `createRuntime`.

### 7.2 `CadRuntime` API

| API | Semantics |
|---|---|
| `execute(code, opts?)` | Full run: execute every statement of the code text |
| `append(code, newIds, opts?)` | Incremental append: execute only the new statements (the prefix is already in the persistent ctx) |
| `update(code, opts?)` | Incremental update: `plan` computes the stale set → `reconcileCtx` → recompute from that set in topological order; zero execution when nothing is stale |
| `check(code)` | Dry-run validation: parse (syntax gate) → schema (unknown keys included) → reference pre-check → `CheckResult` |
| `registerLib(binding, ns)` | Register a library namespace (third-party library channel) |
| `setTopology` / `getTopology` / `deleteTopology` / `buildBrepTopology` | Topology injection and construction |
| `dispose()` | Release all BREP handles and caches |

All three execution entries are **public interfaces whose input is code text** (`execute` / `append` / `update`); the engine parses the text internally. Incremental semantics are content-addressed (§13.2).

`CheckResult = { ok, errors: CheckError[], warnings, script? }`, where `script` provides `{ statements, callees, calls }` for AI self-correction. `callees` keeps the per-statement main callee list; `calls` is the complete call list in source order, including nested `cad.<op>(...)` calls such as `profile` and `extrude` inside `alignTo(extrude(profile(...)))`.

### 7.3 `ExecutionResult` (host main consumption surface)

```ts ignore-check
export interface ExecutionResult {
  outputs: Map<PartName, Shape | CompoundShape>   // all shape variables, intermediates included
  brepChain: BrepChainState                       // BREP chain state (per-part handles)
  terminals: TerminalShape[]                      // DAG leaf terminals
  infos: string[]
  failedAt?: { index: number; callee: string; message: string }
  brepSolids?: Map<PartName, { solid: BrepHandle; kernel: BrepEngineApi }>
  topology?: Map<PartName, PartTopology>
  compounds?: Map<PartName, PartName[]>           // compound variable -> member names
  changed?: PartName[]                            // variables whose value changed this run (full & incremental); undefined when zero-change path produces no re-execution
  activeValues?: Map<PartName, unknown>           // live but non-geometric leaf values
  measurements?: ShapeMeasurement[]              // full measurement snapshots (only when measure mode is on; see §18)
}
```

`failedAt` additionally carries diagnostics when the executor can classify the failure: `lineNo` (1-based), `code` (`E_VAR_REDECLARED` / `E_VAR_UNDEFINED` / `E_UNKNOWN_MEMBER` / `E_TYPE_MISMATCH`), `expr` (the failing statement, truncated to 120 chars), and `varName` (the variable the statement writes).

`E_UNKNOWN_MEMBER` means "this namespace has no such name": the message names the namespace, the missing member, and — when one is close enough — a single candidate (`did you mean "fromBrep"?`). It deliberately does **not** dump the namespace's member list: `cad` has well over a hundred names, and a one-character typo should not cost a screenful. It is raised only when the receiver resolves to an assembled namespace (a host-registered library or the built-in `cad`); calls on script objects keep `E_TYPE_MISMATCH`, because guessing a namespace there would point the author at the wrong one.

The CLI prints a three-line source context under the failure: the failing line centred, its neighbours above and below, each prefixed with its line number and the failing line marked `>`. A member typo therefore reads:

```text
✗ part.faijs: line 2 (statement 2, callee: fromBrepX): E_UNKNOWN_MEMBER: cad_mesh has no "fromBrepX" (at line 2) — did you mean "fromBrep"?
    1 | let b = cad.box(20, 20, 5, { align: 'min' })
  > 2 | let m = cad_mesh.fromBrepX(b)
    3 | let g = cad.gears…
```

### 7.4 `ExecuteOptions`

```ts ignore-check
export interface ExecuteOptions {
  params?: Record<string, unknown>
  inputGeometryMap?: Map<PartName, Shape>
  sceneCode?: string                               // whole-scene code text for cross-part refs
  partTransform?: { position: Vec3; scale?: Vec3 }
  startIndex?: number
  topology?: 'auto' | 'brep' | 'off'
  executionTimeoutMs?: number                      // whole-run guard (optional, default off) → E_EXEC_LIMIT
  beforeStatement?: (info: { lineNo: number; callee: string }) => void  // pre-statement hook (direct path)
}
```

There are exactly three public execution entries — `execute(code)` / `append(code, newIds)` / `update(code)` — all taking code text; there is no fourth entry and no `ExecuteCodeOptions`. `sceneCode` carries the whole-scene code text for cross-part references.

**Execution guard** (`executionTimeoutMs`, optional, default off): a whole-run timeout over execute/append/update including local-function replays; on expiry it throws `ExecutionLimitError` (`E_EXEC_LIMIT`), protecting the worker/UI from long-running execution. Loop syntax was removed with the 2026-12-11 control-flow narrowing, so model code no longer contains units that never return; the guard continues to catch resource-shaped long runs such as huge flat scripts and giant expression evaluations.
### 7.5 Incremental execution semantics

- **Content-addressed**: a statement's identity key combines the namespace-qualified callee, the JSON of its full positional slot, and each dependency's content fingerprint; a parameter statement keys on `param|JSON(value)`; **a local-function call keys on `local.<callee>#<bodyHash>`** — editing a body changes every caller's key, so downstream recomputes; untouched bodies cost zero. A keep statement (`part0.keep()`) is **not a statement**: it yields no `StatementSummary`, no output and no key, so declaring or un-declaring retention changes which variables survive without recomputing any geometry.
- **Persistent ctx**: script variables live in a container that survives across executions; in-place reassignment is supported.
- **Replay scope**: `plan` computes the stale set and replays from the first change point; when nothing is stale, nothing executes. **A local-function call is a single execution unit** — the whole body replays as one unit; body intermediates never enter the top-level ctx or terminal detection.
- **Function BREP domain**: while a local function runs, newly produced OCCT handles are registered; on return all transient handles except those reachable from the return value are released (`finally`, also on error). Body `cad.*` calls never enter the top-level `solidCache`; only the return value's handle does.

### 7.6 The three library contract surfaces

The old `ExecContext` packed kernels, identity slots and DAG queries into one injected `exec` object; it is abolished. The current contract is three **explicitly imported** surfaces, all exported from `@faicad/faijs/sdk`.

**Surface A — Backends (host injects once, libraries import to access)**

```ts ignore-check
configureBackends(backends: Backends): void   // called once at host startup
getBackends(): Backends                       // throws when unconfigured; no silent default
export interface Backends {
  readonly contractVersion: number
  readonly config: { brepEngineId?; hostEnv?; scriptExportPolicy? }
  readonly kernel: { readonly brep: unknown | null; readonly csg?; readonly sdf? }
  readonly fonts; texture; assets; events
  readonly cad?: LibNamespace
}
export const CONTRACT_VERSION = 3
```

**Surface B — Shape constructors (zero bookkeeping in libraries)**

```ts ignore-check
solid(mesh): SolidShape                       // every mesh product must be created here
fromBrep(mesh, holder): SolidShape            // BREP product: registers handle + face evolution
compound(children): CompoundShape             // structure (hierarchy), not new geometry
isShape(v) / isCompound(v) / isCompoundLike(v)
hasBrep(shape): boolean / brepOf(shape): unknown | undefined
```

**Surface C — keep declarations (called inside library function bodies)**

```ts ignore-check
keep(...shapes): void        // keep and render
keepHidden(...shapes): void  // keep but do not render on canvas
```

These two belong to the **library** channel: they register against the statement that is executing. A script never calls them — it writes the independent statement `part0.keep()` / `part0.keepHidden()` (§6), which is a compile-time declaration recognised by the language layer and a no-op at run time. There is deliberately **no library-level `hide()`**: hiding is an author-facing display decision, not something a library should impose on its caller's canvas.

**Two prohibitions**: a library **must not** access engine-internal mutable state (no `currentStmt` / `script` / `outputCache` / `brepChain`); a library **must not** query or modify the DAG (no `dependentsOf` / `touch`, and no in-place mutation of an already published Shape). Those capabilities belong to the engine: `changed` is derived by engine comparison, and downstream invalidation after assembly transforms is done by the engine's `computeDownstream`.

### 7.7 Error system (Result native)

faijs adopts the `Result` / `BrepError` system (originally adopted from the brepjs vendor tree, now first-party in core) as its **primary** error mechanism across all three API surfaces.

| Surface | Result handling | Consumer pattern |
|---|---|---|
| ① TS compat face | `Result<T>` returned as-is | `const r = fuse(a, b); if (isErr(r)) …` |
| ② cad script face | Statement-boundary unwrap: `err` → `ExecutionResult.failedAt` with statement context | `let p = cad.union(a, b)` — errors surface as execution failures |
| ③ Library edge | Result native inside the library; boundary unwrap at the statement edge | Library code uses `ok`/`err`/`andThen`; the boundary unwraps at the statement edge |

**Key primitives** (first-party in `packages/core/src/result/result.ts` and `result/errors.ts` — same-source copies of the original brepjs modules, exported via `@faicad/faijs` and `@faicad/faijs/api/compat`):

```ts ignore-check
ok<T>(value: T): Ok<T>
err<T>(error: BrepError): Err<T>
isOk<T>(r: Result<T>): r is Ok<T>
isErr<T>(r: Result<T>): r is Err<T>
map<T, U>(r: Result<T>, f: (v: T) => U): Result<U>
andThen<T, U>(r: Result<T>, f: (v: T) => Result<U>): Result<U>
unwrap<T>(r: Result<T>): T   // throws if Err
```

**`BrepError`** carries `kind` / `code` / `message` / `suggestion` / `metadata`; `BrepErrorCode` constants enumerate all error categories. See `packages/core/src/result/errors.ts` for the full table.

**Statement-boundary unwrap**: the library-edge wrapper (and `defineOp`'s Result-aware boundary) call a shared `unwrapResult(r, opName)` leaf. When the result is `err`, the unwrap throws an execution error carrying the op name and the `BrepError` code — the engine's existing statement-level catch converts it to `ExecutionResult.failedAt`. This means **existing `.faijs` scripts need zero modification**: the error surface is identical to the previous throw-based behavior.

### 7.8 Library admission (`compat: true`)

A library namespace registered with `runtime.registerLib(binding, ns, { compat: true })` is admitted into the statement face: functions already declared via `defineOp` pass through with their spec intact; bare library functions are lifted into faijs ops, with `fn.outputs` as the one recognized multi-output annotation on bare functions (it maps to the op's `outputs` spec). The lifting mechanics are engine-internal (`api/internal/compat-op.ts`); library authors only need the behavior contract in `docs/library-dev-guide.md`.

### 7.9 BREP engine switchability and the `kernel` tag

The BREP engine is **switchable at assembly time** (not at runtime): the host registers exactly one default engine via `registerBrepEngine` (§8.2), and the registry is read-only afterwards. The `cad` face has only the BREP chain — there is no mesh fallback. **Static determination, no runtime fallback** — whether an op can run on the current engine is decided before execution from the member's `kernel` tag against the current engine identity, never by try-catch probing.

**Every `cad` member carries an explicit `kernel` tag (`'common' | 'occt' | 'smlib'`); there is no "undeclared = neutral = all engines" path.** Members tagged `'occt'` / `'smlib'` run only on that engine; `'common'` members are implemented against the shared L1 surface. Members that smlib only partially supports carry the boolean `partial: true` flag (e.g. `chamfer`, `loft`): preflight reports `partial` without judging concrete arguments; actual execution decides (no error = supported, error = unsupported), and the runtime adds no extra gate. Engine-unique native methods are exposed only through the statically generated `occt` / `smlib` namespaces; common capabilities are deliberately absent there. Rules are in §7.11.

**What a kernel can do is fixed in code, not declared in metadata.** There is no capability table, no op-side capability list, and nothing for the dispatch layer to look up: the engine adapters are the fact of the matter. The one place an op body asks an engine fact is `brep/engine/native-history.ts`, whose `hasNativeHistory(kind)` answers a single question — does the current engine natively implement this `*WithHistory` kernel function? — from the engine identity alone. Op bodies use it to pick a static route (e.g. `booleanBrep` takes the authoritative face-evolution path where the kernel provides it, and the plain L1 call otherwise).

### 7.10 Compat op kernel acquisition

Compat ops (first-party `brep-operations` reimplementations of the former brepjs projections) get their kernel via the **shared `getBrepApi()` bridge** (§8.2) — the former assembly-time adapter-injection machinery (`injectCurrentBrepEngineAsKernel()` / `wrapBrepEngineApi()` / the vendored kernel registry) was removed together with the brepjs vendor tree (2026-09-25 core-decouple); the historical three wrapper layers are kept below for reference.

The three former `wrapBrepEngineApi()` wrapper layers (2026-09-23 convergence, historical):

1. **Glue methods synthesized at the wrapper layer** — `createVector3d` / `createPoint3d` / `createDirection3d` / `createAxis1` / `createAxis2` / `createAxis3` are pure JS data-literal constructors in the vendored surface (zero kernel calls — a *calling convention*, not a kernel capability), so they are synthesized by `wrapBrepEngineApi` for any engine rather than added to `BrepEngineApi` (which would force every adapter to implement meaningless boilerplate). Field shapes copy the vendored occt adapter verbatim; `delete` is mandatory (vendored `withKernelPnt/Vec/Dir` helpers call it in `finally`). `assertGlueMethodsComplete` is retained as a defense line for future hand-built adapters.
2. **Measure method mapping** — the vendored measure face calls `kernel.volume / area / length / centerOfMass / linearCenterOfMass / boundingBox` (its own naming); the wrapper maps `volume→getVolume`, `centerOfMass→getCenterOfMass` (vec object → `[x,y,z]` tuple), `boundingBox→getBoundingBox(_, true)` (`{xmin..zmax}` → `{min:[..], max:[..]}`); `shapeType` / `isNull` are same-name pass-through. Vendored `KernelShape` (handle view or bare number) is unwrapped before the call.
3. **Explicit contract-gap registry** — `UNMAPPED_VENDORED_MEASURE_METHODS = ['area', 'length', 'linearCenterOfMass']`: `BrepEngineApi` has no `getSurfaceArea` / `getLength` / `getLinearCenterOfMass`, so these vendored queries have no source on any non-occt engine. They stay `undefined` on the adapter (never stubbed, never fake-zeroed); `measureSurfaceProps` / `measureLinearProps` remain occt-only until the engine contract is extended (a separate decision).

Injection followed the currently-registered engine (historical): the short-circuit inside `injectCurrentBrepEngineAsKernel()` and `isKernelInjected()` shared the same criterion (`_injected || getActiveKernelId() !== null`), and both the bridge-side injection cache and the vendored kernel registry could be reset via test-only exports (`__resetKernelInjectionForTests()` / `__resetKernelRegistryForTests()`). Never called in prod. The registration id (`VENDORED_OCCT_KERNEL_ID = 'occt-wasm'`) was a registry slot name, not an engine identity. All of this is gone with the vendor tree; engine access today is `getBrepApi()` / `getOcctKernel()` (§7.11).
### 7.11 Engine layers (L1/L2/L3) and the `kernel` tag

The engine surface is split into three layers (narrowing plan §1, D11):

- **L1 — shared contract face `BrepEngineApi`**: methods both adapters genuinely implement; dialect differences are absorbed inside adapters. Portable code (`kernel:'common'` ops, third-party libraries) may call only L1, via `getBrepApi()`.
- **L2 — platform native face**: the `OcctKernel` / `SmlibKernel` instance itself, verbatim types, zero normalization. Only platform-specific code touches it — adapter files, `@platform`-annotated files, or engine-unique methods exposed through the statically generated `occt` / `smlib` namespaces.
- **L3 — declaration face**: an explicit `kernel` tag (`'common' | 'occt' | 'smlib'`; `partial: true` means smlib partially supports it) on every `cad` member, plus the engine namespace member tables. There is no "undeclared = all engines" path.

Platform ops prove identity through the `kernel` tag (`'occt'` / `'smlib'`); `kernel:'common'` members use L1 only. Rules:

1. **Engine identity is checked first** — an engine mismatch throws `BrepUnsupportedError` before the implementation runs (D11-2); no mode skips this check.
2. **Blocked before execution** — an unknown or non-target engine fails directly; `partial` is not blocked statically, execution decides.
3. **`brep_mock` exemption** (D11-3): mock is a test double and deliberately bypasses the engine identity check.
4. **Script-face engine-unique entry points** — common capabilities stay in `cad`; only engine-unique native methods (including registered exemptions) enter the statically generated `occt` / `smlib` namespaces.
5. **Static preflight** — `runtime.check(code, { engine })` / CLI `--engine` reports per-statement `ok / partial / unsupported / unknown` from the same source as the runtime gate.

### 7.12 Querying platform binding

`createRuntime` registers the built-in face through `registerLib('cad', …, { default: true })` (§10.6), so `cad` is a registered binding and answers the same two queries any registered library answers:

| Query | Answers |
|---|---|
| `runtime.describeLib('cad')` | per-op `kernel` tag (including `partial`, from the authoritative kernel map) |
| `runtime.libsUnder(engineId)` | callable vs. statically-rejected split over the whole registered surface — built-in `cad` included — each rejection carrying its reason |

Both read the same `kernel` map the execution-time engine check enforces, so the answer cannot disagree with what execution does.


---

## 8. Geometry Contract (BREP chain, single path)

The `cad` face has one execution chain — BREP (OCCT / smlib). Every `cad` op declares exactly one implementation, its `brep` slot (`defineOp({ brep })`, §10.3); there is no second slot, no execution mode, and no runtime fallback (R-7). Mesh shapes are not part of the `cad` face: mesh modelling belongs exclusively to the separate `cad_mesh` namespace (`@faicad/faijs-mesh`), whose ops never reach `defineOp`; the two faces meet only at `cad.fromMesh` and `cad_mesh.fromBrep`. Topology exists only on the BREP face: `cad_mesh` has no topology support; `faceRanges` on a mesh shape is a display triangle grouping, not topology.

### 8.1 Implementation slot and engine check (static determination, no runtime fallback)

Op implementations are declared through `defineOp` (§10.3); the returned op carries the `brep` implementation plus optional `kernel` / `partial` tags (filled from the authoritative kernel map when absent). When an op is invoked:

1. **Input gates** — geometry inputs are collected (`args.filter(isShape)`); `needsSolid` / `paramDims` gates run before anything else (§10.3).
2. **Engine identity check (D11-2)** — only the op's `kernel` tag (`'common' | 'occt' | 'smlib'`) is consulted. `'common'` applies no gate; `'occt'` and `'smlib'` require that kernel and throw `BrepUnsupportedError` before the implementation runs when the active engine differs (`brep_mock` is exempt per D11-3); `partial` is never blocked at runtime. The removed `engines` field is not read; declarations still carrying it are rejected with a migration error pointing at `kernel`.
3. **The `brep` implementation runs** on the single BREP chain and returns the geometry product; the `defineOp` boundary unwraps a `Result` and adopts the product (`fromBrep`) into the statement's BREP domain (§7.7).

`BrepUnsupportedError` and `Result` errors are both captured by the engine as `ExecutionResult.failedAt`. There is no path that degrades to mesh: an exception on the BREP path is a bug or a missing capability and surfaces as a failure.

### 8.2 Engine registry

The engine registry (`brep/engine/registry.ts`) keeps two slots, each read-only after assembly (`freezeEngineRegistries()`):

```ts ignore-check
registerBrepEngine(id: string, provider: BrepEngineProvider): void  // first registrant becomes default
registerMeshEngine(id: string, engine: MeshEngine): void
getActiveBrepEngine(): Promise<BrepEngine>   // async provider, result cached
getActiveMeshEngine(): MeshEngine
freezeEngineRegistries(): void               // freeze after assembly; further registration throws
export interface BrepEngine { readonly id: string; readonly primitives: BrepEngineApi }
export type BrepEngineProvider = () => Promise<BrepEngine>
```

The **BREP slot** serves the `cad` face. The **mesh slot** serves the mesh face (`cad_mesh`); it is never consulted by `cad` op execution and is not an execution mode. **Registration happens only during host startup assembly; the registry is read-only at runtime** and offers no unregister / setDefault / runtime switching. OCCT is installed as the default BREP engine by the adapter's idempotent `ensureOcctDefaultEngine()`.

**An engine is its primitives.** There is no declaration to attach: the adapter's implementation is the whole statement of what that engine can do, and `BrepEngine` carries only `id` + `primitives`. The single engine-facts query an op body may need — "does this engine natively implement `XWithHistory`?" — lives in `brep/engine/native-history.ts` (`hasNativeHistory(kind)`, §7.9) and answers from the engine id, so it can never disagree with the registry. What a given engine lacks shows up as the absence of a real implementation behind an L1 method, not as a missing entry in a list.

### 8.3 `BrepChainState`

```ts ignore-check
export interface BrepChainState {
  solidCache: Map<PartName, BrepHandle>       // present = on the BREP chain
  kernel: BrepEngineApi | null                // active BREP engine (nullable for historical reasons)
  partTransform?: { position: Vec3; scale?: Vec3 }
  meshShapeCache?: Map<PartName, WasmMesh>    // tessellation cache (topology mesh = display mesh)
}
```

**Lifecycle**: solid ownership lives in the **persistent `solidCache`** (released on recomputation replacement or on `dispose`).

### 8.4 Shape and identity slots

`Shape` is the **mandatory payload** (display mesh + BREP handle for every `cad` product). The identity tables (`created` WeakSet / `slots` WeakMap / `shapeToName`) hang off the global anchor `runtime-state` on `globalThis` — this lets "two copies of faijs code" (one in the host bundle, one bundled into a third-party library) share one state and avoids Shape identity islands.

`isShape` recognizes only constructor products (WeakSet registration) and is the sole basis for terminal detection. `isCompoundLike` is a structural test (`kind === 'compound' && Array.isArray(children)`); the engine uses it for internal terminal/consumption decisions, and it also works for unregistered compounds returned by third-party libraries.

### 8.5 Off-chain products

A `cad` op produces a BREP-bearing `Shape` via `fromBrep`; a product constructed with `solid()` instead carries no BREP handle and is **off-chain**. There is no downgrade path: a downstream `cad` op that requires a solid input rejects an off-chain input (`E_OP_NEEDS_SOLID` / type mismatch) rather than switching to a mesh implementation. The `part-brep-lost` event is emitted **by the engine** when a statement with geometry inputs produces an output that is not on the chain.

### 8.6 BREP handle semantics

A `BrepHandle` is a kernel handle — a number that indexes the engine's own object table, allocated from `0` upward. **Handle `0` is a valid handle**, so `if (!handle)` is never an existence test: it is false for the very first handle an engine returns.

- Test absence explicitly — `handle === undefined`, or `Number.isInteger(handle)` where the value may also arrive as something that is not a handle.
- `NaN` is not an absence sentinel either; treat it as a broken value and surface it.
- The rule covers every number-domain value at the engine boundary — handles, indices and ordinals are not booleans, and truthiness is not a validity test on any of them.

### 8.7 Primitive placement contract (`pnt`, FreeCAD `Part` semantics)

`packages/core/src/anchor.ts` is the single decision point; both chains (brep / mesh) only call it, so the same arguments always yield a **point-for-point identical** bounding box.

**There is exactly one placement parameter: `pnt`** — the primitive's *construction origin*, whose meaning depends on the primitive (identical to FreeCAD's `Part.makeBox/makeCylinder/makeSphere`):

| Primitive | `pnt` means | Bounding box of a bare call (`pnt = [0,0,0]`) |
|:--|:--|:--|
| `box` / `wedge` | minimum corner | `0..w` / `0..d` / `0..h` |
| `cylinder` / `cone` | centre of the base circle (axis point) | `-r..r` / `-r..r` / `0..h` |
| `sphere` | centre | `-r..r` on all axes |

- The single formula (per axis, independently): `bbox_min = pnt + nativeMinOffset`, where `nativeMinOffset` is `0` for box, `(-r,-r,0)` for cylinder/cone and `(-r,-r,-r)` for sphere. There is no `align` / `centered` and no default-alignment table any more.
- There is no "anchor" concept: to centre a part or put it on a face, use `cad.alignTo(part, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })` instead of hand-computing a `pnt` offset.
- `align` / `centered` are removed: passing them throws `E_ARGS_REMOVED` (the message points at `alignTo`). `AlignMode` / `AlignSpec` / `E_ANCHOR_CONFLICT` / `E_INVALID_ALIGN` are removed with them.
- The historical names `at` (and `center` for sphere) survive in the type as `@deprecated` and are silently equivalent to `pnt` at runtime; passing both with different values yields `E_ARGS_DUP`. **The documentation surface (JSDoc / op-index parameter tables / prompts) never shows the historical names.**

Plane mapping convention (see `docs/op-index.md` §1): `plane:'XZ'` maps section-local `(u,v)` to world `(x=u, z=v)`, so a section with `v >= 0` falls on the +Z half-side; `plane:'XY'` maps to `(x=u, y=v)`.

---

## 9. Host Contract

### 9.1 `HostPorts`

```ts ignore-check
export interface HostPorts {
  csg?: CsgBackend
  sdf?: SdfBackend
  fonts?: FontProvider
  texture?: TextureSampler
  assets?: AssetResolver
  events: EventSink   // required: emit('part-brep-lost', { partName, callee, reason })
}
```

Everything except `events` is optional — a Node test environment can supply only the BREP engine, since BREP-path ops do not depend on Ports.

### 9.2 Host consumption contract (3d_editor)

- Import uniformly from `@faicad/faijs/browser`.
- Execute uniformly through `CadRuntime.execute` / `append` / `update` / `check` (code text in, `ExecutionResult` out).
- **The host must not reimplement DAG leaf filtering** (terminal semantics are an engine product); geometry changes must go through script statements.
- Build scene tree hierarchy from `ExecutionResult.compounds`; submit terminal geometry per `result.terminals`; consume `brepSolids`/`topology` directly (STEP export, topology rebuild).
- **STEP export**: mesh parts can be exported too — the difference is a faceted STEP rather than an exact BREP solid. Handle each part by its type (exact vs tessellated) instead of failing the whole export.

---

## 10. API Layer and Third-Party Libraries

### 10.1 Function catalog (`cad` namespace)

`cad` is the **platform surface**: what core itself provides. Names, parameters, defaults and required/optional status live in `docs/ops-api-inventory.md` (generated from the op declarations — never edited by hand); the table below fixes only the categories and their handwritten members.

| Category | Handwritten platform ops |
|---|---|
| Creation | `box` `sphere` `cylinder` `cone` `wedge` `screw` `sdf` `sketch` (face, or a 1D wire with `as:'wire'`) |
| 1D curves | `wire` (polyline/closed/smooth) `helix` (platform `kernel: 'occt'`) — both resolve to `kind:'wire'` / `'edge'` via §6.7 |
| Transform | `translate` `rotate` `scale` `place` `applyMatrix` . Division of labor: `translate` pure translation; `rotate` pure rotation; `scale` pure scaling (scalar or `[x,y,z]`, `[s,s,s]` normalizes to uniform); `place` rigid `T∘R` pose with no scale; `applyMatrix` full affine fallback |
| Sweep / loft | `sweep` `loft` (platform `kernel: 'occt'`). `sweep(profile, spine, opts)` is the one-call entry: it reads the spine's facts (edge kinds, G0 corners, gaps, closure) first, picks `single` / `miter` / `segments` / `closed` from them, places the section on the path, and then verifies the result (volume identity, cap normals, bbox coverage). Spines that cannot be swept correctly are rejected *before* sweeping (`E_SPINE_*`). `sweepRaw` keeps the raw kernel control surface and only verifies the volume identity |
| Feature | `extrude` `revolve` `knurl` `chamfer` `fillet` `filletVariable` `shell` `draft` `thicken` (platform `kernel: 'occt'`) |
| Boolean | `union` `subtract` `intersect`, plus the pure aliases `fuse` (= `union`) and `cut` (= `subtract`) — same function object, no second implementation |
| Split / replicate | `split` (dual output, destructured as `const { front, back } = …`) `splitByPlane` (named outputs `{ positive, negative }`, destructured) `sectionByPlane` (1D compound of section curves) `linearPattern` `circularPattern` `gridPattern` `rectangularPattern` `mirrorJoin` `mirror` `clone` |
| Repair | `defeature` `reverseShape` `unifySameDomain` `sew` `sewAndSolidify` `removeHolesFromFace` |
| Import / structure | `import_brep` `import_step` `compound` |
| Query | `faceNormal` `bboxCenter` `bboxMin` `bboxMax` `edgeRef` `faceRef` `volume` `centerOfMass` `isValid` `isEmpty` `isEqualShape` `isSameShape` `getShapeKind` |
| Assembly solving | `jointTrajectory` `inverseKinematics` `mechanismDOF` |
| Asset | `asset` |

> STEP export: `exportStep` uses the `occt` XCAF assembly channel (hierarchy, member names/colors, paired `unit` declaration). Other engines are rejected statically with `E_BREP_UNSUPPORTED`.

> SVG view projection: `projectViewCurves` / `projectViewSvg` / `projectView` / `projectSheet` require a BREP engine whose L1 surface provides `projectCurves`: `occt` (HLR `projectEdges`, six groups mapped to `category` sharp/smooth/outline) and `smlib` (SMLib `SmHCR` via `@faicad/smlib-wasm` `smw_project_hlr`; visible/hidden only, no `category`). The projection keeps native curve types (`line` / `circle` / `ellipse` / `bezier` / `bspline` / conics / offset) with visible/hidden visibility and optional category; SVG serialization is exact for line/circle/ellipse and polynomial Bezier/B-spline up to degree 3 (`L` / `A` / `Q` / `C`), and only approximates unsupported curves (rational or higher-degree B-splines, hyperbola, parabola, offset) within `curveTolerance` (default `1e-3`). `projectViewPolylines` samples the typed curves. The SMLib path uses `tol3d = max(1e-4, min(0.1, bboxDiagonal * 1e-4))`, `angTolRad = 0.1`, and both displaySeams/displaySmoothEdges enabled. Engines without `projectCurves` fail with `E_ENGINE_UNSUPPORTED`.

Beyond the handwritten set, `cad` also carries the **generated first-party BREP ops** (`torus`, `viewCamera`, `projectView`, `shell`, `offset`, …) built by `defineOp({ brep: __own_* })` direct wiring; `docs/ops-api-inventory.md` is its home.

> Note: "Feature" above is an internal faijs catalog category (ops modifying existing geometry), unrelated to the host-layer "feature" term — the generic CAD term implemented by one or more ops / function calls (see §2 R-9).

**The complete parameter contract (defaults / required) is `docs/ops-api-inventory.md`** (generated from api JSDoc; do not edit by hand).

### 10.2 Consumption semantics (declaration-driven)

Consumption is not hard-coded per op category; it is **declaration-driven**: consume by default (R5), non-volumetric inputs never consumed (**R6**, §6.7), retention declared by a library function body's `keep()` / `keepHidden()`, and overridden by a script-level `<var>.keep()` / `<var>.keepHidden()` / `<var>.hide()` statement. There is **no call-site argument form** — `{ keep: […] }` in an options object is `E_STATEMENT` (§6).

| Library function | Declaration | Effect |
|---|---|---|
| `group` / `assembly` | `keep(...members)` | Members are not consumed; members and the compound are both displayed. A script writes nothing for this — a `keep` key in `cad.assembly({ …, members })` is rejected |
| `copy` / `clone` / `mirror` | `keep(input)` | The source is not consumed; source and copy are both displayed |
| `linearPattern` / `circularPattern` / `gridPattern` / `rectangularPattern` / `mirrorJoin` | `keepHidden(input)` | The source is kept but not rendered on canvas (replication copies, it does not merge) |
| Boolean family (`union` / `subtract` / `intersect`, and the aliases `fuse` / `cut`) | *(none)* | **Consumes every input** — a boolean merges its operands into one result, so the operands leave the scene. Keep one by declaring `<var>.keep()` / `<var>.keepHidden()` in the script |

`fuse` is an alias of `union` and `cut` is an alias of `subtract` — the same function object, one implementation, no behavioural difference whatsoever (§10.1).

### 10.2.1 Boolean default recovery and array-tool subtraction

Boolean ops (`union` / `subtract` / `intersect`, their aliases, and `cad.boolean`) are robust by default: when the primary kernel result throws or fails the exit health check, both boolean paths share one fixed recovery ladder — `explode-solids` → `unify-inputs` → `grouped-boolean` → `fuzzy-*` (automatic `fuzzyValue = 1e-6` only when the caller did not pass `fuzzyValue` or `glue`). Each rung is re-checked by the same guard; the first passing rung is adopted and emits `W_BOOLEAN_AUTO_RECOVERED` (with `details.method`), honestly noting that topology journal tracking is lost for that result (durable `TopoKey` resolution on it raises `E_TOPO_NO_ROLE_TABLE`). When every rung fails, the existing error code is still raised with `details.attempts` recording each rung's outcome. Where the primary result passes, behaviour is unchanged and no notice is emitted. To keep dense NURBS assemblies from stalling, R2–R4 are skipped (recorded as `skipped` in `attempts`) when total input faces exceed 128; R1 still runs.

For an array of cutting tools, use `cad.pattern(tool, rule, { as: 'shapes' })` (independent copies, source kept, no fuse) together with `cad.boolean([base], tools, 'subtract')` (one grouped OCCT boolean call) instead of repeated `cad.subtract`. `cad.pattern` also accepts `{ mode: 'sites', sites: [[x,y,z], …] }` as a 3D absolute position table.

### 10.3 Uniform library function shape (`defineOp`)

Library functions declare implementations with `defineOp` (`@faicad/faijs/sdk`); `defineOp` is the only op-declaration path — there is no hand-written dispatch (§8.1):

```ts
import { defineOp } from '@faicad/faijs/sdk'
import type { Shape } from '@faicad/faijs/sdk'
import type { BrepHandle } from '@faicad/faijs/brep/engine/types'

interface MyParams { size: number }
declare function myOpBrep(input: Shape, params: MyParams): BrepHandle

export const myOp = defineOp({
  brep: (input: Shape, params: MyParams) => myOpBrep(input, params),
  paramDims: { size: 'length' },
})
```

`defineOp` constraints:

- `brep` is the **only** implementation slot (`defineOp({ brep })`). Since the 2026-12-15 face split, the mesh face lives in `@faicad/faijs-mesh` behind the `cad_mesh` namespace and is never reachable through `defineOp`; crossing between the two faces goes through exactly two ops (`cad.fromMesh`, `cad_mesh.fromBrep`).
- Geometry inputs are collected automatically (`args.filter(isShape)`); multi-product functions declare `outputs: string[]` (e.g. `split` → `{ front, back }`).
- `needsSolid: true` asserts "the first geometry input must carry volume": a `face` / `wire` / `edge` input is rejected **before** the implementation runs with `E_OP_NEEDS_SOLID` and a fix hint (`cad.fillet(face, …)` → "turn the profile into a solid first, e.g. cad.extrude(profile, height)"). This is an input-dimension assertion, not a product-layering declaration; it is declared by `fillet` and `chamfer`. Ops that legitimately accept 2D inputs (`extrude`, `sweep`, `sectionByPlane`, `sketchOnFace`) must not declare it.
- There is one execution chain (BREP) and no mode switch: an op that does not name the active engine raises `BrepUnsupportedError`, surfaced as `ExecutionResult.failedAt`. Mesh products never reach an op's `brep` implementation.

#### Dimension declaration discipline (`paramDims` / `spec`)

Every `defineOp` / `compatOp` **must** declare `paramDims` (or `spec` for structured params). This is a **mandatory field**, enforced by the `scripts/check-op-dims.mjs` AST guard (CI hard gate).

- **`paramDims`**: `Record<string, DimParamValue>` where `DimParamValue = DimName | 'plain'`. Each key is a script-side parameter name; the value is its dimension (`'length'`, `'angle'`, `'mass'`, `'temperature'`, `'time'`, `'current'`) or `'plain'` for intentionally dimensionless numeric parameters (e.g. `segments: 64`, `count: 3`).
- **`'plain'` is not an exemption channel** — it is the same declaration statement with a different value, so every numeric parameter is explicitly accounted for.
- **`spec`**: alternative to `paramDims` for structured/nested params (e.g. `cad.createSketch`'s `shapes[]`/`constraints[]`), using `DimSpec` (recursive dim specification).
- Ops with **no numeric parameters** declare `paramDims: {}` (empty object = exhaustive declaration that there are zero numeric params).
- The declaration is the **single source of truth** for dimension knowledge: `CadRuntime.getOpDims()` aggregates it at runtime, consumed by the dimension check pass (`extractMetadata`) and codegen unit-constructor serialization (`MM(n)`). No second table is maintained.
- New op without `paramDims` (or `spec`) → `check-op-dims.mjs` fails CI.

**Exhaustiveness (Rule 3, 2026-10-21).** Declaring `paramDims` is not enough — it must cover *every* numeric parameter. `check-op-dims.mjs` parses the JSDoc `@param … type:number` entries of each op and fails CI when one is missing from `paramDims`; `plain` satisfies the rule (it is the declaration for "dimensionless on purpose"). Rationale: an undeclared slot is *invisible* to the dimension pass, so bare numbers sail through and the value is consumed in whatever unit the internals happen to use — the unit system's guarantee is only as strong as its least-declared slot. A 2026-10-21 sweep found 67 such slots and declared all of them.

#### Argument gates that run before the implementation

A few gates sit between the script's arguments and the kernel. Their whole job is to turn "the kernel would misbehave" into an error at the statement boundary.

1. **Slot type check** (`api/internal/dual-form-args.ts`). A dual-form op declares each positional slot as `string` (no check) or `{ name, type }`, where `type` is `'shape' | 'number' | 'angle' | 'vec3' | 'object'`. After the positional and object forms are resolved, every typed slot is checked; a mismatch raises `E_ARGS_FORM`, naming the slot position, the expected type and what actually arrived, and printing the op's `usage` line (`rotate(shape, 30, { axis: [0, 0, 1] })`) so the fix is copy-pasteable. Only ops that opt in are checked — a plain `string` slot keeps the old lax behaviour, which is why `{ value, unit }` objects stay legal in slots not declared as numbers.
2. **Finite guard** (`api/internal/finite-guard.ts`, called by `defineOp` before `runImpl`). It scans the arguments for non-finite numbers (`NaN` / `±Infinity`) and raises `E_ARGS_NOT_FINITE` with the path (`args[1].offset[0]`). It descends into arrays and plain objects only, skips typed arrays and geometry carriers, and carries a node budget plus a cycle guard, so a huge argument cannot make the gate itself slow. The point is not precision: a `NaN` handed to OCCT hangs the process, so the payoff is an **error instead of a hang**.

Shape-parameter objects (e.g. `pattern`) have two more: `mode` / `kind` / `type` are aliases of one slot, so a genuine disagreement raises `E_ARGS_CONFLICT` and a key belonging to no mode raises `E_ARGS_UNKNOWN_KEY` with the allowed set listed. Both are reported at `check` time as well.

#### Error messages aimed at the author are three-part

Every error a `.faijs` author can see carries the `E_*` code, what happened, and how to fix it (a copy-pasteable call or the legal value set). Restating an internal quantity (`"undefined"`, `"edge has 1 adjacent face(s)"`) is not an explanation. The gate is `packages/core/test/lang/error-message-shape.test.ts`: it scans `packages/core/src` with the TypeScript AST and fails whenever a code from an author-actionable family (`E_ARGS_*`, `E_SELECTOR_*`, `E_SKETCH_PATTERN_*`, `E_POCKET_*`, `E_BOSS_*`, `E_OP_NEEDS_SOLID`, …) is raised without a fix hint — no whitelist.

### 10.4 Third-party library channel

- **Registration**: `runtime.registerLib(binding, ns)`; a script writes `import * as mech from 'my-cad-lib'` and calls `mech.fn(...)`. The engine records the call's origin namespace, and the incremental key carries the package-name prefix.
- **Validation**: a library exporting defineOp declarations must carry a matching `contractVersion` (= `CONTRACT_VERSION`); `registerLib` validates strictly via `assertLibConforms` (D-4). Plain functions without defineOp are legal but get no mode routing / wrapping / assembly validation.
- **Resolution**: `@faicad/faijs/module-resolver` provides `resolveImports` and semver checks (`satisfies`), enabling on-demand loading of large library slices.

### 10.5 Whole-module `.ts` execution channel (faqts) — **removed**

> ⚠️ **Removed (2026-09-23)**: the faqts/faits whole-module `.ts` execution path has been deleted under the iron rule "scripts must be plain JS, libraries must be TS". Scripts are `.faijs` only (executed by faijs); library code is TS source compiled to JS by `tsc` at build time — the runtime performs no type stripping. This section is kept only as a historical record.

### 10.6 The editor ops domain (`@faicad/faijs/extra`)

> 2026-10-13 merge: the former `@faicad/faijs-extra` package was absorbed into core as `core/src/extra/`. The ops are now part of the built-in cad namespace (assembled in `createApiNamespace()` and registered by `createRuntime`). Hosts no longer need to register, merge, or install anything — `cad.fai_drill` etc. work out of the box.

| Status | Ops | Replacement / Notes |
|---|---|---|
| Deprecated (to be removed; banned in new code; excluded from parity) | `fai_extrude` | `cad.extrude` (2D profile → new solid; lengthening/shortening an existing solid must be rebuilt from a profile) |
| | `fai_drill` | `cad.drill` (supports `upTo`) |
| | `fai_split` | `cad.split` |
| | `copy` | `cad.clone` |
| | `text` / `svgExtrude` / `dxfExtrude` | `cad.profile` + `cad.extrude` |
| Retained (not deprecated; editor-only, no platform equivalent) | `fai_drill_tapper` | Explicitly retained; two-string tapped hole, still covered by repo tests and conformance cases |
| | `group` | Canvas grouping/timeline structural op; use `cad.compound` for a purely geometric compound |
| | `assembly` | Members + constraint/joint solving and assembly behavior |
| | `load` | Asset-library file import + multi-part `ExecutionResult.importModels`; use `cad.import_step` / `cad.import_brep` for platform geometry import |

Legacy platform alias names `surface` / `approximatePoints` / `interpolateWithTangents` are also deprecated (excluded from parity); use `interpolateSurface` / `approximateCurve` / `interpolateCurve` respectively. No deprecated API (matched by `defineOp.deprecated` or `DEPRECATED_OP_NAMES`) may enter the dual-engine parity matrix.

The `cad` binding name is **reserved**: hosts cannot register or override it (`E_CAD_RESERVED`). Third-party libraries can still be registered under any other name via `registerLib('<name>', ns)` or `createRuntime(ports, mode, { <name>: ns })`.

The `@faicad/faijs/extra` sub-path carries the full editor op set. The `@faicad/faijs/extra/editor-ops` entry is the lightweight closure (A group only, no text/SVG geometry chain) for hosts that must not bundle the heavy dependency chain (e.g. mini-program worker). `@faicad/faijs/extra/browser` is the browser-oriented entry.

The planegcs sketch solver is injected via `setSketchSolverInitFn(fn)` (aligned with `setOcctWasmInitFn` / `setSmlibWasmInitFn`): Node auto-resolves the wasm; browser/weapp hosts inject a factory that knows the wasm URL. `installSketchSolver` is retained as a deprecated alias.

**`pocket` / `boss` refuse an open profile at the door** (`api/brep-operations/compoundFns.ts`). `profileToFace` asks `curveIsClosed` before `makeFace`, so a wire that is open — or nearly closed, the case where `makeFace` "succeeds" on an illegal face — reports `E_PROFILE_OPEN`. The message names the fix (`cad.wire(points, { closed: true })`) and says that an open chain under `as:'wire'` is a spine/path, not a section. This runs before anything else: an open profile used to pass straight through `makeFace` → `extrude` → `cut` and come back as a **−27.7 mm³** solid with no error at all.

**`pocket` / `boss` measure the result** (`api/brep-operations/compoundFns.ts`). After the boolean, the volume is compared with the input's; the tolerance is `max(1e-9, |before| * 1e-9)` so it scales with the part and still catches "cut nothing". A result that is not a solid volume (negative or `NaN`) → `E_POCKET_INVALID_RESULT` / `E_BOSS_INVALID_RESULT`; a result that moved the material the wrong way (`pocket` did not remove, `boss` did not add) → `E_POCKET_NO_MATERIAL` / `E_BOSS_NO_MATERIAL`. The offending boolean result is released before the error is returned. The guard is deliberately not applied to the general `cut` / `union` forms, where an unchanged volume is a legitimate answer. The door check and this guard cover different failures — a closed profile whose tool sits outside the body, a coplanar degenerate cut, or a self-intersecting contour still reach the volume stage.

Contour winding does **not** steer the cut: measured 2026-12-14, a `pocket` driven by a clockwise and by a counter-clockwise profile over the same solid produced bit-identical volumes, so `profileToFace` takes no `targetNormal` and nothing is reversed behind your back. Which side loses material is decided by the entry face and `depth` alone.

---

## 11. Topology Contract

- `ExecuteOptions.topology`: `'auto'` (default) builds BREP true topology for **terminals that are on the BREP chain**; `'brep'` builds it for all on-chain outputs (non-terminals included); `'off'` disables automatic construction.
- **BREP true topology** is built by the engine at wrap-up, reusing the tessellation cache in the identity slot so that topology mesh equals display mesh; it is carried on `ExecutionResult.topology`.
- **Topology is BREP-only.** Only BREP shapes produced by `cad` carry topology (faces/edges/vertices, `TopoKey`, `TopoJournal`, selectors, topology tables). `cad_mesh` completely lacks topology support: mesh shapes have no topology rows, never carry `role`/`origin`, and reject topology references/selectors (`E_TOPO_MESH_UNSUPPORTED` / `E_SHAPE_TYPE_NO_BREP`). Legacy `'primitive'`/`'mesh'` topology source values (including mesh topology injection via `runtime.setTopology`) are deprecated residue of the retired single-`cad` dual-chain design, not a supported mesh-topology surface. `faceRanges` on mesh shapes is display triangle grouping only, not topology.
- The host rebuilds SelectorRuntime with `buildSelectorRuntimeMaps` (from the `SelectorRuntimeData` of BREP `topology`).

### 11.1 TopoRef naming layer (cross-history identity)

- **Two layers**: the snapshot address layer (`FaceId`/`EdgeId` ordinals, `SelectorManifest`/`SelectorRuntime`) serves picking/rendering, unchanged; the cross-history identity layer is the durable runtime `TopoKey` (`{ kind: 'face' | 'edge' | 'vertex', origin: FeatureOrigin, role: Role }`; `TopoRef` is an alias), backed by the Shape's immutable `TopoJournal` ledger. `FeatureOrigin = Shape`: the Shape object produced by evaluating a script Shape variable. The top-level `origin` of public query results (`cad.topo` / `topoKeyForOrdinal` / naming rows) is anchored to the current queried Shape; internal journal buckets and nested `Role` origins record the source Shape (and become the current Shape after a same-name derived write-back re-anchor) as storage detail only. Runtime origins are never strings, wrappers or explicit `originKey`; identity compares object identity, not variable names.
- **`TopoKey`'s JSON form exists only at the export/import boundary**: `ExportedTopoKey { kind, origin: string, role: string }`, where `origin` is a valid JS variable name and `role` is `encodeRole`'s JSON string. Leave the execution context via `exportTopoKey(runtime)` / `cad.exportTopoKey(ref)`; enter it via `importTopoKey(exported, resolveShape)` / `cad.importTopoKey(exported)` to recover a Shape object origin. Runtime APIs and `.faijs` ops accept Shape origins and structured `Role` object trees only (`cad.topo('edge', part0, role)`); string origins or string roles are rejected with `E_TOPO_ORIGIN_INVALID` / `E_TOPO_ROLE_INVALID`. Resolution is one-way: key → journal lookup → current ordinal/live BREP handle; ordinals are never stored back as identity.
- **`ExecutionResult.naming: Map<PartName, {source, faceNaming, edgeNaming, vertexNaming}>`** carries naming rows indexed by 0-based ordinal; each row is `{ topoKey: TopoKey | null, hint }`. Hosts build a key from a picked Reference via `captureTopoRef(row)` (throws `E_TOPO_NOT_FOUND` when `topoKey` is null); there is no hint/face-list fallback.
- **`TopoJournal` is the only execution-time topology carrier**, attached to the Shape itself and never serialized; the runtime keeps no parallel evolution or role caches. Journal layers are immutable overlays with automatic compaction on deep chains; the root layer's `lastOp` owns the evolution snapshot (`cad.evolution`), never inherited from ancestors.
- **Exact resolution only**: `resolveTopoKey` and `resolveTopoRef` resolve strictly through the journal. Failures throw `TopoRefError` with `E_TOPO_NO_ROLE_TABLE` (no-tracking shape), `E_TOPO_NOT_FOUND` (missing or out-of-range), `E_TOPO_DELETED` (tombstoned), `E_TOPO_AMBIGUOUS` (split/multiple ordinals), `E_TOPO_ORIGIN_INVALID` / `E_TOPO_ORIGIN_LEGACY` / `E_TOPO_ORIGIN_UNBOUND` / `E_TOPO_ORIGIN_AMBIGUOUS` / `E_TOPO_ORIGIN_UNRESOLVED` / `E_TOPO_ORIGIN_REBIND`, or `E_TOPO_ROLE_INVALID`; there is no geometric scoring fallback.
- **Seam edges are never candidates** (`api/selectors-to-refs.ts`): an edge with fewer than two adjacent faces is a parameter-space seam of a single face, not a real edge between two faces. It is skipped while a selector expands, and if a selector matched nothing but such edges, the call fails with `E_SELECTOR_EMPTY` — the message says so (`seam`), explains that one adjacent face means a seam, and gives the next step (narrow the selector, or address the edge by `edgeRef(ordinal)`). `E_TOPO_NOT_FOUND` now means "no such topology row at all", which keeps the two failures distinguishable: a wrong ordinal is not the same mistake as asking for a seam.
- **Source tiers**: only BREP shapes participate in topology naming and roles; structured roles propagate through BREP journal evolution. There is no primitive-fake-topology or mesh-chain topology source in the current contract; untracked shapes carry an explicit `noTracking` journal (no `lastOp`, no parent, no tombstones) and resolving against them throws `E_TOPO_NO_ROLE_TABLE` (message contains `no-tracking`).
- **Mesh has no topology identity.** `cad_mesh` shapes are mesh data only: referencing a face/edge of a mesh shape throws `E_TOPO_MESH_UNSUPPORTED`; no `role`/`origin`/`TopoKey` is ever produced for mesh geometry. Mesh files (STL/3MF) load through `cad_mesh.load` and carry no topology; `cad.load` accepts only BREP-capable sources (STEP/BREP, etc.).
- **Identity coordinate is `(kind, origin, role)`**: `origin` is a runtime Shape object reference (top-level: the current anchor Shape of the query; internal buckets record the source Shape and equal the current Shape after a same-name write-back re-anchor), with no string form at runtime; `role` is one of the eight structured `Role` variants (`named`, `indexed`, `instance`, `adjacent`, `xsect`, `incident`, `fillet-face`, `fillet-rim`), serialized to its canonical JSON string only at the external boundary via `encodeRole`. `display` / `PartName` and export variable names serve UI and import/export only, never identity or resolution.

### 11.2 Face identity and face numbering (single source)

Cross-kernel / cross-execution identity of a face is **only** the runtime `TopoKey` (`kind: 'face'`, structured `origin` and `Role`; external JSON form `ExportedTopoKey`); `hint` is display metadata only and never participates in identity or resolution. A **face number** is not an identity.

- **I0 — one identity.** The only portable face unit is the durable `TopoKey` (exported as `ExportedTopoKey` through `exportTopoKey` / `importTopoKey`). A face number is valid **only** within the current execution on the current kernel: it must never be written into `.faijs` / sceneCode, never persisted, never made part of a cross-kernel API contract.
- **I1 — one mesh.** A BREP part is tessellated **once** per execution. The topology is built from **that very** tessellation (the display mesh carries it in an internal symbol slot, `BREP_TESS`), not from a second `meshShape` call — an equivalence argument over "same parameters" is not accepted (deflection derived from explicit `segments` differs per call).
- **I2 — one number.** `faceIds` index / `faceRanges` index / `faceRuns.faceRow` / topology face-table row / naming array index are **the same number**; no second numbering system may exist.
- **I3 — self-consistency.** For every face row `r`, the triangles covered by its `(triangleStart, triangleCount)` have area / centroid / normal equal to that row's own recorded `area` / `center` / `normal` (within tolerance).
- **I4 — complete and non-overlapping.** Face-row triangle ranges pairwise do not overlap and their union equals the display mesh's triangles (rows with no triangulation are explicitly excluded).
- **I5 — no direction or identity by number.** Direction / position semantics are expressed **only** by `role` (semantic namer) or a selector (`">Z"` / `"|Z"`). A face number promises neither direction nor cross-kernel equality — the kernel enumeration order is not portable, so no faijs code may premise logic on "the numbers match".
- **I6 — break it and it throws.** Any violated invariant throws `E_TOPO_FACE_MESH_MISMATCH`; silent clamping / degradation is forbidden (the host-facing `buildFaceIdsForPart` is the guard).
- **I7 — the host only consumes.** faijs guarantees I1–I6; the host (web / weapp) only does "look up → use" and maintains no second mapping. On inconsistency the host must fail fast, not recompute.
- **No third-party generation order is a contract.** The triangle order of a vendored/ported geometry generator is an implementation detail of one chain's own `faceRanges`; no implementation may cite a third-party library's triangle order as an API contract.
- **Non-BREP shapes have no topology.** A `TopoKey` (`FaceTopoRef` / `EdgeTopoRef` / `VertexTopoRef`) handed to a mesh shape fails explicitly (`E_TOPO_MESH_UNSUPPORTED` / `E_SHAPE_TYPE_NO_BREP`); there is no geometric fallback and no mesh topology row to resolve.

---

## 12. Assembly / Grouping Contract

- The product of `group` / `assembly` is a **compound Shape** (it is a shape, enters terminals, and is displayed in the UI); it has no independent mesh of its own — geometry is carried by its members.
- `ExecutionResult.compounds: Map<PartName, PartName[]>` is generated by the engine at wrap-up by reverse-looking-up ctx variable names from the compound's children; the host builds scene tree hierarchy from it and does not run a second liveness pass over members.
- **Constraint surface**: `assembly({ constraints })` accepts the legacy `face_mate` form (normalized to `mate`) plus `mate` / `align` / `coincident` / `concentric` / `distance` / `angle` / `parallel` / `perpendicular` / `fixed` — all JSON-serializable (C1), `a` = reference / `b` = dependent (C4), transforms are never stored in constraints (C6). Entities resolve at execution time through the `TopoKey` journal channel (`api/assembly/entities.ts`); cylindrical / circular-edge axis entities require an axis captured from the live BREP face/edge or from `FaceHint.axis` / `EdgeHint.axis` snapshots (missing axis → `E_TOPO_NOT_FOUND`, never silent). `mate` (center-aligned, flip) and `coincident` (coplanar only) are distinct semantics and are never mapped onto each other.
- **Solver**: `solveConstraints` (`api/assembly/solvers/chain-solver.ts` — a same-source port of the former brepjs `solverAdapter`) is the solving kernel (topological rounds, chain composition, DOF / `converged` / `unsupported` diagnostics — behavior parity-pinned against the original before the vendor tree was removed). Output is **per-member final pose** (one `AssemblyTransform` per positioned member; identity poses are omitted). Non-convergence throws with the `unsupported` detail list; empty member names throw before solving.
- **Global solver** (`solver: 'global'`): an alternative pure-TS kernel (`api/assembly/solvers/global-solver.ts`, Levenberg-Marquardt over a central-difference Jacobian) that replicates the CadQuery `solver.py` cost semantics (9 cost forms, quaternion magnitude parameterization, `Plane = Axis(π)+Point(0)`, `Axis = Axis(0)+Point(0)`, bounding-box-diagonal scale). Selected via `cad.assembly({ solver: 'global' })`; it is the **default** when called through cq-compat's `buildAssembly`. Failure mode differs from the brepjs path: it never diverges, so `converged` is **always `true`** (LM termination is the stopping criterion). Per-constraint squared residuals are returned in `residuals` (one entry per constraint, **omitted on the brepjs path** — its presence is the wire signal that the global path ran). Unsupported entity types surface as `warnings` (and in `unsupported`) rather than throwing, except genuinely unresolvable entity references which throw `E_TOPO_NOT_FOUND`. Anchoring follows CadQuery B4: `fixed` member(s) and the assembly's own name are frozen as identity; otherwise the first binary member is the anchor. Rotation pivot is always `[0,0,0]` (CadQuery `Rotate(v,R)+T` about the world origin), so a free member's transform is `p' = R·p + translation`.
- **Solving ≠ propagation** (responsibility split): constraint solving happens in the **library** (`solveAssembly` → `setPendingAssemblyTransforms` registers the result); **applying the transform and invalidating downstream happens in the engine** (`takePendingAssemblyTransforms` → member mesh and BREP solid transformed in sync → `computeDownstream` recomputes downstream → variable names go into `ExecutionResult.changed`; the direct executor applies pending transforms without DAG recomputation).
- **Member method chains**: `assem1.add_constraint({ … })` / `assem1.do_assemble()` / `assem1.solve()` are void ops (`outputs: []`) and do not consume the receiver variable; `solve()` is fully synonymous with `do_assemble()`.
- **`group` semantics**: an atomic group with zero constraints; members must not be modified individually (modifying the group modifies all of its members).
- **Kinematic joints** (`assembly({ joints, drive })`): a joint is a JSON-serializable record `{ type, parent, child, … }` (C1). P3 ships the single-DOF `revolute` / `prismatic` types (`axis: { origin, direction }`, `min` / `max` / `value` in degrees, optional `offset: { position, rotation }` where `rotation` is the faijs `[x,y,z,w]` quaternion); multi-DOF `cylindrical` / `planar` / `spherical` declarations are rejected by `buildJoint` with an explicit error at assembly construction — never a silent downgrade. `parent` / `child` must be member names, a child may be driven by exactly one joint, and every `drive` key must name a joint child; each violation throws with context.
- **Kinematic solve ≠ constraint solve** (merge semantics): `solveAssemblyAndKinematics` runs the constraint solve first, then `solveKinematics`; per-member joint poses **override** the constraint solution for the same member names (each override recorded in a warning, D-P3-1). Kinematic results do not feed the `converged` / `dof` statistics.
- **Consumption channel**: after `asm.solve()` (R0, void) on an assembly that has joints, the engine writes per-member poses into `ExecutionResult.kinematics: Map<PartName, { position, rotation }>` (`rotation` in faijs `[x,y,z,w]`) from **both** executors (module & direct, locked by J12). There is **no** `asm.kinematics()` method. The `cad.*` query surface exposes pure side-effect-free functions (no receiver): `cad.jointTrajectory`, `cad.inverseKinematics`, `cad.mechanismDOF` (P3 spec §3.2).

### 12.1 Multi-part file import (`cad.load`)

`cad.load({ file })` is the single import entry (editor-owned op, part of the built-in cad namespace). For a multi-part file it returns a **`CompoundShape`** (`children` order = file declaration order); single-part files return a plain `Shape` unchanged (zero regression). The structure side of the import travels on `ExecutionResult.importModels: Map<PartName, ImportModel>`:

- `ImportModel.parts: ImportPart[]` — identity table (`index` = `compound.children` index, `name`, `color`, `objectId`/`partId`/`plateId`/`extruder` for Bambu 3MF, `exportable` for display-only geometry such as sketches — default `true`).
- `ImportModel.assembly?: ImportAssemblyNode` — STEP XCAF hierarchy (`partIndex` leaves, DFS order aligned with `parts`).
- `ImportModel.bambuViews?` — Bambu 3MF plates / assemble·import transforms / buildItems / filament colors (host no longer re-parses the 3MF archive).
- Multi-part `compound.children` are **anonymous geometry** (no variable names), so they do **not** enter `ExecutionResult.compounds` (that field is for named member variables); part identity lives in `importModels`, geometry in `outputs.get(terminal).children`.

Implementation status: P0–P5 implemented (faijs 0.30.5).

---

## 13. Invariants and Versioning

### 13.1 Identity contract (precondition for incremental execution)

- Existing statement ids (StmtId) **must not be renamed or reordered**; only `args` values may change in place (parameter change) or `callee` may change (structural change).
- An AI submission is a **full overwriting text**; the engine aligns by id and diffs (UNCHANGED / PARAM / STRUCT / ADD / DELETE), replaying from the first change point.
- A parameter declaration is itself a statement, so "changing a parameter → the parameter statement's key changes → downstream goes stale in cascade".

### 13.2 Incremental fidelity

`computeContentKey` (positions/indices → content fingerprint) is the measure of geometric equivalence; the statement identity key (callee + positional slot + each dependency's content fingerprint) decides the incremental recomputation scope, and `plan` uses it. See §7.5.

### 13.3 The boundary of "consistent results" (anti-regression)

The contract guarantees only: **code → model is a function**, and the save/load round trip: code exported from 3d_editor, saved as a `.faijs` file, re-imported, yields an identical model — a text-level round trip (text is the source). It does **not** guarantee or require: identical internal implementations or attribute-assignment algorithms between the code path and the mouse path, identical instance id values, or identical undo stack structure.

PS: Re-printing text from the IR is debug-only, never part of a contract.

### 13.4 Generated file red lines

- `docs/ops-api-inventory.md` is generated by `scripts/gen-ops-api-inventory.ts` from api JSDoc — **do not edit by hand** (CI `--check` guards it).
- `packages/core/src/api/api.d.ts` is generated by `packages/core/scripts/gen-api-dts.ts` from the api function catalog — **do not edit by hand** (guard test `packages/core/src/api-dts-sync.test.ts`).

### 13.5 Compatibility

- All control flow except `if`/`else` is forbidden at every AST position (2026-12-11 narrowing, a language constraint), which keeps static rules such as terminal detection safe from AI-generated code and makes an infinite loop inside a function body impossible (§5).
- Local function calls (bare-identifier callee) and runtime expressions (`ExprIR` in args) are new top-level capabilities; existing scripts without functions parse unchanged (zero regression), and parameter/literal expressions still fold as before.
- A local function call is a DAG node like any other: `positional` / `args` / `outputs` participate in `consumes()` and terminal detection; only the body is opaque.
- The function body is user source embedded into the compiled module — a documented exception to "user text never reaches the VM" (R-3), bounded by the acorn gate plus the whitelist (see `docs/language-design.md`).
- Legacy version-suffixed names are no longer produced and no longer parsed (the version suffix and the `grp_` prefix were both removed; compatibility parsing was removed, decision 2, see `lang/allocate-id.ts`).
- Both the `export default async (cad) => {}` container and the flat format parse; flat code is automatically wrapped into a legal container.

---

## 14. HostArg Contract (IR shield for host-facing arguments)

### 14.1 HostArg types

Hosts (3d_editor, etc.) interact with positional arguments via `HostArg`, never touching IR types (`ParamRefIR`/`VarRefIR`/`CallRefIR`/`ExprIR`).

```ts ignore-check
// packages/core/src/lang/host-arg.ts
interface HostVarRef   { kind: 'var-ref';   name: string }
interface HostParamRef { kind: 'param-ref'; name: string }
interface HostCallRef  { kind: 'call-ref';  callee: string; args: HostArg[]; namespace?: string }
interface HostExprRef  { kind: 'expr-ref';  text: string; refs: string[]; params: string[] }
type HostRef = HostVarRef | HostParamRef | HostCallRef | HostExprRef
type HostArg = JsonValue | HostRef
```

`HostRef` is structurally a subtype of `JsonValue` — discrimination relies on **runtime guards** (`isHostRef`, etc.), not the type system. This is intentional.

### 14.2 Reserved-word rule

Literal parameter objects must not use `kind` values from `HOST_REF_KINDS` (`'var-ref'`, `'param-ref'`, `'call-ref'`, `'expr-ref'`). A plain object whose `kind` field matches one of these values and whose shape matches the corresponding variant is deterministically treated as a reference shape in the Host→IR direction.

The IR→Host direction only recognizes `$`-prefixed marker keys (`$ref`, `$param`, `$call`, `$expr`), not `kind` — so literal objects produced by the parser from `.faijs` source are never misclassified.

### 14.3 API changes (0.9.0, breaking)

- `codeToArgs` returns `{ positional: HostArg[]; args: Record<string, HostArg> }` (IR stripped via `argIRToHost`)
- `formatCodeLine` input uses `HostArg` for `positional` and `args` (converted via `hostArgToIR` at entry)
- `StatementSummary`: `positional` is now `HostArg[]`; **new** `args: Record<string, HostArg>`; **removed** `inputs` (use `isHostVarRef` filter on `positional`) and `positionalKinds` (use runtime guards)
- Exported helpers: `isHostVarRef`, `isHostParamRef`, `isHostCallRef`, `isHostExprRef`, `isHostRef`, `hostArgToDisplay`, `hostArgToLiteral`, `HOST_REF_KINDS`
- **Not exported**: `argIRToHost`, `hostArgToIR` (IR red line)

---

## 15. Unit System at the Script Face

### 15.1 Unit constants

The `CadRuntime` constructor registers `SCRIPT_UNIT_CONSTANTS` (`packages/core/src/units.ts`) on `globalThis`, idempotently — an existing binding is never overwritten. They are **plain numbers**: `MM(10)` is an ordinary JS multiply that evaluates to `10`.

| Constant | Value | Dimension |
|---|---|---|
| `MM` | 1 | length |
| `CM` | 10 | length |
| `METER` | 1000 | length |
| `MICRON` | 0.001 | length |
| `INCH` | 25.4 | length |
| `FOOT` | 304.8 | length |
| `YARD` | 914.4 | length |
| `DEGREE` | π / 180 (callable: `DEGREE(x)` = x·π/180) | angle |
| `RADIAN` | 1 (callable: `RADIAN(x)` = x) | angle |
| `GRAM` | 1 | mass |
| `KILOGRAM` | 1000 | mass |
| `SECOND` | 1 | time |

Base units are **mm** for length and **radians** for angle. The names are uppercase so they cannot collide with user variable names. At script runtime `DEGREE` and `RADIAN` are callable function objects: use `DEGREE(59)` / `RADIAN(1.5)` for explicit angles (safe under nesting, e.g. `DEGREE(30) + DEGREE(15)` or `cad.rotate(shape, DEGREE(59))`); the legacy multiplication forms `59 * DEGREE` / `1.5 * RADIAN` remain runnable only as `@deprecated` compatibility syntax and must not be used in new code.

### 15.2 Literals carry their unit

A dimensioned parameter may be written with its unit literal — `{ size: MM(20) }`. A bare number on a `length`, `mass` or `time` slot is read in that dimension's base unit (mm / g / s), so `{ size: 20 }` means 20 mm; `angle` slots work the same way with **radians** as the base unit and report `E_DIM_BARE_NUMBER` (§15.3). The dimension pass in `extractMetadata` infers a dimension for each argument expression and reports `E_DIM_MISMATCH` for a wrong dimension; a value that statically folds to `0` passes on any slot, and an expression whose dimension cannot be inferred passes unchecked.

Inference follows declared variables: `const a = MM(10)` gives `a` the `length` dimension for the rest of the script, so passing `a` to an `angle` slot is `E_DIM_MISMATCH`, and `const tilt = 30` makes `angles: [tilt, 0, 0]` a bare number (`E_DIM_BARE_NUMBER`). What stays unchecked is what has no static dimension at all: the result of a function call, a local function parameter, or a compound product such as `MM * MM`.

A host that emits `.faijs` text may rely on "bare number = base unit", but must write the unit whenever the quantity is not in the base unit (`INCH(1)`, `DEGREE(90)`). The constants are plain numbers only at runtime — the dimension pass, and every reader that expects the script to name its own dimensions, sees the unit only where it is written.

### 15.3 Angles

Script-face, op angle slots and kernel boundaries all use **radians** (R-5). Every angle-bearing slot declares `dim: 'angle'`; write degrees as `DEGREE(x)`, radians as `RADIAN(x)` or directly with `Math.PI` expressions. The legacy forms `x * DEGREE` / `x * RADIAN` stay runnable as `@deprecated` compatibility syntax only. A bare number does **not** block execution: it is read in the default angle unit — under the default radian unit (or `cad.setUnits({ angle: 'radian' })`) a bare angle (including `Math.PI` expressions) is read as radians and is **silent: no warning, no unit wrap** (a value folding to `0` is unambiguous anyway); only when the script declares a non-radian default angle unit with `cad.setUnits({ angle: 'degree' })` is a bare value wrapped with `* DEGREE`, and only a `Math.PI`-containing bare expression (read as degrees) raises an `E_DIM_BARE_NUMBER` warning — PI is almost always meant in radians and is likely a mistake, so write `RADIAN(Math.PI)`. The old numeric heuristic (`isRadianByValue` / `E_RADIAN_INFERRED` / `radianWraps`) is removed.

For a profile arc angle write `startAngle: DEGREE(0)` and `endAngle: DEGREE(180)`, or radians `startAngle: 0`, `endAngle: Math.PI`. Under the default radian unit bare numbers — including `Math.PI` expressions — are read as radians silently; only under `cad.setUnits({ angle: 'degree' })` does a bare `Math.PI` expression read as the default degree angle raise a warning (PI is almost always radians).

`toDegrees(x)` converts radians to degrees (returns a **degree number**, not an angle-slot value; passing it to an angle slot is `E_DIM_MISMATCH` — drop it or write `DEGREE(<degrees>)`). `toRadians(x)` converts degrees to radians and is accepted in angle slots. `Math.atan2` / `Math.asin` / `Math.acos` / `Math.atan` results, together with `DEGREE(x)` / `RADIAN(x)` / `toRadians(x)`, are typed as `angle`. `Math.sin` / `Math.cos` / `Math.tan` are native radian APIs and take radians directly (`Math.tan(DEGREE(59))` is tan 59°).

`cad.revolve(face, { angle })` takes radians with default `2π` and range `|angle| <= 2π`. `revolve` start-phase convention (see `docs/op-index.md` §1): θ is measured from +Y toward +Z (same convention as STEP `AXIS2_PLACEMENT_3D`'s `atan2(z,y)`), the start generatrix sits at θ=90°, and aligning a sector-gap/spoke model to that reference uses `-90°` (`-Math.PI / 2`).

Object angle fields use explicit mutually exclusive dual inputs: `angleDeg` (degrees) and `angleRad` (radians); providing both raises `E_ANGLE_UNIT_CONFLICT`, providing neither on a required field raises `E_ANGLE_MISSING`, and the old bare field name (e.g. `angle`) raises `E_ANGLE_LEGACY_FIELD`. Fields explicitly named `*Deg` remain degree inputs (the sole naming exception). Output objects may expose both the degree field and its equivalent `*Rad` field. The script, API and kernel L1 boundary units are all radians. Per-API detail: `docs/sketch-contract.md` §2.

### 15.4 Two judgments, and where they run

**Operator semantics** is enforced on the whole program AST, unconditionally: the exponent of `**` must be dimensionless, `+` / `-` must not mix a bare number with a dimensioned value (**except for the `angle` dimension**: faijs's default angle unit is the radian, which is itself dimensionless (1 rad = 1), so in `angle ± any bare expression` the bare side is read in the default angle unit and never errors — no special-casing of `Math.PI` or any identifier: `lA + Math.PI` and `lA + 10` follow the same rule; under the default radian unit reading as radians is silent; when the script declares a non-radian default angle unit with `cad.setUnits({ angle: 'degree' })`, the bare side is wrapped as `* DEGREE` like a slot (no value special-casing), and only a bare `Math.PI` expression read as the default degree angle raises the aggregated `E_DIM_BARE_NUMBER` warning, whose operator-side text is `(angle arithmetic) is read in degree by default`), and the divisor of `/` (including `/=`, `%`, `%=`) must not carry a dimension. The first two are reported as `E_DIM_MISMATCH`; the third as `E_DIM_DIVIDE_BY_UNIT` — on the `check()` path and the `execute()` path alike. In non-angle dimensions `Math.PI` gets no special treatment: `length + Math.PI` raises `E_DIM_MISMATCH` just like `length + 5`.

The division rule (updated 2026-12-18) targets a reversed conversion: script-face values are already in the base unit (mm / radian), so `x / RADIAN` no longer converts anything (`RADIAN = 1`). `Math.atan2(y, x) / RADIAN` now has angle on both sides and is a legitimate ratio; `1 / RADIAN` (bare number over angle) still raises `E_DIM_DIVIDE_BY_UNIT`. `dim / dim` is a legitimate ratio (`INCH / MM` = 25.4, `DEGREE(60) / RADIAN(1)` = π/3) and passes; a value that statically folds to `0` still passes on any slot (`0 / RADIAN`).

**Slot declarations** (`paramDims` / `spec`) need the op declarations, which the runtime hands in as `opDims` (`buildOpDims()`, cached per runtime and invalidated whenever a library is registered). Every path that parses script text passes them — `check()`, `execute()`, `append()` and `update()` — so a bare number on a declared slot is reported identically (as a warning) by dry-run validation and by execution.

When a script declares a default unit through `cad.setUnits`, a slot value whose inferred dimension is `bare` **or** unknown (`null`) is wrapped with that default unit (for example `Math.sqrt(4)` under `setUnits({ length: 'inch' })` reads as 2 inches); a bare side of `±` with a value of a declared dimension is likewise read in that default unit and wrapped with the unit constructor (for example `INCH(5)`), and is legal without warnings. Values that already carry a concrete dimension (`MM(10)`, `INCH(2)`, including the deprecated `10 * MM` compatibility spelling) are never wrapped twice; under `angle: 'degree'` a `Math.PI`-containing expression is wrapped with `DEGREE(...)` like any other bare value (no PI special-casing in the value) and reported by `E_DIM_BARE_NUMBER` (site recorded as read in `degree`), while an explicit `RADIAN(Math.PI)` is neither wrapped nor warned. Length has no `Math.PI` special case: after declaring a length default unit, bare length values (including expressions containing `Math.PI`) are silent. Rule D only rejects a confirmed bare dividend over a dimensioned divisor; an unknown-dimension dividend is allowed and normal `length / length` ratios pass. `inferDim` treats `Math.PI` / `Math.E` as bare numbers, `Math.sin/cos/tan` results as bare, `Math.abs/min/max/floor/ceil/round` preserve a common dimension across their arguments, and `Math.sqrt` returns bare for a bare input but stays unknown for a dimensioned input.

Reserved identifiers: redeclaring `MM` is rejected with a message explaining it is the built-in millimeter unit constant (use `MM(x)` instead). Browser-global names such as `top`, `self`, `parent` and `frames` are allowed when a local `const`/`let` declares them; free references to them remain rejected.

### 15.5 Old angle strictness mode removed

`setUnitStrictness` / `getUnitStrictness` / `UnitStrictness` and the old numeric heuristic (`isRadianByValue`, `looksLikePiMultiple`, `angleSlotToDegrees/ToRadians`, `radianWraps`) are deleted. Angle input is never guessed: the default is radians, and degrees are written as `DEGREE(x)`. `setUnits({ angle: 'degree' })` remains as a migration bridge: script-side bare angle arguments are wrapped with `DEGREE(...)`. `x * DEGREE` / `x * RADIAN` stay runnable as `@deprecated` compatibility forms (`DEGREE(x)` / `RADIAN(x)` are preferred); they never block execution.

## 16. `@faicad/cam` — CAM declarative-library contract (2026-11-02)

`@faicad/cam` is a faijs port of the BREP.io CAM algorithm kernel (surfacing / roughing / G-code / simulator). It plugs into the script channel as a **declarative library**: the script calls `cam.*` to declare the machine, stock and operations, execution collects them through `camBuild`, and toolpaths are generated inside the worker through the host `camGenerate` instruction (BREP handles never leave the worker; the result travels back to the main thread as plain JSON).

### 16.1 Declaration surface (script-writable)

The script uses **two-level namespace calls** (`cam.xxx(...)`), on the same level as `cad.*`; every call produces one declaration and enters the collector:

```js ignore-check
cam.machine({ name: 'Test Mill', workBounds: {x:[-60,60], y:[-60,60], z:[0,50]}, maxSpindleRPM: 24000, safeParkZ: 15 })
cam.stock({ type: 'box', size: [30,30,20], center: [0,0,10] })
let rough = cam.roughing({ target: 'part0', stepDown: 2, stepover: 1, safeHeight: 15, feedRate: 1000, plungeRate: 300, spindleRPM: 12000 })
let finish = cam.surfacing({ target: 'part0', faces: 'all', stepover: 1, rasterDirection: 'Both', safeHeight: 5 })
```

- `cam.machine / cam.stock / cam.roughing / cam.surfacing` all return a declaration object and register it; **`cam.machine(...)` / `cam.stock(...)` may be expression statements, while operation declarations must be assigned to a variable**.
- **Limitation**: the fai-script parser supports two-level namespace calls only — the three-level chain `cam.op.roughing(...)` fails at parse time ("bare expression statements not allowed" / "expected `<ns>.<op>(...)` or local function call"). The TS/JS host side keeps the `cam.op = { roughing, surfacing }` alias, so the module export shape is unchanged.
- Missing declaration fields **get no defaults** (stepover and friends stay `undefined`); the algorithm layer backstops them.
- Phase-1 scope: surfacing is ball-nose only (`normalizeCamOperationDecl` hard-throws for anything else); roughing supports flat and ball. The push-cutter / waterline / weave families are out of scope for this phase.

### 16.2 Collection and generation

- Declarations are collected at execution time by the module-level `_current` collector (`resetCamBuild()` / `takeCamBuild(): PendingCamBuild`). `take` always returns `{machine, stock, operations}` and clears the collector; when nothing was declared, machine and stock are `null` and operations is `[]`.
- Generation entry points (called by the host worker): `generateToolpathForDeclaration(op: CamOperationDecl, target: {shape}, machine: CamMachineProfile) → CamToolpathProgram`, plus `generateGcodeForCamToolpathProgram(program) → string`. The input is a plain triangle array (`trianglesFromMesh`) — no dependency on the occt/manifold kernels; the geometry source is decided statically (topology rule 1), and a failure is thrown rather than silently falling back.
- An over-dense raster (`(lineSteps+1)*(maxSampleSteps+1) > 4_000_000`) is rejected inside the algorithm: it degrades to an empty program plus warnings (the message contains "too dense") instead of throwing outward.
- Determinism: index construction, sorting and linking break ties by id/coordinate, so the same input yields the same output.

### 16.3 Host channel

The protocol shapes of `camBuild` (an execution-result field, Tier A view state) and `camGenerate` (a worker instruction, Tier B derived data) live in 3d_editor `packages/platform/src/contract.ts` / `protocol.ts` / `instruction-core.ts`; the host-side implementation and detailed design are maintained in 3d_editor, and this contract specifies only the protocol shapes above.

## 17. Up-to termination contract

`upTo` is the shared termination parameter for face- or plane-driven stop conditions. It is accepted by `cad.extrude`, `cad.drill`, `cad.pocket`, `cad.punchHole` and `cad.fai_drill`; all five resolve the same target grammar and error codes. `upTo` answers "where to stop" and stays independent of the entry-face parameter (`cad.fai_drill.face` answers "where to start"). The per-op parameter tables are the generated `docs/ops-api-inventory.md`.

### 17.1 Target grammar

- A durable topology reference: the runtime `TopoKey` returned by `cad.faceRef(shape, faceOrdinal)` (1-based ordinal) or `cad.topo(kind, shape, role)` (Shape origin + structured role); an external `ExportedTopoKey` must be resolved via `importTopoKey(exported, resolveShape)` first. Resolution looks up the journal and samples geometry on `baseFeature`, so `baseFeature` must be supplied when the target face belongs to another solid.
- `'last'` / `'first'` — the far / near end of the support body along the machining direction; `'next'` — the closest qualifying face ahead of the entry (extrude only).
- A CadQuery face selector string such as `'>Z'`, resolved on `baseFeature`; it must match exactly one face.
- `{ plane: { point, normal } }` — an explicit infinite datum plane.

`baseFeature` supplies the support body for extent and selector targets; `offset` shifts the resolved plane along its normal. `upTo` is mutually exclusive with each op's fixed-length parameter (`length` / `depth` / `height`), and `extrude.backwardUpTo` is mutually exclusive with `backwardLength` and `mode: 'backward'`. `extrude.combine: 'cut'` turns the extrusion into a cutter, requiring both `baseFeature` and `upTo` or `backwardUpTo`.

### 17.2 Geometric and engine boundary

Every target resolves to one cut plane; the tool is clipped against a half-space box before the Boolean operation, so the two sides of the plane are never swapped implicitly. `next` is an approximation: the BREP kernel has no ray-face intersection, so the closest face is chosen by projecting face centres onto the machining direction with a normal-angle filter, with no guarantee of an exact intersection on a curved surface.

BREP only — the mesh execution chain is frozen (2026-11-07). Calling `upTo` on a mesh-only shape raises an explicit error, never a partial cut. A target parallel to the machining direction, an unreachable target, an ambiguous selector and an extent target without a support body raise `E_UP_TO_PARALLEL`, `E_UP_TO_NO_INTERSECTION`, the face-selector error and `E_UP_TO_NO_BASE` respectively.

## 18. Measurement Snapshot (full measure mode)

### 18.1 Motivation

The execution result normally carries only terminal shapes (live DAG leaves); consumed shapes are gone. When an intermediate shape has been consumed by a downstream operation (e.g. `a = box(); b = a.cut(c)` — `a` is consumed), there is no way to retroactively inspect its volume, bounding box, or face count. The measurement snapshot solves this by capturing geometric measurements **at the moment each statement produces a shape**, before consumption can release the handle.

### 18.2 Types

```ts ignore-check
export type MeasureSpec = 'volume' | 'centerOfMass' | 'bbox' | 'area' | 'counts' | 'all'

export type MeasureMode = 'off' | 'named' | 'all'

export interface ShapeMeasurement {
  name: string                                    // script variable name (PartName)
  producerLine?: number                           // line number of the producing statement
  engine: 'occt' | 'manifold' | 'none'            // geometry engine source
  values: Partial<{
    volume: number
    centerOfMass: [number, number, number]
    bbox: { min: [number, number, number]; max: [number, number, number] }
    area: number
    faces: number
    edges: number
    vertices: number
  }>
  consumedAt?: number                             // line number where consumed; undefined = still a terminal
}
```

### 18.3 API

```ts ignore-check
// runtime-state.ts (exported from @faicad/faijs)
setMeasureMode(mode: MeasureMode, specs?: MeasureSpec[]): void
getMeasureMode(): MeasureMode

// node-host/execute-script.ts
executeScript(code, { measure: true })                           // all shapes, all specs
executeScript(code, { measure: { spec: ['volume', 'bbox'] } })   // subset
executeScript(code, { measure: { includeConsumed: false } })     // live terminals only
```

- `'off'` (default): no measurement; `ExecutionResult.measurements` is `undefined`. Zero overhead.
- `'all'`: snapshot every produced shape after each successful statement. The `afterStatement` hook calls `measureShape` (best-effort: BREP kernel queries for volume/COM/area/counts; mesh-level bbox from positions; failures degrade to missing values, never throw). At wrap-up, `consumedAt` is backfilled from `ConsumeTracker.getConsumedLine(name)`.
- `'named'`: reserved for future per-variable opt-in (currently equivalent to `'off'` for the script face).

`executeScript({ measure: { includeConsumed: false } })` filters the result to only shapes that are still terminals (`consumedAt === undefined`), providing a "live-only" view.

### 18.4 Constraints

- Measurement collection is **best-effort**: a failure to read a kernel value leaves that field `undefined`; it never produces `failedAt`.
- The snapshot happens at statement completion — the shape's mesh and BREP handle are both alive at that point. There is no lifecycle change (no handle retention beyond the existing consume/release rules).
- Multiple `executeScript` calls do not leak measurements between runs: the buffer is cleared at the start of each execution when measure mode is on, and `setMeasureMode('off')` is called by `executeScript` after each run.

## 19. Introspection and export enhancements (I-2/I-7/I-8)

### 19.1 `cad.volumeCenterOfMass(shape)` — volume-weighted center of mass

```ts ignore-check
cad.volumeCenterOfMass(shape: Shape): [number, number, number]
```

Returns the volume-weighted center of mass as `[x, y, z]` (array convention, consistent with `linearCenterOfMass` and bounding-box APIs). Uses the L1 contract `getCenterOfMass` — available on all BREP engines (not occt-specific). **Do not confuse with `linearCenterOfMass`** (wire/edge centroid, occt-only, incorrect for solids).

The TS/library surface `measureVolumeProps(shape)` returns `{ volume, centerOfMass: {x,y,z} }` (object form) — also exported from `@faicad/faijs/api`.

### 19.2 `cad.shapeInfo(shape)` — aggregate shape statistics

```ts ignore-check
cad.shapeInfo(shape: Shape): {
  faces: number, edges: number, vertices: number, solids: number,
  watertight: boolean,
  surfaceTypes: { plane?: number, cylinder?: number, cone?: number,
                  sphere?: number, torus?: number, bspline?: number, other?: number }
}
```

Read-only introspection: counts faces/edges/vertices/solids and enumerates surface-type distribution. Uses L1 contract `getSubShapes` + `surfaceType` — all engines. Read-only: no shape change, volume unchanged after call.

### 19.3 `cad.faceDetails(shape)` — per-face detail

```ts ignore-check
cad.faceDetails(shape: Shape): Array<{
  index: number, surfaceType: string, radius?: number,
  axis?: Vec3, location?: Vec3, area: number
}>
```

Returns per-face details (surface type, area). `radius`/`axis`/`location` are `undefined` when the engine lacks parametric surface access (degraded, not error). Uses L1 contract — all engines.

### 19.4 `cad.exportStep(shape, { schema })` — STEP schema control

```ts ignore-check
cad.exportStep(shape: Shape | CompoundShape, options?: {
  unit?: UnitName,
  schema?: 'AP214' | 'AP242',  // default: AP214 (AUTOMOTIVE_DESIGN)
  stepFastPath?: boolean       // default: false
  allowNonSolid?: boolean      // default: false
}): string
```

The `schema` option controls the STEP `FILE_SCHEMA` header. Default `AP214` (OCCT's native output). When `schema: 'AP242'` is specified, the `FILE_SCHEMA` entity is upgraded to `AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF`. PMI-driven automatic upgrade (when semantic PMI is present) takes priority over the explicit option.

`stepFastPath` opts into the direct-kernel STEP writer (default `false`, XCAF path). It applies only when the export is exactly one anonymous, uncolored, untransformed exact solid in millimetres without PMI, children, or file-header metadata; otherwise it falls back to XCAF. Fast-path output is geometrically equivalent but not guaranteed byte-identical to the XCAF path (OCCT's default PRODUCT name carries a per-call counter). The same option exists on library `ExportOptions` (`exportModel` / `exportModelSync`).

`allowNonSolid` relaxes the empty-shell guard (default `false`). Without it, an input holding no solid/shell/face throws `E_EXPORT_STEP_NO_SOLID` (e.g. an empty boolean result). With `allowNonSolid: true`, non-solid geometry (wire/edge/vertex only, e.g. a frozen Draft wire imported via `import_brep`) is written through OCCT's geometric curve set channel (`GEOMETRIC_CURVE_SET`) instead of being rejected; an input with zero exportable topology of any kind still throws `E_EXPORT_STEP_NO_SOLID` (its details include `wireCount`/`edgeCount`/`vertexCount`), while an empty assembly still throws `E_EXPORT_STEP_EMPTY`. `allowNonSolid: true` disables the direct-kernel `stepFastPath` (wire/edge handles must go through the XCAF writer) and normalizes `NEXT_ASSEMBLY_USAGE_OCCURRENCE` ids in write order so repeated exports stay deterministic (`exportStep` and `exportStepInfo` text is byte-identical). The option exists on both script-face `ExportStepOptions` and library `ExportOptions` (`exportModel` / `exportModelSync`). Re-importing that STEP yields addressable open curves — a geometric roundtrip, not a topological one (vertices come back per-edge endpoints and the reader returns edges rather than wires); non-solids still cannot feed boolean operations (they fail at the use point, per the C6 non-solid first-class rule).

**`exportStepInfo(shape, options?)` (FA-7)**: shares the single export implementation with `exportStep` and returns `{ text, bytes, members, requestedSchema?, requestedUnit, detectedSchema, warnings }`. Division of labor: `exportStep` returns only STEP text; `exportStepInfo` adds the UTF-8 byte count, assembly member names (`member.name ?? '<unnamed>'`), `detectedSchema` (`AP242`/`AP214`/`unknown`), and requested schema/unit for auditing and pre-write checks. Host gate skip returns `undefined`.

**CLI measurement switches (FA-8)**: `faijs run <file> --measure` / `--measure-all` / `--measure-spec <csv>`. `--measure` and `--measure-all` are mutually exclusive; `--measure-spec` must accompany one of them and accepts `volume,centerOfMass,bbox,area,counts,all` (`all` cannot be combined with other items). The runtime computes and fills only requested measurement fields; `--measure-all` keeps measurements of consumed variables in the snapshot, while default `--measure` omits them.
## 20. Extended interfaces and diagnostics

### 20.1 `cad.draft` neutral plane

In `cad.draft(shape, { faces, angleRad, pull, neutral? })`, `neutral` is `{ point: [x, y, z], normal?: [x, y, z] }`, the plane through `point` with normal `normal`; when `normal` is omitted it defaults to the normalized `pull`, and when `neutral` is omitted the origin XY plane applies. `angleRad` accepts one radian value or an array matching `faces`. All faces are drafted in one kernel call.

### 20.2 Oriented primitives

`cad.cylinder(radius, height, { pnt?, dir?, segments? })` and `cad.cone(bottomRadius, topRadius, height, { pnt?, dir?, segments? })` accept `dir?: [x, y, z]` (default `[0, 0, 1]`): the solid is built along +Z, rotated to `dir`, and placed with its base center at `pnt`.

### 20.3 `cad.evolution(shape)`

Returns the evolution snapshot `ShapeEvolution` of the latest feature operation: `op`, `coverage` (`'exact' | 'none'`), `records[]`, and grouped views `generated`, `modified`, `deleted`, `unchanged`, and `unattributed`. Records are derived from the Shape's `TopoJournal` identity layers: input live faces are matched to output live faces by `(origin, role)` `TopoKey`; `from` / `to` are runtime `TopoKey` arrays, `inputIndex` is the op's top-level geometry input index, `inputOrdinal` / `outputOrdinals` are 0-based face ordinals, and `inputOrdinals` carries standalone 0-based input ordinals when no persistent key exists. `coverage` is `'exact'` when the snapshot was built from journal identity layers and `'none'` when the shape has no tracking journal or the root `lastOp` has no snapshot. The snapshot is plain JSON with no session hashes; `ExecutionResult.evolution` exposes the same snapshot keyed by output name.

Optional edge-level data is derived from journal edge identity layers: `edges` groups `generated`, `modified`, `deleted`, and `unchanged` items shaped `{ input: { inputIndex, kind, inputOrdinal, hash?, ref? }, relation, targets: [{ kind, outputOrdinal, hash?, ref? }] }` with 0-based ordinals; `caps` carries `{ first, last }` 0-based result face positions when present; `spineFaces` lists `{ spineEdgePos, profileEdgePos, facePositions }` for sweep faces generated jointly by a spine/profile edge pair. Empty edge/cap groups are omitted rather than emitted as empty arrays.

`cad.evolution` projects only the root journal's `lastOp`: when the latest op wrote no `lastOp` (or produced a `noTracking` journal) the query returns `op: null`, `coverage: 'none'`, and empty `records` — never the snapshot of an earlier op. Direct (non-script) calls expose evolution only when the op creates a tracked journal (for example primitives / `extrude` bound to a top-level variable); `cad.boolean` attaches the same journal propagation as `union` / `subtract` / `intersect`.

`cad.evolutionImages(snapshot, { inputIndex?, kind, ordinals })` maps input face/edge ordinals to result topology references. Face queries return the `to` face references of `modified` and `unchanged` records only; edge queries return the target references of `edges.modified` and `edges.unchanged` only. `generated` and `deleted` are excluded, and `inputIndex` defaults to `0`.

### 20.4 Health and STEP import/export diagnostics

`cad.validateSolid(shape)` adds `face_count`, `edge_count`, `vertex_count`, `shell_count`, `open_edges`, `free_edges`, `non_manifold_edges`, and `topology`. `cad.import_step({ path, diagnose: true })` emits `W_STEP_OPEN_EDGES` when `open_edges > 0`, `W_STEP_NONMANIFOLD_EDGES` when `non_manifold_edges > 0`, and writes the topology summary to `shape.meta.metadata['faijs:stepHealth']`. `cad.import_step({ path, assembly: true })` imports via XCAF and stores member names, colors, placements, and nesting in compound `meta.metadata['faijs:assembly']` and `['faijs:assemblyMembers']`. `ShapeMeta.subshape` stores per-subshape name/color, merged key-wise by role with empty objects clearing a key. `exportStep` and `exportStepInfo` emit `W_STEP_EXPORT_FROM_MESH` when a member falls back to mesh reconstruction, and `exportStepInfo.warnings` returns the warning texts.

### 20.5 Guards, warnings and section derived fields

`cad.extrude({ upTo })` targeting a curved face (cylinder/cone/sphere/torus/B-spline, etc.) throws `E_UP_TO_NONPLANAR_TARGET` with hints toward `length`, `through`, or an explicit plane `upTo: { plane: { point, normal } }`. `cad.split` with empty tools returns the input and emits `W_SPLIT_NO_EFFECT`; when the result has no new faces and matches the input face set exactly it emits the same warning (`reason: 'no-new-faces'`). `cad.splitByPlane` takes `{ point, normal }`. `cad.sections` arc fields are `cx, cy, r, startDeg, endDeg, ccw, x1, y1, x2, y2, xm, ym, sweepDeg`. `compareStepBuffers`'s `booleanDiff.diagnostics` reports per-direction `status / volume / capRatio / surfaceArea / residualOverArea / solids / isValid / attempts` and `grade` (`OK | DIVERGENT | SLIVER_SUSPECT | DEGENERATE_SUSPECT | UNAVAILABLE | TIMEOUT`).

### 20.6 New queries, profile segment kinds and compound metrics

- `cad.booleanDiagnose(shapeA, shapeB, options?)` shares `step-compare`'s bidirectional boolean diagnosis and returns `volumeA`, `volumeB`, `aMinusB`, `bMinusA`, `sourceTolerance`, `withinTolerance`, and optional `perturbation`; input shapes are not consumed.
- `cad.stepPlacements(shape)` read-only exposes the placement fields of the `faijs:assemblyMembers` metadata written by `import_step` (`name / path / location`); `location` is a 3×4 row-major 12-element array, and missing metadata returns `[]`. Member volume, center of mass, bbox and face count are never stored in assembly metadata — query them explicitly on selected sub-shapes after import (`cad.volume` / `cad.centerOfMass` / `cad.bounds3D` / `cad.faceCount`).
- Shapes produced by `import_step`, as well as `faceDetails` and `edgeDetails` coordinates, are already in world coordinates; the placement is baked into the kernel handle at import time, so never multiply `stepPlacements`' `location` onto them again. The canonical names are `cad.import_step` and `cad.exportStep` (a historical naming asymmetry).
- `cad.profile`'s `contours` accept `line / arc / circle / ellipse / hyperbola / parabola / spline`, with `threePointArc`, `centerAngleArc`, and `centerStartEndArc({ fit: 'endpoints' })` available for arcs; `spline` `first` / `last` are trim parameters. `cad.loft` supports `as: 'solid' | 'surface'`.
- `compareStepBuffers` defaults to `pairingStrategy: 'fingerprint'` (or `'com' | 'index'`); reports include `engineVersion` and `compareOptions`, and `booleanDiff.diagnostics` adds `residualBbox` / `suspectCause` plus source tolerance summaries. `suspectCause` is diagnostic explanation only and never changes `equivalent`. `bboxPrecision: 'precise' | 'loose'` (default `'precise'`; `'loose'` uses OCCT's fast conservative `BRepBndLib::Add` box) switches every bbox measurement in the comparison to one precision; invalid values throw `E_COMPARE_BAD_BBOX_PRECISION` before any kernel work. `topologyShapeMatch: 'off' | 'report' | 'gate'` (default `'off'`) computes `result.topologyShape` (`TopologyShapeMatchResult`, `algorithm: 'brep-incidence-wl-v1'`) in `report`/`gate` modes; `report` never changes `equivalent`/`failedChecks`, while `gate` adds `'topologyShape'` to `failedChecks` when `match === false` (unaffected by boolean bbox bypass); invalid values throw `E_COMPARE_BAD_TOPOLOGY_SHAPE_MATCH`. `match === true` is a strong necessary-condition filter for topology isomorphism (1-WL color multisets on the face-edge incidence graph), not a proof of isomorphism; `match === false` proves the structures differ. CLI `compare` exposes `--bbox-precision <precise|loose>` and `--topology-shape-match <off|report|gate>`.
- `cad.compound({ members, dedupe? })` defaults to occurrence-count metrics; with `dedupe: false`, literal repeated top-level handles are materialized into independent TShapes (`faceDetails` therefore sees repeated faces), while `dedupe: true` deduplicates by `kernel.isSame` and keeps the unique-TShape view. `cad.fillet` supports `edges: 'all'`.
- Pure-text geometry extraction `analyzeStepGeometry(input, { world: true })` and `applyStepWorldTransforms(input, report)` move the per-face report into world coordinates from STEP `ITEM_DEFINED_TRANSFORMATION` / assembly relations; `faijs-step/scripts/analyze_geom.mjs --world` reuses this core implementation.

### 20.7 Surface UV mapping ops (`edgeOn`, `wireOn`, `faceOn`)

`cad.edgeOn(hostFace, edges, opts?)`, `cad.wireOn(hostFace, wires, opts?)`, and `cad.faceOn(host, faces, opts?)` map input curves/wires/faces onto a host surface by reading each input curve point's `(x, y)` directly as surface `(u, v)` (no spatial projection; `z` is ignored). Hosts must resolve to exactly one face; multi-face solids without an explicit single face throw a host-face-count error instead of picking the first face. Shape input is interpolated natively in the host UV domain through `interpolateUVCurveOnSurface` into p-curve edges (the old 3D sample interpolation fallback is gone). The ops are OCCT-only (`kernel: 'occt'`), use `raw.curveIsClosed` for periodic/closed handling (periodic U surfaces unwrap across the seam), reject collapsed edges with `E_EDGE_ON_DEGENERATE` (including kernel-degenerate edges reported by `isDegenerate`), and return a single Face/Edge/Wire shape for one input or a Compound for multiple inputs. `wireOn` fixes wires onto the host face via ShapeFix; `faceOn` recursively unfolds a Face or a compound of Faces (nested compounds included, direct children only) into faces, adds inner wires as holes, and orients each resulting face to the host normal at the face UV centre; non-Face / mixed solid compounds throw `E_FACEON_INPUT_NOT_FACE`.

`opts` accepts `{ tol?, samples?, strictTolerance?, periodic?, adaptive?, maxSamples? }` (`UvPoint = readonly [number, number]` is exported). `tol` (default `1e-6`) is the posterior 3D deviation threshold; `samples` (positive integer, default `20`) is the parameter interval count (initial root interval count under `adaptive`); `strictTolerance: true` throws `E_WIREON_TOLERANCE_EXCEEDED`, otherwise `W_WIREON_TOLERANCE_EXCEEDED` is emitted with structured precision details. `periodic`/`adaptive` must be booleans (`E_WIREON_BAD_PERIODIC` / `E_WIREON_BAD_ADAPTIVE`); `maxSamples` (positive integer, default `Math.max(4096, samples * 256)`) bounds adaptive leaf intervals and must be `>= 3` when `adaptive: true` (`E_WIREON_BAD_SAMPLES`). Posterior measurement records 7 fields including `unmeasuredCount`: sample points where `projectPointOnEdge` throws are counted instead of treated as zero error, and `unmeasuredCount > 0` always sets `toleranceExceeded: true` (message appends `N sample point(s) failed projection`). `edgeOn` additionally accepts a UV point list `[[u, v], ...]` (at least 2 finite points; adjacent points must stay `>= 1e-7` apart; `periodic: true` needs `>= 3` points without repeating the first, interpolated periodically; malformed lists throw `E_EDGEON_BAD_UV_POINTS`, `adaptive: true` throws `E_WIREON_BAD_ADAPTIVE`). Public op non-finite numbers are rejected first by the define-op `findNonFinite` gate (`E_ARGS_NOT_FINITE`). `adaptive: true` (Shape input) splits leaves whose three interior probes (`0.25/0.5/0.75`) exceed `0.5 * tol`, stops at the `maxSamples` cap taking the current-round candidate, and the final result is always re-checked by full posterior measurement (`effectiveSamples` equals the selected candidate's interval count; `2 <= effectiveSamples <= maxSamples`, or `3 <= effectiveSamples <= maxSamples` for closed periodic edges). The nesting of leaf grids is deterministic, but global cubic interpolation plus UV dedup means `effectiveSamples` is not guaranteed to be monotonic across `tol` levels.

`cad.faceOnSurface(..., { adaptivePcurve: true })` re-projects input 3D wire edges through host UV with adaptive interval refinement (starting from 64 leaves, capped at 16384, no dependency on input native p-curves) instead of native p-curve fixing. `faceOnSurface` option validation rejects unknown keys, non-boolean `adaptivePcurve`, and explicit `pcurveMode: 'native'` combined with `adaptivePcurve: true` (`E_FACEONSURFACE_BAD_OPTIONS`). With `adaptivePcurve: true` the `fitTol` guard uses `tol` directly (no `1e-4` floor), projection failures or independent review (probe positions `0.13/0.37/0.89`, strictly off the refinement grid) deviations above `tol` are wrapped as `E_FACEONSURFACE_BUILD_FAILED` with `maxDeviation`/`tol` in the reason, and there is no silent fallback to native fixing or `W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK`. With `adaptivePcurve: false` the existing default behavior (including `Math.max(tol, 1e-4)` and `pcurveMode: 'project'` fallback warning) is unchanged.

### 20.8 API usability contracts

- `cad.box({ from, to, segments? })` builds the axis-aligned box between two diagonally opposite corners; mixing it with `(width, depth, height, options)` raises `E_ARGS_FORM`, and `from[i] > to[i]` raises `E_BOX_INVERTED_BOUNDS`. `cad.cylinder(radius, { from, to, segments? })` derives `dir` and `height` from the axis endpoints; coincident endpoints raise `E_CYLINDER_ZERO_AXIS`, and mixing it with `(radius, height, options)` raises `E_ARGS_FORM`. The positional forms stay unchanged; `pnt` remains the minimum corner (box) or base centre (cylinder).
- `primitive.segments` is the preview/display mesh angular subdivision only; it does not change STEP export or exact BREP geometry. STL density is controlled by `--linear-deflection <mm>` and `--angular-deflection <rad>` on CLI `run` (forwarded to runtime `tessellation`), or by global `configureTessellation` for hosts.
- `cad.extrude` accepts `upToOffset` as the semantic alias of `offset`. Both only shift an `upTo` / `backwardUpTo` truncation plane; without either target they emit `W_EXTRUDE_ORPHAN_OFFSET` (the sketch start plane is not moved — use `profile.planeOffset`, `both: true`, or `alignTo`). Unknown non-undefined option keys raise `E_EXTRUDE_UNKNOWN_OPTION`, with a did-you-mean hint such as `amount` → `length`.
- `cad.profile` validates segment fields during `check` for statically resolvable contours and reports missing required fields and unsupported fields separately. `close: true` bridges gaps only up to `closeMaxGap` (mm, default `0.001`); a larger gap raises `E_PROFILE_OPEN`. `snapTolerance` also snaps two parametric arcs at a joint within its budget (residual <= `1e-7 mm`). Reversed adjacent segments are called out in the open-wire diagnostic, and any self-intersecting or overlapping closed contour raises `E_PROFILE_SELF_INTERSECT` with the segment indices and crossing point.
- Profile `segments` arrays may be produced by pure-expression `.map(...)` or top-level pure-data helper functions; block-body arrows and `cad.*` calls inside arrows are rejected. `cad.segLine(...)` and `cad.slotSegments(x1, y1, x2, y2, r)` return plain, non-consuming segment data (the latter a closed CCW four-segment slot with two tangent lines and two `threePointArc` caps). Arc selection cheat sheet: known centre + radius + angles → `centerAngleArc`; centre + signed sweep → `centerSweepArc`; two endpoints + centre + direction → `centerStartEndArc` with `ccw`/`direction`; two endpoints + radius + side → `radiusArc`; three points → `threePointArc`.
- `measurementRoster` keeps the `W=` slot position and now means watertight closure (every non-degenerate edge has two incident faces), appending `/BV=ok|no` for full `BRepCheck` validity; `W=ok` with `BV=no` is accompanied by a readable note. Boolean tool compounds are unpacked into individual solid tools (non-solid members raise a clear tool error), inline nested ops receive deterministic anonymous lineage names, `cone(r, r, h)` normalises to a cylinder, and `cone(0, 0, h)` raises `E_PRIMITIVE_DEGENERATE`.
- CLI `check` prints `callees` from the complete call list (nested `profile`/`extrude` included) and adds non-blocking `hints` when an `extrude` followed by a centring `alignTo` can be replaced by `both: true`. CLI `run` folds the implicit-hidden 2D message into one `info:` line by default and expands it with `--verbose`. `W_BOOLEAN_MULTI_SOLID` messages are English ASCII and do not duplicate the `boolean` op label.

### 20.9 Kernel-handle display mode (`displayMeshMode: 'handle'`)

- `createRuntime(ports, libs, { displayMeshMode })` and `new CadRuntime(..., { displayMeshMode })` accept `'arrays'` (default, legacy JS typed arrays) or `'handle'`. `'handle'` requires `HostPorts.kernelHandles` with a display `meshTransport` (`'native-buffer' | 'wasm-memory-view' | 'chunk'`) and a port whose `supportsBrepEngine(kernel)` is true for the active BREP engine; otherwise construction (and the pre-execution recheck after engine resolution) throws `E_HANDLE_DISPLAY_UNAVAILABLE`. The mode lives on the runtime execution context, never in a global setter.
- Handle-mode BREP ops never tessellate in JS: `solidToShape`, primitive builds, `fromHandle` and define-op wrappers return a shape shell with zero-length `HANDLE_EMPTY_POSITIONS` / `HANDLE_EMPTY_INDICES` and an internal `BREP_HANDLE_TESS` descriptor `{ solid, linearDeflection, angularDeflection, primitiveOp? }`. `execute` / `append` / `update` materialize only visible terminals (including compound visible leaves) inside the execution lock through a private unlocked path: `port.shapeHandleOf(solid)` (real generation, never a fabricated `0`) → `port.meshShapeHandle` → `shape.mesh` + `MeshInfo.contentKey`; `port.meshFaceRanges` supplies `faceRanges`. A materialization failure rolls back atomically: every handle created in the attempt is released and the previous shapes stay intact.
- Hidden terminals and non-terminal intermediates are materialized on demand with `await runtime.ensureDisplayMesh(partName)`. Sync getters (`getCachedOutput`, `getLiveOutput`) throw `E_DISPLAY_MESH_NOT_RESOLVED` for an unresolved handle shell; `statementCache` entries expose `displayResolved` and only use the real `contentKey` once resolved (unresolved entries use a temporary `direct:unresolved:` key that bypasses content reuse).
- Legacy entry points are explicit mode errors in handle mode: `retessellate()` throws `E_DISPLAY_MESH_MODE`, `meshHandle()` throws `E_DISPLAY_MESH_MODE`; use `retessellateHandles()` (new mesh handle first, then release old topology, then old mesh) or `ensureDisplayMesh()`.
- Three distinct topology notions: (1) `PartTopology` (the legacy table built from JS mesh arrays) is never built in handle mode regardless of `topology: 'auto' | 'brep'`; `ExecutionResult.topologyStatus[part]` reports `'not-built' | 'display-layout-only' | 'ready' | 'unsupported'` (`'ready'` only after an explicit host `setTopology`); (2) the native display topology layout (`ensureDisplayTopology`, `getDisplayTopologyHandle`) is a buffer bound to `(mesh.id, mesh.generation)`, not a persistent identity — building is requested with source `'faijs:display-topology'`, deflection `max(bboxDiagonal * 0.001, 0.01)`, and stale layouts are released with `E_DISPLAY_TOPOLOGY_STALE`; mesh replacement releases the old layout before the old mesh and bumps `topologyRevision`; (3) the crosswalk (`DisplayCrosswalk`, `runtime.getDisplayCrosswalk(shape)`, `resolveDisplayFaceHit(shape, hit)`) maps display face groups back to BREP faces (`faceIndex1`, `faceHash`, `brepHandle`) for the current mesh generation only.
- `KernelMeshHandlePort` also declares `supportedModelFormats` (`'step' | 'stp' | 'brep'`). Handle-mode `cad.load`, `cad.import_step` and `cad.import_brep` share one port transport (`assets.resolveModelSource` → `importModel`), reject other formats with `E_IMPORT_FORMAT_UNSUPPORTED` (`import_brep` accepts asset-backed sources only; a `.stpz` archive is decompressed by the host and passed as `format: 'step'`), and build shapes with the same descriptor shells.

## 21. Topology journal and structured roles

`Shape` snapshots may carry an internal `TopoJournal` ledger. Runtime topology keys are structured objects `{ kind: 'face' | 'edge' | 'vertex', origin: FeatureOrigin, role: Role }`; `TopoRef` is an alias of `TopoKey`; `FeatureOrigin = Shape`, the Shape object produced by evaluating a script Shape variable, and the top-level `origin` of public query results is anchored to the current queried Shape (internal bucket and nested origin rules in §11.1), with no string origin, wrapper or explicit `originKey` at runtime. `Role` is one of `named`, `indexed`, `instance`, `adjacent`, `xsect`, `incident`, `fillet-face`, `fillet-rim`; `roleIndexKey`, `normalizeRole` and the named constructors live in `@faicad/faijs/topology/journal`. Runtime APIs (`cad.topo`, `resolveTopoKey`, `fillet.edges`) accept Shape origins and structured `Role` objects only; string origins are rejected with `E_TOPO_ORIGIN_INVALID` (`sN` with `E_TOPO_ORIGIN_LEGACY`), string roles with `E_TOPO_ROLE_INVALID`. External JSON uses the flat `ExportedTopoKey` shape `{ kind, origin: string, role: string }`; the sole boundary conversions are `exportTopoKey(runtime)` and `importTopoKey(exported, resolveShape)`, with script equivalents `cad.exportTopoKey(ref)` and `cad.importTopoKey(exported)`.

Standard script and export-boundary usage:

```js
let part0 = cad.box(MM(30), MM(40), MM(50))
let e = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
let part1 = cad.fillet(part0, { edges: [e], radius: MM(2) })
let exported = cad.exportTopoKey(e)
// exported = { kind: 'edge', origin: 'part0', role: '{"type":"adjacent","faces":[...]}' }
let restored = cad.importTopoKey(exported) // restored.origin === part0
```

- Runtime `origin` can only be a Shape object; `cad.topo('edge', part0, role)` passes the Shape variable directly. `ExportedTopoKey.origin` is a valid JS variable name; `var:`, `stmt:`, `fcstd:`, arbitrary keys, empty strings and non-identifiers raise `E_TOPO_ORIGIN_INVALID`, bare `sN` raises `E_TOPO_ORIGIN_LEGACY`, and any `originKey` argument raises `E_TOPO_ORIGIN_INVALID`.
- Anonymous or unsupported shapes are `no-tracking`; resolving against them raises `E_TOPO_NO_ROLE_TABLE` with a message containing `no-tracking`. Exporting a Shape without a registered export name raises `E_TOPO_ORIGIN_UNBOUND`, importing a name that cannot resolve to the canonical Shape raises `E_TOPO_ORIGIN_UNRESOLVED`, multiple export names on one Shape raise `E_TOPO_ORIGIN_AMBIGUOUS`, and rebinding a variable name to a different Shape raises `E_TOPO_ORIGIN_REBIND`. The sole exception is a same-name derived write-back: the RHS op writes back to the same variable (first shape argument or member receiver, including bare-call write-back) and the new journal derives from the previous journal. Derivation is checked solely by journal birth ancestry across tracked and `noTracking` journals alike: a `noTracking` shape (for example a bare library part) may start a derived chain, and a derived `noTracking` result (for example non-uniform scale) may replace its previous Shape; `define-op` finalization records input ancestry on `noTracking` output journals so later write-backs remain derivable. Commit validates first, then releases the old Shape's export name, re-anchors the new journal (outer buckets and nested `Role` origins) from the old Shape to the new Shape, and binds the new Shape. One name maps to one Shape at any moment; no historical aliases or name chains exist.
- `TopoErrorCode` includes `E_TOPO_UNKNOWN_KIND`, `E_TOPO_ORIGIN_LEGACY`, `E_TOPO_ORIGIN_REBIND`, `E_TOPO_ORIGIN_INVALID`, `E_TOPO_ORIGIN_UNBOUND`, `E_TOPO_ORIGIN_AMBIGUOUS`, `E_TOPO_ORIGIN_UNRESOLVED` and `E_TOPO_ROLE_INVALID`. Static diagnostics include `E_TOPO_ORIGIN_REBIND` (same-name reassignment whose RHS is an op call but whose write-back target — a non-namespace member-call receiver variable, or the first shape argument — is not that variable; non-op-call RHS still raises `E_STATEMENT` first) and `E_ORIGIN_MULTI_BIND` (S2: a second persistent shape binding point with the same name in one lexical scope, reported with both source lines; `lang/origin-rules.ts` has zero topology imports and runs after parse-time redeclaration and same-name rebind checks so `E_CONTROL_FLOW` / `E_STATEMENT` / `E_REFERENCE` / `E_VAR_REDECLARED` keep their priority; cross-function same-named locals are not rejected statically and are guarded at runtime by `E_TOPO_ORIGIN_REBIND`).
- `hasRoleSupport(opKind, kind, role, engineId)` is the runtime gate: `createBirthJournal` and `propagateJournal` only emit roles accepted by the capability table (`smlib` false by default, OCCT authoritative only); unsupported or channel-unavailable paths attach an explicit `noTracking` journal to every returned Shape. Inheriting ops (translate/rotate/scale/clone/copy/mirror/fillet/chamfer/shell/…) keep the source lineage's Shape object origin; no explicit key rebasing exists.
- `renameOriginInSource` renames variable bindings using an AST scope walk; `renameOriginInExportedRefs` only rewrites exported `ExportedTopoKey` reference lists including nested Role origin strings. Runtime references hold Shape object identity, so renaming requires no runtime reference rewrite.
- `cad.faceRef(shape, faceOrdinal)` and `cad.edgeRef(shape, edgeOrdinal)` (1-based ordinals) return a runtime `TopoKey` (`role` is a structured `Role`, never a string) and never carry `hint` or `faces`. They raise `E_TOPO_MESH_UNSUPPORTED` on non-BREP shapes, `E_TOPO_NO_ROLE_TABLE` when the shape has no tracking journal (no legacy name-table or `{ faces, hint }` fallback — the message contains `no-tracking`), `E_TOPO_NOT_FOUND` for an out-of-range or unowned ordinal, and `E_TOPO_AMBIGUOUS` when the ordinal belongs to a `split` entry (an entry whose `ordinals` has multiple values). Both `resolveTopoRef` and `resolveTopoKey` accept runtime `TopoKey` only (never `ExportedTopoKey`, string origin or string role — callers cross the JSON boundary via `importTopoKey(exported, resolveShape)` first). Consumers that accept a durable `TopoKey` in `upTo` (`extrude`, `drill`/`pocket`/`punchHole`/`fai_drill`), `shell.openFaces`, `draft.faces` and `fai_drill.face` look up geometry on `baseFeature` (or the host face for `fai_drill.face`) at execution time.
- Edge slots of `fillet`/`chamfer` accept runtime `TopoKey` (Shape origin + structured role), selector strings, `Selection`, Edge `Shape` and `'all'`; an external `ExportedTopoKey` must be converted via `importTopoKey(exported, resolveShape)` first. Legacy `{ kind: 'edge', faces: [...] }` entries, string origins and string roles are rejected with `E_FILLET_BAD_EDGE_REF` / `E_CHAMFER_BAD_EDGE_REF` / `E_TOPO_ROLE_INVALID`. A `TopoKey` whose `kind` is not `'edge'` raises the same op parameter error (not `E_TOPO_UNKNOWN_KIND`, which is reserved for an invalid `kind` literal).
- `ROLE_KIND_MATRIX` fixes the 8x3 compatibility matrix: `named`/`indexed`/`instance` for all three kinds; `adjacent` only for edge (exactly 2 distinct faces) and vertex (at least 3 distinct faces); `xsect`/`fillet-rim` only for edge; `fillet-face` only for face; `incident` only for vertex (at least 2 distinct edges). Disallowed pairs raise `E_TOPO_ROLE_INVALID`.
- `TopoJournal.lastOp` is typed as `JournalLastOp` (`{ readonly op: string; readonly snapshot?: ShapeEvolution }`) and is root-owned. Naming rows (`PartNaming.faceNaming` / `edgeNaming` / `vertexNaming`) carry `topoKey: TopoKey | null` plus their hint (`FaceHint` / `EdgeHint` / `VertexHint`); `PartNaming.vertexNaming` is always present (possibly empty); `captureTopoRef(row)` returns `row.topoKey` or throws `E_TOPO_NOT_FOUND` on `null`.
- Journal coverage on OCCT (R0/R1): birth journals are created for the primitives `box`, `cylinder`, `cone`, `sphere`, `wedge`, `torus`, `ellipsoid`, for `extrude`/`pad` and `revolve`; transforms, booleans (`cad.boolean` included, same journal propagation as `union`/`subtract`/`intersect`), `fillet`/`chamfer`, `shell` (open, closed and outward) and `fai_drill` (simple/tapped holes) propagate journals. `loft`, `sweep`, `linearPattern`, `circularPattern`, `gridPattern`, `rectangularPattern`, `mirrorJoin`, boolean `unify: true`, and imported/reconstructed shapes (`import_step`, `import_brep`, `cad.load`, `fromMesh`) attach an explicit empty `noTracking` journal (no `lastOp`, no parent, no tombstones) instead of fabricated ordinal/instance roles; `faceRef`/`edgeRef`/`resolveTopoKey` on them raise `E_TOPO_NO_ROLE_TABLE`. Any `propagateJournal` whose history/hash channel is unavailable, truncated or inconsistent likewise degrades the whole output into that explicit empty `noTracking` journal. `holeType: 'screw'` and ops whose history mapping is not wired yet (`drill`, `pocket`, `punchHole`, `offset`, `splitByPlane`, `draft`, `boss`, etc.) remain untracked and raise `E_TOPO_NO_ROLE_TABLE`.
- `migrateLegacyRefs(refs, sourceAtCapture, options?)` in `@faicad/faijs/topology/naming` is an explicit offline migration helper, never called by `resolveTopoKey` / `resolveTopoRef` / `resolveTopoArgs`. Only unambiguous legacy role strings are converted (`'top'` → `namedRole('top')`, `'wall:3'` → `indexedRole('wall', 3)`); an `sN` origin is resolved to a variable name only when `sourceAtCapture` parses and line `N` is a single left-hand binding statement (`let/const/var x = ...` or `x = <op>`), then mapped to the current Shape object through the import-boundary `resolveShape`; unresolved `sN`, arbitrary keys and anonymous statements go to `unmigrated` (input indices) and never produce a runtime string origin. Missing/edited source, unmatched roles, legacy `{ faces }` entries and unmapped PartName origins are likewise returned in `unmigrated`; explicit `partNameToOrigin` (`Map<string, Shape>`) / `roleMap` options cover mappings that need context. `isTopoRef` / `originOf` / `resolveTopoArgs` recognize runtime durable `TopoKey` objects only (`kind` in `face`/`edge`/`vertex`, Shape object `origin`, structured `role` object); legacy `{ faces }` / `{ between }` objects, string origins and string roles are not topology keys.
- The view bridge is internal (`topology/journal/view-bridge.ts`): `topoKeyToReferenceId` and `referenceIdToTopoKey` validate the issuing Shape snapshot token and `occurrenceId` (records hold a WeakRef to the Shape and a bounded LRU), so stale `ReferenceId`s after recomputation return `undefined`. The bridge never synthesizes `ReferenceId` strings: display IDs must be bound via `registerShapeDisplayRows` or `registerSelectorRuntimeDisplayRows` from faijs's `SelectorRuntime` display-row maps (`faceReferenceByRowIndex` / `edgeReferenceByRowIndex` / `vertexReferenceByRowIndex`, keyed by 0-based ordinal); an unbound key returns `undefined`. Production pickup is exposed on `CadRuntime`: `resolvePickedReference(partName, refId, occurrenceId?)` maps a picked display `ReferenceId` to its runtime `TopoKey`; `resolvePickToReference(partName, occurrenceId, key)` maps a runtime `TopoKey` back to its display `ReferenceId`; `resolvePickedFaceHit(partName, hit, occurrenceId?)` maps a renderer face-group hit through `DisplayCrosswalk` to the BREP face ordinal and validates it against the same journal ordinal; all return `undefined` for stale, split, untracked or unmapped input. The runtime lazily caches a prepared `SelectorRuntime` per Shape snapshot, registers its display rows, and seeds bridge records on demand. `handleViewBridgeRpc(request)` is the pure-data cross-worker endpoint accepting `{ op: 'referenceIdToTopoKey', partKey, refId, occurrenceId? }` or `{ op: 'topoKeyToReferenceId', partKey, occurrenceId, key: ExportedTopoKey }` (never Shape/journal/handle objects) and returning `{ ok: true, result }` (`ExportedTopoKey` / `ReferenceId` / `null`) or `{ ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message }`; the receiver calls `importTopoKey(dto, resolveShape)` to recover the runtime `TopoKey`. `cad.evolution` remains the public evolution entry point, with `cad.history` kept as a runtime alias only.
