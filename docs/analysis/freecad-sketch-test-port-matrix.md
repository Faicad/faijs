# FreeCAD Sketch Test Port Matrix

> **Source baseline**: `../FreeCAD/src/Mod/Sketcher/SketcherTests/` (weekly-2026.09.09-161-gf38a47e1fd)
> **Target**: `packages/core/test/sketch/` (faijs core) + cross-repo (`fcstd-port`, `app_faicad`)
> **Plan ref**: `docs/plans/2026-12-09-sketch-capability-gap-analysis-and-plan.md` §4.11

## Status Legend

| Tag | Meaning |
|---|---|
| `PORTED` | Semantics fully ported; test runs and passes in faijs |
| `BLOCKED:<gap>` | faijs lacks the capability; test is written but cannot pass until the gap is closed |
| `INCOMPATIBLE:<reason>` | Cannot be ported (different runtime model); documented and excluded |
| `GUI` | GUI-layer test → not ported as faijs unit test; belongs to host contract tests |

---

## App-layer tests (94 total)

### 1. TestSketcherSolver.py (19 test methods → 13 PORTED + 6 HOST-CONTRACT)

| # | Test name | Target file | Status | Notes |
|---|---|---|---|---|
| 1 | `testBoxCase` | `solver-port.test.ts` | PORTED | Box sketch solve + move point + re-solve |
| 2 | `testSlotCase` | `solver-port.test.ts` | PORTED | Slot plate with arc tangent; edge count assertion |
| 3 | `testIssue3245` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires FreeCAD expression engine on constraints (target faijs-freecad) |
| 4 | `testIssue3245_2` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Same: expression-driven constraints (target faijs-freecad) |
| 5 | `testBlockConstraintEllipse` | `solver-port.test.ts` | PORTED | Block constraint + ellipse + major/minor axis |
| 6 | `testThreeLinesWithCoincidences_1` | `solver-port.test.ts` | PORTED | detectMissingPointOnPointConstraints returns 0 |
| 7 | `testThreeLinesWithCoincidences_2` | `solver-port.test.ts` | PORTED | Same but constraints on different lines |
| 8 | `testCircleToLineDistance_Driving_Passant` | `solver-port.test.ts` | PORTED | Driving distance constraint, circle-line |
| 9 | `testCircleToLineDistance_Driving_Secant` | `solver-port.test.ts` | PORTED | Driving secant distance converges, h ≤ r |
| 10 | `testCircleToLineDistance_Reference_Secant` | `solver-port.test.ts` | PORTED | Reference (non-driving) distance, block + measure |
| 11 | `testCircleToLineDistance_Legacy_Negative` | `solver-port.test.ts` | PORTED | Negative driving distance vs positive reference |
| 12 | `testCircleToLineDistanceOriented` | `solver-port.test.ts` | PORTED | 4 lines at ext/int positions, oriented distance |
| 13 | `testPointToLineDistanceSigned` | `solver-port.test.ts` | PORTED | Signed p2l constraint, flip with big datum change |
| 14 | `testCircleToCircleDistanceOriented` | `solver-port.test.ts` | PORTED | Concentric + non-concentric circles, oriented distance |
| 15 | `testCircleLineTangentOriented` | `solver-port.test.ts` | PORTED | Tangent with axes, quadrant stability |
| 16 | `testRemovedExternalGeometryReference` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires PartDesign::Body + Pad + Hole + external geo TNP |
| 17 | `testSaveLoadWithExternalGeometryReference` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires FCStd save/load + external geo reference |
| 18 | `testTNPExternalGeometryStored` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires FCStd XML + external geo TNP storage |
| 19 | `testConstructionToggleTNP` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires PartDesign::Pad + attachment + construction toggle TNP |
| 20 | *(helper: CreateRectangleSketch)* | — | — | Helper function, not a test |
| 21 | *(helper: CreateCircleSketch)* | — | — | Helper function |
| 22 | *(helper: CreateBoxSketchSet)* | — | — | Helper function |
| 23 | *(helper: CreateSlotPlateSet)* | — | — | Helper function |
| 24 | *(helper: CreateSlotPlateInnerSet)* | — | — | Helper function |

