/**
 * Phase 2 (G2-2): arcAngle constraint participates in solving.
 *
 * Tests that `arcAngle` is lowered to a planegcs `difference` constraint
 * on the arc's start_angle/end_angle parameters:
 *   θ = endAngle − startAngle
 *
 * Run: npx vitest run test/sketch/arc-angle-constraint.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { solveSketch } from '../../src/sketch/solve.js'
import { toFreeCadConstraints, fromFreeCadConstraints } from '../../src/sketch/project.js'
import { ConstraintType } from '../../src/sketch/fcstd-types.js'
import type { SketchGeom, SketchConstraint } from '../../src/sketch/canonical.js'
import type { SketchSolver } from '../../src/sketch/solver.js'
import { createNodePlanegcsSolver } from '../../src/sketch/node.js'

let solver: SketchSolver
beforeAll(async () => {
  solver = await createNodePlanegcsSolver()
})

describe('Phase 2 (G2-2): arcAngle constraint', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Test 1: arcAngle projects to ConstraintType.ArcAngle (100)
  // ─────────────────────────────────────────────────────────────────────────
  it('projects arcAngle to ConstraintType.ArcAngle (100)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2, ccw: true },
    ]
    const constraints: SketchConstraint[] = [
      { kind: 'arcAngle', of: { index: 0 }, value: Math.PI / 2 },
    ]
    const projected = toFreeCadConstraints(constraints, geoms)
    expect(projected.constraints.length).toBe(1)
    expect(projected.constraints[0]!.type).toBe(ConstraintType.ArcAngle)
    expect(projected.constraints[0]!.value).toBeCloseTo(Math.PI / 2, 9)
    expect(projected.constraints[0]!.refs[0]!.geoId).toBe(0)
    expect(projected.noops.length).toBe(0)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 2: arcAngle roundtrips through fromFreeCadConstraints
  // ─────────────────────────────────────────────────────────────────────────
  it('roundtrips arcAngle through fromFreeCadConstraints', () => {
    const geoms: SketchGeom[] = [
      { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2, ccw: true },
    ]
    const constraints: SketchConstraint[] = [
      { kind: 'arcAngle', of: { index: 0 }, value: Math.PI / 3 },
    ]
    const projected = toFreeCadConstraints(constraints, geoms)
    const back = fromFreeCadConstraints(projected.constraints, geoms)
    expect(back.constraints.length).toBe(1)
    expect(back.constraints[0]!.kind).toBe('arcAngle')
    const arcAngle = back.constraints[0] as Extract<SketchConstraint, { kind: 'arcAngle' }>
    expect(arcAngle.value).toBeCloseTo(Math.PI / 3, 9)
    expect(back.unmapped.length).toBe(0)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 3: arcAngle solves without conflicting when combined with coincident
  // ─────────────────────────────────────────────────────────────────────────
  it('arcAngle + coincident endpoints solve without conflicting', async () => {
    // Arc from (5,0) to (0,5), center at origin, r=5, span = π/2
    const geoms: SketchGeom[] = [
      { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2, ccw: true },
      { kind: 'line', x1: 0, y1: 5, x2: 5, y2: 0 }, // closing line
    ]
    const constraints: SketchConstraint[] = [
      // Arc end coincident with line start
      { kind: 'coincident', a: { index: 0, at: 'end' }, b: { index: 1, at: 'start' } },
      // Arc start coincident with line end
      { kind: 'coincident', a: { index: 0, at: 'start' }, b: { index: 1, at: 'end' } },
      // Arc angle constraint
      { kind: 'arcAngle', of: { index: 0 }, value: Math.PI / 2 },
    ]
    const outcome = await solveSketch(geoms, constraints, { solver })
    // Should not be conflicting
    expect(outcome.status).not.toBe('conflicting')
    expect(outcome.converged).toBe(true)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 4: arcAngle preserves the declared span after solving
  // ─────────────────────────────────────────────────────────────────────────
  it('arcAngle preserves the declared span after solving', async () => {
    // Arc with a known span of π/2 (90 degrees)
    const geoms: SketchGeom[] = [
      { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2, ccw: true },
    ]
    const constraints: SketchConstraint[] = [
      { kind: 'arcAngle', of: { index: 0 }, value: Math.PI / 2 },
    ]
    const outcome = await solveSketch(geoms, constraints, { solver })
    expect(outcome.converged).toBe(true)
    // The solved arc should have a span close to π/2
    const solved = outcome.geoms[0] as Extract<SketchGeom, { kind: 'arc' }>
    const span = solved.a1 - solved.a0
    expect(span).toBeCloseTo(Math.PI / 2, 2)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 5: FCStd input does not contain arcAngle constraints
  // ─────────────────────────────────────────────────────────────────────────
  it('FCStd input without arcAngle is unaffected', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
    ]
    // A normal constraint set with no arcAngle
    const constraints: SketchConstraint[] = [
      { kind: 'horizontal', of: { index: 0 } },
      { kind: 'length', of: { index: 0 }, value: 10 },
    ]
    const projected = toFreeCadConstraints(constraints, geoms)
    // None should be ArcAngle type
    for (const c of projected.constraints) {
      expect(c.type).not.toBe(ConstraintType.ArcAngle)
    }
  })
})
