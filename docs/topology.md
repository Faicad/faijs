# faijs topology architecture and usage guide

English | [中文](topology.zh.md)

> Current-state reference for faijs topology: current-state semantic selection, snapshot-bound entity references (`EntityRef`), lineage-based retention and evolution, the script and host APIs built on them, and the error codes each entry raises. Topology is a BREP-only capability: `cad_mesh` shapes carry no topology identity.

## 1. Design goals and invariants

Faijs answers three separate questions: how an entity is found on the current Shape, how a script keeps a reference to one entity, and how a kept reference reaches a derived Shape. Current-state selection, entity references, and lineage are three independent layers.

- **Current-state selection.** A selector is a pure query over one Shape snapshot and its entity geometry. `top` means the current planar face whose outward normal points along `+Z`; rotating the model changes which face is `top`. Selectors never read construction history.
- **Entity references are snapshot-bound.** A selection yields an `EntityRef { shape, kind, ordinal }` bound to one immutable Shape snapshot. A script keeps an entity by storing the reference in a variable; variables are the only retention mechanism inside one run.
- **Lineage serves retention only.** When a reference from an earlier Shape is applied to a derived Shape, `resolveEntity` walks the per-step `EvolutionEdge` maps that each op captured from kernel history when it produced the derived Shape. Unrelated targets, ambiguous derivation paths, deleted or split entities, and missing history all fail with coded errors.
- **Persistence uses selectors.** Cross-run references store `SelectorSpec { kind, selector }` and are re-evaluated on the target Shape with `cad.select`. `EntityRef`, `Selection`, `ordinal`, and `EntityLocatorDTO` are never persisted.
- **Exact resolution only.** Resolution has no geometric scoring, ordinal guessing, or proximity fallback; every failure is explicit and coded.
- **BREP only.** Only BREP shapes carry entity references, lineage, and topology rows. Mesh shapes are rejected at every topology entry with `E_TOPO_MESH_UNSUPPORTED`.
- **One ordinal coordinate.** Selection, `EntityRef`, evolution maps, naming rows, and display rows all use the same 0-based owner ordinal. The display `faceIndex1 = ordinal + 1` conversion happens once, at the `DisplayCrosswalk` boundary.
- **One display mesh.** A BREP part is tessellated once per execution, and topology rows are built from that same tessellation so topology numbering and display picking stay one-to-one; violation fails fast with `E_TOPO_FACE_MESH_MISMATCH`.

Hard invariants:

- **I1 — Selection never reads history.** A selector receives only the current Shape and its candidate entities and returns references on that Shape; the same selector on the same Shape is deterministic.
- **I2 — Snapshots are immutable.** Any op that produces new geometry returns a new `Shape` object. The BREP handle of a `Shape` is written once at creation (`attachBrep`) and is never rewritten to point at another BREP entity; ordinal enumeration on a live Shape is stable.
- **I3 — Identity is snapshot plus ordinal.** Two `EntityRef` values are equal when `shape === other.shape && kind === other.kind && ordinal === other.ordinal`. `ordinal` is the 0-based index into `kernel.getSubShapes(brepOf(shape), kind)` on the owner Shape; it is never serialized and never a cross-kernel contract.
- **I4 — Single enumeration order.** Selectors, `EntityRef`, evolution maps, naming rows, and display rows share the 0-based owner ordinal; `SelectorRuntime` row maps are keyed by that ordinal.
- **I5 — No geometric fallback.** Failed resolution throws a coded error. Evolution capture may verify unchanged survivors with `kernel.isSame` (hash buckets are only a prefilter), but never treats `hashCode` equality alone as identity.
- **I6 — History only serves retention.** Evolution data never participates in selector evaluation; it is consulted only when a kept entity from an earlier Shape is used on a derived Shape.
- **I7 — BREP only.** Topology queries, relations, `created`, `evolution`, and evolution resolution reject non-BREP Shapes with `E_TOPO_MESH_UNSUPPORTED`. `smlib` handles may legitimately be `0`, so handle existence checks always compare with `!== undefined`.
- **I8 — Face mesh consistency.** BREP face ordinal and display mesh face group are one-to-one; out-of-range face rows or inconsistent crosswalk data raise `E_TOPO_FACE_MESH_MISMATCH`.

## 2. Architecture at a glance

```mermaid
flowchart LR
  Q["Script queries: faces, edges, vertices, face, edge, vertex, select"] --> S["Current-state selector evaluation"]
  S --> R["EntityRef: shape, kind, ordinal"]
  R --> V["Script variable holds the EntityRef"]
  R --> E["resolveEntity on a derived Shape"]
  E --> L["ShapeLineage WeakMap on output Shape"]
  L --> C["EvolutionEdge kindMaps captured at op finalize"]
  C --> K["Kernel WithHistory raw data"]
  R --> H["Host view bridge: ReferenceId and EntityRef"]
  H --> D["SelectorRuntime display row tables"]
  N["ExecutionResult.naming hint rows"] --> H
  P["SelectorSpec persistence"] --> Q
```

| Layer | Modules | Responsibility |
|---|---|---|
| Entity model | `topology/entity/types.ts`, `errors.ts`, `ref.ts`, `index.ts` | `EntityKind`, `EntityRef`, `EntityLocatorDTO`, `SelectorSpec`, `TopoErrorCode`, `topoError`/`throwTopoError`, `entityRefOf`, `isEntityRef`, `sameEntityRef`, `isEntityKind`, `subHandlesOf`, `entityRefHandle`, `handlesToOwnerOrdinals`, and the re-exported `resolveEntity` |
| Current-state selection | `topology/selection/index.ts`, `api/cadquery-selectors/*` | Selector grammar, prediction predicates, named views (Z-up), cluster evaluation, and `evaluateSelectorOrdinals` returning sorted 0-based owner ordinals plus step trace |
| Script APIs | `api/entity.ts`, `api/selection.ts`, `api/selection-shape.ts`, `api/selection-geometry.ts`, `api/explain-selector.ts`, `api/evolution.ts` | `cad.face/edge/vertex`, `cad.faces/edges/vertices`, `cad.select`, `cad.sharedEdge/sharedEdges`, `cad.created`, `cad.evolution`, `Selection` class, `cad.explainSelector`, `cad.explainSelection`, `cad.selectionGeometry` |
| Op entity slots | `api/internal/resolve-entity-inputs.ts` | Unified `EntityInput` parser and `EntitySlotSpec` options used by modeling ops (`fillet`, `chamfer`, `shell`, `draft`, `sketchOnFace`, `punchHole`, `faceFrame`, `upTo`, `fai_drill`) |
| Evolution and retention | `topology/evolution/types.ts`, `lineage.ts`, `capture.ts`, `resolve.ts`, `capability.ts`, `index.ts`, `define-op.ts`, `brep/face-evolution.ts`, `brep/subshape-evolution.ts` | Per-op capture frame, raw `BrepEvolutionData` delivery via `recordRawHistory`, `byInput`/`generated` decoding, WeakMap lineage storage, capability table, `resolveEntity`, `evolutionOf` |
| Naming rows | `topology/naming/types.ts`, `geom-hint.ts`, `build-naming.ts`, `index.ts` | Hint-only `ExecutionResult.naming` rows indexed by 0-based ordinal |
| Host view bridge | `topology/view-bridge.ts`, `topology/display-crosswalk.ts`, `topology/build-face-ids.ts`, `cad-runtime/runtime.ts` | `ReferenceId` and face-group hits mapped to and from `EntityRef` for the current Shape snapshot only; cross-worker pure DTO RPC |
| Display tables | `topology/build-selector-runtime.ts`, `build-vertex-adjacency.ts` | `SelectorRuntime` row-index `ReferenceId` tables registered into the view bridge |

One modeling step flows through the system as follows.

