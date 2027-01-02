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

Coordinates are millimetres. Angles are radians in memory (`addArc` start/end angles, `addText` rotation) and are converted to DXF degrees only at the codec boundary.

`color` is an ACI index (`0` BYBLOCK, `256` BYLAYER); `trueColor` is a 24-bit RGB integer; `lineweight` is an integer in 1/100 mm (`50` = 0.50 mm, `-1` BYLAYER, `-2` BYBLOCK, `-3` default). Entity defaults are `layer: '0'`, `linetype: 'BYLAYER'`, `lineweight: -1`, `color: 256`.

`dxf.new()` creates layer `0` and six standard linetypes (GB/T 4457.4 / ISO 128 common patterns, mm): `CONTINUOUS` (`[]`), `DASHED` (`[4, -2]`), `HIDDEN` (`[2.5, -1.2]`), `CENTER` (`[8, -1.5, 0, -1.5]`), `DASHDOT` (`[4, -1.5, 0, -1.5]`), `PHANTOM` (`[8, -1.5, 0, -1.5, 0, -1.5]`). Positive pattern elements are dashes, negative are gaps, zero is a dot. Additional linetypes such as `DOT` are created through `doc.linetypes.add`.

## 3. Document model

| API | Behaviour |
|---|---|
| `doc.dxfversion` / `doc.acadRelease` | readonly `'AC1009'`/`'R12'` or `'AC1015'`/`'R2000'` |
| `doc.header` | scalar header variables; defaults `INSUNITS: 4`, `LTSCALE: 1`, `MEASUREMENT: 1` |
| `doc.layers` | `add(name, opts?)`, `get(name)`, `has(name)`, `list()`, `remove(name)`; layer `0` cannot be removed; `opts`: `{ color?, trueColor?, linetype?, lineweight?, plot?, flags? }` |
| `doc.linetypes` | `add(name, { description?, pattern })`, `get(name)`, `has(name)`, `list()` |
| `doc.modelspace()` | single modelspace layout holding entities in creation order |
| `doc.query(filter?)` | object filter `{ type?, layer?, linetype? }` (`type` may be an array) or the mini expression `TYPE`, `*`, `TYPE[layer=="name"]`, `[linetype=="name"]` |
| `doc.bounds()` | `[minX, minY, maxX, maxY]` or `null` for an empty modelspace |
| `doc.toDXF()` | serialized DXF ASCII text |
| `doc.toJSON()` | plain snapshot with `schema: 'faijs/dxf-document/1'` |

Modelspace entity factories: `addLine(start, end, attribs?)`, `addCircle(center, radius, attribs?)`, `addArc(center, radius, startAngle, endAngle, attribs?)`, `addPoint(position, attribs?)`, `addPolyline(points, attribs?)`, `addLwPolyline(points, attribs?)`, `addSpline(input, attribs?)`, `addText(text, position, attribs?)`. Polyline vertices are `[x, y]` or `[x, y, bulge]`; `attribs.closed` defaults to `false`. `addSpline` accepts a control-point array or `{ controlPoints?, fitPoints?, degree?, knots?, weights? }`; when `knots` is omitted a clamped uniform knot vector is generated.

`attribs` accepts `{ layer?, linetype?, lineweight?, color?, trueColor?, lineTypeScale?, invisible? }`; `addText` additionally accepts `{ height?, rotation?, style?, halign?, valign? }`. `layer` must exist in the layer table and `linetype` must exist or be `BYLAYER`/`BYBLOCK`; otherwise the factory throws `E_DXF_BAD_LAYER` / `E_DXF_BAD_LINETYPE`.

`handle` on an entity records the source DXF handle when read from a file; it is informational and is never reused on write.

`doc.bounds()` computes polyline bounds from vertices plus the exact analytic extrema of every bulge arc, including the closing segment of a closed polyline. GOTCHA: DXF bulge is `tan(sweep/4)` with positive sweep counter-clockwise from vertex `i` to `i + 1`; on a left-to-right chord a positive bulge dips below the chord. `SPLINE` bounds use the control-point hull (an upper bound); `TEXT` uses an approximate `0.7 × height × length` box.

The builder `.layer(name, { pattern })` creates or updates the linetype named by `opts.linetype` or, when omitted, by the layer name (uppercased), then assigns it to the layer. An existing linetype's pattern is replaced rather than ignored.

## 4. DXF versions and codec subset

