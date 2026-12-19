/**
 * option-normalize — AI-intuitive argument normalisation shared by script-face ops.
 *
 * Implements docs/design-principles.md §4: semantically unambiguous aliases and
 * input shapes are folded into one canonical form before the standard
 * implementation runs. Aliases are runtime-only and never appear in JSDoc.
 *
 * Every conflict throws `E_OPTION_CONFLICT` with a copyable canonical example;
 * silently picking the first spelling is forbidden.
 */

import type { Shape, Vec3 } from '../../shape/types'
import type { BrepVec3 } from '../../brep/engine/types'
import { isShape } from '../../shape'
import { isMeshShape } from '../../shape/types'
import { faijsError } from '../faijs-error'

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/**
 * Accept both `[x, y, z]` and `{ x, y, z }`; return the canonical tuple.
 * @param value - raw vector value.
 * @param label - option path used in diagnostics.
 * @param canonicalHint - canonical call example shown on failure.
 * @returns three finite numbers as a tuple.
 */
export function normalizeVec3(value: unknown, label: string, canonicalHint?: string): Vec3 {
  let nums: unknown[]
  if (Array.isArray(value) && value.length === 3) {
    nums = value
  } else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>
    nums = [o.x, o.y, o.z]
  } else {
    throw faijsError(
      'E_OPTION_BAD_VALUE',
      `${label} must be [x, y, z] or { x, y, z } (got ${JSON.stringify(value)})`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  if (!nums.every(isFiniteNumber)) {
    throw faijsError(
      'E_OPTION_BAD_VALUE',
      `${label} must contain three finite numbers (got ${JSON.stringify(value)})`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  return [nums[0], nums[1], nums[2]]
}

/** Convert a normalised tuple to the L1 kernel {x,y,z} object.
 * @param v - normalised [x, y, z] tuple.
 * @returns kernel vector object.
 */
export function toBrepVec3(v: Vec3): BrepVec3 {
  return { x: v[0], y: v[1], z: v[2] }
}

function vecsEqual(a: Vec3, b: Vec3, eps = 1e-12): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps && Math.abs(a[2] - b[2]) <= eps
}

/**
 * Resolve one canonical key plus its aliases from a raw option bag.
 * Present aliases that disagree (beyond 1e-12) throw E_OPTION_CONFLICT.
 * @param raw - raw option object.
 * @param canonical - canonical key name.
 * @param aliases - accepted alias keys (runtime only).
 * @param label - option path used in diagnostics.
 * @param canonicalHint - copyable canonical example shown on conflict.
 * @returns the canonical key's value when present, else undefined.
 */
export function pickAliasedOption(
  raw: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
  label: string,
  canonicalHint?: string,
): unknown {
  const keys = [canonical, ...aliases]
  const present = keys.filter((k) => raw[k] !== undefined)
  if (present.length === 0) return undefined
  const isVectorish = (v: unknown): boolean =>
    Array.isArray(v) || (!!v && typeof v === 'object' && 'x' in (v as object) && 'y' in (v as object) && 'z' in (v as object))
  if (present.length > 1) {
    let firstVec: Vec3 | undefined
    if (present.every((k) => isVectorish(raw[k]))) {
      firstVec = normalizeVec3(raw[present[0]!]!, `${label}.${present[0]}`, canonicalHint)
      for (const k of present.slice(1)) {
        const other = normalizeVec3(raw[k]!, `${label}.${k}`, canonicalHint)
        if (!vecsEqual(firstVec, other)) {
          throw faijsError(
            'E_OPTION_CONFLICT',
            `${label}: conflicting values for ${present.join(' / ')} — give only one (canonical: ${canonical})`,
            canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
          )
        }
      }
    } else {
      const vals = present.map((k) => raw[k])
      const allSame = vals.every((v) => JSON.stringify(v) === JSON.stringify(vals[0]))
      if (!allSame) {
        throw faijsError(
          'E_OPTION_CONFLICT',
          `${label}: conflicting values for ${present.join(' / ')} — give only one (canonical: ${canonical})`,
          canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
        )
      }
    }
  }
  return raw[canonical] !== undefined ? raw[canonical] : raw[present[0]!]
}

/**
 * Resolve an axis option (`dir` canonical; runtime aliases direction/axis/direct).
 * Accepts tuple or `{x,y,z}`. Rejects a zero vector.
 * @param raw - raw params/options object.
 * @param canonicalHint - copyable canonical example.
 * @returns normalised axis tuple, or undefined when omitted.
 */
export function normalizeAxisOption(raw: Record<string, unknown>, canonicalHint?: string): Vec3 | undefined {
  const picked = pickAliasedOption(raw, 'dir', ['direction', 'axis', 'direct'], 'dir', canonicalHint)
  if (picked === undefined) return undefined
  const v = normalizeVec3(picked, 'dir', canonicalHint)
  if (Math.hypot(v[0], v[1], v[2]) === 0) {
    throw faijsError(
      'E_PRIMITIVE_ZERO_DIR',
      'dir must be a non-zero vector',
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  return v
}

/**
 * Normalise a plane object into `{ point, normal }`.
 * Runtime aliases: `origin` for `point`, `direction` for `normal`.
 * @param value - raw plane object.
 * @param label - option path used in diagnostics.
 * @param canonicalHint - copyable canonical example.
 * @returns canonical plane (tuples).
 */
export function normalizePlaneInput(value: unknown, label: string, canonicalHint?: string): { point: Vec3; normal: Vec3 } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw faijsError(
      'E_OPTION_BAD_VALUE',
      `${label} must be a plane object { point, normal }`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  const raw = value as Record<string, unknown>
  const pointRaw = pickAliasedOption(raw, 'point', ['origin'], `${label}.point`, canonicalHint)
  const normalRaw = pickAliasedOption(raw, 'normal', ['direction'], `${label}.normal`, canonicalHint)
  if (pointRaw === undefined || normalRaw === undefined) {
    throw faijsError(
      'E_OPTION_BAD_VALUE',
      `${label} requires point and normal (origin/direction are accepted runtime aliases)`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  return {
    point: normalizeVec3(pointRaw, `${label}.point`, canonicalHint),
    normal: normalizeVec3(normalRaw, `${label}.normal`, canonicalHint),
  }
}

function isShapeLike(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return false
  if (isShape(v as Shape) || isMeshShape(v as Shape)) return true
  // Cross-library shape duck-type: a compound/leaf shape carries positions or children.
  const o = v as Record<string, unknown>
  return Array.isArray(o.children) || o.positions instanceof Float32Array || o.indices instanceof Uint32Array
}

function flattenOneLevel(input: unknown, out: unknown[]): void {
  if (Array.isArray(input)) {
    for (const item of input) flattenOneLevel(item, out)
    return
  }
  out.push(input)
}

/**
 * Normalise boolean operands for `union`/`subtract`/`intersect`/`cut`/`fuse`.
 *
 * Accepted forms: scalar Shape, array (nested flattened), variadic, `...spread`
 * (runtime array), single-element `[base]`, and `{ base, tools }`.
 * Returns canonical `[base, ...tools]` for subtract or `[a, b, ...]` for union/intersect.
 * @param rawArgs - raw variadic arguments (already excluding trailing options).
 * @param kind - union | subtract | intersect.
 * @param canonicalHint - copyable canonical example.
 * @returns canonical operand list.
 */
export function normalizeBooleanOperands(
  rawArgs: unknown[],
  kind: 'union' | 'subtract' | 'intersect',
  canonicalHint?: string,
): Shape[] {
  const flat: unknown[] = []
  // Bundle form: `subtract({ base, tools })` / `union({ shapes: [...] })` (runtime alias).
  if (rawArgs.length === 1 && rawArgs[0] && typeof rawArgs[0] === 'object' && !Array.isArray(rawArgs[0]) && !isShapeLike(rawArgs[0])) {
    const bundle = rawArgs[0] as Record<string, unknown>
    if ('base' in bundle || 'tools' in bundle) {
      if (kind === 'subtract') {
        flattenOneLevel(bundle.base, flat)
        flattenOneLevel(bundle.tools ?? [], flat)
      } else {
        flattenOneLevel(bundle.base, flat)
        flattenOneLevel(bundle.tools ?? [], flat)
      }
      rawArgs = []
    } else if (Array.isArray(bundle.shapes)) {
      rawArgs = bundle.shapes as unknown[]
    }
  }
  for (const a of rawArgs) flattenOneLevel(a, flat)

  const bad = flat.find((x) => !isShapeLike(x))
  if (bad !== undefined) {
    throw faijsError(
      'E_BOOLEAN_BAD_OPERAND',
      `${kind}: every operand must be a Shape or an array of Shapes (got ${JSON.stringify(bad)})`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  const shapes = flat as Shape[]
  // Single-element [base] is already unwrapped by flattening; reject zero operands uniformly.
  if (shapes.length === 0) {
    throw faijsError(
      'E_BOOLEAN_NO_ARGS',
      `${kind} requires at least one Shape operand`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  if (kind !== 'subtract' && shapes.length < 2) {
    throw faijsError(
      'E_BOOLEAN_NO_ARGS',
      `${kind} requires at least two Shape operands (got ${shapes.length})`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  return shapes
}

/**
 * Normalise `{ base, tools }` / `args` / `tools` for the `cad.boolean` op.
 * Accepts arrays, scalars, nested arrays and `{base, tools, kind}` bundle when kind omitted.
 * @param rawArgs - raw args input.
 * @param rawTools - raw tools input.
 * @param rawKind - raw kind input (may be omitted when bundle supplied it).
 * @param canonicalHint - copyable canonical example.
 * @returns canonical args, tools, and possibly kind from bundle.
 */
export function normalizeBooleanOpInputs(
  rawArgs: unknown,
  rawTools: unknown,
  rawKind: unknown,
  canonicalHint?: string,
): { args: Shape[]; tools: Shape[]; kind: unknown; bundleOptions?: Record<string, unknown> } {
  const flatArgs: unknown[] = []
  const flatTools: unknown[] = []
  let kind = rawKind
  let bundleOptions: Record<string, unknown> | undefined
  if (
    rawTools === undefined && rawKind === undefined &&
    rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) && !isShapeLike(rawArgs)
  ) {
    const b = rawArgs as Record<string, unknown>
    if ('base' in b || ('args' in b && 'tools' in b)) {
      flattenOneLevel(b.base ?? b.args, flatArgs)
      flattenOneLevel(b.tools ?? [], flatTools)
      kind = b.kind
      bundleOptions = b.options && typeof b.options === 'object' ? (b.options as Record<string, unknown>) : undefined
    } else {
      flattenOneLevel(rawArgs, flatArgs)
    }
  } else {
    flattenOneLevel(rawArgs, flatArgs)
    flattenOneLevel(rawTools, flatTools)
  }
  if (flatArgs.length === 0) {
    throw faijsError(
      'E_BOOLEAN_NO_ARGS',
      'boolean requires at least one base argument shape',
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  if (flatTools.length === 0) {
    throw faijsError(
      'E_BOOLEAN_NO_TOOLS',
      'boolean requires at least one tool shape',
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  const bad = [...flatArgs, ...flatTools].find((x) => !isShapeLike(x))
  if (bad !== undefined) {
    throw faijsError(
      'E_BOOLEAN_BAD_OPERAND',
      `boolean: every operand must be a Shape (got ${JSON.stringify(bad)})`,
      canonicalHint ? { hint: `标准写法：${canonicalHint}` } : undefined,
    )
  }
  return { args: flatArgs as Shape[], tools: flatTools as Shape[], kind, bundleOptions }
}