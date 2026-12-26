/**
 * Pure origin-key / runtime-origin validation helpers.
 * Kept free of imports from `role.ts` so role normalization can depend on origin
 * validation without creating a runtime module cycle.
 */
import type { FeatureOrigin } from './types'
import { failTopo } from './types'

// Built via `new RegExp` so hosts with older V8 builds (e.g. Javet on Android)
// do not fail parsing the bundle; those hosts fall back to ASCII identifiers.
function unicodeIdentifierRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'u')
  } catch {
    return null
  }
}
const IDENTIFIER_HEAD_RE = unicodeIdentifierRegex('^[$_\\p{L}\\p{Nl}]$')
const IDENTIFIER_PART_RE = unicodeIdentifierRegex('^[$_\\p{L}\\p{Nl}\\p{Mn}\\p{Mc}\\p{Nd}\\p{Pc}]$')
const ASCII_IDENTIFIER_HEAD_RE = /^[A-Za-z_$]$/
const ASCII_IDENTIFIER_PART_RE = /^[A-Za-z0-9_$]$/
const ZWNJ = 0x200c
const ZWJ = 0x200d
const ORIGIN_KEY_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isIdentifierChar(char: string, index: number): boolean {
  if (index > 0) {
    const code = char.charCodeAt(0)
    if (code === ZWNJ || code === ZWJ) return true
  }
  const head = index === 0
  const re = head
    ? (IDENTIFIER_HEAD_RE ?? ASCII_IDENTIFIER_HEAD_RE)
    : (IDENTIFIER_PART_RE ?? ASCII_IDENTIFIER_PART_RE)
  return re.test(char)
}

/**
 * Returns true for a valid variable binding identifier (without `var:`).
 * @param name - candidate identifier name.
 * @returns whether name is a valid JS identifier.
 */
export function isValidVariableName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0) return false
  for (let i = 0; i < name.length; i++) {
    const char = name[i]
    if (char === undefined || !isIdentifierChar(char, i)) return false
  }
  return true
}

/**
 * Validates an explicit originKey. Throws E_TOPO_ORIGIN_INVALID.
 * @param origin - candidate originKey.
 * @returns asserts origin is string.
 */
export function assertValidOriginKey(origin: unknown): asserts origin is string {
  if (typeof origin !== 'string' || origin.length === 0 || origin.length > 128) {
    failTopo('E_TOPO_ORIGIN_INVALID', `originKey must be a non-empty string of at most 128 characters (got ${JSON.stringify(origin)})`)
  }
  if (hasControlChar(origin)) {
    failTopo('E_TOPO_ORIGIN_INVALID', 'originKey must not contain NUL or control characters')
  }
  if (origin.startsWith('var:') || origin.startsWith('stmt:')) {
    failTopo('E_TOPO_ORIGIN_INVALID', `originKey must not start with reserved prefix var: or stmt: (got ${JSON.stringify(origin)})`)
  }
  if (!origin.includes(':')) {
    failTopo('E_TOPO_ORIGIN_INVALID', `originKey must contain a namespace colon ':' (got ${JSON.stringify(origin)})`, 'examples: fcstd:Box001, hole:left, my:part-a')
  }
  if (!ORIGIN_KEY_RE.test(origin)) {
    failTopo('E_TOPO_ORIGIN_INVALID', `originKey has invalid characters or does not start with an ASCII letter: ${JSON.stringify(origin)}`)
  }
}

/**
 * Returns true when value is a legal runtime origin (`var:<id>` or explicit originKey).
 * @param value - candidate runtime origin value.
 * @returns whether value is a valid runtime origin string.
 */
export function isRuntimeOrigin(value: unknown): value is FeatureOrigin {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) return false
  if (value.startsWith('var:')) return isValidVariableName(value.slice(4))
  if (value.startsWith('stmt:')) return false
  try {
    assertValidOriginKey(value)
    return true
  } catch {
    return false
  }
}