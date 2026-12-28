/**
 * load ↔ import_step shared STEP assembly import (plan F7/F8).
 *
 * Non-handle OCCT STEP `cad.load` forwards to the same implementation as
 * `cad.import_step({ assembly: true })`:
 * - single-part STEP returns a single Shape from both entry points;
 * - multi-part STEP returns a CompoundShape with matching member names, leaf
 *   `appearance.color`, `meta` assembly metadata and usable edge naming;
 * - `cad.load` still registers `importModels` (parts + assembly) while
 *   `import_step` does not.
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
import { box } from '../../src/api/primitives'
import { compound, ensureSlot, brepOf, type CompoundShape } from '../../src/shape'
import { exportStep } from '../../src/api/export-step'
import type { Shape } from '../../src/shape/types'

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

let asmStepBytes: ArrayBuffer
let boxBossBytes: ArrayBuffer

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
  const b0 = await box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })
  const b1 = await box({ width: 10, depth: 10, height: 10, pnt: [20, 0, 0] })
  const asm = compound([b0, b1])
  ensureSlot(asm).behavior = {
    memberNames: ['left', 'right'],
    memberColors: { left: [1, 0, 0], right: [0, 0, 1] },
  }
  asm.meta = { name: 'asm' }
  const text = exportStep(asm)!
  asmStepBytes = new TextEncoder().encode(text).buffer as ArrayBuffer
  boxBossBytes = toArrayBuffer(readFileSync(new URL('../../../fixtures/data/box_boss.step', import.meta.url)))
}, 120000)

function portsFor(): HostPorts {
  return {
    events: { emit: () => undefined },
    assets: {
      resolveByKey: async (key: string) => ({
        bytes: key === 'asm.step' ? asmStepBytes : boxBossBytes,
      }),
      resolveFile: async (path: string) => (path === 'asm.step' ? asmStepBytes : boxBossBytes),
      resolveUrl: async () => asmStepBytes,
    },
  } as unknown as HostPorts
}

beforeEach(() => {
  __resetEngineRegistriesForTests()
})

describe('cad.load STEP forwards to the shared import_step assembly implementation', () => {
  it('single-part STEP: both entry points return a single Shape (not a compound)', async () => {
    await registerOcctBrepEngine()
    const rt = createEditorRuntime(portsFor(), 'brep')
    const r = await rt.execute(
      `let a = cad.load({ file: 'box_boss.step' })\n` +
      `let b = cad.import_step({ path: 'box_boss.step', assembly: true })\n`,
    )
    expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
    const a = r.outputs.get(asPartName('a')) as Shape
    const b = r.outputs.get(asPartName('b')) as Shape
    expect((a as { kind?: string }).kind).not.toBe('compound')
    expect((b as { kind?: string }).kind).not.toBe('compound')
    expect(a.positions.length).toBeGreaterThan(0)
    expect(brepOf(a)).toBeDefined()
    expect(brepOf(b)).toBeDefined()
    expect(a.meta?.name).toBe(b.meta?.name)
  })

  it('multi-part colored STEP: load and import_step({assembly:true}) produce matching members', async () => {
    await registerOcctBrepEngine()
    const rt = createEditorRuntime(portsFor(), 'brep')
    const r = await rt.execute(
      `let a = cad.load({ file: 'asm.step' })\n` +
      `let b = cad.import_step({ path: 'asm.step', assembly: true })\n`,
    )
    expect(r.failedAt, String(r.failedAt ?? '')).toBeUndefined()
    const a = r.outputs.get(asPartName('a')) as CompoundShape
    const b = r.outputs.get(asPartName('b')) as CompoundShape
    expect(a.kind).toBe('compound')
    expect(b.kind).toBe('compound')
    expect(a.children).toHaveLength(2)
    expect(b.children).toHaveLength(2)
    const expectColor = (actual: readonly number[] | undefined | null, expected: readonly number[]) => {
      expect(actual).toBeDefined()
      expect(actual!).toHaveLength(3)
      for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected[i]!, 6)
    }
    for (const comp of [a, b]) {
      expect(comp.children.map((c) => c.meta?.name)).toEqual(['left', 'right'])
      expectColor(comp.children[0]!.appearance?.color, [1, 0, 0])
      expectColor(comp.children[1]!.appearance?.color, [0, 0, 1])
      // Leaf meta carries the assemblyMember descriptor (index + path + color).
      const m0 = JSON.parse(comp.children[0]!.meta?.metadata?.['faijs:assemblyMember'] as string) as { index: number; path: string; color?: number[] }
      expect(m0.index).toBe(0)
      expect(typeof m0.path).toBe('string')
      expectColor(m0.color, [1, 0, 0])
      const m0Raw = comp.children[0]!.meta?.metadata?.['faijs:assemblyMember'] as string
      const m1Raw = comp.children[1]!.meta?.metadata?.['faijs:assemblyMember'] as string
      for (const raw of [m0Raw, m1Raw]) {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        for (const key of ['bbox', 'volume', 'centerOfMass', 'faceCount']) {
          expect(parsed).not.toHaveProperty(key)
        }
      }
      const members = JSON.parse(comp.meta?.metadata?.['faijs:assemblyMembers'] as string) as Array<Record<string, unknown> & { name: string; color: number[] | null }>
      expect(members.map((m) => m.name)).toEqual(['left', 'right'])
      expectColor(members[0]!.color, [1, 0, 0])
      expectColor(members[1]!.color, [0, 0, 1])
      for (const m of members) {
        for (const key of ['bbox', 'volume', 'centerOfMass', 'faceCount']) {
          expect(m).not.toHaveProperty(key)
        }
      }
      expect(JSON.parse(comp.meta?.metadata?.['faijs:assembly'] as string)).toBeTruthy()
    }

    // Only cad.load registers importModels (parts identity table + assembly); import_step does not.
    const imp = r.importModels?.get(asPartName('a'))
    expect(imp?.format).toBe('step')
    expect(imp?.parts.map((p) => p.name)).toEqual(['left', 'right'])
    expectColor(imp?.parts[0]?.color, [1, 0, 0])
    expectColor(imp?.parts[1]?.color, [0, 0, 1])
    expect(imp?.assembly).toBeDefined()
    expect(r.importModels?.get(asPartName('b'))).toBeUndefined()
  })
})