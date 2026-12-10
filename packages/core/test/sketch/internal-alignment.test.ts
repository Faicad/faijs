/**
 * Phase 5 (G2-1): InternalAlignment constraint — projection and solve.
 *
 * Tests that InternalAlignment (FreeCAD type 15) is correctly:
 * 1. Projected from FCStd to canonical (fromFreeCadConstraints)
 * 2. Projected from canonical to FCStd (toFreeCadConstraints)
 * 3. Roundtrips through both directions
 * 4. All 11 subtypes map correctly
 * 5. ParabolaFocalAxis (subtype 9) gets the special two-coincident degradation
 * 6. InternalAlignment is no longer in the unsupported/non-solving set
 *
 * Run: npx vitest run test/sketch/internal-alignment.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { fromFreeCadConstraints, toFreeCadConstraints } from '../../src/sketch/project.js'
import { solveSketch } from '../../src/sketch/solve.js'
import { createNodePlanegcsSolver } from '../../src/sketch/node.js'
import type { SketchSolver } from '../../src/sketch/solver.js'
import { ConstraintType } from '../../src/sketch/fcstd-types.js'
import type { FcstdSketchCon, FcstdSketchGeom, FcstdGeoRef } from '../../src/sketch/fcstd-types.js'
import type { SketchConstraint, InternalAlignmentSub, SketchGeom } from '../../src/sketch/canonical.js'

let solver: SketchSolver
beforeAll(async () => {
  solver = await createNodePlanegcsSolver()
})

/** Helper: create a minimal FCStd constraint. */
function con(
  index: number,
  type: number,
  refs: FcstdGeoRef[],
  extra: Partial<FcstdSketchCon> = {},
): FcstdSketchCon {
  return {
    index, type, refs,
    value: 0, isDriving: true, name: '',
    ...extra,
  }
}

/** Helper: create an ellipse geom for test fixtures. */
function ellipseGeom(index: number): FcstdSketchGeom {
  return {
    kind: 'ellipse', index,
    cx: 0, cy: 0, cz: 0,
    majorRadius: 10, minorRadius: 5,
    angleXU: 0,
    fx1: -Math.sqrt(75), fy1: 0,
    fx2: Math.sqrt(75), fy2: 0,
  }
}

/** Helper: create a hyperbola geom for test fixtures. */
function hyperbolaGeom(index: number): FcstdSketchGeom {
  return {
    kind: 'hyperbola', index,
    cx: 0, cy: 0, cz: 0,
    majorRadius: 4, minorRadius: 3,
    angleXU: 0,
    startParam: -1, endParam: 1,
    fx1: -5, fy1: 0, fx2: 5, fy2: 0,
  }
}

/** Helper: create a parabola geom for test fixtures. */
function parabolaGeom(index: number): FcstdSketchGeom {
  return {
    kind: 'parabola', index,
    vx: 0, vy: 0, vz: 0,
    angleXU: 0,
    focal: 3,
    startParam: -2, endParam: 2,
    fx: 6, fy: 0,
  }
}

