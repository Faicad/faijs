/**
 * faijs unit system — the single source of truth for dimensions and units.
 *
 * Every dimensioned value in faijs is stored in the **base unit** of its
 * dimension, and units are pure scale factors relative to that base. This
 * module is a zero-dependency leaf: it must not import `lang/`, any op
 * registry, `occt-kernel/*` or `smlib-kernel/*`, because it feeds the
 * serialization pipeline (codegen), platform-neutral imports, and static
 * dimension checks without dragging in a WASM chain.
 *
 * Base units:
 *   length: mm | angle: radian | mass: gram | temperature: kelvin
 *   time: second | current: ampere
 *
 * 2026-12-18: 角度基准单位从 degree 改为 radian（与 JS Math / OCCT 统一）。
 * `DEGREE` 单位常量因此变为 `π/180`（1° 对应的弧度数），`RADIAN` 为 `1`。
 *
 * `ValueWithUnits.value` is ALWAYS the base-unit numeric value. There is no
 * "this value remembers it is inches" — conversion happens only at construction
 * (`inch.mul(2)`) and extraction (`.as(mm)`), which mirrors Onshape's design
 * but with faijs's own base table (NOT Onshape's meter/radian — do not copy
 * those numeric values).
 */

/** Base dimensions of the system. Higher powers are built by exponents. */
export type BaseDimension =
  | 'length'
  | 'angle'
  | 'mass'
  | 'temperature'
  | 'time'
  | 'current'

/** A dim name is any base dimension. */
export type DimName = BaseDimension

/**
 * A dimension declaration for a single parameter.
 *
 * `'plain'` means the parameter is a pure number with no physical dimension
 * (e.g. `segments: 64`, `degree: 3`, `ccw: true`). It is a **legal, explicit
 * declaration** — not an exemption — so that `paramDims` can exhaustively
 * cover every numeric parameter without a second escape hatch (design doc
 * §3.1, user裁定 2026-10-10).
 */
export type DimDecl = DimName | 'plain'

/**
 * A recursive dimension specification for structured (nested) values.
 *
 * Serialization (`lang/codegen`'s `UnitSerializeOptions.spec`) uses it to
 * describe the dimension of the numbers inside nested arrays/objects — e.g.
 * `cad.createSketch`'s `shapes[]` / `constraints[]`, where each element's fields
 * carry different dimensions and are selected by a `kind` discriminator.
 *
 * - `dim`    — a number of this dimension is emitted as `n * UNIT`;
 * - `array`  — each element carries `item`;
 * - `object` — each field carries its own spec; unlisted fields stay bare;
 * - `tagged` — dispatch on a string discriminator field (`key`, e.g. `kind`)
 *              to `cases`; an unknown value leaves the value bare.
 */
export type DimSpec =
  | { kind: 'dim'; dim: DimDecl }
  | { kind: 'plain' }
  | { kind: 'array'; item: DimSpec }
  | { kind: 'object'; fields: Record<string, DimSpec> }
  | { kind: 'tagged'; key: string; cases: Record<string, DimSpec> }

/**
 * A unit name. `micron/mm/cm/m/inch/foot/meter` are the six legal values of
 * the 3MF `<model unit>` enum and must all be present in `UNIT_SCALE`.
 */
export type UnitName =
  | 'mm' | 'cm' | 'm' | 'micron' | 'inch' | 'foot' | 'yard'
  | 'degree' | 'radian' | 'gram' | 'kilogram' | 'second'

/**
 * A dimension = a sparse map of base dimension → exponent (absent ⇒ 0).
 * Implemented as a frozen plain object.
 */
export type UnitSpec = Readonly<Partial<Record<BaseDimension, number>>>

/**
 * True when two specs have identical exponents for every base dimension.
 * @param a - first spec.
 * @param b - second spec.
 * @returns `true` if every base-dimension exponent matches.
 */
export function unitEquals(a: UnitSpec, b: UnitSpec): boolean {
  for (const dim of ALL_DIMS) {
    const ea = a[dim] ?? 0
    const eb = b[dim] ?? 0
    if (ea !== eb) return false
  }
  return true
}

/** All base dimensions, in a stable order. */
const ALL_DIMS: readonly BaseDimension[] = [
  'length', 'angle', 'mass', 'temperature', 'time', 'current',
]

