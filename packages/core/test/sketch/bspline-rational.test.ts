/**
 * @vitest-environment node
 *
 * Phase 3 (G1-3/G1-7): rational B-spline (NURBS) weight support and precise
 * contour output.
 *
 * Test cases:
 * 1. Rational quadratic B-spline representing a quarter circle — sampled
 *    points match the analytic circle to 1e-9.
 * 2. Without weights, the result is identical to the non-rational path
 *    (zero regression).
 * 3. toDistinctKnots / expandKnots round-trip.
 * 4. toSplineSeg produces the correct ProfileSplineSeg-compatible shape.
 * 5. extractContours emits kind:'spline' segments (not sampled polylines).
 * 6. shapes[].bspline with knots/weights/periodic passes through to canonical.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import {
  evalBSpline,
  toDistinctKnots,
  expandKnots,
  toSplineSeg,
  type BSplineCurveData,
} from '../../src/sketch/bspline'
import { extractContours } from '../../src/sketch/contour'
import { toFreeCadGeoms } from '../../src/sketch/project'
import type { SketchGeom } from '../../src/sketch/canonical'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

describe('Phase 3: rational B-spline (NURBS) weights', () => {
  // A rational quadratic B-spline representing a quarter circle (radius 10).
  // Control points: (10,0), (10,10), (0,10)
  // Weights: [1, √2/2, 1] ≈ [1, 0.7071067811865476, 1]
  // Knots (expanded): [0, 0, 0, 1, 1, 1] (clamped, degree 2, 3 poles)
  const SQRT2_HALF = Math.SQRT1_2 // 1/√2 ≈ 0.7071...
  const quarterCircle: BSplineCurveData = {
    poles: [
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ],
    knots: [0, 0, 0, 1, 1, 1],
    degree: 2,
    periodic: false,
    weights: [1, SQRT2_HALF, 1],
  }

  it('rational quadratic B-spline evaluates as a quarter circle (error < 1e-9)', () => {
    // Sample 100 points and check they lie on the circle x² + y² = 100
    for (let i = 0; i <= 100; i++) {
      const t = i / 100
      const pt = evalBSpline(quarterCircle, t)
      const r = Math.hypot(pt.x, pt.y)
      expect(r).toBeCloseTo(10, 9) // 1e-9 tolerance
    }
  })

  it('without weights, result is identical to non-rational path (zero regression)', () => {
    const nonRational: BSplineCurveData = {
      poles: quarterCircle.poles,
      knots: quarterCircle.knots,
      degree: quarterCircle.degree,
      periodic: false,
      // no weights
    }
    // The non-rational curve is a parabola, not a circle — verify it does NOT
    // match the circle (confirming the weights actually matter):
    const ptMid = evalBSpline(nonRational, 0.5)
    const rMid = Math.hypot(ptMid.x, ptMid.y)
    // Non-rational midpoint of (10,0),(10,10),(0,10) at t=0.5 is (7.5, 7.5),
    // r = √(56.25+56.25) = √112.5 ≈ 10.607, NOT 10.
    expect(rMid).not.toBeCloseTo(10, 1)

    // Now verify that all-1 weights give the same as no weights:
    const allOnes: BSplineCurveData = {
      ...nonRational,
      weights: [1, 1, 1],
    }
    const ptA = evalBSpline(nonRational, 0.3)
    const ptB = evalBSpline(allOnes, 0.3)
    expect(ptA.x).toBe(ptB.x) // bit-exact
    expect(ptA.y).toBe(ptB.y)
  })

  it('toDistinctKnots / expandKnots round-trip', () => {
    const expanded = [0, 0, 0, 0, 1, 2, 2, 2, 2]
    const { knots, multiplicities } = toDistinctKnots(expanded)
    expect(knots).toEqual([0, 1, 2])
    expect(multiplicities).toEqual([4, 1, 4])
    const reExpanded = expandKnots(knots, multiplicities)
    expect(reExpanded).toEqual(expanded)
  })

  it('toSplineSeg produces correct ProfileSplineSeg-compatible data', () => {
    const seg = toSplineSeg(quarterCircle)
    expect(seg.kind).toBe('spline')
    expect(seg.degree).toBe(2)
    expect(seg.poles).toEqual([10, 0, 10, 10, 0, 10])
    expect(seg.knots).toEqual([0, 1])
    expect(seg.multiplicities).toEqual([3, 3])
    expect(seg.weights).toEqual([1, SQRT2_HALF, 1])
    expect(seg.periodic).toBeUndefined() // non-periodic
    expect(seg.first).toBe(0)
    expect(seg.last).toBe(1)
  })

  it('toSplineSeg omits weights for non-rational curve', () => {
    const nonRational: BSplineCurveData = {
      poles: [{ x: 0, y: 0 }, { x: 5, y: 10 }, { x: 10, y: 0 }],
      knots: [0, 0, 0, 1, 1, 1],
      degree: 2,
      periodic: false,
    }
    const seg = toSplineSeg(nonRational)
    expect(seg.weights).toBeUndefined()
  })

  it('extractContours emits kind:"spline" segments for bspline geometry', () => {
    // A single open bspline cannot form a closed loop by itself.
    // Test with a closed loop: bspline + line closing the endpoints.
    const geom2: SketchGeom = {
      kind: 'bspline',
      poles: [{ x: 0, y: 0 }, { x: 5, y: 10 }, { x: 10, y: 0 }],
      knots: [0, 0, 0, 1, 1, 1],
      degree: 2,
    }
    const lineGeom: SketchGeom = {
      kind: 'line',
      x1: 10, y1: 0, x2: 0, y2: 0,
    }
    const contours = extractContours(toFreeCadGeoms([geom2, lineGeom]))
    expect(contours.length).toBe(1)
    expect(contours[0]!.closed).toBe(true)
    // The contour should have exactly 2 segments: 1 spline + 1 line
    expect(contours[0]!.segments.length).toBe(2)
    const seg0 = contours[0]!.segments[0]!
    const seg1 = contours[0]!.segments[1]!
    // One should be spline, the other line
    const kinds = [seg0.kind, seg1.kind].sort()
    expect(kinds).toEqual(['line', 'spline'])
  })

  it('extractContours emits kind:"spline" with weights for rational bspline', () => {
    const geom: SketchGeom = {
      kind: 'bspline',
      poles: [{ x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      knots: [0, 0, 0, 1, 1, 1],
      degree: 2,
      weights: [1, SQRT2_HALF, 1],
    }
    const lineGeom: SketchGeom = {
      kind: 'line',
      x1: 0, y1: 10, x2: 10, y2: 0,
    }
    const contours = extractContours(toFreeCadGeoms([geom, lineGeom]))
    expect(contours.length).toBe(1)
    expect(contours[0]!.closed).toBe(true)
    const splineSeg = contours[0]!.segments.find((s) => s.kind === 'spline')
    expect(splineSeg).toBeDefined()
    if (splineSeg && splineSeg.kind === 'spline') {
      expect(splineSeg.weights).toEqual([1, SQRT2_HALF, 1])
      expect(splineSeg.degree).toBe(2)
    }
  })

  it('shapes[].bspline with knots/weights/periodic passes through to canonical', async () => {
    // This tests the D1裁定: shapes[].bspline accepts full control data.
    // We verify by constructing a sketch with a custom-knot bspline shape
    // and checking the expanded canonical geometry carries the knots/weights.
    const { expandShapes } = await import('../../src/sketch/shapes')
    const result = expandShapes([
      { kind: 'bspline', tag: 's', pts: [[0, 0], [5, 10], [10, 0]], degree: 2, knots: [0, 0, 0, 1, 1, 1], weights: [1, SQRT2_HALF, 1] },
    ])
    expect(result.geoms.length).toBe(1)
    const g = result.geoms[0]!
    expect(g.kind).toBe('bspline')
    if (g.kind === 'bspline') {
      expect(g.knots).toEqual([0, 0, 0, 1, 1, 1])
      expect(g.weights).toEqual([1, SQRT2_HALF, 1])
      expect(g.degree).toBe(2)
    }
  })
})