1. A modeling op runs inside its `defineOp` capture frame; BREP input Shapes are collected from the normalized call arguments and pushed with the op name.
2. Op implementations that use kernel `*WithHistory` helpers deliver raw `BrepEvolutionData` and ordered `trackedInputs` through `recordRawHistory`; geometry execution is never repeated for capture.
3. At finalize, `defineOp` writes a `ShapeLineage` via WeakMap for every BREP output Shape: zero-input outputs enumerate `generated` for all kinds, outputs with inputs get one `EvolutionEdge` per input slot with decoded `kindMaps`.
4. Scripts obtain an `EntityRef` from `cad.face/edge/vertex`, `cad.faces/edges/vertices(...).unique()`, or `cad.sharedEdge`, and may store it in a variable. Positional extraction (`.first()`/`.nth()`/`.items()`) is an OCCT-only option and must be explicitly declared as `{ kernel: 'occt' }`.
5. When that reference is passed to an op whose target Shape is a derived Shape, the unified slot parser calls `resolveEntity(ref, targetShape, kind)`, walking the unique lineage path and applying each step's map.
6. Hosts read hint-only `ExecutionResult.naming` rows, convert picks through the view bridge, and use `cad.created` / `cad.evolution` for diagnostics.

## 3. Data model

### 3.1 EntityRef, SelectorSpec, and EntityLocatorDTO

```ts
import type { Shape } from '@faicad/faijs/shape/types'

type EntityKind = 'face' | 'edge' | 'vertex'

interface EntityRef {
  readonly shape: Shape       // the immutable Shape snapshot this reference is bound to
  readonly kind: EntityKind
  readonly ordinal: number    // 0-based index into getSubShapes(brepOf(shape), kind)
}

interface SelectorSpec {
  readonly kind: EntityKind
  readonly selector: string   // selector expression; '' = all entities of the kind; never carries kernel options
}

interface EntityLocatorDTO {
  readonly partKey: string
  readonly kind: EntityKind
  readonly ordinal: number    // cross-worker pure DTO only; never persisted
}
```

- `SelectorSpec` is persisted pure data (`{ kind, selector }`) and never carries a `kernel` field; kernel declarations are passed only as the optional trailing `options` argument of query entry points (type `SelectorKernelOptions`, i.e. `{ readonly kernel?: 'occt' }`).
- `entityRefOf(shape, kind, ordinal)` validates in order: `kind` (invalid raises `E_SELECTOR_BAD_KIND`), BREP presence (`E_TOPO_MESH_UNSUPPORTED`), then `ordinal` is an integer in `[0, count)` (otherwise `E_ENTITY_STALE`); it returns a frozen `EntityRef`.
- `isEntityRef(v)` is structural only: a non-null non-array object whose `shape` satisfies `isShape`, whose `kind` is one of the three kinds, and whose `ordinal` is a non-negative integer. It does not require a live BREP handle or an in-range ordinal; use-site resolution raises the matching code (`E_TOPO_MESH_UNSUPPORTED`, `E_ENTITY_STALE`).
- `sameEntityRef(a, b)` compares `shape` object identity, `kind`, and `ordinal` (I3).
- `entityRefHandle(ref)` and `subHandlesOf(shape, kind, what)` read `kernel.getSubShapes(brepOf(shape), kind)`; a dead BREP handle or out-of-range ordinal maps to `E_ENTITY_STALE`.
- `EntityRef` stores no `BrepHandle`; the handle is fetched from the snapshot on use. If the kernel call on a released handle throws, it is caught and normalized to `E_ENTITY_STALE`.
- `handlesToOwnerOrdinals(ownerShape, kind, handles)` maps kernel handles back to sorted unique owner ordinals using `isSame` with hash-bucket prefiltering; a handle that does not belong to the owner's enumeration raises `E_ENTITY_STALE`.

### 3.2 Selection

`Selection` is a runtime class in `api/selection.ts`, bound to one owner Shape snapshot with a sorted, deduplicated 0-based ordinal list and recorded step explanations.

| Member | Contract |
|---|---|
| `shape` | Owner Shape snapshot; always the original snapshot, including after chained narrowing |
| `kind` | Current entity kind |
| `count` | Number of selected entities |
| `items(options?)` | Positional access (`kernel: 'occt'` required): new array of frozen `EntityRef` values in ascending ordinal order |
| `first(options?)` | Positional access (`kernel: 'occt'` required): smallest-ordinal `EntityRef`; empty selection raises `E_SELECTION_EMPTY` after the kernel gate |
| `nth(index, options?)` | Positional access (`kernel: 'occt'` required): 0-based index; non-integer, negative, or `>= count` raises `E_SELECTION_OUT_OF_RANGE` after the kernel gate |
| `unique()` | Requires exactly one match; 0 raises `E_SELECTION_EMPTY`, more than 1 raises `E_SELECTION_NOT_UNIQUE`; kernel-agnostic |
| `faces(selector?, options?)`, `edges(selector?, options?)`, `vertices(selector?, options?)` | Chained narrowing (see below); accepts `SelectorKernelOptions` for OCCT-only selectors |
| `explain(options?)` | `SelectorExplanation` diagnostic; by default `summarized: false` with no `selected` key; pass `{ summarize: true }` to include per-entity geometry summaries (see below) |

- The constructor validates `shape` is an object (`E_SELECTION_BAD_INPUT`), validates `kind` (`E_SELECTOR_BAD_KIND`), rejects non-integer or negative ordinals (`E_ENTITY_STALE`), and stores ordinals deduplicated and ascending.
- Chained narrowing (`selection.edges('|X')`): collects sub-entities of the requested kind from the currently selected entities, maps them back to ordinals of the original `Selection.shape` via `isSame`, then evaluates the selector over that candidate ordinal subset. The result is still owned by the original Shape snapshot. A collected sub-entity outside the owner's enumeration raises `E_ENTITY_STALE`.
- Positional methods (`items`/`first`/`nth`) depend on the engine's sub-shape enumeration order. Without `{ kernel: 'occt' }` (including omitted options or `{}`) they raise `E_SELECTOR_KERNEL_REQUIRED` on every engine; with a malformed options value (such as `{ kernel: 'smlib' }`, a non-object, or an array) they raise `E_SELECTOR_BAD_INPUT`; with `{ kernel: 'occt' }` on a non-OCCT engine they raise `E_BREP_UNSUPPORTED`. The kernel gate always runs before empty-set or index-range checks. `unique()`, `count`, and `explain()` carry no positional gate.
- Framework-internal consumers (chained selection, op slot parsing, `sharedEdges`, PMI target resolution, assembly references, and `explain`) read ordinals through the ungated internal accessor `selectionRefsOf`, so they never trigger `E_SELECTOR_KERNEL_REQUIRED` on SMLib.
- `Selection` and `EntityRef` are ephemeral script-run values: no `toJSON`, no persistence entry, not valid identity after serialization, and no iterable `[Symbol.iterator]` interface.
- `explain(options?)` is a lightweight diagnostic by default: it returns `summarized: false`, performs no geometry enumeration, and omits the `selected` key entirely (`'selected' in expl === false`). `{ summarize: true }` sets `summarized: true` and adds `selected` rows sorted by owner ordinal (length equals `count`; an empty selection returns `[]`); `fields?: readonly ExplainField[]` (`'hash' | 'center' | 'direction' | 'geomType'`, default all four) controls which fields are computed and written, and unrequested keys are absent. Face `direction` is the outward unit normal at the UV midpoint, edge `center`/`direction` are the curve point/tangent at the parameter midpoint, and vertex rows carry `direction: null` without `geomType`. `hash` only distinguishes entities within the current run. Invalid options raise `E_SELECTOR_BAD_INPUT` with an `explain options:` message. Use `cad.selectionGeometry(sel)` when the goal is to measure geometry selected by a `Selection`.

### 3.3 ShapeLineage, EvolutionEdge, and KindEvolutionMap

