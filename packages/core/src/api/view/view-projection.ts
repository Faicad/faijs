/**
 * view-projection — 单视图投影 → SVG 线稿（faijs 视图投影能力，路径 A）
 *
 * projectView(shape, view, opts?) 返回**纯数据 SVG 字符串**（非 Shape）：
 *   - 直连 core 引擎的 HLR 投影（`BrepEngineApi.projectEdges`，OCCT
 *     HLRBRep 隐线消除）：可见 / 隐藏两组边（sharp/smooth/outline compound）；
 *   - 每组边 → 3D 曲线采样折线（`curveParameters` + `curvePointAtParam`）→
 *     投影到相机平面（正交投影，坐标 = 相对 camera.origin 在 xAxis/yAxis 上的分量）；
 *   - 序列化为一个完整 SVG：可见轮廓实线 + 隐藏线虚线（stroke-dasharray）。
 *
 * 返回字符串绕开 arg-spec 对 projectEdges/makeProjectedEdges 的 skip 障碍
 * （Edge 句柄数组 + compound 生命周期无法静态收养——本 op 只在内部消费，
 *   产物是 2D 纯文本，无收养问题）。
 *
 * 2026-09-25 core-decouple wrapup（§3.1 A 案）：不再依赖 brepjs 的 HLR+2D
 * drawing 链——HLR 由 core 引擎原生提供（occt-wasm projectEdges），2D SVG
 * 序列化为本地实现（曲线边以采样折线近似）。
 *
 * 2026-10-11 双方言通道（方案 docs/plans/2026-10-11-brepkit-svg-view.md，与
 * STEP 引擎中立化同基调：按引擎 id 静态分派通道，无门禁、无 engines 声明、
 * 不因内核缺特性报错）：
 *   - occt：HLR compound 句柄 → getSubShapes → 3D 曲线采样 → 相机平面投影；
 *   - brepkit：内核原生 `projectEdges` 直接返回已投影 2D 折线 JSON
 *     `{"visible":[[x,y,…],…],"hidden":[…]}`（每条折线 = 扁平 x,y 点对数组；
 *     y 轴 = x_axis × view，与 occt 输出坐标约定同构），解析后直接序列化。
 *
 * 2026-11-27 折线级出口：
 * `projectViewPolylines` 暴露同一采样层的**数值折线**（无 SVG / 无 PMI），供端内
 * Canvas/Skia 直接绘制。`projectPolylinesRaw` 是唯一采样实现，两条出口各自序列化：
 *   - SVG 出口沿用原 `toFixed(4)` 拼串逻辑 → 产物逐字节不变；
 *   - 数值出口 `quantize4(v) = Number(v.toFixed(4))` → 「数值折线」与
 *     「parse(SVG d 串)」精确相等（同一把尺，不是近似）。
 */

import type { Shape } from '../../shape/types'
import { brepOf } from '../../shape'
import { getOcctBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import { getBackends } from '../../runtime-state'
import { resolveCamera, type ViewSpec } from './view-camera'
import type { Point2d, BBox2 } from './outline/types'
import { buildPmiLayer, type PmiExtent2, type PmiLayerOptions } from './pmi-layer'
import { FaijsError } from '../faijs-error'

/** 投影相机（与 view-camera 输出同构）。 */
interface Camera {
  readonly position: [number, number, number]
  readonly direction: [number, number, number]
  readonly xAxis: [number, number, number]
  readonly yAxis: [number, number, number]
}

/** projectView 的序列化选项。 */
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
   * PMI 图层：`true`/缺省 = 若 shape 带 PMI 则自动渲染；`false` = 不渲染；
   * 对象 = 定制（字号/颜色/图层名/背面标注/全局块）。
   *
   * 图层是独立 `<g id="pmi" inkscape:groupmode="layer">`，叠在线稿之上。
   */
  pmi?: boolean | PmiLayerOptions
}

