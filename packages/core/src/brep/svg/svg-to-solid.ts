/**
 * SVG → OCCT wire/face/solid 转换
 *
 * 适配自 brepjs `src/io/svgImportFns.ts`，保留核心算法和命名。
 * 与 brepjs 的差异：
 * - brepjs 不处理孔洞 → 本项目用 kernel.addHolesInFace 处理外轮廓+内孔
 * - brepjs 仅解析 <path> → 本项目额外转换 <rect>/<circle>/<ellipse>/<line>/<polyline>/<polygon>
 *
 * 与 text-to-solid.ts 的差异：
 * - text 的 glyph 互不嵌套，各自 makeFace→extrude→fuse
 * - SVG 路径常有外轮廓+内孔，需 addHolesInFace 挖孔后再 extrude
 *
 * SVG path 命令 → Curve2dObj 映射（2026-10-17 起 geometry2d 迁移完成）：
 * - M (moveTo) → 开始新子路径
 * - L/H/V → makeLine2d
 * - C/S/Q/T → makeBezier2d（S/T 反射控制点；Q/T 经 quadToCubic 转三次）
 * - A (arc) → sagitta 中点 → makeArc2dThreePoints（算法与 brepjs createStandardArc 一致）
 * - Z (closePath) → 闭合线段
 * wire 组装统一经 geometry2d 桥 assembleWire（'XY' 平面）——与 sketch/profile/DXF
 * 同一管线；本文件不再直接调用内核建边原语（face/extrude/fuse 仍在内核层）。
 */

import type { BrepHandle } from '../engine/types'
import type { BrepEngineApi } from '../engine/primitives'
import { parseSvgNaturalSize } from '../../primitives/parse-svg-size'
import {
  extractSvgPaths,
  computeBBox,
  computeSignedArea,
} from '../../primitives/svg/svg-path'
import { classifyNested } from '../../geometry2d/nesting'
import type { Curve2dObj } from '../../geometry2d/curve2d'
import { curveEnd, curveStart, loopsToBlueprints } from '../../geometry2d/contours'
import {
  extractSvgContours,
  parseSvgPathToCurves,
} from '../../geometry2d/svg-to-curves'
import { Blueprint } from '../../geometry2d/blueprint'
import { assembleWire } from '../../geometry2d/bridge/lift-on-plane'
import { extrudeBlueprintsToSolid } from '../../api/vector-extrude'
import { FaijsError } from '../../api/faijs-error'

export { parseSvgNaturalSize }

// 兼容导出：语法层共享实现（extractSvgPaths 等的历史入口仍在 brep 面可用）
export { extractSvgPaths }

// ─── 类型定义 ───

/** 3D 点（OCCT Vec3 格式） */
interface Pt { x: number; y: number; z: number }

/** 闭合子路径信息（用于孔洞检测） */
interface ClosedSubpath {
  /** 顶点列表（XY 平面，Z=0） */
  points: Pt[]
  /** 包围盒 */
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
  /** 有符号面积（Shoelace，正=CCW，负=CW） */
  signedArea: number
  /** 对应的 OCCT wire */
  wire: BrepHandle
  /** Exact pure-2D curves (Y-up) backing this subpath. */
  curves: Curve2dObj[]
  /** Whether the subpath was explicitly/implicitly closed by the parser. */
  closed: boolean
}

// ─── SVG path → pure 2D curves → OCCT wires ───

function verticesFromCurves(curves: Curve2dObj[]): Pt[] {
  if (curves.length === 0) return []
  const first = curveStart(curves[0]!)
  const pts: Pt[] = [{ x: first[0], y: first[1], z: 0 }]
  for (const c of curves) {
    const e = curveEnd(c)
    pts.push({ x: e[0], y: e[1], z: 0 })
  }
  return pts
}

/**
 * 解析 SVG path `d` 字符串，构建 OCCT wire 列表。
 *
 * 每个 M...Z 闭合段（或 M...M 隐式闭合段）对应一个 wire。
 * 未闭合的段（无 Z，后接 M 或结束）也会生成 wire（但标记为未闭合）。
 * 路径语法解析与曲线构造复用纯 2D 层 `parseSvgPathToCurves`（与 DXF 轮廓层同一条链）。
 *
 * @param kernel OCCT 内核
 * @param pathD SVG path `d` 属性字符串
 * @returns 闭合子路径列表（含 wire + 几何信息）
 */
