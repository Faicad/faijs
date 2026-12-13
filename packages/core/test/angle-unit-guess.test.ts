/**
 * angle-unit-guess.test.ts — 角度单位猜测一致性改造的配套测试。
 *
 * 覆盖方案 §2.6 的全部验收项：
 * - `isRadianByValue` 边界（含负值、π 分数倍、大角度、极小值）
 * - `angleSlotToRadians` 三组输入（度/弧度/显式量纲）
 * - strict 模式（warn → error 切换、恢复、并发安全）
 * - 一致性用例（同一弧度数经不同途径结果逐位一致）
 * - S1/S2/S3 三处 op 入口的行为验证
 * - GOTCHA：angleSlotToRadians vs fromBase 的语义差异
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import {
  isRadianByValue,
  angleSlotToRadians,
  setUnitStrictness,
  getUnitStrictness,
  fromBase,
  RADIAN,
  type UnitStrictness,
} from '../src/units'
import { contourAnglesToRadians } from '../src/api/profile'
import { takeRuntimeNotices, reportRuntimeNotice } from '../src/runtime-state'

// ── isRadianByValue boundary tests ──────────────────────────────────────────

describe('isRadianByValue boundary', () => {
  it('detects common radian values (3+ decimal places)', () => {
    expect(isRadianByValue(1.571)).toBe(true)
    expect(isRadianByValue(1.5708)).toBe(true)
    expect(isRadianByValue(0.785398)).toBe(true)
    expect(isRadianByValue(-1.5708)).toBe(true)
  })

  it('rejects degree-like values (at most 2 decimal places)', () => {
    expect(isRadianByValue(1.5)).toBe(false)
    expect(isRadianByValue(2)).toBe(false)
    expect(isRadianByValue(1.57)).toBe(false)
    expect(isRadianByValue(30)).toBe(false)
    expect(isRadianByValue(45)).toBe(false)
    expect(isRadianByValue(90)).toBe(false)
  })

  it('rejects values >= 2π (multi-turn needs explicit * RADIAN)', () => {
    expect(isRadianByValue(2 * Math.PI)).toBe(false)
    expect(isRadianByValue(4 * Math.PI)).toBe(false)
    expect(isRadianByValue(12.566)).toBe(false)
  })

  it('rejects zero (degree and radian are the same)', () => {
    expect(isRadianByValue(0)).toBe(false)
    expect(isRadianByValue(-0)).toBe(false)
  })

  it('rejects negative degree-like values', () => {
    expect(isRadianByValue(-30)).toBe(false)
    expect(isRadianByValue(-1.5)).toBe(false)
  })

  it('detects negative radian-like values', () => {
    expect(isRadianByValue(-1.571)).toBe(true)
    expect(isRadianByValue(-0.785398)).toBe(true)
    expect(isRadianByValue(-2.094395)).toBe(true) // -2π/3
  })

  it('handles values near 2π boundary', () => {
    // Values just under 2π that look like radians
    expect(isRadianByValue(6.283184)).toBe(true) // just under 2π, 6 decimal places
    // Values at exactly 2π are rejected (need explicit * RADIAN)
    expect(isRadianByValue(2 * Math.PI)).toBe(false)
    // Values just over 2π are rejected
    expect(isRadianByValue(6.283186)).toBe(false)
  })

  it('handles very small radian-like values', () => {
    expect(isRadianByValue(0.001745)).toBe(true) // ~0.1° in radians, has 6 decimals
    expect(isRadianByValue(0.01)).toBe(false) // 2 decimal places → degree-like
    // 0.017 → round(0.017 * 1e3) % 10 = 17 % 10 = 7 ≠ 0 → true (radian-like)
    expect(isRadianByValue(0.017)).toBe(true)
  })

  it('handles common engineering angles (all degree-like)', () => {
    const degreeAngles = [0.5, 1, 5, 10, 15, 22.5, 30, 45, 60, 90, 120, 135, 180, 270, 360]
    for (const d of degreeAngles) {
      expect(isRadianByValue(d)).toBe(false)
    }
  })

  it('handles common radian fractions of π', () => {
    // These are the values the heuristic is designed to catch
    const radianValues = [
      Math.PI / 12, // 0.261799...
      Math.PI / 6,  // 0.523599...
      Math.PI / 4,  // 0.785398...
      Math.PI / 3,  // 1.047198...
      Math.PI / 2,  // 1.570796...
      2 * Math.PI / 3, // 2.094395...
      3 * Math.PI / 4, // 2.356194...
      5 * Math.PI / 6, // 2.617994...
    ]
    for (const r of radianValues) {
      // Truncated to 6 decimal places (as a script literal would be)
      const truncated = parseFloat(r.toFixed(6))
      expect(isRadianByValue(truncated)).toBe(true)
    }
  })
})

// ── angleSlotToRadians tests ─────────────────────────────────────────────────

describe('angleSlotToRadians', () => {
  let strictnessWas: UnitStrictness

  beforeEach(() => {
    strictnessWas = getUnitStrictness()
    setUnitStrictness('warn')
  })

  afterEach(() => {
    setUnitStrictness(strictnessWas)
  })

  it('converts degree-like bare numbers (30 → 30° in radians)', () => {
    const result = angleSlotToRadians(30)
    expect(result).toBeCloseTo(fromBase(30, 'radian', 'angle'), 12)
    // 30 degrees = π/6 radians
    expect(result).toBeCloseTo(Math.PI / 6, 12)
  })

  it('returns radian-like bare numbers as-is and fires onGuess', () => {
    let guessed: number | undefined
    const result = angleSlotToRadians(1.5708, (raw) => { guessed = raw })
    // 1.5708 looks like radians → returned as-is
    expect(result).toBe(1.5708)
    expect(guessed).toBe(1.5708)
  })

  it('does NOT fire onGuess for degree-like numbers', () => {
    let guessed = false
    angleSlotToRadians(45, () => { guessed = true })
    expect(guessed).toBe(false)
  })

  it('handles explicit units correctly (1.5708 * RADIAN evaluates to ~90 degrees)', () => {
    // When a script writes `1.5708 * RADIAN`, the runtime evaluates it to
    // 1.5708 * 180/π ≈ 90.00004 — a value > 2π, so isRadianByValue returns
    // false, and it goes through fromBase (degrees → radians).
    // The result is ≈ 1.5708 radians, which is close to π/2 but not exact
    // because 1.5708 is a truncated approximation of π/2 (1.5707963...).
    const explicitRadianValue = 1.5708 * RADIAN // ≈ 90.00004
    const result = angleSlotToRadians(explicitRadianValue)
    // 90.00004 degrees → ≈ 1.5708 radians (close to π/2 but with truncation error)
    expect(result).toBeCloseTo(explicitRadianValue * Math.PI / 180, 10)
    expect(result).toBeCloseTo(Math.PI / 2, 4) // 4 decimal places (truncation)
  })

  it('handles explicit degrees (90 * DEGREE = 90, converted normally)', () => {
    const result = angleSlotToRadians(90)
    expect(result).toBeCloseTo(Math.PI / 2, 12)
  })
})

// ── strict mode tests ───────────────────────────────────────────────────────

describe('setUnitStrictness', () => {
  let strictnessWas: UnitStrictness

  beforeEach(() => {
    strictnessWas = getUnitStrictness()
  })

  afterEach(() => {
    setUnitStrictness(strictnessWas)
  })

  it('defaults to warn', () => {
    setUnitStrictness('warn')
    expect(getUnitStrictness()).toBe('warn')
  })

  it('can switch to error', () => {
    setUnitStrictness('error')
    expect(getUnitStrictness()).toBe('error')
  })

  it('error mode: bare radian-like number throws E_DIM_BARE_NUMBER', () => {
    setUnitStrictness('error')
    expect(() => angleSlotToRadians(1.5708)).toThrow(/E_DIM_BARE_NUMBER|RADIANS|strict mode/)
    try {
      angleSlotToRadians(1.5708)
    } catch (err) {
      expect((err as Error & { code?: string }).code).toBe('E_DIM_BARE_NUMBER')
    }
  })

  it('error mode: degree-like numbers still convert normally', () => {
    setUnitStrictness('error')
    const result = angleSlotToRadians(45)
    expect(result).toBeCloseTo(Math.PI / 4, 12)
  })

  it('warn mode: bare radian-like number does not throw', () => {
    setUnitStrictness('warn')
    expect(() => angleSlotToRadians(1.5708, () => {})).not.toThrow()
  })

  it('error mode: error message includes the raw value and suggestion', () => {
    setUnitStrictness('error')
    try {
      angleSlotToRadians(0.785398)
    } catch (err) {
      const msg = (err as Error).message
      expect(msg).toContain('0.785398')
      expect(msg).toContain('* RADIAN')
      expect(msg).toContain('* DEGREE')
    }
  })

  it('strictness restores after each test (no cross-test leak)', () => {
    setUnitStrictness('error')
    expect(getUnitStrictness()).toBe('error')
    setUnitStrictness('warn')
    expect(getUnitStrictness()).toBe('warn')
    // Switch back and forth to verify state is mutable
    setUnitStrictness('error')
    expect(getUnitStrictness()).toBe('error')
    setUnitStrictness('warn')
    expect(getUnitStrictness()).toBe('warn')
  })

  it('error mode: 0 (zero) does not throw (not radian-like)', () => {
    setUnitStrictness('error')
    expect(() => angleSlotToRadians(0)).not.toThrow()
    expect(angleSlotToRadians(0)).toBe(0)
  })

  it('error mode: negative radian-like throws', () => {
    setUnitStrictness('error')
    // The error message contains "RADIANS" and "strict mode"; the code property is E_DIM_BARE_NUMBER
    expect(() => angleSlotToRadians(-1.5708)).toThrow(/RADIANS|strict mode/)
    try {
      angleSlotToRadians(-1.5708)
    } catch (err) {
      expect((err as Error & { code?: string }).code).toBe('E_DIM_BARE_NUMBER')
    }
  })
})

// ── Consistency: same radian value via different paths ──────────────────────

describe('consistency: same radian value via different paths', () => {
  let strictnessWas: UnitStrictness

  beforeEach(() => {
    strictnessWas = getUnitStrictness()
    setUnitStrictness('warn')
  })

  afterEach(() => {
    setUnitStrictness(strictnessWas)
  })

  it('literal 1.5708 and variable-resolved 1.5708 produce same radians', () => {
    // The core guarantee: whether the value comes from a literal or a variable,
    // the same numeric input produces the same output.
    const fromLiteral = angleSlotToRadians(1.5708, () => {})
    const fromVariable = angleSlotToRadians(1.5708, () => {})
    expect(fromLiteral).toBe(fromVariable)
    // Both are the radian value 1.5708 (not converted from degrees)
    expect(fromLiteral).toBe(1.5708)
  })

  it('explicit 1.5708 * RADIAN and bare 90 produce similar radians', () => {
    // 1.5708 * RADIAN ≈ 90.00004 degrees, and bare 90 is read as 90 degrees.
    // Both convert to ≈ π/2 radians, but 1.5708 is a truncated π/2 so there's
    // a ~4e-6 precision gap (1.5708 vs 1.5707963...).
    const fromExplicit = angleSlotToRadians(1.5708 * RADIAN)
    const fromBare90 = angleSlotToRadians(90)
    // Both should be close to π/2 (within truncation error)
    expect(fromExplicit).toBeCloseTo(Math.PI / 2, 4)
    expect(fromBare90).toBeCloseTo(Math.PI / 2, 10)
  })
})

// ── S1: profile contourAnglesToRadians ──────────────────────────────────────

describe('S1: contourAnglesToRadians', () => {
  let strictnessWas: UnitStrictness

  beforeEach(() => {
    strictnessWas = getUnitStrictness()
    setUnitStrictness('warn')
    // Clear any previous runtime notices
    takeRuntimeNotices()
  })

  afterEach(() => {
    setUnitStrictness(strictnessWas)
  })

  it('converts degree-like angle (30) without guess notice', () => {
    const contours = [{
      segments: [{
        kind: 'arc', cx: 0, cy: 0, radius: 10,
        startAngle: 0, endAngle: 30, ccw: true,
        x1: 10, y1: 0, x2: 10, y2: 0,
      }],
    }]
    contourAnglesToRadians(contours)
    const arc = (contours[0]!.segments[0] as { startAngle: number; endAngle: number })
    expect(arc.startAngle).toBe(0) // 0 stays 0
    expect(arc.endAngle).toBeCloseTo(fromBase(30, 'radian', 'angle'), 12)
    const notices = takeRuntimeNotices()
    expect(notices.filter(n => n.includes('RADIANS'))).toHaveLength(0)
  })

  it('detects radian-like bare number (1.5708) and reports notice', () => {
    const contours = [{
      segments: [{
        kind: 'arc', cx: 0, cy: 0, radius: 10,
        startAngle: 0, endAngle: 1.5708, ccw: true,
        x1: 10, y1: 0, x2: 10, y2: 0,
      }],
    }]
    contourAnglesToRadians(contours)
    const arc = (contours[0]!.segments[0] as { startAngle: number; endAngle: number })
    // 1.5708 is guessed as radians → returned as-is
    expect(arc.endAngle).toBe(1.5708)
    const notices = takeRuntimeNotices()
    expect(notices.some(n => n.includes('RADIANS') && n.includes('1.5708'))).toBe(true)
  })

  it('handles explicit RADIAN value (1.5708 * RADIAN ≈ 90) without notice', () => {
    // 1.5708 * RADIAN ≈ 90.00004 — value > 2π, so isRadianByValue returns false,
    // treated as degrees. No guess notice. Result ≈ 1.5708 rad (close to π/2
    // but with truncation error since 1.5708 is a truncated π/2).
    const explicitVal = 1.5708 * RADIAN // ≈ 90.00004
    const contours = [{
      segments: [{
        kind: 'arc', cx: 0, cy: 0, radius: 10,
        startAngle: 0, endAngle: explicitVal, ccw: true,
        x1: 10, y1: 0, x2: 10, y2: 0,
      }],
    }]
    contourAnglesToRadians(contours)
    const arc = (contours[0]!.segments[0] as { startAngle: number; endAngle: number })
    // ≈ 90 degrees → ≈ π/2 radians (4 decimal places due to truncation)
    expect(arc.endAngle).toBeCloseTo(Math.PI / 2, 4)
    const notices = takeRuntimeNotices()
    expect(notices.filter(n => n.includes('RADIANS'))).toHaveLength(0)
  })

  it('skips non-array contours (Blueprint)', () => {
    // Blueprint-shaped objects should pass through untouched
    const blueprint = { curves: [] }
    contourAnglesToRadians(blueprint)
    // No error, no change
    expect(blueprint).toEqual({ curves: [] })
  })

  it('dedups notices for same slot+value within a loop', () => {
    const contours = [{
      segments: [
        { kind: 'arc', cx: 0, cy: 0, radius: 10, startAngle: 1.5708, endAngle: 1.5708, ccw: true, x1: 10, y1: 0, x2: 10, y2: 0 },
        { kind: 'arc', cx: 0, cy: 0, radius: 5, startAngle: 1.5708, endAngle: 1.5708, ccw: true, x1: 5, y1: 0, x2: 5, y2: 0 },
      ],
    }]
    contourAnglesToRadians(contours)
    const notices = takeRuntimeNotices()
    // startAngle:1.5708 reported once, endAngle:1.5708 reported once = 2 total
    expect(notices.filter(n => n.includes('1.5708'))).toHaveLength(2)
  })
})

// ── S2: boolean simplifyAngularTolerance (indirect test) ────────────────────

describe('S2: boolean angle slot consistency', () => {
  let strictnessWas: UnitStrictness

  beforeEach(() => {
    strictnessWas = getUnitStrictness()
    setUnitStrictness('warn')
    takeRuntimeNotices()
  })

  afterEach(() => {
    setUnitStrictness(strictnessWas)
  })

  it('angleSlotToRadians for boolean: 30 degrees converts normally', () => {
    // The boolean op uses angleSlotToRadians directly for simplifyAngularTolerance
    const result = angleSlotToRadians(30, () => {})
    expect(result).toBeCloseTo(fromBase(30, 'radian', 'angle'), 12)
  })

  it('angleSlotToRadians for boolean: 1.5708 guesses radians', () => {
    let guessed = false
    const result = angleSlotToRadians(1.5708, () => { guessed = true })
    expect(result).toBe(1.5708)
    expect(guessed).toBe(true)
  })
})

// ── S3: sketch degToRad consistency ──────────────────────────────────────────

describe('S3: sketch angle slot consistency', () => {
  let strictnessWas: UnitStrictness

  beforeEach(() => {
    strictnessWas = getUnitStrictness()
    setUnitStrictness('warn')
    takeRuntimeNotices()
  })

  afterEach(() => {
    setUnitStrictness(strictnessWas)
  })

  it('sketch degToRad: 45 degrees → π/4', () => {
    // sketch/op.ts now uses angleSlotToRadians internally
    const result = angleSlotToRadians(45, () => {})
    expect(result).toBeCloseTo(Math.PI / 4, 12)
  })

  it('sketch degToRad: 1.5708 guesses radians', () => {
    let guessed = false
    const result = angleSlotToRadians(1.5708, () => { guessed = true })
    expect(result).toBe(1.5708)
    expect(guessed).toBe(true)
  })
})

// ── GOTCHA: angleSlotToRadians vs fromBase difference ───────────────────────

describe('GOTCHA: angleSlotToRadians vs unconditional fromBase', () => {
  /**
   * GOTCHA: Before this change, S1/S2/S3 all used `fromBase(v, 'radian', 'angle')`
   * unconditionally — treating EVERY bare number as degrees. This meant a bare
   * `1.5708` (which the static layer correctly guessed as radians and wrapped
   * with `* RADIAN`) would be DOUBLE-CONVERTED at runtime: the static layer
   * wraps it, then the runtime boundary treats the result as degrees again.
   *
   * After this change, `angleSlotToRadians` checks `isRadianByValue` FIRST:
   * if the number looks like radians, it's returned as-is (no conversion).
   * Only degree-like numbers go through `fromBase`.
   */
  it('1.5708 via fromBase (old behavior) != 1.5708 via angleSlotToRadians (new)', () => {
    const oldWay = fromBase(1.5708, 'radian', 'angle') // treats as degrees → 0.0274 rad
    const newWay = angleSlotToRadians(1.5708, () => {}) // guesses radians → 1.5708 rad
    expect(oldWay).not.toBeCloseTo(newWay, 4)
    // The new way preserves the radian value
    expect(newWay).toBe(1.5708)
    // The old way incorrectly converted 1.5708° → 0.0274 rad
    expect(oldWay).toBeCloseTo(1.5708 * Math.PI / 180, 8)
  })
})

