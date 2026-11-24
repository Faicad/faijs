/**
 * outline/sample — 单条边 → 弧长等距折线（方案 §2.2）。
 *
 * GOTCHA（方案 §1.5-6）：参数域**不能**当弧长用——直线参数是长度、圆弧参数是弧度，
 * 同一个 `step` 落到不同曲线上点数会差几个数量级。因此：
 *   1. `line` / `circle`：参数与弧长成**线性**关系（直线的参数即长度；圆的参数是转角，
 *      弧长 = R·Δθ），可直接在参数域等分，零开销；
 *   2. 其余（`ellipse` / `bspline` / 其它）：**数值反解**——先密采样参数，按弦长建
 *      "弧长 → 参数"映射表，再在弧长上等分反查参数。椭圆弧长与参数不成线性，
 *      这是唯一可靠的做法。
 *
 * 投影后的边已落在相机平面上（`projectEdges` 的输出坐标即 (u, v)，z≈0，见
 * `view-projection.ts` 的 GOTCHA 段），所以这里直接取 `(x, y)` 就是投影平面坐标。
 */

import type { BrepHandle } from '../../../brep/engine/types'
import type { BrepEngineApi } from '../../../brep/engine/primitives'
import type { Point2d } from './types'

/** 默认采样步长（mm）：图纸比例未知时的安全值（方案 §2.2 / 附录 B-11）。 */
export const DEFAULT_STEP_MM = 0.1

/** 单条边的点数上限（步长设得过小时兜底；超出即视为参数异常而非"要这么多点"）。 */
const MAX_POINTS = 20000

/** 数值反解时每个目标点配几个密采样点（4 → 弦高误差约 step/16）。 */
const DENSE_PER_POINT = 4

/** 密采样点数下限 / 上限。 */
const DENSE_MIN = 64
const DENSE_MAX = 8192

/** 参数与弧长成线性关系的曲线类型（可直接在参数域等分）。 */
const LINEAR_PARAM_KINDS = new Set(['line', 'circle'])

/** 合并点距（mm）：比这更近的两点视为同一点。 */
const MERGE_EPS = 1e-9

/** 取边上的投影平面坐标。 */
function pointAt(api: BrepEngineApi, edge: BrepHandle, t: number): Point2d {
  const p = api.curvePointAtParam(edge, t)
  return [p.x, p.y]
}

/** 两点距离。 */
function dist(a: Point2d, b: Point2d): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1])
}

/** 去掉相邻重复点（保留首尾）。 */
function dedupe(points: Point2d[]): Point2d[] {
  const out: Point2d[] = []
  for (const p of points) {
    const last = out[out.length - 1]
    if (last !== undefined && dist(last, p) <= MERGE_EPS) continue
    out.push(p)
  }
  return out
}

/** 按弧长 s 在"参数 → 累计弧长"表里反查参数。 */
function paramAtArcLength(
  table: { t: number; s: number }[],
  s: number,
): number {
  const last = table[table.length - 1]
  if (s <= 0) return table[0].t
  if (s >= last.s) return last.t
  // 二分找 s 所在区间（表单调递增）。
  let lo = 0
  let hi = table.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (table[mid].s <= s) lo = mid
    else hi = mid
  }
  const a = table[lo]
  const b = table[hi]
  const span = b.s - a.s
  if (span <= 0) return a.t
  return a.t + (b.t - a.t) * ((s - a.s) / span)
}

/**
 * 参数域等分采样（line / circle：参数与弧长线性）。
 *
 * @param api - 内核面。
 * @param edge - 待采样边。
 * @param first - 参数起点。
 * @param last - 参数终点。
 * @param length - 该边弧长（mm）。
 * @param step - 目标步长（mm）。
 * @returns 折线（点数 ≥ 2）。
 */
function sampleLinearParam(
  api: BrepEngineApi,
  edge: BrepHandle,
  first: number,
  last: number,
  length: number,
  step: number,
): Point2d[] {
  const n = Math.max(2, Math.min(MAX_POINTS, Math.ceil(length / step) + 1))
  const points: Point2d[] = []
  for (let i = 0; i < n; i++) {
    const t = first + (last - first) * (i / (n - 1))
    points.push(pointAt(api, edge, t))
  }
  return points
}

