/**
 * api/selection-geometry — formal geometry measurement entry for a Selection
 * (or a list of EntityRefs). Keeps measurement separate from lightweight
 * `explain()` diagnostics while sharing the same lazy projection implementation.
 */
import type { EntityKind, EntityRef } from '../topology/entity/types'
import type { BrepHandle } from '../brep/engine/types'
import { getBrepApi } from '../brep/handle-bridge'
import { isEntityRef, subHandlesOf } from '../topology/entity/ref'
import { topoError } from '../topology/entity/errors'
import { requireBrepOwner } from '../topology/selection'
import type { P3 } from './cadquery-selectors/index'
import { edgeDetails, faceDetails, type EdgeDetail, type FaceDetail } from './measure-query/index'
import {
  isSelection,
  projectedEntity,
  selectionRefsOf,
  type Selection,
} from './selection'

/** Fields that `selectionGeometry` can project for each selected entity. */
export type SelectionGeometryField = 'hash' | 'center' | 'direction' | 'geomType' | 'area' | 'length'

/** Options for `selectionGeometry()`. */
export interface SelectionGeometryOptions {
  /** Fields to project. Default: `['center', 'direction']`. */
  fields?: readonly SelectionGeometryField[]
}

/** One selected entity's projected geometry item. */
export interface SelectionGeometryItem {
  kind: EntityKind
  ordinal: number
  hash?: number
  center?: P3
  direction?: P3 | null
  geomType?: string
  area?: number
  length?: number
}

const ALL_GEOMETRY_FIELDS: readonly SelectionGeometryField[] = [
  'hash', 'center', 'direction', 'geomType', 'area', 'length',
]
const GEOMETRY_FIELD_SET = new Set<string>(ALL_GEOMETRY_FIELDS)
const DEFAULT_GEOMETRY_FIELDS: readonly SelectionGeometryField[] = ['center', 'direction']

function assertGeometryOptions(options: unknown): readonly SelectionGeometryField[] {
  if (options === undefined) return DEFAULT_GEOMETRY_FIELDS
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw topoError('E_SELECTION_BAD_INPUT', 'selectionGeometry: options must be an object when provided')
  }
  const raw = options as { fields?: unknown }
  if (raw.fields === undefined) return DEFAULT_GEOMETRY_FIELDS
  if (!Array.isArray(raw.fields)) {
    throw topoError('E_SELECTION_BAD_INPUT', 'selectionGeometry: options.fields must be an array when provided')
  }
  for (const field of raw.fields) {
    if (typeof field !== 'string' || !GEOMETRY_FIELD_SET.has(field)) {
      throw topoError('E_SELECTION_BAD_INPUT', `selectionGeometry: options.fields contains unknown field ${JSON.stringify(field)}`)
    }
  }
  return [...raw.fields] as SelectionGeometryField[]
}

interface NormalizedSelectionInput {
  shape: Selection['shape']
  kind: EntityKind
  ordinals: readonly number[]
}

function normalizeInput(sel: Selection | readonly EntityRef[]): NormalizedSelectionInput | null {
  if (isSelection(sel)) {
    const refs = selectionRefsOf(sel)
    return {
      shape: sel.shape,
      kind: sel.kind,
      ordinals: refs.map((r) => r.ordinal),
    }
  }
  if (!Array.isArray(sel)) {
    throw topoError('E_SELECTION_BAD_INPUT', 'selectionGeometry: input must be a Selection or an EntityRef[]')
  }
  if (sel.length === 0) return null
  const first = sel[0]
  if (!isEntityRef(first)) {
    throw topoError('E_SELECTION_BAD_INPUT', 'selectionGeometry: every input item must be a valid EntityRef')
  }
  for (let i = 1; i < sel.length; i++) {
    const ref: unknown = sel[i]
    if (!isEntityRef(ref)) {
      throw topoError('E_SELECTION_BAD_INPUT', `selectionGeometry: input item ${i} is not a valid EntityRef`)
    }
    if (ref.shape !== first.shape || ref.kind !== first.kind) {
      throw topoError('E_SELECTION_BAD_INPUT', 'selectionGeometry: all EntityRefs must share one shape snapshot and kind')
    }
  }
  const ordinals = [...new Set(sel.map((r) => r.ordinal))].sort((a, b) => a - b)
  return { shape: first.shape, kind: first.kind, ordinals }
}

function assertAlignedDetails(
  details: readonly { index: number }[],
  expectedCount: number,
  what: string,
): void {
  if (details.length !== expectedCount) {
    throw topoError('E_ENTITY_STALE', `selectionGeometry: ${what} row count ${details.length} does not match sub-shape count ${expectedCount}`)
  }
  for (let i = 0; i < expectedCount; i++) {
    if (details[i]?.index !== i) {
      throw topoError('E_ENTITY_STALE', `selectionGeometry: ${what} rows are not ordinal-aligned (row ${i} has index ${details[i]?.index})`)
    }
  }
}

