/**
 * canonical — the faijs canonical sketch model (§4 of the sketch library plan).
 *
 * One model, projected outward: the FreeCAD side (`fcstd-types.ts`) and the
 * CadQuery side (`./project.ts`) are projections of this shape, not parallel
 * implementations. Geometry declarations carry coordinates that ARE the solve
 * initial guess; constraints pull them exact.
 *
 * Lengths are in mm. **Every angular quantity is in radians** — arc angles
 * (`a0`/`a1`), `ellipse.angle` and the `angle` constraint's `value` alike; they
 * are consumed by `Math.cos`/`Math.sin` and handed to planegcs unchanged (which
 * works in radians). Measured, not assumed: an `angle` constraint of `Math.PI/2`
 * solves to 90°, while `90` solves to 5.7°. Hosts that display degrees convert
 * at their own boundary.
 */

/**
 * A position on an element. `number` is the 0..1 parametric position (0 =
 * start, 1 = end, 0.5 = arc/line midpoint). `'center'` is the circle/arc/ellipse
 * centre — semantically distinct from `'mid'`.
 */
export type At = number | 'start' | 'end' | 'mid' | 'center'

/** An element reference: `tag` (named) or `index` (array position); `at` omitted = whole element. */
export type Ref = { tag: string; at?: At } | { index: number; at?: At }

/**
 * Canonical sketch geometry. Supports `line` + `circle` + `arc` + `ellipse` +
 * `point` + `bspline` (ellipse/point reopened 2026-09-28, bspline 2026-09-29 —
 * the solver chain already consumed all three; only the op-entry schema was
 * narrower than the chain).
 *
 * `construction` (2026-09-30): reference geometry — symmetry axes, centrelines,
 * helper lines the constraints may be tied to but that must NOT become part of
 * the profile loop. It participates in the solve exactly like any other geom
 * (its whole point is to anchor constraints) and is filtered out of contour
 * extraction (`contour.ts`), which is what keeps a reference line's (often
 * arbitrary) coordinates from invading the profile chain.
 */
/**
 * Common optional fields for geometry (Phase 4: G4-1/G4-6).
 *
 * - `id`: FreeCAD geometry numeric ID (stable across read/write).
 * - `virtual`: when `true`, the geometry lives in the virtual space
 *   (FreeCAD `IsInVirtualSpace`); it still participates in solving but is
 *   skipped when building the profile face.
 */
export interface GeomMeta {
  id?: number
  virtual?: boolean
}

/**
 * Canonical sketch geometry — a discriminated union of all geometry kinds
 * supported by the sketch model. Each variant carries optional `tag`,
 * `construction`, and {@link GeomMeta} fields.
 */
export type SketchGeom =
  | ({ tag?: string; construction?: boolean; kind: 'line'; x1: number; y1: number; x2: number; y2: number } & GeomMeta)
  | ({ tag?: string; construction?: boolean; kind: 'circle'; cx: number; cy: number; r: number } & GeomMeta)
  | ({ tag?: string; construction?: boolean; kind: 'arc'; cx: number; cy: number; r: number; a0: number; a1: number; ccw?: boolean } & GeomMeta)
  | ({ tag?: string; construction?: boolean; kind: 'point'; x: number; y: number } & GeomMeta)
  | ({ tag?: string; construction?: boolean; kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number; a0?: number; a1?: number; /** major-axis rotation, radians */ angle?: number } & GeomMeta)
  | ({ tag?: string; construction?: boolean; kind: 'bspline'; poles: { x: number; y: number }[]; knots: number[]; degree: number; periodic?: boolean; /** Phase 3 (G1-3): rational B-spline weights */ weights?: number[] } & GeomMeta)
  | ({ tag?: string; construction?: boolean; kind: 'hyperbola'; cx: number; cy: number; /** major radius (transverse semi-axis) */ major: number; /** minor radius (conjugate semi-axis) */ minor: number; /** major-axis rotation, radians */ angle?: number; /** parameter interval start (hyperbolic parameter, not angle) */ u0: number; /** parameter interval end */ u1: number } & GeomMeta)
  | ({ tag?: string; construction?: boolean; kind: 'parabola'; /** vertex x */ vx: number; /** vertex y */ vy: number; /** axis direction, radians */ angle?: number; /** focal distance */ focal: number; /** parameter interval start */ u0: number; /** parameter interval end */ u1: number } & GeomMeta)