/** Dimension spec for length (length^1). */
export const LENGTH: UnitSpec = Object.freeze({ length: 1 })
/** Dimension spec for area (length^2). */
export const AREA: UnitSpec = Object.freeze({ length: 2 })
/** Dimension spec for volume (length^3). */
export const VOLUME: UnitSpec = Object.freeze({ length: 3 })
/** Dimension spec for angle (angle^1). */
export const ANGLE: UnitSpec = Object.freeze({ angle: 1 })
/** Dimension spec for mass (mass^1). */
export const MASS: UnitSpec = Object.freeze({ mass: 1 })
/** Dimension spec for temperature (temperature^1). */
export const TEMPERATURE: UnitSpec = Object.freeze({ temperature: 1 })
/** Dimension spec for time (time^1). */
export const TIME: UnitSpec = Object.freeze({ time: 1 })
/** Dimension spec for electric current (current^1). */
export const CURRENT: UnitSpec = Object.freeze({ current: 1 })

/**
 * The dimension spec of a named base dimension.
 * @param dim - a base dimension name.
 * @returns the corresponding `UnitSpec`.
 */
export function specOfDim(dim: DimName): UnitSpec {
  switch (dim) {
    case 'length': return LENGTH
    case 'angle': return ANGLE
    case 'mass': return MASS
    case 'temperature': return TEMPERATURE
    case 'time': return TIME
    case 'current': return CURRENT
  }
}

/**
 * A value carrying an immutable dimension. All arithmetic is method-style —
 * there is no operator overloading in TS. `value` is always expressed in the
 * base unit of its dimension.
 */
export class ValueWithUnits {
  /** The numeric magnitude, always expressed in the base unit of the dimension. */
  readonly value: number
  /** The dimension spec (which base dimensions are present and with what exponent). */
  readonly spec: UnitSpec

  constructor(value: number, spec: UnitSpec) {
    this.value = value
    this.spec = issueFrozen(spec)
  }

  /**
   * Add another value; both must share the same dimension.
   * @param rhs - the value to add (must have the same dimension).
   * @returns a new `ValueWithUnits` whose value is `this.value + rhs.value`.
   */
  add(rhs: ValueWithUnits): ValueWithUnits {
    requireSameDim(this, rhs, 'add')
    return new ValueWithUnits(this.value + rhs.value, this.spec)
  }

  /**
   * Subtract another value; both must share the same dimension.
   * @param rhs - the value to subtract (must have the same dimension).
   * @returns a new `ValueWithUnits` whose value is `this.value - rhs.value`.
   */
  sub(rhs: ValueWithUnits): ValueWithUnits {
    requireSameDim(this, rhs, 'sub')
    return new ValueWithUnits(this.value - rhs.value, this.spec)
  }

  /**
   * Negate.
   * @returns a new `ValueWithUnits` with the negated magnitude.
   */
  neg(): ValueWithUnits {
    return new ValueWithUnits(-this.value, this.spec)
  }

  /**
   * Scale by a dimensionless number.
   * @param n - a dimensionless scalar.
   * @returns a new `ValueWithUnits` with the scaled magnitude.
   */
  mul(n: number): ValueWithUnits {
    return new ValueWithUnits(this.value * n, this.spec)
  }

  /**
   * Divide by a dimensionless number.
   * @param n - a dimensionless scalar.
   * @returns a new `ValueWithUnits` with the divided magnitude.
   */
  div(n: number): ValueWithUnits {
    return new ValueWithUnits(this.value / n, this.spec)
  }

  /**
   * The ratio to another value of the same dimension (dimensionless result).
   * @param rhs - the divisor (must have the same dimension).
   * @returns the dimensionless ratio `this.value / rhs.value`.
   */
  divBy(rhs: ValueWithUnits): number {
    requireSameDim(this, rhs, 'divBy')
    return this.value / rhs.value
  }

  /**
   * Raise to an integer power; each exponent times n must stay an integer.
   * @param n - the integer power.
   * @returns a new `ValueWithUnits` with exponents multiplied by `n`.
   */
  pow(n: number): ValueWithUnits {
    if (!Number.isInteger(n)) {
      throw dimensionalError('pow exponent must be an integer', this)
    }
    const out: Record<BaseDimension, number> = { length: 0, angle: 0, mass: 0, temperature: 0, time: 0, current: 0 }
    for (const dim of ALL_DIMS) {
      const e = this.spec[dim] ?? 0
      const ne = e * n
      if (!Number.isInteger(ne)) {
        throw new Error(
          `[units] pow(${n}) would produce a non-integer exponent ${ne} for dimension ${dim}`,
        )
      }
      out[dim] = ne
    }
    return new ValueWithUnits(this.value ** n, normalizeSpec(out))
  }

  /**
   * Extract the numeric magnitude expressed in another unit (dimension must match).
   * @param unit - a `ValueWithUnits` representing 1 of the target unit.
   * @returns the magnitude in that unit.
   */
  as(unit: ValueWithUnits): number {
    requireSameDim(this, unit, 'as')
    return this.value / unit.value
  }

