/**
 * api/selection — 通用几何选择对象（CadQuery 风格 `shape.faces(sel).edges(sel)`）
 *
 * `Selection` 是绑定在 owner Shape 快照上的实体引用集合（0 基 ordinal 升序去重）+
 * 选择器步骤 trace。它不是 Shape，不能参与几何导出或持久化；链式调用从当前选中集合
 * 收集目标 kind 的子实体、映射回 owner 快照的 ordinal 后求值。
 *
 * 仅支持 BREP 精度链；mesh 产物在入口主动抛 E_TOPO_MESH_UNSUPPORTED。
 * `nth`/`first`/`items` 位置访问依赖引擎枚举顺序，必须显式传 `{ kernel: 'occt' }`。
 */
import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import type { EntityKind, EntityRef } from '../topology/entity/types'
import { handlesToOwnerOrdinals, subHandlesOf } from '../topology/entity/ref'
import { topoError } from '../topology/entity/errors'
import { evaluateSelectorOrdinals, requireBrepOwner, requireEntityKind, requireSelectorString } from '../topology/selection'
import { assertPositionalKernelOptions, type SelectorKernelOptions } from '../topology/selection/selector-kernel'
import { setSelectionFromOwner } from './internal/selector-attach'
import {
  edgeGeom,
  faceGeom,
  vertexGeom,
  type EntityGeom,
  type ExprTrace,
  type P3,
  type StepTrace,
  gatherSubShapes,
} from './cadquery-selectors/index'

/** 选中实体的几何摘要（与选择器谓词同源投影）。 */
export interface SelectedEntitySummary {
  kind: EntityKind
  /** 内核 hash（仅本次运行内用于区分实体，非可重放身份）。 */
  hash: number
  center: P3
  /** face 为外法向、edge 为中点切向；vertex 为 null。 */
  direction: P3 | null
  /** 内核几何类型（PLANE / CYLINDER / LINE / CIRCLE …）。 */
  geomType?: string
}

/** 一步选择的诊断记录。 */
export interface SelectionStepExplanation {
  kind: EntityKind
  selector: string
  candidateCount: number
  selectedCount: number
  trace: ExprTrace | null
}

/** 完整选择解释（单步 `explainSelector` 或链式 `explainSelection`）。 */
export interface SelectorExplanation extends SelectionStepExplanation {
  steps: SelectionStepExplanation[]
  selected: SelectedEntitySummary[]
}

function toStep(s: StepTrace): SelectionStepExplanation {
  return {
    kind: s.kind,
    selector: s.selector,
    candidateCount: s.candidateCount,
    selectedCount: s.handles.length,
    trace: s.trace,
  }
}

function summarizeEntity(kind: EntityKind, handle: BrepHandle, owner: BrepHandle): SelectedEntitySummary {
  const g: EntityGeom =
    kind === 'face' ? faceGeom(handle) : kind === 'edge' ? edgeGeom(handle) : vertexGeom(handle)
  const direction = g.direction(owner)
  const geomType = g.geomType()
  return {
    kind,
    hash: g.hash(),
    center: g.center(),
    direction: direction ?? null,
    ...(geomType === undefined ? {} : { geomType }),
  }
}

function ordinalRefsOf(sel: Selection): readonly EntityRef[] {
  const ordinals = (sel as unknown as { _ordinals: readonly number[] })._ordinals
  return ordinals.map((o) => Object.freeze({ shape: sel.shape, kind: sel.kind, ordinal: o }))
}

/**
 * A chainable selection over sub-entities of one BREP owner Shape snapshot.
 *
 * Instances are ephemeral script-run values (not Shape, not serializable).
 */
export class Selection {
  /** Owner Shape snapshot (object identity = snapshot identity). */
  readonly shape: Shape
  /** Currently selected entity kind. */
  readonly kind: EntityKind

  private readonly _ordinals: number[]
  /** Recorded narrowing steps (internal helper access for trace/explain). */
  readonly _steps: SelectionStepExplanation[]

  constructor(shape: Shape, kind: EntityKind, ordinals: readonly number[], steps: SelectionStepExplanation[]) {
    if (shape === null || typeof shape !== 'object') {
      throw topoError('E_SELECTION_BAD_INPUT', 'Selection: shape must be a Shape object')
    }
    const validKind = requireEntityKind(kind)
    for (const o of ordinals) {
      if (!Number.isInteger(o) || o < 0) {
        throw topoError('E_ENTITY_STALE', `Selection: ordinal must be a non-negative integer (got ${o})`)
      }
    }
    this.shape = shape
    this.kind = validKind
    this._ordinals = [...new Set(ordinals)].sort((a, b) => a - b)
    this._steps = steps.map((s) => ({ ...s }))
  }

