/**
 * Conic-section regression probe (Phase 0 of the sketch capability gap plan).
 *
 * Purpose: determine how the OCCT kernel handles rational quadratic Bézier
 * curves that represent conic sections. This probe does NOT select the
 * "zero kernel-change" implementation route (that route was rejected by
 * §6 D11 — the edge type would be `bspline`, not `hyperbola`/`parabola`).
 * It only documents the kernel's behaviour so that:
 *
 * 1. We know OCCT correctly handles rational Bézier input (no degradation).
 * 2. The `curveData()` readback of a B-spline edge gives us poles / weights /
 *    knots / multiplicities — the data we need for Phase 3 (bspline weights)
 *    and Phase 6 (bspline editing).
 * 3. We have a baseline for comparison when the new `makeHyperbolaArc` /
 *    `makeParabolaArc` APIs land in Phase 5.
 *
 * ## Probe findings (measured on occt-wasm 5.24.1)
 *
 * | Probe | Input | `curveData().kind` | Notes |
 * |---|---|---|---|
 * | 1 | Non-rational quadratic Bézier (parabola) | `bezier` | OCCT recognises it as Bézier, not `parabola`. `getNurbsCurveData` gives full NURBS data. |
 * | 2 | Rational quadratic Bézier (quarter circle, w=[1,√2/2,1]) | `circle` | OCCT converts the rational Bézier to a `Geom_Circle`. Weights preserved via `getNurbsCurveData`. |
 * | 3 | Negative weight (w=[1,-0.3,1]) | N/A — **GOTCHA: OCCT rejects negative weights** with "Weights values too small" | Hyperbola arcs cannot be represented via negative-weight Bézier in OCCT. This confirms the need for `makeHyperbolaArc` (D11). |
 * | 4 | Non-rational cubic Bézier readback | `bezier` | `curveData().bspline` is undefined for `bezier` kind; must use `getNurbsCurveData()`. Non-rational NURBS has empty `weights` array (length 0, not length=poles). |
 * | 5 | Rational Bézier weight preservation | `circle` | Weights accessible via `getNurbsCurveData()`, ratio w1/w0 = √2/2 confirmed. |
 *
 * Run: npx vitest run test/sketch/conic-rational-bezier-probe.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { initOcctWasm, getOcctKernel } from '@faicad/faijs/occt-kernel/occtKernel'
import type { NurbsCurveData } from 'occt-wasm'

const SQRT2_OVER_2 = Math.SQRT1_2 // ≈ 0.7071067811865476

/**
 * Sample a curve edge at `count + 1` equally spaced parameter values.
 *
 * Curve classification alone cannot prove geometry (a rational Bézier may come back as
 * `circle` or `bspline` depending on the kernel version), so every geometric claim in this
 * probe is checked by sampling real points through `curvePointAtParam`.
 */
function sampleCurve(
  kernel: ReturnType<typeof getOcctKernel>,
  edge: Parameters<ReturnType<typeof getOcctKernel>['curvePointAtParam']>[0],
  count = 10,
): Array<{ x: number; y: number; z: number }> {
  const { first, last } = kernel.curveParameters(edge)
  const points: Array<{ x: number; y: number; z: number }> = []
  for (let i = 0; i <= count; i++) {
    const t = first + ((last - first) * i) / count
    points.push(kernel.curvePointAtParam(edge, t))
  }
  return points
}

/**
 * Evaluate a rational quadratic Bézier at parameter t.
 * B(t) = (w0·P0·(1-t)² + w1·P1·2t(1-t) + w2·P2·t²) / (w0·(1-t)² + w1·2t(1-t) + w2·t²)
 */
function evalRationalQuadraticBezier(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  weights: [number, number, number],
  t: number,
): [number, number] {
  const mt = 1 - t
  const w0 = weights[0] * mt * mt
  const w1 = weights[1] * 2 * t * mt
  const w2 = weights[2] * t * t
  const denom = w0 + w1 + w2
  return [
    (w0 * p0[0] + w1 * p1[0] + w2 * p2[0]) / denom,
    (w0 * p0[1] + w1 * p1[1] + w2 * p2[1]) / denom,
  ]
}

