/**
 * 结构化诊断通道（方案 2026-12-14 F7）。
 *
 * 病根：三类告警（裸数字角度猜测 / 贴面 cut 自动外扩 / 消费后再引用）一直只进
 * `diagnostics: string[]`——纯文本里没有可断言的东西，CI 侧等于不存在（本轮做 STEP
 * 验收时，比对脚本从头到尾没打印过 `diagnostics`）。
 *
 * 现在 `executeScript` 追加 `diagnosticEntries[]`：与 `diagnostics` **等长同序**，
 * 每条带 `code` / `severity` / 可选 `op` `lineNo`。本测试钉住：
 * ① 三码可见；② 两路等长同序（这是契约，破坏它下游就会错位）。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

describe('diagnosticEntries：可断言的告警通道', () => {
  it('贴面 cut 自动外扩 → W_COINCIDENT_CUT_GUARD', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { align: 'min' })
      let b = cad.box(2, 10, 10, { at: [-1, 5, 5], align: 'center' })
      let c = cad.cut(a, b)
    `, {})
    expect(r.failedAt).toBeUndefined()
    const codes = r.diagnosticEntries.map((e) => e.code)
    expect(codes).toContain('W_COINCIDENT_CUT_GUARD')
    const hit = r.diagnosticEntries.find((e) => e.code === 'W_COINCIDENT_CUT_GUARD')!
    expect(hit.severity).toBe('warn')
    expect(hit.message).toContain('coincident-cut guard')
  }, 120_000)

  it('消费后再引用 → W_USE_AFTER_CONSUME', async () => {
    const r = await executeScript(`
      let b = cad.box(10, 10, 10, { align: 'min' })
      let t = cad.cylinder(1, 20, { at: [0, 0, -5] }, { align: 'min' })
      let i = cad.intersect(b, t)
      let j = cad.intersect(b, cad.cylinder(1, 20, { at: [2, 0, -5] }, { align: 'min' }))
    `, { })
    const hit = r.diagnosticEntries.find((e) => e.code === 'W_USE_AFTER_CONSUME')!
    expect(hit).toBeDefined()
    expect(hit.message).toContain('already consumed')
  }, 120_000)

  it('成组 common → W_BOOLEAN_TOOLS_GROUPED（且只一条）', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { at: [0, 0, 0], align: 'center' })
      let b = cad.cylinder(1, 20, { at: [-2, 0, -10] }, { align: 'min' })
      let c = cad.cylinder(1, 20, { at: [2, 0, -10] }, { align: 'min' })
      let hit = cad.boolean([a], [b, c], "common")
    `, {})
    const grouped = r.diagnosticEntries.filter((e) => e.code === 'W_BOOLEAN_TOOLS_GROUPED')
    expect(grouped).toHaveLength(1)
    expect(grouped[0]!.op).toBe('boolean')
  }, 120_000)

  it('静态量纲警告也带 code（E_DIM_BARE_NUMBER）', async () => {
    const r = await executeScript(`let p = cad.box(10, 10, 10, { align: 'min' })`, {})
    expect(r.diagnosticEntries.some((e) => e.code === 'E_DIM_BARE_NUMBER')).toBe(true)
  }, 120_000)

  it('两路等长同序：entries[i].message === diagnostics[i]', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10, { at: [1, 2, 3] })
      let b = cad.box(2, 2, 2, { align: 'min' })
      let u = cad.union(a, b)
    `, {})
    expect(r.diagnosticEntries).toHaveLength(r.diagnostics.length)
    for (let i = 0; i < r.diagnostics.length; i++) {
      expect(r.diagnosticEntries[i]!.message).toBe(r.diagnostics[i])
    }
  }, 120_000)
})
