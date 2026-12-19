/**
 * Construct-op role table production helper (WP-04B).
 *
 * When the kernel exposes no modification history for an op (loft/sweep on
 * occt-wasm 5.28), faijs still records a procedural role table so downstream
 * persistent TopoRefs and lineage queries see a root. Roles are deterministic
 * for a given face enumeration (`<op>:<i>`); they are stable while topology
 * structure stays unchanged, and intentionally do not claim cross-topology
 * matching.
 */
import { getCurrentStmt } from '../runtime-state'
import { runtimeLineage } from '../topology/naming/lineage'
import { formatRoleName, generated } from '../topology/naming/role-name'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'

/**
 * Record a procedural root roleTable for a construct op.
 * @param kernel - BREP kernel used to enumerate faces.
 * @param solid - result solid handle.
 * @param opName - op name used in generated role names.
 * @returns role name to face hash map.
 */
export function recordConstructRoles(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  opName: string,
): Map<string, number[]> {
  const roles = new Map<string, number[]>()
  const faceHandles = kernel.getSubShapes(solid, 'face')
  try {
    const hashes = kernel.subShapeHashes(solid, 'face', 2147483647)
    for (let i = 0; i < faceHandles.length; i++) {
      const h = hashes[i]
      if (h === undefined) continue
      roles.set(formatRoleName(generated(opName, i)), [h])
    }
  } finally {
    for (const h of faceHandles) {
      try { kernel.release(h) } catch { /* already released */ }
    }
  }
  const origin = String(getCurrentStmt()?.id ?? '')
  const table = new Map([[origin, roles]])
  const part = getCurrentStmt()?.outputs?.[0]
  runtimeLineage.recordOutput(origin as never, table, solid, part as never)
  return roles
}