/**
 * sections/contract — `SectionSet`：STL / STEP 逆向建模的截面数据契约
 *
 * 为什么需要一份契约而不是复用 `sectionByPlane`：`sectionByPlane` 是**产物型** op
 * （吐 `Shape`，参与消费/`keep()`/命名 lineage），逆向建模要的是**可读数据**——
 * 扫一批层、拿面积表与有序环、直接喂建模、落盘比对。两者产物类型不同、入参形态不同、
 * 空结果的语义也不同（产物型必须报错，扫描型空层是观测值），因此不共用 op。
 *
 * 方案：`docs/plans/2026-12-15-section-set-api.md`。
 *
 * 三条硬约束：
 * 1. **纯 JSON 可序列化**：字段只允许 number / string / boolean / 数组 / 普通对象。
 *    禁止 TypedArray —— `Float32Array` 经 `JSON.stringify` 会退化成 `{"0":…}`。
 * 2. **空层不报错**：`levels` 展开后逐层必有记录，无交线的层是
 *    `{ at, area: 0, rings: [], ringCount: 0 }`。
 * 3. **未量化坐标算面积**：`digits` 只作用于输出的 `pts` / `centroid`，`area` 一律用
 *    原始坐标计算，否则量化误差会污染 A(z)。
 */

import type { Point2, Vec3 } from './plane-geometry'
import {
  planeBasisOf,
  polygonCentroid2D,
  pointInPolygon2D,
  quantize,
  reverseLoop,
  rotateToCanonicalStart,
  signedArea2D,
} from './plane-geometry'
import { faijsError } from '../faijs-error'
import { toRadians } from '../../units'

/** 契约版本。字段语义变化必须进位。 */
export type SectionSetVersion = 1

/** 截面平面与平面基。 */
export interface SectionPlane {
  /** 平面上一点（mm）；`levels` 自此处沿 `normal` 量。 */
  point: Vec3
  /** 单位法向。 */
  normal: Vec3
  /** 平面内 u 轴（单位向量，构造规则见 {@link planeBasisOf}）。 */
  u: Vec3
  /** 平面内 v 轴（= `normal × u`）。 */
  v: Vec3
  /** 轴向糖的记录：`plane: { axis: 'z' }` 时写 `'z'`，显式点/法向时省略。 */
  axis?: 'x' | 'y' | 'z'
}

