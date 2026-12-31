/**
 * api/pmi/types — PMI (Product Manufacturing Information) data model
 *
 *定位（与 api/appearance.ts / api/meta.ts 同款方法模式）：
 * - PMI 类型是**引擎无关、JSON 可序列化**的纯数据，随 Shape 走 mesh/brep 双链路。
 * - PMI 标注的 target/targets 使用 `EntityRef`（已有拓扑命名系统），实现 3D 原生 PMI
 *   （附着在拓扑元素上而非 2D 图纸）。
 * - 本文件零依赖（唯一 import 是 type-only 的 EntityRef / Vec3）。
 *
 * 设计文档：docs/plans/2026-10-31-faijs-pmi-design.md §2
 */

import type { EntityRef, SelectorSpec } from '../../topology/entity/types'
import type { Selection } from '../selection'

/** Topology target accepted by PMI: persisted SelectorSpec or runtime entity reference. */
export type PmiTopologyTarget = SelectorSpec | EntityRef | Selection
import type { Vec3 } from '../../shape/types'
import { resolveAnglePair } from '../../units'
import { FaijsError } from '../faijs-error'

// ── 尺寸公差 ──

/**
 * Dimension type. The first group mirrors the GB/T 4458.4 dimension indication
 * characteristics (the `c` values emitted by the drawing pipeline's ann-class
 * node); the last four are faijs implementation refinements (projected linear
 * dimensions and a three-point angle definition).
 */
export type PmiDimensionType =
  | 'linear'                      // linear distance between two points
  | 'diameter'                    // diameter, prefix ⌀ / Ø
  | 'radius'                      // radius, prefix R
  | 'angle'                       // angle between two edges
  | 'depth'                       // depth, prefix ↧
  | 'chamfer'                     // chamfer, C / ×45°
  | 'sphericalDiameter'           // spherical diameter, S⌀
  | 'sphericalRadius'             // spherical radius, SR
  | 'arcLength'                   // arc length, ⌒ hat above the number
  | 'chordLength'                 // chord length, straight dimension line
  | 'square'                      // square, □ / B×B
  | 'thickness'                   // thickness, t
  | 'taper'                       // taper, ◁ / 1:n
  | 'slope'                       // slope, 1:n
  | 'referenceDimension'          // reference dimension, number in parentheses
  | 'theoreticallyExactDimension' // theoretically exact dimension, boxed number
  | 'linearX'                     // X-axis projected distance (implementation)
  | 'linearY'                     // Y-axis projected distance (implementation)
  | 'linearZ'                     // Z-axis projected distance (implementation)
  | 'angle3pt'                    // angle defined by three points (implementation)

/**
 * 角度类 PMI 尺寸类型（输入/输出采用 `*Deg`/`*Rad` 双字段）。
 *
 * @param dimType - PMI 尺寸类型。
 * @returns 是否为角度类尺寸。
 */
export function isAngularPmiDimension(dimType: PmiDimensionType): boolean {
  return dimType === 'angle' || dimType === 'angle3pt'
}

/**
 * 读取角度数字段的弧度值（`*Deg`/`*Rad` 互斥）。
 *
 * @param dim - PMI 尺寸对象。
 * @param base - 字段基础名（如 `nominal`）。
 * @param required - 是否必填。
 * @returns 弧度值或 undefined。
 */
export function resolvePmiAngleField(dim: PmiDimension, base: string, required = false): number | undefined {
  return resolveAnglePair(dim, base, { required, label: `pmi.${base}` })
}

/**
 * 把 PMI 尺寸对象中的角度公差/名义值按目标键映射为 XCAF 使用的度数。
 *
 * @param dim - PMI 尺寸对象。
 * @param base - 目标基础键名。
 * @returns 线性值（mm）或角度值（度）。
 */
export function pmiDimensionScalarDeg(
  dim: PmiDimension,
  base: 'nominal' | 'upperTolerance' | 'lowerTolerance',
): number | undefined {
  if (isAngularPmiDimension(dim.dimType)) {
    const rad = resolvePmiAngleField(dim, base)
    return rad === undefined ? undefined : (rad * 180) / Math.PI
  }
  return dim[base]
}