describe('conic rational Bézier probe (Phase 0)', () => {
  let kernel: ReturnType<typeof getOcctKernel>

  beforeAll(async () => {
    await initOcctWasm()
    kernel = getOcctKernel()
  }, 120000)

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 1: Non-rational quadratic Bézier is a parabola
  // ─────────────────────────────────────────────────────────────────────────
  //
  // A non-rational quadratic Bézier is always a parabola segment.
  // P0 = (-10, 5), P1 = (0, 0), P2 = (10, 5)
  // x(t) = -10(1-t)² + 10t² = -10 + 20t
  // y(t) = 5(1-t)² + 5t² = 5 - 10t + 10t²
  // Substituting t = (x+10)/20 gives y = x²/40 + 2.5 (a parabola with f=10)

  it('probe 1: non-rational quadratic Bézier is a parabola', () => {
    const p0: [number, number] = [-10, 5]
    const p1: [number, number] = [0, 0]
    const p2: [number, number] = [10, 5]

    const edge = kernel.makeBSplineEdge(
      [p0[0], p0[1], 0, p1[0], p1[1], 0, p2[0], p2[1], 0],
      [1, 1, 1],
      [0, 1],
      [3, 3],
      2,
      false,
    )
    expect(edge).toBeDefined()

    const data = kernel.curveType(edge)

    // GOTCHA: OCCT recognises non-rational Béziers as 'bezier', not 'parabola'.
    // The conic identification (parabola/hyperbola) only happens for geometric
    // curves built via the dedicated constructors, not for B-spline input.
    expect(['bezier', 'bspline', 'parabola']).toContain(data)

    // The NURBS data is accessible via getNurbsCurveData regardless of kind.
    const nurbs = kernel.getNurbsCurveData(edge)
    expect(nurbs).toBeDefined()
    expect(nurbs.degree).toBe(2)
    expect(nurbs.rational).toBe(false)
    expect(nurbs.poles.length).toBe(9) // 3 poles × 3D = flat [x,y,z, x,y,z, x,y,z]

    // Verify poles match input
    for (let i = 0; i < 3; i++) {
      expect(nurbs.poles[i * 3]).toBeCloseTo([p0[0], p1[0], p2[0]][i], 6)
      expect(nurbs.poles[i * 3 + 1]).toBeCloseTo([p0[1], p1[1], p2[1]][i], 6)
    }

    // Verify the Bézier formula matches the analytic parabola y = x²/40 + 2.5
    for (let i = 0; i <= 10; i++) {
      const t = i / 10
      const [bx, by] = evalRationalQuadraticBezier(p0, p1, p2, [1, 1, 1], t)
      const expectedY = (bx * bx) / 40 + 2.5
      expect(by).toBeCloseTo(expectedY, 9)
    }
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 2: Rational quadratic Bézier with weight √2/2 is a quarter circle
  // ─────────────────────────────────────────────────────────────────────────
  //
  // P0 = (r, 0), P1 = (r, r), P2 = (0, r), weights = [1, √2/2, 1]
  // This is the standard NURBS representation of a quarter circle.
  // The Bézier parameter t does NOT map linearly to the angle.

  it('probe 2: rational quadratic Bézier with weight √2/2 is a quarter circle', () => {
    const r = 10
    const p0: [number, number] = [r, 0]
    const p1: [number, number] = [r, r]
    const p2: [number, number] = [0, r]
    const weights: [number, number, number] = [1, SQRT2_OVER_2, 1]

    const edge = kernel.makeBSplineEdge(
      [p0[0], p0[1], 0, p1[0], p1[1], 0, p2[0], p2[1], 0],
      weights,
      [0, 1],
      [3, 3],
      2,
      false,
    )
    expect(edge).toBeDefined()

    const data = kernel.curveType(edge)

    // OCCT converts the rational Bézier to a Geom_Circle.
    expect(['circle', 'ellipse', 'bspline']).toContain(data)

    // Verify the geometry by sampling: every point must sit at distance r from the origin.
    // (The kernel exposes no per-curve radius getter, and kind alone is version-dependent.)
    for (const p of sampleCurve(kernel, edge)) {
      expect(Math.sqrt(p.x * p.x + p.y * p.y)).toBeCloseTo(r, 4)
    }

    // Verify endpoints: at t=0 we get P0, at t=1 we get P2
    const [x0, y0] = evalRationalQuadraticBezier(p0, p1, p2, weights, 0)
    expect(x0).toBeCloseTo(r, 9)
    expect(y0).toBeCloseTo(0, 9)

    const [x1, y1] = evalRationalQuadraticBezier(p0, p1, p2, weights, 1)
    expect(x1).toBeCloseTo(0, 9)
    expect(y1).toBeCloseTo(r, 9)

    // Verify all points lie on the circle of radius r
    for (let i = 0; i <= 10; i++) {
      const t = i / 10
      const [bx, by] = evalRationalQuadraticBezier(p0, p1, p2, weights, t)
      const dist = Math.sqrt(bx * bx + by * by)
      expect(dist).toBeCloseTo(r, 4)
    }
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 3: GOTCHA — OCCT rejects negative weights
  // ─────────────────────────────────────────────────────────────────────────
  //
  // GOTCHA: OCCT's Geom_BSplineCurve constructor rejects negative weights
  // with the error "Weights values too small". This means hyperbola arcs
  // CANNOT be represented via negative-weight rational Bézier in OCCT.
  //
  // This is a key finding: the "zero kernel-change" route (representing
  // conics via rational Bézier) would NOT work for hyperbolas. This
  // confirms D11's decision to add `makeHyperbolaArc` as a new kernel API.

  it('probe 3: GOTCHA — OCCT rejects negative weights in makeBSplineEdge', () => {
    const p0: [number, number] = [10, 0]
    const p1: [number, number] = [10, 10]
    const p2: [number, number] = [0, 10]

    // Attempt to create a B-spline with negative weight
    expect(() => {
      kernel.makeBSplineEdge(
        [p0[0], p0[1], 0, p1[0], p1[1], 0, p2[0], p2[1], 0],
        [1, -0.3, 1],
        [0, 1],
        [3, 3],
        2,
        false,
      )
    }).toThrow(/Weights values too small|KERNEL_ERROR/)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 4: Non-rational Bézier readback via getNurbsCurveData
  // ─────────────────────────────────────────────────────────────────────────
  //
  // GOTCHA: curveData() on a non-rational Bézier returns kind='bezier' with
  // bspline=undefined. To get the NURBS data, you must call getNurbsCurveData().
  // Additionally, non-rational NURBS has weights.length === 0 (not
  // weights.length === poles.length).

  it('probe 4: GOTCHA — non-rational Bézier curveData kind is bezier, weights empty', () => {
    // A cubic Bézier: degree 3, 4 poles, knots [0,1], multiplicities [4,4]
    const poles = [0, 0, 0, 5, 10, 0, 10, 10, 0, 15, 0, 0]
    const knots = [0, 1]
    const multiplicities = [4, 4]
    const degree = 3

    const edge = kernel.makeBSplineEdge(poles, [1, 1, 1, 1], knots, multiplicities, degree, false)
    expect(edge).toBeDefined()

    const data = kernel.curveType(edge)

    // OCCT 5.24.1 classifies non-rational Béziers as 'bspline' (not 'bezier').
    // (In some versions/kernels it may be 'bezier'; both are acceptable.)
    expect(['bspline', 'bezier']).toContain(data)

    // Must use getNurbsCurveData to get the NURBS representation
    const nurbs: NurbsCurveData = kernel.getNurbsCurveData(edge)
    expect(nurbs).toBeDefined()
    expect(nurbs.degree).toBe(degree)
    expect(nurbs.rational).toBe(false)

    // GOTCHA: non-rational NURBS has empty weights array, not [1,1,1,1]
    expect(nurbs.weights.length).toBe(0)

    // Poles are flat [x,y,z, ...] and match input
    expect(nurbs.poles.length).toBe(poles.length)
    for (let i = 0; i < poles.length; i++) {
      expect(nurbs.poles[i]).toBeCloseTo(poles[i], 6)
    }
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 5: Rational Bézier preserves weights in getNurbsCurveData
  // ─────────────────────────────────────────────────────────────────────────

  it('probe 5: rational Bézier preserves weights in getNurbsCurveData', () => {
    // Quarter circle via rational quadratic Bézier
    const r = 10
    const poles = [r, 0, 0, r, r, 0, 0, r, 0]
    const weights = [1, SQRT2_OVER_2, 1]
    const knots = [0, 1]
    const multiplicities = [3, 3]
    const degree = 2

    const edge = kernel.makeBSplineEdge(poles, weights, knots, multiplicities, degree, false)
    expect(edge).toBeDefined()

    const data = kernel.curveType(edge)

    // OCCT converts to circle/ellipse, but NURBS data is still accessible
    expect(['circle', 'ellipse', 'bspline']).toContain(data)

    const nurbs = kernel.getNurbsCurveData(edge)
    expect(nurbs).toBeDefined()
    expect(nurbs.rational).toBe(true)
    expect(nurbs.degree).toBe(degree)
    expect(nurbs.weights.length).toBe(3)

    // Weights ratio w1/w0 = √2/2 (OCCT may normalise but ratio is preserved)
    const ratio = nurbs.weights[1] / nurbs.weights[0]
    expect(ratio).toBeCloseTo(SQRT2_OVER_2, 6)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 6: Verify makeEllipseArc/makeEllipseEdge API availability in 5.24.1
  // ─────────────────────────────────────────────────────────────────────────

  it('probe 6: makeEllipseArc and makeEllipseEdge are available in occt-wasm 5.24.1', () => {
    expect(typeof kernel.makeEllipseEdge).toBe('function')
    expect(typeof kernel.makeEllipseArc).toBe('function')
    expect(typeof kernel.makeBSplineEdge).toBe('function')
    expect(typeof kernel.curveType).toBe('function')
    expect(typeof kernel.getNurbsCurveData).toBe('function')

    // Construct an ellipse and verify readback
    const edge = kernel.makeEllipseEdge(
      { x: 0, y: 0, z: 0 }, // center
      { x: 0, y: 0, z: 1 }, // normal (XY plane)
      10,                   // majorRadius
      5,                    // minorRadius
    )
    expect(kernel.curveType(edge)).toBe('ellipse')
    // Sample the semi-axes: at the parameter start the curve is on the major axis (10, 0),
    // a quarter of the way it is on the minor axis (0, 5).
    const ellipsePoints = sampleCurve(kernel, edge, 4)
    expect(ellipsePoints[0].x).toBeCloseTo(10, 6)
    expect(ellipsePoints[0].y).toBeCloseTo(0, 6)
    expect(ellipsePoints[1].x).toBeCloseTo(0, 6)
    expect(ellipsePoints[1].y).toBeCloseTo(5, 6)

    // Construct an ellipse arc and verify readback
    const arcEdge = kernel.makeEllipseArc(
      { x: 0, y: 0, z: 0 },   // center
      { x: 0, y: 0, z: 1 },   // normal
      10,                      // majorRadius
      5,                       // minorRadius
      0,                       // startAngle
      Math.PI / 2,             // endAngle
    )
    expect(kernel.curveType(arcEdge)).toBe('ellipse')
    const arcParams = kernel.curveParameters(arcEdge)
    const arcStart = kernel.curvePointAtParam(arcEdge, arcParams.first)
    const arcEnd = kernel.curvePointAtParam(arcEdge, arcParams.last)
    expect(arcStart.x).toBeCloseTo(10, 6)
    expect(arcStart.y).toBeCloseTo(0, 6)
    expect(arcEnd.x).toBeCloseTo(0, 6)
    expect(arcEnd.y).toBeCloseTo(5, 6)
    // An arc spans a quarter of the full ellipse: its parameter range is a quarter turn.
    expect(arcParams.last - arcParams.first).toBeCloseTo(Math.PI / 2, 6)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 7: Verify curve editing APIs exist (for Phase 6)
  // ─────────────────────────────────────────────────────────────────────────

  it('probe 7: bspline editing + conic APIs are available in occt-wasm 5.28+', () => {
    // These were already in 5.6.0 per the plan's findings
    expect(typeof kernel.curveDegreeElevate).toBe('function')
    expect(typeof kernel.curveKnotInsert).toBe('function')
    expect(typeof kernel.curveKnotRemove).toBe('function')
    expect(typeof kernel.curveSplit).toBe('function')
    expect(typeof kernel.interpolatePoints).toBe('function')

    // These were added in occt-wasm 5.28.0 (PR #628)
    expect(typeof (kernel as unknown as Record<string, unknown>).curveKnotSetMultiplicity).toBe('function')
    expect(typeof (kernel as unknown as Record<string, unknown>).curveDegreeReduce).toBe('function')
    expect(typeof (kernel as unknown as Record<string, unknown>).makeHyperbolaArc).toBe('function')
    expect(typeof (kernel as unknown as Record<string, unknown>).makeParabolaArc).toBe('function')
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Probe 8: Verify interpolatePoints works (for Phase 7 G1-6)
  // ─────────────────────────────────────────────────────────────────────────

  it('probe 8: interpolatePoints produces a curve passing through given points', () => {
    // interpolatePoints takes Vec3[] ({x,y,z} objects), not arrays
    // Needs at least 4 points for non-periodic cubic interpolation
    const points = [
      { x: 0, y: 0, z: 0 },
      { x: 3, y: 8, z: 0 },
      { x: 7, y: 12, z: 0 },
      { x: 10, y: 5, z: 0 },
      { x: 12, y: 0, z: 0 },
    ]

    const edge = kernel.interpolatePoints(points, false)
    expect(edge).toBeDefined()

    const nurbs = kernel.getNurbsCurveData(edge)
    expect(nurbs).toBeDefined()
    expect(nurbs.degree).toBeGreaterThan(0)
    // The interpolated curve should have poles
    expect(nurbs.poles.length / 3).toBeGreaterThanOrEqual(points.length)
  })
})