/** 精确直线段（`(u, v)` 平面内）。 */
export interface SectionLineSegment {
  kind: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * 精确圆弧段（`(u, v)` 平面内，**角度一律为度**）。
 * `startDeg`/`endDeg` 沿段走向：`endDeg = startDeg ± sweepDeg`（不归一到 [0, 360)，全圆为 ±360），
 * `ccw=true` 表示沿 `(u, v)` 坐标系内角度增大方向走。
 */
export interface SectionArcSegment {
  kind: 'arc'
  cx: number
  cy: number
  r: number
  startDeg: number
  endDeg: number
  ccw: boolean
  /** Derived read-only convenience fields (2D start point). */
  x1: number
  y1: number
  /** Derived read-only convenience fields (2D end point). */
  x2: number
  y2: number
  /** Derived read-only convenience fields (2D arc midpoint). */
  xm: number
  ym: number
  /** Derived sweep magnitude in degrees (>= 0). */
  sweepDeg: number
  /** Start angle in radians (equivalent to `startDeg`). */
  startRad: number
  /** End angle in radians (equivalent to `endDeg`). */
  endRad: number
  /** Sweep magnitude in radians (equivalent to `sweepDeg`). */
  sweepRad: number
}

/**
 * Build an arc segment with derived endpoint / midpoint / sweep fields filled in.
 * @param cx - circle center x in section coordinates.
 * @param cy - circle center y in section coordinates.
 * @param r - radius.
 * @param startDeg - start angle in degrees.
 * @param endDeg - end angle in degrees (signed by direction).
 * @param ccw - true when traversal turns counter-clockwise in (u, v).
 * @returns complete arc segment.
 */
export function makeArcSegment(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
  ccw: boolean,
): SectionArcSegment {
  const sweepDeg = Math.abs(endDeg - startDeg)
  const midDeg = startDeg + (ccw ? 1 : -1) * sweepDeg / 2
  const pt = (deg: number): Point2 => {
    const a = toRadians(deg)
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  }
  const [x1, y1] = pt(startDeg)
  const [x2, y2] = pt(endDeg)
  const [xm, ym] = pt(midDeg)
  return { kind: 'arc', cx, cy, r, startDeg, endDeg, ccw, x1, y1, x2, y2, xm, ym, sweepDeg, startRad: toRadians(startDeg), endRad: toRadians(endDeg), sweepRad: toRadians(sweepDeg) }
}

/** `other` 段携带的 2D 精确样条（由 3D NURBS 控制点投影得到；投影是仿射变换，结果精确）。 */
export interface SectionSpline2D {
  degree: number
  poles: Point2[]
  weights?: number[]
  knots: number[]
  multiplicities: number[]
  periodic: boolean
  rational: boolean
  first: number
  last: number
}

/** 非 line/circle 交线段的曲线种类（如实标注，不伪装成圆弧）。 */
export type SectionOtherCurveKind =
  | 'ellipse'
  | 'hyperbola'
  | 'parabola'
  | 'bspline'
  | 'bezier'
  | 'offset'
  | 'other'

/** 非 line/circle 段：给出真实端点与曲线种类；有 NURBS 数据时附 `spline`。 */
export interface SectionOtherSegment {
  kind: 'other'
  curve: SectionOtherCurveKind
  x1: number
  y1: number
  x2: number
  y2: number
  spline?: SectionSpline2D
  /** False for analytic line/circle/ellipse/parabola/hyperbola; true for bspline/bezier/offset/other. */
  approx?: boolean
  /** 3D edge tolerance reference in mm. */
  tolerance?: number
  /** Analytic ellipse block when `curve === 'ellipse'`. */
  ellipse?: { cx: number; cy: number; majorRadius: number; minorRadius: number; xDir: [number, number]; yDir: [number, number]; first: number; last: number }
  /** Analytic parabola block when `curve === 'parabola'`. */
  parabola?: { vx: number; vy: number; focal: number; xDir: [number, number]; yDir: [number, number]; first: number; last: number }
  /** Analytic hyperbola block when `curve === 'hyperbola'`. */
  hyperbola?: { cx: number; cy: number; majorRadius: number; minorRadius: number; xDir: [number, number]; yDir: [number, number]; first: number; last: number }
}

/** 环的精确基元段（无离散采样，与环同向、同循环序）。 */
export type SectionSegment = SectionLineSegment | SectionArcSegment | SectionOtherSegment

/** 一个环。外环与孔环同构，靠 `parent` 区分。 */
export interface SectionRing {
  /** 平面 2D 点，闭合环（首点不重复）。 */
  pts: Point2[]
  /** 是否为孔环（等价于 `parent >= 0`，冗余字段便于阅读）。 */
  isHole: boolean
  /** 所属外环在本层 `rings` 数组中的下标；外环自身为 `-1`。 */
  parent: number
  /** 带符号面积（mm²）：外环为正、孔环为负。 */
  area: number
  /** 平面 2D 质心（面积加权）。 */
  centroid: Point2
  /**
   * 精确基元段（可选；引擎有 `curveData` 且该环由解析交线构成时给出）。
   * 与 `pts` 同向（外环 CCW、孔环 CW），循环序以**段端点中字典序最小者**为起点——
   * 折线 `pts` 的起点仍按采样点取最小，含圆弧时 `pts[0]` 可能落在弧中段，
   * 两者起点不一定重合。角度字段单位为度。
   */
  segments?: SectionSegment[]
}

/** 未闭合链的端点（世界坐标 mm）。 */
export interface SectionOpenChainEndpoint {
  /** 链起点 [x, y, z]。 */
  start: Vec3
  /** 链终点 [x, y, z]（最后一笔走到的位置）。 */
  end: Vec3
}

/** 退化层的诊断证据（只在 `status === 'degenerate' | 'error'` 时给出）。 */
export interface SectionDegenerateDiagnostics {
  /** 未闭合链数量。 */
  openChainCount: number
  /** 各未闭合链的端点（世界坐标 mm）。 */
  openChains: SectionOpenChainEndpoint[]
  /** 候选偏移平面：at 为绝对层位，offset 为相对请求层位的法向偏移量（mm）。 */
  candidateOffsetPlanes: Array<{ at: number; offset: number }>
  /** 退化归类。 */
  reason: 'kernel-empty' | 'open-chain' | 'tangent' | 'zero-area' | 'error'
  /** 仅 reason === 'error' 时给出内核/处理异常文本。 */
  error?: string
}

/**
 * 层状态。
 * - `compared`：正常产出环/面积；
 * - `empty`：平面与几何包围盒不相交（真无材料）；
 * - `degenerate`：平面落在包围盒内但交线退化（空交线/相切/开链/零面积），附 `diagnostics`；
 * - `error`：该层求交/处理抛错，附 `diagnostics.error`，不中断整批扫描。
 */
export type SectionLevelStatus = 'compared' | 'empty' | 'degenerate' | 'error'

/** 退化重试的缺省法向微偏移（mm）：`autoOffset: true` 时使用。 */
export const DEFAULT_AUTO_OFFSET_EPSILON = 1e-3

/** 一层截面的观测值。 */
export interface SectionLevel {
  /** 沿 `plane.normal` 自 `plane.point` 的有符号距离（mm）。 */
  at: number
  /**
   * 净面积（mm²）。`cad.sections` 侧优先取内核精确值（缝面后 `getSurfaceArea`），
   * 因此与 `Σ rings[].area` 在 `tol > 0` 时可能有微小差异（`rings[]` 是折线面积）。
   */
  area: number
  /** `area` 是否精确。`false` 表示走了降级路径（缝面失败 → 折线多边形面积）。 */
  areaExact?: boolean
  /** 环数（`rings.length`）。空层为 0，冗余字段便于快速判空。 */
  ringCount: number
  /** 环数组：外环、其全部孔环、下一个外环……（见 {@link normalizeRings}）。 */
  rings: SectionRing[]
  /** 降级/退化说明，例如 `'tangent'` / `'face-stitch-failed'` / `'open-chain'`。 */
  notes?: string[]
  /**
   * 层状态：区分真无材料（`empty`）与交线退化（`degenerate`）；`error` 表示单层异常。
   * `empty` 仅在“内核无交线且平面与包围盒不相交”时成立——包围盒内无交线/相切记
   * `degenerate`，不冒充空层。
   */
  status?: SectionLevelStatus
  /** 退化诊断（仅 `degenerate` / `error` 时给出）。 */
  diagnostics?: SectionDegenerateDiagnostics
  /**
   * 实际采样层位相对 `at` 的法向偏移（mm）。仅在 `autoOffset` 开启时写回：0 = 未偏移，
   * ±ε = 自动微偏移重试命中；`at` 仍保留请求层位。
   */
  sampledOffset?: number
}

/** 一次扫描的完整结果。 */
export interface SectionSet {
  /** 契约版本。 */
  v: SectionSetVersion
  /** 坐标单位，恒为 `'mm'`。 */
  unit: 'mm'
  /** 输入声明的原始单位（mesh 侧可能非 mm）。 */
  sourceUnit?: string
  /** 平面与平面基。 */
  plane: SectionPlane
  /**
   * `pts` 的离散精度（mm，弦高）。`0` 表示精确（网格侧的三角-平面交点无离散化）。
   * 比较/验收时用来判断 `pts` 级指标的置信度。
   */
  tol: number
  /** 层数组，按 `at` 单调递增。 */
  levels: SectionLevel[]
}

/** `levels` 的四种写法。 */
export type LevelsSpec =
  | number
  | number[]
  | { from: number; to: number; step: number }
  | { from: number; to: number; count: number }

/** 平面写法：轴向糖，或显式点 + 法向。 */
export type SectionPlaneSpec =
  | { axis: 'x' | 'y' | 'z' }
  | { point: Vec3; normal: Vec3 }

/** 两个 `sections` 入口共用的参数。 */
export interface SectionsOptions {
  /** 平面；缺省 `{ axis: 'z' }`。 */
  plane?: SectionPlaneSpec
  /** 层规格，见 {@link expandLevels}。 */
  levels: LevelsSpec
  /** `pts` / `centroid` 的小数位数；缺省 {@link DEFAULT_DIGITS}。 */
  digits?: number
  /** 面积小于该值（mm²）的环丢弃；缺省 0。 */
  minArea?: number
  /** `pts` 弦高（mm）。仅 `cad.sections` 有效；`cad_mesh.sections` 忽略并记 `tol: 0`。 */
  tol?: number
  /**
   * 退化层自动沿法向做一次 epsilon 微偏移重试（仅 `cad.sections` 有效；`cad_mesh.sections` 忽略）。
   * `true` 用缺省 {@link DEFAULT_AUTO_OFFSET_EPSILON} mm；也可给正数自定义 epsilon。
   * 命中时 `at` 保留请求层位，`sampledOffset` 写回实际偏移 ±ε。
   */
  autoOffset?: boolean | number
}

/** 缺省坐标位数。4 位（0.1 µm）远高于三角化/测量精度，同时让 JSON 保持可读。 */
export const DEFAULT_DIGITS = 4

/** `cad.sections` 的缺省弦高（mm）。 */
export const DEFAULT_SECTION_TOL = 1e-3

/** 单次扫描的层数上限（防止 `step: 0.0001` 这类手滑）。 */
export const MAX_SECTION_LEVELS = 2000

const AXIS_NORMAL: Record<'x' | 'y' | 'z', Vec3> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
}

