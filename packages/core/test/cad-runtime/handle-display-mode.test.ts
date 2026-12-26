/**
 * Handle display mode (`displayMeshMode: 'handle'`) — H0/H1/H2 coverage:
 * static gating, handle-shell ops, collect-time terminal materialization, on-demand
 * ensureDisplayMesh, sync getter errors, legacy retessellate/meshHandle mode errors,
 * retessellateHandles handle domain, topology status + display topology layouts,
 * display crosswalk + hit resolution, handle-mode load alignment, atomic rollback.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createRuntime, createBareRuntime, CadRuntime, type CadRuntime as CadRuntimeType } from '../../src/cad-runtime/runtime'
import { createHandleShapeShell, materializeHandleTessellation, isHandleTessShape } from '../../src/brep/deferred-tess'
import { meshHandle, fromHandle } from '../../src/brep/handle-bridge'
import { DisplayCrosswalk, resolveDisplayFaceHit } from '../../src/topology/display-crosswalk'
import { BREP_HANDLE_TESS, DISPLAY_CROSSWALK } from '../../src/shape/types'
import { configureDisplayMeshMode, getDisplayMeshMode } from '../../src/runtime-state'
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
    capabilities: { meshTransport: (opts.meshTransport ?? 'native-buffer') as never, supportsModelSourceImport: true, limits: {} },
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
    return { kind: 'assetBytes' as const, assetKey: key, fileName: key, format: 'step' as const }
  },
}

function makeRuntime(port: FakeHandlePort | undefined, displayMeshMode: 'arrays' | 'handle' = 'handle'): CadRuntimeType {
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
    expect(unsupported.failedAt?.code).toBe('E_IMPORT_FORMAT_UNSUPPORTED')
  })
})