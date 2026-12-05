/**
 * shape-alias — 脚本面语法糖（位置参数 / 字段别名 / `at`）的归一测试（S1，2026-12-05）。
 *
 * 判据是**展开结果逐字相等**：`expandShapes` 之后的 canonical 几何一样，面积与
 * 包围盒就不可能不一样（比拿面积近似去判更硬）。所有断言都走纯库面，不加载 wasm。
 *
 * 设计文档：`docs/plans/2026-12-05-sketch-ai-syntax.md` §A1 / §7 的 S1-1…S1-4。
 *
 * Run: npx vitest run test/sketch/shape-alias.test.ts
 */
import { describe, it, expect } from 'vitest'
import {
  expandShapes,
  normalizeShape,
  shapeFromArgs,
  SketchShapeError,
  type SketchShape,
} from '../../src/sketch/shapes.js'

/** 断言回调抛出的 SketchShapeError 的错误码（并返回消息，供文案断言）。 */
function codeOf(fn: () => unknown): { code: string; message: string } {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(SketchShapeError)
    const e = error as SketchShapeError
    return { code: e.code, message: e.message }
  }
  throw new Error('expected a SketchShapeError, but nothing was thrown')
}

/** 展开一条形状，取几何（归一后的 canonical 结果）。 */
function geomsOf(shape: unknown) {
  return expandShapes([shape as SketchShape]).geoms
}

describe('S1 字段别名（A1）', () => {
  it('S1-1 rect 的 width/height 别名 = 主字段 w/d（展开逐字相等）', () => {
    const aliased = geomsOf({ kind: 'rect', width: 60, height: 40 })
    const canonical = geomsOf({ kind: 'rect', w: 60, d: 40 })
    expect(aliased).toEqual(canonical)
    // 与今日对照：同一个对象不归一就只会报 `rect.w must be a positive number`
    expect(() => expandShapes([{ kind: 'rect', w: undefined, d: 40 } as unknown as SketchShape]))
      .toThrow(/rect\.w must be a positive number/)
  })

  it('roundedRect / slot 共用 w/d 的同一组别名；circle/ellipse/polygon/trapezoid/arc 各有别名', () => {
    expect(geomsOf({ kind: 'roundedRect', width: 60, height: 40, r: 4 }))
      .toEqual(geomsOf({ kind: 'roundedRect', w: 60, d: 40, r: 4 }))
    expect(geomsOf({ kind: 'slot', width: 20, depth: 5 }))
      .toEqual(geomsOf({ kind: 'slot', w: 20, d: 5 }))
    expect(geomsOf({ kind: 'circle', radius: 5 }))
      .toEqual(geomsOf({ kind: 'circle', r: 5 }))
    expect(geomsOf({ kind: 'ellipse', radiusX: 8, radiusY: 4 }))
      .toEqual(geomsOf({ kind: 'ellipse', rx: 8, ry: 4 }))
    expect(geomsOf({ kind: 'polygon', sides: 6, radius: 10 }))
      .toEqual(geomsOf({ kind: 'polygon', n: 6, r: 10 }))
    expect(geomsOf({ kind: 'trapezoid', width: 60, height: 40, baseAngle: Math.PI / 4 }))
      .toEqual(geomsOf({ kind: 'trapezoid', w: 60, h: 40, a1: Math.PI / 4 }))
    expect(geomsOf({ kind: 'arc', cx: 0, cy: 0, radius: 5, startAngle: 0, endAngle: Math.PI / 2 }))
      .toEqual(geomsOf({ kind: 'arc', cx: 0, cy: 0, r: 5, a0: 0, a1: Math.PI / 2 }))
  })

  it('at: [x, y] 归一到 cx/cy（形状自身坐标，mm）', () => {
    expect(geomsOf({ kind: 'circle', r: 5, at: [10, 20] }))
      .toEqual(geomsOf({ kind: 'circle', r: 5, cx: 10, cy: 20 }))
    expect(geomsOf({ kind: 'rect', w: 10, d: 10, at: [-5, 0] }))
      .toEqual(geomsOf({ kind: 'rect', w: 10, d: 10, cx: -5, cy: 0 }))
  })

  it('S1-3 主名与别名不等 → E_SKETCHC_ALIAS_CONFLICT（点名字段与两个值）', () => {
    const { code, message } = codeOf(() => geomsOf({ kind: 'rect', w: 60, width: 70, d: 40 }))
    expect(code).toBe('E_SKETCHC_ALIAS_CONFLICT')
    expect(message).toContain('"w"')
    expect(message).toContain('"width"')
    expect(message).toContain('60')
    expect(message).toContain('70')
  })

  it('主名与别名相等时静默接受（同一个值的两种写法不是冲突）', () => {
    expect(geomsOf({ kind: 'rect', w: 60, width: 60, d: 40 }))
      .toEqual(geomsOf({ kind: 'rect', w: 60, d: 40 }))
  })

  it('at 与显式 cx 冲突 → 同一个错误码（不静默取一）', () => {
    const { code, message } = codeOf(() => geomsOf({ kind: 'circle', r: 5, cx: 1, at: [2, 0] }))
    expect(code).toBe('E_SKETCHC_ALIAS_CONFLICT')
    expect(message).toContain('"cx"')
    expect(message).toContain('"at"')
  })

  it('归一不改入参（同一形状可复用、不污染原对象）', () => {
    const input = { kind: 'rect', width: 60, height: 40 } as unknown as SketchShape
    normalizeShape(input)
    expect(input).toEqual({ kind: 'rect', width: 60, height: 40 })
  })
})

