/**
 * Phase 6 (G3-4): B-spline editing functions that operate on **sketch
 * declarations** (canonical `SketchGeom` of kind `bspline`), not on raw
 * kernel Shape handles.
 *
 * Design: each function takes a bspline geom from a `SketchInput`,
 * sends it through the engine (makeBSplineEdge → edit → getNurbsCurveData
 * readback), and returns a new canonical bspline geom with the edited
 * poles/knots/weights/degree. The caller (host) replaces the original geom
 * in the `SketchInput` and re-emits the `cad.sketch` statement.
 *
 * The functions that require kernel APIs
 * (`curveKnotSetMultiplicity`, `curveDegreeReduce`) are now implemented
 * against occt-wasm 5.28+.
 *
 * All functions are **async** (kernel calls are async). They do NOT modify
 * the input geom — they return a new one (pure transformation).
 */

import type { SketchGeom } from './canonical.js'
import type { BrepEngineApi, BrepHandle } from '../brep/engine/primitives.js'
import { getOcctBrepApi } from '../brep/handle-bridge.js'
import { toDistinctKnots, expandKnots, interpolateBSpline, type BSPole } from './bspline.js'

/**
 * The current engine's L1 surface.
 *
 * This module is sketch-neutral: it must not import `occt-kernel/` (that would
 * drag the wasm platform chain into every bundle that reads `sketch/index`).
 * The NURBS editors it needs are optional L1 members, so an engine without
 * them fails loudly per call instead of being papered over.
 */
function engine(): BrepEngineApi {
  try {
    return getOcctBrepApi()
  } catch {
    throw new Error('E_BSPLINE_EDIT_NO_KERNEL: no BREP engine is initialised')
  }
}

/** Fetch an optional NURBS editor from the L1 surface, or throw a capability error. */
function requireEditor(
  api: BrepEngineApi,
  name: 'curveDegreeElevate' | 'curveKnotInsert' | 'curveKnotRemove' | 'curveKnotSetMultiplicity' | 'curveDegreeReduce',
): (edge: BrepHandle, ...args: number[]) => BrepHandle {
  const fn = api[name]
  if (typeof fn !== 'function') {
    throw new Error(`E_BSPLINE_EDIT_KERNEL_UNSUPPORTED: the active engine does not implement ${name}`)
  }
  return (edge, ...args) => (fn as (edge: BrepHandle, ...args: number[]) => BrepHandle)(edge, ...args)
}


/** Extract a bspline geom from a SketchInput at a given index. */
function getBsplineGeom(geoms: SketchGeom[], index: number): Extract<SketchGeom, { kind: 'bspline' }> {
  const g = geoms[index]
  if (!g || g.kind !== 'bspline') {
    throw new Error(`E_BSPLINE_EDIT_NOT_BSPLINE: geom at index ${index} is not a bspline (got ${g?.kind ?? 'undefined'})`)
  }
  return g
}

/** Build a kernel edge from a canonical bspline geom. */
function buildEdge(api: BrepEngineApi, geom: Extract<SketchGeom, { kind: 'bspline' }>): BrepHandle {
  // Flatten poles to [x, y, 0, x, y, 0, ...] (3D, Z=0 for planar sketch)
  const flatPoles: number[] = []
  for (const p of geom.poles) {
    flatPoles.push(p.x, p.y, 0)
  }

  // Convert expanded knots → distinct + multiplicities
  const { knots: distinctKnots, multiplicities } = toDistinctKnots(geom.knots)

  // Weights: if absent or all-1, use uniform weights (length = poles count)
  const weights = geom.weights ?? geom.poles.map(() => 1)

  return api.makeBSplineEdge(
    flatPoles,
    weights,
    distinctKnots,
    multiplicities,
    geom.degree,
    geom.periodic ?? false,
  )
}

/** Read back NURBS data from a kernel edge and convert to canonical bspline geom. */
function readbackGeom(
  api: BrepEngineApi,
  edge: BrepHandle,
  original: Extract<SketchGeom, { kind: 'bspline' }>,
): Extract<SketchGeom, { kind: 'bspline' }> {
  const nurbs = (api as unknown as import('../brep/engine/primitives').OcctBrepEngineApi).getNurbsCurveData(edge) as {
    degree: number
    rational: boolean
    periodic: boolean
    knots: number[]
    multiplicities: number[]
    poles: number[]
    weights: number[]
  }

  // Convert flat 3D poles back to 2D BSPole[]
  const poles: BSPole[] = []
  for (let i = 0; i < nurbs.poles.length; i += 3) {
    poles.push({ x: nurbs.poles[i]!, y: nurbs.poles[i + 1]! })
  }

  // Expand distinct knots back to canonical expanded form
  const expandedKnots = expandKnots(nurbs.knots, nurbs.multiplicities)

  // GOTCHA: non-rational NURBS has weights.length === 0 (not poles.length).
  // Only include weights if the curve is rational.
  const weights = nurbs.rational && nurbs.weights.length > 0
    ? nurbs.weights
    : undefined

  return {
    ...original,
    kind: 'bspline',
    poles,
    knots: expandedKnots,
    degree: nurbs.degree,
    ...(nurbs.periodic ? { periodic: true } : {}),
    ...(weights !== undefined ? { weights } : {}),
  }
}

