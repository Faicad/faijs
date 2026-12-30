/**
 * Script-level default units (`cad.setUnits`) — zero-dependency leaf.
 *
 * `cad.setUnits({ length: 'inch', angle: 'degree' })` declares the script's
 * default units. Bare numbers and expressions of statically unknown dimension
 * in dimension slots are interpreted in these units; metadata extraction wraps
 * the source range with `<UNIT>(<source>)` when the default unit differs from the
 * internal base (mm / radian, since 2026-12-18). Expressions carrying an
 * explicit dimension (`MM(2)`, `DEGREE(30)`) are never re-wrapped.
 */

import { UNIT_DIM, UNIT_SCALE, type DimName, type UnitName } from '../units'

/** Dimensions configurable inside `cad.setUnits`. */
export type ScriptUnitDim = 'length' | 'angle'

/** Explicit declarations from `cad.setUnits`; absent dims keep base defaults. */
export type ScriptUnitDecls = Partial<Record<ScriptUnitDim, UnitName>>

/** Default unit used when a dimension was not declared. */
export const DEFAULT_SCRIPT_UNIT: Readonly<Record<ScriptUnitDim, UnitName>> = Object.freeze({
  length: 'mm',
  angle: 'radian',
})

/** UnitName → script unit constant name (null = base unit, no source wrap needed). */
export const UNIT_SCRIPT_CONSTANT: Readonly<Partial<Record<UnitName, string>>> = Object.freeze({
  mm: null as unknown as string, // scale 1 — no wrap needed
  cm: 'CM',
  m: 'METER',
  micron: 'MICRON',
  inch: 'INCH',
  foot: 'FOOT',
  yard: 'YARD',
  radian: null as unknown as string, // base unit — no wrap needed
  degree: 'DEGREE', // scale π/180 — wrap bare numbers as `DEGREE(<source>)`
  gram: null as unknown as string,
  kilogram: 'KILOGRAM',
  second: null as unknown as string,
})

/** Result of validating a `cad.setUnits` object (successful decls or error). */
export type ScriptUnitsValidation =
  | { ok: true; decls: ScriptUnitDecls }
  | { ok: false; code: 'E_UNITS_INVALID' | 'E_UNITS_POSITION'; message: string }

/**
 * Validate a literal `cad.setUnits({...})` object (runtime + static share this).
 * @param obj - raw argument value.
 * @returns validation result with declarations or error code.
 */
export function validateScriptUnitsObject(obj: unknown): ScriptUnitsValidation {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    return {
      ok: false,
      code: 'E_UNITS_POSITION',
      message: 'cad.setUnits(...) requires a literal object argument, e.g. cad.setUnits({ length: "inch" })',
    }
  }
  const decls: ScriptUnitDecls = {}
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (key !== 'length' && key !== 'angle') {
      return {
        ok: false,
        code: 'E_UNITS_INVALID',
        message:
          `cad.setUnits: unknown field "${key}" (allowed: length, angle)`,
      }
    }
    if (typeof value !== 'string' || !(value in UNIT_SCALE)) {
      return {
        ok: false,
        code: 'E_UNITS_INVALID',
        message:
          `cad.setUnits: unknown unit ${JSON.stringify(value)} for "${key}"`,
      }
    }
    const unit = value as UnitName
    if (UNIT_DIM[unit] !== key) {
      return {
        ok: false,
        code: 'E_UNITS_INVALID',
        message:
          `cad.setUnits: unit "${unit}" is a ${UNIT_DIM[unit]} unit, not a ${key} unit`,
      }
    }
    decls[key] = unit
  }
  return { ok: true, decls }
}

/**
 * Script constant to multiply a bare expression by for a default unit (null = identity).
 * @param unit - unit name.
 * @returns constant name, or null when no wrap is needed.
 */
export function unitWrapConstant(unit: UnitName): string | null {
  const c = UNIT_SCRIPT_CONSTANT[unit]
  return typeof c === 'string' ? c : null
}

/**
 * Human-readable default-unit summary for bare-number warnings.
 * @param decls - script unit declarations.
 * @returns effective defaults per dimension.
 */
export function describeDefaultUnits(decls: ScriptUnitDecls): Record<ScriptUnitDim, UnitName> {
  return {
    length: decls.length ?? DEFAULT_SCRIPT_UNIT.length,
    angle: decls.angle ?? DEFAULT_SCRIPT_UNIT.angle,
  }
}

export type { DimName }