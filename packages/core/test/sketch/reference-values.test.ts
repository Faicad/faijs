/**
 * Phase 4 (G2-3, D14): reference (non-driving) constraint measured values.
 *
 * After solve, each reference constraint's measured value is computed from the
 * solved geometry and returned in `SolveOutcome.referenceValues`. Only
 * constraint kinds that produce a scalar measurement (distance, angle, radius,
 * etc.) are included; binary constraints (coincident, parallel, etc.) are
 * omitted.
 *
 * This test verifies the measurement computation by setting up sketches with
 * both driving and reference constraints, then checking that the reference
 * values match the solved geometry.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { solveSketch } from '../../src/sketch/solve.js'
import { createNodePlanegcsSolver } from '../../src/sketch/node.js'
import type { SketchSolver } from '../../src/sketch/solver.js'

let solver: SketchSolver
beforeAll(async () => {
  solver = await createNodePlanegcsSolver()
})

describe('referenceValues — measured values of non-driving constraints', () => {
  it('distance reference: measured value equals solved point-to-point distance', async () => {
    // A line with driving length=10; reference distance measures the endpoints.
    const geoms = [
      { tag: 'L', kind: 'line' as const, x1: 0, y1: 0, x2: 3, y2: 4 },
    ]
    const constraints = [
      { kind: 'horizontal' as const, of: { tag: 'L' } },
      { kind: 'length' as const, of: { tag: 'L' }, value: 10 },
      // Reference: measure endpoint distance (same as length).
      { kind: 'distance' as const, a: { tag: 'L', at: 'start' as const }, b: { tag: 'L', at: 'end' as const }, value: 0, driving: false as const, name: 'measured' },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(1)
    const rv = out.referenceValues![0]!
    expect(rv.index).toBe(2) // third constraint
    expect(rv.name).toBe('measured')
    expect(rv.kind).toBe('distance')
    expect(rv.value).toBeCloseTo(10, 5)
  })

  it('distanceX / distanceY references: measured values match solved deltas', async () => {
    // Rectangle with driving H/V + length constraints; reference distanceX/Y
    // measures the solved side deltas.
    const geoms = [
      { tag: 'bottom', kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 },
      { tag: 'left', kind: 'line' as const, x1: 0, y1: 0, x2: 0, y2: 30 },
    ]
    const constraints = [
      { kind: 'horizontal' as const, of: { tag: 'bottom' } },
      { kind: 'vertical' as const, of: { tag: 'left' } },
      { kind: 'coincident' as const, a: { tag: 'bottom', at: 'start' as const }, b: { tag: 'left', at: 'start' as const } },
      { kind: 'length' as const, of: { tag: 'bottom' }, value: 50 },
      { kind: 'length' as const, of: { tag: 'left' }, value: 40 },
      // Reference: measure bottom endpoints deltaX and deltaY.
      { kind: 'distanceX' as const, a: { tag: 'bottom', at: 'start' as const }, b: { tag: 'bottom', at: 'end' as const }, value: 0, driving: false as const },
      { kind: 'distanceY' as const, a: { tag: 'bottom', at: 'start' as const }, b: { tag: 'bottom', at: 'end' as const }, value: 0, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(2)
    const dxRv = out.referenceValues!.find((r) => r.kind === 'distanceX')
    const dyRv = out.referenceValues!.find((r) => r.kind === 'distanceY')
    expect(dxRv).toBeDefined()
    expect(dyRv).toBeDefined()
    // Horizontal line: deltaX = length = 50, deltaY = 0.
    expect(dxRv!.value).toBeCloseTo(50, 5)
    expect(dyRv!.value).toBeCloseTo(0, 5)
  })

  it('radius reference: measured value equals solved circle radius', async () => {
    const geoms = [
      { tag: 'c', kind: 'circle' as const, cx: 0, cy: 0, r: 5 },
    ]
    const constraints = [
      { kind: 'radius' as const, of: { tag: 'c' }, value: 10 },
      { kind: 'radius' as const, of: { tag: 'c' }, value: 0, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(1)
    expect(out.referenceValues![0]!.kind).toBe('radius')
    expect(out.referenceValues![0]!.value).toBeCloseTo(10, 5)
  })

  it('diameter reference: measured value equals solved circle diameter', async () => {
    const geoms = [
      { tag: 'c', kind: 'circle' as const, cx: 0, cy: 0, r: 3 },
    ]
    const constraints = [
      { kind: 'diameter' as const, of: { tag: 'c' }, value: 20 },
      { kind: 'diameter' as const, of: { tag: 'c' }, value: 0, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(1)
    expect(out.referenceValues![0]!.kind).toBe('diameter')
    expect(out.referenceValues![0]!.value).toBeCloseTo(20, 5)
  })

  it('length reference: measured value equals solved line length', async () => {
    const geoms = [
      { tag: 'L', kind: 'line' as const, x1: 0, y1: 0, x2: 5, y2: 0 },
    ]
    const constraints = [
      { kind: 'horizontal' as const, of: { tag: 'L' } },
      { kind: 'length' as const, of: { tag: 'L' }, value: 30 },
      { kind: 'length' as const, of: { tag: 'L' }, value: 0, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(1)
    expect(out.referenceValues![0]!.kind).toBe('length')
    expect(out.referenceValues![0]!.value).toBeCloseTo(30, 5)
  })

  it('angle reference: measured value equals solved angle between lines', async () => {
    // Two lines at 90 degrees; driving constraint sets the angle,
    // reference constraint measures it.
    const geoms = [
      { tag: 'a', kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
      { tag: 'b', kind: 'line' as const, x1: 0, y1: 0, x2: 0, y2: 10 },
    ]
    const constraints = [
      { kind: 'coincident' as const, a: { tag: 'a', at: 'start' as const }, b: { tag: 'b', at: 'start' as const } },
      { kind: 'angle' as const, a: { tag: 'a' }, b: { tag: 'b' }, value: Math.PI / 4 },
      // Reference: measure the angle.
      { kind: 'angle' as const, a: { tag: 'a' }, b: { tag: 'b' }, value: 0, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(1)
    expect(out.referenceValues![0]!.kind).toBe('angle')
    expect(out.referenceValues![0]!.value).toBeCloseTo(Math.PI / 4, 3)
  })

  it('arcAngle reference: measured value equals solved arc span', async () => {
    // With arc radius now really constraining |start-centre| = |end-centre| = r,
// the centre is also free, so the solved span is whatever the solver lands on;
// the reference arcAngle must report that solved span (not the initial π/2).
    const geoms = [
      { tag: 'arc', kind: 'arc' as const, cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2 },
    ]
    // Only a reference arcAngle — no driving constraint, so the solver
    // short-circuits to as-authored and referenceValues are not computed.
    // Instead, test with a driving radius to trigger solve.
    const constraints = [
      { kind: 'radius' as const, of: { tag: 'arc' }, value: 10 },
      // Reference: measure the arc span.
      { kind: 'arcAngle' as const, of: { tag: 'arc' }, value: 0, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(1)
    expect(out.referenceValues![0]!.kind).toBe('arcAngle')
    const solved = out.geoms[0] as { kind: 'arc'; r: number; a0: number; a1: number }
    expect(solved.kind).toBe('arc')
    expect(solved.r).toBeCloseTo(10, 3)
    let span = solved.a1 - solved.a0
    if (span < 0) span += 2 * Math.PI
    expect(out.referenceValues![0]!.value).toBeCloseTo(span, 5)
  })

  it('only reference constraints (no driving) ⇒ as-authored, referenceValues undefined', async () => {
    // When all constraints are non-driving, solveModeOf returns 'as-authored'
    // and the solver is never loaded — so referenceValues are not computed.
    const geoms = [
      { tag: 'L', kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
    ]
    const constraints = [
      { kind: 'length' as const, of: { tag: 'L' }, value: 99, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.status).toBe('as-authored')
    // No solver ran → no referenceValues.
    expect(out.referenceValues).toBeUndefined()
  })

  it('multiple reference constraints: all measured values returned', async () => {
    const geoms = [
      { tag: 'bottom', kind: 'line' as const, x1: 0, y1: 0, x2: 40, y2: 0 },
      { tag: 'left', kind: 'line' as const, x1: 0, y1: 0, x2: 0, y2: 30 },
      { tag: 'c', kind: 'circle' as const, cx: 10, cy: 10, r: 3 },
    ]
    const constraints = [
      { kind: 'horizontal' as const, of: { tag: 'bottom' } },
      { kind: 'vertical' as const, of: { tag: 'left' } },
      { kind: 'coincident' as const, a: { tag: 'bottom', at: 'start' as const }, b: { tag: 'left', at: 'start' as const } },
      { kind: 'length' as const, of: { tag: 'bottom' }, value: 50 },
      { kind: 'length' as const, of: { tag: 'left' }, value: 40 },
      { kind: 'radius' as const, of: { tag: 'c' }, value: 7 },
      // Reference: measure bottom endpoint distance.
      { kind: 'distance' as const, a: { tag: 'bottom', at: 'start' as const }, b: { tag: 'bottom', at: 'end' as const }, value: 0, driving: false as const, name: 'dist' },
      // Reference: measure circle radius.
      { kind: 'radius' as const, of: { tag: 'c' }, value: 0, driving: false as const, name: 'rad' },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(2)
    const distRv = out.referenceValues!.find((r) => r.name === 'dist')
    const radRv = out.referenceValues!.find((r) => r.name === 'rad')
    expect(distRv).toBeDefined()
    expect(distRv!.value).toBeCloseTo(50, 5) // bottom length = 50
    expect(radRv).toBeDefined()
    expect(radRv!.value).toBeCloseTo(7, 5)
  })

  it('non-value reference constraints (coincident, horizontal) are omitted from referenceValues', async () => {
    const geoms = [
      { tag: 'L', kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
    ]
    const constraints = [
      { kind: 'length' as const, of: { tag: 'L' }, value: 20 },
      // Non-driving binary constraints — no scalar measurement.
      { kind: 'horizontal' as const, of: { tag: 'L' }, driving: false as const },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    // The horizontal reference constraint produces no measurement.
    expect(out.referenceValues).toBeDefined()
    expect(out.referenceValues).toHaveLength(0)
  })
})
