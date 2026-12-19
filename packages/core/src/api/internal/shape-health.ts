/**
 * shape-health — 形状体检共享工具（容差巡检 / solid 成员摘要）
 *
 * 供 validateSolid、布尔出口（boolean-guard）与 import_step 自愈复用。
 * 容差来自 OCCT 文本 BREP（`kernel.toBREP`）：`Ve` 块下一行是顶点容差，
 * `Ed` 块下一行首字段是边容差；无 toBREP 的引擎返回 null/0（不猜）。
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import type { ShapeType } from '../../brep/engine/types'

/** 容差巡检摘要（mm）。 */
export interface ToleranceReport {
  /** 顶点容差最大值；量不到为 null。 */
  max_vertex: number | null
  /** 边容差最大值；量不到为 null。 */
  max_edge: number | null
  /** 离群顶点数（tol > max(1e-6, 10 * median)）。 */
  outlier_vertices: number
  /** 离群边数（tol > max(1e-6, 10 * median)）。 */
  outlier_edges: number
}

/** 单个 solid 的几何摘要。 */
export interface SolidSummary {
  volume_mm3: number | null
  box: {
    min: [number, number, number]
    max: [number, number, number]
    size: [number, number, number]
  } | null
  is_valid: boolean | null
}

/** 形状级体检摘要（valid / shape_type / solid 成员）。 */
export interface ShapeHealth {
  is_valid: boolean | null
  shape_type: string
  solid_count: number
  solids: SolidSummary[]
}

function finiteOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!
}

function countOutliers(values: number[]): number {
  if (values.length === 0) return 0
  const med = median(values)
  const threshold = Math.max(1e-6, 10 * med)
  let n = 0
  for (const v of values) if (v > threshold) n++
  return n
}

/**
 * 从 OCCT 文本 BREP 提取顶点/边容差。
 * @param brepText - OCCT BREP text.
 * @returns vertex and edge tolerance arrays.
 */
export function parseBrepTolerances(brepText: string): { vertex: number[]; edge: number[] } {
  const vertex: number[] = []
  const edge: number[] = []
  const lines = brepText.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const kind = lines[i]!.trim()
    if (kind !== 'Ve' && kind !== 'Ed') continue
    // 找下一非空行
    let j = i + 1
    while (j < lines.length && lines[j]!.trim() === '') j++
    if (j >= lines.length) break
    const tokens = lines[j]!.trim().split(/\s+/)
    const first = parseFloat(tokens[0] ?? '')
    if (!Number.isFinite(first)) continue
    if (kind === 'Ve') vertex.push(first)
    else edge.push(first)
    i = j
  }
  return { vertex, edge }
}

/**
 * 容差巡检（通过 kernel.toBREP 解析；引擎无该能力时返回空报告）。
 * @param kernel - BREP engine API.
 * @param handle - shape handle.
 * @returns tolerance report.
 */
export function inspectTolerances(kernel: BrepEngineApi, handle: BrepHandle): ToleranceReport {
  try {
    if (typeof kernel.toBREP !== 'function') {
      return { max_vertex: null, max_edge: null, outlier_vertices: 0, outlier_edges: 0 }
    }
    const text = kernel.toBREP(handle)
    if (typeof text !== 'string' || text.length === 0) {
      return { max_vertex: null, max_edge: null, outlier_vertices: 0, outlier_edges: 0 }
    }
    const { vertex, edge } = parseBrepTolerances(text)
    return {
      max_vertex: vertex.length > 0 ? Math.max(...vertex) : null,
      max_edge: edge.length > 0 ? Math.max(...edge) : null,
      outlier_vertices: countOutliers(vertex),
      outlier_edges: countOutliers(edge),
    }
  } catch {
    return { max_vertex: null, max_edge: null, outlier_vertices: 0, outlier_edges: 0 }
  }
}

function boxOf(api: BrepEngineApi, h: BrepHandle): SolidSummary['box'] {
  try {
    const b = api.getBoundingBox(h, false) as unknown as {
      xmin: number; xmax: number; ymin: number; ymax: number; zmin: number; zmax: number
    }
    const vals = [b.xmin, b.xmax, b.ymin, b.ymax, b.zmin, b.zmax]
    if (!vals.every((v) => typeof v === 'number' && Number.isFinite(v))) return null
    return {
      min: [b.xmin, b.ymin, b.zmin],
      max: [b.xmax, b.ymax, b.zmax],
      size: [b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin],
    }
  } catch {
    return null
  }
}

