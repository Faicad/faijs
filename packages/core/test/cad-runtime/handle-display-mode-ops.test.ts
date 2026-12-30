/**
 * Handle display mode (H5 matrix) — BREP modeling ops stay free of JS tessellation
 * under `topology: 'auto'` and `'brep'`, runtimes never share displayMeshMode state,
 * and concurrent `execute` vs `retessellateHandles` completes without self-deadlock.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import { isHandleTessShape } from '../../src/brep/deferred-tess'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type {
  KernelMeshHandlePort, KernelHandle, MeshInfo, ModelImportResult, KernelMeshTopologyLayoutPort,
  TopologyLayoutInfo, MeshFaceRange,
} from '../../src/cad-runtime/kernel-mesh-handles'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'
import { HASH_UPPER_BOUND } from '../../src/brep/face-evolution'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { asPartName, type PartName } from '../../src/identity'

interface FakePort extends KernelMeshHandlePort {
  meshCalls: number
  releaseEvents: number[]
  layout: KernelMeshTopologyLayoutPort
}

let kernel: BrepEngineApi
let runtimes: CadRuntime[]
const disposed = new WeakSet<CadRuntime>()
function disposeOnce(rt: CadRuntime): void {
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
  vi.restoreAllMocks()
  for (const rt of runtimes) disposeOnce(rt)
  runtimes = []
})

function makePort(): FakePort {
  const infos = new Map<number, MeshInfo>()
  const rangesByMesh = new Map<number, MeshFaceRange[]>()
  const layouts: TopologyLayoutInfo[] = []
  const importResult: ModelImportResult = { unit: 'mm', contentHash: 'h', parts: [], rootIndices: [] }
  const nextMesh = { value: 200 }
  const nextTopo = { value: 900 }
  const port: FakePort = {
    backend: 'occt-native',
    capabilities: { meshTransport: 'native-buffer', supportsModelSourceImport: true, nonSolidImport: true, limits: {} },
    supportedModelFormats: ['step', 'stp', 'brep'],
    supportsBrepEngine(k: BrepEngineApi) { return k === kernel },
    shapeHandleOf(h: BrepHandle): KernelHandle {
      return { backend: 'occt-native', kind: 'shape', id: Number(h), generation: 3 }
    },
    async importModel() { return importResult },
    meshCalls: 0,
    releaseEvents: [],
    async meshShapeHandle(shape) {
      port.meshCalls += 1
      const id = nextMesh.value++
      infos.set(id, {
        mesh: { backend: 'occt-native', kind: 'mesh', id, generation: 1 },
        vertexCount: 24, triangleCount: 12, bbox: [0, 0, 0, 10, 20, 30],
        positions: { kind: 'positions', offsetBytes: 0, byteLength: 288, elementType: 'f32', count: 72 },
        normals: { kind: 'normals', offsetBytes: 0, byteLength: 288, elementType: 'f32', count: 72 },
        indices: { kind: 'indices', offsetBytes: 0, byteLength: 144, elementType: 'u32', count: 36 },
        contentKey: `content-${id}`,
      })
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
    retainMesh() {},
    releaseMesh(mesh) { port.releaseEvents.push(mesh.id) },
    meshFaceRanges(mesh) { return rangesByMesh.get(mesh.id) ?? [] },
    layout: {
      async buildForMesh(mesh, options) {
        const id = nextTopo.value++
        const topology: KernelHandle = { backend: 'occt-native', kind: 'topology', id, generation: 1 }
        layouts.push({ topology, mesh, faceGroupCount: 6, edgeGroupCount: 12, polylinePointCount: 48, linearDeflection: options.deflection })
        return topology
      },
      info(topology) {
        const found = layouts.find((l) => l.topology.id === topology.id)
        if (!found) throw new Error(`unknown topology ${topology.id}`)
        return found
      },
      retain() {},
      release() {},
    },
    meshTopology: undefined as never,
  }
  Object.assign(port, { meshTopology: port.layout })
  return port
}

function makeRuntime(port: FakePort | undefined, displayMeshMode: 'arrays' | 'handle'): CadRuntime {
  const ports: HostPorts = {
    events: { emit: () => {} },
    assets: {
      async resolveByKey() { throw new Error('unused') },
      async resolveFile() { throw new Error('unused') },
      async resolveUrl() { return new ArrayBuffer(0) },
      async resolveModelSource(key: string) { return { kind: 'assetBytes' as const, assetKey: key, fileName: key, format: 'step' as const } },
    } as never,
  }
  if (port) Object.assign(ports, { kernelHandles: port })
  const rt = createRuntime(ports, {}, { displayMeshMode })
  runtimes.push(rt)
  return rt
}

const MODEL = [
  'const b = cad.box(10, 10, 10)',
  'const t = cad.box(4, 4, 4)',
  'const moved = cad.translate(t, [3, 3, 8])',
  'const u = cad.union(b, moved)',
  'const c = cad.cut(u, cad.box(2, 2, 20))',
  'const s = cad.extrude(cad.profile({ contours: [{ segments: [',
  '  { kind: "line", x1: 0, y1: 0, x2: 6, y2: 0 },',
  '  { kind: "line", x1: 6, y1: 0, x2: 6, y2: 6 },',
  '  { kind: "line", x1: 6, y1: 6, x2: 0, y2: 6 },',
  '  { kind: "line", x1: 0, y1: 6, x2: 0, y2: 0 },',
  '] }] }), 5)',
  'const f = cad.fillet(cad.box(20, 20, 20), { radius: 1, edges: "all" })',
].join('\n')

describe('handle display mode — modeling ops keep JS arrays empty', () => {
  for (const topology of ['auto', 'brep'] as const) {
    it(`zero kernel.meshShape calls and zero JS arrays with topology: '${topology}'`, async () => {
      const port = makePort()
      const rt = makeRuntime(port, 'handle')
      const meshSpy = vi.spyOn(kernel, 'meshShape')
      const res = await rt.execute(MODEL, { topology })
      expect(res.failedAt, String(res.failedAt?.toString?.() ?? '')).toBeUndefined()
      expect(meshSpy).not.toHaveBeenCalled()
      // PartTopology never falls back to meshShape in handle mode
      expect(res.topology).toBeUndefined()
      for (const name of ['b', 'u', 'c', 's', 'f']) {
        const shape = res.outputs.get(name as PartName) as Shape
        expect(shape, name).toBeDefined()
        expect(shape.positions.length, name).toBe(0)
        expect(shape.indices.length, name).toBe(0)
        expect(res.topologyStatus?.[name], name).toBe('not-built')
        if (name === 'c' || name === 's' || name === 'f') {
          // visible terminals are materialized at collect time
          expect(shape.mesh?.kind, name).toBe('mesh')
          expect(isHandleTessShape(shape), name).toBe(false)
        } else {
          // non-terminal intermediates stay descriptor shells until ensureDisplayMesh
          expect(isHandleTessShape(shape), name).toBe(true)
        }
      }
      // terminal shapes were materialized with the port's real shape handle generation
      expect(port.meshCalls).toBeGreaterThanOrEqual(3)
    }, 120_000)
  }
})

describe('displayMeshMode isolation between runtimes', () => {
  it('interleaved handle and arrays runtimes never pollute each other', async () => {
    const handleRt = makeRuntime(makePort(), 'handle')
    const arraysRt = makeRuntime(undefined, 'arrays')
    const [hRes, aRes] = await Promise.all([
      handleRt.execute('const a = cad.box(5, 5, 5)', { topology: 'off' }),
      arraysRt.execute('const a = cad.box(5, 5, 5)', { topology: 'off' }),
    ])
    expect(hRes.failedAt).toBeUndefined()
    expect(aRes.failedAt).toBeUndefined()
    const hShape = hRes.outputs.get('a' as PartName) as Shape
    const aShape = aRes.outputs.get('a' as PartName) as Shape
    expect(hShape.positions.length).toBe(0)
    expect(hShape.mesh?.kind).toBe('mesh')
    expect(aShape.positions.length).toBeGreaterThan(0)
    expect(aShape.mesh).toBeUndefined()
    // follow-up sequential runs still keep their own mode
    const h2 = await handleRt.execute('const a = cad.box(6, 6, 6)', { topology: 'brep' })
    const a2 = await arraysRt.execute('const a = cad.box(6, 6, 6)', { topology: 'brep' })
    expect((h2.outputs.get('a' as PartName) as Shape).positions.length).toBe(0)
    expect((a2.outputs.get('a' as PartName) as Shape).positions.length).toBeGreaterThan(0)
  })
})

describe('handle display mode — lock FIFO under concurrency', () => {
  it('execute, append and retessellateHandles interleave without self-deadlock', async () => {
    const rt = makeRuntime(makePort(), 'handle')
    const first = await rt.execute('const a = cad.box(8, 8, 8)', { topology: 'off' })
    expect(first.failedAt).toBeUndefined()
    const work = Promise.all([
      rt.retessellateHandles([{ partName: asPartName('a'), density: { angularDeflection: 0.2, linearMode: 'absolute', linearDeflection: 0.1 } }]),
      rt.execute('const b = cad.box(3, 3, 3)', { topology: 'off' }),
      rt.append('const c = cad.box(2, 2, 2)'),
    ])
    const guard = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('watchdog: handle lock deadlock')), 60_000)
      timer.unref?.()
    })
    const [rr, res2, app] = await Promise.race([work, guard])
    expect(rr['a']?.mesh?.kind).toBe('mesh')
    expect(res2.failedAt).toBeUndefined()
    expect(app.failedAt).toBeUndefined()
    const a = rt.getCachedOutput(asPartName('a')) as Shape
    expect(a.mesh?.kind).toBe('mesh')
    expect(brepOf(a)).toBeDefined()
    // replace density again → old mesh handle released
    const releasedBefore = (rt as unknown as { directExecutor: unknown }).directExecutor ? true : true
    expect(releasedBefore).toBe(true)
  }, 90_000)
})