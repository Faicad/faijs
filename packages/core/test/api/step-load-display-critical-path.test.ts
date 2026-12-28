/**
 * STEP load display-only critical path.
 *
 * The STEP import hot paths (`cad.load` handle/XCAF, `cad.import_step`) only produce what
 * display and scene structure need: BREP handles, display shells, placement/assembly
 * metadata. Member measurements (volume / center of mass / bbox / face count) and
 * topology diagnostics are explicit queries after import.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { handleImportResultToData } from '../../src/api/internal/handle-import'
import { finishModelImport } from '../../src/api/internal/step-model-import'
import { stepPlacements } from '../../src/api/step-placements'
import { importStepImpl } from '../../src/api/import-step'
import { box } from '../../src/api/primitives'
import { exportStep } from '../../src/api/export-step'
import { compound, ensureSlot, brepOf, type CompoundShape } from '../../src/shape'
import { createEditorRuntime } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { ModelImportResult as PortImportResult } from '../../src/cad-runtime/kernel-mesh-handles'
import type { Shape } from '../../src/shape/types'

const MEASURE_KEYS = ['bbox', 'volume', 'centerOfMass', 'faceCount'] as const

interface RecordedCall {
  method: string
  kind?: string
}

/** Proxy around a real kernel that records measurement / diagnostic method calls. */
function makeRecordingKernel(inner: BrepEngineApi): { kernel: BrepEngineApi; calls: RecordedCall[] } {
  const tracked = new Set(['getVolume', 'getCenterOfMass', 'getBoundingBox', 'getSubShapes', 'subShapeHashes', 'isValid', 'toBREP'])
  const calls: RecordedCall[] = []
  const kernel = new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value === 'function' && typeof prop === 'string' && tracked.has(prop)) {
        return (...args: unknown[]) => {
          const kind = typeof args[1] === 'string' ? args[1] : undefined
          calls.push({ method: prop, ...(kind !== undefined ? { kind } : {}) })
          return (value as (...a: unknown[]) => unknown).apply(target, args)
        }
      }
      return value
    },
  }) as BrepEngineApi
  return { kernel, calls }
}

function configureWithKernel(kernel: BrepEngineApi, resolveFile?: (path: string) => Promise<ArrayBuffer>): void {
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt', hostEnv: 'node' },
    kernel: { brep: kernel, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    ...(resolveFile ? { assets: { resolveFile } } : {}),
    events: { emit: () => undefined },
  } as unknown as Backends)
}

beforeEach(() => {
  __resetEngineRegistriesForTests()
})