function volumeOf(api: BrepEngineApi, h: BrepHandle): number | null {
  try {
    return finiteOrNull(api.getVolume(h))
  } catch {
    return null
  }
}

function validOf(api: BrepEngineApi, h: BrepHandle): boolean | null {
  try {
    return Boolean(api.isValid(h))
  } catch {
    return null
  }
}

/** 形状级 BREP 拓扑计数（供 validateSolid / import_step 体检）。 */
export interface TopologyCounts {
  face_count: number
  edge_count: number
  vertex_count: number
  shell_count: number
  /** 只与 1 个面相邻的边（开放边）。 */
  open_edges: number
  /** 开放边的同义字段（与 open_edges 同值，供不同调用方词汇）。 */
  free_edges: number
  /** 被 >2 个面共用的边。 */
  non_manifold_edges: number
}

const TOPO_HASH_BOUND = 2147483647

/**
 * 统计 BREP 拓扑：面/边/顶点/壳数量与边-面邻接异常（开放边、非流形边）。
 * @param kernel - BREP engine API.
 * @param handle - shape handle.
 * @returns topology counts; unavailable counts are 0.
 */
export function inspectTopologyCounts(kernel: BrepEngineApi, handle: BrepHandle): TopologyCounts {
  const out: TopologyCounts = {
    face_count: 0,
    edge_count: 0,
    vertex_count: 0,
    shell_count: 0,
    open_edges: 0,
    free_edges: 0,
    non_manifold_edges: 0,
  }
  try {
    out.face_count = new Set(Array.from(kernel.subShapeHashes(handle, 'face', TOPO_HASH_BOUND))).size
    out.edge_count = new Set(Array.from(kernel.subShapeHashes(handle, 'edge', TOPO_HASH_BOUND))).size
    out.vertex_count = new Set(Array.from(kernel.subShapeHashes(handle, 'vertex', TOPO_HASH_BOUND))).size
    out.shell_count = new Set(Array.from(kernel.subShapeHashes(handle, 'shell', TOPO_HASH_BOUND))).size
  } catch {
    // engine without hash queries: keep zeros
  }
  // Edge-face adjacency via sub-shape hashes (no geometric tolerance needed).
  const incidence = new Map<number, number>()
  let faces: BrepHandle[] = []
  try {
    faces = kernel.getSubShapes(handle, 'face')
    for (const f of faces) {
      const eh = new Set(Array.from(kernel.subShapeHashes(f, 'edge', TOPO_HASH_BOUND)))
      for (const h of eh) incidence.set(h, (incidence.get(h) ?? 0) + 1)
    }
    for (const n of incidence.values()) {
      if (n === 1) out.open_edges++
      else if (n > 2) out.non_manifold_edges++
    }
    out.free_edges = out.open_edges
  } catch {
    // adjacency unavailable: leave zero
  } finally {
    for (const f of faces) {
      try { kernel.release(f) } catch { /* already released */ }
    }
  }
  return out
}

/**
 * 形状级体检：is_valid / shape_type / solid 成员清单（逐成员 volume/box/is_valid）。
 * 注意：成员句柄来自 getSubShapes，必须在 finally 中释放（仅容器成员，自身不释放）。
 * @param kernel - BREP engine API.
 * @param handle - shape handle.
 * @returns shape health summary.
 */
export function inspectShapeHealth(kernel: BrepEngineApi, handle: BrepHandle): ShapeHealth {
  let shapeType = 'unknown'
  try {
    shapeType = String(kernel.shapeType(handle)).toLowerCase()
  } catch {
    // keep unknown
  }
  const isValid = validOf(kernel, handle)

  let members: BrepHandle[] = []
  let owned = false
  if (shapeType === 'solid') {
    members = [handle]
  } else if (shapeType === 'compound' || shapeType === 'compsolid') {
    try {
      members = kernel.getSubShapes(handle, 'solid')
      owned = true
    } catch {
      members = []
      owned = false
    }
  }

  const solids: SolidSummary[] = []
  try {
    for (const m of members) {
      solids.push({
        volume_mm3: volumeOf(kernel, m),
        box: boxOf(kernel, m),
        is_valid: validOf(kernel, m),
      })
    }
  } finally {
    if (owned) {
      for (const m of members) {
        try { kernel.release(m) } catch { /* 已释放 */ }
      }
    }
  }
  // 非 solid/compound 的壳/面也可能存在：solid_count=0 保留 shape_type。
  return {
    is_valid: isValid,
    shape_type: shapeType as ShapeType | string,
    solid_count: members.length,
    solids,
  }
}