export function parseSVGPathToWires(
  kernel: BrepEngineApi,
  pathD: string,
): ClosedSubpath[] {
  const subpaths: ClosedSubpath[] = []
  for (const sp of parseSvgPathToCurves(pathD)) {
    const curves = sp.curves
    if (curves.length === 0) continue
    const points = verticesFromCurves(curves)
    let areaPts = points
    if (!sp.closed && points.length >= 2) areaPts = [...points, points[0]!]
    try {
      const wire = assembleWire(kernel, 'XY', new Blueprint(curves))
      if (areaPts.length >= 3) {
        subpaths.push({
          points,
          bbox: computeBBox(areaPts),
          signedArea: computeSignedArea(areaPts),
          wire,
          curves,
          closed: sp.closed,
        })
      } else {
        subpaths.push({
          points,
          bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
          signedArea: 0,
          wire,
          curves,
          closed: sp.closed,
        })
      }
    } catch {
      // Blueprint 组线失败 → 丢弃该子路径（曲线未落成 edge，无需 release）
    }
  }
  return subpaths
}

// ─── 孔洞分类 ───
// 几何工具（computeBBox/computeSignedArea/pointInPolygon/polygonCentroid/bboxContains）
// 与嵌套分组算法共享 primitives/svg/svg-path.ts 的 classifyNested 实现，
// 本文件仅组装 wire 句柄（岛/孔中孔的多层嵌套语义已内置于 classifyNested）。

interface ContourGroup {
  /** 外轮廓 wire */
  outer: BrepHandle
  /** 孔洞 wire 列表 */
  holes: BrepHandle[]
}

/**
 * 将闭合子路径分类为外轮廓 + 孔洞的分组（复用共享 classifyNested，支持多层嵌套岛）。
 *
 * @param subpaths - the closed subpaths to classify.
 * @returns the contour groups of outer wires and their hole wires.
 */
export function classifyHoles(subpaths: ClosedSubpath[]): ContourGroup[] {
  const groups = classifyNested(subpaths)
  return groups.map((g) => ({
    outer: subpaths[g.outerIdx].wire,
    holes: g.holes.map((h) => subpaths[h].wire),
  }))
}

// ─── SVG → Solid ───

/**
 * 将 SVG 字符串转换为 BREP solid：`extractSvgContours` → 2D 轮廓层 →
 * 共享 `cad.profile` 同款构面 + `cad.extrude` 同款拉伸 → 融合/居中。
 *
 * 保留旧选项（depth、targetLongSide）与旧错误码（E_SVG_TO_SOLID_*）。
 * @param kernel BREP 内核
 * @param svgString SVG 字符串
 * @param options 配置选项
 * @returns BrepHandle（合并后的 solid）
 */
export function svgToSolid(
  kernel: BrepEngineApi,
  svgString: string,
  options: {
    depth: number
    targetLongSide?: number
  },
): BrepHandle {
  const { depth, targetLongSide = 20 } = options
  if (extractSvgPaths(svgString).length === 0) {
    throw new FaijsError('E_SVG_TO_SOLID_NO_PATHS', '[svgToSolid] No path elements found in SVG', { hint: 'SVG 中没有 <path> 元素：确认 SVG 含路径几何。' })
  }
  const contours = extractSvgContours(svgString)
  if (contours.loops.length === 0) {
    throw new FaijsError('E_SVG_TO_SOLID_NO_CLOSED_SUBPATHS', '[svgToSolid] No closed subpaths generated from SVG paths', { hint: 'SVG 路径没有生成闭合子路径：给路径补 Z 闭合，或改用闭合形状。' })
  }
  const { naturalWidth, naturalHeight } = parseSvgNaturalSize(svgString)
  // Preserve legacy scaling: only SVGs with a natural width/height are scaled
  // to targetLongSide; unitless SVGs keep drawing units (scale = 1), matching
  // the previous implementation pinned by arc/volume tests.
  const longSide = naturalWidth > 0 && naturalHeight > 0 ? Math.max(naturalWidth, naturalHeight) : 0
  const scale = longSide > 1e-9 && targetLongSide > 0 ? targetLongSide / longSide : 1
  const blueprints = loopsToBlueprints(contours.loops)
  try {
    return extrudeBlueprintsToSolid(kernel, blueprints, {
      depth,
      scale,
      fuse: true,
      unifySameDomain: true,
      centerXY: true,
      alignZBottom: true,
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new FaijsError('E_SVG_TO_SOLID_NO_SOLIDS', `[svgToSolid] No solids generated from SVG: ${msg}`, { hint: 'SVG 没有生成实体：确认路径闭合且拉伸方向/深度有效。' })
  }
}
