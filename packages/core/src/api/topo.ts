/** cad.topo / cad.exportTopoKey / cad.importTopoKey — script topology entry points. */
import type { ExportedTopoKey, TopoKey } from '../topology/journal/types'
import { exportTopoKey, importTopoKey } from '../topology/journal/role'
import { shapeVariableNameOf } from '../topology/journal/origin'
import { getRuntimeState } from '../runtime-state'
import { isShape } from '../shape'

export { topo } from '../topology/journal/topo'
export { exportTopoKey }
export type { Role, TopoKey, TopoKeyKind, ExportedTopoKey } from '../topology/journal/types'

/**
 * Script-surface import of an exported topology key. Resolves names strictly
 * from the current script top-level Shape variable table and requires the
 * canonical export name to match.
 * @param exported - external ExportedTopoKey DTO.
 * @returns runtime TopoKey with Shape origin.
 */
export function scriptImportTopoKey(exported: ExportedTopoKey): TopoKey {
  return importTopoKey(exported, (name) => {
    const scope = getRuntimeState().scriptTopLevelScope
    const value = scope?.[name]
    if (!isShape(value)) return undefined
    if (shapeVariableNameOf(value) !== name) return undefined
    return value
  })
}