```ts
import type { Shape } from '@faicad/faijs/shape/types'
import type { EntityKind } from '@faicad/faijs/topology/entity/types'

interface EvolutionEdge {
  readonly from: Shape            // input Shape snapshot
  readonly to: Shape              // output Shape snapshot this edge belongs to
  readonly op: string             // op name that produced the output
  readonly inputIndex: number     // input slot index in the kernel tracked-input table
  readonly kindMaps: Readonly<Record<EntityKind, KindEvolutionMap>>
}

type KindEvolutionMap =
  | { readonly status: 'available'; readonly byInput: ReadonlyMap<number, readonly number[]> }
  | { readonly status: 'unavailable' }

interface ShapeLineage {
  readonly op: string | null      // null for externally constructed Shapes with no record
  readonly incoming: readonly EvolutionEdge[]
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}
```

- `byInput` covers every input ordinal `0 .. N_from - 1` of the edge's `from` Shape: an empty array means the entity was deleted in that step, multiple ordinals mean it split, and values are output ordinals of `to` in ascending deduplicated order.
- `generated[kind]` is the set of output ordinals for that kind that no incoming edge maps from an input entity: `null` means unknown, an array (possibly empty) is the definitive new-entity set. Zero-input ops produce the full ordinal range.
- Lineage is stored in a module-level `WeakMap` keyed by the output Shape (`lineageOfShape`, `recordLineage`); it is never serialized and is never passed across executions or workers. `EvolutionEdge.from` holds an ancestor Shape strongly so path matching works by object identity; WeakMap ephemeron semantics allow the whole chain to be collected once descendants are unreachable.

## 4. Current-state selection

### 4.1 Selector syntax and precedence

Selector expressions are a hand-written recursive-descent grammar that mirrors the CadQuery selector grammar, with faijs Z-up named views.

- **Atoms:** bare axis `X`/`Y`/`Z`/`XY`/`XZ`/`YZ`; named views `front`/`back`/`left`/`right`/`top`/`bottom`; type filter `%TYPE` (16 names, split into cross-kernel `common` and `occt-only` groups below); direction operators `>A`/`<A` (extremes by projection), `>>A`/`<<A` (center-nth), `|A` (parallel), `#A` (perpendicular), `+A`/`-A` (signed alignment); optional `[k]` index suffix on direction atoms.

`%TYPE` type atoms are classified by static kernel support (the gate inspects only selector AST type atoms and `options.kernel` plus the active BREP engine id, never runtime geometry):

- **Cross-kernel `common` (6 types):** `PLANE`, `CYLINDER`, `CONE`, `SPHERE`, `TORUS` (faces) and `LINE` (edges). They run without `options` on both OCCT and SMLib and select identical geometric sets on fixtures with matching candidate topology. Cylinder lateral surfaces (including fillet cylinders, even when internally represented as zero-semi-angle cones) classify as `%CYLINDER`, not `%CONE`.
- **OCCT-only (10 types):** `BEZIER`, `BSPLINE`, `REVOLUTION`, `EXTRUSION`, `OFFSET`, `OTHER` (surface/curve types whose cross-kernel classification diverges or has no stable counterpart), and `CIRCLE`, `ELLIPSE`, `HYPERBOLA`, `PARABOLA` (curve types whose enumeration/classification differs between OCCT `GeomAbs` and SMLib, e.g. circles classified inside BSpline by SMLib vs native circles in OCCT). Using any of these atoms — in upper- or lower-case (`%BEZIER` / `%bezier`) and anywhere inside `not`/`and`/`or`/`exc` compounds — without `{ kernel: 'occt' }` raises `E_SELECTOR_KERNEL_REQUIRED` on every engine (including OCCT itself). With `{ kernel: 'occt' }` they run on OCCT and raise `E_BREP_UNSUPPORTED` on SMLib.
- **Explicit `options` declaration rule:** passing `{ kernel: 'occt' }` on a non-empty selector (even a `common` one) pins execution to OCCT: it works on OCCT and raises `E_BREP_UNSUPPORTED` on SMLib. Passing `{ kernel: 'smlib' }` or any non-`'occt'` value raises `E_SELECTOR_BAD_INPUT`. An empty or whitespace selector only validates `options` itself and skips engine pinning.

```ts
interface SelectorKernelOptions {
  readonly kernel?: 'occt'  // omit for cross-kernel selectors; pass 'occt' only for OCCT-only execution
}
```

`SelectorKernelOptions` is accepted as the optional trailing `options` parameter by `cad.faces`/`edges`/`vertices`/`face`/`edge`/`vertex`/`select`/`explainSelector`, by `shape.faces`/`edges`/`vertices`, by `Selection.faces`/`edges`/`vertices`, and on `Selection.nth`/`first`/`items` (where `{ kernel: 'occt' }` is mandatory). Modeling op topology slots and `SelectorSpec` take no `options` parameter: passing an OCCT-only selector string to an op slot (e.g. `edges: '%BEZIER'` or `openFaces: '%BEZIER'`) raises `E_SELECTOR_KERNEL_REQUIRED`, so build a `Selection` on OCCT first if you need OCCT-only selection for a slot.
- **Precedence (lowest to highest):** `and` < `or` < `exc`/`except` < `not`. `not` binds tightest; `and` is the root of the tree.
- **Case:** named views, logical connectives, `%TYPE` names, and axis names are case-insensitive; the trace records named views in lowercase.
- **Index suffix:** legal forms are `>A[k]`, `<A[k]`, `>>A[k]`, and `<<A[k]` (where `k` is an integer literal such as `0` or `-1`, negative meaning Python-style indexing from the end). `[k]` is invalid on `+A`/`-A`/`|A`/`#A` (for example `+Z[0]` is a syntax error). Non-integer or malformed forms such as `[1.5]`, `[1.2.3]`, and `[]` are syntax errors; on a non-empty prefiltered candidate list an out-of-range cluster index is also rejected. Both normalize to `E_SELECTOR_BAD_INPUT`.
- **Empty selector:** `''` or a whitespace-only selector means "no filter, all candidates" in multi-select entries (`cad.faces/edges/vertices`, `Selection.faces/edges/vertices`, `cad.select`). Modeling op slots reject an empty or whitespace selector with `E_SELECTOR_BAD_INPUT`.
- **Error mapping:** syntax errors, unknown `%TYPE` or direction words, non-integer `[k]`, and out-of-range cluster indexes normalize to `E_SELECTOR_BAD_INPUT`; an invalid `kind` raises `E_SELECTOR_BAD_KIND`; a non-string selector raises `E_SELECTOR_BAD_INPUT`. When an atom is evaluated over an empty candidate list it produces the empty set instead of aborting, so nested expressions such as `>Z or <Z` and `not >Z` evaluate normally.

### 4.2 Named views (faijs Z-up world coordinates)

| Selector | World axis | Face semantics | Edge / vertex semantics |
|---|---|---|---|
| `top` | `(0, 0, 1)` | Planar faces whose outward normal aligns `+Z`; take the maximum projection cluster along `+Z` | Maximum `+Z` projection cluster over all candidates (equivalent to `>Z`) |
| `bottom` | `(0, 0, -1)` | Planar faces whose outward normal aligns `-Z`; maximum projection cluster along `-Z` | Maximum `-Z` projection cluster (equivalent to `<Z`) |
| `right` | `(1, 0, 0)` | Planar faces whose outward normal aligns `+X`; maximum projection cluster along `+X` | Maximum `+X` projection cluster (equivalent to `>X`) |
| `left` | `(-1, 0, 0)` | Planar faces whose outward normal aligns `-X`; maximum projection cluster along `-X` | Maximum `-X` projection cluster (equivalent to `<X`) |
| `back` | `(0, 1, 0)` | Planar faces whose outward normal aligns `+Y`; maximum projection cluster along `+Y` | Maximum `+Y` projection cluster (equivalent to `>Y`) |
| `front` | `(0, -1, 0)` | Planar faces whose outward normal aligns `-Y`; maximum projection cluster along `-Y` | Maximum `-Y` projection cluster (equivalent to `<Y`) |

Named views follow faijs Z-up semantics and deliberately override the CadQuery named-view coordinate mapping; the borrowed part is the expression syntax only.

