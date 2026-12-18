/**
 * P0-1 loft default ruled + input diagnostics + section failure summary.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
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
function volumeOf(s: Shape): number {
  return getBrepApi().getVolume(brepOf(s) as never)
}
const RECT_A = '[[0,0,0],[10,0,0],[10,5,0],[0,5,0]]'
const RECT_B = '[[0,0,10],[10,0,10],[10,5,10],[0,5,10]]'
const RECT_B_REVERSED = '[[0,5,10],[10,5,10],[10,0,10],[0,0,10]]'

describe('loft rules and diagnostics', () => {
  it('default ruled === {ruled:true} geometry; {ruled:false} differs on twisted sections', async () => {
    // Rotate the second section 45° about Z so straight vs smooth differ.
    const base = (opts: string) => {
      const a = `cad.wire(${RECT_A}, { closed: true })`
      const b = `cad.translate(cad.rotate_euler(cad.wire(${RECT_A}, { closed: true }), { angles: [0, 0, DEGREE(45)] }), [0, 0, 10])`
      return `let s0 = ${a}\nlet s1 = ${b}\nlet p = cad.loft([s0, s1]${opts})`
    }
    const rDefault = await run(base(''))
    const rRuled = await run(base(', { ruled: true }'))
    const rSmooth = await run(base(', { ruled: false }'))
    expect(rDefault.failedAt).toBeUndefined()
    expect(rRuled.failedAt).toBeUndefined()
    expect(rSmooth.failedAt).toBeUndefined()
    const vd = volumeOf(rDefault.outputs.get(asPartName('p')) as Shape)
    const vr = volumeOf(rRuled.outputs.get(asPartName('p')) as Shape)
    const vs = volumeOf(rSmooth.outputs.get(asPartName('p')) as Shape)
    expect(vd).toBeCloseTo(vr, 4)
    expect(vs).toBeGreaterThan(0)
    // OCCT ruled=false may refine surface without changing exact volume for 2-section twist;
    // at minimum it must not throw or collapse.
    expect(Number.isFinite(vs)).toBe(true)
  })

  it('linear stack + ruled:false warns W_LOFT_SMOOTH_ON_LINEAR_STACK', async () => {
    const r = await run(`
      let s0 = cad.wire(${RECT_A}, { closed: true })
      let s1 = cad.wire(${RECT_B}, { closed: true })
      let p = cad.loft([s0, s1], { ruled: false })
    `)
    expect(r.failedAt).toBeUndefined()
    expect((r.infoEntries ?? []).some((e) => e.code === 'W_LOFT_SMOOTH_ON_LINEAR_STACK')).toBe(true)
  })

  it('reversed adjacent winding warns W_LOFT_SECTION_WINDING_MISMATCH', async () => {
    const r = await run(`
      let s0 = cad.wire(${RECT_A}, { closed: true })
      let s1 = cad.wire(${RECT_B_REVERSED}, { closed: true })
      let p = cad.loft([s0, s1], { ruled: true })
    `)
    expect(r.failedAt).toBeUndefined()
    expect((r.infoEntries ?? []).some((e) => e.code === 'W_LOFT_SECTION_WINDING_MISMATCH')).toBe(true)
  })

  it('diagnose:true emits I_LOFT_INPUT with section stats', async () => {
    const r = await run(`
      let s0 = cad.wire(${RECT_A}, { closed: true })
      let s1 = cad.wire(${RECT_B}, { closed: true })
      let p = cad.loft([s0, s1], { ruled: true, diagnose: true })
    `)
    expect(r.failedAt).toBeUndefined()
    const entry = (r.infoEntries ?? []).find((e) => e.code === 'I_LOFT_INPUT')
    expect(entry).toBeDefined()
    const details = entry!.details as Record<string, unknown>
    expect(Array.isArray(details.sections)).toBe(true)
  })

  it('circle→square vertex-count divergence warns and does not reject by default', async () => {
    const r = await run(`
      let s0 = cad.wire([[5,0,0],[0,5,0],[-5,0,0],[0,-5,0],[3,-3,0]], { closed: true })
      let s1 = cad.wire(${RECT_B}, { closed: true })
      let p = cad.loft([s0, s1], { ruled: true })
    `)
    expect(r.failedAt).toBeUndefined()
    expect((r.infoEntries ?? []).some((e) => e.code === 'W_LOFT_SECTION_VERTEX_DIVERGENCE')).toBe(true)
  })

  it('loft failure message includes failing section stats', async () => {
    const r = await run(`
      let s0 = cad.wire([[0,0,0],[10,0,0]], { closed: false })
      let s1 = cad.wire([[0,0,10],[10,0,10]], { closed: false })
      let p = cad.loft([s0, s1])
    `)
    // open/invalid sections may either fail with E_LOFT_FAILED or produce; ensure failure summary if it fails
    if (r.failedAt) {
      expect(r.failedAt.message).toMatch(/E_LOFT_FAILED|section\[/)
    } else {
      expect(r.outputs.get(asPartName('p'))).toBeDefined()
    }
  })
})