/**
 * api/explain-selector — 只读诊断：解释单步 CadQuery 选择器为什么选中这些实体
 *
 * 与 `Selection` / `resolveStepHandles` 共用同一套求值实现，不改变选择语义；
 * 不依赖 roleTable，可解释 loft/revolve 等无名几何。链式查询请用
 * `shape.faces(sel).edges(sel).explain()` 或 `cad.explainSelection(selection)`。
 *
 * @group 查询
 * @inputs 3
 * @async false
 * @qual ok
 * @name explainSelector
 * @returns SelectorExplanation 单步选择诊断（候选数、过滤/聚类明细与选中实体摘要）。
 * @param of - 目标几何（BREP 实体）。type:Shape required:true
 * @param kind - 要选择的子实体类型：'face' | 'edge' | 'vertex'。type:string required:true
 * @param selector - CadQuery 字符串选择器，如 '>Z[k]' / '>>Z[-1]' / '|Z and %PLANE'。type:string required:true
 * @note 仅解释几何选择结果，不建立/查询 role 血统；mesh 输入主动抛 E_SELECTOR_MESH_UNSUPPORTED。
 * @example
 * const diag = cad.explainSelector(part, 'edge', '>>Z[-4]')
 * // diag.trace.detail.clusters 可见每一簇的 key 与数量
 */
import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { brepOf, hasBrep } from '../shape'
import { faijsError } from './faijs-error'
import {
  SelectorMeshUnsupportedError,
  explainOwnerSelection,
  type EntityKind,
  type SelectedEntitySummary,
  type SelectorExplanation,
} from './selection'

export type { SelectorExplanation, SelectedEntitySummary }

/**
 * Evaluate a single selector step and return filtered/clustered trace diagnostics.
 * @param of - owner shape.
 * @param kind - entity kind.
 * @param selector - CadQuery selector expression.
 * @returns explanation with selected entities and trace.
 */
export function explainSelector(of: Shape, kind: EntityKind, selector: string): SelectorExplanation {
  if (kind !== 'face' && kind !== 'edge' && kind !== 'vertex') {
    throw faijsError('E_SELECTOR_BAD_KIND', `kind must be 'face' | 'edge' | 'vertex' (got ${String(kind)})`, {
      hint: "pass 'face', 'edge', or 'vertex' as the entity kind",
    })
  }
  if (typeof selector !== 'string') {
    throw faijsError('E_SELECTOR_BAD_INPUT', 'selector must be a string', {
      hint: 'pass a selector expression string (e.g. ">X", "face(0)")',
    })
  }
  if (!hasBrep(of)) throw new SelectorMeshUnsupportedError('explainSelector')
  const owner = brepOf(of) as BrepHandle | undefined
  if (owner === undefined) throw new SelectorMeshUnsupportedError('explainSelector')
  return explainOwnerSelection(owner, kind, selector)
}