/**
 * 解析平面参数。
 * @param spec - 轴向糖或显式点/法向；缺省 `{ axis: 'z' }`。
 * @returns 平面（点、单位法向、平面基、轴向记录）。
 */
export function resolveSectionPlane(spec?: SectionPlaneSpec): SectionPlane {
  if (spec === undefined) {
    return { point: [0, 0, 0], normal: AXIS_NORMAL.z, ...planeBasisOf(AXIS_NORMAL.z), axis: 'z' }
  }
  const hasAxis = (spec as { axis?: unknown }).axis !== undefined
  const hasFrame = (spec as { normal?: unknown }).normal !== undefined
  if (hasAxis === hasFrame) {
    throw faijsError(
      'E_SECTIONS_BAD_PLANE',
      'plane must be either { axis } or { point, normal }',
      { hint: "写 plane: { axis: 'z' } 或 plane: { point: [0,0,0], normal: [0,0,1] }，二选一。" },
    )
  }
  if (hasAxis) {
    const axis = (spec as { axis: 'x' | 'y' | 'z' }).axis
    if (!(axis in AXIS_NORMAL)) {
      throw faijsError('E_SECTIONS_BAD_PLANE', `plane.axis must be 'x' | 'y' | 'z', got ${JSON.stringify(axis)}`, { hint: 'sections 的 plane.axis 只能是 "x" | "y" | "z"。' })
    }
    return { point: [0, 0, 0], normal: AXIS_NORMAL[axis], ...planeBasisOf(AXIS_NORMAL[axis]), axis }
  }
  const frame = spec as { point: Vec3; normal: Vec3 }
  const point = checkVec(frame.point, 'plane.point')
  const normal = checkVec(frame.normal, 'plane.normal')
  return { point, normal: unit(normal), ...planeBasisOf(normal) }
}

