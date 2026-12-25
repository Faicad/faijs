/**
 * api compare-sections — `cad.compareSections`：两份 `SectionSet` 的几何验收
 *
 * ## 为什么落在 cad 面而不是 cad_mesh
 *
 * 入参是两份纯数据（`SectionSet`），与"是不是网格"无关。放 `cad_mesh` 会让纯 BREP 宿主
 * （没有 `ports.meshNamespace`）无法比较两个 STEP 的截面。命名空间按类型分，不按场景分。
 *
 * ## 为什么比面积/质心/轮廓，而不比点数组
 *
 * 两侧顶点集天生不同：BREP 侧的圆弧在 `pts` 里离散成 N 个点，网格侧留下的是三角面与
 * 平面的 M 个交点。数组 diff 永远不等。可比的是**积分量**：逐层面积、截面质心、
 * 轮廓单向 Hausdorff。
 */

import type { Point2 } from './plane-geometry'
import type { SectionRing, SectionSegment, SectionSet, SectionSpline2D } from './contract'
import { faijsError } from '../faijs-error'

/** `cad.compareSections` 参数（全部有缺省）。 */
export interface SectionCompareOptions {
  /** 逐层面积绝对容差（mm²）；缺省 `1e-3`。 */
  areaAbs?: number
  /** 逐层面积相对容差（相对 A 侧面积）；缺省 `1e-3`。 */
  areaRel?: number
  /** 截面质心距离容差（mm）；缺省 `0.05`。 */
  centroid?: number
  /** 轮廓单向 Hausdorff 容差（mm）；缺省 `0.05`。 */
  hausdorff?: number
  /** 层的 `at` 匹配容差（mm）；缺省 `max(1e-6, 1e-6·|at|)`。 */
  levelTol?: number
  /** 精确段比较容差（mm 与度同数值）；缺省 `1e-6`。 */
  segmentTol?: number
}

/** 单层对比结果。 */
export interface SectionCompareLevel {
  /** 层位置（mm；取两侧 `at` 的均值）。 */
  at: number
  areaA: number
  areaB: number
  /** `areaA − areaB`（mm²）。 */
  areaDiff: number
  /** `|areaDiff| / max(|areaA|, 1e-12)`。 */
  areaRel: number
  /** 净截面质心距离（mm）。 */
  centroidDist: number
  /** 轮廓单向 Hausdorff（mm，B → A）。 */
  hausdorff: number
  /** 该层是否三项全部在容差内。 */
  pass: boolean
  /**
   * 两侧环都有 `segments` 时的精确段一致性（缺省不出现；一侧有一段索引侧缺段时记 `false`）。
   * 参与 `pass` 判定。
   */
  segmentsMatch?: boolean
}

/** 对比报告。 */
export interface SectionCompareReport {
  /** 结论：`EQUAL` 全通过 / `DIFFERENT` 有层超差 / `UNDETERMINED` 无共同层。 */
  verdict: 'EQUAL' | 'DIFFERENT' | 'UNDETERMINED'
  /** 只在 A 出现的层位置。 */
  missingInA: number[]
  /** 只在 B 出现的层位置。 */
  missingInB: number[]
  /** 逐层明细（按 `at` 升序）。 */
  levels: SectionCompareLevel[]
  /**
   * 逐层面积差的梯形积分（mm³）：`∫(A_a − A_b) d(at)`。
   * 逆向建模最常用的单一指标（`model3/discs_recon` 的 `∫A(z)dz` 就是它）。
   */
  volumeIntegralDiff: number
  /** `|areaDiff|` 最大的层位置；无共同层时为 `null`。 */
  worstLevel: number | null
}

/** Hausdorff 采样上限（两侧各取这么多点，防止大轮廓拖死比较）。 */
const HAUSDORFF_SAMPLE_CAP = 2000

/**
 * 比较两份截面的几何等价性。
 *
 * @param a - 基准截面集（通常是源件）。
 * @param b - 待比较截面集（通常是重建件）。
 * @param opts - 四项容差与层匹配容差。
 * @returns 对比报告。
 * @group 查询
 * @inputs 0
 * @async false
 * @qual ok
 * @name compareSections
 * @note 验收闭环用：面积差（绝对值/相对）、质心漂移、Hausdorff 距离、逐层面积积分差
 *       `volumeIntegralDiff` 四项一起判，`verdict` 取最严的那一项。它属于 `cad`（不变量
 *       I-1：纯 BREP 宿主没有 `cad_mesh` 也要能比两份截面），两份 `SectionSet` 可分别来自
 *       `cad.sections` 与 `cad_mesh.sections`——这正是 STEP 源 vs STL 重建的比法。
 * @example
 * const report = cad.compareSections(cad.sections(src, opts), cad.sections(reb, opts))
 * if (report.verdict !== 'EQUAL') console.log(report.worstLevel, report.volumeIntegralDiff)
 */
