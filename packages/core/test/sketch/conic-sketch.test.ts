/**
 * Phase 5 (G1-1): Conic sketch — hyperbola & parabola roundtrip, solve, contour.
 *
 * Tests that hyperbola and parabola canonical geometry correctly:
 * 1. Project (toFreeCadGeoms) — canonical → FCStd form
 * 2. Read back (fromFreeCadGeoms) — FCStd → canonical
 * 3. Solve through planegcs backend (arc_of_hyperbola / arc_of_parabola)
 * 4. Extract contours with conic arc segments (closed chain with lines)
 * 5. Build 2D curves via adapt.ts → curve2d.ts
 * 6. Shape builder integration
 *
 * Run: npx vitest run test/sketch/conic-sketch.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { toFreeCadGeoms, fromFreeCadGeoms } from '../../src/sketch/project.js'
import { extractContours } from '../../src/sketch/contour.js'
import { solveSketch } from '../../src/sketch/solve.js'
import { createNodePlanegcsSolver } from '../../src/sketch/node.js'
import type { SketchSolver } from '../../src/sketch/solver.js'
import type { SketchGeom } from '../../src/sketch/canonical.js'
import type { FcstdSketchGeom } from '../../src/sketch/fcstd-types.js'
import { profileSegToCurve } from '../../src/geometry2d/adapt.js'
import { evaluateCurve2d } from '../../src/geometry2d/curve2d.js'
import { expandShapes } from '../../src/sketch/shapes.js'
import type { ContourSeg } from '../../src/sketch/contour.js'

let solver: SketchSolver
beforeAll(async () => {
  solver = await createNodePlanegcsSolver()
})

describe('Phase 5 (G1-1): hyperbola projection roundtrip', () => {
  it('projects canonical hyperbola to FCStd form with correct foci', () => {
    const geom: SketchGeom = {
      kind: 'hyperbola',
      cx: 5, cy: 3,
      major: 4, minor: 3,
      angle: 0,
      u0: -0.5, u1: 0.5,
    }
    const fcstd = toFreeCadGeoms([geom])
    expect(fcstd[0].kind).toBe('hyperbola')
    const hb = fcstd[0] as Extract<FcstdSketchGeom, { kind: 'hyperbola' }>
    expect(hb.cx).toBeCloseTo(5, 9)
    expect(hb.cy).toBeCloseTo(3, 9)
    expect(hb.majorRadius).toBeCloseTo(4, 9)
    expect(hb.minorRadius).toBeCloseTo(3, 9)
    expect(hb.startParam).toBeCloseTo(-0.5, 9)
    expect(hb.endParam).toBeCloseTo(0.5, 9)
    // Focal distance: c = √(a² + b²) = √(16 + 9) = 5
    expect(hb.fx1).toBeCloseTo(5 - 5, 9)
    expect(hb.fy1).toBeCloseTo(3, 9)
    expect(hb.fx2).toBeCloseTo(5 + 5, 9)
    expect(hb.fy2).toBeCloseTo(3, 9)
  })

  it('reads back FCStd hyperbola as canonical hyperbola', () => {
    const fcstd: FcstdSketchGeom = {
      kind: 'hyperbola', index: 0,
      cx: 0, cy: 0, cz: 0,
      majorRadius: 4, minorRadius: 3,
      angleXU: Math.PI / 4,
      startParam: -1, endParam: 1,
      fx1: 0, fy1: 0, fx2: 0, fy2: 0,
    }
    const canonical = fromFreeCadGeoms([fcstd])
    expect(canonical[0].kind).toBe('hyperbola')
    const hb = canonical[0] as Extract<SketchGeom, { kind: 'hyperbola' }>
    expect(hb.cx).toBeCloseTo(0, 9)
    expect(hb.cy).toBeCloseTo(0, 9)
    expect(hb.major).toBeCloseTo(4, 9)
    expect(hb.minor).toBeCloseTo(3, 9)
    expect(hb.angle).toBeCloseTo(Math.PI / 4, 9)
    expect(hb.u0).toBeCloseTo(-1, 9)
    expect(hb.u1).toBeCloseTo(1, 9)
  })

  it('roundtrips hyperbola with rotation angle', () => {
    const original: SketchGeom = {
      kind: 'hyperbola',
      cx: 2, cy: -1,
      major: 5, minor: 2,
      angle: Math.PI / 6,
      u0: -0.8, u1: 0.8,
    }
    const fcstd = toFreeCadGeoms([original])
    const back = fromFreeCadGeoms(fcstd)[0] as Extract<SketchGeom, { kind: 'hyperbola' }>
    expect(back.cx).toBeCloseTo(2, 9)
    expect(back.cy).toBeCloseTo(-1, 9)
    expect(back.major).toBeCloseTo(5, 9)
    expect(back.minor).toBeCloseTo(2, 9)
    expect(back.angle).toBeCloseTo(Math.PI / 6, 9)
    expect(back.u0).toBeCloseTo(-0.8, 9)
    expect(back.u1).toBeCloseTo(0.8, 9)
  })
})

describe('Phase 5 (G1-1): parabola projection roundtrip', () => {
  it('projects canonical parabola to FCStd form with correct focus', () => {
    const geom: SketchGeom = {
      kind: 'parabola',
      vx: 1, vy: 2,
      angle: 0,
      focal: 3,
      u0: -2, u1: 2,
    }
    const fcstd = toFreeCadGeoms([geom])
    expect(fcstd[0].kind).toBe('parabola')
    const pb = fcstd[0] as Extract<FcstdSketchGeom, { kind: 'parabola' }>
    expect(pb.vx).toBeCloseTo(1, 9)
    expect(pb.vy).toBeCloseTo(2, 9)
    expect(pb.focal).toBeCloseTo(3, 9)
    expect(pb.startParam).toBeCloseTo(-2, 9)
    expect(pb.endParam).toBeCloseTo(2, 9)
    expect(pb.fx).toBeCloseTo(1 + 2 * 3, 9)
    expect(pb.fy).toBeCloseTo(2, 9)
  })

  it('reads back FCStd parabola as canonical parabola', () => {
    const fcstd: FcstdSketchGeom = {
      kind: 'parabola', index: 0,
      vx: 0, vy: 0, vz: 0,
      angleXU: Math.PI / 2,
      focal: 5,
      startParam: -1, endParam: 1,
      fx: 0, fy: 10,
    }
    const canonical = fromFreeCadGeoms([fcstd])
    expect(canonical[0].kind).toBe('parabola')
    const pb = canonical[0] as Extract<SketchGeom, { kind: 'parabola' }>
    expect(pb.vx).toBeCloseTo(0, 9)
    expect(pb.vy).toBeCloseTo(0, 9)
    expect(pb.focal).toBeCloseTo(5, 9)
    expect(pb.angle).toBeCloseTo(Math.PI / 2, 9)
    expect(pb.u0).toBeCloseTo(-1, 9)
    expect(pb.u1).toBeCloseTo(1, 9)
  })

  it('roundtrips parabola with rotation angle', () => {
    const original: SketchGeom = {
      kind: 'parabola',
      vx: -2, vy: 3,
      angle: Math.PI / 3,
      focal: 4,
      u0: -1.5, u1: 1.5,
    }
    const fcstd = toFreeCadGeoms([original])
    const back = fromFreeCadGeoms(fcstd)[0] as Extract<SketchGeom, { kind: 'parabola' }>
    expect(back.vx).toBeCloseTo(-2, 9)
    expect(back.vy).toBeCloseTo(3, 9)
    expect(back.focal).toBeCloseTo(4, 9)
    expect(back.angle).toBeCloseTo(Math.PI / 3, 9)
    expect(back.u0).toBeCloseTo(-1.5, 9)
    expect(back.u1).toBeCloseTo(1.5, 9)
  })
})

describe('Phase 5 (G1-1): conic arc solves through planegcs', () => {
  it('solves hyperbola arc with fixed center', async () => {
    const geoms = [
      { tag: 'H', kind: 'hyperbola' as const, cx: 0, cy: 0, major: 4, minor: 3, angle: 0, u0: -0.5, u1: 0.5 },
    ]
    const constraints = [
      { kind: 'fixed' as const, of: { tag: 'H', at: 'center' as const } },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    const hb = out.geoms[0] as Extract<SketchGeom, { kind: 'hyperbola' }>
    expect(hb.cx).toBeCloseTo(0, 6)
    expect(hb.cy).toBeCloseTo(0, 6)
    expect(hb.major).toBeCloseTo(4, 6)
    expect(hb.minor).toBeCloseTo(3, 6)
  })

  it('solves parabola arc with fixed vertex', async () => {
    const geoms = [
      { tag: 'Pb', kind: 'parabola' as const, vx: 0, vy: 0, angle: 0, focal: 3, u0: -2, u1: 2 },
    ]
    const constraints = [
      { kind: 'fixed' as const, of: { tag: 'Pb', at: 'start' as const } },
    ]
    const out = await solveSketch(geoms, constraints, { solver })
    expect(out.converged, `reason: ${out.reason}`).toBe(true)
    const pb = out.geoms[0] as Extract<SketchGeom, { kind: 'parabola' }>
    expect(pb.vx).toBeCloseTo(0, 6)
    expect(pb.vy).toBeCloseTo(0, 6)
    expect(pb.focal).toBeCloseTo(3, 6)
  })

  it('radius constraint does not apply to conics (no r field)', () => {
    const hb: SketchGeom = {
      kind: 'hyperbola', cx: 0, cy: 0, major: 4, minor: 3, angle: 0, u0: -1, u1: 1,
    }
    expect('r' in hb).toBe(false)
    expect('radius' in hb).toBe(false)

    const pb: SketchGeom = {
      kind: 'parabola', vx: 0, vy: 0, angle: 0, focal: 3, u0: -1, u1: 1,
    }
    expect('r' in pb).toBe(false)
    expect('radius' in pb).toBe(false)
  })
})

describe('Phase 5 (G1-1): conic contour extraction', () => {
  it('hyperbola arc + closing line form a closed contour', () => {
    // Hyperbola at origin, major=4, minor=3, u0=-0.5, u1=0.5
    // Point at u: x = 4·cosh(u), y = 3·sinh(u)
    const sX = 4 * Math.cosh(-0.5)
    const sY = 3 * Math.sinh(-0.5)
    const eX = 4 * Math.cosh(0.5)
    const eY = 3 * Math.sinh(0.5)
    const geoms: FcstdSketchGeom[] = [
      {
        kind: 'hyperbola', index: 0,
        cx: 0, cy: 0, cz: 0,
        majorRadius: 4, minorRadius: 3,
        angleXU: 0,
        startParam: -0.5, endParam: 0.5,
        fx1: -5, fy1: 0, fx2: 5, fy2: 0,
      },
      { kind: 'line', index: 1, x1: eX, y1: eY, z1: 0, x2: sX, y2: sY, z2: 0 },
    ]
    const contours = extractContours(geoms)
    expect(contours.length).toBeGreaterThanOrEqual(1)
    const closed = contours.find(c => c.closed)
    expect(closed, 'expected a closed contour from hyperbola + line').toBeDefined()
    expect(closed!.segments.length).toBe(2)
    // First segment should be the hyperbola
    const seg0 = closed!.segments[0] as ContourSeg
    expect(seg0.kind === 'hyperbola' || seg0.kind === 'line').toBe(true)
    const hbSeg = (seg0.kind === 'hyperbola' ? seg0 : closed!.segments[1]) as ContourSeg
    if (hbSeg.kind === 'hyperbola') {
      expect(hbSeg.cx).toBeCloseTo(0, 9)
      expect(hbSeg.cy).toBeCloseTo(0, 9)
      expect(hbSeg.majorRadius).toBeCloseTo(4, 9)
      expect(hbSeg.minorRadius).toBeCloseTo(3, 9)
    }
  })

  it('parabola arc + closing line form a closed contour', () => {
    // Parabola at origin, focal=3, u0=-2, u1=2
    // Point at u: x = u²/(4f), y = u
    const sX = (2 * 2) / (4 * 3) // u=-2: x = 4/12, y = -2
    const sY = -2
    const eX = (2 * 2) / (4 * 3) // u= 2: x = 4/12, y = 2
    const eY = 2
    const geoms: FcstdSketchGeom[] = [
      {
        kind: 'parabola', index: 0,
        vx: 0, vy: 0, vz: 0,
        angleXU: 0,
        focal: 3,
        startParam: -2, endParam: 2,
        fx: 6, fy: 0,
      },
      { kind: 'line', index: 1, x1: eX, y1: eY, z1: 0, x2: sX, y2: sY, z2: 0 },
    ]
    const contours = extractContours(geoms)
    expect(contours.length).toBeGreaterThanOrEqual(1)
    const closed = contours.find(c => c.closed)
    expect(closed, 'expected a closed contour from parabola + line').toBeDefined()
    expect(closed!.segments.length).toBe(2)
  })
})

describe('Phase 5 (G1-1): conic 2D curve evaluation', () => {
  it('builds and evaluates a hyperbola 2D curve from profile segment', () => {
    const seg = {
      kind: 'hyperbola' as const,
      cx: 0, cy: 0,
      majorRadius: 4, minorRadius: 3,
      angleXU: 0,
      startParam: -0.5, endParam: 0.5,
    }
    const curve = profileSegToCurve(seg)
    expect(curve).toBeDefined()
    // profileSegToCurve returns a trimmed curve; t∈[0,1] maps to [startParam, endParam].
    // At t=0.5, the mapped param u = startParam + 0.5*(endParam-startParam) = 0.
    // At u=0: point should be (major·cosh(0), minor·sinh(0)) = (4, 0).
    const pt = evaluateCurve2d(curve, 0.5)
    expect(pt[0]).toBeCloseTo(4, 6)
    expect(pt[1]).toBeCloseTo(0, 6)
  })

  it('builds and evaluates a parabola 2D curve from profile segment', () => {
    const seg = {
      kind: 'parabola' as const,
      vx: 0, vy: 0,
      angleXU: 0,
      focal: 3,
      startParam: -2, endParam: 2,
    }
    const curve = profileSegToCurve(seg)
    expect(curve).toBeDefined()
    // Trimmed curve: t∈[0,1] maps to [startParam, endParam].
    // At t=0.5, mapped param u = -2 + 0.5*(2-(-2)) = 0.
    // At u=0: point should be vertex (0, 0).
    const pt = evaluateCurve2d(curve, 0.5)
    expect(pt[0]).toBeCloseTo(0, 6)
    expect(pt[1]).toBeCloseTo(0, 6)
  })

  it('hyperbola 2D curve endpoints match expected parametric points', () => {
    const u0 = -0.5, u1 = 0.5
    const seg = {
      kind: 'hyperbola' as const,
      cx: 2, cy: 1,
      majorRadius: 5, minorRadius: 2,
      angleXU: Math.PI / 4,
      startParam: u0, endParam: u1,
    }
    const curve = profileSegToCurve(seg)
    expect(curve).toBeDefined()
    // Trimmed curve: t=0 → u=startParam, t=1 → u=endParam.
    const startPt = evaluateCurve2d(curve, 0)
    const endPt = evaluateCurve2d(curve, 1)
    const ca = Math.cos(Math.PI / 4), sa = Math.sin(Math.PI / 4)
    const expectedStartX = 2 + 5 * Math.cosh(u0) * ca - 2 * Math.sinh(u0) * sa
    const expectedStartY = 1 + 5 * Math.cosh(u0) * sa + 2 * Math.sinh(u0) * ca
    const expectedEndX = 2 + 5 * Math.cosh(u1) * ca - 2 * Math.sinh(u1) * sa
    const expectedEndY = 1 + 5 * Math.cosh(u1) * sa + 2 * Math.sinh(u1) * ca
    expect(startPt[0]).toBeCloseTo(expectedStartX, 6)
    expect(startPt[1]).toBeCloseTo(expectedStartY, 6)
    expect(endPt[0]).toBeCloseTo(expectedEndX, 6)
    expect(endPt[1]).toBeCloseTo(expectedEndY, 6)
  })
})

describe('Phase 5 (G1-1): conic shape builder integration', () => {
  it('hyperbola shape expands to a single canonical hyperbola geom', () => {
    const result = expandShapes([{ kind: 'hyperbola', cx: 0, cy: 0, major: 4, minor: 3, u0: -1, u1: 1 }])
    expect(result.geoms.length).toBe(1)
    expect(result.geoms[0].kind).toBe('hyperbola')
    const hb = result.geoms[0] as Extract<SketchGeom, { kind: 'hyperbola' }>
    expect(hb.cx).toBe(0)
    expect(hb.cy).toBe(0)
    expect(hb.major).toBe(4)
    expect(hb.minor).toBe(3)
    expect(hb.u0).toBe(-1)
    expect(hb.u1).toBe(1)
  })

  it('parabola shape expands to a single canonical parabola geom', () => {
    const result = expandShapes([{ kind: 'parabola', vx: 1, vy: 1, focal: 5, u0: -2, u1: 2 }])
    expect(result.geoms.length).toBe(1)
    expect(result.geoms[0].kind).toBe('parabola')
    const pb = result.geoms[0] as Extract<SketchGeom, { kind: 'parabola' }>
    expect(pb.vx).toBe(1)
    expect(pb.vy).toBe(1)
    expect(pb.focal).toBe(5)
    expect(pb.u0).toBe(-2)
    expect(pb.u1).toBe(2)
  })

  it('hyperbola and parabola are recognized as shape kinds', async () => {
    const { SHAPE_FIELDS } = await import('../../src/sketch/shapes.js')
    expect(SHAPE_FIELDS).toHaveProperty('hyperbola')
    expect(SHAPE_FIELDS).toHaveProperty('parabola')
  })
})