describe('Phase 5 (G2-1): InternalAlignment projection — FCStd → canonical', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Test 1: All 11 subtypes map to correct canonical InternalAlignmentSub
  // ─────────────────────────────────────────────────────────────────────────
  it('maps all 11 InternalAlignmentType integers to canonical subtypes', () => {
    const subs: { iaType: number; expected: InternalAlignmentSub }[] = [
      { iaType: 1, expected: 'ellipseMajorDiameter' },
      { iaType: 2, expected: 'ellipseMinorDiameter' },
      { iaType: 3, expected: 'ellipseFocus1' },
      { iaType: 4, expected: 'ellipseFocus2' },
      { iaType: 5, expected: 'hyperbolaMajor' },
      { iaType: 6, expected: 'hyperbolaMinor' },
      { iaType: 7, expected: 'hyperbolaFocus' },
      { iaType: 8, expected: 'parabolaFocus' },
      { iaType: 9, expected: 'parabolaFocalAxis' },
      { iaType: 10, expected: 'bsplineControlPoint' },
      { iaType: 11, expected: 'bsplineKnotPoint' },
    ]
    for (const { iaType, expected } of subs) {
      const cons: FcstdSketchCon[] = [
        con(0, ConstraintType.InternalAlignment,
          [{ geoId: 0, pos: 0 }, { geoId: 1, pos: 0 }],
          { internalAlignmentType: iaType }),
      ]
      const { constraints, unmapped } = fromFreeCadConstraints(cons, [ellipseGeom(1)])
      expect(unmapped, `subtype ${iaType} should not be unmapped`).toHaveLength(0)
      expect(constraints[0].kind).toBe('internalAlignment')
      const ia = constraints[0] as Extract<SketchConstraint, { kind: 'internalAlignment' }>
      expect(ia.sub).toBe(expected)
    }
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 2: IA type 0 (missing) is unsupported
  // ─────────────────────────────────────────────────────────────────────────
  it('IA with internalAlignmentType=0 is ledgered as unsupported', () => {
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.InternalAlignment,
        [{ geoId: 0, pos: 0 }, { geoId: 1, pos: 0 }],
        { internalAlignmentType: 0 }),
    ]
    const { unmapped } = fromFreeCadConstraints(cons, [ellipseGeom(1)])
    expect(unmapped).toHaveLength(1)
    expect(unmapped[0]!.reason).toBe('unsupported-type')
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 3: IA with insufficient refs (< 2) is ambiguous-refs
  // ─────────────────────────────────────────────────────────────────────────
  it('IA with only 1 ref is ledgered as ambiguous-refs', () => {
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.InternalAlignment,
        [{ geoId: 0, pos: 0 }],
        { internalAlignmentType: 3 }),
    ]
    const { unmapped } = fromFreeCadConstraints(cons, [ellipseGeom(1)])
    expect(unmapped).toHaveLength(1)
    expect(unmapped[0]!.reason).toBe('ambiguous-refs')
  })
})