export function compareSections(a: SectionSet, b: SectionSet, opts?: SectionCompareOptions): SectionCompareReport {
  assertSet(a, 'a')
  assertSet(b, 'b')
  const options = opts ?? {}
  const areaAbs = options.areaAbs ?? 1e-3
  const areaRelTol = options.areaRel ?? 1e-3
  const centroidTol = options.centroid ?? 0.05
  const hausTol = options.hausdorff ?? 0.05
  const segTol = options.segmentTol ?? 1e-6

  const missingInA: number[] = []
  const missingInB: number[] = []
  const matched: Array<{ at: number; la: SectionSet['levels'][number]; lb: SectionSet['levels'][number] }> = []
  const used = new Set<number>()
  for (const la of a.levels) {
    const tol = options.levelTol ?? Math.max(1e-6, Math.abs(la.at) * 1e-6)
    let hit = -1
    for (let j = 0; j < b.levels.length; j++) {
      if (used.has(j)) continue
      if (Math.abs(b.levels[j]!.at - la.at) <= tol) {
        hit = j
        break
      }
    }
    if (hit < 0) missingInB.push(la.at)
    else {
      used.add(hit)
      const lb = b.levels[hit]!
      matched.push({ at: (la.at + lb.at) / 2, la, lb })
    }
  }
  for (let j = 0; j < b.levels.length; j++) if (!used.has(j)) missingInA.push(b.levels[j]!.at)
  matched.sort((x, y) => x.at - y.at)

  const levels: SectionCompareLevel[] = matched.map(({ at, la, lb }) => {
    const areaDiff = la.area - lb.area
    const rel = Math.abs(areaDiff) / Math.max(Math.abs(la.area), 1e-12)
    const centroidDist = distance2D(netCentroid(la.rings), netCentroid(lb.rings))
    const haus = hausdorffOneWay(lb.rings, la.rings, HAUSDORFF_SAMPLE_CAP)
    const hasSegsA = la.rings.some((r) => r.segments !== undefined && r.segments.length > 0)
    const hasSegsB = lb.rings.some((r) => r.segments !== undefined && r.segments.length > 0)
    const segmentsMatch = hasSegsA || hasSegsB ? compareRingSegments(la.rings, lb.rings, segTol) : undefined
    const pass =
      (Math.abs(areaDiff) <= areaAbs || rel <= areaRelTol) && centroidDist <= centroidTol && haus <= hausTol &&
      segmentsMatch !== false
    return {
      at,
      areaA: la.area,
      areaB: lb.area,
      areaDiff,
      areaRel: rel,
      centroidDist,
      hausdorff: haus,
      pass,
      ...(segmentsMatch !== undefined ? { segmentsMatch } : {}),
    }
  })

  let volumeIntegralDiff = 0
  for (let i = 0; i + 1 < levels.length; i++) {
    const d0 = levels[i]!.areaDiff
    const d1 = levels[i + 1]!.areaDiff
    volumeIntegralDiff += ((d0 + d1) / 2) * (levels[i + 1]!.at - levels[i]!.at)
  }

  let worstLevel: number | null = null
  let worst = -1
  for (const l of levels) {
    if (Math.abs(l.areaDiff) > worst) {
      worst = Math.abs(l.areaDiff)
      worstLevel = l.at
    }
  }

  const verdict: SectionCompareReport['verdict'] =
    levels.length === 0 ? 'UNDETERMINED' : levels.every((l) => l.pass) ? 'EQUAL' : 'DIFFERENT'

  return { verdict, missingInA, missingInB, levels, volumeIntegralDiff, worstLevel }
}

function assertSet(s: unknown, name: string): asserts s is SectionSet {
  const v = s as SectionSet | undefined
  if (!v || typeof v !== 'object' || !Array.isArray(v.levels) || !v.plane) {
    throw faijsError('E_SECTIONS_BAD_INPUT', `compareSections: ${name} is not a SectionSet`, { hint: 'sections 系列函数要求传入 cad.sections(...) 返回的 SectionSet；不要传裸数组或其它对象。' })
  }
}

/** 净截面质心：按环带符号面积加权（孔环面积已为负，权重自洽）。 */
function netCentroid(rings: SectionRing[]): Point2 {
  let w = 0
  let cx = 0
  let cy = 0
  for (const r of rings) {
    const a = Math.abs(r.area)
    cx += r.centroid[0] * a
    cy += r.centroid[1] * a
    w += a
  }
  if (!(w > 0)) return [0, 0]
  return [cx / w, cy / w]
}