/**
 * 钻尖角双输入解析为弧度；旧裸名 `drillPointAngle` 显式失败。
 *
 * @param hole - 导向孔标注对象。
 * @returns 弧度值或 undefined。
 */
export function resolvePmiPilotHoleDrillAngle(hole: PmiPilotHole): number | undefined {
  return resolveAnglePair(hole, 'drillPointAngle', { label: 'pmiPilotHole.drillPointAngle' })
}

/**
 * Dimensional tolerance annotation.
 *
 * The nominal value is **not stored** — it is dynamically recomputed from the
 * 3D geometry at query/export time (same as FreeCAD's `execute()` re-evaluation).
 * Tolerance values are engineering specifications set by the user and do not
 * change with geometry modifications.
 */
export interface PmiDimension {
  readonly kind: 'dimension'
  /** Dimension type. */
  readonly dimType: PmiDimensionType
  /** EntityRef targets (1-3 depending on dimType: diameter=1, linear=2, angle3pt=3). */
  readonly targets: readonly PmiTopologyTarget[]
  /** 线性尺寸名义值（mm）；角度尺寸请使用 `nominalDeg` / `nominalRad` 互斥双输入。 */
  readonly nominal?: number
  /** 角度尺寸名义值（度），与 `nominalRad` 互斥；旧裸名 `nominal` 用于角度类型会显式失败。 */
  readonly nominalDeg?: number
  /** 角度尺寸名义值（弧度），与 `nominalDeg` 互斥。 */
  readonly nominalRad?: number
  /** 线性尺寸上公差（mm）；角度尺寸使用 `upperToleranceDeg` / `upperToleranceRad`。 */
  readonly upperTolerance?: number
  /** 角度尺寸上公差（度），与 `upperToleranceRad` 互斥。 */
  readonly upperToleranceDeg?: number
  /** 角度尺寸上公差（弧度），与 `upperToleranceDeg` 互斥。 */
  readonly upperToleranceRad?: number
  /** 线性尺寸下公差（mm）；角度尺寸使用 `lowerToleranceDeg` / `lowerToleranceRad`。 */
  readonly lowerTolerance?: number
  /** 角度尺寸下公差（度），与 `lowerToleranceRad` 互斥。 */
  readonly lowerToleranceDeg?: number
  /** 角度尺寸下公差（弧度），与 `lowerToleranceDeg` 互斥。 */
  readonly lowerToleranceRad?: number
  /** Symmetric tolerance (upper = -lower; displayed as +/-T). */
  readonly symmetric?: boolean
  /**
   * Legacy read-side flag for a theoretically exact dimension (boxed display).
   * New writes use `dimType:'theoreticallyExactDimension'`; this field is kept
   * so imported/older data still reads correctly.
   */
  readonly theoreticalExact?: boolean
  /** Format spec (e.g. "%.2f" or "%.2f H7"; free-form string). */
  readonly formatSpec?: string
  /** Display label (UI only; not part of identity). */
  readonly label?: string
}

// ── 几何公差（GD&T）──

/**
 * GD&T geometric characteristic type (ISO 1101 / GB/T 1182 English names).
 * Names match the drawing pipeline's ann-class `gdt` values one-to-one, so an
 * ann-class result can be written straight into `gdtType`. The ASME spellings
 * (circularity / concentricity / profileLine / profileSurface) are accepted on
 * the read side only — see `kind-alias.ts`.
 */
export type PmiGdtType =
  | 'straightness'     // 直线度
  | 'flatness'         // 平面度
  | 'roundness'        // 圆度
  | 'cylindricity'     // 圆柱度
  | 'lineProfile'      // 线轮廓度
  | 'surfaceProfile'   // 面轮廓度
  | 'parallelism'      // 平行度
  | 'perpendicularity' // 垂直度
  | 'angularity'       // 倾斜度
  | 'position'         // 位置度
  | 'coaxiality'       // 同轴度
  | 'symmetry'         // 对称度
  | 'circularRunout'   // 圆跳动
  | 'totalRunout'      // 全跳动

