/**
 * api/pmi/query — PMI query functions (cad namespace, non-op)
 *
 * PMI 查询走 `cad` 命名空间的普通函数（不是 op）。
 * - `pmiItems(shape, filter?)` — query PMI annotations by kind/target type.
 * - `pmiOn(shape, ref)` — query PMI annotations attached to a specific EntityRef.
 * - `pmiDatums(shape)` — query datum identifier → datum mapping.
 *
 * These are plain functions (not defineOp): they produce no Shape, consume
 * Shape as input, and return pure data. They are registered in the cad
 * namespace via api-namespace.ts.
 *
 * 设计文档：docs/plans/2026-10-31-faijs-pmi-design.md §3.3
 */

import type { Shape } from '../../shape/types'
import type { EntityKind } from '../../topology/entity/types'
import type { PmiTopologyTarget } from './types'
import { isEntityRef } from '../../topology/entity/ref'
import { isSelection, selectionRefsOf } from '../selection'
import { evaluateSelectorOrdinals } from '../../topology/selection'
import type {
  PmiItem, PmiDatum, PmiItemKind, PmiGeneralNote, PmiThreadHole,
  PmiGeneralSurfaceTexture, PmiLocalSurfaceTexture,
} from './types'
import { pmiOf } from './registry'

/**
 * 读 Shape 上的聚合标注（走注册表 + 血缘回溯，而非 Shape 字段）。
 *
 * 查询函数全部经过这一个口，保证「几何 op 之后标注还在」对 `pmiItems` /
 * `pmiOn` / `pmiDatums` / `pmiThreads` 一致生效。
 */
function itemsOf(shape: Shape): readonly PmiItem[] {
  return pmiOf(shape)?.items ?? []
}

// ── 辅助：判断 PMI item 的目标是否包含给定 ref ──

/**
 * Collect all EntityRef targets from a PmiItem.
 * Dimension has `targets[]`; GDT/Datum/localSurfaceTexture have `target`;
 * featureDesignation/note have an optional `target`; generalSurfaceTexture and
 * generalNote have none (drawing-level); ThreadHole 的 `target` 仅 BREP 链存在
 * （mesh 链靠 `axis` 定位）。
 */
function getTargets(item: PmiItem): readonly PmiTopologyTarget[] {
  switch (item.kind) {
    case 'dimension':
      return item.targets
    case 'gdt':
      return [item.target]
    case 'datum':
      return [item.target]
    case 'localSurfaceTexture':
      return [item.target]
    case 'featureDesignation':
    case 'localNote':
      return item.target ? [item.target] : []
    case 'generalSurfaceTexture':
    case 'generalNote':
      return []
    case 'threadHole':
      return item.target ? [item.target] : []
  }
}

/**
 * Check if two topology targets are the same (for BREP shapes by resolved ordinals /
 * by kind + faces for edge/vertex refs).
 *
 * Conservative comparison: for mesh shapes (no evaluation), compares the symbolic
 * SelectorSpec (`kind` + `selector`); for BREP shapes it evaluates ordinals.
 * pairs). This is sufficient for PMI query purposes — exact identity is not
 * required (the user passes the same EntityRef object that was used to attach).
 */
function targetKind(t: PmiTopologyTarget): EntityKind {
  if (isSelection(t)) return t.kind
  return t.kind
}

/** Resolved target descriptor: concrete ordinal on BREP, or symbolic selector on mesh. */
type ResolvedTarget =
  | { kind: EntityKind; ordinal: number }
  | { kind: EntityKind; selectorKey: string }

function resolveTargets(t: PmiTopologyTarget, shape: Shape): ResolvedTarget[] {
  if (isSelection(t)) {
    return selectionRefsOf(t).map((r) => ({ kind: r.kind, ordinal: r.ordinal }))
  }
  if (isEntityRef(t)) {
    return [{ kind: t.kind, ordinal: t.ordinal }]
  }
  const sel = t as { kind?: unknown; selector?: unknown }
  if (typeof sel?.selector === 'string' && typeof sel.kind === 'string') {
    const spec = t as { kind: EntityKind; selector: string }
    const key = JSON.stringify({ kind: spec.kind, selector: spec.selector })
    try {
      const ordinals = evaluateSelectorOrdinals(shape, spec.kind, spec.selector).ordinals
      return ordinals.map((ordinal) => ({ kind: spec.kind, ordinal }))
    } catch {
      return [{ kind: spec.kind, selectorKey: key }]
    }
  }
  return []
}

function targetMatches(a: ResolvedTarget, b: ResolvedTarget): boolean {
  if (a.kind !== b.kind) return false
  if ('selectorKey' in a || 'selectorKey' in b) {
    return 'selectorKey' in a && 'selectorKey' in b && a.selectorKey === b.selectorKey
  }
  return a.ordinal === b.ordinal
}

// ── 查询函数 ──

/**
 * Query PMI annotations on a shape, optionally filtered by kind or target type.
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name pmiItems
 * @returns PmiItem[] — matching PMI annotations.
 * @param shape - the shape to query. type:Shape required:true
 * @param filter - optional filter. type:object required:false
 * @example
 * const dims = cad.pmiItems(part0, { kind: 'dimension' })
 */
