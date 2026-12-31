/**
 * brep/projection/bspline — B-spline / Bezier utilities for projected 2D
 * curves: exact evaluation (homogeneous de Boor), knot insertion (Boehm),
 * clamping/trimming, exact Bezier-segment extraction (for SVG `L/Q/C` output)
 * and de Casteljau evaluation of Bezier forms.
 *
 * All control points are kept in homogeneous form `[x*w, y*w, w]` internally
 * so rational curves work through the same algorithms.
 */

import type { ProjectedBSpline2D } from './types'

/** Homogeneous control point `[wx, wy, w]`. */
export type HomPoint = readonly [number, number, number]

/** Homogeneous B-spline (full knot vector, length = poles + degree + 1). */
export interface HomBSpline {
  readonly degree: number
  readonly knots: readonly number[]
  readonly poles: readonly HomPoint[]
}

/**
 * Expand distinct knots + multiplicities into the full knot vector.
 * @param knots - input value.
 * @param mults - input value.
 * @returns - result value.
 */export function expandKnots(knots: readonly number[], mults: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < knots.length; i += 1) {
    for (let j = 0; j < mults[i]!; j += 1) out.push(knots[i]!)
  }
  return out
}

/**
 * Build the homogeneous B-spline form of a projected BSpline curve.
 * @param c - input value.
 * @returns - result value.
 */export function homFromBSpline(c: ProjectedBSpline2D): HomBSpline {
  const knots = expandKnots(c.knots, c.multiplicities)
  const poles: HomPoint[] = []
  for (let i = 0; i < c.poles.length; i += 1) {
    const w = c.rational && c.weights !== undefined ? (c.weights[i] ?? 1) : 1
    poles.push([c.poles[i]![0] * w, c.poles[i]![1] * w, w])
  }
  return { degree: c.degree, knots, poles }
}

/**
 * Homogeneous Bezier form of a projected Bezier curve.
 * @param c - input value.
 * @returns - result value.
 */export function homBezier(c: { degree: number; poles: readonly (readonly [number, number])[]; weights?: readonly number[] }): readonly HomPoint[] {
  const out: HomPoint[] = []
  for (let i = 0; i < c.poles.length; i += 1) {
    const w = c.weights !== undefined ? (c.weights[i] ?? 1) : 1
    out.push([c.poles[i]![0] * w, c.poles[i]![1] * w, w])
  }
  return out
}

function countEqual(knots: readonly number[], u: number): number {
  let n = 0
  for (const k of knots) if (k === u) n += 1
  return n
}

/**
 * Insert knot `u` (Boehm, one insertion). `u` must lie inside the domain;
 * inserting at an already-clamped boundary is a no-op.
 * @param hb - input value.
 * @param u - input value.
 * @returns - result value.
 */export function insertKnot(hb: HomBSpline, u: number): HomBSpline {
  const p = hb.degree
  const U = hb.knots
  const P = hb.poles
  const m = U.length - 1
  const domStart = U[p]!
  const domEnd = U[m - p]!
  if (u < domStart || u > domEnd) return hb
  const s = countEqual(U, u)
  if (u === domStart && s >= p + 1) return hb
  if (u === domEnd && s >= p + 1) return hb

  // Span index k: U[k] <= u < U[k+1] (or k = m when u equals the last knot).
  let k = -1
  if (u === U[m]) k = m
  else {
    for (let i = 0; i < m; i += 1) {
      if (U[i]! <= u && u < U[i + 1]!) {
        k = i
        break
      }
    }
  }
  if (k < 0) return hb

  const n = P.length - 1
  const Q: HomPoint[] = new Array(n + 2)
  for (let i = 0; i <= k - p; i += 1) Q[i] = P[i]!
  for (let i = Math.max(k - p + 1, 0); i <= k - s; i += 1) {
    const denom = U[i + p]! - U[i]!
    const alpha = denom === 0 ? 0 : (u - U[i]!) / denom
    const a = P[i]!
    const b = P[i - 1]!
    Q[i] = [
      alpha * a[0] + (1 - alpha) * b[0],
      alpha * a[1] + (1 - alpha) * b[1],
      alpha * a[2] + (1 - alpha) * b[2],
    ]
  }
  for (let i = k - s + 1; i <= n + 1; i += 1) {
    if (i <= 0) continue
    Q[i] = P[i - 1]!
  }
  // Fill any holes left when k-s+1 < 0 (cannot happen for valid spans).
  for (let i = 0; i <= n + 1; i += 1) if (Q[i] === undefined) Q[i] = P[Math.min(i, n)]!

  const newKnots = [...U.slice(0, k + 1), u, ...U.slice(k + 1)]
  return { degree: p, knots: newKnots, poles: Q }
}

/**
 * Insert `u` until its multiplicity reaches `mult` (never lowers multiplicity).
 * @param hb - input value.
 * @param u - input value.
 * @param mult - input value.
 * @returns - result value.
 */export function insertToMultiplicity(hb: HomBSpline, u: number, mult: number): HomBSpline {
  let cur = hb
  let guard = 0
  while (countEqual(cur.knots, u) < mult && guard < 64) {
    const next = insertKnot(cur, u)
    if (next === cur) break
    cur = next
    guard += 1
  }
  return cur
}

