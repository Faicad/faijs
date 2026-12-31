/**
 * FAI-1～FAI-9 内核回归测试（来源：faijs-step/docs/2026-12-31-faijs-surface-partial-and-wire-on-improvements.md）。
 *
 * 约定：
 * - 每条证据以可执行 DSL / API 测试复现；对当前内核尚未修复的缺陷，用 `it.fails` 锁定
 *   **期望的正确行为**：当前失败即测试通过（CI 绿），一旦内核修复该测试会转为失败，
 *   提醒维护者移除 `.fails` 并完成验收；`it.fails` 内先断言脚本无执行错误，避免以
 *   环境/语法错误冒充目标缺陷。
 * - 所有数值、坐标、容差均来自改进文档实测证据，不依赖 faijs-step 的临时文件或脚本。
 *
 * Run: npx vitest run faijs/regression/fai-1-to-9-regression.test.ts
 */
import { describe, it, expect } from 'vitest'
import { compareStepFiles } from '@faicad/faijs/node'
import { scanSource } from '../../../core/src/lang/security-scanner'
import {
  runFai, activeText, measured, strictFailures,
  writeTempStep, assertNoFail, faceDetailsOf,
} from './_support/fai-helpers'

const C1 = [-22.5, -225, 570]
const C2 = [-22.5, -225, 670]
const BASE_U_JOINTS = `
const C1 = [-22.5, -225, 570]
const C2 = [-22.5, -225, 670]
let c0 = cad.cylinder(5 * MM, { from: C1, to: [-22.5, -205, 570] })
let c1 = cad.cylinder(5 * MM, { from: C1, to: C2 })
let c2 = cad.cylinder(5 * MM, { from: C2, to: [-22.5, -205, 670] })
let u1 = cad.union(c0, c1)
let u2 = cad.union(u1, c2)
`

/** revolve 半圆母线扇体刀（规避 FAI-1 的构造法），与 faijs-step P20 通道一致。 */
function cavityRevolveTool(center: number[], angle: number, tag: string): string {
  const ap = `[${center.map((x) => `${x} * MM`).join(', ')}]`
  return `
const rp_${tag} = cad.profile({
  close: true,
  plane: { origin: ${ap}, normal: [0, 0, -1], xAxis: [1, 0, 0] },
  contours: [{ segments: [
    { kind: 'centerAngleArc', cx: 0 * MM, cy: 0 * MM, radius: 5 * MM, startAngle: 0, endAngle: Math.PI, ccw: true },
    { kind: 'line', x1: -5 * MM, y1: 0 * MM, x2: 5 * MM, y2: 0 * MM },
  ] }],
})
let rev_${tag} = cad.revolve(rp_${tag}, { axis: [1, 0, 0], axisPoint: ${ap}, angle: ${angle} })
`
}

/** 球面带楔形实体：球带 z∈[-2,2] 与方位角跨度 spanDeg 求交/切除，边界同时含纬圆弧与大圆半圆弧。 */
function sectorPrismCode(centerDeg: number, spanDeg: number): string {
  const a1 = ((centerDeg - spanDeg / 2) * Math.PI) / 180
  const a2 = ((centerDeg + spanDeg / 2) * Math.PI) / 180
  const L = 20
  const x1 = L * Math.cos(a1)
  const y1 = L * Math.sin(a1)
  const x2 = L * Math.cos(a2)
  const y2 = L * Math.sin(a2)
  return `cad.extrude(cad.profile({
  close: true,
  plane: { origin: [0, 0, -10 * MM], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  contours: [{ segments: [
    { kind: 'line', x1: 0, y1: 0, x2: ${x1} * MM, y2: ${y1} * MM },
    { kind: 'line', x1: ${x1} * MM, y1: ${y1} * MM, x2: ${x2} * MM, y2: ${y2} * MM },
    { kind: 'line', x1: ${x2} * MM, y1: ${y2} * MM, x2: 0, y2: 0 },
  ] }]
}), { length: 20 * MM })`
}

/** 外凸球面带扇 + 内凹球腔（box 布尔减），并整体平移到 FAI-1 坐标以覆盖重定心修复路径。 */
function sphericalBandCaseCode(spanDeg: number): string {
  const tool = spanDeg === 180
    ? `cad.box({ from: [0, -20 * MM, -20 * MM], to: [20 * MM, 20 * MM, 20 * MM] })`
    : spanDeg > 180
      ? sectorPrismCode(180, 360 - spanDeg)
      : sectorPrismCode(0, spanDeg)
  const patchOp = spanDeg === 180 || spanDeg < 180 ? 'cad.intersect(band, tool)' : 'cad.cut(band, tool)'
  return `
let sp = cad.sphere(5 * MM)
let top = cad.halfSpace({ origin: [0, 0, 2 * MM], normal: [0, 0, -1] })
let bot = cad.halfSpace({ origin: [0, 0, -2 * MM], normal: [0, 0, 1] })
let band = cad.intersect(sp, top, bot)
let tool = ${tool}
let patch0 = ${patchOp}
let patch = cad.translate(patch0, [${C1.join(', ')}])
let blk0 = cad.box({ from: [-6 * MM, -6 * MM, -6 * MM], to: [6 * MM, 6 * MM, 6 * MM] })
let cav0 = cad.cut(blk0, patch0)
let cav = cad.translate(cav0, [${C1.join(', ')}])
`
}

