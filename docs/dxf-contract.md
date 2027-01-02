# faijs DXF Contract

English | [中文](dxf-contract.zh.md)

> Position: this document records the contract of the `dxf` namespace — the kernel-free 2D DXF document model, its script and library surfaces, the supported DXF read/write subset, and the error and warning model.
>
> Related documents:
> - `docs/api-contract.md` — engine and runtime contract, units, and error conventions
> - `docs/ops-api-inventory.md` — API manual for writing `.faijs` code (BREP operations)

---

## 1. Namespace and surfaces

`dxf` is a reserved script binding injected by `createRuntime`, independent from `cad`. Hosts cannot override it (`E_CAD_RESERVED`), and it registers no BREP op: it never enters the BREP chain and costs no occt/smlib wasm resources.

The implementation lives in `packages/core/src/dxf/` as pure TypeScript with no kernel, Node, or wasm dependency; it runs in browser workers and mobile JS engines. The library subpath is `@faicad/faijs/dxf`.

| Surface | Entry | Input | Product |
|---|---|---|---|
| Script | `dxf.new(version?)` | `'R12'` (default) or `'R2000'` | empty `DxfDocument` |
| Script | `dxf.readDXF(text, options?)` | DXF ASCII string or bytes; `{ strict?, encoding? }` | `DxfDocument` with warnings on `doc.warnings` |
| Script | `dxf.begin(opts?)` | `{ width?, height?, unit?, version? }` | `DxfBuilder` |
| Library | `newDXF`, `readDXF`, `writeDXF`, `beginDrawing`, `createDxfNamespace` | same arguments | same products |

The `dxf.begin` builder is syntax sugar over the same `DxfDocument` model: its methods return `this`, `builder.document` exposes the underlying document, and `builder.build()` returns it.

## 2. Units and attributes

Coordinates are millimetres. Angles are radians in memory (`addArc` start/end angles, `addText`/`addMText` rotation, ellipse parameters) and are converted to DXF degrees only at the codec boundary where DXF uses degrees.

`color` is an ACI index (`0` BYBLOCK, `256` BYLAYER); `trueColor` is a 24-bit RGB integer; `lineweight` is an integer in 1/100 mm (`50` = 0.50 mm, `-1` BYLAYER, `-2` BYBLOCK, `-3` default). Entity defaults are `layer: '0'`, `linetype: 'BYLAYER'`, `lineweight: -1`, `color: 256`.

`dxf.new()` creates layer `0` and seven standard linetypes (GB/T 4457.4 / ISO 128 common patterns, mm): `CONTINUOUS` (`[]`), `DASHED` (`[4, -2]`), `HIDDEN` (`[2.5, -1.2]`), `CENTER` (`[8, -1.5, 0, -1.5]`), `DASHDOT` (`[4, -1.5, 0, -1.5]`), `PHANTOM` (`[8, -1.5, 0, -1.5, 0, -1.5]`), `DOT` (`[0, -2]`). Positive pattern elements are dashes, negative are gaps, zero is a dot. Additional linetypes can still be created through `doc.linetypes.add`; an existing pattern is replaced by `add` and by builder `.layer(name, { pattern })`.

## 3. Document model

| API | Behaviour |
|---|---|
| `doc.dxfversion` / `doc.acadRelease` | readonly output version: `'AC1009'`/`'R12'` or `'AC1015'`/`'R2000'` |
| `doc.sourceAcadRelease` | readonly source `$ACADVER` observed on read: `AC1009`, `AC1015`, `AC1018`, `AC1021`, `AC1024`, `AC1027`, or `AC1032`; for a newly created document it equals the output version |
| `doc.header` | header variables keyed without the `$` prefix (for example `doc.header.EXTMIN`); defaults `INSUNITS: 4`, `LTSCALE: 1`, `MEASUREMENT: 1`; values are numbers, strings, or numeric arrays |
| `doc.layers` | `add(name, opts?)`, `get(name)`, `has(name)`, `list()`, `remove(name)`; layer `0` cannot be removed; `opts`: `{ color?, trueColor?, linetype?, lineweight?, plot?, off?, flags? }` |
| `doc.linetypes` | `add(name, { description?, pattern })`, `get(name)`, `has(name)`, `list()` |
| `doc.modelspace()` | single modelspace layout holding entities in creation order |
| `doc.query(filter?)` | object filter `{ type?, layer?, linetype? }` (`type` may be an array) or the mini expression `TYPE`, `*`, `TYPE[layer=="name"]`, `[linetype=="name"]` |
| `doc.bounds()` | `[minX, minY, maxX, maxY]` or `null` for an empty modelspace |
| `doc.toDXF()` | serialized DXF ASCII text in the document's output version |
| `doc.toJSON()` | plain snapshot with `schema: 'faijs/dxf-document/1'` and `sourceAcadRelease` |

