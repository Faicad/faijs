/**
 * 位置参数形态守卫（方案 2026-12-14 F4 / F9）。
 *
 * 实测问题：`cad.circularPattern(pin, { count: 10, angleStep: 36 })` —— 选项对象落进
 * `axis` 槽，只报 `count must be a positive integer, got undefined`：既没说这是位置参数，
 * 也没给签名，调用方只能去翻 190 KB 的清单。
 *
 * 现在命中就抛 `E_ARGS_POSITIONAL`，并把**规范签名 + 一行正确写法**直接放进 message
 * （报错即文档）。同时把 pattern 家族的两条裸 `Error` 换成带 code 的 FaijsError：
 * `E_PATTERN_INVALID_COUNT` / `E_PATTERN_INVALID_STEP`。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

const PIN = `let pin = cad.cylinder(0.3, 4, { at: [8, 0, -1] })`

describe('E_ARGS_POSITIONAL：位置参数被写成选项对象', () => {
  it('circularPattern(shape, {count, angleStep}) → 报签名而非 undefined', async () => {
    const r = await executeScript(`${PIN}
      let p = cad.circularPattern(pin, { count: 10, angleStep: 36 })
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_POSITIONAL')
    expect(r.failedAt?.message).toContain('circularPattern(shape, axis, count, angleStep?, center?)')
    expect(r.failedAt?.message).toContain('[0, 0, 1]')
  }, 120_000)

  it('linearPattern(shape, {count, spacing}) → E_ARGS_POSITIONAL', async () => {
    const r = await executeScript(`
      let p = cad.linearPattern(cad.box(2, 2, 2, { align: 'min' }), { count: 3, spacing: 5 })
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_POSITIONAL')
    expect(r.failedAt?.message).toContain('linearPattern(shape, direction, count, spacing)')
  }, 120_000)

  it('旧的 box({ size }) 形态仍走 E_ARGS_FORM（两种错形态不许互相吃掉）', async () => {
    const r = await executeScript(`let p = cad.box({ align: 'min', size: 10 })`, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_ARGS_FORM')
  }, 120_000)
})

describe('E_PATTERN_INVALID_COUNT / STEP：值域错误带 code 与签名 hint', () => {
  it('count = 0 → E_PATTERN_INVALID_COUNT', async () => {
    const r = await executeScript(`${PIN}
      let p = cad.circularPattern(pin, [0, 0, 1], 0)
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_PATTERN_INVALID_COUNT')
    expect(r.failedAt?.message).toContain('count must be a positive integer')
  }, 120_000)

  it('angleStep ≥ 360 且 count > 1 → E_PATTERN_INVALID_STEP', async () => {
    const r = await executeScript(`${PIN}
      let p = cad.circularPattern(pin, [0, 0, 1], 4, 360 * DEGREE)
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_PATTERN_INVALID_STEP')
  }, 120_000)

  it('linearPattern 的 count 同样受校验', async () => {
    const r = await executeScript(`
      let p = cad.linearPattern(cad.box(2, 2, 2, { align: 'min' }), [1, 0, 0], 0, 5)
    `, { mode: 'brep' })
    expect(r.failedAt?.code).toBe('E_PATTERN_INVALID_COUNT')
  }, 120_000)
})
