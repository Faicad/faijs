/**
 * api thicken — 加厚：把面（或壳）沿法向偏置成等厚实体（手写平台 op，Phase 4 → G5 core 直连）
 *
 * @platform occt — 实现走 occt-wasm 原生 `thicken`（BRepOffsetAPI_MakeThickSolid；
 * engine-method-map 里 `thicken` 为 occt-only）⇒ 平台 op：defineOp 声明
 * `engines: ['occt']`（D11）。
 *
 * core-decouple G5：旧 `thicken`（brepjs modifierFns，thickenWithHistory）
 * 替换为 occt-wasm 原生直连，产物经 `fromBrep` 收养（替代 l3-bridge adoptEntity）。
 */

import type { Shape } from '../shape/types'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import { getOcctBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { solidToShape } from '../brep/brep-ops'
import { getOcctKernel } from '../occt-kernel/occtKernel'
import { HASH_UPPER_BOUND, decodeEvolution, getFaceHashes } from '../brep/face-evolution'
import type { BrepHandle, BrepEvolutionData } from '../brep/engine/types'
import { FaijsError, faijsError } from './faijs-error'
import { getCurrentStmt } from '../runtime-state'
import { roleTableForConstruct } from './internal/result-roles'

/**
 * 加厚：把面（或壳）沿法向偏置成等厚实体。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name thicken
 * @note 平台 op：仅 occt 引擎（BRepOffset）。输入为面/壳 Shape（如 cad.profile 产物）；
 *       正厚度沿法向、负厚度反向。非 occt 引擎执行前报错；brep_mock 不拦截。
 * @returns Shape 加厚后的实体。
 * @param input - 面/壳几何（cad.profile 产物等）。type:Shape required:true
 * @param thickness - 厚度（mm，≠0；正沿法向，负反向）。type:number required:true
 * @example
 * const face = cad.profile({ contours: [{ segments: [
 *   { kind: 'line', x1: -10, y1: -10, x2: 10, y2: -10 },
 *   { kind: 'line', x1: 10, y1: -10, x2: 10, y2: 10 },
 *   { kind: 'line', x1: 10, y1: 10, x2: -10, y2: 10 },
 *   { kind: 'line', x1: -10, y1: 10, x2: -10, y2: -10 },
 * ] }] })
 * const solid = cad.thicken(face, 2)
 */
export const thicken = defineOp({
  name: 'thicken',
  brep(input: Shape, thickness: number) {
    if (!input) throw faijsError('E_THICKEN_NO_SHAPE', 'thicken requires a face/shell shape', { hint: 'thicken 需要面或壳形状：请传入面/壳形状作为输入。' })
    if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness === 0) {
      throw faijsError('E_THICKEN_BAD_THICKNESS', 'thicken.thickness must be a non-zero number', { hint: 'thicken.thickness 必须为非零有限数：请传入非零厚度（mm）。' })
    }
    const kernel = getOcctBrepApi()
    const handle = brepOf(input) as BrepHandle | undefined
    if (handle === undefined) throw new FaijsError("E_THICKEN_NO_BREP", '[thicken] input is not BREP', { hint: 'thicken 输入必须是 BREP 面/实体形状。' })
    // C5 实现面接入：occt 提供 thickenWithHistory ⇒ 用权威面演化，不用无历史 thicken。
    // thicken 是 occt-only 平台 op（engines:['occt']），brepkit 在执行前已被拒绝，
    // 因此不存在「有裸方法却因无 history 而报错」的回退分支。
    const inputHashes = getFaceHashes(kernel, handle)
    // wasm EvolutionData.result 是 ShapeHandle 品牌；与 topologyFns.ts 同款，
    // 在来源处一次性 cast 为引擎中立槽型（运行时同构，句柄不跨引擎）。
    const evo = getOcctKernel().thickenWithHistory(
      handle as never,
      thickness,
      1e-6,
      inputHashes,
      HASH_UPPER_BOUND,
    ) as unknown as BrepEvolutionData
    const result = evo.result
    const faceEvolution = decodeEvolution(kernel, evo, handle, result)
    // P2-3：加厚体每个面都是本次语句新造的（输入是面/壳，无可继承面血统）→ gen:thicken:<i>。
    const origin = String(getCurrentStmt()?.id ?? 'thicken')
    const roleTable = roleTableForConstruct(kernel, result, 'thicken', origin)
    return fromBrep(solidToShape(kernel, result), { solid: result, faceEvolution, roleTable }) as Shape
  },
  engines: ['occt'],
  naming: { kind: 'unmodeled', reason: 'thickened-body face vocabulary not defined' } as Provenance,

  paramDims: { thickness: 'length' },
})