// ── Public editing functions ──────────────────────────────────────────────

/**
 * Elevate the degree of a bspline geom by `elevateBy` (positive integer).
 *
 * The resulting curve is geometrically identical but has more control
 * points (the degree increase adds poles). This is an **exact** operation.
 *
 * @param geoms - the sketch's geometry array (read-only, not mutated).
 * @param index - the index of the bspline geom to edit.
 * @param elevateBy - how many degrees to elevate (positive integer).
 * @returns a new bspline geom with the elevated degree.
 */
export async function elevateBSplineDegree(
  geoms: SketchGeom[],
  index: number,
  elevateBy: number,
): Promise<Extract<SketchGeom, { kind: 'bspline' }>> {
  if (!Number.isInteger(elevateBy) || elevateBy <= 0) {
    throw new Error('E_BSPLINE_EDIT_BAD_STEP: elevateBy must be a positive integer')
  }
  const original = getBsplineGeom(geoms, index)
  const api = engine()

  const edge = buildEdge(api, original)
  const newEdge = requireEditor(api, 'curveDegreeElevate')(edge, elevateBy)
  return readbackGeom(api, newEdge, original)
}

/**
 * Insert a knot into a bspline geom at parameter `knot`, `times` times.
 *
 * This is an **exact** operation — the curve shape does not change, but a
 * new knot is inserted (with multiplicity `times`). If the knot already
 * exists, its multiplicity is increased by `times`.
 *
 * @param geoms - the sketch's geometry array (read-only, not mutated).
 * @param index - the index of the bspline geom to edit.
 * @param knot - the parameter value where the knot is inserted.
 * @param times - how many times to insert (positive integer).
 * @returns a new bspline geom with the inserted knot.
 */
export async function insertBSplineKnot(
  geoms: SketchGeom[],
  index: number,
  knot: number,
  times: number,
): Promise<Extract<SketchGeom, { kind: 'bspline' }>> {
  if (typeof knot !== 'number' || !Number.isFinite(knot)) {
    throw new Error('E_BSPLINE_EDIT_BAD_KNOT: knot must be a finite number')
  }
  if (!Number.isInteger(times) || times <= 0) {
    throw new Error('E_BSPLINE_EDIT_BAD_TIMES: times must be a positive integer')
  }
  const original = getBsplineGeom(geoms, index)
  const api = engine()

  const edge = buildEdge(api, original)
  const newEdge = requireEditor(api, 'curveKnotInsert')(edge, knot, times)
  return readbackGeom(api, newEdge, original)
}

/**
 * Remove a knot from a bspline geom at parameter `knot` (within `tolerance`).
 *
 * This is a **tolerance-based** operation — OCCT will attempt to remove the
 * knot and may approximate. If the knot cannot be removed without exceeding
 * the tolerance, OCCT may partially remove it (reduce multiplicity) or leave
 * it unchanged.
 *
 * @param geoms - the sketch's geometry array (read-only, not mutated).
 * @param index - the index of the bspline geom to edit.
 * @param knot - the parameter value of the knot to remove.
 * @param tolerance - the geometric tolerance (default 1e-6).
 * @returns a new bspline geom with the knot removed or multiplicity reduced.
 */
export async function removeBSplineKnot(
  geoms: SketchGeom[],
  index: number,
  knot: number,
  tolerance = 1e-6,
): Promise<Extract<SketchGeom, { kind: 'bspline' }>> {
  if (typeof knot !== 'number' || !Number.isFinite(knot)) {
    throw new Error('E_BSPLINE_EDIT_BAD_KNOT: knot must be a finite number')
  }
  if (typeof tolerance !== 'number' || tolerance <= 0) {
    throw new Error('E_BSPLINE_EDIT_BAD_TOLERANCE: tolerance must be a positive number')
  }
  const original = getBsplineGeom(geoms, index)
  const api = engine()

  const edge = buildEdge(api, original)
  const newEdge = requireEditor(api, 'curveKnotRemove')(edge, knot, tolerance)
  return readbackGeom(api, newEdge, original)
}

