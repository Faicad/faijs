/**
 * api/internal/resolve-entity-inputs — 建模 op 拓扑实体槽位的统一解析器（方案 §2.5）。
 *
 * 统一输入 `EntityInput`：`EntityRef` / `Selection` / 非空选择器字符串（或槽位支持时的
 * `'all'` 哨兵）/ 递归数组。拓扑槽不再接受裸数字序号、独立 Edge/Face `Shape` 或旧
 * 旧拓扑引用字面量（一律 `E_SELECTION_BAD_INPUT`）。
 *
 * 判定顺序：① `spec.targetShape` BREP 检查（`E_TOPO_MESH_UNSUPPORTED`）→
 * ② 输入结构/槽位 kind 检查 → ③ 逐项解析（同快照直接取、跨快照按 allowCrossShapeEvolution
 * 走 `resolveEntity` 或拒绝）→ ④ 接缝/退化剔除 + ordinal 去重升序 + `allowEmpty` 空集判定。
 */

import type { Shape } from '../../shape/types'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { EntityKind, EntityRef } from '../../topology/entity/types'
import { subHandlesOf, isEntityRef } from '../../topology/entity/ref'
import { topoError } from '../../topology/entity/errors'
import { requireBrepOwner, requireEntityKind, evaluateSelectorOrdinals } from '../../topology/selection'
import { resolveEntity } from '../../topology/evolution/resolve'
import { Selection, isSelection, selectionRefsOf } from '../selection'

/** 建模 op 拓扑实体槽位的统一输入类型。 */
export type EntityInput =
  | EntityRef
  | Selection
  | string
  | readonly EntityInput[]

/** 实体槽位解析选项。 */
export interface EntitySlotSpec {
  /** 槽位名（错误消息上下文），如 `'fillet.edges'`。 */
  readonly name: string
  /** 期望实体种类。 */
  readonly kind: EntityKind
  /** 该槽位的宿主目标 Shape。 */
  readonly targetShape: Shape
  /** 是否接受 `'all'` 哨兵（默认 false）。 */
  readonly allowAll?: boolean
  /** 是否允许解析结果为空数组（默认 false；仅如 `shell.openFaces`）。 */
  readonly allowEmpty?: boolean
  /** 是否剔除接缝/退化边（只邻接 1 张面的边）。 */
  readonly rejectSeamOrDegenerate?: boolean
  /** 是否允许跨 Shape 演化解析（默认 true；false 时异快照引用抛 `E_ENTITY_FOREIGN_SHAPE`）。 */
  readonly allowCrossShapeEvolution?: boolean
}

/**
 * 计算 owner Shape 上接缝/退化边的 ordinal 集合。
 * 判据与 `selectors-to-refs.ts` 一致：边只邻接 1 张面即接缝/退化（同一面内重复出现只计一次）。
 */
function seamOrDegenerateOrdinals(shape: Shape, kind: EntityKind, edgeCount: number): Set<number> {
  const kernel = getBrepApi()
  const ownerEdgeHandles = subHandlesOf(shape, kind, 'seam check')
  const edgeOrdByHash = new Map<number, number[]>()
  for (let i = 0; i < ownerEdgeHandles.length; i++) {
    const h = ownerEdgeHandles[i]!
    const hc = kernel.hashCode(h, 1e9)
    const b = edgeOrdByHash.get(hc)
    if (b) b.push(i)
    else edgeOrdByHash.set(hc, [i])
  }

  const faceCount = new Int32Array(edgeCount)
  const faces = subHandlesOf(shape, 'face', 'seam check')
  for (const fh of faces) {
    const seenOnFace = new Set<number>()
    for (const eh of kernel.getSubShapes(fh, 'edge')) {
      const b = edgeOrdByHash.get(kernel.hashCode(eh, 1e9))
      if (!b) continue
      for (const ord of b) {
        if (seenOnFace.has(ord)) continue
        if (kernel.isSame(ownerEdgeHandles[ord]!, eh)) {
          seenOnFace.add(ord)
          break
        }
      }
    }
    for (const ord of seenOnFace) faceCount[ord] = (faceCount[ord] ?? 0) + 1
  }
  const seam = new Set<number>()
  for (let i = 0; i < edgeCount; i++) {
    if ((faceCount[i] ?? 0) < 2) seam.add(i)
  }
  return seam
}

function resolveSingleRef(item: EntityRef, spec: EntitySlotSpec): number {
  const allowCross = spec.allowCrossShapeEvolution !== false
  if (!allowCross && item.shape !== spec.targetShape) {
    throw topoError(
      'E_ENTITY_FOREIGN_SHAPE',
      `${spec.name}: EntityRef belongs to a different Shape snapshot and allowCrossShapeEvolution is false`,
    )
  }
  return resolveEntity(item, spec.targetShape, spec.kind).ordinal
}

/**
 * 解析建模 op 的拓扑实体槽位输入为 `targetShape` 上 0 基 ordinal 升序去重列表。
 * @param input - 槽位输入（EntityRef / Selection / 选择器字符串 / 'all' / 递归数组）。
 * @param spec - 槽位描述（name、kind、targetShape 与选项）。
 * @returns owner 0 基 ordinal 升序去重数组（长度为空与否按 allowEmpty 判定）。
 */