/** 单视图投影的结构化结果（projectSheet 复用）。 */
export interface ProjectionSvg {
  /** 完整 SVG 字符串。 */
  svg: string
  /** viewBox 属性值（'minX minY w h'；可见 ∪ 隐藏线并集 + margin）。 */
  viewBox: string
  /** 各 path d 串：可见实线 / 隐藏虚线。 */
  paths: { visible: string[]; hidden: string[] }
  /** 输出宽度/高度。 */
  width: number
  height: number
  /**
   * **线稿**本身的包围盒（不含 PMI 图层的外扩）。
   *
   * 与 `viewBox` 的区别：viewBox 会把自动摆放的标注算进去，而图纸级的排版（格宽、
   * 标签字号、全局注释块字号）必须按零件尺度来算，拿 viewBox 会被标注撑大。
   */
  partExtent?: PmiExtent2
  /** PMI 图层：完整 `<g>` 标记（无标注时为空串）与统计。 */
  pmi?: { markup: string; count: number; skipped: number }
}

/**
 * viewBox 四周留白缺省值（与 `projectViewSvg` 的 margin 缺省同源，单位 = 投影平面单位）。
 */
export const DEFAULT_VIEW_MARGIN = 1

/**
 * 单零件单视图的**数值**投影（无 SVG、无 PMI）。
 *
 * 供端内 Canvas / Skia 直接画折线：调用方拿到的就是已经量化的 2D 坐标，
 * 不需要（也不允许）再解析 SVG `d` 串。
 */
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

/**
 * 每条边的 3D 采样点数（occt compound 通道的曲线分段近似；brepkit 原生
 * 通道由内核输出折线，不经本参数）。
 *
 * 2026-10-14 修复：5 点时圆/椭圆轮廓被离散成五边形/八边形级折线——web 端
 * 工程图实测圆柱 iso 轴测图呈多面体感、top 俯视图圆环呈菱形。提高到 48 点
 * 后椭圆视觉光滑。直线边多点采样点仍共线，无视觉差异，故不做边类型分流。
 */
const EDGE_SAMPLES = 48

type Vec3 = readonly [number, number, number]

/** 3D 点 → 相机平面 2D 坐标。
 *
 * GOTCHA: occt-wasm 的 HLR projectEdges 已把边投影到相机平面，输出坐标 =
 * （沿 xAxis 的水平分量, 沿 cross(direction, xAxis) 的垂直分量, 沿 direction
 * 的深度分量≈0）——不是世界坐标。因此 2D 坐标直接取输出的前两分量，不再做
 * dot 二次投影（否则会把垂直信息读丢——垂直在 p.y 而非 p.z）。
 */
function projectTo2D(p: Vec3, _cam: Camera): Point2d {
  return [p[0], p[1]]
}

/** 引擎 projectEdges 的返回结构（occt-wasm：6 组 compound 的 arena id）。 */
interface ProjectEdgesResult {
  visibleSharp: number
  visibleSmooth: number
  visibleOutline: number
  hiddenSharp: number
  hiddenSmooth: number
  hiddenOutline: number
}

const COMPOUND_KEYS = [
  ['visibleSharp', 'visible'],
  ['visibleSmooth', 'visible'],
  ['visibleOutline', 'visible'],
  ['hiddenSharp', 'hidden'],
  ['hiddenSmooth', 'hidden'],
  ['hiddenOutline', 'hidden'],
] as const

/**
 * HLR 投影 shape → 可见/隐藏 2D 折线（`Point2d[][]`，原始浮点，未量化）。
 *
 * **这是唯一的几何采样实现**：SVG 出口与数值出口都消费它的结果，各自序列化，
 * 保证端内折线与 SVG d 串逐值相等。按引擎 id 静态分派方言通道（见文件头
 * 2026-10-11 注）：brepkit → 内核原生折线；其余（含 occt）→ compound 句柄采样。
 * 无引擎门禁：分派只选通道，不因内核缺特性报错。
 */
