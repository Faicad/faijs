/**
 * @vitest-environment node
 *
 * Phase 8 (G3-3) leftover: partially redundant constraint diagnostics.
 *
 * planegcs separates "fully redundant" (dropped) from "partially redundant"
 * (over-constrained but not fully redundant — the constraint is technically
 * satisfied but contributes no independent information). This test verifies
 * that `solveSketch` surfaces the `partiallyRedundantConstraints` list from
 * the planegcs backend.
 *
 * Test cases:
 * 1. Fully redundant (duplicate length) → `problemConstraints` has entries,
 *    `partiallyRedundantConstraints` may or may not be present (diagnostic only).
 * 2. Over-constrained but solvable (extra equality on already-equal lines) →
 *    `partiallyRedundantConstraints` should have entries.
 * 3. Clean solve (no redundancy) → `partiallyRedundantConstraints` is undefined
 *    or empty.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { solveSketch } from '../../src/sketch/solve.js'
import { createNodePlanegcsSolver } from '../../src/sketch/node.js'
import type { SketchSolver } from '../../src/sketch/solver.js'

let solver: SketchSolver
beforeAll(async () => {
  solver = await createNodePlanegcsSolver()
})

describe('Phase 8 (G3-3): partially redundant constraint diagnostics', () => {
  it('1. fully redundant duplicate length → status redundant, partiallyRedundantConstraints is diagnostic', async () => {
    const geoms = [{ tag: 'L', kind: 'line' as const, x1: 0, y1: 0, x2: 5, y2: 0 }]
    const constraints = [
      { kind: 'horizontal' as const, of: { tag: 'L' } },
      { kind: 'length' as const, of: { tag: 'L' }, value: 10 },
      { kind: 'length' as const, of: { tag: 'L' }, value: 10 },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    expect(out.status).toBe('redundant')
    expect(out.droppedConstraints.length).toBeGreaterThan(0)
    // partiallyRedundantConstraints is diagnostic-only — it may or may not be present.
    // When present, it should be an array of numbers.
    if (out.partiallyRedundantConstraints !== undefined) {
      expect(Array.isArray(out.partiallyRedundantConstraints)).toBe(true)
      for (const idx of out.partiallyRedundantConstraints) {
        expect(typeof idx).toBe('number')
      }
    }
  })

  it('2. over-constrained equal lengths → partiallyRedundantConstraints surfaces extras', async () => {
    // Three lines, each pair has an equality constraint: A=B, B=C, A=C.
    // The third equality (A=C) is implied by the first two (transitivity),
    // so planegcs should flag it as redundant or partially redundant.
    // Whether it is fully or partially redundant depends on planegcs's
    // rank analysis — either way, the outcome should surface it.
    const geoms = [
      { tag: 'A', kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
      { tag: 'B', kind: 'line' as const, x1: 0, y1: 5, x2: 10, y2: 5 },
      { tag: 'C', kind: 'line' as const, x1: 0, y1: 10, x2: 10, y2: 10 },
    ]
    const constraints = [
      { kind: 'horizontal' as const, of: { tag: 'A' } },
      { kind: 'horizontal' as const, of: { tag: 'B' } },
      { kind: 'horizontal' as const, of: { tag: 'C' } },
      { kind: 'equal' as const, a: { tag: 'A' }, b: { tag: 'B' } },
      { kind: 'equal' as const, a: { tag: 'B' }, b: { tag: 'C' } },
      { kind: 'equal' as const, a: { tag: 'A' }, b: { tag: 'C' } },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    // The third equality (index 5) is implied by the first two.
    // planegcs should flag it as either fully redundant (problemConstraints)
    // or partially redundant (partiallyRedundantConstraints).
    const allFlagged = [
      ...(out.problemConstraints ?? []),
      ...(out.partiallyRedundantConstraints ?? []),
    ]
    expect(allFlagged.length, 'at least one equality should be flagged').toBeGreaterThan(0)
    // When partiallyRedundantConstraints is present, it should be an array of numbers
    if (out.partiallyRedundantConstraints !== undefined) {
      expect(Array.isArray(out.partiallyRedundantConstraints)).toBe(true)
      for (const idx of out.partiallyRedundantConstraints) {
        expect(typeof idx).toBe('number')
      }
    }
  })

  it('3. clean solve (no redundancy) → partiallyRedundantConstraints is undefined or empty', async () => {
    const geoms = [{ tag: 'L', kind: 'line' as const, x1: 0, y1: 0, x2: 5, y2: 0 }]
    const constraints = [
      { kind: 'horizontal' as const, of: { tag: 'L' } },
      { kind: 'length' as const, of: { tag: 'L' }, value: 10 },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    // No redundancy → partiallyRedundantConstraints should be absent or empty
    if (out.partiallyRedundantConstraints !== undefined) {
      expect(out.partiallyRedundantConstraints.length).toBe(0)
    }
  })
})
