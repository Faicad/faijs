/**
 * api align — 包围盒对齐：把一个已建成的件沿轴平移到指定坐标。
 *
 * 语义一句话：**不建造、不改形，只做一次刚体平移**；平移量由「包围盒某条边或中线
 * 现在在哪」与「你要它在哪」之差决定。
 *
 * ```js
 * cad.alignTo(shape, { x: ['min', 0], y: ['center', 50], z: ['max', 100] })
 * ```
 *
 * - 键只能是 `x`/`y`/`z`，值 `[anchor, target]`，两者都必填（不存在"省略取默认"的读法）。
 * - 未出现的轴不动；多轴一次算完，合成**一个**位移向量、一次平移。
 * - 输入 shape 不变，返回新 shape。
 *
 * 实现：读包围盒（BREP 走内核 `getBoundingBox`，纯网格走三角缓冲，见
 * `brep/shape-bbox.ts`）→ 算 `delta` → 走 L1 平移。因此**不吃引擎**：两条链路同一套
 * 逻辑，`engines` 不声明（与 `shell` 同口径）。
 *
 * naming：刚体平移不改面集 ⇒ `kernel` + `byAdjacency`。
 */

import type { Shape } from '../../shape/types'
import type { BrepHandle } from '../../brep/engine/types'
import type { AlignAnchor } from '../../anchor'
export type { AlignAnchor } from '../../anchor'
import { solidToShape } from '../../brep/brep-ops'
import { getBrepApi } from '../../brep/handle-bridge'
import { shapeBoundingBox } from '../../brep/shape-bbox'
import { applyTransform } from '../../shape/rigid-transform'
import { brepOf, fromBrep, hasBrep, inputRoleTable } from '../../shape'
import { defineOp } from '../../sdk'
import type { Provenance } from '../../topology/naming/lineage'
import type { RoleTable } from '../../topology/naming/types'
import type { HashEvolution } from '../../topology/evolution-types'
import { identityHashEvolution, translateWithHashEvolution } from '../../brep/face-evolution'
import { hasNativeHistory } from '../../brep/engine/native-history'
import { propagateAllOrigins } from '../../topology/naming/roles'
import { asStmtId } from '../../identity'
import { getCurrentStmt } from '../../runtime-state'
import { translationAffine } from '../pmi/affine'
import { registerPmiTransform } from '../pmi/registry'
import { FaijsError, faijsError } from '../faijs-error'

/** 对齐的目标轴。 */
export type AlignAxis = 'x' | 'y' | 'z'

/**
 * 单轴计划：`[锚点, 目标坐标]`。
 * 锚点取包围盒在该轴的 `min` / `center` / `max`，目标坐标是它要落到的值（mm）。
 */
export type AlignAxisSpec = readonly [AlignAnchor, number]

/** 对齐计划：每轴一项，未出现的轴不动。 */
export interface AlignPlan {
  x?: AlignAxisSpec
  y?: AlignAxisSpec
  z?: AlignAxisSpec
}

const AXES: readonly AlignAxis[] = ['x', 'y', 'z']
const ANCHORS: readonly AlignAnchor[] = ['min', 'center', 'max']
const IDENTITY3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]

/** 取某轴包围盒的锚点值。 */
function anchorValue(
  bbox: { min: readonly [number, number, number]; max: readonly [number, number, number] },
  axis: AlignAxis,
  anchor: AlignAnchor,
): number {
  const i = axis === 'x' ? 0 : axis === 'y' ? 1 : 2
  const lo = bbox.min[i]!
  const hi = bbox.max[i]!
  if (anchor === 'min') return lo
  if (anchor === 'max') return hi
  return (lo + hi) / 2
}

/** 校验并展开计划，返回逐轴位移量（未给的轴为 0）。 */
function planDelta(shape: Shape, plan: AlignPlan): [number, number, number] {
  if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new FaijsError('E_ALIGNTO_BAD_SPEC',
      'E_ALIGNTO_BAD_SPEC: alignTo(shape, plan) — plan must be an object like ' +
        `{ z: ['min', 0] }. Got ${JSON.stringify(plan)}.`,
    { hint: 'alignTo 的 plan 必须形如 { z: ["min", 0] }：每个轴传 [anchor, target]，anchor 为 min/center/max。' })
  }
  const keys = Object.keys(plan)
  const unknown = keys.filter((k) => !(AXES as readonly string[]).includes(k))
  if (unknown.length > 0) {
    throw new FaijsError('E_ALIGNTO_BAD_AXIS',
      `E_ALIGNTO_BAD_AXIS: unknown axis ${unknown.map((k) => `\`${k}\``).join(', ')} — ` +
        'alignTo accepts only x / y / z.',
    { hint: 'alignTo 的轴名必须是 x/y/z；检查 plan 的键名拼写。' })
  }
  if (keys.length === 0) {
    throw faijsError('E_ALIGNTO_EMPTY', 'alignTo got an empty plan — give at least one axis ({ z: [\'min\', 0] }).', { hint: 'alignTo 的 plan 不能为空：至少给一个轴的对齐目标，例如 { z: ["min", 0] }。' })
  }
  const bbox = shapeBoundingBox(shape)
  const delta: [number, number, number] = [0, 0, 0]
  for (const axis of AXES) {
    const spec = plan[axis]
    if (spec === undefined) continue
    if (!Array.isArray(spec) || spec.length !== 2) {
      throw new FaijsError('E_ALIGNTO_BAD_SPEC',
        `E_ALIGNTO_BAD_SPEC: \`${axis}\` must be [anchor, target] — e.g. ['min', 0]. ` +
          `Got ${JSON.stringify(spec)}.`,
      { hint: 'alignTo 的 plan 必须形如 { z: ["min", 0] }：每个轴传 [anchor, target]，anchor 为 min/center/max。' })
    }
    const [anchor, target] = spec as readonly [unknown, unknown]
    if (typeof anchor !== 'string' || !(ANCHORS as readonly string[]).includes(anchor)) {
      throw new FaijsError('E_ALIGNTO_BAD_ANCHOR',
        `E_ALIGNTO_BAD_ANCHOR: \`${axis}\` anchor must be 'min' | 'center' | 'max'. ` +
          `Got ${JSON.stringify(anchor)}.`,
      { hint: 'alignTo 的 anchor 只能是 "min" | "center" | "max"。' })
    }
    if (typeof target !== 'number' || !Number.isFinite(target)) {
      throw new FaijsError('E_ALIGNTO_BAD_TARGET',
        `E_ALIGNTO_BAD_TARGET: \`${axis}\` target must be a finite number (mm). ` +
          `Got ${JSON.stringify(target)}.`,
      { hint: 'alignTo 的 target 必须是有限毫米数。' })
    }
    const i = axis === 'x' ? 0 : axis === 'y' ? 1 : 2
    delta[i] = target - anchorValue(bbox, axis, anchor as AlignAnchor)
  }
  return delta
}

