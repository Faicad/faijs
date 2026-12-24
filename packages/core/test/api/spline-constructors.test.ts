/**
 * @vitest-environment node
 *
 * 新增曲面/曲线构造 API：
 * - cad.interpolateSurface（替代 deprecated cad.surface）
 * - cad.nurbsSurface
 * - cad.interpolateCurve（替代 deprecated cad.interpolateWithTangents）
 * - cad.approximateCurve（替代 deprecated cad.approximatePoints）
 * - cad.nurbsCurve
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import {
  interpolateSurface,
  surface,
  nurbsSurface,
  faceDetails,
  edgeDetails,
} from '../../src/api/index'
import {
  interpolateCurve,
  approximateCurve,
  approximatePoints,
  interpolateWithTangents,
  nurbsCurve,
} from '../../src/api/curve-sketch'
import { dualOpMetaOf } from '../../src/define-op'
import { cadKernelOf } from '../../src/api/cad-kernel-map'
import { analyzeEngineCompatibility } from '../../src/cad-runtime/engine-check'

const QUAD_POLES: readonly (readonly [number, number, number])[][] = [
  [[-5, -5, 0], [5, -5, 0]],
  [[-5, 5, 0], [5, 5, 0]],
]

function bboxOf(s: Shape) {
  return getBrepApi().getBoundingBox(brepOf(s) as never)
}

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

describe('cad 曲面构造（interpolateSurface / nurbsSurface / surface）', () => {
  it('interpolateSurface 与旧 surface 产出相同的面，旧 surface 标 deprecated', async () => {
    const opts = {
      points: [[-5, -5, 0], [5, -5, 0], [-5, 5, 0], [5, 5, 0]] as [number, number, number][],
      rows: 2,
      cols: 2,
    }
    const a = await interpolateSurface(opts)
    const b = await surface(opts)
    const ba = bboxOf(a)
    const bb = bboxOf(b)
    expect(ba.xmin).toBeCloseTo(-5, 6)
    expect(ba.xmax).toBeCloseTo(5, 6)
    expect(bb.xmin).toBeCloseTo(-5, 6)
    expect(bb.xmax).toBeCloseTo(5, 6)
    expect(dualOpMetaOf(interpolateSurface)?.kernel).toBe('occt')
    expect(dualOpMetaOf(interpolateSurface)?.deprecated).toBeUndefined()
    expect(dualOpMetaOf(surface)?.deprecated).toMatch(/interpolateSurface/)
  })

  it('错误码：interpolateSurface 用 E_INTERPOLATE_SURFACE_*，旧 surface 保留 E_SURFACE_*', async () => {
    await expect(interpolateSurface({ points: [[0, 0, 0]], rows: 2, cols: 2 })).rejects.toThrow(
      /E_INTERPOLATE_SURFACE_POINT_COUNT/,
    )
    await expect(surface({ points: [[0, 0, 0]], rows: 2, cols: 2 })).rejects.toThrow(
      /E_SURFACE_POINT_COUNT/,
    )
  })

  it('nurbsSurface：精确极点/节点直传往返（degree、poles、knots、mults、periodic）', async () => {
    const input = {
      degreeU: 1,
      degreeV: 1,
      poles: QUAD_POLES,
      knotsU: [0, 1],
      knotsV: [0, 1],
      multiplicitiesU: [2, 2],
      multiplicitiesV: [2, 2],
    }
    const s = await nurbsSurface(input)
    const b = bboxOf(s)
    expect(b.xmin).toBeCloseTo(-5, 6)
    expect(b.xmax).toBeCloseTo(5, 6)
    expect(b.ymin).toBeCloseTo(-5, 6)
    expect(b.ymax).toBeCloseTo(5, 6)
    const d = faceDetails(s)[0]!.params!.bspline!
    expect(d.degreeU).toBe(1)
    expect(d.degreeV).toBe(1)
    expect(d.poles).toEqual(input.poles)
    expect(d.knotsU).toEqual(input.knotsU)
    expect(d.knotsV).toEqual(input.knotsV)
    expect(d.multiplicitiesU).toEqual(input.multiplicitiesU)
    expect(d.multiplicitiesV).toEqual(input.multiplicitiesV)
    expect(d.periodicU).toBe(false)
    expect(d.periodicV).toBe(false)
  })

  it('nurbsSurface：有理权重保留', async () => {
    const s = await nurbsSurface({
      degreeU: 1,
      degreeV: 1,
      poles: QUAD_POLES,
      weights: [[1, 2], [2, 1]],
      knotsU: [0, 1],
      knotsV: [0, 1],
      multiplicitiesU: [2, 2],
      multiplicitiesV: [2, 2],
    })
    const d = faceDetails(s)[0]!.params!.bspline!
    expect(d.weights).toEqual([[1, 2], [2, 1]])
  })

  it('nurbsSurface：入参校验', async () => {
    await expect(nurbsSurface({
      degreeU: 0, degreeV: 1, poles: QUAD_POLES,
      knotsU: [0, 1], knotsV: [0, 1], multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
    })).rejects.toThrow(/E_NURBS_SURFACE_BAD_DEGREE/)
    await expect(nurbsSurface({
      degreeU: 1, degreeV: 1, poles: [[[0, 0, 0]], [[0, 0, 0], [1, 0, 0]]],
      knotsU: [0, 1], knotsV: [0, 1], multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
    })).rejects.toThrow(/E_NURBS_SURFACE_BAD_POLES/)
    await expect(nurbsSurface({
      degreeU: 1, degreeV: 1, poles: QUAD_POLES, weights: [[1], [1, 1]],
      knotsU: [0, 1], knotsV: [0, 1], multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
    })).rejects.toThrow(/E_NURBS_SURFACE_BAD_WEIGHTS/)
    await expect(nurbsSurface({
      degreeU: 1, degreeV: 1, poles: QUAD_POLES,
      knotsU: [1, 0], knotsV: [0, 1], multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
    })).rejects.toThrow(/E_NURBS_SURFACE_BAD_KNOTS/)
  })
})

describe('cad 曲线构造（interpolateCurve / approximateCurve / nurbsCurve）', () => {
  const pts: [number, number, number][] = [[0, 0, 0], [5, 3, 0], [10, 0, 0]]

  it('interpolateCurve：过点插值、周期、两端切向与错误组合', async () => {
    const c = await interpolateCurve(pts)
    expect(c.indices.length).toBe(0)
    const d = edgeDetails(c)[0]!.curve!.bspline!
    expect(d.degree).toBe(2)
    expect(d.periodic).toBe(false)

    const cp = await interpolateCurve(pts, { periodic: true })
    expect(edgeDetails(cp)[0]!.curve!.bspline!.periodic).toBe(true)

    const ct = await interpolateCurve(pts, { startTangent: [1, 0, 0], endTangent: [1, 0, 0] })
    expect(edgeDetails(ct)[0]!.curve!.bspline!.degree).toBe(3)

    const c4 = await interpolateCurve([[0, 0, 0], [3, 2, 0], [6, -1, 0], [10, 0, 0]])
    expect(edgeDetails(c4)[0]!.curve!.bspline!.degree).toBe(3)

    await expect(interpolateCurve(pts, { startTangent: [1, 0, 0] })).rejects.toThrow(
      /E_INTERPOLATECURVE_BAD_TANGENTS/,
    )
    await expect(
      interpolateCurve(pts, { periodic: true, startTangent: [1, 0, 0], endTangent: [1, 0, 0] }),
    ).rejects.toThrow(/E_INTERPOLATECURVE_UNSUPPORTED_COMBO/)
  })

  it('approximateCurve：容差逼近；旧 approximatePoints 标 deprecated', async () => {
    const c = await approximateCurve(pts, 1e-2)
    expect(c.indices.length).toBe(0)
    expect(edgeDetails(c)[0]!.curve!.bspline!.degree).toBeGreaterThanOrEqual(1)
    await expect(approximateCurve(pts, 0)).rejects.toThrow(/E_APPROXIMATECURVE_BAD_TOLERANCE/)
    expect(dualOpMetaOf(approximateCurve)?.kernel).toBe('occt')
    expect(dualOpMetaOf(approximatePoints)?.deprecated).toMatch(/approximateCurve/)
  })

  it('nurbsCurve：极点/权重/节点/重数精确往返 + 读侧直传', async () => {
    const opts = {
      degree: 2,
      poles: [[0, 0, 0], [5, 5, 0], [10, 0, 0]] as [number, number, number][],
      weights: [1, 2, 1],
      knots: [0, 1],
      multiplicities: [3, 3],
    }
    const c = await nurbsCurve(opts)
    const d = edgeDetails(c)[0]!.curve!.bspline!
    expect(d.degree).toBe(2)
    expect(d.rational).toBe(true)
    expect(d.periodic).toBe(false)
    expect(d.knots).toEqual(opts.knots)
    expect(d.multiplicities).toEqual(opts.multiplicities)
    expect(d.poles).toEqual([0, 0, 0, 5, 5, 0, 10, 0, 0])
    expect(d.weights).toEqual(opts.weights)

    // 读侧 bspline 数据直接指回新 op（weights: [] 非有理路径同样要接受）
    const c2 = await nurbsCurve(d)
    expect(edgeDetails(c2)[0]!.curve!.bspline!.degree).toBe(2)

    const flat = await nurbsCurve({
      degree: 1,
      poles: [0, 0, 0, 10, 0, 0],
      knots: [0, 1],
      multiplicities: [2, 2],
    })
    const d3 = edgeDetails(flat)[0]!.curve!.bspline!
    expect(d3.rational).toBe(false)
    const c3 = await nurbsCurve(d3)
    expect(edgeDetails(c3)[0]!.curve!.bspline!.poles).toEqual(d3.poles)
  })

  it('nurbsCurve：入参校验与旧 interpolateWithTangents deprecated', async () => {
    await expect(nurbsCurve({
      degree: 1, poles: [[0, 0, 0]], knots: [0, 1], multiplicities: [2, 2], weights: [-1],
    })).rejects.toThrow(/E_NURBS_CURVE_BAD_WEIGHTS/)
    await expect(nurbsCurve({
      degree: 1, poles: [0, 0, 0, 1], knots: [0, 1], multiplicities: [2, 2],
    })).rejects.toThrow(/E_NURBS_CURVE_BAD_POLES/)
    await expect(nurbsCurve({
      degree: 1, poles: [[0, 0, 0], [1, 0, 0]], knots: [0, 0], multiplicities: [2, 2],
    })).rejects.toThrow(/E_NURBS_CURVE_BAD_KNOTS/)
    expect(dualOpMetaOf(interpolateWithTangents)?.deprecated).toMatch(/interpolateCurve/)
  })

  it('kernel 标记与 smlib 静态预检：新增精确/插值 op 均标 occt', () => {
    for (const name of ['interpolateSurface', 'nurbsSurface', 'interpolateCurve', 'approximateCurve', 'nurbsCurve']) {
      expect(cadKernelOf(name)?.kernel).toBe('occt')
    }
    const compat = analyzeEngineCompatibility(
      [
        { callee: 'interpolateSurface' },
        { callee: 'nurbsSurface' },
        { callee: 'interpolateCurve' },
        { callee: 'approximateCurve' },
        { callee: 'nurbsCurve' },
      ],
      'smlib',
    )
    expect(compat.verdict).toBe('blocked')
    expect(compat.statements.map((s) => s.status)).toEqual([
      'unsupported', 'unsupported', 'unsupported', 'unsupported', 'unsupported',
    ])
  })
})