describe('S1 位置参数（A1）', () => {
  it('S1-2 rect(60, 40) = rect({ w: 60, d: 40 })（展开逐字相等）', () => {
    const positional = shapeFromArgs('rect', [60, 40])
    expect(geomsOf(positional)).toEqual(geomsOf({ kind: 'rect', w: 60, d: 40 }))
  })

  it('每个 kind 的位置参数顺序表都能装出与对象写法相同的形状', () => {
    expect(geomsOf(shapeFromArgs('circle', [5]))).toEqual(geomsOf({ kind: 'circle', r: 5 }))
    expect(geomsOf(shapeFromArgs('roundedRect', [60, 40, 4])))
      .toEqual(geomsOf({ kind: 'roundedRect', w: 60, d: 40, r: 4 }))
    expect(geomsOf(shapeFromArgs('slot', [20, 5]))).toEqual(geomsOf({ kind: 'slot', w: 20, d: 5 }))
    expect(geomsOf(shapeFromArgs('ellipse', [8, 4]))).toEqual(geomsOf({ kind: 'ellipse', rx: 8, ry: 4 }))
    expect(geomsOf(shapeFromArgs('polygon', [6, 10]))).toEqual(geomsOf({ kind: 'polygon', n: 6, r: 10 }))
    expect(geomsOf(shapeFromArgs('line', [[0, 0], [10, 0]])))
      .toEqual(geomsOf({ kind: 'line', from: [0, 0], to: [10, 0] }))
    expect(geomsOf(shapeFromArgs('polyline', [[[0, 0], [10, 0], [10, 10]]])))
      .toEqual(geomsOf({ kind: 'polyline', pts: [[0, 0], [10, 0], [10, 10]] }))
    expect(geomsOf(shapeFromArgs('point', [3, 4]))).toEqual(geomsOf({ kind: 'point', x: 3, y: 4 }))
  })

  it('尾随对象是选项：circle(5, { at: [10, 10] }) / rect(60, 40, { mode: "s" })', () => {
    expect(geomsOf(shapeFromArgs('circle', [5, { at: [10, 10] }])))
      .toEqual(geomsOf({ kind: 'circle', r: 5, cx: 10, cy: 10 }))
    const [hole] = expandShapes([shapeFromArgs('rect', [60, 40, { mode: 's' }]) as SketchShape])
      .geoms
    expect(hole!.kind).toBe('line')
    expect(expandShapes([shapeFromArgs('rect', [60, 40, { mode: 's' }]) as SketchShape]).subtractRanges)
      .toEqual([{ index: 0, start: 0, count: 4 }])
  })

  it('S1-4 位置参数缺位 → rect.d is required (got 1 positional argument)', () => {
    const { code, message } = codeOf(() => shapeFromArgs('rect', [60]))
    expect(code).toBe('E_SKETCHC_SHAPE_BAD_PARAM')
    expect(message).toContain('rect.d is required (got 1 positional argument)')
  })

  it('位置参数超额 → 显式报错（不把多余实参丢掉）', () => {
    const { code, message } = codeOf(() => shapeFromArgs('circle', [5, 6, 7]))
    expect(code).toBe('E_SKETCHC_SHAPE_BAD_PARAM')
    expect(message).toContain('at most 1 positional argument')
  })

  it('对象写法缺字段仍报原来的 positive() 文案（错误归属不变）', () => {
    const { code, message } = codeOf(() => geomsOf({ kind: 'rect', d: 40 }))
    expect(code).toBe('E_SKETCHC_SHAPE_BAD_PARAM')
    expect(message).toContain('rect.w must be a positive number')
  })
})