Cross-kernel numeric envelope for projection selectors:

- Projection sorting, `NTH_TOLERANCE = 1e-4` clustering, and `[k]` evaluation share one implementation (`cadquery-selectors/resolve.ts`): identical input projection keys always yield identical clusters. Cross-kernel divergence comes from input numeric envelopes, not from different clustering code.
- SMLib face centers come from area-weighted integration whose native relative tolerance is clamped to `[1e-4, 1e-1]`. On a full torus (`makeTorus(20, 5)`, one face on both engines) OCCT's surface center of mass is within `1e-9` mm of the origin while SMLib deviates by about `2.81e-4` mm in modulus (z-component about `1.23e-4` mm), which is above `NTH_TOLERANCE`. Treat **`3e-3` mm** as the conservative cross-kernel boundary: selectors are cross-kernel deterministic when adjacent cluster projection gaps clearly exceed `3e-3` mm (including single-cluster extremes such as a single-face torus). Near-tie clusters spaced within that envelope are numerically sensitive and carry no cross-kernel set-identity guarantee. This envelope is expected to tighten only as kernel integration precision improves, never relaxed by fiat.
- Cross-kernel consistency also presupposes matching input candidate topology. Boolean outputs may partition faces differently across engines (for example an unmerged coplanar split after `cut`), and a sphere's edge list differs natively (OCCT includes 2 zero-length degenerate pole edges plus 1 meridian seam edge = 3 edges, whereas SMLib enumerates 1 seam edge, so non-prefiltered `>>Z[0]` / `<<Z[0]` on sphere edges hit different candidate edges). Matrix parity tests pin candidate counts and geometric sets only on fixtures with matching candidate topology, and explicitly pin known candidate-difference cases.

Exact evaluation:

1. A named view is an ordinary selector atom (`{ kind: 'namedView' }`) that can participate in `and`/`or`/`exc`/`not`.
2. **Face prefilter:** for `kind = 'face'`, candidates are first filtered to planar faces whose outward normal is aligned with the view axis within `DIR_TOLERANCE = 1e-4` (outward normal oriented with a containment probe against the owner BREP handle). Edges and vertices skip the normal prefilter and use the full candidate set.
3. **Projection value:** dot product of the entity center with the axis. Face center is the area-weighted surface center of mass, edge center is the point at the curve parameter midpoint, vertex center is the vertex position.
4. **Clustering:** sort by projection ascending and group adjacent items whose projection differs from the current cluster head by at most `NTH_TOLERANCE = 1e-4`; the result is the maximum cluster (all members, including ties). Empty input yields `[]` without calling cluster evaluation.
5. **Result mapping:** handles are mapped back to the owner Shape's 0-based ordinals with `isSame`, deduplicated and sorted ascending.
6. **Set operations:** each sub-expression of `and`/`or`/`exc`/`not` is evaluated against the same candidate universe and combined; `not` is the complement over that universe, so `not top` includes side faces and all non-planar faces. `top and %PLANE` stays the top planar face. Membership and deduplication use `kernel.isSame` topological identity (hash buckets only accelerate).

Example: after `cad.rotate(box, DEGREE(90), { axis: [1, 0, 0] })`, `cad.face(rotated, 'top')` returns the face whose current outward normal points along `+Z`, not the face that was top at construction time.

### 4.3 Empty results, single-value queries, and error order

- **Multi-select** (`cad.faces/edges/vertices`, `cad.select`, `Selection.faces/edges/vertices`) accepts a legal selector with zero matches and returns an empty `Selection` (`count === 0`); non-BREP target raises `E_TOPO_MESH_UNSUPPORTED`; selector type/syntax/index problems raise `E_SELECTOR_BAD_INPUT`; invalid kind raises `E_SELECTOR_BAD_KIND`.
- **Single-value** (`cad.face/edge/vertex`, `Selection.first()/unique()`, `cad.sharedEdge`) raises `E_SELECTION_EMPTY` on zero matches and `E_SELECTION_NOT_UNIQUE` on more than one; `Selection.nth(index)` raises `E_SELECTION_OUT_OF_RANGE`.
- **Evaluate order:** target is BREP (`E_TOPO_MESH_UNSUPPORTED`) → kind is valid (`E_SELECTOR_BAD_KIND`) → selector type and syntax/index legality (`E_SELECTOR_BAD_INPUT`) → kernel gate (malformed `options` `E_SELECTOR_BAD_INPUT` → undeclared OCCT-only AST `E_SELECTOR_KERNEL_REQUIRED` → declared `{ kernel: 'occt' }` on a non-OCCT engine `E_BREP_UNSUPPORTED`) → enumeration and evaluation (empty-candidate atoms yield empty sets; out-of-range cluster index on non-empty prefiltered input is `E_SELECTOR_BAD_INPUT`) → multi-select returns (may be empty), single-value checks empty/unique.
- **`SelectorSpec` and op slots:** persistent `{ kind, selector }` specs and string inputs to modeling op slots have no `options` channel, so OCCT-only type atoms in them always raise `E_SELECTOR_KERNEL_REQUIRED`. A `Selection` produced earlier on OCCT with `{ kernel: 'occt' }` can be passed to op slots without re-triggering selector kernel errors (empty sets follow normal slot `allowEmpty` rules).
- **Index / [k] vs Selection positional gates:** `>A[k]`/`>>A[k]` cluster selectors are shared cross-kernel logic and do not by themselves require `{ kernel: 'occt' }` (only `[k]` syntax errors raise `E_SELECTOR_BAD_INPUT`); it is `Selection.nth`/`first`/`items` that depend on engine enumeration order and always require `{ kernel: 'occt' }` before any empty/range check.
- **Seam and degenerate edges:** the rule "an edge adjacent to only one face is a seam or degenerate edge" applies only to op slots that declare `rejectSeamOrDegenerate: true` (for example `fillet.edges` and `chamfer.edges`). Normal multi-select queries such as `cad.edges(cyl)` include the cylinder seam edge.
- **Non-BREP inputs:** every topology entry (including `shape.faces/edges/vertices`) raises `E_TOPO_MESH_UNSUPPORTED`.

### 4.4 Topological relations: sharedEdge and sharedEdges

`cad.sharedEdge(faceA, faceB)` returns the unique `EntityRef` of the edge shared by two faces of the same Shape snapshot.

- Both arguments must be structural `EntityRef` values with `kind === 'face'`; a non-`EntityRef` raises `E_SELECTION_BAD_INPUT`, a wrong kind raises `E_ENTITY_KIND_MISMATCH`.
- Both faces must belong to the same Shape object (`faceA.shape === faceB.shape`); otherwise `E_ENTITY_FOREIGN_SHAPE`.
- Non-BREP shape raises `E_TOPO_MESH_UNSUPPORTED`; non-integer or out-of-range face ordinals raise `E_ENTITY_STALE`.
- Shared edges are computed by mapping each face's boundary edges to owner edge ordinals with `isSame` and intersecting the two ordinal sets. No coordinates or distances are compared.
- Identical faces (`faceA.ordinal === faceB.ordinal`) and zero common edges raise `E_SELECTION_EMPTY`; one common edge returns an `EntityRef` on `faceA.shape`; more than one raises `E_SELECTION_NOT_UNIQUE` with candidate ordinals in the message.

`cad.sharedEdges(faceA, faceB)` returns an edge `Selection` over the union of shared edges.

- Each argument accepts a face `EntityRef` or a face `Selection`; other values raise `E_SELECTION_BAD_INPUT`, wrong kinds raise `E_ENTITY_KIND_MISMATCH`, an empty face `Selection` raises `E_SELECTION_EMPTY`.
- All expanded face references must share one Shape object; otherwise `E_ENTITY_FOREIGN_SHAPE`. Out-of-range ordinals raise `E_ENTITY_STALE`.
- The union is taken over the Cartesian product of the two face ordinal sets excluding pairs with `a === b`; ordinals are deduplicated and sorted ascending. An empty union returns an empty `Selection` (no error).