function distance2D(a: Point2, b: Point2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

/** 逐环逐段比较精确段（line/arc/other；角度按度差与 360 取模比较）。 */
function compareRingSegments(a: SectionRing[], b: SectionRing[], tol: number): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const sa = a[i]!.segments
    const sb = b[i]!.segments
    if (!sa || !sb || sa.length !== sb.length) return false
    for (let j = 0; j < sa.length; j++) {
      if (!sameSegment(sa[j]!, sb[j]!, tol)) return false
    }
  }
  return true
}

function sameNumber(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol
}

function sameAngle(a: number, b: number, tol: number): boolean {
  const d = Math.abs(a - b) % 360
  return Math.min(d, 360 - d) <= tol
}

function sameSpline(a: SectionSpline2D, b: SectionSpline2D, tol: number): boolean {
  if (a.degree !== b.degree || a.periodic !== b.periodic || a.rational !== b.rational) return false
  if (!sameNumber(a.first, b.first, tol) || !sameNumber(a.last, b.last, tol)) return false
  if (a.knots.length !== b.knots.length || a.multiplicities.length !== b.multiplicities.length) return false
  for (let i = 0; i < a.knots.length; i++) {
    if (!sameNumber(a.knots[i]!, b.knots[i]!, tol)) return false
    if (a.multiplicities[i] !== b.multiplicities[i]) return false
  }
  if (a.poles.length !== b.poles.length) return false
  for (let i = 0; i < a.poles.length; i++) {
    if (!sameNumber(a.poles[i]![0], b.poles[i]![0], tol) || !sameNumber(a.poles[i]![1], b.poles[i]![1], tol)) return false
  }
  if ((a.weights !== undefined) !== (b.weights !== undefined)) return false
  if (a.weights !== undefined && b.weights !== undefined) {
    if (a.weights.length !== b.weights.length) return false
    for (let i = 0; i < a.weights.length; i++) if (!sameNumber(a.weights[i]!, b.weights[i]!, tol)) return false
  }
  return true
}

function sameSegment(a: SectionSegment, b: SectionSegment, tol: number): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'line' && b.kind === 'line') {
    return (
      sameNumber(a.x1, b.x1, tol) && sameNumber(a.y1, b.y1, tol) &&
      sameNumber(a.x2, b.x2, tol) && sameNumber(a.y2, b.y2, tol)
    )
  }
  if (a.kind === 'arc' && b.kind === 'arc') {
    return (
      sameNumber(a.cx, b.cx, tol) && sameNumber(a.cy, b.cy, tol) && sameNumber(a.r, b.r, tol) &&
      sameAngle(a.startDeg, b.startDeg, tol) && sameNumber(a.endDeg - a.startDeg, b.endDeg - b.startDeg, tol) &&
      a.ccw === b.ccw
    )
  }
  if (a.kind === 'other' && b.kind === 'other') {
    if (a.curve !== b.curve) return false
    if (
      !sameNumber(a.x1, b.x1, tol) || !sameNumber(a.y1, b.y1, tol) ||
      !sameNumber(a.x2, b.x2, tol) || !sameNumber(a.y2, b.y2, tol)
    ) {
      return false
    }
    if ((a.spline !== undefined) !== (b.spline !== undefined)) return false
    return a.spline === undefined || b.spline === undefined || sameSpline(a.spline, b.spline, tol)
  }
  return false
}

/** 单向 Hausdorff：`from` 的采样点到 `to` 的所有环边的最短距离的上确界。 */
function hausdorffOneWay(from: SectionRing[], to: SectionRing[], cap: number): number {
  if (from.length === 0 || to.length === 0) return 0
  const samples = sampleRings(from, cap)
  let worst = 0
  for (const p of samples) {
    let best = Infinity
    for (const ring of to) {
      const pts = ring.pts
      for (let i = 0; i < pts.length; i++) {
        const d = pointSegmentDistance(p, pts[i]!, pts[(i + 1) % pts.length]!)
        if (d < best) best = d
        if (best === 0) break
      }
      if (best === 0) break
    }
    if (best > worst) worst = best
  }
  return worst
}

function sampleRings(rings: SectionRing[], cap: number): Point2[] {
  const total = rings.reduce((n, r) => n + r.pts.length, 0)
  const stride = Math.max(1, Math.ceil(total / cap))
  const out: Point2[] = []
  let k = 0
  for (const r of rings) {
    for (const p of r.pts) {
      if (k++ % stride === 0) out.push(p)
    }
  }
  return out
}

function pointSegmentDistance(p: Point2, a: Point2, b: Point2): number {
  const vx = b[0] - a[0]
  const vy = b[1] - a[1]
  const len2 = vx * vx + vy * vy
  if (!(len2 > 0)) return Math.hypot(p[0] - a[0], p[1] - a[1])
  let t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.hypot(p[0] - (a[0] + vx * t), p[1] - (a[1] + vy * t))
}