  /**
   * True when the magnitude is ~0 (within an optional same-dimension epsilon).
   * @param eps - optional same-dimension epsilon; defaults to 1e-9 base units.
   * @returns `true` when `|value| <= eps`.
   */
  eqZero(eps?: ValueWithUnits): boolean {
    if (eps === undefined) {
      // Default epsilon is one atomic stride of the base unit.
      return Math.abs(this.value) <= 1e-9
    }
    requireSameDim(this, eps, 'eqZero')
    return Math.abs(this.value) <= Math.abs(eps.value)
  }
}

/** Builder for an error that carries both dimensions of a mismatch. */
function dimensionalError(action: string, a: ValueWithUnits, b?: ValueWithUnits): Error {
  const extras = b === undefined ? '' : ` vs {${describeSpec(b.spec)}}`
  return new Error(
    `[units] dimension mismatch in \`${action}\`: {${describeSpec(a.spec)}}${extras}`,
  )
}

function requireSameDim(a: ValueWithUnits, b: ValueWithUnits, action: string): void {
  if (!unitEquals(a.spec, b.spec)) throw dimensionalError(action, a, b)
}

function describeSpec(spec: UnitSpec): string {
  const parts = ALL_DIMS.filter((d) => (spec[d] ?? 0) !== 0)
    .map((d) => `${d}^${spec[d]}`)
  return parts.length ? parts.join('·') : 'dimensionless'
}

/** Freeze a spec; never expose a mutable spec to callers. */
function issueFrozen(spec: UnitSpec): UnitSpec {
  return Object.freeze({ ...spec })
}

function normalizeSpec(spec: Record<BaseDimension, number>): UnitSpec {
  return Object.freeze({ ...spec })
}

// ── Single-source-of-truth tables ──────────────────────────────────────────
// `UNIT_SCALE` + `UNIT_DIM` are the only data. `UNIT_DIMS`, the typed
// constants, the pure-number constants and everything else derive from them.

/**
 * Unit name → base-unit scale factor. `length`: 1 mm; `angle`: 1 radian;
 * `mass`: 1 gram; `time`: 1 second.
 */
export const UNIT_SCALE: Readonly<Record<UnitName, number>> = Object.freeze({
  // length (base = mm)
  mm: 1,
  cm: 10,
  m: 1000,
  micron: 0.001,
  inch: 25.4,
  foot: 304.8,
  yard: 914.4,
  // angle (base = radian)
  degree: Math.PI / 180,
  radian: 1,
  // mass (base = gram)
  gram: 1,
  kilogram: 1000,
  // time (base = second)
  second: 1,
})

/** Unit name → the dimension it measures. */
export const UNIT_DIM: Readonly<Record<UnitName, DimName>> = Object.freeze({
  mm: 'length', cm: 'length', m: 'length', micron: 'length',
  inch: 'length', foot: 'length', yard: 'length',
  degree: 'angle', radian: 'angle',
  gram: 'mass', kilogram: 'mass',
  second: 'time',
})

/** Derived: unit name → UnitSpec. */
export const UNIT_DIMS: Readonly<Record<UnitName, UnitSpec>> = Object.freeze(
  (Object.keys(UNIT_SCALE) as UnitName[]).reduce((acc, name) => {
    acc[name] = specOfDim(UNIT_DIM[name])
    return acc
  }, {} as Record<UnitName, UnitSpec>),
)

// ── Script-side unit constants (D7) ──────────────────────────────────────────
// These are the bare-number constants available in .faijs scripts.
// `cm` and `meter` are script-friendly aliases for UNIT_SCALE keys `cm` and `m`.
// The value is the base-unit scale factor (= UNIT_SCALE[name] for most, except
// `meter` which maps to `m`).

/**
 * Script-side unit constant names → their numeric values (base-unit scale).
 * These are registered as global read-only constants in the script runtime.
 * All names are UPPERCASE to avoid collisions with user variable names
 * (e.g. `cm` as center-of-mass would clash with `cm` as centimeter).
 * `10 * INCH` in a script evaluates to `10 * 25.4 === 254` (plain JS multiply).
 */
export const SCRIPT_UNIT_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
  MM: 1,
  CM: 10,
  METER: 1000,
  MICRON: 0.001,
  INCH: 25.4,
  FOOT: 304.8,
  YARD: 914.4,
  DEGREE: Math.PI / 180,
  RADIAN: 1,
  GRAM: 1,
  KILOGRAM: 1000,
  SECOND: 1,
})

