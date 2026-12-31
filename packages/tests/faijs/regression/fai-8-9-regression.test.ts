/**
 * FAI-8 / FAI-9 内核回归测试。
 *
 * FAI-8：布尔 cut 后置守卫用非最优包围盒误杀合法回转扇体刀（isValid=true、体积守恒）。
 * FAI-9：compareStepFiles 在 SURFACE_OF_REVOLUTION 与 SPHERICAL_SURFACE 等价几何上，
 *        分别因非最优 bbox 外扩与 getCenterOfMass 高斯积分相位差产生假阴性。
 *
 * 证据来源：faijs-step/docs/2026-12-31-faijs-surface-partial-and-wire-on-improvements.md
 * Run: npx vitest run faijs/regression/fai-8-9-regression.test.ts
 */
import { describe, it, expect } from 'vitest'
import { compareStepFiles } from '@faicad/faijs/node'
import { runFai, measured, strictFailures, assertNoFail, fixturePath } from './_support/fai-helpers'

const FAI8_SETUP = `
const C1 = [-22.5, -225, 570]
const c0 = cad.cylinder(5 * MM, { from: C1, to: [-22.5, -205, 570] })
const c1 = cad.cylinder(5 * MM, { from: C1, to: [-22.5, -225, 670] })
const c2 = cad.cylinder(5 * MM, { from: [-22.5, -225, 670], to: [-22.5, -205, 670] })
let base = cad.union(cad.union(c0, c1), c2)
const sq = Math.SQRT1_2
const pr = cad.profile({
  close: true,
  plane: { origin: [C1[0] * MM, C1[1] * MM, C1[2] * MM], normal: [0, 0, -1], xAxis: [1, 0, 0] },
  contours: [{ segments: [
    { kind: 'spline', degree: 2,
      poles: [-5*MM, 0*MM, -5*MM, 5*MM, 0*MM, 5*MM, 5*MM, 5*MM, 5*MM, 0*MM],
      knots: [0, Math.PI/2, Math.PI], multiplicities: [3, 2, 3], weights: [1, sq, 1, sq, 1] },
    { kind: 'line', x1: 5*MM, y1: 0*MM, x2: -5*MM, y2: 0*MM },
  ] }],
})
let tool = cad.revolve(pr, { axis: [1, 0, 0], axisPoint: [C1[0] * MM, C1[1] * MM, C1[2] * MM], angle: -4.71238898038469 })
`
const FAI8_ROT_Y15 = `base = cad.rotate(base, 15 * Math.PI / 180, { axis: [0, 1, 0], at: [0, 0, 0] })\ntool = cad.rotate(tool, 15 * Math.PI / 180, { axis: [0, 1, 0], at: [0, 0, 0] })\n`

describe('FAI-8: 布尔后置守卫用非最优包围盒误杀合法回转扇体刀', () => {
  it('已修复：结果 isValid=true 且切除体积精确为 3/4 整球，bbox 越界降级为 W_BOOLEAN_BBOX_NONOPTIMAL 警告而非 E_BOOLEAN_SUSPECT', async () => {
    const res = await runFai(`${FAI8_SETUP}${FAI8_ROT_Y15}let part = cad.cut(base, tool)\n`)
    assertNoFail(res, 'FAI-8 fixed')
    expect(strictFailures(res)).not.toContain('E_BOOLEAN_SUSPECT')
    const codes = (res.diagnosticEntries ?? []).map((d) => String(d.code ?? ''))
    expect(codes).toContain('W_BOOLEAN_BBOX_NONOPTIMAL')
    const expectCut = 0.75 * (4 / 3) * Math.PI * 5 ** 3 // 392.6987 mm³（实测 392.7075，spline 半圆母线数值积分差 ~0.0085）
    const baseV = measured(res, 'base')!.volume!
    const partV = measured(res, 'part')!.volume!
    expect(baseV - partV).toBeCloseTo(expectCut, 1)
    expect(measured(res, 'tool')!.volume!).toBeCloseTo(expectCut, 1)
    expect(partV).toBeCloseTo(baseV - measured(res, 'tool')!.volume!, 1)
  })

  it('修复目标：isValid=true 且体积守恒时 cut 不再因非最优 bbox 越界被 E_BOOLEAN_SUSPECT 中断', async () => {
    const res = await runFai(`${FAI8_SETUP}${FAI8_ROT_Y15}let part = cad.cut(base, tool)\n`)
    assertNoFail(res, 'FAI-8 expected')
    expect(strictFailures(res)).not.toContain('E_BOOLEAN_SUSPECT')
    const expectCut = 0.75 * (4 / 3) * Math.PI * 5 ** 3
    // 实测与理想 3/4 球体积差 0.0085（spline 半圆母线数值积分差），落在 ±0.01 内
    expect(Math.abs(measured(res, 'part')!.volume! - (measured(res, 'base')!.volume! - expectCut))).toBeLessThan(0.01)
    expect(measured(res, 'part')!.volume!).toBeCloseTo(
      measured(res, 'base')!.volume! - measured(res, 'tool')!.volume!, 1,
    )
  })
})