function projectPolylinesRaw(shape: Shape, cam: Camera): { visible: Point2d[][]; hidden: Point2d[][] } {
  const solid = brepOf(shape) as BrepHandle | undefined
  if (solid === undefined) {
    throw new FaijsError("E_BREP_ONLY_INPUT",
      '[faijs/view-projection] E_BREP_ONLY_INPUT: operation requires a BREP-backed shape ' +
        '(mesh-only input cannot be projected)',
    { hint: '视图投影需要带 BREP 句柄的形状，纯网格不支持。' })
  }
  const api = getOcctBrepApi()
  const engineId = getBackends().config.brepEngineId
  if (engineId === 'brepkit') return projectPolylinesNative(api, solid, cam)
  return projectPolylinesCompound(api, solid, cam)
}

/** projectEdges 的公共调用参数（两方言同构，签名见 brep/engine/primitives.ts）。 */
function projectEdgesArgs(cam: Camera) {
  return [
    { x: cam.position[0], y: cam.position[1], z: cam.position[2] },
    { x: cam.direction[0], y: cam.direction[1], z: cam.direction[2] },
    { x: cam.xAxis[0], y: cam.xAxis[1], z: cam.xAxis[2] },
    true,
    0.1,
  ] as const
}

/**
 * brepkit 原生通道：内核 projectEdges 返回 JSON 字符串
 * `{"visible":[[x,y,…],…],"hidden":[…]}`（每条折线 = 扁平 x,y 点对数组，已是
 * 相机平面 2D 坐标），解析后转成点元组。内核返回非法 JSON 属实现
 * 缺陷，直接抛错暴露（非"缺特性"，不受无门禁基调豁免）。
 */
function projectPolylinesNative(
  api: ReturnType<typeof getOcctBrepApi>,
  solid: BrepHandle,
  cam: Camera,
): { visible: Point2d[][]; hidden: Point2d[][] } {
  const [origin, direction, xAxis] = projectEdgesArgs(cam)
  const raw = api.projectEdges(solid, origin, direction, xAxis, true, 0.1)
  const parsed = parseNativeProjection(raw)
  return {
    visible: parsed.visible.map(flatToPoint2d),
    hidden: parsed.hidden.map(flatToPoint2d),
  }
}

/** 解析 brepkit projectEdges 的折线 JSON（结构错误一律抛错暴露）。 */
function parseNativeProjection(raw: unknown): { visible: number[][]; hidden: number[][] } {
  if (typeof raw !== 'string') {
    throw new FaijsError("E_PROJECTION_DIALECT",
      `[faijs/view-projection] E_PROJECTION_DIALECT: native projectEdges returned ${typeof raw}, expected JSON string`,
    { hint: '投影输出格式不符合预期：检查原生投影返回是否为约定 JSON 字符串；必要时重新生成。' })
  }
  const obj = JSON.parse(raw) as { visible?: unknown; hidden?: unknown }
  const flat = (v: unknown): number[][] => {
    if (!Array.isArray(v)) throw new FaijsError("E_PROJECTION_DIALECT", '[faijs/view-projection] E_PROJECTION_DIALECT: malformed native projection JSON', { hint: '投影输出格式不符合预期：检查原生投影返回是否为约定 JSON 字符串；必要时重新生成。' })
    return v.filter((p): p is number[] => Array.isArray(p) && p.length >= 4)
  }
  return { visible: flat(obj.visible), hidden: flat(obj.hidden) }
}

/** 扁平 x,y 点对数组 → `Point2d[]`（不量化；量化统一在数值出口做）。 */
function flatToPoint2d(poly: number[]): Point2d[] {
  const pts: Point2d[] = []
  for (let i = 0; i + 1 < poly.length; i += 2) pts.push([poly[i]!, poly[i + 1]!])
  return pts
}

/** 统一量化口径：`Number(v.toFixed(4))`。数值折线与 SVG d 串解析共用一把尺。 */
function quantize4(v: number): number {
  return Number(v.toFixed(4))
}

/** 一条折线的量化（逐点；点的顺序与数量不变）。 */
function quantizePolyline(poly: readonly Point2d[]): Point2d[] {
  return poly.map(([x, y]) => [quantize4(x), quantize4(y)] as Point2d)
}

