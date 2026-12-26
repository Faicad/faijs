/**
 * Unified fillet/chamfer edge input resolver.
 * Accepts runtime TopoKey, exported TopoKey (role string), legacy EdgeTopoRef,
 * Selection, selector strings, Edge Shape and 'all'. Bare numbers require allowOrdinals.
 */
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { Shape } from '../../shape/types'
import type { TopoKey } from '../../topology/journal/types'
import { failTopo } from '../../topology/journal/types'
import { importTopoKey, normalizeTopoKey } from '../../topology/journal/role'
import { resolveTopoKey } from '../../topology/journal/resolve-topo-key'
import { journalOfShape } from '../../topology/journal/shape-journal'
import { brepOf, isShape } from '../../shape'
import { TopoRefError, resolveTopoRef, type EdgeTopoRef, type ResolutionContext } from '../../topology/naming'
import { buildEdgeResolutionContext } from '../topo-resolve'
import { resolveEdgeSelection } from '../cadquery-selectors/edge'
import { isSelection, selectionHandles, SelectionEmptyError } from '../selection'
import { faijsError } from '../faijs-error'

/** ResolveEdgeInputsOptions declaration. */
export interface ResolveEdgeInputsOptions {
  readonly allowOrdinals?: boolean
  readonly opName?: string
}

/**
 *  Returns true when an edge entry is a runtime/exported TopoKey (has origin+role).
 * @param item - item value.
 * @returns item is TopoKey | { kind: 'edge'; origin: string; role: string }
 */
export function isTopoKeyEdgeEntry(item: unknown): item is TopoKey | { kind: 'edge'; origin: string; role: string } {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false
  const rec = item as Record<string, unknown>
  return rec.kind === 'edge' && typeof rec.origin === 'string' && rec.role !== undefined
}

/**
 *  Normalizes a runtime or exported TopoKey entry and requires kind==='edge'.
 * @param item - item value.
 * @param opName - consuming op name ('fillet' or 'chamfer') for parameter error codes.
 * @returns TopoKey
 */
export function toRuntimeEdgeTopoKey(item: unknown, opName: string = 'fillet'): TopoKey {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    failTopo('E_TOPO_ROLE_INVALID', 'edge entry must be an object')
  }
  const rec = item as Record<string, unknown>
  if (rec.kind !== 'edge') {
    // Known kinds such as 'face' in an edge slot are a parameter mismatch, not an unknown kind.
    throw faijsError(
      opName === 'chamfer' ? 'E_CHAMFER_BAD_EDGE_REF' : 'E_FILLET_BAD_EDGE_REF',
      `expected an edge TopoKey (kind:'edge'), got ${JSON.stringify(rec.kind)}`,
      { hint: '倒角/圆角的 edges 只接受边引用（kind: \'edge\'），请检查是否误传了面引用。' },
    )
  }
  if (typeof rec.role === 'string') {
    return importTopoKey({ kind: 'edge', origin: rec.origin as string, role: rec.role })
  }
  return normalizeTopoKey(rec, 'edge')
}

/**
 *  Returns normalized edge TopoKey entries from an edges input (for fillet role generation).
 * @param edges - edges value.
 * @returns TopoKey[]
 */
export function topoKeyEdgeEntries(edges: unknown): TopoKey[] {
  if (edges === undefined || edges === 'all') return []
  const list = Array.isArray(edges) ? edges : [edges]
  const out: TopoKey[] = []
  for (const item of list) {
    if (isTopoKeyEdgeEntry(item)) {
      try {
        out.push(toRuntimeEdgeTopoKey(item))
      } catch {
        // validation reports this path separately
      }
    }
  }
  return out
}

function dedupe(handles: readonly BrepHandle[], kernel: BrepEngineApi): BrepHandle[] {
  const out: BrepHandle[] = []
  for (const h of handles) if (!out.some((o) => kernel.isSame(o, h))) out.push(h)
  return out
}

/**
 * Resolves edge inputs to live handles against a target shape.
 * @param input - target solid shape.
 * @param edges - raw edges argument.
 * @param kernel - active BREP kernel.
 * @param opts - resolver options.
 * @returns deduplicated live edge handles.
 */