function checkVec(v: unknown, name: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw faijsError('E_SECTIONS_BAD_VEC', `${name} must be [x, y, z] finite numbers`, {
      hint: '坐标写纯数字元组，例如 [0, 0, 5]；带单位的量请先取数值。',
    })
  }
  return [v[0] as number, v[1] as number, v[2] as number]
}

function unit(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!Number.isFinite(len) || len === 0) throw faijsError('E_SECTIONS_BAD_VEC', 'plane.normal must be non-zero', { hint: '截面/平面法向必须是非零 [x, y, z] 有限向量。' })
  return [v[0] / len, v[1] / len, v[2] / len]
}

/**
 * 展开 `levels` 规格。
 *
 * 四种写法（同一意图允许多种写法）：单个数、显式数组、`{ from, to, step }`、
 * `{ from, to, count }`。展开结果按升序去重（`1e-9` 容差）——`at` 单调递增是契约。
 * @param spec - 层规格。
 * @returns 升序 `at` 数组（沿法向自 `plane.point` 的有符号距离，mm）。
 */
export function expandLevels(spec: LevelsSpec): number[] {
  let raw: number[]
  if (typeof spec === 'number') {
    raw = [spec]
  } else if (Array.isArray(spec)) {
    raw = spec.map((v, i) => checkNum(v, `levels[${i}]`))
    if (raw.length === 0) throw faijsError('E_SECTIONS_BAD_LEVELS', 'levels array must not be empty', { hint: 'sections 的 levels 必须是非空递增数值数组（或正整数 count）；检查 level 数量与范围。' })
  } else if (spec && typeof spec === 'object' && 'count' in spec) {
    const from = checkNum(spec.from, 'levels.from')
    const to = checkNum(spec.to, 'levels.to')
    const count = spec.count
    if (!Number.isInteger(count) || count < 1) {
      throw faijsError('E_SECTIONS_BAD_LEVELS', `levels.count must be a positive integer, got ${JSON.stringify(count)}`, { hint: 'sections 的 levels 必须是非空递增数值数组（或正整数 count）；检查 level 数量与范围。' })
    }
    if (to < from) throw faijsError('E_SECTIONS_BAD_LEVELS', `levels.to (${to}) must be >= levels.from (${from})`, { hint: 'sections 的 levels 必须是非空递增数值数组（或正整数 count）；检查 level 数量与范围。' })
    raw = count === 1 ? [from] : Array.from({ length: count }, (_, i) => from + ((to - from) * i) / (count - 1))
    if (count > 1) raw[raw.length - 1] = to
  } else if (spec && typeof spec === 'object' && 'step' in spec) {
    const from = checkNum(spec.from, 'levels.from')
    const to = checkNum(spec.to, 'levels.to')
    const step = checkNum(spec.step, 'levels.step')
    if (!(step > 0)) throw faijsError('E_SECTIONS_BAD_LEVELS', `levels.step must be > 0, got ${step}`, { hint: 'sections 的 levels 必须是非空递增数值数组（或正整数 count）；检查 level 数量与范围。' })
    if (to < from) throw faijsError('E_SECTIONS_BAD_LEVELS', `levels.to (${to}) must be >= levels.from (${from})`, { hint: 'sections 的 levels 必须是非空递增数值数组（或正整数 count）；检查 level 数量与范围。' })
    const n = Math.floor((to - from) / step + 1e-9)
    raw = []
    for (let i = 0; i <= n; i++) raw.push(from + i * step)
    // 末端命中（避免浮点累积让最后一行差 1e-12 被丢掉）
    if (raw.length === 0 || Math.abs(raw[raw.length - 1]! - to) > 1e-9) {
      if (raw.length === 0 || to - raw[raw.length - 1]! > 1e-9) raw.push(to)
    }
  } else {
    throw faijsError('E_SECTIONS_BAD_LEVELS', 'levels must be a number, number[], { from, to, step } or { from, to, count }', {
      hint: "例：levels: { from: 0, to: 4, step: 0.05 }（49 层）、levels: [0, 2.5, 5]、levels: 2.5。",
    })
  }

  if (raw.length > MAX_SECTION_LEVELS) {
    throw faijsError(
      'E_SECTIONS_LEVELS_TOO_MANY',
      `levels expands to ${raw.length} layers, above the ${MAX_SECTION_LEVELS} limit`,
      { hint: '减小层数（放大 step 或减小 count）——单次扫描的层数上限是防手滑，不是能力上限。' },
    )
  }

  const sorted = [...raw].sort((a, b) => a - b)
  const out: number[] = []
  for (const v of sorted) {
    if (out.length === 0 || Math.abs(v - out[out.length - 1]!) > 1e-9) out.push(v)
  }
  return out
}

