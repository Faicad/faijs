/**
 * view-parts — 多零件多视图**数值**投影（工程图取数的最小单源）
 *
 * 端内（Android/iOS/鸿蒙）工程图一次取四视图的数据源。语义逐条对齐服务端
 * `../ai-gateway/faijs-server/src/execute/project-sheet.ts`，但只产数值折线：
 *   - 容器（CompoundShape）递归展开到成员零件；按**引用**去重（成员同时是容器 child
 *     时不重复投影）；
 *   - 同视图下各零件折线直接拼接（相机 origin 恒 [0,0,0]，2D 坐标 = 世界点在相机
 *     xAxis/yAxis 分量，天然同坐标系）；
 *   - viewBox = 各零件 bbox 并集 + **一次** margin（不累加）；
 *   - 展开后无可投影零件 → 抛错；某零件投影失败 → 整体抛错（不跳过、不降级）。
 *
 * 与 `projectViewPolylines` 共用同一采样/量化层，故端内折线与 `projectViewSvg`
 * 的 d 串逐值相等（4dp）。无 SVG、无 PMI、无 `d` 串解析。
 */

import type { Shape } from '../../shape/types'
import { isCompoundLike, type CompoundShape } from '../../shape'
import type { ViewSpec } from './view-camera'
import {
  projectViewPolylines,
  DEFAULT_VIEW_MARGIN,
  type ProjectionPolylines,
  type ProjectViewPolylinesOptions,
} from './view-projection'
import type { Point2d, BBox2 } from './outline/types'
import { FaijsError } from '../faijs-error'

/** 投影输入：真几何 Shape 或 compound 容器（`isCompoundLike` 结构判定，与宿主 wire 同构）。 */
export type ShapeLike = Shape | CompoundShape

/** 多零件单视图的成品（工程图一格的线上形态，与 gateway `ProjectionViewData` 同构）。 */
export interface ProjectionPartView {
  /** 视图标签（字符串视图名原样；方向对象拼 'x,y[,z]' —— 与 gateway `viewLabel` 同口径）。 */
  readonly view: string
  /** 'minX minY w h'（各零件 bbox 并集外扩一次 margin）。 */
  readonly viewBox: string
  /** 线稿包围盒 `[minX, minY, maxX, maxY]`（不含 margin）。 */
  readonly bbox: BBox2
  /** 可见边折线（各零件拼接；点为 4dp 量化 [x,y]）。 */
  readonly visible: Point2d[][]
  /** 隐藏边折线（同口径）。 */
  readonly hidden: Point2d[][]
}

/** `projectPartsPolylines` 的参数选项。 */
export type ProjectPartsPolylinesOptions = ProjectViewPolylinesOptions

/**
 * 容器展开：递归拆到成员零件，按引用去重。
 *
 * `makeCompound([a, b, a])` 存的是成员引用，"全部终端"里天然同时有成员与组壳——
 * 不去重会把每个成员重画一遍。引用相等 = 同一零件，几何必然重合，去重不改图纸内容。
 * 展开后为空返回空数组，由调用方如实报错。
 */
function projectableParts(parts: readonly ShapeLike[]): Shape[] {
  const out: Shape[] = []
  const seen = new Set<Shape>()
  const walk = (shape: ShapeLike): void => {
    if (isCompoundLike(shape)) {
      for (const child of shape.children) walk(child)
      return
    }
    if (seen.has(shape)) return
    seen.add(shape)
    out.push(shape)
  }
  for (const part of parts) walk(part)
  return out
}

/** 视图名：字符串原样；方向对象拼 'x,y[,z]'（与 gateway viewLabel / 宿主 viewLabelOf 同口径）。 */
function viewLabelOf(view: ViewSpec): string {
  return typeof view === 'string' ? view : view.dir.join(',')
}

/** 两个包围盒的并集。 */
function unionBBox(a: BBox2, b: BBox2): BBox2 {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ]
}

/**
 * 多零件多视图投影（工程图取数的最小单源）。返回顺序与 `views` 一一对应。
 *
 * **无回退**：展开后无可投影零件 → 抛错；某零件投影失败 → 整体抛错。
 * @returns 与 views 一一对应的数值视图数据。
 * @param parts - 待投影零件列表（可含 compound 容器，递归展开 + 引用去重）。
 * @param views - 视图规格列表（标准视图名 / iso / 方向对象）。
 * @param opts - viewBox 留白选项（缺省 margin=1）。
 */
function vbNum(v: number): string {
  const q = Number(v.toFixed(4))
  return String(q === 0 ? 0 : q)
}

/**
 * Project an assembly of parts into per-part polylines.
 * @param parts - assembly parts to project.
 * @param views - view specifications.
 * @param opts - projection options.
 * @returns combined projection result.
 */
export function projectPartsPolylines(
  parts: readonly ShapeLike[],
  views: readonly ViewSpec[],
  opts: ProjectPartsPolylinesOptions = {},
): ProjectionPartView[] {
  const terminalParts = projectableParts(parts)
  if (terminalParts.length === 0) {
    throw new FaijsError("E_VIEW_NO_PROJECTABLE_PART", '[faijs/view-parts] projectPartsPolylines: no projectable part (compound expanded to empty)', { hint: '没有可投影零件（compound 展开为空）：确认输入非空且含实体/面。' })
  }
  const margin = opts.margin ?? DEFAULT_VIEW_MARGIN

  return views.map((view) => {
    const visible: Point2d[][] = []
    const hidden: Point2d[][] = []
    let bbox: BBox2 | undefined
    // 任一零件投影失败（mesh-only / 空投影）→ 整体抛错，不跳过、不降级。
    for (const part of terminalParts) {
      const p: ProjectionPolylines = projectViewPolylines(part, view, { margin })
      visible.push(...p.visible)
      hidden.push(...p.hidden)
      bbox = bbox === undefined ? p.bbox : unionBBox(bbox, p.bbox)
    }
    // 有零件但没有线（理论上 projectViewPolylines 已抛 E_PROJECTION_EMPTY_VIEW）——防御性兜底。
    if (bbox === undefined) {
      throw new FaijsError("E_VIEW_NO_PROJECTION_RESULT", '[faijs/view-parts] projectPartsPolylines: no projection result for view', { hint: '该视图没有投影结果：检查视图方向与几何位置（对象可能在视野外），或换方向重试。' })
    }
    const width = bbox[2] - bbox[0] + 2 * margin
    const height = bbox[3] - bbox[1] + 2 * margin
    return {
      view: viewLabelOf(view),
      viewBox: `${vbNum(bbox[0] - margin)} ${vbNum(bbox[1] - margin)} ${vbNum(width)} ${vbNum(height)}`,
      bbox,
      visible,
      hidden,
    }
  })
}
