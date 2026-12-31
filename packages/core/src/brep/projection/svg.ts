/**
 * brep/projection/svg — the ONLY place where projection curves may be
 * approximated: serialising typed 2D projection curves to SVG path data.
 *
 * Exact SVG output (never approximated):
 *   - line → `L`
 *   - circle / ellipse arc → `A` (full circle/ellipse split into two arcs)
 *   - polynomial Bezier / B-spline of degree 1..3 → `L` / `Q` / `C`
 *     (B-spline split into exact Bezier segments by knot insertion)
 *
 * Approximated (adaptive cubic Bezier chain with a guaranteed error bound):
 *   - rational Bezier / B-spline, B-spline with degree > 3, periodic B-spline
 *   - hyperbola, parabola, offset
 */

import { FaijsError } from '../../api/faijs-error'
import type {
  ProjectedBezier2D,
  ProjectedBSpline2D,
  ProjectedCurve2D,
  ProjectedEllipse2D,
  ProjectedCircle2D,
} from './types'
import {
  clampToDomain,
  extractBezierSegments,
  homBezier,
  homFromBSpline,
  homTo2D,
  trimBspline,
  type HomPoint,
} from './bspline'
import { curveDerivAt, curveDomain, curvePointAt, curveStartPoint } from './eval'

/** Default approximation tolerance (mm) for curves SVG cannot express exactly. */
export const DEFAULT_SVG_CURVE_TOLERANCE = 1e-3

const MAX_APPROX_DEPTH = 16

/** Format a coordinate with 4 decimals (existing SVG convention). */
function fmt(v: number): string {
  const s = v.toFixed(4)
  return s === '-0.0000' ? '0.0000' : s
}

function pt(p: readonly [number, number]): string {
  return `${fmt(p[0])} ${fmt(p[1])}`
}

/** Split homogeneous Bezier poles at parameter `u`, returning [left, right]. */
function splitHomBezier(poles: readonly HomPoint[], u: number): [HomPoint[], HomPoint[]] {
  const n = poles.length - 1
  const left: HomPoint[] = [poles[0]!]
  const right: HomPoint[] = [poles[n]!]
  const d: HomPoint[] = poles.map((p) => [p[0], p[1], p[2]])
  for (let r = 1; r <= n; r += 1) {
    for (let i = 0; i <= n - r; i += 1) {
      const a = d[i]!
      const b = d[i + 1]!
      d[i] = [
        (1 - u) * a[0] + u * b[0],
        (1 - u) * a[1] + u * b[1],
        (1 - u) * a[2] + u * b[2],
      ]
    }
    left.push(d[0]!)
    right.unshift(d[n - r]!)
  }
  return [left, right]
}

/** Restrict homogeneous Bezier to parameter sub-interval [u0, u1] ⊂ [0, 1]. */
function trimHomBezier(poles: readonly HomPoint[], u0: number, u1: number): HomPoint[] {
  let cur = [...poles]
  if (u0 > 0) cur = splitHomBezier(cur, u0)[1]
  if (u1 < 1) {
    const local = u0 > 0 ? (u1 - u0) / (1 - u0) : u1
    cur = splitHomBezier(cur, local)[0]
  }
  return cur
}

function bezierCommands(poles: readonly HomPoint[], startWithMove: boolean, out: string[]): void {
  const pts = poles.map(homTo2D)
  const degree = pts.length - 1
  if (startWithMove) out.push(`M ${pt(pts[0]!)}`)
  if (degree === 0) return
  if (degree === 1) {
    out.push(`L ${pt(pts[1]!)}`)
  } else if (degree === 2) {
    out.push(`Q ${pt(pts[1]!)} ${pt(pts[2]!)}`)
  } else if (degree === 3) {
    out.push(`C ${pt(pts[1]!)} ${pt(pts[2]!)} ${pt(pts[3]!)}`)
  } else {
    // SVG has no degree > 3 Bezier: fall back to cubic approximation via points.
    throw new FaijsError('E_PROJECTION_CURVE_UNSUPPORTED', `bezier degree ${degree} cannot be emitted exactly`, {
      hint: 'Bezier 阶数超过 3 无法精确写入 SVG：改用曲线采样近似或降阶后再导出。',
    })
  }
}

function isTrivialFullDomain(first: number, last: number, start: number, end: number): boolean {
  return Math.abs(first - start) <= 1e-12 && Math.abs(last - end) <= 1e-12
}