/** Material condition modifier. */
export type PmiMaterialCondition = 'MMC' | 'LMC' | 'RFS' | null

/** Projected tolerance zone. */
export interface PmiProjectedToleranceZone {
  readonly length: number
  readonly direction: Vec3
}

/**
 * Geometric Dimensioning & Tolerancing feature control frame.
 *
 * Structured representation (unlike FreeCAD which encodes GD&T symbols as
 * Unicode characters in a format string). The `datums` field references
 * `PmiDatum.identifier` values (A/B/C).
 */
export interface PmiGdt {
  readonly kind: 'gdt'
  /** GD&T characteristic type. */
  readonly gdtType: PmiGdtType
  /** EntityRef of the tolerated feature. */
  readonly target: PmiTopologyTarget
  /** Tolerance value (mm or degrees). */
  readonly tolerance: number
  /** Tolerance zone shape. */
  readonly toleranceZone?: 'diameter' | 'width' | 'radial'
  /** Material condition modifier. */
  readonly materialCondition?: PmiMaterialCondition
  /** Datum references (A/B/C; point to PmiDatum.identifier). */
  readonly datums?: readonly string[]
  /** Projected tolerance zone. */
  readonly projectedToleranceZone?: PmiProjectedToleranceZone
  /**
   * Composite tolerance segments (ISO 1101 / ASME Y14.5 composite feature control frame).
   *
   * A composite tolerance has multiple rows (segments) sharing the same GD&T type
   * but with different tolerance values and datum references:
   * - Row 1 (PLTZF): Pattern-Locating Tolerance Zone Framework — larger tolerance,
   *   constrains pattern location/orientation relative to datums.
   * - Row 2+ (FRTZF): Feature-Relating Tolerance Zone Framework — smaller tolerance,
   *   constrains feature-to-feature relationships within the pattern.
   *
   * When `compositeSegments` is present, `tolerance` and `datums` are the first row
   * (PLTZF); `compositeSegments` contains the additional rows (FRTZF).
   */
  readonly compositeSegments?: readonly PmiCompositeSegment[]
  /** Display label. */
  readonly label?: string
}

/**
 * A single segment in a composite tolerance feature control frame.
 *
 * Each segment has its own tolerance value and optional datum references.
 * The first segment (PLTZF) is the primary; subsequent segments (FRTZF)
 * refine the tolerance with smaller zones and fewer datums.
 */
export interface PmiCompositeSegment {
  /** Tolerance value for this segment (mm or degrees). */
  readonly tolerance: number
  /** Material condition modifier for this segment. */
  readonly materialCondition?: PmiMaterialCondition
  /** Datum references for this segment (may differ from primary segment). */
  readonly datums?: readonly string[]
}

// ── 基准 ──

/** Datum type. */
export type PmiDatumType = 'datumPlane' | 'datumAxis' | 'datumPoint' | 'datumTarget'

/** Datum target parameters (for datum target points/areas on a face). */
export interface PmiDatumTargetParams {
  readonly u?: number
  readonly v?: number
  readonly radius?: number
  readonly width?: number
  readonly height?: number
}

/**
 * Datum annotation (A/B/C reference frame).
 *
 * The `identifier` is the user-assigned letter (A/B/C); `target` is the
 * EntityRef of the datum feature (face/edge/vertex).
 */
export interface PmiDatum {
  readonly kind: 'datum'
  /** Datum identifier (A/B/C, user-assigned). */
  readonly identifier: string
  /** Datum type. */
  readonly datumType: PmiDatumType
  /** EntityRef of the datum feature. */
  readonly target: PmiTopologyTarget
  /** Datum target parameters (for datum targets on a face). */
  readonly datumTargetParams?: PmiDatumTargetParams
}

// ── 表面结构（surface texture）──

/** Surface texture profile per GB/T 131 / ISO 21920: R roughness, W waviness, P primary. */
export type PmiSurfaceProfile = 'R' | 'W' | 'P'

/**
 * Surface texture parameter symbol (GB/T 131 / ISO 21920-2).
 * The value is stored in micrometres by standard convention; the unit is not
 * carried in a string. `Rmax` is a legacy parameter and is read-side only.
 */
