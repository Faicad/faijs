/**
 * @vitest-environment node
 *
 * G5：pocket/boss 的"静默不切"（方案 2026-12-14-common-sense-gaps §5.5）。
 *
 * ## 5a 朝向：**验证结果是"绕向无关"，所以没有加朝向规范化**
 *
 * 计划里的假设是"轮廓反向 → 截面法向朝下 → 工具实体翻向 → cut 静默不切"。
 * 按计划要求先做双向验证（同一轮廓正/反绕向各跑一次比体积），实测：
 *
 * | 轮廓绕向 | pocket 后体积（板 4000 mm³） |
 * |---|---|
 * | CCW  | 3952 |
 * | CW   | 3952 |
 *
 * 两次结果**逐位相同**——`makeFace` 出来的面朝向不影响 cut 的材料侧判定，假设被
 * 证伪。按计划 §9「根因未验证前不写修复」，不实现 `profileToFace(targetNormal)`
 * 规范化（那会是一段不改变任何行为的代码），改为把这条性质**固化成回归测试**：
 * 哪天朝向真的开始影响结果，这个用例会先红。
 *
 * ## 5b 体积守门：真正的失败模式是"没有失败"
 *
 * 实测最坏的一种输入：**开口轮廓**当截面。`pocket` 不报错，返回一个体积为
 * **−27.7 mm³** 的坏实体——用户看到的是"建好了"，模型却已经废了。所以 pocket/boss
 * 在返回前量体积：方向不对（cut 不减材料 / fuse 不加材料）或结果非法（负/NaN）
 * 一律报错，把"什么都没发生"变成"明确报错"。
 *
 * ## 5c 前门闭合校验（2026-12-14 追加）
 *
 * 体积守门只是兜底：它跑完布尔才判，只能说"结果不对"，说不出"轮廓开口"。闭合性是
 * 结构性质，调用当刻就能判，因此 `profileToFace` 现在先查 `curveIsClosed`，开口
 * 直接报 `E_PROFILE_OPEN`（本文件第 5b 组里那个用例随之改判）。体积守门保留，用来
 * 抓前门管不到的那几类：工具整体在体外、共面退化、自交轮廓。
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
import { box } from '../../src/api/primitives'
import { wire } from '../../src/api/wire'
import { pocket, boss } from '../../src/api/generated/operations'
import { volumeGuard } from '../../src/api/brep-operations/compoundFns'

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

const CCW = [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0]]
const CW = [[-2, -2, 0], [-2, 2, 0], [2, 2, 0], [2, -2, 0]]

const plate = async (): Promise<Shape> => (await box({ width: 20, depth: 20, height: 10, pnt: [-10, -10, -5] })) as Shape

describe('G5a 朝向双向验证（结论：绕向无关，故不做朝向规范化）', () => {
  it('同一轮廓正/反绕向，pocket 后体积逐位相同', async () => {
    const ccw = (await wire(CCW as never, { closed: true } as never)) as Shape
    const cw = (await wire(CW as never, { closed: true } as never)) as Shape
    const a = (await pocket((await plate()) as never, { profile: ccw, depth: 3 } as never)) as Shape
    const b = (await pocket((await plate()) as never, { profile: cw, depth: 3 } as never)) as Shape
    expect(volumeOf(a)).toBeCloseTo(volumeOf(b), 9)
    // 两种绕向都真的切掉了 4×4×3 = 48
    expect(volumeOf(a)).toBeCloseTo(4000 - 48, 3)
  }, 240_000)

  it('反绕向不掉进"静默不切"：体积一定小于原板', async () => {
    const cw = (await wire(CW as never, { closed: true } as never)) as Shape
    const out = (await pocket((await plate()) as never, { profile: cw, depth: 3 } as never)) as Shape
    expect(volumeOf(out)).toBeLessThan(volumeOf(await plate()))
  }, 240_000)
})

describe('G5b 体积守门：pocket 真的减少了材料', () => {
  it('正常 pocket（depth 3）：体积 == 4000 − 48', async () => {
    const w = (await wire(CCW as never, { closed: true } as never)) as Shape
    const out = (await pocket((await plate()) as never, { profile: w, depth: 3 } as never)) as Shape
    expect(volumeOf(out)).toBeCloseTo(3952, 3)
  }, 240_000)

  it('开口轮廓当截面 → E_PROFILE_OPEN（前门拦下，见 profile-closed-gate.test.ts）', async () => {
    const open = (await wire(CCW as never)) as Shape
    const err = await rejectionOf(
      Promise.resolve().then(async () => pocket((await plate()) as never, { profile: open, depth: 3 } as never)),
    )
    // G5c 之后这道闸前移到 profileToFace：不再是"体积算出来不对"，而是"轮廓不闭合"。
    expect(err.code).toBe('E_PROFILE_OPEN')
    expect(err.message).toMatch(/closed/)
  }, 240_000)

  it('boss 正常（height 3）：体积 == 4000 + 48', async () => {
    const w = (await wire(CCW as never, { closed: true } as never)) as Shape
    const out = (await boss((await plate()) as never, { profile: w, height: 3 } as never)) as Shape
    expect(volumeOf(out)).toBeCloseTo(4048, 3)
  }, 240_000)
})

describe('G5b 体积守门：判据本身（纯函数，覆盖几何里难造的分支）', () => {
  it('pocket 没减少材料 → E_POCKET_NO_MATERIAL，文案给下一步', () => {
    const g = volumeGuard('pocket', 1000, 1000)
    expect(g?.code).toBe('E_POCKET_NO_MATERIAL')
    expect(g?.message).toMatch(/depth|face/)
  })

  it('pocket 反而增加材料（方向反了）→ E_POCKET_NO_MATERIAL', () => {
    expect(volumeGuard('pocket', 1000, 1200)?.code).toBe('E_POCKET_NO_MATERIAL')
  })

  it('pocket 结果体积为负 / NaN → E_POCKET_INVALID_RESULT', () => {
    expect(volumeGuard('pocket', 1000, -20)?.code).toBe('E_POCKET_INVALID_RESULT')
    expect(volumeGuard('pocket', 1000, Number.NaN)?.code).toBe('E_POCKET_INVALID_RESULT')
  })

  it('boss 没增加材料 → E_BOSS_NO_MATERIAL', () => {
    const g = volumeGuard('boss', 1000, 1000)
    expect(g?.code).toBe('E_BOSS_NO_MATERIAL')
    expect(g?.message).toMatch(/height|face/)
  })

  it('boss 结果非法 → E_BOSS_INVALID_RESULT', () => {
    expect(volumeGuard('boss', 1000, -1)?.code).toBe('E_BOSS_INVALID_RESULT')
  })

  it('体积按预期变化时放行（undefined）', () => {
    expect(volumeGuard('pocket', 1000, 999.5)).toBeUndefined()
    expect(volumeGuard('boss', 1000, 1000.5)).toBeUndefined()
    // 浮点噪声不误报：1e-9 相对容差内的变化视为"没变"
    expect(volumeGuard('pocket', 1000, 1000 - 1e-9)?.code).toBe('E_POCKET_NO_MATERIAL')
    expect(volumeGuard('pocket', 1000, 1000 - 1e-3)).toBeUndefined()
  })
})