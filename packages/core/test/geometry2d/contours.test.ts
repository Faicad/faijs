/**
 * @vitest-environment node
 *
 * Pure 2D contour layer: chaining, sampling, nesting, Blueprint conversion.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONTOUR_TOLERANCE,
  chainCurvesToLoops,
  classifyContourLoops,
  curveEnd,
  curveStart,
  loopMeta,
  loopsToBlueprints,
  makeContourLoop,
  reverseCurve2d,
  sampleCurve2d,
  sampleCurveSequence,
  type ContourLoop,
} from '../../src/geometry2d/contours'
import {
  makeBSpline2d,
  makeBezier2d,
  makeCircle2d,
  makeLine2d,
  trimCurve,
  type Curve2dObj,
} from '../../src/geometry2d/curve2d'

function squareCurves(x0: number, y0: number, side: number): Curve2dObj[] {
  const x1 = x0 + side
  const y1 = y0 + side
  return [
    makeLine2d(x0, y0, x1, y0),
    makeLine2d(x1, y0, x1, y1),
    makeLine2d(x1, y1, x0, y1),
    makeLine2d(x0, y1, x0, y0),
  ]
}

function squareLoop(x0: number, y0: number, side: number): ContourLoop {
  const loop = makeContourLoop(squareCurves(x0, y0, side))
  expect(loop).not.toBeNull()
  return loop!
}

describe('geometry2d/contours basics', () => {
  it('exposes default tolerance and start/end/sample helpers', () => {
    expect(DEFAULT_CONTOUR_TOLERANCE).toBe(1e-6)
    const line = makeLine2d(1, 2, 4, 6)
    expect(curveStart(line)).toEqual([1, 2])
    expect(curveEnd(line)).toEqual([4, 6])
    expect(sampleCurve2d(line, 4)).toHaveLength(5)
    expect(sampleCurve2d(line).length).toBeGreaterThanOrEqual(3)
  })

  it('samples curve sequences without duplicate joins', () => {
    const pts = sampleCurveSequence([
      makeLine2d(0, 0, 10, 0),
      makeLine2d(10, 0, 10, 10),
    ])
    expect(pts[0]).toEqual([0, 0])
    expect(pts[pts.length - 1]).toEqual([10, 10])
    for (let i = 1; i < pts.length; i++) {
      expect(Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1])).toBeGreaterThan(1e-9)
    }
  })

  it('reverses line/circle/ellipse/bezier/bspline/trimmed curves', () => {
    const line = reverseCurve2d(makeLine2d(0, 0, 3, 4))
    expect(curveStart(line)).toEqual([3, 4])
    expect(curveEnd(line)).toEqual([0, 0])
    const circle = makeCircle2d(0, 0, 5, true)
    expect(reverseCurve2d(circle)).toMatchObject({ kind2d: 'circle', sense: false })
    const bez = reverseCurve2d(makeBezier2d([[0, 0], [1, 2], [3, 2], [4, 0]]))
    expect(bez.kind2d === 'bezier' && bez.poles[0]).toEqual([4, 0])
    const spline = makeBSpline2d([[0, 0], [5, 5], [10, 0]], [0, 1], [3, 3], 2, false)
    const rs = reverseCurve2d(spline)
    expect(rs.kind2d).toBe('bspline')
    expect(curveStart(rs)[0]).toBeCloseTo(curveEnd(spline)[0], 9)
    const arc = trimCurve(circle, 0.2, 1.1)
    const rare = reverseCurve2d(arc)
    expect(rare.kind2d).toBe('trimmed')
    expect(curveStart(rare)[0]).toBeCloseTo(curveEnd(arc)[0], 9)
    expect(curveEnd(rare)[1]).toBeCloseTo(curveStart(arc)[1], 9)
  })
})

describe('makeContourLoop / chainCurvesToLoops', () => {
  it('rejects empty and open curve sequences', () => {
    expect(makeContourLoop([])).toBeNull()
    expect(makeContourLoop([makeLine2d(0, 0, 10, 0)] as Curve2dObj[])).toBeNull()
  })

  it('enforces closure tolerance', () => {
    const curves: Curve2dObj[] = [
      makeLine2d(0, 0, 10, 0),
      makeLine2d(10, 0, 10, 10),
      makeLine2d(10, 10, 0.05, 0),
    ]
    expect(makeContourLoop(curves, undefined, { tolerance: 0.01 })).toBeNull()
    const loop = makeContourLoop(curves, undefined, { tolerance: 0.1, samplesPerCurve: 8, maxChains: 1 })
    expect(loop).not.toBeNull()
    expect(loop!.signedArea).toBeGreaterThan(0)
  })

  it('chains shuffled/reversed edges and closes short gaps with a short segment', () => {
    const a = makeLine2d(0, 0, 10, 0)
    const b = makeLine2d(10, 10, 10, 0)
    const c = makeLine2d(10, 10, 0, 10)
    const d = makeLine2d(0, 10, 0, 0)
    const res = chainCurvesToLoops([b, c, a, d])
    expect(res.loops).toHaveLength(1)
    expect(Math.abs(res.loops[0]!.signedArea)).toBeCloseTo(100, 6)
    expect(res.openChains).toHaveLength(0)
    expect(res.warnings).toHaveLength(0)
  })

  it('closes a residual gap within tolerance with an explicit short line', () => {
    const res = chainCurvesToLoops([
      makeLine2d(0, 0, 10, 0),
      makeLine2d(10, 0, 10, 10),
      makeLine2d(10, 10, 0.0005, 0),
    ], { tolerance: 0.01 })
    expect(res.loops).toHaveLength(1)
    expect(res.loops[0]!.curves.length).toBe(4)
  })

  it('accepts self-closed circles and reports degenerate loops', () => {
    const res = chainCurvesToLoops([makeCircle2d(0, 0, 5, true)], { samplesPerCurve: 256 })
    expect(res.loops).toHaveLength(1)
    expect(Math.abs(res.loops[0]!.signedArea)).toBeCloseTo(Math.PI * 25, 1)
    const bad = chainCurvesToLoops([makeLine2d(0, 0, 1, 1), makeLine2d(1, 1, 2, 2)], {})
    expect(bad.loops).toHaveLength(0)
    expect(bad.openChains).toHaveLength(1)
    expect(bad.warnings[0]?.code).toBe('CONTOUR_OPEN_CHAIN')
  })

  it('reports residual curves as open after maxChains', () => {
    const res = chainCurvesToLoops([
      makeLine2d(0, 0, 1, 0),
      makeLine2d(5, 5, 6, 5),
      makeLine2d(9, 9, 10, 9),
    ], { maxChains: 1 })
    expect(res.openChains.length).toBeGreaterThanOrEqual(1)
    expect(res.warnings.some((w) => w.code === 'CONTOUR_OPEN_CHAIN')).toBe(true)
  })
})

describe('classifyContourLoops / Blueprint conversion', () => {
  it('groups outer, hole and island loops preserving loop identity', () => {
    const outer = squareLoop(0, 0, 100)
    const hole = squareLoop(20, 20, 60)
    const island = squareLoop(40, 40, 20)
    const groups = classifyContourLoops([hole, outer, island])
    expect(groups).toHaveLength(2)
    const gOuter = groups.find((g) => g.outer === outer)
    const gIsland = groups.find((g) => g.outer === island)
    expect(gOuter?.holes).toEqual([hole])
    expect(gIsland?.holes).toEqual([])
    expect(classifyContourLoops([])).toEqual([])
  })

  it('converts loops to Blueprints and builds loop metadata', () => {
    const loop = squareLoop(0, 0, 10)
    const bps = loopsToBlueprints([loop])
    expect(bps).toHaveLength(1)
    expect(bps[0]!.curves).toHaveLength(4)
    expect(loopMeta('L1', { kind: 'dxf', entityType: 'LWPOLYLINE', index: 2 })).toEqual({
      layer: 'L1',
      source: { kind: 'dxf', entityType: 'LWPOLYLINE', index: 2 },
    })
    expect(loopMeta()).toEqual({})
  })
})
