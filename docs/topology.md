# faijs topology architecture and usage guide

English | [中文](topology.zh.md)

> Current-state reference for faijs topology: what is durable identity, how a `TopoJournal` travels with a `Shape`, how scripts, hosts, and display picking use it, and which error codes each step raises. Normative contract clauses live in [api-contract.md](api-contract.md) (§11 and §21); this guide explains the architecture behind them and shows the supported usage patterns. Topology is a BREP-only capability: `cad_mesh` shapes carry no topology identity.

## 1. Design goals

Topology answers one question: how does a script or a host refer to "the same face, edge, or vertex" after geometry is rebuilt, re-parameterized, renamed, or saved and restored? faijs answers it with a small set of rules.

- **Address is not identity.** A kernel ordinal or a display `ReferenceId` is a snapshot address that is valid only for one execution, one kernel, and one mesh generation. It is used for lookup and picking, and it is never stored as identity.
- **One identity coordinate.** Durable identity is the runtime `TopoKey = { kind, origin, role }`. Two keys refer to the same sub-shape only when all three fields match.
- **Origin is a Shape object.** `FeatureOrigin = Shape`: the Shape object produced by evaluating a script Shape variable. Runtime origins are never strings, wrappers, or explicit keys; strings exist only in the external `ExportedTopoKey` JSON form.
- **The journal is the only ledger.** A `TopoJournal` is attached to the `Shape` itself as immutable overlay layers. There is no parallel evolution table, role table, or lineage graph at execution time, and the journal is never serialized.
- **Exact resolution only.** Resolution goes strictly from key to journal to current ordinal and live kernel handle. Missing, deleted, or ambiguous entries throw coded errors; there is no geometric scoring or hint fallback.
- **Whole-result degradation.** When an op cannot authoritatively map its history or roles, its whole output carries an explicit `noTracking` journal instead of fabricated roles. Unsupported combinations never guess.
- **BREP only.** Only BREP shapes carry topology identity, journals, and topology tables. Mesh shapes reject topology references with `E_TOPO_MESH_UNSUPPORTED`.
- **One mesh.** A BREP part is tessellated once per execution, and topology rows are built from that same tessellation so topology numbering and display picking stay one-to-one; invariant violations fail fast with `E_TOPO_FACE_MESH_MISMATCH`.

## 2. Architecture at a glance

```mermaid
flowchart LR
  S["Script and API queries"] --> K["Runtime TopoKey { kind, origin: Shape, role: Role }"]
  K --> R["resolveTopoKey: journal lookup by anchor"]
  R --> J["TopoJournal overlay chain on Shape"]
  J --> H["Current BREP ordinal and handle"]
  K --> X["ExportedTopoKey JSON boundary"]
  J --> N["ExecutionResult.naming rows"]
  N --> V["View bridge: ReferenceId to TopoKey"]
  D["SelectorRuntime display row tables"] --> V
  V --> P["Display picking and DisplayCrosswalk"]
  E["cad.evolution: root lastOp snapshot"] --> J
```

The implementation is organized into layers with one responsibility each.

| Layer | Main modules | Responsibility |
|---|---|---|
| Key and role model | `topology/journal/types.ts`, `role.ts`, `support-table.ts` | `TopoKey`, `Role`, normalization, role encoding, the 8-role by 3-kind matrix, and the runtime capability gate `hasRoleSupport` |
| Journal ledger | `topology/journal/overlay-journal.ts`, `shape-journal.ts`, `primitive-roles.ts` | Birth journals, propagation, tombstone and split handling, layer compaction, and `journalOfShape` attachment |
| Origin and boundary | `topology/journal/origin.ts`, `origin-context.ts`, `origin-guard.ts`, `origin-validation.ts`, `root-origin-call.ts` | Canonical export names, same-name write-back validation and re-anchoring, JSON boundary conversion, and rename helpers |
| Resolution | `topology/journal/resolve-topo-key.ts`, `topo.ts` | Key construction and exact key-to-handle resolution |
| Naming | `topology/naming/*` | `ExecutionResult.naming` rows (`topoKey` plus display `hint`), naming resolver, and offline legacy migration |
| Selection bridge | `api/selectors-to-refs.ts`, `api/face-by-selector.ts`, `api/face-ref.ts`, `api/edge-ref.ts` | Semantic selectors and 1-based ordinals turned into runtime `TopoKey` |
| Display bridge | `topology/journal/view-bridge.ts`, `topology/display-crosswalk.ts`, `CadRuntime` pick methods | `ReferenceId` and face-group hits mapped to and from runtime `TopoKey` for the current Shape snapshot only |
| Evolution | `topology/evolution-query.ts`, `api/evolution.ts` | Per-op `ShapeEvolution` snapshot carried on the root journal's `lastOp` |

