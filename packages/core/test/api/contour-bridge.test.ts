/**
 * @vitest-environment node
 *
 * Adapters from pure 2D curves/loops/Blueprints to cad.profile ProfileLoop data.
 */
import { describe, expect, it } from 'vitest'
import {
  blueprintToProfileLoop,
  contourLoopToProfileLoop,
  curve2dToProfileSegs,
  curvesToProfileLoop,
} from '../../src/api/contour-bridge'
import {
  makeBezier2d,
  makeBSpline2d,
  makeCircle2d,
  makeEllipse2d,
  makeHyperbola2d,
  makeLine2d,
  makeParabola2d,
  trimCurve,
} from '../../src/geometry2d/curve2d'
import { makeContourLoop } from '../../src/geometry2d/contours'
import { Blueprint } from '../../src/geometry2d/blueprint'

describe('contour-bridge', () => {
  it('converts lines, full circles and trimmed arcs', () => {
    const line = curve2dToProfileSegs(makeLine2d(0, 0, 2, 0))
    expect(line).toEqual([{ kind: 'line', x1: 0, y1: 0, x2: 2, y2: 0 }])
    const circle = curve2dToProfileSegs(makeCircle2d(0, 0, 5, true))
    expect(circle).toHaveLength(2)
    expect(circle.every((s) => s.kind === 'centerSweepArc')).toBe(true)
    const cw = curve2dToProfileSegs(makeCircle2d(0, 0, 5, false))
    expect(cw).toHaveLength(2)
    const arc = curve2dToProfileSegs(trimCurve(makeCircle2d(0, 0, 5, true), 0.5, 1.5))
    expect(arc).toHaveLength(1)
    expect(arc[0]!.kind).toBe('centerSweepArc')
    const zero = curve2dToProfileSegs(trimCurve(makeCircle2d(0, 0, 5, true), 0.5, 0.5))
    expect(zero[0]!.kind).toBe('line')
    const fullArc = curve2dToProfileSegs(trimCurve(makeCircle2d(0, 0, 5, false), 0, Math.PI * 2))
    expect(fullArc).toHaveLength(2)
  })

  it('converts ellipses, trimmed ellipses, beziers and splines', () => {
    const ell = curve2dToProfileSegs(makeEllipse2d(0, 0, 10, 5, 1, 0, true))
    expect(ell[0]!.kind).toBe('ellipse')
    const trimmedEll = curve2dToProfileSegs(trimCurve(makeEllipse2d(0, 0, 10, 5, 1, 0, true), 0.2, 1.2))
    expect(trimmedEll[0]!.kind).toBe('ellipse')
    const bez = curve2dToProfileSegs(makeBezier2d([[0, 0], [1, 2], [3, 2], [4, 0]]))
    expect(bez[0]!.kind).toBe('spline')
    const bs = curve2dToProfileSegs(makeBSpline2d([[0, 0], [5, 5], [10, 0]], [0, 1], [3, 3], 2, false, [1, 2, 1]))
    expect(bs[0]!.kind).toBe('spline')
    if (bs[0]!.kind === 'spline') expect(bs[0]!.weights).toEqual([1, 2, 1])
    const trimmedBez = curve2dToProfileSegs(trimCurve(makeBezier2d([[0, 0], [1, 2], [3, 2], [4, 0]]), 0.1, 0.9))
    expect(trimmedBez[0]!.kind).toBe('spline')
    if (trimmedBez[0]!.kind === 'spline') {
      expect(trimmedBez[0]!.first).toBe(0.1)
      expect(trimmedBez[0]!.last).toBe(0.9)
    }
    const trimmedBs = curve2dToProfileSegs(trimCurve(makeBSpline2d([[0, 0], [5, 5], [10, 0]], [0, 1], [3, 3], 2, false), 0.1, 0.4))
    expect(trimmedBs[0]!.kind).toBe('spline')
  })

  it('samples fallback curve kinds into line segments', () => {
    const hyper = curve2dToProfileSegs(makeHyperbola2d(0, 0, 2, 1))
    expect(hyper.length).toBeGreaterThan(0)
    expect(hyper.every((s) => s.kind === 'line')).toBe(true)
    const parabola = curve2dToProfileSegs(makeParabola2d(0, 0, 1))
    expect(parabola.length).toBeGreaterThan(0)
    const trimmedLine = curve2dToProfileSegs(trimCurve(makeLine2d(0, 0, 10, 0), 0.2, 0.7))
    expect(trimmedLine.length).toBeGreaterThan(0)
  })

  it('converts curve lists, Blueprints and ContourLoops into ProfileLoops', () => {
    const curves = [
      makeLine2d(0, 0, 10, 0),
      makeLine2d(10, 0, 10, 10),
      makeLine2d(10, 10, 0, 10),
      makeLine2d(0, 10, 0, 0),
    ]
    const loop = curvesToProfileLoop(curves)
    expect(loop.segments).toHaveLength(4)
    const bp = blueprintToProfileLoop(new Blueprint(curves))
    expect(bp.segments).toHaveLength(4)
    const cl = makeContourLoop(curves)!
    expect(contourLoopToProfileLoop(cl).segments).toHaveLength(4)
  })
})
