# occt-wasm 5.24.1 BREP regression triage (sweep K6b + shell on chamfer/fillet)

Status: implemented

English | [中文](2026-12-12-occt-5241-brep-regression-triage.zh.md)

## Decision

Two occt-wasm 5.24.1 kernel regressions triaged and archived in tests. Neither is fixable on the faijs side — both are kernel behavior changes that require upstream resolution.

## K6b: sweep rightCorner produces non-solid when profile is not placed

**Symptom**: `sweepRaw` with `transitionMode: 'rightCorner'` (no `withContact`/`withCorrection`) produces a non-solid (open shell / degenerate shape). `getVolume` throws `Bnd_Box is void`.

**5.6.0 behavior**: Produced a valid solid with volume ratio 0.9569 (poly4) / 0.9425 (poly16) of the analytic value.

**Probe findings**: Execution "succeeds" (no error) but output has W=no (non-manifold), only 6 faces, no volume value.

**Resolution**: K6b test changed to archive-style assertion (expect error on bare path, like K6c). The placed path (`withContact + withCorrection`) still produces correct volumes and is verified as before.

**Side fix**: `measure()` function in `sweep-kernel-behavior.test.ts` wrapped geometric queries in try-catch so that non-solid outputs return `{ error }` instead of crashing the test runner.

## Shell on chamfer+fillet stacked geometry

**Symptom**: `shell(fillet(chamfer(box)))` with any box size (20³/30³/50³) and any chamfer/fillet parameters reports "the solid is too thin for this depth".

**5.6.0 behavior**: Worked correctly on 20³ box with chamfer 1mm + fillet 2mm + shell 1mm.

**Probe findings**: The error persists regardless of box size, chamfer width, fillet radius, or shell thickness — 5.24.1's BRepOffset rejects shell on any chamfer+fillet stacked geometry.

**Resolution**: Test changed to `fillet(chamfer(fillet(box)))` — three inline layers with edge selectors on different axis edges (|Z, |X, |Y). This preserves the F8 verification intent (named/inline writeform topological equivalence + selector role table reading) without triggering the 5.24.1 shell regression.

## Open issues

Both are kernel regressions in occt-wasm 5.24.1 that cannot be fixed faijs-side:
1. BRepOffsetAPI_MakePipeShell rightCorner transition produces non-solid on unplaced profiles
2. BRepOffset rejects shell on chamfer+fillet stacked geometry regardless of parameters

Upstream bug reports should be filed against occt-wasm for both issues.
