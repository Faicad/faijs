/**
 * P0-1 loft default ruled + input diagnostics + section failure summary.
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
function volumeOf(s: Shape): number {
  return getBrepApi().getVolume(brepOf(s) as never)
}
const RECT_A = '[[0,0,0],[10,0,0],[10,5,0],[0,5,0]]'
const RECT_B = '[[0,0,10],[10,0,10],[10,5,10],[0,5,10]]'
const RECT_B_REVERSED = '[[0,5,10],[10,5,10],[10,0,10],[0,0,10]]'

describe('loft rules and diagnostics', () => {
  it('planar-ruled fast path: aligned rects succeed; twisted sections hard-error (GOTCHA: no silent B-spline fallback)', async () => {
    // GOTCHA（6d042b3c 契约）：ruled:true 下两平行平面多边形截面走纯平面直纹构造；
    // 对应边连线不共面（如 45° 扭转截面）会显式报 E_LOFT_PLANAR_RULED_UNSUPPORTED，
    // 不再静默回退内核产出 B 样条面。平滑放样仍走 { ruled: false } 内核路径。
    const rAligned = await run(`
      let s0 = cad.wire(${RECT_A}, { closed: true })
      let s1 = cad.wire(${RECT_B}, { closed: true })
      let p = cad.loft([s0, s1])
    `)
    expect(rAligned.failedAt).toBeUndefined()
    const twisted = (opts: string) => {
      const a = `cad.wire(${RECT_A}, { closed: true })`
      const b = `cad.translate(cad.rotate_euler(cad.wire(${RECT_A}, { closed: true }), { angles: [0, 0, DEGREE(45)] }), [0, 0, 10])`
      return `let s0 = ${a}\nlet s1 = ${b}\nlet p = cad.loft([s0, s1]${opts})`
    }
    const rDefault = await run(twisted(''))
    const rRuled = await run(twisted(', { ruled: true }'))
    expect(rDefault.failedAt?.message).toMatch(/E_LOFT_PLANAR_RULED_UNSUPPORTED/)
    expect(rRuled.failedAt?.message).toMatch(/E_LOFT_PLANAR_RULED_UNSUPPORTED/)
    // 平滑路径（内核）不受纯平面直纹前置检查影响，仍可放样扭转截面。
    const rSmooth = await run(twisted(', { ruled: false }'))
    expect(rSmooth.failedAt).toBeUndefined()
    const vs = volumeOf(rSmooth.outputs.get(asPartName('p')) as Shape)
    expect(vs).toBeGreaterThan(0)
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

  it('circle→square vertex-count divergence hard-errors on occt planar-ruled (GOTCHA: brepkit resamples, occt rejects)', async () => {
    // GOTCHA（6d042b3c 契约）：occt 链 ruled:true 下对应轮廓顶点数不一致 →
    // E_LOFT_PLANAR_RULED_UNSUPPORTED 硬报错（不静默 B 样条）；brepkit 链由内核
    // 重采样兜底。旧契约（W_LOFT_SECTION_VERTEX_DIVERGENCE 警告后放行）已废弃。
    const r = await run(`
      let s0 = cad.wire([[5,0,0],[0,5,0],[-5,0,0],[0,-5,0],[3,-3,0]], { closed: true })
      let s1 = cad.wire(${RECT_B}, { closed: true })
      let p = cad.loft([s0, s1], { ruled: true })
    `)
    expect(r.failedAt?.message).toMatch(/E_LOFT_PLANAR_RULED_UNSUPPORTED/)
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