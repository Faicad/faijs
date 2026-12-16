/**
 * api profile — 从 2D 轮廓构面（creator 函数，无输入，brep-only）。
 *
 * 用途：faijs 此前没有「从 2D 轮廓构造 planar face」的能力，导致草图轮廓无法喂给
 * extrude/revolve。本 op 接收 2D 轮廓（线段 + 圆弧），在目标平面（缺省 z=0 / XY）
 * 用 OCCT 构面：makeLineEdge/makeArcEdge → makeWire → makeFace（+ addHolesInFace）。
 *
 * 设计：
 * - 输入：{ contours: ProfileLoop[] }，每个 loop = 有序 segments（line / arc）。
 * - 环语义：嵌套 = 孔，不相交 = 独立岛（多岛 → face 的 compound），见 buildProfileShape。
 * - 圆弧：用起点/中点/终点三点的 makeArcEdge；整圆（sweep≈2π）拆成两段弧。
 * - 输出：Shape（mesh 三角化 + 句柄登记）。brep-only（下游 extrude/revolve 亦 brep-only）。
 *
 * 坐标系（2026-12-13）：`params.plane` 支持平面名字符串或 `{origin, normal, xAxis}`，
 * 与 `cad.sketchOnPlane` 同口径；缺省时输入 2D 点即 (x, y, 0)、法向 +Z。草图在 Body
 * 局部系内的定位由调用方（fcstd 端口）在轮廓坐标里预先变换，或由下游特征承担。
 */

import type { Shape } from '../shape/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { getBrepApi } from '../brep/handle-bridge'
import { solidToShape } from '../brep/brep-ops'
import { fromBrep, fromBrepCurve, fromBrepFace } from '../shape'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import { Blueprint } from '../geometry2d/blueprint'
import { CompoundBlueprint } from '../geometry2d/compound-blueprint'
import { organiseBlueprints } from '../geometry2d/organise'
import { curveBounds, evaluateCurve2d } from '../geometry2d/curve2d'
import { profileSegToCurve, type ProfileSegLike } from '../geometry2d/adapt'
import { liftPointToPlane } from '../geometry2d/bridge/lift-on-plane'
import type { Plane } from '../geometry2d/bridge/plane'
import { angleSlotToRadians } from '../units'
import { reportRuntimeNotice } from '../runtime-state'
import { contoursDimSpec } from '../sketch/dim-spec.js'
import { resolvePlane, reportSketchFrame, planeSpecName, type PlaneSpec } from './sketch-on-plane'
import { OpError } from './internal/result-unwrap'
import { ensureClosedBlueprints } from './internal/contour-closure'
import { FaijsError } from './faijs-error'

// ── 参数形状（与 fcstd Contour 结构相同，避免引擎依赖端口层）──

