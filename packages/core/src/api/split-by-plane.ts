/**
 * api splitByPlane — 平面二分：把 solid 沿无限平面切成两半（手写中立 op，Phase 6.1）
 *
 * 中立 op：L1 `splitByPlane(shape, point, normal)` 在 occt 与 brepkit 两侧均有
 * 真实现（occt-kernel/occt-primitives.ts / brepkit-kernel/brepkitKernel.ts）⇒
 * 走 `getBrepApi()`（D12），不声明 engines（实现只经 L1 契约面）。
 *
 * 产物形态（设计原则 5）：两半不是数组，是具名 `outputs: ['positive','negative']`
 * ——法向正侧 = positive（L1 契约 §3.7 口径，occt 适配器按质心投影分类）。
 * 先例：occt 适配器的 splitByPlane 直接返回 `{positive, negative}`。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import { normalizePlaneInput } from './internal/option-normalize'
import { faijsError } from './faijs-error'
import { getCurrentStmt } from '../runtime-state'
import { stampResultRolesFromShapes } from './internal/result-roles'

type Vec3 = [number, number, number]

/** `cad.splitByPlane` 参数。 */
export interface SplitByPlaneParams {
  /** 平面上一点（mm）。 */
  point: Vec3
  /** 平面法向（不必单位化；其正侧为 `positive`）。 */
  normal: Vec3
}

const SPLIT_BY_PLANE_HINT = 'cad.splitByPlane(part0, { point: [0, 0, 5], normal: [0, 0, 1] })'

/** 元组 → BrepVec3 对象（GOTCHA：L1 向量形参是 {x,y,z} 对象，元组会被读成零向量）。 */
function toVec3(v: Vec3): BrepVec3 {
  // 非有限数由 op 入口的 finite 守门先拦（`E_ARGS_NOT_FINITE`，带路径）；这里是
  // 直接调用实现（绕过 defineOp）时的兜底，语义与守门一致，不另造错误码。
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number')) {
    throw faijsError('E_SPLIT_BY_PLANE_BAD_VEC', 'point/normal must be [x, y, z] — write { point: [0, 0, 5], normal: [0, 0, 1] }', { hint: 'splitByPlane 的 point/normal 必须是 [x, y, z]：请写成 { point: [0, 0, 5], normal: [0, 0, 1] } 这类形式。' })
  }
  if (v.some((n) => !Number.isFinite(n))) {
    throw faijsError('E_ARGS_NOT_FINITE', `point/normal contains a non-finite number (${v.join(', ')}); pass three finite numbers, e.g. { point: [0, 0, 5], normal: [0, 0, 1] }`, { hint: '实参中出现 NaN 或 Infinity：检查除法、缺失参数或未初始化变量，所有数值必须有限。' })
  }
  return { x: v[0], y: v[1], z: v[2] }
}

/** BREP 路径：L1 splitByPlane → 两半各自收养。 */
function splitByPlaneBrep(input: Shape, params: SplitByPlaneParams): Record<string, Shape> {
  // Runtime alias: CadQuery-style `{ origin, normal }` (also `direction` for normal).
  const plane = normalizePlaneInput(params, 'splitByPlane', SPLIT_BY_PLANE_HINT)
  const kernel = getBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw faijsError('E_SPLIT_BY_PLANE_NO_BREP', 'splitByPlane input is not BREP', { hint: 'splitByPlane 需要带 BREP 实体的形状：请传入 BREP 实体，而不是纯网格或空值。' })
  const halves = kernel.splitByPlane(solid, toVec3(plane.point), toVec3(plane.normal))
  // P2-3：两半各自继承输入 survivors 的原语义 role（按几何对账），剖切新面挂
  // gen:splitByPlane:<i>。两半各自带自己的表（对象键），由执行器登记到成员名。
  const outStmt = String(getCurrentStmt()?.id ?? 'splitByPlane')
  return {
    positive: fromBrep(solidToShape(kernel, halves.positive), {
      solid: halves.positive,
      roleTable: stampResultRolesFromShapes('splitByPlane', [input], halves.positive, outStmt),
    }),
    negative: fromBrep(solidToShape(kernel, halves.negative), {
      solid: halves.negative,
      roleTable: stampResultRolesFromShapes('splitByPlane', [input], halves.negative, outStmt),
    }),
  }
}

/**
 * 沿无限平面把实体切成两半，返回法向正/负两半（具名产物）。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name splitByPlane
 * @note 中立 op：L1 splitByPlane 两引擎同实现。产物是具名两半
 *       `{ positive, negative }`（不是数组）；法向正侧 = positive。
 * @returns 具名产物 positive/negative。
 * @param input - 目标实体。type:Shape required:true
 * @param params.point - 平面上一点 [x,y,z]（mm）。type:Vec3 required:true
 * @param params.normal - 平面法向 [x,y,z]。type:Vec3 required:true
 * @example
 * const { positive, negative } = cad.splitByPlane(part0, { point: [0,0,5], normal: [0,0,1] })
 */
export const splitByPlane = defineOp({
  outputs: ['positive', 'negative'],
  paramDims: { 'params.point': 'length', 'params.normal': 'length' },
  brep(input: Shape, params: SplitByPlaneParams) {
    return splitByPlaneBrep(input, params)
  },
  naming: { kind: 'subdivide' } as Provenance,
})
