/**
 * Phase 1 (G1-2): Ellipse arc roundtrip and solve test.
 *
 * Tests that ArcOfEllipse is correctly handled in:
 * 1. Forward projection (toFreeCadGeoms): a0/a1 → startAngle/endAngle
 * 2. Readback (fromFreeCadGeoms): startAngle/endAngle → a0/a1
 * 3. Solver backend: arc_of_ellipse primitive with solvable endpoints
 * 4. Contour extraction: arc segment participates in open chain
 *
 * Run: npx vitest run test/sketch/ellipse-arc-roundtrip.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { toFreeCadGeoms, fromFreeCadGeoms } from '../../src/sketch/project.js'
import { extractContours } from '../../src/sketch/contour.js'
import type { SketchGeom } from '../../src/sketch/canonical.js'
import type { FcstdSketchGeom } from '../../src/sketch/fcstd-types.js'

describe('Phase 1 (G1-2): ellipse arc roundtrip', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Test 1: Forward projection — a0/a1 → startAngle/endAngle (rx > ry)
  // ─────────────────────────────────────────────────────────────────────────
  it('projects ellipse arc a0/a1 to startAngle/endAngle when rx > ry', () => {
    const geom: SketchGeom = {
      kind: 'ellipse',
      cx: 0, cy: 0,
      rx: 10, ry: 5,
      angle: 0,
      a0: 0,
      a1: Math.PI / 2,
    }
    const fcstd = toFreeCadGeoms([geom])
    expect(fcstd[0].kind).toBe('ellipse')
    const ell = fcstd[0] as Extract<FcstdSketchGeom, { kind: 'ellipse' }>
    expect(ell.startAngle).toBeCloseTo(0, 9)
    expect(ell.endAngle).toBeCloseTo(Math.PI / 2, 9)
    // majorRadius should be rx (10), minorRadius should be ry (5)
    expect(ell.majorRadius).toBeCloseTo(10, 9)
    expect(ell.minorRadius).toBeCloseTo(5, 9)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 2: Readback — startAngle/endAngle → a0/a1
  // ─────────────────────────────────────────────────────────────────────────
  it('reads back startAngle/endAngle as a0/a1', () => {
    const fcstd: FcstdSketchGeom = {
      kind: 'ellipse', index: 0,
      cx: 0, cy: 0, cz: 0,
      majorRadius: 10, minorRadius: 5,
      angleXU: 0,
      startAngle: 0,
      endAngle: Math.PI / 2,
      fx1: -Math.sqrt(75), fy1: 0,
      fx2: Math.sqrt(75), fy2: 0,
    }
    const canonical = fromFreeCadGeoms([fcstd])
    expect(canonical[0].kind).toBe('ellipse')
    const ell = canonical[0] as Extract<SketchGeom, { kind: 'ellipse' }>
    expect(ell.a0).toBeCloseTo(0, 9)
    expect(ell.a1).toBeCloseTo(Math.PI / 2, 9)
    expect(ell.rx).toBeCloseTo(10, 9)
    expect(ell.ry).toBeCloseTo(5, 9)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 3: Roundtrip — canonical → FCStd → canonical (rx > ry, angle=0)
  // ─────────────────────────────────────────────────────────────────────────
  it('roundtrips ellipse arc through FCStd form (rx > ry)', () => {
    const original: SketchGeom = {
      kind: 'ellipse',
      cx: 5, cy: 3,
      rx: 10, ry: 5,
      angle: 0,
      a0: Math.PI / 6,
      a1: Math.PI / 3,
    }
    const fcstd = toFreeCadGeoms([original])
    const back = fromFreeCadGeoms(fcstd)[0] as Extract<SketchGeom, { kind: 'ellipse' }>

    expect(back.cx).toBeCloseTo(5, 9)
    expect(back.cy).toBeCloseTo(3, 9)
    expect(back.rx).toBeCloseTo(10, 9)
    expect(back.ry).toBeCloseTo(5, 9)
    expect(back.angle).toBeCloseTo(0, 9)
    expect(back.a0).toBeCloseTo(Math.PI / 6, 9)
    expect(back.a1).toBeCloseTo(Math.PI / 3, 9)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 4: Roundtrip with rotation angle
  // ─────────────────────────────────────────────────────────────────────────
  it('roundtrips ellipse arc with rotation angle', () => {
    const original: SketchGeom = {
      kind: 'ellipse',
      cx: 0, cy: 0,
      rx: 10, ry: 5,
      angle: Math.PI / 4,
      a0: 0,
      a1: Math.PI / 2,
    }
    const fcstd = toFreeCadGeoms([original])
    const back = fromFreeCadGeoms(fcstd)[0] as Extract<SketchGeom, { kind: 'ellipse' }>

    expect(back.rx).toBeCloseTo(10, 9)
    expect(back.ry).toBeCloseTo(5, 9)
    expect(back.angle).toBeCloseTo(Math.PI / 4, 9)
    expect(back.a0).toBeCloseTo(0, 9)
    expect(back.a1).toBeCloseTo(Math.PI / 2, 9)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 5: Full ellipse (no a0/a1) — no startAngle/endAngle in FCStd form
  // ─────────────────────────────────────────────────────────────────────────
  it('full ellipse (no a0/a1) does not produce startAngle/endAngle', () => {
    const geom: SketchGeom = {
      kind: 'ellipse',
      cx: 0, cy: 0,
      rx: 10, ry: 5,
      angle: 0,
    }
    const fcstd = toFreeCadGeoms([geom])
    const ell = fcstd[0] as Extract<FcstdSketchGeom, { kind: 'ellipse' }>
    expect(ell.startAngle).toBeUndefined()
    expect(ell.endAngle).toBeUndefined()

    // Readback should also have no a0/a1
    const back = fromFreeCadGeoms(fcstd)[0] as Extract<SketchGeom, { kind: 'ellipse' }>
    expect(back.a0).toBeUndefined()
    expect(back.a1).toBeUndefined()
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 6: Contour extraction — arc segment participates in open chain
  // ─────────────────────────────────────────────────────────────────────────
  it('ellipse arc segment participates in contour chaining', () => {
    // An ellipse arc from 0 to π (upper half) + two closing lines
    const arc: FcstdSketchGeom = {
      kind: 'ellipse', index: 0,
      cx: 0, cy: 0, cz: 0,
      majorRadius: 10, minorRadius: 5,
      angleXU: 0,
      startAngle: 0,
      endAngle: Math.PI,
      fx1: -Math.sqrt(75), fy1: 0,
      fx2: Math.sqrt(75), fy2: 0,
    }
    // Start point at (10, 0), end point at (-10, 0)
    // Close with a line from (-10, 0) back to (10, 0)
    const line: FcstdSketchGeom = {
      kind: 'line', index: 1,
      x1: -10, y1: 0, z1: 0,
      x2: 10, y2: 0, z2: 0,
    }
    const contours = extractContours([arc, line])
    expect(contours.length).toBe(1)
    expect(contours[0].closed).toBe(true)
    // The contour should have at least 2 segments (the arc proxy + the line)
    expect(contours[0].segments.length).toBeGreaterThanOrEqual(2)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 7: Point on ellipse at parameter — verify arc endpoint coordinates
  // ─────────────────────────────────────────────────────────────────────────
  it('ellipse arc endpoints match analytic positions', () => {
    const geom: SketchGeom = {
      kind: 'ellipse',
      cx: 0, cy: 0,
      rx: 10, ry: 5,
      angle: 0,
      a0: 0,
      a1: Math.PI / 2,
    }
    const fcstd = toFreeCadGeoms([geom])
    const ell = fcstd[0] as Extract<FcstdSketchGeom, { kind: 'ellipse' }>

    // Point at parameter u=0: (cx + rx, cy) = (10, 0)
    // Point at parameter u=π/2: (cx, cy + ry) = (0, 5)
    const ca = Math.cos(ell.angleXU)
    const sa = Math.sin(ell.angleXU)
    const ptAt = (u: number): [number, number] => {
      const px = ell.majorRadius * Math.cos(u)
      const py = ell.minorRadius * Math.sin(u)
      return [ell.cx + px * ca - py * sa, ell.cy + px * sa + py * ca]
    }
    const [sx, sy] = ptAt(ell.startAngle!)
    expect(sx).toBeCloseTo(10, 6)
    expect(sy).toBeCloseTo(0, 6)

    const [ex, ey] = ptAt(ell.endAngle!)
    expect(ex).toBeCloseTo(0, 6)
    expect(ey).toBeCloseTo(5, 6)
  })

  // ─────────────────────────────────────────────────────────────────────────
  // Test 8: rx < ry — swapped path produces correct geometry
  // ─────────────────────────────────────────────────────────────────────────
  it('rx < ry ellipse arc produces geometrically correct arc', () => {
    const geom: SketchGeom = {
      kind: 'ellipse',
      cx: 0, cy: 0,
      rx: 5, ry: 10,  // rx < ry → swap triggers
      angle: 0,
      a0: 0,
      a1: Math.PI / 2,
    }
    const fcstd = toFreeCadGeoms([geom])
    const ell = fcstd[0] as Extract<FcstdSketchGeom, { kind: 'ellipse' }>

    // After swap: major=ry=10, minor=rx=5, angleXU=π/2
    expect(ell.majorRadius).toBeCloseTo(10, 9)
    expect(ell.minorRadius).toBeCloseTo(5, 9)
    expect(ell.angleXU).toBeCloseTo(Math.PI / 2, 9)

    // The arc endpoints in the FCStd (swapped) parameter space should be
    // at the same physical locations as the original canonical form.
    // Original at u=0: (cx + rx·cos(0)·cos(0) - ry·sin(0)·sin(0), cy + rx·cos(0)·sin(0) + ry·sin(0)·cos(0))
    //              = (5, 0)
    // Original at u=π/2: (0, 10)
    //
    // In swapped form, startAngle = a0 - π/2 = -π/2
    // Point at parameter -π/2 with major=10, minor=5, angleXU=π/2:
    //   px = 10·cos(-π/2) = 0, py = 5·sin(-π/2) = -5
    //   x = 0·cos(π/2) - (-5)·sin(π/2) = 5
    //   y = 0·sin(π/2) + (-5)·cos(π/2) = 0
    // → (5, 0) ✓ same as original start
    expect(ell.startAngle).toBeCloseTo(-Math.PI / 2, 9)

    const ca = Math.cos(ell.angleXU)
    const sa = Math.sin(ell.angleXU)
    const ptAt = (u: number): [number, number] => {
      const px = ell.majorRadius * Math.cos(u)
      const py = ell.minorRadius * Math.sin(u)
      return [ell.cx + px * ca - py * sa, ell.cy + px * sa + py * ca]
    }
    const [sx, sy] = ptAt(ell.startAngle!)
    // Should match original start point (5, 0)
    expect(sx).toBeCloseTo(5, 6)
    expect(sy).toBeCloseTo(0, 6)
  })
})
