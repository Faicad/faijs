/**
 * @vitest-environment node
 *
 * 2.2 — JS inverse trig functions return radians and must not silently fill
 * faijs degree-angle slots.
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

describe('2.2 Math radians dimension propagation', () => {
  it.each([
    ['atan2', 'Math.atan2(1, 2)'],
    ['atan', 'Math.atan(1)'],
    ['asin', 'Math.asin(0.5)'],
    ['acos', 'Math.acos(0.5)'],
  ])('%s directly in rotate angle slot → E_DIM_MISMATCH with RADIAN fixes', async (_fn, expr) => {
    const failed = await failedOf(`${BOX}\nlet q = cad.rotate(s, ${expr})`)
    expect(failed?.code).toBe('E_DIM_MISMATCH')
    expect(failed?.message).toContain('RADIAN')
    expect(failed?.message).toContain('* RADIAN')
    expect(failed?.message).toContain('* 180 / Math.PI')
  }, 60_000)

  it('variable initialized from Math.atan2 propagates RADIAN_VALUE', async () => {
    const failed = await failedOf(
      `${BOX}\nconst a = Math.atan2(1, 2)\nlet q = cad.rotate(s, a)`,
    )
    expect(failed?.code).toBe('E_DIM_MISMATCH')
    expect(failed?.message).toContain('RADIAN')
  }, 60_000)

  it('manual radian→degree conversion with / Math.PI is not wrapped again', async () => {
    const slash = await failedOf(
      `${BOX}\nlet q = cad.rotate(s, Math.atan2(1, 2) * 180 / Math.PI)`,
    )
    expect(slash).toBeUndefined()
    const factored = await failedOf(
      `${BOX}\nlet q = cad.rotate(s, Math.atan2(1, 2) * (180 / Math.PI))`,
    )
    expect(factored).toBeUndefined()
  }, 90_000)

  it('explicit radian/degree conversions pass', async () => {
    const rad = await failedOf(`${BOX}\nlet q = cad.rotate(s, Math.atan2(1, 2) * RADIAN)`)
    expect(rad).toBeUndefined()
    const deg = await failedOf(
      `${BOX}\nlet q = cad.rotate(s, Math.atan2(1, 2) * 180 / Math.PI * DEGREE)`,
    )
    expect(deg).toBeUndefined()
    const degHelper = await failedOf(`${BOX}\nlet q = cad.rotate(s, 30 * DEGREE)`)
    expect(degHelper).toBeUndefined()
  }, 90_000)
})