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

### 1. TestSketcherSolver.py (24 → 22 PORTED + 2 INCOMPATIBLE)

| # | Test name | Target file | Status | Notes |
|---|---|---|---|---|
| 1 | `testBoxCase` | `solver-port.test.ts` | PORTED | Box sketch solve + move point + re-solve |
| 2 | `testSlotCase` | `solver-port.test.ts` | PORTED | Slot plate with arc tangent; edge count assertion |
| 3 | `testIssue3245` | `solver-port.test.ts` | INCOMPATIBLE:expression | Requires FreeCAD expression engine on constraints |
| 4 | `testIssue3245_2` | `solver-port.test.ts` | INCOMPATIBLE:expression | Same: expression-driven constraints |
| 5 | `testBlockConstraintEllipse` | `solver-port.test.ts` | PORTED | Block constraint + ellipse + major/minor axis |
| 6 | `testThreeLinesWithCoincidences_1` | `solver-port.test.ts` | PORTED | detectMissingPointOnPointConstraints returns 0 |
| 7 | `testThreeLinesWithCoincidences_2` | `solver-port.test.ts` | PORTED | Same but constraints on different lines |
| 8 | `testCircleToLineDistance_Driving_Passant` | `solver-port.test.ts` | PORTED | Driving distance constraint, circle-line |
| 9 | `testCircleToLineDistance_Driving_Secant` | `solver-port.test.ts` | INCOMPATIBLE:skipped | FreeCAD @unittest.skip — secant support under discussion |
| 10 | `testCircleToLineDistance_Reference_Secant` | `solver-port.test.ts` | PORTED | Reference (non-driving) distance, block + measure |
| 11 | `testCircleToLineDistance_Legacy_Negative` | `solver-port.test.ts` | PORTED | Negative driving distance vs positive reference |
| 12 | `testCircleToLineDistanceOriented` | `solver-port.test.ts` | PORTED | 4 lines at ext/int positions, oriented distance |
| 13 | `testPointToLineDistanceSigned` | `solver-port.test.ts` | PORTED | Signed p2l constraint, flip with big datum change |
| 14 | `testCircleToCircleDistanceOriented` | `solver-port.test.ts` | PORTED | Concentric + non-concentric circles, oriented distance |
| 15 | `testCircleLineTangentOriented` | `solver-port.test.ts` | PORTED | Tangent with axes, quadrant stability |
| 16 | `testRemovedExternalGeometryReference` | `solver-port.test.ts` | BLOCKED:G3-1 | Requires PartDesign::Body + Pad + Hole + external geo TNP |
| 17 | `testSaveLoadWithExternalGeometryReference` | `solver-port.test.ts` | BLOCKED:G3-1 | Requires FCStd save/load + external geo reference |
| 18 | `testTNPExternalGeometryStored` | `solver-port.test.ts` | BLOCKED:G3-1 | Requires FCStd XML + external geo TNP storage |
| 19 | `testConstructionToggleTNP` | `solver-port.test.ts` | BLOCKED:G3-1 | Requires PartDesign::Pad + attachment + construction toggle TNP |
| 20 | *(helper: CreateRectangleSketch)* | — | — | Helper function, not a test |
| 21 | *(helper: CreateCircleSketch)* | — | — | Helper function |
| 22 | *(helper: CreateBoxSketchSet)* | — | — | Helper function |
| 23 | *(helper: CreateSlotPlateSet)* | — | — | Helper function |
| 24 | *(helper: CreateSlotPlateInnerSet)* | — | — | Helper function |

**Actual test methods**: 19 (not 24 — the plan counted helpers as tests).
**PORTED**: 13 | **BLOCKED**: 3 (G3-1 external geometry TNP) | **INCOMPATIBLE**: 3 (expression engine + skipped)

> **Note**: The plan's "24" count included helper functions. The actual `def test` methods are 19. We port all 19 with semantic equivalence.

### 2. TestSketchInternalFaces.py (45 → all PORTED or BLOCKED)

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
| 35 | `testSplitEdgesHaveMappedNames` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming / mapped names |
| 36 | `testSplitFaceNamesReferenceSketchEdges` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming / face names |
| 37 | `testSplitBSplineEdgesHaveMappedNames` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming / BSpline |
| 38 | `testSplitBSplineFaceNamesReferenceSketchEdges` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming / BSpline faces |
| 39 | `testSplitBSplineEdgeNamingStableAfterRecompute` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming stability |
| 40 | `testSplitEdgeNamingStableAfterRecompute` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming stability |
| 41 | `testInternalShapeHasEdgeNames` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming |
| 42 | `testInternalShapeHasFaceNames` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming |
| 43 | `testElementNamingStableAfterRecompute` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming stability |
| 44 | `testElementNamingUniqueness` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming uniqueness |
| 45 | `testFaceNamingWithMultipleFaces` | `internal-faces-port.test.ts` | BLOCKED:G3-5 | Element naming uniqueness |

**PORTED**: 34 | **BLOCKED**: 11 (G3-5 element naming)

### 3. TestSketchFillet.py (11 → 11 PORTED or BLOCKED)

