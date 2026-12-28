/**
 * faijs-extra svgExtrude — SVG 挤出创建库函数（creator 函数，无输入）
 *
 *
 * 实现在唯一 BREP 链上运行，产物经 fromBrep() 构造器创建。
 */

import type { Shape, Vec3 } from '../../shape/types'
import type { AssetResolver } from '../../cad-runtime/ports'
import { } from '../../primitives/parse-svg-size'
import { svgToSolid } from '../../brep/svg/svg-to-solid'
import { solidToShape } from '../../brep/brep-ops'
import { getBrepApi } from '../../brep/handle-bridge'
import { resolveSvgArg } from '../../api/internal/svg-asset-resolver'
import { getActiveExecutionContext, getBackends, withExecutionContext } from '../../runtime-state'
import { placeOnFace } from '../../brep/text/face-place'
import { fromBrep } from '../../shape'
import { defineOp } from '../../sdk'
import type { Provenance } from '../../topology/naming/part-lineage'
import { assertNonZeroNumber } from '../../api/assert'

/**
 * Validate svgExtrude parameters: `svg` is required and `depth` a finite number
 * (may be negative — a negative depth extrudes along -Z, i.e. a "concave" pocket
 * on the chosen face, the same mechanism as a sketch's negative-direction
 * extrusion).
 * @param params - the raw svgExtrude operation parameters.
 */
export function assertSvgExtrudeParams(params: Record<string, unknown>): void {
  if (params.svg === undefined || params.svg === null || params.svg === '') {
    throw new Error(`[extra/svgExtrude] svg is required, got ${JSON.stringify(params.svg)}`)
  }
  assertNonZeroNumber(params.depth, 'svgExtrude.depth')
}

/** BREP 路径：SVG path 解析 → OCCT wire/face → extrude + 贴面 + fromBrep 登记。 */
function svgExtrudeBrep(params: Record<string, unknown>, svgText: string): Shape {
  const kernel = getBrepApi()

  const solidHandle = svgToSolid(kernel, svgText, {
    depth: params.depth as number,
    targetLongSide: (params.targetLongSide as number | undefined) ?? 20,
  })

  // 面上放置（`faceCenter` 给定 = 用户先选了一张面）：居中 → 旋到法向 → 平移到面心，
  // 并沿法向推 `depth/2`（轮廓体厚度居中，不推则一半陷在面里）。与 `text` 共用
  // `placeOnFace`，同一张面、同一段轮廓，两个入口朝向一致。
  if (params.faceCenter !== undefined && params.faceCenter !== null) {
    const faceCenter = params.faceCenter as Vec3
    const faceNormal = (params.faceNormal as Vec3 | undefined) ?? [0, 0, 1]
    const placed = placeOnFace(kernel, solidHandle, faceCenter, faceNormal, (params.depth as number) / 2)
    return fromBrep(solidToShape(kernel, placed), { solid: placed })
  }

  return fromBrep(solidToShape(kernel, solidHandle), { solid: solidHandle })
}

/**
 * 从二维 SVG 轮廓挤出零件（拓扑操作）。
 * @group 创建
 * @inputs 0
 * @async true
 * @qual warn
 * @name svgExtrude
 * @deprecated 已废弃（编辑器兼容创建器，待删除）：请优先改用 `cad.profile` + `cad.extrude`。`../3d_editor` 迁移完即可删除。
 * @note SVG 是外部资产，应优先用资产引用（`cad.asset(key)` 经 CallRefIR）而非整份 XML 内联拷贝。自然尺寸（viewBox）与缩放已显式成参数（mesh/BREP 两条路径都解析 viewBox 并传递 naturalWidth/naturalHeight），尺寸语义不再依赖两套实现各自推导。
 * @returns Shape SVG 挤出几何，生成独立零件。
 * @param params.svg - SVG 内容：资产 key（推荐）或整份 SVG 文本（兼容）。type:string required:true
 * @param params.depth - 挤出深度（mm）；允许负值，负值=沿 -Z 负向拉伸（凹陷口袋，与草图负向拉伸同逻辑）。type:number required:true
 * @param params.targetLongSide - 长边目标尺寸（mm）。type:number 默认 20
 * @param params.faceCenter - 面心（给了就贴在该面上：轮廓中心落此处、厚度朝面外）。type:[x,y,z]
 * @param params.faceNormal - 面外法向（与 faceCenter 配套；缺省 [0,0,1]）。type:[x,y,z]
 * @note faceCenter 只有 BREP 实现：mesh 几何上传 faceCenter 会显式报错（不静默忽略）。不给 faceCenter 时保持历史行为（XY 居中、Y 底部对齐原点）。
 * @example
 * const s = cad.svgExtrude({ svg: 'logo.svg', depth: 5, targetLongSide: 20 })
 * @example
 * const s = cad.svgExtrude({ svg: 'logo.svg', depth: 5, targetLongSide: 20, faceCenter: [0, 0, 15], faceNormal: [0, 0, 1] })
  */
export const svgExtrude = defineOp({
  brep: async (params: Record<string, unknown>) => {
    // P1-4：await 后的构几何续体回到进入本 op 时的执行上下文（fromBrep / 命名登记）。
    const entryCtx = getActiveExecutionContext()
    const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())
    assertSvgExtrudeParams(params)
    const svgText = await (resolveSvgArg(params.svg, { assets: getBackends().assets as AssetResolver | undefined }))
    return inEntryCtx(() => svgExtrudeBrep(params, svgText))
  },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [] } } as Provenance,
  deprecated: 'deprecated: editor-only compatibility creator (3d_editor); prefer cad.profile + cad.extrude.',

  paramDims: { depth: 'length', targetLongSide: 'length', faceCenter: 'length', faceNormal: 'plain' },
})