export function resolveEdgeInputsToHandles(
  input: Shape,
  edges: unknown,
  kernel: BrepEngineApi,
  opts?: ResolveEdgeInputsOptions,
): BrepHandle[] {
  const op = opts?.opName ?? 'fillet'
  const code = op === 'chamfer' ? 'E_CHAMFER_BAD_EDGE_REF' : 'E_FILLET_BAD_EDGE_REF'
  if (edges === undefined) {
    throw faijsError(code, `${op} requires at least one edge`, {
      hint: `${op} 至少选择一条边：传 edges:"all"、TopoKey、选择器数组、Edge Shape 或 cad.edges(shape)。`,
    })
  }
  const targetHandle = brepOf(input) as BrepHandle | undefined
  let ctx: ResolutionContext | undefined
  const getCtx = (): ResolutionContext | undefined => {
    if (ctx === undefined) ctx = buildEdgeResolutionContext(kernel, input as object)
    return ctx
  }
  if (edges === 'all') {
    const hs = resolveEdgeSelection(input, undefined) as BrepHandle[]
    return dedupe(hs, kernel)
  }
  const single = typeof edges === 'string' || isSelection(edges) || isShape(edges) || isTopoKeyEdgeEntry(edges)
  const list = single ? [edges] : (edges as unknown[])
  if (!Array.isArray(list) || list.length === 0) {
    throw faijsError(code, `${op} requires at least one edge`, {
      hint: `${op} 至少选择一条边：传 edges:"all"、TopoKey、选择器数组、Edge Shape 或 cad.edges(shape)。`,
    })
  }
  const out: BrepHandle[] = []
  const push = (h: BrepHandle): void => {
    if (!out.some((o) => kernel.isSame(o, h))) out.push(h)
  }
  for (const item of list) {
    if (isShape(item)) {
      if (typeof item === 'string') continue
      const eh = brepOf(item) as BrepHandle | undefined
      if (eh === undefined) {
        throw faijsError(code, `${op} edge Shape has no BREP handle`, { hint: '边必须带 BREP 句柄。' })
      }
      const t = String(kernel.shapeType(eh)).toLowerCase()
      if (t !== 'edge') {
        throw faijsError(code, `${op} edge entries must be Edge Shapes (got ${t || 'unknown'})`, {
          hint: '边条目必须是 Edge 形状（不能是数组、编号或普通对象）。',
        })
      }
      if (targetHandle === undefined) {
        throw faijsError(code, `${op} input is not BREP`, { hint: `${op} 输入必须是 BREP 实体。` })
      }
      const subEdges = kernel.getSubShapes(targetHandle, 'edge') as BrepHandle[]
      const owned = subEdges.some((se) => kernel.isSame(se, eh))
      for (const se of subEdges) { try { kernel.release(se) } catch { /* ignore */ } }
      if (!owned) {
        throw faijsError(`${op === 'chamfer' ? 'E_CHAMFER' : 'E_FILLET'}_EDGE_NOT_ON_SOLID`, `${op} edge Shape does not belong to the target solid`, {
          hint: '选中的边不属于目标实体：使用同一实体导出的边/选择器。',
        })
      }
      push(eh)
      continue
    }
    if (typeof item === 'string') {
      if (item.trim() === '') {
        throw faijsError(code, 'an edge selector string must not be empty', { hint: '选择器字符串不能为空。' })
      }
      const hs = resolveEdgeSelection(input, item) as BrepHandle[]
      if (hs.length === 0) {
        const total = targetHandle !== undefined ? kernel.subShapeCount(targetHandle, 'edge') : 0
        throw new SelectionEmptyError(`${op} selector "${item}": 0 of ${total} edges matched (examples: >Z, <Z, |Z)`)
      }
      for (const h of hs) push(h)
      continue
    }
    if (isSelection(item)) {
      if (item.kind !== 'edge') {
        throw faijsError(code, `${op} requires an edge Selection (got ${item.kind})`, {
          hint: `${op} 的边选择器必须来自 cad.edges(shape) 得到的 EdgeRef、选择器字符串或 "all"。`,
        })
      }
      if (item.count === 0) throw new SelectionEmptyError(op)
      for (const h of selectionHandles(item)) push(h)
      continue
    }
    if (typeof item === 'number') {
      if (!opts?.allowOrdinals) {
        throw faijsError(code, `${op} does not accept bare numeric ordinals by default`, {
          hint: `裸数字序号默认关闭；请传 TopoKey、选择器或 Edge Shape（仅在显式 allowOrdinals 下按 1 基序号兼容）。`,
        })
      }
      if (!Number.isInteger(item) || item < 1) {
        throw faijsError(code, 'an edge ordinal must be a positive integer (1-based)', {
          hint: '边序号必须是 1 基正整数。',
        })
      }
      if (targetHandle === undefined) {
        throw faijsError(code, `${op} input is not BREP`, { hint: '边选择器需要 BREP 实体输入；请传入由 cad.* 生成的实体形状。' })
      }
      const subEdges = kernel.getSubShapes(targetHandle, 'edge') as BrepHandle[]
      const h = subEdges[item - 1]
      for (const se of subEdges) { if (se !== h) { try { kernel.release(se) } catch { /* ignore */ } } }
      if (h === undefined) {
        throw new SelectionEmptyError(`${op} edge ordinal ${item}`)
      }
      push(h)
      continue
    }
    if (isTopoKeyEdgeEntry(item)) {
      const key = toRuntimeEdgeTopoKey(item, op)
      const resolved = resolveTopoKey(key, {
        shape: input,
        journal: journalOfShape(input),
        kernel,
      }) as BrepHandle
      push(resolved)
      continue
    }
    // Legacy EdgeTopoRef compatibility (faces pair) — thin bridge until callers migrate.
    if (item && typeof item === 'object' && (item as { kind?: unknown }).kind === 'edge') {
      const legacy = item as EdgeTopoRef
      if (Array.isArray(legacy.faces) && legacy.faces.length === 2) {
        const c = getCtx()
        if (!c) {
          throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', 'edge', `${op}: input has no role table for persistent edge refs`)
        }
        const r = resolveTopoRef(legacy, c)
        if (r.handle === undefined) {
          throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `${op}: edge resolved without handle`)
        }
        push(r.handle as BrepHandle)
        continue
      }
      throw faijsError(code, `${op} edge object must be a runtime TopoKey (kind, origin, role) or exported TopoKey`, {
        hint: '旧的只有 {faces} 的残缺对象已不受支持：请用 cad.topo(...) 构造 TopoKey。',
      })
    }
    throw faijsError(code, `${op} edge entry has unsupported type ${typeof item}`, {
      hint: `${op} 的边条目必须是 TopoKey、选择器字符串、Edge Shape、Selection 或 "all"。`,
    })
  }
  if (out.length === 0) {
    throw new SelectionEmptyError(op)
  }
  return dedupe(out, kernel)
}