/** 直线段（2D，z=0；端点为绝对坐标）。 */
export interface ProfileLineSeg {
  kind: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * 旧圆弧段（内部兼容别名，等价于 `centerAngleArc`）。
 * @deprecated 使用 `centerAngleArc`；仅保留用于兼容旧脚本。
 */
export interface ProfileArcSeg {
  kind: 'arc'
  cx: number
  cy: number
  radius: number
  startAngle: number
  endAngle: number
  ccw: boolean
  x1?: number
  y1?: number
  x2?: number
  y2?: number
}

/** 圆心 + 半径 + 起止角 + 旋向的圆弧段；角度字段为度。 */
export interface ProfileCenterAngleArcSeg {
  kind: 'centerAngleArc'
  cx: number
  cy: number
  radius: number
  startAngle: number
  endAngle: number
  ccw: boolean
}

/** 圆心 + 半径 + 起始角 + 有符号扫角的圆弧段；角度字段为度。 */
export interface ProfileCenterSweepArcSeg {
  kind: 'centerSweepArc'
  cx: number
  cy: number
  radius: number
  startAngle: number
  sweepAngle: number
}

/** 圆心 + 起点 + 终点 + 方向的圆弧段；direction 取 short/long/ccw/cw。 */
export interface ProfileCenterStartEndArcSeg {
  kind: 'centerStartEndArc'
  cx: number
  cy: number
  x1: number
  y1: number
  x2: number
  y2: number
  direction: 'short' | 'long' | 'ccw' | 'cw'
}

/** 起点 + 弧上一点 + 终点的三点圆弧段。 */
export interface ProfileThreePointArcSeg {
  kind: 'threePointArc'
  x1: number
  y1: number
  xm: number
  ym: number
  x2: number
  y2: number
}

/** 起点 + 终点 + 半径 + 侧别 + 短/长弧的圆弧段。 */
export interface ProfileRadiusArcSeg {
  kind: 'radiusArc'
  x1: number
  y1: number
  x2: number
  y2: number
  radius: number
  side: 'left' | 'right'
  span?: 'short' | 'long'
}

/** 起点 + 终点 + 有符号拱高的圆弧段。 */
export interface ProfileSagittaArcSeg {
  kind: 'sagittaArc'
  x1: number
  y1: number
  x2: number
  y2: number
  sagitta: number
}

/** 起点 + 起点切向 + 终点的圆弧段。 */
export interface ProfileTangentArcSeg {
  kind: 'tangentArc'
  x1: number
  y1: number
  tx: number
  ty: number
  x2: number
  y2: number
}

/** 起点 + 起点切向 + 半径 + 有符号扫角的圆弧段。 */
export interface ProfileTangentRadiusArcSeg {
  kind: 'tangentRadiusArc'
  x1: number
  y1: number
  tx: number
  ty: number
  radius: number
  sweepAngle: number
}

/** `centerAngleArc` 的兼容别名（旧脚本中的 `arc`）。 */
export type ProfileLegacyArcSeg = ProfileArcSeg

/**
 * 参数曲线段（NURBS 控制数据；`kind:'spline'` 同时承载 Bézier 与 B 样条 ——
 * Bézier 就是一条两端重节点钳制的 B 样条，两者同一份数据形态）。
 *
 * 存在的意义：源几何真是一条参数曲线时（Draft 文字轮廓的 Bézier、投影出的
 * B 样条），本段让它以曲线身份进到 wire，而不是先被采样成折线。
 * `first`/`last` 是该边在**基曲线参数轴**上的裁剪区间；省略即整条曲线。
 */
export interface ProfileSplineSeg {
  kind: 'spline'
  /** 多项式次数 */
  degree: number
  /** 扁平控制点 `[x, y, x, y, …]` */
  poles: number[]
  /** 去重后的节点值（与 `multiplicities` 平行） */
  knots: number[]
  /** 各节点的重数 */
  multiplicities: number[]
  /** 周期（闭合回绕）曲线 */
  periodic?: boolean
  /** 每个控制点的权；非有理曲线省略 */
  weights?: number[]
  /** 裁剪起点（基曲线参数轴） */
  first?: number
  /** 裁剪终点（基曲线参数轴） */
  last?: number
}

/**
 * 椭圆段（Phase 3 G1-7）：草图椭圆或椭圆弧以精确曲线边进面。
 * `startAngle`/`endAngle` 为椭圆参数空间角度（主轴方向 = 0），
 * 全椭圆用 `0`/`2π`。`angleXU` 为主轴旋转角（弧度）。
 */
export interface ProfileEllipseSeg {
  kind: 'ellipse'
  cx: number
  cy: number
  majorRadius: number
  minorRadius: number
  angleXU: number
  startAngle: number
  endAngle: number
}

/**
 * 双曲线段（Phase 5 G1-1）：草图双曲线弧以精确曲线边进面。
 * `startParam`/`endParam` 为双曲函数参数（非角度）。
 */
export interface ProfileHyperbolaSeg {
  kind: 'hyperbola'
  cx: number
  cy: number
  majorRadius: number
  minorRadius: number
  angleXU: number
  startParam: number
  endParam: number
}

/**
 * 抛物线段（Phase 5 G1-1）：草图抛物线弧以精确曲线边进面。
 * `startParam`/`endParam` 为抛物线参数。
 */
export interface ProfileParabolaSeg {
  kind: 'parabola'
  vx: number
  vy: number
  angleXU: number
  focal: number
  startParam: number
  endParam: number
}

/** 一条有序 2D 轮廓段（直线、圆弧、参数曲线、椭圆、双曲线或抛物线）。 */
export type ProfileSeg =
  | ProfileLineSeg
  | ProfileArcSeg
  | ProfileCenterAngleArcSeg
  | ProfileCenterSweepArcSeg
  | ProfileCenterStartEndArcSeg
  | ProfileThreePointArcSeg
  | ProfileRadiusArcSeg
  | ProfileSagittaArcSeg
  | ProfileTangentArcSeg
  | ProfileTangentRadiusArcSeg
  | ProfileSplineSeg
  | ProfileEllipseSeg
  | ProfileHyperbolaSeg
  | ProfileParabolaSeg

/** 单个轮廓环：有序段序列（首尾相接）。 */
export interface ProfileLoop {
  segments: ProfileSeg[]
}

/**
 * A 2D contour that is already DRAWN — a pure-data `Blueprint`, or an array of
 * them (one per contour).
 *
 * Why the 2D entries accept this: a drawn contour carries no OCCT handle, and
 * without this path NO op can turn it into a Shape. Measured 2026-09-28 —
 * feeding a drawn `Blueprint` straight to `cad.extrude` fails with
 * `E_BREP_INPUT: argument carries no BREP handle`, and to `cad.sweep` with
 * `INVALID_SHAPE_ID`. The "draw → `sketchOnPlane` → `extrude`" pipeline
 * therefore needs this bridge; `cad.profile` takes it too, because both entries
 * share {@link toContourBlueprints} and a split acceptance rule would be a trap.
 */
export type DrawnContours = Blueprint | Blueprint[]

/** `cad.profile` 参数：轮廓环集合。语义见 {@link buildProfileShape}（嵌套=孔，不相交=独立岛）。 */
export interface ProfileParams {
  /**
   * 轮廓来源，两种等价形态：段环数据（`{segments: […]}`）或已绘制轮廓
   * （`Blueprint` / 其数组）。
   */
  contours: ProfileLoop[] | DrawnContours
  /**
   * 产物形态：'face'（默认）构面；'wire' 只交出不带面的最大岛外环 wire（1D 曲线），
   * 供扫掠族（sweep/loft/…）直接作 spine。'wire' 形态丢弃孔环（扫掠脊柱为单闭合轮廓）。
   */
  as?: 'face' | 'wire'
  /**
   * 构面时自动闭合轮廓：默认 `false`，轮廓末点与首点不重合抛 `E_PROFILE_OPEN`；
   * `true` 时在末点与首点之间补一条直线边并记录 `I_PROFILE_AUTO_CLOSED` 提示。
   * 仅对 `as:'face'` 生效；`as:'wire'` 保持允许开口链。
   */
  close?: boolean
  /**
   * 目标平面（2026-12-13）：与 `cad.sketchOnPlane` 同口径——接受平面名字符串
   * （`'XY'`（缺省）/ `'YZ'` / `'ZX'` / `'XZ'` / `'YX'` / `'ZY'` / `'front'` / …）
   * 或 `{ origin, normal, xAxis }` 坐标系；平面名与方向表与 CadQuery `Plane.named` 一致。
   * 缺省 XY：输入 2D 点即 (x, y, 0)、法向 +Z；`'XZ'`：局部 (u,v)->(X,Z)、面法向 -Y；
   * `'ZX'`：局部 (u,v)->(Z,X)、面法向 +Y（需要 +Y 时用它）。挤出默认沿该法向，
   * 反向挤出用 `mode:'backward'` 或负挤出距离。
   */
  plane?: PlaneSpec | string
  /** 沿目标平面正法向的偏移（mm）；与 `plane` 对象中的 offset 同时给定且不一致报 E_PROFILE_PLANE_CONFLICT。 */
  planeOffset?: number
  /**
   * true 时在运行诊断中输出 `I_SKETCH_FRAME`（及兼容的 `I_PROFILE_PLANE_NORMAL`）面法向与 extrude 缺省方向提示；
   * 默认 false，不进入普通错误输出。
   */
  diagnose?: boolean
}

// ── 参数自校验 ──

/**
 * True when a `contours` entry is an already-drawn contour rather than a
 * `ProfileLoop` data record. Discriminated on `curves` vs `segments`, so a
 * `ProfileLoop` can never be mistaken for one.
 * @param v - the candidate value.
 * @returns true when `v` is a `Blueprint`-shaped drawn contour.
 */
function isDrawnContour(v: unknown): v is Blueprint {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Array.isArray((v as Blueprint).curves)
}

/**
 * Flatten one nesting level of `contours`.
 *
 * Why: an array-valued producer (`fai.repeated(...)` — one loop per pattern instance)
 * is the natural way to write "40 holes here", but a `contours` entry is one loop.
 * Accepting `contours: [plate, holes]` and flattening here keeps that ergonomics
 * without making any downstream consumer learn about nesting: `assertProfileParams`,
 * {@link contourAnglesToRadians} and {@link buildProfileShape} all call this first,
 * so there is exactly one place where nesting is legal.
 *
 * Only arrays are flattened (one level); a `ProfileLoop` / `Blueprint` object is
 * left untouched, and the empty-array case stays visible for the caller's own
 * `E_PROFILE_*` diagnosis.
 *
 * @param contours - raw `contours` argument (may contain one level of nested arrays).
 * @returns a flat array when the input is an array; the input itself otherwise.
 */
export function flattenContours(contours: unknown): unknown {
  if (!Array.isArray(contours)) return contours
  const out: unknown[] = []
  for (const entry of contours) {
    if (Array.isArray(entry)) out.push(...entry)
    else out.push(entry)
  }
  return out
}

/**
 * Normalize a `contours` argument to `Blueprint[]`.
 *
 * Accepts the segment-loop data form, a single drawn contour, or an array of
 * drawn contours. The two forms are never mixed — a mixed array is a caller bug
 * and is rejected rather than half-interpreted.
 *
 * @param rawContours - the raw `contours` argument (`ProfileLoop[]` | `Blueprint` | `Blueprint[]`,
 *   possibly nested one level deep by `fai.repeated`).
 * @returns one `Blueprint` per contour, in input order.
 */
export function toContourBlueprints(rawContours: unknown): Blueprint[] {
  const contours = flattenContours(rawContours)
  if (isDrawnContour(contours)) return [contours]
  if (!Array.isArray(contours)) {
    throw new Error('E_PROFILE_NO_CONTOURS: profile requires at least one contour')
  }
  if (contours.length === 0) {
    throw new Error('E_PROFILE_NO_CONTOURS: profile requires at least one contour')
  }
  if (isDrawnContour(contours[0])) {
    for (const [i, c] of contours.entries()) {
      if (!isDrawnContour(c)) {
        throw new Error(`E_PROFILE_MIXED_CONTOURS: contour ${i} is a segment loop, not a drawn contour`)
      }
    }
    return contours as Blueprint[]
  }
  return (contours as ProfileLoop[]).map(
    (loop) =>
      new Blueprint(
        (loop?.segments ?? []).map((s) => profileSegToCurve(s as ProfileSegLike)),
      ),
  )
}

/**
 * 脚本面单位边界：把段环数据里 arc 的 `startAngle`/`endAngle` 从度换成弧度。
 *
 * 角度槽位换算统一走 `angleSlotToRadians`（`units.ts` 唯一真源）：
 * - 显式量纲优先（`90 * DEGREE` / `1.5708 * RADIAN`），折完的基准单位是度；
 * - 裸数字默认按**度**读，呈 π 分数形态（`isRadianByValue` 判据）时按**弧度**猜测
 *   并产生告警（经 `reportRuntimeNotice` 进入 `ExecutionResult.infos`）；
 * - 建议始终显式书写量纲。
 *
 * 为什么必须在这里做（而不是在 `profileSegToCurve` 里）：
 * - 量纲系统把这两个槽位声明成 `dim:'angle'`；
 * - 而 `geometry2d/` 的几何内部、以及内核产出的 `extractContours`（弧度）都是
 *   弧度。换算放在 op 入口，是"脚本面 ⟷ 内部"唯一的那道门；放进共享 helper
 *   会让内核产出回灌时被换算两次。
 *
 * 只认段环数据形态（`{segments:[…]}`）；已绘制轮廓（`Blueprint`）是纯几何，
 * 无数值参数，原样放过。就地修改入参数组——与 `cad.createSketch` 的
 * `anglesToRadians` 同理：params 每次执行新建，宿主不持有。
 *
 * @param rawContours - `params.contours` 原值（`ProfileLoop[]` | `Blueprint` | `Blueprint[]`，
 *   可能被 `fai.repeated` 嵌套一层）。
 */
export function contourAnglesToRadians(rawContours: unknown): void {
  const contours = flattenContours(rawContours)
  if (!Array.isArray(contours)) return
  // Per-loop dedup: each angle slot name only reports once per loop.
  const reported = new Set<string>()
  const onGuess = (slot: string) => (raw: number) => {
    const key = `${slot}:${raw}`
    if (reported.has(key)) return
    reported.add(key)
    reportRuntimeNotice(
      `[faijs] profile: bare number ${raw} in angle slot "${slot}" interpreted as RADIANS ` +
      `by numeric heuristic; write \`${raw} * RADIAN\` to make it explicit, ` +
      `or \`${raw} * DEGREE\` if you meant degrees`,
    )
  }
  for (const loop of contours) {
    if (!loop || typeof loop !== 'object') continue
    const segments = (loop as ProfileLoop).segments
    if (!Array.isArray(segments)) continue
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i] as ProfileSeg | undefined
      if (!seg || typeof seg !== 'object') continue
      if (seg.kind === 'arc') {
        const arc = seg as ProfileArcSeg
        if (typeof arc.startAngle === 'number') arc.startAngle = angleSlotToRadians(arc.startAngle, onGuess('startAngle'))
        if (typeof arc.endAngle === 'number') arc.endAngle = angleSlotToRadians(arc.endAngle, onGuess('endAngle'))
        const tol = 1e-6 * Math.max(1, Math.abs(arc.radius))
        const sx = arc.cx + arc.radius * Math.cos(arc.startAngle)
        const sy = arc.cy + arc.radius * Math.sin(arc.startAngle)
        const ex = arc.cx + arc.radius * Math.cos(arc.endAngle)
        const ey = arc.cy + arc.radius * Math.sin(arc.endAngle)
        for (const [label, actual, expected] of [
          ['x1', arc.x1, sx], ['y1', arc.y1, sy], ['x2', arc.x2, ex], ['y2', arc.y2, ey],
        ] as const) {
          if (actual !== undefined && Math.abs(actual - expected) > tol) {
            throw new FaijsError(
              'E_PROFILE_ARC_INCONSISTENT',
              `legacy arc ${label}=${actual} does not match endpoint derived from center/angles (${expected})`,
            )
          }
        }
        // 运行时入口立即归一为 centerAngleArc，下游只认一套几何实现。
        segments[i] = {
          kind: 'centerAngleArc',
          cx: arc.cx,
          cy: arc.cy,
          radius: arc.radius,
          startAngle: arc.startAngle,
          endAngle: arc.endAngle,
          ccw: arc.ccw,
        }
        continue
      }
      if (seg.kind === 'centerAngleArc') {
        const arc = seg as ProfileCenterAngleArcSeg
        if (typeof arc.startAngle === 'number') arc.startAngle = angleSlotToRadians(arc.startAngle, onGuess('startAngle'))
        if (typeof arc.endAngle === 'number') arc.endAngle = angleSlotToRadians(arc.endAngle, onGuess('endAngle'))
        continue
      }
      if (seg.kind === 'centerSweepArc') {
        const arc = seg as ProfileCenterSweepArcSeg
        if (typeof arc.startAngle === 'number') arc.startAngle = angleSlotToRadians(arc.startAngle, onGuess('startAngle'))
        if (typeof arc.sweepAngle === 'number') arc.sweepAngle = angleSlotToRadians(arc.sweepAngle, onGuess('sweepAngle'))
        continue
      }
      if (seg.kind === 'tangentRadiusArc') {
        const arc = seg as ProfileTangentRadiusArcSeg
        if (typeof arc.sweepAngle === 'number') arc.sweepAngle = angleSlotToRadians(arc.sweepAngle, onGuess('sweepAngle'))
      }
    }
  }
}

