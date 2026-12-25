/**
 * solve — `solveSketch`: the canonical-model entry to the planegcs pipeline.
 *
 * Projects canonical geometry/constraints to the FCStd shape the backend
 * consumes, solves, and projects the solved geometry back. Under- and
 * over-constraint are allowed and surface through `SolveOutcome.status` (§5);
 * projection errors (bad ref, unsupported geometry, unmapped constraint) are
 * raised so the caller can surface them explicitly rather than silently.
 */
import { isOk } from '../api/result'
import { solveModeOf, type At, type ReferenceValue, type SketchConstraint, type SketchConstraintKind, type SketchGeom, type SolveOutcome, type SolveStatus, type Ref, type ConflictDetail } from './canonical.js'
import { fromFreeCadGeoms, toFreeCadConstraints, toFreeCadGeoms } from './project.js'
import { createPlanegcsSolver, type PlanegcsSolverOptions } from './planegcs-backend.js'
import type { ExternalFixedSeg, SketchSolver } from './solver.js'

/** Options for {@link solveSketch}. */
export interface SolveSketchOptions extends PlanegcsSolverOptions {
  /** A pre-built solver (avoids re-instantiating the wasm module per call). */
  solver?: SketchSolver
  /** Pre-projected fixed external geometry the constraints may reference. */
  external?: ExternalFixedSeg[]
}

/** Resolve a solver from the options (explicit solver → wasm source → error). */
async function resolveSolver(opts?: SolveSketchOptions): Promise<SketchSolver> {
  if (opts?.solver) return opts.solver
  if (opts?.wasmPath !== undefined || opts?.wasmBytes !== undefined) {
    return createPlanegcsSolver({ wasmPath: opts.wasmPath, wasmBytes: opts.wasmBytes })
  }
  throw new Error('E_SKETCHC_NO_WASM: solveSketch needs opts.solver, opts.wasmPath or opts.wasmBytes')
}

/** Probe the wrapper's remaining-DoF report when the backend exposes one. */
function readDof(solver: SketchSolver): number {
  const probe = (solver as unknown as { getDof?: () => number }).getDof
  if (typeof probe === 'function') {
    try {
      const v = probe.call(solver)
      if (typeof v === 'number' && Number.isFinite(v)) return v
    } catch {
      /* backend does not report DoF */
    }
  }
  return -1
}

/**
 * Extract the `Ref` fields from a canonical constraint. Every union member
 * carries its element references as `Ref`-typed properties; the `value` /
 * `dir` / `at` companions are not refs and are skipped by the structural guard.
 */
function constraintRefs(c: SketchConstraint): Ref[] {
  const refs: Ref[] = []
  for (const v of Object.values(c)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && ('tag' in v || 'index' in v)) {
      refs.push(v as Ref)
    }
  }
  return refs
}

/**
 * Resolve the solver's numeric `problemConstraints` (canonical indices) into
 * readable conflict details with element tags, so the script-face error can
 * point at *which* constraints clash and *where* (§3.2 of the 2026-09-27 plan).
 */
function buildConflictDetails(
  problemConstraints: number[],
  constraints: SketchConstraint[],
  geoms: SketchGeom[],
): ConflictDetail[] {
  const tagOf = (r: Ref): string => {
    if ('tag' in r) return r.tag
    const g = geoms[r.index]
    return g?.tag ?? `geom#${r.index}`
  }
  const out: ConflictDetail[] = []
  for (const idx of problemConstraints) {
    const c = constraints[idx]
    if (!c) continue
    out.push({
      kind: c.kind,
      refs: constraintRefs(c).map(tagOf),
      value: 'value' in c ? c.value : undefined,
    })
  }
  return out
}

/**
 * Resolve a canonical `Ref` to a geometry array index.
 *
 * @param ref - the canonical reference (tag or index).
 * @param geoms - the solved canonical geometry (for tag lookup).
 * @returns the array index, or `undefined` if the ref cannot be resolved.
 */
