/**
 * api/assembly/entities — assembly entity reference → SolverEntity extraction.
 *
 * Persistent references are `SelectorSpec`; runtime also accepts an `EntityRef`
 * or face/edge `Selection` bound to the member's current Shape snapshot.
 * Geometry is resolved from the current Shape and kernel; no legacy naming
 * journal or scored EntityRef resolution is involved.
 */

import type { Shape } from '../../shape/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { PartName } from '../../identity'
import type { SolverEntity } from './solvers/types'
import type { AxisHint } from '../../topology/naming/types'
import type { EntityKind, EntityRef as TopoEntityRef, SelectorSpec } from '../../topology/entity/types'
import { isEntityRef, entityRefOf, subHandlesOf } from '../../topology/entity/ref'
import { topoError } from '../../topology/entity/errors'
import { evaluateSelectorOrdinals } from '../../topology/selection'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import { faceGeom } from '../cadquery-selectors/entity'
import { isSelection, selectionRefsOf } from '../selection'
import type { EntityRef, AssemblyVec3, AssemblyTopoSelector } from './types'
import { FaijsError } from '../faijs-error'

/** 求解面需要的当前几何。 */
export interface ResolvedFaceGeometry {
  surfaceType?: string
  center: [number, number, number]
  normal: [number, number, number]
  axis?: AxisHint
}

/** 实体抽取环境：内核（null = 纯位姿/快照路径）+ 成员查找。 */
export interface EntityResolutionEnv {
  kernel: BrepEngineApi | null
  /** part 变量名 → 成员 Shape。 */
  memberOf: (part: string) => Shape | undefined
}

function kernelForShape(shape: Shape, env: EntityResolutionEnv): BrepEngineApi | null {
  if (env.kernel) return env.kernel
  try {
    return brepOf(shape) !== undefined ? getBrepApi() : null
  } catch {
    return null
  }
}

function isSelectorSpec(v: unknown): v is SelectorSpec {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    && typeof (v as { kind?: unknown }).kind === 'string'
    && typeof (v as { selector?: unknown }).selector === 'string'
}

/** Normalize persistent SelectorSpec or runtime EntityRef/Selection to one EntityRef. */
function selectorToEntity(
  target: AssemblyTopoSelector,
  shape: Shape,
  kind: EntityKind,
  what: string,
): TopoEntityRef {
  if (isEntityRef(target)) {
    if (target.kind !== kind) {
      throw topoError('E_ENTITY_KIND_MISMATCH', `${what}: expected ${kind} EntityRef (got ${target.kind})`)
    }
    if (target.shape !== shape) {
      throw topoError('E_ENTITY_FOREIGN_SHAPE', `${what}: EntityRef belongs to a different Shape snapshot`)
    }
    return target
  }
  if (isSelection(target)) {
    if (target.kind !== kind) {
      throw topoError('E_ENTITY_KIND_MISMATCH', `${what}: expected ${kind} Selection (got ${target.kind})`)
    }
    if (target.shape !== shape) {
      throw topoError('E_ENTITY_FOREIGN_SHAPE', `${what}: Selection belongs to a different Shape snapshot`)
    }
    if (target.count === 0) {
      throw topoError('E_SELECTION_EMPTY', `${what}: ${kind} Selection is empty`)
    }
    return selectionRefsOf(target)[0]!
  }
  if (!isSelectorSpec(target)) {
    throw topoError('E_SELECTION_BAD_INPUT', `${what}: expected { kind, selector }, EntityRef or Selection`)
  }
  if (target.kind !== kind) {
    throw topoError('E_ENTITY_KIND_MISMATCH', `${what}: expected ${kind} selector (got ${target.kind})`)
  }
  const { ordinals } = evaluateSelectorOrdinals(shape, kind, target.selector)
  if (ordinals.length === 0) {
    throw topoError('E_SELECTION_EMPTY', `${what}: selector ${JSON.stringify(target.selector)} matched no ${kind}`)
  }
  if (ordinals.length > 1) {
    throw topoError(
      'E_SELECTION_NOT_UNIQUE',
      `${what}: selector ${JSON.stringify(target.selector)} matched ${ordinals.length} ${kind} entities (use a selector matching exactly one)`,
    )
  }
  return entityRefOf(shape, kind, ordinals[0]!)
}

function handleOf(entity: TopoEntityRef): BrepHandle {
  const handles = subHandlesOf(entity.shape, entity.kind, 'assembly')
  const handle = handles[entity.ordinal]
  if (handle === undefined) {
    throw topoError('E_ENTITY_STALE', `assembly: ${entity.kind} ordinal ${entity.ordinal} is out of range`)
  }
  return handle
}