const KNOWN_SEGMENT_KINDS = new Set([
  'line', 'arc', 'centerAngleArc', 'centerSweepArc', 'centerStartEndArc',
  'threePointArc', 'radiusArc', 'sagittaArc', 'tangentArc', 'tangentRadiusArc',
  'spline', 'ellipse', 'hyperbola', 'parabola',
])

interface ArcFieldRule {
  required: readonly string[]
  optional?: readonly string[]
  enums?: Record<string, readonly string[]>
  booleans?: readonly string[]
}

const ARC_FIELD_RULES: Record<string, ArcFieldRule> = {
  arc: {
    required: ['cx', 'cy', 'radius', 'startAngle', 'endAngle', 'ccw'],
    optional: ['x1', 'y1', 'x2', 'y2'],
    booleans: ['ccw'],
  },
  centerAngleArc: {
    required: ['cx', 'cy', 'radius', 'startAngle', 'endAngle', 'ccw'],
    booleans: ['ccw'],
  },
  centerSweepArc: { required: ['cx', 'cy', 'radius', 'startAngle', 'sweepAngle'] },
  centerStartEndArc: {
    required: ['cx', 'cy', 'x1', 'y1', 'x2', 'y2', 'direction'],
    enums: { direction: ['short', 'long', 'ccw', 'cw'] },
  },
  threePointArc: { required: ['x1', 'y1', 'xm', 'ym', 'x2', 'y2'] },
  radiusArc: {
    required: ['x1', 'y1', 'x2', 'y2', 'radius', 'side'],
    optional: ['span'],
    enums: { side: ['left', 'right'], span: ['short', 'long'] },
  },
  sagittaArc: { required: ['x1', 'y1', 'x2', 'y2', 'sagitta'] },
  tangentArc: { required: ['x1', 'y1', 'tx', 'ty', 'x2', 'y2'] },
  tangentRadiusArc: { required: ['x1', 'y1', 'tx', 'ty', 'radius', 'sweepAngle'] },
}