export type PmiSurfaceTextureParameter = 'Ra' | 'Rz' | 'Rt' | 'Rq'

/** Lay — predominant surface pattern direction (ASME B46.1 / ISO 21920). */
export type PmiSurfaceTextureLay =
  | 'parallel'
  | 'perpendicular'
  | 'cross'
  | 'multidirectional'
  | 'circular'
  | 'radial'
  | 'particulate'

/**
 * A drawing-level surface texture indication (统一标注): given once on the
 * drawing and applying to the part as a whole. It has no topological target —
 * the program writes this kind, and never fabricates a face for it.
 */
export interface PmiGeneralSurfaceTexture {
  readonly kind: 'generalSurfaceTexture'
  /** R = roughness profile, W = waviness profile, P = primary profile. */
  readonly profile: PmiSurfaceProfile
  /** Parameter symbol; value is in micrometres. */
  readonly parameter: PmiSurfaceTextureParameter
  /** Parameter value (µm). */
  readonly value: number
  /** Lay requirement, when the symbol specifies one. */
  readonly lay?: PmiSurfaceTextureLay
  /** Production method requirement, when the symbol specifies one. */
  readonly productionMethod?: string
}

/**
 * A local surface texture indication attached to a concrete face.
 * Written by the AI/model stage, which resolves the face from the drawing.
 */
export interface PmiLocalSurfaceTexture {
  readonly kind: 'localSurfaceTexture'
  /** Target face reference — required. */
  readonly target: PmiTopologyTarget
  readonly profile: PmiSurfaceProfile
  readonly parameter: PmiSurfaceTextureParameter
  readonly value: number
  readonly lay?: PmiSurfaceTextureLay
  readonly productionMethod?: string
}

// ── 结构要素标记（feature designation）──

/**
 * Structural-element designation (center hole, weld, gear data, …).
 * `featureType` uses the ann-class characteristic name verbatim, so an
 * ann-class result maps straight onto a faijs PMI item.
 */
export type PmiFeatureType =
  | 'centerHole'
  | 'spline'
  | 'weld'
  | 'gearData'
  | 'knurl'
  | 'undercut'
  | 'undefinedShapeEdge'

/** A structural-element note, normally attached to the feature it marks. */
export interface PmiFeatureDesignation {
  readonly kind: 'featureDesignation'
  readonly featureType: PmiFeatureType
  /** Optional topology; a drawing-level designation may omit it. */
  readonly target?: PmiTopologyTarget
  /** Verbatim note text from the drawing. */
  readonly text: string
  /** Structured element parameters (e.g. center-hole size, module/tooth count). */
  readonly params?: Readonly<Record<string, string | number>>
}

// ── 局部注释（贴在应用处）──

/**
 * A **local note** — a note placed at the specific area or point of application
 * (ASME Y14.100 §4.26(b) "local notes"). Its requirement applies only to the
 * area or point indicated.
 *
 * Placement is what makes a note local: at least one of `target` / `anchor`
 * must be given. A requirement that applies to the whole drawing or part is a
 * `PmiGeneralNote` instead.
 */
export interface PmiLocalNote {
  readonly kind: 'localNote'
  /** Note text, verbatim from the drawing. */
  readonly text: string
  /** Attached EntityRef — the requirement applies to that topology only. */
  readonly target?: PmiTopologyTarget
  /** Anchor point in world coordinates [x, y, z] — the requirement applies there. */
  readonly anchor?: Vec3
  /** Leader line direction (UI rendering hint). */
  readonly leaderDirection?: Vec3
}

// ── 通用注释（整张图 / 整个零件适用）──

/**
 * A single line inside a general-note block: one numbered clause, or one
 * unnumbered note.
 *
 * `index` is the clause number as printed on the drawing (1, 2, 3 …) and is
 * **optional** — a single general note that carries no printed number is
 * rendered without one; a number the drawing does not have is never invented.
 * `subItems` holds nested clauses such as "a) … / b) …".
 */
