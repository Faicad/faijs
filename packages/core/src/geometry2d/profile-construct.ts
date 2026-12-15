/**
 * profile-construct — `fai.*` 的二维构造器与 profile 级阵列（纯数据，不碰内核）。
 *
 * 这一层补的是「脚本面没有 2D 入口」的缺口：`cad.sketch` 走 planegcs 求解器（重，
 * 适合需要约束的参数化草图），而键孔板、通风孔、叶片截面这类「只要位置、不要约束」
 * 的场景只需要构面数据。`fai.circle` 等构造器与 `fai.repeated` 就落在这里：
 * 纯函数、确定、无 IO，输出 `{ segments: [...] }`，可直接作 `cad.profile` 的
 * `contours` 条目。
 *
 * **精确几何原则（AGENTS.md 术语约定）**：`fai.circle` 产一段扫角 2π 的 arc——
 * `geometry2d/adapt.ts` 对 2π 扫角保留 `makeCircle2d`，构面时拆两段半圆，拉伸后是
 * **一个圆柱面**。绝不把孔做成 N 段直线的多边形：那会让 `fai_drill`、倒角、PMI 孔
 * 标注、STEP 导出（`ADVANCED_FACE` 圆柱面）全部退化。需要多边形时显式写
 * {@link polygonRing}，让近似成为作者的有意选择。
 *
 * 角度单位（与 `cad.profile` 的脚本面契约一致）：arc 的 `startAngle`/`endAngle`
 * 是**度**，op 入口经 `contourAnglesToRadians` 换成弧度；`ellipse`/`hyperbola`/
 * `parabola` 的 `angleXU` 与所有参数角是**弧度**（既有 CLI 契约）。本模块只做仿射
 * 变换，不改这套约定，但换算时严格按每个段自己的单位处理。
 *
 * @module
 */

import { planRuleInstances, planRulePositions, type RuleErrorSink, type RuleIssue, type RuleIssueKind } from '../lang/locations.js'

/** 二维点（mm）。 */
export type CPoint = [number, number]

/** 直线段（与 `api/profile.ts` 的 `ProfileLineSeg` 结构一致）。 */
export interface CLineSeg {
  kind: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
}

/** 圆弧段（角度为**度**；`ccw` 决定扫向）。 */
export interface CArcSeg {
  kind: 'arc'
  cx: number
  cy: number
  radius: number
  startAngle: number
  endAngle: number
  ccw: boolean
  x1: number
  y1: number
  x2: number
  y2: number
}

/** 参数曲线段（扁平控制点；`first`/`last` 为裁剪区间）。 */
export interface CSplineSeg {
  kind: 'spline'
  degree: number
  poles: number[]
  knots: number[]
  multiplicities: number[]
  periodic?: boolean
  weights?: number[]
  first?: number
  last?: number
}

/** 椭圆段（`angleXU` 与参数角为**弧度**）。 */
export interface CEllipseSeg {
  kind: 'ellipse'
  cx: number
  cy: number
  majorRadius: number
  minorRadius: number
  angleXU: number
  startAngle: number
  endAngle: number
}

/** 双曲线段（`angleXU` 与参数为**弧度**）。 */
export interface CHyperbolaSeg {
  kind: 'hyperbola'
  cx: number
  cy: number
  majorRadius: number
  minorRadius: number
  angleXU: number
  startParam: number
  endParam: number
}

/** 抛物线段（`angleXU` 与参数为**弧度**）。 */
export interface CParabolaSeg {
  kind: 'parabola'
  vx: number
  vy: number
  angleXU: number
  focal: number
  startParam: number
  endParam: number
}

/** 段（六种）。 */
export type CSeg = CLineSeg | CArcSeg | CSplineSeg | CEllipseSeg | CHyperbolaSeg | CParabolaSeg

/** 一条轮廓环。 */
export interface CLoop {
  segments: CSeg[]
}

/** `fai.*` 的构造/阵列错误（`code` 前缀在 message 里，宿主按既有习惯用正则匹配）。 */
export class FaiProfileError extends Error {
  constructor(
    /** `E_PATTERN_*` / `E_HELPER_*` 错误码。 */
    readonly code: string,
    detail: string,
  ) {
    super(`${code}: ${detail}`)
    this.name = 'FaiProfileError'
  }
}