/**
 * 数值反解采样（ellipse / bspline 等参数与弧长不成线性的曲线）。
 *
 * @param api - 内核面。
 * @param edge - 待采样边。
 * @param first - 参数起点。
 * @param last - 参数终点。
 * @param length - 该边弧长（mm，`curveLength` 的实测值）。
 * @param step - 目标步长（mm）。
 * @returns 折线（点数 ≥ 2）。
 */
function sampleByArcLength(
  api: BrepEngineApi,
  edge: BrepHandle,
  first: number,
  last: number,
  length: number,
  step: number,
): Point2d[] {
  const n = Math.max(2, Math.min(MAX_POINTS, Math.ceil(length / step) + 1))
  const denseCount = Math.max(DENSE_MIN, Math.min(DENSE_MAX, n * DENSE_PER_POINT))

  // 密采样参数 → 累计弦长表。
  const table: { t: number; s: number }[] = []
  let prev = pointAt(api, edge, first)
  table.push({ t: first, s: 0 })
  for (let i = 1; i <= denseCount; i++) {
    const t = first + (last - first) * (i / denseCount)
    const p = pointAt(api, edge, t)
    table.push({ t, s: table[table.length - 1].s + dist(prev, p) })
    prev = p
  }
  const chordTotal = table[table.length - 1].s
  // 弦长和略小于真实弧长；按 curveLength 归一，让最后一个点正好落在弧长末端。
  const scale = chordTotal > 0 && length > 0 ? length / chordTotal : 1

  const points: Point2d[] = []
  for (let i = 0; i < n; i++) {
    const s = (length * i) / (n - 1)
    points.push(pointAt(api, edge, paramAtArcLength(table, s / scale)))
  }
  return points
}

/**
 * 单条边 → 弧长等距折线。
 *
 * 退化边（零弧长、参数区间为 0、求值抛错）返回 `null`——调用方只跳过它，不当作失败。
 *
 * @param api - 内核面。
 * @param edge - 待采样边。
 * @param step - 目标步长（mm），必须 > 0。
 * @returns 折线点序列；退化边返回 `null`。
 */
export function sampleEdgePolyline(api: BrepEngineApi, edge: BrepHandle, step: number): Point2d[] | null {
  let params: { first: number; last: number }
  try {
    params = api.curveParameters(edge)
  } catch {
    return null
  }
  const first = params.first
  const last = params.last
  const span = last - first
  if (!(Number.isFinite(span) && Math.abs(span) > 0)) return null

  let length: number
  try {
    length = api.curveLength(edge)
  } catch {
    length = 0
  }
  if (!Number.isFinite(length)) length = 0

  // 长度求不出来（退化边 / 内核未实现）时退到"两端点"——不猜弧长。
  if (length <= MERGE_EPS) {
    try {
      const a = pointAt(api, edge, first)
      const b = pointAt(api, edge, last)
      if (dist(a, b) <= MERGE_EPS) return null
      return [a, b]
    } catch {
      return null
    }
  }

  let kind: string
  try {
    kind = api.curveType(edge).toLowerCase()
  } catch {
    kind = ''
  }

  let points: Point2d[]
  try {
    points = LINEAR_PARAM_KINDS.has(kind)
      ? sampleLinearParam(api, edge, first, last, length, step)
      : sampleByArcLength(api, edge, first, last, length, step)
  } catch {
    return null
  }

  // 闭合边：末点与首点重合时去掉末点（首尾同点表达闭合，由下游判断）。
  let closed: boolean
  try {
    closed = api.curveIsClosed(edge)
  } catch {
    closed = false
  }
  if (closed && points.length > 2 && dist(points[0], points[points.length - 1]) <= MERGE_EPS) {
    points.pop()
  }

  const merged = dedupe(points)
  return merged.length >= 2 ? merged : null
}
