/**
 * sections/segments — 交线环 → 精确基元段（`SectionRing.segments`）
 *
 * 为什么不从 `pts` 拟合：`pts` 是按弦高采样后的折线，圆弧只剩离散点。精确段直接读
 * 内核 L1 可选能力 `curveData(edge)`（圆心/半径/轴向/参数域），角度一律输出为**度**
 * （内核原生弧度经 `→ toDegrees` 换算）。引擎无 `curveData` 时不伪造，整层记
 * `'segments-unavailable'`；有曲线但种类非 line/circle 时如实标 `other`（附带 2D
 * 样条数据当内核提供 NURBS）。
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepCurveSnapshot, BrepHandle, BrepNurbsCurveData, BrepVec3 } from '../../brep/engine/types'
import type { Loop } from '../section-face'
import type {
  SectionArcSegment,
  SectionLineSegment,
  SectionOtherCurveKind,
  SectionOtherSegment,
  SectionSegment,
  SectionSpline2D,
} from './contract'
import { makeArcSegment } from './contract'
import type { Point2, Vec3 } from './plane-geometry'
import { project2D } from './plane-geometry'
import { toDegrees } from '../../units'

/** 段构造所需的平面上下文（点 + 2D 基 + 单位法向）。 */
export interface SegmentPlaneContext {
  point: Vec3
  normal: Vec3
  u: Vec3
  v: Vec3
}

const OTHER_KINDS: ReadonlySet<string> = new Set(['ellipse', 'hyperbola', 'parabola', 'bspline', 'bezier', 'offset', 'other'])

function otherKindOf(kind: string): SectionOtherCurveKind {
  const k = kind.toLowerCase()
  return OTHER_KINDS.has(k) ? (k as SectionOtherCurveKind) : 'other'
}

function dist3(a: BrepVec3, b: BrepVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

/** 2D NURBS 反转：t' = first + last − t（knots 镜像反转、poles/weights 倒序）。 */
function reverseSpline(sp: SectionSpline2D): SectionSpline2D {
  const sum = sp.first + sp.last
  const out: SectionSpline2D = {
    degree: sp.degree,
    poles: [...sp.poles].reverse(),
    knots: [...sp.knots].map((k) => sum - k).reverse(),
    multiplicities: [...sp.multiplicities].reverse(),
    periodic: sp.periodic,
    rational: sp.rational,
    first: sp.first,
    last: sp.last,
  }
  if (sp.weights !== undefined) out.weights = [...sp.weights].reverse()
  return out
}

/** 3D NURBS 控制点投影到 `(u, v)`（仿射投影与 NURBS 求值可交换，结果精确）。 */
function spline2DOf(
  d: BrepNurbsCurveData,
  ctx: SegmentPlaneContext,
  first: number,
  last: number,
  reverse: boolean,
): SectionSpline2D {
  const poles: Point2[] = []
  const n = Math.floor(d.poles.length / 3)
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [d.poles[i * 3] ?? 0, d.poles[i * 3 + 1] ?? 0, d.poles[i * 3 + 2] ?? 0]
    poles.push(project2D(p, { u: ctx.u, v: ctx.v }, ctx.point))
  }
  const sp: SectionSpline2D = {
    degree: d.degree,
    poles,
    knots: Array.from(d.knots),
    multiplicities: Array.from(d.multiplicities),
    periodic: d.periodic,
    rational: d.rational,
    first,
    last,
  }
  if (d.rational && d.weights.length === n) sp.weights = Array.from(d.weights)
  return reverse ? reverseSpline(sp) : sp
}

/**
 * 复用同一截面边已取的曲线信息（曲线快照、参数域、两端点），避免
 * `extractLoopsAtLevel` 与 `loopSegments` 之间重复的跨桥调用。
 */
export interface LoopCurveInfo {
  snap: BrepCurveSnapshot | undefined
  range: { first: number; last: number }
  pFirst: BrepVec3
  pLast: BrepVec3
}

/**
 * 把一条穿好的环变成精确段数组（与环走向同循环序）。
 *
 * @param kernel - 引擎 API（需有 `curveData`）。
 * @param loop - `chainLoops` 产出的环（需带 `edgeRuns`）。
 * @param ctx - 平面上下文（2D 基 + 原点 + 法向）。
 * @param curveCache - 可选的边曲线信息缓存（同一句柄只取一次 curveData/端点）。
 * @returns 段数组；环缺 `edgeRuns` 时返回 undefined。
 */
