/**
 * units.test.ts — the faijs unit system.
 *
 * Covers the invariants required by the unit-system design (§7 test matrix):
 * - base invariant: any ValueWithUnits.value is a base-unit number
 * - dimension mismatch throws for add/sub/as/divBy
 * - compound dimensions (AREA, VOLUME, FORCE)
 * - pow / divBy / eqZero
 * - UNIT_SCALE / UNIT_DIM / UNIT_DIMS three-table consistency
 * - angle base = radian (radian = 1, degree = π/180)
 * - toBase / fromBase are inverses
 */
import { describe, expect, it } from 'vitest'
import {
  AREA, ANGLE, BASE_UNITS, CM, FOOT, INCH, M, MASS, MICRON, MM,
  DEGREE, RADIAN, SCRIPT_ANGLE_CONVERSIONS, SCRIPT_ANGLE_UNITS, SCRIPT_LENGTH_UNITS,
  SCRIPT_UNIT_CTORS, scriptUnitCtorOf, TIME, UNIT_DIM, UNIT_DIMS, UNIT_SCALE, VOLUME,
  centimeter, degree, fromBase, gram, inch, isAngle, isLength, kilogram,
  meter, micron, mm, radian, second, specOfDim, toBase, toDegrees, toRadians, unitEquals, unitFor,
  unitScale,
} from '../src/units'

describe('base invariant', () => {
  it('any ValueWithUnits.value is a base-unit number', () => {
    expect(inch.mul(2).value).toBe(25.4 * 2) // mm is the base
    expect(meter.value).toBe(1000)
    expect(centimeter.value).toBe(10)
    expect(micron.value).toBe(0.001)
    expect(radian.value).toBe(1)
  })

  it('pure-number constants are base-unit scale factors', () => {
    expect(MM).toBe(1)
    expect(CM).toBe(10)
    expect(M).toBe(1000)
    expect(MICRON).toBe(0.001)
    expect(INCH).toBe(25.4)
    expect(FOOT).toBe(304.8)
  })
})

describe('dimension mismatch throws', () => {
  it('add of differing dimensions throws', () => {
    expect(() => meter.add(degree)).toThrow(/dimension mismatch/)
  })
  it('sub of differing dimensions throws', () => {
    expect(() => meter.sub(degree)).toThrow(/dimension mismatch/)
  })
  it('as of differing dimensions throws', () => {
    expect(() => inch.as(degree)).toThrow(/dimension mismatch/)
  })
  it('divBy of differing dimensions throws', () => {
    expect(() => inch.divBy(degree)).toThrow(/dimension mismatch/)
  })
  it('matching dimensions succeed', () => {
    expect(inch.add(inch).value).toBe(50.8)
    expect(inch.as(mm)).toBe(25.4)
    expect(meter.divBy(inch)).toBeCloseTo(1000 / 25.4, 12)
    expect(gram.mul(2).value).toBe(2)
    expect(kilogram.value).toBe(1000)
    expect(second.value).toBe(1)
  })
})

describe('dimension primitives', () => {
  it('AREA/VOLUME carry the expected exponents', () => {
    expect(unitEquals(AREA, { length: 2 })).toBe(true)
    expect(unitEquals(VOLUME, { length: 3 })).toBe(true)
    expect(unitEquals(MASS, { mass: 1 })).toBe(true)
    expect(unitEquals(ANGLE, { angle: 1 })).toBe(true)
    expect(unitEquals(TIME, { time: 1 })).toBe(true)
  })
  it('UNIT_DIM / specOfDim are consistent', () => {
    expect(unitEquals(UNIT_DIMS.mm, specOfDim('length'))).toBe(true)
    expect(unitEquals(UNIT_DIMS.degree, specOfDim('angle'))).toBe(true)
    expect(unitEquals(UNIT_DIMS.gram, specOfDim('mass'))).toBe(true)
  })
  it('isLength/isAngle predicates', () => {
    expect(isLength(mm)).toBe(true)
    expect(isLength(degree)).toBe(false)
    expect(isAngle(degree)).toBe(true)
    expect(isAngle(inch)).toBe(false)
  })
})

