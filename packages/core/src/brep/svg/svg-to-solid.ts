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
import { getSolidBoundingBox } from '../brep-utils'
import { parseSvgNaturalSize } from '../../primitives/parse-svg-size'
import {
  extractSvgPaths,
  extractGroupTransform,
  computeBBox,
  computeSignedArea,
} from '../../primitives/svg/svg-path'
import { classifyNested } from '../../geometry2d/nesting'
import type { Curve2dObj } from '../../geometry2d/curve2d'
import { curveEnd, curveStart } from '../../geometry2d/contours'
import {
  applyAffineToCurves,
  parseSvgPathToCurves,
  svgTransformToCurveAffine,
} from '../../geometry2d/svg-to-curves'
import { Blueprint } from '../../geometry2d/blueprint'
import { assembleWire } from '../../geometry2d/bridge/lift-on-plane'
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
 * 将 SVG 字符串转换为 OCCT 3D solid（face → extrude → fuse）。
 *
 * 流程：
 * 1. 提取所有 SVG 元素的 path `d`
 * 2. 解析每条 path → wires
 * 3. 分类外轮廓/孔洞
 * 4. makeFace(outer) → addHolesInFace(holes) → extrude
 * 5. fuse 所有 solid
 * 6. 缩放 + 居中
 *
 * @param kernel OCCT 内核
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

  // 1. 提取所有 path d
  const pathDs = extractSvgPaths(svgString)
  if (pathDs.length === 0) {
    throw new FaijsError('E_SVG_TO_SOLID_NO_PATHS', '[svgToSolid] No path elements found in SVG', { hint: 'SVG 中没有 <path> 元素：确认 SVG 含路径几何。' })
  }

  // 2. 解析每条 path → wires
  const allSubpaths: ClosedSubpath[] = []
  for (const d of pathDs) {
    const subpaths = parseSVGPathToWires(kernel, d)
    allSubpaths.push(...subpaths)
  }

  if (allSubpaths.length === 0) {
    throw new FaijsError('E_SVG_TO_SOLID_NO_CLOSED_SUBPATHS', '[svgToSolid] No closed subpaths generated from SVG paths', { hint: 'SVG 路径没有生成闭合子路径：给路径补 Z 闭合，或改用闭合形状。' })
  }

  // 2.5. 应用 <g transform> 变换（如果有）：纯 2D 仿射（非均匀缩放圆/弧→精确椭圆）
  const groupTransform = extractGroupTransform(svgString)
  if (groupTransform) {
    const affine = svgTransformToCurveAffine(groupTransform)
    for (const sp of allSubpaths) {
      const newCurves = applyAffineToCurves(sp.curves, affine)
      if (newCurves.length === 0) continue
      const newWire = assembleWire(kernel, 'XY', new Blueprint(newCurves))
      kernel.release(sp.wire)
      sp.wire = newWire
      sp.curves = newCurves
      const pts = verticesFromCurves(newCurves)
      sp.points = pts
      const areaPts = !sp.closed && pts.length >= 2 ? [...pts, pts[0]!] : pts
      sp.bbox = computeBBox(areaPts)
      sp.signedArea = computeSignedArea(areaPts)
    }
  }

  // 3. 分类外轮廓/孔洞
  const groups = classifyHoles(allSubpaths)

  // 4. 计算缩放比例（与 mesh 路径 geo.scale(scale, scale, 1) 语义一致：XY 缩放，Z 不变）
  const { naturalWidth, naturalHeight } = parseSvgNaturalSize(svgString)
  let scale = 1
  if (naturalWidth > 0 && naturalHeight > 0) {
    const longSide = Math.max(naturalWidth, naturalHeight)
    scale = longSide > 0 ? targetLongSide / longSide : 1
  }

  // 5. 对每个分组：makeFace → addHolesInFace → 缩放 face → extrude
  //    缩放在 extrude 之前应用（仅 XY），确保 depth 不被缩放
  const solids: BrepHandle[] = []
  for (const group of groups) {
    try {
      let face = kernel.makeFace(group.outer)
      if (group.holes.length > 0) {
        const newFace = kernel.addHolesInFace(face, group.holes)
        kernel.release(face)
        face = newFace
      }
      // 缩放 face（XY 平面），depth 不受影响
      // face 在 Z=0 平面，kernel.scale 是均匀缩放但 Z=0*scale=0 不变
      if (scale !== 1) {
        const scaledFace = kernel.scale(face, { x: 0, y: 0, z: 0 }, scale)
        kernel.release(face)
        face = scaledFace
      }
      const solid = kernel.extrude(face, 0, 0, depth)
      kernel.release(face)
      solids.push(solid)
    } catch {
      // makeFace/extrude 失败 → 跳过此轮廓
    }
  }

  // 释放所有 wire（face/solid 已共享 TShape）
  for (const sp of allSubpaths) {
    try { kernel.release(sp.wire) } catch { /* 已释放 */ }
  }

  if (solids.length === 0) {
    throw new FaijsError('E_SVG_TO_SOLID_NO_SOLIDS', '[svgToSolid] No solids generated from SVG', { hint: 'SVG 没有生成实体：确认路径闭合且拉伸方向/深度有效。' })
  }

  // 6. Fuse 所有 solid —— 一次 `fuseAll`，不再链式逐对
  //
  // 【2026-12-14 实测（logo111.svg，8 个轮廓：主体带 8 洞 + 7 个 rect）】
  //   链式 fuse 逐个：最后一次 fuse 单独 157 s（累计 166 s；另一次跑 232 s）——已融合的
  //   复杂体再与邻接体做 BOP，退化到近切触求解，且耗时随次数非线性膨胀；
  //   `fuseAll(8)` 一次下发同一个 BOP：5.5 s（含建面共 8.3 s）。
  //   保留链式为回落：`fuseAll` 抛错时（引擎实现差异）退回逐对，不因优化丢功能。
  let result: BrepHandle
  if (solids.length === 1) {
    result = solids[0]
  } else {
    try {
      result = kernel.fuseAll(solids)
      for (const s of solids) {
        try { kernel.release(s) } catch { /* fuseAll 可能已消费 */ }
      }
    } catch {
      result = solids[0]
      for (let i = 1; i < solids.length; i++) {
        const prev = result
        result = kernel.fuse(prev, solids[i])
        kernel.release(prev)
        kernel.release(solids[i])
      }
    }
  }

  // 6.5. unifySameDomain —— 合并 fuse 留下的共面碎面
  //
  // 【为什么必须做，实测 2026-12-14（logo111.svg，8 轮廓）】
  //   · 平移一步：不合并 147 s → 合并后 70 ms（同一形状、同一次进程）；整条 svgToSolid
  //     166 s → ~4 s（热）。
  //   · 体积：共面碎面被重复计入，未合并比合并后偏大约 4.8%
  //     （探针同口径、均未加 <g transform>：30496.79 → 29102.70）。
  // 只合并同一平面上的相邻 face，不改几何形状，故对产出实体无副作用。
  try {
    const unified = (kernel as unknown as import('../engine/primitives').OcctBrepEngineApi).unifySameDomain(result)
    kernel.release(result)
    result = unified
  } catch {
    // 引擎不支持 unify（或该形状 unify 失败）→ 保留未合并结果，几何仍正确
  }

  // 7. 居中：XY 居中到原点，Z 底部对齐到 0
  const bb = getSolidBoundingBox(kernel, result)
  const cx = (bb.min[0] + bb.max[0]) / 2
  const cy = (bb.min[1] + bb.max[1]) / 2
  const cz = bb.min[2]
  const centered = kernel.translate(result, -cx, -cy, -cz)
  kernel.release(result)

  return centered
}