function checkNum(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw faijsError('E_SECTIONS_BAD_LEVELS', `${name} must be a finite number, got ${JSON.stringify(v)}`, { hint: 'sections 的 levels 必须是非空递增数值数组（或正整数 count）；检查 level 数量与范围。' })
  }
  return v
}

/** `normalizeRings` 选项。 */
export interface NormalizeRingsOptions {
  /** `pts` / `centroid` 的小数位数。 */
  digits: number
  /** 面积下限（mm²）；小于此值的环丢弃。 */
  minArea?: number
}

/** `normalizeRings` 的原始环：纯点列，或带精确段的对象。 */
export type RawSectionLoop = Point2[] | { pts: Point2[]; segments?: SectionSegment[] }

/** 反转单个段的方向（line 换端；arc 换起止角并翻 ccw；other 换端并反转样条）。 */
function flipSegment(seg: SectionSegment): SectionSegment {
  if (seg.kind === 'line') {
    return { kind: 'line', x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1 }
  }
  if (seg.kind === 'arc') {
    return makeArcSegment(seg.cx, seg.cy, seg.r, seg.endDeg, seg.startDeg, !seg.ccw)
  }
  const out: SectionOtherSegment = { ...seg, x1: seg.x2, y1: seg.y2, x2: seg.x1, y2: seg.y1 }
  if (seg.spline !== undefined) out.spline = reverseSpline2D(seg.spline)
  if (seg.ellipse) out.ellipse = { ...seg.ellipse, first: seg.ellipse.last, last: seg.ellipse.first }
  if (seg.parabola) out.parabola = { ...seg.parabola, first: seg.parabola.last, last: seg.parabola.first }
  if (seg.hyperbola) out.hyperbola = { ...seg.hyperbola, first: seg.hyperbola.last, last: seg.hyperbola.first }
  return out
}

