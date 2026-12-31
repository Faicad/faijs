/**
 * brep/projection/sample — sample projected curves into polylines (used by
 * the numeric `projectViewPolylines` outlet; SVG output never samples).
 */

import type { ProjectedCurve2D } from './types'
import { curvePointAt, curveDomain, curveStartPoint } from './eval'

/** Max angular step for exact circular/elliptical arcs (5°). */
const ARC_STEP = Math.PI / 36

function distPointToSegment(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-30) return Math.hypot(p[0] - a[0], p[1] - a[1])
  let s = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2
  if (s < 0) s = 0
  else if (s > 1) s = 1
  return Math.hypot(p[0] - (a[0] + s * dx), p[1] - (a[1] + s * dy))
}

/**
 * Sample one projected curve into a polyline.
 * @param c - input value.
 * @param chordTol - input value.
 * @returns - result value.
 */export function sampleCurve(c: ProjectedCurve2D, chordTol: number): [number, number][] {
  switch (c.kind) {
    case 'line':
      return [
        [c.start[0], c.start[1]],
        [c.end[0], c.end[1]],
      ]
    case 'circle': {
      const span = c.endAngle - c.startAngle
      const n = Math.max(2, Math.ceil(span / ARC_STEP))
      const pts: [number, number][] = []
      for (let i = 0; i <= n; i += 1) {
        const t = c.startAngle + (span * i) / n
        pts.push([c.center[0] + c.radius * Math.cos(t), c.center[1] + c.radius * Math.sin(t)])
      }
      return pts
    }
    case 'ellipse': {
      const span = c.endParam - c.startParam
      const n = Math.max(2, Math.ceil(span / ARC_STEP))
      return sampleRange(c, c.startParam, c.endParam, n, chordTol)
    }
    default: {
      const [t0, t1] = curveDomain(c)
      return sampleAdaptive(c, t0, t1, chordTol)
    }
  }
}

function sampleRange(c: ProjectedCurve2D, t0: number, t1: number, minSegments: number, chordTol: number): [number, number][] {
  const pts: [number, number][] = []
  const tols = Math.max(chordTol, 1e-6)
  for (let i = 0; i < minSegments; i += 1) {
    const a = t0 + ((t1 - t0) * i) / minSegments
    const b = t0 + ((t1 - t0) * (i + 1)) / minSegments
    if (i === 0) pts.push(curvePointAt(c, a))
    subdivide(c, a, b, tols, pts, 4)
  }
  return pts
}

function sampleAdaptive(c: ProjectedCurve2D, t0: number, t1: number, chordTol: number): [number, number][] {
  const tols = Math.max(chordTol, 1e-6)
  const pts: [number, number][] = []
  const baseSegments = 8
  for (let i = 0; i < baseSegments; i += 1) {
    const a = t0 + ((t1 - t0) * i) / baseSegments
    const b = t0 + ((t1 - t0) * (i + 1)) / baseSegments
    if (i === 0) pts.push(curvePointAt(c, a))
    subdivide(c, a, b, tols, pts, 4)
  }
  return pts
}

function subdivide(
  c: ProjectedCurve2D,
  a: number,
  b: number,
  tol: number,
  out: [number, number][],
  depth: number,
): void {
  const pa = curvePointAt(c, a)
  const pb = curvePointAt(c, b)
  const mid = (a + b) / 2
  const pm = curvePointAt(c, mid)
  const dev = distPointToSegment(pm, pa, pb)
  if (dev <= tol || depth <= 0 || out.length > 512) {
    out.push(pb)
    return
  }
  subdivide(c, a, mid, tol, out, depth - 1)
  subdivide(c, mid, b, tol, out, depth - 1)
}

/**
 * Sample a set of curves into polylines.
 * @param curves - input value.
 * @param chordTol - input value.
 * @returns - result value.
 */export function sampleCurves(curves: readonly ProjectedCurve2D[], chordTol: number): [number, number][][] {
  const out: [number, number][][] = []
  for (const c of curves) {
    const poly = sampleCurve(c, chordTol)
    if (poly.length >= 2) out.push(poly)
  }
  return out
}

export { curveStartPoint }
