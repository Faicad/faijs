/**
 * @vitest-environment node
 *
 * FAI-5: 精确曲线/曲面参数子区间分段（segmentCurve / segmentBSplineSurface）。
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { getOcctKernel } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { nurbsCurve, segmentCurve } from '../../src/api/curve-sketch'
import { nurbsSurface, segmentBSplineSurface, type NurbsSurfaceOptions } from '../../src/api/nurbs-surface'

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

function p3(shape: Shape, t: number): { x: number; y: number; z: number } {
  const k = getOcctKernel() as unknown as {
    curvePointAtParam(h: unknown, t: number): { x: number; y: number; z: number }
  }
  return k.curvePointAtParam(brepOf(shape), t)
}

function surfPt(shape: Shape, u: number, v: number): { x: number; y: number; z: number } {
  const k = getOcctKernel() as unknown as {
    pointOnSurface(h: unknown, u: number, v: number): { x: number; y: number; z: number }
  }
  return k.pointOnSurface(brepOf(shape), u, v)
}

function maxDev(base: Shape, sub: Shape, a: number, b: number, n = 200): number {
  let max = 0
  for (let i = 0; i <= n; i++) {
    const t = a + ((b - a) * i) / n
    const p0 = p3(base, t)
    const p1 = p3(sub, t)
    max = Math.max(max, Math.hypot(p0.x - p1.x, p0.y - p1.y, p0.z - p1.z))
  }
  return max
}

describe('FAI-5 segmentCurve', () => {
  it('degree 2 有理圆弧：子区间精确（偏差 < 1e-9），保持 degree/weights 且返回非周期', async () => {
    const sq = Math.SQRT1_2
    const base = (await nurbsCurve({
      degree: 2,
      poles: [[-5, 0, 0], [-5, 5, 0], [0, 5, 0], [5, 5, 0], [5, 0, 0]],
      knots: [0, Math.PI / 2, Math.PI],
      multiplicities: [3, 2, 3],
      weights: [1, sq, 1, sq, 1],
    })) as Shape
    const sub = (await segmentCurve(base, Math.PI / 4, (3 * Math.PI) / 4)) as Shape
    expect(maxDev(base, sub, Math.PI / 4, (3 * Math.PI) / 4)).toBeLessThan(1e-9)
    const data = (getOcctKernel() as unknown as { curveData(h: unknown): { kind: string; bspline?: { degree: number; rational: boolean; periodic: boolean } } }).curveData(brepOf(sub))
    expect(data.kind).toBe('bspline')
    expect(data.bspline?.degree).toBe(2)
    expect(data.bspline?.rational).toBe(true)
    expect(data.bspline?.periodic).toBe(false)
  })

  it('degree 3 / 5 非节点子区间精确，且越界/倒置抛 E_CURVE_SEGMENT_RANGE', async () => {
    for (const degree of [3, 5]) {
      const count = degree + 4
      const poles = Array.from({ length: count }, (_, i) => [i * 2, (i % 3) * 1.5, (i % 2) * 0.5] as [number, number, number])
      const knots = [0, 0.3, 0.65, 1]
      const mults = degree === 3 ? [4, 1, 1, 4] : [6, 1, 1, 6]
      // mult sum + degree? for non-periodic: sum(mults) = count + degree + 1
      // degree3 count7 -> 7+3+1=11; [4,1,1,4]=10 -> adjust last to 5? Sizing validated below.
      void knots
      void mults
      // Build uniform clamped knots with interior simple knots: count = degree + 1 + interior
      const interior = count - degree - 1
      const ks: number[] = [0]
      const ms: number[] = [degree + 1]
      for (let i = 1; i <= interior; i++) { ks.push(i / (interior + 1)); ms.push(1) }
      ks.push(1)
      ms.push(degree + 1)
      const baseCurve = (await nurbsCurve({ degree, poles, knots: ks, multiplicities: ms })) as Shape
      const sub = (await segmentCurve(baseCurve, 0.2, 0.8)) as Shape
      expect(maxDev(baseCurve, sub, 0.2, 0.8)).toBeLessThan(1e-9)
    }
    const line = (await nurbsCurve({
      degree: 1,
      poles: [[0, 0, 0], [1, 0, 0]],
      knots: [0, 1],
      multiplicities: [2, 2],
    })) as Shape
    await expect(segmentCurve(line, 0.5, 0.5)).rejects.toThrow(/E_CURVE_SEGMENT_RANGE/)
    await expect(segmentCurve(line, -0.1, 0.5)).rejects.toThrow(/E_CURVE_SEGMENT_RANGE/)
  })

  it('周期曲线子区间与全区段返回非周期夹持 B 样条，几何一致', async () => {
    const base = (await nurbsCurve({
      degree: 2,
      poles: [[10, 0, 0], [7, 7, 0], [0, 10, 0], [-7, 7, 0], [-10, 0, 0], [-7, -7, 0], [0, -10, 0], [7, -7, 0]],
      knots: [0, 1, 2, 3, 4],
      multiplicities: [2, 2, 2, 2, 2],
      periodic: true,
    })) as Shape
    const sub = (await segmentCurve(base, 0.7, 2.3)) as Shape
    expect(maxDev(base, sub, 0.7, 2.3)).toBeLessThan(1e-9)
    const full = (await segmentCurve(base, 0, 4)) as Shape
    expect(maxDev(base, full, 0, 4)).toBeLessThan(1e-9)
    const k = getOcctKernel() as unknown as { curveIsPeriodic(h: unknown): boolean }
    expect(k.curveIsPeriodic(brepOf(sub))).toBe(false)
    expect(k.curveIsPeriodic(brepOf(full))).toBe(false)
  })
})

describe('FAI-5 segmentBSplineSurface', () => {
  it('双线性 NURBS 面按 UV 矩形裁剪：域不变、点值一致、面积按比例', async () => {
    const opts: NurbsSurfaceOptions = {
      degreeU: 1,
      degreeV: 1,
      poles: [[[0, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0]]],
      knotsU: [0, 1],
      knotsV: [0, 1],
      multiplicitiesU: [2, 2],
      multiplicitiesV: [2, 2],
    }
    const big = (await nurbsSurface(opts)) as Shape
    const patch = (await segmentBSplineSurface(opts, 0.25, 0.75, 0.2, 0.8)) as Shape
    for (const [u, v] of [[0.3, 0.25], [0.5, 0.5], [0.7, 0.75]]) {
      const a = surfPt(big, u!, v!)
      const b = surfPt(patch, u!, v!)
      expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeLessThan(1e-9)
    }
    const api = (await import('../../src/brep/handle-bridge')).getBrepApi()
    const area = api.getSurfaceArea(brepOf(patch) as never)
    expect(area).toBeCloseTo(10 * 10 * 0.5 * 0.6, 4)
    await expect(segmentBSplineSurface(opts, 0.5, 0.5, 0, 1)).rejects.toThrow(/E_SURFACE_SEGMENT_RANGE/)
  })
})
