/**
 * @faicad/faijs/sketch — faijs sketch & constraint capability.
 *
 * The canonical sketch model (§4) plus:
 * - `solveSketch` — canonical entry to the planegcs pipeline;
 * - `sketchFaces` — solve + contour + core face construction;
 * - the FCStd solve pipeline (`SketchSolver` / `extractContours` / `classifySketch`);
 * - the `cad.createSketch` script-face op (legacy alias `cad.sketch`).
 *
 * The cad namespace is now fully assembled inside `createApiNamespace()`;
 * hosts no longer need to merge/register sketch symbols. Solver wasm is
 * injected via `setSketchSolverInitFn()` (see `./solver-loader`).
 *
 * Node-only symbols (`planegcsWasmPath`, `createNodePlanegcsSolver`) are
 * deliberately NOT re-exported from this entry — `./node.js` statically
 * imports `node:module` / `node:path`, and a static re-export would drag
 * `node:*` into browser/worker bundles. They live on the dedicated
 * `@faicad/faijs/sketch/node` subpath (guarded by
 * `test/sketch/sketch-entry-browser.test.ts`).
 */

// ── canonical model (§4) ──
export type {
  At, Ref, SketchGeom, SketchConstraint, SketchConstraintKind, SketchInput,
  SolveStatus, SolveOutcome, ConflictDetail, SolveMode, SketchWarning,
} from './canonical.js'
export { solveModeOf } from './canonical.js'

// ── projection table (§4.5) ──
export {
  SketchProjectionError,
  atToFreeCad, atFromFreeCad, atToCadQuery, atFromCadQuery,
  buildTagIndex, refToFreeCad,
  toFreeCadGeoms, fromFreeCadGeoms,
  toFreeCadConstraints, fromFreeCadConstraints,
  CONSTRAINT_KIND_TO_CADQUERY, CADQUERY_TO_CONSTRAINT_KIND,
  constraintKindToCadQuery, constraintKindFromCadQuery,
} from './project.js'
export type { ProjectedConstraints, UnmappedConstraint, FromFreeCadConstraints } from './project.js'

// ── solve + faces ──
export { solveSketch } from './solve.js'
export type { SolveSketchOptions } from './solve.js'
export { sketchFaces, shapeFromSolved, shapeFromGeoms, sketchElementReverseMap } from './faces.js'
export type { SketchFacesOptions } from './faces.js'

// ── semantic shape surface (`cad.createSketch({ shapes })`) ──
export {
  expandShapes, nextShapeTag, shapeHandles, dragShapeHandle, handleForGeomControl,
  refsOfConstraint,
  SketchShapeError,
  rectCorners, regularPolygonVertices, slotOutline, trapezoidCorners, clampedUniformKnots,
  arcPoints, arcSweep,
} from './shapes.js'
export type {
  SketchShape, SketchMode, ShapeBase, ShapeSpan, ExpandedShapes,
  ShapeHandle, ShapeHandleKind, GeomControl, Pt2,
} from './shapes.js'

// ── serialize dimension spec (`cad.createSketch` unit-aware codegen) ──
export { shapesDimSpec, constraintsDimSpec, sketchDimSpec, contoursDimSpec } from './dim-spec.js'

// ── attachment MapMode (Phase 8, G4-3) ──
export { attachTo, ALL_MAP_MODES } from './attach.js'
export type { MapMode, Frame, SupportShape } from './attach.js'

// ── external geometry (Phase 7, G3-5/G4-4) ──
export {
  externalToPolyline, externalToPolylines, fromSketchGeom,
  makeExternalGeoms,
} from './external-geometry.js'
export type { ExternalGeometry, ProjectionResult } from './external-geometry.js'

// ── degenerate geometry detection (Phase 8, G3-3) ──
export {
  detectDegenerateGeoms, removeDegenerateGeoms,
} from './validate-degenerate.js'
export type { DegenerateType, DegenerateIssue, DegenerateDetectionResult } from './validate-degenerate.js'

// ── sketch editing pure functions (Phase 7, G3-1) ──
export {
  splitSketch, joinSketch, intersectSketch, deleteGeoms,
  cloneGeoms, rotateGeoms, mirrorGeoms, transformSketch, mergeSketch,
  filletSketch, chamferSketch, trimSketch, extendSketch, offsetSketch,
  rectangularArraySketch, carbonCopy, symmetrySketch,
} from './edit.js'
export type { Pt2 as EditPt2, EditResult } from './edit.js'

// ── bspline editing on sketch declarations (Phase 6, G3-4) ──
export {
  elevateBSplineDegree, insertBSplineKnot, removeBSplineKnot,
  convertToBSpline, setBSplineKnotMultiplicity, reduceBSplineDegree,
} from './bspline-edit.js'

// ── auto-constrain (Phase 7, G3-2) ──
export {
  detectMissingPointOnPointConstraints,
  detectMissingVerticalHorizontalConstraints,
  detectMissingEqualityConstraints,
  autoConstrain,
  analyseMissingPointOnPointCoincident,
  makeMissingPointOnPointCoincident,
  makeMissingEquality,
  makeMissingVerticalHorizontal,
  autoRemoveRedundants,
  exposeInternalGeometry,
  deleteUnusedInternalGeometry,
} from './auto-constrain.js'
export type { CoincidentAnalysis, AutoRemoveResult } from './auto-constrain.js'

// ── FCStd solve pipeline (consumed by the fcstd port) ──
export type { SketchSolver, FcstdSolveOutcome, ExternalFixedSeg } from './solver.js'
export { SUPPORTED_CONSTRAINT_TYPES, allConstraintsSupported } from './solver.js'
export { createPlanegcsSolver, PlanegcsSolver } from './planegcs-backend.js'
export type { PlanegcsSolverOptions } from './planegcs-backend.js'
export { extractContours } from './contour.js'
export type { Contour, ContourSeg } from './contour.js'
export { evalBSpline, sampleBSpline, bsplineToSegments } from './bspline.js'
export type { BSPole, BSplineCurveData } from './bspline.js'
export { anchorPoints, maxPointDistance, classifySketch } from './verify.js'
export type { SketchVerdict } from './verify.js'
export {
  ConstraintType, CONSTRAINT_NAMES, GeoId, PointPos,
} from './fcstd-types.js'
export type {
  FcstdSketchGeom, FcstdGeoRef, FcstdSketchCon, FcstdParsedSketch,
} from './fcstd-types.js'

// ── cad.createSketch op (legacy alias `sketch` = same callable body) ──
export {
  createSketch, sketch, SKETCH_OP_NAME, SKETCH_OP_ALIASES,
  assertSketchParams, installSketchSolver, uninstallSketchSolver,
  setSketchDiagnosticSink, setSketchWarningSink,
} from './op.js'
export type { SketchParams } from './op.js'
export {
  setSketchSolverInitFn, initSketchSolver,
} from './solver-loader.js'