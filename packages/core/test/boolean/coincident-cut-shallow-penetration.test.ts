/**
 * boolean/coincident-cut-shallow-penetration —— 「浅侵入」不得被贴面防护误判为零体积。
 *
 * ## 场景（faijs-freecad 055 Digital_caliper / Body003.Pocket016 实测）
 *
 * base = 236 × 0.8 × 12.4 板；tool = 5.33 × 0.01 × 11.4 棱柱，底面在 y=-0.005、
 * 顶面在 y=+0.005，即**已侵入** base 0.005mm（正体积交叠），同时顶面 z=12.4 与
 * base 顶面贴齐。真实去料 = 5.33 × 0.005 × 11.4 = 0.30381 mm³。
 *
 * `coincident-cut.ts` 的 `detectCoincidentShells` 只用 `|tMax - bMin| < clearance`
 * 判定「tool 顶面贴 base 底面、tool 在该轴位于 base 外」，没有校验 tool 是否真的
 * 位于 base 之外。当侵入深度小于 `COINCIDENT_EPS`（0.01mm）时，浅侵入被误判成
 * 零体积贴面：防护在 tool 的 +y 侧 fuse 一块**tool 包围盒**薄壳（5.33 × 11.4 × 0.01），
 * 于是多切 0.60762 mm³ —— 055 Body003 候选比真值少 0.6076 mm³ 的全部来源
 * （真值 2339.1068 vs 候选 2338.4992）。
 *
 * ## 断言什么
 *
 * 1. 去料恰为真实交叠体积，不被放大；
 * 2. `coincident-cut guard` 诊断零命中（合法侵入不得触发外扩）；
 * 3. 对照：真正的零体积贴面（tool 完全在 base 外、顶面贴 base 底面）仍须触发防护。
 */
import { describe, it, expect } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

/** tool 与 base 的真实交叠体积（mm³）。 */
const EXPECT_REMOVED = 5.33 * 0.005 * 11.4

async function run(body: string) {
  const res = await executeScript(
    `const base = cad.box(236, 0.8, 12.4, { pnt: [0, 0, 0] });\nconst v_base = cad.volume(base);\n` + body,
    { includeOutputs: true },
  )
  const vals = new Map<string, unknown>()
  for (const [k, v] of res.activeValues ?? []) vals.set(k, v)
  return { vals, failedAt: res.failedAt, diagnostics: res.diagnostics }
}

function guardHits(diagnostics: string[]): string[] {
  return diagnostics.filter((d) => d.includes('coincident-cut guard'))
}

describe('boolean/coincident-cut-shallow-penetration', () => {
  it('浅侵入（交叠 0.005 < COINCIDENT_EPS）：去料等于真实交叠，且不触发贴面外扩', async () => {
    const r = await run(`
const tool = cad.box(5.33, 0.01, 11.4, { pnt: [11, -0.005, 1] });
const out = cad.cut(base, tool);
const v_out = cad.volume(out);
`)
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const removed = Number(r.vals.get('v_base')) - Number(r.vals.get('v_out'))
    expect(Math.abs(removed - EXPECT_REMOVED)).toBeLessThan(1e-6)
    expect(guardHits(r.diagnostics)).toHaveLength(0)
  }, 120000)

  it('对照：真零体积贴面（tool 在 base 外、顶面贴 base 底面）仍触发防护并成功', async () => {
    const r = await run(`
const tool = cad.box(5.33, 0.01, 11.4, { pnt: [11, -0.01, 1] });
const out = cad.cut(base, tool);
const v_out = cad.volume(out);
`)
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    // tool 完全在 base 下方、顶面 y=0 恰贴 base 底面（真零体积贴面）：
    // 防护必须命中并外扩 ε，切掉 5.33×11.4×0.01 的薄层，不得静默空转。
    expect(guardHits(r.diagnostics).length).toBeGreaterThan(0)
    const removed = Number(r.vals.get('v_base')) - Number(r.vals.get('v_out'))
    expect(Math.abs(removed - 5.33 * 11.4 * 0.01)).toBeLessThan(1e-6)
  }, 120000)
})
