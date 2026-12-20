import { describe, expect, it, vi } from 'vitest'
import { ellipseArcLength, occtEdgeLength, type OcctEdgeLengthKernel } from '../../src/occt-kernel/curve-length'

const relErr = (got: number, expected: number): number => Math.abs(got - expected) / expected

/** Test-side independent reference: composite Simpson on |p'(t)|. */
function referenceArcLength(a: number, b: number, t0: number, t1: number, n = 200000): number {
  const h = (t1 - t0) / n
  const f = (t: number): number => Math.hypot(a * Math.sin(t), b * Math.cos(t))
  let sum = f(t0) + f(t1)
  for (let i = 1; i < n; i++) sum += f(t0 + i * h) * (i % 2 === 0 ? 2 : 4)
  return Math.abs((h / 3) * sum)
}

describe('ellipseArcLength — 分段 Gauss 求积', () => {
  it('闭合椭圆 (10,5) 全圈与解析/Fusion 真值一致', () => {
    expect(relErr(ellipseArcLength(10, 5, 0, 2 * Math.PI), 48.44224110360625)).toBeLessThan(1e-9)
  })

  it('不同偏心率的闭合椭圆：误差随偏心率保持受控', () => {
    expect(relErr(ellipseArcLength(10, 2, 0, 2 * Math.PI), 42.020089079378224)).toBeLessThan(1e-9)
    expect(relErr(ellipseArcLength(100, 1, 0, 2 * Math.PI), 400.10983297226977)).toBeLessThan(1e-8)
  })

  it('任意子弧与独立 Simpson 参考一致', () => {
    const expected = referenceArcLength(10, 5, 0.37, 0.37 + 4.1)
    expect(relErr(ellipseArcLength(10, 5, 0.37, 0.37 + 4.1), expected)).toBeLessThan(1e-8)
    const quarter = referenceArcLength(10, 5, 0, Math.PI / 2)
    expect(relErr(ellipseArcLength(10, 5, 0, Math.PI / 2), quarter)).toBeLessThan(1e-8)
  })

  it('方向无关、零跨度为 0、圆退化为精确弧长', () => {
    const forward = ellipseArcLength(10, 5, 0, 2 * Math.PI)
    const backward = ellipseArcLength(10, 5, 2 * Math.PI, 0)
    expect(relErr(backward, forward)).toBeLessThan(1e-14)
    expect(ellipseArcLength(10, 5, 1.25, 1.25)).toBe(0)
    expect(ellipseArcLength(7, 7, 0, 2 * Math.PI)).toBeCloseTo(7 * 2 * Math.PI, 12)
    expect(Number.isNaN(ellipseArcLength(0, 5, 0, 1))).toBe(true)
    expect(Number.isNaN(ellipseArcLength(10, 5, Number.NaN, 1))).toBe(true)
  })

  it('分段可加性：四段子弧之和等于整圈', () => {
    const quarters = [0, 1, 2, 3].reduce(
      (sum, k) => sum + ellipseArcLength(10, 5, (k * Math.PI) / 2, ((k + 1) * Math.PI) / 2),
      0,
    )
    expect(relErr(quarters, ellipseArcLength(10, 5, 0, 2 * Math.PI))).toBeLessThan(1e-12)
  })
})

describe('occtEdgeLength — 仅拦截椭圆边并回退非椭圆/异常', () => {
  const edge = 0 as never

  it('椭圆边走分段求积，不返回内核 10 点积分的偏大值', () => {
    const native = vi.fn(() => 48.505863122387495)
    const kernel = {
      curveType: () => 'ellipse',
      curveData: () => ({ kind: 'ellipse', majorRadius: 10, minorRadius: 5, first: 0, last: 2 * Math.PI }),
      getLength: native,
    } as unknown as OcctEdgeLengthKernel
    const got = occtEdgeLength(kernel, edge)
    expect(relErr(got, 48.44224110360625)).toBeLessThan(1e-9)
    expect(native).not.toHaveBeenCalled()
  })

  it('非椭圆边保持内核原生 getLength', () => {
    const native = vi.fn(() => 12.345)
    const kernel = {
      curveType: () => 'bspline',
      curveData: vi.fn(),
      getLength: native,
    } as unknown as OcctEdgeLengthKernel
    expect(occtEdgeLength(kernel, edge)).toBe(12.345)
    expect(native).toHaveBeenCalledTimes(1)
    expect(kernel.curveData).not.toHaveBeenCalled()
  })

  it('curveData 异常或参数无效时回退原生 getLength', () => {
    const native = vi.fn(() => 99.5)
    const throwing = {
      curveType: () => 'ellipse',
      curveData: () => {
        throw new Error('boom')
      },
      getLength: native,
    } as unknown as OcctEdgeLengthKernel
    expect(occtEdgeLength(throwing, edge)).toBe(99.5)

    const invalid = {
      curveType: () => 'ellipse',
      curveData: () => ({ kind: 'ellipse', majorRadius: 0, minorRadius: 5, first: 0, last: 1 }),
      getLength: native,
    } as unknown as OcctEdgeLengthKernel
    expect(occtEdgeLength(invalid, edge)).toBe(99.5)
  })
})