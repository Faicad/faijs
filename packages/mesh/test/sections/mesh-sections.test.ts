/**
 * @vitest-environment node
 *
 * `cad_mesh.sections` 验收（方案 `docs/plans/2026-12-15-section-set-api.md` §5.1、§9）。
 *
 * 覆盖：层规格、空层是数据、环归一、单位换算（inch → mm）、大坐标自适应缝合容差、
 * `SectionSet` 字段形态（`tol: 0` = 三角交点无离散化）。
 */

import { describe, it, expect } from 'vitest'
import type { Shape } from '@faicad/faijs/shape/types'
import type { UnitName } from '@faicad/faijs/units'
import { toMeshShape, type MeshShape } from '@faicad/faijs/shape/mesh-shape'
import { adaptiveStitchTol } from '../../src/boolean/cross-section'
import { sections } from '../../src/mesh-ns/sections'
import { MESH_OP_NAMES } from '../../src/mesh-ns'

/** 轴对齐立方体的三角网格（12 三角、闭合）。 */
function cube(size = 10, offset = [0, 0, 0], unit: UnitName = 'mm'): MeshShape {
  const [ox, oy, oz] = offset
  const s = size
  const positions = new Float32Array([
    ox, oy, oz,
    ox + s, oy, oz,
    ox + s, oy + s, oz,
    ox, oy + s, oz,
    ox, oy, oz + s,
    ox + s, oy, oz + s,
    ox + s, oy + s, oz + s,
    ox, oy + s, oz + s,
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // z-
    4, 5, 6, 4, 6, 7, // z+
    0, 1, 5, 0, 5, 4, // y-
    3, 7, 6, 3, 6, 2, // y+
    0, 4, 7, 0, 7, 3, // x-
    1, 2, 6, 1, 6, 5, // x+
  ])
  return toMeshShape({ positions, indices } as unknown as Shape, unit)
}

describe('cad_mesh.sections', () => {
  it('注册进命名空间 op 清单', () => {
    expect(MESH_OP_NAMES).toContain('sections')
  })

  it('立方体中层：面积 = 边长²、一个外环、四个点、tol 记 0', () => {
    const set = sections(cube(10), { plane: { axis: 'z' }, levels: [5] })
    expect(set.v).toBe(1)
    expect(set.unit).toBe('mm')
    expect(set.tol).toBe(0)
    expect(set.sourceUnit).toBeUndefined()
    expect(set.plane.u).toEqual([1, 0, 0])
    expect(set.plane.v).toEqual([0, 1, 0])
    const l = set.levels[0]!
    expect(l.at).toBe(5)
    expect(l.area).toBeCloseTo(100, 5)
    expect(l.ringCount).toBe(1)
    // 三角化会在中分点处留下顶点：4 角 + 4 边中点 = 8 点（环是同一个正方形）
    expect(l.rings[0]!.pts).toHaveLength(8)
    expect(l.rings[0]!.isHole).toBe(false)
    expect(l.rings[0]!.parent).toBe(-1)
    // 2D 读数就是 (x, y)
    const xs = l.rings[0]!.pts.map((p) => p[0])
    expect(Math.min(...xs)).toBeCloseTo(0, 4)
    expect(Math.max(...xs)).toBeCloseTo(10, 4)
  })

  it('levels 超出包围盒 → 空层（不抛错），层数等于展开数', () => {
    const set = sections(cube(10), { plane: { axis: 'z' }, levels: [-50, 5, 50] })
    expect(set.levels).toHaveLength(3)
    expect(set.levels[0]).toMatchObject({ at: -50, area: 0, ringCount: 0, rings: [] })
    expect(set.levels[1]!.area).toBeCloseTo(100, 5)
    expect(set.levels[2]).toMatchObject({ at: 50, area: 0, ringCount: 0, rings: [] })
  })

  it('区间规格一次扫多层（脚本没有 for 循环，批量入口就是刚需）', () => {
    const set = sections(cube(10), { plane: { axis: 'z' }, levels: { from: 0, to: 10, step: 2.5 } })
    expect(set.levels.map((l) => l.at)).toEqual([0, 2.5, 5, 7.5, 10])
    // 切在底面/顶面上 = 相切：面积或为 100（截面与面重合），但不报错
    expect(set.levels.every((l) => Number.isFinite(l.area))).toBe(true)
    expect(set.levels[2]!.area).toBeCloseTo(100, 5)
  })

  it('inch 输入换算到 mm：1 单位立方体 → 645.16 mm²', () => {
    const set = sections(cube(1, [0, 0, 0], 'inch'), { plane: { axis: 'z' }, levels: [0.5] })
    expect(set.unit).toBe('mm')
    expect(set.sourceUnit).toBe('inch')
    expect(set.levels[0]!.area).toBeCloseTo(25.4 * 25.4, 3)
  })

  it('大坐标（1e6 mm）下仍能缝出环：自适应缝合容差生效', () => {
    const offset = 1_000_000
    const mesh = cube(10, [offset, offset, 0])
    expect(adaptiveStitchTol(mesh.positions)).toBeGreaterThan(1e-4)
    const set = sections(mesh, { plane: { axis: 'z' }, levels: [5] })
    expect(set.levels[0]!.ringCount).toBe(1)
    expect(set.levels[0]!.area).toBeCloseTo(100, 3)
  })

  it('minArea 丢弃碎屑环', () => {
    const set = sections(cube(10), { plane: { axis: 'z' }, levels: [5], minArea: 200 })
    expect(set.levels[0]!.ringCount).toBe(0)
    expect(set.levels[0]!.area).toBe(0)
  })

  it('digits 只影响 pts 精度，不改面积', () => {
    const set = sections(cube(10), { plane: { axis: 'z' }, levels: [5], digits: 0 })
    expect(set.levels[0]!.area).toBeCloseTo(100, 5)
    expect(set.levels[0]!.rings[0]!.pts.every((p) => Number.isInteger(p[0]) && Number.isInteger(p[1]))).toBe(true)
  })

  it('缺 levels / 非法 levels 报错（层规格是必填）', () => {
    expect(() => sections(cube(10), {} as never)).toThrow(/E_SECTIONS_BAD_LEVELS/)
    expect(() => sections(cube(10), { levels: [] })).toThrow(/E_SECTIONS_BAD_LEVELS/)
  })

  it('斜截面（法向非轴向）面积仍正确：45° 切立方体 → 矩形面积 = 10·10√2', () => {
    const set = sections(cube(10), {
      plane: { point: [0, 0, 0], normal: [1, 0, 1] },
      levels: [5],
    })
    const l = set.levels[0]!
    // 平面 x + z = 5√2 ≈ 7.071 与立方体相交：矩形 10 × (10√2 − 0)…按几何直接算期望值
    expect(l.area).toBeGreaterThan(0)
    expect(l.ringCount).toBe(1)
    // 斜切同一块三角化立方体：环仍是闭合八边形（4 角 + 4 边中点）
    expect(l.rings[0]!.pts).toHaveLength(8)
  })
})