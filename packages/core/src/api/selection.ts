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
import { getBrepApi } from '../brep/handle-bridge'
import type { BrepHandle, BrepSurfaceSnapshot } from '../brep/engine/types'
import type { EntityKind, EntityRef } from '../topology/entity/types'
import { handlesToOwnerOrdinals, subHandlesOf } from '../topology/entity/ref'
import { topoError } from '../topology/entity/errors'
import { evaluateSelectorOrdinals, requireBrepOwner, requireEntityKind, requireSelectorString } from '../topology/selection'
import { assertPositionalKernelOptions, type SelectorKernelOptions } from '../topology/selection/selector-kernel'
import { setSelectionFromOwner } from './internal/selector-attach'
import {
  edgeGeomType,
  faceGeomType,
  orientedFaceNormal,
  type ExprTrace,
  type P3,
  type StepTrace,
  gatherSubShapes,
} from './cadquery-selectors/index'

/** Fields that an explain summary row may project from the kernel. */
export type ExplainField = 'hash' | 'center' | 'direction' | 'geomType'

/** Options for `explain()` / `explainSelection()` / `explainSelector()`. */
export interface ExplainOptions {
  /** Project per-entity geometry summaries into `selected`. Default: false. */
  summarize?: boolean
  /** Which summary fields to project when `summarize` is true. Default: all fields. */
  fields?: readonly ExplainField[]
}

/** 选中实体的几何摘要（与选择器谓词同源投影）。 */
export interface SelectedEntitySummary {
  kind: EntityKind
  /** Owner Shape 0 基 ordinal. */
  ordinal: number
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
  /** True when `selected` geometry summaries were projected. */
  summarized: boolean
  /** Present only when `summarized` is true. */
  selected?: SelectedEntitySummary[]
}

const ALL_EXPLAIN_FIELDS: readonly ExplainField[] = ['hash', 'center', 'direction', 'geomType']
const EXPLAIN_FIELD_SET = new Set<string>(ALL_EXPLAIN_FIELDS)

interface NormalizedExplainOptions {
  summarize: boolean
  fields: readonly ExplainField[]
}

function assertExplainOptions(options: unknown): NormalizedExplainOptions {
  if (options === undefined) return { summarize: false, fields: ALL_EXPLAIN_FIELDS }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw topoError('E_SELECTOR_BAD_INPUT', 'explain options: expected an object when provided')
  }
  const raw = options as { summarize?: unknown; fields?: unknown }
  let summarize = false
  if (raw.summarize !== undefined) {
    if (typeof raw.summarize !== 'boolean') {
      throw topoError('E_SELECTOR_BAD_INPUT', `explain options: summarize must be a boolean (got ${typeof raw.summarize})`)
    }
    summarize = raw.summarize
  }
  let fields = ALL_EXPLAIN_FIELDS
  if (raw.fields !== undefined) {
    if (!Array.isArray(raw.fields)) {
      throw topoError('E_SELECTOR_BAD_INPUT', 'explain options: fields must be an array when provided')
    }
    for (const field of raw.fields) {
      if (typeof field !== 'string' || !EXPLAIN_FIELD_SET.has(field)) {
        throw topoError('E_SELECTOR_BAD_INPUT', `explain options: unknown field ${JSON.stringify(field)}`)
      }
    }
    fields = [...raw.fields] as ExplainField[]
  }
  return { summarize, fields }
}

/**
 * Lazy projection of one selected entity onto its kernel-derived geometry.
 * A single instance shares per-entity work (notably edge parameter midpoint)
 * between center and direction; it must not be cached across calls.
 * @internal
 */
export interface ProjectedEntity {
  hash(): number
  center(): P3
  direction(): P3 | null
  geomType(): string | undefined
}

/**
 * Build the shared lazy geometry projection used by explain summaries and
 * `cad.selectionGeometry`.
 * @internal
 * @param kind - entity kind.
 * @param handle - kernel entity handle.
 * @param owner - owner BREP handle.
 * @returns lazy projection for one entity.
 */
