/**
 * view-projection — single-view 2D projection → typed curves / SVG / polylines.
 *
 * `projectViewCurves(shape, view)` is the projection core: it asks the active
 * BREP engine for a 2D view projection that **keeps the kernel's native curve
 * types** (`BrepEngineApi.projectCurves`, optional capability):
 *   - occt: HLRBRep exact HLR (six groups → visibility + sharp/smooth/outline
 *     category) → typed 2D curves (line / circle / ellipse / bezier / bspline);
 *   - smlib: SmHCR hidden-curve removal → typed 2D curves (line / circle /
 *     ellipse / hyperbola / parabola / bspline); visibility only.
 *
 * Consumers:
 *   - `projectViewSvg` / `projectView` / `projectSheet`: serialise typed curves
 *     to SVG. Exact SVG output for lines, arcs (`A`), polynomial Beziers and
 *     degree ≤ 3 polynomial B-splines (`L/Q/C`); only curves SVG cannot express
 *     (rational / high-degree splines, hyperbola, parabola, offset) are
 *     approximated (`brep/projection/svg.ts`).
 *   - `projectViewPolylines`: numeric outlet — samples typed curves into
 *     polylines (4-decimal quantised), for canvas consumers.
 *
 * No cross-kernel fallback: an engine without `projectCurves` is rejected with
 * `E_ENGINE_UNSUPPORTED` (static capability check on the engine adapter).
 */

import type { Shape } from '../../shape/types'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import { resolveCamera, type ViewSpec } from './view-camera'
import type { Point2d, BBox2 } from './outline/types'
import { buildPmiLayer, type PmiExtent2, type PmiLayerOptions } from './pmi-layer'
import { FaijsError } from '../faijs-error'
import type { ProjectedViewCurves, ProjectionFrame } from '../../brep/projection/types'
import { curveToSvgPath, DEFAULT_SVG_CURVE_TOLERANCE } from '../../brep/projection/svg'
import { sampleCurves } from '../../brep/projection/sample'

/** Camera produced by view-camera (position/direction/xAxis/yAxis). */
interface Camera {
  readonly position: [number, number, number]
  readonly direction: [number, number, number]
  readonly xAxis: [number, number, number]
  readonly yAxis: [number, number, number]
}

/** Options of `projectView` / `projectViewSvg` serialisation. */
export interface ProjectViewOptions {
  /** viewBox 四周留白（单位 = 投影平面坐标单位；缺省 1）。 */
  margin?: number
  /** 可见/隐藏线 stroke-width（像素；缺省 1）。 */
  strokeWidth?: number
  /** 隐藏线虚线样式（SVG stroke-dasharray；缺省 '4,4'）。 */
  dash?: string
  /** 隐藏线透明度（缺省 0.6）。 */
  hiddenOpacity?: number
  /** 输出 SVG 宽度（缺省 = viewBox 宽度）。 */
  width?: number
  /** 输出 SVG 高度（缺省 = viewBox 高度）。 */
  height?: number
  /**
   * SVG 近似容差（mm）：只作用于 SVG 无法精确表达的曲线（有理/高次 B 样条、
   * hyperbola、parabola、offset）。缺省 `DEFAULT_SVG_CURVE_TOLERANCE`（1e-3 mm）；
   * `<= 0` 或非有限值抛 `E_PARAM_INVALID`。精确曲线（直线/圆/椭圆/多项式 Bezier/
   * ≤3 次多项式 B 样条）不受该参数影响。
   */
  curveTolerance?: number
  /**
   * PMI 图层：`true`/缺省 = 若 shape 带 PMI 则自动渲染；`false` = 不渲染；
   * 对象 = 定制（字号/颜色/图层名/背面标注/全局块）。
   */
  pmi?: boolean | PmiLayerOptions
}