export interface PmiGeneralNoteLine {
  /** Clause number on the drawing (1 起), omitted when the drawing prints none. */
  readonly index?: number
  /** Clause text, verbatim from the drawing. */
  readonly text: string
  /** Nested sub-clauses, if any. */
  readonly subItems?: readonly string[]
}

/**
 * A **general note** — text that applies to the entire drawing or the whole
 * part (ASME Y14.100 §4.26(a) "general notes"). Two shapes share this type:
 *
 * - a numbered technical-requirement block ("技术要求") → `items` holds numbered clauses;
 * - a single unnumbered requirement ("锐边倒钝") → `items` holds one line without `index`.
 *
 * It deliberately has **no** `target` / `anchor`: it belongs in the drawing's
 * general-note area and is rendered once rather than once per view.
 *
 * Design: docs/plans/2026-10-31-faijs-pmi-thread-and-technotes-design.md §7
 */
export interface PmiGeneralNote {
  readonly kind: 'generalNote'
  /** Requirement lines, in drawing order. */
  readonly items: readonly PmiGeneralNoteLine[]
  /** Requirement family (optional classification, not part of identity). */
  readonly category?: 'general' | 'machining' | 'heatTreatment' | 'surface' | 'inspection'
  /** Block title, e.g. "技术要求". */
  readonly title?: string
}

// ── 螺纹孔（攻丝孔）──

/**
 * 螺纹（攻丝/螺纹）规格——螺纹孔标注的「后加工」一半。
 *
 * 螺纹本身不进入 `tapped` 孔的实体几何（几何只有底孔）；此分组描述
 * 攻丝/攻螺纹要形成的牙型与有效深度。
 */
export interface PmiThreadSpec {
  /** 螺纹标准：metric（公制 M）/ imperial（英制 UN）/ pipe（管螺纹 G/R）。 */
  readonly standard: 'metric' | 'imperial' | 'pipe'
  /** 公称直径（mm）。M6 → 6。 */
  readonly nominalDiameter: number
  /** 螺距（mm）。缺省由 standard + nominalDiameter 查表（见 `primitives/screw/screw-db`）。 */
  readonly pitch?: number
  /** 公差等级。内螺纹 metric：'6H'；imperial：'2B' / '3B'。 */
  readonly toleranceClass?: string
  /** 有效螺纹深度（mm）——攻丝形成的螺纹长度，不含孔底的无螺纹光底。 */
  readonly depth: number
  /** 旋向，缺省右旋。 */
  readonly handedness?: 'right' | 'left'
  /** 规格标签（显示用，不参与身份判定）。'M6' / 'M8×1' / '1/4"-20' / 'G1/2'。 */
  readonly specLabel?: string
}

/**
 * 底孔（原始几何）参数——螺纹孔标注的「几何」一半。
 *
 * 与 `PmiThreadSpec` 同属**一条**标注：显示时必须一起出现（用户契约：
 * "它们是整体，并不是只有后加工的才属于 PMI"）。
 */
export interface PmiPilotHole {
  /** 底孔直径（mm）。M6 粗牙 → 5。 */
  readonly diameter: number
  /** 底孔总深度（mm），≥ `thread.depth`；差值即孔底光底。 */
  readonly depth: number
  /** 钻尖锥角（度，标准麻花钻 118°），与 `drillPointAngleRad` 互斥；旧裸名 `drillPointAngle` 已删除。 */
  readonly drillPointAngleDeg?: number
  /** 钻尖锥角（弧度，与 `drillPointAngleDeg` 互斥）。 */
  readonly drillPointAngleRad?: number
}

/**
 * 孔的几何定位器（两链通用）。
 *
 * 坐标契约与 `fai_drill` 的 `position` 相同：**模型局部空间**。用轴定位而不用
 * 持久化 `SelectorSpec`，因为 mesh 链没有拓扑身份、裸 ordinal 引用又明确禁用于脚本生成
 * （序号跨内核漂移）。op 产出时参数即定位，改参重放可原样重算。
 */
export interface PmiHoleAxis {
  /** 孔口点（模型局部坐标）。 */
  readonly origin: Vec3
  /** 轴向（指向材料内部的单位向量）。 */
  readonly direction: Vec3
}

