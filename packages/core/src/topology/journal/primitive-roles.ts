/**
 * primitive-roles.ts — semantic face vocabulary for chain-root primitives.
 *
 * Maps a primitive's observed face geometry (surface type + outward normal) to
 * its structured semantic `RoleName`. Pure geometry-to-name lookup — no state,
 * no tables: the result feeds `buildPrimitiveBirthJournal` (TopoJournal) only.
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import { semantic, formatRoleName, type RoleName } from '../naming/role-name'
import { observeFaceGeom, type FaceGeomObs } from '../naming/geom-key'

/** 主轴判定阈值：abs(component) > 0.9 视为轴对齐。 */
export const AXIS_THRESHOLD = 0.9

/**
 * box 面：按外法向主轴给语义名。
 *
 * @param n - the outward normal of the face (unit length expected).
 * @returns the cardinal role (semantic 'top' etc.), or undefined when no axis dominates.
 */
export function boxRoleFromNormal(n: readonly [number, number, number]): RoleName | undefined {
  if (n[2] > AXIS_THRESHOLD) return semantic('top')
  if (n[2] < -AXIS_THRESHOLD) return semantic('bottom')
  if (n[1] > AXIS_THRESHOLD) return semantic('back')
  if (n[1] < -AXIS_THRESHOLD) return semantic('front')
  if (n[0] > AXIS_THRESHOLD) return semantic('right')
  if (n[0] < -AXIS_THRESHOLD) return semantic('left')
  return undefined
}

/** Z 轴端盖名：'+Z → top'、'-Z → bottom'（仅平面）。 */
function axialCapName(surfaceType: string, z: number): RoleName | undefined {
  if (surfaceType !== 'plane') return undefined
  if (z > AXIS_THRESHOLD) return semantic('top')
  if (z < -AXIS_THRESHOLD) return semantic('bottom')
  return undefined
}

function cylinderRole(surfaceType: string, z: number): RoleName | undefined {
  return axialCapName(surfaceType, z) ?? semantic('lateral')
}

function coneRole(surfaceType: string, z: number): RoleName | undefined {
  return axialCapName(surfaceType, z) ?? semantic('lateral')
}

function sphereRole(surfaceType: string): RoleName | undefined {
  return surfaceType === 'sphere' ? semantic('surface') : undefined
}

/**
 * wedge（三角楔体）：底板、左右端面（±X）与两片斜面（±Y 侧）。
 *
 * @param n - the outward normal of the face (unit length expected).
 * @returns the wedge role, or undefined when the normal is not recognized.
 */
export function wedgeRoleFromNormal(n: readonly [number, number, number]): RoleName | undefined {
  if (n[2] < -AXIS_THRESHOLD) return semantic('bottom')
  if (n[2] > AXIS_THRESHOLD) return semantic('top')
  if (n[0] > AXIS_THRESHOLD) return semantic('right')
  if (n[0] < -AXIS_THRESHOLD) return semantic('left')
  if (n[1] > 0.3) return semantic('back')
  if (n[1] < -0.3) return semantic('front')
  return undefined
}

/** Semantic face-name assigner keyed by primitive op name. */
export const PRIMITIVE_ROLE_ASSIGNERS: Record<
  string,
  (surfaceType: string, normal: readonly [number, number, number]) => RoleName | undefined
> = {
  box: (_surfaceType, normal) => boxRoleFromNormal(normal),
  makeBaseBox: (_surfaceType, normal) => boxRoleFromNormal(normal),
  cylinder: (surfaceType, normal) => cylinderRole(surfaceType, normal[2]),
  cone: (surfaceType, normal) => coneRole(surfaceType, normal[2]),
  sphere: (surfaceType, _normal) => sphereRole(surfaceType),
  torus: (_surfaceType, _normal) => semantic('surface'),
  ellipsoid: (_surfaceType, _normal) => semantic('surface'),
  wedge: (_surfaceType, normal) => wedgeRoleFromNormal(normal),
  screw: (surfaceType, normal) => cylinderRole(surfaceType, normal[2]),
}

/** A named face entry: role text → geometry hashes (input to the birth journal). */
export type PrimitiveRoleEntry = { readonly hashes: number[] }

/**
 * Statically assigns semantic roles to a primitive solid's faces.
 *
 * Semantic names win; faces without one stay out of the result (missing identity
 * is an explicit state). Duplicate semantic names keep the first face (unique
 * winner, G6). All handles obtained here are released before returning.
 *
 * @param kernel - the BREP kernel.
 * @param shape - the primitive solid.
 * @param opType - the primitive op name ('box' / 'cylinder' / ...).
 * @returns role text → hashes, for faces with a semantic name only.
 */
export function assignPrimitiveRoles(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  opType: string,
): Map<string, PrimitiveRoleEntry> {
  const roles = new Map<string, PrimitiveRoleEntry>()
  const assigner = PRIMITIVE_ROLE_ASSIGNERS[opType]
  const faceHandles = kernel.getSubShapes(shape, 'face')
  try {
    const hashes = kernel.subShapeHashes(shape, 'face', 2147483647)
    const obs: FaceGeomObs[] = faceHandles.map((f) => observeFaceGeom(kernel, f))
    for (let i = 0; i < faceHandles.length; i++) {
      const hint = obs[i]!
      const normal = hint.normal ?? [0, 0, 1]
      const surfaceType = hint.surfaceType ?? ''
      const semanticRole = assigner?.(surfaceType, normal)
      if (semanticRole === undefined || roles.has(formatRoleName(semanticRole))) continue
      roles.set(formatRoleName(semanticRole), { hashes: [hashes[i]!] })
    }
    return roles
  } finally {
    for (const h of faceHandles) {
      try { kernel.release(h) } catch { /* already released */ }
    }
  }
}