One modeling step flows through the system as follows.

1. An op finalizes its output `Shape`; top-level script bindings register the canonical export name and validate any same-name derived write-back.
2. The op creates a birth journal or propagates the input journals through `createBirthJournal` / `propagateJournal`, gated by `hasRoleSupport`; the result is an overlay journal attached to the output `Shape`.
3. A same-name derived write-back re-anchors every bucket origin and nested role origin in the new journal to the new `Shape`, then releases the old Shape's export name.
4. Scripts obtain runtime `TopoKey` objects with `cad.topo`, selector-based helpers, or ordinal helpers; a key anchors its top-level `origin` to the queried Shape.
5. `resolveTopoKey` walks the journal for the anchor, finds the live entry by role, and maps its stored ordinals to BREP handles on the queried Shape.
6. Hosts read `ExecutionResult.naming` rows and the view bridge to convert between display picks and runtime keys; `cad.evolution` reads the root journal's `lastOp` snapshot.

## 3. Data model

### 3.1 Runtime key, roles, and the external form

A runtime `TopoKey` has three fields: `kind` (`'face' | 'edge' | 'vertex'`), `origin` (the anchor `Shape`), and `role` (a structured `Role` object). `TopoRef`, `FaceTopoRef`, `EdgeTopoRef`, and `VertexTopoRef` are aliases or narrowed forms of the same runtime key.

| Role type | Payload | Allowed kinds | Meaning |
|---|---|---|---|
| `named` | `name` | face, edge, vertex | Construct vocabulary name such as `top`, `cap-top`, `wall` keyed by a stable word |
| `indexed` | `base`, `index` | face, edge, vertex | Construct vocabulary entry identified by a base name and a 0-based index, such as `wall` with index 0 |
| `instance` | `base`, `index` | face, edge, vertex | Entry in definition slot `index` of a replicated pattern |
| `adjacent` | `faces` | edge, vertex | Edge between exactly two named faces, or vertex touching at least three faces |
| `xsect` | `faces` | edge | Boolean intersection edge described by the two intersecting neighbor face keys |
| `incident` | `edges` | vertex | Vertex described by at least two incident edge keys |
| `fillet-face` | `parent` | face | Face generated by a fillet or chamfer from the parent edge key |
| `fillet-rim` | `parent`, `side` | edge | Boundary edge of a fillet or chamfer surface, keyed by the parent edge and side `a`, `b`, or `rim` |

- The 8 by 3 compatibility matrix is enforced by `normalizeRole(role, kind)`; a disallowed pair such as `adjacent` on a face or `fillet-face` on an edge raises `E_TOPO_ROLE_INVALID`.
- Constructors `namedRole`, `indexedRole`, `instanceRole`, `adjacentRole`, `xsectRole`, `incidentRole`, `filletFaceRole`, and `filletRimRole` live in `@faicad/faijs/topology/journal`. `roleIndexKey(role)` is the internal canonical ordering key for diagnostics and journal indexing; it is not a runtime identity string.
- Runtime APIs (`cad.topo`, `resolveTopoKey`, `fillet.edges`) accept structured `Role` objects only; passing a role string raises `E_TOPO_ROLE_INVALID`.
- The external JSON form is the flat `ExportedTopoKey { kind, origin: string, role: string }`, where `origin` is a valid JS variable name and `role` is the canonical JSON produced by `encodeRole`. The only conversions are `exportTopoKey(runtimeKey)` and `importTopoKey(exported, resolveShape)`, plus script forms `cad.exportTopoKey` and `cad.importTopoKey`.