Both APIs are current-state pure topology queries; they never read lineage and can feed `cad.fillet` / `cad.chamfer` directly on the same Shape.

## 5. Lineage and evolution

### 5.1 Capture contract and capability

- **What is recorded:** `defineOp` pushes a capture frame per op, collecting BREP input Shapes recursively from arrays and plain records in the normalized call arguments (skipped: `EntityRef`, `Selection`, Shape internals, non-plain class instances), deduplicated by object identity. At finalize it writes a `ShapeLineage` for every BREP output Shape produced by the op (single Shape, arrays, or records). Output Shapes that carry an existing lineage and are passed through without new deliveries keep it.
- **Zero-input ops:** `incoming: []`, `op` is the op name, and `generated[kind]` is the complete `[0 .. N-1]` ordinal range; this does not depend on the capability table.
- **Ops with inputs:** one `EvolutionEdge` is written per input slot (`inputIndex`). When the op implementation delivered raw history via `recordRawHistory(trackedInputs, evo)`, the decoder builds `kindMaps`; when no delivery exists or the op is unlisted, the edge still exists with all `kindMaps` set to `unavailable`, guaranteeing that derivation is still recognized and the failure is `E_EVOLUTION_UNAVAILABLE` rather than `E_ENTITY_FOREIGN_SHAPE`.
- **Available channels:** kernel `*WithHistory` data has indexed modified/deleted lists for faces and edges only. There is no vertex history channel. Therefore `vertex` maps on edges with inputs are always `unavailable`; zero-input vertices are fully enumerated through `generated`.
- **Decoding one kind (`face` or `edge`):**
  1. If the map is gated off by the capability table, the map is `unavailable`.
  2. If neither modified nor deleted channel has data, a full `isSame` check over every input ordinal is tried; all inputs must find an output match, otherwise `unavailable`.
  3. Otherwise `decodeIndexedLists` decodes the modified/deleted indexed lists for the target kind, with input and output bounds. `deleted` wins over `modified` (`[]`); a `modified` hit yields its target positions (deduplicated, ascending; empty after filtering yields `[]`); an input ordinal in neither list is an unchanged survivor found by `isSame` against the output sub-shape handles (`[]` if none). Native `generatedIndexed`/`edgeGeneratedIndexed` lists are never merged into a survivor's successor list, to avoid false splits.
  4. Post-check: `byInput` must cover exactly `0 .. N_from - 1`, every value must be an array of integers in output range, deduplicated and ascending. Any failure degrades the whole kind to `unavailable`.
  5. Any capture or decode exception degrades to `unavailable` and increments internal diagnostics (`getEvolutionCaptureDiagnostics`); it never throws into the modeling call.
- **Capability table:** `EVOLUTION_CAPABILITY` in `topology/evolution/capability.ts`, queried by `hasEvolutionSupport(op, engineId, kind)`. On OCCT, `face` and `edge` are enabled for `fillet`, `chamfer`, `union`, `subtract`, `intersect`, `shell`, `translate`, `rotate`, `scale`, and `mirror`. Every other combination is `false`: all `vertex` entries with inputs, all `smlib` entries, and unlisted ops. Even within an enabled op, a parameterization whose path does not deliver kernel history or whose channel is absent still degrades to `unavailable` (for example `chamfer` `distanceAngle`/`twoDistances`, and non-uniform `scale`).
- **New-entity set (`generated`):** with inputs, if any incoming edge's map for a kind is `unavailable`, `generated[kind]` is `null`; otherwise it is the complement in the output kind of the union of all mapped output ordinals across incoming edges.

### 5.2 resolveEntity

`resolveEntity(ref, targetShape, expectedKind?)` resolves one `EntityRef` to the corresponding entity on `targetShape`, or throws a coded error. It checks and acts in this fixed order:

1. `ref` must be a structural `EntityRef`; otherwise `E_SELECTION_BAD_INPUT`.
2. When `expectedKind` is provided, `ref.kind` must equal it (`E_ENTITY_KIND_MISMATCH`) and be a valid kind (`E_SELECTOR_BAD_KIND`).
3. Both `ref.shape` and `targetShape` must be BREP Shapes; otherwise `E_TOPO_MESH_UNSUPPORTED`.
4. The source ordinal must be an integer within the source Shape's enumeration (`E_ENTITY_STALE`), and both Shapes' BREP handles must be live for enumeration (`E_ENTITY_STALE`).
5. If `ref.shape === targetShape`, return a new frozen reference with the same kind and ordinal; lineage is not consulted.
6. Otherwise search the `incoming` ancestry graph of `targetShape` for simple directed edge sequences from `ref.shape` to `targetShape` (paths are distinguished by `EvolutionEdge` object sequences; repeated intermediate Shapes are not re-entered). Zero paths raise `E_ENTITY_FOREIGN_SHAPE`. Two or more paths raise `E_ENTITY_AMBIGUOUS_PATH` even when every path would agree — this includes diamond merges such as `union(a, fillet(a, ...))` and parallel edges such as `union(a, a)`; re-select on the target Shape instead.
7. Walk the unique path applying `kindMaps[ref.kind]` step by step, starting from `ref.ordinal`: an `unavailable` map or a missing `byInput` entry raises `E_EVOLUTION_UNAVAILABLE`; zero outputs raises `E_ENTITY_DELETED`; more than one output raises `E_ENTITY_SPLIT` (no `expandSplit` in this design — re-select on the target Shape); exactly one output continues to the next step. The final result is `{ shape: targetShape, kind: ref.kind, ordinal }`.
8. Resolution never inspects geometry distances or coordinates; `isSame` is used only during capture.

Additional rules:

- Each `EvolutionEdge` carries maps only for its own `from` Shape, so multi-input booleans (`union(a, b)`) do not mix the mappings of `a` and `b`; the same ordinal on `a` and `b` can map to different output entities.
- A Shape produced outside `defineOp` (hence with no own lineage record) works normally as a `from` input: when it is passed to a later op, that op's output carries an `incoming` edge from it and resolution proceeds along that edge. It has no incoming edges itself, so it can only be a direct-resolution source or a derivation root.
- Path lookup may be cached per `(ref.shape, targetShape)` without changing results or error semantics; caches never hold strong global Shape references.

### 5.3 created, evolution, and library queries

- `cad.created(shape, kind)` returns a `Selection` over `generated[kind]` of `shape`'s own lineage. Non-BREP raises `E_TOPO_MESH_UNSUPPORTED`; invalid kind raises `E_SELECTOR_BAD_KIND`; no lineage record or `generated[kind] === null` raises `E_EVOLUTION_UNAVAILABLE`. A zero-input op returns all entities of that kind; an array may be empty.
- `cad.evolution(shape)` returns the read-only `ShapeEvolution` diagnostic:

```ts
import type { Shape } from '@faicad/faijs/shape/types'
import type { EntityKind } from '@faicad/faijs/topology/entity/types'
import type { EvolutionEdge } from '@faicad/faijs/topology/evolution/types'

interface ShapeEvolution {
  readonly shape: Shape
  readonly op: string | null
  readonly incoming: readonly EvolutionEdge[]
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}
```

- `cad.evolution(shape)` raises `E_TOPO_MESH_UNSUPPORTED` for non-BREP input. A Shape without a lineage record returns `{ shape, op: null, incoming: [], generated: { face: null, edge: null, vertex: null } }` without throwing. The result contains live Shape references (`shape` and `incoming[*].from/to`) and is not JSON-serializable.
- Library-level equivalents: `lineageOfShape(shape)` returns the raw `ShapeLineage | undefined`; `evolutionOf(shape)` has the same semantics as `cad.evolution`; `hasEvolutionSupport(op, engineId, kind)` queries the capability table.

## 6. Script API

### 6.1 Query API