  private _itemAt(index: number): EntityRef {
    return Object.freeze({ shape: this.shape, kind: this.kind, ordinal: this._ordinals[index]! })
  }

  /** Number of selected entities. */
  get count(): number { return this._ordinals.length }

  /**
   * 选中实体的 EntityRef 数组（依赖引擎枚举顺序，仅允许在 OCCT 下显式声明后使用）。
   * @param options - 内核声明，位置访问必须传 `{ kernel: 'occt' }`。
   * @returns 新的只读 EntityRef 数组。
   */
  items(options?: SelectorKernelOptions): readonly EntityRef[] {
    assertPositionalKernelOptions(options)
    return ordinalRefsOf(this)
  }

  /**
   * 最小 ordinal 的实体引用（仅 OCCT 位置访问；空选择抛 E_SELECTION_EMPTY）。
   * @param options - 内核声明，位置访问必须传 `{ kernel: 'occt' }`。
   * @returns 第一个 EntityRef。
   */
  first(options?: SelectorKernelOptions): EntityRef {
    assertPositionalKernelOptions(options)
    if (this._ordinals.length === 0) {
      throw topoError('E_SELECTION_EMPTY', 'first(): selection is empty')
    }
    return this._itemAt(0)
  }

  /**
   * 0 基下标取单个实体引用（仅 OCCT 位置访问；非整数、负数或越界抛 E_SELECTION_OUT_OF_RANGE）。
   * @param index - 0 基整数下标。
   * @param options - 内核声明，位置访问必须传 `{ kernel: 'occt' }`。
   * @returns 对应位置的 EntityRef。
   */
  nth(index: number, options?: SelectorKernelOptions): EntityRef {
    assertPositionalKernelOptions(options)
    if (!Number.isInteger(index) || index < 0 || index >= this._ordinals.length) {
      throw topoError('E_SELECTION_OUT_OF_RANGE', `nth(${index}): index out of range for selection of size ${this._ordinals.length}`)
    }
    return this._itemAt(index)
  }

  /**
   * 要求唯一命中并返回该实体引用；0 条抛 E_SELECTION_EMPTY，>1 条抛 E_SELECTION_NOT_UNIQUE。
   * @returns 唯一命中的 EntityRef。
   */
  unique(): EntityRef {
    if (this._ordinals.length === 0) {
      throw topoError('E_SELECTION_EMPTY', 'unique(): selection is empty')
    }
    if (this._ordinals.length > 1) {
      throw topoError('E_SELECTION_NOT_UNIQUE', `unique(): selection has ${this._ordinals.length} matches (ordinals ${this._ordinals.slice(0, 20).join(', ')})`)
    }
    return this._itemAt(0)
  }

  /**
   * Narrow to faces.
   * @param selector - optional selector.
   * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
   * @returns face Selection.
   */
  faces(selector?: string, options?: SelectorKernelOptions): Selection { return selectFromSelection(this, 'face', selector, options) }
  /**
   * Narrow to edges.
   * @param selector - optional selector.
   * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
   * @returns edge Selection.
   */
  edges(selector?: string, options?: SelectorKernelOptions): Selection { return selectFromSelection(this, 'edge', selector, options) }
  /**
   * Narrow to vertices.
   * @param selector - optional selector.
   * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
   * @returns vertex Selection.
   */
  vertices(selector?: string, options?: SelectorKernelOptions): Selection { return selectFromSelection(this, 'vertex', selector, options) }

  /**
   * Explain every step and the final selected entities.
   * @returns selector explanation.
   */
  explain(): SelectorExplanation { return explainSelectionObject(this) }
}

/**
 * Type guard for runtime Selection values.
 * @param v - value to test.
 * @returns true when v is a Selection.
 */
export function isSelection(v: unknown): v is Selection {
  return v instanceof Selection
}

/**
 * 内部 ordinal 顺序访问器，不经脚本面 kernel 门禁（供 op 槽位、PMI、装配等内部链路消费已构造的 Selection）。
 * @internal
 * @param sel - 已构造的 Selection。
 * @returns 升序去重的只读 EntityRef 数组（新数组）。
 */
export function selectionRefsOf(sel: Selection): readonly EntityRef[] {
  return ordinalRefsOf(sel)
}

