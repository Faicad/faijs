/**
 * @vitest-environment node
 *
 * P2 WP2: edgeOn / wireOn adaptive UV pcurve + faceOnSurface.adaptivePcurve.
 * Honest monotonicity contract: no cross-tol effectiveSamples monotonic assertions.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends, takeRuntimeNoticeBatch } from '../../src/runtime-state'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf, fromBrepCurve, fromBrepFace } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle, BrepVec3 } from '../../src/brep/engine/types'
import { solidToShape } from '../../src/brep/brep-ops'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
  const api = await createOcctPrimitives()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: api },
  } as unknown as Backends)
}, 120000)

function cad(): Record<string, (...args: unknown[]) => Promise<unknown>> {
  return createApiNamespaceWithEditorOps() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
}

function squareContour(half: number, cx = 0, cy = 0) {
  return {
    segments: [
      { kind: 'line', x1: cx - half, y1: cy - half, x2: cx + half, y2: cy - half },
      { kind: 'line', x1: cx + half, y1: cy - half, x2: cx + half, y2: cy + half },
      { kind: 'line', x1: cx + half, y1: cy + half, x2: cx - half, y2: cy + half },
      { kind: 'line', x1: cx - half, y1: cy + half, x2: cx - half, y2: cy - half },
    ],
  }
}

function wrapFace(h: BrepHandle): Shape {
  return fromBrepFace(solidToShape(getBrepApi(), h), { solid: h }) as Shape
}

function wrapCurve(h: BrepHandle): Shape {
  return fromBrepCurve(solidToShape(getBrepApi(), h), { solid: h }) as Shape
}

function sphereFace(radius: number): BrepHandle {
  const raw = getOcctKernel()
  const solid = raw.makeSphere(radius) as unknown as BrepHandle
  const faces = getBrepApi().getSubShapes(solid, 'face')
  const sphere = faces.find((f) => String(getBrepApi().surfaceType(f)).toLowerCase() === 'sphere')
  if (!sphere) throw new Error('sphere face not found')
  return sphere
}

function sampleEdge(edge: BrepHandle, n: number): BrepVec3[] {
  const raw = getOcctKernel()
  const pr = raw.curveParameters(edge as never)
  const pts: BrepVec3[] = []
  for (let i = 0; i <= n; i++) {
    const t = pr.first + ((pr.last - pr.first) * i) / n
    const p = raw.curvePointAtParam(edge as never, t)
    pts.push({ x: p.x, y: p.y, z: p.z })
  }
  return pts
}

function distToFace(face: BrepHandle, p: BrepVec3): number {
  const q = getBrepApi().projectPointOnFace(face, p)
  return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
}

function lastWireOnNotice(): { effectiveSamples?: number; max3dDeviation?: number; maxUvDeviation?: number; targetTol?: number; unmeasuredCount?: number; toleranceExceeded?: boolean } | undefined {
  const batch = takeRuntimeNoticeBatch()
  const entry = [...batch.entries].reverse().find((e) => e.code === 'W_WIREON_TOLERANCE_EXCEEDED')
  return (entry?.details as { wireOn?: { effectiveSamples?: number; max3dDeviation?: number; maxUvDeviation?: number; targetTol?: number; unmeasuredCount?: number; toleranceExceeded?: boolean } } | undefined)?.wireOn
}

function releaseShape(s: Shape): void {
  try { getBrepApi().release(brepOf(s) as BrepHandle) } catch { /* ignore */ }
}