function validateProfileSegmentShape(seg: unknown, loopIndex: number, segIndex: number): void {
  const where = `contour ${loopIndex} segment ${segIndex}`
  if (!seg || typeof seg !== 'object' || Array.isArray(seg)) {
    throw new FaijsError('E_PROFILE_SEG_FIELD', `${where} must be an object`)
  }
  const record = seg as Record<string, unknown>
  const kind = record.kind
  if (typeof kind !== 'string' || !KNOWN_SEGMENT_KINDS.has(kind)) {
    throw new FaijsError(
      'E_PROFILE_SEG_UNKNOWN_KIND',
      `${where} has unknown kind "${String(kind)}"; expected one of ${[...KNOWN_SEGMENT_KINDS].join(', ')}`,
    )
  }
  const rule = ARC_FIELD_RULES[kind]
  if (!rule) return
  const allowed = [...rule.required, ...(rule.optional ?? [])]
  for (const key of Object.keys(record)) {
    if (key !== 'kind' && !allowed.includes(key)) {
      throw new FaijsError(
        'E_PROFILE_SEG_FIELD',
        `${where} (${kind}) has unsupported field "${key}"; valid fields are: ${allowed.join(', ')}`,
      )
    }
  }
  for (const key of rule.required) {
    if (record[key] === undefined || record[key] === null) {
      throw new FaijsError(
        'E_PROFILE_SEG_FIELD',
        `${where} (${kind}) is missing required field "${key}"; valid fields are: ${allowed.join(', ')}`,
      )
    }
  }
  for (const key of allowed) {
    const value = record[key]
    if (value === undefined) continue
    const enumVals = rule.enums?.[key]
    if (enumVals) {
      if (typeof value !== 'string' || !enumVals.includes(value)) {
        throw new FaijsError(
          'E_PROFILE_SEG_FIELD',
          `${where} (${kind}) field "${key}" must be one of ${enumVals.join(' | ')}, got ${JSON.stringify(value)}`,
        )
      }
      continue
    }
    if (rule.booleans?.includes(key)) {
      if (typeof value !== 'boolean') {
        throw new FaijsError('E_PROFILE_SEG_FIELD', `${where} (${kind}) field "${key}" must be boolean`)
      }
      continue
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new FaijsError('E_PROFILE_SEG_FIELD', `${where} (${kind}) field "${key}" must be a finite number`)
    }
  }
}