export function pmiItems(
  shape: Shape,
  filter?: { kind?: PmiItemKind; targetType?: EntityKind },
): PmiItem[] {
  return itemsOf(shape).filter((item) => {
    if (filter?.kind && item.kind !== filter.kind) return false
    if (filter?.targetType) {
      const targets = getTargets(item)
      return targets.some((t) => targetKind(t) === filter.targetType)
    }
    return true
  })
}

/**
 * Query all PMI annotations attached to a specific EntityRef.
 *
 * @group 查询
 * @inputs 2
 * @async false
 * @qual ok
 * @name pmiOn
 * @returns PmiItem[] — annotations attached to the given EntityRef.
 * @param shape - the shape to query. type:Shape required:true
 * @param ref - the topology reference (face/edge/vertex). type:EntityRef required:true
 * @example
 * const annos = cad.pmiOn(part0, cad.select(part0, { kind: 'face', selector: '>Z' }))
 */
export function pmiOn(shape: Shape, ref: PmiTopologyTarget): PmiItem[] {
  const wanted = resolveTargets(ref, shape)
  return itemsOf(shape).filter((item) => {
    const targets = getTargets(item)
    return targets.some((t) =>
      resolveTargets(t, shape).some((r) =>
        wanted.some((w) => targetMatches(w, r)),
      ),
    )
  })
}

/**
 * Query datum identifier → datum mapping.
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name pmiDatums
 * @returns Record<string, PmiDatum> — datum identifier → datum.
 * @param shape - the shape to query. type:Shape required:true
 * @example
 * const datums = cad.pmiDatums(part0)
 */
export function pmiDatums(shape: Shape): Record<string, PmiDatum> {
  const result: Record<string, PmiDatum> = {}
  for (const item of itemsOf(shape)) {
    if (item.kind === 'datum') {
      result[item.identifier] = item
    }
  }
  return result
}

/**
 * 查询螺纹孔标注（含底孔几何 + 后加工攻丝两组信息）。
 *
 * 便捷封装：等价 `pmiItems(shape, { kind: 'threadHole' })`，但返回精确类型。
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name pmiThreads
 * @returns PmiThreadHole[] — 该零件上的全部螺纹孔标注。
 * @param shape - the shape to query. type:Shape required:true
 * @example
 * const taps = cad.pmiThreads(part0)
 * console.log(cad.formatThreadHole(taps[0]))  // 'M6-6H ↓14（底孔 Φ5 ↓16，攻丝）'
 */
export function pmiThreads(shape: Shape): PmiThreadHole[] {
  return pmiItems(shape, { kind: 'threadHole' }) as PmiThreadHole[]
}

/**
 * 查询通用注释（整张图 / 整个零件适用；编号条目块或单条无编号要求）。
 *
 * 便捷封装：等价 `pmiItems(shape, { kind: 'generalNote' })`，但返回精确类型。
 * 这类条目无 `target` / `anchor`，渲染时进图纸的通用注释区，不参与视图归属打分。
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name pmiGeneralNotes
 * @returns PmiGeneralNote[] — 该零件上的全部通用注释。
 * @param shape - the shape to query. type:Shape required:true
 * @example
 * const blocks = cad.pmiGeneralNotes(part0)
 * console.log(cad.formatGeneralNote(blocks[0]))
 */
export function pmiGeneralNotes(shape: Shape): PmiGeneralNote[] {
  return pmiItems(shape, { kind: 'generalNote' }) as PmiGeneralNote[]
}

/**
 * 查询图样统一标注的表面结构（无拓扑目标，程序写入）。
 *
 * 便捷封装：等价 `pmiItems(shape, { kind: 'generalSurfaceTexture' })`。
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name pmiGeneralSurfaceTextures
 * @returns PmiGeneralSurfaceTexture[] — 该零件上的全部全局表面结构标注。
 * @param shape - the shape to query. type:Shape required:true
 * @example
 * const textures = cad.pmiGeneralSurfaceTextures(part0)
 */
export function pmiGeneralSurfaceTextures(shape: Shape): PmiGeneralSurfaceTexture[] {
  return pmiItems(shape, { kind: 'generalSurfaceTexture' }) as PmiGeneralSurfaceTexture[]
}

/**
 * 查询贴在具体面上的表面结构（AI 在 model 阶段写入）。
 *
 * 便捷封装：等价 `pmiItems(shape, { kind: 'localSurfaceTexture' })`。
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name pmiLocalSurfaceTextures
 * @returns PmiLocalSurfaceTexture[] — 该零件上的全部局部表面结构标注。
 * @param shape - the shape to query. type:Shape required:true
 * @example
 * const textures = cad.pmiLocalSurfaceTextures(part0)
 */
export function pmiLocalSurfaceTextures(shape: Shape): PmiLocalSurfaceTexture[] {
  return pmiItems(shape, { kind: 'localSurfaceTexture' }) as PmiLocalSurfaceTexture[]
}