function resolveRefIndex(ref: Ref, geoms: SketchGeom[]): number | undefined {
  if ('tag' in ref) {
    const idx = geoms.findIndex((g) => g.tag === ref.tag)
    return idx < 0 ? undefined : idx
  }
  if (ref.index < 0 || ref.index >= geoms.length) return undefined
  return ref.index
}

/**
 * Resolve a canonical `Ref` to a 2D point on the given solved geometry array.
 *
 * Returns `undefined` when the ref cannot be resolved (bad index/tag, or the
 * geometry kind does not expose the requested point position).
 *
 * @param ref - the canonical reference (tag or index + at).
 * @param geoms - the solved canonical geometry (tag → index lookup is linear).
 * @returns the 2D point `[x, y]` or `undefined`.
 */
function refToPoint(ref: Ref, geoms: SketchGeom[]): [number, number] | undefined {
  // Resolve index (tag → linear search).
  let idx: number
  if ('tag' in ref) {
    const found = geoms.findIndex((g) => g.tag === ref.tag)
    if (found < 0) return undefined
    idx = found
  } else if (ref.index === -1) {
    // Root point (origin).
    return [0, 0]
  } else if (ref.index === -2) {
    // VAxis — pos determines the point. For a root-point ref this is [0,0];
    // for axis refs the caller typically uses `at` to pick a point on the axis,
    // but axis points are not addressable as 2D coordinates in canonical model
    // (they are directions). Return [0,0] as the root.
    return [0, 0]
  } else if (ref.index < 0) {
    // External geometry — not in the solved canonical array.
    return undefined
  } else {
    idx = ref.index
    if (idx >= geoms.length) return undefined
  }
  const g = geoms[idx]
  if (!g) return undefined
  const at: At | undefined = ref.at
  switch (g.kind) {
    case 'point':
      return [g.x, g.y]
    case 'line':
      if (at === 'end') return [g.x2, g.y2]
      // 'start' or undefined → start point (default for line refs without `at`).
      return [g.x1, g.y1]
    case 'circle':
      if (at === 'center' || at === 'mid') return [g.cx, g.cy]
      // For a circle, `none` (edge-level) and `start`/`end` are not meaningful.
      return [g.cx, g.cy]
    case 'arc':
      if (at === 'end') {
        return [g.cx + g.r * Math.cos(g.a1), g.cy + g.r * Math.sin(g.a1)]
      }
      if (at === 'center' || at === 'mid') return [g.cx, g.cy]
      // 'start' or undefined → start point.
      return [g.cx + g.r * Math.cos(g.a0), g.cy + g.r * Math.sin(g.a0)]
    case 'ellipse':
      if (at === 'center' || at === 'mid') return [g.cx, g.cy]
      // For ellipse, start/end points require computing from angle + arc bounds.
      // The angle is the major-axis rotation; a0/a1 are ellipse parameters.
      if (at === 'end' && g.a1 !== undefined) {
        const cos_r = Math.cos(g.angle ?? 0)
        const sin_r = Math.sin(g.angle ?? 0)
        const px = g.rx * Math.cos(g.a1)
        const py = g.ry * Math.sin(g.a1)
        return [g.cx + px * cos_r - py * sin_r, g.cy + px * sin_r + py * cos_r]
      }
      if (g.a0 !== undefined) {
        const cos_r = Math.cos(g.angle ?? 0)
        const sin_r = Math.sin(g.angle ?? 0)
        const px = g.rx * Math.cos(g.a0)
        const py = g.ry * Math.sin(g.a0)
        return [g.cx + px * cos_r - py * sin_r, g.cy + px * sin_r + py * cos_r]
      }
      // Full ellipse with no arc bounds — no meaningful start/end.
      return undefined
    case 'bspline': {
      // B-spline start/end points are the first/last poles (for clamped splines).
      if (at === 'end') {
        const last = g.poles[g.poles.length - 1]
        return last ? [last.x, last.y] : undefined
      }
      const first = g.poles[0]
      return first ? [first.x, first.y] : undefined
    }
  }
}