/**
 * Validate profile parameters: `contours` must be a non-empty contour set —
 * either segment loops (each with at least one segment) or drawn contours.
 * @param params the raw profile operation parameters.
 */
export function assertProfileParams(params: Record<string, unknown>): void {
  const contours = flattenContours(params.contours)
  if (isDrawnContour(contours)) return
  if (!Array.isArray(contours) || contours.length === 0) {
    throw new Error('E_PROFILE_NO_CONTOURS: profile requires at least one contour')
  }
  // Discriminate the whole array at once so a mixed set names the real defect
  // (E_PROFILE_MIXED_CONTOURS) instead of falling into the loop-shape branch and
  // reporting a drawn contour as a malformed segment loop.
  const drawn = contours.map((c) => isDrawnContour(c))
  if (drawn.some(Boolean)) {
    if (!drawn.every(Boolean)) {
      const bad = drawn.indexOf(false)
      throw new Error(
        `E_PROFILE_MIXED_CONTOURS: contour ${bad} is a segment loop while contour ${drawn.indexOf(true)} is a drawn contour — the two forms cannot be mixed`,
      )
    }
    return
  }
  for (const [loopIndex, loop] of contours.entries()) {
    if (!loop || typeof loop !== 'object' || !Array.isArray((loop as ProfileLoop).segments)) {
      throw new Error('E_PROFILE_BAD_LOOP: each contour must have a segments array')
    }
    if ((loop as ProfileLoop).segments.length === 0) {
      throw new Error('E_PROFILE_EMPTY_LOOP: a contour must have at least one segment')
    }
    for (const [segIndex, seg] of (loop as ProfileLoop).segments.entries()) {
      validateProfileSegmentShape(seg, loopIndex, segIndex)
    }
  }
}

