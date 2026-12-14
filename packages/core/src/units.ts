/**
 * faijs unit system — the single source of truth for dimensions and units.
 *
 * Every dimensioned value in faijs is stored in the **base unit** of its
 * dimension, and units are pure scale factors relative to that base. This
 * module is a zero-dependency leaf: it must not import `lang/`, any op
 * registry, `occt-kernel/*` or `brepkit-kernel/*`, because it feeds the
 * serialization pipeline (codegen), platform-neutral imports, and static
 * dimension checks without dragging in a WASM chain.
 *
 * Base units (user-裁定, 2026-09-28):
 *   length: mm | angle: degree | mass: gram | temperature: kelvin
 *   time: second | current: ampere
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
 * Unit name → base-unit scale factor. `length`: 1 mm; `angle`: 1 degree;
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
  // angle (base = degree)
  degree: 1,
  radian: 180 / Math.PI,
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
// These are the bare-number constants available in .fai.js scripts.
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
  DEGREE: 1,
  RADIAN: 180 / Math.PI,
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

/** The base angle unit — 1 degree. */
export const degree = new ValueWithUnits(1, ANGLE)
/** 1 radian = 180/π degrees (base is degree). */
export const radian = new ValueWithUnits(180 / Math.PI, ANGLE)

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
/** 1 (degree). */
export const DEGREE = 1
/** 180/π (degree). */
export const RADIAN = 180 / Math.PI

// ── System display unit ─────────────────────────────────────────────────────

/**
 * The system display unit context, owned by the host (never a module-level
 * global). Defaults to the base units.
 */
export interface UnitContext {
  length: UnitName
  angle: UnitName
}

/** Base display units (mm / degree). */
export const BASE_UNITS: UnitContext = Object.freeze({ length: 'mm', angle: 'degree' })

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

// ── Angle-slot heuristic: bare number → radians or degrees ─────────────────
// The single source of truth for "guess radians vs read degrees" on a bare
// number in an angle slot. Migrated here from lang/metadata-extractor.ts so
// that **every** angle→radian boundary (static metadata extraction *and*
// runtime op entry) uses the same judgment. The angle base unit is DEGREE,
// so `fromBase(v, 'radian', 'angle')` converts degrees→radians.
//
// Angle slots: explicit units always win (`90 * DEGREE`, `1.5708 * RADIAN`).
// Bare numbers default to degrees (the base unit). But a bare number that
// "looks like" a radian value (an irrational-decimal signature) is guessed
// as radians — because the common radian angles (π/2≈1.5708, π/4≈0.785398…)
// are infinite non-repeating decimals, while human-written degrees rarely
// exceed 2 decimal places. This is a **heuristic** — hits must produce a
// warning/notice.

/** Strictness mode for the angle-slot heuristic. */
export type UnitStrictness = 'warn' | 'error'

let unitStrictness: UnitStrictness = 'warn'

/**
 * Set the strictness for bare-number angle-slot handling.
 * - `'warn'` (default): guess + report a notice/warning.
 * - `'error'`: guess is replaced by a thrown error (E_DIM_BARE_NUMBER).
 * @param mode - the strictness mode.
 */
export function setUnitStrictness(mode: UnitStrictness): void {
  unitStrictness = mode
}

/**
 * Get the current strictness for bare-number angle-slot handling.
 * @returns the current mode (`'warn'` or `'error'`).
 */
export function getUnitStrictness(): UnitStrictness {
  return unitStrictness
}

/**
 * Static heuristic: does this bare numeric value look like radians?
 *
 * Judgment: `0 < |x| < 2π` **and** the 3rd decimal place onward has a non-zero
 * digit.
 *
 * - `1.571` / `1.5708` / `1.570796` / `0.785398` / `-1.5708` → `true`
 * - `1.5` / `2` / `1.57` (at most 2 decimal places) → `false`
 * - `|x| ≥ 2π` (e.g. `4π ≈ 12.566`) → `false` (multi-turn needs explicit `* RADIAN`)
 * - `0` → `false` (degree and radian are the same; the 0-exception is handled upstream)
 *
 * This is the **unique** heuristic — both the static metadata layer and the
 * runtime op-entry layer call this function.
 *
 * @param n - the bare number to test.
 * @returns `true` when the value is guessed to be radians.
 */