describe('pow / eqZero', () => {
  it('pow squares area', () => {
    const area = mm.mul(10).pow(2)
    expect(area.value).toBe(100)
    expect(unitEquals(area.spec, AREA)).toBe(true)
  })
  it('pow keeps sign for odd exponents', () => {
    expect(mm.mul(-2).pow(3).value).toBe(-8)
  })
  it('pow with non-integer exponent throws', () => {
    expect(() => meter.pow(0.5)).toThrow()
  })
  it('eqZero within default epsilon', () => {
    expect(mm.mul(1e-10).eqZero()).toBe(true)
    expect(mm.mul(1).eqZero()).toBe(false)
  })
  it('eqZero with explicit same-dimension epsilon', () => {
    expect(mm.mul(3).eqZero(mm.mul(5))).toBe(true)
    expect(mm.mul(7).eqZero(mm.mul(5))).toBe(false)
  })
})

describe('table consistency', () => {
  it('UNIT_SCALE / UNIT_DIM / UNIT_DIMS agree', () => {
    for (const name of Object.keys(UNIT_SCALE) as (keyof typeof UNIT_SCALE)[]) {
      expect(UNIT_DIM[name]).toBeDefined()
      expect(UNIT_DIMS[name]).toBeDefined()
      expect(unitEquals(UNIT_DIMS[name]!, specOfDim(UNIT_DIM[name] as never))).toBe(true)
    }
  })
  it('all 3MF unit enum values are present', () => {
    for (const u of ['micron', 'millimeter', 'centimeter', 'inch', 'foot', 'meter'] as const) {
      const key = u === 'millimeter' ? 'mm' : u === 'centimeter' ? 'cm' : u === 'meter' ? 'm' : (u as keyof typeof UNIT_SCALE)
      expect(UNIT_SCALE[key]).toBeDefined()
    }
  })
  it('radian base: RADIAN = 1, DEGREE = π/180', () => {
    expect(RADIAN).toBe(1)
    expect(DEGREE).toBeCloseTo(Math.PI / 180, 15)
  })
  it('BASE_UNITS defaults to base', () => {
    expect(BASE_UNITS).toEqual({ length: 'mm', angle: 'radian' })
    expect(unitFor('length')).toBe('mm')
    expect(unitFor('angle')).toBe('radian')
    expect(unitFor('length', { length: 'inch', angle: 'degree' })).toBe('inch')
  })
  it('unitScale returns the scale factor', () => {
    expect(unitScale('inch')).toBe(25.4)
  })
})

describe('toBase / fromBase', () => {
  it('are inverses across units', () => {
    for (const name of Object.keys(UNIT_SCALE) as (keyof typeof UNIT_SCALE)[]) {
      const dim = UNIT_DIM[name]
      const v = 123.456
      expect(fromBase(toBase(v, name as never, dim), name as never, dim)).toBeCloseTo(v, 12)
    }
  })
  it('inch conversion is symmetric', () => {
    expect(toBase(10, 'inch', 'length')).toBe(254)
    expect(fromBase(254, 'inch', 'length')).toBe(10)
  })
  it('unit/dimension mismatch throws', () => {
    expect(() => toBase(1, 'inch', 'angle')).toThrow(/expected angle/)
    expect(() => fromBase(1, 'degree', 'length')).toThrow(/expected length/)
  })
})