/**
 * BREP 路径：刚体平移 + 面演化推进（P2-3）。
 *
 * 与 `translate` 同一口径：occt 有 `translateWithHistory` 走权威面映射，
 * 其余引擎走 L1 裸平移 + `identityHashEvolution`（刚体平移保面序）。沿演化对
 * 输入表做 `propagateAllOrigins`——语义 role（top/left/…）1:1 保留，不重命名为 gen。
 */
function translateBrep(shape: Shape, delta: [number, number, number]): Shape {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) throw faijsError('E_ALIGNTO_NO_INPUT', 'alignTo requires a shape', { hint: 'alignTo 需要传入有效形状作为对齐输入。' })
  const kernel = getBrepApi()
  let handle: BrepHandle
  let evolution: HashEvolution
  if (hasNativeHistory('translateWithHistory')) {
    const r = translateWithHashEvolution(kernel, h, delta)
    handle = r.result
    evolution = r.evolution
  } else {
    handle = kernel.translate(h, delta[0], delta[1], delta[2]) as unknown as BrepHandle
    evolution = identityHashEvolution(kernel, h, handle)
  }
  const inputTable = inputRoleTable(shape) as RoleTable | undefined
  const roleTable = inputTable && inputTable.size > 0 ? propagateAllOrigins(inputTable, evolution) : undefined
  return fromBrep(solidToShape(kernel, handle), { solid: handle, roleTable })
}

/** 网格路径：三角载荷上的刚体平移（`shape/rigid-transform.ts`，纯数据）。 */
function translateMesh(shape: Shape, delta: [number, number, number]): Shape {
  const moved = applyTransform(shape, [0, 0, 0, 1], [0, 0, 0], delta, IDENTITY3)
  return { ...shape, ...moved } as Shape
}

/**
 * 把形状沿轴平移，使其包围盒的指定锚点落到目标坐标。
 * @group 变换
 * @inputs 1
 * @async false
 * @qual ok
 * @name alignTo
 * @note 输入的原形状**不会被改动**——返回新形状。
 *       多轴一次算完，只施加一次平移（不产生中间形状、不重复推导拓扑命名）。
 * @returns Shape 对齐后的形状。
 * @param shape - 被对齐的形状。type:Shape required:true
 * @param plan - 对齐计划：`{ x?: [anchor, target], y?: ..., z?: ... }`，锚点取包围盒 `min|center|max`，两者都必填。type:object required:true
 * @example
 * // 居中放在原点
 * const centered = cad.alignTo(part0, { x: ['center', 0], y: ['center', 0], z: ['center', 0] })
 * // 底面贴 z=0、XY 居中（最常见的"摆到台面上"）
 * const onTable = cad.alignTo(part0, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })
 * // 只动一个轴：让右端面落到 x=100
 * const moved = cad.alignTo(part0, { x: ['max', 100] })
 */
export const alignTo = defineOp({
  name: 'alignTo',
  brep(input: Shape, plan: AlignPlan) {
    if (!input) throw faijsError('E_ALIGNTO_NO_INPUT', 'alignTo requires an input shape', { hint: 'alignTo 需要传入有效形状作为对齐输入。' })
    const delta = planDelta(input, plan)
    const out = hasBrep(input)
      ? translateBrep(input, delta)
      : translateMesh(input, delta)
    // PMI 注记的裸世界坐标要跟着走。`pmiRemap` 只拿得到 params、算不出 bbox，
    // 所以在这里（位移已算出）直接登记，落到与 `translate` 同一条链上。
    const stmt = getCurrentStmt()
    if (stmt !== undefined) registerPmiTransform(asStmtId(stmt.id), translationAffine(delta))
    return out
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,
  // 每轴是 `[anchor, target]` 元组：只有 target 是长度，anchor 是 `'min'|'center'|'max'`
  // 字面量。`DimSpec` 没有元组 kind，这里只能按参数名粗声明为 length——量纲检查看到
  // 的是数组而非数字，因此不会误判；声明存在即满足「新 op 必须声明量纲」的门禁。
  paramDims: { x: 'length', y: 'length', z: 'length' },
})