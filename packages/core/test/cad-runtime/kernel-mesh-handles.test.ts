/**
 * kernel-mesh-handles — additive handle port, retessellateHandles and handle-mode cad.load.
 *
 * Covers:
 * - isKernelMeshHandle guard and umbrella re-export
 * - HostPorts.kernelHandles + assets.resolveModelSource cad.load branch (no byte read / no TextDecoder / no legacy loadCache)
 * - Legacy validation invariants preserved on handle branch (path separators, unit param, stl/3mf guidance)
 * - Handle import -> BREP boolean -> STEP export interop on real OCCT handles
 * - retessellateHandles density resolution (including bbox-relative), same-density idempotence,
 *   replace-then-release ordering, no JS positions write, part/dispose cleanup
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { isKernelMeshHandle } from '../../src/index'
import type {
  KernelMeshHandlePort, KernelHandle, MeshInfo, ModelImportResult,
} from '../../src/index'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { AssetResolver } from '../../src/cad-runtime/ports'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import { load } from '../../src/extra/ops/load'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { CompoundShape } from '../../src/shape'
import { asPartName, type PartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'

interface FakePort extends KernelMeshHandlePort {
  calls: {
    meshShapeHandle: Array<{ shape: KernelHandle; lin: number; ang: number }>
    releaseMesh: number[]
    retainMesh: number[]
    importModel: number
  }
  events: string[]
  nextMeshId: number
  setImportResult(r: ModelImportResult): void
}

function makeFakePort(initialImport?: ModelImportResult): FakePort {
  let importResult = initialImport ?? { unit: 'mm', contentHash: 'h0', parts: [], rootIndices: [] }
  const nextMesh = { value: 100 }
  const infos = new Map<number, MeshInfo>()
  const port: FakePort = {
    backend: 'occt-native',
    capabilities: {
      meshTransport: 'native-buffer',
      supportsModelSourceImport: true,
      xcafAssemblyImport: true,
      nonSolidImport: true,
      importModelSourceKinds: ['nativeFile'],
      limits: {},
    },
    supportedModelFormats: ['step', 'stp', 'brep'],
    supportsBrepEngine(k: BrepEngineApi) { return k === kernel },
    shapeHandleOf(h: BrepHandle) { return shapeHandleOf(h) },
    meshFaceRanges() { return [] },
    calls: { meshShapeHandle: [], releaseMesh: [], retainMesh: [], importModel: 0 },
    events: [],
    nextMeshId: nextMesh.value,
    setImportResult(r) { importResult = r },
    async importModel() {
      port.calls.importModel += 1
      return importResult
    },
    async meshShapeHandle(shape, deflection) {
      port.calls.meshShapeHandle.push({ shape, lin: deflection.linearDeflection, ang: deflection.angularDeflection })
      const id = nextMesh.value++
      port.nextMeshId = nextMesh.value
      port.events.push(`mesh:${id}`)
      infos.set(id, {
        mesh: { backend: 'occt-native', kind: 'mesh', id, generation: 1 },
        vertexCount: 24,
        triangleCount: 12,
        bbox: [0, 0, 0, 10, 10, 10],
        positions: { kind: 'positions', offsetBytes: 0, byteLength: 72 * 4, elementType: 'f32', count: 72 },
        normals: { kind: 'normals', offsetBytes: 0, byteLength: 72 * 4, elementType: 'f32', count: 72 },
        indices: { kind: 'indices', offsetBytes: 0, byteLength: 36 * 4, elementType: 'u32', count: 36 },
        contentKey: `content-${id}`,
      })
      return { backend: 'occt-native', kind: 'mesh', id, generation: 1 }
    },
    meshInfo(mesh) {
      const info = infos.get(mesh.id)
      if (!info) throw new Error(`unknown mesh ${mesh.id}`)
      return info
    },
    retainMesh(mesh) { port.calls.retainMesh.push(mesh.id) },
    releaseMesh(mesh) {
      port.calls.releaseMesh.push(mesh.id)
      port.events.push(`release:${mesh.id}`)
    },
  }
  return port
}

function identity16(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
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
  for (const rt of runtimes) disposeOnce(rt)
  runtimes = []
})

function createHandleRuntime(port: FakePort | undefined, assets: AssetResolver, mode: 'arrays' | 'handle' = 'arrays') {
  const ports: HostPorts = {
    events: { emit: () => {} },
    assets,
  }
  if (port) {
    // Pass via a variable so older host type declarations with excess-property checking stay compatible.
    Object.assign(ports, { kernelHandles: port })
  }
  const rt = createRuntime(ports, {}, { displayMeshMode: mode })
  runtimes.push(rt)
  return rt
}

function shapeHandleOf(h: BrepHandle): KernelHandle {
  return { backend: 'occt-native', kind: 'shape', id: Number(h), generation: 1 }
}

describe('isKernelMeshHandle', () => {
  it('accepts well-formed handles and rejects malformed values', () => {
    expect(isKernelMeshHandle({ backend: 'occt-native', kind: 'mesh', id: 3, generation: 1 })).toBe(true)
    expect(isKernelMeshHandle({ backend: 'occt-wasm', kind: 'topology', id: 0, generation: 0 })).toBe(true)
    expect(isKernelMeshHandle({ backend: 'other', kind: 'mesh', id: 3, generation: 1 })).toBe(false)
    expect(isKernelMeshHandle({ backend: 'occt-native', kind: 'mesh', id: -1, generation: 1 })).toBe(false)
    expect(isKernelMeshHandle({ backend: 'occt-native', kind: 'mesh', id: 1.5, generation: 1 })).toBe(false)
    expect(isKernelMeshHandle(null)).toBe(false)
    expect(isKernelMeshHandle(42)).toBe(false)
  })
})

describe('cad.load handle branch', () => {
  it('imports single part via resolveModelSource without resolveByKey and produces 0-length JS positions', async () => {
    const solid = kernel.makeBox(10, 20, 30)
    const port = makeFakePort({
      unit: 'mm',
      contentHash: 'hash-single',
      rootIndices: [0],
      parts: [{
        leafIndex: 0, parentIndex: null, labelId: 'lbl-1', name: 'Bracket',
        shape: shapeHandleOf(solid), localTransform: identity16(), color: [0.8, 0.2, 0.1],
      }],
    })
    let resolveByKeyCalls = 0
    let resolveFileCalls = 0
    let resolveModelSourceKey = ''
    const assets: AssetResolver = {
      async resolveByKey() { resolveByKeyCalls += 1; return { bytes: new ArrayBuffer(8) } },
      async resolveFile() { resolveFileCalls += 1; return new ArrayBuffer(0) },
      async resolveUrl() { return new ArrayBuffer(0) },
      async resolveModelSource(key) {
        resolveModelSourceKey = key
        return { kind: 'nativeFile', path: 'native-source/bracket.step', fileName: 'bracket.step', format: 'step' }
      },
    }
    const rt = createHandleRuntime(port, assets, 'handle')
    const res = await rt.execute("const p = cad.load({ file: 'bracket.step' })", { topology: 'off' })
    expect(res.failedAt, String(res.failedAt ?? '')).toBeUndefined()
    expect(resolveByKeyCalls).toBe(0)
    expect(resolveFileCalls).toBe(0)
    expect(resolveModelSourceKey).toBe('bracket.step')
    expect(port.calls.importModel).toBe(1)

    const shape = res.outputs.get('p' as PartName) as Shape
    expect(shape.positions.length).toBe(0)
    expect(shape.indices.length).toBe(0)
    expect(brepOf(shape)).toBe(solid)
    expect(shape.meta?.name).toBe('Bracket')
    expect(shape.appearance?.color).toEqual([0.8, 0.2, 0.1])
    const imp = res.importModels?.get('p' as PartName)
    expect(imp?.unit).toBe('mm')
    expect(imp?.parts[0]?.name).toBe('Bracket')
    expect(imp?.parts[0]?.color).toEqual([0.8, 0.2, 0.1])

    // Handle-mode retessellation binds shape.mesh without populating positions.
    const rr = await rt.retessellateHandles([
      { partName: 'p', density: { angularDeflection: (2 * Math.PI) / 64, linearMode: 'bbox-relative' } },
    ])
    const r0 = rr['p']!
    expect(r0.notApplicable).toBeUndefined()
    expect(r0.mesh?.kind).toBe('mesh')
    expect(r0.meshInfo?.contentKey).toBe(`content-${r0.mesh?.id}`)
    expect(port.calls.meshShapeHandle).toHaveLength(2)
    // Last call comes from the explicit retessellation with bbox-relative density resolved to absolute linear deflection.
    const lastMeshCall = port.calls.meshShapeHandle[1]!
    expect(lastMeshCall.lin).toBeGreaterThan(0)
    expect(lastMeshCall.ang).toBeCloseTo((2 * Math.PI) / 64, 12)
    expect(shape.positions.length).toBe(0)
    expect(shape.mesh?.id).toBe(r0.mesh?.id)
  })

  it('imports multi-part compound in parts order with assembly metadata and real BREP solid interop', async () => {
    const s1 = kernel.makeBox(10, 10, 10)
    const s2 = kernel.makeBox(4, 4, 4)
    const assembly = {
      name: 'root',
      children: [
        { name: 'A', partIndex: 0 },
        { name: 'B', partIndex: 1 },
      ],
    }
    const port = makeFakePort({
      unit: 'mm',
      contentHash: 'hash-two',
      rootIndices: [0],
      assembly,
      parts: [
        { leafIndex: 0, parentIndex: null, labelId: 'l1', name: 'A', shape: shapeHandleOf(s1), localTransform: identity16(), color: [1, 0, 0] },
        { leafIndex: 1, parentIndex: null, labelId: 'l2', name: 'B', shape: shapeHandleOf(s2), localTransform: identity16(), color: [0, 1, 0] },
      ],
    })
    const rt = createHandleRuntime(port, {
      async resolveByKey() { throw new Error('resolveByKey must not be called in handle mode') },
      async resolveFile() { return new ArrayBuffer(0) },
      async resolveUrl() { return new ArrayBuffer(0) },
      async resolveModelSource() { return { kind: 'nativeFile', path: 'native-source/x.step', fileName: 'asm.step', format: 'stp' } },
    }, 'handle')
    const res = await rt.execute("const m = cad.load({ file: 'asm.step' })", { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const comp = res.outputs.get('m' as PartName) as CompoundShape
    expect(comp.kind).toBe('compound')
    expect(comp.children).toHaveLength(2)
    expect(brepOf(comp.children[0]!)).toBe(s1)
    expect(brepOf(comp.children[1]!)).toBe(s2)
    expect(comp.children[0]!.positions.length).toBe(0)
    expect(comp.children[0]!.meta?.name).toBe('A')
    expect(comp.children[1]!.meta?.name).toBe('B')
    expect(comp.children[0]!.appearance?.color).toEqual([1, 0, 0])
    expect(comp.children[1]!.appearance?.color).toEqual([0, 1, 0])
    expect(res.importModels?.get('m' as PartName)?.assembly).toEqual(assembly)

    // Handle-mode imported BREP handles feed real kernel boolean ops and STEP export.
    const fused = kernel.fuse(brepOf(comp.children[0]!) as BrepHandle, kernel.makeBox(2, 2, 2))
    const stepText = kernel.exportStep(fused)
    expect(stepText.length).toBeGreaterThan(100)
    kernel.release(fused)
  })

  it('refines multi-part compound per leaf (names/colors), skips same density and releases leaf handles on dispose', async () => {
    const s1 = kernel.makeBox(10, 10, 10)
    const s2 = kernel.makeBox(4, 4, 4)
    const port = makeFakePort({
      unit: 'mm',
      contentHash: 'hash-multi-leaf',
      rootIndices: [0, 1],
      parts: [
        { leafIndex: 0, parentIndex: null, labelId: 'l1', name: 'Cube', shape: shapeHandleOf(s1), localTransform: identity16(), color: [1, 0, 0] },
        { leafIndex: 1, parentIndex: null, labelId: 'l2', name: 'Cyl', shape: shapeHandleOf(s2), localTransform: identity16(), color: [0, 1, 0] },
      ],
    })
    const rt = createHandleRuntime(port, {
      async resolveByKey() { throw new Error('resolveByKey must not be called in handle mode') },
      async resolveFile() { return new ArrayBuffer(0) },
      async resolveUrl() { return new ArrayBuffer(0) },
      async resolveModelSource() { return { kind: 'nativeFile', path: 'native-source/x.step', fileName: 'asm.step', format: 'stp' } },
    })
    const res = await rt.execute("const m = cad.load({ file: 'asm.step' })", { topology: 'off' })
    expect(res.failedAt).toBeUndefined()
    const r = await rt.retessellateHandles([{ partName: 'm' }])
    const leaves = r['m']?.leaves
    expect(leaves).toHaveLength(2)
    expect(leaves![0]!.name).toBe('Cube')
    expect(leaves![1]!.name).toBe('Cyl')
    expect(leaves![0]!.color).toEqual([1, 0, 0])
    expect(leaves![1]!.color).toEqual([0, 1, 0])
    expect(leaves![0]!.appearance?.color).toEqual([1, 0, 0])
    expect(leaves![1]!.appearance?.color).toEqual([0, 1, 0])
    expect(leaves![0]!.mesh?.id).not.toBe(leaves![1]!.mesh?.id)
    expect(leaves![0]!.triangleCount).toBe(12)
    expect(leaves![0]!.meshInfo?.triangleCount).toBe(12)
    expect(port.calls.meshShapeHandle.map((c) => c.shape.id)).toEqual([Number(s1), Number(s2)])

    // Same density + unchanged solid -> skipped, cached leaf handles reused.
    const rSkip = await rt.retessellateHandles([{ partName: 'm' }])
    expect(rSkip['m']?.leaves?.[0]?.skipped).toBe('same-density')
    expect(rSkip['m']?.leaves?.[0]?.mesh?.id).toBe(leaves![0]!.mesh?.id)
    expect(rSkip['m']?.leaves?.[0]?.appearance?.color).toEqual([1, 0, 0])
    expect(rSkip['m']?.leaves?.[1]?.appearance?.color).toEqual([0, 1, 0])
    expect(port.calls.meshShapeHandle).toHaveLength(2)

    const ids = [leaves![0]!.mesh!.id, leaves![1]!.mesh!.id]
    disposeOnce(rt)
    expect(port.calls.releaseMesh).toEqual(expect.arrayContaining(ids))
  })

  it('leaf appearance carries full PBR fields, refreshes on same-density hit, and survives no-solid branch', async () => {
    const s1 = kernel.makeBox(10, 10, 10)
    const s2 = kernel.makeBox(4, 4, 4)
    const port = makeFakePort({
      unit: 'mm',
      contentHash: 'hash-appearance-leaves',
      rootIndices: [0, 1],
      parts: [
        { leafIndex: 0, parentIndex: null, labelId: 'l1', name: 'Cube', shape: shapeHandleOf(s1), localTransform: identity16(), color: [1, 0, 0] },
        { leafIndex: 1, parentIndex: null, labelId: 'l2', name: 'Cyl', shape: shapeHandleOf(s2), localTransform: identity16(), color: [0, 1, 0] },
      ],
    })
    const rt = createHandleRuntime(port, {
      async resolveModelSource() { return { kind: 'nativeFile', path: 'native-source/x.step', fileName: 'asm.step', format: 'stp' } },
      async resolveByKey() { throw new Error('resolveByKey must not be called in handle mode') },
      async resolveFile() { throw new Error('resolveFile must not be called in handle mode') },
      async resolveUrl() { return new ArrayBuffer(0) },
    })
    const first = await rt.execute("let m = cad.load({ file: 'asm.step' })", { topology: 'off' })
    expect(first.failedAt).toBeUndefined()
    const r1 = await rt.retessellateHandles([{ partName: 'm' }])
    expect(r1['m']?.leaves?.[0]?.appearance).toEqual({ color: [1, 0, 0] })
    expect(r1['m']?.leaves?.[0]?.color).toEqual([1, 0, 0])

    // Root update propagates into leaves; retessellate handles sees the new appearance even
    // though same density + unchanged solid reuses the cached display mesh.
    const second = await rt.execute(
      "let m = cad.load({ file: 'asm.step' })\n" +
      "m.setAppearance({ color: [0.9, 0.3, 0.2], opacity: 0.5, roughness: 0.4, metalness: 0.8 })",
      { topology: 'off' },
    )
    expect(second.failedAt).toBeUndefined()
    const r2 = await rt.retessellateHandles([{ partName: 'm' }])
    const leaf0 = r2['m']?.leaves?.[0]
    expect(leaf0?.skipped).toBe('same-density')
    expect(leaf0?.appearance?.opacity).toBe(0.5)
    expect(leaf0?.appearance?.roughness).toBe(0.4)
    expect(leaf0?.appearance?.metalness).toBe(0.8)
    expect(leaf0?.appearance?.color).toEqual([0.9, 0.3, 0.2])
    expect(leaf0?.color).toEqual([0.9, 0.3, 0.2])
    expect(port.calls.meshShapeHandle).toHaveLength(2)

    // no-solid leaf branch still returns appearance from the child Shape.
    const nsRes = await rt.execute("let ns = cad.group({ members: [cad.box(1, 1, 1)] })", { topology: 'off' })
    expect(nsRes.failedAt).toBeUndefined()
    const ns = nsRes.outputs.get(asPartName('ns')) as CompoundShape
    const noSolidLeaf = {
      positions: new Float32Array(0),
      indices: new Uint32Array(0),
      appearance: { color: [1, 0, 0], opacity: 0.25 },
    } as Shape
    ns.children.push(noSolidLeaf)
    const r3 = await rt.retessellateHandles([{ partName: 'ns' }])
    const noSolid = r3['ns']?.leaves?.[1]
    expect(noSolid?.notApplicable).toBe('no-solid')
    expect(noSolid?.appearance).toEqual({ color: [1, 0, 0], opacity: 0.25 })
    expect(noSolid?.color).toEqual([1, 0, 0])
  })

  it('rejects invalid args before importModel and never falls back to resolveByKey on port misconfiguration', async () => {
    const port = makeFakePort()
    const assets: AssetResolver = {
      async resolveByKey() { return { bytes: new ArrayBuffer(8) } },
      async resolveFile() { return new ArrayBuffer(0) },
      async resolveUrl() { return new ArrayBuffer(0) },
      async resolveModelSource() { return { kind: 'nativeFile', path: 'native-source/a.step', fileName: 'a.step', format: 'step' } },
    }
    const rtWarm = createHandleRuntime(port, assets)
    // Initialize lazy brepChain so getBackends().kernel.brep is non-null for direct op calls.
    await rtWarm.execute("const warm = cad.box({ width: 1, depth: 1, height: 1 })", { topology: 'off' })

    await expect(load({ file: '../escape.step' })).rejects.toThrow(/path separators/)
    await expect(load({ file: 'a.step', unit: 'mm' })).rejects.toThrow(/unit/)
    await expect(load({ file: 'a.stl' })).rejects.toThrow(/cad_mesh\.load/)
    expect(port.calls.importModel).toBe(0)

    // Flat/non-XCAF port receiving nativeFile -> explicit static-capability error, never silent byte fallback.
    const flatPort: FakePort = {
      ...makeFakePort(),
      capabilities: {
        meshTransport: 'chunk',
        supportsModelSourceImport: true,
        importModelSourceKinds: ['assetBytes'],
        limits: {},
      },
    }
    const rtMis = createHandleRuntime(flatPort, assets)
    await rtMis.execute("const warmMis = cad.box({ width: 1, depth: 1, height: 1 })", { topology: 'off' })
    await expect(load({ file: 'a.step' })).rejects.toThrow(/no port with xcafAssemblyImport/)
    expect(flatPort.calls.importModel).toBe(0)

    // supportsModelSourceImport=false port likewise cannot claim nativeFile import.
    const portNoSource: FakePort = { ...makeFakePort(), capabilities: { meshTransport: 'chunk', supportsModelSourceImport: false, limits: {} } }
    const rtNoSource = createHandleRuntime(portNoSource, assets)
    await rtNoSource.execute("const warmNoSource = cad.box({ width: 1, depth: 1, height: 1 })", { topology: 'off' })
    await expect(load({ file: 'a.step' })).rejects.toThrow(/no port with xcafAssemblyImport/)
  })
})

describe('retessellateHandles', () => {
  it('throws when kernelHandles port is absent', async () => {
    const rt = createHandleRuntime(undefined, {
      async resolveByKey() { return { bytes: new ArrayBuffer(0) } },
      async resolveFile() { return new ArrayBuffer(0) },
      async resolveUrl() { return new ArrayBuffer(0) },
    })
    await expect(rt.retessellateHandles([])).rejects.toThrow(/requires HostPorts\.kernelHandles/)
  })

  it('validates whole batch before mutation, skips same density, releases replaced handles after new mesh, frees on dispose', async () => {
    const solid = kernel.makeBox(10, 10, 10)
    const port = makeFakePort({
      unit: 'mm', contentHash: 'h', rootIndices: [0],
      parts: [{ leafIndex: 0, parentIndex: null, labelId: 'l', name: 'b', shape: shapeHandleOf(solid), localTransform: identity16() }],
    })
    const rt = createHandleRuntime(port, {
      async resolveByKey() { throw new Error('no bytes expected') },
      async resolveFile() { return new ArrayBuffer(0) },
      async resolveUrl() { return new ArrayBuffer(0) },
      async resolveModelSource() { return { kind: 'nativeFile', path: 'native-source/b.step', fileName: 'b.step', format: 'step' } },
    })
    const exec = await rt.execute("const p = cad.load({ file: 'b.step' })", { topology: 'off' })
    expect(exec.failedAt).toBeUndefined()

    // Unknown part is statically notApplicable.
    const missing = await rt.retessellateHandles([{ partName: 'does_not_exist' }])
    expect(missing['does_not_exist']?.notApplicable).toBe('no-solid')
    expect(missing['does_not_exist']?.mesh).toBeNull()

    const d1 = { angularDeflection: 0.2, linearDeflection: 0.1 }
    const r1 = await rt.retessellateHandles([{ partName: 'p', density: d1 }])
    const firstMesh = r1['p']!.mesh!

    // Invalid second entry aborts whole batch before any kernel call or handle release.
    await expect(rt.retessellateHandles([
      { partName: 'p', density: { angularDeflection: 0.05, linearDeflection: 0.05 } },
      { partName: 'p', density: { angularDeflection: 0 } },
    ])).rejects.toThrow(/angularDeflection must be > 0/)
    expect(port.calls.meshShapeHandle).toHaveLength(1)
    expect(port.calls.releaseMesh).toHaveLength(0)

    // Same density + unchanged source solid -> skipped, cached mesh reused, no release.
    const rSkip = await rt.retessellateHandles([{ partName: 'p', density: d1 }])
    expect(rSkip['p']!.skipped).toBe('same-density')
    expect(rSkip['p']!.mesh).toBe(firstMesh)
    expect(port.calls.meshShapeHandle).toHaveLength(1)

    // Finer density -> new mesh first, then old display mesh released once.
    const r2 = await rt.retessellateHandles([{ partName: 'p', density: { angularDeflection: 0.1, linearDeflection: 0.05 } }])
    const secondMesh = r2['p']!.mesh!
    expect(secondMesh.id).not.toBe(firstMesh.id)
    expect(port.events).toEqual([`mesh:${firstMesh.id}`, `mesh:${secondMesh.id}`, `release:${firstMesh.id}`])
    expect(port.calls.releaseMesh).toEqual([firstMesh.id])

    disposeOnce(rt)
    expect(port.calls.releaseMesh).toEqual([firstMesh.id, secondMesh.id])
  })

  it('partBrepBBox returns exact kernel BREP bounds without meshing and null for unknown part', async () => {
    const solid = kernel.makeBox(12, 20, 30)
    const port = makeFakePort({
      unit: 'mm', contentHash: 'hbb', rootIndices: [0],
      parts: [{ leafIndex: 0, parentIndex: null, labelId: 'l', name: 'b', shape: shapeHandleOf(solid), localTransform: identity16() }],
    })
    const rt = createHandleRuntime(port, {
      async resolveByKey() { throw new Error('no bytes expected') },
      async resolveFile() { return new ArrayBuffer(0) },
      async resolveUrl() { return new ArrayBuffer(0) },
      async resolveModelSource() { return { kind: 'nativeFile', path: 'native-source/b.step', fileName: 'b.step', format: 'step' } },
    })
    const exec = await rt.execute("const p = cad.load({ file: 'b.step' })", { topology: 'off' })
    expect(exec.failedAt).toBeUndefined()
    const bb = rt.partBrepBBox('p')
    expect(bb).not.toBeNull()
    expect(bb![3] - bb![0]).toBeCloseTo(12, 6)
    expect(bb![4] - bb![1]).toBeCloseTo(20, 6)
    expect(bb![5] - bb![2]).toBeCloseTo(30, 6)
    expect(rt.partBrepBBox('does_not_exist')).toBeNull()
    expect(port.calls.meshShapeHandle).toHaveLength(0)
    disposeOnce(rt)
  })
})