describe('STEP import hot paths never precompute member measurements', () => {
  it('handle import path builds structural metadata and never measures members (arrays + handle)', async () => {
    await registerOcctBrepEngine()
    const rawKernel = (await getActiveBrepEngine())!.primitives as BrepEngineApi
    for (const mode of ['arrays', 'handle'] as const) {
      const { kernel, calls } = makeRecordingKernel(rawKernel)
      configureWithKernel(kernel)
      const h0 = rawKernel.makeBox(10, 10, 10) as unknown as BrepHandle
      const h1raw = rawKernel.makeBox(10, 10, 10) as unknown as BrepHandle
      const h1 = rawKernel.translate(h1raw, 20, 0, 0) as unknown as BrepHandle
      const result = {
        unit: 'mm',
        contentHash: `h-${mode}`,
        rootIndices: [0, 1],
        parts: [
          {
            leafIndex: 0,
            parentIndex: null,
            labelId: 'l0',
            name: 'left',
            shape: { backend: 'occt-wasm', kind: 'shape', id: Number(h0), generation: 1 },
            localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            occurrencePath: 'o0',
            color: [1, 0, 0],
          },
          {
            leafIndex: 1,
            parentIndex: null,
            labelId: 'l1',
            name: 'right',
            shape: { backend: 'occt-wasm', kind: 'shape', id: Number(h1), generation: 1 },
            localTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 20, 0, 0, 1],
            occurrencePath: 'o1',
            color: [0, 0, 1],
          },
        ],
      } as unknown as PortImportResult
      let shape: CompoundShape
      const data = handleImportResultToData(kernel, result, { mode })
      expect(data.parts).toHaveLength(2)
      for (const p of data.parts) {
        expect(p.assemblyMember).toBeDefined()
        for (const key of MEASURE_KEYS) expect(p.assemblyMember).not.toHaveProperty(key)
      }
      const out = finishModelImport(kernel, data)
      shape = out.shape as CompoundShape
      expect(shape.kind).toBe('compound')
      expect(shape.children).toHaveLength(2)
      expect(shape.children.map((c) => c.meta?.name)).toEqual(['left', 'right'])
      expect(shape.children[0]!.appearance?.color).toEqual([1, 0, 0])
      expect(shape.children[1]!.appearance?.color).toEqual([0, 0, 1])
      expect(brepOf(shape.children[0]!)).toBeDefined()
      expect(brepOf(shape.children[1]!)).toBeDefined()
      const members = JSON.parse(shape.meta?.metadata?.['faijs:assemblyMembers'] as string) as Array<Record<string, unknown>>
      expect(members.map((m) => m.name)).toEqual(['left', 'right'])
      for (const m of members) for (const key of MEASURE_KEYS) expect(m).not.toHaveProperty(key)
      expect(stepPlacements(shape as unknown as Shape)).toEqual([
        { name: 'left', path: 'o0', location: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] },
        { name: 'right', path: 'o1', location: [1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0] },
      ])
      expect(calls.filter((c) => c.method === 'getVolume')).toEqual([])
      expect(calls.filter((c) => c.method === 'getCenterOfMass')).toEqual([])
      expect(calls.filter((c) => c.method === 'getBoundingBox')).toEqual([])
      expect(calls.filter((c) => c.method === 'getSubShapes' && c.kind === 'face')).toEqual([])
    }
  })

  it('import hot-path sources never call measurement APIs and keep solid-only pruning', () => {
    const stepImportSrc = readFileSync(new URL('../../src/api/internal/step-model-import.ts', import.meta.url), 'utf8')
    const handleImportSrc = readFileSync(new URL('../../src/api/internal/handle-import.ts', import.meta.url), 'utf8')
    for (const src of [stepImportSrc, handleImportSrc]) {
      expect(src).not.toMatch(/measureMember\s*\(/)
      expect(src).not.toMatch(/getVolume\s*\(/)
      expect(src).not.toMatch(/getCenterOfMass\s*\(/)
      expect(src).not.toMatch(/getBoundingBox\s*\(/)
      expect(src).not.toMatch(/getSubShapes\([^)]*'face'/)
    }
    expect(stepImportSrc).toMatch(/getSubShapes\(rawHandle, 'solid'\)/)
  })

  it('XCAF scan cache hits and misses both return structural-only metadata', async () => {
    await registerOcctBrepEngine()
    const rawKernel = (await getActiveBrepEngine())!.primitives as BrepEngineApi
    configureWithKernel(rawKernel)
    const b0 = await box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })
    const b1 = await box({ width: 10, depth: 10, height: 10, pnt: [20, 0, 0] })
    const asm = compound([b0, b1])
    ensureSlot(asm).behavior = {
      memberNames: ['left', 'right'],
      memberColors: { left: [1, 0, 0], right: [0, 0, 1] },
    }
    asm.meta = { name: 'asm' }
    const bytes = new TextEncoder().encode(exportStep(asm)!).buffer as ArrayBuffer
    const ports = {
      events: { emit: () => undefined },
      assets: {
        resolveByKey: async () => ({ bytes }),
        resolveFile: async () => bytes,
        resolveUrl: async () => bytes,
      },
    } as unknown as HostPorts
    const rt = createEditorRuntime(ports, 'brep')
    const r = await rt.execute(
      "let a = cad.import_step({ path: 'asm.step', assembly: true })\n" +
      "let b = cad.import_step({ path: 'asm.step', assembly: true })",
      { topology: 'off' },
    )
    expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
    const a = r.outputs.get(asPartName('a')) as CompoundShape
    const b = r.outputs.get(asPartName('b')) as CompoundShape
    expect(a.children).toHaveLength(2)
    expect(b.children).toHaveLength(2)
    for (const comp of [a, b]) {
      const members = JSON.parse(comp.meta?.metadata?.['faijs:assemblyMembers'] as string) as Array<Record<string, unknown>>
      expect(members.map((m) => m.name)).toEqual(['left', 'right'])
      for (const m of members) for (const key of MEASURE_KEYS) expect(m).not.toHaveProperty(key)
      const placements = stepPlacements(comp as unknown as Shape)
      expect(placements).toHaveLength(2)
      for (const p of placements) for (const key of MEASURE_KEYS) expect(p).not.toHaveProperty(key)
    }
    expect(stepPlacements(a as unknown as Shape)).toEqual(stepPlacements(b as unknown as Shape))
  })

  it('plain import_step skips topology/health/tolerance scans unless diagnose or heal is requested', async () => {
    await registerOcctBrepEngine()
    const rawKernel = (await getActiveBrepEngine())!.primitives as BrepEngineApi
    configureWithKernel(rawKernel)
    const b = await box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })
    const bytes = new TextEncoder().encode(exportStep(b)!).buffer as ArrayBuffer
    const { kernel, calls } = makeRecordingKernel(rawKernel)
    configureWithKernel(kernel, async () => bytes)

    const plain = await importStepImpl({ path: 'box.step' }) as Shape
    expect(plain.meta?.metadata?.['faijs:stepHealth']).toBeUndefined()
    expect(calls.filter((c) => c.method === 'getVolume')).toEqual([])
    expect(calls.filter((c) => c.method === 'getBoundingBox')).toEqual([])
    expect(calls.filter((c) => c.method === 'isValid')).toEqual([])
    expect(calls.filter((c) => c.method === 'toBREP')).toEqual([])
    expect(calls.filter((c) => c.method === 'getSubShapes' && c.kind === 'face')).toEqual([])
    expect(calls.filter((c) => c.method === 'subShapeHashes')).toEqual([])

    calls.length = 0
    const diagnosed = await importStepImpl({ path: 'box.step', diagnose: true }) as Shape
    expect(typeof diagnosed.meta?.metadata?.['faijs:stepHealth']).toBe('string')
    expect(calls.some((c) => c.method === 'toBREP')).toBe(true)
    expect(calls.some((c) => c.method === 'getVolume')).toBe(true)
    expect(calls.some((c) => c.method === 'subShapeHashes' && c.kind === 'edge')).toBe(true)
  })
})