/**
 * topology/entity/ref — EntityRef 构造、结构判别、相等性与句柄读取。
 */

import type { Shape } from '../../shape/types'
import { brepOf, hasBrep, isShape } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import type { EntityKind, EntityRef } from './types'
import { topoError } from './errors'

/**
 * 是否为合法 EntityKind。
 * @param v - 待检查的值。
 * @returns v 为 'face' | 'edge' | 'vertex' 时为 true。
 */
export function isEntityKind(v: unknown): v is EntityKind {
  return v === 'face' || v === 'edge' || v === 'vertex'
}

function requireBrepHandle(shape: unknown, what: string): BrepHandle {
  if (!isShape(shape) || !hasBrep(shape)) {
    throw topoError(
      'E_TOPO_MESH_UNSUPPORTED',
      `${what}: entity topology queries require a BREP shape`,
      'only cad (BREP) shapes carry entity ordinals; cad_mesh shapes have no topology identity',
    )
  }
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) {
    throw topoError('E_TOPO_MESH_UNSUPPORTED', `${what}: shape has no attached BREP handle`)
  }
  return handle
}

/**
 * 内部辅助：取 owner Shape 某 kind 的子形状句柄数组；句柄失效/内核异常统一映射 E_ENTITY_STALE。
 *
 * @param shape - owner Shape（须已通过 BREP 检查，或此处一并检查）。
 * @param kind - 子形状种类。
 * @param what - 错误消息上下文。
 * @returns 0 基有序子形状句柄数组。
 */
export function subHandlesOf(shape: Shape, kind: EntityKind, what: string): BrepHandle[] {
  const handle = requireBrepHandle(shape, what)
  try {
    return getBrepApi().getSubShapes(handle, kind)
  } catch {
    throw topoError(
      'E_ENTITY_STALE',
      `${what}: shape BREP handle is stale and cannot enumerate ${kind} sub-shapes`,
      'recompute the selection on a live Shape',
    )
  }
}

/**
 * 构造一个绑定到 `shape` 快照的 EntityRef。
 * 校验顺序：kind → BREP → ordinal 整数与范围（越界/非整数/句柄失效抛 E_ENTITY_STALE）。
 * @param shape - owner Shape 快照。
 * @param kind - 实体种类。
 * @param ordinal - 0 基子形状序号。
 * @returns 绑定到该 Shape 快照的冻结 EntityRef。
 */
export function entityRefOf(shape: Shape, kind: EntityKind, ordinal: number): EntityRef {
  if (!isEntityKind(kind)) {
    throw topoError('E_SELECTOR_BAD_KIND', `kind must be 'face' | 'edge' | 'vertex' (got ${String(kind)})`)
  }
  const list = subHandlesOf(shape, kind, 'entityRefOf')
  if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal >= list.length) {
    throw topoError('E_ENTITY_STALE', `entityRefOf: ordinal ${ordinal} is out of range [0, ${list.length}) for ${kind}`)
  }
  return Object.freeze({ shape, kind, ordinal })
}

/**
 * EntityRef 结构判别（只校验结构，不强制 hasBrep / 越界——这些在解析处报对应错误码）。
 * @param v - 待判别的值。
 * @returns 结构符合 EntityRef 时为 true。
 */
export function isEntityRef(v: unknown): v is EntityRef {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const r = v as Partial<EntityRef>
  return (
    isShape(r.shape) &&
    isEntityKind(r.kind) &&
    typeof r.ordinal === 'number' &&
    Number.isInteger(r.ordinal) &&
    r.ordinal >= 0
  )
}

/**
 * 按 I3 比较两个 EntityRef 是否指向同一快照的同一实体。
 * @param a - 第一个 EntityRef。
 * @param b - 第二个 EntityRef。
 * @returns shape 对象身份、kind、ordinal 三者均相同时返回 true。
 */
export function sameEntityRef(a: EntityRef, b: EntityRef): boolean {
  return a.shape === b.shape && a.kind === b.kind && a.ordinal === b.ordinal
}

/**
 * 读取 EntityRef 在当前 Shape 快照中对应的内核句柄（`!== undefined` 判存活，brepkit 0 句柄合法）。
 * 越界或句柄失效抛 E_ENTITY_STALE。
 * @param ref - 目标 EntityRef。
 * @returns 对应的内核 BrepHandle。
 */
export function entityRefHandle(ref: EntityRef): BrepHandle {
  const list = subHandlesOf(ref.shape, ref.kind, 'entityHandle')
  if (!Number.isInteger(ref.ordinal) || ref.ordinal < 0 || ref.ordinal >= list.length) {
    throw topoError('E_ENTITY_STALE', `EntityRef ordinal ${ref.ordinal} is out of range [0, ${list.length}) for ${ref.kind}`)
  }
  return list[ref.ordinal]!
}

/**
 * 将一组句柄映射回 owner Shape 指定 kind 的 0 基 ordinal 列表（isSame 拓扑同一性判定，hash 分桶加速）。
 * 任一子句柄不属于 owner 的对应 kind 枚举时抛 E_ENTITY_STALE。
 * @param ownerShape - 目标 owner Shape 快照。
 * @param kind - 子形状种类。
 * @param handles - 待映射的内核句柄列表。
 * @returns owner 0 基 ordinal 升序去重列表。
 */
export function handlesToOwnerOrdinals(ownerShape: Shape, kind: EntityKind, handles: readonly BrepHandle[]): number[] {
  const ownerHandles = subHandlesOf(ownerShape, kind, 'owner ordinal mapping')
  const k = getBrepApi()
  const buckets = new Map<number, number[]>()
  for (let i = 0; i < ownerHandles.length; i++) {
    const h = ownerHandles[i]!
    const hash = k.hashCode(h, 1e9)
    const bucket = buckets.get(hash)
    if (bucket) bucket.push(i)
    else buckets.set(hash, [i])
  }
  const out = new Set<number>()
  for (const h of handles) {
    const bucket = buckets.get(k.hashCode(h, 1e9))
    let found: number | undefined
    if (bucket !== undefined) {
      for (const idx of bucket) {
        if (k.isSame(ownerHandles[idx]!, h)) {
          found = idx
          break
        }
      }
    }
    if (found === undefined) {
      throw topoError('E_ENTITY_STALE', `sub-shape handle does not belong to owner Shape's ${kind} enumeration`)
    }
    out.add(found)
  }
  return [...out].sort((a, b) => a - b)
}