/**
 * Exact closed-form centroid for a regular planar polygon (n >= 8 vertices).
 * Many-extruded-profile caps have 1000+ boundary edges which make the kernel's
 * face center-of-mass integration expensive; for a regular polygon the vertex
 * average is the exact centroid. Returns undefined unless the vertices pass
 * strict regularity checks (equal radii, equal angular spacing, coplanar), so
 * arbitrary planar faces still go through the kernel.
 */
function fastFaceCenter(
  k: ReturnType<typeof getBrepApi>,
  handle: BrepHandle,
  vertexCache?: Map<BrepHandle, P3>,
): P3 | undefined {
  const verts = k.getSubShapes(handle, 'vertex')
  const n = verts.length
  const vertexPoint = (v: BrepHandle): P3 => {
    const cached = vertexCache?.get(v)
    if (cached !== undefined) return cached
    const p = copyP3(k.vertexPosition(v))
    vertexCache?.set(v, p)
    return p
  }
  if (n === 4) {
    const p0 = vertexPoint(verts[0]!)
    const p1 = vertexPoint(verts[1]!)
    const p2 = vertexPoint(verts[2]!)
    const p3 = vertexPoint(verts[3]!)
    const scale = Math.max(
      1,
      Math.abs(p0.x), Math.abs(p0.y), Math.abs(p0.z),
      Math.abs(p1.x), Math.abs(p1.y), Math.abs(p1.z),
      Math.abs(p2.x), Math.abs(p2.y), Math.abs(p2.z),
      Math.abs(p3.x), Math.abs(p3.y), Math.abs(p3.z),
    )
    const tol = 1e-11 * scale
    const sameMid = (a: typeof p0, b: typeof p0, c: typeof p0, d: typeof p0): boolean =>
      Math.abs((a.x + b.x) - (c.x + d.x)) <= tol &&
      Math.abs((a.y + b.y) - (c.y + d.y)) <= tol &&
      Math.abs((a.z + b.z) - (c.z + d.z)) <= tol
    if (sameMid(p0, p1, p2, p3)) return copyP3({ x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2, z: (p0.z + p1.z) / 2 })
    if (sameMid(p0, p2, p1, p3)) return copyP3({ x: (p0.x + p2.x) / 2, y: (p0.y + p2.y) / 2, z: (p0.z + p2.z) / 2 })
    if (sameMid(p0, p3, p1, p2)) return copyP3({ x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2, z: (p0.z + p3.z) / 2 })
    return undefined
  }
  if (n < 8) return undefined
  const pts: P3[] = []
  let cx = 0
  let cy = 0
  let cz = 0
  for (const vtx of verts) {
    const p = vertexPoint(vtx)
    pts.push(p)
    cx += p.x
    cy += p.y
    cz += p.z
  }
  cx /= n
  cy /= n
  cz /= n
  const vx: number[] = []
  const vy: number[] = []
  const vz: number[] = []
  let radius = 0
  for (const p of pts) {
    const x = p.x - cx
    const y = p.y - cy
    const z = p.z - cz
    vx.push(x)
    vy.push(y)
    vz.push(z)
    radius = Math.max(radius, Math.hypot(x, y, z))
  }
  if (!(radius > 0)) return undefined
  const tol = 1e-11 * Math.max(1, radius)
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(vx[i]!, vy[i]!, vz[i]!)
    if (Math.abs(r - radius) > tol) return undefined
  }
  // Plane normal from a non-degenerate pair of radial vectors.
  let nx = 0
  let ny = 0
  let nz = 0
  for (let i = 1; i < n; i++) {
    nx = vy[0]! * vz[i]! - vz[0]! * vy[i]!
    ny = vz[0]! * vx[i]! - vx[0]! * vz[i]!
    nz = vx[0]! * vy[i]! - vy[0]! * vx[i]!
    if (Math.hypot(nx, ny, nz) > tol * radius) break
  }
  const nlen = Math.hypot(nx, ny, nz)
  if (!(nlen > 0)) return undefined
  nx /= nlen
  ny /= nlen
  nz /= nlen
  for (let i = 0; i < n; i++) {
    const offPlane = vx[i]! * nx + vy[i]! * ny + vz[i]! * nz
    if (Math.abs(offPlane) > tol) return undefined
  }
  const e1x = vx[0]! / radius
  const e1y = vy[0]! / radius
  const e1z = vz[0]! / radius
  const e2x = ny * e1z - nz * e1y
  const e2y = nz * e1x - nx * e1z
  const e2z = nx * e1y - ny * e1x
  const angles: number[] = []
  for (let i = 0; i < n; i++) {
    angles.push(Math.atan2(vx[i]! * e2x + vy[i]! * e2y + vz[i]! * e2z, vx[i]! * e1x + vy[i]! * e1y + vz[i]! * e1z))
  }
  angles.sort((a, b) => a - b)
  const expectedGap = (2 * Math.PI) / n
  const angleTol = 1e-11
  for (let i = 0; i < n; i++) {
    const next = i + 1 < n ? angles[i + 1]! : angles[0]! + 2 * Math.PI
    if (Math.abs(next - angles[i]! - expectedGap) > angleTol) return undefined
  }
  return { x: cx, y: cy, z: cz }
}