/**
 * 螺纹孔标注（攻丝孔的完整制造信息）。
 *
 * **一个条目承载两类信息**：
 * - `pilot`：原始几何（底孔 Φ5 ↓16）——实体几何只信任这一半；
 * - `thread`：后加工攻丝（M6-6H ↓14）——不是几何，是标注。
 *
 * 两类信息**同属 PMI**，显示时一并呈现（`formatThreadHole`）。这与
 * `holeType:'screw'` 的「建模螺纹」不冲突：后者把牙做进几何，`process`
 * 记为 `'modeled'`，标注仍产出，下游消费不必按 holeType 分叉。
 *
 * 设计文档：docs/plans/2026-10-31-faijs-pmi-thread-and-technotes-design.md §3
 */
export interface PmiThreadHole {
  readonly kind: 'threadHole'
  /** 后加工：螺纹规格（M6-6H ↓14）。 */
  readonly thread: PmiThreadSpec
  /** 原始几何：底孔（Φ5 ↓16）。 */
  readonly pilot: PmiPilotHole
  /** 几何定位（两链通用的主定位；mesh 链唯一可用定位）。 */
  readonly axis: PmiHoleAxis
  /**
   * 螺纹来源：
   * - `'tapped'`：几何只有底孔，螺纹由攻丝形成（几何**不含**牙）
   * - `'modeled'`：几何已含实体螺旋牙（对应 `holeType:'screw'`）
   */
  readonly process: 'tapped' | 'modeled'
  /** 孔数量（如 4× 表示 4 个相同孔）。缺省 1。 */
  readonly count?: number
  /** BREP 链可选的面引用（op 内部产出的 `hole:N`）；mesh 链缺省。 */
  readonly target?: PmiTopologyTarget
  /** 显示文本缓存（缺省由 `formatThreadHole` 生成，不参与身份判定）。 */
  readonly label?: string
  /** 孔深由面/基准面决定（而非书写数值深度）：标注显示「到面」，不写死深度数字。 */
  readonly termination?: 'face'
}

// ── PMI 统一类型 ──

/** Union of all PMI annotation kinds. */
export type PmiItem =
  | PmiDimension
  | PmiGdt
  | PmiDatum
  | PmiGeneralSurfaceTexture
  | PmiLocalSurfaceTexture
  | PmiFeatureDesignation
  | PmiLocalNote
  | PmiGeneralNote
  | PmiThreadHole

/** Discriminator kind for PmiItem. */
export type PmiItemKind = PmiItem['kind']

// ── PMI 集合 ──

/** Metadata for a PmiSet. */
export interface PmiSetMeta {
  /** `'drawing'` marks a PmiSet compiled from an engineering drawing (the drawing pipeline). */
  readonly source?: 'faijs' | 'drawing' | 'step-ap242' | 'manual'
  readonly standard?: 'ISO' | 'ASME' | 'GB'
  readonly created?: string
}

/**
 * A complete set of PMI annotations on a part.
 *
 * JSON-serializable; can be written into `.faijs` scripts, 3MF metadata,
 * or STEP AP242 PMI entities.
 */
export interface PmiSet {
  /** Annotation list. */
  readonly items: readonly PmiItem[]
  /** Metadata (version, source, etc.). */
  readonly meta?: PmiSetMeta
}

// ── 工厂函数（Omit<..., 'kind'> -> PmiItem，供 methods.ts 使用）──

/**
 * Create a dimension PMI item with `kind: 'dimension'` filled in.
 * @param dim - the dimension annotation fields (without `kind`).
 * @returns a `PmiDimension` with `kind: 'dimension'`.
 */
export function dimension(dim: Omit<PmiDimension, 'kind'>): PmiDimension {
  return { kind: 'dimension', ...dim }
}

/**
 * Create a GD&T PMI item with `kind: 'gdt'` filled in.
 * @param g - the GD&T annotation fields (without `kind`).
 * @returns a `PmiGdt` with `kind: 'gdt'`.
 */
export function gdt(g: Omit<PmiGdt, 'kind'>): PmiGdt {
  return { kind: 'gdt', ...g }
}

