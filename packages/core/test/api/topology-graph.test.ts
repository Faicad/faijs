/**
 * @vitest-environment node
 *
 * K-01 topologyGraph tests.
 * Run: npx vitest run test/api/topology-graph.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { solidToShape } from '../../src/brep/brep-ops'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { fromBrep, brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'
import { topologyGraph, topologyGraphFromHandle } from '../../src/api/topology-graph'
import { subShapeExtents } from '../../src/api/subshape-extents'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

let box: Shape
let cylinder: Shape
let mixed: Shape

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  const backends = {
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
  configureBackends(backends)
  const api = getBrepApi()
  box = adopt(api.makeBox(10, 10, 10))
  cylinder = adopt(api.makeCylinder(5, 10))
  mixed = adopt(api.makeCompound([api.makeBox(3, 3, 3), api.translate(api.makeCylinder(2, 4), 10, 0, 0)]))
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function adopt(h: BrepHandle): Shape {
  return fromBrep(solidToShape(getBrepApi(), h), { solid: h })
}

describe('K-01 topologyGraph', () => {
  it('builds the same graph through the raw kernel handle entry point', () => {
    const g = topologyGraphFromHandle(getOcctKernel(), brepOf(box) as never, {
      withCurveParams: true,
      withSurfaceParams: true,
      withPcurves: false,
      extents: { dir: [0, 0, 1] },
    })
    expect(g.counts).toEqual({ solids: 1, shells: 1, faces: 6, wires: 6, edges: 12, vertices: 8 })
  })

  it('box: counts, wire order, closed shell, edge adjacency and no stepId field', () => {
    const g = topologyGraph(box)
    expect(g.schemaVersion).toBe(1)
    expect(g.counts).toEqual({ solids: 1, shells: 1, faces: 6, wires: 6, edges: 12, vertices: 8 })
    expect(g.solids[0]).toMatchObject({ solidIndex: 0, shellIndices: [0] })
    expect(g.solids[0]!.faceIndices).toEqual([0, 1, 2, 3, 4, 5])
    expect(g.shells[0]).toMatchObject({ shellIndex: 0, kind: 'closed', solidIndex: 0 })
    expect(g.faces).toHaveLength(6)
    for (const f of g.faces) {
      expect(f.shellIndex).toBe(0)
      expect(f.solidIndex).toBe(0)
      expect(f.wireIndices).toHaveLength(1)
      expect(f.outerWireIndex).toBe(f.wireIndices[0])
      expect(f.surfaceType.toLowerCase()).toBe('plane')
      expect(f.bsplineUvDomain).toBeNull()
      expect('stepId' in f).toBe(false)
      expect('stepId' in g.edges[0]!).toBe(false)
    }
    expect(g.wires.every((w) => w.edgeUses.length === 4 && w.edgeUses.every((u, i) => u.orderInWire === i))).toBe(true)
    expect(g.wires.every((w) => w.isOuter && w.closed)).toBe(true)
    for (const e of g.edges) {
      expect(e.faceIndices).toHaveLength(2)
      expect(e.curveKind).toBe('line')
    }
    expect(g.adjacency).toEqual(g.edges.map((e) => ({ edgeIndex: e.edgeIndex, faceIndices: e.faceIndices })))
    expect(g.vertices).toHaveLength(8)
    expect(g.vertices.every((v) => v.position.length === 3 && v.faceIndices.length === 3 && v.edgeIndices.length === 3)).toBe(true)
  })

  it('cylinder: seam edge appears twice in a face wire with opposite orientation', () => {
    const g = topologyGraph(cylinder)
    expect(g.counts.solids).toBe(1)
    expect(g.counts.shells).toBe(1)
    const seams = g.wires.flatMap((w) => w.edgeUses.filter((u) => u.isSeam))
    expect(seams.length).toBeGreaterThan(0)
    const seam = seams[0]!
    const wire = g.wires[seam.wireIndex]!
    const same = wire.edgeUses.filter((u) => u.edgeIndex === seam.edgeIndex)
    expect(same.length).toBeGreaterThanOrEqual(2)
    expect(new Set(same.map((u) => u.orientation)).size).toBe(2)
    expect(g.edges[seam.edgeIndex]!.faceIndices.length).toBe(1)
  })

  it('withCurveParams / withSurfaceParams / withPcurves populate optional fields', () => {
    const g = topologyGraph(box, { withCurveParams: true, withSurfaceParams: true, withPcurves: true })
    for (const e of g.edges) {
      expect(e.curve).toBeDefined()
      expect(e.curve!.kind).toBe('line')
    }
    for (const f of g.faces) {
      expect(f.surface).toBeDefined()
      expect(f.nativeUvBounds.uMin).toBeLessThanOrEqual(f.nativeUvBounds.uMax)
    }
    expect(g.facePcurves).toBeDefined()
    expect(g.facePcurves!.length).toBe(6)
    for (const set of g.facePcurves!) {
      expect(set.items).toHaveLength(4)
      for (const it of set.items) {
        expect(it.globalEdgeIndex).toBeGreaterThanOrEqual(0)
        expect(it.globalEdgeIndex).toBeLessThan(12)
        expect(it.source).toBe('native')
      }
    }
  })

  it('extents match subShapeExtents for the same direction', () => {
    const dir: [number, number, number] = [0.3, 0.7, 0.65]
    const g = topologyGraph(box, { extents: { dir } })
    const ref = subShapeExtents(box, { dir, kinds: ['face', 'edge', 'vertex'] })
    const refFace = ref.items.filter((i) => i.kind === 'face')
    const refEdge = ref.items.filter((i) => i.kind === 'edge')
    const refVert = ref.items.filter((i) => i.kind === 'vertex')
    for (let i = 0; i < refFace.length; i++) expect(g.faces[i]!.extents).toEqual(refFace[i])
    for (let i = 0; i < refEdge.length; i++) expect(g.edges[i]!.extents).toEqual(refEdge[i])
    for (let i = 0; i < refVert.length; i++) expect(g.vertices[i]!.extents).toEqual(refVert[i])
  })

  it('mixed compound contains all faces and keeps kernel shapeCount unchanged', () => {
    const raw = getOcctKernel()
    const before = raw.shapeCount
    const g = topologyGraph(mixed, { withPcurves: true, extents: { dir: [0, 0, 1] } })
    expect(g.counts.solids).toBe(2)
    expect(g.counts.faces).toBeGreaterThan(6)
    expect(g.shells.every((s) => s.solidIndex === 0 || s.solidIndex === 1)).toBe(true)
    expect(raw.shapeCount).toBe(before)
  })

  it('validates unknown options and is mounted on cad.topologyGraph', () => {
    expect(() => topologyGraph(box, { withStepIds: true } as never)).toThrow(/E_TOPOLOGY_GRAPH_BAD_OPTIONS/)
    expect(() => topologyGraph(box, { extents: { dir: [0, 0, 0] } })).toThrow(/E_SUBSHAPE_EXTENTS_BAD_DIR/)
    const cad = createApiNamespaceWithEditorOps() as unknown as { topologyGraph: typeof topologyGraph }
    expect(cad.topologyGraph(box).counts.faces).toBe(6)
  })
})
