/**
 * api/boolean-diagnose — 只读内存布尔诊断（I-07）
 *
 * 对两个 Shape 做双向布尔差并在内存中给出体积/面积/薄片比/residualBbox/
 * 源容差摘要与启发式 suspectCause；输入形状不消费、不导出 STEP、不改判定。
 * 与 step-compare 共享 diagnoseBooleanDirections，不复制判定逻辑。
 *
 * @platform occt — imports OcctKernel typing and casts getBrepApi() to it.
 *
 * @group 查询
 * @inputs 3
 * @async false
 * @qual ok
 * @name booleanDiagnose
 * @returns object 布尔诊断 `{ volumeA, volumeB, aMinusB, bMinusA, grade, sourceTolerance, withinTolerance, perturbation? }`。
 * @param shapeA - 参照形状。type:Shape required:true
 * @param shapeB - 对比形状。type:Shape required:true
 * @param options - 可选 `{ booleanVolumeTolerance?, booleanSliverFactor?, booleanPerturbation? }`。type:object required:false
 * @note 输入形状的句柄不被释放；诊断结果仅作解释，不改变 equivalent 判定。
 * @example
 * const d = cad.booleanDiagnose(a, b)
 * console.log(d.aMinusB.volume, d.aMinusB.suspectCause)
 */
import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { brepOf } from '../shape'
import { getBrepApi } from '../brep/handle-bridge'
import type { OcctKernel, ShapeHandle } from '../occt-kernel/occtKernel'
import {
  diagnoseBooleanDirections,
  type BooleanDiagnoseOptions,
  type BooleanDiagnoseResult,
} from '../step/step-compare'
import { faijsError } from './faijs-error'

export type { BooleanDiagnoseOptions, BooleanDiagnoseResult }

/**
 * Run an in-memory boolean diagnosis on two BREP shapes.
 * @param shapeA - reference shape.
 * @param shapeB - candidate shape.
 * @param options - tolerance / sliver / perturbation options.
 * @returns diagnosis result; inputs remain usable afterwards.
 */
export function booleanDiagnose(
  shapeA: Shape,
  shapeB: Shape,
  options: BooleanDiagnoseOptions = {},
): BooleanDiagnoseResult {
  const ha = brepOf(shapeA) as BrepHandle | undefined
  const hb = brepOf(shapeB) as BrepHandle | undefined
  if (ha === undefined || hb === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'booleanDiagnose requires BREP handles on both shapes', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  const kernel = getBrepApi() as unknown as OcctKernel
  return diagnoseBooleanDirections(
    kernel,
    ha as unknown as ShapeHandle,
    hb as unknown as ShapeHandle,
    options,
  )
}