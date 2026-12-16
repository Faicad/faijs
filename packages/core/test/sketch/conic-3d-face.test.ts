/**
 * @vitest-environment node
 *
 * Phase 5 (G1-1) end-to-end: verify that `makeHyperbolaArc` and
 * `makeParabolaArc` (occt-wasm 5.28+) produce real 3D edges whose
 * `curveType()` reads back as `'hyperbola'` / `'parabola'`, and that
 * these edges can participate in wire → face construction.
 *
 * Plan: docs/plans/2026-12-16-sketch-conic-bspline-status-and-next.md §3.1 A
 *
 * Test groups:
 * 1. Hyperbola edge construction + curveType readback
 * 2. Parabola edge construction + curveType readback
 * 3. Wire → Face construction with conic edges
 * 4. Analytic point sampling vs mathematical definitions
 * 5. 3D placement on non-XY planes
 * 6. Error semantics (non-positive radius / focal, bad param range)
 * 7. xDir optional parameter orientation
 * 8. Analytic conic edges are NOT NURBS (getNurbsCurveData throws)
 *
 * Run: npx vitest run test/sketch/conic-3d-face.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { initOcctWasm, getOcctKernel } from '@faicad/faijs/occt-kernel/occtKernel'
import type { Vec3 } from 'occt-wasm'

// ── Helpers ──────────────────────────────────────────────────────────────

/** Cross product of two Vec3 */
function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  }
}

/** Add two Vec3 */
function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }
}

/** Scale a Vec3 by a scalar */
function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s }
}

/** Normalize a Vec3 */
function normalize(a: Vec3): Vec3 {
  const len = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z)
  if (len < 1e-15) return { x: 0, y: 0, z: 0 }
  return scale(a, 1 / len)
}

/**
 * Analytic hyperbola point: P(u) = C + (a · cosh u) · X + (b · sinh u) · Y
 * where X = xDir (unit), Y = normal × X (unit), a = majorR, b = minorR
 */
function hyperbolaPoint(center: Vec3, normal: Vec3, majorR: number, minorR: number, xDir: Vec3, u: number): Vec3 {
  const coshU = Math.cosh(u)
  const sinhU = Math.sinh(u)
  const yDir = normalize(cross(normal, xDir))
  return add(add(center, scale(xDir, majorR * coshU)), scale(yDir, minorR * sinhU))
}

/**
 * Analytic parabola point: P(u) = V + (u² / (4f)) · xDir + u · (normal × xDir)
 *
 * GOTCHA: The focal axis is `xDir` (not `normal`). `normal` is the plane
 * normal; the parabola's symmetry axis lies along `xDir` within the plane.
 * The perpendicular (tangent at vertex) is `normal × xDir`.
 *
 * This matches OCCT's `gp_Parab` construction where X-direction is the
 * focal axis and Y-direction (= normal × X) is the tangent at the vertex.
 */
function parabolaPoint(vertex: Vec3, normal: Vec3, focal: number, xDir: Vec3, u: number): Vec3 {
  const uSqOver4f = (u * u) / (4 * focal)
  const perp = normalize(cross(normal, xDir))
  return add(add(vertex, scale(xDir, uSqOver4f)), scale(perp, u))
}

// ── Tests ────────────────────────────────────────────────────────────────