/** 单视图投影的结构化结果（projectSheet 复用）。 */
export interface ProjectionSvg {
  /** 完整 SVG 字符串。 */
  svg: string
  /** viewBox 属性值（'minX minY w h'；可见 ∪ 隐藏线并集 + margin）。 */
  viewBox: string
  /** 各 path d 串：可见实线 / 隐藏虚线（含 L/Q/C/A 的精确或近似路径）。 */
  paths: { visible: string[]; hidden: string[] }
  /** 输出宽度/高度。 */
  width: number
  height: number
  /** **线稿**本身的包围盒（不含 PMI 图层的外扩）。 */
  partExtent?: PmiExtent2
  /** PMI 图层：完整 `<g>` 标记（无标注时为空串）与统计。 */
  pmi?: { markup: string; count: number; skipped: number }
}

/** viewBox 四周留白缺省值（与 `projectViewSvg` 的 margin 缺省同源，单位 = 投影平面单位）。 */
export const DEFAULT_VIEW_MARGIN = 1

/** 单零件单视图的**数值**投影（无 SVG、无 PMI）。 */
export interface ProjectionPolylines {
  /** 'minX minY w h'（= bbox 外扩 margin；与 `projectViewSvg(..., {pmi:false})` 逐字符相同）。 */
  readonly viewBox: string
  /** 线稿包围盒 `[minX, minY, maxX, maxY]`（不含 margin；visible ∪ hidden）。 */
  readonly bbox: BBox2
  /** 可见边折线；每条为一个点序列，点 = 量化后的 `[x, y]` 元组。 */
  readonly visible: Point2d[][]
  /** 隐藏边折线（同口径）。 */
  readonly hidden: Point2d[][]
}

/** `projectViewPolylines` 的可选参数。 */
export interface ProjectViewPolylinesOptions {
  /** viewBox 留白；缺省 `DEFAULT_VIEW_MARGIN`。只影响 viewBox，不改折线坐标。 */
  readonly margin?: number
}

/** `projectViewCurves` 的可选参数。 */
export interface ProjectViewCurvesOptions {
  /** 保留占位：当前无额外选项（投影由内核决定）。 */
  readonly [key: string]: never
}

function frameOfCamera(cam: Camera): ProjectionFrame {
  return {
    origin: [cam.position[0], cam.position[1], cam.position[2]],
    direction: [cam.direction[0], cam.direction[1], cam.direction[2]],
    xAxis: [cam.xAxis[0], cam.xAxis[1], cam.xAxis[2]],
  }
}

/**
 * 2D 视图投影（**保留内核原生曲线类型**）：返回 `ProjectedViewCurves`，
 * 每条曲线为 line / circle / ellipse / bezier / bspline / 双曲线 / 抛物线 / offset，
 * 不做折线近似；SVG 近似只在导出器内发生。
 *
 * @param shape - 目标几何（必须带 BREP 句柄；mesh-only 抛 E_BREP_ONLY_INPUT）。
 * @param view - 视图规格（标准视图名 / iso / 轴对平面 / 方向对象）。
 * @returns 带类型 2D 曲线的投影结果（含 bbox 与曲线列表）。
 */export function projectViewCurves(shape: Shape, view: ViewSpec): ProjectedViewCurves {
  const cam = resolveCamera(view) as unknown as Camera
  const solid = brepOf(shape) as BrepHandle | undefined
  if (solid === undefined) {
    throw new FaijsError("E_BREP_ONLY_INPUT",
      '[faijs/view-projection] E_BREP_ONLY_INPUT: operation requires a BREP-backed shape ' +
        '(mesh-only input cannot be projected)',
    { hint: '视图投影需要带 BREP 句柄的形状，纯网格不支持。' })
  }
  const api = getBrepApi()
  if (typeof api.projectCurves !== 'function') {
    throw new FaijsError("E_ENGINE_UNSUPPORTED",
      '[faijs/view-projection] E_ENGINE_UNSUPPORTED: the active BREP engine does not implement 2D view projection',
    { hint: '当前 BREP 内核不支持 2D 视图投影（支持 occt 与 smlib）。' })
  }
  return api.projectCurves(solid, frameOfCamera(cam))
}

