/**
 * boolean/coplanar-through-hole —— 「共面贴齐的通孔」不得被体检误伤、也不得算错。
 *
 * ## 场景
 *
 * 10³ 立方体居中（z∈[-5,5]），φ5×10 圆柱刀同轴、高等于块高 ⇒ 刀具上下端面与块的
 * 上下底面**共面贴齐**（tMin=bMin、tMax=bMax）。这是典型的退化口径：交叠是**正体积**
 * （πr²h），不是零体积，所以 `coincident-cut.ts` 的贴面外扩防护按设计**不介入**
 * （见该模块注释：「tool 已侵入 base、某面恰好贴 base 表面……外扩纯属多余」）。
 *
 * ## 断言什么
 *
 * 1. `cad.cut` 不抛 `E_BOOLEAN_SUSPECT`（出口体检不得把健康结果误判成坏壳）；
 * 2. 去料恰为 π·r²·h（孔真的贯穿，不是盲孔、也不是薄壳残留）；
 * 3. 通孔性：轴线上的点不在结果内、孔壁附近的材料在结果内；
 * 4. 包围盒不变（没有被多切/少切出界）。
 *
 * 对照组：同刀但高 4（盲孔）去料应为 π·r²·4，且轴线中点仍在材料内。
 */
import { describe, it, expect } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

const R = 2.5
const BOX = 10
/** 期望去料（mm³）。 */
const EXPECT_THRU = Math.PI * R * R * BOX
const EXPECT_BLIND = Math.PI * R * R * 4

async function run(body: string) {
  const res = await executeScript(
    `const box = cad.box(${BOX}, ${BOX}, ${BOX}, { pnt: [-5, -5, -5] });\nconst v_box = cad.volume(box);\n` + body,
    { includeOutputs: true },
  )
  const vals = new Map<string, unknown>()
  for (const [k, v] of res.activeValues ?? []) vals.set(k, v)
  return { vals, failedAt: res.failedAt }
}

describe('boolean/coplanar-through-hole', () => {
  it('共面贴齐通孔：体积精确、无 E_BOOLEAN_SUSPECT、孔真贯穿', async () => {
    const r = await run(`
const tool = cad.cylinder(${R}, ${BOX}, { pnt: [0, 0, -5] });
const hole = cad.cut(box, tool);
const v_hole = cad.volume(hole);
const mn = cad.bboxMin(hole);
const mx = cad.bboxMax(hole);
const p_axis_mid = cad.containsPoint(hole, [0, 0, 0]);
const p_axis_bot = cad.containsPoint(hole, [0, 0, -4.9]);
const p_wall_mat = cad.containsPoint(hole, [4.5, 0, 0]);
`)
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    // 纯算术中间量不进 activeValues，removed 由 v_box/v_hole 在测试侧重算。
    const removed = Number(r.vals.get('v_box')) - Number(r.vals.get('v_hole'))
    expect(Math.abs(removed - EXPECT_THRU)).toBeLessThan(1e-6)
    // 通孔性：轴线上（孔内）不在结果中；孔壁外的材料仍在。
    expect(r.vals.get('p_axis_mid')).toBe(false)
    expect(r.vals.get('p_axis_bot')).toBe(false)
    expect(r.vals.get('p_wall_mat')).toBe(true)
    // 包围盒仍是 10³ 块域，未被切出界。
    expect(r.vals.get('mn')).toEqual([-5, -5, -5])
    expect(r.vals.get('mx')).toEqual([5, 5, 5])
  }, 120000)

  it('对照：同刀盲孔（h=4）去料为 πr²·4，轴心上部仍是材料', async () => {
    const r = await run(`
const tool = cad.cylinder(${R}, 4, { pnt: [0, 0, -5] });
const hole = cad.cut(box, tool);
const v_hole = cad.volume(hole);
const p_axis_top = cad.containsPoint(hole, [0, 0, 0]);
`)
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const removed = Number(r.vals.get('v_box')) - Number(r.vals.get('v_hole'))
    expect(Math.abs(removed - EXPECT_BLIND)).toBeLessThan(1e-6)
    expect(r.vals.get('p_axis_top')).toBe(true)
  }, 120000)

  it('对照：刀高出块（h=20）与贴齐刀结果一致（去料不因越出而变大）', async () => {
    const r = await run(`
const tool = cad.cylinder(${R}, 20, { pnt: [0, 0, -10] });
const hole = cad.cut(box, tool);
const v_hole = cad.volume(hole);
const p_axis_mid = cad.containsPoint(hole, [0, 0, 0]);
`)
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const removed = Number(r.vals.get('v_box')) - Number(r.vals.get('v_hole'))
    expect(Math.abs(removed - EXPECT_THRU)).toBeLessThan(1e-6)
    expect(r.vals.get('p_axis_mid')).toBe(false)
  }, 120000)
})
