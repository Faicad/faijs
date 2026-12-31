/**
 * api/selection-shape — Shape 级选择入口（cad.faces/edges/vertices、cad.explainSelection）
 *
 * low-level 求值在 `api/selection.ts`（不静态 import 到 `shape.ts`，避免运行时环）。
 * Shape 实例方法由 `selector-attach` 槽位驱动；本文件补函数式入口与 Shape/Selection 分派。
 */
import type { Shape } from '../shape/types'
import type { EntityKind } from '../topology/entity/types'
import { faijsError } from './faijs-error'
import type { SelectorKernelOptions } from '../topology/selection/selector-kernel'
import {
  Selection,
  explainSelectionObject,
  isSelection,
  selectFromSelection,
  selectionFromOwner,
  type ExplainOptions,
  type SelectorExplanation,
} from './selection'

function select(
  target: Shape | Selection,
  kind: EntityKind,
  selector: string | undefined,
  options: SelectorKernelOptions | undefined,
  what: string,
): Selection {
  const sel: unknown = selector === undefined ? '' : selector
  if (typeof sel !== 'string') {
    throw faijsError('E_SELECTOR_BAD_INPUT', `${what}: selector must be a string`, {
      hint: 'pass a selector string such as ">X" or "top", or an empty string for all',
    })
  }
  if (isSelection(target)) return selectFromSelection(target, kind, sel, options)
  return selectionFromOwner(target, kind, sel, options)
}

/**
 * Shape 或 Selection 上的全部面（可选选择器）。
 * @param target - Shape or parent Selection.
 * @param selector - optional selector (Z-up named views such as "top" supported).
 * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
 * @returns face Selection.
 */
export function faces(target: Shape | Selection, selector?: string, options?: SelectorKernelOptions): Selection {
  return select(target, 'face', selector, options, 'faces')
}

/**
 * Shape 或 Selection 上的全部边（可选选择器；保留接缝边）。
 * @param target - Shape or parent Selection.
 * @param selector - optional selector.
 * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
 * @returns edge Selection.
 */
export function edges(target: Shape | Selection, selector?: string, options?: SelectorKernelOptions): Selection {
  return select(target, 'edge', selector, options, 'edges')
}

/**
 * Shape 或 Selection 上的全部顶点（可选选择器）。
 * @param target - Shape or parent Selection.
 * @param selector - optional selector.
 * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
 * @returns vertex Selection.
 */
export function vertices(target: Shape | Selection, selector?: string, options?: SelectorKernelOptions): Selection {
  return select(target, 'vertex', selector, options, 'vertices')
}

/**
 * Explain a chainable Selection (equivalent to selection.explain()).
 * Returns lightweight diagnostics by default; pass `{ summarize: true }` to
 * include per-entity geometry summaries.
 * @param selection - chainable Selection.
 * @param options - optional summary projection options.
 * @returns selector explanation.
 */
export function explainSelection(selection: Selection, options?: ExplainOptions): SelectorExplanation {
  if (!isSelection(selection)) {
    throw faijsError('E_SELECTION_BAD_INPUT', 'input must be a Selection (use shape.faces(...).edges(...) or cad.edges(...))', {
      hint: 'pass a Selection produced by shape.faces(...), shape.edges(...), or cad.edges(...)',
    })
  }
  return explainSelectionObject(selection, options)
}