/** 统一量化口径：`Number(v.toFixed(4))`。 */
function quantize4(v: number): number {
  return Number(v.toFixed(4))
}

/** 一条折线的量化（逐点；点的顺序与数量不变）。 */
function quantizePolyline(poly: readonly (readonly [number, number])[]): Point2d[] {
  return poly.map(([x, y]) => [quantize4(x), quantize4(y)] as Point2d)
}

/** 量化后的折线点集 bbox → 数值包围盒。 */
function extentOfPolylines(polys: readonly Point2d[][]): PmiExtent2 | undefined {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const poly of polys) {
    for (const [x, y] of poly) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  if (!Number.isFinite(minX)) return undefined
  return { minX, minY, maxX, maxY }
}

/** 4-decimal formatting for viewBox numbers (kept identical to the sampled-era output). */
function vbNum(v: number): string {
  const q = Number(v.toFixed(4))
  return String(q === 0 ? 0 : q)
}

/** 折线点集 bbox → viewBox（统一坐标系；margin 再外扩）。 */
function viewBoxOfExtent(e: PmiExtent2 | undefined, margin: number): string {
  if (e === undefined) return '0 0 0 0' // 空投影（如空 shape）
  return `${vbNum(e.minX - margin)} ${vbNum(e.minY - margin)} ${vbNum(e.maxX - e.minX + 2 * margin)} ${vbNum(e.maxY - e.minY + 2 * margin)}`
}

/** 解析 'minX minY w h' 为数值数组。 */
function parseViewBox(vb: string): [number, number, number, number] | undefined {
  const parts = vb.trim().split(/\s+/).map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined
  return [parts[0], parts[1], parts[2], parts[3]]
}

/**
 * 单视图**数值**投影：必须 BREP（mesh-only → E_BREP_ONLY_INPUT）。
 * 空投影（无任何曲线）→ E_PROJECTION_EMPTY_VIEW。
 *
 * 折线由带类型的投影曲线采样而来（直线 2 点；圆/椭圆弧按 ≤5° 步长；自由曲线
 * 自适应弦高采样），点为 4dp 量化后的 `[x, y]`。
 * @param shape - 目标几何（必须带 BREP 槽；mesh-only 输入抛 E_BREP_ONLY_INPUT）。
 * @param view - 视图规格（标准视图 / iso / 轴对平面 / 方向对象）。
 * @param opts - viewBox 留白选项（缺省 margin=1，只影响 viewBox 不改折线）。
 * @returns 数值投影（viewBox / bbox / 可见与隐藏折线），折线点为 4dp 量化后的 [x,y] 元组。
 */export function projectViewPolylines(
  shape: Shape,
  view: ViewSpec,
  opts: ProjectViewPolylinesOptions = {},
): ProjectionPolylines {
  const margin = opts.margin ?? DEFAULT_VIEW_MARGIN
  const projected = projectViewCurves(shape, view)
  const visibleCurves = projected.curves.filter((c) => c.visibility === 'visible')
  const hiddenCurves = projected.curves.filter((c) => c.visibility === 'hidden')
  const diagonal = projected.bbox === null
    ? 0
    : Math.hypot(projected.bbox[2] - projected.bbox[0], projected.bbox[3] - projected.bbox[1])
  const chordTol = Math.max(1e-3, diagonal * 1e-4)
  const visible = sampleCurves(visibleCurves, chordTol).map(quantizePolyline).filter((p) => p.length >= 2)
  const hidden = sampleCurves(hiddenCurves, chordTol).map(quantizePolyline).filter((p) => p.length >= 2)
  const extent = extentOfPolylines([...visible, ...hidden])
  if (extent === undefined) {
    throw new FaijsError("E_PROJECTION_EMPTY_VIEW",
      '[faijs/view-projection] E_PROJECTION_EMPTY_VIEW: projection produced no visible or hidden polyline',
    { hint: '投影结果为空：确认几何位于当前视图视野内且可见性设置正确。' })
  }
  const bbox: BBox2 = [extent.minX, extent.minY, extent.maxX, extent.maxY]
  return { viewBox: viewBoxOfExtent(extent, margin), bbox, visible, hidden }
}

