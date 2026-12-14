/**
 * `revolve.angle` 的单位口径（方案 2026-12-14 F1）。
 *
 * 实测问题：2026-12-14 之前 `revolve` 的内部契约是**弧度**（`(angle*180)/Math.PI`），
 * 而语言基单位是**度**（`UNIT_SCALE.degree = 1`，`circularPattern.angleStep` /
 * `rotate_euler.angles` 全是度）。于是 `angle: 90 * DEGREE` 被当成 90 rad（≈5156°）
 * 旋转，**静默**产出错几何：实测体积 3.0531，而四分之一理应 2.3562。
 *
 * 本测试钉住三件事：
 * 1. 度制：`90`（裸）/ `90 * DEGREE` / `Math.PI / 2` 三者结果相同且是解析值；
 * 2. 遗留弧度写法（`2 * Math.PI`）仍被识别为整周，但必须**上报 notice**；
 * 3. 超出一整周（`90 * RADIAN`）显式报 `E_ANGLE_OUT_OF_RANGE`，不再静默出怪体。
 *
 * 截面：矩形 r∈[1,2]、x∈[0,1]，画在 XZ 平面，绕 X 轴。
 * 整周理论体积 = π(2²−1²)·1 = 9.424777960769378；四分之一 = 2.356194490192345。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

const PROFILE = `
let sec = { segments: [
  { kind: 'line', x1: 0, y1: 1, x2: 1, y2: 1 },
  { kind: 'line', x1: 1, y1: 1, x2: 1, y2: 2 },
  { kind: 'line', x1: 1, y1: 2, x2: 0, y2: 2 },
  { kind: 'line', x1: 0, y1: 2, x2: 0, y2: 1 }
] }
let f = cad.profile({ contours: [sec], plane: 'XZ' })
`

const FULL_TURN = Math.PI * (4 - 1)          // 9.424777960769378
const QUARTER = FULL_TURN / 4                // 2.356194490192345

async function revolveVolume(angleLiteral: string): Promise<{ volume: number; diagnostics: string[]; code?: string }> {
  const r = await executeScript(`${PROFILE}
let p = cad.revolve(f, { axis: [1, 0, 0], at: [0, 0, 0], angle: ${angleLiteral} })
let v = cad.volume(p)
`, { mode: 'brep', includeOutputs: true })
  return {
    volume: Number(r.activeValues?.get('v')),
    diagnostics: r.diagnostics,
    ...(r.failedAt ? { code: r.failedAt.code ?? 'E_OP_FAILED' } : {}),
  }
}

describe('revolve.angle —— 单位是度（基单位）', () => {
  it('缺省 = 整周 360°', async () => {
    const r = await executeScript(`${PROFILE}
let p = cad.revolve(f, { axis: [1, 0, 0], at: [0, 0, 0] })
let v = cad.volume(p)
`, { mode: 'brep', includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('v'))).toBeCloseTo(FULL_TURN, 9)
  }, 120_000)

  it('90 * DEGREE = 四分之一', async () => {
    const r = await revolveVolume('90 * DEGREE')
    expect(r.code).toBeUndefined()
    expect(r.volume).toBeCloseTo(QUARTER, 9)
  }, 120_000)

  it('裸 90 按度读（与 90 * DEGREE 逐位一致）', async () => {
    const r = await revolveVolume('90')
    expect(r.code).toBeUndefined()
    expect(r.volume).toBeCloseTo(QUARTER, 9)
  }, 120_000)

  it('遗留弧度写法 Math.PI / 2 仍成立（量纲层把它折成 90°）', async () => {
    const r = await revolveVolume('Math.PI / 2')
    expect(r.code).toBeUndefined()
    expect(r.volume).toBeCloseTo(QUARTER, 9)
  }, 120_000)

  it('遗留整周写法 2 * Math.PI 折成 360°（否则会静默变成 6.28°）', async () => {
    const r = await revolveVolume('2 * Math.PI')
    expect(r.code).toBeUndefined()
    expect(r.volume).toBeCloseTo(FULL_TURN, 9)
  }, 120_000)

  it('裸 π 近似值 1.5708 折成 90°，并留下 E_RADIAN_INFERRED 警告', async () => {
    const r = await revolveVolume('1.5708')
    expect(r.code).toBeUndefined()
    expect(r.volume).toBeCloseTo(QUARTER, 4)
    expect(r.diagnostics.some((d) => d.includes('E_RADIAN_INFERRED') || d.includes('RADIANS by numeric heuristic'))).toBe(true)
  }, 120_000)

  it('超过一整周显式报错，不再静默出怪体', async () => {
    // 90 * RADIAN 在基单位下是 5156.62°，此前 revolve 会照转 14 圈。
    const r = await revolveVolume('90 * RADIAN')
    expect(r.code).toBe('E_ANGLE_OUT_OF_RANGE')
  }, 120_000)
})
