/**
 * @vitest-environment node
 *
 * M4 edgeOn / wireOn / faceOn skeleton + P1 precision spike measurements.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf, fromBrepFace } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle, BrepVec3 } from '../../src/brep/engine/types'
import { solidToShape } from '../../src/brep/brep-ops'
import { getShapeKind } from '../../src/shape-kind'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { edgeOn, wireOn, faceOn, type EdgeOnOptions } from '../../src/api/wire-on'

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

function cylinderFace(radius: number, height: number): BrepHandle {
  const raw = getOcctKernel()
  const api = getBrepApi()
  const solid = raw.makeCylinder(radius, height) as unknown as BrepHandle
  const faces = api.getSubShapes(solid, 'face')
  const lateral = faces.find((f) => String(api.surfaceType(f)).toLowerCase() === 'cylinder')
  if (!lateral) throw new Error('cylinder lateral face not found')
  return lateral
}

function sphereFace(radius: number): BrepHandle {
  const raw = getOcctKernel()
  const api = getBrepApi()
  const solid = raw.makeSphere(radius) as unknown as BrepHandle
  const faces = api.getSubShapes(solid, 'face')
  const sphere = faces.find((f) => String(api.surfaceType(f)).toLowerCase() === 'sphere')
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

describe('edgeOn / wireOn / faceOn (M4)', () => {
  it('edgeOn maps XY coordinates to host UV on a planar face and returns a curve shape', async () => {
    const api = cad()
    const host = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const edge = (await api.edge([1, 2, 5], [6, 2, 5])) as Shape
    const out = (await api.edgeOn(host, edge, { samples: 4, tol: 1e-4 })) as Shape
    const kernel = getBrepApi()
    const outHandle = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outHandle)).toLowerCase()).toBe('edge')
    expect(getShapeKind(out)).toMatch(/curve|edge/)
    const pts = sampleEdge(outHandle, 4)
    expect(pts[0]!.x).toBeCloseTo(1, 4)
    expect(pts[0]!.y).toBeCloseTo(2, 4)
    expect(pts[0]!.z).toBeCloseTo(0, 4)
    expect(pts[4]!.x).toBeCloseTo(6, 4)
    expect(pts[4]!.y).toBeCloseTo(2, 4)
  })

  it('edgeOn rejects a multi-face solid as host (no silent first-face pick)', async () => {
    const api = cad()
    const box = (await api.box(10, 10, 10)) as Shape
    const edge = (await api.edge([0, 0, 0], [5, 0, 0])) as Shape
    await expect(api.edgeOn(box, edge)).rejects.toThrow(/E_EDGEON_HOST_NOT_SINGLE_FACE/)
  })

  it('edgeOn maps a straight UV edge onto a cylinder with residual < 1e-5', async () => {
    const api = cad()
    const R = 5
    const cyl = cylinderFace(R, 10)
    const host = wrapFace(cyl)
    const edge = (await api.edge([0.3, 1, 0], [1.2, 4, 0])) as Shape
    const out = (await api.edgeOn(host, edge, { samples: 20, tol: 1e-6 })) as Shape
    const outHandle = brepOf(out) as BrepHandle
    const pts = sampleEdge(outHandle, 25)
    let maxResidual = 0
    for (const p of pts) {
      maxResidual = Math.max(maxResidual, distToFace(cyl, p))
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(R, 2)
    }
    expect(maxResidual).toBeLessThan(1e-5)
  })

  it('pointOnSurface accepts out-of-range periodic U on a cylinder (spike seam probe)', () => {
    const cyl = cylinderFace(5, 10)
    const raw = getOcctKernel()
    const p0 = raw.pointOnSurface(cyl as never, 0.5, 2)
    let extended: BrepVec3 | null = null
    try {
      const p1 = raw.pointOnSurface(cyl as never, 0.5 + 2 * Math.PI, 2)
      extended = { x: p1.x, y: p1.y, z: p1.z }
    } catch {
      extended = null
    }
    expect(extended).not.toBeNull()
    if (extended) {
      expect(Math.hypot(extended.x - p0.x, extended.y - p0.y, extended.z - p0.z)).toBeLessThan(1e-6)
    }
  })

  it('wireOn builds a closed valid wire on a cylinder with adjacent endpoint gaps < 1e-6', async () => {
    const api = cad()
    const R = 5
    const cyl = cylinderFace(R, 10)
    const host = wrapFace(cyl)
    const wire = (await api.wire([
      [0.2, 1, 0], [1.0, 1, 0], [1.0, 4, 0], [0.2, 4, 0],
    ], { closed: true })) as Shape
    const out = (await api.wireOn(host, wire, { samples: 12, tol: 1e-5 })) as Shape
    const kernel = getBrepApi()
    const outHandle = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outHandle)).toLowerCase()).toBe('wire')
    expect(getShapeKind(out)).toMatch(/curve|wire/)
    expect(kernel.isValid(outHandle)).toBe(true)
    const edges = kernel.getSubShapes(outHandle, 'edge')
    expect(edges.length).toBe(4)
    const endpoints = edges.map((e) => {
      const pr = kernel.curveParameters(e)
      return [kernel.curvePointAtParam(e, pr.first), kernel.curvePointAtParam(e, pr.last)] as const
    })
    for (let i = 0; i < endpoints.length; i++) {
      const next = endpoints[(i + 1) % endpoints.length]!
      const curEnd = endpoints[i]![1]
      const gap = Math.min(
        Math.hypot(curEnd.x - next[0].x, curEnd.y - next[0].y, curEnd.z - next[0].z),
        Math.hypot(curEnd.x - next[1].x, curEnd.y - next[1].y, curEnd.z - next[1].z),
      )
      expect(gap).toBeLessThan(1e-6)
    }
    // Every generated edge point lies on the host cylinder.
    for (const e of edges) {
      for (const p of sampleEdge(e, 8)) {
        expect(distToFace(cyl, p)).toBeLessThan(1e-5)
      }
    }
  })

  it('faceOn maps a holed planar face onto a sphere: valid face, 2 wires, aligned normal', async () => {
    const api = cad()
    const hostFace = sphereFace(10)
    const host = wrapFace(hostFace)
    const planar = (await api.profile({
      contours: [squareContour(0.25, 0.6, 0.8), squareContour(0.1, 0.6, 0.8)],
    })) as Shape
    const out = (await api.faceOn(host, planar, { samples: 12, tol: 1e-5 })) as Shape
    const kernel = getBrepApi()
    const outHandle = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outHandle)).toLowerCase()).toBe('face')
    expect(kernel.isValid(outHandle)).toBe(true)
    const wires = kernel.getSubShapes(outHandle, 'wire')
    expect(wires.length).toBe(2)
    // Area positive and bounded by a generous sphere patch estimate.
    const area = kernel.getSurfaceArea(outHandle)
    expect(area).toBeGreaterThan(0)
    expect(area).toBeLessThan(20)
    // Normal at UV midpoint aligns with host normal at host UV midpoint.
    const hb = kernel.uvBounds(hostFace)
    const fb = kernel.uvBounds(outHandle)
    const hn = kernel.surfaceNormal(hostFace, (hb.uMin + hb.uMax) / 2, (hb.vMin + hb.vMax) / 2)
    const fn = kernel.surfaceNormal(outHandle, (fb.uMin + fb.uMax) / 2, (fb.vMin + fb.vMax) / 2)
    expect(hn.x * fn.x + hn.y * fn.y + hn.z * fn.z).toBeGreaterThan(0)
    // Boundary edges lie on the sphere host within spike tolerance.
    for (const e of kernel.getSubShapes(outHandle, 'edge')) {
      for (const p of sampleEdge(e, 8)) {
        expect(distToFace(hostFace, p)).toBeLessThan(1e-5)
      }
    }
  })

  it('multiple edgeOn / wireOn / faceOn results wrap into compounds', async () => {
    const api = cad()
    const host = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const e1 = (await api.edge([0, 0, 0], [2, 0, 0])) as Shape
    const e2 = (await api.edge([0, 2, 0], [2, 2, 0])) as Shape
    const w1 = (await api.wire([[0, 3, 0], [2, 3, 0], [2, 5, 0]], { closed: false })) as Shape
    const w2 = (await api.wire([[-2, 3, 0], [-4, 3, 0], [-4, 5, 0]], { closed: false })) as Shape
    const f1 = (await api.profile({ contours: [squareContour(1, 0, 0)] })) as Shape
    const f2 = (await api.profile({ contours: [squareContour(1, 2, 2)] })) as Shape
    const kernel = getBrepApi()
    const eOut = (await api.edgeOn(host, [e1, e2], { samples: 4, tol: 1e-4 })) as Shape
    const wOut = (await api.wireOn(host, [w1, w2], { samples: 4, tol: 1e-4 })) as Shape
    const fOut = (await api.faceOn(host, [f1, f2], { samples: 4, tol: 1e-4 })) as Shape
    expect(String(kernel.shapeType(brepOf(eOut) as BrepHandle)).toLowerCase()).toBe('compound')
    expect(kernel.getSubShapes(brepOf(eOut) as BrepHandle, 'edge').length).toBe(2)
    expect(String(kernel.shapeType(brepOf(wOut) as BrepHandle)).toLowerCase()).toBe('compound')
    expect(kernel.getSubShapes(brepOf(wOut) as BrepHandle, 'wire').length).toBe(2)
    expect(String(kernel.shapeType(brepOf(fOut) as BrepHandle)).toLowerCase()).toBe('compound')
    expect(kernel.getSubShapes(brepOf(fOut) as BrepHandle, 'face').length).toBe(2)
  })

  it('faceOn rejects non-face inputs', async () => {
    const api = cad()
    const host = wrapFace(sphereFace(10))
    const box = (await api.box(10, 10, 10)) as Shape
    await expect(api.faceOn(host, box)).rejects.toThrow(/E_FACEON_INPUT_NOT_FACE/)
  })

  it('direct op entry points are callable with explicit positional options', async () => {
    const api = cad()
    const planarHost = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const edge = (await api.edge([0, 0, 0], [2, 0, 0])) as Shape
    const wire = (await api.wire([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], { closed: true })) as Shape
    const face = (await api.profile({ contours: [squareContour(1, 0.5, 0.5)] })) as Shape
    const opts: EdgeOnOptions = { tol: 1e-5, samples: 8 }
    const e = (await (edgeOn as unknown as (h: Shape, x: Shape | Shape[], o?: EdgeOnOptions) => Promise<Shape>)(planarHost, edge, opts)) as Shape
    const w = (await (wireOn as unknown as (h: Shape, x: Shape | Shape[], o?: EdgeOnOptions) => Promise<Shape>)(planarHost, wire, opts)) as Shape
    const f = (await (faceOn as unknown as (h: Shape, x: Shape | Shape[], o?: EdgeOnOptions) => Promise<Shape>)(planarHost, face, opts)) as Shape
    expect(String(getBrepApi().shapeType(brepOf(e) as BrepHandle)).toLowerCase()).toBe('edge')
    expect(String(getBrepApi().shapeType(brepOf(w) as BrepHandle)).toLowerCase()).toBe('wire')
    expect(String(getBrepApi().shapeType(brepOf(f) as BrepHandle)).toLowerCase()).toBe('face')
  })
})