describe('Phase 5 (G1-1): conic 3D edge construction + face building', () => {
  let kernel: ReturnType<typeof getOcctKernel>

  beforeAll(async () => {
    await initOcctWasm()
    kernel = getOcctKernel()
  }, 120000)

  // ── Group 1: Hyperbola edge construction + curveType ─────────────────

  it('1a. makeHyperbolaArc produces a non-null edge', () => {
    const center: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const edge = kernel.makeHyperbolaArc(center, normal, 10, 6, -1, 1)
    expect(edge).toBeDefined()
    expect(kernel.isNull(edge)).toBe(false)
  })

  it('1b. curveType of makeHyperbolaArc edge is "hyperbola"', () => {
    const center: Vec3 = { x: 5, y: 3, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const edge = kernel.makeHyperbolaArc(center, normal, 10, 6, -0.5, 0.5)
    const kind = kernel.curveType(edge)
    expect(kind).toBe('hyperbola')
  })

  it('1c. curveParameters preserve the input param range', () => {
    const startParam = -1.2
    const endParam = 1.8
    const edge = kernel.makeHyperbolaArc(
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      8, 5, startParam, endParam,
    )
    const params = kernel.curveParameters(edge)
    expect(params.first).toBeCloseTo(startParam, 6)
    expect(params.last).toBeCloseTo(endParam, 6)
  })

  // ── Group 2: Parabola edge construction + curveType ──────────────────

  it('2a. makeParabolaArc produces a non-null edge', () => {
    const vertex: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const edge = kernel.makeParabolaArc(vertex, normal, 4, -2, 2)
    expect(edge).toBeDefined()
    expect(kernel.isNull(edge)).toBe(false)
  })

  it('2b. curveType of makeParabolaArc edge is "parabola"', () => {
    const vertex: Vec3 = { x: 2, y: 1, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const edge = kernel.makeParabolaArc(vertex, normal, 4, -1, 1)
    const kind = kernel.curveType(edge)
    expect(kind).toBe('parabola')
  })

  it('2c. curveParameters preserve the input param range for parabola', () => {
    const startParam = -3
    const endParam = 5
    const edge = kernel.makeParabolaArc(
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      4, startParam, endParam,
    )
    const params = kernel.curveParameters(edge)
    expect(params.first).toBeCloseTo(startParam, 6)
    expect(params.last).toBeCloseTo(endParam, 6)
  })

  // ── Group 3: Wire → Face construction with conic edges ──────────────
  //
  // A single conic arc from p1 to p2 plus a line from p2 back to p1
  // forms a closed wire → face.

  it('3a. hyperbola arc + closing line → wire → face (isFace true)', () => {
    const center: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const majorR = 10
    const minorR = 6
    const startParam = -0.8
    const endParam = 0.8

    const conicEdge = kernel.makeHyperbolaArc(center, normal, majorR, minorR, startParam, endParam)

    // Get the start and end points of the conic edge
    const startPt = kernel.curvePointAtParam(conicEdge, startParam)
    const endPt = kernel.curvePointAtParam(conicEdge, endParam)

    // Build a closing line edge
    const lineEdge = kernel.makeLineEdge(endPt, startPt)

    // Wire + face
    const wire = kernel.makeWire([conicEdge, lineEdge])
    expect(kernel.isNull(wire)).toBe(false)

    const face = kernel.makeFace(wire)
    expect(kernel.isNull(face)).toBe(false)
    expect(kernel.isFace(face)).toBe(true)
  })

  it('3b. parabola arc + closing line → wire → face (isFace true)', () => {
    const vertex: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const focal = 4
    const startParam = -2
    const endParam = 2

    const conicEdge = kernel.makeParabolaArc(vertex, normal, focal, startParam, endParam)

    const startPt = kernel.curvePointAtParam(conicEdge, startParam)
    const endPt = kernel.curvePointAtParam(conicEdge, endParam)

    const lineEdge = kernel.makeLineEdge(endPt, startPt)
    const wire = kernel.makeWire([conicEdge, lineEdge])
    expect(kernel.isNull(wire)).toBe(false)

    const face = kernel.makeFace(wire)
    expect(kernel.isNull(face)).toBe(false)
    expect(kernel.isFace(face)).toBe(true)
  })

  // ── Group 4: Analytic point sampling ─────────────────────────────────

  it('4a. hyperbola edge sampled points match analytic formula P(u) = C + a·cosh(u)·X + b·sinh(u)·Y', () => {
    const center: Vec3 = { x: 5, y: 3, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const majorR = 10
    const minorR = 6
    const xDir: Vec3 = { x: 1, y: 0, z: 0 }

    const edge = kernel.makeHyperbolaArc(center, normal, majorR, minorR, -1, 1)

    // Sample at several parameters
    const testParams = [-1, -0.5, 0, 0.5, 1]
    for (const u of testParams) {
      const kernelPt = kernel.curvePointAtParam(edge, u)
      const analyticPt = hyperbolaPoint(center, normal, majorR, minorR, xDir, u)
      expect(kernelPt.x).toBeCloseTo(analyticPt.x, 5)
      expect(kernelPt.y).toBeCloseTo(analyticPt.y, 5)
      expect(kernelPt.z).toBeCloseTo(analyticPt.z, 5)
    }
  })

  it('4b. parabola edge sampled points match analytic formula P(u) = V + (u²/4f)·xDir + u·(normal×xDir)', () => {
    const vertex: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const focal = 4
    const xDir: Vec3 = { x: 1, y: 0, z: 0 }

    const edge = kernel.makeParabolaArc(vertex, normal, focal, -2, 2)

    const testParams = [-2, -1, 0, 1, 2]
    for (const u of testParams) {
      const kernelPt = kernel.curvePointAtParam(edge, u)
      const analyticPt = parabolaPoint(vertex, normal, focal, xDir, u)
      expect(kernelPt.x).toBeCloseTo(analyticPt.x, 5)
      expect(kernelPt.y).toBeCloseTo(analyticPt.y, 5)
      expect(kernelPt.z).toBeCloseTo(analyticPt.z, 5)
    }
  })

  // ── Group 5: 3D placement (non-XY plane) ─────────────────────────────

  it('5a. hyperbola on a rotated plane (normal = Y, explicit xDir = X) produces correct 3D points', () => {
    // Place the hyperbola on the XZ plane (normal = +Y), major axis along X
    const center: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 1, z: 0 }
    const majorR = 8
    const minorR = 4
    const xDir: Vec3 = { x: 1, y: 0, z: 0 } // major axis along X

    // Explicit xDir — without it the kernel picks a default that may not be X
    const edge = kernel.makeHyperbolaArc(center, normal, majorR, minorR, -0.5, 0.5, xDir)
    const kind = kernel.curveType(edge)
    expect(kind).toBe('hyperbola')

    // The Y component should be 0 (planar to XZ)
    const pt = kernel.curvePointAtParam(edge, 0)
    expect(pt.y).toBeCloseTo(0, 6)
    // At u=0: P = C + a·xDir = (8, 0, 0)
    expect(pt.x).toBeCloseTo(majorR, 5)
    expect(pt.z).toBeCloseTo(0, 6)
  })

  it('5b. parabola on a rotated plane (normal = X, xDir = Y) produces correct 3D points', () => {
    // Place the parabola on the YZ plane (normal = +X), axis along Y
    const vertex: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 1, y: 0, z: 0 }
    const focal = 3
    const xDir: Vec3 = { x: 0, y: 1, z: 0 } // focal axis along Y

    // Explicit xDir — the focal axis is along Y, not the default
    const edge = kernel.makeParabolaArc(vertex, normal, focal, -1, 1, xDir)
    const kind = kernel.curveType(edge)
    expect(kind).toBe('parabola')

    // P(u) = V + (u²/(4f))·xDir + u·(normal × xDir)
    // P(1) = (0,0,0) + (1/12)·Y + 1·(X×Y=Z) = (0, 1/12, 1)
    const pt = kernel.curvePointAtParam(edge, 1)
    expect(pt.x).toBeCloseTo(0, 6)
    expect(pt.y).toBeCloseTo(1 / 12, 5)
    expect(pt.z).toBeCloseTo(1, 5)
  })

  // ── Group 6: Error semantics ─────────────────────────────────────────

  it('6a. makeHyperbolaArc with non-positive major radius throws', () => {
    expect(() => {
      kernel.makeHyperbolaArc(
        { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
        0, 5, -1, 1, // majorR = 0
      )
    }).toThrow()
  })

  it('6b. makeHyperbolaArc with non-positive minor radius throws', () => {
    expect(() => {
      kernel.makeHyperbolaArc(
        { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
        5, -1, -1, 1, // minorR = -1
      )
    }).toThrow()
  })

  it('6c. makeParabolaArc with non-positive focal throws', () => {
    expect(() => {
      kernel.makeParabolaArc(
        { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
        0, -1, 1, // focal = 0
      )
    }).toThrow()
  })

  it('6d. makeHyperbolaArc with startParam ≥ endParam throws', () => {
    expect(() => {
      kernel.makeHyperbolaArc(
        { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
        5, 3, 1, 1, // start == end
      )
    }).toThrow()
  })

  it('6e. makeParabolaArc with startParam ≥ endParam throws', () => {
    expect(() => {
      kernel.makeParabolaArc(
        { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
        4, 2, 1, // start > end
      )
    }).toThrow()
  })

  // ── Group 7: xDir optional parameter ────────────────────────────────

  it('7a. makeHyperbolaArc with explicit xDir produces correct orientation', () => {
    const center: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const xDir: Vec3 = { x: 0, y: 1, z: 0 } // major axis along Y

    const edge = kernel.makeHyperbolaArc(center, normal, 10, 6, 0, 0.5, xDir)
    const kind = kernel.curveType(edge)
    expect(kind).toBe('hyperbola')

    // At u=0: P = C + a·xDir = (0, 10, 0)
    const pt = kernel.curvePointAtParam(edge, 0)
    expect(pt.x).toBeCloseTo(0, 6)
    expect(pt.y).toBeCloseTo(10, 5)
    expect(pt.z).toBeCloseTo(0, 6)
  })

  it('7b. makeParabolaArc with explicit xDir produces correct orientation', () => {
    const vertex: Vec3 = { x: 0, y: 0, z: 0 }
    const normal: Vec3 = { x: 0, y: 0, z: 1 }
    const focal = 4
    const xDir: Vec3 = { x: 0, y: 1, z: 0 } // focal axis along Y

    const edge = kernel.makeParabolaArc(vertex, normal, focal, -1, 1, xDir)
    const kind = kernel.curveType(edge)
    expect(kind).toBe('parabola')

    // P(u) = V + (u²/(4f))·xDir + u·(normal × xDir)
    // P(1) = (0,0,0) + (1/16)·Y + 1·(Z×Y=-X) = (-1, 1/16, 0)
    const pt = kernel.curvePointAtParam(edge, 1)
    expect(pt.x).toBeCloseTo(-1, 5)
    expect(pt.y).toBeCloseTo(1 / 16, 5)
    expect(pt.z).toBeCloseTo(0, 6)
  })

  // ── Group 8: Conic edges are analytic (not NURBS) ───────────────────
  //
  // GOTCHA: `getNurbsCurveData` only works on BSpline or Bezier edges.
  // Analytic conic edges (hyperbola/parabola) have `curveType` = 'hyperbola'/'parabola'
  // but are NOT backed by NURBS data in OCCT — calling `getNurbsCurveData` on them
  // throws `OcctError: edge is not a BSpline or Bezier curve`.
  // To get NURBS data from a conic, first convert via `convertToBSpline`.

  it('8a. getNurbsCurveData throws on analytic hyperbola edge (not BSpline/Bezier)', () => {
    const edge = kernel.makeHyperbolaArc(
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      10, 6, -0.5, 0.5,
    )
    // Analytic conic edges are NOT NURBS — this is expected OCCT behaviour
    expect(() => kernel.getNurbsCurveData(edge)).toThrow(/not a BSpline or Bezier/)
  })

  it('8b. getNurbsCurveData throws on analytic parabola edge (not BSpline/Bezier)', () => {
    const edge = kernel.makeParabolaArc(
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      4, -1, 1,
    )
    expect(() => kernel.getNurbsCurveData(edge)).toThrow(/not a BSpline or Bezier/)
  })

  it('8c. curveLength on conic edges returns a positive finite length', () => {
    const hypEdge = kernel.makeHyperbolaArc(
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      10, 6, -0.5, 0.5,
    )
    const hypLen = kernel.curveLength(hypEdge)
    expect(hypLen).toBeGreaterThan(0)
    expect(Number.isFinite(hypLen)).toBe(true)

    const parEdge = kernel.makeParabolaArc(
      { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
      4, -1, 1,
    )
    const parLen = kernel.curveLength(parEdge)
    expect(parLen).toBeGreaterThan(0)
    expect(Number.isFinite(parLen)).toBe(true)
  })
})
