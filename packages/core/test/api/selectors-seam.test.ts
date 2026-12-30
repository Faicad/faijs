/**
 * G2：选择器不再把接缝边当候选（方案 2026-12-14-common-sense-gaps §5.2）。
 *
 * 实测问题：`subtract(box(40,40,10), cylinder(4,30))` 之后 `fillet({edges:'|Z', radius:2})`
 * 报 `E_TOPO_NOT_FOUND`（"edge has 1 adjacent face(s)"）。根因不是圆角，是**选边**：
 * 圆柱面是参数曲面，它有一条**接缝边**（几何首尾同一位置，拓扑上只挂在这张面自己
 * 身上）→ `EdgeTopoRef` 的数据模型要求"两邻面成对"→ 整条选择器在展开阶段抛错。
 *
 * 三条判断（写进代码注释也写在这里）：
 * 1. 接缝边不是模型特征，是实现的表示产物——把它选进来再报错等于泄漏内部表示；
 * 2. 失败发生在"选边"阶段、与圆角无关，所以借 `E_TOPO_NOT_FOUND`（命名血缘）是误导；
 * 3. 它逼出了一条假的建模顺序约束（"先圆角后打孔"），同类 CAD 都能孔后圆角。
 *
 * 现在：接缝/退化边在选择阶段被跳过；过滤后一条不剩才报 `E_SELECTOR_EMPTY`
 * （文案含 `seam` 与下一步）；`E_TOPO_NOT_FOUND` 回归"命名血缘真的缺项"。
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { cylinder } from '../../src/api/primitives'
import { fillet } from '../../src/api/fillet'
import { executeScript } from '../../src/node-host/execute-script'
import { resolveSelectorToEdgeRefs, expandEdgeSelectorRefs } from '../../src/api/selectors-to-refs'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120_000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

/** 体积 = 所有实体体积之和。 */
function volumeOf(s: Shape): number {
  const api = getBrepApi()
  const solids = api.getSubShapes(brepOf(s) as never, 'solid' as never) as unknown[]
  return solids.reduce<number>((sum, solid) => sum + Number(api.getVolume(solid as never)), 0)
}

async function rejectionOf(p: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await p
  } catch (e) {
    return e as Error & { code?: string }
  }
  throw new Error('expected the call to reject, but it resolved')
}

/**
 * 带一个**居中通孔**的板：`|Z`（竖边）在孔壁上有接缝边候选。
 *
 * 位置很关键：孔在正中时 OCCT 把孔壁保持成**一张**圆柱面（带一条接缝边，邻面数 = 1），
 * 正是 `E_TOPO_NOT_FOUND` 的来源；孔开在角上时布尔会把它切成两张半圆柱面，接缝边
 * 变成真边（邻面数 = 2），bug 不复现——所以夹具必须居中。
 */
async function plateWithHole(): Promise<Shape> {
  // R4/R5 硬切后选择器→TopoRef 桥必须经 Shape 的 TopoJournal 反查唯一持久 key：
  // 经脚本执行让 subtract 产物挂上真实 journal（裸 API 直接调用无身份账本）。
  const r = await executeScript(`
const plate = cad.box(40, 40, 10)
const hole = cad.cylinder(4, 30, { pnt: [20, 20, 0] })
const p = cad.subtract(plate, hole)
`, { includeOutputs: true })
  if (r.failedAt) throw new Error(r.failedAt.message)
  return r.outputs!.get('p') as Shape
}

describe('孔后圆角（接缝边不得进入候选集）', () => {
  it('fillet({edges: "|Z"}) 在打了孔的板上成功（不再 E_TOPO_NOT_FOUND）', async () => {
    const p = await plateWithHole()
    const filleted = (await fillet(p, { edges: '|Z', radius: 2 } as never)) as Shape
    // 圆角削掉四个外竖棱的材料：体积必须变小，且减得很少（半径 2 的 4 条棱棱长 10）
    const before = volumeOf(p)
    const after = volumeOf(filleted)
    expect(after).toBeLessThan(before)
    expect(before - after).toBeLessThan(4 * 10 * 2 * 2)
  }, 240_000)

  it('选择器展开时跳过接缝边：`|Z` 的 refs 数量 == 四条外竖棱', async () => {
    const p = await plateWithHole()
    const refs = resolveSelectorToEdgeRefs(p, '|Z')
    // 4 条外竖棱（孔壁接缝边被跳过；孔壁与上下面之间的圆边不平行于 Z）
    expect(refs).toHaveLength(4)
    for (const r of refs) expect(typeof r.role).toBe('object')
  }, 240_000)

  it('只剩接缝边时 → E_SELECTION_EMPTY，文案含 seam 与下一步', async () => {
    // 裸圆柱的 `|Z` 只有一条候选：圆柱面的接缝边（邻面数 = 1）。
    const cyl = (await cylinder({ radius: 4, height: 30 })) as Shape
    const err = await rejectionOf(Promise.resolve().then(() => resolveSelectorToEdgeRefs(cyl, '|Z')))
    expect(err.code).toBe('E_SELECTION_EMPTY')
    expect(err.message).toContain('seam')
    // 文案给下一步：narrow the selector / explicit edge refs
    expect(err.message).toMatch(/narrow|edgeRef/i)
  }, 240_000)

  it('E_TOPO_NOT_FOUND 不再被"选到不可指认的边"借用', async () => {
    const cyl = (await cylinder({ radius: 4, height: 30 })) as Shape
    const err = await rejectionOf(Promise.resolve().then(() => resolveSelectorToEdgeRefs(cyl, '|Z')))
    expect(err.code).not.toBe('E_TOPO_NOT_FOUND')
  }, 240_000)

  it('数组形态（["|Z"]）与顶层字符串等价', async () => {
    const p = await plateWithHole()
    const a = resolveSelectorToEdgeRefs(p, '|Z')
    const b = expandEdgeSelectorRefs(p, ['|Z'])
    expect(b).toHaveLength(a.length)
  }, 240_000)

  it('选择器匹配不到任何边 → 空数组（由 op 报 NO_EDGES，不被 E_SELECTOR_EMPTY 吃掉）', async () => {
    const p = await plateWithHole()
    // 圆柱面上没有与 X 平行的直边 → 一条都匹配不到（不是"匹配到但被过滤"）
    expect(resolveSelectorToEdgeRefs(p, '%CYLINDER and |X')).toHaveLength(0)
  }, 240_000)
})