describe('FAI-1: cad.sphere 凹球腔 STEP 导出后裁剪域翻转', () => {
  it('已修复：内存与导出重导入的体积、两块球面面积保持一致', async () => {
    const res = await runFai(`${BASE_U_JOINTS}
let b1 = cad.sphere(5 * MM, { pnt: C1 })
let b2 = cad.sphere(5 * MM, { pnt: C2 })
let k1 = cad.cut(u2, b1)
let part = cad.cut(k1, b2)
let step = cad.exportStep(part)
let faces = cad.faceDetails(part)
`)
    assertNoFail(res, 'FAI-1 memory')
    expect(measured(res, 'part')?.volume).toBeCloseTo(9876.84279081035, 4)
    const memSpheres = faceDetailsOf(res).filter((f) => f.surfaceType === 'sphere').map((f) => f.area!)
    expect(memSpheres.length).toBe(2)
    expect(memSpheres[0]).toBeCloseTo(235.619449, 4)
    expect(memSpheres[1]).toBeCloseTo(235.619449, 4)

    const tmp = writeTempStep(activeText(res, 'step'), 'fai1')
    try {
      const imp = await runFai(`let imp = cad.import_step({ path: '${tmp.path}' })\nlet faces = cad.faceDetails(imp)\n`)
      assertNoFail(imp, 'FAI-1 reimport')
      expect(measured(imp, 'imp')?.volume).toBeCloseTo(9876.84279081035, 2)
      const impSpheres = faceDetailsOf(imp).filter((f) => f.surfaceType === 'sphere').map((f) => f.area!)
      expect(impSpheres.length).toBe(2)
      expect(impSpheres[0]).toBeCloseTo(235.619449, 3)
      expect(impSpheres[1]).toBeCloseTo(235.619449, 3)
    } finally {
      tmp.cleanup()
    }
  })

  it('修复目标：exportStep → import_step 后体积与两块球面面积保持不变（9876.84279 / 235.619449）', async () => {
    const res = await runFai(`${BASE_U_JOINTS}
let b1 = cad.sphere(5 * MM, { pnt: C1 })
let b2 = cad.sphere(5 * MM, { pnt: C2 })
let k1 = cad.cut(u2, b1)
let part = cad.cut(k1, b2)
let step = cad.exportStep(part)
`)
    assertNoFail(res, 'FAI-1 expected')
    const tmp = writeTempStep(activeText(res, 'step'), 'fai1exp')
    try {
      const imp = await runFai(`let imp = cad.import_step({ path: '${tmp.path}' })\nlet faces = cad.faceDetails(imp)\n`)
      assertNoFail(imp, 'FAI-1 expected reimport')
      expect(measured(imp, 'imp')?.volume).toBeCloseTo(9876.84279081035, 2)
      const spheres = faceDetailsOf(imp).filter((f) => f.surfaceType === 'sphere').map((f) => f.area!)
      expect(spheres.length).toBe(2)
      expect(Math.min(...spheres)).toBeCloseTo(235.619449, 3)
      expect(Math.max(...spheres)).toBeCloseTo(235.619449, 3)
    } finally {
      tmp.cleanup()
    }
  })

  it('对照路径：revolve 半圆弧母线扇体刀的球腔导出重导入体积与面积保持', async () => {
    const code = `${BASE_U_JOINTS}${cavityRevolveTool(C1, -4.71238898038469, '1')}${cavityRevolveTool(C2, 4.71238898038469, '2')}
let k1 = cad.cut(u2, rev_1)
let part = cad.cut(k1, rev_2)
let step = cad.exportStep(part)
let faces = cad.faceDetails(part)
`
    const res = await runFai(code)
    assertNoFail(res, 'FAI-1 revolve control')
    const memVol = measured(res, 'part')?.volume ?? NaN
    expect(memVol).toBeCloseTo(9876.84279, 2)
    const tmp = writeTempStep(activeText(res, 'step'), 'fai1rev')
    try {
      const imp = await runFai(`let imp = cad.import_step({ path: '${tmp.path}' })\nlet faces = cad.faceDetails(imp)\n`)
      assertNoFail(imp, 'FAI-1 revolve reimport')
      expect(measured(imp, 'imp')?.volume).toBeCloseTo(memVol, 2)
      const spheres = faceDetailsOf(imp).filter((f) => f.surfaceType === 'sphere' || f.surfaceType === 'revolution')
      expect(spheres.length).toBe(2)
      for (const f of spheres) expect(f.area).toBeCloseTo(235.619449, 3)
    } finally {
      tmp.cleanup()
    }
  })

  it.each([90, 180, 270, 330])(
    '参数化回归：球面外凸球带扇与内凹球腔（跨度 %i°，纬圆+大圆边界）往返保持体积/面数/面积/双向布尔差≈0',
    async (spanDeg) => {
      const baseCode = sphericalBandCaseCode(spanDeg)
      const res = await runFai(`${baseCode}
let stepOut = cad.exportStep(patch)
let facesOut = cad.faceDetails(patch)
let stepIn = cad.exportStep(cav)
let facesIn = cad.faceDetails(cav)
`)
      assertNoFail(res, `FAI-1 band ${spanDeg} base`)

      const tmpOut = writeTempStep(activeText(res, 'stepOut'), `fai1-band-${spanDeg}-out`)
      const tmpIn = writeTempStep(activeText(res, 'stepIn'), `fai1-band-${spanDeg}-in`)
      try {
        const cmp = await runFai(`${baseCode}
let facesOut = cad.faceDetails(patch)
let facesIn = cad.faceDetails(cav)
let impOut = cad.import_step({ path: '${tmpOut.path}' })
let impIn = cad.import_step({ path: '${tmpIn.path}' })
let facesImpOut = cad.faceDetails(impOut)
let facesImpIn = cad.faceDetails(impIn)
let diffOut1 = cad.cut(patch, impOut)
let diffOut2 = cad.cut(impOut, patch)
let diffIn1 = cad.cut(cav, impIn)
let diffIn2 = cad.cut(impIn, cav)
`)
        assertNoFail(cmp, `FAI-1 band ${spanDeg} compare`)

        const checkRoundTrip = (memName: string, faceName: string, impName: string, impFaceName: string, diff1: string, diff2: string) => {
          const memVol = measured(res, memName)?.volume
          const impVol = measured(cmp, impName)?.volume
          expect(memVol).toBeGreaterThan(0)
          expect(impVol).toBeDefined()
          expect(Math.abs(impVol! - memVol!) / Math.abs(memVol!)).toBeLessThan(1e-5)

          const memAreas = faceDetailsOf(res, faceName).map((f) => f.area ?? NaN).sort((a, b) => a - b)
          const impAreas = faceDetailsOf(cmp, impFaceName).map((f) => f.area ?? NaN).sort((a, b) => a - b)
          expect(impAreas.length).toBe(memAreas.length)
          memAreas.forEach((a, i) => {
            expect(Number.isFinite(a)).toBe(true)
            expect(Math.abs(a - impAreas[i]!) / Math.max(1, Math.abs(a))).toBeLessThan(1e-4)
          })

          expect(Math.abs(measured(cmp, diff1)?.volume ?? 0)).toBeLessThan(1e-6)
          expect(Math.abs(measured(cmp, diff2)?.volume ?? 0)).toBeLessThan(1e-6)
        }

        checkRoundTrip('patch', 'facesOut', 'impOut', 'facesImpOut', 'diffOut1', 'diffOut2')
        checkRoundTrip('cav', 'facesIn', 'impIn', 'facesImpIn', 'diffIn1', 'diffIn2')
      } finally {
        tmpOut.cleanup()
        tmpIn.cleanup()
      }
    },
  )
})