/**
 * Create a datum PMI item with `kind: 'datum'` filled in.
 * @param d - the datum annotation fields (without `kind`).
 * @returns a `PmiDatum` with `kind: 'datum'`.
 */
export function datum(d: Omit<PmiDatum, 'kind'>): PmiDatum {
  return { kind: 'datum', ...d }
}

/**
 * Create a drawing-level surface texture annotation (`kind: 'generalSurfaceTexture'`).
 * No target is allowed — the program writes this kind for unified indications.
 * @param st - the general surface texture fields (without `kind`).
 * @returns a `PmiGeneralSurfaceTexture` with `kind: 'generalSurfaceTexture'`.
 */
export function generalSurfaceTexture(
  st: Omit<PmiGeneralSurfaceTexture, 'kind'>,
): PmiGeneralSurfaceTexture {
  return { kind: 'generalSurfaceTexture', ...st }
}

/**
 * Create a local surface texture annotation (`kind: 'localSurfaceTexture'`).
 * A face target is required; the AI/model stage resolves it from the drawing.
 * @param st - the local surface texture fields (without `kind`).
 * @returns a `PmiLocalSurfaceTexture` with `kind: 'localSurfaceTexture'`.
 */
export function localSurfaceTexture(
  st: Omit<PmiLocalSurfaceTexture, 'kind'>,
): PmiLocalSurfaceTexture {
  return { kind: 'localSurfaceTexture', ...st }
}

/**
 * Create a structural-element designation (`kind: 'featureDesignation'`).
 * @param f - the feature designation fields (without `kind`).
 * @returns a `PmiFeatureDesignation` with `kind: 'featureDesignation'`.
 */
export function featureDesignation(
  f: Omit<PmiFeatureDesignation, 'kind'>,
): PmiFeatureDesignation {
  return { kind: 'featureDesignation', ...f }
}

/**
 * Create a local note PMI item with `kind: 'localNote'` filled in.
 *
 * A local note must be placed at the area or point it applies to: pass a
 * `target` (topology) or an `anchor` (world coordinate). A requirement with no
 * placement belongs to the whole drawing — use `generalNote` for that.
 *
 * @param n - the local-note fields (without `kind`).
 * @returns a `PmiLocalNote` with `kind: 'localNote'`.
 * @throws Error when neither `target` nor `anchor` is given.
 */
export function localNote(n: Omit<PmiLocalNote, 'kind'>): PmiLocalNote {
  if (n.target === undefined && n.anchor === undefined) {
    throw new FaijsError("E_LOCAL_NOTE_MISSING_TARGET",
      '[localNote] a local note needs a target or an anchor; use generalNote for requirements that apply to the whole part',
    { hint: 'localNote 必须提供 target 或 anchor 指定标注位置；全局要求请改用 generalNote。' })
  }
  return { kind: 'localNote', ...n }
}

/**
 * Create a thread-hole PMI item with `kind: 'threadHole'` filled in.
 *
 * 一个条目 = 底孔（几何）+ 螺纹（后加工）两组信息，缺一不可。
 *
 * @param th - the thread-hole annotation fields (without `kind`).
 * @returns a `PmiThreadHole` with `kind: 'threadHole'`.
 */
export function threadHole(th: Omit<PmiThreadHole, 'kind'>): PmiThreadHole {
  return { kind: 'threadHole', ...th }
}

/**
 * Create a general note with `kind: 'generalNote'` filled in.
 *
 * One `items` entry = one unnumbered general note; several entries = a numbered
 * technical-requirement block. Give `index` only for numbers the drawing prints.
 *
 * @param n - the general-note fields (without `kind`).
 * @returns a `PmiGeneralNote` with `kind: 'generalNote'`.
 */
export function generalNote(n: Omit<PmiGeneralNote, 'kind'>): PmiGeneralNote {
  return { kind: 'generalNote', ...n }
}

// ── ExecutionResult 中的 PMI 行 ──

/**
 * Per-part PMI entry in ExecutionResult.pmi.
 *
 * `part` is the PartName; `items` is the list of PMI annotations on that part.
 */
export interface PmiEntry {
  readonly part: string
  readonly items: readonly PmiItem[]
}
