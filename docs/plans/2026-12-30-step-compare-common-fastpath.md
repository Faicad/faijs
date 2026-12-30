# 2026-12-30 STEP equivalence compare common fast path

## Problem

`compareStepBuffers` proves equivalence of two single-solid STEP shapes by running
two full OCCT boolean cuts (`A - B` and `B - A`). On large analytic/freeform
solids this dominates conversion and verification time:

- `library/063`: ~42 s boolean stage out of ~66 s cold CLI compare (ballpark from
  benchmark baseline; exact numbers live in `faijs-step/bench/step2faijs-perf-history.jsonl`).
- `gears/herringbone_ring_gear`: ~58 s boolean stage out of ~64 s.
- `library/087`: ~1.2 s boolean stage out of ~6.7 s.

## Change

For a single solid on both sides whose bbox/volume/COM/topology gates already
pass, try one OCCT `BRepAlgoAPI_Common` via `kernel.booleanOp(Common, ..., {glue})`
before the two-cut path:

1. `BooleanGlue.Full` (fastest when face geometry is conformal);
2. `BooleanGlue.Shift` (handles near-conformal tolerance differences such as
   `library/063` seam/vertex differences).

Validate that the result is valid, finite, not exceeding `min(volA, volB)`, and
that both residuals `volA - volCommon` and `volB - volCommon` are within
`booleanVolumeTolerance`. Only then take the fast path and report the residuals
as `aMinusB` / `bMinusA`. Otherwise fall back to the existing bidirectional cut
and perturbation logic unchanged, so non-equivalent and degenerate cases keep
their exact old behavior. Report attempts remain 2 (both directed residuals are
derived from the intersection volume).

## Verification

- Existing compare test suite (`step-compare-buffers`, `step-compare-pair`,
  `step-compare-solids`, `compare-solid-pairing`, `boolean-diagnose`).
- New regression test covering common fast path result fields and ensuring a
  mismatched equal-volume box pair still yields `booleanDiff.match === false`.
- Re-run `faijs-step` benchmark before/after on 087/063/herringbone and record
  both rows in `bench/step2faijs-perf-history.jsonl`.
- Rebuild `faijs-native` runtime bundle (`scripts/build-faijs-runtime.mjs`) so
  native headless conversion consumes the optimized runtime.
