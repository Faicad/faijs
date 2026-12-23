/**
 * tolerance-report — 源码容差巡检共享模块（I-07）
 *
 * 从 api/internal/shape-health.ts 抽出，供 import_step / validateSolid /
 * step-compare / booleanDiagnose 共用同一份 OCCT 文本 BREP 容差解析，避免
 * step-compare 反向依赖 api/ 层。无 toBREP 能力的引擎返回 null/0（不猜）。
 */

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
 * 容差巡检（通过 kernel.toBREP 解析；引擎无该能力时返回全 null/0 报告）。
 * @param kernel - any kernel exposing optional toBREP(handle).
 * @param handle - shape handle.
 * @returns tolerance report.
 */
export function inspectTolerances<K>(
  kernel: { toBREP?: (handle: K) => string },
  handle: K,
): ToleranceReport {
  const empty = (): ToleranceReport => ({
    max_vertex: null,
    max_edge: null,
    outlier_vertices: 0,
    outlier_edges: 0,
  })
  try {
    if (typeof kernel.toBREP !== 'function') return empty()
    const text = kernel.toBREP(handle)
    if (typeof text !== 'string' || text.length === 0) return empty()
    const { vertex, edge } = parseBrepTolerances(text)
    return {
      max_vertex: vertex.length > 0 ? Math.max(...vertex) : null,
      max_edge: edge.length > 0 ? Math.max(...edge) : null,
      outlier_vertices: countOutliers(vertex),
      outlier_edges: countOutliers(edge),
    }
  } catch {
    return empty()
  }
}