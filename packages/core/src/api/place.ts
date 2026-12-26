/**
 * api place — 平台刚性放置 op（H11 / 方案 §4.3）
 *
 *
 * 一个刚体变换：先绕局部原点按 `rotation`（四元数）旋转，再平移 `position`
 * （= FreeCAD `Placement` 的 T(P)∘R(Q)）。不接受 pivot——FCStd 语义就是绕局部原点。
 *
 * 路径：
 * - brep 路径：`applyTransformBrep(kernel, solid, quat, [0,0,0], position)`
 *   （复用 api/compound 装配求解已标定的代码，矩阵约定见 §4.3 必做标定）。
 * - mesh 路径：`applyTransform`（与 brep 路径同数学：p' = R·(p−0) + 0 + t）。
 *   四元数→row-major 3×3 用手动 Hamilton 公式（与 THREE / FreeCAD gp_Quaternion
 *   同约定），不引入 three 依赖。
 *
 * 变换不改变拓扑，面 ordinal 不变——roleTable 恒等传播（与 transform.ts 同）。
 */

import type { Shape } from '../shape/types'
import { getBrepApi } from '../brep/handle-bridge'
import { fromBrep, brepOf, inputRoleTable, planeNormalOf } from '../shape'
import { solidToShape, applyTransformBrep } from '../brep/brep-ops'
import { identityEvolution, identityHashEvolution } from '../brep/face-evolution'
import { propagateAllOrigins } from '../topology/naming/roles'
import type { RoleTable } from '../topology/naming/types'
import type { Provenance } from '../topology/naming/lineage'
import { defineOp } from '../sdk'
import type { BrepHandle } from '../brep/engine/types'
import { Mat4, Quat } from '../math3d'
import { rotateHintQuat } from './internal/plane-normal-hint'
import { FaijsError } from './faijs-error'
/** brep 路径：刚体变换实体 + 恒等面演化 + 恒等 roleTable 传播 + 三角化 + fromBrep 登记。 */
function placeBrep(input: Shape, rotation: [number, number, number, number], position: [number, number, number]): Shape {
  const kernel = getBrepApi()
  const inputSolid = brepOf(input) as BrepHandle | undefined
  if (inputSolid === undefined) throw new FaijsError("E_PLACE_NO_BREP", '[api/place] input is not BREP', { hint: 'place 输入必须是 BREP 形状（cad 建模产物）。' })

  const resultSolid = applyTransformBrep(kernel, inputSolid, rotation, [0, 0, 0], position)

  const inputTable = inputRoleTable(input) as RoleTable | undefined
  let roleTable: RoleTable | undefined
  if (inputTable && inputTable.size > 0) {
    roleTable = propagateAllOrigins(inputTable, identityHashEvolution(kernel, inputSolid, resultSolid))
  }

  const inHint = planeNormalOf(input)
  const planeNormal = inHint ? rotateHintQuat(inHint, rotation) : undefined

  return fromBrep(solidToShape(kernel, resultSolid), {
    solid: resultSolid,
    faceEvolution: identityEvolution(kernel, resultSolid),
    roleTable,
    ...(planeNormal ? { planeNormal } : {}),
  })
}

/**
 * 刚性放置几何体：旋转（四元数，绕局部原点）后平移。两者皆可缺省 = 恒等。
 * @group 变换
 * @inputs 1
 * @async false
 * @qual ok
 * @name place
 * @returns Shape 放置后的几何（持 OCCT 句柄，可继续变换/导出）。
 * @param input - 目标几何。type:Shape required:true
 * @param params.rotation - 旋转四元数 [x,y,z,w]（Hamilton，绕局部原点）。type:[number,number,number,number]
 * @param params.position - 平移向量 [x,y,z]（mm）。type:[number,number,number]
 * @example
 * const p = cad.place(part0, { rotation: [0, 0, Math.sin(Math.PI/4), Math.cos(Math.PI/4)], position: [10, 0, 0] })
 */
export const place = defineOp({
  name: 'place',
  brep: (input: Shape, params: Record<string, unknown>) => {
    if (!input) throw new FaijsError("E_PLACE_NO_INPUT", '[api/place] no input geometry', { hint: 'place 缺少输入几何：传入要摆放的形状。' })
    const rotation = (params.rotation as [number, number, number, number]) ?? [0, 0, 0, 1]
    const position = (params.position as [number, number, number]) ?? [0, 0, 0]
    return placeBrep(input, rotation, position)
  },
  schema: { position: 'vec3?', rotation: 'quat?' },
  naming: { kind: 'identity' } as Provenance,

  pmiRemap: (p) => {
    const r = (p.rotation as [number, number, number, number]) ?? [0, 0, 0, 1]
    const t = (p.position as [number, number, number]) ?? [0, 0, 0]
    const m = new Mat4().makeRotationFromQuaternion(new Quat(r[0], r[1], r[2], r[3]))
    const e = m.elements
    // Mat4 列主序 → PMI 3×4 行主序
    return [e[0], e[4], e[8], t[0], e[1], e[5], e[9], t[1], e[2], e[6], e[10], t[2]]
  },
  paramDims: { position: 'length', rotation: 'plain' },
})
