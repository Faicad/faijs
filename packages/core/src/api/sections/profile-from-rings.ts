/**
 * api profile-from-rings — `cad.profileFromRings`：`SectionSet` 的环 → 可用于放样的轮廓
 *
 * ## 为什么需要这个 op
 *
 * 逆向建模的真正断点在"测量"与"建模"之间：`model3/discs_recon` 用 49 层截面做叶片
 * loft，为此生成了一个 954 KB 的 `.fai.js`（`_tmp_gen_discs2.py` 把每层 20 个点字面
 * 展开成 `cad.profile({...})` 调用序列）。本 op 把这一段压成一到三行。
 *
 * ## 为什么 `resample` / `align` 是内建参数而不是用户偏好
 *
 * 它们是**放样契约**：同一根叶片的每层截面若起点漂移、顺逆向混杂，`ruled` loft 会扭
 * 成麻花。`doc/SEMANTIC_PIPELINE.md` §2 记录的三个步骤——统一逆时针、起点选"质心方向
 * 最远点"、按弧长均匀重采样为固定点数——正是本 op 的 `ccw` / `align` / `resample`。
 *
 * ## 为什么是普通函数而不是 defineOp
 *
 * 返回 `Shape[]`。`defineOp` 的 brep 包装把返回值一律收养为**单个** `Shape`，装不下
 * 数组形态（同一判据见 `api/measure-query/index.ts` 的"形态二分"）。
 */

import type { Shape } from '../../shape/types'
import type { Point2 } from './plane-geometry'
import { signedArea2D } from './plane-geometry'
import type { LevelsSpec, SectionRing, SectionSet } from './contract'
import { expandLevels } from './contract'
import { buildProfileShape, type ProfileLineSeg, type ProfileLoop, type ProfileSeg } from '../profile'
import { faijsError } from '../faijs-error'
import { RADIAN } from '../../units'

/** `cad.profileFromRings` 参数。 */
export interface ProfileFromRingsOptions {
  /** 只取部分层（与 `sections` 的 `levels` 同写法）；缺省全部非空层。 */
  levels?: LevelsSpec
  /**
   * 每环等弧长重采样点数；`0`（缺省）表示不重采样。
   * 放样前建议给固定值（案例是 20），否则各层点数不同会让直纹面退化。
   */
  resample?: number
  /**
   * 起点对齐方式：`'centroid'`（缺省，取距质心最远点）| `'first'`（沿用契约的字典序
   * 最小顶点）| `'none'`（原样）。
   */
  align?: 'centroid' | 'first' | 'none'
  /** 是否统一为逆时针（外环正面积）；缺省 `true`。 */
  ccw?: boolean
  /**
   * 精确轮廓路径（缺省 `false`）：`true` 时用环的 `segments`（解析 line / arc / spline，
   * 不再走 `pts` 折线、不做重采样）。与 `resample > 0` 互斥；任一环缺 `segments`
   * 或遇到无 NURBS 数据的非 line/circle 段时抛 `E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE`。
   */
  exact?: boolean
}

/**
 * 把截面的有序环转成可喂 `cad.loft` / `cad.extrude` 的轮廓面。
 *
 * 每层产出一个 `Shape`（带孔时为一张带孔面），返回顺序与 `levels` 一致；空层被跳过
 * （不产出假轮廓）。
 *
 * @param set - `cad.sections` / `cad_mesh.sections` 的产物。
 * @param opts - 层子集、重采样点数、起点对齐、逆时针归一。
 * @returns 每层一个轮廓面（`Shape[]`）。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name profileFromRings
 * @note 逆向建模的主路径：`cad_mesh.sections` → 本 op → `cad.loft`。`resample` / `align` /
 *       `ccw` 是**放样契约**而非风格偏好——各层点数不同、起点漂移、顺逆向混杂都会让直纹
 *       面扭成麻花。空层被跳过（不产出假轮廓），返回顺序与所选层一致。`exact: true` 时
 *       直接用环的精确 `segments`（line → line；arc → centerSweepArc，度；带样条的 other
 *       → spline），不再采样 `pts`，与 `resample` 互斥；缺段报
 *       `E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE`。
 * @example
 * const sec = cad_mesh.sections(mesh, { axis: 'z', levels: { from: 3.49, to: 4.0, step: 0.01 } })
 * const profs = cad.profileFromRings(sec, { resample: 20 })
 * const blade = cad.loft(profs, { ruled: true })
 */