/** 视图 → 文档内唯一后缀（多视图图纸里区分各自的 PMI 图层 id）。 */
function viewKeyOf(view: ViewSpec): string {
  if (typeof view === 'string') return view.replace(/[^A-Za-z0-9]/g, '')
  const dir = view.dir.map((v) => String(Math.round(v * 1000) / 1000)).join('_')
  return `d${dir.replace(/[^0-9a-zA-Z_]/g, '')}`
}

/**
 * 单视图投影（结构化结果）。
 *
 * @param shape - 待投影的 faijs Shape（必须带 BREP 槽；mesh-only 输入抛 E_BREP_ONLY_INPUT）。
 * @param view - 视图规格（标准视图 / iso / 轴对平面 / 方向对象）。
 * @param opts - 序列化选项（线宽/虚线/留白/curveTolerance/PMI 图层开关）。
 * @returns 结构化投影结果（svg/viewBox/paths/尺寸/PMI 统计）。
 */export function projectViewSvg(shape: Shape, view: ViewSpec, opts: ProjectViewOptions = {}): ProjectionSvg {
  const cam = resolveCamera(view) as unknown as Camera
  const projected = projectViewCurves(shape, view)
  const curveTolerance = opts.curveTolerance ?? DEFAULT_SVG_CURVE_TOLERANCE
  if (!Number.isFinite(curveTolerance) || curveTolerance <= 0) {
    throw new FaijsError("E_PARAM_INVALID",
      `[faijs/view-projection] E_PARAM_INVALID: curveTolerance must be a positive finite number (got ${String(opts.curveTolerance)})`,
    { hint: 'curveTolerance 必须为正的有限数值（单位 mm）。' })
  }
  const visiblePaths: string[] = []
  const hiddenPaths: string[] = []
  for (const c of projected.curves) {
    const d = curveToSvgPath(c, curveTolerance)
    if (c.visibility === 'visible') visiblePaths.push(d)
    else hiddenPaths.push(d)
  }
  const margin = opts.margin ?? DEFAULT_VIEW_MARGIN
  const partExtent: PmiExtent2 | undefined = projected.bbox === null
    ? undefined
    : { minX: projected.bbox[0], minY: projected.bbox[1], maxX: projected.bbox[2], maxY: projected.bbox[3] }

  // PMI 图层：锚点用与线稿同一个相机投影（坐标系等价性见 pmi-layer.ts 文件头）
  const pmiOpt = opts.pmi
  const pmiLayer = pmiOpt === false || partExtent === undefined
    ? undefined
    : buildPmiLayer(shape, cam, partExtent, typeof pmiOpt === 'object' ? pmiOpt : {}, viewKeyOf(view))

  // 有标注时把 viewBox 扩到包含图层内容（自动摆放的标注会落在零件轮廓之外）
  const extent: PmiExtent2 | undefined = partExtent === undefined
    ? undefined
    : pmiLayer?.extent === undefined
      ? partExtent
      : {
          minX: Math.min(partExtent.minX, pmiLayer.extent.minX),
          minY: Math.min(partExtent.minY, pmiLayer.extent.minY),
          maxX: Math.max(partExtent.maxX, pmiLayer.extent.maxX),
          maxY: Math.max(partExtent.maxY, pmiLayer.extent.maxY),
        }

  const viewBox = viewBoxOfExtent(extent, margin)
  const parsed = parseViewBox(viewBox) ?? [0, 0, 0, 0]
  const width = opts.width ?? parsed[2]
  const height = opts.height ?? parsed[3]
  const strokeWidth = opts.strokeWidth ?? 1
  const dash = opts.dash ?? '4,4'
  const hiddenOpacity = opts.hiddenOpacity ?? 0.6
  const visibleMarkup = visiblePaths
    .map((d) => `<path d="${d}" fill="none" stroke="#000" stroke-width="${strokeWidth}" />`)
    .join('\n    ')
  const hiddenMarkup = hiddenPaths
    .map(
      (d) =>
        `<path d="${d}" fill="none" stroke="#000" stroke-width="${strokeWidth}" stroke-dasharray="${dash}" opacity="${hiddenOpacity}" />`,
    )
    .join('\n    ')
  const hasPmi = pmiLayer !== undefined && pmiLayer.markup !== ''
  const rootAttrs = hasPmi
    ? ' xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"'
    : ''
  const svg = [
    `<svg version="1.1" xmlns="http://www.w3.org/2000/svg"${rootAttrs} viewBox="${viewBox}" width="${width}" height="${height}" fill="none" stroke="black" stroke-width="0.6%" vector-effect="non-scaling-stroke">`,
    `  <g stroke="#000" fill="none">`,
    `    ${visibleMarkup}${hiddenMarkup === '' ? '' : `\n    ${hiddenMarkup}`}`,
    `  </g>`,
    ...(hasPmi ? [`  ${pmiLayer.markup}`] : []),
    `</svg>`,
  ].join('\n')
  return {
    svg,
    viewBox,
    paths: { visible: visiblePaths, hidden: hiddenPaths },
    width,
    height,
    ...(partExtent === undefined ? {} : { partExtent }),
    ...(pmiLayer === undefined
      ? {}
      : { pmi: { markup: pmiLayer.markup, count: pmiLayer.count, skipped: pmiLayer.skipped } }),
  }
}

