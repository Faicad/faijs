/**
 * api/entity — 当前态单值实体选择、通用选择器与当前态拓扑关系查询。
 *
 * 全部接口只看当前 Shape 快照的几何与拓扑邻接，不读取构造历史或 lineage；
 * 非 BREP 输入统一抛 E_TOPO_MESH_UNSUPPORTED。
 */
import type { Shape } from '../shape/types'
import { isShape } from '../shape'
import { getBrepApi } from '../brep/handle-bridge'
import type { BrepHandle } from '../brep/engine/types'
import type { EntityKind, EntityRef, SelectorSpec } from '../topology/entity/types'
import { entityRefOf, isEntityRef, subHandlesOf, handlesToOwnerOrdinals } from '../topology/entity/ref'
import { topoError } from '../topology/entity/errors'
import { requireBrepOwner, requireEntityKind } from '../topology/selection'
import type { SelectorKernelOptions } from '../topology/selection/selector-kernel'
import { lineageOfShape } from '../topology/evolution/lineage'
import { Selection, isSelection, selectionFromOwner, selectionRefsOf } from './selection'
import { edge as curveEdge } from './curve-sketch'

function selectorArg(selector: string | undefined): string {
  return selector === undefined ? '' : selector
}

/**
 * 当前态面单选（selector 缺省/空白时要求全部面中唯一）。
 * @param shape - BREP Shape 快照。
 * @param selector - 选择器表达式（如 'top'）。
 * @param options - 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`）。
 * @returns 唯一命中的面 EntityRef。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name face
 * @example
 * const topFace = cad.face(part, 'top')
 */
export function face(shape: Shape, selector?: string, options?: SelectorKernelOptions): EntityRef {
  return selectionFromOwner(shape, 'face', selectorArg(selector), options).unique()
}

/**
 * 当前态边单选（selector 缺省/空白时要求全部边中唯一）。
 * 脚本面 `cad.edge` 同时兼容两顶点构造直线边 `cad.edge(v1, v2)` 的调用形式。
 * @param shape - BREP Shape 快照。
 * @param selector - 选择器表达式。
 * @param options - 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`）。
 * @returns 唯一命中的边 EntityRef。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name edge
 * @example
 * const topEdge = cad.edge(part, '>Z and |X')
 */
export function edge(shape: Shape, selector?: string, options?: SelectorKernelOptions): EntityRef {
  return selectionFromOwner(shape, 'edge', selectorArg(selector), options).unique()
}

/**
 * `cad.edge` 命名空间绑定：`(Shape, string?)` 走当前态边单选；其余 `(v1, v2)` 形式委托原曲线构造 op。
 * 这样保留既有 `cad.edge([0,0,0], [10,0,0])` 曲线脚本而不与单选查询冲突。
 * @param a - Shape（查询）或顶点 Shape/Vec3（曲线构造）。
 * @param b - 选择器字符串或第二顶点。
 * @param options - 可选内核声明（仅查询分支可用，曲线构造分支传 options 抛 E_SELECTOR_BAD_INPUT）。
 * @returns 边 EntityRef 或曲线 Shape。
 */
export function edgeEntityOrCurve(a: unknown, b?: unknown, options?: SelectorKernelOptions): unknown {
  if (isShape(a) && (b === undefined || typeof b === 'string')) {
    return edge(a, b, options)
  }
  if (options !== undefined) {
    throw topoError('E_SELECTOR_BAD_INPUT', 'cad.edge(v1, v2): curve construction does not accept selector kernel options')
  }
  return curveEdge(a as Shape, b as Shape)
}

/**
 * 当前态顶点单选（selector 缺省/空白时要求全部顶点中唯一）。
 * @param shape - BREP Shape 快照。
 * @param selector - 选择器表达式。
 * @param options - 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`）。
 * @returns 唯一命中的顶点 EntityRef。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name vertex
 * @example
 * const v = cad.vertex(part, '>Z and >X')
 */
export function vertex(shape: Shape, selector?: string, options?: SelectorKernelOptions): EntityRef {
  return selectionFromOwner(shape, 'vertex', selectorArg(selector), options).unique()
}

/**
 * 按 `{ kind, selector }` 在当前 Shape 上通用求值；0 匹配返回空 Selection（不抛错）。
 * @param shape - BREP Shape 快照。
 * @param spec - 选择器描述 `{ kind, selector }`（selector 必须是字符串，`''` 表示全部）。
 * @param options - 可选内核声明（OCCT-only 选择器传 `{ kernel: 'occt' }`）。
 * @returns 当前态 Selection。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name select
 * @example
 * const top = cad.select(part, { kind: 'face', selector: 'top' }).unique()
 */
