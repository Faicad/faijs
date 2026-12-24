/**
 * api/selection-shape — Shape 级选择入口（cad.faces/edges/vertices、cad.explainSelection）
 *
 * low-level 句柄求值在 `api/selection.ts`（不依赖 shape.ts，避免运行时环）。
 * Shape 实例方法由 shape.ts 直接调用 `selectionFromOwner`；本文件补函数式入口
 * 与 Shape/Selection 目标分派。
 */
import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { brepOf, hasBrep } from '../shape'
import { faijsError } from './faijs-error'
import {
  Selection,
  SelectorMeshUnsupportedError,
  explainSelectionObject,
  isSelection,
  selectFromSelection,
  selectionFromOwner,
  type EntityKind,
  type SelectorExplanation,
} from './selection'

function ownerOf(shape: Shape, what: string): BrepHandle {
  if (!hasBrep(shape)) throw new SelectorMeshUnsupportedError(what)
  const owner = brepOf(shape) as BrepHandle | undefined
  if (owner === undefined) throw new SelectorMeshUnsupportedError(what)
  return owner
}

function select(target: Shape | Selection, kind: EntityKind, selector: string | undefined, what: string): Selection {
  const sel = selector ?? ''
  if (typeof sel !== 'string') {
    throw faijsError('E_SELECTOR_BAD_INPUT', `${what}: selector must be a string`, {
      hint: 'pass a selector string such as ">X", "face(0)", or an empty string for all',
    })
  }
  if (isSelection(target)) return selectFromSelection(target, kind, sel)
  return selectionFromOwner(ownerOf(target as Shape, what), kind, sel)
}

/**
 * Shape 或 Selection 上的全部面（可选 CadQuery 选择器）。
 * @param target - Shape or parent Selection.
 * @param selector - optional CadQuery selector.
 * @returns face Selection.
 */
export function faces(target: Shape | Selection, selector?: string): Selection {
  return select(target, 'face', selector, 'faces')
}

/**
 * Shape 或 Selection 上的全部边（可选 CadQuery 选择器）。
 * @param target - Shape or parent Selection.
 * @param selector - optional CadQuery selector.
 * @returns edge Selection.
 */
export function edges(target: Shape | Selection, selector?: string): Selection {
  return select(target, 'edge', selector, 'edges')
}

/**
 * Shape 或 Selection 上的全部顶点（可选 CadQuery 选择器）。
 * @param target - Shape or parent Selection.
 * @param selector - optional CadQuery selector.
 * @returns vertex Selection.
 */
export function vertices(target: Shape | Selection, selector?: string): Selection {
  return select(target, 'vertex', selector, 'vertices')
}

/**
 * Explain a chainable Selection (equivalent to selection.explain()).
 * @param selection - chainable Selection.
 * @returns selector explanation.
 */
export function explainSelection(selection: Selection): SelectorExplanation {
  if (!isSelection(selection)) {
    throw faijsError('E_SELECTION_BAD_INPUT', 'input must be a Selection (use shape.faces(...).edges(...) or cad.edges(...))', {
      hint: 'pass a Selection produced by shape.faces(...), shape.edges(...), or cad.edges(...)',
    })
  }
  return explainSelectionObject(selection)
}