/**
 * Compute the measured value of a single reference constraint from the solved
 * geometry.
 *
 * Only constraint kinds that carry a numeric `value` produce a reference value.
 * Non-value constraints (coincident, horizontal, parallel, etc.) are binary
 * (satisfied or not) and have no scalar measurement to report.
 *
 * @param c - the canonical constraint (must have `driving === false`).
 * @param geoms - the solved canonical geometry.
 * @returns the measured value, or `undefined` if the constraint kind does not
 *   produce a scalar measurement or the refs cannot be resolved.
 */
function measureConstraint(c: SketchConstraint, geoms: SketchGeom[]): number | undefined {
  switch (c.kind) {
    case 'distance': {
      // FreeCAD shape-distance semantics: circle-to-line measures | |h| - r |,
      // where h is the signed perpendicular distance from the circle centre to
      // the infinite line (Constraints.cpp ConstraintC2LDistance::evaluate).
      // circle-to-circle measures radial gap: outer cdist - r1 - r2 when the
      // centres are outside both circles, otherwise inner big - small - cdist.
      const ia = resolveRefIndex(c.a, geoms)
      const ib = resolveRefIndex(c.b, geoms)
      const ga = ia !== undefined ? geoms[ia] : undefined
      const gb = ib !== undefined ? geoms[ib] : undefined
      if (ga?.kind === 'circle' && gb?.kind === 'line') {
        const vx = gb.x2 - gb.x1
        const vy = gb.y2 - gb.y1
        const len = Math.hypot(vx, vy)
        if (len < 1e-12) return undefined
        const h = Math.abs(vx * (ga.cy - gb.y1) - vy * (ga.cx - gb.x1)) / len
        return Math.abs(h - ga.r)
      }
      if (gb?.kind === 'circle' && ga?.kind === 'line') {
        const vx = ga.x2 - ga.x1
        const vy = ga.y2 - ga.y1
        const len = Math.hypot(vx, vy)
        if (len < 1e-12) return undefined
        const h = Math.abs(vx * (gb.cy - ga.y1) - vy * (gb.cx - ga.x1)) / len
        return Math.abs(h - gb.r)
      }
      if (ga?.kind === 'circle' && gb?.kind === 'circle') {
        const cdist = Math.hypot(ga.cx - gb.cx, ga.cy - gb.cy)
        const small = Math.min(ga.r, gb.r)
        const big = Math.max(ga.r, gb.r)
        return cdist > big && cdist > small ? cdist - big - small : big - small - cdist
      }
      const a = refToPoint(c.a, geoms)
      const b = refToPoint(c.b, geoms)
      if (!a || !b) return undefined
      return Math.hypot(b[0] - a[0], b[1] - a[1])
    }
    case 'distanceX': {
      const a = refToPoint(c.a, geoms)
      const b = refToPoint(c.b, geoms)
      if (!a || !b) return undefined
      return Math.abs(b[0] - a[0])
    }
    case 'distanceY': {
      const a = refToPoint(c.a, geoms)
      const b = refToPoint(c.b, geoms)
      if (!a || !b) return undefined
      return Math.abs(b[1] - a[1])
    }
    case 'length': {
      const a = refToPoint(c.of, geoms)
      // Length is the distance between the start and end of the referenced edge.
      // Resolve both endpoints by temporarily swapping `at`.
      const startRef: Ref = 'tag' in c.of
        ? { tag: c.of.tag, at: 'start' }
        : { index: c.of.index, at: 'start' }
      const endRef: Ref = 'tag' in c.of
        ? { tag: c.of.tag, at: 'end' }
        : { index: c.of.index, at: 'end' }
      const s = refToPoint(startRef, geoms)
      const e = refToPoint(endRef, geoms)
      if (!s || !e) { // fallback: use the ref as-is if it resolves to a point
        if (!a) return undefined
        // Single-point ref with no end resolution — can't measure length.
        return undefined
      }
      return Math.hypot(e[0] - s[0], e[1] - s[1])
    }
    case 'radius': {
      // Radius refs point at a circle or arc (edge-level, at=none).
      const idx = resolveRefIndex(c.of, geoms)
      if (idx === undefined) return undefined
      const g = geoms[idx]
      if (g?.kind === 'circle') return g.r
      if (g?.kind === 'arc') return g.r
      return undefined
    }
    case 'diameter': {
      const idx = resolveRefIndex(c.of, geoms)
      if (idx === undefined) return undefined
      const g = geoms[idx]
      if (g?.kind === 'circle') return g.r * 2
      if (g?.kind === 'arc') return g.r * 2
      return undefined
    }
    case 'angle': {
      // Angle between two lines (edge-level refs, at=none).
      const idxA = resolveRefIndex(c.a, geoms)
      const idxB = resolveRefIndex(c.b, geoms)
      if (idxA === undefined || idxB === undefined) return undefined
      const ga = geoms[idxA]
      const gb = geoms[idxB]
      if (ga?.kind !== 'line' || gb?.kind !== 'line') return undefined
      const dirA = Math.atan2(ga.y2 - ga.y1, ga.x2 - ga.x1)
      const dirB = Math.atan2(gb.y2 - gb.y1, gb.x2 - gb.x1)
      // The angle between two lines is the absolute difference, normalized to [0, π).
      let diff = Math.abs(dirB - dirA)
      while (diff > Math.PI) diff -= Math.PI
      return diff
    }
    case 'arcAngle': {
      // The arc's span (a1 - a0), normalized to [0, 2π).
      const idx = resolveRefIndex(c.of, geoms)
      if (idx === undefined) return undefined
      const g = geoms[idx]
      if (g?.kind === 'arc') {
        let span = g.a1 - g.a0
        if (span < 0) span += 2 * Math.PI
        return span
      }
      return undefined
    }
    // Non-value constraints: no scalar measurement to report.
    case 'fixed':
    case 'coincident':
    case 'horizontal':
    case 'vertical':
    case 'parallel':
    case 'perpendicular':
    case 'tangent':
    case 'orientation':
    case 'equal':
    case 'pointOnObject':
    case 'symmetric':
    case 'block':
    case 'snellsLaw':
    case 'text':
      return undefined
    case 'weight': {
      // Weight measures a B-spline pole's weight value. The pole ref points
      // at the B-spline geometry (edge-level). Since B-spline weights are
      // not solver parameters yet, the measured value is the declared weight
      // from the geometry's `weights` array (unchanged by solve).
      // The pole index is encoded in the ref's `at` field as a numeric pole index.
      const idx = resolveRefIndex(c.pole, geoms)
      if (idx === undefined) return undefined
      const g = geoms[idx]
      if (g?.kind !== 'bspline' || !g.weights) return undefined
      // The `at` field carries the pole index (0-based). Default to 0 if absent.
      const poleIdx = typeof c.pole.at === 'number' ? c.pole.at : 0
      return g.weights[poleIdx]
    }
  }
}