describe('FAI-9: compareStepFiles 的 bbox 与质心假阴性', () => {
  it('已修复（t02）：质心 1.44e-4 mm 求积相位差在尺度相关容差内通过，默认判 EQUIVALENT', async () => {
    const r = await compareStepFiles(
      fixturePath('fai9_t02_source.step'),
      fixturePath('fai9_t02_rebuilt.step'),
    )
    expect(r.equivalent).toBe(true)
    expect(r.bbox.match).toBe(true)
    expect(r.bbox.maxDiff).toBeLessThan(1e-4)
    expect(r.volume.match).toBe(true)
    expect(r.topology.match).toBe(true)
    expect(r.topology.a).toEqual(r.topology.b)
    expect(r.topology.exactCountsMatch).toBe(true)
    // 原始绝对差仍大于固定 1e-4 mm（求积相位噪声），现在由尺度相关容差覆盖
    expect(r.centerOfMass.maxDiff).toBeGreaterThan(1e-4)
    expect(r.centerOfMass.maxDiff).toBeLessThan(2e-4)
    expect(r.centerOfMass.match).toBe(true)
    expect(r.booleanDiff.match).toBe(true)
    expect(r.booleanDiff.aMinusB.volume).toBe(0)
    expect(r.booleanDiff.bMinusA.volume).toBe(0)
    expect(r.failedChecks).toEqual([])
    expect(typeof r.summary).toBe('string')
  })

  it('已修复（t08）：bbox 1.124 mm 非最优盒外扩由零布尔残差旁路，默认判 EQUIVALENT', async () => {
    const r = await compareStepFiles(
      fixturePath('fai9_t08_source.step'),
      fixturePath('fai9_t08_rebuilt.step'),
    )
    expect(r.equivalent).toBe(true)
    expect(r.bbox.match).toBe(true)
    expect(r.bbox.maxDiff).toBeGreaterThan(1)
    expect((r.bbox as { bypassedByBoolean?: boolean }).bypassedByBoolean).toBe(true)
    expect(r.volume.match).toBe(true)
    expect(r.centerOfMass.match).toBe(true)
    expect(r.booleanDiff.match).toBe(true)
    expect(r.booleanDiff.aMinusB.volume).toBe(0)
    expect(r.booleanDiff.bMinusA.volume).toBe(0)
    expect(r.failedChecks).toEqual([])
  })

  it('修复目标：默认参数下 t02（质心求积相位差）与 t08（非最优 bbox 外扩）均判 EQUIVALENT', async () => {
    const t02 = await compareStepFiles(fixturePath('fai9_t02_source.step'), fixturePath('fai9_t02_rebuilt.step'))
    expect(t02.equivalent).toBe(true)
    const t08 = await compareStepFiles(fixturePath('fai9_t08_source.step'), fixturePath('fai9_t08_rebuilt.step'))
    expect(t08.equivalent).toBe(true)
  })
})