class LazyEntityProjection implements ProjectedEntity {
  private readonly k = getBrepApi()
  private edgeMid: number | undefined
  private faceType: string | undefined
  private surfaceSnapChecked = false
  private surfaceSnap: BrepSurfaceSnapshot | undefined
  constructor(
    private readonly kind: EntityKind,
    private readonly handle: BrepHandle,
    private readonly owner: BrepHandle,
    private readonly vertexCache?: Map<BrepHandle, P3>,
  ) {}

  private surfaceSnapshot(): BrepSurfaceSnapshot | undefined {
    if (!this.surfaceSnapChecked) {
      this.surfaceSnapChecked = true
      if (this.k.surfaceData !== undefined) {
        try {
          this.surfaceSnap = this.k.surfaceData(this.handle)
        } catch {
          this.surfaceSnap = undefined
        }
      }
    }
    return this.surfaceSnap
  }

  private midParam(): number {
    if (this.edgeMid === undefined) {
      const cp = this.k.curveParameters(this.handle)
      this.edgeMid = (cp.first + cp.last) / 2
    }
    return this.edgeMid
  }

  private surfaceType(): string {
    if (this.faceType === undefined) this.faceType = this.k.surfaceType(this.handle)
    return this.faceType
  }

  hash(): number {
    return this.k.hashCode(this.handle, 1e9)
  }

  center(): P3 {
    const k = this.k
    if (this.kind === 'face') {
      const fast = fastFaceCenter(k, this.handle, this.vertexCache)
      if (fast !== undefined) return fast
      return copyP3(k.surfaceCenterOfMass(this.handle))
    }
    if (this.kind === 'edge') return copyP3(k.curvePointAtParam(this.handle, this.midParam()))
    return copyP3(k.vertexPosition(this.handle))
  }

  direction(): P3 | null {
    const k = this.k
    if (this.kind === 'face') {
      const snap = this.surfaceSnapshot()
      if (snap !== undefined && snap.kind === 'plane' && snap.isDirect !== undefined) {
        const ori = k.shapeOrientation(this.handle)
        if (ori === 'forward' || ori === 'reversed') {
          const flip = snap.isDirect === (ori === 'reversed')
          const s = flip ? -1 : 1
          return { x: snap.normal.x * s, y: snap.normal.y * s, z: snap.normal.z * s }
        }
      }
      return orientedFaceNormal(k, this.handle, this.owner, this.surfaceType())
    }
    if (this.kind === 'edge') return copyP3(k.curveTangent(this.handle, this.midParam()))
    return null
  }

  geomType(): string | undefined {
    const k = this.k
    if (this.kind === 'face') {
      const snap = this.surfaceSnapshot()
      if (snap !== undefined) return faceGeomType(snap.kind)
      return faceGeomType(this.surfaceType())
    }
    if (this.kind === 'edge') return edgeGeomType(k.curveType(this.handle))
    return undefined
  }
}

function copyP3(p: { x: number; y: number; z: number }): P3 {
  return { x: p.x, y: p.y, z: p.z }
}