Read accepts `AC1009` (R12) and `AC1015` (R2000); any other `$ACADVER` throws `E_DXF_UNSUPPORTED_VERSION`. Supported entities are `LINE`, `CIRCLE`, `ARC`, `POINT`, `POLYLINE` (+ `VERTEX`/`SEQEND`), `LWPOLYLINE`, `SPLINE`, `TEXT`.

| Aspect | R12 output (`AC1009`) | R2000 output (`AC1015`) |
|---|---|---|
| Geometry | `LINE`, `CIRCLE`, `ARC`, `POINT`, `POLYLINE`, `TEXT` | same plus native `LWPOLYLINE` and `SPLINE` |
| Degradation | `LWPOLYLINE` becomes `POLYLINE`; `SPLINE` is sampled into `POLYLINE` vertices | none for the supported entities |
| Style groups | no `370` lineweight, no `420` trueColor | `370` lineweight and `420` trueColor written |
| Handles | none | every handle is regenerated deterministically from `0x100` on each write; `$HANDSEED` is strictly greater than every emitted handle |

R12 output is byte-deterministic and handle-free. R2000 output keeps tables, blocks, entities, and objects on one monotonically increasing handle sequence, so source handles and newly added entities never collide.

Write header emits `$ACADVER`, `$INSUNITS`, `$LTSCALE`, `$MEASUREMENT`, and (when the modelspace is non-empty) `$EXTMIN`/`$EXTMAX` from `doc.bounds()`; R2000 also emits `$HANDSEED`. On read, a header variable stores the value of its first group-code pair (so `$EXTMIN`/`$EXTMAX` are read as a single scalar); numeric and string header variables are otherwise preserved in `doc.header`.

Read skips unsupported entities and records one `DxfReadWarning` per occurrence in `doc.warnings` (entity type, handle when present, line); `strict: true` throws `E_DXF_UNSUPPORTED_ENTITY` instead. A referenced-but-missing layer or linetype is auto-created with defaults (standard pattern for known linetype names) and warned. Byte input is decoded with `TextDecoder` using `options.encoding` (default `utf-8`); `\U+XXXX` escapes are decoded on read. TEXT alignment `72`/`73` maps to `halign`/`valign` with the alignment point written as position.

## 5. Error and warning model

Errors are thrown synchronously as `FaijsError` instances with a machine-readable `E_DXF_*` code, the code prefixed to the message, and an optional hint. The script runtime turns a thrown error into `ExecutionResult.failedAt` at the statement boundary. There is no `Result` return wrapper: `readDXF` returns `DxfDocument` directly, and recoverable read findings live in `doc.warnings` as `DxfReadWarning` records.

| Code | Raised when |
|---|---|
| `E_DXF_BAD_SYNTAX` | malformed group-code stream, missing value line, invalid number or structure (message includes line number) |
| `E_DXF_UNSUPPORTED_VERSION` | unknown DXF version on `new` or on `$ACADVER` read |
| `E_DXF_UNSUPPORTED_ENTITY` | unsupported entity in `strict` mode; also a `POLYLINE` with fewer than two vertices |
| `E_DXF_UNSUPPORTED_GROUP` | warning code used for auto-created layers/linetypes and ignored content |
| `E_DXF_BAD_ARGS` | invalid coordinates, radius, degree, knots, weights, pattern values, or query expression |
| `E_DXF_BAD_LAYER` | empty/duplicate/unknown layer name or attempt to remove layer `0` |
| `E_DXF_BAD_LINETYPE` | missing/invalid linetype definition or unknown linetype reference |

## 6. Known boundaries

Out of scope and reported as unsupported when read: `ELLIPSE`, `INSERT`/block expansion, `HATCH`, `DIMENSION`, `MTEXT`, `3DFACE`, `3DSOLID`, binary DXF, and DXF R2007+ exclusive features. `doc.blocks` is not exposed. R12 output cannot carry lineweight or trueColor and degrades splines; use R2000 output when those matter. `SPLINE` fit points are kept in memory but not written by the R2000 writer; when an input spline has fit points only, the reader uses the fit points as control points. `POLYLINE`/`LWPOLYLINE` closed state follows group `70` bit 1; a missing `70` group reads as open. `TEXT` escaping maps non-ASCII code units to `\U+XXXX` for both versions, and node-side `gbk` decoding depends on the host `TextDecoder` supporting that label.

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