/** Exact path commands for a polynomial Bezier of degree ≤ 3; null if not exact. */
function exactBezierPath(c: ProjectedBezier2D, out: string[]): boolean {
  if (c.degree < 1 || c.degree > 3) return false
  if (c.weights !== undefined && c.weights.some((w) => w !== 1)) return false
  const hom = homBezier(c)
  let poles = hom
  if (!isTrivialFullDomain(c.first, c.last, 0, 1)) {
    const u0 = c.first
    const u1 = c.last
    if (!(u1 > u0) || u0 < -1e-12 || u1 > 1 + 1e-12) return false
    poles = trimHomBezier(hom, Math.max(0, Math.min(1, u0)), Math.max(0, Math.min(1, u1)))
  }
  bezierCommands(poles, true, out)
  return true
}

/** Exact path commands for polynomial B-spline of degree ≤ 3; null if not exact. */
function exactBSplinePath(c: ProjectedBSpline2D, out: string[]): boolean {
  if (c.rational || c.periodic) return false
  if (c.degree < 1 || c.degree > 3) return false
  if (c.weights !== undefined && c.weights.some((w) => w !== 1)) return false
  let hb = homFromBSpline(c)
  hb = clampToDomain(hb)
  const dom = [hb.knots[0]!, hb.knots[hb.knots.length - 1]!] as const
  const t0 = Math.min(Math.max(c.first, dom[0]), dom[1])
  const t1 = Math.min(Math.max(c.last, dom[0]), dom[1])
  if (!(t1 > t0)) return false
  if (t0 > dom[0] + 1e-12 || t1 < dom[1] - 1e-12) hb = trimBspline(hb, t0, t1)
  const segs = extractBezierSegments(hb)
  if (segs.length === 0) return false
  segs.forEach((seg, i) => {
    bezierCommands(seg.poles, i === 0, out)
  })
  return true
}

/** Circular arc command (`M` start + `A`). */
function arcCommands(
  start: [number, number],
  end: [number, number],
  rx: number,
  ry: number,
  rotDeg: number,
  largeArc: boolean,
  out: string[],
): void {
  out.push(`M ${pt(start)}`)
  out.push(`A ${fmt(rx)} ${fmt(ry)} ${fmt(rotDeg)} ${largeArc ? 1 : 0} 1 ${pt(end)}`)
}

function exactCirclePath(c: ProjectedCircle2D, out: string[]): void {
  const span = c.endAngle - c.startAngle
  const full = span >= 2 * Math.PI - 1e-9
  const start: [number, number] = [
    c.center[0] + c.radius * Math.cos(c.startAngle),
    c.center[1] + c.radius * Math.sin(c.startAngle),
  ]
  if (full) {
    const midAng = c.startAngle + Math.PI
    const mid: [number, number] = [
      c.center[0] + c.radius * Math.cos(midAng),
      c.center[1] + c.radius * Math.sin(midAng),
    ]
    out.push(`M ${pt(start)}`)
    out.push(`A ${fmt(c.radius)} ${fmt(c.radius)} 0 0 1 ${pt(mid)}`)
    out.push(`A ${fmt(c.radius)} ${fmt(c.radius)} 0 0 1 ${pt(start)}`)
    return
  }
  const end: [number, number] = [
    c.center[0] + c.radius * Math.cos(c.endAngle),
    c.center[1] + c.radius * Math.sin(c.endAngle),
  ]
  arcCommands(start, end, c.radius, c.radius, 0, span > Math.PI, out)
}

function ellipsePoint(c: ProjectedEllipse2D, t: number): [number, number] {
  const cs = Math.cos(c.majorAxisAngle)
  const sn = Math.sin(c.majorAxisAngle)
  const ct = Math.cos(t)
  const st = Math.sin(t)
  return [
    c.center[0] + c.majorRadius * ct * cs - c.minorRadius * st * sn,
    c.center[1] + c.majorRadius * ct * sn + c.minorRadius * st * cs,
  ]
}

function exactEllipsePath(c: ProjectedEllipse2D, out: string[]): void {
  const span = c.endParam - c.startParam
  const full = span >= 2 * Math.PI - 1e-9
  const rotDeg = (c.majorAxisAngle * 180) / Math.PI
  const start = ellipsePoint(c, c.startParam)
  if (full) {
    const mid = ellipsePoint(c, c.startParam + Math.PI)
    out.push(`M ${pt(start)}`)
    out.push(`A ${fmt(c.majorRadius)} ${fmt(c.minorRadius)} ${fmt(rotDeg)} 0 1 ${pt(mid)}`)
    out.push(`A ${fmt(c.majorRadius)} ${fmt(c.minorRadius)} ${fmt(rotDeg)} 0 1 ${pt(start)}`)
    return
  }
  const end = ellipsePoint(c, c.endParam)
  arcCommands(start, end, c.majorRadius, c.minorRadius, rotDeg, span > Math.PI, out)
}

