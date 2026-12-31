/**
 * brep/projection/bbox — exact bounding boxes of projected 2D curves.
 *
 * Analytic extremes for line / circle / ellipse / hyperbola / parabola; the
 * control-hull enclosure for Bezier / B-spline (conservative, deterministic);
 * offset = base box enlarged by |distance|.
 */

import type { ProjectedCurve2D } from './types'
import { curvePointAt, curveDomain } from './eval'

/** Axis-aligned 2D bounding box `[minX, minY, maxX, maxY]`. */
export type BBox4 = [number, number, number, number]

const EPS = 1e-12

function emptyBox(): BBox4 {
  return [Infinity, Infinity, -Infinity, -Infinity]
}

function include(b: BBox4, p: readonly [number, number]): void {
  if (p[0] < b[0]) b[0] = p[0]
  if (p[1] < b[1]) b[1] = p[1]
  if (p[0] > b[2]) b[2] = p[0]
  if (p[1] > b[3]) b[3] = p[1]
}

/** Is angle `a` covered by the ccw interval `[start, end]` (mod 2π)? */
function angleInInterval(a: number, start: number, end: number): boolean {
  const span = end - start
  if (span >= 2 * Math.PI - 1e-12) return true
  let d = (a - start) % (2 * Math.PI)
  if (d < 0) d += 2 * Math.PI
  return d <= span + 1e-12
}

function includeAngle(b: BBox4, at: (t: number) => [number, number], t: number, start: number, end: number): void {
  if (angleInInterval(t, start, end)) include(b, at(t))
}

/**
 * Exact bounding box of one curve.
 * @param c - input value.
 * @returns - result value.
 */export function curveBBox(c: ProjectedCurve2D): BBox4 {
  const b = emptyBox()
  switch (c.kind) {
    case 'line': {
      include(b, c.start)
      include(b, c.end)
      break
    }
    case 'circle': {
      const at = (t: number): [number, number] => [
        c.center[0] + c.radius * Math.cos(t),
        c.center[1] + c.radius * Math.sin(t),
      ]
      include(b, at(c.startAngle))
      include(b, at(c.endAngle))
      includeAngle(b, at, 0, c.startAngle, c.endAngle)
      includeAngle(b, at, Math.PI / 2, c.startAngle, c.endAngle)
      includeAngle(b, at, Math.PI, c.startAngle, c.endAngle)
      includeAngle(b, at, (3 * Math.PI) / 2, c.startAngle, c.endAngle)
      break
    }
    case 'ellipse': {
      const a = c.majorRadius
      const bb = c.minorRadius
      const cs = Math.cos(c.majorAxisAngle)
      const sn = Math.sin(c.majorAxisAngle)
      const at = (t: number): [number, number] => [
        c.center[0] + a * Math.cos(t) * cs - bb * Math.sin(t) * sn,
        c.center[1] + a * Math.cos(t) * sn + bb * Math.sin(t) * cs,
      ]
      include(b, at(c.startParam))
      include(b, at(c.endParam))
      // dx/dt = 0 → tan t = -(b sinθ)/(a cosθ); dy/dt = 0 → tan t = (b cosθ)/(a sinθ)
      const tX = Math.atan2(-bb * sn, a * cs)
      const tY = Math.atan2(bb * cs, a * sn)
      includeAngle(b, at, tX, c.startParam, c.endParam)
      includeAngle(b, at, tX + Math.PI, c.startParam, c.endParam)
      includeAngle(b, at, tY, c.startParam, c.endParam)
      includeAngle(b, at, tY + Math.PI, c.startParam, c.endParam)
      break
    }
    case 'bezier':
    case 'bspline': {
      for (const p of c.poles) include(b, p)
      break
    }
    case 'hyperbola': {
      const cs = Math.cos(c.axisAngle)
      const sn = Math.sin(c.axisAngle)
      const at = (t: number): [number, number] => {
        const ch = Math.cosh(t)
        const sh = Math.sinh(t)
        return [c.center[0] + c.a * ch * cs - c.b * sh * sn, c.center[1] + c.a * ch * sn + c.b * sh * cs]
      }
      include(b, curvePointAt(c, c.startParam))
      include(b, curvePointAt(c, c.endParam))
      // dx/dt = a sinh t cosθ + b cosh t sinθ = 0 → tanh t = -(b sinθ)/(a cosθ)
      const tx = ratioAcosh(c.a * cs, c.b * sn)
      if (tx !== undefined && Number.isFinite(tx)) {
        includeAngle(b, at, tx, c.startParam, c.endParam)
      }
      // dy/dt = a sinh t sinθ - b cosh t cosθ = 0 → tanh t = (b cosθ)/(a sinθ)
      const ty = ratioAcosh(c.a * sn, -c.b * cs)
      if (ty !== undefined && Number.isFinite(ty)) {
        includeAngle(b, at, ty, c.startParam, c.endParam)
      }
      break
    }
    case 'parabola': {
      const cs = Math.cos(c.axisAngle)
      const sn = Math.sin(c.axisAngle)
      const p = 2 * c.focal
      const at = (t: number): [number, number] => [
        c.vertex[0] + (t * t * cs) / (2 * p) - t * sn,
        c.vertex[1] + (t * t * sn) / (2 * p) + t * cs,
      ]
      include(b, at(c.startParam))
      include(b, at(c.endParam))
      // dx/dt = t cosθ / p - sinθ = 0 → t = p tanθ
      if (Math.abs(cs) > 1e-12) includeAngle(b, at, (p * sn) / cs, c.startParam, c.endParam)
      // dy/dt = t sinθ / p + cosθ = 0 → t = -p cosθ / sinθ
      if (Math.abs(sn) > 1e-12) includeAngle(b, at, (-p * cs) / sn, c.startParam, c.endParam)
      break
    }
    case 'offset': {
      const base = curveBBox(c.base)
      const d = Math.abs(c.distance)
      return [base[0] - d, base[1] - d, base[2] + d, base[3] + d]
    }
  }
  void curveDomain
  return b
}

/** Solve tanh t = rhs (|rhs| < 1) → t = atanh(rhs); undefined when |rhs| ≥ 1. */
function ratioAcosh(num: number, den: number): number | undefined {
  if (Math.abs(den) < EPS) return undefined
  const r = num / den
  if (Math.abs(r) >= 1) return undefined
  return Math.atanh(-r)
}

/**
 * Union bounding box of a list of curves; null when empty.
 * @param curves - input value.
 * @returns - result value.
 */export function bboxOfCurves(curves: readonly ProjectedCurve2D[]): readonly [number, number, number, number] | null {
  let out: BBox4 | null = null
  for (const c of curves) {
    const b = curveBBox(c)
    if (!Number.isFinite(b[0]) || !Number.isFinite(b[1]) || !Number.isFinite(b[2]) || !Number.isFinite(b[3])) continue
    if (out === null) out = [b[0], b[1], b[2], b[3]]
    else {
      out[0] = Math.min(out[0], b[0])
      out[1] = Math.min(out[1], b[1])
      out[2] = Math.max(out[2], b[2])
      out[3] = Math.max(out[3], b[3])
    }
  }
  return out
}