/** 反转样条方向：t' = first + last − t（knots 镜像反转、poles/weights 倒序）。 */
function reverseSpline2D(sp: SectionSpline2D): SectionSpline2D {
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

/**
 * Reverse segment order and flip each segment direction (used when a loop is flipped).
 * @param segments - Segments in traversal order.
 * @returns Reversed and individually flipped segment cycle.
 */
export function reverseSegmentCycle(segments: SectionSegment[]): SectionSegment[] {
  const out: SectionSegment[] = []
  for (let i = segments.length - 1; i >= 0; i--) out.push(flipSegment(segments[i]!))
  return out
}

function segmentStartPoint(seg: SectionSegment): Point2 {
  if (seg.kind === 'arc') {
    const a = toRadians(seg.startDeg)
    return [seg.cx + seg.r * Math.cos(a), seg.cy + seg.r * Math.sin(a)]
  }
  return [seg.x1, seg.y1]
}

/** 把段循环序旋转到"段起点中字典序最小者"开头（与 `rotateToCanonicalStart` 同口径）。 */
function rotateSegmentsToCanonicalStart(segments: SectionSegment[]): SectionSegment[] {
  if (segments.length <= 1) return segments
  let best = 0
  let bp = segmentStartPoint(segments[0]!)
  for (let i = 1; i < segments.length; i++) {
    const p = segmentStartPoint(segments[i]!)
    if (p[0] < bp[0] || (p[0] === bp[0] && p[1] < bp[1])) {
      best = i
      bp = p
    }
  }
  return best === 0 ? segments : [...segments.slice(best), ...segments.slice(0, best)]
}

/**
 * 原始 2D 环 → 契约化的 `SectionRing[]`。
 *
 * 做四件事（规则与 `src/api/section-face.ts` 的穿环装配同口径）：
 * 1. 丢掉点数 < 3、面积 < `minArea` 的环；
 * 2. 判定外环/孔：按面积绝对值降序，取**环的首个顶点**做包含判定，
 *    归属**最内层**的已认定外环（不用质心——凹多边形的质心可能落在环外）；
 * 3. 朝向归一：外环 CCW（正面积）、孔环 CW（负面积）；
 * 4. 起点归一（字典序最小顶点）→ 量化 → 质心。
 *
 * 输出顺序：外环、其全部孔环、下一个外环……因此孔环的 `parent` 恒指向**前面**的
 * 某个下标。嵌套只支持一层（孔中岛按独立岛处理），与 `section-face.ts` 的既有边界一致。
 *
 * 输入环可带 `segments`（精确段）：段随环一同做朝向翻转（反向循环序 + 翻每段方向）
 * 并旋转到"段起点中字典序最小者"开头；`pts` 的起点仍按采样点规则取最小，两者不一定重合。
 *
 * @param rawLoops - 已投影到 `(u, v)` 的 2D 环（走向任意、首点不重复），可附带精确段。
 * @param opts - 量化位数与面积下限。
 * @returns 契约化的环数组。
 */
export function normalizeRings(rawLoops: RawSectionLoop[], opts: NormalizeRingsOptions): SectionRing[] {
  const minArea = opts.minArea ?? 0
  const items = rawLoops
    .map((raw) => {
      const pts = Array.isArray(raw) ? raw : raw.pts
      const segments = Array.isArray(raw) ? undefined : raw.segments
      return { pts, segments: segments && segments.length > 0 ? segments : undefined, area: signedArea2D(pts) }
    })
    .filter((it) => it.pts.length >= 3 && Math.abs(it.area) > 0 && Math.abs(it.area) >= minArea)
  if (items.length === 0) return []

  const order = items.map((_, i) => i).sort((a, b) => Math.abs(items[b]!.area) - Math.abs(items[a]!.area))
  const outerOf: number[] = []
  const parentOf = new Map<number, number>()
  for (const i of order) {
    const probe = items[i]!.pts[0]!
    let owner = -1
    let ownerArea = Infinity
    for (const o of outerOf) {
      if (!pointInPolygon2D(probe, items[o]!.pts)) continue
      const a = Math.abs(items[o]!.area)
      if (a < ownerArea) {
        ownerArea = a
        owner = o
      }
    }
    if (owner < 0) outerOf.push(i)
    else parentOf.set(i, owner)
  }

  const rings: SectionRing[] = []
  const emit = (itemIndex: number, parent: number): void => {
    const it = items[itemIndex]!
    const isHole = parent >= 0
    let pts = it.pts
    let area = it.area
    let segments = it.segments
    const wantPositive = !isHole
    if (wantPositive !== area > 0) {
      pts = reverseLoop(pts)
      area = -area
      if (segments) segments = reverseSegmentCycle(segments)
    }
    pts = rotateToCanonicalStart(pts)
    if (segments) segments = rotateSegmentsToCanonicalStart(segments)
    const centroid = polygonCentroid2D(pts)
    const d = opts.digits
    const ring: SectionRing = {
      pts: pts.map((p) => [quantize(p[0], d), quantize(p[1], d)] as Point2),
      isHole,
      parent,
      area: quantize(area, Math.max(d, 8)),
      centroid: [quantize(centroid[0], d), quantize(centroid[1], d)],
    }
    if (segments) ring.segments = segments
    rings.push(ring)
  }

  for (const o of outerOf) {
    const outerIndex = rings.length
    emit(o, -1)
    const holes = order.filter((i) => parentOf.get(i) === o)
    for (const h of holes) emit(h, outerIndex)
  }
  return rings
}

/**
 * 净面积：各环带符号面积之和（外环正、孔环负，因此直接相加即"外环 − 孔"）。
 * @param rings - 契约化环数组。
 * @returns 净面积（mm²，空环数组为 0）。
 */
export function netAreaOf(rings: SectionRing[]): number {
  let a = 0
  for (const r of rings) a += r.area
  return a
}

/**
 * 构造一个空层（平面与该体不相交、或相切退化到无环）。
 *
 * 需求原话：「levels 超出包围盒不应该报错啊，应该是空数据层」。空层是**观测值**，
 * 不是错误——A(z) 表必须逐层连续，缺行会让积分和"漏层"误判。
 * @param at - 层位置（mm）。
 * @param notes - 退化说明（可选）。
 * @returns 空层记录。
 */
export function emptyLevel(at: number, notes?: string[]): SectionLevel {
  const level: SectionLevel = { at, area: 0, areaExact: true, ringCount: 0, rings: [], status: 'empty' }
  if (notes && notes.length > 0) level.notes = notes
  return level
}

/**
 * 由环数组构造一层记录。
 * @param at - 层位置（mm）。
 * @param rings - 契约化环数组。
 * @param areaOverride - 精确净面积（给出时覆盖"环面积求和"，并置 `areaExact: true`）。
 * @returns 层记录。
 */
export function makeLevel(at: number, rings: SectionRing[], areaOverride?: number): SectionLevel {
  const area = areaOverride ?? netAreaOf(rings)
  return { at, area, areaExact: true, ringCount: rings.length, rings, status: 'compared' }
}