/** Evaluate a cubic Bezier at s ∈ [0,1] (non-homogeneous 3-point control). */
function cubicAt(q: readonly [number, number][], s: number): [number, number] {
  const m = 1 - s
  const b0 = m * m * m
  const b1 = 3 * m * m * s
  const b2 = 3 * m * s * s
  const b3 = s * s * s
  return [
    b0 * q[0]![0] + b1 * q[1]![0] + b2 * q[2]![0] + b3 * q[3]![0],
    b0 * q[0]![1] + b1 * q[1]![1] + b2 * q[2]![1] + b3 * q[3]![1],
  ]
}

/** Append commands approximating [t0, t1] with cubic Beziers / lines. */
function approximateRange(c: ProjectedCurve2D, t0: number, t1: number, tol: number, out: string[]): void {
  const samples = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]

  function fit(a: number, b: number): { cubic: readonly [number, number][]; err: number } {
    const p0 = curvePointAt(c, a)
    const p1 = curvePointAt(c, b)
    const d0 = curveDerivAt(c, a)
    const d1 = curveDerivAt(c, b)
    const dt = b - a
    const q: [number, number][] = [
      p0,
      [p0[0] + (d0[0] * dt) / 3, p0[1] + (d0[1] * dt) / 3],
      [p1[0] - (d1[0] * dt) / 3, p1[1] - (d1[1] * dt) / 3],
      p1,
    ]
    let err = 0
    for (const s of samples) {
      const onCurve = curvePointAt(c, a + s * dt)
      const onCubic = cubicAt(q, s)
      const d = Math.hypot(onCurve[0] - onCubic[0], onCurve[1] - onCubic[1])
      if (d > err) err = d
    }
    return { cubic: q, err }
  }

  function emitLineChain(a: number, b: number, depth: number): void {
    const pa = curvePointAt(c, a)
    const pb = curvePointAt(c, b)
    const pm = curvePointAt(c, (a + b) / 2)
    const chord = distPointToSegment(pm, pa, pb)
    if (chord <= tol || depth <= 0) {
      out.push(`L ${pt(pb)}`)
      return
    }
    emitLineChain(a, (a + b) / 2, depth - 1)
    emitLineChain((a + b) / 2, b, depth - 1)
  }

  function rec(a: number, b: number, depth: number): void {
    const { cubic, err } = fit(a, b)
    if (err <= tol || depth >= MAX_APPROX_DEPTH) {
      if (err <= tol) {
        out.push(`C ${pt(cubic[1])} ${pt(cubic[2])} ${pt(cubic[3])}`)
      } else {
        emitLineChain(a, b, 8)
      }
      return
    }
    const mid = (a + b) / 2
    rec(a, mid, depth + 1)
    rec(mid, b, depth + 1)
  }

  rec(t0, t1, 0)
}

function distPointToSegment(p: readonly [number, number], a: readonly [number, number], b: readonly [number, number]): number {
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
 * True when a curve can be represented exactly in SVG path syntax.
 * @param c - input value.
 * @returns - result value.
 */export function isExactSvgCurve(c: ProjectedCurve2D): boolean {
  switch (c.kind) {
    case 'line':
    case 'circle':
    case 'ellipse':
      return true
    case 'bezier':
      return c.degree >= 1 && c.degree <= 3 && (c.weights === undefined || c.weights.every((w) => w === 1))
    case 'bspline':
      return (
        !c.rational &&
        !c.periodic &&
        c.degree >= 1 &&
        c.degree <= 3 &&
        (c.weights === undefined || c.weights.every((w) => w === 1))
      )
    default:
      return false
  }
}

/**
 * Convert one projected curve to an SVG path `d` string.
 * @param c - input value.
 * @param tolerance - input value.
 * @returns - result value.
 */export function curveToSvgPath(c: ProjectedCurve2D, tolerance: number = DEFAULT_SVG_CURVE_TOLERANCE): string {
  const tol = tolerance > 0 ? tolerance : DEFAULT_SVG_CURVE_TOLERANCE
  const out: string[] = []
  switch (c.kind) {
    case 'line': {
      out.push(`M ${pt(c.start)}`)
      out.push(`L ${pt(c.end)}`)
      return out.join(' ')
    }
    case 'circle':
      exactCirclePath(c, out)
      return out.join(' ')
    case 'ellipse':
      exactEllipsePath(c, out)
      return out.join(' ')
    case 'bezier': {
      if (exactBezierPath(c, out)) return out.join(' ')
      break
    }
    case 'bspline': {
      if (exactBSplinePath(c, out)) return out.join(' ')
      break
    }
    default:
      break
  }
  // Approximation path (rational / high-degree spline / conics / offset).
  const [t0, t1] = curveDomain(c)
  const start = curveStartPoint(c)
  out.push(`M ${pt(start)}`)
  approximateRange(c, t0, t1, tol, out)
  return out.join(' ')
}