function analyticOrKernelEdgeLength(
  k: ReturnType<typeof getBrepApi>,
  detail: EdgeDetail,
  handle: BrepHandle,
): number {
  const kind = detail.curveKind.toLowerCase()
  if (kind === 'line') {
    const dx = detail.p2[0] - detail.p1[0]
    const dy = detail.p2[1] - detail.p1[1]
    const dz = detail.p2[2] - detail.p1[2]
    return Math.sqrt(dx * dx + dy * dy + dz * dz)
  }
  if (kind === 'circle') {
    const radius = detail.curve?.radius
    if (typeof radius === 'number' && Number.isFinite(radius)) {
      return radius * Math.abs(detail.b - detail.a)
    }
  }
  return k.getLength(handle)
}

/**
 * Project per-entity geometry for a Selection or EntityRef[].
 * Center and direction come from direct kernel handle queries (same projection
 * as `explain({ summarize: true })`); default fields are `center` and `direction`.
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name selectionGeometry
 * @returns SelectionGeometryItem[] 选中实体的几何投影（按 ordinal 升序去重）。
 * @param sel - Selection 或同一 Shape 的 EntityRef 数组。type:Selection|EntityRef[] required:true
 * @param options - 可选字段投影（默认 `['center', 'direction']`）。type:object required:false
 * @note mesh 形状抛 E_TOPO_MESH_UNSUPPORTED；非法输入或 options 抛 E_SELECTION_BAD_INPUT；ordinal 越界抛 E_ENTITY_STALE。
 * @example
 * const geom = cad.selectionGeometry(cad.faces(part, '>Z'))
 * // geom[0].center / geom[0].direction
 * const measured = cad.selectionGeometry(sel, { fields: ['area', 'hash'] })
 */
export function selectionGeometry(
  sel: Selection | readonly EntityRef[],
  options?: SelectionGeometryOptions,
): SelectionGeometryItem[] {
  const fields = assertGeometryOptions(options)
  const wanted = new Set<SelectionGeometryField>(fields)
  const normalized = normalizeInput(sel)
  if (normalized === null) return []
  const { shape, kind, ordinals } = normalized
  const owner = requireBrepOwner(shape, 'selectionGeometry')
  if (ordinals.length === 0) return []
  const k = getBrepApi()
  const handles = subHandlesOf(shape, kind, 'selectionGeometry')

  let faceDetailsCache: FaceDetail[] | undefined
  let edgeDetailsCache: EdgeDetail[] | undefined
  const getFaceDetails = (): FaceDetail[] => {
    if (faceDetailsCache === undefined) {
      faceDetailsCache = faceDetails(shape)
      assertAlignedDetails(faceDetailsCache, handles.length, 'faceDetails')
    }
    return faceDetailsCache
  }
  const getEdgeDetails = (): EdgeDetail[] => {
    if (edgeDetailsCache === undefined) {
      edgeDetailsCache = edgeDetails(shape)
      assertAlignedDetails(edgeDetailsCache, handles.length, 'edgeDetails')
    }
    return edgeDetailsCache
  }

  const items: SelectionGeometryItem[] = []
  const vertexCache = new Map<BrepHandle, { x: number; y: number; z: number }>()
  for (const ordinal of ordinals) {
    const handle = handles[ordinal]
    if (handle === undefined) {
      throw topoError('E_ENTITY_STALE', `selectionGeometry: ordinal ${ordinal} is out of range`)
    }
    const wantsProjection = wanted.has('hash') || wanted.has('center') || wanted.has('direction') || wanted.has('geomType')
    const item: SelectionGeometryItem = { kind, ordinal }
    if (wantsProjection) {
      const p = projectedEntity(kind, handle, owner, vertexCache)
      if (wanted.has('hash')) item.hash = p.hash()
      if (wanted.has('center')) item.center = p.center()
      if (wanted.has('direction')) item.direction = p.direction()
      if (wanted.has('geomType')) {
        const geomType = p.geomType()
        if (geomType !== undefined) item.geomType = geomType
      }
    }
    if (wanted.has('area') && kind === 'face') {
      item.area = getFaceDetails()[ordinal]!.area
    }
    if (wanted.has('length') && kind === 'edge') {
      item.length = analyticOrKernelEdgeLength(k, getEdgeDetails()[ordinal]!, handle)
    }
    items.push(item)
  }
  return items
}