export function profileFromRings(set: SectionSet, opts?: ProfileFromRingsOptions): Shape[] {
  if (!set || typeof set !== 'object' || !Array.isArray(set.levels) || !set.plane) {
    throw faijsError('E_SECTIONS_BAD_INPUT', 'cad.profileFromRings expects a SectionSet', {
      hint: '先把测量结果经 cad.sections / cad_mesh.sections 拿到，再喂本 op。',
    })
  }
  const options = opts ?? {}
  const resample = typeof options.resample === 'number' && options.resample > 0 ? Math.round(options.resample) : 0
  const align = options.align ?? 'centroid'
  const ccw = options.ccw ?? true
  const exact = options.exact === true
  if (exact && resample > 0) {
    throw faijsError('E_SECTIONS_BAD_INPUT', 'profileFromRings: exact:true cannot be combined with resample', {
      hint: '精确路径直接用解析段构线；需要等弧长重采样请去掉 exact（走 pts 折线路径）。',
    })
  }
  const want = options.levels === undefined ? undefined : expandLevels(options.levels)

  const planeSpec = { origin: set.plane.point, normal: set.plane.normal, xAxis: set.plane.u }
  const out: Shape[] = []
  for (const level of set.levels) {
    if (level.rings.length === 0) continue
    if (want && !want.some((at) => Math.abs(at - level.at) <= 1e-9)) continue

    const contours: ProfileLoop[] = []
    for (let i = 0; i < level.rings.length; i++) {
      const ring = level.rings[i]!
      if (exact) {
        contours.push({ segments: exactContourSegments(ring, i, level.at, align, ring.centroid) })
        continue
      }
      let pts = orient(ring.pts, ring.isHole, ccw)
      if (resample > 0) pts = resampleLoop(pts, resample)
      if (align === 'centroid') pts = rotateToFarthestFromCentroid(pts, ring.centroid)
      contours.push({ segments: toSegments(pts) })
    }
    if (contours.length === 0) continue
    out.push(buildProfileShape({ contours, plane: planeSpec }))
  }
  return out
}

/** 精确路径：SectionRing.segments → ProfileSeg[]（缺段/无样条数据的 other 段显式报错）。 */
function exactContourSegments(
  ring: SectionRing,
  ringIndex: number,
  at: number,
  align: 'centroid' | 'first' | 'none',
  centroid: Point2,
): ProfileSeg[] {
  const segs = ring.segments
  if (!segs || segs.length === 0) {
    throw faijsError(
      'E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE',
      `profileFromRings: ring ${ringIndex} at level ${at} has no exact segments`,
      {
        hint: '去掉 exact 走 pts 折线路径；或确认内核支持 curveData（smlib/网格截面不提供精确段）。',
      },
    )
  }
  const out: ProfileSeg[] = []
  for (const seg of segs) {
    if (seg.kind === 'line') {
      out.push({ kind: 'line', x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2 })
      continue
    }
    if (seg.kind === 'arc') {
      // buildProfileShape 的几何内部角度是**弧度**（脚本面在 op 入口才由度换算）；
      // 度 ÷ RADIAN = 弧度（RADIAN = 180/π）。
      const startRad = seg.startDeg / RADIAN
      const sweepRad = (seg.endDeg - seg.startDeg) / RADIAN
      // centerSweepArc 只接受 0 < |sweep| <= 2π；整圆按构边规则拆成两段半圆。
      if (Math.abs(sweepRad) >= 2 * Math.PI - 1e-9) {
        const half = sweepRad / 2
        out.push({
          kind: 'centerSweepArc',
          cx: seg.cx,
          cy: seg.cy,
          radius: seg.r,
          startAngle: startRad,
          sweepAngle: half,
        })
        out.push({
          kind: 'centerSweepArc',
          cx: seg.cx,
          cy: seg.cy,
          radius: seg.r,
          startAngle: startRad + half,
          sweepAngle: half,
        })
      } else {
        out.push({
          kind: 'centerSweepArc',
          cx: seg.cx,
          cy: seg.cy,
          radius: seg.r,
          startAngle: startRad,
          sweepAngle: sweepRad,
        })
      }
      continue
    }
    const sp = seg.spline
    if (sp === undefined) {
      throw faijsError(
        'E_PROFILE_FROM_RINGS_EXACT_UNAVAILABLE',
        `profileFromRings: ring ${ringIndex} at level ${at} has an exact 'other' segment (${seg.curve}) without NURBS data`,
        { hint: '去掉 exact 走 pts 折线路径；或把该段改用其它精确构造。' },
      )
    }
    const poles: number[] = []
    for (const p of sp.poles) poles.push(p[0], p[1])
    const spSeg: ProfileSeg = {
      kind: 'spline',
      degree: sp.degree,
      poles,
      knots: [...sp.knots],
      multiplicities: [...sp.multiplicities],
      periodic: sp.periodic,
      first: sp.first,
      last: sp.last,
      ...(sp.weights !== undefined ? { weights: [...sp.weights] } : {}),
    }
    out.push(spSeg)
  }
  if (align === 'centroid' && out.length > 1) {
    const rotated = rotateExactToFarthest(out, centroid)
    if (rotated !== undefined) return rotated
  }
  return out
}

