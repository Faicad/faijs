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
  for (let i = 0; i < n; i++) {
    const a = curves[i]!
    const ea = endpoints(a)
    for (let j = i + 1; j < n; j++) {
      const b = curves[j]!
      const eb = endpoints(b)
      const adjacentNext = j === i + 1
      const adjacentWrap = i === 0 && j === n - 1
      const adjacent = adjacentNext || adjacentWrap
      const res = intersectCurves2dFn(a, b, tol)

      if (res.segments.length > 0) {
        // Any positive-length collinear overlap is a duplicate edge, adjacent or not.
        const seg = res.segments[0]!
        const [x, y] = evaluateCurve2d(seg, (curveBounds(seg).first + curveBounds(seg).last) / 2)
        return { contourIndex, segA: i, segB: j, point: [x, y], overlap: true }
      }
      for (const p of res.points) {
        if (adjacent) {
          // Adjacent segments share their joint endpoint; a two-segment closed
          // contour shares BOTH endpoints, so check every endpoint pair.
          const shared = [ea.start, ea.end, eb.start, eb.end]
          const nearJoint = shared.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= JOINT_TOL)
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