/**
 * Mapping from script-side unit constant names (UPPERCASE) to the internal
 * `UnitName` (lowercase, used by UNIT_SCALE/UNIT_DIM for format-level units).
 * Used by the dimension checker to resolve a script constant to its dimension.
 */
export const SCRIPT_UNIT_TO_NAME: Readonly<Record<string, UnitName>> = Object.freeze({
  MM: 'mm', CM: 'cm', METER: 'm', MICRON: 'micron',
  INCH: 'inch', FOOT: 'foot', YARD: 'yard',
  DEGREE: 'degree', RADIAN: 'radian',
  GRAM: 'gram', KILOGRAM: 'kilogram',
  SECOND: 'second',
})

/** The set of script-side unit constant names (for fast membership tests). */
export const SCRIPT_UNIT_NAMES: ReadonlySet<string> = new Set(Object.keys(SCRIPT_UNIT_CONSTANTS))

// ── Typed constants (ValueWithUnits) ────────────────────────────────────────

/** 1 mm — the base length unit. */
export const mm = new ValueWithUnits(1, LENGTH)
/** 1 cm = 10 mm. */
export const centimeter = new ValueWithUnits(10, LENGTH)
/** 1 m = 1000 mm. */
export const meter = new ValueWithUnits(1000, LENGTH)
/** 1 micron = 0.001 mm (one of the 3MF unit enum values). */
export const micron = new ValueWithUnits(0.001, LENGTH)
/** 1 inch = 25.4 mm. */
export const inch = new ValueWithUnits(25.4, LENGTH)
/** 1 foot = 304.8 mm. */
export const foot = new ValueWithUnits(304.8, LENGTH)
/** 1 yard = 914.4 mm. */
export const yard = new ValueWithUnits(914.4, LENGTH)

/** 1 degree = π/180 radians (angle base is radian). */
export const degree = new ValueWithUnits(Math.PI / 180, ANGLE)
/** The base angle unit — 1 radian. */
export const radian = new ValueWithUnits(1, ANGLE)

/** 1 gram (base mass unit). */
export const gram = new ValueWithUnits(1, MASS)
/** 1 kilogram = 1000 gram. */
export const kilogram = new ValueWithUnits(1000, MASS)
/** 1 second (base time unit). */
export const second = new ValueWithUnits(1, TIME)

// ── Pure-number constants (number) = base-unit scale ────────────────────────
// TS library code that calls geometric ops directly uses these bare numbers
// (D4): `const L = 10 * INCH; cad.box({ size: [L, 20 * MM, 30 * MM] })`.

/** 1 (mm). */
export const MM = 1
/** 10 (mm). */
export const CM = 10
/** 1000 (mm). */
export const M = 1000
/** 0.001 (mm). */
export const MICRON = 0.001
/** 25.4 (mm). */
export const INCH = 25.4
/** 304.8 (mm). */
export const FOOT = 304.8
/** 914.4 (mm). */
export const YARD = 914.4
/** π/180 (radian). */
export const DEGREE = Math.PI / 180
/** 1 (radian). */
export const RADIAN = 1

/** Degrees → radians scale factor (single source of truth). */
export const DEG_TO_RAD = Math.PI / 180
/** Radians → degrees scale factor (single source of truth). */
export const RAD_TO_DEG = 180 / Math.PI

// ── System display unit ─────────────────────────────────────────────────────

/**
 * The system display unit context, owned by the host (never a module-level
 * global). Defaults to the base units.
 */
export interface UnitContext {
  length: UnitName
  angle: UnitName
}

/** Base display units (mm / radian). */
export const BASE_UNITS: UnitContext = Object.freeze({ length: 'mm', angle: 'radian' })

/**
 * The display unit for a dimension within a context. Only `length` and
 * `angle` are host-settable; all other dimensions fall back to their base unit.
 * @param dim - the dimension to look up.
 * @param ctx - the system unit context; defaults to base units.
 * @returns the unit name.
 */
export function unitFor(dim: DimName, ctx?: UnitContext): UnitName {
  if (dim === 'length' || dim === 'angle') {
    return (ctx ?? BASE_UNITS)[dim]
  }
  // mass / temperature / time / current have no display override → their base.
  switch (dim) {
    case 'mass': return 'gram'
    case 'temperature': return 'kelvin' as UnitName
    case 'time': return 'second'
    case 'current': return 'ampere' as UnitName
    default: return 'mm'
  }
}

/**
 * Scale factor of a unit name relative to the base unit.
 * @param name - the unit name.
 * @returns the scale factor (e.g. `inch` → `25.4`).
 */
export function unitScale(name: UnitName): number {
  return UNIT_SCALE[name]
}