export function resolveEntityInput(input: unknown, spec: EntitySlotSpec): EntityRef[] {
  requireBrepOwner(spec.targetShape, spec.name)
  const kind = requireEntityKind(spec.kind)
  const ordinals = new Set<number>()
  const allowEmpty = spec.allowEmpty === true

  const visit = (value: unknown): void => {
    if (value === 'all') {
      if (spec.allowAll !== true) {
        throw topoError(
          'E_SELECTOR_BAD_INPUT',
          `${spec.name}: 'all' is not supported by this slot`,
          'pass a non-empty selector string, EntityRef or Selection for this slot',
        )
      }
      const count = subHandlesOf(spec.targetShape, kind, spec.name).length
      for (let i = 0; i < count; i++) ordinals.add(i)
      return
    }
    if (typeof value === 'string') {
      if (value.trim() === '') {
        throw topoError(
          'E_SELECTOR_BAD_INPUT',
          `${spec.name}: selector string must not be empty or blank`,
          `pass cad.faces/cad.edges/cad.select on targetShape, or 'all' when the slot allows it`,
        )
      }
      for (const ord of evaluateSelectorOrdinals(spec.targetShape, kind, value).ordinals) ordinals.add(ord)
      return
    }
    if (isSelection(value)) {
      if (value.kind !== kind) {
        throw topoError('E_ENTITY_KIND_MISMATCH', `${spec.name}: expected ${kind} Selection but got ${value.kind}`)
      }
      if (value.count === 0) return
      for (const r of selectionRefsOf(value)) ordinals.add(resolveSingleRef(r, spec))
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (isEntityRef(value)) {
      ordinals.add(resolveSingleRef(value, spec))
      return
    }
    throw topoError(
      'E_SELECTION_BAD_INPUT',
      `${spec.name}: unsupported ${kind} input (${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value})`,
      `pass an EntityRef, ${kind} Selection, non-empty selector string${spec.allowAll ? ", or 'all'" : ''}; standalone Edge/Face Shapes, numeric ordinals, and legacy EntityRefs are not accepted`,
    )
  }

  visit(input)

  let list = [...ordinals].sort((a, b) => a - b)
  if (spec.rejectSeamOrDegenerate === true && list.length > 0) {
    const seam = seamOrDegenerateOrdinals(spec.targetShape, kind, subHandlesOf(spec.targetShape, kind, spec.name).length)
    const filtered = list.filter((o) => !seam.has(o))
    if (filtered.length === 0 && !allowEmpty) {
      throw topoError(
        'E_SELECTION_EMPTY',
        `${spec.name}: all selected edges are seam or degenerate edges (only one adjacent face)`,
        'narrow the selector to non-seam edges or pass explicit non-seam edge EntityRefs',
      )
    }
    list = filtered
  }

  if (list.length === 0 && !allowEmpty) {
    const detail = typeof input === 'string' ? ` (selector ${JSON.stringify(input)})` : ''
    throw topoError(
      'E_SELECTION_EMPTY',
      `${spec.name}: selection resolved to 0 ${kind} entities${detail}`,
      `select at least one ${kind} on targetShape with a selector, EntityRef or Selection`,
    )
  }
  return list.map((ordinal) => Object.freeze({ shape: spec.targetShape, kind, ordinal }))
}

/**
 * op 参数自校验阶段的无目标 Shape 结构检查（边槽 fillet/chamfer 用）：
 * 省略/空数组报 `E_SELECTION_EMPTY`，空白串报 `E_SELECTOR_BAD_INPUT`，kind 不符报 `E_ENTITY_KIND_MISMATCH`，
 * 其余非 EntityInput 类型报 `E_SELECTION_BAD_INPUT`。
 * @param edges - 原始 edges 参数。
 * @param slotName - 槽位名（错误消息上下文）。
 * @param allowAll - 是否允许 `'all'` 哨兵。
 */
export function assertEdgeSlotInputShape(edges: unknown, slotName: string, allowAll = true): void {
  if (edges === undefined || (Array.isArray(edges) && edges.length === 0)) {
    throw topoError(
      'E_SELECTION_EMPTY',
      `${slotName}: edges is required and must select at least one edge${allowAll ? " (or 'all' for every non-seam edge)" : ''}`,
    )
  }
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (v.trim() === '') throw topoError('E_SELECTOR_BAD_INPUT', `${slotName}: selector string must not be empty or blank`)
      return
    }
    if (isSelection(v)) {
      if (v.kind !== 'edge') throw topoError('E_ENTITY_KIND_MISMATCH', `${slotName}: expected edge Selection (got ${v.kind})`)
      return
    }
    if (isEntityRef(v)) {
      if (v.kind !== 'edge') throw topoError('E_ENTITY_KIND_MISMATCH', `${slotName}: expected edge EntityRef (got ${v.kind})`)
      return
    }
    if (Array.isArray(v)) {
      for (const item of v) walk(item)
      return
    }
    throw topoError('E_SELECTION_BAD_INPUT', `${slotName}: unsupported edge entry (${v === null ? 'null' : typeof v})`)
  }
  walk(edges)
}

/**
 * 解析拓扑实体槽位输入为 `targetShape` 上的内核句柄列表（顺序与 `resolveEntityInput` ordinal 一致）。
 * @param input - 槽位输入。
 * @param spec - 槽位描述。
 * @param kernel - 可选指定枚举句柄所用的 BREP 内核（缺省用活动内核 getBrepApi()）。
 * @returns 与解析 ordinal 一一对应的内核句柄数组。
 */
export function resolveEntityInputToHandles(
  input: unknown,
  spec: EntitySlotSpec,
  kernel?: BrepEngineApi,
): BrepHandle[] {
  const refs = resolveEntityInput(input, spec)
  if (refs.length === 0) return []
  const k = kernel ?? getBrepApi()
  const solid = brepOf(spec.targetShape) as BrepHandle
  const handles = k.getSubShapes(solid, spec.kind)
  return refs.map((r) => {
    const h = handles[r.ordinal]
    if (h === undefined) {
      throw topoError('E_ENTITY_STALE', `${spec.name}: ordinal ${r.ordinal} has no live handle on targetShape`)
    }
    return h
  })
}