Modelspace entity factories: `addLine(start, end, attribs?)`, `addCircle(center, radius, attribs?)`, `addArc(center, radius, startAngle, endAngle, attribs?)`, `addEllipse(center, majorAxis, ratio, opts?)`, `addPoint(position, attribs?)`, `addPolyline(points, attribs?)`, `addLwPolyline(points, attribs?)`, `addSpline(input, attribs?)`, `addText(text, position, attribs?)`, `addMText(text, position, attribs?)`.

Polyline vertices are `[x, y]`, `[x, y, bulge]`, or a four-entry `[x, y, bulge, z]` where the fourth entry preserves the vertex Z coordinate; `addPolyline`/`addLwPolyline` also accept `{ closed?, elevation?, threeD? }` in `attribs`. Factory `closed` defaults to `false`. `addEllipse` takes the major-axis vector offset from the centre (not an endpoint), `ratio` in `(0, 1]`, and `{ startParam?, endParam?, extrusion? }`; defaults are `0 .. 2π` and no explicit extrusion. `addSpline` accepts a control-point array or `{ controlPoints?, fitPoints?, degree?, knots?, weights?, closed? }`; control points and fit points are stored independently, and a spline with only `fitPoints` (at least two) keeps `controlPoints: []`. When control points are supplied and `knots` is omitted, a clamped uniform knot vector is generated.

`addText` accepts `{ height?, rotation?, style?, halign?, valign? }`; `addMText` accepts `{ height?, width?, rotation?, attachment?, style? }` where `width` is the reference rectangle width (0 = unlimited) and `attachment` is an integer 1..9 (default 1). MTEXT text is stored as the raw string with `\P` line-break markers preserved.

`attribs` accepts `{ layer?, linetype?, lineweight?, color?, trueColor?, lineTypeScale?, invisible? }`. `layer` must exist in the layer table and `linetype` must exist or be `BYLAYER`/`BYBLOCK`; otherwise the factory throws `E_DXF_BAD_LAYER` / `E_DXF_BAD_LINETYPE`. Every factory validates numeric ranges and throws `E_DXF_BAD_ARGS` on invalid input.

`handle` on an entity records the source DXF handle when read from a file; it is informational and is never reused on write.

`doc.bounds()` computes polyline bounds from vertices plus the exact analytic extrema of every bulge arc, including the closing segment of a closed polyline. GOTCHA: DXF bulge is `tan(sweep/4)` with positive sweep counter-clockwise from vertex `i` to `i + 1`; on a left-to-right chord a positive bulge dips below the chord. `ELLIPSE` bounds use the exact parametric extrema (including partial arcs, not just the centre-plus-axis box). `SPLINE` bounds use the control-point hull (and fit points when present; an upper bound). `TEXT` and `MTEXT` use an approximate `0.7 × height × longest-line-length` box rotated by the text rotation.

The builder `.layer(name, { pattern })` creates or updates the linetype named by `opts.linetype` or, when omitted, by the layer name (uppercased), then assigns it to the layer. An existing linetype's pattern is replaced rather than ignored.

## 4. DXF versions and codec subset

Read accepts ASCII DXF with `$ACADVER` `AC1009` (R12), `AC1015` (R2000), `AC1018` (R2004), `AC1021` (R2007), `AC1024` (R2010), `AC1027` (R2013), and `AC1032` (R2018). Higher releases are read through the same entity subset, normalized to the R2000 document model (`doc.dxfversion === 'AC1015'`, `doc.acadRelease === 'R2000'`), and their original tag is recorded in `doc.sourceAcadRelease`; writing emits the R2000 subset (or R12 for an R12 document), not high-release-only objects. Any other `$ACADVER` and binary DXF input throw (`E_DXF_UNSUPPORTED_VERSION` / `E_DXF_BAD_SYNTAX`). Unsupported sections such as `CLASSES`, `OBJECTS`, and `BASES` are skipped without failing the read.

