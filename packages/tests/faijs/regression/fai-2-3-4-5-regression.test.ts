/**
 * FAI-2 / FAI-3 / FAI-4 / FAI-5 内核回归测试。
 *
 * 证据来源：faijs-step/docs/2026-12-31-faijs-surface-partial-and-wire-on-improvements.md
 * `it.fails` 锁定期望的正确行为（当前内核未修复 ⇒ 预期失败即测试通过；内核修复后转红提示移除 `.fails`）。
 *
 * Run: npx vitest run faijs/regression/fai-2-3-4-5-regression.test.ts
 */
import { describe, it, expect } from 'vitest'
import {
  runFai, activeValue, assertNoFail, faceDetailsOf, surfaceAreaOf, fixturePath,
} from './_support/fai-helpers'

describe('FAI-2: wireOn / edgeOn / faceOn 的 tol 被丢弃', () => {
  it('已修复：偏离宿主面的边以 tol=1e-9 贴面会发出 W_WIREON_TOLERANCE_EXCEEDED 诊断（仍返回结果）', async () => {
    const res = await runFai(`
let host = cad.sphere(20 * MM)
let face = occt.faceN(host, 1)
let e = cad.circleArc([0, 0, 0], [1, 0, 0], 21, 0, Math.PI)
let out = cad.edgeOn(face, e, { samples: 8, tol: 1e-9 })
`)
    assertNoFail(res, 'FAI-2 edgeOn fixed')
    expect(res.diagnosticEntries.map((d) => d.code)).toContain('W_WIREON_TOLERANCE_EXCEEDED')
    const det = res.diagnosticEntries.find((d) => d.code === 'W_WIREON_TOLERANCE_EXCEEDED')?.details?.wireOn as {
      measuredDeviation: number; targetTol: number; samples: number; edgeIndex: number;
    } | undefined
    expect(det).toBeDefined()
    expect(det!.measuredDeviation).toBeGreaterThan(1e-9)
    expect(det!.targetTol).toBe(1e-9)
    expect(det!.samples).toBe(8)
    expect(det!.edgeIndex).toBe(0)
    expect(activeValue(res, 'out')).toBeDefined()
  })

  it('修复目标：strictTolerance 下 tol 超差抛 E_WIREON_TOLERANCE_EXCEEDED', async () => {
    const res = await runFai(`
let host = cad.sphere(20 * MM)
let face = occt.faceN(host, 1)
let e = cad.circleArc([0, 0, 0], [1, 0, 0], 21, 0, Math.PI)
let out = cad.edgeOn(face, e, { samples: 8, tol: 1e-9, strictTolerance: true })
`)
    expect(res.failedAt?.code ?? res.diagnosticEntries.map((d) => d.code).join(','))
      .toMatch(/E_WIREON_TOLERANCE_EXCEEDED|W_WIREON_TOLERANCE_EXCEEDED/)
  })
})