/** `RuleIssueKind` → `fai` 面错误码（映射表只有这一处）。 */
const FAI_RULE_CODES: Readonly<Record<RuleIssueKind, string>> = {
  conflict: 'E_PATTERN_CONFLICT',
  mode: 'E_PATTERN_MODE',
  'alias-conflict': 'E_PATTERN_MODE',
  'unknown-key': 'E_PATTERN_MODE',
  count: 'E_PATTERN_INVALID_COUNT',
  spacing: 'E_PATTERN_INVALID_STEP',
  dir: 'E_PATTERN_INVALID_STEP',
  'sites-empty': 'E_PATTERN_INVALID_COUNT',
  'sites-bad': 'E_PATTERN_INVALID_COUNT',
  'override-index': 'E_PATTERN_INDEX',
  'override-shape': 'E_PATTERN_INDEX',
  'rotate-instances': 'E_PATTERN_ROTATE',
  'rotate-override': 'E_PATTERN_ROTATE',
  'too-large': 'E_PATTERN_TOO_LARGE',
}

/** 规则错误出口：把共用实现的失败分类翻译成 `fai` 面错误码后抛出。 */
const throwRuleIssue: RuleErrorSink = (issue: RuleIssue) => {
  throw new FaiProfileError(FAI_RULE_CODES[issue.kind], issue.message)
}

/** 正实数校验（`E_HELPER_BAD_ARG`）。 */
function positiveNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new FaiProfileError('E_HELPER_BAD_ARG', `${what} must be a positive number, got ${String(value)}`)
  }
  return value
}

/** 有限数校验（角度、坐标）。 */
function finiteNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FaiProfileError('E_HELPER_BAD_ARG', `${what} must be a finite number, got ${String(value)}`)
  }
  return value
}

/** 角度制转弧度（只用于本模块内部的三角计算，不改段上存的单位）。 */
const DEG = Math.PI / 180

/**
 * 一个点字面量（守卫：`[x, y]` 二元组）。
 *
 * 存在的意义是把「写成 `[x, y]`」这件事显式化：`sites` 与 `fai.pt` 是同一形态，
 * 作者不需要记住裸数组和 helper 的区别。
 *
 * @param x - 横坐标（mm）。
 * @param y - 纵坐标（mm）。
 * @returns `[x, y]`。
 */
export function pt(x: number, y: number): CPoint {
  return [finiteNumber(x, 'pt.x'), finiteNumber(y, 'pt.y')]
}

/**
 * 极坐标点（角度为**度**，与草图 `pattern.center` / 脚本面角度基准一致）。
 *
 * @param cx - 极点横坐标（mm）。
 * @param cy - 极点纵坐标（mm）。
 * @param r - 半径（mm）。
 * @param deg - 极角（度）。
 * @returns 该极角上的点。
 */
export function polar(cx: number, cy: number, r: number, deg: number): CPoint {
  const rr = positiveNumber(r, 'polar.r')
  const a = finiteNumber(deg, 'polar.deg') * DEG
  return [finiteNumber(cx, 'polar.cx') + rr * Math.cos(a), finiteNumber(cy, 'polar.cy') + rr * Math.sin(a)]
}

/**
 * 精确圆环：**一段** 扫角 2π 的 arc。
 *
 * 为什么不是多边形：拉伸后本段是单个圆柱面（BREP 精确几何）；多边形近似会让孔变成
 * N 个平面，下游钻孔/倒角/PMI/STEP 导出全部退化。需要多边形请写 {@link polygonRing}。
 *
 * @param r - 半径（mm，> 0）。
 * @param center - 圆心（缺省原点）。
 * @returns 单段弧构成的闭合环。
 */
export function circle(r: number, center: CPoint = [0, 0]): CLoop {
  const rr = positiveNumber(r, 'circle.r')
  const [cx, cy] = center
  return {
    segments: [
      {
        kind: 'arc',
        cx,
        cy,
        radius: rr,
        startAngle: 0,
        endAngle: 360,
        ccw: true,
        x1: cx + rr,
        y1: cy,
        x2: cx + rr,
        y2: cy,
      },
    ],
  }
}

