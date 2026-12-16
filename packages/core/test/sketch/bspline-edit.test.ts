/**
 * @vitest-environment node
 *
 * Phase 6 (G3-4): B-spline editing functions that operate on sketch
 * declarations (canonical SketchGeom of kind 'bspline').
 *
 * Test cases:
 * 1. Elevate degree: exact operation — curve shape unchanged, degree + poles increase.
 * 2. Insert knot: exact operation — curve shape unchanged, knot added.
 * 3. Remove knot: tolerance-based — multiplicity reduced or unchanged.
 * 4. Convert line to bspline: same endpoints.
 * 5. Convert arc to bspline: same shape.
 * 6. Convert circle to bspline: same center/radius.
 * 7. setBSplineKnotMultiplicity validates input (occt-wasm 5.28+).
 * 8. reduceBSplineDegree validates input (occt-wasm 5.28+).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import {
  elevateBSplineDegree,
  insertBSplineKnot,
  removeBSplineKnot,
  convertToBSpline,
  setBSplineKnotMultiplicity,
  reduceBSplineDegree,
} from '../../src/sketch/bspline-edit'
import { evalBSpline, toDistinctKnots } from '../../src/sketch/bspline'
import type { SketchGeom } from '../../src/sketch/canonical'

beforeAll(async () => {
  // The module reaches the kernel through the L1 engine slot (getBrepApi),
  // so the engine must be registered AND seated in the backends slot
  // (registering alone does not configure a runtime).
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
})

// Helper: sample a bspline geom at several points
function sampleGeom(geom: Extract<SketchGeom, { kind: 'bspline' }>, count = 20): { x: number; y: number }[] {
  const lo = geom.knots[geom.degree]!
  const hi = geom.knots[geom.knots.length - geom.degree - 1]!
  const pts: { x: number; y: number }[] = []
  // SketchGeom.bspline.periodic is optional (boolean | undefined),
  // but BSplineCurveData.periodic is required boolean — provide default.
  const curveData = { ...geom, periodic: geom.periodic ?? false }
  for (let i = 0; i < count; i++) {
    const t = lo + ((hi - lo) * i) / (count - 1)
    pts.push(evalBSpline(curveData, t))
  }
  return pts
}

describe('G3-4: B-spline editing on sketch declarations', () => {
  // A simple cubic B-spline: 4 poles, clamped, degree 3
  const baseGeom: Extract<SketchGeom, { kind: 'bspline' }> = {
    kind: 'bspline',
    poles: [
      { x: 0, y: 0 },
      { x: 10, y: 20 },
      { x: 20, y: 0 },
      { x: 30, y: 20 },
    ],
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    degree: 3,
  }

  it('1. elevate degree: shape unchanged, degree + pole count increase', async () => {
    const geoms: SketchGeom[] = [baseGeom]
    const before = sampleGeom(geoms[0] as Extract<SketchGeom, { kind: 'bspline' }>)
    const result = await elevateBSplineDegree(geoms, 0, 1)
    expect(result.degree).toBe(4)
    expect(result.poles.length).toBeGreaterThan(baseGeom.poles.length)
    // Shape should be identical at sample points (exact operation)
    const after = sampleGeom(result)
    for (let i = 0; i < before.length; i++) {
      expect(after[i]!.x).toBeCloseTo(before[i]!.x, 6)
      expect(after[i]!.y).toBeCloseTo(before[i]!.y, 6)
    }
  })

  it('2. insert knot: shape unchanged, knot count increases', async () => {
    const geoms: SketchGeom[] = [baseGeom]
    const before = sampleGeom(geoms[0] as Extract<SketchGeom, { kind: 'bspline' }>)
    const result = await insertBSplineKnot(geoms, 0, 0.5, 1)
    // The knot vector should be longer (new knot at 0.5)
    expect(result.knots.length).toBeGreaterThan(baseGeom.knots.length)
    // Pole count should increase by 1 for single knot insertion
    expect(result.poles.length).toBe(baseGeom.poles.length + 1)
    // Shape should be identical at sample points (exact operation)
    const after = sampleGeom(result)
    for (let i = 0; i < before.length; i++) {
      expect(after[i]!.x).toBeCloseTo(before[i]!.x, 6)
      expect(after[i]!.y).toBeCloseTo(before[i]!.y, 6)
    }
  })

  it('3. remove knot: shape approximately unchanged', async () => {
    // First insert a knot, then remove it — shape should be very close
    const geoms: SketchGeom[] = [baseGeom]
    const withKnot = await insertBSplineKnot(geoms, 0, 0.5, 1)
    const before = sampleGeom(withKnot)
    // Now remove the knot we just inserted
    const geoms2: SketchGeom[] = [withKnot]
    const result = await removeBSplineKnot(geoms2, 0, 0.5, 1e-3)
    // Shape should be very close (insert+remove should nearly recover)
    const after = sampleGeom(result)
    for (let i = 0; i < before.length; i++) {
      expect(after[i]!.x).toBeCloseTo(before[i]!.x, 4)
      expect(after[i]!.y).toBeCloseTo(before[i]!.y, 4)
    }
  })

  it('4. convert line to bspline: same endpoints', async () => {
    const lineGeom: SketchGeom = {
      kind: 'line', x1: 0, y1: 0, x2: 30, y2: 0,
    }
    const geoms: SketchGeom[] = [lineGeom]
    const result = await convertToBSpline(geoms, 0)
    expect(result.kind).toBe('bspline')
    // First and last control points should match line endpoints
    expect(result.poles[0]!.x).toBeCloseTo(0, 6)
    expect(result.poles[0]!.y).toBeCloseTo(0, 6)
    expect(result.poles[result.poles.length - 1]!.x).toBeCloseTo(30, 6)
    expect(result.poles[result.poles.length - 1]!.y).toBeCloseTo(0, 6)
  })

  it('5. convert arc to bspline: degree 2 (conic)', async () => {
    const arcGeom: SketchGeom = {
      kind: 'arc', cx: 10, cy: 0, r: 10, a0: 0, a1: Math.PI,
    }
    const geoms: SketchGeom[] = [arcGeom]
    const result = await convertToBSpline(geoms, 0)
    expect(result.kind).toBe('bspline')
    // An arc of a circle is a rational B-spline of degree 2
    expect(result.degree).toBe(2)
    // Check that the curve passes through the arc endpoints
    const arcResult = { ...result, periodic: result.periodic ?? false }
    const start = evalBSpline(arcResult, result.knots[result.degree]!)
    expect(start.x).toBeCloseTo(20, 5) // cx + r = 10 + 10
    expect(start.y).toBeCloseTo(0, 5)
    const end = evalBSpline(arcResult, result.knots[result.knots.length - result.degree - 1]!)
    expect(end.x).toBeCloseTo(0, 5) // cx - r = 10 - 10
    expect(end.y).toBeCloseTo(0, 5)
  })

  it('6. convert circle to bspline: full circle', async () => {
    const circleGeom: SketchGeom = {
      kind: 'circle', cx: 5, cy: 5, r: 10,
    }
    const geoms: SketchGeom[] = [circleGeom]
    const result = await convertToBSpline(geoms, 0)
    expect(result.kind).toBe('bspline')
    // A full circle as NURBS is degree 2, rational, periodic
    expect(result.degree).toBe(2)
    expect(result.periodic).toBe(true)
    // Should have weights (rational)
    expect(result.weights).toBeDefined()
    // Circle NURBS: 8 poles (last = first for closure), 7 weights
    expect(result.weights!.length).toBe(result.poles.length - 1)
  })

  it('7. setBSplineKnotMultiplicity validates input (no longer KERNEL_STUB)', async () => {
    const geoms: SketchGeom[] = [baseGeom]
    // knotIndex must be ≥ 1
    await expect(setBSplineKnotMultiplicity(geoms, 0, 0, 1)).rejects.toThrow(/BAD_KNOT_INDEX/)
    // multiplicity must be ≤ degree
    await expect(setBSplineKnotMultiplicity(geoms, 0, 1, 99)).rejects.toThrow(/BAD_MULTIPLICITY/)
  })

  it('8. reduceBSplineDegree validates input (no longer KERNEL_STUB)', async () => {
    const geoms: SketchGeom[] = [baseGeom]
    // targetDegree must be < current degree (baseGeom is degree 3)
    await expect(reduceBSplineDegree(geoms, 0, 3, 1e-6)).rejects.toThrow(/BAD_TARGET/)
    // tolerance must be positive
    await expect(reduceBSplineDegree(geoms, 0, 2, -1)).rejects.toThrow(/BAD_TOLERANCE/)
  })

  // ── Real kernel geometry tests (occt-wasm 5.28+) ──────────────────────

  it('9. setBSplineKnotMultiplicity: increase interior knot multiplicity (insert → set)', async () => {
    // Start with baseGeom (degree 3, knots [0,0,0,0,1,1,1,1] — no interior knot).
    // First insert an interior knot at 0.5, then set its multiplicity higher.
    const geoms: SketchGeom[] = [baseGeom]
    const withKnot = await insertBSplineKnot(geoms, 0, 0.5, 1)
    // After insertion, distinct knots are [0, 0.5, 1] with multiplicities [4, 1, 4].
    // knotIndex 2 = the interior knot (0.5), 1-based index into distinct knots.
    const result = await setBSplineKnotMultiplicity([withKnot], 0, 2, 2)
    expect(result.kind).toBe('bspline')
    expect(result.degree).toBe(3)
    // The interior knot multiplicity should be 2 (increased from 1).
    const { knots: distinctKnots, multiplicities } = toDistinctKnots(result.knots)
    const interiorIdx = distinctKnots.indexOf(0.5)
    expect(interiorIdx).toBeGreaterThanOrEqual(0)
    expect(multiplicities[interiorIdx]).toBe(2)
  })

  it('10. setBSplineKnotMultiplicity: setting multiplicity to current value is a no-op (shape preserved)', async () => {
    const geoms: SketchGeom[] = [baseGeom]
    const withKnot = await insertBSplineKnot(geoms, 0, 0.5, 1)
    const before = sampleGeom(withKnot)
    const result = await setBSplineKnotMultiplicity([withKnot], 0, 2, 1)
    const after = sampleGeom(result)
    for (let i = 0; i < before.length; i++) {
      expect(after[i]!.x).toBeCloseTo(before[i]!.x, 6)
      expect(after[i]!.y).toBeCloseTo(before[i]!.y, 6)
    }
  })

  it('11. setBSplineKnotMultiplicity: decrease interior knot multiplicity (shape approximately preserved)', async () => {
    const geoms: SketchGeom[] = [baseGeom]
    const withKnot = await insertBSplineKnot(geoms, 0, 0.5, 2)
    const before = sampleGeom(withKnot)
    const result = await setBSplineKnotMultiplicity([withKnot], 0, 2, 1)
    const after = sampleGeom(result)
    for (let i = 0; i < before.length; i++) {
      expect(after[i]!.x).toBeCloseTo(before[i]!.x, 3)
      expect(after[i]!.y).toBeCloseTo(before[i]!.y, 3)
    }
  })

  it('12. reduceBSplineDegree: degree 3 → lower degree (real kernel approximation)', async () => {
    // GOTCHA: OCCT's curveDegreeReduce may reduce the degree BELOW the target
    // if the curve can be approximated within tolerance at a lower degree.
    const geoms: SketchGeom[] = [baseGeom]
    const result = await reduceBSplineDegree(geoms, 0, 2, 100.0)
    expect(result.geom.kind).toBe('bspline')
    expect(result.geom.degree).toBeLessThanOrEqual(2)
    expect(result.geom.degree).toBeLessThan(baseGeom.degree)
  })

  it('13. reduceBSplineDegree: shape approximately preserved within tolerance', async () => {
    const geoms: SketchGeom[] = [baseGeom]
    const before = sampleGeom(geoms[0] as Extract<SketchGeom, { kind: 'bspline' }>)
    const result = await reduceBSplineDegree(geoms, 0, 2, 50.0)
    const after = sampleGeom(result.geom)
    for (let i = 0; i < before.length; i++) {
      const dx = after[i]!.x - before[i]!.x
      const dy = after[i]!.y - before[i]!.y
      const dist = Math.sqrt(dx * dx + dy * dy)
      expect(dist).toBeLessThan(20)
    }
  })

  it('14. reduceBSplineDegree: tight tolerance still produces a valid result', async () => {
    // GOTCHA: OCCT's curveDegreeReduce does not throw on tight tolerance —
    // it always produces an approximation, possibly at the target degree
    // with larger deviation than requested.
    const geoms: SketchGeom[] = [baseGeom]
    const result = await reduceBSplineDegree(geoms, 0, 2, 1e-9)
    expect(result.geom.kind).toBe('bspline')
    expect(result.geom.degree).toBeLessThanOrEqual(2)
    expect(result.geom.degree).toBeLessThan(baseGeom.degree)
  })

  it('15. setBSplineKnotMultiplicity on endpoint knot: kernel rejects or preserves', async () => {
    // GOTCHA: On a clamped (non-periodic) B-spline, the endpoint knots have
    // fixed multiplicity = degree. Trying to change them should be rejected
    // by the kernel.
    const geoms: SketchGeom[] = [baseGeom]
    await expect(setBSplineKnotMultiplicity(geoms, 0, 1, 3)).rejects.toThrow()
  })
})
