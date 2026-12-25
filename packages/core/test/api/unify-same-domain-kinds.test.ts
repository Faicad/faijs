/**
 * @vitest-environment node
 *
 * F9：`cad.unifySameDomain` 的 `kinds` 支持 `'all'` 与扩展曲面类型白名单。
 *
 * Run: npx vitest run test/api/unify-same-domain-kinds.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120_000)
afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
const exec = (code: string): Promise<ExecutionResult> =>
  new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)

async function shapeOf(code: string, name: string): Promise<Shape> {
  const r = await exec(code)
  if (r.failedAt) throw new Error(`failed at ${r.failedAt.callee}: ${r.failedAt.message}`)
  const s = r.outputs.get(asPartName(name))
  if (!s) throw new Error(`missing output ${name}`)
  return s as Shape
}

function faceCounts(shape: Shape): Map<string, number> {
  const api = getBrepApi()
  const solid = brepOf(shape) as never
  const m = new Map<string, number>()
  for (const f of api.getSubShapes(solid, 'face')) {
    const t = String(api.surfaceType(f)).toLowerCase()
    m.set(t, (m.get(t) ?? 0) + 1)
  }
  return m
}

/** 圆柱沿平面切成两半再原样 union 回去：侧面被缝成两片同域圆柱面，端面也可能带分割。 */
const SPLIT_CYL =
  `const c = cad.cylinder(5, 10)\n` +
  `const r = cad.splitByPlane(c, { point: [0,0,0], normal: [1,0,0] })\n` +
  `const back = cad.union(r.positive, r.negative, { unify: false })\n`

describe('F9 unifySameDomain kinds', () => {
  it('前置：切半再 union 的圆柱含多片同域圆柱面（>1）', async () => {
    const back = await shapeOf(SPLIT_CYL + `const p = back\n`, 'p')
    const counts = faceCounts(back)
    expect(counts.get('cylinder') ?? 0).toBeGreaterThan(1)
  }, 60_000)

  it('kinds:"all" 合并全部同域面且结果有效、体积守恒', async () => {
    const [back, merged] = await Promise.all([
      shapeOf(SPLIT_CYL + `const p = back\n`, 'p'),
      shapeOf(SPLIT_CYL + `const p = cad.unifySameDomain(back, { kinds: 'all' })\n`, 'p'),
    ])
    const api = getBrepApi()
    expect(api.isValid(brepOf(merged) as never)).toBe(true)
    expect(Math.abs(api.getVolume(brepOf(merged) as never))).toBeCloseTo(
      Math.abs(api.getVolume(brepOf(back) as never)),
      5,
    )
    const before = faceCounts(back).get('cylinder') ?? 0
    const after = faceCounts(merged).get('cylinder') ?? 0
    expect(after).toBeLessThan(before)
  }, 60_000)

  it('默认 kinds:[\'plane\'] 对圆柱同域合并触发 E_UNIFY_INVALID（与 all 确不相同）', async () => {
    const r = await exec(SPLIT_CYL + `const p = cad.unifySameDomain(back)\n`)
    expect(r.failedAt?.code).toBe('E_UNIFY_INVALID')
    expect(String(r.failedAt?.message)).toMatch(/surface type "cylinder" face count changed/)
  }, 60_000)

  it('kinds:[\'plane\',\'cylinder\'] 显式放行圆柱合并并成功', async () => {
    const merged = await shapeOf(
      SPLIT_CYL + `const p = cad.unifySameDomain(back, { kinds: ['plane', 'cylinder'] })\n`,
      'p',
    )
    const api = getBrepApi()
    expect(api.isValid(brepOf(merged) as never)).toBe(true)
    expect(faceCounts(merged).get('cylinder')).toBe(1)
  }, 60_000)

  it('非法 kinds 值抛 E_UNIFY_BAD_KIND（字符串、数组元素、非数组类型）', async () => {
    for (const kinds of [`'bad'`, `['bogus']`, `[42]`]) {
      const r = await exec(SPLIT_CYL + `const p = cad.unifySameDomain(back, { kinds: ${kinds} })\n`)
      expect(r.failedAt?.code, kinds).toBe('E_UNIFY_BAD_KIND')
    }
    const r = await exec(SPLIT_CYL + `const p = cad.unifySameDomain(back, { kinds: 123 })\n`)
    expect(r.failedAt, 'number kinds').toBeTruthy()
  }, 60_000)

  it('onInvalid:\'fallback\' 返回原输入形状且体积不变', async () => {
    const [back, out] = await Promise.all([
      shapeOf(SPLIT_CYL + `const p = back\n`, 'p'),
      shapeOf(SPLIT_CYL + `const p = cad.unifySameDomain(back, { onInvalid: 'fallback' })\n`, 'p'),
    ])
    const api = getBrepApi()
    expect(api.isValid(brepOf(out) as never)).toBe(true)
    expect(Math.abs(api.getVolume(brepOf(out) as never))).toBeCloseTo(
      Math.abs(api.getVolume(brepOf(back) as never)),
      5,
    )
  }, 60_000)

  it('扩展白名单类型（bezier/offset/other 等）可被接受', async () => {
    for (const kind of ['bezier', 'offset', 'revolution', 'extrusion', 'other']) {
      const s = await shapeOf(
        `const p = cad.unifySameDomain(cad.box(10, 10, 10), { kinds: ['plane', '${kind}'] })\n`,
        'p',
      )
      expect(getBrepApi().isValid(brepOf(s) as never), kind).toBe(true)
    }
  }, 60_000)
})