/**
 * BREP 路径：2D 轮廓集合 → planar face 集合。
 *
 * GOTCHA（2026-09-26，Beds part16/39）：环语义是「**嵌套 = 孔，不相交 = 独立岛**」
 * （与 FreeCAD 草图一致），不是「面积最大者当外环、其余全当孔」。旧实现把双岛轮廓的
 * 第二个岛判成「洞外面」→ `addHolesInFace` 收到与外环不相交的 wire → 构面退化
 * （7 面、volume 0）。多岛产物 = compound（每岛一面、各带自己的孔），下游
 * `cad.extrude` 对 compound 输入逐面挤出（kernel MakePrism 收复合形状）。
 *
 * @param params - 轮廓来源（段环数据或已绘制轮廓）与产物形态。
 * @returns Shape（单岛为 face；多岛为 face 的 compound；`as:'wire'` 单链为 1D 曲线、多链为 wire compound）。
 */
export function buildProfileShape(params: ProfileParams): Shape {
  const kernel = getBrepApi()
  const as = params.as ?? 'face'

  // 【plane 支持，2026-12-13】与 `cad.sketchOnPlane` 共用 resolvePlane：平面名字符串、
  // `{origin, normal, xAxis}` 坐标系、缺省 XY 三种形态同口径；轮廓按平面框抬升
  // （XY 时即旧的 z=0 行为），面/线的平面法向随之确定，供下游 extrude 缺省使用。
  let planeSpec: PlaneSpec | string = params.plane ?? 'XY'
  if (params.planeOffset !== undefined) {
    if (typeof planeSpec === 'string') {
      planeSpec = { plane: planeSpec, offset: params.planeOffset }
    } else if (planeSpec.offset !== undefined && planeSpec.offset !== params.planeOffset) {
      throw new OpError(
        'profile',
        'E_PROFILE_PLANE_CONFLICT',
        `[api/profile] E_PROFILE_PLANE_CONFLICT: plane.offset=${planeSpec.offset} conflicts with planeOffset=${params.planeOffset}`,
      )
    } else {
      planeSpec = { ...planeSpec, offset: params.planeOffset }
    }
  }
  const plane = resolvePlane(planeSpec)
  const planeNormal: [number, number, number] = [plane.zDir.x, plane.zDir.y, plane.zDir.z]
  if (params.diagnose === true) {
    const n = planeNormal
    const axisName = (v: readonly number[]): string => {
      if (v[0] !== 0) return v[0]! > 0 ? '+X' : '-X'
      if (v[1] !== 0) return v[1]! > 0 ? '+Y' : '-Y'
      if (v[2] !== 0) return v[2]! > 0 ? '+Z' : '-Z'
      return `(${v.join(', ')})`
    }
    reportRuntimeNotice(
      `[faijs] profile plane normal (${n.join(', ')}), extrude default direction ${axisName(n)}`,
      { code: 'I_PROFILE_PLANE_NORMAL', severity: 'info', op: 'profile' },
    )
    reportSketchFrame(plane, planeSpecName(planeSpec), 'profile', true)
  }

  // F2（2026-09-27）：环分类统一到纯 2D 管线 `organiseBlueprints`
  // （geometry2d/，brepjs 移植）。「嵌套=孔，不相交=独立岛」语义与既有
  // `profile-multi-island.test.ts` 断言一致；多岛 → 多个顶层，岛+孔 →
  // CompoundBlueprint（[0]=外环，[1..]=孔）。
  //
  // 2026-09-28：段环数据与「已绘制轮廓」（`Blueprint`）在此归一 —— 两条
  // 来源只差一次 `toContourBlueprints`，下游分类/构面完全共享。
  const rawBlueprints = toContourBlueprints(params.contours)

  // 'wire' 形态：逐条输入链按序组装 wire（1D 曲线），供扫掠族作 spine。
  // 单链 → 该链 wire；多链 → wires 的 compound（孔/岛分类只对成面有意义）。
  if (as === 'wire') {
    if (rawBlueprints.length === 1) {
      const wire = blueprintToWire(kernel, rawBlueprints[0]!, plane)
      return fromBrepCurve(solidToShape(kernel, wire), { solid: wire })
    }
    const wires = rawBlueprints.map((bp) => blueprintToWire(kernel, bp, plane))
    const compound = kernel.makeCompound(wires)
    return fromBrepCurve(solidToShape(kernel, compound), { solid: compound })
  }

  const closedBlueprints = ensureClosedBlueprints(rawBlueprints, {
    op: 'profile',
    close: params.close === true,
  })
  const organised = organiseBlueprints(closedBlueprints)

  // 每岛一面（岛的外环 + 直接子环为孔）
  const faces: ReturnType<BrepEngineApi['makeFace']>[] = []
  for (const entry of organised.blueprints) {
    if (entry instanceof CompoundBlueprint) {
      const outerWire = blueprintToWire(kernel, entry.blueprints[0]!, plane)
      const face = kernel.makeFace(outerWire)
      const holes = entry.blueprints.slice(1).map((h) => blueprintToWire(kernel, h, plane))
      if (holes.length > 0) {
        const faced = kernel.addHolesInFace(face, holes)
        kernel.release(face)
        faces.push(faced)
      } else {
        faces.push(face)
      }
    } else {
      faces.push(kernel.makeFace(blueprintToWire(kernel, entry, plane)))
    }
  }

  if (faces.length === 1) {
    const f = faces[0]!
    // 【缺省方向改造】登记构面平面的法向提示，使后续 extrude 缺省方向与轮廓绕向
    // 无关（正向/反向都稳定）；XY 缺省即 +Z。
    return fromBrepFace(solidToShape(kernel, f), { solid: f, planeNormal })
  }
  const compound = kernel.makeCompound(faces as never)
  return fromBrep(solidToShape(kernel, compound), { solid: compound, planeNormal })
}