/** SVG 出口：原始浮点折线 → d 串（`M x y L x y …`，拼串逻辑与原实现逐字符一致）。 */
function polylinesToPaths(polys: readonly Point2d[][]): string[] {
  return polys.map((poly) => {
    let d = `M ${poly[0][0].toFixed(4)} ${poly[0][1].toFixed(4)}`
    for (let i = 1; i < poly.length; i += 1) {
      d += ` L ${poly[i][0].toFixed(4)} ${poly[i][1].toFixed(4)}`
    }
    return d
  })
}

/**
 * occt compound 通道（现状，逐字节不变）：HLR 输出 6 组 compound 的 arena id，
 * 逐 compound 取边 → 3D 曲线采样 → 相机平面投影。
 * 全部句柄在本函数内释放（compound + 边；输入 shape 不消费）。
 */
function projectPolylinesCompound(
  api: ReturnType<typeof getOcctBrepApi>,
  solid: BrepHandle,
  cam: Camera,
): { visible: Point2d[][]; hidden: Point2d[][] } {
  const [origin, direction, xAxis] = projectEdgesArgs(cam)
  const r = api.projectEdges(solid, origin, direction, xAxis, true, 0.1) as ProjectEdgesResult

  const out: { visible: Point2d[][]; hidden: Point2d[][] } = { visible: [], hidden: [] }
  const toHandle = (id: number): BrepHandle => id as BrepHandle
  try {
    for (const [key, group] of COMPOUND_KEYS) {
      const compoundId = r[key]
      if (typeof compoundId !== 'number' || compoundId === 0) continue
      const edges = api.getSubShapes(toHandle(compoundId), 'edge')
      for (const edge of edges) {
        const poly = edgeToPolyline(api, edge, cam)
        if (poly !== null) out[group].push(poly)
      }
      // 释放 compound slot（幂等）
      try {
        api.release(toHandle(compoundId))
      } catch {
        // already released
      }
    }
  } finally {
    void 0
  }
  return out
}

/** 单条边 → 采样折线（3D 曲线采样投影到相机平面）；退化边返回 null。 */
function edgeToPolyline(api: ReturnType<typeof getOcctBrepApi>, edge: BrepHandle, cam: Camera): Point2d[] | null {
  let cp
  try {
    cp = api.curveParameters(edge)
  } catch {
    return null // 退化边（如孤立顶点线）无曲线参数
  }
  const { first, last } = cp
  const span = last - first
  const pts: Point2d[] = []
  for (let i = 0; i < EDGE_SAMPLES; i += 1) {
    const t = first + (span * i) / (EDGE_SAMPLES - 1)
    const p = api.curvePointAtParam(edge, t)
    pts.push(projectTo2D([p.x, p.y, p.z], cam))
  }
  if (pts.length < 2) return null
  return pts
}

/** 解析 'minX minY w h' 为数值数组。 */
function parseViewBox(vb: string): [number, number, number, number] | undefined {
  const parts = vb.trim().split(/\s+/).map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined
  return [parts[0], parts[1], parts[2], parts[3]]
}

