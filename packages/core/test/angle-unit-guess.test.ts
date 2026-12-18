/**
 * 2026-12-18: angle semantics are radian-native. This replaces the old
 * numeric-heuristic tests (isRadianByValue / angleSlotToRadians / strictness),
 * which were removed with the degree-default angle base.
 */
import { describe, expect, it } from 'vitest'
import { CadRuntime } from '../src/cad-runtime/runtime'
import { createApiNamespace } from '../src/api/api-namespace'
import type { HostPorts } from '../src/cad-runtime/ports'

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
function check(code: string) {
  const rt = new CadRuntime(ports(), { cad: createApiNamespace() })
  return rt.check(code)
}

describe('DEGREE(x) / RADIAN(x) call syntax', () => {
  it('accepts DEGREE / RADIAN calls and arithmetic in angle slots', () => {
    for (const code of [
      'const r = cad.rotate(cad.box(1,1,1), DEGREE(59))',
      'const r = cad.rotate(cad.box(1,1,1), RADIAN(1.5))',
      'const r = cad.rotate(cad.box(1,1,1), DEGREE(30) + DEGREE(15))',
      'const r = cad.rotate(cad.box(1,1,1), Math.atan2(1, 1))',
      'const r = cad.rotate(cad.box(1,1,1), 59 * DEGREE)',
      'const r = cad.rotate(cad.box(1,1,1), 1.5 * RADIAN)',
    ]) {
      const res = check(code)
      expect(res.errors, code).toEqual([])
    }
  })

  it('rejects toDegrees(...) in an angle slot (its result is degrees, not radians)', () => {
    const direct = check('const r = cad.rotate(cad.box(1,1,1), toDegrees(1))')
    expect(direct.errors.some((e) => e.code === 'E_DIM_MISMATCH')).toBe(true)
    expect(direct.errors[0]?.message).toMatch(/DEGREE number.*RADIANS/)

    const viaVar = check('const d = toDegrees(1)\nconst r = cad.rotate(cad.box(1,1,1), d)')
    expect(viaVar.errors.some((e) => e.code === 'E_DIM_MISMATCH')).toBe(true)
  })

  it('accepts toRadians(...) result in an angle slot', () => {
    const res = check('const r = cad.rotate(cad.box(1,1,1), toRadians(90))')
    expect(res.errors).toEqual([])
  })

  it('bare numbers in angle slots are read as radians (style warning only, no heuristic)', () => {
    const res = check('const r = cad.rotate(cad.box(1,1,1), 1.5708)')
    expect(res.errors).toEqual([])
    expect(res.warnings.some((w) => /angle defaults to radian/i.test(w))).toBe(true)
    expect(res.warnings.some((w) => /heuristic/i.test(w))).toBe(false)
  })
})