/**
 * Convert a pure-2D Blueprint to a 3D wire on the target plane for planar face construction.
 * @param kernel - the BREP engine handle-bridge.
 * @param bp - the blueprint whose ordered curves become wire edges.
 * @param plane - the resolved target plane frame (XY ⇒ 恒等抬升，即旧的 z=0 行为).
 * @returns the wire handle.
 */
function blueprintToWire(kernel: BrepEngineApi, bp: Blueprint, plane: Plane): ReturnType<BrepEngineApi['makeWire']> {
  const edges: ReturnType<BrepEngineApi['makeLineEdge']>[] = []
  const pt3 = ([x, y]: [number, number]): { x: number; y: number; z: number } => {
    const p = liftPointToPlane(plane, x, y)
    return { x: p.x, y: p.y, z: p.z }
  }
  for (const c of bp.curves) {
    switch (c.kind2d) {
      case 'line':
        edges.push(
          kernel.makeLineEdge(
            pt3([c.ox, c.oy]),
            pt3([c.ox + c.dx * c.len, c.oy + c.dy * c.len]),
          ),
        )
        break
      case 'bezier':
        edges.push(kernel.makeBezierEdge(c.poles.map(pt3)))
        break
      case 'circle': {
        // 完整圆：拆两段半圆 makeArcEdge（避免三点退化）。
        edges.push(kernel.makeArcEdge(pt3(evaluateCurve2d(c, 0)), pt3(evaluateCurve2d(c, Math.PI / 2)), pt3(evaluateCurve2d(c, Math.PI))))
        edges.push(kernel.makeArcEdge(pt3(evaluateCurve2d(c, Math.PI)), pt3(evaluateCurve2d(c, (3 * Math.PI) / 2)), pt3(evaluateCurve2d(c, 2 * Math.PI))))
        break
      }
      case 'trimmed': {
        if (c.basis.kind2d === 'circle') {
          // 圆弧：以 start/mid/end 三点构真实 makeArcEdge（保留光滑柱面，勿拆成折线段）
          edges.push(kernel.makeArcEdge(pt3(evaluateCurve2d(c, 0)), pt3(evaluateCurve2d(c, 0.5)), pt3(evaluateCurve2d(c, 1))))
          break
        }
        const b = curveBounds(c)
        const pts: Array<{ x: number; y: number; z: number }> = []
        for (let k = 0; k <= 32; k++) {
          const t = b.first + ((b.last - b.first) * k) / 32
          pts.push(pt3(evaluateCurve2d(c, t)))
        }
        for (let k = 0; k < pts.length - 1; k++) edges.push(kernel.makeLineEdge(pts[k]!, pts[k + 1]!))
        break
      }
      case 'ellipse':
      case 'bspline': {
        const b = curveBounds(c)
        const n = 32
        const pts: Array<{ x: number; y: number; z: number }> = []
        for (let k = 0; k <= n; k++) {
          const t = b.first + ((b.last - b.first) * k) / n
          pts.push(pt3(evaluateCurve2d(c, t)))
        }
        for (let k = 0; k < pts.length - 1; k++) edges.push(kernel.makeLineEdge(pts[k]!, pts[k + 1]!))
        break
      }
    }
  }
  return kernel.makeWire(edges)
}

