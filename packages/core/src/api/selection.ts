/**
 * api/selection — 通用几何选择对象（CadQuery 风格 `shape.faces(sel).edges(sel)`）
 *
 * `Selection` 是选择器子系统的运行期值：保存当前 owner、候选实体类型的句柄集合
 * 以及每一步的 trace。它不是 Shape，不能参与几何导出或持久化；每次链式调用从
 * 当前选中集合收集子实体，再交给与 `resolveStepHandles` 相同的求值器过滤。
 *
 * 仅支持 BREP 精度链；mesh 产物在入口主动抛 E_SELECTOR_MESH_UNSUPPORTED。
 */
import type { BrepHandle } from '../brep/engine/types'
import { setSelectionFromOwner } from './internal/selector-attach'
import {
  edgeGeom,
  faceGeom,
  vertexGeom,
  type EntityGeom,
  type EntityKind,
  type ExprTrace,
  type P3,
  type StepTrace,
  gatherSubShapes,
  evaluateHandlesTrace,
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

/** Re-export the mesh-unsupported error from the leaf slot (P1-5 cycle break). */
export { SelectorMeshUnsupportedError } from './internal/selector-attach'

/** 空选择被几何 op 消费时的错误。 */
export class SelectionEmptyError extends Error {
  /** Error code. */
  readonly code = 'E_SELECTOR_EMPTY'
  constructor(what = 'selection') {
    super(`${what}: selection is empty`)
    this.name = 'SelectionEmptyError'
  }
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

/**
 * A chainable selection over sub-entities of one BREP owner.
 *
 * Instances are ephemeral script-run values (not Shape, not serializable).
 */
export class Selection {
  /** Owner BREP handle. */
  readonly _owner: BrepHandle
  /** Current entity kind. */
  readonly _kind: EntityKind
  /** Selected handles. */
  readonly _handles: BrepHandle[]
  /** Recorded narrowing steps. */
  readonly _steps: SelectionStepExplanation[]

  constructor(owner: BrepHandle, kind: EntityKind, handles: BrepHandle[], steps: SelectionStepExplanation[]) {
    this._owner = owner
    this._kind = kind
    this._handles = handles
    this._steps = steps
  }

  /** Currently selected entity kind. */
  get kind(): EntityKind { return this._kind }
  /** Number of selected entities. */
  get count(): number { return this._handles.length }

  /**
   * Narrow to faces.
   * @param selector - optional CadQuery selector.
   * @returns face Selection.
   */
  faces(selector?: string): Selection { return selectFromSelection(this, 'face', selector) }
  /**
   * Narrow to edges.
   * @param selector - optional CadQuery selector.
   * @returns edge Selection.
   */
  edges(selector?: string): Selection { return selectFromSelection(this, 'edge', selector) }
  /**
   * Narrow to vertices.
   * @param selector - optional CadQuery selector.
   * @returns vertex Selection.
   */
  vertices(selector?: string): Selection { return selectFromSelection(this, 'vertex', selector) }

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
 * Internal handles of a Selection (for op consumption after WP-04A).
 * @param sel - selection value.
 * @returns selected BREP handles.
 */
export function selectionHandles(sel: Selection): readonly BrepHandle[] {
  return sel._handles
}

/**
 * Collect sub-entities of `kind` from a Shape's owner handle and apply `selector`.
 * @param owner - owner BREP handle.
 * @param kind - entity kind.
 * @param selector - CadQuery selector.
 * @returns new Selection.
 */
export function selectionFromOwner(
  owner: BrepHandle,
  kind: EntityKind,
  selector = '',
): Selection {
  const gathered = gatherSubShapes([owner], kind)
  const step = evaluateHandlesTrace(owner, kind, gathered, selector)
  return new Selection(owner, kind, step.handles, [toStep(step)])
}

// Register the Shape-level selector implementation at module evaluation (same timing
// guarantee as api/modeling-attach.ts: the cad namespace loads before any op executes).
setSelectionFromOwner(selectionFromOwner)

/**
 * Continue a chain from an existing Selection.
 * @param parent - parent Selection.
 * @param kind - entity kind.
 * @param selector - CadQuery selector.
 * @returns new Selection.
 */
export function selectFromSelection(
  parent: Selection,
  kind: EntityKind,
  selector = '',
): Selection {
  const gathered = gatherSubShapes(parent._handles, kind)
  const step = gathered.length === 0
    ? { kind, selector, candidateCount: 0, handles: [] as BrepHandle[], trace: null }
    : evaluateHandlesTrace(parent._owner, kind, gathered, selector)
  return new Selection(parent._owner, kind, step.handles, [...parent._steps, toStep(step)])
}

/**
 * Build the plain-data explanation for a Selection.
 * @param sel - selection value.
 * @returns selector explanation.
 */
export function explainSelectionObject(sel: Selection): SelectorExplanation {
  const steps = sel._steps.map((s) => ({ ...s }))
  const last = steps[steps.length - 1]
  const kind = last?.kind ?? sel._kind
  const selected = sel._handles.map((h) => summarizeEntity(kind, h, sel._owner))
  return {
    kind,
    selector: last?.selector ?? '',
    candidateCount: last?.candidateCount ?? sel._handles.length,
    selectedCount: sel._handles.length,
    trace: last?.trace ?? null,
    steps,
    selected,
  }
}

/**
 * Single-step explanation over an owner handle (shared by explainSelector).
 * @param owner - owner BREP handle.
 * @param kind - entity kind.
 * @param selector - CadQuery selector.
 * @returns selector explanation.
 */
export function explainOwnerSelection(
  owner: BrepHandle,
  kind: EntityKind,
  selector: string,
): SelectorExplanation {
  return explainSelectionObject(selectionFromOwner(owner, kind, selector))
}

/** Re-export selector types for Shape-level wrapper modules. */
export type { EntityKind }
export type { AtomTrace, ExprTrace, StepTrace } from './cadquery-selectors/index'