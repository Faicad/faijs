/**
 * capture-topo-ref.ts — build a TopoRef from a naming row.
 *
 * R4.2: naming rows carry only `{ topoKey, hint }`; no hint/face-list fallback.
 */
import { TopoRefError, type EdgeNaming, type FaceNaming, type TopoRef, type VertexNaming } from './types'

/**
 * Returns the durable runtime TopoKey of a naming row; throws E_TOPO_NOT_FOUND when null.
 * @param row - naming row (face, edge, or vertex).
 * @returns the runtime TopoKey.
 */
export function captureTopoRef(row: FaceNaming | EdgeNaming | VertexNaming): TopoRef {
  if (row.topoKey === null || row.topoKey === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', row.hint.kind, 'naming row has no durable topoKey (untracked or split)')
  }
  return row.topoKey
}