/**
 * Create a lazy per-entity geometry projection shared by explain summaries and
 * `selectionGeometry`; each quantity is computed only when read.
 * @param kind - entity kind.
 * @param handle - kernel sub-shape handle.
 * @param owner - owner Shape handle.
 * @param vertexCache - per-call vertex position cache shared across entities (never global).
 * @returns memoized projection for one entity.
 */
export function projectedEntity(
  kind: EntityKind,
  handle: BrepHandle,
  owner: BrepHandle,
  vertexCache?: Map<BrepHandle, P3>,
): ProjectedEntity {
  return new LazyEntityProjection(kind, handle, owner, vertexCache)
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

function summarizeEntity(
  kind: EntityKind,
  handle: BrepHandle,
  owner: BrepHandle,
  ordinal: number,
  wanted: ReadonlySet<ExplainField>,
  vertexCache: Map<BrepHandle, P3>,
): SelectedEntitySummary {
  const projection = projectedEntity(kind, handle, owner, vertexCache)
  const out: Partial<SelectedEntitySummary> & { kind: EntityKind; ordinal: number } = { kind, ordinal }
  if (wanted.has('hash')) out.hash = projection.hash()
  if (wanted.has('center')) out.center = projection.center()
  if (wanted.has('direction')) out.direction = projection.direction()
  if (wanted.has('geomType')) {
    const geomType = projection.geomType()
    if (geomType !== undefined) out.geomType = geomType
  }
  return out as SelectedEntitySummary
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
   * Explain every step; returns lightweight diagnostics by default.
   * Pass `{ summarize: true }` to include per-entity geometry summaries;
   * use `cad.selectionGeometry(sel)` for geometry measurements on a selection.
   * @param options - optional summary projection options (defaults to `{ summarize: false }`).
   * @returns selector explanation.
   */
  explain(options?: ExplainOptions): SelectorExplanation { return explainSelectionObject(this, options) }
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
 * @param options - summary projection options (defaults to lightweight diagnostics without `selected`).
 * @returns selector explanation.
 */
export function explainSelectionObject(sel: Selection, options?: ExplainOptions): SelectorExplanation {
  const opts = assertExplainOptions(options)
  const steps = sel._steps.map((s) => ({ ...s }))
  const last = steps[steps.length - 1]
  const kind = last?.kind ?? sel.kind
  const ownerHandle = requireBrepOwner(sel.shape, 'explain')
  const base = {
    kind,
    selector: last?.selector ?? '',
    candidateCount: last?.candidateCount ?? sel.count,
    selectedCount: sel.count,
    trace: last?.trace ?? null,
    steps,
  }
  if (!opts.summarize) {
    return { ...base, summarized: false }
  }
  if (sel.count === 0) {
    return { ...base, summarized: true, selected: [] }
  }
  const handles = selectionHandles(sel)
  const refs = selectionRefsOf(sel)
  const wanted = new Set<ExplainField>(opts.fields)
  const vertexCache = new Map<BrepHandle, P3>()
  const selected = handles.map((handle, i) =>
    summarizeEntity(sel.kind, handle, ownerHandle, refs[i]!.ordinal, wanted, vertexCache),
  )
  return { ...base, summarized: true, selected }
}

/**
 * Single-step explanation over an owner Shape snapshot (shared by explainSelector).
 * @param shape - owner Shape snapshot.
 * @param kind - entity kind.
 * @param selector - selector string.
 * @param options - optional kernel options.
 * @param explainOptions - optional summary projection options.
 * @returns selector explanation.
 */
export function explainOwnerSelection(
  shape: Shape,
  kind: EntityKind,
  selector: string,
  options?: SelectorKernelOptions,
  explainOptions?: ExplainOptions,
): SelectorExplanation {
  return explainSelectionObject(selectionFromOwner(shape, kind, selector, options), explainOptions)
}

/** Re-export selector types for Shape-level wrapper modules. */
export type { EntityKind }
export type { AtomTrace, ExprTrace, StepTrace } from './cadquery-selectors/index'