/** 折线 d 串集 bbox → 数值包围盒（统一坐标系；不含 margin）。SVG 出口沿用原逻辑。 */
function extentOfPaths(paths: string[]): PmiExtent2 | undefined {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const d of paths) {
    const nums = d.match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? []
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = Number(nums[i])
      const y = Number(nums[i + 1])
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

/** 量化后的折线点集 bbox → 数值包围盒。数值出口用（与 d 串解析同为 4dp，逐值一致）。 */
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

/** 折线点集 bbox → viewBox（统一坐标系；margin 再外扩）。 */
function viewBoxOfExtent(e: PmiExtent2 | undefined, margin: number): string {
  if (e === undefined) return '0 0 0 0' // 空投影（如空 shape）
  return `${e.minX - margin} ${e.minY - margin} ${e.maxX - e.minX + 2 * margin} ${e.maxY - e.minY + 2 * margin}`
}

/**
 * 单视图**数值**投影：必须 BREP（mesh-only → E_BREP_ONLY_INPUT，文本与 projectViewSvg 相同）。
 * 空投影（无任何折线）→ E_PROJECTION_EMPTY_VIEW（不返回 '0 0 0 0' 让下游 fit 炸在别处）。
 *
 * 不接 `pmi`：PMI 是 SVG 图层的职责；不静默忽略——签名里就没有该参数。
 * @returns 数值投影（viewBox / bbox / 可见与隐藏折线），折线点为 4dp 量化后的 [x,y] 元组。
 * @param shape - 待投影的 faijs Shape（必须带 BREP 槽；mesh-only 抛 E_BREP_ONLY_INPUT）。
 * @param view - 视图规格（标准视图 / iso / 轴对平面 / 方向对象）。
 * @param opts - viewBox 留白选项（缺省 margin=1，只影响 viewBox 不改折线）。
 */
export function projectViewPolylines(
  shape: Shape,
  view: ViewSpec,
  opts: ProjectViewPolylinesOptions = {},
): ProjectionPolylines {
  const margin = opts.margin ?? DEFAULT_VIEW_MARGIN
  const cam = resolveCamera(view) as unknown as Camera
  const raw = projectPolylinesRaw(shape, cam)
  // 退化过滤阈值不变：少于 2 点的折线丢弃（brepkit 通道原 length >= 4 判据在 parseNativeProjection 中）。
  const visible = raw.visible.map(quantizePolyline).filter((p) => p.length >= 2)
  const hidden = raw.hidden.map(quantizePolyline).filter((p) => p.length >= 2)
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
 * @param opts - 序列化选项（含 PMI 图层开关）。
 * @returns 结构化投影结果（svg/viewBox/paths/尺寸/PMI 统计）。
 */
export function projectViewSvg(shape: Shape, view: ViewSpec, opts: ProjectViewOptions = {}): ProjectionSvg {
  const cam = resolveCamera(view) as unknown as Camera
  const raw = projectPolylinesRaw(shape, cam)
  const visiblePaths = polylinesToPaths(raw.visible)
  const hiddenPaths = polylinesToPaths(raw.hidden)
  const margin = opts.margin ?? DEFAULT_VIEW_MARGIN
  const partExtent = extentOfPaths([...visiblePaths, ...hiddenPaths])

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
 * 单视图投影 → SVG 线稿字符串（纯数据，不消费/修改 shape；规则 1 下裸调用不消费输入）。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name projectView
 * @returns SVG 字符串（<svg viewBox="…"> + 可见实线 <path> + 隐藏虚线 <path>）。裸调用 cad.projectView(part0, 'front') 不消费 part0（规则 1），part 仍留在 canvas。
 * @param shape - 目标几何（必须有 BREP 槽；mesh-only 抛 E_BREP_ONLY_INPUT）。type:Shape required:true
 * @param view - 视图规格（同 viewCamera：标准视图名 / iso / 轴对平面 / 方向对象）。type:string|{dir,xAxis?} required:true
 * @param opts.strokeWidth - 可见线宽（stroke-width）。type:number 默认 1
 * @param opts.dash - 隐藏线虚线样式（stroke-dasharray）。type:string 默认 '4,4'
 * @param opts.hiddenOpacity - 隐藏线透明度。type:number 默认 0.6
 * @param opts.margin - viewBox 外扩边距。type:number 默认 1
 * @param opts.width - 输出宽度（缺省 = viewBox 宽度）。type:number
 * @param opts.height - 输出高度（缺省 = viewBox 高度）。type:number
 * @param opts.pmi - PMI 图层：true/缺省自动渲染 shape 上的 PMI 标注（独立 <g> 图层，自动摆放），false 关闭，对象可定制字号/颜色/背面标注/全局块。type:boolean|object 默认 true
 * @example
 * const svg = cad.projectView(part0, 'front')
 * const svg = cad.projectView(part0, 'iso', { strokeWidth: 1, dash: '4,4', hiddenOpacity: 0.6 })
 * const svg = cad.projectView(part0, 'front', { pmi: { fontSize: 9, showHiddenTargets: false } })
 */
export function projectView(shape: Shape, view: ViewSpec, opts?: ProjectViewOptions): string {
  return projectViewSvg(shape, view, opts).svg
}
