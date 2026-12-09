/**
 * Phase 7 (G3-5/G4-4, D8): external geometry tests.
 *
 * Verifies that external geometry can represent all geometry types,
 * convert to legacy polyline format, and be created from canonical geoms.
 */
import { describe, it, expect } from 'vitest'
import {
  externalToPolyline, externalToPolylines, fromSketchGeom, makeExternalGeoms,
} from '../../src/sketch/external-geometry.js'
import type { SketchGeom } from '../../src/sketch/canonical.js'

describe('ExternalGeometry types', () => {
  it('line: converts to 2-point polyline', () => {
    const ext = { geoId: -3, kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 }
    const result = externalToPolyline(ext)
    expect(result.geoId).toBe(-3)
    expect(result.polyline).toEqual([[0, 0], [10, 0]])
  })

  it('point: converts to 1-point polyline', () => {
    const ext = { geoId: -3, kind: 'point' as const, x: 5, y: 3 }
    const result = externalToPolyline(ext)
    expect(result.polyline).toEqual([[5, 3]])
  })

  it('circle: converts to sampled polyline', () => {
    const ext = { geoId: -3, kind: 'circle' as const, cx: 0, cy: 0, r: 5 }
    const result = externalToPolyline(ext, 4) // 4 samples for simplicity
    expect(result.polyline).toHaveLength(4)
    // First point should be at (5, 0).
    expect(result.polyline[0]![0]).toBeCloseTo(5, 6)
    expect(result.polyline[0]![1]).toBeCloseTo(0, 6)
  })

  it('arc: converts to sampled polyline', () => {
    const ext = { geoId: -3, kind: 'arc' as const, cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2 }
    const result = externalToPolyline(ext, 2)
    expect(result.polyline).toHaveLength(3) // 2+1 points
    // Start point at (5, 0).
    expect(result.polyline[0]![0]).toBeCloseTo(5, 6)
    // End point at (0, 5).
    expect(result.polyline[2]![1]).toBeCloseTo(5, 6)
  })

  it('ellipse: converts to sampled polyline', () => {
    const ext = { geoId: -3, kind: 'ellipse' as const, cx: 0, cy: 0, rx: 5, ry: 3 }
    const result = externalToPolyline(ext, 4)
    expect(result.polyline).toHaveLength(4)
    // First point at (5, 0).
    expect(result.polyline[0]![0]).toBeCloseTo(5, 6)
  })

  it('bspline: converts to sampled polyline', () => {
    const ext = {
      geoId: -3, kind: 'bspline' as const,
      poles: [{ x: 0, y: 0 }, { x: 5, y: 10 }, { x: 10, y: 0 }],
      knots: [0, 0, 0, 1, 1, 1], degree: 2,
    }
    const result = externalToPolyline(ext, 10)
    expect(result.polyline.length).toBeGreaterThan(0)
    // Start point should be near the first pole.
    expect(result.polyline[0]![0]).toBeCloseTo(0, 4)
    expect(result.polyline[0]![1]).toBeCloseTo(0, 4)
  })
})

describe('externalToPolylines', () => {
  it('converts a list of external geometries', () => {
    const exts = [
      { geoId: -3, kind: 'line' as const, x1: 0, y1: 0, x2: 10, y2: 0 },
      { geoId: -4, kind: 'point' as const, x: 5, y: 5 },
    ]
    const results = externalToPolylines(exts)
    expect(results).toHaveLength(2)
    expect(results[0]!.geoId).toBe(-3)
    expect(results[1]!.geoId).toBe(-4)
  })
})

describe('fromSketchGeom', () => {
  it('converts a line geom to external geometry', () => {
    const g: SketchGeom = { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 5 }
    const ext = fromSketchGeom(g, -3)
    expect(ext).toBeDefined()
    expect(ext!.kind).toBe('line')
    expect(ext!.geoId).toBe(-3)
  })

  it('converts a circle geom', () => {
    const g: SketchGeom = { kind: 'circle', cx: 5, cy: 5, r: 3 }
    const ext = fromSketchGeom(g, -5)
    expect(ext).toBeDefined()
    expect(ext!.kind).toBe('circle')
  })

  it('converts an arc geom', () => {
    const g: SketchGeom = { kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI }
    const ext = fromSketchGeom(g, -6)
    expect(ext).toBeDefined()
    expect(ext!.kind).toBe('arc')
  })

  it('converts a point geom', () => {
    const g: SketchGeom = { kind: 'point', x: 3, y: 7 }
    const ext = fromSketchGeom(g, -7)
    expect(ext).toBeDefined()
    expect(ext!.kind).toBe('point')
  })

  it('converts an ellipse geom', () => {
    const g: SketchGeom = { kind: 'ellipse', cx: 0, cy: 0, rx: 5, ry: 3, angle: 0.5 }
    const ext = fromSketchGeom(g, -8)
    expect(ext).toBeDefined()
    expect(ext!.kind).toBe('ellipse')
  })

  it('converts a bspline geom', () => {
    const g: SketchGeom = {
      kind: 'bspline',
      poles: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }],
      knots: [0, 0, 0, 1, 1, 1], degree: 2,
    }
    const ext = fromSketchGeom(g, -9)
    expect(ext).toBeDefined()
    expect(ext!.kind).toBe('bspline')
  })
})

describe('makeExternalGeoms', () => {
  it('creates external geoms from a list of sketch geoms with sequential geoIds', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'circle', cx: 5, cy: 5, r: 3 },
      { kind: 'point', x: 20, y: 20 },
    ]
    const result = makeExternalGeoms(geoms)
    expect(result.geometries).toHaveLength(3)
    expect(result.geometries[0]!.geoId).toBe(-3)
    expect(result.geometries[1]!.geoId).toBe(-4)
    expect(result.geometries[2]!.geoId).toBe(-5)
    expect(result.nextGeoId).toBe(-6)
  })

  it('uses custom start geoId', () => {
    const geoms: SketchGeom[] = [{ kind: 'point', x: 0, y: 0 }]
    const result = makeExternalGeoms(geoms, -10)
    expect(result.geometries[0]!.geoId).toBe(-10)
    expect(result.nextGeoId).toBe(-11)
  })
})
