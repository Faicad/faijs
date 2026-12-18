/**
 * @vitest-environment node
 *
 * 2026-12-18 — faijs angle slots are radian-native. JS inverse trig functions
 * return radians and may fill angle slots directly; `toDegrees(...)` produces
 * degrees (display/output only) and is rejected in angle slots.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { ParseError } from '../../src/lang/parse-error'

const BOX = `let s = cad.box(10, 10, 10)`

async function failedOf(code: string): Promise<{ code?: string; message?: string } | undefined> {
  try {
    const r = await executeScript(code, {})
    return r.failedAt
  } catch (e) {
    const err = e as ParseError
    return { code: err.code, message: err.message }
  }
}

describe('Math radians are directly usable as angle inputs', () => {
  it.each([
    ['atan2', 'Math.atan2(1, 2)'],
    ['atan', 'Math.atan(1)'],
    ['asin', 'Math.asin(0.5)'],
    ['acos', 'Math.acos(0.5)'],
    ['Math.PI / 2', 'Math.PI / 2'],
  ])('%s directly in rotate angle slot → accepted', async (_name, expr) => {
    const failed = await failedOf(`${BOX}\nlet q = cad.rotate(s, ${expr})`)
    expect(failed).toBeUndefined()
  }, 60_000)

  it('variable initialized from Math.atan2 propagates angle dimension', async () => {
    const failed = await failedOf(
      `${BOX}\nconst a = Math.atan2(1, 2)\nlet q = cad.rotate(s, a)`,
    )
    expect(failed).toBeUndefined()
  }, 60_000)

  it('toDegrees(...) in an angle slot is rejected (degrees, not radians)', async () => {
    const direct = await failedOf(`${BOX}\nlet q = cad.rotate(s, toDegrees(Math.PI / 2))`)
    expect(direct?.code).toBe('E_DIM_MISMATCH')
    expect(direct?.message).toMatch(/DEGREE number.*RADIANS/i)

    const viaVar = await failedOf(
      `${BOX}\nconst d = toDegrees(Math.PI / 2)\nlet q = cad.rotate(s, d)`,
    )
    expect(viaVar?.code).toBe('E_DIM_MISMATCH')
    expect(viaVar?.message).toMatch(/RADIANS/i)
  }, 60_000)

  it('DEGREE(x), RADIAN(x), * DEGREE, toRadians, and explicit degree->radian round-trip pass', async () => {
    for (const expr of [
      'DEGREE(59)',
      'RADIAN(1.5)',
      '30 * DEGREE',
      'toRadians(90)',
      'Math.atan2(1, 2) + DEGREE(15)',
      'toDegrees(Math.atan2(1, 2)) * DEGREE',
    ]) {
      const failed = await failedOf(`${BOX}\nlet q = cad.rotate(s, ${expr})`)
      expect(failed, expr).toBeUndefined()
    }
  }, 90_000)
})