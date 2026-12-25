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
 * GOTCHA (G1-7 B-spline fixture): upstream `add_figure8_bspline` uses
 * `Part.BSplineCurve().interpolate(pts)` — the 9 points are FIT points, not
 * poles. Passing them as poles/knots produces a single non-self-intersecting
 * lobe (1 face); `interpolateBSpline` reproduces the true figure-8 (2 lobes).
 *
 * GOTCHA (G1-7 area oracle): OCCT represents a nested contour as ONE face with
 * an inner wire, not two faces, and `getSubShapes(handle,'face')` counts faces
 * (not wires). The hole area is subtracted from the surface area, so the
 * expected total area is outer − Σ(holes), never the outer area alone.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '@faicad/faijs/brep/engine/registry'
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION } from '@faicad/faijs/runtime-state'
import { brepOf } from '@faicad/faijs/shape'
import { shapeFromGeoms, sketchElementReverseMap } from '../../src/sketch/faces.js'
import { interpolateBSpline } from '../../src/sketch/bspline.js'
import type { SketchGeom } from '../../src/sketch/canonical.js'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: {},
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

describe('InternalFaces port — 6. Nesting', () => {
  // Nesting is handled by organiseBlueprints + addHolesInFace (one holed face,
  // not two faces); expected areas are analytically outer − hole.
  it('testCircleInsideRectangle: 1 holed face, area=1600−25π', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, -20, -20, 20, 20)
    geoms.push({ kind: 'circle', cx: 0, cy: 0, r: 5 })
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
    expect(totalArea).toBeCloseTo(1600 - 25 * Math.PI, 1)
  })

  it('testConcentricCircles: 1 holed face, area=75π', () => {
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r: 10 },
      { kind: 'circle', cx: 0, cy: 0, r: 5 },
    ]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
    expect(totalArea).toBeCloseTo(75 * Math.PI, 1)
  })

  it('testRectangleInsideRectangle: 1 holed face, area=300', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 20, 20)
    addRectangle(geoms, 5, 5, 15, 15)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(1)
    expect(totalArea).toBeCloseTo(300.0, 1)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 7. Overlapping shapes
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 7. Overlapping shapes ', () => {
  // Overlapping shapes require intersection splitting in contour extraction.
  // faijs's extractContours does not yet split contours at intersection points.
  it('testTwoOverlappingCircles: intersection splitting', () => {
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

  it('testTwoOverlappingRectangles: intersection splitting', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    addRectangle(geoms, 5, 5, 15, 15)
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(3)
    expect(totalArea).toBeCloseTo(175.0, 1)
  })

  it('testCircleOverlappingRectangle: intersection splitting', () => {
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

describe('InternalFaces port — 8. Subdivision ', () => {
  // Subdivision by internal lines requires contour intersection + splitting.
  it('testRectangleWithDiagonal: contour splitting at internal lines', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 10 })
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(100.0, 1)
  })

  it('testRectangleWithBothDiagonals: contour splitting', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 10, 10)
    geoms.push({ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 10 })
    geoms.push({ kind: 'line', x1: 10, y1: 0, x2: 0, y2: 10 })
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(4)
    expect(totalArea).toBeCloseTo(100.0, 1)
  })

  it('testRectangleWithMidpointCross: contour splitting', () => {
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

  it('testCrossPattern: intersection splitting for + shape', () => {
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

describe('InternalFaces port — 9. Three overlapping shapes ', () => {
  it('testThreeOverlappingCircles: 3-way intersection splitting', () => {
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 0, cy: 0, r: 10 },
      { kind: 'circle', cx: 8, cy: 0, r: 10 },
      { kind: 'circle', cx: 4, cy: 7, r: 10 },
    ]
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(7)
  })

  it('testThreeOverlappingRectangles: 3-way intersection', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 20, 20)
    addRectangle(geoms, 10, 5, 30, 25)
    addRectangle(geoms, 5, 10, 25, 30)
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBeGreaterThanOrEqual(7)
  })

  it('testThreeOverlappingCirclesAreaConservation: intersection splitting', () => {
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

  it('testRectangleTriangleCircleOverlap: mixed intersection', () => {
    const geoms: SketchGeom[] = []
    addRectangle(geoms, 0, 0, 20, 20)
    geoms.push({ kind: 'line', x1: 10, y1: -5, x2: 30, y2: 15 })
    geoms.push({ kind: 'line', x1: 30, y1: 15, x2: 10, y2: 15 })
    geoms.push({ kind: 'line', x1: 10, y1: 15, x2: 10, y2: -5 })
    geoms.push({ kind: 'circle', cx: 15, cy: 10, r: 8 })
    const { faceCount } = buildAndGetFaces(geoms)
    expect(faceCount).toBeGreaterThanOrEqual(4)
  })

  it('testFourOverlappingCircles: 4-way intersection', () => {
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

describe('InternalFaces port — 10. Self-intersecting BSplines', () => {
  // Fit points of the upstream figure-8 (interpolated, not poles — see GOTCHA).
  const fig8FitPoints = [
    { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }, { x: 5, y: -5 },
    { x: 0, y: 0 }, { x: -5, y: -5 }, { x: -10, y: 0 }, { x: -5, y: 5 }, { x: 0, y: 0 },
  ]
  const fig8 = interpolateBSpline(fig8FitPoints, 3)

  it('testFigure8BSpline: self-intersecting contour splitting', () => {
    const geoms: SketchGeom[] = [{ kind: 'bspline', ...fig8 }]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea / 2).toBeCloseTo(71.2865, 3)
  })

  it('testBSplineWithSeparateLine: dangling line pruned, BSpline produces 2 faces', () => {
    const geoms: SketchGeom[] = [
      { kind: 'bspline', ...fig8 },
      { kind: 'line', x1: 50, y1: 0, x2: 60, y2: 0 },
    ]
    const { faceCount, totalArea } = buildAndGetFaces(geoms)
    expect(faceCount).toBe(2)
    expect(totalArea).toBeCloseTo(142.5731, 3)
  })
})

// ═══════════════════════════════════════════════════════════════════
// 11. Element naming (P2-3 / G3-5)
// ═══════════════════════════════════════════════════════════════════

describe('InternalFaces port — 11. Element naming', () => {
  // Same figure-8 fit points as section 10 (interpolated, not poles).
  const fig8FitPoints = [
    { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }, { x: 5, y: -5 },
    { x: 0, y: 0 }, { x: -5, y: -5 }, { x: -10, y: 0 }, { x: -5, y: 5 }, { x: 0, y: 0 },
  ]
  const fig8 = interpolateBSpline(fig8FitPoints, 3)

  const overlappingCircles = (): SketchGeom[] => [
    { kind: 'circle', cx: 0, cy: 0, r: 10 },
    { kind: 'circle', cx: 12, cy: 0, r: 10 },
  ]
  const fig8WithDanglingLine = (): SketchGeom[] => [
    { kind: 'bspline', ...fig8 },
    { kind: 'line', x1: 50, y1: 0, x2: 60, y2: 0 },
  ]
  const rectangle = (): SketchGeom[] => {
    const g: SketchGeom[] = []
    addRectangle(g, 0, 0, 10, 10)
    return g
  }
  const entriesOf = (geoms: SketchGeom[]): Array<[string, string]> =>
    Object.entries(sketchElementReverseMap(shapeFromGeoms(geoms, 'face', 'XY')))

  it('testSplitEdgesHaveMappedNames: split edges carry mapped names derived from sketch geometry', () => {
    const edgeNames = entriesOf(overlappingCircles()).filter(([k]) => k.startsWith('Edge'))
    expect(edgeNames.length).toBeGreaterThan(0)
    for (const [idxName, mappedName] of edgeNames) {
      expect(mappedName, `${idxName} identity-mapped`).not.toBe(idxName)
      expect(mappedName.startsWith('Edge'), `${idxName} -> ${mappedName}`).toBe(false)
      expect(mappedName).toContain(';SKT')
    }
  })

  it('testSplitFaceNamesReferenceSketchEdges: 3 faces reference mapped edge names, not indexed edge names', () => {
    const faceNames = entriesOf(overlappingCircles()).filter(([k]) => k.startsWith('Face'))
    expect(faceNames).toHaveLength(3)
    for (const [idxName, mappedName] of faceNames) {
      expect(mappedName.startsWith('Edge'), `${idxName} -> ${mappedName}`).toBe(false)
      expect(mappedName).toContain(';SKT')
      expect(mappedName).toContain(';FAC')
    }
  })

  it('testSplitBSplineEdgesHaveMappedNames: figure-8 BSpline fragments carry mapped names', () => {
    const edgeNames = entriesOf(fig8WithDanglingLine()).filter(([k]) => k.startsWith('Edge'))
    expect(edgeNames.length).toBeGreaterThan(0)
    for (const [idxName, mappedName] of edgeNames) {
      expect(mappedName, `${idxName} identity-mapped`).not.toBe(idxName)
      expect(mappedName.startsWith('Edge'), `${idxName} -> ${mappedName}`).toBe(false)
      expect(mappedName.startsWith('g1;SKT'), `${idxName} -> ${mappedName}`).toBe(true)
    }
  })

  it('testSplitBSplineFaceNamesReferenceSketchEdges: 2 BSpline faces reference mapped names', () => {
    const faceNames = entriesOf(fig8WithDanglingLine()).filter(([k]) => k.startsWith('Face'))
    expect(faceNames).toHaveLength(2)
    for (const [, mappedName] of faceNames) {
      expect(mappedName.startsWith('Edge')).toBe(false)
      expect(mappedName).toContain('g1;SKT')
      expect(mappedName).toContain(';FAC')
    }
  })

  it('testSplitBSplineEdgeNamingStableAfterRecompute: reverse map identical across rebuilds', () => {
    const before = Object.entries(sketchElementReverseMap(shapeFromGeoms(fig8WithDanglingLine(), 'face', 'XY'))).sort()
    const after = Object.entries(sketchElementReverseMap(shapeFromGeoms(fig8WithDanglingLine(), 'face', 'XY'))).sort()
    expect(after).toEqual(before)
  })

  it('testSplitEdgeNamingStableAfterRecompute: split circles reverse map identical across rebuilds', () => {
    const before = Object.entries(sketchElementReverseMap(shapeFromGeoms(overlappingCircles(), 'face', 'XY'))).sort()
    const after = Object.entries(sketchElementReverseMap(shapeFromGeoms(overlappingCircles(), 'face', 'XY'))).sort()
    expect(after).toEqual(before)
  })

  it('testInternalShapeHasEdgeNames: rectangle edges have mapped names g1..g4', () => {
    const edgeNames = entriesOf(rectangle()).filter(([k]) => k.startsWith('Edge'))
    expect(edgeNames.length).toBeGreaterThan(0)
    expect(new Set(edgeNames.map(([, v]) => v))).toEqual(new Set(['g1;SKT', 'g2;SKT', 'g3;SKT', 'g4;SKT']))
  })

  it('testInternalShapeHasFaceNames: rectangle face carries mapped name with FAC marker', () => {
    const faceNames = entriesOf(rectangle()).filter(([k]) => k.startsWith('Face'))
    expect(faceNames).toHaveLength(1)
    expect(faceNames[0]![1]).toContain(';SKT')
    expect(faceNames[0]![1]).toContain(';FAC:1')
  })

  it('testElementNamingStableAfterRecompute: rectangle reverse map identical across rebuilds', () => {
    const before = Object.entries(sketchElementReverseMap(shapeFromGeoms(rectangle(), 'face', 'XY'))).sort()
    const after = Object.entries(sketchElementReverseMap(shapeFromGeoms(rectangle(), 'face', 'XY'))).sort()
    expect(after).toEqual(before)
  })

  it('testElementNamingUniqueness: overlapping circles reverse-map keys are unique', () => {
    const keys = Object.keys(sketchElementReverseMap(shapeFromGeoms(overlappingCircles(), 'face', 'XY')))
    expect(keys.length).toBeGreaterThan(0)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('testFaceNamingWithMultipleFaces: 3 faces have 3 unique mapped names', () => {
    const faceNames = entriesOf(overlappingCircles()).filter(([k]) => k.startsWith('Face'))
    expect(faceNames).toHaveLength(3)
    expect(new Set(faceNames.map(([k]) => k)).size).toBe(3)
    expect(new Set(faceNames.map(([, v]) => v)).size).toBe(3)
  })
})