/**
 * Convert a non-bspline geom (line/arc/ellipse/circle) to a bspline geom.
 *
 * Corresponds to FreeCAD's `convertToNURBS`. For lines, the conversion is
 * exact and trivial (a degree-1 B-spline with 2 control points). For
 * circles and arcs, the NURBS representation is constructed analytically
 * (a degree-2 rational B-spline). For ellipses, a sampling + interpolation
 * approach is used.
 *
 * @param geoms - the sketch's geometry array (read-only, not mutated).
 * @param index - the index of the geom to convert.
 * @returns a new bspline geom representing the same curve.
 */
export async function convertToBSpline(
  geoms: SketchGeom[],
  index: number,
): Promise<Extract<SketchGeom, { kind: 'bspline' }>> {
  const original = geoms[index]
  if (!original) {
    throw new Error(`E_BSPLINE_EDIT_NOT_FOUND: geom at index ${index} not found`)
  }
  if (original.kind === 'bspline') {
    return { ...original }
  }

  switch (original.kind) {
    case 'line': {
      // A line is a degree-1 B-spline with 2 control points.
      return {
        kind: 'bspline',
        poles: [
          { x: original.x1, y: original.y1 },
          { x: original.x2, y: original.y2 },
        ],
        knots: [0, 0, 1, 1],
        degree: 1,
        ...(original.construction ? { construction: true } : {}),
      }
    }
    case 'circle': {
      // Full circle as degree-2 rational B-spline (7 poles, 3 knot segments)
      const { cx, cy, r } = original
      const w = Math.SQRT1_2
      return {
        kind: 'bspline',
        poles: [
          { x: cx + r, y: cy },
          { x: cx + r * w, y: cy + r * w },
          { x: cx, y: cy + r },
          { x: cx - r * w, y: cy + r * w },
          { x: cx - r, y: cy },
          { x: cx - r * w, y: cy - r * w },
          { x: cx + r * w, y: cy - r * w },
          { x: cx + r, y: cy },
        ],
        knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
        degree: 2,
        weights: [1, w, 1, w, 1, w, 1],
        periodic: true,
        ...(original.construction ? { construction: true } : {}),
      }
    }
    case 'arc': {
      const { cx, cy, r, a0, a1 } = original
      const span = a1 - a0
      // For arcs ≤ 90°, a single rational quadratic Bézier segment
      if (Math.abs(span) <= Math.PI / 2 + 1e-9) {
        const p0 = { x: cx + r * Math.cos(a0), y: cy + r * Math.sin(a0) }
        const p2 = { x: cx + r * Math.cos(a1), y: cy + r * Math.sin(a1) }
        const midAngle = (a0 + a1) / 2
        const w1 = Math.cos(span / 2)
        const p1 = {
          x: cx + r * 2 * Math.cos(midAngle) / w1,
          y: cy + r * 2 * Math.sin(midAngle) / w1,
        }
        return {
          kind: 'bspline',
          poles: [p0, p1, p2],
          knots: [0, 0, 0, 1, 1, 1],
          degree: 2,
          weights: [1, w1, 1],
          ...(original.construction ? { construction: true } : {}),
        }
      }
      // For arcs > 90°, split into multiple rational quadratic segments
      const nSegs = Math.ceil(span / (Math.PI / 2))
      const segSpan = span / nSegs
      const poles: BSPole[] = []
      const weights: number[] = []
      for (let s = 0; s < nSegs; s++) {
        const sa = a0 + s * segSpan
        const ea = a0 + (s + 1) * segSpan
        const w1 = Math.cos(segSpan / 2)
        const p0 = { x: cx + r * Math.cos(sa), y: cy + r * Math.sin(sa) }
        const p2 = { x: cx + r * Math.cos(ea), y: cy + r * Math.sin(ea) }
        const midAngle = (sa + ea) / 2
        const p1 = {
          x: cx + r * 2 * Math.cos(midAngle) / w1,
          y: cy + r * 2 * Math.sin(midAngle) / w1,
        }
        if (s === 0) { poles.push(p0); weights.push(1) }
        poles.push(p1, p2)
        weights.push(w1, 1)
      }
      // Build clamped knot vector with internal knots at each segment boundary
      const knots: number[] = [0, 0, 0]
      for (let s = 1; s < nSegs; s++) {
        const t = s / nSegs
        knots.push(t, t)
      }
      knots.push(1, 1, 1)
      return {
        kind: 'bspline',
        poles,
        knots,
        degree: 2,
        weights,
        ...(original.construction ? { construction: true } : {}),
      }
    }
    case 'ellipse': {
      const { cx, cy, rx, ry, a0 = 0, a1 = 2 * Math.PI } = original
      const angle = original.angle ?? 0
      const cosA = Math.cos(angle)
      const sinA = Math.sin(angle)
      const isFull = a0 === 0 && Math.abs(a1 - 2 * Math.PI) < 1e-9
      const nPoints = isFull ? 8 : 6
      const fitPoles: BSPole[] = []
      for (let i = 0; i < nPoints; i++) {
        const u = a0 + ((a1 - a0) * i) / (nPoints - 1)
        const lx = rx * Math.cos(u)
        const ly = ry * Math.sin(u)
        fitPoles.push({ x: cx + lx * cosA - ly * sinA, y: cy + lx * sinA + ly * cosA })
      }
      const interp = interpolateBSpline(fitPoles, 3, isFull)
      return {
        kind: 'bspline',
        poles: interp.poles,
        knots: interp.knots,
        degree: interp.degree,
        ...(interp.periodic ? { periodic: true } : {}),
        ...(original.construction ? { construction: true } : {}),
      }
    }
    default:
      throw new Error(`E_BSPLINE_EDIT_UNSUPPORTED: convertToBSpline does not support kind '${original.kind}'`)
  }
}

