/**
 * 2026-12-18: 旧 setUnitStrictness/getUnitStrictness 与角度猜测机制已删除；
 * 角度统一弧度后公开入口只需暴露 DEGREE/RADIAN 数值常量与脚本构造器。
 */
import { describe, expect, it } from 'vitest'
import * as main from '../src/index'
import * as sdk from '../src/sdk'
import * as envAgnostic from '../src/env-agnostic'
import { DEGREE, MM, RADIAN, SCRIPT_ANGLE_UNITS, SCRIPT_LENGTH_UNITS } from '../src/units'

describe('angle/length unit public entry', () => {
  it('main / sdk / env-agnostic expose DEGREE, RADIAN, SCRIPT_ANGLE_UNITS, SCRIPT_LENGTH_UNITS', () => {
    for (const mod of [main, sdk, envAgnostic] as Array<Record<string, unknown>>) {
      expect(mod.DEGREE).toBe(DEGREE)
      expect(mod.RADIAN).toBe(RADIAN)
      expect(mod.SCRIPT_ANGLE_UNITS).toBe(SCRIPT_ANGLE_UNITS)
      expect(mod.SCRIPT_LENGTH_UNITS).toBe(SCRIPT_LENGTH_UNITS)
    }
    expect(main.MM).toBe(MM)
  })

  it('old strictness exports are gone from public entries', () => {
    for (const mod of [main, sdk, envAgnostic] as Array<Record<string, unknown>>) {
      expect(mod.setUnitStrictness).toBeUndefined()
      expect(mod.getUnitStrictness).toBeUndefined()
    }
  })
})