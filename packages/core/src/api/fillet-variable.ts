/**
 * api fillet-variable — 变半径圆角：单边起止半径（手写中立 op，Phase 5）
 *
 * 中立 op：L1 `filletVariable(solid, edge, startRadius, endRadius)` 在 occt 与
 * brepkit 两侧均有真实现（engine-method-map 实测 `dialect`）⇒ 走 `getOcctBrepApi()`
 * （D12），不声明 kernel（中立 op：实现只经 L1 契约面）。
 *
 * 这是 faijs 简化形态（单边 + 起止半径）；旧版的 per-edge 回调形态
 * （`variableFillet`）维持 skip（状态化回调不可静态建模）。
 * 选边口径与 `fillet` 一致（EntityRef / Selection，或两面 sharedEdge 线路）。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getOcctBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { defineOp } from '../sdk'
import { faijsError } from './faijs-error'
import type { EntityInput } from './internal/resolve-entity-inputs'
import { resolveEntityInput, resolveEntityInputToHandles } from './internal/resolve-entity-inputs'
import { topoError } from '../topology/entity/errors'

/** 单边选择：EntityRef、Selection、边选择器字符串或递归数组。 */
export type FilletVariableEdge = EntityInput

/** BREP 路径：解析边引用 → L1 filletVariable → 收养。 */
function filletVariableBrep(input: Shape, edge: FilletVariableEdge, startRadius: number, endRadius: number): Shape {
  for (const r of [startRadius, endRadius]) {
    if (typeof r !== 'number' || !Number.isFinite(r) || r <= 0) {
      throw faijsError('E_FILLETVAR_BAD_RADIUS', 'startRadius / endRadius must be positive numbers', { hint: '可变半径倒角的 startRadius / endRadius 必须为正有限数：请传入大于 0 的半径。' })
    }
  }
  const kernel = getOcctBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw faijsError('E_FILLETVAR_NO_BREP', 'filletVariable input is not BREP', { hint: '可变半径倒角需要 BREP 实体作为输入：请传入 BREP 实体或带 BREP 句柄的形状。' })
  const refs = resolveEntityInput(edge, {
    name: 'filletVariable.edge',
    kind: 'edge',
    targetShape: input,
    allowEmpty: false,
  })
  if (refs.length !== 1) {
    throw topoError(
      'E_SELECTION_NOT_UNIQUE',
      `filletVariable.edge: expected exactly one edge, got ${refs.length}`,
      'pass a single edge EntityRef or a selector matching exactly one edge',
    )
  }
  const handles = resolveEntityInputToHandles(edge, {
    name: 'filletVariable.edge',
    kind: 'edge',
    targetShape: input,
    allowEmpty: false,
  }, kernel)
  const targetEdge = handles[0]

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
 * @param edge - 目标边：边选择器字符串（如 `'>Z'`）或 EntityRef（如 `cad.edges(shape, '>Z and |X').unique()`）（多边命中抛错）。type:EntityInput required:true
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
  kernel: 'occt',
  deprecated:
    'filletVariable is OCCT-only (smlib does not support it); use cad.fillet with a uniform radius, or the occt namespace for variable-radius fillets.',
  paramDims: { r1: 'length', r2: 'length' },
})
