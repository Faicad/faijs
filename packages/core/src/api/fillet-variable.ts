/**
 * api fillet-variable — 变半径圆角：单边起止半径（手写中立 op，Phase 5）
 *
 * 中立 op：L1 `filletVariable(solid, edge, startRadius, endRadius)` 在 occt 与
 * brepkit 两侧均有真实现（engine-method-map 实测 `dialect`）⇒ 走 `getOcctBrepApi()`
 * （D12），不声明 kernel（中立 op：实现只经 L1 契约面）。
 *
 * 这是 faijs 简化形态（单边 + 起止半径）；旧版的 per-edge 回调形态
 * （`variableFillet`）维持 skip（状态化回调不可静态建模）。
 * 选边口径与 `fillet` 一致（EdgeTopoRef，faces 两面 role 线路）。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getOcctBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { defineOp } from '../sdk'
import type { EdgeTopoRef } from '../topology/naming'
import { resolveTopoRef, TopoRefError } from '../topology/naming'
import type { TopoKey } from '../topology/journal/types'
import type { Provenance } from '../topology/naming/part-lineage'
import { buildEdgeResolutionContext } from './topo-resolve'
import { resolveSelectorToEdgeRefs } from './selectors-to-refs'
import { faijsError } from './faijs-error'
import type { EntityRef } from '../topology/entity/types'
import { isEntityRef } from '../topology/entity/ref'

/** 单边选择：EntityRef、EdgeTopoRef（UI 拾取产物）或 CadQuery 边选择器字符串（AI 生成）。 */
export type FilletVariableEdge = EntityRef | EdgeTopoRef | TopoKey | string

/** BREP 路径：解析边引用 → L1 filletVariable → 收养。 */
function filletVariableBrep(input: Shape, edge: FilletVariableEdge, startRadius: number, endRadius: number): Shape {
  let edgeRef: EdgeTopoRef | TopoKey | undefined
  if (typeof edge === 'string') {
    // 选择器字符串 → 解析；单边参数多命中 → 抛错（R3：不静默取第一个）。
    const refs = resolveSelectorToEdgeRefs(input, edge)
    if (refs.length === 0) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `filletVariable: selector "${edge}" matched no edge`)
    }
    if (refs.length > 1) {
      throw new TopoRefError(
        'E_TOPO_NOT_FOUND',
        'edge',
        `filletVariable: selector "${edge}" matched ${refs.length} edges; filletVariable takes exactly one edge`,
      )
    }
    edgeRef = refs[0]
  } else if (isEntityRef(edge)) {
    // EntityRef 分支在下方拿到 kernel/solid 后直接按 ordinal 取边句柄。
  } else {
    edgeRef = edge
  }
  if (!isEntityRef(edge) && (!edgeRef || (edgeRef as { kind?: unknown }).kind !== 'edge')) {
    throw faijsError('E_FILLETVAR_BAD_EDGE_REF', 'edge must be an EntityRef, an EdgeTopoRef (as consumed by cad.fillet) or a selector string', { hint: 'filletVariable 的 edge 必须是 EntityRef、EdgeRef 或选择器字符串。' })
  }
  for (const r of [startRadius, endRadius]) {
    if (typeof r !== 'number' || !Number.isFinite(r) || r <= 0) {
      throw faijsError('E_FILLETVAR_BAD_RADIUS', 'startRadius / endRadius must be positive numbers', { hint: '可变半径倒角的 startRadius / endRadius 必须为正有限数：请传入大于 0 的半径。' })
    }
  }
  const kernel = getOcctBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw faijsError('E_FILLETVAR_NO_BREP', 'filletVariable input is not BREP', { hint: '可变半径倒角需要 BREP 实体作为输入：请传入 BREP 实体或带 BREP 句柄的形状。' })
  let targetEdge: BrepHandle
  if (isEntityRef(edge)) {
    const handles = kernel.getSubShapes(solid, 'edge')
    const h = edge.kind === 'edge' && edge.shape === input ? handles[edge.ordinal] : undefined
    if (h === undefined) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', 'filletVariable: EntityRef does not match an edge on input shape')
    }
    targetEdge = h
  } else {
    const ctx = buildEdgeResolutionContext(kernel, input as object)
    if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', 'filletVariable: input has no BREP naming context')
    const r = resolveTopoRef(edgeRef!, ctx)
    if (r.handle === undefined) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', 'filletVariable: edge resolved without handle')
    }
    targetEdge = r.handle as BrepHandle
  }

  const result = kernel.filletVariable(solid, targetEdge, startRadius, endRadius)
  return fromBrep(solidToShape(kernel, result), { solid: result })
}

/**
 * 变半径圆角：对单条边施加从起点到终点的线性变半径圆角。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name filletVariable
 * @deprecated 已废弃（OCCT-only 兼容 op）：smlib 不支持变半径圆角；请改用 `cad.fillet` 等半径，或 `occt` 命名空间的变半径圆角。
 * @note 仅 OCCT/BREP 可用，不参与双引擎对拍。`r1 == r2` 时与 cad.fillet 等半径
 *       结果等价。旧版的 per-edge 回调变半径（variableFillet）不上脚本面。
 *       仅 BREP 可用。
 * @returns Shape 变半径圆角后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param edge - 目标边：EntityRef（如 `cad.edges(shape).nth(0)`）、兼容的 EdgeTopoRef 或 CadQuery 边选择器字符串（多边命中抛错）。type:EntityRef|TopoKey|EdgeTopoRef|string required:true
 * @param r1 - 起点半径（mm，>0）。type:number required:true
 * @param r2 - 终点半径（mm，>0）。type:number required:true
 * @example
 * const v = cad.filletVariable(part0, partEdges[0], 1, 4)
 * // AI 生成可写 CadQuery 边选择器字符串
 * const v2 = cad.filletVariable(part0, "|Z", 1, 4)
 */
export const filletVariable = defineOp({
  brep(input: Shape, edge: FilletVariableEdge, r1: number, r2: number) {
    return filletVariableBrep(input, edge, r1, r2)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,
  kernel: 'occt',
  deprecated:
    'filletVariable is OCCT-only (smlib does not support it); use cad.fillet with a uniform radius, or the occt namespace for variable-radius fillets.',
  paramDims: { r1: 'length', r2: 'length' },
})