/**
 * Handles of a Selection's current ordinals on `sel.shape` (helper for legacy op consumption; not an identity carrier).
 * @param sel - selection value.
 * @returns selected BREP handles in ordinal ascending order.
 */
export function selectionHandles(sel: Selection): readonly BrepHandle[] {
  const all = subHandlesOf(sel.shape, sel.kind, 'selectionHandles')
  return selectionRefsOf(sel).map((r) => {
    const h = all[r.ordinal]
    if (h === undefined) throw topoError('E_ENTITY_STALE', `Selection ordinal ${r.ordinal} is out of range`)
    return h
  })
}

/**
 * Collect sub-entities of `kind` from a Shape snapshot and apply `selector`.
 * @param shape - owner Shape snapshot.
 * @param kind - entity kind.
 * @param selector - selector string (empty = all).
 * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
 * @returns new Selection.
 */
export function selectionFromOwner(
  shape: Shape,
  kind: EntityKind,
  selector = '',
  options?: SelectorKernelOptions,
): Selection {
  const { ordinals, step } = evaluateSelectorOrdinals(shape, kind, selector, undefined, options)
  return new Selection(shape, kind, ordinals, [toStep(step)])
}

// Register the Shape-level selector implementation at module evaluation (same timing
// guarantee as api/modeling-attach.ts: the cad namespace loads before any op executes).
setSelectionFromOwner(selectionFromOwner)

/**
 * Continue a chain from an existing Selection; resulting items remain bound to `parent.shape`.
 * @param parent - parent Selection.
 * @param kind - entity kind.
 * @param selector - selector string.
 * @param options - optional kernel options (`{ kernel: 'occt' }` for OCCT-only selectors).
 * @returns new Selection.
 */
export function selectFromSelection(
  parent: Selection,
  kind: EntityKind,
  selector = '',
  options?: SelectorKernelOptions,
): Selection {
  requireEntityKind(kind)
  requireSelectorString(selector)
  const parentOwnerHandles = subHandlesOf(parent.shape, parent.kind, 'Selection chain')
  const pickedHandles = selectionRefsOf(parent).map((r) => {
    const h = parentOwnerHandles[r.ordinal]
    if (h === undefined) throw topoError('E_ENTITY_STALE', `Selection ordinal ${r.ordinal} is out of range`)
    return h
  })
  const gathered = gatherSubShapes(pickedHandles, kind)
  const candidateOrdinals = handlesToOwnerOrdinals(parent.shape, kind, gathered)
  const { ordinals, step } = evaluateSelectorOrdinals(parent.shape, kind, selector, candidateOrdinals, options)
  return new Selection(parent.shape, kind, ordinals, [...parent._steps, toStep(step)])
}

/**
 * Build the plain-data explanation for a Selection.
 * @param sel - selection value.
 * @returns selector explanation.
 */
export function explainSelectionObject(sel: Selection): SelectorExplanation {
  const steps = sel._steps.map((s) => ({ ...s }))
  const last = steps[steps.length - 1]
  const kind = last?.kind ?? sel.kind
  const ownerHandle = requireBrepOwner(sel.shape, 'explain')
  const ownerKindHandles = subHandlesOf(sel.shape, kind, 'explain')
  const handles = selectionRefsOf(sel).map((r) => {
    const h = ownerKindHandles[r.ordinal]
    if (h === undefined) throw topoError('E_ENTITY_STALE', `Selection ordinal ${r.ordinal} is out of range`)
    return h
  })
  const selected = handles.map((h) => summarizeEntity(kind, h, ownerHandle))
  return {
    kind,
    selector: last?.selector ?? '',
    candidateCount: last?.candidateCount ?? sel.count,
    selectedCount: sel.count,
    trace: last?.trace ?? null,
    steps,
    selected,
  }
}

/**
 * Single-step explanation over an owner Shape snapshot (shared by explainSelector).
 * @param shape - owner Shape snapshot.
 * @param kind - entity kind.
 * @param selector - selector string.
 * @param options - optional kernel options.
 * @returns selector explanation.
 */
export function explainOwnerSelection(
  shape: Shape,
  kind: EntityKind,
  selector: string,
  options?: SelectorKernelOptions,
): SelectorExplanation {
  return explainSelectionObject(selectionFromOwner(shape, kind, selector, options))
}

/** Re-export selector types for Shape-level wrapper modules. */
export type { EntityKind }
export type { AtomTrace, ExprTrace, StepTrace } from './cadquery-selectors/index'
