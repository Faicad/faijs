/**
 * @vitest-environment node
 *
 * `SectionSet` 契约层（`src/api/sections/contract.ts` + `plane-geometry.ts`）验收。
 *
 * 覆盖方案 `docs/plans/2026-12-15-section-set-api.md` §4：
 * 平面基构造、2D 投影、环的朝向/起点/量化归一、外环-孔归属、`levels` 四种写法、
 * 空层语义。
 */

import { describe, it, expect } from 'vitest'
import {
  planeBasisOf,
  pointInPolygon2D,
  polygonCentroid2D,
  project2D,
  quantize,
  reverseLoop,
  rotateToCanonicalStart,
  signedArea2D,
} from '../../src/api/sections/plane-geometry'
import {
  DEFAULT_DIGITS,
  DEFAULT_SECTION_TOL,
  emptyLevel,
  expandLevels,
  makeLevel,
  MAX_SECTION_LEVELS,
  netAreaOf,
  normalizeRings,
  resolveSectionPlane,
} from '../../src/api/sections/contract'

describe('plane-geometry: 平面基与投影', () => {
  it('u/v 正交、单位长、v = n × u', () => {
    for (const n of [
      [0, 0, 1],
      [0, 0, -1],
      [1, 0, 0],
      [0.6, 0.8, 0],
    ] as Array<[number, number, number]>) {
      const len = Math.hypot(n[0], n[1], n[2])
      const nn: [number, number, number] = [n[0] / len, n[1] / len, n[2] / len]
      const { u, v } = planeBasisOf(n)
      expect(Math.hypot(...u)).toBeCloseTo(1, 12)
      expect(Math.hypot(...v)).toBeCloseTo(1, 12)
      expect(u[0] * nn[0] + u[1] * nn[1] + u[2] * nn[2]).toBeCloseTo(0, 12)
      const cross = [nn[1] * u[2] - nn[2] * u[1], nn[2] * u[0] - nn[0] * u[2], nn[0] * u[1] - nn[1] * u[0]]
      expect(cross[0]).toBeCloseTo(v[0], 12)
      expect(cross[1]).toBeCloseTo(v[1], 12)
      expect(cross[2]).toBeCloseTo(v[2], 12)
    }
  })

  it('Z 平面投影等于 (x, y)；带原点时相对原点', () => {
    const basis = planeBasisOf([0, 0, 2]) // 非单位法向也要能用
    expect(project2D([3, 4, 9], basis)).toEqual([3, 4])
    expect(project2D([3, 4, 9], basis, [1, 1, 0])).toEqual([2, 3])
  })

  it('零法向显式报错', () => {
    expect(() => planeBasisOf([0, 0, 0])).toThrow(/E_SECTIONS_BAD_VEC/)
  })

  it('鞋带面积：单位正方形 = 1，反向 = -1', () => {
    const sq: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]
    expect(signedArea2D(sq)).toBeCloseTo(1, 12)
    expect(signedArea2D(reverseLoop(sq))).toBeCloseTo(-1, 12)
  })

  it('包含判定与质心', () => {
    const sq: Array<[number, number]> = [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]
    expect(pointInPolygon2D([5, 5], sq)).toBe(true)
    expect(pointInPolygon2D([15, 5], sq)).toBe(false)
    const c = polygonCentroid2D(sq)
    expect(c[0]).toBeCloseTo(5, 9)
    expect(c[1]).toBeCloseTo(5, 9)
  })

  it('量化与起点归一', () => {
    expect(quantize(1.23456, 3)).toBe(1.235)
    expect(Object.is(quantize(-0.00001, 3), 0)).toBe(true)
    const pts: Array<[number, number]> = [
      [2, 2],
      [0, 1],
      [1, 0],
    ]
    expect(rotateToCanonicalStart(pts)[0]).toEqual([0, 1])
  })
})

