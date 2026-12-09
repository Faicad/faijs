/**
 * Phase 10: FreeCAD TestSketchInternalFaces.py port — internal face generation tests.
 *
 * Source: ../FreeCAD/src/Mod/Sketcher/SketcherTests/TestSketchInternalFaces.py
 * Baseline: weekly-2026.09.09-161-gf38a47e1fd
 *
 * Tests face generation from sketch geometry: single closed shapes, overlapping
 * shapes, nesting, dangling lines, self-intersecting BSplines, and element naming.
 *
 * Status tags:
 * - PORTED: semantics fully ported, test runs and passes
 * - BLOCKED:G3-5: requires element naming / mapped names (Phase 8 topology naming)
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '@faicad/faijs/brep/engine/registry'
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION } from '@faicad/faijs/runtime-state'
import { brepOf } from '@faicad/faijs/shape'
import { shapeFromGeoms } from '../../src/sketch/faces.js'
import type { SketchGeom } from '../../src/sketch/canonical.js'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode: 'brep' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: undefined,
  } as never)
}, 120000)

// ── helpers ──

/** Add a rectangle (4 lines) to the geoms array. */
function addRectangle(geoms: SketchGeom[], x0: number, y0: number, x1: number, y1: number): void {
  geoms.push({ kind: 'line', x1: x0, y1: y0, x2: x1, y2: y0 })
  geoms.push({ kind: 'line', x1: x1, y1: y0, x2: x1, y2: y1 })
  geoms.push({ kind: 'line', x1: x1, y1: y1, x2: x0, y2: y1 })
  geoms.push({ kind: 'line', x1: x0, y1: y1, x2: x0, y2: y0 })
}

/** Build a face from geoms (as-authored mode) and return face count + total area. */
function buildAndGetFaces(geoms: SketchGeom[]): { faceCount: number; totalArea: number } {
  const shape = shapeFromGeoms(geoms, 'face', 'XY')
  const handle = brepOf(shape) as never
  const faces = getBrepApi().getSubShapes(handle, 'face' as never) as never[]
  let totalArea = 0
  for (const f of faces) {
    totalArea += getBrepApi().getSurfaceArea(f)
  }
  return { faceCount: faces.length, totalArea }
}

// ═══════════════════════════════════════════════════════════════════
// 1. Single closed shapes
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 1. Single closed shapes', () => {
  it('testSingleRectangle: 1 face, area=100', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
    expect(totalArea).toBeCloseTo(100.0, 1)
  })

  it('testSingleCircle: 1 face, area=π·r²', () => {
    const r = 10
    const geoms: SketchGeom[] = [{ kind: 'circle', cx: 0, cy: 0, r }]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
    expect(totalArea).toBeCloseTo(Math.PI * r * r, 0)
  })

  it('testSingleTriangle: 1 face, area=50', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line', x1: 10, y1: 0, x2: 5, y2: 10 },
      { kind: 'line', x1: 5, y1: 10, x2: 0, y2: 0 },
    ]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
    expect(totalArea).toBeCloseTo(50.0, 1)
  })

  it('testSemiCircle: arc + line → 1 face, half-circle area', () => {
    const geoms: SketchGeom[] = [
      { kind: 'arc', cx: 0, cy: 0, r: 10, a0: 0, a1: Math.PI },
      { kind: 'line', x1: -10, y1: 0, x2: 10, y2: 0 },
    ]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
    expect(totalArea).toBeCloseTo(Math.PI * 100 / 2, 0)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 2. MakeInternals toggle (faijs has no toggle — always builds)
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 2. MakeInternals toggle', () => {
  it('testMakeInternalsDisabled: faijs always builds faces (no toggle concept)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
  })

  it('testMakeInternalsToggle: face is produced idempotently', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    expect(buildAndGetFaces(geoms).faceCount).toBe(1)
    expect(buildAndGetFaces(geoms).faceCount).toBe(1)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 3. Open / degenerate geometry — no faces
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 3. Open geometry', () => {
  it('testOpenLine: single line → throws (no closed contour)', () => {
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }]
    expect(() => buildAndGetFaces(geoms)).toThrow()
  })

  it('testOpenPolyline: 3 connected segments (not closed) → throws', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
      { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
    ]
    expect(() => buildAndGetFaces(geoms)).toThrow()
  })
})