describe('DEGREE(x) / RADIAN(x) and explicit conversions', () => {
  it('DEGREE(x) returns radians; RADIAN(x) is identity', () => {
    expect(SCRIPT_ANGLE_UNITS.DEGREE(59)).toBeCloseTo((59 * Math.PI) / 180, 15)
    expect(SCRIPT_ANGLE_UNITS.RADIAN(2.5)).toBe(2.5)
  })

  it('legacy `x * DEGREE` / `x * RADIAN` keeps the same physical angle via valueOf', () => {
    expect(59 * (SCRIPT_ANGLE_UNITS.DEGREE as unknown as number)).toBeCloseTo(
      SCRIPT_ANGLE_UNITS.DEGREE(59), 15,
    )
    expect(1.5 * (SCRIPT_ANGLE_UNITS.RADIAN as unknown as number)).toBe(1.5)
  })

  it('rejects non-finite arguments with E_ANGLE_ARG', () => {
    expect(() => SCRIPT_ANGLE_UNITS.DEGREE(Number.NaN)).toThrow(/finite number/)
    expect(() => SCRIPT_ANGLE_UNITS.RADIAN('90' as unknown as number)).toThrow(/finite number/)
  })

  it('toDegrees / toRadians are explicit numeric conversions', () => {
    expect(toRadians(180)).toBeCloseTo(Math.PI, 15)
    expect(toDegrees(Math.PI)).toBeCloseTo(180, 15)
    expect(toDegrees(toRadians(59))).toBeCloseTo(59, 12)
  })

  it('SCRIPT_ANGLE_CONVERSIONS is the script-face registry for both directions', () => {
    expect(Object.keys(SCRIPT_ANGLE_CONVERSIONS).sort()).toEqual(['toDegrees', 'toRadians'])
    expect(SCRIPT_ANGLE_CONVERSIONS.toRadians?.(180)).toBeCloseTo(Math.PI, 12)
    expect(SCRIPT_ANGLE_CONVERSIONS.toDegrees?.(Math.PI)).toBeCloseTo(180, 12)
    expect(Object.isFrozen(SCRIPT_ANGLE_CONVERSIONS)).toBe(true)
  })
})

describe('MM(x) / INCH(x) length unit constructors', () => {
  it('returns mm-base values for every supported length unit', () => {
    expect(SCRIPT_LENGTH_UNITS.MM(10)).toBe(10)
    expect(SCRIPT_LENGTH_UNITS.CM(3 + 2)).toBe(50)
    expect(SCRIPT_LENGTH_UNITS.METER(1)).toBe(1000)
    expect(SCRIPT_LENGTH_UNITS.MICRON(2500)).toBe(2.5)
    expect(SCRIPT_LENGTH_UNITS.INCH(2)).toBeCloseTo(50.8, 12)
    expect(SCRIPT_LENGTH_UNITS.FOOT(1)).toBeCloseTo(304.8, 12)
    expect(SCRIPT_LENGTH_UNITS.YARD(1)).toBeCloseTo(914.4, 12)
  })

  it('legacy `x * MM` / `x * INCH` keeps the same value via valueOf', () => {
    expect(5 * (SCRIPT_LENGTH_UNITS.MM as unknown as number)).toBe(5)
    expect(2 * (SCRIPT_LENGTH_UNITS.INCH as unknown as number)).toBeCloseTo(50.8, 12)
  })

  it('rejects non-finite arguments with E_LENGTH_ARG (and function objects are frozen)', () => {
    expect(() => SCRIPT_LENGTH_UNITS.MM(Number.NaN)).toThrow(/finite number/)
    try {
      SCRIPT_LENGTH_UNITS.INCH('2' as unknown as number)
      throw new Error('expected throw')
    } catch (err) {
      expect((err as { code?: string }).code).toBe('E_LENGTH_ARG')
    }
    expect(Object.isFrozen(SCRIPT_LENGTH_UNITS.MM)).toBe(true)
  })

  it('SCRIPT_UNIT_CTORS / scriptUnitCtorOf share one descriptor table for length and angle', () => {
    expect(Object.keys(SCRIPT_UNIT_CTORS).sort()).toEqual([
      'CM', 'DEGREE', 'FOOT', 'INCH', 'METER', 'MICRON', 'MM', 'RADIAN', 'YARD',
    ])
    expect(scriptUnitCtorOf('INCH')).toEqual({ unitName: 'inch', dim: 'length', scale: 25.4 })
    expect(scriptUnitCtorOf('DEGREE')?.dim).toBe('angle')
    expect(scriptUnitCtorOf('GRAM')).toBeNull()
  })
})