describe('contract: 平面与层规格', () => {
  it('缺省平面是 z 轴', () => {
    const p = resolveSectionPlane()
    expect(p.axis).toBe('z')
    expect(p.normal).toEqual([0, 0, 1])
  })

  it('显式点/法向被单位化，且不带 axis', () => {
    const p = resolveSectionPlane({ point: [0, 0, 5], normal: [0, 0, 10] })
    expect(p.normal).toEqual([0, 0, 1])
    expect(p.axis).toBeUndefined()
  })

  it('axis 与 point/normal 同时给（或都不给对象）报错', () => {
    expect(() => resolveSectionPlane({ axis: 'z', normal: [0, 0, 1] } as never)).toThrow(/E_SECTIONS_BAD_PLANE/)
    expect(() => resolveSectionPlane({ point: [0, 0, 0], normal: [0, 0, 0] })).toThrow(/E_SECTIONS_BAD_VEC/)
    expect(() => resolveSectionPlane({ point: [0, 0] as never, normal: [0, 0, 1] })).toThrow(/E_SECTIONS_BAD_VEC/)
  })

  it('levels 四种写法等价于升序去重', () => {
    expect(expandLevels(2.5)).toEqual([2.5])
    expect(expandLevels([3, 1, 2])).toEqual([1, 2, 3])
    expect(expandLevels({ from: 0, to: 1, step: 0.25 })).toEqual([0, 0.25, 0.5, 0.75, 1])
    expect(expandLevels({ from: 0, to: 1, count: 5 })).toEqual([0, 0.25, 0.5, 0.75, 1])
    expect(expandLevels({ from: 0, to: 0, count: 1 })).toEqual([0])
    expect(expandLevels([1, 1, 1])).toEqual([1])
  })

  it('levels 非法规格报 E_SECTIONS_BAD_LEVELS，过多层报 E_SECTIONS_LEVELS_TOO_MANY', () => {
    expect(() => expandLevels([])).toThrow(/E_SECTIONS_BAD_LEVELS/)
    expect(() => expandLevels({ from: 1, to: 0, step: 0.1 })).toThrow(/E_SECTIONS_BAD_LEVELS/)
    expect(() => expandLevels({ from: 0, to: 1, step: 0 })).toThrow(/E_SECTIONS_BAD_LEVELS/)
    expect(() => expandLevels({ from: 0, to: 1, count: 0 })).toThrow(/E_SECTIONS_BAD_LEVELS/)
    expect(() => expandLevels({ from: 0, to: MAX_SECTION_LEVELS + 5, step: 0.5 })).toThrow(/E_SECTIONS_LEVELS_TOO_MANY/)
  })
})

describe('contract: 环归一（朝向 / 起点 / 量化 / 归属）', () => {
  const outerCW: Array<[number, number]> = [
    [0, 0],
    [0, 10],
    [10, 10],
    [10, 0],
  ] // 顺时针
  const holeCCW: Array<[number, number]> = [
    [4, 4],
    [6, 4],
    [6, 6],
    [4, 6],
  ] // 逆时针

  it('外环翻成正面积、孔环翻成负面积，parent 指向宿主外环', () => {
    const rings = normalizeRings([outerCW, holeCCW], { digits: DEFAULT_DIGITS })
    expect(rings).toHaveLength(2)
    expect(rings[0]!.isHole).toBe(false)
    expect(rings[0]!.parent).toBe(-1)
    expect(rings[0]!.area).toBeCloseTo(100, 6)
    expect(rings[1]!.isHole).toBe(true)
    expect(rings[1]!.parent).toBe(0)
    expect(rings[1]!.area).toBeCloseTo(-4, 6)
    expect(netAreaOf(rings)).toBeCloseTo(96, 6)
  })

  it('排列顺序是「外环、其孔」：孔环的 parent 恒指向前面的下标', () => {
    const island: Array<[number, number]> = [
      [20, 0],
      [30, 0],
      [30, 10],
      [20, 10],
    ]
    const rings = normalizeRings([island, holeCCW, outerCW], { digits: DEFAULT_DIGITS })
    expect(rings).toHaveLength(3)
    expect(rings[0]!.area).toBeCloseTo(100, 6)
    expect(rings[0]!.parent).toBe(-1)
    expect(rings[1]!.isHole).toBe(false)
    expect(rings[1]!.parent).toBe(-1)
    expect(rings[2]!.isHole).toBe(true)
    expect(rings[2]!.parent).toBe(1)
  })

  it('起点是字典序最小顶点，量化只改 pts 不改 area', () => {
    const rings = normalizeRings([outerCW], { digits: 0 })
    expect(rings[0]!.pts[0]).toEqual([0, 0])
    expect(rings[0]!.area).toBeCloseTo(100, 6)
    expect(Number.isInteger(rings[0]!.area)).toBe(true)
    expect(rings[0]!.centroid[0]).toBeCloseTo(5, 6)
  })

  it('点数 < 3 与面积 < minArea 的环被丢弃', () => {
    expect(normalizeRings([[[0, 0], [1, 1]] as Array<[number, number]>], { digits: 4 })).toHaveLength(0)
    const rings = normalizeRings([outerCW, [[4, 4], [4.2, 4], [4.2, 4.2]] as Array<[number, number]>], {
      digits: 4,
      minArea: 0.1,
    })
    expect(rings).toHaveLength(1)
  })

  it('空输入返回空数组（不造环）', () => {
    expect(normalizeRings([], { digits: 4 })).toEqual([])
  })
})

describe('contract: 层记录与空层', () => {
  it('空层是数据不是错误：area 0 / rings [] / ringCount 0', () => {
    const l = emptyLevel(12.5)
    expect(l).toEqual({ at: 12.5, area: 0, areaExact: true, ringCount: 0, rings: [], status: 'empty' })
  })

  it('makeLevel 用环面积求和，可用 override 覆盖为精确值', () => {
    const rings = normalizeRings(
      [
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
        ] as Array<[number, number]>,
      ],
      { digits: 4 },
    )
    expect(makeLevel(5, rings).area).toBeCloseTo(4, 9)
    expect(makeLevel(5, rings, 4.0000001).area).toBe(4.0000001)
  })

  it('缺省常量的量级（4 位量化 / 1e-3 弦高）', () => {
    expect(DEFAULT_DIGITS).toBe(4)
    expect(DEFAULT_SECTION_TOL).toBe(1e-3)
  })
})