Supported entities: `LINE`, `CIRCLE`, `ARC`, `ELLIPSE`, `POINT`, `POLYLINE` (plus `VERTEX`/`SEQEND`), `LWPOLYLINE`, `SPLINE`, `TEXT`, `MTEXT`, and `INSERT` (expanded on read, see below). `HATCH`, `DIMENSION`, `3DFACE`, `3DSOLID`, and other unmodeled entities are skipped with one `DxfReadWarning` per occurrence (entity type, handle when present, line); `strict: true` throws `E_DXF_UNSUPPORTED_ENTITY` instead.

| Aspect | R12 output (`AC1009`) | R2000 output (`AC1015`) |
|---|---|---|
| Geometry | `LINE`, `CIRCLE`, `ARC`, `POINT`, `POLYLINE`, `TEXT` | same plus native `LWPOLYLINE`, `ELLIPSE`, `SPLINE`, `MTEXT` |
| Degradation | `LWPOLYLINE` becomes `POLYLINE`; `SPLINE` is sampled into `POLYLINE` vertices; `ELLIPSE` is sampled into a `POLYLINE` (closed for a full ellipse, open for a partial one); `MTEXT` is split at `\P` into one `TEXT` per line, each successive line shifted down by `1.5 × height` | none for the supported entities |
| Style groups | no `370` lineweight, no `420` trueColor, no layer `290` plot flag | `370` lineweight, `420` trueColor, and layer `290` plot flag written |
| Handles | none | every handle is regenerated deterministically from `0x100` on each write; `$HANDSEED` is strictly greater than every emitted handle |

R12 output is byte-deterministic and handle-free. R2000 output keeps tables, blocks, entities, and objects on one monotonically increasing handle sequence, so source handles and newly added entities never collide.

Header variables are stored without the `$` prefix. On read, a point/vector variable (group codes `10/20/30`, `11/21/31`, …) is assembled into `[x, y, z]` (z defaults to `0`); other numeric variables keep a scalar when one value is present and an array when repeated numeric values are present; string variables keep their first value. On write, `$EXTMIN` and `$EXTMAX` use `doc.header.EXTMIN` / `doc.header.EXTMAX` when they are valid numeric arrays (at least x and y; z defaults to 0), taking priority over computed bounds; each missing one independently falls back to `doc.bounds()` (z = 0, omitted when the modelspace is empty). R2000 also emits `$HANDSEED`.

A layer's `off` flag maps to the sign of group `62`: on read a negative colour sets `off: true` with `color = abs(value)`, and a positive value sets `off: false`; on write `off: true` emits `-color`. Group `290` maps to `plot` (`0` = false, absent or non-zero = true) in R2000; R12 has no group `290`, so `plot` is not preserved across R12 round trips.

Polyline closed state: on read, a **missing** group `70` is treated as `closed: true` (legacy-exporter compatibility; GOTCHA: this differs from the DXF default of open); an explicit `70` uses bit 0 (`1` closed, `0` open). Both R12 and R2000 writers always emit an explicit group `70` for every polyline. Vertex Z values (group `30`), POLYLINE head elevation (group `30`), LWPOLYLINE elevation (group `38`), and the 3D flag (group `70` bit 8, `AcDb3dPolyline`) are preserved on read and write.

`SPLINE` semantics: `fitPoints` are never copied into or treated as `controlPoints`. Control-point splines read/write control data (`72`, `73`, `40`, optional `41`, `10/20/30`); if fit points are also present, the R2000 writer additionally emits the fit data (`74`, `75`, `11/21/31`) in the same entity so both sets round-trip. Fit-only splines read with `controlPoints: []` plus the `E_DXF_SPLINE_FIT_ONLY` warning and write `72 = 0`, `73 = 0`, `74 = fit count`, `75 = 1`, and `11/21/31` groups. `sampleSpline` returns the fit points as a polygon for fit-only splines and `evalSpline` interpolates them linearly in normalized parameter; control-point splines evaluate the B-spline. On read, wrong knot count generates clamped uniform knots and warning `E_DXF_SPLINE_BAD_KNOTS`; wrong-length or non-positive weights are dropped with warning `E_DXF_SPLINE_BAD_WEIGHTS`. `70` bit 0 reads/writes `closed`.

`INSERT`/`BLOCKS`: the reader collects block definitions and expands top-level `INSERT` entities into ordinary modelspace entities in source order; block definitions are not exposed as `doc.blocks` and writing does not rebuild `BLOCKS`/`INSERT`. Expansion rules:

- Member geometry is transformed by subtracting the block base point, scaling by group `41`/`42`, rotating counter-clockwise by group `50`, and translating by the insertion point `10/20`. Member layer/linetype/colour attributes are preserved, not inherited from the `INSERT` layer.
- Nested `INSERT` is expanded recursively with cycle detection and a maximum depth of 8 (cycles warn `E_DXF_INSERT_CYCLE`, depth overflow warns `E_DXF_INSERT_DEPTH`). Missing block definitions warn `E_DXF_INSERT_MISSING_BLOCK`; empty blocks and unsupported members warn `E_DXF_INSERT_UNSUPPORTED_MEMBER` / `E_DXF_UNSUPPORTED_ENTITY`; successful expansion records `E_DXF_INSERT_EXPANDED`. These expansion notices never throw under `strict`; unsupported entities (including unsupported block members) still do.
- `MINSERT` array counts use group `70`/`71` (default 1) and spacing `44`/`45`; cell offsets `(col × 44, row × 45)` are rotated by the INSERT rotation but not scaled, and identical placements are de-duplicated.
- Supported members transform exactly: `LINE`, `CIRCLE`, `ARC`, `ELLIPSE`, `LWPOLYLINE`, `POLYLINE`, `SPLINE`, `POINT`, `TEXT`, `MTEXT`. Under non-uniform scaling, circles and arcs become exact ellipses/elliptic arcs. Polyline bulges remain bulges under similarity transforms (sign flipped by reflection); under non-similarity transforms each bulged segment is exploded into exact `LINE`/`ELLIPSE`/`ARC` primitives.
- Only the default normal `(0, 0, 1)` is supported. Non-default OCS on an entity or `INSERT` is skipped with `E_DXF_UNSUPPORTED_OCS`; `ELLIPSE` keeps its non-default `extrusion` on the model and emits the same warning without transforming its geometry.
- Unreferenced blocks: when the top-level entity list contains at least one `INSERT`, unreferenced block definitions are skipped with `E_DXF_BLOCK_UNREFERENCED`. When there is no top-level `INSERT` (legacy block-only exports), members of non-layout block definitions are expanded directly in legacy compatibility mode with `E_DXF_BLOCK_UNREFERENCED`. Layout blocks `*Model_Space` / `*Paper_Space` are ignored without warning.

Read skips unsupported entities and records one `DxfReadWarning` per occurrence in `doc.warnings` (entity type, handle when present, line); `strict: true` throws `E_DXF_UNSUPPORTED_ENTITY` instead. A referenced-but-missing layer or linetype is auto-created with defaults (standard pattern for known linetype names) and warned. Byte input is decoded with `TextDecoder` using `options.encoding` (default `utf-8`); `\U+XXXX` escapes are decoded on read. AC1021+ files are typically UTF-8; string input is used as given. TEXT alignment `72`/`73` maps to `halign`/`valign` with the alignment point written as position.

## 5. Error and warning model

Errors are thrown synchronously as `FaijsError` instances with a machine-readable `E_DXF_*` code, the code prefixed to the message, and an optional hint. The script runtime turns a thrown error into `ExecutionResult.failedAt` at the statement boundary. There is no `Result` return wrapper: `readDXF` returns `DxfDocument` directly, and recoverable read findings live in `doc.warnings` as `DxfReadWarning` records (`code` is a `DxfErrorCode` value).

