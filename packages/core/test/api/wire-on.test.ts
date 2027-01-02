/**
 * @vitest-environment node
 *
 * M4 edgeOn / wireOn / faceOn skeleton + P1 precision spike measurements.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends, takeRuntimeNoticeBatch } from '../../src/runtime-state'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf, fromBrep, fromBrepCurve, fromBrepFace } from '../../src/shape'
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

function wrapCurve(h: BrepHandle): Shape {
  return fromBrepCurve(solidToShape(getBrepApi(), h), { solid: h }) as Shape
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

function dist3(a: BrepVec3, b: BrepVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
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
    let extended: BrepVec3 | null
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
    // Normal at the face UV centre aligns with host normal at the same UV point.
    const fb = kernel.uvBounds(outHandle)
    const uc = (fb.uMin + fb.uMax) / 2
    const vc = (fb.vMin + fb.vMax) / 2
    const hn = kernel.surfaceNormal(hostFace, uc, vc)
    const fn = kernel.surfaceNormal(outHandle, uc, vc)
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

  it('strictTolerance: exceeding tol throws E_WIREON_TOLERANCE_EXCEEDED; within tol succeeds (FAI-2)', async () => {
    const api = cad()
    const host = wrapFace(sphereFace(20))
    const arc = (await api.circleArc([0, 0, 0], [1, 0, 0], 21, 0, Math.PI)) as Shape
    await expect(api.edgeOn(host, arc, { samples: 8, tol: 1e-9, strictTolerance: true }))
      .rejects.toThrow(/E_WIREON_TOLERANCE_EXCEEDED/)
    const edge = (await api.edgeOn(host, arc, { samples: 64, tol: 1, strictTolerance: true })) as Shape
    expect(edge).toBeDefined()
    const wire = (await api.wireOn(host, arc, { samples: 64, tol: 1, strictTolerance: true })) as Shape
    expect(wire).toBeDefined()
    const planar = (await api.profile({ contours: [squareContour(0.25, 0.6, 0.8)] })) as Shape
    const host10 = wrapFace(sphereFace(10))
    const face = (await api.faceOn(host10, planar, { samples: 12, tol: 1, strictTolerance: true })) as Shape
    expect(face).toBeDefined()
  })
})

describe('edgeOn closed branches + M5 precision acceptance', () => {
  it('edgeOn handles periodic closed circles, closed non-periodic splines, degenerate edges, and 2-point lines', async () => {
    const api = cad()
    const host = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const kernel = getBrepApi()
    const raw = getOcctKernel()

    // Periodic closed circle in UV space.
    const circleH = raw.makeCircleEdge({ x: 0.5, y: 0.8, z: 0 }, { x: 0, y: 0, z: 1 }, 0.2) as unknown as BrepHandle
    const circleShape = wrapCurve(circleH)
    const circleOut = (await api.edgeOn(host, circleShape, { samples: 12, tol: 1e-5 })) as Shape
    const circlePts = sampleEdge(brepOf(circleOut) as BrepHandle, 24)
    expect(dist3(circlePts[0]!, circlePts[circlePts.length - 1]!)).toBeLessThan(1e-6)
    expect(Math.max(...circlePts.map((p) => Math.abs(p.x - 0.5)))).toBeLessThan(0.31)

    // Closed non-periodic interpolated spline (last point repeats the first).
    let nonPeriodicH: BrepHandle
    try {
      nonPeriodicH = raw.interpolatePoints([
        { x: 1, y: 1, z: 0 }, { x: 2, y: 1, z: 0 }, { x: 2, y: 2, z: 0 },
        { x: 1, y: 2, z: 0 }, { x: 1, y: 1, z: 0 },
      ] as never, false) as unknown as BrepHandle
    } catch {
      nonPeriodicH = raw.interpolatePoints([
        { x: 1, y: 1, z: 0 }, { x: 2, y: 1, z: 0 }, { x: 2, y: 2, z: 0 },
        { x: 1, y: 2, z: 0 },
      ] as never, true) as unknown as BrepHandle
    }
    const npOut = (await api.edgeOn(host, wrapCurve(nonPeriodicH), { samples: 12, tol: 1e-5 })) as Shape
    const npPts = sampleEdge(brepOf(npOut) as BrepHandle, 24)
    expect(dist3(npPts[0]!, npPts[npPts.length - 1]!)).toBeLessThan(1e-6)

    // Exactly 2 unique sampled points -> straight line branch.
    const lineEdge = (await api.edge([0, 0, 0], [3, 0, 0])) as Shape
    const lineOut = (await api.edgeOn(host, lineEdge, { samples: 1, tol: 1e-4 })) as Shape
    const linePts = sampleEdge(brepOf(lineOut) as BrepHandle, 4)
    expect(String(kernel.shapeType(brepOf(lineOut) as BrepHandle)).toLowerCase()).toBe('edge')
    expect(linePts[0]!.x).toBeCloseTo(0, 5)
    expect(linePts[linePts.length - 1]!.x).toBeCloseTo(3, 5)

    // Collapsed mapped edge (sphere north pole v=π/2 collapses u) -> E_EDGE_ON_DEGENERATE.
    const sphereHost = wrapFace(sphereFace(10))
    await expect(async () => {
      const poleEdge = (await api.edge([0, Math.PI / 2, 0], [1, Math.PI / 2, 0])) as Shape
      await api.edgeOn(sphereHost, poleEdge, { samples: 4, tol: 1e-4 })
    }).rejects.toThrow(/E_EDGE_ON_DEGENERATE/)
  })

  it('cylinder seam-crossing wireOn stays on the near side of the seam (no surface-crossing shortcut)', async () => {
    const api = cad()
    const R = 5
    const cyl = cylinderFace(R, 10)
    const host = wrapFace(cyl)
    const wire = (await api.wire([
      [-0.25, 1, 0], [0.25, 1, 0], [0.25, 3, 0], [-0.25, 3, 0],
    ], { closed: true })) as Shape
    const out = (await api.wireOn(host, wire, { samples: 10, tol: 1e-5 })) as Shape
    const kernel = getBrepApi()
    const outHandle = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outHandle)).toLowerCase()).toBe('wire')
    expect(kernel.isValid(outHandle)).toBe(true)
    const edges = kernel.getSubShapes(outHandle, 'edge')
    expect(edges.length).toBe(4)
    for (const e of edges) {
      for (const p of sampleEdge(e, 8)) {
        expect(distToFace(cyl, p)).toBeLessThan(1e-5)
        // Near u≈0 positive-X side; a seam shortcut would cross to negative X.
        expect(p.x).toBeGreaterThan(R * 0.9)
        expect(Math.abs(p.y)).toBeLessThan(R * 0.4)
      }
    }
  })

  it('wireOn maps a closed wire onto a sphere with valid geometry and endpoint gaps < 1e-6', async () => {
    const api = cad()
    const sphere = sphereFace(10)
    const host = wrapFace(sphere)
    const wire = (await api.wire([
      [0.5, 0.6, 0], [0.8, 0.6, 0], [0.8, 0.9, 0], [0.5, 0.9, 0],
    ], { closed: true })) as Shape
    const out = (await api.wireOn(host, wire, { samples: 10, tol: 1e-5 })) as Shape
    const kernel = getBrepApi()
    const outHandle = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outHandle)).toLowerCase()).toBe('wire')
    expect(kernel.isValid(outHandle)).toBe(true)
    const edges = kernel.getSubShapes(outHandle, 'edge')
    expect(edges.length).toBe(4)
    for (const e of edges) {
      const pts = sampleEdge(e, 8)
      for (const p of pts) expect(distToFace(sphere, p)).toBeLessThan(1e-5)
    }
    for (let i = 0; i < edges.length; i++) {
      const a = kernel.curveParameters(edges[i]!)
      const b = kernel.curveParameters(edges[(i + 1) % edges.length]!)
      const ea = kernel.curvePointAtParam(edges[i]!, a.last)
      const sb = kernel.curvePointAtParam(edges[(i + 1) % edges.length]!, b.first)
      const eb = kernel.curvePointAtParam(edges[(i + 1) % edges.length]!, b.last)
      const gap = Math.min(
        Math.hypot(ea.x - sb.x, ea.y - sb.y, ea.z - sb.z),
        Math.hypot(ea.x - eb.x, ea.y - eb.y, ea.z - eb.z),
      )
      expect(gap).toBeLessThan(1e-6)
    }
  })

  it('faceOn maps a holed face onto a cylinder: valid, 2 wires, on-surface boundary, local normal aligned', async () => {
    const api = cad()
    const R = 5
    const cyl = cylinderFace(R, 10)
    const host = wrapFace(cyl)
    const planar = (await api.profile({
      contours: [squareContour(0.35, 1.5, 2.5), squareContour(0.12, 1.5, 2.5)],
    })) as Shape
    const out = (await api.faceOn(host, planar, { samples: 12, tol: 1e-5 })) as Shape
    const kernel = getBrepApi()
    const outHandle = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outHandle)).toLowerCase()).toBe('face')
    expect(kernel.isValid(outHandle)).toBe(true)
    expect(kernel.getSubShapes(outHandle, 'wire').length).toBe(2)
    expect(kernel.getSurfaceArea(outHandle)).toBeGreaterThan(0)
    for (const e of kernel.getSubShapes(outHandle, 'edge')) {
      for (const p of sampleEdge(e, 8)) expect(distToFace(cyl, p)).toBeLessThan(1e-5)
    }
    const fb = kernel.uvBounds(outHandle)
    const uc = (fb.uMin + fb.uMax) / 2
    const vc = (fb.vMin + fb.vMax) / 2
    const hn = kernel.surfaceNormal(cyl, uc, vc)
    const fn = kernel.surfaceNormal(outHandle, uc, vc)
    expect(hn.x * fn.x + hn.y * fn.y + hn.z * fn.z).toBeGreaterThan(0)
  })

  it('faceOn maps a multi-short-edge glyph contour onto a sphere within 1e-5 residual', async () => {
    const api = cad()
    const sphere = sphereFace(10)
    const host = wrapFace(sphere)
    // 12-segment blocky glyph contour around (u=0.55, v=0.75), short edges.
    const pts: [number, number][] = []
    const cx = 0.55, cy = 0.75, r = 0.12
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
    }
    const segments = pts.map(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length]!
      return { kind: 'line', x1: x, y1: y, x2: nx, y2: ny }
    })
    const planar = (await api.profile({ contours: [{ segments }] })) as Shape
    const out = (await api.faceOn(host, planar, { samples: 12, tol: 1e-5 })) as Shape
    const kernel = getBrepApi()
    const outHandle = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outHandle)).toLowerCase()).toBe('face')
    expect(kernel.isValid(outHandle)).toBe(true)
    expect(kernel.getSurfaceArea(outHandle)).toBeGreaterThan(0)
    let maxResidual = 0
    for (const e of kernel.getSubShapes(outHandle, 'edge')) {
      for (const p of sampleEdge(e, 8)) {
        maxResidual = Math.max(maxResidual, distToFace(sphere, p))
      }
    }
    expect(maxResidual).toBeLessThan(1e-5)
  })

  it('samples=20 single-edge timing baseline stays well under one second', async () => {
    const api = cad()
    const host = wrapFace(cylinderFace(5, 10))
    const edge = (await api.edge([0.3, 1, 0], [1.2, 4, 0])) as Shape
    const times: number[] = []
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      await api.edgeOn(host, edge, { samples: 20, tol: 1e-6 })
      times.push(performance.now() - t0)
    }
    times.sort((a, b) => a - b)
    expect(times[2]!).toBeLessThan(1000)
  })
})
describe('P2 wire-on: native pcurve / UV point input / compound / unmeasuredCount', () => {
  it('native pcurve path builds edges attached to the host face and stays on surface (<1e-6)', async () => {
    const api = cad()
    const raw = getOcctKernel()
    const sphere = sphereFace(10)
    const sphereHost = wrapFace(sphere)
    const cyl = cylinderFace(5, 10)
    const cylHost = wrapFace(cyl)
    const arc = (await api.circleArc([0.5, 0.8, 0], [0.7, 0.8, 0], 0.2, 0, Math.PI)) as Shape
    for (const [hostH, host] of [[sphere, sphereHost], [cyl, cylHost]] as const) {
      const out = (await api.edgeOn(host, arc, { samples: 8, tol: 1e-5 })) as Shape
      const outH = brepOf(out) as BrepHandle
      // Native pcurve is attached to the built edge for the host face.
      const pc = raw.curveOnSurfaceData(outH as never, hostH as never) as { kind?: string }
      expect(typeof pc.kind).toBe('string')
      for (const p of sampleEdge(outH, 200)) {
        expect(distToFace(hostH, p)).toBeLessThan(1e-6)
      }
    }
  })

  it('edgeOn accepts a UV point list: planar 3-point polyline and periodic cylinder circle', async () => {
    const api = cad()
    const raw = getOcctKernel()
    const planar = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const out = (await api.edgeOn(planar, [[0, 0], [2, 0], [2, 2]])) as Shape
    const outH = brepOf(out) as BrepHandle
    expect(String(getBrepApi().shapeType(outH)).toLowerCase()).toBe('edge')
    const pr = raw.curveParameters(outH as never)
    const p0 = raw.curvePointAtParam(outH as never, pr.first)
    const p1 = raw.curvePointAtParam(outH as never, pr.last)
    expect(p0.x).toBeCloseTo(0, 6)
    expect(p0.y).toBeCloseTo(0, 6)
    expect(p1.x).toBeCloseTo(2, 6)
    expect(p1.y).toBeCloseTo(2, 6)

    const cyl = cylinderFace(5, 10)
    const host = wrapFace(cyl)
    const ring: [number, number][] = []
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2
      ring.push([1.5 + 0.5 * Math.cos(a), 3 + 0.5 * Math.sin(a)])
    }
    const closed = (await api.edgeOn(host, ring, { periodic: true })) as Shape
    const closedH = brepOf(closed) as BrepHandle
    const samples = sampleEdge(closedH, 120)
    for (const p of samples) expect(distToFace(cyl, p)).toBeLessThan(1e-6)
    expect(dist3(samples[0]!, samples[samples.length - 1]!)).toBeLessThan(1e-6)
  })

  it('edgeOn UV point list validation: malformed points and option types raise their own codes', async () => {
    const api = cad()
    const host = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const bad = /E_EDGEON_BAD_UV_POINTS/
    await expect(api.edgeOn(host, [[0, 0], [1, 0], [0, 0]], { periodic: true })).rejects.toThrow(bad)
    await expect(api.edgeOn(host, [[0, 0], [1, 1]], { periodic: true })).rejects.toThrow(bad)
    await expect(api.edgeOn(host, [[0, 0]])).rejects.toThrow(bad)
    await expect(api.edgeOn(host, [[0, 0], [1, 0], [1, 1], [0, 1]], { periodic: true, samples: 4, tol: 1e-5 })).resolves.toBeDefined()
    await expect(api.edgeOn(host, [[0, 0, 0], [1, 0, 0]])).rejects.toThrow(bad)
    await expect(api.edgeOn(host, [[0, 0], [0, 0], [1, 1]])).rejects.toThrow(bad)
    await expect(api.edgeOn(host, [[0, 0], [1, 0], [0, 0]], { periodic: true })).rejects.toThrow(bad)
    // GOTCHA: public op non-finite args are rejected by define-op findNonFinite gate first.
    await expect(api.edgeOn(host, [[0, 0], [NaN, 1]])).rejects.toThrow(/E_ARGS_NOT_FINITE/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { periodic: 'yes' })).rejects.toThrow(/E_WIREON_BAD_PERIODIC/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { adaptive: true })).rejects.toThrow(/E_WIREON_BAD_ADAPTIVE/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { adaptive: 'yes' })).rejects.toThrow(/E_WIREON_BAD_ADAPTIVE/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { samples: 0 })).rejects.toThrow(/E_WIREON_BAD_SAMPLES/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { tol: -1 })).rejects.toThrow(/E_WIREON_BAD_TOL/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { strictTolerance: 'yes' })).rejects.toThrow(/E_WIREON_BAD_STRICT_TOLERANCE/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { maxSamples: 0 })).rejects.toThrow(/E_WIREON_BAD_SAMPLES/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { maxSamples: 1.5 })).rejects.toThrow(/E_WIREON_BAD_SAMPLES/)
    await expect(api.edgeOn(host, [[0, 0], [1, 0]], { adaptive: true, maxSamples: 2 })).rejects.toThrow(/E_WIREON_BAD_SAMPLES/)
    // Non-UV Shape input still validates option types.
    const edge = (await api.edge([0, 0, 0], [2, 0, 0])) as Shape
    await expect(api.edgeOn(host, edge, { periodic: 'yes' })).rejects.toThrow(/E_WIREON_BAD_PERIODIC/)
    await expect(api.edgeOn(host, edge, { maxSamples: 2, samples: 4 })).resolves.toBeDefined()
  })

  it('faceOn unfolds pure face compounds (including nested) and rejects mixed solid/face compounds', async () => {
    const api = cad()
    const kernel = getBrepApi()
    const raw = getOcctKernel()
    const sphere = sphereFace(10)
    const host = wrapFace(sphere)
    const f1 = (await api.profile({ contours: [squareContour(0.08, 0.55, 0.75)] })) as Shape
    const f2 = (await api.profile({ contours: [squareContour(0.08, 0.75, 0.75)] })) as Shape
    const h1 = brepOf(f1) as BrepHandle
    const h2 = brepOf(f2) as BrepHandle
    const innerH = kernel.makeCompound([h1, h2])
    const outerH = kernel.makeCompound([innerH])
    const nested = fromBrep(solidToShape(kernel, outerH), { solid: outerH }) as Shape
    const out = (await api.faceOn(host, nested, { samples: 12, tol: 1e-5 })) as Shape
    const outH = brepOf(out) as BrepHandle
    expect(String(kernel.shapeType(outH)).toLowerCase()).toBe('compound')
    expect(kernel.getSubShapes(outH, 'face').length).toBe(2)
    for (const e of kernel.getSubShapes(outH, 'edge')) {
      for (const p of sampleEdge(e, 8)) expect(distToFace(sphere, p)).toBeLessThan(1e-6)
    }

    const box = (await api.box(10, 10, 10)) as Shape
    const mixedH = kernel.makeCompound([h1, brepOf(box) as BrepHandle])
    const mixed = fromBrep(solidToShape(kernel, mixedH), { solid: mixedH }) as Shape
    const before = raw.shapeCount
    await expect(api.faceOn(host, mixed, { samples: 4, tol: 1e-5 })).rejects.toThrow(/E_FACEON_INPUT_NOT_FACE/)
    expect(raw.shapeCount).toBe(before)

    // faceOn forwards the full shared option set to its wire fixing stage.
    const planeHost = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const planeFace = (await api.profile({ contours: [squareContour(2, 5, 5)] })) as Shape
    const adapted = (await api.faceOn(planeHost, planeFace, {
      samples: 4,
      tol: 1e-3,
      strictTolerance: true,
      periodic: false,
      adaptive: true,
      maxSamples: 512,
    })) as Shape
    expect(brepOf(adapted)).toBeDefined()
  })

  it('unmeasuredCount: projectPointOnEdge failures flip toleranceExceeded and are reported', async () => {
    const api = cad()
    const raw = getOcctKernel()
    const host = (await api.profile({ contours: [squareContour(10)] })) as Shape
    const edge = (await api.edge([0, 0, 0], [2, 0, 0])) as Shape
    const spy = vi.spyOn(raw, 'projectPointOnEdge').mockImplementation(() => {
      throw new Error('forced projection failure')
    })
    try {
      let caught: unknown
      try {
        await api.edgeOn(host, edge, { samples: 4, tol: 10, strictTolerance: true })
      } catch (e) {
        caught = e
      }
      expect(caught).toBeDefined()
      const msg = caught instanceof Error ? caught.message : String(caught)
      expect(msg).toMatch(/E_WIREON_TOLERANCE_EXCEEDED/)
      expect(msg).toMatch(/sample point\(s\) failed projection/)
      const details = (caught as { details?: { unmeasuredCount?: number; toleranceExceeded?: boolean } }).details
      expect(details?.unmeasuredCount).toBeGreaterThan(0)

      // GOTCHA: old empty catch treated unmeasured samples as zero error (toleranceExceeded=false).
      takeRuntimeNoticeBatch()
      await api.edgeOn(host, edge, { samples: 4, tol: 10 })
      const batch = takeRuntimeNoticeBatch()
      const entry = batch.entries.find((e) => e.code === 'W_WIREON_TOLERANCE_EXCEEDED')
      expect(entry).toBeDefined()
      const wireOnDetails = (entry?.details as { wireOn?: { unmeasuredCount?: number; max3dDeviation?: number } } | undefined)?.wireOn
      expect(wireOnDetails?.unmeasuredCount).toBeGreaterThan(0)
      expect(wireOnDetails?.max3dDeviation).toBeLessThanOrEqual(10)
    } finally {
      spy.mockRestore()
      takeRuntimeNoticeBatch()
    }
  })
})
