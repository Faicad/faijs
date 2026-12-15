/**
 * 基元锚点的默认值语义（2026-12-15 统一后的判据）。
 *
 * 历史：2026-12-14 的误判（"多刀 cut 只吃一刀"、"common 数量级离谱"）追到最后
 * 都不是布尔，而是**把裸调 box 当成居中块**——当时默认对齐取决于 `at` 有没有写：
 * 省略 `at` → 原生锚点（box 角点在原点），给了 `at` → BASE。于是
 * `box(10,10,10,{at:[0,0,0]})` ≠ `box(10,10,10)`，两者差半个 X/Y。
 *
 * 现在只有一个默认值，与 `at` 有无无关：
 * - box / cylinder / cone → BASE（X/Y 居中、Z 底面）；
 * - sphere → 三轴居中。
 * 也就是说 `box(w,d,h)` ≡ `box(w,d,h,{at:[0,0,0]})`，`at` 退化成纯平移。
 * 想要"角点在原点"这类老形态，必须显式写 `align:'min'`。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

interface Bbox { min: [number, number, number]; max: [number, number, number] }

async function bboxOf(variable: string, code: string): Promise<Bbox> {
  const r = await executeScript(code, { mode: 'brep', measure: true })
  expect(r.failedAt).toBeUndefined()
  const m = r.measurements?.find((x) => x.name === variable)
  expect(m, `measurement for ${variable}`).toBeDefined()
  const b = m!.values.bbox as Bbox
  return b
}

const near = (a: readonly number[], b: readonly number[]): boolean =>
  a.every((v, i) => Math.abs(v - b[i]!) < 1e-6)

describe('anchor: 默认对齐唯一（与 at 有无无关）', () => {
  it('box(10,10,10) → BASE：X/Y 居中、Z 底面 [-5,-5,0]..[5,5,10]', async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10)`)
    expect(near(b.min, [-5, -5, 0])).toBe(true)
    expect(near(b.max, [5, 5, 10])).toBe(true)
  }, 120_000)

  it('判据：box(10,10,10) 与 box(10,10,10,{at:[0,0,0]}) 逐点相同', async () => {
    const bare = await bboxOf('p', `let p = cad.box(10, 10, 10)`)
    const zero = await bboxOf('p', `let p = cad.box(10, 10, 10, { at: [0, 0, 0] })`)
    expect(near(bare.min, zero.min)).toBe(true)
    expect(near(bare.max, zero.max)).toBe(true)
  }, 120_000)

  it('box(...,{at:[1,2,3]}) → 底面中心落在 at（BASE 不变）', async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10, { at: [1, 2, 3] })`)
    expect(near(b.min, [-4, -3, 3])).toBe(true)
    expect(near(b.max, [6, 7, 13])).toBe(true)
  }, 120_000)

  it("box(...,{align:'min'}) → 老语义（角点在原点）要显式写", async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10, { align: 'min' })`)
    expect(near(b.min, [0, 0, 0])).toBe(true)
    expect(near(b.max, [10, 10, 10])).toBe(true)
  }, 120_000)

  it("box(...,{at, align:'center'}) → 三轴居中", async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10, { at: [1, 2, 3], align: 'center' })`)
    expect(near(b.min, [-4, -3, -2])).toBe(true)
    expect(near(b.max, [6, 7, 8])).toBe(true)
  }, 120_000)

  it('box(...,{align:"center"}) → at 缺省为原点，三轴居中', async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10, { align: 'center' })`)
    expect(near(b.min, [-5, -5, -5])).toBe(true)
    expect(near(b.max, [5, 5, 5])).toBe(true)
  }, 120_000)

  it('cylinder(1,10) 与 cylinder(1,10,{at:[0,0,0]}) 同样一致（原本就无分叉）', async () => {
    const bare = await bboxOf('p', `let p = cad.cylinder(1, 10)`)
    const zero = await bboxOf('p', `let p = cad.cylinder(1, 10, { at: [0, 0, 0] })`)
    expect(near(bare.min, zero.min)).toBe(true)
    expect(near(bare.max, zero.max)).toBe(true)
    // BASE：底面轴心在原点
    expect(near(bare.min.slice(2), [0])).toBe(true)
    expect(near(bare.max.slice(2), [10])).toBe(true)
  }, 120_000)

  it('cylinder(1,10,{at}) → 底面轴心在 at', async () => {
    const b = await bboxOf('p', `let p = cad.cylinder(1, 10, { at: [1, 2, 3] })`)
    const tol = 0.02 // 圆周三角化内接
    expect(Math.abs(b.min[0]! - 0) < tol && Math.abs(b.max[0]! - 2) < tol).toBe(true)
    expect(Math.abs(b.min[1]! - 1) < tol && Math.abs(b.max[1]! - 3) < tol).toBe(true)
    expect(near(b.min.slice(2), [3])).toBe(true)
    expect(near(b.max.slice(2), [13])).toBe(true)
  }, 120_000)

  it('不再有"at 已给但没给 align"的提示（前提已不存在）', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { at: [0, 0, 0] })
      let b = cad.box(10, 10, 10, { at: [20, 0, 0] })
      let c = cad.box(10, 10, 10, { at: [40, 0, 0] })
      let u = cad.union(a, b)
      let u2 = cad.union(u, c)
    `, { mode: 'brep' })
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnostics.filter((d) => d.includes('已给但没给'))).toHaveLength(0)
  }, 120_000)
})