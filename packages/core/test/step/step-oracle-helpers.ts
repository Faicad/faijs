/**
 * Shared helpers for P-layer STEP geometry tests: fixture paths plus a tolerant
 * deep comparison against the frozen Python oracle JSON (`stepgeom.py` /
 * `analyze_geom.py`).
 *
 * Numbers compare with relative tolerance (coordinates are computed in slightly
 * different operation order in JS vs Python); `file` is environment-dependent and
 * ignored at the root.
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const STEP_REVERSE_FIXTURES = fileURLToPath(
  new URL('../../../fixtures/data/step-reverse/', import.meta.url),
)

/** Read a fixture STEP text. */
export function readStepFixture(name: string): string {
  return readFileSync(`${STEP_REVERSE_FIXTURES}${name}`, 'utf8')
}

/** Read a JSON oracle next to the fixtures. */
export function readOracle<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(`${STEP_REVERSE_FIXTURES}${name}`, 'utf8')) as T
}

function jsonNormalize(value: unknown): unknown {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value)) as unknown
}

/**
 * Assert `actual` matches `expected` (JSON oracle) within `tol`.
 * Key sets must match exactly (root-level `ignoreKeys` excluded).
 */
export function assertJsonClose(
  actual: unknown,
  expected: unknown,
  path = '$',
  tol = 1e-5,
  ignoreKeys: string[] = ['file'],
): void {
  const a = jsonNormalize(actual)
  if (expected === null) {
    if (a !== null) throw new Error(`${path}: expected null, got ${JSON.stringify(a)}`)
    return
  }
  if (typeof expected === 'number') {
    if (typeof a !== 'number' || !Number.isFinite(a)) {
      throw new Error(`${path}: expected number ${expected}, got ${JSON.stringify(a)}`)
    }
    const limit = tol * Math.max(1, Math.abs(expected))
    if (Math.abs(a - expected) > limit) {
      throw new Error(`${path}: ${a} != ${expected} (tol ${limit})`)
    }
    return
  }
  if (typeof expected === 'string' || typeof expected === 'boolean') {
    if (a !== expected) throw new Error(`${path}: ${JSON.stringify(a)} != ${JSON.stringify(expected)}`)
    return
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(a)) throw new Error(`${path}: expected array, got ${JSON.stringify(a)}`)
    if (a.length !== expected.length) {
      throw new Error(`${path}: array length ${a.length} != ${expected.length}`)
    }
    expected.forEach((item, i) => assertJsonClose(a[i], item, `${path}[${i}]`, tol, []))
    return
  }
  const exp = expected as Record<string, unknown>
  const act = a as Record<string, unknown>
  if (typeof act !== 'object' || act === null || Array.isArray(act)) {
    throw new Error(`${path}: expected object, got ${JSON.stringify(a)}`)
  }
  const expKeys = Object.keys(exp).filter((k) => !(path === '$' && ignoreKeys.includes(k)))
  const actKeys = Object.keys(act).filter((k) => !(path === '$' && ignoreKeys.includes(k)))
  const missing = expKeys.filter((k) => !actKeys.includes(k))
  const extra = actKeys.filter((k) => !expKeys.includes(k))
  if (missing.length) throw new Error(`${path}: missing keys ${missing.join(', ')}`)
  if (extra.length) throw new Error(`${path}: unexpected keys ${extra.join(', ')}`)
  for (const key of expKeys) {
    assertJsonClose(act[key], exp[key], `${path}.${key}`, tol, [])
  }
}

/** Parse a Python tuple key like `"(1.0, 0.0, -0.0)"` into numbers. */
export function parseTupleKey(key: string): number[] {
  const inner = key.trim().replace(/^\(/, '').replace(/\)$/, '').trim()
  if (!inner) return []
  return inner.split(',').map((part) => Number(part.trim()))
}

/** Compare a counted tuple list against a Python Counter dict keyed by rounded tuples. */
export function expectTupleMultisetMatch(
  actual: Array<{ vec: number[]; count: number }>,
  oracleDict: Record<string, number>,
): void {
  const oracleItems = Object.entries(oracleDict).map(([key, count]) => ({ vec: parseTupleKey(key), count }))
  if (actual.length !== oracleItems.length) {
    throw new Error(`multiset length ${actual.length} != ${oracleItems.length}`)
  }
  const used = new Set<number>()
  for (const entry of actual) {
    const idx = oracleItems.findIndex(
      (o, i) =>
        !used.has(i) &&
        o.count === entry.count &&
        o.vec.length === entry.vec.length &&
        o.vec.every((v, j) => Math.abs(v - entry.vec[j]!) < 1e-6),
    )
    if (idx < 0) throw new Error(`no oracle match for ${JSON.stringify(entry)}`)
    used.add(idx)
  }
}

/** Compare a counted number list against a Python Counter dict keyed by number strings. */
export function expectNumberMultisetMatch(
  actual: Array<{ value: number; count: number }>,
  oracleDict: Record<string, number>,
): void {
  const oracleItems = Object.entries(oracleDict).map(([key, count]) => ({ value: Number(key), count }))
  if (actual.length !== oracleItems.length) {
    throw new Error(`multiset length ${actual.length} != ${oracleItems.length}`)
  }
  const used = new Set<number>()
  for (const entry of actual) {
    const idx = oracleItems.findIndex(
      (o, i) => !used.has(i) && o.count === entry.count && Math.abs(o.value - entry.value) < 1e-6,
    )
    if (idx < 0) throw new Error(`no oracle match for ${JSON.stringify(entry)}`)
    used.add(idx)
  }
}