/**
 * 从 2D 轮廓构造平面（creator，无输入）。仅 BREP 可用。
 *
 * **产物与消费**：缺省产物是 `face`，`as:'wire'` 是 `wire`（多链为 `compound`）；两者都是 2D，
 * **永不被消费**（R6）——同一个 `f` 可以喂给多次 `cad.extrude`。喂进体积型语句后按 R7
 * 隐式隐藏（`hiddenSource: 'implicit'`），`--include-2d` 可与实体一并导出。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name profile
 * @returns Shape 平面几何（mesh 三角化 + BREP 句柄）；`as:'wire'` 时返回 1D 线框（运行期 kind 为 `wire` / `edge`，多链为 `compound`）。
 * @param params.contours - 有序 2D 轮廓（线段/圆弧；外环 + 孔），或已绘制轮廓（单个 Blueprint 或其数组）。type:ProfileLoop[]|Blueprint|Blueprint[] required:true
 * @param params.as - 产物形态：'face'（默认）构面；'wire' 逐链交 wire（单链 1D 线框，多链 compound）。type:'face'|'wire' required:false
 * @param params.close - 构面时自动闭合轮廓：默认 false，首尾不重合抛 E_PROFILE_OPEN；true 时补一条首尾直线边并报 I_PROFILE_AUTO_CLOSED。type:boolean required:false
 * @param params.plane - 目标平面：平面名字符串（'XY'（缺省）/ 'YZ' / 'ZX' / 'XZ' / 'YX' / 'ZY' / 'front' / …，命名与方向表与 CadQuery Plane.named 一致）或 `{ origin, normal, xAxis }` 坐标系（与 `cad.sketchOnPlane` 同口径）。XZ 法向 -Y，ZX 法向 +Y。type:string|object required:false
 * @param params.diagnose - true 时输出 I_PROFILE_PLANE_NORMAL 信息提示面法向与 extrude 缺省方向（默认 false）。type:boolean required:false
 * @example
 * const f = cad.profile({ contours: [{ segments: [{ kind:'line', x1:0,y1:0,x2:10,y2:0 }, ...] }] })
 * const w = cad.profile({ contours: [{ segments: [{ kind:'line', x1:0,y1:0,x2:10,y2:0 }, ...] }], as: 'wire' })
 * // XZ 平面构面（法向 -Y），随后 cad.extrude(f, 5) 缺省即沿 -Y；反向挤出用 cad.extrude(f, 5, { mode: 'backward' })
 * const fx = cad.profile({ contours: [loop], plane: 'XZ' })
 * // 需要面法向 +Y 时用成对反向平面 ZX（局部 (u,v)->(Z,X)），与 CadQuery Plane.named 一致
 * const fz = cad.profile({ contours: [loop], plane: 'ZX' })
 * // 角度槽位显式带单位：脚本面角度基准是度（DEGREE），* RADIAN 也可用于显式弧度；裸数字/裸弧度表达式会走角度猜测并可能产生 W_ANGLE_GUESS。
 * const loop = { segments: [{ kind: 'line', x1: -10, y1: 0, x2: 10, y2: 0 }, { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: 0 * DEGREE, endAngle: 180 * DEGREE, ccw: true }] }
 * const f = cad.profile({ contours: [loop] })
 */
export const profile = defineOp({
  brep(params: Record<string, unknown>) {
    assertProfileParams(params)
    contourAnglesToRadians(params.contours)
    return buildProfileShape(params as unknown as ProfileParams)
  },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [] } } as Provenance,

  spec: contoursDimSpec(),
})