### 3.2 TopoJournal

- **Attachment.** `journalOfShape(shape)` reads the journal stored in a `WeakMap` keyed by the Shape object (`shape-journal.ts`). Journals are process-local and never serialized.
- **Layers.** Every op appends one immutable overlay layer. A layer holds `faceDeltas`, `edgeDeltas`, and `vertexDeltas` (maps of bucket origin Shape to maps of `roleIndexKey` to `TrackedEntity`), a `removed` tombstone set keyed by kind plus role, an optional root-owned `lastOp`, and the explicit `noTracking` marker. Deep chains are compacted automatically via `compactJournal` without changing lookup results.
- **Entries.** A `TrackedEntity` is `{ role, ordinals, state: 'alive' | 'split', hashes? }`. Ordinals are 0-based indexes into the current Shape's BREP sub-shape enumeration. A `split` entry or an entry with multiple ordinals is ambiguous for single-value resolution; an entry hit by a tombstone is `deleted`.
- **Lookup.** `lookupJournalForAnchor(journal, kind, role)` walks from the newest layer to the oldest for the anchor query and stops at deltas or tombstones. `lookupJournal(journal, kind, bucketOrigin, role)` looks up an explicit bucket origin. `listLiveEntries(journal, kind)` enumerates the live entries with their bucket origins for naming and diagnostics.
- **Birth and propagation.** Construct ops call `createBirthJournal` with role assignments for their exact topology vocabulary. Inheriting ops call `propagateJournal` with decoded kernel history mapping; surviving entries keep their `(origin, role)` keys and get new ordinals, generated entries receive derived roles such as `xsect`, `incident`, `fillet-face`, and `fillet-rim`, and removed entries become tombstones. If the history channel is unavailable, truncated, or inconsistent, the entire output receives an explicit empty `noTracking` journal.
- **Explicit untracked state.** A `noTracking` journal has no parent, no `lastOp`, and no tombstones. Resolving against it raises `E_TOPO_NO_ROLE_TABLE` with a message containing `no-tracking`; it never falls back to geometric guesses.
- **Capability gate.** `hasRoleSupport(opKind, kind, role, engineId)` is the single runtime gate. Only OCCT is authoritative; `brepkit` always returns false and `smlib` is false by default. Birth vocabularies include the primitives (`box`, `cylinder`, `cone`, `sphere`, `wedge`, `torus`, `ellipsoid`), `extrude`/`pad`, and `revolve`. Pattern ops (`linearPattern`, `circularPattern`, `gridPattern`, `rectangularPattern`, `mirrorJoin`) emit `instance(base, k)`. Booleans inherit roles and add `xsect` edges and `incident` vertices; `fillet` and `chamfer` add `fillet-face` and `fillet-rim`; `shell` and `fai_drill` propagate inherited face and edge roles; transforms, copies, and mirrors inherit roles. Ops listed as unsupported (`applyMatrix`, `generalTransform`, `pocket`, `boss`, `splitByPlane`, `loft`, `sweep`, `unifySameDomain`, `heal`, `simplify`) and any op absent from the table produce an explicit `noTracking` journal.

### 3.3 Origin, canonical export names, and same-name write-back