export function isRadianByValue(n: number): boolean {
  const a = Math.abs(n)
  if (!(a > 0) || a >= 2 * Math.PI) return false
  // 3rd decimal place non-zero (1.571 → 1571 % 10 = 1)
  if (Math.round(a * 1e3) % 10 !== 0) return true
  // 4th–6th decimal places non-zero (1.5708 → 1570800 % 1000 = 800)
  return Math.round(a * 1e6) % 1000 !== 0
}

/**
 * 静态启发式：这个裸数字是否“看起来是 π 的有理倍数”（即作者按弧度写的）。
 *
 * `isRadianByValue` 的判据是“小数位 ≥3 位非零”，因此 **`2π ≈ 6.2832` 会被排除**
 * （`a >= 2π` 直接返回 `false`）——而 `angle: 2 * Math.PI` 恰好是最常见的整周写法。
 * 少了这一条，把某个角度槽从弧度改回基单位（度）时，`2π` 会静默变成 6.28°，
 * 比改之前更坏。
 *
 * 判据：`|n| / π` 与最近的「整数或半整数」相差 ≤ 1e-9。
 * - `π` / `2π` / `π/2` / `3π/2` / `-π` → `true`
 * - `1.5708`（作者手打的 π/2 近似）→ `false`（由 `isRadianByValue` 兜住）
 * - `90` / `1.5` / `0` → `false`
 *
 * @param n - the bare number to test.
 * @returns `true` when the value is a π multiple (so radians is the intent).
 */
export function looksLikePiMultiple(n: number): boolean {
  const a = Math.abs(n)
  if (!(a > 0)) return false
  const k = a / Math.PI
  return Math.abs(k - Math.round(k * 2) / 2) <= 1e-9
}

/**
 * Convert an angle-slot value into the **base unit (degree)**.
 *
 * 与 {@link angleSlotToRadians} 同一套启发式、同一份 `isRadianByValue`，只是终点不同：
 * 基单位角度是**度**，所以“字面值本来就是度”的槽位（`revolve.angle` 等）需要的是
 * 一个把遗留弧度写法折回度的入口，而不是换算成弧度。
 *
 * 判定顺序（写死）：
 * 1. `looksLikePiMultiple` → 弧度（π 家族写法，含 `2π`）；
 * 2. `isRadianByValue` → 弧度（无理性小数签名，如 `1.5708`）；
 * 3. 其余 → 原样返回（作者写的是度）。
 *
 * @param v - the script-face angle value (base unit is degree).
 * @param onGuess - optional callback fired when the value is read as radians
 *   (for reporting a notice); receives the raw value and the reason.
 * @returns the angle in degrees (base unit).
 */
export function angleSlotToDegrees(
  v: number,
  onGuess?: (raw: number, why: 'pi-multiple' | 'radian-heuristic') => void,
): number {
  if (looksLikePiMultiple(v)) {
    onGuess?.(v, 'pi-multiple')
    return toBase(v, 'radian', 'angle')
  }
  if (isRadianByValue(v)) {
    onGuess?.(v, 'radian-heuristic')
    return toBase(v, 'radian', 'angle')
  }
  return v
}

/**
 * Convert an angle-slot bare number into the internal radians value.
 *
 * This is the **sole** angle→radian conversion entry point for runtime op
 * boundaries. It applies the `isRadianByValue` heuristic: if the number looks
 * like radians, it is returned as-is; otherwise it is converted from degrees
 * (the angle base unit) to radians via `fromBase`.
 *
 * - Explicit units (`90 * DEGREE`, `1.5708 * RADIAN`) are already resolved to
 *   base-unit (degree) numbers by the time they reach here — the heuristic
 *   only fires on the **resolved numeric value**, so `1.5708 * RADIAN` (which
 *   evaluates to `1.5708 * 180/π ≈ 90`) is correctly treated as degrees.
 * - Bare numbers that look like radians (e.g. `1.5708`) are returned as-is
 *   and `onGuess` is invoked.
 * - Bare numbers that look like degrees (e.g. `30`) are converted via `fromBase`.
 *
 * @param v - the script-face angle value (already in base=degree; host direct
 *   calls also follow this convention).
 * @param onGuess - optional callback fired when the heuristic guesses radians
 *   (for reporting a notice/warning). In `'error'` strictness, this is **not**
 *   called — instead an `Error` with code `E_DIM_BARE_NUMBER` is thrown.
 * @returns the angle in radians.
 */