/**
 * Convert a value given in a display unit to the base-unit value.
 * @param n - the value in `unitName`.
 * @param unitName - the source unit.
 * @param dimensionName - the dimension (for validation).
 * @returns the base-unit (mm/degree/...) value.
 */
export function toBase(n: number, unitName: UnitName, dimensionName: DimName): number {
  requireDim(unitName, dimensionName)
  return n * UNIT_SCALE[unitName]
}

/**
 * Convert a base-unit value into a display unit.
 * @param base - the base-unit (mm/degree/...) value.
 * @param unitName - the target unit.
 * @param dimensionName - the dimension (for validation).
 * @returns the value expressed in `unitName`.
 */
export function fromBase(base: number, unitName: UnitName, dimensionName: DimName): number {
  requireDim(unitName, dimensionName)
  return base / UNIT_SCALE[unitName]
}

/** Throw when a unit is not a member of a dimension. */
function requireDim(unitName: UnitName, dimensionName: DimName): void {
  if (UNIT_DIM[unitName] !== dimensionName) {
    throw new Error(`[units] unit '${unitName}' is ${UNIT_DIM[unitName]}; expected ${dimensionName}`)
  }
}

/**
 * True when the value has dimension length.
 * @param v - the value to check.
 * @returns `true` if `v.spec` equals `LENGTH`.
 */
export function isLength(v: ValueWithUnits): boolean {
  return unitEquals(v.spec, LENGTH)
}

/**
 * True when the value has dimension angle.
 * @param v - the value to check.
 * @returns `true` if `v.spec` equals `ANGLE`.
 */
export function isAngle(v: ValueWithUnits): boolean {
  return unitEquals(v.spec, ANGLE)
}


// ── 脚本面角度构造器（DEGREE(x) / RADIAN(x)）与显式换算 ─────────────────────
//
// 2026-12-18: 角度基准单位是**弧度**，与 JS Math / OCCT 一致。
// - `DEGREE(x)` 返回 x * π/180 的弧度数值；
// - `RADIAN(x)` 返回 x 的弧度数值；
// - 二者同时是可强制转换为旧数值常量的函数对象（valueOf → π/180 / 1），
//   保证兼容写法 `59 * DEGREE`、`x * RADIAN` 的物理角度不变（@deprecated，推荐 `DEGREE(x)` / `RADIAN(x)`）。
// - `toDegrees(rad)` / `toRadians(deg)` 是纯数值换算函数：
//   `toRadians` 的产物是弧度，可直接进角度槽；`toDegrees` 的产物是度，仅用于显示/输出。
//
// 写法对照（避免把 `x * DEGREE` 误当成度→弧度的唯一形式，或把裸数字当度）：
//   const a = DEGREE(90)        // ✅ 标准调用形式：90 度 → 1.5707963267948966（弧度）
//   const b = 90 * DEGREE       // ⚠ 兼容旧写法（@deprecated）：DEGREE.valueOf() === π/180，结果同为 1.5707963267948966
//   const c = Math.PI / 2       // ✅ 直接写弧度（角度槽默认单位是弧度）
// 长度常量同理：`MM(5)` 标准调用形式；`5 * MM` 为兼容旧写法（valueOf() === 1）。

/**
 * 可在表达式中当旧数值常量使用的脚本角度构造器。
 * @deprecated `x * DEGREE` / `x * RADIAN` 仅为兼容保留，请改写成 `DEGREE(x)` / `RADIAN(x)`。
 */
export interface ScriptAngleUnit {
  /** 按指定单位构造弧度值。 */
  (value: number): number
  /**
   * 兼容旧写法 `x * DEGREE` / `x * RADIAN` 的数值因子（弧度/单位）。
   * @deprecated 请改用 `DEGREE(x)` / `RADIAN(x)` 调用形式。
   */
  valueOf(): number
}

/** 校验角度构造器入参：必须是有限 number。 */
function requireFiniteAngleArg(value: unknown, name: 'DEGREE' | 'RADIAN'): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const err = new Error(
      `[faijs] ${name}(x) requires a finite number, got ${String(value)}`,
    ) as Error & { code?: string }
    err.code = 'E_ANGLE_ARG'
    throw err
  }
  return value
}

/** 构造一个可调用且带旧数值语义的角度单位函数。 */
function makeAngleUnit(name: 'DEGREE' | 'RADIAN', scale: number): ScriptAngleUnit {
  const fn = ((value: unknown): number => requireFiniteAngleArg(value, name) * scale) as ScriptAngleUnit
  Object.defineProperty(fn, 'valueOf', { value: () => scale })
  return Object.freeze(fn)
}

