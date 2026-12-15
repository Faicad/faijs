/**
 * 多操作数布尔的两种语义（方案 2026-12-14 F2）。
 *
 * 同一个「交集」意图有两条入口，语义**不同**且此前都没文档：
 * - `cad.boolean([a], [b, c], 'common')` → `a ∩ (b ∪ c)`（tools 一次成组下发内核）
 * - `cad.intersect(a, b, c)`            → `(a ∩ b) ∩ c`（api/boolean 的链式）
 *
 * 实测（2026-12-14，box 明确居中 10³、b/c 是 x=∓2 的两根不连通穿体圆柱，各 31.41592653589793）：
 * - 成组给 **62.831853071795855**（两段都算进交集）
 * - 链式给 **0**（b∩c 空）
 *
 * 语义不改（两种都有真实用途），只把"你选了哪一种"说出来；本测试断言：
 * ① 两条入口各自的解析值；② 多刀 `cut` 与串行 `cut` 逐位一致（推翻"只吃第一刀"的旧怀疑）；
 * ③ 成组 common 每次运行只报一条 notice。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

const TWO_CYL = 2 * Math.PI * 1 * 1 * 10 // 62.83185307179586

describe('多操作数布尔：成组（boolean）vs 链式（intersect/cut）', () => {
  it('boolean([a],[b,c],"common") = a ∩ (b∪c)', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { at: [0, 0, 0], align: 'center' })
      let b = cad.cylinder(1, 20, { at: [-2, 0, -10] })
      let c = cad.cylinder(1, 20, { at: [2, 0, -10] })
      let hit = cad.boolean([a], [b, c], "common")
      let v = cad.volume(hit)
    `, { mode: 'brep', includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('v'))).toBeCloseTo(TWO_CYL, 9)
    // 成组语义必须说出来（否则调用方无法分辨自己选了哪一种）
    const notices = r.diagnostics.filter((d) => d.includes('并集成组'))
    expect(notices).toHaveLength(1)
  }, 120_000)

  it('intersect(a,b,c) = (a∩b)∩c（不连通的 b/c ⇒ 0）', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { at: [0, 0, 0], align: 'center' })
      let b = cad.cylinder(1, 20, { at: [-2, 0, -10] })
      let c = cad.cylinder(1, 20, { at: [2, 0, -10] })
      let both = cad.intersect(a, b, c)
      let v = cad.volume(both)
    `, { mode: 'brep', includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('v'))).toBe(0)
  }, 120_000)

  it('cut(a,b,c) 逐刀都跑，与 cut(cut(a,b),c) 逐位一致', async () => {
    const r = await executeScript(`
      let a1 = cad.box(10, 10, 10, { align: 'min' })
      let k1 = cad.cylinder(1, 20, { at: [-2, 0, -10] })
      let k2 = cad.cylinder(1, 20, { at: [2, 0, -10] })
      let step = cad.cut(cad.cut(a1, k1), k2)
      let a2 = cad.box(10, 10, 10, { align: 'min' })
      let k3 = cad.cylinder(1, 20, { at: [-2, 0, -10] })
      let k4 = cad.cylinder(1, 20, { at: [2, 0, -10] })
      let multi = cad.cut(a2, k3, k4)
      let vs = cad.volume(step)
      let vm = cad.volume(multi)
    `, { mode: 'brep', includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const vs = Number(r.activeValues?.get('vs'))
    const vm = Number(r.activeValues?.get('vm'))
    expect(vm).toBeCloseTo(1000 - 2 * 7.853981633974483, 6)
    expect(vm).toBe(vs)
  }, 120_000)
})
