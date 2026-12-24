/**
 * P0-3 extrude: signed length, both, through, diagnose.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { asPartName } from '../../src/identity'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)
afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
function run(code: string) {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}
const SQUARE = `{"segments":[{"kind":"line","x1":0,"y1":0,"x2":2,"y2":0},{"kind":"line","x1":2,"y1":0,"x2":2,"y2":2},{"kind":"line","x1":2,"y1":2,"x2":0,"y2":2},{"kind":"line","x1":0,"y1":2,"x2":0,"y2":0}]}`
function bbox(shape: Shape) {
  return getBrepApi().getBoundingBox(brepOf(shape) as never)
}
function volume(shape: Shape) {
  return getBrepApi().getVolume(brepOf(shape) as never)
}

describe('extrude signed length / both', () => {
  it('negative length extrudes along -normal', async () => {
    const r = await run(`let sk = cad.profile({ contours: [${SQUARE}] })\nlet p = cad.extrude(sk, { length: -10 })`)
    expect(r.failedAt).toBeUndefined()
    const p = r.outputs.get(asPartName('p')) as Shape
    const bb = bbox(p)
    expect(bb.zmin).toBeCloseTo(-10, 6)
    expect(bb.zmax).toBeCloseTo(0, 6)
    expect(volume(p)).toBeCloseTo(40, 4)
  })

  it('both:true splits length symmetrically (total length, each side length/2)', async () => {
    const r = await run(`let sk = cad.profile({ contours: [${SQUARE}] })\nlet p = cad.extrude(sk, { length: 10, both: true })`)
    expect(r.failedAt).toBeUndefined()
    const p = r.outputs.get(asPartName('p')) as Shape
    const bb = bbox(p)
    expect(bb.zmin).toBeCloseTo(-5, 6)
    expect(bb.zmax).toBeCloseTo(5, 6)
    expect(volume(p)).toBeCloseTo(40, 4)
  })

  it('zero/non-finite length → E_EXTRUDE_ZERO_LENGTH; both+backwardLength → E_EXTRUDE_BOTH_CONFLICT', async () => {
    const z = await run(`let sk = cad.profile({ contours: [${SQUARE}] })\nlet p = cad.extrude(sk, { length: 0 })`)
    expect(z.failedAt?.message ?? '').toMatch(/E_EXTRUDE_ZERO_LENGTH/)
    const c = await run(`let sk = cad.profile({ contours: [${SQUARE}] })\nlet p = cad.extrude(sk, { length: 10, both: true, backwardLength: 5 })`)
    expect(c.failedAt?.message ?? '').toMatch(/E_EXTRUDE_BOTH_CONFLICT/)
  })

  it('diagnose:true emits I_EXTRUDE_FRAME', async () => {
    const r = await run(`let sk = cad.profile({ contours: [${SQUARE}] })\nlet p = cad.extrude(sk, { length: -10, diagnose: true })`)
    expect(r.failedAt).toBeUndefined()
    expect((r.infoEntries ?? []).some((e) => e.code === 'I_EXTRUDE_FRAME')).toBe(true)
  })
})

describe('extrude through', () => {
  const BASE = `let base = cad.box(10, 10, 100, { pnt: [-5, -5, 0] })`
  const CUT_SK = `let sk = cad.profile({ contours: [${SQUARE}] })`

  it('through:true cuts through the whole baseFeature bbox (volume 10000-400)', async () => {
    const r = await run(`${BASE}\n${CUT_SK}\nlet p = cad.extrude(sk, { through: true, combine: 'cut', baseFeature: base })`)
    expect(r.failedAt).toBeUndefined()
    expect(volume(r.outputs.get(asPartName('p')) as Shape)).toBeCloseTo(10000 - 4 * 100, 3)
  })

  it('through:forward and through:{direction:forward,margin:0} also penetrate', async () => {
    const r = await run(`${BASE}\n${CUT_SK}\nlet p = cad.extrude(sk, { through: 'forward', combine: 'cut', baseFeature: base })`)
    expect(r.failedAt).toBeUndefined()
    expect(volume(r.outputs.get(asPartName('p')) as Shape)).toBeCloseTo(9600, 3)
    const r2 = await run(`${BASE}\n${CUT_SK}\nlet p = cad.extrude(sk, { through: { direction: 'both', margin: 0 }, combine: 'cut', baseFeature: base })`)
    expect(r2.failedAt).toBeUndefined()
    expect(volume(r2.outputs.get(asPartName('p')) as Shape)).toBeCloseTo(9600, 3)
  })

  it('through without cut/baseFeature → E_EXTRUDE_THROUGH_REQUIRES_CUT', async () => {
    const r = await run(`${CUT_SK}\nlet p = cad.extrude(sk, { through: true })`)
    expect(r.failedAt?.message ?? '').toMatch(/E_EXTRUDE_THROUGH_REQUIRES_CUT/)
  })

  it('through + length → E_EXTRUDE_THROUGH_CONFLICT', async () => {
    const r = await run(`${BASE}\n${CUT_SK}\nlet p = cad.extrude(sk, { through: true, length: 10, combine: 'cut', baseFeature: base })`)
    expect(r.failedAt?.message ?? '').toMatch(/E_EXTRUDE_THROUGH_CONFLICT/)
  })

  it('through from an internal sketch face cuts both directions', async () => {
    // Base box z in [0,100], sketch on internal plane z=50 -> through cuts z 0..100.
    const r = await run(`
      let base = cad.box(10, 10, 100, { pnt: [-5, -5, 0] })
      let sk = cad.profile({ plane: { plane: 'XY', offset: 50 }, contours: [${SQUARE}] })
      let p = cad.extrude(sk, { through: true, combine: 'cut', baseFeature: base })
    `)
    expect(r.failedAt).toBeUndefined()
    expect(volume(r.outputs.get(asPartName('p')) as Shape)).toBeCloseTo(9600, 3)
  })

  it('sketch-builder .extrude supports through option', async () => {
    const r = await run(`
      let base = cad.box(10, 10, 100, { pnt: [-5, -5, 0] })
      let p = cad.beginSketch('XY').rect(2, 2).extrude({ through: true, combine: 'cut', baseFeature: base })
    `)
    expect(r.failedAt).toBeUndefined()
    expect(volume(r.outputs.get(asPartName('p')) as Shape)).toBeCloseTo(9600, 3)
  })
})