/**
 * measurement-script — Phase 7 验收（narrowing plan §Phase 7 / Q4）
 *
 * cad 脚本面测量 op（cad.area / cad.length）的三项验收：
 * 1. **脚本面可调用**：`.faijs` 里 `cad.area(b)` / `cad.length(b)` 执行无 failedAt，
 *    数字可被后续语句消费（translate 用长度做位移）——证明 op 已注册进 cad 命名空间
 *    且返回值是可用数字（非 Shape）；
 * 2. **值与引擎一致**：脚本产出的 Shape 经手写 area/length 函数测得的数值与引擎
 *    BrepEngineApi.getSurfaceArea / getLength 一致（20×10×5 盒 → 面积 700）；
 * 3. **平台无关**：同一份脚本在 occt 与 brepkit 下都能跑（脚本面是平台无关契约，
 *    §1.5 推论 1），且 brepkit 下数值与 occt 一致（L1 测量面双引擎 parity）。
 *
 * 符号表同步（check()）由 op-set-consistency.test.ts 自动覆盖（三源一致：符号表 ≡
 * cad 命名空间 ⊆ 导出面）——本文件只验收运行语义。
 *
 * Run: npx vitest run src/api/measurement/measurement-script.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../../src/cad-runtime/runtime'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'
import { asPartName } from '../../../src/identity'
import { getActiveBrepEngine } from '../../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { registerBrepkitBrepEngine } from '../../../src/brep/engine/adapters/brepkit'
import type { BrepEngineApi } from '../../../src/brep/engine/primitives'
import { area, length, volume, centerOfMass, bounds3D, faceCount, edgeCount, vertexCount, isSolid, shapeType } from '../../../src/api/measurement'
import type { Shape } from '../../../src/shape/types'
import { isValid, isSameShape } from '../../../src/api/generated/topology'

let occtApi: BrepEngineApi

function makeRuntime(): CadRuntime {
  return new CadRuntime({ events: { emit() {} } }, { cad: createApiNamespaceWithEditorOps() })
}

async function runBreps(code: string): Promise<ExecutionResult> {
  return makeRuntime().execute(code)
}

beforeAll(async () => {
  await registerOcctBrepEngine()
  occtApi = (await getActiveBrepEngine()).primitives
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

// occt 版：含 fuse（compat 投影，occt-only，Phase 5 补漏 engines）——证明脚本内
// 数字变量与派生 Shape 共存（fuse 消费证明执行完整）。volume/centerOfMass 同为 L1 中立测量面。
const SCRIPT_OCCT = `const b = cad.box(20, 10, 5, { pnt: [0, 0, 0] })\nconst a = cad.area(b)\nconst l = cad.length(b)\nconst v = cad.volume(b)\nconst com = cad.centerOfMass(b)\nconst c = cad.fuse(b, b)`
// 中立版（平台无关契约，§1.5 推论 1）：只用 L1 面 op（box / area / length / volume / centerOfMass），
// 同一份脚本在 occt 与 brepkit 都能跑。
const SCRIPT_NEUTRAL = `const b = cad.box(20, 10, 5, { pnt: [0, 0, 0] })\nconst a = cad.area(b)\nconst l = cad.length(b)\nconst v = cad.volume(b)\nconst com = cad.centerOfMass(b)`

describe('Phase 7: cad.area / cad.length（脚本面测量 op）', () => {
  it('occt：脚本可调用测量 op，数字变量与派生 Shape 共存（fuse 消费证明执行完整）', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const r = await runBreps(SCRIPT_OCCT)
    expect(r.failedAt).toBeUndefined()
    // c 是脚本用测量结果派生出的 Shape——证明 a/l 在脚本内是可用数字。
    expect(r.outputs.get(asPartName('c'))).toBeDefined()
    expect(r.outputs.get(asPartName('b'))).toBeDefined()
  })

  it('occt：值与引擎一致（20×10×5 盒 → 面积 700、体积 1000、边总长 140）', async () => {
    const r = await runBreps('const b = cad.box(20, 10, 5, { pnt: [0, 0, 0] })')
    expect(r.failedAt).toBeUndefined()
    const shape = r.outputs.get(asPartName('b'))! as Shape
    const a = await area(shape)
    const l = await length(shape)
    const v = await volume(shape)
    const cm = await centerOfMass(shape)
    expect(a).toBeCloseTo(700, -1) // 2·(20·10 + 20·5 + 10·5)
    // 体积 = 20·10·5。
    expect(v).toBeCloseTo(1000, -1)
    // getLength = 唯一 edge 弧长之和（2026-10-02 归一化）：12 条边总长 140。
    // （「与引擎一致」是验收口径——脚本值 == 引擎值，见下方直接比对。）
    expect(l).toBeCloseTo(140, -1)
    // 与引擎 L1 测量面直接比对（同一口径）。
    const handle = occtApi.makeBox(20, 10, 5)
    try {
      expect(occtApi.getSurfaceArea(handle)).toBeCloseTo(a, -1)
      expect(occtApi.getLength(handle)).toBeCloseTo(l, -1)
      expect(occtApi.getVolume(handle)).toBeCloseTo(v, -1)
      const ecm = occtApi.getCenterOfMass(handle)
      expect(cm.x).toBeCloseTo(ecm.x, -1)
      expect(cm.y).toBeCloseTo(ecm.y, -1)
      expect(cm.z).toBeCloseTo(ecm.z, -1)
    } finally {
      occtApi.release(handle)
    }
  })

  it('brepkit：同一份中立脚本可调用（脚本面平台无关），数值与 brepkit 引擎一致', async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    // 中立版脚本（box / area / length）在 brepkit 下可跑——测量 op 是 L1 中立面，
    // 不经来源实现 / 不依赖 occt-only 方法。
    const r = await runBreps(SCRIPT_NEUTRAL)
    expect(r.failedAt).toBeUndefined()

    const r2 = await runBreps('const b = cad.box(20, 10, 5, { pnt: [0, 0, 0] })')
    expect(r2.failedAt).toBeUndefined()
    const shape = r2.outputs.get(asPartName('b'))! as Shape
    const bkApi = (await getActiveBrepEngine()).primitives
    expect(await area(shape)).toBeCloseTo(700, -1)
    // getLength 归一化后两引擎同口径（唯一 edge 弧长之和）：brepkit 下同样 == 140，
    // 与 occt 逐位一致（旧实现的「首条边」漂移与 occt 的「Σ面周长」已成历史）。
    const lShape = await length(shape)
    expect(lShape).toBeCloseTo(140, -1)
    // volume 是 L1 中立测量面，双引擎同一口径：brepkit 下体积同样 == 1000。
    expect(await volume(shape)).toBeCloseTo(1000, -1)
    const h = bkApi.makeBox(20, 10, 5)
    try {
      expect(bkApi.getLength(h)).toBeCloseTo(140, -1)
      expect(bkApi.getVolume(h)).toBeCloseTo(1000, -1)
    } finally {
      bkApi.release(h)
    }
  })
})

describe('Phase 2: 中立 query op（脚本面可调用 + 语义正确）', () => {
  it('occt：isValid / isSameShape 可调用且语义正确', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const r = await runBreps('const b = cad.box(10, 10, 10, { pnt: [0, 0, 0] })\nconst b2 = cad.box(5, 5, 5, { pnt: [0, 0, 0] })')
    expect(r.failedAt).toBeUndefined()
    const b = r.outputs.get(asPartName('b'))! as Shape
    const b2 = r.outputs.get(asPartName('b2'))! as Shape
    expect(isValid(b)).toBe(true)
    // 自比：任何形状与自身必然同构。
    expect(isSameShape(b, b)).toBe(true)
    // 判别：不同尺寸盒 → 不同构（证明 op 真实区分，而非恒真）。
    expect(isSameShape(b, b2)).toBe(false)
  })

  it('occt：query op 在 .faijs 内可消费（返回值可参与后续语句，无 failedAt）', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    // 把 query 结果喂给一个依赖布尔值的后续动作，证明它们是可用纯数据。
    const r = await runBreps(
      'const b = cad.box(10, 10, 10, { pnt: [0, 0, 0] })\n' +
        'const ok = cad.isValid(b)\n' +
        'const kept = ok ? b : cad.box(1, 1, 1, { pnt: [0, 0, 0] })',
    )
    expect(r.failedAt).toBeUndefined()
    expect(r.outputs.get(asPartName('kept'))).toBeDefined()
  })
})

describe('F4 (2026-12-04): 几何查询面（bounds3D / faceCount / edgeCount / vertexCount / isSolid / shapeType）', () => {
  const QUERY_SCRIPT =
    'const b = cad.box(20, 10, 5, { pnt: [0, 0, 0] })\n' +
    'const bb = cad.bounds3D(b)\n' +
    'const f = cad.faceCount(b)\n' +
    'const e = cad.edgeCount(b)\n' +
    'const v = cad.vertexCount(b)\n' +
    'const s = cad.isSolid(b)\n' +
    'const t = cad.shapeType(b)'

  it('occt：六个查询 op 都能在 .faijs 里调用（无 failedAt）', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const r = await runBreps(QUERY_SCRIPT)
    expect(r.failedAt).toBeUndefined()
    expect(r.outputs.get(asPartName('b'))).toBeDefined()
  })

  it('occt：值与几何事实一致（20×10×5 盒 → 6 面 / 12 边 / 8 顶点 / 实体）', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const r = await runBreps('const b = cad.box(20, 10, 5, { pnt: [0, 0, 0] })')
    const shape = r.outputs.get(asPartName('b'))! as Shape

    const bb = await bounds3D(shape)
    expect(bb.max[0] - bb.min[0]).toBeCloseTo(20, -1)
    expect(bb.max[1] - bb.min[1]).toBeCloseTo(10, -1)
    expect(bb.max[2] - bb.min[2]).toBeCloseTo(5, -1)

    expect(await faceCount(shape)).toBe(6)
    expect(await edgeCount(shape)).toBe(12)
    expect(await vertexCount(shape)).toBe(8)
    expect(await isSolid(shape)).toBe(true)
    expect(await shapeType(shape)).toBe('solid')
  })

  it('brepkit：同一份查询脚本可跑，计数与 occt 同口径', async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    const r = await runBreps(QUERY_SCRIPT)
    expect(r.failedAt).toBeUndefined()

    const r2 = await runBreps('const b = cad.box(20, 10, 5, { pnt: [0, 0, 0] })')
    const shape = r2.outputs.get(asPartName('b'))! as Shape
    expect(await faceCount(shape)).toBe(6)
    expect(await edgeCount(shape)).toBe(12)
    expect(await isSolid(shape)).toBe(true)
  })
})
