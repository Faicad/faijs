/**
 * brep-watertight — 水密（闭壳）判定：与内核 `isValid`（BRepCheck）解耦的拓扑闭合检查。
 *
 * `isValid` 是 OCCT `BRepCheck_Analyzer` 的全量体检：对含 NURBS 叶片或复杂布尔的结果
 * 会因容差/同参数类标志报 `false`，但形状本身是闭合流形（导出 STL 无边界边）。名册
 * 的 `W` 字段字面含义是 watertight（水密），必须反映「闭合」而不是「BRepCheck 通过」。
 *
 * 判据（OCCT `edgeToFaceMap`）：每条**非退化**拓扑边在壳内被引用恰好两次（两个面各一次），
 * 或整条边是接缝/闭合边（同一面两侧引用两次，每次记录的面计数为 1）。退化边（零长度，
 * 如球极点）不参与判定。形状必须含至少一个 solid 成员（面/壳/线框不是闭合体）。
 *
 * 引擎不提供 `edgeToFaceMap`（或其返回格式不可解析）、或拓扑查询抛错时，退回调用方
 * 给的内核简单判定（`solid && valid`），不猜测。
 */

import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'

/** 零长度退化边阈值（mm）。 */
const DEGENERATE_EDGE_LEN = 1e-9

/** 哈希上界（OCCT `Standard_Integer_MAX`）。 */
const HASH_BOUND = 2147483647

/** 非实体类型：直接判为非水密（不是闭合体）。 */
const NON_SOLID_TYPES = new Set(['face', 'wire', 'edge', 'vertex', 'shell'])

/**
 * 解析 `edgeToFaceMap` 的扁平数值数组：每条记录是
 * `[edgeHash, faceCount, ...faceHashes]`。布局不完整/非法返回 `undefined`。
 *
 * @param raw - 内核返回的扁平数组（`unknown`；只有数值数组才会被解析）。
 * @returns edgeHash → 各次出现记录的 faceCount 列表，或 `undefined`（布局不可解析）。
 */
function parseEdgeFaceIncidence(raw: unknown): Map<number, number[]> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  for (let i = 0; i < raw.length; i++) {
    if (typeof raw[i] !== 'number' || !Number.isFinite(raw[i])) return undefined
  }
  const incidence = new Map<number, number[]>()
  let i = 0
  while (i < raw.length) {
    if (i + 2 > raw.length) return undefined
    const edge = raw[i]!
    const count = raw[i + 1]!
    if (!Number.isInteger(count) || count < 0 || count > 64) return undefined
    if (i + 2 + count > raw.length) return undefined
    const list = incidence.get(edge)
    if (list) list.push(count)
    else incidence.set(edge, [count])
    i += 2 + count
  }
  return incidence
}

/** 收集退化边（零长度）的哈希集合；查询不可用时返回 `undefined`。 */
function degenerateEdgeHashes(kernel: BrepEngineApi, handle: BrepHandle): Set<number> | undefined {
  let edges: BrepHandle[]
  try {
    edges = kernel.getSubShapes(handle, 'edge')
  } catch {
    return undefined
  }
  const degen = new Set<number>()
  try {
    for (const e of edges) {
      try {
        if (kernel.curveLength(e) <= DEGENERATE_EDGE_LEN) {
          degen.add(kernel.hashCode(e, HASH_BOUND))
        }
      } catch {
        /* 单条边长度不可查：按非退化处理 */
      }
    }
  } finally {
    // getSubShapes 可能返回独立句柄；能释放就释放（有些实现返回共享句柄，release 抛错忽略）。
    for (const e of edges) {
      try {
        kernel.release(e)
      } catch {
        /* 共享句柄或已释放 */
      }
    }
  }
  return degen
}

/**
 * 判断 BREP 形状是否是水密闭合体（每个非退化拓扑边恰好被两个面侧共享）。
 *
 * @param kernel - 当前 BREP 引擎。
 * @param handle - 待判定的句柄。
 * @param fallback - 引擎不支持拓扑闭合查询时退回的结论（`{ solid, valid }`）。
 * @returns `true` = 闭壳实体；`false` = 非闭合/非实体；`undefined` = 无句柄或无法判定。
 */
export function isWatertightBrep(
  kernel: BrepEngineApi,
  handle: BrepHandle,
  fallback?: { solid?: boolean; valid?: boolean },
): boolean | undefined {
  const fallbackValue = (): boolean | undefined => {
    if (fallback?.solid === undefined || fallback?.valid === undefined) return undefined
    return fallback.solid && fallback.valid
  }
  let type: string
  try {
    type = String(kernel.shapeType(handle)).toLowerCase()
  } catch {
    return fallbackValue()
  }
  if (NON_SOLID_TYPES.has(type)) return false
  if (type === 'solid' || type === 'compsolid') {
    if (type === 'solid') {
      /* fall through to incidence check */
    } else {
      try {
        if (kernel.subShapeCount(handle, 'solid') === 0) return false
      } catch {
        return fallbackValue()
      }
    }
  } else if (type === 'compound') {
    try {
      if (kernel.subShapeCount(handle, 'solid') === 0) return false
    } catch {
      return fallbackValue()
    }
  } else {
    return fallbackValue()
  }

  let incidence: Map<number, number[]> | undefined
  try {
    incidence = parseEdgeFaceIncidence(kernel.edgeToFaceMap(handle))
  } catch {
    incidence = undefined
  }
  if (incidence === undefined || incidence.size === 0) return fallbackValue()
  const degen = degenerateEdgeHashes(kernel, handle)
  if (degen === undefined) return fallbackValue()

  for (const [edgeHash, counts] of incidence) {
    if (degen.has(edgeHash)) continue
    if (counts.length === 0) return false
    const sharedByTwoFaces = counts.every((c) => c === 2)
    const seamOrClosed = counts.length >= 2 && counts.every((c) => c === 1)
    if (!sharedByTwoFaces && !seamOrClosed) return false
  }
  return true
}