/** 脚本面角度构造器：`DEGREE(x)` / `RADIAN(x)`。 */
export const SCRIPT_ANGLE_UNITS: Readonly<Record<'DEGREE' | 'RADIAN', ScriptAngleUnit>> = Object.freeze({
  DEGREE: makeAngleUnit('DEGREE', DEG_TO_RAD),
  RADIAN: makeAngleUnit('RADIAN', 1),
})

// ── 脚本面长度构造器（MM(x) / INCH(x) / …，2026-12-30）────────────────────
//
// 与角度 `DEGREE(x)` 同构：调用形式是标准写法，返回基准 mm 数值；函数对象
// 的 `valueOf()` 返回相对 mm 的缩放因子，兼容旧写法 `10 * MM`（@deprecated）。

/** 可在表达式中当旧数值常量使用的脚本长度单位构造器。 */
export interface ScriptLengthUnit {
  /** 按指定长度单位构造 mm 基准数值。 */
  (value: number): number
  /**
   * 兼容旧写法 `x * MM` / `x * INCH` 的数值因子（mm / 单位）。
   * @deprecated 请改用 `MM(x)` / `INCH(x)` 调用形式。
   */
  valueOf(): number
}

/** 长度单位构造器名称。 */
export type ScriptLengthUnitName = 'MM' | 'CM' | 'METER' | 'MICRON' | 'INCH' | 'FOOT' | 'YARD'

/** 校验长度构造器入参：必须是有限 number。 */
function requireFiniteLengthArg(value: unknown, name: ScriptLengthUnitName): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const err = new Error(
      `[faijs] ${name}(x) requires a finite number, got ${String(value)}`,
    ) as Error & { code?: string }
    err.code = 'E_LENGTH_ARG'
    throw err
  }
  return value
}

/** 构造一个可调用且带旧数值语义的长度单位函数。 */
function makeLengthUnit(name: ScriptLengthUnitName, scale: number): ScriptLengthUnit {
  const fn = ((value: unknown): number => requireFiniteLengthArg(value, name) * scale) as ScriptLengthUnit
  Object.defineProperty(fn, 'valueOf', { value: () => scale })
  return Object.freeze(fn)
}

/** 脚本面长度构造器：`MM(x)` / `CM(x)` / `METER(x)` / `MICRON(x)` / `INCH(x)` / `FOOT(x)` / `YARD(x)`。 */
export const SCRIPT_LENGTH_UNITS: Readonly<Record<ScriptLengthUnitName, ScriptLengthUnit>> = Object.freeze({
  MM: makeLengthUnit('MM', UNIT_SCALE.mm),
  CM: makeLengthUnit('CM', UNIT_SCALE.cm),
  METER: makeLengthUnit('METER', UNIT_SCALE.m),
  MICRON: makeLengthUnit('MICRON', UNIT_SCALE.micron),
  INCH: makeLengthUnit('INCH', UNIT_SCALE.inch),
  FOOT: makeLengthUnit('FOOT', UNIT_SCALE.foot),
  YARD: makeLengthUnit('YARD', UNIT_SCALE.yard),
})

/** 脚本单位构造器描述（长度 + 角度；静态层共用单表）。 */
export interface ScriptUnitCtorDescriptor {
  /** 内部单位名（UNIT_SCALE / UNIT_DIM 的键）。 */
  unitName: UnitName
  /** 所属量纲。 */
  dim: DimName
  /** 相对基准单位的缩放因子。 */
  scale: number
}

/** 可调用脚本单位构造器名 → 描述。 */
export const SCRIPT_UNIT_CTORS: Readonly<Record<string, ScriptUnitCtorDescriptor>> = Object.freeze({
  MM: { unitName: 'mm', dim: 'length', scale: UNIT_SCALE.mm },
  CM: { unitName: 'cm', dim: 'length', scale: UNIT_SCALE.cm },
  METER: { unitName: 'm', dim: 'length', scale: UNIT_SCALE.m },
  MICRON: { unitName: 'micron', dim: 'length', scale: UNIT_SCALE.micron },
  INCH: { unitName: 'inch', dim: 'length', scale: UNIT_SCALE.inch },
  FOOT: { unitName: 'foot', dim: 'length', scale: UNIT_SCALE.foot },
  YARD: { unitName: 'yard', dim: 'length', scale: UNIT_SCALE.yard },
  DEGREE: { unitName: 'degree', dim: 'angle', scale: UNIT_SCALE.degree },
  RADIAN: { unitName: 'radian', dim: 'angle', scale: UNIT_SCALE.radian },
})

