/**
 * api/explain-selector — 只读诊断：解释单步选择器为什么选中这些实体
 *
 * 与 `Selection` 共用同一套当前态求值实现，不改变选择语义；不依赖构造历史。
 * 链式查询请用 `shape.faces(sel).edges(sel).explain()` 或 `cad.explainSelection(selection)`。
 *
 * @group 查询
 * @inputs 3
 * @async false
 * @qual ok
 * @name explainSelector
 * @returns SelectorExplanation 单步选择诊断（候选数、过滤/聚类明细与 trace；默认不投影选中实体几何摘要）。
 * @param of - 目标几何（BREP 实体）。type:Shape required:true
 * @param kind - 要选择的子实体类型：'face' | 'edge' | 'vertex'。type:string required:true
 * @param selector - 字符串选择器，如 '>Z[k]' / '>>Z[-1]' / 'top' / '|Z and %PLANE'。type:string required:true
 * @param options - 可选内核声明（OCCT-only 类型原子须显式传 `{ kernel: 'occt' }`）。type:object required:false
 * @param explainOptions - 可选摘要投影选项（默认 `{ summarize: false }`；传 `{ summarize: true }` 才返回 `selected` 几何摘要）。type:object required:false
 * @note 当前态纯几何诊断；mesh 输入主动抛 E_TOPO_MESH_UNSUPPORTED。
 * @example
 * const diag = cad.explainSelector(part, 'edge', '>>Z[-4]')
 * // diag.trace.detail.clusters 可见每一簇的 key 与数量
 * const withGeom = cad.explainSelector(part, 'face', '%BEZIER', { kernel: 'occt' }, { summarize: true })
 */
import type { Shape } from '../shape/types'
import type { EntityKind } from '../topology/entity/types'
import { evaluateSelectorOrdinals } from '../topology/selection'
import type { SelectorKernelOptions } from '../topology/selection/selector-kernel'
import {
  Selection,
  explainSelectionObject,
  type ExplainOptions,
  type SelectorExplanation,
  type SelectedEntitySummary,
} from './selection'

export type { ExplainOptions, SelectorExplanation, SelectedEntitySummary }

/**
 * Evaluate a single selector step and return filtered/clustered trace diagnostics.
 * Allows 0 matches (returns selectedCount: 0 without throwing).
 * @param of - owner Shape snapshot.
 * @param kind - entity kind.
 * @param selector - selector expression.
 * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
 * @param explainOptions - optional summary projection options (defaults to lightweight diagnostics).
 * @returns explanation with trace; `selected` is present only when `summarize: true`.
 */
export function explainSelector(
  of: Shape,
  kind: EntityKind,
  selector: string,
  options?: SelectorKernelOptions,
  explainOptions?: ExplainOptions,
): SelectorExplanation {
  const { ordinals, step } = evaluateSelectorOrdinals(of, kind, selector, undefined, options)
  const sel = new Selection(of, kind, ordinals, [{
    kind: step.kind,
    selector: step.selector,
    candidateCount: step.candidateCount,
    selectedCount: step.handles.length,
    trace: step.trace,
  }])
  return explainSelectionObject(sel, explainOptions)
}
