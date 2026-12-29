/**
 * Export-boundary variable-name registry and boundary renaming helpers.
 *
 * Runtime topology identity is the Shape object itself; variable names exist
 * only at the export/import boundary and never participate in identity comparison.
 */
export { renameOriginInSource } from '../../lang/rename-origin'
export { isValidVariableName, normalizeExportedOriginName, assertRuntimeOriginShape } from './origin-validation'

import type { ExportedTopoKey } from './types'
import { failTopo } from './types'
import { getRuntimeState } from '../../runtime-state'
import { isValidVariableName, normalizeExportedOriginName } from './origin-validation'

/**
 * Registers a Shape's canonical export variable name. At any moment one export
 * variable name binds to exactly one Shape; a legitimate derived write-back
 * (`x = fillet(x, ...)`) releases the old Shape first and then binds the new
 * Shape. A Shape's first binding is its canonical export name (alias bindings
 * do not overwrite it).
 * @param shape - Shape object owning the export name.
 * @param name - bare script variable name.
 */
export function bindShapeVariableName(shape: object, name: string): void {
  if (!isValidVariableName(name)) {
    failTopo('E_TOPO_ORIGIN_INVALID', `invalid variable binding name ${JSON.stringify(name)}`)
  }
  const st = getRuntimeState()
  const reverse = (st.exportNameToShape ??= new Map<string, object>())
  const existingOwner = reverse.get(name)
  if (existingOwner !== undefined && existingOwner !== shape) {
    failTopo(
      'E_TOPO_ORIGIN_REBIND',
      `variable ${JSON.stringify(name)} is already bound to a different Shape`,
      'only a derived write-back targeting the same variable may reuse its name; otherwise use a new variable name',
    )
  }
  const slot = st.slots.get(shape) ?? {}
  if (slot.exportName === undefined) {
    slot.exportName = name
    reverse.set(name, shape)
    st.slots.set(shape, slot)
  } else if (slot.exportName !== name) {
    const names = slot.exportNames ?? new Set<string>([slot.exportName])
    names.add(name)
    slot.exportNames = names
    st.slots.set(shape, slot)
  }
}

/**
 * Returns the canonical export variable name registered for a Shape, or undefined.
 * Throws E_TOPO_ORIGIN_AMBIGUOUS when invariant-breaking multiple names were recorded.
 * @param shape - Shape object.
 * @returns canonical variable name or undefined.
 */
export function shapeVariableNameOf(shape: object): string | undefined {
  const slot = getRuntimeState().slots.get(shape)
  if (slot?.exportName === undefined) return undefined
  if (slot.exportNames !== undefined && slot.exportNames.size > 1) {
    failTopo(
      'E_TOPO_ORIGIN_AMBIGUOUS',
      `Shape is registered under multiple export names: ${[...slot.exportNames].join(', ')}`,
      'a Shape must have exactly one canonical export variable name',
    )
  }
  return slot.exportName
}

/**
 * Resolves a canonical export variable name to its runtime Shape within the
 * current execution context. Used by `cad.importTopoKey`.
 * @param name - canonical export variable name.
 * @returns Shape object or undefined.
 */
export function shapeByExportName(name: string): object | undefined {
  return getRuntimeState().exportNameToShape?.get(name)
}

/**
 * Clears per-execution export-name reverse bindings (new script run / test recovery).
 * Shape slots keep their canonical export names.
 */
export function clearShapeExportNames(): void {
  getRuntimeState().exportNameToShape = new Map()
}

/**
 * Releases a Shape's canonical export name when a script variable is legitimately
 * rebound to a derived Shape (in-place writeback such as `part0 = cad.fillet(part0, ...)`).
 * The old Shape stops claiming the variable name so only the current value exports it.
 * @param shape - Shape whose export name is being superseded.
 */
export function releaseShapeExportName(shape: object): void {
  const st = getRuntimeState()
  const slot = st.slots.get(shape)
  if (slot !== undefined) {
    delete slot.exportName
    delete slot.exportNames
    st.slots.set(shape, slot)
  }
  const reverse = st.exportNameToShape
  if (reverse !== undefined) {
    for (const [name, owner] of reverse) {
      if (owner === shape) reverse.delete(name)
    }
  }
}

/**
 * Rewrites origin variable names in external exported JSON refs (including
 * nested Role TopoKey strings). Only operates on the export boundary.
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
  normalizeExportedOriginName(oldName)
  normalizeExportedOriginName(newName)
  const from = JSON.stringify(oldName)
  const to = JSON.stringify(newName)
  const rewriteRole = (text: string): string => text.replace(new RegExp(`"origin":${from}`, 'g'), `"origin":${to}`)
  return refs.map((ref) => ({
    kind: ref.kind,
    origin: ref.origin === oldName ? newName : ref.origin,
    role: rewriteRole(ref.role),
  }))
}
