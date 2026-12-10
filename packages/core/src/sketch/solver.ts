/**
 * M3.2 — SketchSolver interface (D5) with the planegcs WASM backend.
 *
 * faijs depends only on this interface; the WASM implementation is swappable
 * (前文 B R2/R3). Input: parsed sketch geometry + constraints (M3.1 types).
 * Output: solved geometry or a structured failure — the caller (M3.5) decides
 * between solution and initial-value fallback (D2).
 */
import type { Result } from '../api/result';
import type { FcstdSketchGeom, FcstdSketchCon } from './fcstd-types.js';

/**
 * Result of one solver run: the solved geometry plus convergence status and
 * diagnostics for the caller's L0/L1/L2 decision (D2).
 */
export interface FcstdSolveOutcome {
  /** geometry after solve, same order/index as input */
  geoms: FcstdSketchGeom[];
  /** true when the solver reports Success with no conflicts */
  converged: boolean;
  /** diagnostics when not converged */
  reason?: 'conflicting' | 'redundant' | 'failed' | 'unsupported-constraint';
  /** constraint indices the solver flagged */
  problemConstraints: number[];
  /** constraint indices dropped because their GCS shape could not be pushed */
  droppedConstraints: number[];
  /** Phase 4 (G2-3): indices of reference (non-driving) constraints skipped by the solver */
  referenceConstraints?: number[];
  /** Phase 8 (G3-3): indices of partially redundant constraints (over-constrained
   *  but not fully redundant — planegcs flags them separately from fully redundant). */
  partiallyRedundantConstraints?: number[];
}

/**
 * One pre-projected external geometry segment passed to the solver as fixed
 * (immutable) geometry.
 */
export interface ExternalFixedSeg {
  /** negative geoId in link order: -3, -4, ... (GeoEnum.RefExt downward) */
  geoId: number;
  /** the projected sketch-local 2D polyline (immutable to the solver) */
  polyline: [number, number][];
}

/**
 * Solver abstraction (D5): faijs depends only on this interface; the WASM
 * implementation is swappable.
 */
export interface SketchSolver {
  /**
   * Solve constraints against the given geometry. The input geometry's stored
   * coordinates are used as the initial guess (D2 — they are FreeCAD's last
   * solution and the ideal starting point).
   *
   * `external` carries pre-projected fixed geometry (M6.3): immutable 2D
   * polylines that constraints may reference by negative geoId. When a
   * constraint references an external geoId not present here, the solver
   * drops that constraint (recorded in droppedConstraints).
   */
  solve(
    geoms: FcstdSketchGeom[],
    constraints: FcstdSketchCon[],
    external?: ExternalFixedSeg[],
  ): Promise<Result<FcstdSolveOutcome, never>>;
}

/**
 * Constraint types the planegcs backend can express.
 *
 * Phase 4 (G2-5): added SnellsLaw (16) and Text (21). Block (17) is handled
 * by parameter freezing, not by a constraint primitive — it is NOT in this set;
 * the backend filters it before the unsupported check. Weight (19) is also not
 * in this set — the backend does not solve B-spline weights yet; it is recorded
 * as dropped.
 */
export const SUPPORTED_CONSTRAINT_TYPES = new Set<number>([
  1, // Coincident
  2, // Horizontal
  3, // Vertical
  4, // Parallel
  5, // Tangent
  6, // Distance
  7, // DistanceX
  8, // DistanceY
  9, // Angle
  10, // Perpendicular
  11, // Radius
  12, // Equal
  13, // PointOnObject
  14, // Symmetric
  15, // InternalAlignment (G2-1: Phase 5, internal geometry alignment)
  16, // SnellsLaw (G2-5)
  18, // Diameter
  21, // Text (G2-5: non-solving, carried for round-trip)
  100, // ArcAngle (faijs-internal, G2-2: difference on arc angles)
]);

/**
 * Check whether every constraint in a sketch is expressible by the backend.
 *
 * @param constraints - the parsed sketch constraints.
 * @returns true when every constraint's type is in SUPPORTED_CONSTRAINT_TYPES.
 */
export function allConstraintsSupported(constraints: FcstdSketchCon[]): boolean {
  return constraints.every((c) => SUPPORTED_CONSTRAINT_TYPES.has(c.type));
}
