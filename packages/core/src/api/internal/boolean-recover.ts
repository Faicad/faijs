/**
 * boolean-recover — 布尔体检命中后的确定性恢复：compound 拆 solid 成员重算
 *
 * ## 为什么是「拆 compound」
 *
 * 真实件实测（discs.stl 逆向盘，夹具 `test/boolean/fixtures/discs_union_order_blade.fai.js`）：
 * `nb = union(union(plate,rim),hub)` 是**只含一个 solid 的 compound**（OCCT BOP 产物
 * 常带这层壳）。把它当操作数再 fuse 叶片时，OCCT 在compound→solid 的拓扑层级上
 * 稳定翻车（−208.35 反转壳 / 0 空壳）；而**取出内层 solid 再融合**则完全正常：
 *
 * | 表达式 | 结果 |
 * |---|---|
 * | `union(nb, blade6)` | −208.35（坏） |
 * | `union(iterShapes(nb)[0], blade6)` | **195.1762**（对） |
 * | `boolean([inner],[blade6],'unite')` | **195.1762**（对，原生路径同样好） |
 *
 * 所以恢复策略是确定性的：**把 compound/compsolid 输入替换成其 solid 成员**后
 * 原样重算一次。不引入随机扰动、不改用户几何、不放大容差。
 *
 * ## 边界（如实记录）
 *
 * - 只拆 `shapeType ∈ {compound, compsolid}`；纯 solid 不动 ⇒ 对普通布尔零影响，
 *   也保证递归有界（拆完再拆没得可拆）。
 * - 拆出来的成员是**新句柄**（`kernel.getSubShapes`），经 `fromBrep` 登记后由
 *   GC 生命周期接管（与 `cad.iterShapes` 同一机制）。
 * - **代价**：成员面的血缘（roleTable/naming）断掉 ⇒ 恢复产物的面命名为 nameless。
 *   已发 `W_BOOLEAN_RECOVERED_EXPLODED` notice，不静默降级。
 * - 恢复结果必须**再过一次体检**才算成功（防「恢复了但仍是坏壳」）；仍败则由
 *   调用方抛 `E_BOOLEAN_SUSPECT`。
 */

import type { Shape } from '../../shape/types'
import type { BrepHandle } from '../../brep/engine/types'
import { brepOf, fromBrep } from '../../shape'
import { solidToShape } from '../../brep/brep-ops'
import { getBrepApi } from '../../brep/handle-bridge'
import { reportRuntimeNotice } from '../../runtime-state'
import { guardBooleanReport, type BooleanGuardKind } from './boolean-guard'

/** 可拆的容器类型（只有它们带「壳」）。 */
const CONTAINER_TYPES = new Set(['compound', 'compsolid'])

/**
 * 把 inputs 里的 compound/compsolid 替换成其 solid 成员；其余原样保留。
 *
 * @param inputs - 布尔的输入 Shape 列表。
 * @returns 替换后的列表，以及是否真的发生了替换（`changed=false` ⇒ 调用方不必重算）。
 */
export function explodeCompoundSolids(inputs: Shape[]): { shapes: Shape[]; changed: boolean } {
  const kernel = getBrepApi()
  const out: Shape[] = []
  let changed = false
  for (const s of inputs) {
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) {
      out.push(s)
      continue
    }
    let type = ''
    try {
      type = String(kernel.shapeType(h)).toLowerCase()
    } catch {
      // 引擎无 shapeType：不拆（不猜）。
    }
    if (!CONTAINER_TYPES.has(type)) {
      out.push(s)
      continue
    }
    let subs: BrepHandle[]
    try {
      subs = kernel.getSubShapes(h, 'solid')
    } catch {
      subs = []
    }
    if (subs.length === 0) {
      out.push(s)
      continue
    }
    changed = true
    for (const sub of subs) {
      out.push(fromBrep(solidToShape(kernel, sub), { solid: sub }))
    }
  }
  return { shapes: out, changed }
}

/**
 * 体检命中后的恢复重算：拆 compound → 交回 `rerun` 原样重算 → 复检。
 *
 * @param inputs - 原始输入（Shape）。
 * @param kind - 内核算子口径（体检用）。
 * @param rerun - 重算回调：拿到（可能已被拆解的）输入列表，返回一个新结果 Shape。
 * @returns 复检通过的结果；无可拆 / 复检仍败 ⇒ `undefined`（调用方据此抛 E_BOOLEAN_SUSPECT）。
 */
export function recoverWithExplodedSolids(
  inputs: Shape[],
  kind: BooleanGuardKind,
  rerun: (shapes: Shape[]) => Shape,
): Shape | undefined {
  const kernel = getBrepApi()
  const { shapes, changed } = explodeCompoundSolids(inputs)
  if (!changed) return undefined

  reportRuntimeNotice(
    '[faijs] boolean: 首次结果未过体积/包围盒体检，已把 compound 输入拆成 solid 成员重算' +
    '（恢复产物的面命名退化为 nameless，血缘不可追）',
    { code: 'W_BOOLEAN_RECOVERED_EXPLODED', op: `boolean/${kind}` },
  )

  const recovered = rerun(shapes)

  // 复算结果必须再过一次体检——恢复本身也可能是坏壳（实测 blade9 就是）。
  const handles: BrepHandle[] = []
  for (const s of shapes) {
    const h = brepOf(s) as BrepHandle | undefined
    if (h !== undefined) handles.push(h)
  }
  const rh = brepOf(recovered) as BrepHandle | undefined
  // 量不全就不背书：缺句柄/缺结果句柄时返回 undefined，由调用方抛显式错。
  // （旧行为是直接返回 recovered——恰好会在「恢复了但仍是坏壳」时放行。）
  // 这里仍以体积/包围盒复检为准；内核 isValid 的最终判定交给调用方出口的
  // finalizeBooleanHealth/assertBooleanGuard（invalid ⇒ E_BOOLEAN_INVALID_SHAPE），
  // 避免把「恢复后有实体但 isValid=false」误当成可继续尝试 fuseAll 的场景。
  if (handles.length !== shapes.length || rh === undefined) return undefined
  const report = guardBooleanReport(kernel, kind, handles, rh)
  if (report.ok) return recovered
  return undefined
}