/**
 * Common optional fields shared by all constraint kinds.
 *
 * Phase 4 (G2-3/G2-4/G4-1/G4-6):
 * - `driving` (default `true`): when `false`, the constraint is a reference
 *   (measurement) constraint — it does NOT participate in solving; its
 *   measured value is returned in `SolveOutcome.referenceValues`.
 * - `name`: FreeCAD constraint name (for named lookup / expression engine).
 * - `id`: FreeCAD constraint numeric ID (stable across read/write).
 * - `virtual`: when `true`, the constraint lives in the virtual space
 *   (FreeCAD `IsInVirtualSpace`); it still participates in solving.
 * - `constraintOrientation`: FreeCAD `ConstraintOrientations` — NOT the same
 *   as the canonical `orientation` constraint (which is a 1-ref absolute
 *   angle). This field selects internal/external tangent, CW/CCW angle, etc.
 */
export interface ConstraintMeta {
  driving?: boolean
  name?: string
  id?: number
  virtual?: boolean
  constraintOrientation?: 'counterClockwise' | 'clockwise' | 'internal' | 'external'
}

/** Canonical constraint kinds (string enums; integer enums only appear at projection boundaries). */
export type SketchConstraint =
  | ({ kind: 'fixed'; of: Ref } & ConstraintMeta)
  | ({ kind: 'coincident'; a: Ref; b: Ref } & ConstraintMeta)
  | ({ kind: 'horizontal'; of: Ref } & ConstraintMeta)
  | ({ kind: 'vertical'; of: Ref } & ConstraintMeta)
  | ({ kind: 'parallel'; a: Ref; b: Ref } & ConstraintMeta)
  | ({ kind: 'perpendicular'; a: Ref; b: Ref } & ConstraintMeta)
  | ({ kind: 'tangent'; a: Ref; b: Ref } & ConstraintMeta)
  | ({ kind: 'distance'; a: Ref; b: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'distanceX'; a: Ref; b: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'distanceY'; a: Ref; b: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'length'; of: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'angle'; a: Ref; b: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'orientation'; of: Ref; dir: [number, number] } & ConstraintMeta)
  | ({ kind: 'radius'; of: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'diameter'; of: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'arcAngle'; of: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'equal'; a: Ref; b: Ref } & ConstraintMeta)
  | ({ kind: 'pointOnObject'; p: Ref; on: Ref } & ConstraintMeta)
  | ({ kind: 'symmetric'; p1: Ref; p2: Ref; about: Ref } & ConstraintMeta)
  // Phase 4 new constraint kinds (G2-5/G2-9)
  | ({ kind: 'block'; of: Ref } & ConstraintMeta)
  | ({ kind: 'weight'; pole: Ref; value: number } & ConstraintMeta)
  | ({ kind: 'snellsLaw'; n1: Ref; n2: Ref; ray1: Ref; ray2: Ref; ratio: number } & ConstraintMeta)
  | ({ kind: 'text'; text: string; anchor: Ref } & ConstraintMeta)
  // Phase 5 (G2-1): InternalAlignment — 11 non-zero subtypes from FreeCAD Constraint.h:79-92
  | ({ kind: 'internalAlignment'; sub: InternalAlignmentSub; refs: Ref[] } & ConstraintMeta)

/**
 * FreeCAD `InternalAlignmentType` subtypes (Constraint.h:79-92).
 *
 * Each aligns an internal geometry point (focus, control point, knot) to a
 * reference point on another geometry. Used for exposing internal alignment
 * geometry of conics and B-splines.
 */
export type InternalAlignmentSub =
  | 'ellipseMajorDiameter'
  | 'ellipseMinorDiameter'
  | 'ellipseFocus1'
  | 'ellipseFocus2'
  | 'hyperbolaMajor'
  | 'hyperbolaMinor'
  | 'hyperbolaFocus'
  | 'parabolaFocus'
  | 'parabolaFocalAxis'
  | 'bsplineControlPoint'
  | 'bsplineKnotPoint'

/** The `kind` string of a canonical constraint. */
export type SketchConstraintKind = SketchConstraint['kind']

/**
 * A canonical constraint involved in a conflict or redundancy, resolved to
 * human-readable element identifiers (tags) so a host / error message can point
 * at *where* the problem is (§3.2 of the 2026-09-27 over-constraint plan).
 */
export interface ConflictDetail {
  /** canonical constraint kind, e.g. `'length'` / `'coincident'`. */
  kind: SketchConstraintKind
  /** element identifiers the constraint references, as tags or `geom#<n>` fallbacks. */
  refs: string[]
  /** the constraint's value when it carries one (length / radius / angle / distance…). */
  value?: number
}