- Runtime `origin` is always a `Shape` object. For public query results (`cad.topo`, `topoKeyForOrdinal`, naming rows, `faceBySelector`, selector bridges, `resolvePickedFaceHit`) the top-level `origin` is anchored to the Shape being queried. Internal journal buckets and nested `Role` origin fields record the source Shape as storage detail; after a same-name write-back they are re-anchored to the new Shape.
- A top-level script variable binding gives a Shape its canonical export name. Function-local and anonymous outputs are unbound and cannot be exported (`E_TOPO_ORIGIN_UNBOUND`). One variable name maps to one Shape at any moment; alias bindings such as `const alias = part0` do not add a second canonical name, and a Shape with multiple recorded export names triggers `E_TOPO_ORIGIN_AMBIGUOUS`.
- Rebinding an existing variable name to a different Shape is rejected with `E_TOPO_ORIGIN_REBIND`, with one exception: a same-name derived write-back where the new journal derives from the previous Shape's journal by birth ancestry (tracked and `noTracking` journals alike). The engine validates derivation first, re-anchors the new journal's origins from the old Shape to the new Shape, releases the old Shape's export name, and binds the new Shape. A bare call such as `cad.fillet(part0, ...)` is equivalent to the explicit assignment `part0 = cad.fillet(part0, ...)`.
- The export boundary converts Shape origins recursively, including nested `Role` origins, into variable names. `exportTopoKey` raises `E_TOPO_ORIGIN_UNBOUND` when the Shape has no canonical name and `E_TOPO_ORIGIN_AMBIGUOUS` when it has more than one; `importTopoKey` validates the name format and requires the resolver to return the canonical tracked Shape, raising `E_TOPO_ORIGIN_INVALID`, `E_TOPO_ORIGIN_LEGACY` for bare `sN` line origins, or `E_TOPO_ORIGIN_UNRESOLVED`.
- `renameOriginInSource(source, oldName, newName)` rewrites variable bindings with an AST scope walk; `renameOriginInExportedRefs(refs, oldName, newName)` rewrites exported JSON references including nested role origin strings. Runtime keys hold Shape object identity, so renaming variables needs no runtime reference rewrite.

### 3.4 Naming rows, view bridge, and evolution

- **Naming rows.** `ExecutionResult.naming` maps each part to `{ source, faceNaming, edgeNaming, vertexNaming }`. Each naming row is indexed by 0-based ordinal and carries `{ topoKey: TopoKey | null, hint }`. The `hint` (`FaceHint`, `EdgeHint`, `VertexHint`) is display metadata only and never participates in identity or resolution. `captureTopoRef(row)` and `captureTopoKeyFromNamingRow(row)` return the durable key or throw `E_TOPO_NOT_FOUND` when it is null.
- **View bridge.** The internal bridge converts between display `ReferenceId`s and runtime `TopoKey` only when both belong to the same Shape snapshot. Display rows are bound exclusively from faijs-owned `SelectorRuntime` maps (`faceReferenceByRowIndex`, `edgeReferenceByRowIndex`, `vertexReferenceByRowIndex`) through `registerSelectorRuntimeDisplayRows` or `registerShapeDisplayRows`; the bridge never fabricates `ReferenceId` strings. Records are keyed by `occurrenceId`, snapshot token, and `ReferenceId`, hold a `WeakRef` to the owning Shape, and live in a bounded LRU. Stale references after recomputation, split entries, untracked shapes, and unbound keys return `undefined`.
- **Runtime pick endpoints.** `CadRuntime.resolvePickedReference(partName, refId, occurrenceId?)` maps a picked display `ReferenceId` to a runtime key; `resolvePickToReference(partName, occurrenceId, key)` maps a key back to its `ReferenceId`; `resolvePickedFaceHit(partName, hit, occurrenceId?)` maps a handle-display face-group hit through `DisplayCrosswalk` to the BREP face ordinal and then to a runtime key; `handleViewBridgeRpc(request)` is the pure-data cross-worker endpoint. In handle display mode, `DisplayCrosswalk` maps each display face group to `faceIndex1` and `brepHandle` for one `(mesh.id, mesh.generation)` pair, and stale mesh generations resolve to `undefined`.
- **Evolution.** The root journal layer owns `lastOp: JournalLastOp = { op, snapshot? }`; child layers never inherit it. `cad.evolution(shape)` reads only that Shape's own root `lastOp` and returns a JSON-safe `ShapeEvolution` with `coverage`, records, and the `generated` / `modified` / `deleted` / `unchanged` groups. When the property is absent or the journal is untracked, `coverage` is `'none'` and no older op snapshot is returned.