export function select(shape: Shape, spec: SelectorSpec, options?: SelectorKernelOptions): Selection {
  requireBrepOwner(shape, 'cad.select')
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
    throw topoError('E_SELECTION_BAD_INPUT', 'cad.select: spec must be an object { kind, selector }')
  }
  const kind: unknown = (spec as { kind?: unknown }).kind
  const validKind = requireEntityKind(kind)
  const sel: unknown = (spec as { selector?: unknown }).selector
  if (typeof sel !== 'string') {
    throw topoError('E_SELECTOR_BAD_INPUT', 'cad.select: spec.selector must be a string (use "" for all entities of the kind)')
  }
  return selectionFromOwner(shape, validKind, sel, options)
}

/**
 * 返回 `shape` 最后一步 op 新生成的指定种类实体（`lineage.generated[kind]`）。
 * @param shape - BREP Shape 快照。
 * @param kind - 实体种类（'face' | 'edge' | 'vertex'）。
 * @returns 新生实体的 Selection（可空）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name created
 * @example
 * const roundFaces = cad.created(part, 'face')
 */
export function created(shape: Shape, kind: EntityKind): Selection {
  requireBrepOwner(shape, 'cad.created')
  const validKind = requireEntityKind(kind)
  const generated = lineageOfShape(shape)?.generated[validKind]
  if (generated == null) {
    throw topoError(
      'E_EVOLUTION_UNAVAILABLE',
      `cad.created: new-born ${validKind} set is unknown for this Shape (no lineage record or unavailable evolution)`,
      're-select on the Shape with a selector such as cad.faces(shape, selector) or evolve from a recorded op',
    )
  }
  const candidateCount = getBrepApi().getSubShapes(requireBrepOwner(shape, 'cad.created'), validKind).length
  return new Selection(shape, validKind, [...generated], [{
    kind: validKind,
    selector: 'created',
    candidateCount,
    selectedCount: generated.length,
    trace: null,
  }])
}

function requireEntityRefFace(v: unknown, what: string): EntityRef {
  if (!isEntityRef(v)) {
    throw topoError('E_SELECTION_BAD_INPUT', `${what}: argument must be an EntityRef`)
  }
  if (v.kind !== 'face') {
    throw topoError('E_ENTITY_KIND_MISMATCH', `${what}: expected a face EntityRef (got ${v.kind})`)
  }
  return v
}

/** 预先构建面 ordinal → owner 边 ordinal 集合的查表器。 */
function makeFaceBoundaryIndex(shape: Shape): (faceOrdinal: number) => Set<number> {
  const faceHandles = subHandlesOf(shape, 'face', 'sharedEdges')
  const cache = new Map<number, Set<number>>()
  return (faceOrdinal: number): Set<number> => {
    const hit = cache.get(faceOrdinal)
    if (hit !== undefined) return hit
    const fh = faceHandles[faceOrdinal]
    if (fh === undefined) {
      throw topoError('E_ENTITY_STALE', `face ordinal ${faceOrdinal} is out of range [0, ${faceHandles.length})`)
    }
    let boundary: BrepHandle[]
    try {
      boundary = getBrepApi().getSubShapes(fh, 'edge')
    } catch {
      throw topoError('E_ENTITY_STALE', `face ordinal ${faceOrdinal} BREP handle is stale`)
    }
    const mapped = handlesToOwnerOrdinals(shape, 'edge', boundary)
    const set = new Set(mapped)
    cache.set(faceOrdinal, set)
    return set
  }
}

/**
 * 求同一当前 Shape 快照上两张面的唯一公共棱边 EntityRef。
 * @param faceA - 面 EntityRef（shape 为 owner 快照）。
 * @param faceB - 面 EntityRef（必须与 faceA 同一 shape 对象）。
 * @returns 唯一共享边的 EntityRef（kind:'edge'）。
 * @group 查询
 * @inputs 0
 * @async false
 * @qual ok
 * @name sharedEdge
 * @example
 * const e = cad.sharedEdge(cad.face(base, 'front'), cad.face(base, 'right'))
 */
