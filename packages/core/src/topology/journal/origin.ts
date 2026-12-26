export { renameOriginInSource } from '../../lang/rename-origin'
/**
 * Origin validation, originKey claims and origin renaming helpers.
 */
import type { ExportedTopoKey, FeatureOrigin, TopoKey, TopoRef } from './types'
import { failTopo } from './types'
import { exportTopoKey, importTopoKey, mapRoleOrigin } from './role'

const IDENTIFIER_RE = /^[$_\p{ID_Start}][$\u200C\u200D_\p{ID_Continue}]*$/u
const ORIGIN_KEY_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/

/**
 *  Returns true for a valid variable binding identifier (without `var:`).
 * @param name - name value.
 * @returns name is string
 */
export function isValidVariableName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && IDENTIFIER_RE.test(name)
}

/**
 * Validates an explicit originKey. Throws E_TOPO_ORIGIN_INVALID.
 * @param origin - candidate originKey.
 * @returns asserts origin is string
 */
export function assertValidOriginKey(origin: unknown): asserts origin is string {
  if (typeof origin !== 'string' || origin.length === 0 || origin.length > 128) {
    failTopo('E_TOPO_ORIGIN_INVALID', `originKey must be a non-empty string of at most 128 characters (got ${JSON.stringify(origin)})`)
  }
  if (/[\x00-\x1f\x7f]/.test(origin)) {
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
 *  Returns true when value is a legal runtime origin (`var:<id>` or explicit originKey).
 * @param value - value value.
 * @returns value is FeatureOrigin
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

/**
 *  Builds a runtime variable origin from a bare identifier.
 * @param name - name value.
 * @returns FeatureOrigin
 */
export function variableOrigin(name: string): FeatureOrigin {
  if (!isValidVariableName(name)) {
    failTopo('E_TOPO_ORIGIN_INVALID', `invalid variable binding name ${JSON.stringify(name)}`)
  }
  return `var:${name}`
}

/**
 * Rewrites a variable origin in runtime refs, including nested TopoKey origins.
 * @param refs - runtime topology refs.
 * @param oldName - old bare variable identifier.
 * @param newName - new bare variable identifier.
 * @returns new refs with all matching var origins replaced.
 */
export function renameOriginInRefs(
  refs: readonly TopoRef[],
  oldName: string,
  newName: string,
): TopoRef[] {
  if (!isValidVariableName(oldName)) failTopo('E_TOPO_ORIGIN_INVALID', `invalid old variable name ${JSON.stringify(oldName)}`)
  if (!isValidVariableName(newName)) failTopo('E_TOPO_ORIGIN_INVALID', `invalid new variable name ${JSON.stringify(newName)}`)
  const from = `var:${oldName}`
  const to = `var:${newName}`
  const mapOrigin = (origin: FeatureOrigin): FeatureOrigin => (origin === from ? to : origin)
  return refs.map((ref) => {
    const key: TopoKey = ref
    return { kind: key.kind, origin: mapOrigin(key.origin), role: mapRoleOrigin(key.role, mapOrigin) }
  })
}

/**
 * Rewrites a variable origin in external JSON refs via import/rename/export.
 * @param refs - external exported refs.
 * @param oldName - old bare variable identifier.
 * @param newName - new bare variable identifier.
 * @returns rewritten external refs.
 */
export function renameOriginInExportedRefs(
  refs: readonly ExportedTopoKey[],
  oldName: string,
  newName: string,
): ExportedTopoKey[] {
  return refs.map((ref) => {
    const runtime = importTopoKey(ref)
    const renamed = renameOriginInRefs([runtime], oldName, newName)[0]!
    return exportTopoKey(renamed)
  })
}

const claimedOrigins = new Map<string, { birthId: string; lineage: Set<string> }>()
const claimedBindings = new Set<string>()

/**
 *  Clears runtime origin claims (called when a new script run starts).
 */
export function clearOriginClaims(): void {
  claimedOrigins.clear()
  claimedBindings.clear()
}

/**
 * Claims a variable-derived origin for its binding point. The first birth at a
 * binding point is tracked; repeat instantiation of the same binding point is
 * not re-issued the same identity (returns false so callers mark no-tracking).
 * @param origin - `var:<name>` origin.
 * @returns true when this birth may use the origin.
 */
export function claimVariableBindingOrigin(origin: FeatureOrigin): boolean {
  if (claimedBindings.has(origin)) return false
  claimedBindings.add(origin)
  return true
}

/**
 * Claims an explicit originKey for a birth lineage. A second unrelated lineage
 * gets E_TOPO_ORIGIN_REBIND; derived descendants of the same lineage are allowed.
 * @param originKey - explicit originKey to claim.
 * @param birthId - unique birth identity of the output journal.
 * @param ancestry - ancestor birth identities of all inputs.
 */
export function claimOriginKey(originKey: string, birthId: string, ancestry: ReadonlySet<string>): void {
  assertValidOriginKey(originKey)
  const existing = claimedOrigins.get(originKey)
  if (existing === undefined) {
    claimedOrigins.set(originKey, { birthId, lineage: new Set([birthId, ...ancestry]) })
    return
  }
  if (existing.birthId === birthId || existing.lineage.has(birthId) || ancestry.has(existing.birthId)) {
    existing.lineage.add(birthId)
    return
  }
  failTopo(
    'E_TOPO_ORIGIN_REBIND',
    `originKey ${JSON.stringify(originKey)} is already claimed by an unrelated topology lineage`,
    'use a different originKey for the new independent shape',
  )
}