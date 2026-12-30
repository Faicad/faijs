/**
 * Handle display mode (`displayMeshMode: 'handle'`) — H0/H1/H2 coverage:
 * static gating, handle-shell ops, collect-time terminal materialization, on-demand
 * ensureDisplayMesh, sync getter errors, legacy retessellate/meshHandle mode errors,
 * retessellateHandles handle domain, topology status + display topology layouts,
 * display crosswalk + hit resolution, handle-mode load alignment, atomic rollback.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { compareStepBuffers } from '../../src/step/step-compare'
import { createRuntime, createBareRuntime, CadRuntime, type CadRuntime as CadRuntimeType } from '../../src/cad-runtime/runtime'
import { createHandleShapeShell, materializeHandleTessellation, isHandleTessShape } from '../../src/brep/deferred-tess'
import { meshHandle, fromHandle } from '../../src/brep/handle-bridge'
import { DisplayCrosswalk, resolveDisplayFaceHit } from '../../src/topology/display-crosswalk'
import { BREP_HANDLE_TESS, DISPLAY_CROSSWALK } from '../../src/shape/types'
import { configureDisplayMeshMode, getDisplayMeshMode, configureTessellationTiming } from '../../src/runtime-state'
import { isValidVariableName, normalizeExportedOriginName, assertRuntimeOriginShape } from '../../src/topology/journal/origin-validation'
import { fakeOriginShape } from '../topology-journal/_support/shape-origin'
import { importModelViaHandlePort, handleImportResultToData } from '../../src/api/internal/handle-import'
import { peekActiveBrepEngine } from '../../src/brep/engine/registry'
import { FaijsError } from '../../src/api/faijs-error'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type {
  KernelMeshHandlePort, KernelHandle, MeshInfo, ModelImportResult, KernelMeshTopologyLayoutPort,
  TopologyLayoutInfo, MeshFaceRange,
} from '../../src/cad-runtime/kernel-mesh-handles'
import type { Shape } from '../../src/shape/types'
import type { CompoundShape } from '../../src/shape'
import { brepOf } from '../../src/shape'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'
import { HASH_UPPER_BOUND } from '../../src/brep/face-evolution'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { asPartName, type PartName } from '../../src/identity'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { findByOrdinal, findByRole } from '../../src/topology/journal/overlay-journal'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import type { TopoKey } from '../../src/topology/journal/types'

interface FakeHandlePort extends KernelMeshHandlePort {
  calls: {
    meshShapeHandle: Array<{ shape: KernelHandle; lin: number; ang: number }>
    releaseMesh: number[]
    retainMesh: number[]
    importModel: number
    layoutBuild: Array<{ mesh: KernelHandle; deflection: number; source: string }>
    layoutRelease: number[]
  }
  events: string[]
  failOnMeshCall: number | null
  layout: KernelMeshTopologyLayoutPort
  solidOfShapeHandle: Map<number, BrepHandle>
  setImportResult(r: ModelImportResult): void
}

let kernel: BrepEngineApi
let runtimes: CadRuntimeType[]
const disposed = new WeakSet<CadRuntimeType>()
function disposeOnce(rt: CadRuntimeType): void {
  if (disposed.has(rt)) return
  disposed.add(rt)
  rt.dispose()
}

beforeEach(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const engine = await getActiveBrepEngine()
  if (!engine) throw new Error('occt engine missing after registration')
  kernel = engine.primitives as BrepEngineApi
  runtimes = []
})

afterEach(() => {
  for (const rt of runtimes) disposeOnce(rt)
  runtimes = []
})

function makePort(opts: { withLayout?: boolean; meshTransport?: string; supportsEngine?: boolean } = {}): FakeHandlePort {
  const infos = new Map<number, MeshInfo>()
  const solidOfShapeHandle = new Map<number, BrepHandle>()
  const rangesByMesh = new Map<number, MeshFaceRange[]>()
  const layouts: TopologyLayoutInfo[] = []
  let importResult: ModelImportResult = { unit: 'mm', contentHash: 'h', parts: [], rootIndices: [] }
  const nextMesh = { value: 200 }
  const nextTopo = { value: 900 }
  let meshCalls = 0
  const port: FakeHandlePort = {
    backend: 'occt-native',
    capabilities: {
      meshTransport: (opts.meshTransport ?? 'native-buffer') as never,
      supportsModelSourceImport: true,
      xcafAssemblyImport: true,
      nonSolidImport: true,
      importModelSourceKinds: ['nativeFile'] as const,
      limits: {},
    },
    supportedModelFormats: ['step', 'stp', 'brep'],
    supportsBrepEngine(k: BrepEngineApi) { return opts.supportsEngine ?? (k === kernel) },
    shapeHandleOf(h: BrepHandle): KernelHandle {
      // non-zero generation: runtime must take the port's real shape handle, never fabricate generation 0.
      return { backend: 'occt-native', kind: 'shape', id: Number(h), generation: 7 }
    },
    async importModel() { port.calls.importModel += 1; return importResult },
    async meshShapeHandle(shape, defl) {
      meshCalls += 1
      port.calls.meshShapeHandle.push({ shape, lin: defl.linearDeflection, ang: defl.angularDeflection })
      if (port.failOnMeshCall !== null && meshCalls === port.failOnMeshCall) throw new Error('injected mesh failure')
      const id = nextMesh.value++
      port.events.push(`mesh:${id}`)
      infos.set(id, {
        mesh: { backend: 'occt-native', kind: 'mesh', id, generation: 1 },
        vertexCount: 24, triangleCount: 12, bbox: [0, 0, 0, 10, 20, 30],
        positions: { kind: 'positions', offsetBytes: 0, byteLength: 288, elementType: 'f32', count: 72 },
        normals: { kind: 'normals', offsetBytes: 0, byteLength: 288, elementType: 'f32', count: 72 },
        indices: { kind: 'indices', offsetBytes: 0, byteLength: 144, elementType: 'u32', count: 36 },
        contentKey: `content-${id}`,
      })
      // Derive face ranges from the real BREP solid (same hash口径 as PartTopology).
      const solid = shape.id as BrepHandle
      const hashes = kernel.subShapeHashes(solid, 'face', HASH_UPPER_BOUND)
      rangesByMesh.set(id, hashes.map((h, i) => ({ faceGroupRow: i, faceHash: String(h), start: i * 2, count: 2 })))
      return { backend: 'occt-native', kind: 'mesh', id, generation: 1 }
    },
    meshInfo(mesh) {
      const info = infos.get(mesh.id)
      if (!info) throw new Error(`unknown mesh ${mesh.id}`)
      return info
    },
    retainMesh(mesh) { port.calls.retainMesh.push(mesh.id) },
    releaseMesh(mesh) { port.calls.releaseMesh.push(mesh.id); port.events.push(`release:${mesh.id}`) },
    meshFaceRanges(mesh) { return rangesByMesh.get(mesh.id) ?? [] },
    calls: {
      meshShapeHandle: [], releaseMesh: [], retainMesh: [], importModel: 0,
      layoutBuild: [], layoutRelease: [],
    },
    events: [],
    failOnMeshCall: null,
    solidOfShapeHandle,
    setImportResult(r) { importResult = r },
    layout: {
      async buildForMesh(mesh, options) {
        port.calls.layoutBuild.push({ mesh, deflection: options.deflection, source: options.source })
        const id = nextTopo.value++
        const topo: KernelHandle = { backend: 'occt-native', kind: 'topology', id, generation: 1 }
        layouts.push({ topology: topo, mesh, faceGroupCount: 6, edgeGroupCount: 12, polylinePointCount: 48, linearDeflection: options.deflection })
        return topo
      },
      info(topology) {
        const found = layouts.find((l) => l.topology.id === topology.id)
        if (!found) throw new Error(`unknown topology ${topology.id}`)
        return found
      },
      retain() {},
      release(topology) { port.calls.layoutRelease.push(topology.id); port.events.push(`layoutRelease:${topology.id}`) },
    },
  }
  if (opts.withLayout === false) {
    Object.assign(port, { meshTopology: undefined })
    delete (port as { meshTopology?: unknown }).meshTopology
  } else {
    Object.assign(port, { meshTopology: port.layout })
  }
  return port
}

const stubAssets = {
  async resolveByKey() { throw new Error('resolveByKey must not be called') },
  async resolveFile() { throw new Error('resolveFile must not be called') },
  async resolveUrl() { return new ArrayBuffer(0) },
  async resolveModelSource(key: string) {
    return { kind: 'nativeFile' as const, path: `/${key}`, fileName: key, format: 'step' as const }
  },
}

function makeRuntime(port: FakeHandlePort | undefined, displayMeshMode: 'arrays' | 'handle' | 'none' = 'handle'): CadRuntimeType {
  const ports: HostPorts = { events: { emit: () => {} }, assets: stubAssets as never }
  if (port) Object.assign(ports, { kernelHandles: port })
  const rt = createRuntime(ports, {}, { displayMeshMode })
  runtimes.push(rt)
  return rt
}

function catchError(fn: () => unknown): unknown {
  try { fn() } catch (e) { return e }
  return undefined
}

describe('displayMeshMode static gate', () => {
  it('throws E_HANDLE_DISPLAY_UNAVAILABLE without kernelHandles, with bad transport, or when supportsBrepEngine is false', () => {
    const e1 = catchError(() => makeRuntime(undefined))
    expect(e1).toBeInstanceOf(FaijsError)
    expect((e1 as FaijsError).code).toBe('E_HANDLE_DISPLAY_UNAVAILABLE')

    const e2 = catchError(() => makeRuntime(makePort({ meshTransport: 'websocket' })))
    expect((e2 as FaijsError).code).toBe('E_HANDLE_DISPLAY_UNAVAILABLE')

    const e3 = catchError(() => makeRuntime(makePort({ supportsEngine: false })))
    expect((e3 as FaijsError).code).toBe('E_HANDLE_DISPLAY_UNAVAILABLE')
  })

  it('default mode stays arrays and does not consult kernelHandles', async () => {
    const rt = makeRuntime(undefined, 'arrays')
    const res = await rt.execute('const a = cad.box(10, 10, 10)', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const shape = res.outputs.get('a' as PartName) as Shape
    expect(shape.positions.length).toBeGreaterThan(0)
    expect(shape.mesh).toBeUndefined()
  })

  it('CadRuntime constructor and createBareRuntime honor displayMeshMode; runtime-state helpers and registry peek work', () => {
    const port = makePort()
    const ports = { events: { emit: () => {} }, kernelHandles: port } as unknown as HostPorts
    const direct = new CadRuntime(ports, {}, { displayMeshMode: 'handle' })
    expect(direct).toBeInstanceOf(CadRuntime)
    direct.dispose()
    const bare = createBareRuntime(ports, {}, { displayMeshMode: 'handle' })
    expect(bare).toBeInstanceOf(CadRuntime)
    bare.dispose()

    expect(peekActiveBrepEngine()?.primitives).toBe(kernel)
    // runtime-state mode helpers (set then restore the fallback state to 'arrays')
    configureDisplayMeshMode('handle')
    expect(getDisplayMeshMode()).toBe('handle')
    configureDisplayMeshMode('arrays')
    expect(getDisplayMeshMode()).toBe('arrays')
  })
})

describe('handle display mode collect + getters', () => {
  it('materializes visible terminals via port.shapeHandleOf (real generation) and never writes JS arrays', async () => {
    const port = makePort()
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(10, 20, 30)', { topology: 'auto' })
    expect(res.failedAt, String(res.failedAt?.toString?.() ?? '')).toBeUndefined()
    const shape = res.outputs.get('a' as PartName) as Shape
    expect(shape.positions.length).toBe(0)
    expect(shape.indices.length).toBe(0)
    expect(shape.mesh?.kind).toBe('mesh')
    expect(isHandleTessShape(shape)).toBe(false)
    expect(port.calls.meshShapeHandle).toHaveLength(1)
    // shape handle generation comes from the port (7), not fabricated 0
    expect(port.calls.meshShapeHandle[0]!.shape.generation).toBe(7)
    expect(port.calls.meshShapeHandle[0]!.shape.id).toBe(Number(brepOf(shape)))
    // handle-mode primitive faceRanges come from port.meshFaceRanges (box = 6 faces)
    expect(shape.faceRanges?.length).toBe(6)
    // statement cache resolved with real meshInfo content key
    const entry = rt.getStatementCacheEntry('a' as PartName)
    expect(entry?.displayResolved).toBe(true)
    expect(entry?.outputContentKey).toBe(`content-${shape.mesh!.id}`)
    // topology never built from JS arrays in handle mode
    expect(res.topology).toBeUndefined()
    expect(res.topologyStatus?.['a']).toBe('not-built')
  })

  it('does not materialize hidden terminals; ensureDisplayMesh materializes on demand', async () => {
    const port = makePort()
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(10, 10, 10)\nconst b = cad.box(2, 2, 2)\nb.hide()', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const a = res.outputs.get('a' as PartName) as Shape
    const b = res.outputs.get('b' as PartName) as Shape
    expect(a.mesh?.kind).toBe('mesh')
    expect(b.mesh).toBeUndefined()
    expect(isHandleTessShape(b)).toBe(true)
    expect(port.calls.meshShapeHandle).toHaveLength(1)

    // sync getter refuses to resolve (no materialization, explicit error)
    const err = catchError(() => rt.getCachedOutput('b' as PartName))
    expect((err as FaijsError).code).toBe('E_DISPLAY_MESH_NOT_RESOLVED')

    const out = await rt.ensureDisplayMesh('b' as PartName)
    expect(out).toBe(b)
    expect(b.mesh?.kind).toBe('mesh')
    expect(port.calls.meshShapeHandle).toHaveLength(2)
    expect(rt.getCachedOutput('b' as PartName)).toBe(b)
    expect(rt.getStatementCacheEntry('b' as PartName)?.displayResolved).toBe(true)
    // idempotent second call: no extra mesh call
    await rt.ensureDisplayMesh('b' as PartName)
    expect(port.calls.meshShapeHandle).toHaveLength(2)
  })

  it('rolls back atomically when a later terminal materialization fails', async () => {
    const port = makePort()
    port.failOnMeshCall = 2
    const rt = makeRuntime(port)
    await expect(rt.execute('const a = cad.box(1, 1, 1)\nconst b = cad.box(2, 2, 2)', { topology: 'off' })).rejects.toThrow(/injected mesh failure/)
    // first created mesh was released, nothing left on shapes
    expect(port.calls.releaseMesh).toHaveLength(1)
    const de = (rt as unknown as { directExecutor: { getCtxVar(k: string): Shape | undefined } }).directExecutor
    const a = de.getCtxVar('a')
    expect(a?.mesh).toBeUndefined()
    expect(a && isHandleTessShape(a)).toBe(true)
  })

  it('legacy retessellate() and meshHandle() throw explicit mode errors in handle mode', async () => {
    const rt = makeRuntime(makePort())
    await expect(rt.retessellate([{ partName: asPartName('a'), density: { angularDeflection: 0.1, linearMode: 'absolute', linearDeflection: 0.1 } }])).rejects.toMatchObject({ code: 'E_DISPLAY_MESH_MODE' })
    expect(() => meshHandle(1 as unknown as BrepHandle)).toThrowError(/displayMeshMode "handle"/)
    // fromHandle produces a descriptor shell instead of tessellating
    const solid = kernel.makeBox(1, 1, 1)
    const s = fromHandle(solid)
    expect(s.positions.length).toBe(0)
    expect(isHandleTessShape(s)).toBe(true)
    kernel.release(solid)
  })
})

describe('retessellateHandles + topology layout lifecycle', () => {
  it('uses the port shape handle domain, reports topology status and reuses/releases layouts in order', async () => {
    const port = makePort()
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(10, 10, 10)', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const shape = res.outputs.get('a' as PartName) as Shape
    expect(res.topologyStatus?.['a']).toBe('not-built')

    const rr = await rt.retessellateHandles([{ partName: 'a', density: { angularDeflection: (2 * Math.PI) / 64, linearMode: 'bbox-relative' } }])
    const r0 = rr['a']!
    expect(r0.mesh?.kind).toBe('mesh')
    expect(r0.skipped).toBeUndefined()
    expect(r0.topology).toBeNull()
    expect(r0.topologyLayoutStatus).toBe('not-built')
    expect(port.calls.meshShapeHandle.at(-1)!.shape.generation).toBe(7)
    expect(port.calls.releaseMesh).toContain(port.calls.meshShapeHandle.length > 0 ? Number(port.calls.releaseMesh[0]) : -1)

    // same density → skipped, no extra mesh call
    const callsBefore = port.calls.meshShapeHandle.length
    const rr2 = await rt.retessellateHandles([{ partName: 'a', density: { angularDeflection: (2 * Math.PI) / 64, linearMode: 'bbox-relative' } }])
    expect(rr2['a']!.skipped).toBe('same-density')
    expect(port.calls.meshShapeHandle.length).toBe(callsBefore)

    // ensureDisplayTopology builds once and reuses
    const t1 = await rt.ensureDisplayTopology('a')
    expect(t1.topologyLayoutStatus).toBe('ready')
    expect(t1.topology.kind).toBe('topology')
    expect(t1.topologyRevision).toBeGreaterThan(0)
    expect(port.calls.layoutBuild).toHaveLength(1)
    expect(port.calls.layoutBuild[0]!.source).toBe('faijs:display-topology')
    expect(port.calls.layoutBuild[0]!.deflection).toBeCloseTo(Math.max(Math.sqrt(10 * 10 + 20 * 20 + 30 * 30) * 0.001, 0.01), 12)
    const t2 = await rt.ensureDisplayTopology('a')
    expect(t2.topology.id).toBe(t1.topology.id)
    expect(port.calls.layoutBuild).toHaveLength(1)
    expect(rt.getDisplayTopologyHandle('a')).toMatchObject({ topologyLayoutStatus: 'ready', topologyRevision: t1.topologyRevision })
    expect(rt.getTopologyStatus('a')).toBe('display-layout-only')

    // retessellateHandles: drop old layout BEFORE releasing the old mesh it references, bump revision.
    const oldMeshId = shape.mesh!.id
    const oldTopoId = t1.topology.id
    port.events.length = 0
    const rr3 = await rt.retessellateHandles([{ partName: 'a', density: { angularDeflection: 0.2, linearMode: 'absolute', linearDeflection: 0.05 } }])
    expect(rr3['a']!.mesh?.id).not.toBe(oldMeshId)
    const layoutRelIdx = port.events.indexOf(`layoutRelease:${oldTopoId}`)
    const meshRelIdx = port.events.indexOf(`release:${oldMeshId}`)
    expect(layoutRelIdx).toBeGreaterThanOrEqual(0)
    expect(meshRelIdx).toBeGreaterThan(layoutRelIdx)
    const after = rt.getDisplayTopologyHandle('a')
    expect(after.topology).toBeNull()
    expect(after.topologyLayoutStatus).toBe('not-built')
    expect(after.topologyRevision).toBeGreaterThan(t1.topologyRevision)

    // rebuild after mesh change uses the new mesh
    const t3 = await rt.ensureDisplayTopology('a')
    expect(t3.mesh.id).toBe(rr3['a']!.mesh!.id)
    expect(port.calls.layoutBuild).toHaveLength(2)
  })

  it('ensureDisplayTopology throws E_DISPLAY_TOPOLOGY_UNSUPPORTED without meshTopology and reports unsupported status', async () => {
    const port = makePort({ withLayout: false })
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(1, 1, 1)', { topology: 'auto' })
    expect(res.failedAt).toBeUndefined()
    expect(res.topologyStatus?.['a']).toBe('unsupported')
    expect(port.calls.meshShapeHandle[0]!.shape.generation).toBe(7)
    await expect(rt.ensureDisplayTopology('a')).rejects.toMatchObject({ code: 'E_DISPLAY_TOPOLOGY_UNSUPPORTED' })
    expect(rt.getDisplayTopologyHandle('a')).toMatchObject({ topology: null, topologyLayoutStatus: 'not-supported' })
  })

  it('explicit host-injected PartTopology stays ready and is not rebuilt', async () => {
    // Produce a real PartTopologyData with an arrays-mode runtime, then inject it into a handle runtime.
    const arraysRt = makeRuntime(undefined, 'arrays')
    const arrRes = await arraysRt.execute('const a = cad.box(1, 1, 1)', { topology: 'auto' })
    const arrTopo = arrRes.topology?.get('a' as PartName)
    expect(arrTopo).toBeDefined()

    const rt = makeRuntime(makePort())
    rt.setTopology(asPartName('a'), 'brep', arrTopo!.data as never)
    const before = (rt as unknown as { getTopology(p: string): unknown }).getTopology('a')
    expect(before).toBeDefined()
    const res = await rt.execute('const a = cad.box(1, 1, 1)', { topology: 'auto' })
    expect(res.failedAt).toBeUndefined()
    expect(res.topology?.has('a' as PartName)).toBe(true)
    expect(res.topologyStatus?.['a']).toBe('ready')
  })
})

describe('display crosswalk + resolveDisplayFaceHit', () => {
  it('maps face group rows to BREP faces and rejects stale hits', async () => {
    const port = makePort()
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(10, 10, 10)', { topology: 'off' })
    const shape = res.outputs.get('a' as PartName) as Shape
    const solid = brepOf(shape) as BrepHandle
    const cw = rt.getDisplayCrosswalk(shape)
    expect(cw).toBeDefined()
    expect(cw).toBeInstanceOf(DisplayCrosswalk)
    expect(shape[DISPLAY_CROSSWALK]).toBe(cw)
    expect(cw!.rows.length).toBe(6)
    expect(cw!.faceHashes().length).toBe(6)
    const faces = kernel.getSubShapes(solid, 'face')
    const hit = { mesh: { id: shape.mesh!.id, generation: shape.mesh!.generation }, faceGroupIndex: 2 }
    const resolvedHit = resolveDisplayFaceHit(shape, hit)
    expect(resolvedHit).toBeDefined()
    expect(resolvedHit!.faceIndex1).toBe(3)
    expect(resolvedHit!.faceHash).toBe(cw!.rows[2]!.faceHash)
    expect(kernel.isSame(resolvedHit!.brepHandle, faces[2]!)).toBe(true)
    expect(resolvedHit!.triangleStart).toBe(4)
    expect(resolvedHit!.triangleCount).toBe(2)
    // out-of-range group index and stale mesh generation → undefined
    expect(resolveDisplayFaceHit(shape, { ...hit, faceGroupIndex: 99 })).toBeUndefined()
    expect(resolveDisplayFaceHit(shape, { mesh: { id: hit.mesh.id, generation: hit.mesh.generation + 1 }, faceGroupIndex: 0 })).toBeUndefined()
    // missing/mismatched solid + spec validation on materializeHandleTessellation
    const shell = createHandleShapeShell({ solid, linearDeflection: 0.1, angularDeflection: 0.3 })
    expect(shell[BREP_HANDLE_TESS]).toBeDefined()
    await expect(materializeHandleTessellation(shell, port)).rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })
  })
})

describe('handle-mode cad.load alignment', () => {
  it('materializes compound leaves with <part>#<leafIndex> handles, and rejects SVG statically', async () => {
    const s1 = kernel.makeBox(10, 10, 10)
    const s2 = kernel.makeBox(4, 4, 4)
    const port = makePort()
    port.setImportResult({
      unit: 'mm', contentHash: 'h2', rootIndices: [0], assembly: { name: 'root', children: [{ name: 'A', partIndex: 0 }, { name: 'B', partIndex: 1 }] },
      parts: [
        { leafIndex: 0, parentIndex: null, labelId: 'l1', name: 'A', shape: { backend: 'occt-native', kind: 'shape', id: Number(s1), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
        { leafIndex: 1, parentIndex: null, labelId: 'l2', name: 'B', shape: { backend: 'occt-native', kind: 'shape', id: Number(s2), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
      ] as never,
    })
    const rt = makeRuntime(port)
    const res = await rt.execute("const m = cad.load({ file: 'asm.step' })", { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const comp = res.outputs.get('m' as PartName) as CompoundShape
    expect(comp.kind).toBe('compound')
    expect(comp.children).toHaveLength(2)
    for (const child of comp.children) {
      expect(child.positions.length).toBe(0)
      expect(child.mesh?.kind).toBe('mesh')
    }
    expect(rt.getDisplayTopologyHandle('m#0').topologyLayoutStatus).toBe('not-built')
    const t1 = await rt.ensureDisplayTopology('m#0')
    expect(t1.topologyLayoutStatus).toBe('ready')
    expect(t1.mesh.id).toBe(comp.children[0]!.mesh!.id)
    const t2 = await rt.ensureDisplayTopology('m#1')
    expect(t2.mesh.id).toBe(comp.children[1]!.mesh!.id)

    // Unsupported source extension is rejected statically (none of the JS SVG/DXF channel is used in handle mode)
    const svg = await rt.execute("const v = cad.load({ file: 'drawing.svg' })", { topology: 'off' })
    expect(svg.failedAt).toBeDefined()
    expect(['E_ARGS_FORM', 'E_IMPORT_FORMAT_UNSUPPORTED']).toContain(svg.failedAt?.code)

    // Declared format gate: a port that does not support the resolved format fails statically.
    const noStepPort = makePort()
    ;(noStepPort as { supportedModelFormats: ReadonlyArray<'brep'> }).supportedModelFormats = ['brep']
    const rt2 = makeRuntime(noStepPort)
    const unsupported = await rt2.execute("const q = cad.load({ file: 'part.step' })", { topology: 'off' })
    expect(unsupported.failedAt?.code).toBe('E_LOAD_XCAF_CHANNEL_UNAVAILABLE')
  })
})
describe('handle display mode coverage extensions', () => {
  it('validates displayMeshMode option, missing active engine and helper guards', async () => {
    const port = makePort()
    const ports = { events: { emit: () => {} }, kernelHandles: port } as unknown as HostPorts
    expect(() => createRuntime(ports, {}, { displayMeshMode: 'bogus' as never })).toThrowError(/displayMeshMode must be/)
    expect(() => configureDisplayMeshMode('bogus' as never)).toThrowError(/displayMeshMode must be/)
    configureDisplayMeshMode('arrays')
    __resetEngineRegistriesForTests()
    expect(peekActiveBrepEngine()).toBeUndefined()
    expect(() => createRuntime(ports, {}, { displayMeshMode: 'handle' })).toThrowError(/no active BREP engine/)
    await registerOcctBrepEngine()
    const eng = await getActiveBrepEngine()
    kernel = eng!.primitives as BrepEngineApi
  })

  it('supports deferred timing branch and sync/ensure getters in arrays mode', async () => {
    const ports = { events: { emit: () => {} }, assets: stubAssets as never } as unknown as HostPorts
    const deferred = createRuntime(ports, {}, { displayMeshMode: 'arrays', tessellationTiming: 'defer' })
    runtimes.push(deferred)
    const res = await deferred.execute('const d = cad.box(2, 2, 2)', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    expect(await deferred.ensureDisplayMesh('missing')).toBeUndefined()
    expect(await deferred.ensureDisplayMesh('d')).toBe(res.outputs.get('d' as PartName))

    configureTessellationTiming('eager')
  })

  it('getLiveOutput rejects unresolved intermediates in handle mode and resolves on demand', async () => {
    const port = makePort()
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(2, 2, 2)\nconst b = cad.translate(a, [3, 0, 0])', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const err = catchError(() => rt.getLiveOutput(asPartName('a')))
    expect((err as FaijsError).code).toBe('E_DISPLAY_MESH_NOT_RESOLVED')
    await rt.ensureDisplayMesh('a')
    expect(rt.getLiveOutput(asPartName('a'))?.mesh?.kind).toBe('mesh')
    expect(await rt.ensureDisplayMesh('unknown')).toBeUndefined()
  })

  it('handles hidden compound terminals: unresolved cache error, ensureDisplayMesh, leaf retessellation', async () => {
    const s1 = kernel.makeBox(10, 10, 10)
    const s2 = kernel.makeBox(4, 4, 4)
    const port = makePort()
    port.setImportResult({
      unit: '', contentHash: 'h3', rootIndices: [0], assembly: { name: 'root', children: [{ name: 'A', partIndex: 0 }, { name: 'B', partIndex: 1 }] },
      parts: [
        { leafIndex: 0, parentIndex: null, labelId: 'l1', name: '', shape: { backend: 'occt-native', kind: 'shape', id: Number(s1), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
        { leafIndex: 1, parentIndex: null, labelId: 'l2', name: 'B', shape: { backend: 'occt-native', kind: 'shape', id: Number(s2), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
      ] as never,
    })
    const rt = makeRuntime(port)
    const res = await rt.execute("const m = cad.load({ file: 'asm.step' })\nm.hide()", { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const comp = res.outputs.get('m' as PartName) as CompoundShape
    const cachedErr = catchError(() => rt.getCachedOutput('m' as PartName))
    expect((cachedErr as FaijsError).code).toBe('E_DISPLAY_MESH_NOT_RESOLVED')
    const out = await rt.ensureDisplayMesh('m') as CompoundShape
    expect(out.children.every((ch) => (ch as Shape).mesh?.kind === 'mesh')).toBe(true)
    expect(rt.getCachedOutput('m' as PartName)).toBe(comp)

    const rr = await rt.retessellateHandles([{ partName: 'm', density: { angularDeflection: 0.4, linearMode: 'absolute', linearDeflection: 0.2 } }])
    expect(rr['m']!.leaves).toHaveLength(2)
    for (const ch of comp.children) expect(isHandleTessShape(ch as Shape)).toBe(false)
    expect(() => rt.getCachedOutput('m' as PartName)).not.toThrow()
    const rr2 = await rt.retessellateHandles([{ partName: 'm', density: { angularDeflection: 0.4, linearMode: 'absolute', linearDeflection: 0.2 } }])
    expect(rr2['m']!.leaves?.every((l) => l.skipped === 'same-density')).toBe(true)

    // lookupDisplayShape leaf / compound branches via ensureDisplayTopology errors
    await expect(rt.ensureDisplayTopology('m#99')).rejects.toMatchObject({ code: 'E_DISPLAY_TOPOLOGY_NOT_FOUND' })
    await expect(rt.ensureDisplayTopology('m')).rejects.toMatchObject({ code: 'E_DISPLAY_TOPOLOGY_NOT_FOUND' })
    await expect(rt.ensureDisplayTopology('zzz')).rejects.toMatchObject({ code: 'E_DISPLAY_TOPOLOGY_NOT_FOUND' })
    const single = await rt.execute('const a = cad.box(1, 1, 1)', { topology: 'off' })
    expect(single.failedAt).toBeUndefined()
    await expect(rt.ensureDisplayTopology('a#0')).rejects.toMatchObject({ code: 'E_DISPLAY_TOPOLOGY_NOT_FOUND' })
  })

  it('ensureDisplayTopology covers arrays gate, missing port, unresolved mesh and stale layout cleanup', async () => {
    const arraysRt = makeRuntime(makePort({ withLayout: false }), 'arrays')
    await arraysRt.execute('const a = cad.box(1, 1, 1)', { topology: 'off' })
    await expect(arraysRt.ensureDisplayTopology('a')).rejects.toMatchObject({ code: 'E_DISPLAY_TOPOLOGY_UNSUPPORTED' })
    expect(arraysRt.getTopologyStatus('a')).toBe('unsupported')

    const port = makePort()
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(1, 1, 1)', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const shape = res.outputs.get('a' as PartName) as Shape
    expect(rt.getTopologyStatus('a')).toBe('not-built')
    const savedMesh = shape.mesh
    shape.mesh = undefined
    await expect(rt.ensureDisplayTopology('a')).rejects.toMatchObject({ code: 'E_DISPLAY_MESH_NOT_RESOLVED' })
    shape.mesh = savedMesh

    const portsRef = (rt as unknown as { ports: HostPorts }).ports
    const savedPort = portsRef.kernelHandles
    delete (portsRef as { kernelHandles?: unknown }).kernelHandles
    await expect(rt.ensureDisplayTopology('a')).rejects.toMatchObject({ code: 'E_HANDLE_DISPLAY_UNAVAILABLE' })
    portsRef.kernelHandles = savedPort

    const origBuild = port.layout.buildForMesh
    const origRelease = port.layout.release
    port.layout.buildForMesh = async (mesh, opts) => {
      shape.mesh = { backend: 'occt-native', kind: 'mesh', id: 99999, generation: 42 }
      return origBuild.call(port.layout, mesh, opts)
    }
    port.layout.release = () => { throw new Error('release boom') }
    await expect(rt.ensureDisplayTopology('a')).rejects.toMatchObject({ code: 'E_DISPLAY_TOPOLOGY_STALE' })
    port.layout.buildForMesh = origBuild
    port.layout.release = origRelease
    shape.mesh = savedMesh

    rt.setTopology(asPartName('a'), 'brep', { faces: [] } as never)
    expect(rt.getTopologyStatus('a')).toBe('ready')
  })

  it('rejects invalid shapeHandleOf results across materialize, retessellate and compound leaves', async () => {
    const badKindPort = makePort()
    badKindPort.shapeHandleOf = () => ({ backend: 'occt-native', kind: 'mesh', id: 1, generation: 1 })
    const rtBad = makeRuntime(badKindPort)
    await expect(rtBad.execute('const a = cad.box(1, 1, 1)', { topology: 'off' })).rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })

    const port = makePort()
    const rt = makeRuntime(port)
    const res = await rt.execute('const a = cad.box(1, 1, 1)', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const origShapeHandleOf = port.shapeHandleOf
    port.shapeHandleOf = () => undefined as never
    await expect(rt.retessellateHandles([{ partName: 'a', density: { angularDeflection: 0.5, linearMode: 'absolute', linearDeflection: 0.3 } }]))
      .rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })
    port.shapeHandleOf = () => ({ backend: 'occt-native', kind: 'mesh', id: 1, generation: 1 })
    await expect(rt.retessellateHandles([{ partName: 'a', density: { angularDeflection: 0.5, linearMode: 'absolute', linearDeflection: 0.3 } }]))
      .rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })
    port.shapeHandleOf = origShapeHandleOf

    // rollback release failure is swallowed while the original error propagates
    const failPort = makePort()
    failPort.failOnMeshCall = 2
    failPort.releaseMesh = () => { throw new Error('release boom') }
    const rtFail = makeRuntime(failPort)
    await expect(rtFail.execute('const a = cad.box(1, 1, 1)\nconst b = cad.box(2, 2, 2)', { topology: 'off' })).rejects.toThrow(/injected mesh failure/)

    // materializeHandleTessellation standalone checks on wrong port domains
    const solid = kernel.makeBox(1, 1, 1)
    const shell = fromHandle(solid)
    await expect(materializeHandleTessellation(shell, badKindPort)).rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })
    const undefShapeOf = makePort()
    ;(undefShapeOf.shapeHandleOf as unknown) = () => undefined
    await expect(materializeHandleTessellation(shell, undefShapeOf)).rejects.toThrow()
    await expect(materializeHandleTessellation(createHandleShapeShell({ solid, linearDeflection: 0.1, angularDeflection: 0.2 }), port))
      .rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })
    kernel.release(solid)

    // compound leaf shapeHandleOf failure covers leaf error branches
    const s1 = kernel.makeBox(2, 2, 2)
    const s2 = kernel.makeBox(3, 3, 3)
    const cp = makePort()
    cp.setImportResult({
      unit: 'mm', contentHash: 'hc', rootIndices: [0], assembly: { name: 'root', children: [{ name: 'A', partIndex: 0 }, { name: 'B', partIndex: 1 }] },
      parts: [
        { leafIndex: 0, parentIndex: null, labelId: 'l1', name: 'A', shape: { backend: 'occt-native', kind: 'shape', id: Number(s1), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
        { leafIndex: 1, parentIndex: null, labelId: 'l2', name: 'B', shape: { backend: 'occt-native', kind: 'shape', id: Number(s2), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
      ] as never,
    })
    const crt = makeRuntime(cp)
    const cres = await crt.execute("const m = cad.load({ file: 'a.step' })", { topology: 'off' })
    expect(cres.failedAt).toBeUndefined()
    cp.shapeHandleOf = () => undefined as never
    await expect(crt.retessellateHandles([{ partName: 'm', density: { angularDeflection: 0.5, linearMode: 'absolute', linearDeflection: 0.2 } }]))
      .rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })
    cp.shapeHandleOf = () => ({ backend: 'occt-native', kind: 'mesh', id: 1, generation: 1 })
    await expect(crt.retessellateHandles([{ partName: 'm', density: { angularDeflection: 0.5, linearMode: 'absolute', linearDeflection: 0.2 } }]))
      .rejects.toMatchObject({ code: 'E_HANDLE_SHAPE_MISMATCH' })
  })

  it('DisplayCrosswalk covers multi-group faces, unmapped ranges and invalid hits', () => {
    const solid = kernel.makeBox(1, 1, 1)
    const hashes = kernel.subShapeHashes(solid, 'face', HASH_UPPER_BOUND)
    const mesh: KernelHandle = { backend: 'occt-native', kind: 'mesh', id: 11, generation: 3 }
    const ranges: MeshFaceRange[] = [
      { faceGroupRow: 0, faceHash: String(hashes[0]), start: 10, count: 1 },
      { faceGroupRow: 1, faceHash: String(hashes[0]), start: 0, count: 2 },
      { faceGroupRow: 2, faceHash: 'unmapped', start: 50, count: 1 },
    ]
    const fakePort = { meshFaceRanges: () => ranges } as unknown as KernelMeshHandlePort
    const cw = DisplayCrosswalk.build(fakePort, kernel, solid, mesh)
    expect(cw.rows[0]!.faceGroupIndices).toEqual([0])
    expect(cw.rows[0]!.triangleStart).toBe(10)
    expect(cw.rows[0]!.triangleCount).toBe(1)
    expect(cw.resolve({ mesh, faceGroupIndex: 0 })?.faceIndex1).toBe(1)
    expect(cw.resolve(null as never)).toBeUndefined()
    expect(cw.resolve({ mesh: null } as never)).toBeUndefined()
    expect(cw.resolve({ mesh: { ...mesh, generation: 4 }, faceGroupIndex: 0 })).toBeUndefined()
    expect(cw.resolve({ mesh, faceGroupIndex: 1.5 })).toBeUndefined()
    expect(cw.resolve({ mesh, faceGroupIndex: -1 })).toBeUndefined()
    expect(cw.resolve({ mesh, faceGroupIndex: 1 })).toBeUndefined()
    expect(cw.resolve({ mesh, faceGroupIndex: 2 })).toBeUndefined()

    const shape = createHandleShapeShell({ solid, linearDeflection: 0.1, angularDeflection: 0.2 })
    expect(resolveDisplayFaceHit(shape, { mesh, faceGroupIndex: 0 })).toBeUndefined()
    shape[DISPLAY_CROSSWALK] = cw
    expect(resolveDisplayFaceHit(shape, { mesh, faceGroupIndex: 0 })).toBeUndefined()
    shape.mesh = mesh
    expect(resolveDisplayFaceHit(shape, { mesh: null as never, faceGroupIndex: 0 })).toBeUndefined()
    expect(resolveDisplayFaceHit(shape, { mesh, faceGroupIndex: 0 })?.faceIndex1).toBe(1)
    kernel.release(solid)
  })

  it('validates origin rules and handle import helpers', async () => {
    expect(isValidVariableName('ok_1')).toBe(true)
    expect(isValidVariableName('a\u200Cb')).toBe(true)
    // General-category escapes only (older V8 hosts reject \p{ID_Start}).
    expect(isValidVariableName('零件1')).toBe(true)
    expect(isValidVariableName('1bad')).toBe(false)
    expect(isValidVariableName('bad😀')).toBe(false)
    expect(isValidVariableName('')).toBe(false)
    expect(isValidVariableName(7)).toBe(false)
    expect(isValidVariableName('1bad')).toBe(false)
    expect(isValidVariableName('bad name')).toBe(false)
    expect(() => normalizeExportedOriginName('')).toThrow(/E_TOPO_ORIGIN_INVALID/)
    expect(() => normalizeExportedOriginName('a\u0001b')).toThrow(/E_TOPO_ORIGIN_INVALID/)
    expect(() => normalizeExportedOriginName('var:x')).toThrow(/E_TOPO_ORIGIN_INVALID/)
    expect(() => normalizeExportedOriginName('stmt:x')).toThrow(/E_TOPO_ORIGIN_INVALID/)
    expect(() => normalizeExportedOriginName('fcstd:Box001')).toThrow(/E_TOPO_ORIGIN_INVALID/)
    expect(() => normalizeExportedOriginName('1bad')).toThrow(/E_TOPO_ORIGIN_INVALID/)
    expect(() => normalizeExportedOriginName('s12')).toThrow(/E_TOPO_ORIGIN_LEGACY/)
    expect(normalizeExportedOriginName('ok_1')).toBe('ok_1')
    for (const bad of [null, undefined, 'a\0b', 'stmt:x', 'var:1bad', 'nocolon', 'var:ok_1', 'fcstd:Box001', {}, []]) {
      expect(() => assertRuntimeOriginShape(bad)).toThrow(/E_TOPO_ORIGIN_INVALID/)
    }
    expect(() => assertRuntimeOriginShape('s12')).toThrow(/E_TOPO_ORIGIN_LEGACY/)
    expect(() => assertRuntimeOriginShape(fakeOriginShape())).not.toThrow()

    const port = makePort()
    await expect(importModelViaHandlePort(port, null, 'a.step', 'import_step')).rejects.toMatchObject({ code: 'E_OP_FAILED' })
    const noImport = makePort()
    ;(noImport.capabilities as { supportsModelSourceImport: boolean }).supportsModelSourceImport = false
    await expect(importModelViaHandlePort(noImport, stubAssets as never, 'a.step', 'import_step')).rejects.toMatchObject({ code: 'E_OP_FAILED' })
    await expect(importModelViaHandlePort(port, stubAssets as never, 'a.step', 'import_step', { allowedFormats: ['brep'] }))
      .rejects.toMatchObject({ code: 'E_IMPORT_FORMAT_UNSUPPORTED' })
    port.setImportResult({ unit: '', contentHash: 'h', rootIndices: [], parts: [] })
    await expect(importModelViaHandlePort(port, stubAssets as never, 'a.step', 'import_step')).rejects.toMatchObject({ code: 'E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY' })
    const solid = kernel.makeBox(1, 1, 1)
    const data = handleImportResultToData(kernel, {
      unit: '', contentHash: 'h', rootIndices: [0],
      parts: [{ leafIndex: 0, parentIndex: null, labelId: 'l', name: '', shape: { backend: 'occt-native', kind: 'shape', id: Number(solid), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] as never,
    }, { mode: 'arrays' })
    expect(data.parts[0]!.name).toBe('imported:0')
    expect(data.unit).toBe('mm')
    kernel.release(solid)
  })

  it('routes import_step/import_brep/load through the handle import port and rejects inline or unsupported formats', async () => {
    const solid = kernel.makeBox(2, 2, 2)
    const port = makePort()
    port.setImportResult({
      unit: 'mm', contentHash: 'h4', rootIndices: [0],
      parts: [{ leafIndex: 0, parentIndex: null, labelId: 'l1', name: 'A', shape: { backend: 'occt-native', kind: 'shape', id: Number(solid), generation: 1 }, localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] as never,
    })
    const rt = makeRuntime(port)
    const step = await rt.execute("const s = cad.load({ file: 'part.step' })", { topology: 'off' })
    expect(step.failedAt).toBeUndefined()
    const inline = await rt.execute("const b = cad.import_brep({ text: 'BREP' })", { topology: 'off' })
    expect(inline.failedAt?.code).toBe('E_IMPORT_FORMAT_UNSUPPORTED')
    const unsupported = await rt.execute("const d = cad.load({ file: 'part.stl' })", { topology: 'off' })
    expect(unsupported.failedAt?.code).toBe('E_ARGS_FORM')
    const badAsset = await rt.execute("const b2 = cad.import_brep({ asset: 'part.brep' })", { topology: 'off' })
    expect(badAsset.failedAt?.code).toBe('E_IMPORT_FORMAT_UNSUPPORTED')
    kernel.release(solid)
  })
})

describe('R6.2 production pickup alignment + face-hit path', () => {
  it('DisplayCrosswalk faceIndex1, SelectorRuntime rowIndex and journal ordinal agree on real OCCT shapes', async () => {
    const scripts = [
      'const part0 = cad.box(10, 20, 30)',
      "const b = cad.box(10, 10, 10)\nconst part0 = cad.fillet(b, { edges: 'all', radius: 1 })",
      "const b = cad.box(20, 20, 10)\nconst part0 = cad.shell(b, { openFaces: ['>Z'], thickness: 1 })",
      'const a = cad.box(10, 10, 10)\nconst b = cad.box(10, 10, 10, { pnt: [5, 5, 5] })\nconst part0 = cad.union(a, b)',
      'const part0 = cad.cylinder(5, 12)',
      'const part0 = cad.sphere(6)',
    ]
    for (const script of scripts) {
      const port = makePort()
      const rt = makeRuntime(port)
      const res = await rt.execute(script, { topology: 'off' })
      expect(res.failedAt, script).toBeUndefined()
      const shape = res.outputs.get(asPartName('part0')) as Shape
      const solid = brepOf(shape) as BrepHandle
      const selector = rt.buildBrepTopology(asPartName('part0'))
      expect(selector, script).toBeDefined()
      const cw = rt.getDisplayCrosswalk(shape)
      expect(cw, script).toBeDefined()
      const journal = journalOfShape(shape as unknown as object)
      expect(journal, script).toBeDefined()
      const faces = kernel.getSubShapes(solid, 'face')
      const edges = kernel.getSubShapes(solid, 'edge')
      expect(cw!.rows.length, script).toBe(faces.length)
      expect(selector!.faces.length, script).toBe(faces.length)
      for (let i = 0; i < faces.length; i++) {
        expect(cw!.rows[i]!.faceIndex1, script).toBe(i + 1)
        expect(kernel.isSame(cw!.rows[i]!.brepHandle, faces[i]!), script).toBe(true)
        const faceRow = selector!.faceReferenceByRowIndex.get(i)
        expect(faceRow?.rowIndex, `${script} face row ${i}`).toBe(i)
        const hit = findByOrdinal(journal!, 'face', i)
        if (!hit || 'ambiguous' in hit) {
          // Unsupported shape-specific faces keep no fabricated journal role;
          // production face-hit pickup must return undefined for them.
          expect(rt.resolvePickedFaceHit(
            'part0',
            { mesh: { id: shape.mesh!.id, generation: shape.mesh!.generation }, faceGroupIndex: i },
            'o1',
          ), `${script} untracked face hit ${i}`).toBeUndefined()
          continue
        }
        expect(hit.entity.ordinals[0], script).toBe(i)
        const key: TopoKey = { kind: 'face', origin: shape, role: hit.entity.role }
        // Anchor lookup returns ambiguous for duplicate roles (e.g. a union of
        // two boxes keeps one `left` face from each input); bridge stays silent.
        if (findByRole(journal!, 'face', hit.entity.role).length > 1) {
          expect(rt.resolvePickToReference('part0', 'o1', key), `${script} ambiguous face bridge ${i}`).toBeUndefined()
          expect(rt.resolvePickedFaceHit(
            'part0',
            { mesh: { id: shape.mesh!.id, generation: shape.mesh!.generation }, faceGroupIndex: i },
            'o1',
          ), `${script} ambiguous face hit ${i}`).toBeUndefined()
          continue
        }
        expect(rt.resolvePickToReference('part0', 'o1', key), `${script} face bridge ${i}`).toBe(faceRow!.id)
        // Production display hit path: crosswalk faceIndex1 -> BREP face -> TopoKey.
        const picked = rt.resolvePickedFaceHit(
          'part0',
          { mesh: { id: shape.mesh!.id, generation: shape.mesh!.generation }, faceGroupIndex: i },
          'o1',
        )
        expect(picked, `${script} face hit ${i}`).toEqual(key)
        const resolved = resolveTopoKey(key, { shape, kernel, journal: journal! })
        expect(kernel.isSame(resolved as BrepHandle, faces[i]!), `${script} face handle ${i}`).toBe(true)
      }
      for (let i = 0; i < selector!.edges.length; i++) {
        const edgeRow = selector!.edgeReferenceByRowIndex.get(i)
        expect(edgeRow?.rowIndex, `${script} edge row ${i}`).toBe(i)
        const hit = findByOrdinal(journal!, 'edge', i)
        if (!hit || 'ambiguous' in hit) {
          expect(rt.resolvePickedReference('part0', edgeRow!.id, 'o1'), `${script} untracked edge pick ${i}`)
            .toBeUndefined()
          continue
        }
        expect(hit.entity.ordinals[0], script).toBe(i)
        const key: TopoKey = { kind: 'edge', origin: shape, role: hit.entity.role }
        if (findByRole(journal!, 'edge', hit.entity.role).length > 1) {
          expect(rt.resolvePickToReference('part0', 'o1', key), `${script} ambiguous edge bridge ${i}`).toBeUndefined()
          expect(rt.resolvePickedReference('part0', edgeRow!.id, 'o1'), `${script} ambiguous edge pick ${i}`).toBeUndefined()
          continue
        }
        expect(rt.resolvePickToReference('part0', 'o1', key), `${script} edge bridge ${i}`).toBe(edgeRow!.id)
        expect(rt.resolvePickedReference('part0', edgeRow!.id, 'o1'), `${script} edge pick ${i}`).toEqual(key)
        const resolved = resolveTopoKey(key, { shape, kernel, journal: journal! })
        expect(edges.some((e) => kernel.isSame(e, resolved as BrepHandle)), `${script} edge handle ${i}`).toBe(true)
      }
      for (let i = 0; i < selector!.vertices.length; i++) {
        const vertexRow = selector!.vertexReferenceByRowIndex.get(i)
        expect(vertexRow?.rowIndex, `${script} vertex row ${i}`).toBe(i)
        const hit = findByOrdinal(journal!, 'vertex', i)
        if (!hit || 'ambiguous' in hit) {
          expect(rt.resolvePickedReference('part0', vertexRow!.id, 'o1'), `${script} untracked vertex pick ${i}`)
            .toBeUndefined()
          continue
        }
        expect(hit.entity.ordinals[0], script).toBe(i)
        const key: TopoKey = { kind: 'vertex', origin: shape, role: hit.entity.role }
        if (findByRole(journal!, 'vertex', hit.entity.role).length > 1) {
          expect(rt.resolvePickToReference('part0', 'o1', key), `${script} ambiguous vertex bridge ${i}`).toBeUndefined()
          expect(rt.resolvePickedReference('part0', vertexRow!.id, 'o1'), `${script} ambiguous vertex pick ${i}`).toBeUndefined()
          continue
        }
        expect(rt.resolvePickToReference('part0', 'o1', key), `${script} vertex bridge ${i}`).toBe(vertexRow!.id)
        expect(rt.resolvePickedReference('part0', vertexRow!.id, 'o1'), `${script} vertex pick ${i}`).toEqual(key)
      }
      // Stale mesh generation face hit is rejected through the production path.
      expect(rt.resolvePickedFaceHit(
        'part0',
        { mesh: { id: shape.mesh!.id, generation: shape.mesh!.generation + 1 }, faceGroupIndex: 0 },
        'o1',
      )).toBeUndefined()
      rt.dispose()
    }
  }, 180_000)
})

describe('displayMeshMode none + non-solid handle import (P1)', () => {
  it('none mode accepts shell outputs without materializing display meshes, and ensureDisplayMesh works on demand', async () => {
    const port = makePort({ withLayout: true })
    const rt = makeRuntime(port, 'none')
    expect(rt.getDisplayMeshMode()).toBe('none')
    const res = await rt.execute('const a = cad.box(10, 20, 30)', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    expect(port.calls.meshShapeHandle.length).toBe(0)
    const shape = rt.getLiveOutput('a' as PartName) as Shape
    expect(shape).toBeTruthy()
    expect(shape.mesh).toBeUndefined()
    expect(rt.getCachedOutput('a' as PartName)).toBe(shape)
    await rt.ensureDisplayMesh('a')
    expect(port.calls.meshShapeHandle.length).toBeGreaterThan(0)
    const updated = rt.getLiveOutput('a' as PartName) as Shape
    expect(updated.mesh).toBeDefined()
  })

  it('none mode rejects retessellate and meshHandle entry points', async () => {
    const port = makePort({ withLayout: true })
    const rt = makeRuntime(port, 'none')
    const res = await rt.execute('const a = cad.box(5, 5, 5)', { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    await expect(rt.retessellate([])).rejects.toThrow(/arrays/)
    expect(() => meshHandle(rt.getLiveOutput('a' as PartName)!)).toThrowError(/displayMeshMode|handle|none/)
    await expect(rt.ensureDisplayTopology('a')).resolves.toBeTruthy()
  })

  it('handle import keeps non-solid leaf parts only when nonSolidImport capability is true', async () => {
    const port = makePort()
    port.setImportResult({
      unit: 'mm',
      contentHash: 'wire',
      parts: [{ index: 0, name: 'wire0', color: null, kind: 'wire', solidCount: 0 } as never],
      rootIndices: [0],
    })
    await expect(importModelViaHandlePort(port, stubAssets as never, '/x.step', 'load'))
      .resolves.toBeTruthy()
    ;(port.capabilities as { nonSolidImport?: boolean }).nonSolidImport = false
    await expect(importModelViaHandlePort(port, stubAssets as never, '/x.step', 'load'))
      .rejects.toMatchObject({ code: 'E_LOAD_NON_SOLID_UNSUPPORTED' })
    ;(port.capabilities as { nonSolidImport?: boolean }).nonSolidImport = true
    port.setImportResult({ unit: 'mm', contentHash: 'empty', parts: [], rootIndices: [] })
    await expect(importModelViaHandlePort(port, stubAssets as never, '/x.step', 'load'))
      .rejects.toMatchObject({ code: 'E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY' })
  })
})

describe('displayMeshMode none — P1 acceptance matrix (§3.4)', () => {
  const boxBossBytes = (() => {
    const b = readFileSync(new URL('../../../fixtures/data/box_boss.step', import.meta.url))
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
  })()

  function makeNoneRuntimeWithAssets(port: FakeHandlePort, mode: 'none' | 'arrays' = 'none'): CadRuntimeType {
    const assets = {
      async resolveByKey() { return { bytes: boxBossBytes } },
      async resolveFile() { return boxBossBytes },
      async resolveUrl() { return boxBossBytes },
    }
    const ports = { events: { emit: () => {} }, hostEnv: 'node', assets, kernelHandles: port } as unknown as HostPorts
    const rt = createRuntime(ports, {}, { displayMeshMode: mode })
    runtimes.push(rt)
    return rt
  }

  it('clean session A: load + box/fillet/cut/exportStep never materializes meshes', async () => {
    const port = makePort()
    const rt = makeNoneRuntimeWithAssets(port, 'none')
    const res = await rt.execute(
      "const loaded = cad.load({ file: 'box_boss.step' })\n" +
      'const b = cad.box(20, 10, 5)\n' +
      "const f = cad.fillet(b, { edges: 'all', radius: 1 })\n" +
      'const c = cad.box(4, 4, 20, { pnt: [8, 3, -5] })\n' +
      'const part = cad.cut(f, c)\n' +
      'const exported = cad.exportStep(part)',
      { topology: 'auto' },
    )
    expect(res.failedAt, String(res.failedAt?.message ?? '')).toBeUndefined()
    expect(port.calls.meshShapeHandle).toHaveLength(0)
    expect(port.calls.layoutBuild).toHaveLength(0)
    expect(port.calls.releaseMesh).toHaveLength(0)
    for (const name of ['loaded', 'b', 'f', 'c', 'part']) {
      const shape = rt.getLiveOutput(asPartName(name)) as Shape
      expect(shape, name).toBeTruthy()
      expect(shape.mesh, name).toBeUndefined()
      expect(shape.positions.length, name).toBe(0)
      expect(shape.indices.length, name).toBe(0)
      expect(isHandleTessShape(shape), name).toBe(true)
      expect(rt.getCachedOutput(asPartName(name)), name).toBe(shape)
      expect(rt.getDisplayCrosswalk(shape), name).toBeUndefined()
    }
    const part = rt.getLiveOutput(asPartName('part')) as Shape
    const errMesh = catchError(() => meshHandle(brepOf(part) as BrepHandle))
    expect((errMesh as FaijsError).code).toBe('E_DISPLAY_MESH_MODE')
    await expect(rt.retessellate([{ partName: asPartName('part') } as never])).rejects.toMatchObject({ code: 'E_DISPLAY_MESH_MODE' })
    expect(res.topologyStatus?.['part']).toBe('not-built')
    const text = res.activeValues?.get(asPartName('exported'))
    expect(typeof text).toBe('string')
    expect(String(text)).toMatch(/^ISO-10303-21;/)
    expect(port.calls.meshShapeHandle).toHaveLength(0)
    rt.dispose()
    expect(port.calls.meshShapeHandle).toHaveLength(0)
    expect(port.calls.releaseMesh).toHaveLength(0)
  })

  it('numeric queries and exported STEP are equivalent to arrays mode', async () => {
    const script =
      "const loaded = cad.load({ file: 'box_boss.step' })\n" +
      'const b = cad.box(20, 10, 5)\n' +
      "const f = cad.fillet(b, { edges: 'all', radius: 1 })\n" +
      'const c = cad.box(4, 4, 20, { pnt: [8, 3, -5] })\n' +
      'const part = cad.cut(f, c)\n' +
      'let vol = cad.volume(part)\n' +
      'let area = cad.area(part)\n' +
      'let bb = cad.bounds3D(part)\n' +
      'let com = cad.centerOfMass(part)\n' +
      'let lvol = cad.volume(loaded)\n' +
      'let lbb = cad.bounds3D(loaded)\n' +
      'let stepText = cad.exportStep(part)'
    const arraysRt = makeNoneRuntimeWithAssets(makePort(), 'arrays')
    const arraysRes = await arraysRt.execute(script, { topology: 'off' })
    expect(arraysRes.failedAt, String(arraysRes.failedAt?.message ?? '')).toBeUndefined()
    const nonePort = makePort()
    const noneRt = makeNoneRuntimeWithAssets(nonePort, 'none')
    const noneRes = await noneRt.execute(script, { topology: 'off' })
    expect(noneRes.failedAt, String(noneRes.failedAt?.message ?? '')).toBeUndefined()
    expect(nonePort.calls.meshShapeHandle).toHaveLength(0)
    const num = (r: typeof arraysRes, key: string): number => Number(r.activeValues?.get(asPartName(key)))
    for (const key of ['vol', 'area', 'lvol']) {
      expect(Math.abs(num(noneRes, key) - num(arraysRes, key)), key).toBeLessThanOrEqual(1e-5)
    }
    const vec = (r: typeof arraysRes, key: string): number[] => {
      const v = r.activeValues?.get(asPartName(key)) as { min?: number[]; max?: number[]; x?: number; y?: number; z?: number } | number[] | undefined
      if (Array.isArray(v)) return v
      if (v && Array.isArray(v.min) && Array.isArray(v.max)) return [...v.min, ...v.max]
      if (v && typeof v.x === 'number') return [v.x, v.y as number, v.z as number]
      return []
    }
    for (const key of ['bb', 'com', 'lbb']) {
      const a = vec(arraysRes, key), b = vec(noneRes, key)
      expect(b, key).toHaveLength(a.length)
      for (let i = 0; i < a.length; i++) expect(Math.abs(b[i]! - a[i]!), `${key}[${i}]`).toBeLessThanOrEqual(1e-5)
    }
    const textA = String(arraysRes.activeValues?.get(asPartName('stepText')))
    const textB = String(noneRes.activeValues?.get(asPartName('stepText')))
    expect(textA).toMatch(/^ISO-10303-21;/)
    expect(textB).toMatch(/^ISO-10303-21;/)
    const cmp = await compareStepBuffers(
      { data: new TextEncoder().encode(textA), label: 'arrays.step' },
      { data: new TextEncoder().encode(textB), label: 'none.step' },
    )
    expect(cmp.equivalent, JSON.stringify({ labelA: cmp.labelA, labelB: cmp.labelB, equivalent: cmp.equivalent })).toBe(true)
  })

  it('explicit materialization session B: ensureDisplayMesh/Crosswalk/Topology, retessellateHandles swap + dispose release', async () => {
    const port = makePort({ withLayout: true })
    const rt = makeNoneRuntimeWithAssets(port, 'none')
    const res = await rt.execute('const part = cad.box(10, 20, 30)', { topology: 'auto' })
    expect(res.failedAt).toBeUndefined()
    expect(port.calls.meshShapeHandle).toHaveLength(0)
    const part = rt.getCachedOutput(asPartName('part')) as Shape
    expect(part.mesh).toBeUndefined()
    expect(isHandleTessShape(part)).toBe(true)
    expect(rt.getDisplayCrosswalk(part)).toBeUndefined()

    const out = await rt.ensureDisplayMesh(asPartName('part')) as Shape
    expect(out).toBe(part)
    expect(part.mesh?.kind).toBe('mesh')
    expect(isHandleTessShape(part)).toBe(false)
    expect(port.calls.meshShapeHandle).toHaveLength(1)
    expect(port.meshInfo(part.mesh!).triangleCount).toBeGreaterThan(0)
    expect(rt.getDisplayCrosswalk(part)).toBeDefined()
    const topo = await rt.ensureDisplayTopology('part')
    expect(topo.topologyLayoutStatus).toBe('ready')
    expect(port.calls.layoutBuild).toHaveLength(1)

    const oldMeshId = part.mesh!.id
    const rr = await rt.retessellateHandles([{ partName: asPartName('part'), density: { angularDeflection: 0.2, linearMode: 'absolute', linearDeflection: 0.05 } }])
    expect(rr['part']!.mesh?.id).not.toBe(oldMeshId)
    expect(port.calls.releaseMesh).toContain(oldMeshId)
    const newMeshId = part.mesh!.id
    expect(rt.getCachedOutput(asPartName('part'))).toBe(part)
    rt.dispose()
    expect(port.calls.releaseMesh).toContain(newMeshId)
    expect(port.calls.layoutRelease).toContain(topo.topology.id)
  })

  it('static gate: none requires kernelHandles / compatible engine / valid transport; mode helpers round-trip', () => {
    const portsNoPort = { events: { emit: () => {} } } as unknown as HostPorts
    const eNoPort = catchError(() => createRuntime(portsNoPort, {}, { displayMeshMode: 'none' }))
    expect((eNoPort as FaijsError).code).toBe('E_HANDLE_DISPLAY_UNAVAILABLE')
    expect((eNoPort as FaijsError).message).toContain('displayMeshMode "none"')
    const badEngine = makePort({ supportsEngine: false })
    const portsBadEngine = { events: { emit: () => {} }, kernelHandles: badEngine } as unknown as HostPorts
    const eBadEngine = catchError(() => createRuntime(portsBadEngine, {}, { displayMeshMode: 'none' }))
    expect((eBadEngine as FaijsError).code).toBe('E_HANDLE_DISPLAY_UNAVAILABLE')
    expect((eBadEngine as FaijsError).message).toContain('displayMeshMode "none"')
    const badTransport = makePort({ meshTransport: 'websocket' })
    const portsBadTransport = { events: { emit: () => {} }, kernelHandles: badTransport } as unknown as HostPorts
    const eBadTransport = catchError(() => createRuntime(portsBadTransport, {}, { displayMeshMode: 'none' }))
    expect((eBadTransport as FaijsError).code).toBe('E_HANDLE_DISPLAY_UNAVAILABLE')
    expect((eBadTransport as FaijsError).message).toContain('displayMeshMode "none"')
    configureDisplayMeshMode('none')
    expect(getDisplayMeshMode()).toBe('none')
    configureDisplayMeshMode('arrays')
    expect(getDisplayMeshMode()).toBe('arrays')
  })
})