describe('FAI-6: 基本体局部角参数一致性', () => {
  it('已达成：cad.revolve angle 为弧度，90° 扇形体积正确且超范围拒绝', async () => {
    const ok = await runFai(`
const prof = cad.profile({ close: true, plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
  contours: [{ segments: [
    { kind: 'line', x1: 0 * MM, y1: 0 * MM, x2: 10 * MM, y2: 0 * MM },
    { kind: 'line', x1: 10 * MM, y1: 0 * MM, x2: 10 * MM, y2: 5 * MM },
    { kind: 'line', x1: 10 * MM, y1: 5 * MM, x2: 0 * MM, y2: 5 * MM },
    { kind: 'line', x1: 0 * MM, y1: 5 * MM, x2: 0 * MM, y2: 0 * MM },
  ] }] })
let wedge = cad.revolve(prof, { axis: [1, 0, 0], axisPoint: [0, 0, 0], angle: Math.PI / 2 })
`)
    assertNoFail(ok, 'FAI-6 revolve rad')
    // profile 局部坐标 x 沿轴（长 10）、y 沿径向（半径 5）⇒ 1/4 圆柱 = π·5²·10/4
    expect(measured(ok, 'wedge')?.volume).toBeCloseTo(Math.PI * 25 * 10 / 4, 2)
    const bad = await runFai(`
const prof = cad.profile({ close: true, plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
  contours: [{ segments: [
    { kind: 'line', x1: 0 * MM, y1: 0 * MM, x2: 10 * MM, y2: 0 * MM },
    { kind: 'line', x1: 10 * MM, y1: 0 * MM, x2: 10 * MM, y2: 5 * MM },
    { kind: 'line', x1: 10 * MM, y1: 5 * MM, x2: 0 * MM, y2: 5 * MM },
    { kind: 'line', x1: 0 * MM, y1: 5 * MM, x2: 0 * MM, y2: 0 * MM },
  ] }] })
let wedge = cad.revolve(prof, { axis: [1, 0, 0], axisPoint: [0, 0, 0], angle: 90 })
`)
    expect(bad.failedAt?.code).toBe('E_ANGLE_OUT_OF_RANGE')
  })

  it('修复目标：cad.torus 支持部分角 angle 与 startDir（90° 环面体积 = 整环面 1/4）', async () => {
    const whole = await runFai('let t = cad.torus(10 * MM, 2 * MM)\n')
    assertNoFail(whole, 'FAI-6 full torus')
    const vWhole = measured(whole, 't')?.volume ?? NaN
    expect(vWhole).toBeCloseTo(2 * Math.PI ** 2 * 10 * 4, 2)
    const partial = await runFai('let t = cad.torus(10 * MM, 2 * MM, { angle: Math.PI / 2, startDir: [1, 0, 0] })\n')
    assertNoFail(partial, 'FAI-6 partial torus')
    expect(measured(partial, 't')?.volume).toBeCloseTo(vWhole / 4, 2)
    // STEP round-trip：部分角环面导出再导入体积保持（避免 FAI-1 类裁剪域问题）
    const exported = await runFai('let t = cad.torus(10 * MM, 2 * MM, { angle: Math.PI / 2, startDir: [1, 0, 0] })\nlet step = cad.exportStep(t)\n')
    assertNoFail(exported, 'FAI-6 partial torus export')
    const tmp = writeTempStep(activeText(exported, 'step'), 'fai6-partial-torus')
    try {
      const roundTrip = await runFai(`let t = cad.import_step({ path: '${tmp.path}' })\n`)
      assertNoFail(roundTrip, 'FAI-6 partial torus round-trip')
      expect(measured(roundTrip, 't')?.volume).toBeCloseTo(vWhole / 4, 2)
    } finally {
      tmp.cleanup()
    }
  })
})