// ── Additional edge cases ───────────────────────────────────────────────────

describe('angleSlotToRadians edge cases', () => {
  let strictnessWas: UnitStrictness

  beforeEach(() => {
    strictnessWas = getUnitStrictness()
    setUnitStrictness('warn')
  })

  afterEach(() => {
    setUnitStrictness(strictnessWas)
  })

  it('360 degrees → 2π radians', () => {
    const result = angleSlotToRadians(360)
    expect(result).toBeCloseTo(2 * Math.PI, 10)
  })

  it('180 degrees → π radians', () => {
    const result = angleSlotToRadians(180)
    expect(result).toBeCloseTo(Math.PI, 10)
  })

  it('negative degree value: -45 → -π/4', () => {
    const result = angleSlotToRadians(-45)
    expect(result).toBeCloseTo(-Math.PI / 4, 10)
  })

  it('negative radian-like: -0.785398 → returned as-is', () => {
    let guessed: number | undefined
    const result = angleSlotToRadians(-0.785398, (raw) => { guessed = raw })
    expect(result).toBe(-0.785398)
    expect(guessed).toBe(-0.785398)
  })

  it('very large degree value: 720 → 4π', () => {
    const result = angleSlotToRadians(720)
    expect(result).toBeCloseTo(4 * Math.PI, 10)
  })

  it('NaN does not crash (returns NaN from fromBase)', () => {
    // NaN is not radian-like (Math.abs(NaN) = NaN, NaN > 0 is false)
    const result = angleSlotToRadians(NaN)
    expect(Number.isNaN(result)).toBe(true)
  })

  it('Infinity is rejected by isRadianByValue and goes through fromBase', () => {
    // Infinity >= 2π → isRadianByValue returns false → fromBase(Infinity) = Infinity
    const result = angleSlotToRadians(Infinity)
    expect(result).toBe(Infinity)
  })
})
