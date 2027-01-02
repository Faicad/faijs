/**
 * Adapters from pure 2D contours (`Curve2dObj` / `ContourLoop` / `Blueprint`)
 * to `ProfileLoop` segment data used by `cad.profile`.
 *
 * The main DXF/SVG pipeline passes `Blueprint`s directly to `buildProfileShape`
 * (preserving exact circles/arcs/ellipses/B-splines). This bridge exists for
 * serialization and consumers that want `ProfileLoop` data.
 *
 * @module
 */
import type { ProfileLoop, ProfileSeg, ProfileSplineSeg } from './profile'
import {
  curveBounds,
  evaluateCurve2d,
  type Curve2dObj,
  type BSpline2d,
} from '../geometry2d/curve2d'
import { sampleCurve2d, type ContourLoop } from '../geometry2d/contours'
import { Blueprint } from '../geometry2d/blueprint'

function lineSeg(x1: number, y1: number, x2: number, y2: number): ProfileSeg {
  return { kind: 'line', x1, y1, x2, y2 }
}

function fullCircleSegs(cx: number, cy: number, radius: number, sense: boolean): ProfileSeg[] {
  const start = 0
  const half = sense ? Math.PI : -Math.PI
  const secondStart = sense ? Math.PI : -Math.PI
  return [
    { kind: 'centerSweepArc', cx, cy, radius, startAngle: start, sweepAngle: half },
    { kind: 'centerSweepArc', cx, cy, radius, startAngle: secondStart, sweepAngle: half },
  ]
}

function bsplineSeg(c: BSpline2d): ProfileSplineSeg {
  const poles: number[] = []
  for (const p of c.poles) poles.push(p[0], p[1])
  return {
    kind: 'spline',
    degree: c.degree,
    poles,
    knots: [...c.knots],
    multiplicities: [...c.multiplicities],
    periodic: c.isPeriodic,
    ...(c.weights ? { weights: [...c.weights] } : {}),
  }
}

/**
 * Convert one exact 2D curve into `ProfileSeg` data.
 * @param c - curve to convert.
 * @returns profile segment(s) (a full circle becomes two half arcs).
 */
export function curve2dToProfileSegs(c: Curve2dObj): ProfileSeg[] {
  switch (c.kind2d) {
    case 'line': {
      const b = curveBounds(c)
      const [x1, y1] = evaluateCurve2d(c, b.first)
      const [x2, y2] = evaluateCurve2d(c, b.last)
      return [lineSeg(x1, y1, x2, y2)]
    }
    case 'circle':
      return fullCircleSegs(c.cx, c.cy, c.radius, c.sense)
    case 'trimmed': {
      const basis = c.basis
      if (basis.kind2d === 'circle') {
        const startAngle = basis.sense ? c.tStart : -c.tStart
        const endAngle = basis.sense ? c.tEnd : -c.tEnd
        const sweep = endAngle - startAngle
        if (Math.abs(sweep) <= 1e-12) {
          const b = curveBounds(c)
          const [x1, y1] = evaluateCurve2d(c, b.first)
          const [x2, y2] = evaluateCurve2d(c, b.last)
          return [lineSeg(x1, y1, x2, y2)]
        }
        if (Math.abs(sweep) >= Math.PI * 2 - 1e-9) {
          return fullCircleSegs(basis.cx, basis.cy, basis.radius, sweep > 0)
        }
        return [{
          kind: 'centerSweepArc',
          cx: basis.cx,
          cy: basis.cy,
          radius: basis.radius,
          startAngle,
          sweepAngle: sweep,
        }]
      }
      if (basis.kind2d === 'ellipse') {
        const startAngle = basis.sense ? c.tStart : -c.tStart
        const endAngle = basis.sense ? c.tEnd : -c.tEnd
        return [{
          kind: 'ellipse',
          cx: basis.cx,
          cy: basis.cy,
          majorRadius: basis.majorRadius,
          minorRadius: basis.minorRadius,
          angleXU: basis.xDirAngle,
          startAngle,
          endAngle,
        }]
      }
      if (basis.kind2d === 'bezier' || basis.kind2d === 'bspline') {
        // Trimmed spline: preserve basis control data with a trim range.
        const seg: ProfileSplineSeg = basis.kind2d === 'bspline'
          ? bsplineSeg(basis)
          : {
              kind: 'spline',
              degree: basis.poles.length - 1,
              poles: basis.poles.flatMap(([x, y]) => [x, y]),
              knots: [0, 1],
              multiplicities: [basis.poles.length, basis.poles.length],
            }
        return [{ ...seg, first: c.tStart, last: c.tEnd }]
      }
      return sampledLineSegs(c)
    }
    case 'ellipse':
      return [{
        kind: 'ellipse',
        cx: c.cx,
        cy: c.cy,
        majorRadius: c.majorRadius,
        minorRadius: c.minorRadius,
        angleXU: c.xDirAngle,
        startAngle: 0,
        endAngle: Math.PI * 2,
      }]
    case 'bezier':
      return [{
        kind: 'spline',
        degree: Math.max(1, c.poles.length - 1),
        poles: c.poles.flatMap(([x, y]) => [x, y]),
        knots: [0, 1],
        multiplicities: [c.poles.length, c.poles.length],
      }]
    case 'bspline':
      return [bsplineSeg(c)]
    case 'hyperbola':
    case 'parabola':
      return sampledLineSegs(c)
  }
}

function sampledLineSegs(c: Curve2dObj): ProfileSeg[] {
  const pts = sampleCurve2d(c, 32)
  const segs: ProfileSeg[] = []
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!
    const b = pts[i + 1]!
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= 1e-12) continue
    segs.push(lineSeg(a[0], a[1], b[0], b[1]))
  }
  return segs
}

/**
 * Convert an ordered curve sequence into a `ProfileLoop`.
 * @param curves - ordered 2D curves.
 * @returns profile loop segment data.
 */
export function curvesToProfileLoop(curves: Curve2dObj[]): ProfileLoop {
  return { segments: curves.flatMap((c) => curve2dToProfileSegs(c)) }
}

/**
 * Convert a `Blueprint` into a `ProfileLoop`.
 * @param bp - blueprint to convert.
 * @returns profile loop segment data.
 */
export function blueprintToProfileLoop(bp: Blueprint): ProfileLoop {
  return curvesToProfileLoop(bp.curves)
}

/**
 * Convert a `ContourLoop` into a `ProfileLoop`.
 * @param loop - contour loop to convert.
 * @returns profile loop segment data.
 */
export function contourLoopToProfileLoop(loop: ContourLoop): ProfileLoop {
  return curvesToProfileLoop(loop.curves)
}
