/**
 * @vitest-environment node
 *
 * 统一 `cad.scale` 契约（2026-12-25）：
 * - `scale(shape, number)` 等比；`scale(shape, [x,y,z])` 三轴；
 * - `[s,s,s]` 归一为等比路径（与标量同结果）；
 * - `scale3d` 是兼容别名，与 `scale(shape, [x,y,z])` 结果一致；
 * - 非法因子/中心返回稳定 `E_` 码，不泄漏 TypeError；
 * - 等比/三轴缩放后的 bbox、体积与解析真值一致。
 *
 * Run: npx vitest run test/api/scale.test.ts
 */

import { describe, expect, it, beforeAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { dualOpMetaOf } from '../../src/define-op'
import { translate, scale, scale3d } from '../../src/api/transform'
import { runScriptOnEngine, type EngineMetrics } from '../support/engine-parity'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

function expectOk(result: Awaited<ReturnType<typeof runScriptOnEngine>>): EngineMetrics {
  expect(result.ok, result.ok ? '' : `${result.callee}: ${result.message}`).toBe(true)
  if (!result.ok) throw new Error(result.message)
  return result.metrics
}

function expectDims(m: EngineMetrics, x: number, y: number, z: number): void {
  expect(m.dims.x).toBeCloseTo(x, 6)
  expect(m.dims.y).toBeCloseTo(y, 6)
  expect(m.dims.z).toBeCloseTo(z, 6)
}

describe('cad.scale 统一 API', () => {
  it('标量：box(10,20,30) × 2 → 20×40×60，体积 48000，面积 8800', async () => {
    const m = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.scale(a, 2)',
      'part.keep()',
    ].join('\n')))
    expectDims(m, 20, 40, 60)
    expect(m.volume).toBeCloseTo(48000, 6)
    expect(m.area).toBeCloseTo(8800, 6)
  })

  it('三轴：box(10,20,30) × [2,1.5,0.5] → 20×30×15，体积 9000，面积 2700', async () => {
    const m = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.scale(a, [2, 1.5, 0.5])',
      'part.keep()',
    ].join('\n')))
    expectDims(m, 20, 30, 15)
    expect(m.volume).toBeCloseTo(9000, 6)
    expect(m.area).toBeCloseTo(2700, 6)
  })

  it('[2,2,2] 与标量 2 走同一等比路径：指标完全一致', async () => {
    const scalar = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.scale(a, 2)',
      'part.keep()',
    ].join('\n')))
    const vector = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.scale(a, [2, 2, 2])',
      'part.keep()',
    ].join('\n')))
    expectDims(vector, scalar.dims.x, scalar.dims.y, scalar.dims.z)
    expect(vector.volume).toBeCloseTo(scalar.volume, 6)
    expect(vector.area).toBeCloseTo(scalar.area, 6)
  })

  it('center：box pnt [1,2,3] 8×12×10 绕 [1,0,0] 等比 2 → bbox x [1,17], y [4,28], z [6,26]', async () => {
    const m = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.box(8, 12, 10, { pnt: [1, 2, 3] })',
      'let part = cad.scale(a, 2, { center: [1, 0, 0] })',
      'part.keep()',
    ].join('\n')))
    expect(m.bboxMin.x).toBeCloseTo(1, 6)
    expect(m.bboxMax.x).toBeCloseTo(17, 6)
    expect(m.bboxMin.y).toBeCloseTo(4, 6)
    expect(m.bboxMax.y).toBeCloseTo(28, 6)
    expect(m.bboxMin.z).toBeCloseTo(6, 6)
    expect(m.bboxMax.z).toBeCloseTo(26, 6)
    expect(m.volume).toBeCloseTo(7680, 6)
  })

  it('scale3d 兼容别名与 scale(vec3) 结果一致，且仍带 deprecated 元数据', async () => {
    const viaScale = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.scale(a, [2, 1, 1])',
      'part.keep()',
    ].join('\n')))
    const viaAlias = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.scale3d(a, [2, 1, 1])',
      'part.keep()',
    ].join('\n')))
    expectDims(viaAlias, viaScale.dims.x, viaScale.dims.y, viaScale.dims.z)
    expect(viaAlias.volume).toBeCloseTo(viaScale.volume, 6)
  })

  it('球体：等比 2 → 40×40×40；三轴 [2,1,1] → 40×20×20', async () => {
    const uniform = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.sphere(10)',
      'let part = cad.scale(a, 2)',
      'part.keep()',
    ].join('\n')))
    expectDims(uniform, 40, 40, 40)
    expect(uniform.volume).toBeCloseTo((4 / 3) * Math.PI * 20 ** 3, 3)

    const perAxis = expectOk(await runScriptOnEngine('occt', [
      'let a = cad.sphere(10)',
      'let part = cad.scale(a, [2, 1, 1])',
      'part.keep()',
    ].join('\n')))
    expectDims(perAxis, 40, 20, 20)
    expect(perAxis.volume).toBeCloseTo(2 * (4 / 3) * Math.PI * 10 ** 3, 2)
  })

  it('正式 API 无 deprecated 元数据，scale3d 仍保留 deprecated 并指向 scale', () => {
    expect(dualOpMetaOf(translate)?.deprecated).toBeUndefined()
    expect(dualOpMetaOf(scale)?.deprecated).toBeUndefined()
    expect(dualOpMetaOf(scale3d)?.deprecated).toContain('cad.scale')
  })

  it('scale3d(p, 2) 仍拒绝，错误码 E_SCALE3D_ARGS_FORM，提示指向 cad.scale', async () => {
    const res = await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      'let part = cad.scale3d(a, 2)',
      'part.keep()',
    ].join('\n'))
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('E_SCALE3D_ARGS_FORM')
    expect(res.message).toContain('E_ARGS_FORM')
    expect(res.message).toContain('scale')
  })

  it.each([
    ['0', 'E_ARG_NOT_POSITIVE', 'cad.scale(a, 0)'],
    ['[2,0,1]', 'E_ARG_NOT_POSITIVE', 'cad.scale(a, [2, 0, 1])'],
    ['[2,1]', 'E_ARG_NOT_VEC3', 'cad.scale(a, [2, 1])'],
    ['center 非法', 'E_ARG_NOT_VEC3', 'cad.scale(a, 2, { center: [0, 0] })'],
  ])('非法参数 %s → 稳定错误码 %s，无 TypeError', async (_label, code, call) => {
    const res = await runScriptOnEngine('occt', [
      'let a = cad.box(10, 20, 30)',
      `let part = ${call}`,
      'part.keep()',
    ].join('\n'))
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe(code)
    expect(res.message).not.toContain('TypeError')
  })
})