/**
 * P1-7 import_step heal options (tolerance self-heal, no coordinate changes).
 * @vitest-environment node
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { createEditorRuntime } from '../support/editor-ops'
import { importStepImpl } from '../../src/api/import-step'
import { asPartName } from '../../src/identity'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'

let stepText: string
const BOX = 10

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
  const k = getBrepApi()
  const box = k.makeBox(BOX, BOX, BOX)
  const text = k.exportStep(box)
  k.release(box)
  stepText = typeof text === 'string' ? text : new TextDecoder().decode(new Uint8Array(text as ArrayBuffer))
}, 120000)

afterAll(() => { __resetEngineRegistriesForTests() })

function makePorts(buffer: ArrayBuffer): HostPorts {
  return {
    events: { emit: () => undefined },
    hostEnv: 'node',
    assets: {
      resolveByKey: async () => ({ bytes: buffer }),
      resolveFile: async () => buffer,
      resolveUrl: async () => ({ bytes: buffer }),
    },
  } as unknown as HostPorts
}

function bboxOf(s: Shape) {
  return getBrepApi().getBoundingBox(brepOf(s) as BrepHandle)
}

describe('import_step heal', () => {
  it('heal:false / omitted leaves metadata untouched and geometry bit-equivalent', async () => {
    const buffer = new TextEncoder().encode(stepText).buffer
    const rt = createEditorRuntime(makePorts(buffer), 'brep')
    const r0 = await rt.execute(`let a = cad.import_step({ path: 'b.step', heal: false })`)
    expect(r0.failedAt).toBeUndefined()
    const s0 = r0.outputs.get(asPartName('a')) as Shape
    expect(s0.meta?.metadata?.['faijs:stepHeal']).toBeUndefined()
    const bb = bboxOf(s0)
    expect(bb.xmin).toBeCloseTo(0, 6)
    expect(bb.xmax).toBeCloseTo(BOX, 6)
    expect(getBrepApi().getVolume(brepOf(s0) as BrepHandle)).toBeCloseTo(BOX ** 3, 4)
  })

  it('heal:"auto" records faijs:stepHeal meta with before/after tolerance summary', async () => {
    const buffer = new TextEncoder().encode(stepText).buffer
    const rt = createEditorRuntime(makePorts(buffer), 'brep')
    const r = await rt.execute(`let a = cad.import_step({ path: 'b.step', heal: 'auto', diagnose: true })`)
    expect(r.failedAt).toBeUndefined()
    const s = r.outputs.get(asPartName('a')) as Shape
    const rec = JSON.parse(s.meta!.metadata!['faijs:stepHeal'])
    expect(rec.requested).toBe('auto')
    expect(rec.before).toBeDefined()
    expect(rec.after).toBeDefined()
    expect(Array.isArray(rec.operations)).toBe(true)
    const bb = bboxOf(s)
    expect(bb.xmax).toBeCloseTo(BOX, 6)
    expect(getBrepApi().getVolume(brepOf(s) as BrepHandle)).toBeCloseTo(BOX ** 3, 4)
  })

  it('forced heal:true exceeding maxTolerance throws E_STEP_HEAL_FAILED', async () => {
    const buffer = new TextEncoder().encode(stepText).buffer
    const brep = await getActiveBrepEngine()
    configureBackends({
      contractVersion: CONTRACT_VERSION,
      config: { brepEngineId: 'occt' },
      kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
      fonts: undefined,
      texture: undefined,
      assets: { resolveFile: async () => buffer },
      events: { emit: () => undefined },
    } as unknown as Backends)
    await expect(importStepImpl({ path: 'b.step', heal: true, maxTolerance: 0 })).rejects.toThrow(/E_STEP_HEAL_FAILED/)
  })

  it('auto skip with diagnose emits W_STEP_HEAL_SKIPPED and keeps shape', async () => {
    const buffer = new TextEncoder().encode(stepText).buffer
    const rt = createEditorRuntime(makePorts(buffer), 'brep')
    const r = await rt.execute(`let a = cad.import_step({ path: 'b.step', heal: 'auto', maxTolerance: 0, diagnose: true })`)
    expect(r.failedAt).toBeUndefined()
    expect((r.infoEntries ?? []).some((e) => e.code === 'W_STEP_HEAL_SKIPPED')).toBe(true)
    const s = r.outputs.get(asPartName('a')) as Shape
    expect(bboxOf(s).xmax).toBeCloseTo(BOX, 6)
  })
})