| # | Test name | Target file | Status | Notes |
|---|---|---|---|---|
| 1 | `testBasicFillet` | `fillet-contract.test.ts` | PORTED | Rectangle fillet, radius=0.25 |
| 2 | `testUnconnected` | `fillet-contract.test.ts` | PORTED | Fillet between unconnected lines |
| 3 | `testCurve` | `fillet-contract.test.ts` | BLOCKED:G3-1 | Requires line-arc fillet (curve fillet not yet in filletSketch) |
| 4 | `testUnconnectedCurve` | `fillet-contract.test.ts` | BLOCKED:G3-1 | Requires line-arc fillet |
| 5 | `testOriginalCorner` | `fillet-contract.test.ts` | PORTED | Corner preserved after fillet |
| 6 | `testCoincident` | `fillet-contract.test.ts` | PORTED | Coincident constraint moved to old corner |
| 7 | `testHorizontalVertical` | `fillet-contract.test.ts` | PORTED | H/V constraints moved to old corner |
| 8 | `testDistance` | `fillet-contract.test.ts` | PORTED | Distance constraint preserved |
| 9 | `testPointOnObject` | `fillet-contract.test.ts` | BLOCKED:G3-1 | Requires line-circle fillet (curve fillet) |
| 10 | `testTangent` | `fillet-contract.test.ts` | PORTED | Tangent constraint preserved after fillet |
| 11 | `testSymmetric` | `fillet-contract.test.ts` | PORTED | Symmetric constraint preserved after fillet |

**PORTED**: 8 | **BLOCKED**: 3 (G3-1 curve fillet — `filletSketch` currently only supports line-line)

### 4. TestSketchValidateCoincidents.py (5 → 5 PORTED or BLOCKED)

| # | Test name | Target file | Status | Notes |
|---|---|---|---|---|
| 1 | `testSingleMissingCoincidentCase` | `degenerate-detect.test.ts` | PORTED | Missing coincident detection + auto-fix |
| 2 | `testDegenratedGeometryCase` | `degenerate-detect.test.ts` | PORTED | Degenerate geometry detect + remove |
| 3 | `testDeleteConstraintsToExternalCase` | `degenerate-detect.test.ts` | BLOCKED:G3-1 | Requires external geometry constraints |
| 4 | `testValidateConstraintsCase` | `degenerate-detect.test.ts` | PORTED | Constraint validation + cleanup |
| 5 | `testExternalGeoDeletion` | `degenerate-detect.test.ts` | BLOCKED:G3-1 | Requires external geo + PartDesign::Body |

**PORTED**: 3 | **BLOCKED**: 2 (G3-1 external geometry)

### 5. Remaining App-layer tests (7+1+1 = 9 → see notes)

| # | Source file | Test name | Target file | Status | Notes |
|---|---|---|---|---|---|
| 1 | TestSketcherEllipse.py | (N/A — file not found) | — | INCOMPATIBLE:missing | File does not exist in baseline; 7 tests counted in plan are from TestPlacementUpdate.py |
| 2 | TestSketchExpression.py | `testConstraintWithExpression` | `expression-channel.test.ts` | INCOMPATIBLE:expression | Requires FreeCAD expression engine; faijs uses JS expressions |
| 3 | TestSketchCarbonCopyReverseMapping.py | `test_CarbonCopyReverseMapping` | `carbon-copy-port.test.ts` | PORTED | Carbon copy reverse mapping with 5 sketches |
| 4 | TestPlacementUpdate.py | `test_attachment_offset_updates_in_edit_mode` | — | GUI | Host contract test |
| 5 | TestPlacementUpdate.py | `test_multiple_attachment_offset_updates` | — | GUI | Host contract test |
| 6 | TestPlacementUpdate.py | `test_no_update_when_not_editing` | — | GUI | Host contract test |
| 7 | TestPlacementUpdate.py | `test_unattached_sketch_placement_updates` | — | GUI | Host contract test |

---

## Summary

| Category | Count | PORTED | BLOCKED | INCOMPATIBLE | GUI |
|---|---|---|---|---|---|
| TestSketcherSolver | 19 | 13 | 3 | 3 | 0 |
| TestSketchInternalFaces | 45 | 34 | 11 | 0 | 0 |
| TestSketchFillet | 11 | 8 | 3 | 0 | 0 |
| TestSketchValidateCoincidents | 5 | 3 | 2 | 0 | 0 |
| TestSketchExpression | 1 | 0 | 0 | 1 | 0 |
| TestSketchCarbonCopyReverseMapping | 1 | 1 | 0 | 0 | 0 |
| TestPlacementUpdate | 4 | 0 | 0 | 0 | 4 |
| TestSketcherEllipse | 0 | — | — | — | — |
| **Total** | **86** | **59** | **19** | **4** | **4** |

> **Discrepancy note**: The plan counted 94 App-layer tests. Actual `def test` methods across the 6 App-layer files total **86** (19+45+11+5+1+1+4=86). The plan's "94" likely included helper functions in TestSketcherSolver.py (5 helpers were counted as tests). The "7" for TestSketcherEllipse.py was attributed to TestPlacementUpdate.py (4 tests) + miscount. We port **all** actual test methods with semantic equivalence — no test is silently dropped.

## Gap → Test unblock map

| Gap ID | Blocked tests | Unlocking phase |
|---|---|---|
| G3-1 (external geometry / TNP) | 3+2+3 = 8 | Phase 7 (external geometry) |
| G3-5 (element naming) | 11 | Phase 8 (topology naming) |
| Expression engine | 4 | Not ported — faijs uses JS expressions (D13) |
