/**
 * @vitest-environment node
 *
 * B3 (建模实测问题整改): unifySameDomain 可发现性与 union unify 选项测试。
 *
 * 验证两件事：
 * 1. `cad.union(a, b, { unify: true })` 在布尔完成后自动追加 `unifySameDomain`，
 *    合并共面处留下的冗余细分面（面数 ≤ 无 unify 的结果）。
 * 2. `unify: true` 不改变几何体积（仅合并同域面，不改变几何形状）。
 *
 * 测试策略：
 * - 构造两个共享共面的 box 做 union（会产生冗余共面分割）；
 * - 分别用无选项和 `{ unify: true }` 做 union；
 * - 无 unify 的结果面数 ≥ 有 unify 的结果面数；
 * - 两者体积一致（unify 只合并同域面，不改变几何）。
 *
 * Run: npx vitest run test/api/boolean-unify.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import type { ExecutionMode } from '../support/modes'

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

function exec(_mode: ExecutionMode, code: string) {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

function volumeOf(s: Shape): number {
  return getBrepApi().getVolume(brepOf(s) as BrepHandle)
}

function faceCountOf(s: Shape): number {
  const kernel = getBrepApi()
  const handle = brepOf(s) as BrepHandle
  return kernel.getSubShapes(handle, 'face').length
}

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
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

describe('B3: union unify option', () => {
  // 两个 box 面对面贴合 union：共享一个共面，布尔后该面被分割成多片。
  // boxA: [0,10]×[0,10]×[0,10], boxB: [10,20]×[0,10]×[0,10]
  // union 后 [0,20]×[0,10]×[0,10]——共面在 x=10 处被分割。
  const TWO_ADJACENT_BOXES =
    `let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })\n` +
    `let part1 = cad.translate(part0, 10, 0, 0)\n`

  it('无 unify：union 保留共面分割（面数可能 > 6）', async () => {
    const r = await exec(
      'brep',
      TWO_ADJACENT_BOXES + `let part2 = cad.union(part0, part1)\n`,
    )
    expect(r.failedAt).toBeUndefined()
    const s = r.outputs.get(asPartName('part2')) as Shape
    // 两个 box union 理论上 6 个面（长方体），但内核可能保留分割面
    const faces = faceCountOf(s)
    expect(faces).toBeGreaterThanOrEqual(6)
    expect(volumeOf(s)).toBeCloseTo(2000, 3)
  })

  it('unify: true：union 后合并同域面，面数 ≤ 无 unify', async () => {
    const withoutUnify = await exec(
      'brep',
      TWO_ADJACENT_BOXES + `let part2 = cad.union(part0, part1)\n`,
    )
    const withUnify = await exec(
      'brep',
      TWO_ADJACENT_BOXES + `let part2 = cad.union(part0, part1, { unify: true })\n`,
    )
    expect(withoutUnify.failedAt).toBeUndefined()
    expect(withUnify.failedAt).toBeUndefined()
    const sWithout = withoutUnify.outputs.get(asPartName('part2')) as Shape
    const sWith = withUnify.outputs.get(asPartName('part2')) as Shape
    const facesWithout = faceCountOf(sWithout)
    const facesWith = faceCountOf(sWith)
    // unify 后面数 ≤ 无 unify（通常降到 6）
    expect(facesWith).toBeLessThanOrEqual(facesWithout)
    // 体积一致（unify 只合并同域面，不改变几何）
    expect(volumeOf(sWith)).toBeCloseTo(volumeOf(sWithout), 3)
  })

  it('unify: true 与手动 unifySameDomain 结果等价', async () => {
    const viaOption = await exec(
      'brep',
      TWO_ADJACENT_BOXES + `let part2 = cad.union(part0, part1, { unify: true })\n`,
    )
    const viaManual = await exec(
      'brep',
      TWO_ADJACENT_BOXES +
      `let joined = cad.union(part0, part1)\n` +
      `let part2 = cad.unifySameDomain(joined)\n`,
    )
    expect(viaOption.failedAt).toBeUndefined()
    expect(viaManual.failedAt).toBeUndefined()
    const sOption = viaOption.outputs.get(asPartName('part2')) as Shape
    const sManual = viaManual.outputs.get(asPartName('part2')) as Shape
    // 面数一致
    expect(faceCountOf(sOption)).toBe(faceCountOf(sManual))
    // 体积一致
    expect(volumeOf(sOption)).toBeCloseTo(volumeOf(sManual), 3)
  })

  it('subtract: unify: true 与手动 unifySameDomain 面数一致、体积不变', async () => {
    const code =
      `let base = cad.box(20, 20, 10, { pnt: [0, 0, 0] })\n` +
      `let hole = cad.box(10, 10, 10, { pnt: [5, 5, 0] })\n`
    const viaOption = await exec('brep', code + `let part2 = cad.subtract(base, hole, { unify: true })\n`)
    const viaManual = await exec(
      'brep',
      code +
      `let cut0 = cad.subtract(base, hole)\n` +
      `let part2 = cad.unifySameDomain(cut0)\n`,
    )
    const without = await exec('brep', code + `let part2 = cad.subtract(base, hole)\n`)
    expect(viaOption.failedAt).toBeUndefined()
    expect(viaManual.failedAt).toBeUndefined()
    expect(without.failedAt).toBeUndefined()
    const sOption = viaOption.outputs.get(asPartName('part2')) as Shape
    const sManual = viaManual.outputs.get(asPartName('part2')) as Shape
    const sWithout = without.outputs.get(asPartName('part2')) as Shape
    expect(faceCountOf(sOption)).toBe(faceCountOf(sManual))
    expect(faceCountOf(sOption)).toBeLessThanOrEqual(faceCountOf(sWithout))
    expect(volumeOf(sOption)).toBeCloseTo(volumeOf(sManual), 3)
    expect(volumeOf(sOption)).toBeCloseTo(volumeOf(sWithout), 3)
    const notice = viaOption.infoEntries?.find((e) => e.code === 'I_BOOLEAN_UNIFIED')
    expect(notice?.message).toContain('faces')
    expect(notice?.message).toMatch(/faces \d+ -> \d+/)
  })

  it('cad.boolean(..., { unify: true }) 同样合并共面冗余面', async () => {
    const code =
      `let base = cad.box(20, 20, 10, { pnt: [0, 0, 0] })\n` +
      `let hole = cad.box(10, 10, 10, { pnt: [5, 5, 0] })\n`
    const viaOption = await exec('brep', code + `let part2 = cad.boolean([base], [hole], 'subtract', { unify: true })\n`)
    const without = await exec('brep', code + `let part2 = cad.boolean([base], [hole], 'subtract')\n`)
    expect(viaOption.failedAt).toBeUndefined()
    expect(without.failedAt).toBeUndefined()
    const sOption = viaOption.outputs.get(asPartName('part2')) as Shape
    const sWithout = without.outputs.get(asPartName('part2')) as Shape
    expect(faceCountOf(sOption)).toBeLessThanOrEqual(faceCountOf(sWithout))
    expect(volumeOf(sOption)).toBeCloseTo(volumeOf(sWithout), 3)
  })
})