## 4. Usage guide

### 4.1 Scripts: build, select, and resolve topology

```js
let part0 = cad.box(MM(30), MM(40), MM(50))
let top = cad.topo('face', part0, { type: 'named', name: 'top' })
let e = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
let part1 = cad.fillet(part0, { edges: [e], radius: MM(2) })
```

- `cad.topo(kind, shape, role)` looks up the structured role in the queried Shape's journal and returns a runtime key whose top-level `origin` is that Shape. A missing role raises `E_TOPO_NOT_FOUND` and lists available roles; a role present under multiple origins raises `E_TOPO_AMBIGUOUS` and asks for the concrete source Shape; an untracked Shape raises `E_TOPO_NO_ROLE_TABLE`.
- Runtime keys are accepted by edge and face slots such as `fillet` and `chamfer` edges, `shell.openFaces`, `draft.faces`, and `upTo` targets of `extrude`, `drill`, `pocket`, `punchHole`, and `fai_drill`; these ops resolve the key on the current input Shape during execution.
- `cad.faceRef(shape, n)` and `cad.edgeRef(shape, n)` take 1-based ordinals and return the unique live runtime key for that ordinal in the current execution. Out-of-range ordinals raise `E_TOPO_NOT_FOUND`, split entries raise `E_TOPO_AMBIGUOUS`, untracked shapes raise `E_TOPO_NO_ROLE_TABLE`, and non-BREP shapes raise `E_TOPO_MESH_UNSUPPORTED`. Ordinals are snapshot addresses: never persist them and do not generate scripts that rely on them.
- For generated scripts prefer semantic selection: `cad.faceBySelector(part0, '>Z')` picks the outermost face along an axis or named view and returns a `FaceTopoRef`; selector strings such as `'>Z'`, `'|Z'`, `'%PLANE'`, and `'|Z and %PLANE'` are also accepted directly in face and edge slots. Seam and degenerate edges with fewer than two adjacent faces are skipped; if a selector matches only such edges, the call raises `E_SELECTOR_EMPTY` and suggests narrowing the selector or using an explicit reference.

### 4.2 Scripts: persist and restore references

```js
let top = cad.topo('face', part0, { type: 'named', name: 'top' })
let saved = cad.exportTopoKey(top)
// saved = { kind: 'face', origin: 'part0', role: '{"type":"named","name":"top"}' }
let restored = cad.importTopoKey(saved)
// restored.origin === part0 (the current top-level Shape bound to that variable name)
```

- `cad.exportTopoKey(ref)` returns plain JSON suitable for PMI data, scene data, or external storage. `cad.importTopoKey(exported)` resolves the variable name from the current script top-level scope and requires the canonical export name to match; hosts with their own scope call `importTopoKey(exported, resolveShape)`.
- The exported `origin` must be a bare valid JS identifier. Prefixed forms such as `var:part0`, `hole:left`, or `fcstd:Pad001`, empty strings, and non-identifiers raise `E_TOPO_ORIGIN_INVALID`; bare line origins such as `s12` raise `E_TOPO_ORIGIN_LEGACY`; a name the resolver cannot bind to the canonical tracked Shape raises `E_TOPO_ORIGIN_UNRESOLVED`.
- Renaming a variable in source and in stored JSON is handled by `renameOriginInSource` and `renameOriginInExportedRefs`; runtime keys need no rewrite because they reference Shape objects.
- A same-name derived write-back keeps the variable and re-anchors the topology to the new Shape; re-query roles on the new Shape instead of exporting keys that hold the superseded Shape.

```js
let part0 = cad.box(MM(30), MM(40), MM(50))
let e0 = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
part0 = cad.fillet(part0, { edges: [e0], radius: MM(2) })
let parent = cad.topo('edge', part0, e0.role)
let rim = cad.topo('edge', part0, { type: 'fillet-rim', parent, side: 'a' })
let exported = cad.exportTopoKey(rim) // origin is 'part0'; nested parent origin is also 'part0'
```

