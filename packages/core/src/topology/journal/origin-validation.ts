/**
 * Pure Shape-origin and export-boundary-name validation helpers.
 * Kept free of imports from `role.ts` so role normalization can depend on origin
 * validation without creating a runtime module cycle.
 */
import type { FeatureOrigin } from './types'
import { failTopo } from './types'
import { isShape } from '../../shape'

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
 * Returns true for a valid variable binding identifier (bare name, no prefixes).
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
 * Validates an export-boundary origin variable name. Throws E_TOPO_ORIGIN_LEGACY
 * for legacy `sN` statement names, E_TOPO_ORIGIN_INVALID otherwise.
 * @param name - candidate exported origin name.
 * @returns canonical bare variable name.
 */
export function normalizeExportedOriginName(name: unknown): string {
  if (typeof name !== 'string' || name.length === 0) {
    failTopo('E_TOPO_ORIGIN_INVALID', 'exported origin must be a non-empty variable name string')
  }
  if (/^\s*s\d+\s*$/.test(name)) {
    failTopo('E_TOPO_ORIGIN_LEGACY', `legacy statement origin ${JSON.stringify(name)} is not accepted at runtime; migrate it offline`)
  }
  if (hasControlChar(name) || !isValidVariableName(name)) {
    failTopo(
      'E_TOPO_ORIGIN_INVALID',
      `exported origin must be a bare Shape variable name (got ${JSON.stringify(name)})`,
      'faijs does not support var:/stmt:/fcstd: prefixes or explicit originKey; use a script Shape variable name',
    )
  }
  return name
}

/**
 * Validates a runtime origin: must be the Shape object produced by a script
 * Shape variable (identity-registered). Strings, plain objects, arrays and
 * null are never valid runtime origins.
 * @param value - candidate runtime origin.
 * @returns asserts value is FeatureOrigin (Shape).
 */
export function assertRuntimeOriginShape(value: unknown): asserts value is FeatureOrigin {
  if (typeof value === 'string' && /^\s*s\d+\s*$/.test(value)) {
    failTopo('E_TOPO_ORIGIN_LEGACY', `legacy statement origin ${JSON.stringify(value)} is not accepted; migrate offline exported JSON`)
  }
  if (!isShape(value)) {
    failTopo(
      'E_TOPO_ORIGIN_INVALID',
      `runtime origin must be a Shape object from a script variable (got ${typeof value === 'string' ? JSON.stringify(value) : typeof value})`,
      'faijs does not accept origin strings, originKey, var: prefixes or wrapper objects at runtime; pass a Shape variable to cad.topo',
    )
  }
}