/**
 * 单视图投影 → SVG 线稿字符串（纯数据，不消费/修改 shape）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name projectView
 * @returns SVG 字符串（<svg viewBox="…"> + 可见实线 <path> + 隐藏虚线 <path>）。直线/圆/椭圆/多项式 Bezier 精确输出（L/Q/C/A），SVG 不支持的曲线按 curveTolerance 近似。裸调用 cad.projectView(part0, 'front') 不消费 part0，part 仍留在 canvas。
 * @param shape - 目标几何（必须有 BREP 槽；mesh-only 抛 E_BREP_ONLY_INPUT）。type:Shape required:true
 * @param view - 视图规格（同 viewCamera：标准视图名 / iso / 轴对平面 / 方向对象）。type:string|{dir,xAxis?} required:true
 * @param opts.strokeWidth - 可见线宽（stroke-width）。type:number 默认 1
 * @param opts.dash - 隐藏线虚线样式（stroke-dasharray）。type:string 默认 '4,4'
 * @param opts.hiddenOpacity - 隐藏线透明度。type:number 默认 0.6
 * @param opts.margin - viewBox 外扩边距。type:number 默认 1
 * @param opts.width - 输出宽度（缺省 = viewBox 宽度）。type:number
 * @param opts.height - 输出高度（缺省 = viewBox 高度）。type:number
 * @param opts.curveTolerance - SVG 近似容差（mm，仅作用于 SVG 无法精确表达的曲线）。type:number 默认 0.001
 * @param opts.pmi - PMI 图层：true/缺省自动渲染 shape 上的 PMI 标注（独立 <g> 图层，自动摆放），false 关闭，对象可定制字号/颜色/背面标注/全局块。type:boolean|object 默认 true
 * @example
 * const svg = cad.projectView(part0, 'front')
 * const svg = cad.projectView(part0, 'iso', { strokeWidth: 1, dash: '4,4', hiddenOpacity: 0.6 })
 * const svg = cad.projectView(part0, 'front', { pmi: { fontSize: 9, showHiddenTargets: false } })
 */export function projectView(shape: Shape, view: ViewSpec, opts?: ProjectViewOptions): string {
  return projectViewSvg(shape, view, opts).svg
}

export type { ProjectedViewCurves, ProjectionFrame }
export type { ViewSpec }