| API | Signature | Behavior |
|---|---|---|
| `cad.faces(target, selector?, options?)` | `→ Selection` | Current-state face multi-select; `target` is a Shape or parent `Selection`; empty/omitted selector = all faces; `options?: SelectorKernelOptions` for OCCT-only selectors; zero matches returns an empty `Selection` |
| `cad.edges(target, selector?, options?)` | `→ Selection` | Edge multi-select; keeps seam edges |
| `cad.vertices(target, selector?, options?)` | `→ Selection` | Vertex multi-select |
| `cad.face(shape, selector?, options?)` | `→ EntityRef` | Single-value face query; empty selector requires the Shape to have exactly one face; delegates to `Selection.unique()` |
| `cad.edge(shape, selector?, options?)` | `→ EntityRef` | Single-value edge query (`options` applies to the Shape query form); when the first argument is not a Shape, dispatches to the curve-edge constructor `cad.edge(v1, v2)` (passing `options` to that constructor form raises `E_SELECTOR_BAD_INPUT`) |
| `cad.vertex(shape, selector?, options?)` | `→ EntityRef` | Single-value vertex query |
| `cad.select(shape, spec, options?)` | `→ Selection` | Evaluates `SelectorSpec { kind, selector }` (`spec` itself never carries `kernel`); non-object spec `E_SELECTION_BAD_INPUT`, invalid kind `E_SELECTOR_BAD_KIND`, non-string selector `E_SELECTOR_BAD_INPUT`; `selector: ''` means all; zero matches returns an empty `Selection` |
| `cad.sharedEdge(faceA, faceB)` | `→ EntityRef` | Shared edge of two faces on the same snapshot (section 4.4) |
| `cad.sharedEdges(faceA, faceB)` | `→ Selection` | Union of shared edges for face `EntityRef` or face `Selection` arguments; may be empty |
| `cad.created(shape, kind)` | `→ Selection` | Entities newly created by the op that produced `shape`; may be empty; unknown set raises `E_EVOLUTION_UNAVAILABLE` |
| `cad.evolution(shape)` | `→ ShapeEvolution` | Read-only lineage diagnostic (section 5.3) |
| `cad.explainSelector(shape, kind, selector, options?, explainOptions?)` | `→ SelectorExplanation` | Single-step diagnostic using the same evaluator and kernel gate; `options` is the kernel declaration; `explainOptions` is the optional `{ summarize?, fields? }` summary selector (lightweight by default); zero matches returns `selectedCount: 0` without throwing |
| `cad.explainSelection(selection, options?)` | `→ SelectorExplanation` | Chained selection diagnostic; non-`Selection` input raises `E_SELECTION_BAD_INPUT`; ungated; `options?: ExplainOptions` defaults to lightweight diagnosis without `selected` |
| `cad.selectionGeometry(selection, options?)` | `→ SelectionGeometryItem[]` | Formal measurement entry for a `Selection` or a same-shape/same-kind `EntityRef[]` (sorted and deduplicated by ordinal; empty array returns `[]`); defaults to `fields: ['center', 'direction']`; other fields (`hash`, `geomType`, `area`, `length`) are opt-in; values match `explain({ summarize: true })` rows; invalid input/options raise `E_SELECTION_BAD_INPUT`, stale ordinals raise `E_ENTITY_STALE`, mesh shapes raise `E_TOPO_MESH_UNSUPPORTED` |
| `shape.faces(selector?, options?)`, `shape.edges(selector?, options?)`, `shape.vertices(selector?, options?)` | `→ Selection` | Shape instance methods, equivalent to `cad.faces(shape, selector, options)` etc.; non-BREP raises `E_TOPO_MESH_UNSUPPORTED` |
| `occt.faceN(shape, n)`, `occt.edgeN(shape, n)`, `occt.vertexN(shape, n)` | `→ Shape` | OCCT-only script entry returning a geometric sub-Shape at 1-based ordinal `n` (same indexing as FreeCAD `FaceN`/`EdgeN`/`VertexN`); on SMLib raises `E_ENGINE_MISMATCH` (before ordinal checks, even for `n = 0`). Not members of `cad`: `cad.faceN(...)` in scripts raises `E_UNKNOWN_MEMBER`. In TypeScript they are named imports from `@faicad/faijs/api` (`import { faceN, edgeN, vertexN } from '@faicad/faijs/api'`) |

### 6.2 Examples

```js
// Current-state selection: top is always the face currently facing +Z
let part0 = cad.box(MM(30), MM(40), MM(50))
let top = cad.face(part0, 'top')
let part1 = cad.shell(part0, { openFaces: [top], thickness: MM(2) })

// After a 90-degree rotation around X, top follows the current geometry
let part2 = cad.rotate(part0, DEGREE(90), { axis: [1, 0, 0] })
let top2 = cad.face(part2, 'top')

// Current-state topological relation: edge shared by the front and right faces
let base = cad.box(MM(10), MM(20), MM(30))
let frontFace = cad.face(base, 'front')
let rightFace = cad.face(base, 'right')
let edge0 = cad.sharedEdge(frontFace, rightFace)
cad.fillet(base, { edges: [edge0], type: 'equal', radius: MM(4) })

// Keep one uniquely selected edge as an EntityRef and reuse it on a derived Shape
let e = cad.edges(part0, '|X and >Z and >Y').unique()
let part3 = cad.fillet(part0, { edges: cad.edges(part0, '|Y'), type: 'equal', radius: MM(2) })
let part4 = cad.chamfer(part3, { edges: [e], width: MM(1) })

// New entities created by the fillet step: use .count or narrow to one match
let roundFaces = cad.created(part3, 'face')
let roundFaceCount = roundFaces.count

// Re-evaluate a persisted selector on the current Shape
let top3 = cad.select(part1, { kind: 'face', selector: 'top' }).unique()
```

`part0` has four edges parallel to X, so `|X` alone matches multiple edges: refine with more predicates and call `.unique()` when exactly one match is expected, so the script stays portable across kernels. Positional selection and OCCT-only type atoms are OCCT-only patterns:

```js
// OCCT-only script pattern (requires active occt BREP engine)
let occtEdge0 = cad.edges(part0, '|X').nth(0, { kernel: 'occt' })
let circleEdges = cad.edges(part0, '%CIRCLE', { kernel: 'occt' })
let rawEdge = occt.edgeN(part0, 1)
```

`cad.edges(part0, '|X').first({ kernel: 'occt' })` (or `.nth(0, { kernel: 'occt' })`) returns the smallest-ordinal match in OCCT's enumeration order and is valid only on the OCCT engine. `occt.faceN`/`occt.edgeN`/`occt.vertexN` return standalone geometric sub-Shapes for geometric Shape parameters, not topology-slot inputs.

### 6.3 Modeling op entity slots

Modeling ops take topology slots through one unified parser. The accepted input type is:

```ts
import type { EntityRef } from '@faicad/faijs/topology/entity/types'
import type { Selection } from '@faicad/faijs/api/selection'

type EntityInput =
  | EntityRef
  | Selection
  | string                    // non-empty selector expression, or the 'all' sentinel when the slot allows it
  | readonly EntityInput[]    // recursively flattened
```

Internal slot options (`EntitySlotSpec`):

| Option | Meaning |
|---|---|
| `name` | Slot name used in error messages, e.g. `fillet.edges` |
| `kind` | Expected entity kind |
| `targetShape` | The Shape the slot belongs to; the reference must resolve onto this Shape |
| `allowAll` | Accepts the exact string `'all'` meaning all entities of that kind (after seam filtering where applicable); default `false` |
| `allowEmpty` | Accepts an empty resolved list (for example `shell.openFaces: []` for a fully closed shell); default `false` |
| `rejectSeamOrDegenerate` | Drops edges adjacent to fewer than two faces from the resolved list; default `false` |
| `allowCrossShapeEvolution` | When `false`, a reference from another Shape raises `E_ENTITY_FOREIGN_SHAPE` instead of evolving; default `true` |

Dispatch order:

1. Verify `targetShape` is BREP (`E_TOPO_MESH_UNSUPPORTED`). Recursively flatten array inputs.
2. `'all'`: accepted only when `allowAll` is true; otherwise `E_SELECTOR_BAD_INPUT`.
3. Non-empty selector string: evaluated on `targetShape` for the slot kind via the current-state evaluator. An empty or whitespace string raises `E_SELECTOR_BAD_INPUT`.
4. `Selection`: wrong kind `E_ENTITY_KIND_MISMATCH`; an empty `Selection` contributes nothing; each item is resolved with `resolveEntity(item, targetShape, kind)`, or rejected with `E_ENTITY_FOREIGN_SHAPE` when cross-shape evolution is disabled.
5. `EntityRef`: wrong kind `E_ENTITY_KIND_MISMATCH`; resolved with `resolveEntity(input, targetShape, kind)`.
6. Any other input (number, boolean, null, plain object, standalone Edge/Face Shape object, old key objects) raises `E_SELECTION_BAD_INPUT`.
7. Resolved ordinals are seam-filtered when requested, deduplicated and sorted ascending; an empty result raises `E_SELECTION_EMPTY` with the slot name unless `allowEmpty` is set.

Slot map:

| Op / field | Kind | `targetShape` | Options and notes |
|---|---|---|---|
| `fillet.edges`, `chamfer.edges` | edge | main input Shape | `allowAll`, `rejectSeamOrDegenerate`; an omitted/empty edge set or only seam edges raises `E_SELECTION_EMPTY` |
| `shell.openFaces` | face | main input Shape | `allowEmpty`: `[]` builds a fully closed thin shell |
| `draft.faces` | face | main input Shape | empty set raises `E_SELECTION_EMPTY` |
| `sketchOnFace.face`, `punchHole.face`, `faceFrame.face` | face | `params.on` | must resolve to exactly one face (`E_SELECTION_NOT_UNIQUE` otherwise) |
| `upTo` face reference (extrude, punchHole, and other up-to consumers) | face | `baseFeature ??` host input Shape | non-topology branches (`{ plane }`, numeric length, extent, selector strings) keep their existing semantics |
| `fai_drill.face` | face | `input` (the machined solid) | must resolve to exactly one face |

- Topology slots no longer accept bare ordinal numbers, standalone Edge/Face `Shape` values, or legacy key objects; they raise `E_SELECTION_BAD_INPUT`.
- Geometric Shape parameters are distinct from topology slots: `fillSurface.supportFace`, loft/sweep profiles, and similar inputs still take geometric Face/Edge/Wire Shapes. In OCCT scripts `occt.edgeN(shape, n)`, `occt.faceN(shape, n)`, and `occt.vertexN(shape, n)` return geometric sub-Shapes with 1-based ordinals for such geometric parameters (TypeScript code imports `edgeN`/`faceN`/`vertexN` from `@faicad/faijs/api`). Topology slots never take standalone sub-Shapes or bare ordinals; pass a selector string or an `EntityRef`/`Selection` obtained from `cad.faces`/`edges`/`vertices` (cross-kernel `.unique()` or an exact selector string).

### 6.4 Assignment, recompute, and caching

- A selection statement such as `let e = cad.edge(part0, 'front')` depends on the `part0` Shape node before that program point. When parameters change or upstream edits regenerate `part0` as a new Shape object, the selection statement re-evaluates and produces an `EntityRef` bound to the new Shape; old references are never reused across recomputation.
- `EntityRef` and `Selection` values can be stored directly in script variables. Rebinding a name (`part0 = cad.fillet(part0, ...)`) is an ordinary variable rebinding: the old Shape and the new Shape are two snapshots. A reference saved before the write-back resolves on the new `part0` through lineage evolution, or the script re-selects on the new Shape.
- Incremental caches key on Shape object identity: when a cached execution reuses the same Shape object, `ref.shape` identity matches and direct resolution hits; a result evaluated on an old Shape is never served for a new Shape object.

## 7. Host, display, and persistence

### 7.1 Naming rows

`ExecutionResult.naming` keeps `PartNaming { source, faceNaming, edgeNaming, vertexNaming }` per part. Each row carries only a geometry summary:

```ts
import type { FaceHint, EdgeHint, VertexHint } from '@faicad/faijs/topology/naming/types'

interface FaceNaming   { readonly hint: FaceHint }
interface EdgeNaming   { readonly hint: EdgeHint }
interface VertexNaming { readonly hint: VertexHint }
```

The array index is the 0-based owner ordinal. Naming rows carry no identity or history state; a host that needs an `EntityRef` for a row builds it with `entityRefOf(shape, kind, rowIndex)`. Hints (`FaceHint`, `EdgeHint`, `VertexHint`, including axis hints) are display metadata only and never participate in selection or resolution.

### 7.2 View bridge and pick endpoints

The view bridge (`topology/view-bridge.ts`, internal) maps between display `ReferenceId`s and `EntityRef`s for one registered Shape snapshot. Display rows come from the faijs-owned `SelectorRuntime` row maps (`faceReferenceByRowIndex`, `edgeReferenceByRowIndex`, `vertexReferenceByRowIndex`, keyed by 0-based ordinal) registered with `registerSelectorRuntimeDisplayRows(shape, runtime)`; `seedDisplayReferences(shape, occurrenceId)` marks valid occurrence labels for the snapshot. Reverse lookup uses per-kind `ReferenceId -> ordinal[]` indexes built directly from those rows; there is no journal or identity history in the bridge.

- **Validity rules:** the Shape must still be the prepared snapshot with registered display rows, be BREP, and have a live handle; an optional `occurrenceId` must match the registered occurrences; the `ReferenceId` must map to exactly one `(kind, ordinal)` whose ordinal is within the kind's row table and BREP enumeration. Stale snapshots, unknown or ambiguous references, and out-of-range ordinals return `undefined`.
- `CadRuntime.resolvePickedReference(partName, refId, occurrenceId?)` returns the current-Shape `EntityRef` or `undefined`.
- `CadRuntime.resolvePickToReference(partName, occurrenceId, entityRef)` returns the display `ReferenceId` owned by the current snapshot or `undefined` when the reference belongs to another Shape, is non-BREP, is out of range, or has no unique display row.
- `CadRuntime.resolvePickedFaceHit(partName, hit, occurrenceId?)` maps a renderer face-group hit through `DisplayCrosswalk` (`faceIndex1`) to `ordinal0 = faceIndex1 - 1`, checks that the face row exists and the ordinal is within the BREP face count, and returns the face `EntityRef` or `undefined`.
- `E_TOPO_FACE_MESH_MISMATCH` is thrown as a coded error when the topology face table and the display mesh face groups/triangle ranges disagree (for example out-of-range face row intervals in `build-face-ids.ts`); hosts fail fast and report a faijs bug instead of rebuilding a mapping.

### 7.3 Cross-worker RPC

`CadRuntime.handleViewBridgeRpc(request)` accepts only plain cloneable DTOs and returns plain data; it never throws.

| Request | Success response |
|---|---|
| `{ op: 'referenceIdToEntity', partKey: string, refId: string, occurrenceId?: string }` | `{ ok: true, result: { partKey, kind, ordinal } \| null }` |
| `{ op: 'entityToReferenceId', partKey: string, occurrenceId: string, entity: { kind, ordinal } }` | `{ ok: true, result: string \| null }` |

- `referenceIdToEntity` returns the `EntityLocatorDTO` with the request's `partKey` when the pick resolves, otherwise `null`. The receiving side resolves `partKey` to its local current `Shape` before constructing an `EntityRef`.
- `entityToReferenceId` returns the `ReferenceId` string or `null`; a negative `ordinal` is a valid value-level miss (`{ ok: true, result: null }`).
- Structural errors return `{ ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message }`: non-object or array request, non-string or unknown `op`, non-string `partKey`, non-string or missing `refId`, invalid `occurrenceId` type, or an `entity` whose `kind` is not one of the three kinds or whose `ordinal` is not an integer.
- Workers receive only `partKey`, `kind`, `ordinal`, and `ReferenceId` strings; Shape objects, BREP handles, `EntityRef`, and journals never cross the boundary.

