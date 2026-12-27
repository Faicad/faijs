/**
 * XCAF assembly import: component instantiation transforms, rootName, cache master
 * isolation, member-name dedupe and uncompressed .stpz rejection.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createEditorRuntime } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { brepOf, ensureSlot, type CompoundShape } from '../../src/shape'
import { dedupeMemberNames } from '../../src/api/internal/step-model-import'
import {
  bindOcctEngineKernel,
  getOcctKernelForEngine,
  importAssemblyFromStepWithKernel,
  releaseAssemblyTree,
} from '../../src/occt-kernel/occtKernel'
import { solidToShapeWithMode } from '../../src/brep/brep-ops'

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

const twoPartStep = toArrayBuffer(
  readFileSync(new URL('../../../fixtures/data/step-metadata/cq-assembly-two-parts.step', import.meta.url)),
)

function portsFor(bytesByKey: Record<string, ArrayBuffer>): HostPorts {
  return {
    events: { emit: () => undefined },
    assets: {
      resolveByKey: async (key: string) => {
        const b = bytesByKey[key]
        if (!b) throw new Error(`unknown asset ${key}`)
        return { bytes: b }
      },
      resolveFile: async (path: string) => {
        const b = bytesByKey[path]
        if (!b) throw new Error(`unknown file ${path}`)
        return b
      },
      resolveUrl: async () => twoPartStep,
    },
  } as unknown as HostPorts
}

beforeEach(() => {
  __resetEngineRegistriesForTests()
})

describe('XCAF assembly instances', () => {
  it('applies component placement transforms and keeps the product rootName', async () => {
    await registerOcctBrepEngine()
    const rt = createEditorRuntime(portsFor({ 'asm.step': twoPartStep }), 'brep')
    const r = await rt.execute("let m = cad.load({ file: 'asm.step' })", { topology: 'off' })
    expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
    const comp = r.outputs.get(asPartName('m')) as CompoundShape
    expect(comp.kind).toBe('compound')
    expect(comp.children).toHaveLength(2)
    expect(comp.meta?.name).toBe('top_level')
    expect(comp.children.map((c) => c.meta?.name)).toEqual(['cube_1', 'cyl_1'])
    // Member names are unique and index-aligned.
    const behavior = ensureSlot(comp).behavior as { memberNames?: string[] } | undefined
    expect(behavior?.memberNames).toEqual(['cube_1', 'cyl_1'])

    // Component placement: cyl_1 is placed at z = -10 relative to the identity cube_1.
    const kernel = (await getActiveBrepEngine())!.primitives
    const bb0 = kernel.getBoundingBox(brepOf(comp.children[0]!) as never)
    const bb1 = kernel.getBoundingBox(brepOf(comp.children[1]!) as never)
    expect(bb1.zmax - bb0.zmax).toBeCloseTo(-10, 4)
    expect(bb1.zmin - bb0.zmin).toBeCloseTo(-10, 4)

    // Assembly JSON tree carries member indices pointing at parts.
    const tree = JSON.parse(comp.meta?.metadata?.['faijs:assembly'] as string) as Array<Record<string, unknown>>
    expect(tree[0]?.name).toBe('top_level')
    const children = tree[0]?.children as Array<Record<string, unknown>>
    expect(children?.map((c) => c.member)).toEqual([0, 1])
    expect(children?.map((c) => c.name)).toEqual(['cube_1', 'cyl_1'])
  })

  it('cache hand-out copies: disposing runtimes never invalidates later imports', async () => {
    await registerOcctBrepEngine()
    for (let i = 0; i < 3; i++) {
      const rt = createEditorRuntime(portsFor({ 'asm.step': twoPartStep }), 'brep')
      const r = await rt.execute("let m = cad.load({ file: 'asm.step' })", { topology: 'off' })
      expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
      const comp = r.outputs.get(asPartName('m')) as CompoundShape
      expect(comp.children).toHaveLength(2)
      await rt.dispose?.()
    }
  })

  it('dedupes duplicate member export names deterministically', () => {
    expect(dedupeMemberNames(['A', 'A', 'B', 'A'])).toEqual(['A', 'A (2)', 'B', 'A (3)'])
    expect(dedupeMemberNames(['', 'A'])).toEqual(['imported:0', 'A'])
    expect(dedupeMemberNames(['A (2)', 'A (2)'])).toEqual(['A (2)', 'A (2) (2)'])
  })

  it('binds engine->raw kernel, scans XCAF explicitly and materializes arrays on an explicit mode', async () => {
    await registerOcctBrepEngine()
    const engine = await getActiveBrepEngine()
    const kernel = engine!.primitives
    const raw = getOcctKernelForEngine(kernel)
    expect(raw).not.toBeNull()
    const fakeEngine = {}
    const fakeKernel = { tag: 'fake' } as never
    bindOcctEngineKernel(fakeEngine, fakeKernel)
    expect(getOcctKernelForEngine(fakeEngine)).toBe(fakeKernel)

    const nodes = await importAssemblyFromStepWithKernel(raw!, twoPartStep)
    try {
      expect(nodes[0]?.name).toBe('top_level')
    } finally {
      releaseAssemblyTree(raw!, nodes)
    }

    const solid = kernel.makeBox(1, 1, 1)
    try {
      const arraysShape = solidToShapeWithMode(kernel as never, solid as never, undefined, undefined, 'arrays')
      expect(arraysShape.positions.length).toBeGreaterThan(0)
      expect(arraysShape.indices.length).toBeGreaterThan(0)
    } finally {
      kernel.release(solid)
    }
  })

  it('rejects a ZIP-encoded STEP mislabeled as .step without implicit unzip', async () => {
    await registerOcctBrepEngine()
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]).buffer
    const rt = createEditorRuntime(portsFor({ 'z.step': zip }), 'brep')
    const r = await rt.execute("let m = cad.load({ file: 'z.step' })", { topology: 'off' })
    expect(r.failedAt?.code).toBe('E_LOAD_STPZ_NOT_DECOMPRESSED')
  })
})