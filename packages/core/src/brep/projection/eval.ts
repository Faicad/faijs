/**
 * brep/projection/eval — point / derivative evaluation for every projected
 * 2D curve kind (used by bounding boxes, SVG approximation and sampling).
 */

import type {
  ProjectedBezier2D,
  ProjectedBSpline2D,
  ProjectedCircle2D,
  ProjectedCurve2D,
  ProjectedEllipse2D,
} from './types'
import { evalHomBezier, evalHomBSpline, homBezier, homFromBSpline, homTo2D } from './bspline'

/** 2D point [x, y]. */
type P2 = readonly [number, number]

function cosSin(a: number): [number, number] {
  return [Math.cos(a), Math.sin(a)]
}

/**
 * circlePointAt
 * @param c - input value.
 * @param t - input value.
 * @returns - result value.
 */export function circlePointAt(c: ProjectedCircle2D, t: number): [number, number] {
  const [cs, sn] = cosSin(t)
  return [c.center[0] + c.radius * cs, c.center[1] + c.radius * sn]
}

function ellipseBasis(c: { majorAxisAngle: number }): { eMaj: [number, number]; eMin: [number, number] } {
  const [cs, sn] = cosSin(c.majorAxisAngle)
  return { eMaj: [cs, sn], eMin: [-sn, cs] }
}

/**
 * ellipsePointAt
 * @param c - input value.
 * @param t - input value.
 * @returns - result value.
 */export function ellipsePointAt(c: ProjectedEllipse2D, t: number): [number, number] {
  const { eMaj, eMin } = ellipseBasis(c)
  const [cs, sn] = cosSin(t)
  const a = c.majorRadius * cs
  const b = c.minorRadius * sn
  return [c.center[0] + a * eMaj[0] + b * eMin[0], c.center[1] + a * eMaj[1] + b * eMin[1]]
}

function bezierPointAt(c: ProjectedBezier2D, t: number): [number, number] {
  const u = c.last === c.first ? 0 : (t - c.first) / (c.last - c.first)
  return homTo2D(evalHomBezier(homBezier(c), u))
}

function bezierDerivAt(c: ProjectedBezier2D, t: number): [number, number] {
  const h = 1e-6 * Math.max(1, Math.abs(c.last - c.first))
  const a = clampedParam(c, t)
  const t0 = Math.max(c.first, a - h)
  const t1 = Math.min(c.last, a + h)
  if (t1 === t0) return [0, 0]
  const p0 = bezierPointAt(c, t0)
  const p1 = bezierPointAt(c, t1)
  return [(p1[0] - p0[0]) / (t1 - t0), (p1[1] - p0[1]) / (t1 - t0)]
}

function clampedParam(c: ProjectedBezier2D | ProjectedBSpline2D, t: number): number {
  if (t < c.first) return c.first
  if (t > c.last) return c.last
  return t
}

function bsplinePointAt(c: ProjectedBSpline2D, t: number): [number, number] {
  return homTo2D(evalHomBSpline(homFromBSpline(c), clampedParam(c, t)))
}

/**
 * Evaluate the 2D point of any projected curve at parameter `t`.
 * @param c - input value.
 * @param t - input value.
 * @returns - result value.
 */export function curvePointAt(c: ProjectedCurve2D, t: number): [number, number] {
  switch (c.kind) {
    case 'line': {
      const [dx, dy] = [c.end[0] - c.start[0], c.end[1] - c.start[1]]
      return [c.start[0] + dx * t, c.start[1] + dy * t]
    }
    case 'circle':
      return circlePointAt(c, t)
    case 'ellipse':
      return ellipsePointAt(c, t)
    case 'bezier':
      return bezierPointAt(c, t)
    case 'bspline':
      return bsplinePointAt(c, t)
    case 'hyperbola': {
      const { eMaj, eMin } = ellipseBasis({ majorAxisAngle: c.axisAngle })
      const ch = Math.cosh(t)
      const sh = Math.sinh(t)
      const a = c.a * ch
      const b = c.b * sh
      return [c.center[0] + a * eMaj[0] + b * eMin[0], c.center[1] + a * eMaj[1] + b * eMin[1]]
    }
    case 'parabola': {
      const { eMaj: eAxis, eMin: ePerp } = ellipseBasis({ majorAxisAngle: c.axisAngle })
      const p = 2 * c.focal
      const a = (t * t) / (2 * p)
      return [c.vertex[0] + a * eAxis[0] + t * ePerp[0], c.vertex[1] + a * eAxis[1] + t * ePerp[1]]
    }
    case 'offset': {
      const bp = curvePointAt(c.base, t)
      const n = leftNormal(c.base, t)
      return [bp[0] + c.distance * n[0], bp[1] + c.distance * n[1]]
    }
  }
}

