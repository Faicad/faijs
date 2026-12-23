/**
 * occurrence-metrics — 高层统计的「逐成员出现次数」口径。
 *
 * `cad.compound` 会把成员聚成一个 TopoDS_Compound；OCCT 的 `getSubShapes` /
 * `subShapeCount` 按 TShape 去重，而 `getVolume` 按出现次数求和，导致同一形状出现
 * 两套口径（[a, a] 体积 2000 但面数 6）。高层汇总出口（validateSolid / 测量名册 /
 * shapeInfo）统一读取构造时缓存在 ShapeSlot 的逐成员统计；低层拓扑枚举
 * （getSubShapes / faceDetails / edgeDetails）保持唯一 TShape 语义不变。
 */
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { getRuntimeState, nameOf } from '../runtime-state'

const SURFACE_KEYS = new Set(['plane', 'cylinder', 'cone', 'sphere', 'torus', 'bspline'])

/** 高层统计里的曲面类型分布键（与 shapeInfo 同口径，其他归 other）。 */
export type CompoundSurfaceTypes = Record<string, number>

/** ShapeSlot.compoundMetrics 的运行时缓存形状。 */
export interface CompoundMetricsCache {
  handle: BrepHandle
  memberCount: number
  volume: number
  faceCount: number
  edgeCount: number
  vertexCount: number
  solidCount: number
  surfaceTypes: CompoundSurfaceTypes
  deduped?: boolean
  materialized?: boolean
  occurrenceSource?: Array<{ memberIndex: number; sourceMemberIndex: number; sourceName?: string }>
}

/** 读取时返回的 occurrence 统计（与缓存同形，仅 handle 字段内部用）。 */
export type OccurrenceMetrics = CompoundMetricsCache

function surfaceCategory(raw: unknown): string {
  const k = String(raw ?? '').toLowerCase()
  return SURFACE_KEYS.has(k) ? k : 'other'
}

function emptyMetrics(handle: BrepHandle): CompoundMetricsCache {
  return {
    handle,
    memberCount: 0,
    volume: 0,
    faceCount: 0,
    edgeCount: 0,
    vertexCount: 0,
    solidCount: 0,
    surfaceTypes: {},
  }
}

function countSub(kernel: BrepEngineApi, handle: BrepHandle, kind: 'face' | 'edge' | 'vertex' | 'solid'): number {
  const sub = kernel.getSubShapes(handle, kind)
  const n = sub.length
  for (const h of sub) {
    try { kernel.release(h) } catch { /* ignore */ }
  }
  return n
}

function surfaceHistogram(kernel: BrepEngineApi, handle: BrepHandle): CompoundSurfaceTypes {
  const out: CompoundSurfaceTypes = {}
  const faces = kernel.getSubShapes(handle, 'face')
  for (const f of faces) {
    try {
      const k = surfaceCategory(kernel.surfaceType(f))
      out[k] = (out[k] ?? 0) + 1
    } catch { /* ignore bad face */ }
  }
  for (const f of faces) {
    try { kernel.release(f) } catch { /* ignore */ }
  }
  return out
}

function addSurfaceTypes(into: CompoundSurfaceTypes, from: CompoundSurfaceTypes): void {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v
}

function cacheOfShape(shape: object | undefined, handle: BrepHandle): CompoundMetricsCache | undefined {
  if (!shape) return undefined
  const c = getRuntimeState().slots.get(shape)?.compoundMetrics
  if (!c) return undefined
  // Handle identity can change after a transform/new handle; stale cache must
  // not pretend to still describe the current geometry.
  if ((c.handle as BrepHandle) !== handle) return undefined
  return c as CompoundMetricsCache
}

/**
 * 计算 compound 的逐成员出现次数统计。
 * 成员若自身带有效 compoundMetrics 槽，递归累加其统计值；否则按内核逐成员度量。
 * @param kernel - active BREP engine API.
 * @param handle - resulting compound handle.
 * @param memberHandles - member handles in occurrence order (after optional dedupe/materialize).
 * @param memberShapes - original member Shape objects (for nested compound cache lookup).
 * @param opts - dedupe/materialize and occurrence source annotations.
 * @returns occurrence metrics ready to cache on the result's ShapeSlot.
 */