export function loopSegments(
  kernel: BrepEngineApi,
  loop: Loop,
  ctx: SegmentPlaneContext,
  curveCache?: Map<BrepHandle, LoopCurveInfo>,
): SectionSegment[] | undefined {
  const runs = loop.edgeRuns
  if (!runs || runs.length === 0) return undefined
  const basis = { u: ctx.u, v: ctx.v }
  const segments: SectionSegment[] = []
  for (const run of runs) {
    const handle: BrepHandle = run.handle
    let snap: BrepCurveSnapshot | undefined
    let range: { first: number; last: number }
    let pFirst: BrepVec3
    let pLast: BrepVec3
    const cached = curveCache?.get(handle)
    if (cached !== undefined) {
      snap = cached.snap
      range = cached.range
      pFirst = cached.pFirst
      pLast = cached.pLast
    } else {
      try {
        snap = kernel.curveData?.(handle)
      } catch {
        snap = undefined
      }
      range =
        snap !== undefined && Number.isFinite(snap.first) && Number.isFinite(snap.last)
          ? { first: snap.first, last: snap.last }
          : kernel.curveParameters(handle)
      // Traversal direction on the basis curve: `run.start` is where the loop starts
      // walking this edge. If curvePointAtParam(first) sits there, the walk follows
      // increasing parameter; otherwise it follows decreasing parameter. Closed
      // curves map first and last to the same point, so fall back to `run.reversed`
      // (sampleEdge walks first→last on every engine).
      pFirst = kernel.curvePointAtParam(handle, range.first)
      pLast = kernel.curvePointAtParam(handle, range.last)
    }
    let traversalSign: number
    if (dist3(pFirst, pLast) > 1e-9) {
      const start = { x: run.start[0], y: run.start[1], z: run.start[2] }
      traversalSign = dist3(pFirst, start) <= dist3(pLast, start) ? 1 : -1
    } else {
      traversalSign = run.reversed ? -1 : 1
    }
    const start3 = traversalSign > 0 ? pFirst : pLast
    const end3 = traversalSign > 0 ? pLast : pFirst
    const s2 = project2D([start3.x, start3.y, start3.z], basis, ctx.point)
    const e2 = project2D([end3.x, end3.y, end3.z], basis, ctx.point)

    if (snap === undefined) {
      segments.push({
        kind: 'other',
        curve: otherKindOf(kernel.curveType(handle)),
        x1: s2[0],
        y1: s2[1],
        x2: e2[0],
        y2: e2[1],
      })
      continue
    }
    if (snap.kind === 'line') {
      const seg: SectionLineSegment = { kind: 'line', x1: s2[0], y1: s2[1], x2: e2[0], y2: e2[1] }
      segments.push(seg)
      continue
    }
    if (snap.kind === 'circle') {
      const c2 = project2D([snap.center.x, snap.center.y, snap.center.z], basis, ctx.point)
      const dx = s2[0] - c2[0]
      const dy = s2[1] - c2[1]
      const startDeg = toDegrees(Math.atan2(dy, dx))
      const sweepDeg = toDegrees(Math.abs(range.last - range.first))
      // In-plane orientation: +axis·normal means increasing curve parameter turns CCW in (u, v).
      const dot = snap.axis.x * ctx.normal[0] + snap.axis.y * ctx.normal[1] + snap.axis.z * ctx.normal[2]
      const ccw = (dot >= 0 ? 1 : -1) * traversalSign > 0
      const seg: SectionArcSegment = makeArcSegment(
        c2[0],
        c2[1],
        snap.radius,
        startDeg,
        startDeg + (ccw ? sweepDeg : -sweepDeg),
        ccw,
      )
      segments.push(seg)
      continue
    }
    const seg: SectionOtherSegment = {
      kind: 'other',
      curve: otherKindOf(snap.kind),
      x1: s2[0],
      y1: s2[1],
      x2: e2[0],
      y2: e2[1],
    }
    const bspline = 'bspline' in snap ? snap.bspline : undefined
    if (bspline !== undefined) {
      seg.spline = spline2DOf(bspline, ctx, range.first, range.last, traversalSign < 0)
    }
    segments.push(seg)
  }
  return segments
}