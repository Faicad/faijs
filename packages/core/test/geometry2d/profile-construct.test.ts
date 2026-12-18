/**
 * @vitest-environment node
 *
 * `geometry2d/profile-construct` — `fai.*` 的二维构造器与 profile 级阵列。
 *
 * 三组钉子：
 * 1. **精确几何**：`fai.circle` 必须是"一段 2π arc"（真圆），不是多边形；`polygonRing`
 *    是唯一近似入口且 `n` 必填。这条测试是防止"48 点圆环"回潮的那颗钉子。
 * 2. **六种段的仿射**：polar 旋转对 line / arc / spline / ellipse / hyperbola / parabola
 *    都精确成立（几何形状不变，只换姿态），漏一种就会在某个件上悄悄错位。
 * 3. **深拷贝**：构面时会就地改角度，共享段对象会被换算两次，所以实例必须独立。
 *
 * Run: npx vitest run test/geometry2d/profile-construct.test.ts
 */

import { describe, expect, it } from 'vitest'
import {
  arcSeg,
  circle,
  FaiProfileError,
  locations,
  polar,
  polygonRing,
  pt,
  repeated,
  slotRing,
  type CLoop,
  type CSeg,
  type CArcSeg,
} from '../../src/geometry2d/profile-construct'

/** 断言抛出指定错误码。 */
function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (err) {
    return (err as FaiProfileError).code
  }
  throw new Error('expected the call to throw')
}

/** 环上相邻段端点是否首尾相接（1e-9 容差）。 */
function isClosed(loop: CLoop): boolean {
  const pt = (seg: CArcSeg, angle: number): [number, number] => [
    seg.cx + seg.radius * Math.cos(angle),
    seg.cy + seg.radius * Math.sin(angle),
  ]
  const ends = (seg: CSeg): [number, number] => {
    if (seg.kind === 'line') return [seg.x2, seg.y2]
    if (seg.kind === 'centerAngleArc') return pt(seg, seg.endAngle)
    return [Number.NaN, Number.NaN]
  }
  const starts = (seg: CSeg): [number, number] => {
    if (seg.kind === 'line') return [seg.x1, seg.y1]
    if (seg.kind === 'centerAngleArc') return pt(seg, seg.startAngle)
    return [Number.NaN, Number.NaN]
  }
  for (let i = 0; i < loop.segments.length; i++) {
    const a = ends(loop.segments[i]!)
    const b = starts(loop.segments[(i + 1) % loop.segments.length]!)
    if (a.some((v) => Number.isNaN(v)) || b.some((v) => Number.isNaN(v))) continue
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) return false
  }
  return true
}

describe('fai 构造器 — 精确几何', () => {
  it('circle 是**一段** 2π 扫角的 arc（真圆，不是多边形）', () => {
    const loop = circle(1.2)
    expect(loop.segments).toHaveLength(1)
    const seg = loop.segments[0]!
    expect(seg.kind).toBe('centerAngleArc')
    if (seg.kind !== 'centerAngleArc') throw new Error('unreachable')
    expect(seg.radius).toBeCloseTo(1.2, 12)
    expect(seg.endAngle - seg.startAngle).toBeCloseTo(2 * Math.PI, 12)
    expect(seg.ccw).toBe(true)
  })

  it('polygonRing 的 n 必填（没有默认段数）', () => {
    expect(codeOf(() => polygonRing(5, undefined as unknown as number))).toBe('E_HELPER_BAD_ARG')
    expect(codeOf(() => polygonRing(5, 48.5))).toBe('E_HELPER_BAD_ARG')
    expect(polygonRing(5, 6).segments).toHaveLength(6)
  })

  it('slotRing 四段闭合，两段直线 + 两段半圆', () => {
    const loop = slotRing(20, 6)
    expect(loop.segments.map((s) => s.kind)).toEqual(['line', 'centerAngleArc', 'line', 'centerAngleArc'])
    expect(isClosed(loop)).toBe(true)
  })

  it('slotRing 的 w <= d 报错（不是腰形，是圆）', () => {
    expect(codeOf(() => slotRing(6, 6))).toBe('E_HELPER_BAD_ARG')
  })

  it('pt / polar：度制极角', () => {
    expect(pt(1, 2)).toEqual([1, 2])
    const [x, y] = polar(0, 0, 10, 90)
    expect(x).toBeCloseTo(0, 12)
    expect(y).toBeCloseTo(10, 12)
  })
})

