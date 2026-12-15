/**
 * 基元落位语义（FreeCAD `Part` 口径）：`pnt` 是构造原点。
 *
 * - box：最小角点
 * - cylinder / cone：底面轴心
 * - sphere：球心
 *
 * 断言全部落在**包围盒**上——那是脚本面唯一可观测的"它到底在哪"。
 */
import { describe, expect, it } from 'vitest'
import { box, cone, cylinder, sphere } from '../../src/mesh/primitives'
import { boundingBox } from '../../src/mesh/query'

function bb(shape: Parameters<typeof boundingBox>[0]) {
  const b = boundingBox(shape)
  return {
    min: b.min.map((v) => Math.round(v * 1e6) / 1e6),
    max: b.max.map((v) => Math.round(v * 1e6) / 1e6),
  }
}

describe('mesh 基元：pnt = 构造原点', () => {
  it('box：pnt 是最小角点，裸调用占 0..size', () => {
    expect(bb(box({ width: 10, depth: 10, height: 10 }))).toEqual({ min: [0, 0, 0], max: [10, 10, 10] })
    expect(bb(box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 5] }))).toEqual({
      min: [0, 0, 5],
      max: [10, 10, 15],
    })
    expect(bb(box({ width: 10, depth: 10, height: 10, at: [0, 0, 5] }))).toEqual({
      min: [0, 0, 5],
      max: [10, 10, 15],
    })
  })

  it('cylinder：pnt 是底面轴心', () => {
    expect(bb(cylinder({ radius: 5, height: 10 }))).toEqual({ min: [-5, -5, 0], max: [5, 5, 10] })
    expect(bb(cylinder({ radius: 5, height: 10, pnt: [10, 0, 0] }))).toEqual({
      min: [5, -5, 0],
      max: [15, 5, 10],
    })
  })

  it('cone：pnt 是底面轴心（与 brep 链路逐点一致）', () => {
    expect(bb(cone({ radiusBottom: 5, radiusTop: 2, height: 10 }))).toEqual({
      min: [-5, -5, 0],
      max: [5, 5, 10],
    })
    expect(bb(cone({ radiusBottom: 5, radiusTop: 2, height: 10, pnt: [10, 0, 0] }))).toEqual({
      min: [5, -5, 0],
      max: [15, 5, 10],
    })
  })

  it('sphere：pnt 是球心', () => {
    expect(bb(sphere({ radius: 5 }))).toEqual({ min: [-5, -5, -5], max: [5, 5, 5] })
    expect(bb(sphere({ radius: 5, pnt: [0, 0, 20] }))).toEqual({ min: [-5, -5, 15], max: [5, 5, 25] })
    // 旧名 `center` 静默兼容，语义与 pnt 相同。
    expect(bb(sphere({ radius: 5, center: [0, 0, 20] }))).toEqual({ min: [-5, -5, 15], max: [5, 5, 25] })
  })

  it('align / centered 已移除：报 E_ARGS_REMOVED', () => {
    expect(() => box({ width: 10, depth: 10, height: 10, align: 'center' } as never)).toThrow(/E_ARGS_REMOVED/)
    expect(() => cylinder({ radius: 5, height: 10, centered: true } as never)).toThrow(/E_ARGS_REMOVED/)
  })
})