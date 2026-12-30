/**
 * §3.3 non-solid STEP import fixtures — shared byte XCAF path (`cad.load` /
 * `cad.import_step({ assembly: true })`).
 *
 * Fixture matrix (packages/fixtures/data/step-nonsolid):
 * - wire-frame.step / single-edge.step: pure wireframe (kind=compound, solidCount=0)
 * - single-face.step / open-shell.step: face / open shell (kind=shell, solidCount=0)
 * - mixed-assembly.step: colored solid + wire + face leaves (STYLED_ITEM color cursor)
 * - compound-wrap-plain.step: single compound wrapping 1 solid + wire + face + root color
 * - empty-compound.step: valid STEP with zero geometry leaves
 *
 * Asserts part count, `kind`/`solidCount`, colors, assembly metadata, non-solid
 * `edges`/`bounds3D` queries, and the E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY error.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createEditorRuntime } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { getShapeKind } from '../../src/shape-kind'
import type { Shape } from '../../src/shape/types'
import type { CompoundShape } from '../../src/shape'

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

const FIXTURE_DIR = new URL('../../../fixtures/data/step-nonsolid/', import.meta.url)
const FIXTURES = [
  'wire-frame.step',
  'single-edge.step',
  'single-face.step',
  'open-shell.step',
  'mixed-assembly.step',
  'compound-wrap-plain.step',
  'empty-compound.step',
] as const

const fixtureBytes = new Map<string, ArrayBuffer>()
beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt', hostEnv: 'node' },
    kernel: { brep: brep!.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
  for (const name of FIXTURES) {
    fixtureBytes.set(name, toArrayBuffer(readFileSync(new URL(name, FIXTURE_DIR))))
  }
}, 120000)

beforeEach(() => {
  __resetEngineRegistriesForTests()
})

function portsFor(name: string): HostPorts {
  const bytes = fixtureBytes.get(name)!
  return {
    events: { emit: () => undefined },
    assets: {
      resolveByKey: async () => ({ bytes }),
      resolveFile: async () => bytes,
      resolveUrl: async () => bytes,
    },
  } as unknown as HostPorts
}

async function loadBoth(name: string, extra = '') {
  await registerOcctBrepEngine()
  const rt = createEditorRuntime(portsFor(name), 'brep')
  const r = await rt.execute(
    `let a = cad.load({ file: '${name}' })\n` +
    `let b = cad.import_step({ path: '${name}', assembly: true })\n` +
    extra,
    { topology: 'off' },
  )
  return { rt, r }
}

function expectColor(actual: readonly number[] | undefined | null, expected: readonly number[]) {
  expect(actual).toBeDefined()
  expect(actual!).toHaveLength(3)
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected[i]!, 5)
}

describe('non-solid STEP fixtures — byte XCAF path', () => {
  it('pure wireframe: compound kind, solidCount=0, zero solids, edges/bounds3D queryable', async () => {
    for (const [name, bounds] of [
      ['wire-frame.step', { min: [0, 0, 0], max: [40, 20, 0] }],
      ['single-edge.step', { min: [0, 0, 0], max: [10, 0, 0] }],
    ] as const) {
      const { rt, r } = await loadBoth(
        name,
        `let bb = cad.bounds3D(a)\nlet es = cad.edges(a)`,
      )
      expect(r.failedAt, `${name}: ${r.failedAt?.message ?? ''}`).toBeUndefined()
      for (const key of ['a', 'b']) {
        const shape = r.outputs.get(asPartName(key)) as Shape
        expect(getShapeKind(shape), `${name} ${key}`).toBe('compound')
        expect(shape.positions.length, `${name} ${key}`).toBe(0)
        expect(shape.indices.length, `${name} ${key}`).toBe(0)
      }
      const imp = r.importModels?.get(asPartName('a'))
      expect(imp?.parts).toHaveLength(1)
      expect(imp?.parts[0]).toMatchObject({ kind: 'compound', solidCount: 0 })
      expect(r.activeValues?.get(asPartName('bb'))).toEqual(bounds)
      expect((r.activeValues?.get(asPartName('es')) as { count: number }).count).toBe(name === 'wire-frame.step' ? 4 : 1)
      rt.dispose()
    }
  })

  it('single face and open shell: shell kind, solidCount=0, edges/bounds3D preserved', async () => {
    for (const [name, edgeCount, bounds] of [
      ['single-face.step', 4, { min: [0, 0, 0], max: [20, 10, 0] }],
      ['open-shell.step', 12, { min: [0, 0, 0], max: [20, 20, 20] }],
    ] as const) {
      const { rt, r } = await loadBoth(
        name,
        `let bb = cad.bounds3D(a)\nlet es = cad.edges(a)`,
      )
      expect(r.failedAt, `${name}: ${r.failedAt?.message ?? ''}`).toBeUndefined()
      for (const key of ['a', 'b']) {
        const shape = r.outputs.get(asPartName(key)) as Shape
        expect(getShapeKind(shape), `${name} ${key}`).toBe('shell')
      }
      const imp = r.importModels?.get(asPartName('a'))
      expect(imp?.parts).toHaveLength(1)
      expect(imp?.parts[0]).toMatchObject({ kind: 'shell', solidCount: 0 })
      expect(r.activeValues?.get(asPartName('bb'))).toEqual(bounds)
      expect((r.activeValues?.get(asPartName('es')) as { count: number }).count).toBe(edgeCount)
      rt.dispose()
    }
  })

  it('mixed colored assembly: solid + wire + face leaves keep colors and assembly tree on both entry points', async () => {
    const { rt, r } = await loadBoth('mixed-assembly.step')
    expect(r.failedAt, r.failedAt?.message).toBeUndefined()
    const expected = [
      { name: 'solid-leaf', kind: 'solid', solidCount: 1, color: [1, 0, 0] },
      { name: 'wire-leaf', kind: 'compound', solidCount: 0, color: [0, 1, 0] },
      { name: 'face-leaf', kind: 'shell', solidCount: 0, color: [0, 0, 1] },
    ]
    for (const key of ['a', 'b']) {
      const comp = r.outputs.get(asPartName(key)) as CompoundShape
      expect(comp.kind).toBe('compound')
      expect(comp.children).toHaveLength(3)
      for (let i = 0; i < expected.length; i++) {
        const e = expected[i]!
        const child = comp.children[i]!
        expect(child.meta?.name).toBe(e.name)
        expect(exactlyKind(child, e.kind)).toBe(true)
        expectColor(child.appearance?.color, e.color)
      }
      if (key === 'a') {
        const imp = r.importModels?.get(asPartName('a'))
        expect(imp?.parts).toHaveLength(3)
        for (let i = 0; i < expected.length; i++) {
          const e = expected[i]!
          expect(imp!.parts[i]).toMatchObject({ name: e.name, kind: e.kind, solidCount: e.solidCount })
          expectColor(imp!.parts[i]!.color, e.color)
        }
        const tree = JSON.parse(comp.meta?.metadata?.['faijs:assembly'] as string || '{}') as unknown
        const text = JSON.stringify(tree)
        for (const e of expected) expect(text).toContain(e.name)
      }
    }
    rt.dispose()
  })

  it('compound wrapper with 1 solid + non-solid leaves: kind=compound, solidCount=1, root color preserved', async () => {
    const { rt, r } = await loadBoth('compound-wrap-plain.step')
    expect(r.failedAt, r.failedAt?.message).toBeUndefined()
    for (const key of ['a', 'b']) {
      const shape = r.outputs.get(asPartName(key)) as CompoundShape
      // Compound snapshot is allowed to stay solid(mesh); authoritative kind is getShapeKind.
      expect(getShapeKind(shape), key).toBe('compound')
      expect(shape.children).toBeUndefined()
      expectColor(shape.appearance?.color, [0.2, 0.3, 0.4])
    }
    const imp = r.importModels?.get(asPartName('a'))
    expect(imp?.parts).toHaveLength(1)
    expect(imp?.parts[0]).toMatchObject({ name: 'wrapped-root', kind: 'compound', solidCount: 1 })
    expectColor(imp?.parts[0]?.color, [0.2, 0.3, 0.4])
    rt.dispose()
  })

  it('empty geometry STEP fails with E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY on load and import_step', async () => {
    const { rt, r } = await loadBoth('empty-compound.step')
    expect(r.failedAt?.code).toBe('E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY')
    rt.dispose()

    await registerOcctBrepEngine()
    const rt2 = createEditorRuntime(portsFor('empty-compound.step'), 'brep')
    const load = await rt2.execute("const a = cad.load({ file: 'empty-compound.step' })", { topology: 'off' })
    expect(load.failedAt?.code).toBe('E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY')
    const imp = await rt2.execute("const a = cad.import_step({ path: 'empty-compound.step', assembly: true })", { topology: 'off' })
    expect(imp.failedAt?.code).toBe('E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY')
    rt2.dispose()
  })
})

function exactlyKind(shape: Shape, expected: string): boolean {
  return getShapeKind(shape) === expected
}