| Code | Raised or recorded when |
|---|---|
| `E_DXF_BAD_SYNTAX` | malformed group-code stream, missing value line, invalid number or structure (message includes line number); binary DXF input |
| `E_DXF_UNSUPPORTED_VERSION` | unknown `$ACADVER` on read or unsupported version on `new` |
| `E_DXF_UNSUPPORTED_ENTITY` | unsupported entity in `strict` mode; a `POLYLINE` with fewer than two vertices; unsupported entity inside a block (warning with block name, error under `strict`); a `SPLINE` with no usable points |
| `E_DXF_UNSUPPORTED_GROUP` | warning for auto-created layers/linetypes and ignored content |
| `E_DXF_UNSUPPORTED_OCS` | warning for a non-default extrusion/OCS on an entity or `INSERT` (entity skipped) |
| `E_DXF_BAD_ARGS` | invalid coordinates, radius, ellipse ratio/axis, attachment, degree, knots, weights, pattern values, or query expression; writing a spline with no usable data |
| `E_DXF_BAD_LAYER` | empty/duplicate/unknown layer name or attempt to remove layer `0` |
| `E_DXF_BAD_LINETYPE` | missing/invalid linetype definition or unknown linetype reference |
| `E_DXF_SPLINE_BAD_KNOTS` | warning: spline knot vector length mismatch; clamped uniform knots regenerated |
| `E_DXF_SPLINE_BAD_WEIGHTS` | warning: spline weights length mismatch or non-positive value; weights dropped |
| `E_DXF_SPLINE_FIT_ONLY` | warning: spline read with fit points only (`controlPoints: []`) |
| `E_DXF_INSERT_EXPANDED` | warning: an `INSERT` was expanded (block name and placement count) |
| `E_DXF_INSERT_MISSING_BLOCK` | warning: `INSERT` references a block that is not defined |
| `E_DXF_INSERT_CYCLE` | warning: cyclic block reference detected and skipped |
| `E_DXF_INSERT_DEPTH` | warning: nested block expansion exceeded depth 8 |
| `E_DXF_INSERT_UNSUPPORTED_MEMBER` | warning: empty block or unsupported member skipped during expansion |
| `E_DXF_BLOCK_UNREFERENCED` | warning: unreferenced block definition skipped or expanded in legacy compatibility mode |
| `E_DXF_3D_POLYLINE` | warning: a 3D polyline / non-zero elevation is skipped by the 2D contour layer unless projection is explicitly requested |

## 6. Known boundaries

`HATCH`, `DIMENSION`, `3DFACE`, `3DSOLID`, and other unmodeled entities are not modeled; they are reported as unsupported warnings on read. Only the default OCS normal `(0, 0, 1)` is supported; non-default extrusions are skipped with `E_DXF_UNSUPPORTED_OCS` (or preserved as diagnostic metadata on `ELLIPSE`) rather than transformed. Binary DXF is rejected. `doc.blocks` is not exposed: blocks are expanded on read and writes emit plain entities. R12 output cannot carry lineweight, trueColor, or layer `290` plot state, and degrades `LWPOLYLINE`, `SPLINE`, `ELLIPSE`, and `MTEXT` as listed above. `TEXT` escaping maps non-ASCII code units to `\U+XXXX` for both versions, and node-side `gbk` decoding depends on the host `TextDecoder` supporting that label.

## 7. Example

```js
const doc = dxf
  .begin({ width: 210, height: 297, unit: 'mm' })
  .layer('visible', { color: 7, lineweight: 50 })
  .layer('hidden', { linetype: 'HIDDEN', pattern: [2.5, -1.2], lineweight: 25 })
  .circle([0, 0], 33)
  .line([-40, 0], [40, 0], { layer: 'visible' })
  .build()
const text = doc.toDXF()
const back = dxf.readDXF(text)
const circles = back.query('CIRCLE')
```

## 8. 2D contour extraction

The kernel-free contour layer turns `DxfDocument` modelspace entities into exact 2D curves and closed loops, and shares loop chaining / nested grouping with the SVG pipeline (`@faicad/faijs/geometry2d`). It never performs self-intersection validation: that stays the single responsibility of `cad.profile` (`buildProfileShape`).

- `dxfDocumentToContours(doc, options?)` maps supported entities to `Curve2dObj`s, chains open curves within `closeTolerance` (default `1e-6`), classifies loops with `classifyNested` (even depth = outer, odd depth = hole, islands inside holes = separate outer groups), and returns `{ loops, groups, byLayer, warnings }`.
- Supported inputs: `LINE`, `LWPOLYLINE` / `POLYLINE` (including bulges and 2D `elevation`/Z handling), `CIRCLE`, `ARC`, `ELLIPSE`, and `SPLINE`. `SPLINE` with control points uses exact B-spline data; fit-only splines sample the fit polyline and emit `E_DXF_SPLINE_FIT_ONLY`; invalid knots emit `E_DXF_SPLINE_BAD_KNOTS`; unsupported or degenerate entities emit `CONTOUR_DEGENERATE` warnings.
- By default 3D polylines and non-zero elevation entities are skipped with `E_DXF_3D_POLYLINE`; pass `project3d: true` to project them onto XY. Layer filters: `layer` or `include` / `exclude` (mutually exclusive), matched case-insensitively unless `caseInsensitive: false`.
- `bulgeToCurve2d(x1, y1, x2, y2, bulge)` converts a DXF bulge segment to an exact arc (`bulge > 0` is counter-clockwise from start to end; `|bulge| > 1` yields a major arc).
- `chainCurvesToLoops` / `classifyContourLoops` / `loopsToBlueprints` are the shared pure 2D helpers; `blueprintToProfileLoop` and `contourLoopToProfileLoop` (from `@faicad/faijs/api`) adapt them to `cad.profile` `ProfileLoop` data. The main integration path passes `Blueprint`s directly to `buildProfileShape` so exact circles, arcs, ellipses and B-splines are preserved.

