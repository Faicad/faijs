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
import type { SketchConstraint, SketchGeom, SolveOutcome, SolveStatus, Ref, ConflictDetail } from './canonical.js'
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
  // Static trigger, short-circuited here too: with no user constraint there is
  // nothing to solve, so neither the FCStd projection nor the solver is needed.
  // Same rule as sketchFaces, so the edit-time badge command and the execution
  // path can never disagree about "does this sketch need planegcs?".
  if (constraints.length === 0) {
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

  return {
    geoms: solvedCanonical,
    converged: raw.converged,
    status,
    dof,
    problemConstraints: raw.problemConstraints,
    droppedConstraints: raw.droppedConstraints,
    reason: raw.converged ? undefined : raw.reason,
    conflictDetails: status === 'conflicting'
      ? buildConflictDetails(raw.problemConstraints, constraints, geoms)
      : undefined,
  }
}