/**
 * strictness-public-entry.test.ts — 公开入口守卫：角度量纲严格模式必须可从外部调用。
 *
 * 背景：api-contract §15.5 把 `setUnitStrictness('warn'|'error')` 声明为公开 API
 * （面向库作者 / CI 强制显式角度量纲），但此前它只存在于 `src/units.ts`，
 * 主入口 / sdk / env-agnostic 都没有导出 —— 文档声明的外部能力实际不可达。
 * 本测试锁定三个宿主入口与 SDK 的导出，并验证严格模式经公开入口确实生效。
 */
import { describe, expect, it, afterEach } from 'vitest'
import * as mainEntry from '../src/index'
import * as sdkEntry from '../src/sdk'
import * as envAgnostic from '../src/env-agnostic'
// 内部真源仅用于断言公开 setter 确实影响了行为，不作为被测 API。
import { angleSlotToRadians } from '../src/units'

const STRICTNESS_EXPORTS = ['setUnitStrictness', 'getUnitStrictness'] as const
const strictnessWas = mainEntry.getUnitStrictness()

afterEach(() => {
  // 避免污染同进程其它测试（恢复进入本文件时的原值）。
  mainEntry.setUnitStrictness(strictnessWas)
})

describe('角度量纲严格模式的公开入口（api-contract §15.5）', () => {
  it('主入口 / SDK / env-agnostic 都导出 setUnitStrictness + getUnitStrictness', () => {
    for (const [label, mod] of [
      ['main', mainEntry],
      ['sdk', sdkEntry],
      ['env-agnostic', envAgnostic],
    ] as const) {
      for (const name of STRICTNESS_EXPORTS) {
        expect(typeof (mod as Record<string, unknown>)[name],
          `${label} entry must export ${name}`).toBe('function')
      }
    }
  })

  it('经公开入口切换严格模式可往返，且 error 模式拒绝裸弧度数字', () => {
    mainEntry.setUnitStrictness('error')
    expect(mainEntry.getUnitStrictness()).toBe('error')
    // E_DIM_BARE_NUMBER 挂在 err.code 上，message 只含说明文本（与 angle-unit-guess.test.ts 同口径）。
    try {
      angleSlotToRadians(1.5708)
      throw new Error('expected strict mode to throw')
    } catch (err) {
      expect((err as Error & { code?: string }).code).toBe('E_DIM_BARE_NUMBER')
    }
    // 度制裸数字不受影响（45° → π/4）。
    expect(angleSlotToRadians(45)).toBeCloseTo(Math.PI / 4, 12)

    mainEntry.setUnitStrictness('warn')
    expect(mainEntry.getUnitStrictness()).toBe('warn')
    expect(() => angleSlotToRadians(1.5708)).not.toThrow()
  })
})