function snapshotFaceGeometry(face: { surfaceType?: string; center: AssemblyVec3; normal: AssemblyVec3 }): ResolvedFaceGeometry {
  return { surfaceType: face.surfaceType, center: face.center, normal: face.normal }
}

/**
 * Extract face geometry from a resolved EntityRef.
 * @param entity - resolved face EntityRef bound to the member Shape snapshot.
 * @param env - entity resolution environment providing the kernel and member lookup.
 * @param part - assembly member part name (used in diagnostics).
 * @returns face geometry (surface type, center, outward normal, optional axis).
 */
export function resolveEntityFaceGeometry(
  entity: TopoEntityRef,
  env: EntityResolutionEnv,
  part: PartName,
): ResolvedFaceGeometry {
  if (entity.kind !== 'face') {
    throw topoError('E_ENTITY_KIND_MISMATCH', `assembly: expected face EntityRef (got ${entity.kind})`)
  }
  const kernel = kernelForShape(entity.shape, env)
  if (!kernel) {
    throw topoError('E_TOPO_MESH_UNSUPPORTED', `face reference needs a BREP shape (part=${part})`)
  }
  const handle = handleOf(entity)
  const geom = faceGeom(handle)
  const c = geom.center()
  const owner = brepOf(entity.shape)
  const n = owner != null ? geom.direction(owner as BrepHandle) : null
  const surfaceType = String(kernel.surfaceType(handle)).toLowerCase()
  let axis: AxisHint | undefined
  const snap = kernel.surfaceData?.(handle)
  if (snap && (snap.kind === 'cylinder' || snap.kind === 'cone')) {
    axis = {
      origin: [snap.location.x, snap.location.y, snap.location.z],
      direction: [snap.axis.x, snap.axis.y, snap.axis.z],
    }
  }
  return {
    surfaceType,
    center: [c.x, c.y, c.z],
    normal: n ? [n.x, n.y, n.z] : [0, 0, 1],
    ...(axis ? { axis } : {}),
  }
}

function resolveFaceField(
  face: unknown,
  shape: Shape,
  env: EntityResolutionEnv,
  part: PartName,
  what: string,
): ResolvedFaceGeometry {
  const f = face as { selector?: unknown; center?: AssemblyVec3; normal?: AssemblyVec3; surfaceType?: string }
  if (isEntityRef(f) || isSelection(f) || isSelectorSpec(f)) {
    return resolveEntityFaceGeometry(selectorToEntity(f as AssemblyTopoSelector, shape, 'face', what), env, part)
  }
  if (f && typeof f === 'object' && 'selector' in f && f.selector !== undefined) {
    return resolveEntityFaceGeometry(
      selectorToEntity(f.selector as AssemblyTopoSelector, shape, 'face', what),
      env,
      part,
    )
  }
  if (f && typeof f === 'object' && f.center && f.normal) {
    return snapshotFaceGeometry({ surfaceType: f.surfaceType, center: f.center, normal: f.normal })
  }
  if (f && typeof f === 'object' && 'center' in f) {
    throw topoError('E_SELECTION_BAD_INPUT', `${what}: snapshot requires center and normal`)
  }
  throw topoError('E_SELECTION_BAD_INPUT', `${what}: face reference must be { selector }, EntityRef, Selection or a center/normal snapshot`)
}

/**
 * Convert resolved face geometry to a solver entity (plane or axis).
 * @param geom - resolved face geometry.
 * @returns solver entity (plane for planes, axis for cylinders/cones).
 */
function faceGeometryToSolverEntity(geom: ResolvedFaceGeometry): SolverEntity {
  const st = geom.surfaceType
  if (st === 'cylinder' || st === 'cone') {
    if (!geom.axis) {
      throw topoError('E_TOPO_MESH_UNSUPPORTED', `face needs an axis (surfaceType=${geom.surfaceType ?? 'unknown'}) but none is available`)
    }
    return { type: 'axis', origin: geom.axis.origin, direction: geom.axis.direction }
  }
  if (!st || st === 'plane') {
    return { type: 'plane', origin: geom.center, normal: geom.normal }
  }
  throw topoError('E_TOPO_MESH_UNSUPPORTED', `unsupported surface type for an assembly entity: ${st}`)
}

export { faceGeometryToSolverEntity }

/**
 * Resolve face geometry for a mate/align constraint reference (center + normal).
 * @param ref - constraint face reference carrying a part name and face reference.
 * @param env - entity resolution environment providing the kernel and member lookup.
 * @returns resolved face geometry of the referenced face.
 */
