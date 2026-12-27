export { renameOriginInSource } from '../../lang/rename-origin'
export { assertValidOriginKey, isRuntimeOrigin, isValidVariableName } from './origin-validation'
/**
 * Origin validation, originKey claims and origin renaming helpers.
 */
import type { ExportedTopoKey, FeatureOrigin, TopoKey, TopoRef } from './types'
import { failTopo } from './types'
import { exportTopoKey, importTopoKey, mapRoleOrigin } from './role'
import { assertValidOriginKey, isValidVariableName } from './origin-validation'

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

/** Runtime binding-site coordinates for one variable-origin claim. */
export interface VariableBindingSite {
  readonly scriptSourceId: string
  readonly bindingSiteId: string
  readonly origin: FeatureOrigin
}

/**
 *  Clears runtime origin claims (called when a new script run starts).
 */
export function clearOriginClaims(): void {
  claimedOrigins.clear()
  claimedBindings.clear()
}

/**
 * Claims a variable-derived origin for its exact binding point. The first birth
 * at `(scriptSourceId, bindingSiteId, origin)` is tracked; repeat instantiation
 * of the same binding point without a distinct explicit originKey is not
 * re-issued the same identity (returns false so callers mark no-tracking).
 * Different functions' same-named local `b` have distinct bindingSiteIds and
 * therefore never抢占 each other.
 * @param site - binding-site coordinates and `var:<name>` origin.
 * @returns true when this birth may use the origin.
 */
export function claimVariableBindingOrigin(site: VariableBindingSite): boolean {
  const key = `${site.scriptSourceId}\0${site.bindingSiteId}\0${site.origin}`
  if (claimedBindings.has(key)) return false
  claimedBindings.add(key)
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
  // R1.3: sibling derivations of one birth lineage may share an explicit
  // originKey (e.g. two branches split from the same root then re-unioned).
  // Any shared ancestor birthId proves common lineage.
  const sharesLineage =
    existing.birthId === birthId ||
    existing.lineage.has(birthId) ||
    ancestry.has(existing.birthId) ||
    [...ancestry].some((id) => existing.lineage.has(id))
  if (sharesLineage) {
    existing.lineage.add(birthId)
    for (const id of ancestry) existing.lineage.add(id)
    return
  }
  failTopo(
    'E_TOPO_ORIGIN_REBIND',
    `originKey ${JSON.stringify(originKey)} is already claimed by an unrelated topology lineage`,
    'use a different originKey for the new independent shape',
  )
}