/**
 * 查询脚本全局名是否为可调用单位构造器，返回其单位描述。
 * @param name - 脚本里的全局标识符名。
 * @returns 描述；不是可调用单位构造器时为 `null`。
 */
export function scriptUnitCtorOf(name: string): ScriptUnitCtorDescriptor | null {
  return Object.prototype.hasOwnProperty.call(SCRIPT_UNIT_CTORS, name)
    ? SCRIPT_UNIT_CTORS[name]!
    : null
}

/**
 * 实际注册到 `globalThis` 的脚本单位全局表：
 * 长度与角度单位是带 `valueOf()` 的可调用构造器（`MM(10)` / `DEGREE(30)`），
 * 其余量纲的脚本常量仍为 number。
 */
export const SCRIPT_UNIT_GLOBALS: Readonly<Record<string, number | ScriptAngleUnit | ScriptLengthUnit>> = Object.freeze({
  ...SCRIPT_UNIT_CONSTANTS,
  ...SCRIPT_ANGLE_UNITS,
  ...SCRIPT_LENGTH_UNITS,
})

/**
 * 弧度 → 度。**入参必须是弧度**。
 *
 * 用途：显示、日志、对外输出结果。返回值是度数值，不能直接填进角度槽
 * （角度槽基准是弧度）；`toDegrees(...)` 入角度槽会被静态层拒绝/提示。
 *
 * @param radians - 以弧度为单位的数值。
 * @returns 同一物理角度，以度为单位的数值。
 */
export function toDegrees(radians: number): number {
  return radians * RAD_TO_DEG
}

/**
 * 度 → 弧度。**入参必须是度**。
 *
 * 返回弧度数值，可直接进角度槽（角度槽基准是弧度），也可喂给 `Math.sin/cos/tan`。
 *
 * @param degrees - 以度为单位的数值。
 * @returns 同一物理角度，以弧度为单位的数值。
 */
export function toRadians(degrees: number): number {
  return degrees * DEG_TO_RAD
}

/**
 * 脚本面角度换算函数注册表。
 *
 * runtime 构造时把这里的每一项挂到 `globalThis`，供 VM 后端（`new Function` 解析
 * 自由标识符）与解释器后端（`S4_SAFE_GLOBALS` 成员读 `globalThis`）共用同一实现。
 */
export const SCRIPT_ANGLE_CONVERSIONS: Readonly<Record<string, (n: number) => number>> = Object.freeze({
  toDegrees,
  toRadians,
})

// ── 对象字段角度双输入 resolver（2026-12-20）────────────────────────────────
//
// 公开对象角度字段规则：
// - 度输入字段 `<base>Deg`（snake_case：`<base>_deg`），值为度；
// - 弧度输入字段 `<base>Rad`（snake_case：`<base>_rad`），值为弧度；
// - 二者互斥：同时填写报 `E_ANGLE_UNIT_CONFLICT`，必填项都未填报 `E_ANGLE_MISSING`；
// - 旧裸名 `<base>` 已删除，传入时报 `E_ANGLE_LEGACY_FIELD`（显式失败，不做默认度兜底）；
// - 返回值统一为弧度。

/** 角度字段命名风格：camelCase（angleDeg/angleRad）或 snake_case（pressure_angle_deg/_rad）。 */
export type AnglePairStyle = 'camel' | 'snake'

/**
 * 角度双输入互斥联合类型（在 TS 编译期落实 `resolveAnglePair` 的 `E_ANGLE_UNIT_CONFLICT`）。
 *
 * `<Base>Deg`（度）与 `<Base>Rad`（弧度）至多提供一个；同时填写即报类型错误，
 * 与运行期「双填互斥、显式 `undefined` 视为未提供」的语义一致。
 *
 * @example
 * type Params = AnglePair<'angle', { width: number; height: number }>
 * const okDeg: Params = { width: 10, height: 4, angleDeg: 45 }
 * const okRad: Params = { width: 10, height: 4, angleRad: Math.PI / 4 }
 * // const bad: Params = { width: 10, height: 4, angleDeg: 45, angleRad: Math.PI / 4 } // TS error
 */
export type AnglePair<Base extends string, Extra extends object = object> = Extra &
  (
    | ({ [K in `${Base}Deg`]?: number } & { [K in `${Base}Rad`]?: never })
    | ({ [K in `${Base}Rad`]?: number } & { [K in `${Base}Deg`]?: never })
  )