/**
 * 单个圆弧段构成的环（取代手写 `{kind:'arc', …}` 六字段）。
 *
 * 注意：这是**开放**的弧（不算闭合环），只适合作为更大的环的一部分被手工拼装；
 * 单独作 `contours` 条目会被构面判为不闭合。整圆用 {@link circle}。
 *
 * @param cx - 圆心横坐标（mm）。
 * @param cy - 圆心纵坐标（mm）。
 * @param r - 半径（mm）。
 * @param a0 - 起始角（度）。
 * @param a1 - 终止角（度）。
 * @param ccw - 是否逆时针（缺省 true）。
 * @returns 单段弧的"环"（段数 1）。
 */
export function arcSeg(cx: number, cy: number, r: number, a0: number, a1: number, ccw = true): CLoop {
  const rr = positiveNumber(r, 'arcSeg.r')
  const start = finiteNumber(a0, 'arcSeg.a0')
  const end = finiteNumber(a1, 'arcSeg.a1')
  return {
    segments: [
      {
        kind: 'arc',
        cx: finiteNumber(cx, 'arcSeg.cx'),
        cy: finiteNumber(cy, 'arcSeg.cy'),
        radius: rr,
        startAngle: start,
        endAngle: end,
        ccw,
        x1: cx + rr * Math.cos(start * DEG),
        y1: cy + rr * Math.sin(start * DEG),
        x2: cx + rr * Math.cos(end * DEG),
        y2: cy + rr * Math.sin(end * DEG),
      },
    ],
  }
}

/**
 * 腰形环（slot / 长圆孔）：两段直线 + 两端半圆，全部精确。
 *
 * @param w - 总长（mm，> d）。
 * @param d - 宽度即两端圆直径（mm，> 0）。
 * @param center - 中心（缺省原点）。
 * @returns 4 段闭合环（CCW）。
 */
export function slotRing(w: number, d: number, center: CPoint = [0, 0]): CLoop {
  const width = positiveNumber(w, 'slotRing.w')
  const dia = positiveNumber(d, 'slotRing.d')
  if (width <= dia) {
    throw new FaiProfileError('E_HELPER_BAD_ARG', `slotRing.w must be greater than slotRing.d (${width} <= ${dia})`)
  }
  const r = dia / 2
  const half = width / 2 - r
  const [cx, cy] = center
  const left = cx - half
  const right = cx + half
  return {
    segments: [
      { kind: 'line', x1: left, y1: cy - r, x2: right, y2: cy - r },
      {
        kind: 'arc',
        cx: right,
        cy,
        radius: r,
        startAngle: -90,
        endAngle: 90,
        ccw: true,
        x1: right,
        y1: cy - r,
        x2: right,
        y2: cy + r,
      },
      { kind: 'line', x1: right, y1: cy + r, x2: left, y2: cy + r },
      {
        kind: 'arc',
        cx: left,
        cy,
        radius: r,
        startAngle: 90,
        endAngle: 270,
        ccw: true,
        x1: left,
        y1: cy + r,
        x2: left,
        y2: cy - r,
      },
    ],
  }
}

/**
 * 正 n 边多边形环——**唯一的多边形近似入口**，`n` 必填、无默认值。
 *
 * 为什么必须显式：默认段数（例如 48）会让"看起来像圆"的孔变成 48 个平面，而作者
 * 以为自己做的是圆柱孔。没有默认值，近似就是作者明写出来的选择。
 *
 * @param r - 外接圆半径（mm，> 0）。
 * @param n - 边数（整数，≥ 3）。
 * @param center - 中心（缺省原点）。
 * @param startDeg - 首个顶点极角（度，缺省 0）。
 * @returns n 段直线闭合环（CCW）。
 */
export function polygonRing(r: number, n: number, center: CPoint = [0, 0], startDeg = 0): CLoop {
  const rr = positiveNumber(r, 'polygonRing.r')
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 3) {
    throw new FaiProfileError('E_HELPER_BAD_ARG', `polygonRing.n must be an integer >= 3, got ${String(n)}`)
  }
  const [cx, cy] = center
  const segments: CSeg[] = []
  for (let k = 0; k < n; k++) {
    const a0 = (startDeg + (360 * k) / n) * DEG
    const a1 = (startDeg + (360 * (k + 1)) / n) * DEG
    segments.push({
      kind: 'line',
      x1: cx + rr * Math.cos(a0),
      y1: cy + rr * Math.sin(a0),
      x2: cx + rr * Math.cos(a1),
      y2: cy + rr * Math.sin(a1),
    })
  }
  return { segments }
}