/**
 * Compute measured values for all reference (non-driving) constraints from the
 * solved geometry.
 *
 * Phase 4 (G2-3, D14): after solve, each reference constraint's measured value
 * is computed from the solved geometry and returned in `SolveOutcome.referenceValues`.
 * Only constraint kinds that produce a scalar measurement (distance, angle,
 * radius, etc.) are included; binary constraints (coincident, parallel, etc.)
 * are omitted.
 *
 * @param indices - canonical constraint indices of reference constraints.
 * @param constraints - the original canonical constraints.
 * @param solvedGeoms - the solved canonical geometry.
 * @returns the reference values array (may be empty).
 */
function computeReferenceValues(
  indices: number[],
  constraints: SketchConstraint[],
  solvedGeoms: SketchGeom[],
): ReferenceValue[] {
  const out: ReferenceValue[] = []
  for (const idx of indices) {
    const c = constraints[idx]
    if (!c) continue
    const value = measureConstraint(c, solvedGeoms)
    if (value !== undefined && Number.isFinite(value)) {
      out.push({
        index: idx,
        name: c.name,
        kind: c.kind as SketchConstraintKind,
        value,
      })
    }
  }
  return out
}

/**
 * Solve a canonical sketch.
 *
 * @param geoms - canonical geometry; stored coordinates are the initial guess.
 * @param constraints - canonical constraints (default: none — a declarative sketch).
 * @param opts - solver selection / external geometry.
 * @returns the solved geometry plus explicit diagnostics.
 * @throws SketchProjectionError for bad refs / unsupported geometry / unmapped constraints.
 */
