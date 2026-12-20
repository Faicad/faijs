/**
 * band-profiles/types — `cad.bandProfiles` 数据契约（与 Python `profiles.json` 同构）
 *
 * 字段口径：
 * - 弧字段 `a1` / `a2` 保持同构的显式度值，同时附带弧度等价字段 `a1Rad` / `a2Rad`
 *   （记录型输出可同时给出度与弧度等价字段）。`angleUnit: 'deg'` 声明 `a1/a2` 的度口径。
 *   `a1Rad` / `a2Rad` 为弧度口径，供直接消费。
 * - 2D 坐标基 `plane.u` / `plane.v` 显式给出（axis x → (+Y, +Z)；y → (+X, +Z)；
 *   z → (+X, +Y)），与 Python `stepgeom.AXES` 一致；注意与 `cad.sections` 的
 *   `planeBasisOf` 对 axis y 给出的 `v = -Z` **不同**，二者不可混用。
 * - 纯 JSON 可序列化（number / string / boolean / 数组 / 普通对象）。
 */

import type { Vec3 } from '../sections/plane-geometry'
import type { SectionOtherCurveKind } from '../sections/contract'

/** 棱柱主轴（仅支持三个坐标轴）。 */
export type BandAxis = 'x' | 'y' | 'z'

/** 精确直线段（`(u, v)` 平面内，局部坐标：`local = world + origin`）。 */
export interface BandLineSegment {
  kind: 'line'
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * 精确圆弧段（`(u, v)` 平面内）。
 * `a1` / `a2` 为**度**（字段名沿用 profiles.json）；沿 `ccw` 方向从 `a1` 扫到 `a2`，
 * `a2` 不归一到 [0, 360)，全圆为 `a1 ± 360`。
 */
export interface BandArcSegment {
  kind: 'arc'
  cx: number
  cy: number
  r: number
  a1: number
  a2: number
  ccw: boolean
  /** `a1` 的弧度等价字段。 */
  a1Rad: number
  /** `a2` 的弧度等价字段。 */
  a2Rad: number
}

/** 非 line/circle 段：如实标曲线种类，只给真实端点（不伪装成圆弧）。 */
export interface BandOtherSegment {
  kind: 'other'
  curve: SectionOtherCurveKind
  x1: number
  y1: number
  x2: number
  y2: number
}

/** band 轮廓段（与 `cad.sections` 的 `SectionSegment` 同构，弧字段名为 `a1/a2`）。 */
export type BandSeg = BandLineSegment | BandArcSegment | BandOtherSegment

/** 一个岛：外环（CCW，正面积）+ 若干孔环（CW，负面积）。 */
export interface BandProfileIsland {
  /** 精确面积（mm²，Green 公式，外环 − 孔）。 */
  area: number
  /** 面积是否为精确解析值（本实现恒为 `true`）。 */
  areaExact: boolean
  /** 外环段序列：起点归一为 `(u, v)` 字典序最小段起点，方向 CCW。 */
  outer: BandSeg[]
  /** 孔环段序列数组：每个孔起点归一、方向 CW。 */
  holes: BandSeg[][]
}

/** 每个 band 的恒定截面自检记录（字段与 profiles.json 的 `band_checks` 同构）。 */
export interface BandCheck {
  band: number
  range: [number, number]
  method: string
  levels: number[]
  areas: number[]
  areaExact: boolean[]
  constantCrossSection: boolean | 'unverified'
  maxRel: number
  reasons: string[]
}

/** `cad.bandProfiles` 的完整输出（字段与 `profiles.json` 同构，另加版本/基/单位声明）。 */
export interface BandProfileSet {
  v: 1
  unit: 'mm'
  /** 角度单位声明：恒为 `'deg'`（`arc.a1/a2` 是度）。 */
  angleUnit: 'deg'
  /** 2D 坐标基（与 Python AXES 同口径，显式给出防止口径漂移）。 */
  plane: { u: Vec3; v: Vec3 }
  axis: BandAxis
  /** 局部原点（`local = world + origin`）。 */
  origin: Vec3
  /** 轴向平行圆柱面的半径词表（升序，4 位小数去重），同 profile.json `radii`。 */
  radii: number[]
  /** 相邻端帽平面构成的局部坐标 band 区间（升序），同 `bands`。 */
  bands: Array<[number, number]>
  /** band 下标（字符串）→ 岛数组（按面积降序）。 */
  islands: Record<string, BandProfileIsland[]>
  /** 每 band 的内核三点面积自检。 */
  band_checks: BandCheck[]
  warnings: string[]
}

/** `cad.bandProfiles` 参数。 */
export interface BandProfilesOptions {
  /** 棱柱主轴（必填，不设历史默认 `y`）。 */
  axis: BandAxis
  /** 局部原点偏移（`local = world + origin`，同 Python `--origin`）；缺省 `[0, 0, 0]`。 */
  origin?: Vec3
  /** band 内截面恒定的相对面积容差；缺省 `1e-4`。 */
  areaTol?: number
  /** band 内的检查位（0..1 的比例）；缺省 `[0.25, 0.5, 0.75]`。 */
  checkLevels?: number[]
}