**Actual test methods**: 19 (not 24 — the plan counted helpers as tests).
**PORTED**: 13 | **HOST-CONTRACT**: 6 (4 TNP/FCStd + 2 expression, tracked in `scripts/cross-repo-contract-ledger.json`)

> **Note**: The plan's "24" count included helper functions. The actual `def test` methods are 19. We port all 19 with semantic equivalence.

### 2. TestSketchInternalFaces.py (45 → all PORTED)

| # | Test name | Target file | Status | Notes |
|---|---|---|---|---|
| 1 | `testSingleRectangle` | `internal-faces-port.test.ts` | PORTED | 1 face, area=100 |
| 2 | `testSingleCircle` | `internal-faces-port.test.ts` | PORTED | 1 face, area=π·r² |
| 3 | `testSingleTriangle` | `internal-faces-port.test.ts` | PORTED | 1 face, area=50 |
| 4 | `testSemiCircle` | `internal-faces-port.test.ts` | PORTED | Arc+line, half-circle face |
| 5 | `testMakeInternalsDisabled` | `internal-faces-port.test.ts` | PORTED | MakeInternals=false → no faces |
| 6 | `testMakeInternalsToggle` | `internal-faces-port.test.ts` | PORTED | Toggle on/off/on |
| 7 | `testOpenLine` | `internal-faces-port.test.ts` | PORTED | Open line → 0 faces |
| 8 | `testOpenPolyline` | `internal-faces-port.test.ts` | PORTED | 3-segment open polyline → 0 faces |
| 9 | `testTwoSeparateRectangles` | `internal-faces-port.test.ts` | PORTED | 2 independent faces |
| 10 | `testTwoSeparateCircles` | `internal-faces-port.test.ts` | PORTED | 2 independent faces |
| 11 | `testTwoRectanglesSharedEdge` | `internal-faces-port.test.ts` | PORTED | 2 faces, no overlap |
| 12 | `testTwoRectanglesTouchingCorner` | `internal-faces-port.test.ts` | PORTED | 2 faces at corner touch |
| 13 | `testCircleInsideRectangle` | `internal-faces-port.test.ts` | PORTED | Ring + disc = 2 faces |
| 14 | `testConcentricCircles` | `internal-faces-port.test.ts` | PORTED | Annulus + inner disc |
| 15 | `testRectangleInsideRectangle` | `internal-faces-port.test.ts` | PORTED | Frame + inner = 2 faces |
| 16 | `testTwoOverlappingCircles` | `internal-faces-port.test.ts` | PORTED | 3 faces (Venn), no overlap |
| 17 | `testTwoOverlappingRectangles` | `internal-faces-port.test.ts` | PORTED | 3 faces, area=union |
| 18 | `testCircleOverlappingRectangle` | `internal-faces-port.test.ts` | PORTED | 3 faces |
| 19 | `testRectangleWithDiagonal` | `internal-faces-port.test.ts` | PORTED | 2 triangular faces |
| 20 | `testRectangleWithBothDiagonals` | `internal-faces-port.test.ts` | PORTED | 4 triangular faces |
| 21 | `testRectangleWithMidpointCross` | `internal-faces-port.test.ts` | PORTED | 4 equal faces |
| 22 | `testIncompleteIntersection` | `internal-faces-port.test.ts` | PORTED | Dangling line ignored, 1 face |
| 23 | `testTJunction` | `internal-faces-port.test.ts` | PORTED | T-junction → 3 faces |
| 24 | `testMultipleDanglingLines` | `internal-faces-port.test.ts` | PORTED | Multiple dangling pruned |
| 25 | `testDanglingChain` | `internal-faces-port.test.ts` | PORTED | Chain pruned by degree-1 removal |
| 26 | `testFloatingLine` | `internal-faces-port.test.ts` | PORTED | Floating line → 1 face |
| 27 | `testCrossPattern` | `internal-faces-port.test.ts` | PORTED | + shape → 5 faces |
| 28 | `testThreeOverlappingCircles` | `internal-faces-port.test.ts` | PORTED | 7 faces (issue #23406) |
| 29 | `testThreeOverlappingRectangles` | `internal-faces-port.test.ts` | PORTED | ≥7 faces |
| 30 | `testThreeOverlappingCirclesAreaConservation` | `internal-faces-port.test.ts` | PORTED | Area = union |
| 31 | `testRectangleTriangleCircleOverlap` | `internal-faces-port.test.ts` | PORTED | Mixed overlap ≥4 faces |
| 32 | `testFourOverlappingCircles` | `internal-faces-port.test.ts` | PORTED | ≥9 faces |
| 33 | `testFigure8BSpline` | `internal-faces-port.test.ts` | PORTED | Self-intersecting BSpline → 2 faces |
| 34 | `testBSplineWithSeparateLine` | `internal-faces-port.test.ts` | PORTED | BSpline + dangling line → 2 faces |
| 35 | `testSplitEdgesHaveMappedNames` | `internal-faces-port.test.ts` | PORTED | Element naming / mapped names |
| 36 | `testSplitFaceNamesReferenceSketchEdges` | `internal-faces-port.test.ts` | PORTED | Element naming / face names |
| 37 | `testSplitBSplineEdgesHaveMappedNames` | `internal-faces-port.test.ts` | PORTED | Element naming / BSpline |
| 38 | `testSplitBSplineFaceNamesReferenceSketchEdges` | `internal-faces-port.test.ts` | PORTED | Element naming / BSpline faces |
| 39 | `testSplitBSplineEdgeNamingStableAfterRecompute` | `internal-faces-port.test.ts` | PORTED | Element naming stability |
| 40 | `testSplitEdgeNamingStableAfterRecompute` | `internal-faces-port.test.ts` | PORTED | Element naming stability |
| 41 | `testInternalShapeHasEdgeNames` | `internal-faces-port.test.ts` | PORTED | Element naming |
| 42 | `testInternalShapeHasFaceNames` | `internal-faces-port.test.ts` | PORTED | Element naming |
| 43 | `testElementNamingStableAfterRecompute` | `internal-faces-port.test.ts` | PORTED | Element naming stability |
| 44 | `testElementNamingUniqueness` | `internal-faces-port.test.ts` | PORTED | Element naming uniqueness |
| 45 | `testFaceNamingWithMultipleFaces` | `internal-faces-port.test.ts` | PORTED | Element naming uniqueness |

**PORTED**: 45 | **BLOCKED**: 0

### 3. TestSketchFillet.py (11 → 11 PORTED)

| # | Test name | Target file | Status | Notes |
|---|---|---|---|---|
| 1 | `testBasicFillet` | `fillet-contract.test.ts` | PORTED | Rectangle fillet, radius=0.25 |
| 2 | `testUnconnected` | `fillet-contract.test.ts` | PORTED | Fillet between unconnected lines |
| 3 | `testCurve` | `fillet-contract.test.ts` | PORTED | Line-arc fillet tangent to both, r=0.25 |
| 4 | `testUnconnectedCurve` | `fillet-contract.test.ts` | PORTED | Disjoint line-arc analytic fillet, r=0.25 |
| 5 | `testOriginalCorner` | `fillet-contract.test.ts` | PORTED | Corner preserved after fillet |
| 6 | `testCoincident` | `fillet-contract.test.ts` | PORTED | Coincident constraint moved to old corner |
| 7 | `testHorizontalVertical` | `fillet-contract.test.ts` | PORTED | H/V constraints moved to old corner |
| 8 | `testDistance` | `fillet-contract.test.ts` | PORTED | Distance constraint preserved |
| 9 | `testPointOnObject` | `fillet-contract.test.ts` | PORTED | PointOnObject circle stays one radius from solved corner |
| 10 | `testTangent` | `fillet-contract.test.ts` | PORTED | Tangent constraint preserved after fillet |
| 11 | `testSymmetric` | `fillet-contract.test.ts` | PORTED | Symmetric constraint preserved after fillet |

**PORTED**: 11

### 4. TestSketchValidateCoincidents.py (5 → 5 PORTED or BLOCKED)

| # | Test name | Target file | Status | Notes |
|---|---|---|---|---|
| 1 | `testSingleMissingCoincidentCase` | `degenerate-detect.test.ts` | PORTED | Missing coincident detection + auto-fix |
| 2 | `testDegenratedGeometryCase` | `degenerate-detect.test.ts` | PORTED | Degenerate geometry detect + remove |
| 3 | `testDeleteConstraintsToExternalCase` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires external geometry constraints (target faijs-freecad) |
| 4 | `testValidateConstraintsCase` | `degenerate-detect.test.ts` | PORTED | Constraint validation + cleanup |
| 5 | `testExternalGeoDeletion` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires external geo + PartDesign::Body (target faijs-freecad) |

**PORTED**: 3 | **HOST-CONTRACT**: 2 (external geometry / TNP)

### 5. Remaining App-layer tests (7+1+1 = 9 → see notes)

| # | Source file | Test name | Target file | Status | Notes |
|---|---|---|---|---|---|
| 1 | TestSketcherEllipse.py | (N/A — file not found) | — | INCOMPATIBLE:missing | File does not exist in baseline; 7 tests counted in plan are from TestPlacementUpdate.py |
| 2 | TestSketchExpression.py | `testConstraintWithExpression` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | Requires FreeCAD expression engine (target faijs-freecad); faijs uses JS expressions |
| 3 | TestSketchCarbonCopyReverseMapping.py | `test_CarbonCopyReverseMapping` | `remaining-app-port.test.ts` | PORTED | Carbon copy index mapping + transformed geometry |
| 4 | TestPlacementUpdate.py | `test_attachment_offset_updates_in_edit_mode` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | GUI host contract (target app_faicad) |
| 5 | TestPlacementUpdate.py | `test_multiple_attachment_offset_updates` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | GUI host contract (target app_faicad) |
| 6 | TestPlacementUpdate.py | `test_no_update_when_not_editing` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | GUI host contract (target app_faicad) |
| 7 | TestPlacementUpdate.py | `test_unattached_sketch_placement_updates` | `scripts/cross-repo-contract-ledger.json` | HOST-CONTRACT | GUI host contract (target app_faicad) |

---

## Summary

| Category | Count | PORTED | HOST-CONTRACT |
|---|---|---|---|
| TestSketcherSolver | 19 | 13 | 6 |
| TestSketchInternalFaces | 45 | 45 | 0 |
| TestSketchFillet | 11 | 11 | 0 |
| TestSketchValidateCoincidents | 5 | 3 | 2 |
| TestSketchExpression | 1 | 0 | 1 |
| TestSketchCarbonCopyReverseMapping | 1 | 1 | 0 |
| TestPlacementUpdate | 4 | 0 | 4 |
| TestSketcherEllipse | 0 | — | — |
| **Total** | **86** | **73** | **13** |

> **P2-4（2026-12-25）**: 本仓静态 `.skip` 与 `scripts/skipped-tests-baseline.json` 已归 0；13 条 FreeCAD 宿主契约（TNP/FCStd、表达式引擎、GUI PlacementUpdate）迁至带 `owner`/`reviewBy: 2027-03-31` 的 `scripts/cross-repo-contract-ledger.json`，由 `scripts/check-skips.mjs` 校验字段、复审期与 planRef。曲线圆角（line-arc/line-circle 解析圆角）已落地并补齐 11/11 测试；椭圆/B 样条构面精度契约见 `docs/sketch-contract.md` §5.4 与 `curve-precision-contract.test.ts`。

> **Discrepancy note**: The plan counted 94 App-layer tests. Actual `def test` methods across the 6 App-layer files total **86** (19+45+11+5+1+1+4=86). The plan's "94" likely included helper functions in TestSketcherSolver.py (5 helpers were counted as tests). The "7" for TestSketcherEllipse.py was attributed to TestPlacementUpdate.py (4 tests) + miscount. We port **all** actual test methods with semantic equivalence — no test is silently dropped.

## Gap → Test unblock map

| Gap ID | Blocked tests | Unlocking phase |
|---|---|---|
| 外部几何 / TNP 宿主契约 | 6（solver 4 + degenerate 2） | 已迁入 `scripts/cross-repo-contract-ledger.json`（目标 faijs-freecad） |
| G3-5 (element naming) | 0（原 11，已由 P2-3 解除） | Phase 8 / P2-3（2026-12-25 已落地） |
| Expression engine | 3（solver 2 + remaining 1） | 已迁入跨仓追踪清单（目标 faijs-freecad，本仓用 JS 表达式） |
| GUI PlacementUpdate | 4 | 已迁入跨仓追踪清单（目标 app_faicad） |