/** 精确段的起点（line 端点 / centerSweepArc 起点，角度已是弧度）；spline 返回 undefined。 */
function exactSegmentStart(seg: ProfileSeg): Point2 | undefined {
  if (seg.kind === 'line') return [seg.x1, seg.y1]
  if (seg.kind === 'centerSweepArc') {
    return [seg.cx + seg.radius * Math.cos(seg.startAngle), seg.cy + seg.radius * Math.sin(seg.startAngle)]
  }
  return undefined
}

/** 精确段循环序旋转到"距质心最远的段起点"；含 spline 段时返回 undefined（不旋转）。 */
function rotateExactToFarthest(segs: ProfileSeg[], centroid: Point2): ProfileSeg[] | undefined {
  const starts: Point2[] = []
  for (const s of segs) {
    const p = exactSegmentStart(s)
    if (p === undefined) return undefined
    starts.push(p)
  }
  let best = 0
  let bestD = -1
  for (let i = 0; i < starts.length; i++) {
    const p = starts[i]!
    const d = Math.hypot(p[0] - centroid[0], p[1] - centroid[1])
    if (d > bestD + 1e-12) {
      bestD = d
      best = i
    }
  }
  if (best === 0) return [...segs]
  return [...segs.slice(best), ...segs.slice(0, best)]
}

/** 外环正向、孔环反向（`ccw: true` 时外环为正面积）。 */
function orient(pts: Point2[], isHole: boolean, ccw: boolean): Point2[] {
  if (!ccw) return [...pts]
  const positive = signedArea2D(pts) > 0
  const wantPositive = !isHole
  return positive === wantPositive ? [...pts] : [...pts].reverse()
}

/** 折线 → 首尾闭合的直线段序列。 */
function toSegments(pts: Point2[]): ProfileLineSeg[] {
  const segs: ProfileLineSeg[] = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % pts.length]!
    segs.push({ kind: 'line', x1: a[0], y1: a[1], x2: b[0], y2: b[1] })
  }
  return segs
}

/** 按弧长均匀重采样为固定点数（保留走向，首点不重复）。 */
function resampleLoop(pts: Point2[], count: number): Point2[] {
  if (pts.length === count) return [...pts]
  const n = pts.length
  const cum: number[] = [0]
  for (let i = 0; i < n; i++) {
    const a = pts[i]!
    const b = pts[(i + 1) % n]!
    cum.push(cum[i]! + Math.hypot(b[0] - a[0], b[1] - a[1]))
  }
  const total = cum[n]!
  if (!(total > 0)) return [...pts]
  const out: Point2[] = []
  for (let k = 0; k < count; k++) {
    const target = (total * k) / count
    let i = 0
    while (i < n - 1 && cum[i + 1]! < target) i++
    const segLen = cum[i + 1]! - cum[i]!
    const t = segLen > 0 ? (target - cum[i]!) / segLen : 0
    const a = pts[i]!
    const b = pts[(i + 1) % n]!
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
  }
  return out
}

/** 旋转起点到"距质心最远的顶点"——放样时各层起点落在同一物理侧。 */
function rotateToFarthestFromCentroid(pts: Point2[], centroid: Point2): Point2[] {
  if (pts.length === 0) return []
  let best = 0
  let bestD = -1
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!
    const d = Math.hypot(p[0] - centroid[0], p[1] - centroid[1])
    if (d > bestD + 1e-12) {
      bestD = d
      best = i
    }
  }
  if (best === 0) return [...pts]
  return [...pts.slice(best), ...pts.slice(0, best)]
}

/**
 * 环按 `parent` 分组（供需要"外环 + 其孔"配对的调用方复用）。
 * @param rings - 一层的 `SectionRing[]`（契约排列：外环、其全部孔、下一个外环……）。
 * @returns 每个外环一组，`holes` 按原顺序；孤儿孔（`parent` 越界）被忽略。
 */
export function groupRingsByOuter(rings: SectionRing[]): Array<{ outer: SectionRing; holes: SectionRing[] }> {
  const groups: Array<{ outer: SectionRing; holes: SectionRing[] }> = []
  const byIndex = new Map<number, { outer: SectionRing; holes: SectionRing[] }>()
  for (let i = 0; i < rings.length; i++) {
    const r = rings[i]!
    if (r.parent < 0) {
      const g = { outer: r, holes: [] as SectionRing[] }
      byIndex.set(i, g)
      groups.push(g)
    } else {
      byIndex.get(r.parent)?.holes.push(r)
    }
  }
  return groups
}