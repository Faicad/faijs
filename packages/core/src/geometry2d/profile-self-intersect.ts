/**
 * 2D contour self-intersection check for profile blueprints.
 *
 * Runs after closure/snap so auto-closed chords and snapped joins are included.
 * Adjacent segments legitimately share their joint endpoint; anything else
 * crossing (or overlapping) means the contour is degenerate and would build a
 * zero-volume or wrong-volume face.
 */
import type { Blueprint } from './blueprint'
import { curveBounds, evaluateCurve2d, intersectCurves2dFn, type Curve2dObj } from './curve2d'

/** One self-intersection diagnostic. */
export interface SelfIntersectIssue {
  contourIndex: number
  segA: number
  segB: number
  point?: [number, number]
  overlap: boolean
}

function endpoints(c: Curve2dObj): { start: [number, number]; end: [number, number]; mid: [number, number] } {
  const b = curveBounds(c)
  return {
    start: evaluateCurve2d(c, b.first),
    end: evaluateCurve2d(c, b.last),
    mid: evaluateCurve2d(c, (b.first + b.last) / 2),
  }
}

const JOINT_TOL = 1e-6
/**
 * Relative joint fuzz for large-coordinate contours. Near-tangent adjacent
 * joins (e.g. an arc end meeting a line almost tangentially) are ill-conditioned
 * in the analytic line/circle solve: a ~1e-13 radius drift from the three-point
 * arc reconstruction moves the computed crossing ~1e-5 mm past the true shared
 * endpoint. The amplification scales with sqrt(machine epsilon) * coordinate
 * magnitude, so a 1e-7 relative tolerance keeps that rounding noise classified
 * as the shared joint while staying far below any real self-intersection.
 */
const JOINT_REL_TOL = 1e-7

/**
 * Find the first self-intersection (crossing or overlap) in one closed contour.
 * @param bp - contour curves in order.
 * @param contourIndex - zero-based contour index recorded in the issue.
 * @param tol - intersection tolerance (mm).
 * @returns the first issue, or null when the contour is simple.
 */
export function findContourSelfIntersection(
  bp: Blueprint,
  contourIndex: number,
  tol = 1e-7,
): SelfIntersectIssue | null {
  const curves = bp.curves
  const n = curves.length
  const ends = curves.map(endpoints)
  let scale = 1
  for (const e of ends) {
    for (const q of [e.start, e.end]) {
      scale = Math.max(scale, Math.abs(q[0]), Math.abs(q[1]))
    }
  }
  // Adjacent-segment candidate points are re-solved with a tight residual
  // below, so only genuinely converged intersections survive; retain the
  // numerical acceptance radius as joint fuzz for the joint itself.
  const jointTol = Math.max(JOINT_TOL, JOINT_REL_TOL * scale, tol * 1000)
  for (let i = 0; i < n; i++) {
    const a = curves[i]!
    const ea = ends[i]!
    for (let j = i + 1; j < n; j++) {
      const b = curves[j]!
      const eb = ends[j]!
      const adjacentNext = j === i + 1
      const adjacentWrap = i === 0 && j === n - 1
      const adjacent = adjacentNext || adjacentWrap
      const pairJointTol = adjacent
        ? Math.max(
            jointTol,
            // A near-tangent join can intersect a few 1e-4 mm from the shared
            // endpoint because the reconstructed spline deviates by ~1e-9 mm
            // along the contact stretch (bench/15 trimmed-spline joins).  A
            // sliver shorter than 0.1% of either segment is joint contact, not
            // a real contour self-intersection.
            1e-3 *
              Math.max(
                Math.hypot(ea.end[0] - ea.start[0], ea.end[1] - ea.start[1]),
                Math.hypot(eb.end[0] - eb.start[0], eb.end[1] - eb.start[1]),
              ),
          )
        : jointTol
      let res = intersectCurves2dFn(a, b, tol)

      if (res.segments.length > 0) {
        // Any positive-length collinear overlap is a duplicate edge, adjacent or not.
        const seg = res.segments[0]!
        const [x, y] = evaluateCurve2d(seg, (curveBounds(seg).first + curveBounds(seg).last) / 2)
        return { contourIndex, segA: i, segB: j, point: [x, y], overlap: true }
      }
      if (adjacent && res.points.length > 0) {
        // A near-tangent adjacent join only shares its joint. The numerical
        // solver accepts candidates whose residual is up to 1000*tol, so it
        // can report a false point along the tangent contact region (bench/15
        // spline joins).  Re-solve tightly: a real second crossing still
        // converges below this residual, while the tangent artifact drops out.
        res = intersectCurves2dFn(a, b, tol * 1e-4)
      }
      for (const p of res.points) {
        if (adjacent) {
          // Adjacent segments share their joint endpoint; a two-segment closed
          // contour shares BOTH endpoints, so check every endpoint pair.
          const shared = [ea.start, ea.end, eb.start, eb.end]
          const nearJoint = shared.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= pairJointTol)
          if (nearJoint) continue
        }
        return { contourIndex, segA: i, segB: j, point: p, overlap: false }
      }
    }
  }
  return null
}

/**
 * Run {@link findContourSelfIntersection} over every contour, returning the
 * first issue found.
 * @param blueprints - closed contours.
 * @returns first issue, or null.
 */
export function findSelfIntersection(blueprints: Blueprint[]): SelfIntersectIssue | null {
  for (let i = 0; i < blueprints.length; i++) {
    const issue = findContourSelfIntersection(blueprints[i]!, i)
    if (issue !== null) return issue
  }
  return null
}