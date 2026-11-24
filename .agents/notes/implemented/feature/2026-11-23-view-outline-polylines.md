# Agent Note: View outline polylines (`viewPolylines`)

Status: implemented

English | [中文](2026-11-23-view-outline-polylines.zh.md)

## Problem

A drawing-side consumer (the 2D engineering-drawing project) needs the **visible outline of a model from a given orthographic direction as a point sequence**, so it can overlay the projected geometry on the drawing's ink and measure the mismatch. `projectView` / `projectSheet` cannot serve that: they return SVG path strings whose coordinate frame is only documented in prose (`flipY`, fit-to-canvas, sheet layout), and an SVG path carries no notion of "which edge this is".

Three facts had to be settled by measurement rather than by reading code, because they decide whether the consumer can work at all:

1. Whether the HLR edge groups can be read **per edge** (arc-length sampling needs `curveParameters` / `curveLength` on an edge handle, and those handles only live while the compound does).
2. Whether the outlines the consumer must match are actually split across the `sharp` and `outline` groups — if they were not, taking either group would do.
3. What faijs' view names mean. The consumer thinks in **observer directions** ("view from the top"); faijs names the **plane the projection sits on**.

## Decision

Add a host-side TS API `viewPolylines(shape, view, { system?, step? })` under `api/view/outline/`, exported through `@faicad/faijs/api/view`, plus a `faijs-cli outline` subcommand that writes the same data as JSON.

- **Edge domain only.** The result is `Point2d[][]` in the projection plane (mm, origin at the plane centre, arc-length spaced). No analytic curve recovery, no 2D parametric representation, no nesting/outer-loop filtering — inner hole rims are thick solid lines on a drawing too, so filtering them would delete the very features the consumer compares.
- **`visibleSharp ∪ visibleOutline`**, one polyline per edge; `counts.{sharp,outline}` reports the split. The union is not cosmetic: measured on a cylinder, the front view's two vertical silhouettes come from **different groups** (one `sharp`, one `outline`) — either group alone is half the outline.
- **Arc-length sampling, not parameter-space.** `line` and `circle` are sampled linearly in the parameter domain (for those two kinds the parameter is affine in arc length); everything else (ellipse, bspline) is re-parameterised numerically: dense parameter samples build an arc-length table, then the target points are looked up in it. The plan's warning is encoded in the code path split, not just in a comment.
- **Close the gap the plan left for the consumer**: each view also reports `system`, `faijsView`, `stepMm`, `uAxis`, `vAxis`, `bboxMm`. Without the plane basis the consumer cannot convert its own coordinate domain unambiguously (`top` and `bottom` are 180° apart, and `left`/`right` differ the same way).
- **Fail loud where the data does not exist**: brepkit reports only visible/hidden, so outline grouping is impossible there — `E_ENGINE_UNSUPPORTED` instead of silently returning the visible set.
- **Not in `cad.*`**: `Edge` handles cannot cross the op boundary, so this is a host API only.

## Implementation map

| Piece | File |
|---|---|
| Types (`ViewPolylines`, `OrthoView`, `ProjectionSystem`) | `api/view/outline/types.ts` |
| Observer name ↔ faijs view name, `viewAtSlot` | `api/view/outline/views.ts` |
| HLR edge extraction, engine gate, handle lifetime | `api/view/outline/hlr.ts` |
| Per-edge arc-length sampling | `api/view/outline/sample.ts` |
| `viewPolylines` + re-exports | `api/view/outline/index.ts` |
| CLI `outline` (JSON contract) | `node-host/cli.ts` |

## Key findings (measured, not read)

- Box 20×30×40, `front`: 4 polylines, `sharp` 4, bbox exactly `[-10,-20,10,20]`; every chord equals `step` to 1e-9; the four polylines' endpoints coincide at the four corners to ≤1e-9 mm.
- Cylinder R10 H30, `front`: `sharp` 3 + `outline` 1 — the union is load-bearing.
- Cylinder R10 H30, top view: one polyline of `⌈2π·10/0.1⌉ = 629` points, all on R10, chord/step within 1%. The closed rim drops its duplicate end point (629, not 630).
- `--step 1` on the 40 mm edge yields 41 points — the step parameter reaches the sampler.
- case2's real part script through the CLI: 6 views in one JSON; `front` 10 polylines / `top` 19 / `right` 14.

## Alternatives considered

- **Reusing the SVG path coordinates** (`projectViewSvg`): rejected — the transform into path space (fit + flipY) is lossy and undocumented per call, and the path cannot say which edge produced it. The consumer needs distances in mm, not layout coordinates.
- **Returning 3D world edges and projecting on the consumer side**: rejected — the consumer would re-implement HLR (visibility, silhouette generation), i.e. duplicate the only thing faijs is authoritative about.
- **Filtering to the outer loop inside faijs** (`OuterWire()`): rejected — a drawing shows inner holes as thick solid lines; deleting them makes the comparison blind exactly where models fail most often (hole placement).
- **Sampling in the parameter domain for all curve kinds**: rejected — for an ellipse the parameter is not affine in arc length, so point spacing would vary with position while the consumer assumes uniform spacing.
- **Silently returning the visible set on brepkit**: rejected — a half-outline that looks complete is worse than a stated error.

## Consequences

- 10 new tests in `test/api/view/view-outline.test.ts` pin the union, the sampling, the endpoint coincidence, the mm frame, the parameter pass-through, the structured errors and the name mapping; `npm run typecheck`, `npm run lint` and `npm run check-api-coverage` pass.
- The plan's `fillet → 8 polylines` assertion is **not** in the suite: `cad.fillet` takes topological edge refs, not ordinals, and building that fixture is out of scope for this API. Fillet arcs are `circle` edges and go through the same sampler, which the cylinder case covers.
- The drawing-side consumer gets a single JSON contract (`docVersion/kind/source/part/views[]`); its overlay numbers can be reproduced from that file alone.
