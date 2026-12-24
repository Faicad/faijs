/**
 * P0-3/P0-4 PlaneSpec origin/offset + planeFrame + profile planeOffset + diagnose.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { planeFrame } from '../../src/api/plane-frame'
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

describe('PlaneSpec on profile/beginSketch/createSketch/sketchOnPlane', () => {
  it('profile {plane:XZ, offset:5} sits on y=-5 and extrude goes -Y', async () => {
    const r = await run(`
      let f = cad.profile({ plane: { plane: 'XZ', offset: 5 }, contours: [${SQUARE}] })
      let p = cad.extrude(f, { length: 4 })
    `)
    expect(r.failedAt).toBeUndefined()
    const bb = bbox(r.outputs.get(asPartName('p')) as Shape)
    expect(bb.ymin).toBeCloseTo(-9, 6)
    expect(bb.ymax).toBeCloseTo(-5, 6)
  })

  it('profile planeOffset applies along normal; conflicts with plane.offset → E_PROFILE_PLANE_CONFLICT', async () => {
    const ok = await run(`let f = cad.profile({ plane: 'XZ', planeOffset: 5, contours: [${SQUARE}] })`)
    expect(ok.failedAt).toBeUndefined()
    const bb = bbox(ok.outputs.get(asPartName('f')) as Shape)
    expect(bb.ymin).toBeCloseTo(-5, 6)
    expect(bb.ymax).toBeCloseTo(-5, 6)
    const bad = await run(`let f = cad.profile({ plane: { plane: 'XZ', offset: 5 }, planeOffset: 7, contours: [${SQUARE}] })`)
    expect(bad.failedAt?.message ?? '').toMatch(/E_PROFILE_PLANE_CONFLICT/)
  })

  it("beginSketch('XZ', { origin: [0,5,0] }) positions sketch at y=5", async () => {
    const r = await run(`
      let p = cad.beginSketch('XZ', { origin: [0, 5, 0] }).rect(2, 2, { center: [1, 1] }).extrude({ length: 4 })
    `)
    expect(r.failedAt).toBeUndefined()
    const bb = bbox(r.outputs.get(asPartName('p')) as Shape)
    expect(bb.ymin).toBeCloseTo(1, 6)
    expect(bb.ymax).toBeCloseTo(5, 6)
  })

  it("beginSketch('ZX', { offset: -5 }) → origin (0,-5,0), default extrude +Y", async () => {
    const r = await run(`
      let p = cad.beginSketch('ZX', { offset: -5 }).rect(2, 2, { center: [1, 1] }).extrude({ length: 4 })
    `)
    expect(r.failedAt).toBeUndefined()
    const bb = bbox(r.outputs.get(asPartName('p')) as Shape)
    expect(bb.ymin).toBeCloseTo(-5, 6)
    expect(bb.ymax).toBeCloseTo(-1, 6)
    const f = planeFrame({ plane: 'ZX', offset: -5 })
    expect(f.origin[1]).toBeCloseTo(-5, 9)
    expect(f.normal[1]).toBeCloseTo(1, 9)
  })

  it('object-frame and {plane,origin,offset} forms work on sketchOnPlane and createSketch', async () => {
    const r = await run(`
      let a = cad.sketchOnPlane({ plane: { plane: 'XY', origin: [0, 0, 10] }, contours: [${SQUARE}] })
      let b = cad.createSketch({ plane: { origin: [0, 0, 20], normal: [0, 0, 1] }, shapes: [{ kind: 'rect', w: 2, d: 2 }] })
    `)
    expect(r.failedAt).toBeUndefined()
    expect(bbox(r.outputs.get(asPartName('a')) as Shape).zmax).toBeCloseTo(10, 6)
    expect(bbox(r.outputs.get(asPartName('b')) as Shape).zmax).toBeCloseTo(20, 6)
  })

  it('mixing named plane with explicit normal errors clearly', async () => {
    const r = await run(`
      let f = cad.profile({ plane: { plane: 'XZ', origin: [0, 0, 0], normal: [0, 0, 1] }, contours: [${SQUARE}] })
    `)
    expect(r.failedAt?.message ?? '').toMatch(/E_PLANE_SPEC_CONFLICT/)
  })

  it('diagnose:true emits I_SKETCH_FRAME and compatibility I_PROFILE_PLANE_NORMAL', async () => {
    const r = await run(`let f = cad.profile({ plane: 'XZ', diagnose: true, contours: [${SQUARE}] })`)
    expect(r.failedAt).toBeUndefined()
    const codes = (r.infoEntries ?? []).map((e) => e.code)
    expect(codes).toContain('I_SKETCH_FRAME')
    expect(codes).toContain('I_PROFILE_PLANE_NORMAL')
  })
})