/** 二维仿射：`p ↦ A·p + t`（阵列实例的刚体变换只用到旋转+平移）。 */
interface Affine {
  cos: number
  sin: number
  tx: number
  ty: number
}

/** 旋转（绕 `center`，弧度）后再平移 `offset` 的仿射。 */
function affineOf(place: number, center: CPoint, offset: CPoint): Affine {
  const cos = Math.cos(place)
  const sin = Math.sin(place)
  return {
    cos,
    sin,
    tx: center[0] - (cos * center[0] - sin * center[1]) + offset[0],
    ty: center[1] - (sin * center[0] + cos * center[1]) + offset[1],
  }
}

/** 点变换。 */
function mapPoint(a: Affine, x: number, y: number): CPoint {
  return [a.cos * x - a.sin * y + a.tx, a.sin * x + a.cos * y + a.ty]
}

/**
 * 深拷贝并变换一个段。
 *
 * 为什么必须深拷贝：`cad.profile` 的 `contourAnglesToRadians` 会**就地**改 arc 的
 * `startAngle`/`endAngle`；共享段对象会被换算多次（第二次把弧度再度当度），而且会
 * 污染调用方手里的 loop。阵列的每个实例因此都是独立副本。
 *
 * 六种段的变换逐种精确（不是"能转的先转，转不了的重心平移"）：
 * - line：两端点；
 * - arc：圆心 + 起止角各加 Δ（`ccw` 不变）+ 两端点；
 * - spline：全部控制点（控制多边形的刚性变换 = B 样条的精确变换，节点/权不变）；
 * - ellipse / hyperbola / parabola：中心（顶点）+ `angleXU` 加 Δ。
 *
 * @param seg - 源段（只读）。
 * @param a - 仿射。
 * @param placeDeg - 摆放角（度）；只有 arc 的角度槽需要它。
 * @returns 变换后的新段。
 */
function transformSeg(seg: CSeg, a: Affine, placeDeg: number): CSeg {
  switch (seg.kind) {
    case 'line': {
      const [x1, y1] = mapPoint(a, seg.x1, seg.y1)
      const [x2, y2] = mapPoint(a, seg.x2, seg.y2)
      return { ...seg, x1, y1, x2, y2 }
    }
    case 'arc': {
      const [cx, cy] = mapPoint(a, seg.cx, seg.cy)
      const [x1, y1] = mapPoint(a, seg.x1, seg.y1)
      const [x2, y2] = mapPoint(a, seg.x2, seg.y2)
      return {
        ...seg,
        cx,
        cy,
        startAngle: seg.startAngle + placeDeg,
        endAngle: seg.endAngle + placeDeg,
        x1,
        y1,
        x2,
        y2,
      }
    }
    case 'spline': {
      const poles: number[] = []
      for (let i = 0; i + 1 < seg.poles.length; i += 2) {
        const [x, y] = mapPoint(a, seg.poles[i]!, seg.poles[i + 1]!)
        poles.push(x, y)
      }
      return { ...seg, poles }
    }
    case 'ellipse':
    case 'hyperbola': {
      const [cx, cy] = mapPoint(a, seg.cx, seg.cy)
      return { ...seg, cx, cy, angleXU: seg.angleXU + placeDeg * DEG }
    }
    case 'parabola': {
      const [vx, vy] = mapPoint(a, seg.vx, seg.vy)
      return { ...seg, vx, vy, angleXU: seg.angleXU + placeDeg * DEG }
    }
  }
}

/** 规则求值结果的坐标形态（`fai.locations` 的返回值元素）。 */
export interface CLocationPoint {
  /** 实例序号（`skip` 之前的编号）。 */
  instance: number
  /** 横坐标（mm）。 */
  x: number
  /** 纵坐标（mm）。 */
  y: number
  /** 实例朝向（弧度）。 */
  angle: number
}

/**
 * 阵列规则 → 实例坐标表（`fai.locations`）。
 *
 * 与 `fai.repeated` 共用同一个求值器（{@link planRuleInstances}），所以「规则怎么写」
 * 在两层只有一个答案：`{ mode:'grid', x:{count,spacing}, y:{…} }` / `{ mode:'polar',
 * count }` / `{ sites:[[x,y],…] }` + 可选 `overrides`。
 *
 * 返回值可直接喂给需要坐标的场合（SVG 文本定位、`cad.circle` 的圆心、标注点）；
 * 需要几何副本时用 `fai.repeated`。
 *
 * @param rule - 规则对象（键名与草图 `pattern` 完全一致）。
 * @returns 实例坐标与朝向（`skip` 之后；序号不回收）。
 * @throws {FaiProfileError} `E_PATTERN_*`（规则非法）。
 */
