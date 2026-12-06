# Agent Note: ops-api-inventory gate rewired into CI (DEC-8 superseded)

Status: implemented

English | [中文](2026-12-06-ops-api-inventory-gate-rewired.zh.md)

## Problem

The ops manual generator (`scripts/gen-ops-api-inventory.ts`) was deprecated on 2026-10-08 (DEC-8, `docs/plans/2026-10-08-assembly-hierarchy-and-export-plan.md`): pulled from every test and gate, its `--check` step removed from the `doc-sync` chain, its coverage guard (`packages/core/src/lang/ops-inventory-coverage.test.ts`) deleted, with the stated intent that `docs/ops-api-inventory.md` become stale residue and the generator be deleted in the future.

Reality diverged from that intent. The manual stayed the live AI/user manual and was manually regenerated at least five times (2026-11-08 … 2026-12-06), while the missing gate let two op commits drift unnoticed: 2026-12-04 added six query ops (`bounds3D` / `faceCount` / `edgeCount` / `vertexCount` / `isSolid` / `shapeType`) without `DERIVED_GROUP` classification, and 2026-12-05 added `beginSketch` without a manual chapter — the generator refuses to run on both counts, and nothing regenerated the manual until the 2026-12-06 P3 sweep fixed the drift by hand. A live document with no gate is the worst of both worlds: it is trusted, and it silently rots.

## Decision

User ruling (2026-12-06): "文档+门禁，接入 CI" — keep both the manual and the gate; DEC-8's deprecate-and-delete route is superseded.

- `check-ops-api-inventory` (`gen-ops-api-inventory.ts --check`) returns to the **head of the `doc-sync` chain** in the root `package.json` (its historical position per the 2026-08-30 note). One change covers all three CI pipelines — `ci.yml` (8/9), `ci.ps1` (8/8), and `ci.sh` (8/8) all run `npm run doc-sync` as their doc stage.
- The deprecation header of `scripts/gen-ops-api-inventory.ts` is replaced with a status header recording the supersession, the history, and the known fragility.
- The old coverage guard is **not** resurrected (it was never matched by any vitest project and never actually ran).
- The follow-up entry in the same-day P3 note (`2026-12-06-chained-docs-sweep`) is updated from "proposed follow-up" to completed, and two stale statements in that note (the pre-smoke builder-example placement) are corrected to match the final landing.

## Known fragility (on record; improvements are follow-ups, not blockers)

- The generator embeds `capability-map.json` and the hand-maintained `DERIVED_GROUP` table; new ops make it refuse to run with limited hints (it threw outright as late as 2026-11-16).
- It partially overlaps `gen-skill-docs.ts` (AI-prompt manual vs user manual); the long-term convergence direction is undecided.

## Alternatives considered

- **Completing DEC-8's original intent: delete the generator and the manual.** Rejected by the user ruling: the manual is the live AI/user manual (five manual regenerations since deprecation); deleting it leaves no per-op reference at all.
- **Keeping the status quo: live manual, manual-only gate.** Rejected: the 2026-12-04/05 drift proved the manual regenerates only when someone remembers; a trusted document with no gate rots silently.
- **Resurrecting the old coverage guard (`ops-inventory-coverage.test.ts`).** Rejected: it was never matched by any vitest project and never actually ran; `--check` in the doc-sync chain is the gate that has proven it can catch this class.

## Consequences

- An op change that forgets to regenerate the manual now fails `npm run doc-sync` locally and the doc stage of all three CI pipelines — the 2026-12-04/05 drift class can no longer land silently.
- DEC-8's "future deletion" of the generator is off the table until explicitly re-ruled; the generator is maintained as the manual's source of truth.
- The `check-ops-api-inventory` step adds one generator run (~seconds) to every doc-sync.