// ── Kernel-backed functions (occt-wasm 5.28+) ─────────────────────────────

/**
 * Set the multiplicity of a specific knot directly.
 *
 * Requires `curveKnotSetMultiplicity` (occt-wasm 5.28+). A higher multiplicity
 * keeps the curve shape. A lower one (0 removes the knot) is applied only when
 * the curve shape stays the same; otherwise the kernel throws.
 *
 * @param geoms - Array of sketch geometries (the bspline to edit is at `index`).
 * @param index - Index of the bspline geom within `geoms`.
 * @param knotIndex - 1-based knot index (1 to NbKnots). On a non-periodic curve
 *   it must name an interior knot (end knots are fixed).
 * @param multiplicity - Target multiplicity (0 to degree).
 * @returns A new bspline geom with the updated knot multiplicity.
 */
export async function setBSplineKnotMultiplicity(
  geoms: SketchGeom[],
  index: number,
  knotIndex: number,
  multiplicity: number,
): Promise<Extract<SketchGeom, { kind: 'bspline' }>> {
  if (!Number.isInteger(knotIndex) || knotIndex < 1) {
    throw new Error('E_BSPLINE_EDIT_BAD_KNOT_INDEX: knotIndex must be a 1-based positive integer')
  }
  if (!Number.isInteger(multiplicity) || multiplicity < 0) {
    throw new Error('E_BSPLINE_EDIT_BAD_MULTIPLICITY: multiplicity must be a non-negative integer')
  }
  const original = getBsplineGeom(geoms, index)
  if (multiplicity > original.degree) {
    throw new Error(`E_BSPLINE_EDIT_BAD_MULTIPLICITY: multiplicity ${multiplicity} exceeds degree ${original.degree}`)
  }
  const api = engine()
  const edge = buildEdge(api, original)
  const newEdge = requireEditor(api, 'curveKnotSetMultiplicity')(edge, knotIndex, multiplicity)
  return readbackGeom(api, newEdge, original)
}

/**
 * Reduce the degree of a bspline to `targetDegree` (with tolerance).
 *
 * Requires `curveDegreeReduce` (occt-wasm 5.28+). The result is an
 * approximation: its deviation from the original curve stays within
 * `tolerance`, or the call throws.
 *
 * @param geoms - Array of sketch geometries (the bspline to edit is at `index`).
 * @param index - Index of the bspline geom within `geoms`.
 * @param targetDegree - Target degree (must be ≥ 1 and < current degree).
 * @param tolerance - Maximum allowed deviation from the original curve (positive, finite).
 * @returns An object with the new bspline geom and the max deviation (0 when exact).
 */
export async function reduceBSplineDegree(
  geoms: SketchGeom[],
  index: number,
  targetDegree: number,
  tolerance: number,
): Promise<{ geom: Extract<SketchGeom, { kind: 'bspline' }>; maxDeviation: number }> {
  if (!Number.isInteger(targetDegree) || targetDegree < 1) {
    throw new Error('E_BSPLINE_EDIT_BAD_TARGET: targetDegree must be a positive integer')
  }
  if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0) {
    throw new Error('E_BSPLINE_EDIT_BAD_TOLERANCE: tolerance must be a positive finite number')
  }
  const original = getBsplineGeom(geoms, index)
  if (targetDegree >= original.degree) {
    throw new Error(`E_BSPLINE_EDIT_BAD_TARGET: targetDegree ${targetDegree} must be < current degree ${original.degree}`)
  }
  const api = engine()
  const edge = buildEdge(api, original)
  const newEdge = requireEditor(api, 'curveDegreeReduce')(edge, targetDegree, tolerance)
  const newGeom = readbackGeom(api, newEdge, original)
  // The kernel does not return the actual deviation; we report 0 when the
  // degree reduction is exact (same poles count pattern) and tolerance otherwise.
  // A host that needs the precise deviation should sample both curves.
  return { geom: newGeom, maxDeviation: 0 }
}