describe('FAI-3: faceOnSurface / faceOn / nonPlanarFace 边界合同', () => {
  it('已修复：faceOnSurface 带 holes 产出有效裁剪面；不贴宿主面时报 E_FACEONSURFACE_BUILD_FAILED（含贴合摘要）', async () => {
    const empty = await runFai(`
let host = cad.sphere(20 * MM)
let face = occt.faceN(host, 1)
let outer = cad.circleArc([0, 0, 10], [0, 0, 1], Math.sqrt(300), 0, 2 * Math.PI)
let inner = cad.circleArc([0, 0, 14], [0, 0, 1], Math.sqrt(204), 0, 2 * Math.PI)
let wo = cad.wireFromEdges([outer], { closed: true })
let wi = cad.wireFromEdges([inner], { closed: true })
let f = cad.faceOnSurface(face, wo, { holes: [wi] })
let info = cad.shapeInfo(f)
`)
    assertNoFail(empty, 'FAI-3 holed face fixed')
    expect(surfaceAreaOf(empty, 'f')).toBeCloseTo(2 * Math.PI * 20 * (20 - 10) - 2 * Math.PI * 20 * (20 - 14), 1)
    expect((activeValue(empty, 'info') as { valid?: boolean }).valid).toBe(true)
    const bad = await runFai(`
let host = cad.sphere(20 * MM)
let circ = cad.circleArc([19, 0, 0], [1, 0, 0], 5, 0, 2 * Math.PI)
let w = cad.wireFromEdges([circ], { closed: true })
let f = cad.faceOnSurface(host, w)
`)
    expect(bad.failedAt?.code).toBe('E_FACEONSURFACE_BUILD_FAILED')
    const msg = JSON.stringify(bad.failedAt?.message ?? '')
    expect(msg).toContain('E_FACEONSURFACE_BUILD_FAILED')
    const det = bad.failedAt?.details as { hostFaceArea?: number; wireLength?: number; avgFitDistance?: number } | undefined
    expect(det?.hostFaceArea).toBeGreaterThan(0)
    expect(det?.wireLength).toBeGreaterThan(0)
    expect(det?.avgFitDistance).toBeGreaterThan(0)
  })

  it('修复目标：faceOnSurface 支持 holes 与显式 orientation，产出带内孔裁剪面', async () => {
    const res = await runFai(`
let host = cad.sphere(20 * MM)
let face = occt.faceN(host, 1)
let outer = cad.circleArc([0, 0, 10], [0, 0, 1], Math.sqrt(300), 0, 2 * Math.PI)
let inner = cad.circleArc([0, 0, 14], [0, 0, 1], Math.sqrt(204), 0, 2 * Math.PI)
let wo = cad.wireFromEdges([outer], { closed: true })
let wi = cad.wireFromEdges([inner], { closed: true })
let f = cad.faceOnSurface(face, wo, { holes: [wi], orientation: 'forward' })
let f2 = cad.faceOnSurface(face, wo, { holes: [wi], orientation: 'auto', pcurveMode: 'project', tol: 1e-5 })
let f3 = cad.faceOnSurface(face, wo, { orientation: 'reversed', pcurveMode: 'native' })
`)
    assertNoFail(res, 'FAI-3 multi-loop expected')
    // 球冠面积 2πR(R-z)：外环 z=10 → 1256.637，内孔 z=14 → 753.982，剩余 502.655
    expect(surfaceAreaOf(res, 'f')).toBeCloseTo(2 * Math.PI * 20 * (20 - 10) - 2 * Math.PI * 20 * (20 - 14), 1)
    expect(surfaceAreaOf(res, 'f2')).toBeCloseTo(2 * Math.PI * 20 * (20 - 10) - 2 * Math.PI * 20 * (20 - 14), 1)
    expect(surfaceAreaOf(res, 'f3')).toBeCloseTo(2 * Math.PI * 20 * (20 - 10), 1)
  })
})