## 9. Unified extrusion pipeline

`cad.dxfExtrude`, `cad.svgExtrude`, and the exported `dxfToSolid` / `svgToSolid` adapters are thin wrappers over one shared pipeline: new `dxf.readDXF` (or the SVG syntax layer) → pure 2D contours (`dxfDocumentToContours` / `extractSvgContours`) → a single uniform 2D scale step → `buildProfileShape` (the `cad.profile` core) → `buildExtrudeShape` (the `cad.extrude` length-mode core) → optional legacy fuse / `unifySameDomain` and XY centering / Z-bottom alignment. The adapters own no separate face, hole, extrusion, or boolean algorithm.

- `cad.dxfExtrude` preserves its legacy parameters and error codes: `E_DXF_TO_SOLID_BAD_DEPTH`, `E_DXF_TO_SOLID_IMPORT_FAILED` (DXF read/syntax failure), `E_DXF_TO_SOLID_NO_CONTOURS` (no closed contour), `E_DXF_TO_SOLID_FACE_FAILED`, and `E_DXF_TO_SOLID_EXTRUDE_FAILED`. A self-intersecting contour preserves `E_PROFILE_SELF_INTERSECT` from `cad.profile` (decision D3). `targetLongSide` scales the 2D contours once; `depth` is never scaled. The legacy `layer` filter, XY centering, Z-bottom alignment, and single-solid fusing apply only to this compatibility creator.
- `cad.svgExtrude` preserves `E_SVG_TO_SOLID_NO_PATHS`, `E_SVG_TO_SOLID_NO_CLOSED_SUBPATHS`, and `E_SVG_TO_SOLID_NO_SOLIDS`. When both SVG natural width and height are positive, the 2D contours are scaled once to `targetLongSide`; SVGs without a natural size use scale 1. The legacy `unifySameDomain` step remains enabled for SVG compatibility.
- `cad.profile` + `cad.extrude` remain the recommended public path: they never implicitly scale, center, or fuse multiple islands. Given the same 2D contours and depth, volumes, bounding-box dimensions, and topology match the compatibility creators after accounting for their centering/fuse post-processing.
- The legacy `@faicad/faijs/brep/dxf/dxf-import` subpath (and its `parseDxfEntities` / `dxfEntitiesToWires` / `importDxf*` exports) has been removed after the v0.60.0 compatibility release. Use `readDXF` + `dxfDocumentToContours` instead. `cad.load` accepts STEP/BREP model files plus `.svg`/`.dxf` vector drawings; SVG/DXF loads through the pure 2D contour layer and `buildProfileShape`, returning the XY planar profile (face or face compound) for the shared `cad.extrude` pipeline. It never auto-scales, centers, or extrudes. In `handle` display mode the host has no dedicated SVG/DXF parser port yet, so `cad.load` statically rejects vector files with `E_IMPORT_FORMAT_UNSUPPORTED`.

## 10. Migration notes

- **Direct DXF parsing**: replace removed `parseDxfEntities` / `dxfEntitiesToWires` / `importDxfProfiles` calls with `readDXF` → `dxfDocumentToContours` → `loopsToBlueprints` / `blueprintToProfileLoop` (or use the script-facing `cad.load({ file })` → `cad.extrude` path for whole-file import).
- **Extrusion creators**: `cad.dxfExtrude` and `cad.svgExtrude` remain deprecated compatibility paths with their legacy scaling/centering/fuse behavior. New code uses either `cad.load({ file: 'part.dxf' })` + `cad.extrude(profile, { length })` (no implicit scaling) or explicit `cad.profile` + `cad.extrude`. `dxfToSolid` / `svgToSolid` remain thin wrappers over the same profile/extrude cores.
- **Layers and text**: entity attributes default to layer `0`; non-ASCII strings are encoded as `\U+XXXX` escapes on R2000 output; sheetmetal DXF output uses the same `DxfDocument` / `writeDXF` writer, so layers, MTEXT annotations, handles, and `$HANDSEED` share one implementation.