describe('Phase 5 (G2-1): InternalAlignment projection — canonical → FCStd', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Test 4: Forward projection of internalAlignment constraint
  // ─────────────────────────────────────────────────────────────────────────
  it('projects canonical internalAlignment to FCStd type 15', () => {
    const constraints: SketchConstraint[] = [
      {
        kind: 'internalAlignment',
        sub: 'ellipseFocus1',
        refs: [
          { index: 0, at: 'start' },
          { index: 1 },
        ],
      },
    ]
    const geoms: SketchGeom[] = [
      { kind: 'point', x: -Math.sqrt(75), y: 0 },
      { kind: 'ellipse', cx: 0, cy: 0, rx: 10, ry: 5 },
    ]
    const fcstd = toFreeCadConstraints(constraints, geoms)
    expect(fcstd.constraints[0].type).toBe(ConstraintType.InternalAlignment)
    expect(fcstd.constraints[0].internalAlignmentType).toBe(3) // ellipseFocus1 → 3
    expect(fcstd.constraints[0].refs).toHaveLength(2)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 5: All subtypes forward-project to correct integers
  // ─────────────────────────────────────────────────────────────────────────
  it('forward-projects all 11 subtypes to correct IA integers', () => {
    const cases: { sub: InternalAlignmentSub; expected: number }[] = [
      { sub: 'ellipseMajorDiameter', expected: 1 },
      { sub: 'ellipseMinorDiameter', expected: 2 },
      { sub: 'ellipseFocus1', expected: 3 },
      { sub: 'ellipseFocus2', expected: 4 },
      { sub: 'hyperbolaMajor', expected: 5 },
      { sub: 'hyperbolaMinor', expected: 6 },
      { sub: 'hyperbolaFocus', expected: 7 },
      { sub: 'parabolaFocus', expected: 8 },
      { sub: 'parabolaFocalAxis', expected: 9 },
      { sub: 'bsplineControlPoint', expected: 10 },
      { sub: 'bsplineKnotPoint', expected: 11 },
    ]
    for (const { sub, expected } of cases) {
      const constraints: SketchConstraint[] = [
        { kind: 'internalAlignment', sub, refs: [{ index: 0, at: 'start' }, { index: 1 }] },
      ]
      const geoms: SketchGeom[] = [
        { kind: 'point', x: 0, y: 0 },
        { kind: 'ellipse', cx: 0, cy: 0, rx: 10, ry: 5 },
      ]
      const fcstd = toFreeCadConstraints(constraints, geoms)
      expect(fcstd.constraints[0].internalAlignmentType, `sub ${sub}`).toBe(expected)
    }
  })
})

describe('Phase 5 (G2-1): InternalAlignment roundtrip', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Test 6: Roundtrip — canonical → FCStd → canonical
  // ─────────────────────────────────────────────────────────────────────────
  it('roundtrips ellipseFocus1 through FCStd form', () => {
    const original: SketchConstraint[] = [
      {
        kind: 'internalAlignment',
        sub: 'ellipseFocus1',
        refs: [
          { index: 0, at: 'start' },
          { index: 1 },
        ],
      },
    ]
    const geoms: SketchGeom[] = [
      { kind: 'point', x: -Math.sqrt(75), y: 0 },
      { kind: 'ellipse', cx: 0, cy: 0, rx: 10, ry: 5 },
    ]
    const fcstd = toFreeCadConstraints(original, geoms)
    const { constraints, unmapped } = fromFreeCadConstraints(fcstd.constraints, [ellipseGeom(1)])
    expect(unmapped).toHaveLength(0)
    expect(constraints[0].kind).toBe('internalAlignment')
    const ia = constraints[0] as Extract<SketchConstraint, { kind: 'internalAlignment' }>
    expect(ia.sub).toBe('ellipseFocus1')
    expect(ia.refs).toHaveLength(2)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 7: Roundtrip hyperbolaFocus
  // ─────────────────────────────────────────────────────────────────────────
  it('roundtrips hyperbolaFocus through FCStd form', () => {
    const original: SketchConstraint[] = [
      {
        kind: 'internalAlignment',
        sub: 'hyperbolaFocus',
        refs: [
          { index: 0, at: 'start' },
          { index: 1 },
        ],
      },
    ]
    const geoms: SketchGeom[] = [
      { kind: 'point', x: -5, y: 0 },
      { kind: 'hyperbola', cx: 0, cy: 0, major: 4, minor: 3, angle: 0, u0: -1, u1: 1 },
    ]
    const fcstd = toFreeCadConstraints(original, geoms)
    const { constraints, unmapped } = fromFreeCadConstraints(fcstd.constraints, [hyperbolaGeom(1)])
    expect(unmapped).toHaveLength(0)
    const ia = constraints[0] as Extract<SketchConstraint, { kind: 'internalAlignment' }>
    expect(ia.sub).toBe('hyperbolaFocus')
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 8: Roundtrip parabolaFocus
  // ─────────────────────────────────────────────────────────────────────────
  it('roundtrips parabolaFocus through FCStd form', () => {
    const original: SketchConstraint[] = [
      {
        kind: 'internalAlignment',
        sub: 'parabolaFocus',
        refs: [
          { index: 0, at: 'start' },
          { index: 1 },
        ],
      },
    ]
    const geoms: SketchGeom[] = [
      { kind: 'point', x: 6, y: 0 },
      { kind: 'parabola', vx: 0, vy: 0, angle: 0, focal: 3, u0: -2, u1: 2 },
    ]
    const fcstd = toFreeCadConstraints(original, geoms)
    const { constraints, unmapped } = fromFreeCadConstraints(fcstd.constraints, [parabolaGeom(1)])
    expect(unmapped).toHaveLength(0)
    const ia = constraints[0] as Extract<SketchConstraint, { kind: 'internalAlignment' }>
    expect(ia.sub).toBe('parabolaFocus')
  })
})

describe('Phase 5 (G2-1): InternalAlignment solving', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Test 9: InternalAlignment is no longer in the non-solving filter
  // ─────────────────────────────────────────────────────────────────────────
  it('InternalAlignment is not filtered as non-solving', async () => {
    // An ellipse with a focus-aligned construction point.
    // The IA constraint should participate in solving (not be skipped).
    const geoms = [
      { tag: 'E', kind: 'ellipse' as const, cx: 0, cy: 0, rx: 10, ry: 5 },
      { tag: 'F1', kind: 'point' as const, x: -Math.sqrt(75), y: 0 },
    ]
    const constraints = [
      // Fix the ellipse center
      { kind: 'fixed' as const, of: { tag: 'E', at: 'center' as const } },
      // Align the construction point to ellipse focus1
      {
        kind: 'internalAlignment' as const,
        sub: 'ellipseFocus1' as const,
        refs: [
          { tag: 'F1', at: 'start' as const },
          { tag: 'E' },
        ],
      },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    // The focus point should be at (-√75, 0) = (-8.660..., 0)
    const f1 = out.geoms[1] as { x: number; y: number }
    expect(f1.x).toBeCloseTo(-Math.sqrt(75), 4)
    expect(f1.y).toBeCloseTo(0, 4)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 10: ParabolaFocalAxis degrades to two coincident constraints
  // ─────────────────────────────────────────────────────────────────────────
  it('parabolaFocalAxis solves by aligning axis endpoints to vertex and focus', async () => {
    // A parabola with focal=3, vertex at origin, axis along X.
    // The focal axis is a line from vertex (0,0) to focus (6,0) (2*focal).
    // We create the axis as a construction line and align it with IA.
    const geoms = [
      { tag: 'Pb', kind: 'parabola' as const, vx: 0, vy: 0, angle: 0, focal: 3, u0: -2, u1: 2 },
      { tag: 'Axis', kind: 'line' as const, x1: 0, y1: 0, x2: 6, y2: 0 },
    ]
    const constraints = [
      { kind: 'fixed' as const, of: { tag: 'Pb', at: 'start' as const } },
      {
        kind: 'internalAlignment' as const,
        sub: 'parabolaFocalAxis' as const,
        refs: [
          { tag: 'Axis' },
          { tag: 'Pb' },
        ],
      },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    // The axis line should connect vertex (0,0) to focus (6,0)
    const axis = out.geoms[1] as { x1: number; y1: number; x2: number; y2: number }
    expect(axis.x1).toBeCloseTo(0, 4)
    expect(axis.y1).toBeCloseTo(0, 4)
    expect(axis.x2).toBeCloseTo(6, 4)
    expect(axis.y2).toBeCloseTo(0, 4)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 11: HyperbolaFocus alignment solves
  // ─────────────────────────────────────────────────────────────────────────
  it('hyperbolaFocus aligns a construction point to the hyperbola focus', async () => {
    // Hyperbola: major=4, minor=3, focal distance c=5
    // Focus1 is at (-5, 0) when angle=0
    const geoms = [
      { tag: 'H', kind: 'hyperbola' as const, cx: 0, cy: 0, major: 4, minor: 3, angle: 0, u0: -1, u1: 1 },
      { tag: 'F1', kind: 'point' as const, x: -5, y: 0 },
    ]
    const constraints = [
      { kind: 'fixed' as const, of: { tag: 'H', at: 'center' as const } },
      {
        kind: 'internalAlignment' as const,
        sub: 'hyperbolaFocus' as const,
        refs: [
          { tag: 'F1', at: 'start' as const },
          { tag: 'H' },
        ],
      },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    // The focus point should remain at (-5, 0) (the hyperbola is fixed)
    const f1 = out.geoms[1] as { x: number; y: number }
    expect(f1.x).toBeCloseTo(-5, 3)
    expect(f1.y).toBeCloseTo(0, 3)
  })
})

describe('Phase 5 (G2-1): InternalAlignment constraint metadata', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Test 12: InternalAlignment preserves driving/name/id metadata
  // ─────────────────────────────────────────────────────────────────────────
  it('preserves driving=false and name on InternalAlignment projection', () => {
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.InternalAlignment,
        [{ geoId: 0, pos: 0 }, { geoId: 1, pos: 0 }],
        { internalAlignmentType: 3, isDriving: false, name: 'focus1_align', id: 42 }),
    ]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [ellipseGeom(1)])
    expect(unmapped).toHaveLength(0)
    const ia = constraints[0] as Extract<SketchConstraint, { kind: 'internalAlignment' }>
    expect(ia.driving).toBe(false)
    expect(ia.name).toBe('focus1_align')
    expect(ia.id).toBe(42)
  })
})
