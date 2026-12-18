/**
 * `revolve.angle` 的单位口径（2026-12-18 默认弧度版，替代 2026-12-14 F1 度制测试）。
 *
 * 角度基准/脚本面/API/内核边界统一为**弧度**：
 * 1. `DEGREE(90)` / `90 * DEGREE` / `Math.PI / 2` 均为四分之一圈；
 * 2. 裸数字 `1.5708` 直接按弧度读，四分之一圈，无启发式警告；
 * 3. 裸 `90` 与 `90 * RADIAN` 是 90 rad，超出整周 → `E_ANGLE_OUT_OF_RANGE`。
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
`, { includeOutputs: true })
  return {
    volume: Number(r.activeValues?.get('v')),
    diagnostics: r.diagnostics,
    ...(r.failedAt ? { code: r.failedAt.code ?? 'E_OP_FAILED' } : {}),
  }
}

describe('revolve.angle —— 单位是弧度（基单位）', () => {
  it('缺省 = 整周 2π', async () => {
    const r = await executeScript(`${PROFILE}
let p = cad.revolve(f, { axis: [1, 0, 0], at: [0, 0, 0] })
let v = cad.volume(p)
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('v'))).toBeCloseTo(FULL_TURN, 9)
  }, 120_000)

  it('DEGREE(90) / 90 * DEGREE / Math.PI / 2 = 四分之一', async () => {
    for (const expr of ['DEGREE(90)', '90 * DEGREE', 'Math.PI / 2']) {
      const r = await revolveVolume(expr)
      expect(r.code, expr).toBeUndefined()
      expect(r.volume, expr).toBeCloseTo(QUARTER, 9)
    }
  }, 180_000)

  it('裸 1.5708 按弧度读 = 四分之一，且无启发式警告', async () => {
    const r = await revolveVolume('1.5708')
    expect(r.code).toBeUndefined()
    expect(r.volume).toBeCloseTo(QUARTER, 4)
    expect(r.diagnostics.some((d) => d.includes('E_RADIAN_INFERRED') || d.includes('RADIANS by numeric heuristic'))).toBe(false)
  }, 120_000)

  it('裸 90 现在是 90 rad，超出一整周显式报错', async () => {
    const r = await revolveVolume('90')
    expect(r.code).toBe('E_ANGLE_OUT_OF_RANGE')
  }, 120_000)

  it('90 * RADIAN 同样是 90 rad，超出一整周报错', async () => {
    const r = await revolveVolume('90 * RADIAN')
    expect(r.code).toBe('E_ANGLE_OUT_OF_RANGE')
  }, 120_000)

  it('2 * Math.PI = 整周', async () => {
    const r = await revolveVolume('2 * Math.PI')
    expect(r.code).toBeUndefined()
    expect(r.volume).toBeCloseTo(FULL_TURN, 9)
  }, 120_000)
})