export async function solveSketch(
  geoms: SketchGeom[],
  constraints: SketchConstraint[] = [],
  opts?: SolveSketchOptions,
): Promise<SolveOutcome> {
  // Static trigger, short-circuited here too: with no driving constraint there
  // is nothing to solve, so neither the FCStd projection nor the solver is needed.
  // Phase 4 (G2-3): reference (non-driving) constraints do NOT trigger the solver.
  // Same rule as sketchFaces, so the edit-time badge command and the execution
  // path can never disagree about "does this sketch need planegcs?".
  if (solveModeOf(constraints) === 'as-authored') {
    return {
      geoms, converged: true, status: 'as-authored', dof: -1,
      problemConstraints: [], droppedConstraints: [],
    }
  }
  const fcstdGeoms = toFreeCadGeoms(geoms)
  const projected = toFreeCadConstraints(constraints, geoms)
  const solver = await resolveSolver(opts)

  const result = await solver.solve(fcstdGeoms, projected.constraints, opts?.external)
  if (!isOk(result)) {
    return {
      geoms, converged: false, status: 'failed', dof: -1,
      problemConstraints: [], droppedConstraints: [], reason: 'solver-error',
    }
  }

  const raw = result.value
  const solvedCanonical = fromFreeCadGeoms(raw.geoms).map((g, i) => {
    const input = geoms[i]
    const tag = input?.tag
    // Preserve the author's arc orientation (ccw) across the solve. The FCStd
    // round-trip only reports a CCW-normalised span (see fromFreeCadGeoms), so a
    // CW arc would otherwise come back as ccw:true and be rebuilt as the long CCW
    // arc through arcToHandles — the A3 regression class. The solver only relocates
    // coordinates; it does not change which arc (CW minor vs CCW) the author intended.
    if (g.kind === 'arc' && input?.kind === 'arc') {
      const withCcw = { ...g, ccw: input.ccw }
      return tag === undefined ? withCcw : { ...withCcw, tag }
    }
    return tag === undefined ? g : { ...g, tag }
  })

  let status: SolveStatus
  let dof: number
  if (raw.converged) {
    dof = readDof(solver)
    if (raw.droppedConstraints.length > 0) {
      status = 'redundant'
    } else if (dof > 0) {
      status = 'underconstrained'
    } else {
      status = 'solved'
    }
  } else {
    dof = -1
    status = raw.reason === 'conflicting' ? 'conflicting'
      : raw.reason === 'redundant' ? 'redundant'
        : 'failed'
  }

  // Phase 4 (G2-3, D14): compute measured values for reference (non-driving)
  // constraints from the solved geometry. Also includes driving Weight
  // constraints — they are non-solving (B-spline weights not yet pushed as
  // solver params), but their measured values should still be reported.
  const measuredIndices: number[] = [...(raw.referenceConstraints ?? [])]
  for (let i = 0; i < constraints.length; i++) {
    if (constraints[i]!.kind === 'weight' && !measuredIndices.includes(i)) {
      measuredIndices.push(i)
    }
  }
  const referenceValues = measuredIndices.length > 0
    ? computeReferenceValues(measuredIndices, constraints, solvedCanonical)
    : undefined

  return {
    geoms: solvedCanonical,
    converged: raw.converged,
    status,
    dof,
    problemConstraints: raw.problemConstraints,
    droppedConstraints: raw.droppedConstraints,
    reason: raw.converged ? undefined : raw.reason,
    partiallyRedundantConstraints: raw.partiallyRedundantConstraints,
    conflictDetails: status === 'conflicting'
      ? buildConflictDetails(raw.problemConstraints, constraints, geoms)
      : undefined,
    referenceValues,
  }
}