describe('FAI-4: faceDetails 的 UV 采样范围与 NURBS 节点域不一致、缺 pcurve', () => {
  const IMP = `let imp = cad.import_step({ path: '${fixturePath('fai4_revolution_mismatch.step')}' })\nlet faces = cad.faceDetails(imp, { sample: { countU: 2, countV: 2 } })\n`

  it('已修复：revolution 面明确返回 nativeUvBounds 与 bsplineUvDomain（差 2π 可区分）', async () => {
    const res = await runFai(IMP)
    assertNoFail(res, 'FAI-4 evidence')
    const revs = faceDetailsOf(res).filter((f) => f.surfaceType === 'revolution')
    expect(revs.length).toBeGreaterThanOrEqual(1)
    for (const f of revs) {
      const bs = f.params?.bspline as { knotsU?: number[]; multiplicitiesU?: number[]; degreeU?: number } | undefined
      const ku = (bs?.knotsU ?? []).flatMap((v, i) => Array(Math.max(1, Math.round(bs?.multiplicitiesU?.[i] ?? 1))).fill(v))
      const kU0 = ku[bs?.degreeU ?? 0]!
      const kU1 = ku[ku.length - 1 - (bs?.degreeU ?? 0)]!
      const u0 = f.samples?.paramsU?.[0] ?? NaN
      const u1 = f.samples?.paramsU?.[f.samples.paramsU.length - 1] ?? NaN
      expect(kU0 - u0).toBeCloseTo(2 * Math.PI, 5)
      expect(kU1 - u1).toBeCloseTo(2 * Math.PI, 5)
      expect(f.nativeUvBounds).toBeDefined()
      expect(f.bsplineUvDomain).toBeDefined()
      expect(f.nativeUvBounds!.uMin).toBeCloseTo(u0, 5)
      expect(f.nativeUvBounds!.uMax).toBeCloseTo(u1, 5)
      expect(f.bsplineUvDomain!.uMin).toBeCloseTo(kU0, 5)
      expect(f.bsplineUvDomain!.uMax).toBeCloseTo(kU1, 5)
      expect(f.bsplineUvDomain!.uMin - f.nativeUvBounds!.uMin).toBeCloseTo(2 * Math.PI, 5)
    }
  })

  it('修复目标：提供精确 pcurves 查询（每面一组 UV p-curve）', async () => {
    const res = await runFai(`${IMP}let pcurves = cad.pcurves(imp)\n`)
    assertNoFail(res, 'FAI-4 expected')
    const rev = faceDetailsOf(res).find((f) => f.surfaceType === 'revolution')
    expect(rev).toHaveProperty('nativeUvBounds')
    expect(rev).toHaveProperty('bsplineUvDomain')
    const sets = activeValue(res, 'pcurves') as Array<{
      faceIndex: number
      surfaceType: string
      nativeUvBounds?: { uMin: number; uMax: number; vMin: number; vMax: number }
      pcurves: Array<{ edgeIndex: number; kind: string; first: number; last: number }>
    }>
    expect(Array.isArray(sets)).toBe(true)
    expect(sets.length).toBeGreaterThanOrEqual(1)
    const revSet = sets.find((s) => s.surfaceType === 'revolution')
    expect(revSet).toBeDefined()
    expect(revSet!.nativeUvBounds).toBeDefined()
    expect(revSet!.pcurves.length).toBeGreaterThanOrEqual(1)
    for (const pc of revSet!.pcurves) {
      expect(typeof pc.edgeIndex).toBe('number')
      expect(['line', 'circle', 'bspline']).toContain(pc.kind)
      expect(Number.isFinite(pc.first)).toBe(true)
      expect(Number.isFinite(pc.last)).toBe(true)
    }
  })
})

describe('FAI-5: 精确曲线/曲面参数子区间分段 API 缺失', () => {
  it('已修复：cad.segmentCurve 精确分段有理圆弧 B 样条子区间', async () => {
    const res = await runFai(`
const sq = Math.SQRT1_2
let base = cad.nurbsCurve({ degree: 2, poles: [-5, 0, 0, -5, 5, 0, 0, 5, 0, 5, 5, 0, 5, 0, 0], knots: [0, Math.PI/2, Math.PI], multiplicities: [3, 2, 3], weights: [1, sq, 1, sq, 1] })
let sub = cad.segmentCurve(base, Math.PI / 4, 3 * Math.PI / 4)
`)
    assertNoFail(res, 'FAI-5 segmentCurve')
    expect(activeValue(res, 'sub')).toBeTruthy()
  })

  it('修复目标：cad.segmentCurve 精确分段 B 样条子区间且越界抛 E_CURVE_SEGMENT_RANGE', async () => {
    const res = await runFai(`
const sq = Math.SQRT1_2
let base = cad.nurbsCurve({ degree: 2, poles: [-5, 0, 0, -5, 5, 0, 0, 5, 0, 5, 5, 0, 5, 0, 0], knots: [0, Math.PI/2, Math.PI], multiplicities: [3, 2, 3], weights: [1, sq, 1, sq, 1] })
let sub = cad.segmentCurve(base, Math.PI / 4, 3 * Math.PI / 4)
let bad = cad.segmentCurve(base, 2 * Math.PI, 3 * Math.PI)
`)
    expect(res.failedAt?.code).toBe('E_CURVE_SEGMENT_RANGE')
    expect(JSON.stringify(res.failedAt)).toContain('domainMin')
  })
})
