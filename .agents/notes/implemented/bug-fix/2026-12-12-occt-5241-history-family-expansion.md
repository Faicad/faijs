# occt-wasm 5.24.1 history family expansion (12→21)

Status: implemented

English | [中文](2026-12-12-occt-5241-history-family-expansion.zh.md)

## Decision

Updated `phase0-kernel-probes.test.ts` baseline from 12 to 21 `*WithHistory` members after occt-wasm upgrade from 5.6.0 to 5.24.1.

## Facts

occt-wasm 5.24.1 exposes **21** `*WithHistory` methods on the kernel object (confirmed by runtime enumeration of own + inherited property names). The 9 new members are:

1. `extrudeWithHistory`
2. `revolveWithHistory`
3. `pipeWithHistory`
4. `sweepWithHistory`
5. `loftWithHistory`
6. `draftWithHistory`
7. `transformWithHistory`
8. `unifySameDomainWithHistory`
9. `chamferDistAngleWithHistory`

The healing family (`heal` / `simplify` / `fix` / `sew` / `repair`) is still empty in the history family — branch B of the §7 probe remains valid.

## What did not change

`evolution-bindings.test.ts` was checked and does NOT need updating: it asserts existence + behavior of the 12 Phase 0.1 bound variants (a subset), not completeness. It still passes on 5.24.1.

## Future opportunity

`sweep` / `loft` / `extrude` now have authoritative kernel history (`sweepWithHistory`, `loftWithHistory`, `extrudeWithHistory`). The naming architecture previously assumed these ops had no history and could only do geometric accounting (`c02e141` premise). This can now be upgraded to use authoritative history — but that is an independent feature, out of scope for this test-fix round.