describe('FAI-7: 报错文案、空实体导出保护与比较报告字段', () => {
  it('已达成（0.57.1 后续提交）：SEC_RESERVED_ASSIGN 与 MM(x) 调用语法一致', async () => {
    const code = 'const MM = 1\nlet b = cad.box(5 * MM, 5 * MM, 5 * MM)\n'
    const scan = scanSource(code, { policy: 'strict' })
    expect(scan.violations.map((v) => v.ruleId)).toContain('SEC_RESERVED_ASSIGN')
    expect(scan.violations.map((v) => v.message).join('\n')).toContain("Write 'MM(x)' directly")
    await expect(runFai(code)).rejects.toMatchObject({ code: 'E_SECURITY' })
    const good = await runFai('let b = cad.box(MM(5), MM(5), MM(5))\n')
    assertNoFail(good, 'FAI-7 MM(x)')
    expect(measured(good, 'b')?.volume).toBeCloseTo(125, 4)
  })

  it('修复目标：exportStep 对空实体结果抛 E_EXPORT_STEP_NO_SOLID，而非写出 0 面空壳 STEP', async () => {
    const res = await runFai('let a = cad.box(10, 10, 10)\nlet empty = cad.cut(a, a)\nlet step = cad.exportStep(empty)\n')
    // 期望：空 cut 结果在导出时被明确拒绝
    expect(res.failedAt?.code ?? strictFailures(res).join(',')).toContain('E_EXPORT_STEP_NO_SOLID')
    const text = activeText(res, 'step')
    expect(text).not.toMatch(/ISO-10303-21/)
  })

  it('修复目标：compareStepFiles 报告含 summary 与 topology.exactCountsMatch', async () => {
    const box = await runFai('let p = cad.box(10, 10, 10)\nlet step = cad.exportStep(p)\n')
    assertNoFail(box, 'FAI-7 compare fixture')
    const tmp = writeTempStep(activeText(box, 'step'), 'fai7')
    try {
      const r = await compareStepFiles(tmp.path, tmp.path)
      expect(r.equivalent).toBe(true)
      const anyR = r as unknown as Record<string, unknown>
      expect(typeof anyR.summary).toBe('string')
      expect(typeof (anyR.topology as Record<string, unknown>).exactCountsMatch).toBe('boolean')
    } finally {
      tmp.cleanup()
    }
  })
})