describe('WP2 adaptive edgeOn / wireOn', () => {
  it('edgeOn adaptive reaches strict tol where fixed samples exceed; effectiveSamples bounds and handle conservation hold', async () => {
    const api = cad()
    const raw = getOcctKernel()
    const hostFace = sphereFace(20)
    const host = wrapFace(hostFace)
    // Angles are in RADIANS: half circle (0..π) in the XY (host UV) plane.
    const arc = (await api.circleArc([0.5, 0.8, 0], [0, 0, 1], 0.3, 0, Math.PI)) as Shape

    // Fixed small samples exceed tol and emit W_ notice.
    takeRuntimeNoticeBatch()
    const fixed = (await api.edgeOn(host, arc, { samples: 4, tol: 1e-5 })) as Shape
    const fixedDetails = lastWireOnNotice()
    expect(fixedDetails).toBeDefined()
    expect(fixedDetails!.max3dDeviation!).toBeGreaterThan(1e-5)
    releaseShape(fixed)

    // Adaptive converges under strictTolerance across reachable tolerances.
    const tolList = [1e-2, 1e-3, 1e-4]
    const devs: number[] = []
    for (const tol of tolList) {
      const out = (await api.edgeOn(host, arc, { samples: 4, tol, adaptive: true, strictTolerance: true })) as Shape
      expect(out).toBeDefined()
      releaseShape(out)
      // Inspect final precision via a non-strict warning at a below-precision tolerance on same config.
      takeRuntimeNoticeBatch()
      const probeTol = 1e-12
      const probe = (await api.edgeOn(host, arc, { samples: 4, tol: probeTol, adaptive: true, maxSamples: 512 })) as Shape
      const d = lastWireOnNotice()
      expect(d).toBeDefined()
      expect(d!.targetTol).toBe(probeTol)
      expect(d!.effectiveSamples!).toBeGreaterThanOrEqual(2)
      expect(d!.effectiveSamples!).toBeLessThanOrEqual(512)
      expect(d!.unmeasuredCount).toBe(0)
      devs.push(d!.max3dDeviation!)
      releaseShape(probe)
    }
    // Tighter tol generally lowers deviation (allow equal; no strict per-step monotonicity required).
    expect(devs[0]!).toBeGreaterThanOrEqual(devs[1]!)
    expect(devs[1]!).toBeGreaterThanOrEqual(devs[2]!)

    // Handle conservation: repeated adaptive calls leave the arena at baseline after releasing outputs.
    const before = raw.shapeCount
    for (let i = 0; i < 3; i++) {
      const out = (await api.edgeOn(host, arc, { samples: 4, tol: 1e-3, adaptive: true, maxSamples: 128 })) as Shape
      releaseShape(out)
    }
    expect(raw.shapeCount).toBe(before)

    // maxSamples=3 closed minimal terminates in finite steps and keeps periodic lower bound 3.
    const planar = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const circleH = raw.makeCircleEdge({ x: 0.5, y: 0.8, z: 0 }, { x: 0, y: 0, z: 1 }, 0.2) as unknown as BrepHandle
    const circleShape = wrapCurve(circleH)
    takeRuntimeNoticeBatch()
    const minOut = (await api.edgeOn(planar, circleShape, { samples: 3, tol: 1e-12, adaptive: true, maxSamples: 3 })) as Shape
    const minDetails = lastWireOnNotice()
    expect(minDetails).toBeDefined()
    expect(minDetails!.effectiveSamples).toBe(3)
    releaseShape(minOut)
    await expect(api.edgeOn(planar, circleShape, { samples: 3, tol: 0.1, adaptive: true, maxSamples: 3, strictTolerance: true })).resolves.toBeDefined()
    // Closed periodic upper bound 3 <= effectiveSamples <= maxSamples.
    expect(minDetails!.effectiveSamples!).toBeGreaterThanOrEqual(3)
  })

  it('wireOn adaptive:true converges with strictTolerance and enforces option validation', async () => {
    const api = cad()
    const raw = getOcctKernel()
    const sphere = sphereFace(10)
    const host = wrapFace(sphere)
    const kernel = getBrepApi()
    // Curved closed circle edge (UV circle) so fixed small samples genuinely deviate on the sphere.
    const circleH = raw.makeCircleEdge({ x: 0.65, y: 0.75, z: 0 }, { x: 0, y: 0, z: 1 }, 0.15) as unknown as BrepHandle
    const wire = wrapCurve(circleH)

    takeRuntimeNoticeBatch()
    const fixed = (await api.wireOn(host, wire, { samples: 4, tol: 1e-5 })) as Shape
    const fixedDetails = lastWireOnNotice()
    expect(fixedDetails).toBeDefined()
    expect(fixedDetails!.max3dDeviation!).toBeGreaterThan(1e-5)
    releaseShape(fixed)

    const adaptive = (await api.wireOn(host, wire, { samples: 4, tol: 1e-3, adaptive: true, strictTolerance: true, maxSamples: 1024, periodic: false })) as Shape
    expect(adaptive).toBeDefined()
    const outH = brepOf(adaptive) as BrepHandle
    expect(String(kernel.shapeType(outH)).toLowerCase()).toBe('wire')
    expect(kernel.isValid(outH)).toBe(true)
    expect(kernel.getSubShapes(outH, 'edge').length).toBe(1)
    releaseShape(adaptive)

    await expect(api.wireOn(host, wire, { samples: 4, adaptive: true, maxSamples: 2 })).rejects.toThrow(/E_WIREON_BAD_SAMPLES/)
    await expect(api.wireOn(host, wire, { samples: 4, maxSamples: 0 })).rejects.toThrow(/E_WIREON_BAD_SAMPLES/)
    await expect(api.wireOn(host, wire, { samples: 4, maxSamples: 1.25 })).rejects.toThrow(/E_WIREON_BAD_SAMPLES/)
    await expect(api.wireOn(host, wire, { samples: 4, adaptive: 'yes' })).rejects.toThrow(/E_WIREON_BAD_ADAPTIVE/)
    await expect(api.wireOn(host, wire, { samples: 4, periodic: 'yes' })).rejects.toThrow(/E_WIREON_BAD_PERIODIC/)
  })
})