export function sharedEdge(faceA: EntityRef, faceB: EntityRef): EntityRef {
  const a = requireEntityRefFace(faceA, 'sharedEdge(faceA, faceB)')
  const b = requireEntityRefFace(faceB, 'sharedEdge(faceA, faceB)')
  if (a.shape !== b.shape) {
    throw topoError('E_ENTITY_FOREIGN_SHAPE', 'sharedEdge: faceA and faceB must belong to the same Shape snapshot')
  }
  const shape = a.shape
  requireBrepOwner(shape, 'sharedEdge')
  const faceCount = subHandlesOf(shape, 'face', 'sharedEdge').length
  for (const ord of [a.ordinal, b.ordinal]) {
    if (!Number.isInteger(ord) || ord < 0 || ord >= faceCount) {
      throw topoError('E_ENTITY_STALE', `sharedEdge: face ordinal ${ord} out of range [0, ${faceCount})`)
    }
  }
  if (a.ordinal === b.ordinal) {
    throw topoError('E_SELECTION_EMPTY', 'sharedEdge: identical faces have no distinct shared edge')
  }
  const boundaryIndex = makeFaceBoundaryIndex(shape)
  const setA = boundaryIndex(a.ordinal)
  const setB = boundaryIndex(b.ordinal)
  const common = [...setA].filter((x) => setB.has(x)).sort((x, y) => x - y)
  if (common.length === 0) {
    throw topoError('E_SELECTION_EMPTY', `sharedEdge: faces ${a.ordinal} and ${b.ordinal} share no edge`)
  }
  if (common.length > 1) {
    throw topoError('E_SELECTION_NOT_UNIQUE', `sharedEdge: faces ${a.ordinal} and ${b.ordinal} share ${common.length} edges [${common.join(', ')}]`)
  }
  return entityRefOf(shape, 'edge', common[0]!)
}

function expandFaceArg(v: unknown, what: string): EntityRef[] {
  if (isSelection(v)) {
    if (v.kind !== 'face') {
      throw topoError('E_ENTITY_KIND_MISMATCH', `${what}: expected a face Selection (got ${v.kind})`)
    }
    if (v.count === 0) {
      throw topoError('E_SELECTION_EMPTY', `${what}: face Selection is empty`)
    }
    return [...selectionRefsOf(v)]
  }
  if (isEntityRef(v)) {
    if (v.kind !== 'face') {
      throw topoError('E_ENTITY_KIND_MISMATCH', `${what}: expected a face EntityRef (got ${v.kind})`)
    }
    return [v]
  }
  throw topoError('E_SELECTION_BAD_INPUT', `${what}: argument must be a face EntityRef or face Selection`)
}

/**
 * 求两组面之间笛卡尔积（排除 a === b）的所有公共边并集 Selection（可空）。
 * @param faceA - 面 EntityRef 或 face Selection。
 * @param faceB - 面 EntityRef 或 face Selection（与 faceA 同一 Shape 快照）。
 * @returns 共享边 Selection（owner 为该共同 shape，kind:'edge'）。
 * @group 查询
 * @inputs 0
 * @async false
 * @qual ok
 * @name sharedEdges
 * @example
 * const shared = cad.sharedEdges(cad.faces(base, '|Z'), cad.faces(base, '|X'))
 */
export function sharedEdges(faceA: EntityRef | Selection, faceB: EntityRef | Selection): Selection {
  const itemsA = expandFaceArg(faceA, 'sharedEdges')
  const itemsB = expandFaceArg(faceB, 'sharedEdges')
  const all = [...itemsA, ...itemsB]
  const shape = all[0]!.shape
  for (const r of all) {
    if (r.shape !== shape) {
      throw topoError('E_ENTITY_FOREIGN_SHAPE', 'sharedEdges: all face references must belong to the same Shape snapshot')
    }
  }
  requireBrepOwner(shape, 'sharedEdges')
  const faceCount = subHandlesOf(shape, 'face', 'sharedEdges').length
  const setA = new Set<number>()
  for (const r of itemsA) {
    if (r.ordinal < 0 || r.ordinal >= faceCount) throw topoError('E_ENTITY_STALE', `sharedEdges: face ordinal ${r.ordinal} out of range`)
    setA.add(r.ordinal)
  }
  const setB = new Set<number>()
  for (const r of itemsB) {
    if (r.ordinal < 0 || r.ordinal >= faceCount) throw topoError('E_ENTITY_STALE', `sharedEdges: face ordinal ${r.ordinal} out of range`)
    setB.add(r.ordinal)
  }
  const boundaryIndex = makeFaceBoundaryIndex(shape)
  const unionEdges = new Set<number>()
  for (const a of setA) {
    const boundaryA = boundaryIndex(a)
    for (const b of setB) {
      if (a === b) continue
      for (const e of boundaryIndex(b)) {
        if (boundaryA.has(e)) unionEdges.add(e)
      }
    }
  }
  const ordinals = [...unionEdges].sort((x, y) => x - y)
  const ownerEdgeCount = subHandlesOf(shape, 'edge', 'sharedEdges').length
  return new Selection(shape, 'edge' as EntityKind, ordinals, [{
    kind: 'edge',
    selector: 'sharedEdges',
    candidateCount: ownerEdgeCount,
    selectedCount: ordinals.length,
    trace: null,
  }])
}