function tangent2D(c: ProjectedCurve2D, t: number): [number, number] {
  switch (c.kind) {
    case 'line':
      return [c.end[0] - c.start[0], c.end[1] - c.start[1]]
    case 'circle': {
      const [cs, sn] = cosSin(t)
      return [-c.radius * sn, c.radius * cs]
    }
    case 'ellipse': {
      const { eMaj, eMin } = ellipseBasis(c)
      const [cs, sn] = cosSin(t)
      const a = -c.majorRadius * sn
      const b = c.minorRadius * cs
      return [a * eMaj[0] + b * eMin[0], a * eMaj[1] + b * eMin[1]]
    }
    case 'bezier':
      return bezierDerivAt(c, t)
    case 'hyperbola': {
      const { eMaj, eMin } = ellipseBasis({ majorAxisAngle: c.axisAngle })
      const sh = Math.sinh(t)
      const ch = Math.cosh(t)
      const a = c.a * sh
      const b = c.b * ch
      return [a * eMaj[0] + b * eMin[0], a * eMaj[1] + b * eMin[1]]
    }
    case 'parabola': {
      const { eMaj: eAxis, eMin: ePerp } = ellipseBasis({ majorAxisAngle: c.axisAngle })
      const p = 2 * c.focal
      const a = t / p
      return [a * eAxis[0] + ePerp[0], a * eAxis[1] + ePerp[1]]
    }
    default:
      return [0, 0]
  }
}

function leftNormal(c: ProjectedLine2DBaseLike | ProjectedCircle2D | ProjectedEllipse2D, t: number): [number, number] {
  const tv = tangent2D(c as ProjectedCurve2D, t)
  const len = Math.hypot(tv[0], tv[1])
  if (len < 1e-15) return [0, 0]
  return [-tv[1] / len, tv[0] / len]
}

type ProjectedLine2DBaseLike = ProjectedCurve2D

/**
 * Derivative dP/dt of any projected curve (numeric for B-spline / Bezier).
 * @param c - input value.
 * @param t - input value.
 * @returns - result value.
 */export function curveDerivAt(c: ProjectedCurve2D, t: number): [number, number] {
  switch (c.kind) {
    case 'bspline': {
      const h = 1e-6 * Math.max(1, Math.abs(c.last - c.first))
      const a = clampedParam(c, t)
      const t0 = Math.max(c.first, a - h)
      const t1 = Math.min(c.last, a + h)
      if (t1 === t0) return [0, 0]
      const p0 = bsplinePointAt(c, t0)
      const p1 = bsplinePointAt(c, t1)
      return [(p1[0] - p0[0]) / (t1 - t0), (p1[1] - p0[1]) / (t1 - t0)]
    }
    case 'offset': {
      const h = 1e-6 * Math.max(1, Math.abs(t))
      const p0 = curvePointAt(c, t - h)
      const p1 = curvePointAt(c, t + h)
      return [(p1[0] - p0[0]) / (2 * h), (p1[1] - p0[1]) / (2 * h)]
    }
    default:
      if (c.kind === 'bezier') return bezierDerivAt(c, t)
      return tangent2D(c, t)
  }
}

/**
 * Start point of the curve (at its natural first parameter).
 * @param c - input value.
 * @returns - result value.
 */export function curveStartPoint(c: ProjectedCurve2D): [number, number] {
  switch (c.kind) {
    case 'line':
      return [c.start[0], c.start[1]]
    case 'circle':
      return circlePointAt(c, c.startAngle)
    case 'ellipse':
      return ellipsePointAt(c, c.startParam)
    case 'bezier':
    case 'bspline':
      return curvePointAt(c, c.first)
    case 'hyperbola':
    case 'parabola':
      return curvePointAt(c, c.startParam)
    case 'offset':
      return curvePointAt(c, c.first)
  }
}

/**
 * End point of the curve (at its natural last parameter).
 * @param c - input value.
 * @returns - result value.
 */export function curveEndPoint(c: ProjectedCurve2D): [number, number] {
  switch (c.kind) {
    case 'line':
      return [c.end[0], c.end[1]]
    case 'circle':
      return circlePointAt(c, c.endAngle)
    case 'ellipse':
      return ellipsePointAt(c, c.endParam)
    case 'bezier':
    case 'bspline':
      return curvePointAt(c, c.last)
    case 'hyperbola':
    case 'parabola':
      return curvePointAt(c, c.endParam)
    case 'offset':
      return curvePointAt(c, c.last)
  }
}

/**
 * Parameter span `[t0, t1]` of the curve's natural parameter.
 * @param c - input value.
 * @returns - result value.
 */export function curveDomain(c: ProjectedCurve2D): [number, number] {
  switch (c.kind) {
    case 'line':
      return [0, 1]
    case 'circle':
      return [c.startAngle, c.endAngle]
    case 'ellipse':
      return [c.startParam, c.endParam]
    case 'bezier':
    case 'bspline':
      return [c.first, c.last]
    case 'hyperbola':
    case 'parabola':
      return [c.startParam, c.endParam]
    case 'offset':
      return [c.first, c.last]
  }
}

export type { P2 }
