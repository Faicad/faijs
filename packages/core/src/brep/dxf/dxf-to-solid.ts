/**
 * DXF → solid via the shared 2D contour + profile + extrude pipeline.
 *
 * Reading uses the unified `dxf.readDXF` document model, contour extraction
 * reuses `dxfDocumentToContours`, and face/extrude/boolean follow
 * `cad.profile` + `cad.extrude` (`extrudeBlueprintsToSolid`). This module only
 * keeps the deprecated legacy options (depth, targetLongSide, layer) and error
 * code mapping.
 */
import type { BrepHandle } from '../engine/types'
import type { BrepEngineApi } from '../engine/primitives'
import { readDXF } from '../../dxf/read'
import { dxfDocumentToContours } from '../../dxf/contours'
import { loopsToBlueprints } from '../../geometry2d/contours'
import { extrudeBlueprintsToSolid } from '../../api/vector-extrude'
import { FaijsError } from '../../api/faijs-error'

/** 缺省长边目标尺寸（mm），与 `svgToSolid` 的 `targetLongSide` 默认值一致。 */
export const DEFAULT_DXF_LONG_SIDE = 20

/** {@link dxfToSolid} 的选项。 */
export interface DxfToSolidOptions {
  /** 拉伸深度（mm）。 */
  depth: number
  /** 长边目标尺寸（mm）；缺省 {@link DEFAULT_DXF_LONG_SIDE}。 */
  targetLongSide?: number
  /** 只取某个图层（缺省 = 全部图层）。 */
  layer?: string
}

/**
 * 把 DXF 文本转成 solid：`dxf.readDXF` → `dxfDocumentToContours` → 按长边缩放一次 →
 * `cad.profile` 同款构面 + `cad.extrude` 同款拉伸 → 融合/居中。
 *
 * @param kernel BREP 内核
 * @param text DXF 文本
 * @param options 深度 / 长边 / 图层
 * @returns 居中后的单一 solid（多轮廓时已融合）
 */
export function dxfToSolid(
  kernel: BrepEngineApi,
  text: string,
  options: DxfToSolidOptions,
): BrepHandle {
  const { depth, targetLongSide = DEFAULT_DXF_LONG_SIDE, layer } = options
  if (depth === 0 || !Number.isFinite(depth)) {
    throw new FaijsError('E_DXF_TO_SOLID_BAD_DEPTH', `[dxfToSolid] depth 必须是非零有限数，收到 ${String(depth)}`, { hint: 'dxfToSolid 的 depth 必须是非零有限数。' })
  }

  let doc: ReturnType<typeof readDXF>
  try {
    doc = readDXF(text)
  } catch (e) {
    const code = e instanceof FaijsError ? e.code : 'PARSE_ERROR'
    const msg = e instanceof Error ? e.message : String(e)
    throw new FaijsError('E_DXF_TO_SOLID_IMPORT_FAILED', `[dxfToSolid] ${code}: ${msg}`, { hint: 'DXF 导入失败：检查文件是否为合法 DXF 且包含闭合轮廓。' })
  }

  let extraction: ReturnType<typeof dxfDocumentToContours>
  try {
    extraction = dxfDocumentToContours(doc, layer !== undefined ? { layer } : {})
  } catch (e) {
    const code = e instanceof FaijsError ? e.code : 'CONTOUR_ERROR'
    const msg = e instanceof Error ? e.message : String(e)
    throw new FaijsError('E_DXF_TO_SOLID_IMPORT_FAILED', `[dxfToSolid] ${code}: ${msg}`, { hint: 'DXF 导入失败：检查文件是否为合法 DXF 且包含闭合轮廓。' })
  }
  if (extraction.loops.length === 0) {
    throw new FaijsError('E_DXF_TO_SOLID_NO_CONTOURS', '[dxfToSolid] DXF 里没有可用的闭合轮廓', { hint: 'DXF 没有可用闭合轮廓：确认图形包含闭合多段线/圆等。' })
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const loop of extraction.loops) {
    if (loop.bbox.minX < minX) minX = loop.bbox.minX
    if (loop.bbox.maxX > maxX) maxX = loop.bbox.maxX
    if (loop.bbox.minY < minY) minY = loop.bbox.minY
    if (loop.bbox.maxY > maxY) maxY = loop.bbox.maxY
  }
  const longSide = Math.max(maxX - minX, maxY - minY)
  const scale = longSide > 1e-9 && targetLongSide > 0 ? targetLongSide / longSide : 1
  const blueprints = loopsToBlueprints(extraction.loops)

  try {
    return extrudeBlueprintsToSolid(kernel, blueprints, {
      depth,
      scale,
      fuse: true,
      centerXY: true,
      alignZBottom: true,
    })
  } catch (e) {
    if (e instanceof FaijsError && e.code === 'E_PROFILE_SELF_INTERSECT') throw e
    const code = e instanceof FaijsError ? e.code : 'EXTRUDE_ERROR'
    const msg = e instanceof Error ? e.message : String(e)
    if (code.startsWith('E_PROFILE_')) {
      throw new FaijsError('E_DXF_TO_SOLID_FACE_FAILED', `[dxfToSolid] ${msg}`, { hint: 'DXF 轮廓无法面化：检查轮廓是否自交或端点不连续。' })
    }
    throw new FaijsError('E_DXF_TO_SOLID_EXTRUDE_FAILED', `[dxfToSolid] ${msg}`, { hint: 'DXF 轮廓无法拉伸为实体：确认轮廓闭合且平面有效。' })
  }
}
