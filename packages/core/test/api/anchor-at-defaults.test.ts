/**
 * 基元锚点的默认值语义（方案 2026-12-14 F3）。
 *
 * 两条事实必须同时钉住——它们是本轮把"10³ 居中块"读错的直接原因：
 * 1. `at` 给 box 的语义是**底面中心**（`ALIGN_BASE = ['center','center','min']`），
 *    不是三轴居中；
 * 2. **`at` 的有无会改默认对齐**：省略 `at` → 原生锚点（box 角点在原点）；
 *    给了 `at` → BASE。于是 `box(10,10,10,{at:[0,0,0]})` ≠ `box(10,10,10)`。
 *
 * 这两条是**既有设计**（`anchor.ts` 注释写明，存量几何依赖它），本方案不改几何，
 * 只保证：① 行为与文档表一致；② 给了 `at` 却没给 `align` 时有一次 notice。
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

describe('anchor: at 的默认对齐', () => {
  it('box(10,10,10) → 角点在原点 [0,10]³', async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10)`)
    expect(near(b.min, [0, 0, 0])).toBe(true)
    expect(near(b.max, [10, 10, 10])).toBe(true)
  }, 120_000)

  it('box(...,{at}) → X/Y 居中、Z 底面（BASE）', async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10, { at: [1, 2, 3] })`)
    expect(near(b.min, [-4, -3, 3])).toBe(true)
    expect(near(b.max, [6, 7, 13])).toBe(true)
  }, 120_000)

  it('box(...,{at, align:"center"}) → 三轴居中', async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10, { at: [1, 2, 3], align: 'center' })`)
    expect(near(b.min, [-4, -3, -2])).toBe(true)
    expect(near(b.max, [6, 7, 8])).toBe(true)
  }, 120_000)

  it('box(...,{align:"center"}) → at 缺省为原点，三轴居中', async () => {
    const b = await bboxOf('p', `let p = cad.box(10, 10, 10, { align: 'center' })`)
    expect(near(b.min, [-5, -5, -5])).toBe(true)
    expect(near(b.max, [5, 5, 5])).toBe(true)
  }, 120_000)

  it('cylinder(1,10,{at}) → 底面轴心在 at', async () => {
    const b = await bboxOf('p', `let p = cad.cylinder(1, 10, { at: [1, 2, 3] })`)
    const tol = 0.02 // 圆周三角化内接
    expect(Math.abs(b.min[0]! - 0) < tol && Math.abs(b.max[0]! - 2) < tol).toBe(true)
    expect(Math.abs(b.min[1]! - 1) < tol && Math.abs(b.max[1]! - 3) < tol).toBe(true)
    expect(near(b.min.slice(2), [3])).toBe(true)
    expect(near(b.max.slice(2), [13])).toBe(true)
  }, 120_000)

  it('给了 at 没给 align 时只报一条 notice', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { at: [0, 0, 0] })
      let b = cad.box(10, 10, 10, { at: [20, 0, 0] })
      let c = cad.box(10, 10, 10, { at: [40, 0, 0] })
      let u = cad.union(a, b)
      let u2 = cad.union(u, c)
    `, { mode: 'brep' })
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnostics.filter((d) => d.includes('已给但没给'))).toHaveLength(1)
  }, 120_000)
})
