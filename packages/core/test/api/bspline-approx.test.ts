/**
 * @vitest-environment node
 *
 * WP-3 验证：B 样条按参数采样（edgeDetails/faceDetails.samples）与容差解析近似
 * （approximateEdge / approximateFace）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { solidToShape } from '../../src/brep/brep-ops'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { fromBrep } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'
import { edgeDetails, faceDetails } from '../../src/api/measure-query'
import { approximateEdge, approximateFace } from '../../src/api/analytic-fit'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

let box: Shape
let circleEdge: Shape
let rationalArcEdge: Shape
let cylinder: Shape
let sphere: Shape

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  const backends = {
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
  configureBackends(backends)

  const api = getBrepApi()
  box = adopt(api.makeBox(10, 10, 10))
  circleEdge = adopt(api.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 5))
  // 有理二次 B 样条精确表示 90° 圆弧（半径 1，(1,0,0) → (0,1,0)，四分之一圆）
  const s2 = Math.SQRT2 / 2
  rationalArcEdge = adopt(
    api.makeBSplineEdge(
      [1, 0, 0, 1, 1, 0, 0, 1, 0],
      [1, s2, 1],
      [0, 1],
      [3, 3],
      2,
      false,
    ),
  )
  cylinder = adopt(api.makeCylinder(5, 10))
  sphere = adopt(api.makeSphere(5))
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function adopt(h: BrepHandle): Shape {
  return fromBrep(solidToShape(getBrepApi(), h), { solid: h })
}

describe('WP-3 采样与解析近似', () => {
  it('edgeDetails 按参数采样：count 均匀取样、首末点贴合 p1/p2；params 显式序列可用', () => {
    const edges = edgeDetails(box, { sample: { count: 5 } })
    expect(edges).toHaveLength(12)
    for (const e of edges) {
      expect(e.samples).toBeDefined()
      expect(e.samples!.params).toHaveLength(5)
      expect(e.samples!.points).toHaveLength(5)
      expect(e.samples!.params[0]).toBeCloseTo(e.a, 12)
      expect(e.samples!.params[4]).toBeCloseTo(e.b, 12)
      for (let k = 0; k < 3; k++) {
        expect(e.samples!.points[0]![k]).toBeCloseTo(e.p1[k]!, 9)
        expect(e.samples!.points[4]![k]).toBeCloseTo(e.p2[k]!, 9)
      }
    }
    const explicit = edgeDetails(box, { sample: { params: [0, 1] } })
    expect(explicit[0]!.samples!.params).toEqual([0, 1])
    expect(explicit[0]!.samples!.points).toHaveLength(2)
    // 未传 opts 时不产生 samples 字段（向后兼容）
    expect(edgeDetails(box)[0]!.samples).toBeUndefined()
  })

  it('edgeDetails 采样参数校验', () => {
    expect(() => edgeDetails(box, { sample: { count: 1 } })).toThrow(/E_EDGE_DETAILS_BAD_INPUT/)
    expect(() => edgeDetails(box, { sample: { params: [] } })).toThrow(/E_EDGE_DETAILS_BAD_INPUT/)
    expect(() => edgeDetails(box, { sample: { params: [0, Number.NaN] } })).toThrow(/E_EDGE_DETAILS_BAD_INPUT/)
  })

  it('faceDetails 按参数采样：UV 网格尺寸与点阵对应', () => {
    const faces = faceDetails(box, { sample: { countU: 3, countV: 4 } })
    expect(faces).toHaveLength(6)
    for (const f of faces) {
      expect(f.samples).toBeDefined()
      expect(f.samples!.paramsU).toHaveLength(3)
      expect(f.samples!.paramsV).toHaveLength(4)
      expect(f.samples!.points).toHaveLength(3)
      expect(f.samples!.points[0]).toHaveLength(4)
      const p00 = f.samples!.points[0]![0]!
      expect(p00.every((v) => Number.isFinite(v))).toBe(true)
    }
    expect(faceDetails(box)[0]!.samples).toBeUndefined()
  })

  it('faceDetails 采样参数校验', () => {
    expect(() => faceDetails(box, { sample: { countU: 1, countV: 3 } })).toThrow(/E_FACE_DETAILS_BAD_INPUT/)
    expect(() => faceDetails(box, { sample: { countU: 3, countV: 0 } })).toThrow(/E_FACE_DETAILS_BAD_INPUT/)
  })

  it('approximateEdge：圆边拟合圆弧，显式 approximate 标记与误差', () => {
    const fit = approximateEdge(circleEdge, 0, { maxDeviation: 1e-3 })
    expect(fit.approximate).toBe(true)
    expect(fit.target).toBe('edge')
    expect(fit.fitted).toBe('circle')
    expect(fit.withinTolerance).toBe(true)
    expect(fit.keepBspline).toBe(false)
    expect(fit.sampleCount).toBe(65)
    expect(fit.maxDeviation).toBeLessThan(1e-3)
    expect(fit.circle!.radius).toBeCloseTo(5, 6)
    expect(fit.circle!.center[0]).toBeCloseTo(0, 6)
    expect(fit.circle!.center[1]).toBeCloseTo(0, 6)
    expect(Math.abs(fit.circle!.axis[2]!)).toBeCloseTo(1, 6)
    expect(fit.circle!.closed).toBe(true)
  })

  it('approximateEdge：B 样条有理圆弧 → 拟合圆；直线边 → 拟合直线', () => {
    const kinds = edgeDetails(rationalArcEdge).map((e) => e.curveKind)
    expect(kinds).toEqual(['bspline'])
    const arc = approximateEdge(rationalArcEdge, 0, { maxDeviation: 1e-4 })
    expect(arc.fitted).toBe('circle')
    expect(arc.withinTolerance).toBe(true)
    expect(arc.keepBspline).toBe(false)
    expect(arc.circle!.radius).toBeCloseTo(1, 5)
    expect(arc.circle!.center[0]).toBeCloseTo(0, 5)
    expect(arc.circle!.center[1]).toBeCloseTo(0, 5)
    expect(arc.circle!.closed).toBe(false)

    const lineFit = approximateEdge(box, 0, { maxDeviation: 1e-4 })
    expect(lineFit.fitted).toBe('line')
    expect(lineFit.withinTolerance).toBe(true)
    expect(lineFit.line!.length).toBeGreaterThan(0)
    expect(lineFit.maxDeviation).toBeLessThan(1e-4)
  })

  it('approximateEdge：超差时 fitted=none 且提示保留 B 样条', () => {
    // 有理 B 样条圆弧在 1e-9 容差下，采样弦拟合仍应命中圆；改用极严苛+少量样本也不至于超差…
    // 用椭圆边验证圆拟合超差：椭圆不是圆。
    const ellipse = adopt(getBrepApi().makeEllipseEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 5, 3))
    const fit = approximateEdge(ellipse, 0, { maxDeviation: 1e-3 })
    expect(fit.fitted).toBe('none')
    expect(fit.withinTolerance).toBe(false)
    expect(fit.keepBspline).toBe(true)
    expect(fit.maxDeviation).toBeGreaterThan(1e-3)
    expect(fit.attempts?.length).toBeGreaterThanOrEqual(1)
    expect(() => approximateEdge(box, 99)).toThrow(/E_APPROXIMATE_EDGE_INDEX/)
    expect(() => approximateEdge(box, 0, { maxDeviation: 0 })).toThrow(/E_ANALYTIC_FIT_BAD_INPUT/)
  })

  it('approximateFace：平面面 → plane，圆柱侧面 → cylinder', () => {
    const topIdx = faceDetails(box).findIndex((f) => Math.abs(f.normal?.[2] ?? 0) > 0.9)
    expect(topIdx).toBeGreaterThanOrEqual(0)
    const planeFit = approximateFace(box, topIdx, { maxDeviation: 1e-3 })
    expect(planeFit.approximate).toBe(true)
    expect(planeFit.fitted).toBe('plane')
    expect(planeFit.withinTolerance).toBe(true)
    expect(planeFit.keepBspline).toBe(false)
    expect(planeFit.sampleCount).toBe(17 * 17)
    expect(planeFit.maxDeviation).toBeLessThan(1e-6)
    expect(Math.abs(planeFit.plane!.normal[2]!)).toBeCloseTo(1, 6)

    const faces = faceDetails(cylinder)
    const cylIdx = faces.findIndex((f) => f.surfaceType === 'cylinder')
    expect(cylIdx).toBeGreaterThanOrEqual(0)
    const cylFit = approximateFace(cylinder, cylIdx, { maxDeviation: 1e-3 })
    expect(cylFit.approximate).toBe(true)
    expect(cylFit.fitted).toBe('cylinder')
    expect(cylFit.withinTolerance).toBe(true)
    expect(cylFit.keepBspline).toBe(false)
    expect(cylFit.cylinder!.radius).toBeCloseTo(5, 4)
    expect(Math.abs(cylFit.cylinder!.axis[2]!)).toBeCloseTo(1, 4)
    expect(cylFit.maxDeviation).toBeLessThan(1e-3)
  })

  it('approximateFace：球面既非平面也非圆柱 → fitted=none / 保留 B 样条；索引与参数校验', () => {
    const fit = approximateFace(sphere, 0, { maxDeviation: 0.01, sampleCount: 9 })
    expect(fit.target).toBe('face')
    expect(fit.fitted).toBe('none')
    expect(fit.withinTolerance).toBe(false)
    expect(fit.keepBspline).toBe(true)
    expect(fit.maxDeviation).toBeGreaterThan(0.01)
    expect(fit.attempts).toHaveLength(2)
    expect(() => approximateFace(sphere, 99)).toThrow(/E_APPROXIMATE_FACE_INDEX/)
    expect(() => approximateFace(sphere, 0, { sampleCount: 2 })).toThrow(/E_ANALYTIC_FIT_BAD_INPUT/)
    expect(() => approximateFace(sphere, 0, { maxDeviation: -1 })).toThrow(/E_ANALYTIC_FIT_BAD_INPUT/)
  })

  it('脚本命名空间暴露 cad.approximateEdge / cad.approximateFace 且可调用', () => {
    const ns = createApiNamespaceWithEditorOps() as unknown as Record<string, unknown>
    expect(typeof ns.approximateEdge).toBe('function')
    expect(typeof ns.approximateFace).toBe('function')
    const fn = ns.approximateFace as typeof approximateFace
    const fit = fn(box, 0, { maxDeviation: 1e-3 })
    expect(fit.approximate).toBe(true)
    expect(fit.fitted).toBe('plane')
  })
})