/**
 * Clamp a B-spline to its domain: domain endpoints get multiplicity
 * `degree + 1` and knots/control points outside the domain are dropped.
 * @param hb - input value.
 * @returns - result value.
 */export function clampToDomain(hb: HomBSpline): HomBSpline {
  const p = hb.degree
  let cur = hb
  const domStart = cur.knots[p]!
  cur = insertToMultiplicity(cur, domStart, p + 1)
  const domEnd2 = cur.knots[cur.knots.length - 1 - p]!
  cur = insertToMultiplicity(cur, domEnd2, p + 1)
  const U = cur.knots
  const firstA = U.indexOf(domStart)
  let lastB = -1
  for (let i = U.length - 1; i >= 0; i -= 1) {
    if (U[i] === domEnd2) {
      lastB = i
      break
    }
  }
  if (firstA < 0 || lastB < firstA) return cur
  const trimmedKnots = U.slice(firstA, lastB + 1)
  const trimmedPoles = cur.poles.slice(firstA, lastB - p)
  return { degree: p, knots: trimmedKnots, poles: trimmedPoles }
}

/**
 * Trim a clamped B-spline to `[t0, t1]` (both inside the domain), returning a
 * clamped representation whose domain is exactly `[t0, t1]`.
 * @param hb - input value.
 * @param t0 - input value.
 * @param t1 - input value.
 * @returns - result value.
 */export function trimBspline(hb: HomBSpline, t0: number, t1: number): HomBSpline {
  const p = hb.degree
  let cur = clampToDomain(hb)
  const domStart = cur.knots[0]!
  const domEnd = cur.knots[cur.knots.length - 1]!
  if (t0 > domStart) {
    cur = insertToMultiplicity(cur, t0, p + 1)
    const U = cur.knots
    let lastA = -1
    for (let i = U.length - 1; i >= 0; i -= 1) {
      if (U[i] === t0) {
        lastA = i
        break
      }
    }
    const j = lastA - p
    if (j >= 0 && j < cur.poles.length) {
      cur = { degree: p, knots: U.slice(j), poles: cur.poles.slice(j) }
    }
  }
  if (t1 < domEnd) {
    cur = insertToMultiplicity(cur, t1, p + 1)
    const U = cur.knots
    const firstB = U.indexOf(t1)
    if (firstB >= 0) {
      cur = { degree: p, knots: U.slice(0, firstB + 1), poles: cur.poles.slice(0, firstB - p) }
    }
  }
  return cur
}

/**
 * Evaluate a homogeneous B-spline at parameter `t` (de Boor).
 * Returns `[wx, wy, w]`.
 * @param hb - input value.
 * @param t - input value.
 * @returns - result value.
 */export function evalHomBSpline(hb: HomBSpline, t: number): HomPoint {
  const p = hb.degree
  const U = hb.knots
  const P = hb.poles
  const n = P.length - 1
  const domStart = U[p]!
  const domEnd = U[n + 1]!
  if (t <= domStart) return P[0]!
  if (t >= domEnd) return P[n]!
  let k = p
  for (let i = p; i <= n; i += 1) {
    if (U[i]! <= t && t < U[i + 1]!) {
      k = i
      break
    }
  }
  const d: HomPoint[] = []
  for (let j = 0; j <= p; j += 1) d.push(P[k - p + j]!)
  for (let r = 1; r <= p; r += 1) {
    for (let j = p; j >= r; j -= 1) {
      const denom = U[k + 1 + j - r]! - U[k - p + j]!
      const alpha = denom === 0 ? 0 : (t - U[k - p + j]!) / denom
      const a = d[j]!
      const b = d[j - 1]!
      d[j] = [
        (1 - alpha) * b[0] + alpha * a[0],
        (1 - alpha) * b[1] + alpha * a[1],
        (1 - alpha) * b[2] + alpha * a[2],
      ]
    }
  }
  return d[p]!
}

/**
 * Evaluate a homogeneous Bezier curve (de Casteljau) at `u ∈ [0,1]`.
 * @param poles - input value.
 * @param u - input value.
 * @returns - result value.
 */export function evalHomBezier(poles: readonly HomPoint[], u: number): HomPoint {
  const d: HomPoint[] = poles.map((p) => [p[0], p[1], p[2]])
  const n = d.length - 1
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
  }
  const h = d[0]!
  return h
}

/**
 * Divide a homogeneous point by its weight.
 * @param p - input value.
 * @returns - result value.
 */export function homTo2D(p: HomPoint): [number, number] {
  const w = p[2] === 0 ? 1 : p[2]
  return [p[0] / w, p[1] / w]
}

/** One Bezier segment of a clamped B-spline (homogeneous poles). */
export interface BezierSegment {
  readonly t0: number
  readonly t1: number
  readonly degree: number
  readonly poles: readonly HomPoint[]
}

/**
 * Extract exact Bezier segments from a clamped B-spline (knot insertion to
 * multiplicity = degree at every internal knot). Works for rational curves
 * too (homogeneous poles); callers that need exact SVG output must check
 * `isRational`.
 * @param hb - input value.
 * @returns - result value.
 */export function extractBezierSegments(hb: HomBSpline): BezierSegment[] {
  const p = hb.degree
  let cur = clampToDomain(hb)
  const distinct: number[] = []
  for (const k of cur.knots) if (distinct.length === 0 || distinct[distinct.length - 1] !== k) distinct.push(k)
  for (let i = 1; i < distinct.length - 1; i += 1) {
    cur = insertToMultiplicity(cur, distinct[i]!, p)
  }
  const knots: number[] = []
  for (const k of cur.knots) if (knots.length === 0 || knots[knots.length - 1] !== k) knots.push(k)
  const segs: BezierSegment[] = []
  for (let j = 0; j + 1 < knots.length; j += 1) {
    const poles = cur.poles.slice(j * p, j * p + p + 1)
    if (poles.length === p + 1) segs.push({ t0: knots[j]!, t1: knots[j + 1]!, degree: p, poles })
  }
  return segs
}