/**
 * 多组角度双输入互斥联合：每个 `<Base>` 的 `<Base>Deg` / `<Base>Rad` 各自互斥，
 * 各组之间独立（如 `minDeg` + `maxRad` 合法，`minDeg` + `minRad` 非法）。
 *
 * @example
 * type Joint = AnglePairs<['min', 'max'], { type: 'revolute' }>
 * const ok: Joint = { type: 'revolute', minDeg: -90, maxRad: Math.PI }
 * // const bad: Joint = { type: 'revolute', minDeg: -90, minRad: -1 } // TS error
 */
export type AnglePairs<Bases extends readonly string[], Extra extends object = object> =
  Bases extends readonly [infer Head extends string, ...infer Tail extends readonly string[]]
    ? AnglePair<Head, Extra> & AnglePairs<Tail>
    : Extra

/** {@link resolveAnglePair} 选项。 */
export interface ResolveAnglePairOptions {
  /** 是否必填（deg/rad 都缺时报错）。默认 false。 */
  required?: boolean
  /** 缺省度值（内部按度乘 π/180 转弧度）。 */
  defaultDeg?: number
  /** 缺省弧度值。 */
  defaultRad?: number
  /** 字段命名风格，默认 camel。 */
  style?: AnglePairStyle
  /** 用于错误消息的上下文标签（默认 base）。 */
  label?: string
}

/** 抛出带 code 的角度字段错误（供所有 API 共用）。 */
function angleFieldError(code: string, message: string): never {
  const err = new Error(`[faijs] ${message}`) as Error & { code?: string }
  err.code = code
  throw err
}

/** 读取对象上的自有字段（不取原型链）。 */
function ownValue(source: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(source, key)
    ? (source as Record<string, unknown>)[key]
    : undefined
}

/**
 * 解析对象字段角度双输入（`<base>Deg` / `<base>Rad` 互斥），返回弧度值。
 *
 * 旧裸名 `<base>` 一律不再接受，传入即报 `E_ANGLE_LEGACY_FIELD`。
 *
 * @param source - 承载角度字段的对象（undefined/null 视为空对象）。
 * @param base - 基础字段名（camel：`angle` → `angleDeg`/`angleRad`；snake：`pressure_angle` → `pressure_angle_deg`/`pressure_angle_rad`）。
 * @param options - 必填/默认值/命名风格/错误标签。
 * @returns 弧度值；非必填且未给值、无默认时返回 undefined。
 */
export function resolveAnglePair(
  source: object | null | undefined,
  base: string,
  options: ResolveAnglePairOptions = {},
): number | undefined {
  const style = options.style ?? 'camel'
  const label = options.label ?? base
  const degKey = style === 'snake' ? `${base}_deg` : `${base}Deg`
  const radKey = style === 'snake' ? `${base}_rad` : `${base}Rad`
  const obj = source ?? {}
  const legacy = ownValue(obj, base)
  if (legacy !== undefined) {
    angleFieldError(
      'E_ANGLE_LEGACY_FIELD',
      `${label}: field "${base}" was removed; use "${degKey}" (degrees) or "${radKey}" (radians)`,
    )
  }
  const deg = ownValue(obj, degKey)
  const rad = ownValue(obj, radKey)
  if (deg !== undefined && rad !== undefined) {
    angleFieldError(
      'E_ANGLE_UNIT_CONFLICT',
      `${label}: "${degKey}" and "${radKey}" are mutually exclusive; provide only one`,
    )
  }
  const check = (value: unknown, key: string): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      angleFieldError('E_ANGLE_ARG', `${label}.${key} must be a finite number, got ${String(value)}`)
    }
    return value
  }
  if (deg !== undefined) return check(deg, degKey) * DEG_TO_RAD
  if (rad !== undefined) return check(rad, radKey)
  if (options.defaultDeg !== undefined) return options.defaultDeg * DEG_TO_RAD
  if (options.defaultRad !== undefined) return options.defaultRad
  if (options.required) {
    angleFieldError(
      'E_ANGLE_MISSING',
      `${label}: one of "${degKey}" or "${radKey}" is required`,
    )
  }
  return undefined
}

/**
 * 生成对象字段角度双输出（`{ `<base>Deg`, `<base>Rad` }`），供输出对象同时给两个等价字段。
 *
 * @param base - 基础字段名。
 * @param radians - 弧度值。
 * @param style - 命名风格，默认 camel。
 * @returns 含度、弧度两个键的对象。
 */
export function anglePairOutput(
  base: string,
  radians: number,
  style: AnglePairStyle = 'camel',
): Record<string, number> {
  const degKey = style === 'snake' ? `${base}_deg` : `${base}Deg`
  const radKey = style === 'snake' ? `${base}_rad` : `${base}Rad`
  return { [degKey]: radians * RAD_TO_DEG, [radKey]: radians }
}