### 4.3 Queries and diagnostics

```js
let evo = cad.evolution(part1)
// evo.op === 'fillet', evo.coverage, evo.generated / evo.modified / evo.deleted / evo.unchanged
```

- `cad.evolution(shape)` returns the evolution snapshot of the op that produced `shape`; `cad.history` is a runtime alias only, not the documented spelling.
- Host diagnostics and UI consumption read `ExecutionResult.naming` rows and call `captureTopoRef(row)` to obtain a runtime key; there is no hint-only fallback when `topoKey` is null.
- Offline migration of stored legacy references uses `migrateLegacyRefs(refs, sourceAtCapture, options?)` from `@faicad/faijs/topology/naming`. It only converts unambiguous legacy roles and verifiable line bindings; unmigrated inputs are returned by index. It is never called by runtime resolution.

### 4.4 Host integration

1. After execution, read `ExecutionResult.naming` for each part, or call the runtime pick endpoints with the part name or compound leaf display key.
2. When the renderer reports a picked display `ReferenceId`, call `resolvePickedReference(partName, refId, occurrenceId?)`; the result is a runtime `TopoKey` that can be fed back into a modeling statement, or `undefined` when the snapshot is stale, the element is split, or the shape is untracked.
3. To highlight or focus a stored runtime key, call `resolvePickToReference(partName, occurrenceId, key)`; it returns the display `ReferenceId` owned by the current snapshot or `undefined`.
4. In handle display mode, map a face-group hit with `resolvePickedFaceHit(partName, hit, occurrenceId?)`; it uses `DisplayCrosswalk` and the same journal ordinal as the `SelectorRuntime` face row table. The host consumes these results and never builds a second topology mapping; inconsistent face numbering between topology and display mesh throws `E_TOPO_FACE_MESH_MISMATCH`.
5. Across worker boundaries, send only plain DTOs to `handleViewBridgeRpc` and never Shape objects, handles, or journals. The reply is `{ ok: true, result }` where `result` is an `ExportedTopoKey`, a `ReferenceId`, or `null`, or `{ ok: false, code, message }` with `E_VIEW_BRIDGE_RPC_INVALID`. The receiving side uses `importTopoKey(dto, resolveShape)` to recover a runtime key.

```js
const reply = runtime.handleViewBridgeRpc({
  op: 'topoKeyToReferenceId',
  partKey: 'part0',
  occurrenceId: 'o1',
  key: { kind: 'edge', origin: 'part0', role: JSON.stringify(e.role) },
})
// reply = { ok: true, result: '<reference id>' } or { ok: true, result: null }
```

### 4.5 Library and tooling development

- Public subpaths are `@faicad/faijs/topology/journal` (types, role constructors, normalization, `encodeRole` / `decodeRole`, `exportTopoKey` / `importTopoKey`, `topo`, `hasRoleSupport`, `journalOfShape`, origin rename helpers) and `@faicad/faijs/topology/naming` (hint types, resolver context, naming row builders, `captureTopoRef`, `migrateLegacyRefs`). The view bridge is internal and not exported.
- To resolve a key exactly, call `resolveTopoKey(key, { shape, journal: journalOfShape(shape), kernel })`; pass `expandSplit: true` to expand a split entry to all matching handles. The resolver returns live kernel handles and throws coded `TopoRefError` / `TopoKeyError` on every failure.
- New ops must declare their role vocabulary in the capability table and author `createBirthJournal` or `propagateJournal` layers through the defineOp boundary. Never invent roles from ordinals or geometry; when no authoritative channel exists, attach an explicit `noTracking` journal for the whole output and add tests under `packages/core/test/topology-journal/`.
- `topoKeyForOrdinal(journal, kind, ordinal, anchorShape)` is the helper that turns a unique live ordinal into a runtime key anchored to the current queried Shape; it returns `null` for untracked, split, or missing entries.