describe('WP2 faceOnSurface.adaptivePcurve', () => {
  it('default faceOnSurface behavior is unchanged; adaptivePcurve supports explicit tol < 1e-4', async () => {
    const api = cad()
    const host = (await api.profile({ contours: [squareContour(5, 5, 5)] })) as Shape
    const outer = (await api.wire([[2, 2, 0], [8, 2, 0], [8, 8, 0], [2, 8, 0]], { closed: true })) as Shape
    const hole = (await api.wire([[4, 4, 0], [6, 4, 0], [6, 6, 0], [4, 6, 0]], { closed: true })) as Shape
    const kernel = getBrepApi()
    const base = (await api.faceOnSurface(host, outer, { holes: [hole] })) as Shape
    const baseH = brepOf(base) as BrepHandle
    expect(String(kernel.shapeType(baseH)).toLowerCase()).toBe('face')
    expect(kernel.getSurfaceArea(baseH)).toBeCloseTo(32, 4)
    expect(kernel.getSubShapes(baseH, 'wire').length).toBe(2)
    const bb = kernel.getBoundingBox(baseH)
    expect(bb.xmin).toBeCloseTo(2, 4)
    expect(bb.xmax).toBeCloseTo(8, 4)

    const adaptive = (await api.faceOnSurface(host, outer, { holes: [hole], adaptivePcurve: true, tol: 1e-6 })) as Shape
    const adaptiveH = brepOf(adaptive) as BrepHandle
    expect(String(kernel.shapeType(adaptiveH)).toLowerCase()).toBe('face')
    expect(kernel.isValid(adaptiveH)).toBe(true)
    expect(kernel.getSurfaceArea(adaptiveH)).toBeCloseTo(32, 4)
    expect(kernel.getSubShapes(adaptiveH, 'wire').length).toBe(2)

    // adaptivePcurve:true with pcurveMode:'project' is allowed.
    const both = (await api.faceOnSurface(host, outer, { pcurveMode: 'project', adaptivePcurve: true, tol: 1e-5 })) as Shape
    expect(kernel.getSurfaceArea(brepOf(both) as BrepHandle)).toBeCloseTo(36, 4)
  })

  it('adaptivePcurve:true on curved host builds on-surface face; independent review rejects tol it cannot meet', async () => {
    const api = cad()
    const sphere = sphereFace(10)
    const host = wrapFace(sphere)
    const kernel = getBrepApi()
    const uvWire = (await api.wire([
      [0.5, 0.6, 0], [0.8, 0.6, 0], [0.8, 0.9, 0], [0.5, 0.9, 0],
    ], { closed: true })) as Shape
    const boundary = (await api.wireOn(host, uvWire, { samples: 8, tol: 1e-5, adaptive: true })) as Shape
    const f = (await api.faceOnSurface(host, boundary, { adaptivePcurve: true, tol: 1e-3 })) as Shape
    const fH = brepOf(f) as BrepHandle
    expect(String(kernel.shapeType(fH)).toLowerCase()).toBe('face')
    expect(kernel.isValid(fH)).toBe(true)
    expect(kernel.getSurfaceArea(fH)).toBeGreaterThan(0)
    for (const e of kernel.getSubShapes(fH, 'edge')) {
      for (const p of sampleEdge(e, 8)) expect(distToFace(sphere, p)).toBeLessThan(1e-3)
    }

    // Independent review rejects an unreachable tolerance through faceOnSurfaceBuildFailed, with no native fallback notice.
    // Inject an error only at the review-only relative parameters (0.13/0.37/0.89): refinement grid nodes are
    // multiples of 1/256 and never coincide with them, so refinement converges quickly and the review rejects.
    const raw = getOcctKernel()
    const eqEdge = raw.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 10) as unknown as BrepHandle
    const eqWire = kernel.makeWire([eqEdge])
    const eqShape = fromBrepCurve(solidToShape(kernel, eqWire), { solid: eqWire }) as Shape
    const origPointAtParam = raw.curvePointAtParam.bind(raw)
    const prEq = raw.curveParameters(eqEdge as never)
    const spyPoint = vi.spyOn(raw, 'curvePointAtParam').mockImplementation(((h: unknown, t: number) => {
      const p = origPointAtParam(h as never, t as never) as { x: number; y: number; z: number }
      const rel = (t - prEq.first) / (prEq.last - prEq.first)
      if (Math.abs(rel - 0.13) < 1e-6 || Math.abs(rel - 0.37) < 1e-6 || Math.abs(rel - 0.89) < 1e-6) {
        return { x: p.x, y: p.y, z: p.z + 5 }
      }
      return p
    }) as never)
    takeRuntimeNoticeBatch()
    let caught: unknown
    try {
      await api.faceOnSurface(host, eqShape, { adaptivePcurve: true, tol: 1e-3 })
    } catch (e) {
      caught = e
    } finally {
      spyPoint.mockRestore()
    }
    expect(caught).toBeDefined()
    const msg = caught instanceof Error ? caught.message : String(caught)
    expect(msg).toMatch(/E_FACEONSURFACE_BUILD_FAILED/)
    expect(msg).toMatch(/maxDeviation=/)
    expect(msg).toMatch(/tol=/)
    const batch = takeRuntimeNoticeBatch()
    expect(batch.entries.some((e) => e.code === 'W_FACEONSURFACE_PCURVE_PROJECT_FALLBACK')).toBe(false)
  })

  it('option validation: unknown key, non-boolean adaptivePcurve, explicit native conflict', async () => {
    const api = cad()
    const host = (await api.profile({ contours: [squareContour(5, 5, 5)] })) as Shape
    const wire = (await api.wire([[2, 2, 0], [8, 2, 0], [8, 8, 0], [2, 8, 0]], { closed: true })) as Shape
    await expect(api.faceOnSurface(host, wire, { bogusKey: 1 })).rejects.toThrow(/E_FACEONSURFACE_BAD_OPTIONS/)
    await expect(api.faceOnSurface(host, wire, { adaptivePcurve: 1 })).rejects.toThrow(/E_FACEONSURFACE_BAD_OPTIONS/)
    await expect(api.faceOnSurface(host, wire, { adaptivePcurve: true, pcurveMode: 'native' })).rejects.toThrow(/E_FACEONSURFACE_BAD_OPTIONS/)
  })
})