export function angleSlotToRadians(v: number, onGuess?: (raw: number) => void): number {
  if (isRadianByValue(v)) {
    if (unitStrictness === 'error') {
      const err = new Error(
        `[faijs] bare number ${v} in an angle slot looks like RADIANS ` +
        `by numeric heuristic; strict mode requires explicit units ` +
        `(write \`${v} * RADIAN\` or \`${v} * DEGREE\`)`,
      )
      ;(err as Error & { code: string }).code = 'E_DIM_BARE_NUMBER'
      throw err
    }
    onGuess?.(v)
    return v // already radians
  }
  return fromBase(v, 'radian', 'angle') // degrees → radians
}

// ── 显式角度换算函数（脚本面全局，2026-12-14）────────────────────────────────
//
// 脚本面角度基单位是**度**；弧度与度之间的换算不再靠 `x / RADIAN` 这类除法
// （除数是带量纲的值，算子规则 D 一律报 `E_DIM_DIVIDE_BY_UNIT`），改用两个
// 方向明确、一次算到底的函数：
//
// | 写法 | 入参单位 | 出参单位 | 典型场景 |
// | --- | --- | --- | --- |
// | `toDegrees(x)` | **弧度** | 度 | `Math.atan2` / `Math.PI` 家族的结果进角度槽 |
// | `toRadians(x)` | **度** | 弧度 | 度数进 `Math.sin` / `Math.cos` / `Math.tan` |
//
// 两个函数都是纯数值换算，不带任何启发式：不做「像不像弧度」的猜测，也不看小数位。
// 静态层据此给它们各自一个类型（`toDegrees(...)` 是 angle，`toRadians(...)` 是
// 弧度数值），所以 `toRadians(...)` 落进角度槽会被直接拒绝——那个槽要的是度。

/**
 * 弧度 → 度。**入参必须是弧度**。
 *
 * 用途：JS 原生反三角（`Math.atan2` / `Math.asin` / `Math.acos`）与 `Math.PI`
 * 家族给出的都是弧度，把它们送进 faijs 的角度槽（基单位是度）时用本函数。
 *
 * - `toDegrees(Math.PI)` → 180
 * - `toDegrees(Math.PI / 2)` → 90
 * - `toDegrees(1.5707963...)` → 90
 *
 * 反方向请用 {@link toRadians}；写 `x / RADIAN` 会被静态层拒绝（除数是带量纲的值）。
 *
 * @param radians - 以弧度为单位的数值。
 * @returns 同一物理角度，以度为单位的数值。
 */
export function toDegrees(radians: number): number {
  return toBase(radians, 'radian', 'angle')
}

/**
 * 度 → 弧度。**入参必须是度**。
 *
 * 用途：faijs 的角度槽里写的都是度，而 JS 原生三角函数（`Math.sin` / `Math.cos` /
 * `Math.tan`）吃弧度，喂给它们之前用本函数换一次。
 *
 * - `toRadians(180)` → π
 * - `toRadians(90)` → π/2
 *
 * 返回值是**弧度数值**，不是角度槽能用的度数值：`angle: toRadians(90)` 会被静态层
 * 拒绝（提示删掉 `toRadians`，因为它的入参本来就是度）。
 *
 * @param degrees - 以度为单位的数值。
 * @returns 同一物理角度，以弧度为单位的数值。
 */
export function toRadians(degrees: number): number {
  return fromBase(degrees, 'radian', 'angle')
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