export function computeCompoundMetrics(
  kernel: BrepEngineApi,
  handle: BrepHandle,
  memberHandles: BrepHandle[],
  memberShapes: Array<object | undefined>,
  opts?: {
    deduped?: boolean
    materialized?: boolean
    occurrenceSource?: Array<{ memberIndex: number; sourceMemberIndex: number; sourceName?: string }>
  },
): CompoundMetricsCache {
  const out = emptyMetrics(handle)
  out.memberCount = memberHandles.length
  if (opts?.deduped) out.deduped = true
  if (opts?.materialized) out.materialized = true
  if (opts?.occurrenceSource && opts.occurrenceSource.length > 0) out.occurrenceSource = opts.occurrenceSource

  const seen = new Set<BrepHandle>()
  for (let i = 0; i < memberHandles.length; i++) {
    const h = memberHandles[i]!
    const shape = memberShapes[i]
    // A nested cad.compound's own cache is authoritative for its subtree.
    let nested: CompoundMetricsCache | undefined
    if (shape) {
      const c = getRuntimeState().slots.get(shape)?.compoundMetrics
      if (c && (c.handle as BrepHandle) === h) nested = c as CompoundMetricsCache
    }
    if (nested) {
      out.volume += nested.volume
      out.faceCount += nested.faceCount
      out.edgeCount += nested.edgeCount
      out.vertexCount += nested.vertexCount
      out.solidCount += nested.solidCount
      addSurfaceTypes(out.surfaceTypes, nested.surfaceTypes)
      continue
    }
    let v = 0
    try { const x = kernel.getVolume(h); if (Number.isFinite(x)) v = x } catch { /* keep 0 */ }
    out.volume += v
    let fc = 0
    let ec = 0
    let vc = 0
    let sc = 0
    try { fc = countSub(kernel, h, 'face') } catch { /* keep 0 */ }
    try { ec = countSub(kernel, h, 'edge') } catch { /* keep 0 */ }
    try { vc = countSub(kernel, h, 'vertex') } catch { /* keep 0 */ }
    try { sc = countSub(kernel, h, 'solid') } catch { /* keep 0 */ }
    out.faceCount += fc
    out.edgeCount += ec
    out.vertexCount += vc
    // Each top-level non-compound member counts as one solid occurrence (matches
    // FreeCAD group truth: [a, b, union(a,b)] has 3 member solids), even though
    // OCCT's unique-TShape enumeration may see 2 underlying solids.
    out.solidCount += shape && getRuntimeState().slots.get(shape)?.compoundMetrics === undefined
      ? (sc > 0 ? 1 : 0)
      : sc
    try { addSurfaceTypes(out.surfaceTypes, surfaceHistogram(kernel, h)) } catch { /* keep */ }
    seen.add(h)
  }
  return out
}

/**
 * 读取 shape 的有效 compoundMetrics 缓存（handle 校验失败返回 undefined）。
 * @param shape - candidate shape object.
 * @param handle - current BREP handle of shape.
 * @returns cached occurrence metrics or undefined.
 */
export function cachedOccurrenceMetrics(shape: object | undefined, handle: BrepHandle): CompoundMetricsCache | undefined {
  return cacheOfShape(shape, handle)
}

/**
 * 返回 shape 的高层统计：compound 命中缓存时为逐成员出现次数口径，否则返回
 * undefined，由调用方回退到现有的内核唯一口径（避免对普通实体改变行为）。
 * @param shape - candidate shape object.
 * @param kernel - active BREP engine API.
 * @param handle - current BREP handle.
 * @returns occurrence metrics or undefined when no valid compound cache exists.
 */
export function occurrenceMetricsOf(
  shape: object | undefined,
  kernel: BrepEngineApi,
  handle: BrepHandle,
): OccurrenceMetrics | undefined {
  void kernel
  return cacheOfShape(shape, handle)
}

/**
 * 供测试/调试：成员名解析用（复制件的 occurrenceSource 可回查源成员名）。
 * @param shape - source member shape.
 * @returns script-level name or undefined.
 */
export function memberNameOf(shape: object | undefined): string | undefined {
  return shape ? nameOf(shape as never) ?? undefined : undefined
}