## 5. Error reference

| Code | When it is thrown | What to do |
|---|---|---|
| `E_TOPO_NO_ROLE_TABLE` | The Shape has an explicit `noTracking` journal | Use a tracked op or engine, or avoid topology references on anonymous and untracked shapes |
| `E_TOPO_NOT_FOUND` | The role or ordinal is absent, out of range, or unowned | Inspect the available roles listed in the message and query the correct Shape |
| `E_TOPO_DELETED` | The entry was tombstoned by an upstream edit | Choose a surviving role or face |
| `E_TOPO_AMBIGUOUS` | A split entry or a role that exists under multiple origins | Pass the concrete source Shape, or use `expandSplit` where the API supports it |
| `E_TOPO_ROLE_INVALID` | A malformed role, a role string at runtime, or a role-kind mismatch | Use one of the eight structured roles allowed for that kind |
| `E_TOPO_UNKNOWN_KIND` | `kind` is not `face`, `edge`, or `vertex` | Pass a supported kind |
| `E_TOPO_MESH_UNSUPPORTED` | Topology is requested for a non-BREP or mesh Shape | Topology is BREP-only; keep mesh shapes on `cad_mesh` |
| `E_TOPO_ORIGIN_INVALID` | A string, wrapper, or illegal name was used as an origin | Pass a Shape object at runtime and a bare JS identifier in exported JSON |
| `E_TOPO_ORIGIN_LEGACY` | An exported origin is a legacy `sN` line origin | Migrate stored data offline with `migrateLegacyRefs` |
| `E_TOPO_ORIGIN_UNBOUND` | The Shape has no canonical export variable name | Bind the op result to a top-level script variable |
| `E_TOPO_ORIGIN_AMBIGUOUS` | The Shape has more than one recorded export name | Keep one canonical top-level name per Shape |
| `E_TOPO_ORIGIN_UNRESOLVED` | The import resolver cannot return the canonical tracked Shape | Resolve the current top-level variable name from the script scope |
| `E_TOPO_ORIGIN_REBIND` | An existing variable name is rebound to an unrelated Shape | Only a same-name derived write-back may reuse the name |
| `E_SELECTOR_EMPTY` | A selector matched only seam or degenerate edges | Narrow the selector with a geometric clause or use `cad.topo` / `edgeRef` |
| `E_VIEW_BRIDGE_RPC_INVALID` | A view-bridge RPC request has an invalid op or payload | Send the documented plain DTO fields |
| `E_ORIGIN_MULTI_BIND` | Static check: a second persistent binding point uses the same name in one scope | Keep one binding point per name |
| `E_TOPO_FACE_MESH_MISMATCH` | The topology and display mesh invariants are broken | Fail fast; report a faijs bug instead of recomputing a mapping in the host |

## 6. Boundaries and non-goals

- Mesh geometry has no topology identity: `cad_mesh` shapes, STL and 3MF imports carry no roles, journals, or `TopoKey`.
- Face and edge numbers are never portable identity and never form part of a cross-kernel or persisted contract.
- Resolution has no geometric scoring, hint fallback, or ordinal guessing; every failure is explicit and coded.
- The journal, role tables, and display mappings are never serialized; only `ExportedTopoKey` JSON crosses a storage boundary.
- Runtime origins are never strings, wrapper objects, or `originKey` fields; legacy data enters only through explicit offline migration or the import boundary.

## Related documents

- [API contract](api-contract.md): normative topology clauses in §11 and §21, including face-mesh invariants and role matrices.
- [Ops API inventory](ops-api-inventory.md): generated reference for `cad.topo`, `cad.faceRef`, `cad.edgeRef`, `cad.evolution`, and related queries.
- [Error cookbook](error-cookbook.md): minimal repros and correct forms for runtime error codes.
- [Library developer guide](library-dev-guide.md): op authoring, `defineOp` boundaries, and public subpath rules.