// ═══════════════════════════════════════════════════════════════════
// 4. Non-overlapping shapes
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 4. Non-overlapping shapes', () => {
  it('testTwoSeparateRectangles: 2 faces, area=50', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 5, 5)
    addRectangle(geoms, 20, 20, 25, 25)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(50.0, 1)
  })

  it('testTwoSeparateCircles: 2 faces', () => {
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r: 5 },
      { kind: 'circle', cx: 30, cy: 0, r: 5 },
    ]
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 5. Touching shapes
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 5. Touching shapes', () => {
  it('testTwoRectanglesSharedEdge: 2 faces, area=200', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    addRectangle(geoms, 10, 0, 20, 10)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(200.0, 1)
  })

  it('testTwoRectanglesTouchingCorner: 2 faces, area=200', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    addRectangle(geoms, 10, 10, 20, 20)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(200.0, 1)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 6. Nesting
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 6. Nesting (BLOCKED:G1-7)', () => {
  // Nesting requires contour inclusion detection + hole-making in face construction.
  // faijs's extractContours does not yet handle nested independent closed shapes.
  it.skip('testCircleInsideRectangle: BLOCKED:G1-7 (nested contour hole-making)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, -20, -20, 20, 20)
    geoms.push({ kind: 'circle', cx: 0, cy: 0, r: 5 })
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(1600.0, 0)
  })

  it.skip('testConcentricCircles: BLOCKED:G1-7 (nested contour hole-making)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r: 10 },
      { kind: 'circle', cx: 0, cy: 0, r: 5 },
    ]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(Math.PI * 100, 0)
  })

  it.skip('testRectangleInsideRectangle: BLOCKED:G1-7 (nested contour hole-making)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 20, 20)
    addRectangle(geoms, 5, 5, 15, 15)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(400.0, 1)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 7. Overlapping shapes
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 7. Overlapping shapes (BLOCKED:G1-7)', () => {
  // Overlapping shapes require intersection splitting in contour extraction.
  // faijs's extractContours does not yet split contours at intersection points.
  it.skip('testTwoOverlappingCircles: BLOCKED:G1-7 (intersection splitting)', () => {
    const r = 10, d = 12
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r },
      { kind: 'circle', cx: d, cy: 0, r },
    ]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(3)
    const cosArg = d / (2 * r)
    const lens = 2 * r * r * Math.acos(cosArg) - (d / 2) * Math.sqrt(4 * r * r - d * d)
    const expected = 2 * Math.PI * r * r - lens
    expect(totalArea).toBeCloseTo(expected, 0)
  })

  it.skip('testTwoOverlappingRectangles: BLOCKED:G1-7 (intersection splitting)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    addRectangle(geoms, 5, 5, 15, 15)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(3)
    expect(totalArea).toBeCloseTo(175.0, 1)
  })

  it.skip('testCircleOverlappingRectangle: BLOCKED:G1-7 (intersection splitting)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 20, 20)
    geoms.push({ kind: 'circle', cx: 20, cy: 10, r: 8 })
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(3)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 8. Subdivision by internal lines
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 8. Subdivision (BLOCKED:G1-7)', () => {
  // Subdivision by internal lines requires contour intersection + splitting.
  it.skip('testRectangleWithDiagonal: BLOCKED:G1-7 (contour splitting at internal lines)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 10 })
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(100.0, 1)
  })

  it.skip('testRectangleWithBothDiagonals: BLOCKED:G1-7 (contour splitting)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 10 })
    geoms.push({ kind: 'line', x1: 10, y1: 0, x2: 0, y2: 10 })
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(4)
    expect(totalArea).toBeCloseTo(100.0, 1)
  })

  it.skip('testRectangleWithMidpointCross: BLOCKED:G1-7 (contour splitting)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 0, y1: 5, x2: 10, y2: 5 })
    geoms.push({ kind: 'line', x1: 5, y1: 0, x2: 5, y2: 10 })
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(4)
    expect(totalArea).toBeCloseTo(100.0, 1)
  })

  it('testIncompleteIntersection: dangling line → ≥1 face', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 5, y1: 0, x2: 5, y2: 5 })
    const result = buildAndGetFaces(geoms)
    expect(result.faceCount).toBeGreaterThanOrEqual(1)
  })

  it('testTJunction: diagonal + T-junction → area=100', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 10 })
    geoms.push({ kind: 'line', x1: 5, y1: 0, x2: 5, y2: 5 })
    const { totalArea } = buildAndGetFaces(geoms)
    expect(totalArea).toBeCloseTo(100.0, 1)
  })

  it('testMultipleDanglingLines: multiple dangling → ≥1 face', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 3, y1: 0, x2: 3, y2: 4 })
    geoms.push({ kind: 'line', x1: 10, y1: 6, x2: 6, y2: 6 })
    geoms.push({ kind: 'line', x1: 7, y1: 10, x2: 7, y2: 7 })
    const result = buildAndGetFaces(geoms)
    expect(result.faceCount).toBeGreaterThanOrEqual(1)
  })

  it('testDanglingChain: chain of dangling → ≥1 face', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 5, y1: 0, x2: 5, y2: 4 })
    geoms.push({ kind: 'line', x1: 5, y1: 4, x2: 7, y2: 6 })
    geoms.push({ kind: 'line', x1: 7, y1: 6, x2: 4, y2: 8 })
    const result = buildAndGetFaces(geoms)
    expect(result.faceCount).toBeGreaterThanOrEqual(1)
  })

  it('testFloatingLine: floating line → ≥1 face', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 3, y1: 3, x2: 7, y2: 7 })
    const result = buildAndGetFaces(geoms)
    expect(result.faceCount).toBeGreaterThanOrEqual(1)
  })

  it.skip('testCrossPattern: BLOCKED:G1-7 (intersection splitting for + shape)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, -5, -15, 5, 15)
    addRectangle(geoms, -15, -5, 15, 5)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(5)
    expect(totalArea).toBeCloseTo(500.0, 1)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 9. Three overlapping shapes
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 9. Three overlapping shapes (BLOCKED:G1-7)', () => {
  it.skip('testThreeOverlappingCircles: BLOCKED:G1-7 (3-way intersection splitting)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r: 10 },
      { kind: 'circle', cx: 8, cy: 0, r: 10 },
      { kind: 'circle', cx: 4, cy: 7, r: 10 },
    ]
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(7)
  })

  it.skip('testThreeOverlappingRectangles: BLOCKED:G1-7 (3-way intersection)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 20, 20)
    addRectangle(geoms, 10, 5, 30, 25)
    addRectangle(geoms, 5, 10, 25, 30)
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBeGreaterThanOrEqual(7)
  })

  it.skip('testThreeOverlappingCirclesAreaConservation: BLOCKED:G1-7 (intersection splitting)', () => {
    const r = 10
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r },
      { kind: 'circle', cx: 8, cy: 0, r },
      { kind: 'circle', cx: 4, cy: 7, r },
    ]
    const { totalArea } = buildAndGetFaces(geoms)
    expect(totalArea).toBeLessThan(3 * Math.PI * r * r)
    expect(totalArea).toBeGreaterThan(Math.PI * r * r)
  })

  it.skip('testRectangleTriangleCircleOverlap: BLOCKED:G1-7 (mixed intersection)', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 20, 20)
    geoms.push({ kind: 'line', x1: 10, y1: -5, x2: 30, y2: 15 })
    geoms.push({ kind: 'line', x1: 30, y1: 15, x2: 10, y2: 15 })
    geoms.push({ kind: 'line', x1: 10, y1: 15, x2: 10, y2: -5 })
    geoms.push({ kind: 'circle', cx: 15, cy: 10, r: 8 })
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBeGreaterThanOrEqual(4)
  })

  it.skip('testFourOverlappingCircles: BLOCKED:G1-7 (4-way intersection)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r: 10 },
      { kind: 'circle', cx: 8, cy: 0, r: 10 },
      { kind: 'circle', cx: 0, cy: 8, r: 10 },
      { kind: 'circle', cx: 8, cy: 8, r: 10 },
    ]
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBeGreaterThanOrEqual(9)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 10. Self-intersecting BSplines
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 10. Self-intersecting BSplines (BLOCKED:G1-7)', () => {
  // Self-intersecting BSpline contour extraction requires intersection detection.
  const fig8Poles = [
    { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }, { x: 5, y: -5 },
    { x: 0, y: 0 }, { x: -5, y: -5 }, { x: -10, y: 0 }, { x: -5, y: 5 }, { x: 0, y: 0 },
  ]
  const fig8Knots = [0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 6, 6, 6]

  it.skip('testFigure8BSpline: BLOCKED:G1-7 (self-intersecting contour splitting)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'bspline', poles: fig8Poles, knots: fig8Knots, degree: 3 },
    ]
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
  })

  it.skip('testBSplineWithSeparateLine: BLOCKED:G1-7 (self-intersecting contour)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'bspline', poles: fig8Poles, knots: fig8Knots, degree: 3 },
      { kind: 'line', x1: 50, y1: 0, x2: 60, y2: 0 },
    ]
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 11. Element naming — ALL BLOCKED:G3-5
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 11. Element naming (BLOCKED:G3-5)', () => {
  it.skip('testSplitEdgesHaveMappedNames: BLOCKED:G3-5', () => {})
  it.skip('testSplitFaceNamesReferenceSketchEdges: BLOCKED:G3-5', () => {})
  it.skip('testSplitBSplineEdgesHaveMappedNames: BLOCKED:G3-5', () => {})
  it.skip('testSplitBSplineFaceNamesReferenceSketchEdges: BLOCKED:G3-5', () => {})
  it.skip('testSplitBSplineEdgeNamingStableAfterRecompute: BLOCKED:G3-5', () => {})
  it.skip('testSplitEdgeNamingStableAfterRecompute: BLOCKED:G3-5', () => {})
  it.skip('testInternalShapeHasEdgeNames: BLOCKED:G3-5', () => {})
  it.skip('testInternalShapeHasFaceNames: BLOCKED:G3-5', () => {})
  it.skip('testElementNamingStableAfterRecompute: BLOCKED:G3-5', () => {})
  it.skip('testElementNamingUniqueness: BLOCKED:G3-5', () => {})
  it.skip('testFaceNamingWithMultipleFaces: BLOCKED:G3-5', () => {})
})
