/**
 * 布尔默认恢复阶梯 P0 回归：
 * - 共面贴合 / 微小重叠的 band 默认稳定；
 * - 不相交/仅棱点接触语义不被误伤；
 * - cut/common 退化接触；
 * - 走恢复时发 W_BOOLEAN_AUTO_RECOVERED（主路径成功不发）。
 */
import { describe, it, expect } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

const AUTO = 'W_BOOLEAN_AUTO_RECOVERED'

function activeNumber(out: { activeValues?: ReadonlyMap<string, unknown> }, name: string): number {
  return Number(out.activeValues?.get(name))
}

describe('boolean 默认恢复阶梯（P0）', () => {
  it('两段共面贴合 band：union 得单 solid、体积=和、bbox 正确', async () => {
    const out = await executeScript([
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })',
      'let u = cad.union(a, b)',
      'let v = cad.volume(u)',
      'let bmin = cad.bboxMin(u)',
      'let bmax = cad.bboxMax(u)',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt).toBeUndefined()
    expect(activeNumber(out, 'v')).toBeCloseTo(2000, 5)
    const mins = out.activeValues?.get('bmin') as number[] | undefined
    const maxs = out.activeValues?.get('bmax') as number[] | undefined
    expect(mins?.[0]).toBeCloseTo(0, 6)
    expect(maxs?.[0]).toBeCloseTo(20, 6)
    for (const e of out.diagnosticEntries.filter((x) => x.code === AUTO)) {
      expect(e.message).toMatch(/explode-solids|unify-inputs|grouped-boolean|fuzzy-(fuse|cut|common)/)
    }
  }, 120_000)

  it('六段共面 band 一次 union：体积 11000、单 solid', async () => {
    const out = await executeScript([
      'let b0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b1 = cad.box(5, 10, 10, { pnt: [10, 0, 0] })',
      'let b2 = cad.box(50, 10, 10, { pnt: [15, 0, 0] })',
      'let b3 = cad.box(5, 10, 10, { pnt: [65, 0, 0] })',
      'let b4 = cad.box(20, 10, 10, { pnt: [70, 0, 0] })',
      'let b5 = cad.box(20, 10, 10, { pnt: [90, 0, 0] })',
      'let u = cad.union(b0, b1, b2, b3, b4, b5, { expectSolids: 1 })',
      'let v = cad.volume(u)',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt).toBeUndefined()
    expect(activeNumber(out, 'v')).toBeCloseTo(11000, 5)
  }, 120_000)

  it('微小重叠（1e-4 / 1e-6 搭接）union 稳定且体积符合解析值', async () => {
    for (const overlap of [1e-4, 1e-6]) {
      const x = 10 - overlap
      const out = await executeScript([
        'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
        `let b = cad.box(10, 10, 10, { pnt: [${x}, 0, 0] })`,
        'let u = cad.union(a, b, { expectSolids: 1 })',
        'let v = cad.volume(u)',
      ].join('\n'), { includeOutputs: true })
      expect(out.failedAt, `overlap=${overlap}: ${out.failedAt?.message}`).toBeUndefined()
      expect(activeNumber(out, 'v')).toBeCloseTo(2000 - overlap * 100, 5)
    }
  }, 180_000)

  it('不相交两体不被自动恢复误粘：仍 2 solids 并告警，expectSolids:1 拒绝', async () => {
    const warn = await executeScript([
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [30, 0, 0] })',
      'let u = cad.union(a, b)',
      'let v = cad.volume(u)',
    ].join('\n'), { includeOutputs: true })
    expect(warn.failedAt).toBeUndefined()
    expect(activeNumber(warn, 'v')).toBeCloseTo(2000, 5)
    expect(warn.diagnosticEntries.some((e) => e.code === 'W_BOOLEAN_MULTI_SOLID')).toBe(true)
    expect(warn.diagnosticEntries.some((e) => e.code === AUTO)).toBe(false)

    const bad = await executeScript([
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [30, 0, 0] })',
      'let u = cad.union(a, b, { expectSolids: 1 })',
    ].join('\n'), { includeOutputs: true })
    expect(bad.failedAt?.code ?? bad.failedAt?.message ?? '').toMatch(/E_BOOLEAN_SOLID_COUNT_MISMATCH/)
  }, 120_000)

  it('退化接触 cut（共面贴合刀）与 common（浅重叠）稳定', async () => {
    const cut = await executeScript([
      'let plate = cad.box(20, 10, 10, { pnt: [0, 0, 0] })',
      'let tool = cad.box(10, 10, 10, { pnt: [10, 0, 0] })',
      'let c = cad.subtract(plate, tool)',
      'let v = cad.volume(c)',
    ].join('\n'), { includeOutputs: true })
    expect(cut.failedAt).toBeUndefined()
    expect(activeNumber(cut, 'v')).toBeCloseTo(1000, 5)

    const common = await executeScript([
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [9.9999, 0, 0] })',
      'let c = cad.intersect(a, b)',
      'let v = cad.volume(c)',
    ].join('\n'), { includeOutputs: true })
    expect(common.failedAt).toBeUndefined()
    expect(activeNumber(common, 'v')).toBeCloseTo(0.01, 5)
  }, 120_000)

  it('主路径成功时不发 W_BOOLEAN_AUTO_RECOVERED（正常重叠 union）', async () => {
    const out = await executeScript([
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [5, 0, 0] })',
      'let u = cad.union(a, b, { expectSolids: 1 })',
      'let v = cad.volume(u)',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt).toBeUndefined()
    expect(activeNumber(out, 'v')).toBeCloseTo(1500, 5)
    expect(out.diagnosticEntries.some((e) => e.code === AUTO)).toBe(false)
  }, 120_000)
})