### 7.4 Persistence

- The `.faijs` script is the source of truth and stores current-state selector expressions.
- Cross-run stored references (PMI targets, assembly mates, scene references) store `SelectorSpec { kind, selector }` as JSON and re-evaluate with `cad.select(shape, spec)` on the current target Shape.
- `EntityRef`, `ordinal` used alone as a reference, `Selection`, and `EntityLocatorDTO` must never be persisted. There is no cross-run retention descriptor for a particular intermediate entity; within one script run, keeping an entity means storing its `EntityRef` in a variable.

## 8. Error reference

All topology errors are thrown through `faijsError` as `FaijsError` values carrying `.code` and an optional `hint` (`TopoErrorCode` in `topology/entity/errors.ts`). `E_VIEW_BRIDGE_RPC_INVALID` is only used as the `code` field of the RPC response object.

| Code | When it is raised | What to do |
|---|---|---|
| `E_SELECTION_EMPTY` | Single-value query (`cad.face/edge/vertex`, `first`, `unique`) matched 0; `sharedEdge` found 0 common edges or identical faces; an op slot without `allowEmpty` resolved to an empty list (including all edges filtered as seam/degenerate) | Use a selector/list with at least one match, or re-check the target Shape |
| `E_SELECTION_NOT_UNIQUE` | Single-value query or `unique()` matched more than 1; `sharedEdge` found more than 1 common edge; single-face slot resolved more than 1 face | Narrow the selector so `.unique()` matches exactly 1; on OCCT only, `.nth(i, { kernel: 'occt' })` is allowed |
| `E_SELECTION_BAD_INPUT` | Non-`Selection` passed to selection utility; `EntityInput` contains an unsupported value (number, boolean, null, plain object, standalone Edge/Face Shape); `cad.select` spec is not an object; `resolveEntity` received a malformed ref; `sharedEdges` argument is neither face `EntityRef` nor face `Selection` | Pass `EntityRef`, `Selection`, a non-empty selector string, or an array of those |
| `E_SELECTION_OUT_OF_RANGE` | `Selection.nth(index, { kernel: 'occt' })` on OCCT with non-integer, negative, or out-of-range index (raised only after the positional kernel gate passes) | Pass a 0-based integer index below `count`, or avoid positional access |
| `E_SELECTOR_KERNEL_REQUIRED` | OCCT-only `%TYPE` atom used without `{ kernel: 'occt' }` (in any entry point, compound AST, or op slot string), or `Selection.nth`/`first`/`items` called without `{ kernel: 'occt' }` | For cross-kernel code use `common` types or selector predicates; for OCCT-only code pass `{ kernel: 'occt' }` explicitly to the query entry |
| `E_SELECTOR_BAD_INPUT` | Selector is not a string; syntax error (including `+Z[0]`), unknown `%TYPE` or direction word, non-integer or malformed `[k]`; out-of-range cluster index on non-empty prefiltered input; malformed `options` (for example `{ kernel: 'smlib' }` or a non-object); `options` passed to `cad.edge(v1, v2)` curve construction; empty/whitespace selector in an op slot; `'all'` in a slot without `allowAll` | Fix the selector expression, pass `{ kernel: 'occt' }` or omit `options`, or use a supported slot form |
| `E_SELECTOR_BAD_KIND` | `kind` is not `face`, `edge`, or `vertex` in `cad.select`, `cad.created`, `explainSelector`, `entityRefOf`, or `resolveEntity` `expectedKind` | Pass one of the three kinds |
| `E_ENTITY_KIND_MISMATCH` | `EntityRef` or `Selection` kind differs from the slot kind, `expectedKind`, or the face requirement of `sharedEdge(s)` | Pass an entity of the required kind |
| `E_ENTITY_FOREIGN_SHAPE` | Target Shape is not a derivation descendant of `ref.shape`; `sharedEdge(s)` arguments are not on the same Shape object; a slot with `allowCrossShapeEvolution: false` receives a foreign reference | Select on the target Shape, or pass a reference derived from it |
| `E_ENTITY_AMBIGUOUS_PATH` | Two or more distinct `EvolutionEdge` sequences connect `ref.shape` to `targetShape` (diamond merge or parallel same-Shape input edges) | Re-select the entity directly on `targetShape` |
| `E_ENTITY_DELETED` | A step maps the input ordinal to zero outputs | Pick a surviving entity or re-select on the target Shape |
| `E_ENTITY_SPLIT` | A step maps the input ordinal to more than one output | Re-select the desired entity on the target Shape |
| `E_EVOLUTION_UNAVAILABLE` | A step's kind map is `unavailable` (vertex with inputs, non-OCCT engine with inputs, op/parameterization without history); missing `byInput` key; `cad.created` on a Shape with no lineage or `generated[kind] === null` | Re-select on the target Shape with a current-state selector |
| `E_ENTITY_STALE` | `ordinal` is non-integer, negative, or out of range for the Shape; a Shape BREP handle is dead and enumeration fails; `entityRefOf` ordinal out of range | Recompute the selection on a live Shape |
| `E_TOPO_MESH_UNSUPPORTED` | Any topology, selection, relation, evolution, or view-entity entry received a non-BREP Shape | Topology is BREP-only; keep mesh shapes on `cad_mesh` |
| `E_TOPO_FACE_MESH_MISMATCH` | Topology face table and display mesh face groups or triangle ranges disagree | Fail fast; report a faijs bug instead of recomputing a mapping in the host |
| `E_VIEW_BRIDGE_RPC_INVALID` | View bridge RPC request structure, `op`, `kind`, or `ordinal` type is invalid (returned in the RPC response, not thrown) | Send the documented plain DTO fields |

Related non-`TopoErrorCode` codes raised by the kernel/namespace gates (thrown via `faijsError` or namespace `requireEngine`): `E_BREP_UNSUPPORTED` — `{ kernel: 'occt' }` was declared (for an OCCT-only atom or explicitly pinned common selector) while the active BREP engine is not OCCT; switch to the OCCT engine or rewrite with cross-kernel selectors. `E_ENGINE_MISMATCH` — an `occt.*` namespace method such as `occt.faceN` was called while the active engine is not OCCT. `E_UNKNOWN_MEMBER` — a script called a non-existent `cad` member such as `cad.faceN`/`cad.edgeN`/`cad.vertexN`; use `occt.faceN` etc. on OCCT or `cad.faces`/`edges`/`vertices` for cross-kernel queries.

## 9. Boundaries and non-goals

- Mesh geometry has no topology identity: `cad_mesh` shapes, STL and 3MF imports carry no entity references, lineage, or topology rows.
- Ordinals and display `ReferenceId`s are snapshot addresses, not portable identity and never part of a cross-kernel or persisted contract.
- With-input vertex evolution is unavailable because the OCCT history channels cover faces and edges only; zero-input vertex `generated` sets are fully enumerated.
- `smlib` supports same-snapshot selection and direct `EntityRef` resolution, but all with-input evolution maps are `unavailable`; cross-Shape evolution on that engine raises `E_EVOLUTION_UNAVAILABLE`.
- Split entities always raise `E_ENTITY_SPLIT`; there is no `expandSplit` option. Ambiguous derivation paths always raise `E_ENTITY_AMBIGUOUS_PATH`; there is no multi-path merge heuristic.
- There is no cross-run retention descriptor for a particular intermediate feature entity; persistence stores selectors only.
- Lineage, display mappings, `Selection`, and `EntityRef` are never serialized; only the `.faijs` script and `SelectorSpec` JSON cross storage boundaries.

## Related documents

- [API contract](api-contract.md): normative clauses for runtime results, shapes, and error handling.
- [Ops API inventory](ops-api-inventory.md): generated reference for the script-visible `cad.*` API surface.
- [Error cookbook](error-cookbook.md): minimal repros and correct forms for runtime error codes.
- [Library developer guide](library-dev-guide.md): op authoring, `defineOp` boundaries, and public module rules.