export function locations(rule: unknown): CLocationPoint[] {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new FaiProfileError('E_PATTERN_MODE', 'locations.rule must be an object, e.g. { mode: "grid", x: {…}, y: {…} }')
  }
  return planRulePositions(rule as Record<string, unknown>, { onError: throwRuleIssue, label: 'locations' }).map(
    (p) => ({ instance: p.instance, x: p.x, y: p.y, angle: p.angle }),
  )
}

/**
 * 一个实例的身份（供宿主/UI 回填；与草图的 `SketchSite` 同构）。
 */
export interface ProfileSite {
  /** 实例标签 `<tag>.<k>`（无 `tag` 时为空串）。 */
  tag: string
  x: number
  y: number
  /** 实例朝向（弧度）。 */
  angle: number
  /** 实例序号（`skip` 之前的编号）。 */
  instance: number
}

/** 带实例表的轮廓数组（`sites` 不可枚举，`Array.isArray` / 展开行为不受影响）。 */
export type RepeatedLoops = CLoop[] & { sites?: ProfileSite[] }

/** `fai.repeated` 的选项。 */
export interface RepeatOptions {
  /** 实例标签前缀（`<tag>.<k>` 进实例表；缺省 `rep`）。 */
  tag?: string
  /** `sites` 形态的参照点（实例的哪个点落到 site 上；缺省 `[0, 0]`）。 */
  anchor?: CPoint
}

/**
 * profile 级阵列：把一条环按规则展开成多条环。
 *
 * 三条语义（与草图阵列同构，写死在这里，不允许出现第二种读法）：
 * 1. **位置**：模式规则（linear/grid/polar）是**增量**——原环自身坐标为第 0 个实例；
 *    `sites` 是**绝对**——环的 `opts.anchor` 点落到 `sites[k]`。两者同给报
 *    `E_PATTERN_CONFLICT`。
 * 2. **朝向**：polar 的实例绕规则 `center` 旋转（`rotate:false` 可关）；旋转对六种段
 *    精确成立（见 `transformSeg`）。
 * 3. **实例**：每个实例都是段的深拷贝（构面时会就地换算角度，共享对象会被换算两次）。
 *
 * @param loop - 源环（不会被修改，不会被"消耗"）。
 * @param rule - 阵列规则（与草图 `pattern` / `sites` 同一套键名）。
 * @param opts - 可选标签与 `sites` 参照点。
 * @returns 展开后的环数组（带不可枚举 `sites` 实例表）。
 * @throws {FaiProfileError} `E_PATTERN_*`（规则非法）/ `E_HELPER_BAD_ARG`（源环非法）。
 */
export function repeated(loop: CLoop, rule: unknown, opts: RepeatOptions = {}): RepeatedLoops {
  if (!loop || typeof loop !== 'object' || !Array.isArray(loop.segments)) {
    throw new FaiProfileError('E_HELPER_BAD_ARG', 'repeated.loop must be a { segments: [...] } contour')
  }
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new FaiProfileError('E_PATTERN_MODE', 'repeated.rule must be an object, e.g. { mode: "polar", count: 10 }')
  }
  const base = opts.anchor ?? [0, 0]
  const instances = planRuleInstances(rule as Record<string, unknown>, {
    onError: throwRuleIssue,
    label: 'loop',
    rotatable: true,
  })
  const tag = opts.tag ?? 'rep'
  const out: CLoop[] = []
  const sites: ProfileSite[] = []
  for (const inst of instances) {
    const a = affineOf(inst.place, inst.center, inst.offset)
    const placeDeg = inst.place / DEG
    out.push({ segments: loop.segments.map((seg) => transformSeg(seg, a, placeDeg)) })
    const [x, y] = mapPoint(a, base[0], base[1])
    sites.push({ tag: `${tag}.${inst.instance}`, x, y, angle: inst.spin, instance: inst.instance })
  }
  Object.defineProperty(out, 'sites', { value: sites, enumerable: false, configurable: true })
  return out as RepeatedLoops
}