/** A canonical sketch: geometry declarations plus constraints. */
export interface SketchInput {
  geoms: SketchGeom[]
  constraints?: SketchConstraint[]
  /** Phase 4 (G2-5 Group): constraint groups — containers, not solved. */
  groups?: { id?: number; name?: string; members: number[] }[]
}

/**
 * Solve status (§5): under- and over-constraint are allowed, but never silent.
 */
export type SolveStatus =
  /** all constraints satisfied, zero remaining DoF */
  | 'solved'
  /** free DoF remain; solved to a minimal-displacement solution */
  | 'underconstrained'
  /** redundant constraints were dropped; solved */
  | 'redundant'
  /** constraints conflict; best-effort least-squares solution returned */
  | 'conflicting'
  /** solver failed numerically (not an under/over-constraint cause) */
  | 'failed'
  /**
   * No user constraint: the geometry is used exactly as authored and the solver
   * was never loaded (2026-12-06 static-trigger design). Not an error, not a
   * solve result — `dof` is `-1` because DoF analysis did not run.
   */
  | 'as-authored'

/**
 * Execution mode of one sketch, decided **before** the solver is touched.
 *
 * `constraints.length === 0` is the whole rule: no user constraint → use the
 * authored coordinates; any constraint (even one that is already satisfied) →
 * solve. Implicit constraints produced by `expandShapes` never reach this
 * input — they hold by construction, so they must not trigger a solve.
 */
export type SolveMode = 'as-authored' | 'solve'

/**
 * The single judging rule for {@link SolveMode}.
 *
 * Phase 4 (G2-3): only **driving** constraints count — reference constraints
 * (`driving: false`) do not participate in solving and must NOT trigger a
 * solve. A sketch with only reference constraints stays `'as-authored'`.
 *
 * @param constraints - the **user** constraint set (implicit shape constraints removed).
 * @returns `'as-authored'` when no driving constraint remains, `'solve'` otherwise.
 */
export function solveModeOf(constraints: readonly SketchConstraint[]): SolveMode {
  const hasDriving = constraints.some((c) => c.driving !== false)
  return hasDriving ? 'solve' : 'as-authored'
}

/**
 * A parameter-level sketch warning: never changes the result, never fails.
 *
 * Distinct from a solve outcome on purpose — a solve outcome describes what the
 * solver did, a warning describes an argument that has no effect.
 */
export interface SketchWarning {
  /** stable warning code, e.g. `'sketch:external-unused'`. */
  code: 'sketch:external-unused'
  /** human-readable explanation plus the way out. */
  message: string
}

/**
 * One measured value from a reference (non-driving) constraint.
 *
 * Phase 4 (G2-3, D14): the value the constraint would report if it were
 * driving — computed from the solved geometry, returned to the host for
 * display. NOT a diagnostic callback.
 */
export interface ReferenceValue {
  /** constraint index in the input array */
  index: number
  /** constraint name when present */
  name?: string
  /** constraint kind */
  kind: SketchConstraintKind
  /** measured value (length / angle / radius / distance, in sketch units) */
  value: number
}

/**
 * Result of one canonical solve: solved geometry plus explicit diagnostics.
 *
 * `converged` is false only for `failed` — under/redundant/conflicting all
 * produce geometry (allowed ≠ silent: the status and diagnostics carry the
 * story).
 */
export interface SolveOutcome {
  /** solved geometry, same order/index as input */
  geoms: SketchGeom[]
  /** true unless `status === 'failed'` */
  converged: boolean
  /** explicit solve status (§5) */
  status: SolveStatus
  /** remaining degrees of freedom when known (-1 = not reported) */
  dof: number
  /** constraint indices the solver flagged (conflicting/redundant) */
  problemConstraints: number[]
  /** constraint indices dropped because they could not be projected/pushed */
  droppedConstraints: number[]
  /** per-problem-constraint residual magnitude when available */
  residuals?: number[]
  /** Phase 8 (G3-3): indices of partially redundant constraints (over-constrained
   *  but not fully redundant — planegcs flags them separately). */
  partiallyRedundantConstraints?: number[]
  /** resolved conflict details (tags) when `status === 'conflicting'` (§3.2) */
  conflictDetails?: ConflictDetail[]
  /** Phase 4 (G2-3, D14): measured values of reference (non-driving) constraints */
  referenceValues?: ReferenceValue[]
  /** human-readable detail for a non-solved status */
  reason?: string
}