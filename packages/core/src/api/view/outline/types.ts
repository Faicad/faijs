/**
 * outline/types — 模型侧「可见轮廓折线」的接口定义（方案 `docs/plans/2026-11-23-view-outline-ink-compare-plan.md` §2.3）。
 *
 * 这里只定义**数据形态**：一条边一条折线，点在投影平面坐标系（mm）。
 * 不做解析反解、不做嵌套筛选、不链化闭合——理由见方案 §0.2/§2.4。
 */

/** 投影平面上的二维点（`[u, v]`，单位 mm）。用元组而非对象：可直接落 JSON、下游按数组读。 */
export type Point2d = readonly [number, number]

/** 投影体系（GB/T 14692-2008）。只决定「视图画在图纸哪一格」，不改变视图内容。 */
export type ProjectionSystem = 'first-angle' | 'third-angle'

/** 六个基本视图，按**观察方向**命名（`top` = 俯视、`left` = 左视图）。 */
export type OrthoView = 'front' | 'top' | 'bottom' | 'left' | 'right' | 'back'

/** 图纸格位（仅"主视图右边那格"这类调用需要）。 */
export type ViewSlot = 'center' | 'above' | 'below' | 'left' | 'right'

/** 视图包围盒（投影平面坐标，mm）：`[uMin, vMin, uMax, vMax]`。 */
export type BBox2 = readonly [number, number, number, number]

/**
 * 单视图的可见轮廓折线集合。
 *
 * `view` 与 `faijsView` 同时给出：前者是调用者的**观察方向语义**，后者是实际传给内核的
 * faijs 名字（两者在 `top/bottom`、`left/right` 上互为镜像，见方案 §1.4）。
 */
export interface ViewPolylines {
  /** 实际生效的投影体系（省略时回显默认值 `first-angle`）。 */
  readonly system: ProjectionSystem
  /** 调用者语义名（观察方向）。 */
  readonly view: OrthoView
  /** 实际传给内核的 faijs 视图名。 */
  readonly faijsView: OrthoView
  /** 每条边一条折线，已按弧长等距采样；闭合边首尾同点（末点不重复时即为闭合）。 */
  readonly polylines: Point2d[][]
  /** 两组各出多少条折线（采样失败的退化边不计入）。 */
  readonly counts: { readonly sharp: number; readonly outline: number }
  /** 实际采样步长（mm）。 */
  readonly stepMm: number
  /** 投影平面水平轴（模型坐标单位向量）——下游做坐标域换算的唯一凭据。 */
  readonly uAxis: readonly [number, number, number]
  /** 投影平面垂直轴（模型坐标单位向量）。 */
  readonly vAxis: readonly [number, number, number]
  /** 采样点包围盒（mm）；无折线时为 `null`。 */
  readonly bboxMm: BBox2 | null
}

/** `viewPolylines` 的可选参数。 */
export interface ViewPolylinesOptions {
  /** 投影体系；缺省 `first-angle`（GB 优先）。 */
  system?: ProjectionSystem
  /** 弧长采样步长（mm）；缺省 0.1。取值必须 > 0。 */
  step?: number
}