describe('fai.locations — 规则 → 坐标', () => {
  it('缺省基准点是原点；grid 行优先', () => {
    const pts = locations({ mode: 'grid', x: { count: 2, spacing: 4 }, y: { count: 2, spacing: 4 } })
    expect(pts.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [4, 0],
      [0, 4],
      [4, 4],
    ])
  })

  it('规则非法 → E_PATTERN_*', () => {
    expect(codeOf(() => locations({ mode: 'spiral' }))).toBe('E_PATTERN_MODE')
    expect(codeOf(() => locations({ mode: 'linear', count: 0, spacing: 1 }))).toBe('E_PATTERN_INVALID_COUNT')
  })
})

describe('fai.repeated — 三条语义', () => {
  it('增量语义：第 0 个实例就是原环', () => {
    const hole = circle(1)
    const loops = repeated(hole, { mode: 'linear', count: 3, spacing: 10 })
    expect(loops).toHaveLength(3)
    const first = loops[0]!.segments[0]!
    expect(first.kind).toBe('centerAngleArc')
    if (first.kind !== 'centerAngleArc') throw new Error('unreachable')
    expect(first.cx).toBeCloseTo(0, 12)
    const third = loops[2]!.segments[0]!
    if (third.kind !== 'centerAngleArc') throw new Error('unreachable')
    expect(third.cx).toBeCloseTo(20, 12)
  })

  it('绝对语义：sites 把 anchor 点搬过去（anchor 缺省原点 = 圆心）', () => {
    const loops = repeated(circle(1), { sites: [[85, 157], [-85, 157]] })
    expect(loops).toHaveLength(2)
    const a = loops[0]!.segments[0]!
    const b = loops[1]!.segments[0]!
    if (a.kind !== 'centerAngleArc' || b.kind !== 'centerAngleArc') throw new Error('unreachable')
    expect([a.cx, a.cy]).toEqual([85, 157])
    expect([b.cx, b.cy]).toEqual([-85, 157])
  })

  it('实例表：不可枚举属性 sites（数组行为不变）', () => {
    const loops = repeated(circle(1), { mode: 'linear', count: 2, spacing: 5 }, { tag: 'hole' })
    expect(Array.isArray(loops)).toBe(true)
    expect(loops.sites?.map((s) => s.tag)).toEqual(['hole.0', 'hole.1'])
    expect(Object.keys(loops)).toEqual(['0', '1'])
  })

  it('深拷贝：改动结果不影响源环，源环也不被构面逻辑污染', () => {
    const src = circle(2)
    const loops = repeated(src, { mode: 'linear', count: 2, spacing: 10 })
    const target = loops[1]!.segments[0]!
    if (target.kind !== 'centerAngleArc') throw new Error('unreachable')
    target.startAngle = 999
    const original = src.segments[0]!
    if (original.kind !== 'centerAngleArc') throw new Error('unreachable')
    expect(original.startAngle).toBe(0)
    expect(loops[0]!.segments[0]).not.toBe(src.segments[0])
  })

  it('六种段的 polar 旋转都精确（几何量不变，姿态按 Δ 转）', () => {
    // 一个刻意混入全部六种段的环（不要求几何闭合，只测仿射）。
    const loop: CLoop = {
      segments: [
        { kind: 'line', x1: 10, y1: 0, x2: 20, y2: 0 },
        {
          kind: 'centerAngleArc',
          cx: 10,
          cy: 0,
          radius: 5,
          startAngle: 0,
          endAngle: Math.PI,
          ccw: true,
        },
        { kind: 'spline', degree: 2, poles: [10, 0, 20, 10, 30, 0], knots: [0, 1], multiplicities: [3, 3] },
        { kind: 'ellipse', cx: 10, cy: 0, majorRadius: 8, minorRadius: 3, angleXU: 0, startAngle: 0, endAngle: 6.283185307179586 },
        { kind: 'hyperbola', cx: 10, cy: 0, majorRadius: 6, minorRadius: 2, angleXU: 0, startParam: -1, endParam: 1 },
        { kind: 'parabola', vx: 10, vy: 0, angleXU: 0, focal: 2, startParam: -3, endParam: 3 },
      ],
    }
    // count:4 + center 原点 → 第 1 个实例转 90°。
    const turned = repeated(loop, { mode: 'polar', count: 4, center: [0, 0] })[1]!
    const [line, arc, spline, ellipse, hyperbola, parabola] = turned.segments as [
      Extract<CSeg, { kind: 'line' }>,
      Extract<CSeg, { kind: 'centerAngleArc' }>,
      Extract<CSeg, { kind: 'spline' }>,
      Extract<CSeg, { kind: 'ellipse' }>,
      Extract<CSeg, { kind: 'hyperbola' }>,
      Extract<CSeg, { kind: 'parabola' }>,
    ]
    // line：(10,0)-(20,0) 顺时针转 90° → (0,10)-(0,20)
    expect(line.x1).toBeCloseTo(0, 9)
    expect(line.y1).toBeCloseTo(10, 9)
    expect(line.x2).toBeCloseTo(0, 9)
    expect(line.y2).toBeCloseTo(20, 9)
    // arc：圆心转过去，起止角各加 π/2（弧度），半径与 ccw 不变
    expect(arc.cx).toBeCloseTo(0, 9)
    expect(arc.cy).toBeCloseTo(10, 9)
    expect(arc.startAngle).toBeCloseTo(Math.PI / 2, 9)
    expect(arc.endAngle).toBeCloseTo((3 * Math.PI) / 2, 9)
    expect(arc.radius).toBe(5)
    expect(arc.ccw).toBe(true)
    // spline：控制点整体刚性旋转
    expect(spline.poles[0]).toBeCloseTo(0, 9)
    expect(spline.poles[1]).toBeCloseTo(10, 9)
    expect(spline.poles[2]).toBeCloseTo(-10, 9)
    expect(spline.poles[3]).toBeCloseTo(20, 9)
    expect(spline.knots).toEqual([0, 1])
    // ellipse / hyperbola / parabola：中心（顶点）转过去，angleXU 加 90°（弧度）
    expect([ellipse.cx, ellipse.cy]).toEqual([expect.closeTo(0, 9), expect.closeTo(10, 9)])
    expect(ellipse.angleXU).toBeCloseTo(Math.PI / 2, 9)
    expect(hyperbola.angleXU).toBeCloseTo(Math.PI / 2, 9)
    expect([parabola.vx, parabola.vy]).toEqual([expect.closeTo(0, 9), expect.closeTo(10, 9)])
    expect(parabola.angleXU).toBeCloseTo(Math.PI / 2, 9)
  })

  it('rotate:false 只搬位置不转姿态', () => {
    const loops = repeated({ segments: [{ kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 }] }, {
      mode: 'polar',
      count: 2,
      rotate: false,
    })
    const second = loops[1]!.segments[0]!
    if (second.kind !== 'line') throw new Error('unreachable')
    // 位置绕原点转了 180°（x 变号），但线段方向没转（仍是 +x）
    expect(second.x1).toBeCloseTo(0, 9)
    expect(second.x2).toBeCloseTo(-1, 9)
    expect(second.y2).toBeCloseTo(0, 9)
  })

  it('规则非法 → E_PATTERN_*（与草图同一套分类，码名换成 fai 面）', () => {
    expect(codeOf(() => repeated(circle(1), { mode: 'linear', count: 2, spacing: 1, sites: [[0, 0]] }))).toBe(
      'E_PATTERN_CONFLICT',
    )
    expect(codeOf(() => repeated(circle(1), { mode: 'polar', count: 2, overrides: [{ index: 9, skip: true }] }))).toBe(
      'E_PATTERN_INDEX',
    )
    expect(codeOf(() => repeated(circle(1), { mode: 'linear', count: 2, spacing: 0 }))).toBe(
      'E_PATTERN_INVALID_STEP',
    )
  })

  it('源环形态非法 → E_HELPER_BAD_ARG', () => {
    expect(codeOf(() => repeated({} as unknown as CLoop, { mode: 'linear', count: 2, spacing: 1 }))).toBe(
      'E_HELPER_BAD_ARG',
    )
    expect(codeOf(() => arcSeg(0, 0, -1, 0, 90))).toBe('E_HELPER_BAD_ARG')
  })
})