export function resolveFaceGeometryOfRef(ref: EntityRef, env: EntityResolutionEnv): ResolvedFaceGeometry {
  if (!ref || typeof ref !== 'object' || !('face' in ref)) {
    throw new FaijsError('E_ASSEMBLY_FACE_REFS_REQUIRED', '[assembly] mate/align constraints require face references on both sides', { hint: 'mate/align 约束要求两侧都提供面引用；用 cad.faces(part) 选择面后再传入。' })
  }
  const shape = env.memberOf(ref.part)
  if (!shape) throw new FaijsError('E_ASSEMBLY_UNKNOWN_PART', `[assembly] constraint references unknown part: ${ref.part}`, { hint: '装配约束引用了不存在的成员名：核对成员变量名拼写，或先将其加入 assembly。' })
  return resolveFaceField(ref.face, shape, env, ref.part, 'assembly face')
}

function resolveEdgeAxisFromRef(entity: TopoEntityRef, env: EntityResolutionEnv, part: PartName): AxisHint {
  if (entity.kind !== 'edge') {
    throw topoError('E_ENTITY_KIND_MISMATCH', `assembly: expected edge EntityRef (got ${entity.kind})`)
  }
  const kernel = kernelForShape(entity.shape, env)
  if (!kernel) {
    throw topoError('E_TOPO_MESH_UNSUPPORTED', `edge entity needs a BREP shape (part=${part})`)
  }
  const handle = handleOf(entity)
  const snap = kernel.curveData?.(handle)
  if (snap?.kind === 'line') {
    return {
      origin: [snap.point.x, snap.point.y, snap.point.z],
      direction: [snap.direction.x, snap.direction.y, snap.direction.z],
    }
  }
  if (snap?.kind === 'circle') {
    return {
      origin: [snap.center.x, snap.center.y, snap.center.z],
      direction: [snap.axis.x, snap.axis.y, snap.axis.z],
    }
  }
  throw topoError('E_TOPO_MESH_UNSUPPORTED', `edge ordinal ${entity.ordinal} is not a line or circle — no axis entity available`)
}

/**
 * Resolve a constraint entity reference to a solver entity.
 * @param ref - constraint entity reference (point, face, faceIndex, or edge).
 * @param env - entity resolution environment providing the kernel and member lookup.
 * @returns solver entity for coincidence/concentric/distance/angle constraints.
 */
export function resolveSolverEntity(ref: EntityRef, env: EntityResolutionEnv): SolverEntity {
  const shape = env.memberOf(ref.part)
  if (!shape) throw new FaijsError('E_ASSEMBLY_UNKNOWN_PART', `[assembly] constraint references unknown part: ${ref.part}`, { hint: '装配约束引用了不存在的成员名：核对成员变量名拼写，或先将其加入 assembly。' })

  if ('point' in ref) {
    return { type: 'point', origin: ref.point }
  }
  if ('face' in ref) {
    return faceGeometryToSolverEntity(resolveFaceGeometryOfRef(ref, env))
  }
  if ('faceIndex' in ref) {
    const faceCount = subHandlesOf(shape, 'face', 'assembly').length
    if (!Number.isInteger(ref.faceIndex) || ref.faceIndex < 1 || ref.faceIndex > faceCount) {
      throw topoError('E_SELECTION_OUT_OF_RANGE', `faceIndex ${ref.faceIndex} out of range (part ${ref.part} has ${faceCount} faces)`)
    }
    return faceGeometryToSolverEntity(
      resolveEntityFaceGeometry(entityRefOf(shape, 'face', ref.faceIndex - 1), env, ref.part),
    )
  }
  const edge = ref.edge
  if (edge && typeof edge === 'object' && 'axis' in edge && edge.axis) {
    return { type: 'axis', origin: edge.axis.origin, direction: edge.axis.direction }
  }
  if (edge && typeof edge === 'object' && 'selector' in edge && edge.selector !== undefined) {
    const entity = selectorToEntity(edge.selector as AssemblyTopoSelector, shape, 'edge', 'assembly edge')
    return { type: 'axis', ...resolveEdgeAxisFromRef(entity, env, ref.part) }
  }
  if (isEntityRef(edge) || isSelection(edge) || isSelectorSpec(edge)) {
    const entity = selectorToEntity(edge as AssemblyTopoSelector, shape, 'edge', 'assembly edge')
    return { type: 'axis', ...resolveEdgeAxisFromRef(entity, env, ref.part) }
  }
  throw topoError('E_SELECTION_BAD_INPUT', 'assembly edge reference must be { selector }, EntityRef, Selection or an axis snapshot')
}
