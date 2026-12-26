/**
 * api solid-offset — 实体与偏置族（S4 剩余：draftPrism，平台 op engines:['occt']）
 *
 * @platform occt — 本目录 import occt-kernel：`draftPrism`（拔模棱柱）直调 occt 原生
 * （occt-wasm 原生有）。该原生方法**不在** L1 契约 `BrepEngineApi` 里（L1 只有
 * `offset` / `sweepPipeShell` 等，见 brep/engine/primitives.ts）⇒ 平台 op：
 * defineOp 声明 `engines: ['occt']`（D11）。
 *
 * 方案落点：docs/plans/2026-10-07-occt-wasm-op-enablement-plan.md §3.4.4
 * （该族 5 项中 `offsetWire2d` / `buildSolidFromFaces` / `halfSpace` 已由 S3 落地）。
 *
 * 2026-11-16：`pipe`（`BRepOffsetAPI_MakePipe` 裸管线）**已删除** —— 它的定义域
 * （单边/同类型 G1 脊柱）就是 `cad.sweep` 的 `single` 策略，带孔 face 由逐环扫 +
 * `cut` 覆盖，wire→壳 由 L1 截面口径覆盖。`cad.sweepAlong` 同期并入 `cad.sweep`，
 * 内核控制面留在 `cad.sweepRaw`。本文件现在只剩 `draftPrism`。
 *
 * 与既有 op 的边界：
 * - `draftPrism` vs `extrude`：前者带拔模角（上下截面渐变），后者平行拔出；
 * - `draftPrism` vs `draft`：draft 对已有实体面加拔模斜度；draftPrism 是拔模挤出。
 *
 * 角度约定（实测钉住，见 test/api/occt-s4-solid-offset.test.ts）：occt 原生
 * `draftPrism` 的形参名即 `angleRad`（**度**，occt-wasm 原生吃度）——faijs API 现收弧度，边界显式转度后传入
 * 直传度，不做二次换算。
 */

import type { Shape } from '../../shape/types'
import type { BrepHandle } from '../../brep/engine/types'
import { solidToShape } from '../../brep/brep-ops'
import { getBrepApi } from '../../brep/handle-bridge'
import { brepOf, fromBrep } from '../../shape'
import { defineOp } from '../../sdk'
import type { Provenance } from '../../topology/naming/lineage'
import { getOcctKernel } from '../../occt-kernel/occtKernel'
import { toDegrees } from '../../units'
import { FaijsError, faijsError } from '../faijs-error'
import { getCurrentStmt } from '../../runtime-state'
import { roleTableForConstruct } from '../internal/result-roles'

type Vec3 = [number, number, number]

/** 输入 Shape → 内核句柄（无 BREP 槽报错）。判空用 undefined 比较：句柄可为 0。 */
function handleOf(shape: Shape, op: string, which: string): BrepHandle {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) {
    throw new FaijsError(`E_${op.toUpperCase()}_NO_BREP`, `E_${op.toUpperCase()}_NO_BREP: ${op} requires a BREP handle for ${which} (mesh-only shape has none)`, { hint: '该偏置 op 需要 BREP 句柄：改用 cad 建模生成的实体，不要传纯网格形状。' })
  }
  return h
}

// ─────────────────────────────────────────────────────────────────────────────
// draftPrism — 拔模棱柱（带角度挤出）
// ─────────────────────────────────────────────────────────────────────────────

/** BREP 路径：occt 原生 draftPrism（原生接口吃度，API 口径为弧度，边界显式 toDegrees）。 */
function draftPrismBrep(base: Shape, direction: Vec3, angleRad: number): Shape {
  if (!base) {
    throw faijsError('E_DRAFTPRISM_NO_BASE', 'draftPrism requires a planar base (face or wire)', { hint: 'draftPrism 需要平面基底（face 或 wire）：请传入有效的平面形状。' })
  }
  if (
    !Array.isArray(direction) ||
    direction.length !== 3 ||
    direction.some((n) => typeof n !== 'number' || !Number.isFinite(n)) ||
    (direction[0] === 0 && direction[1] === 0 && direction[2] === 0)
  ) {
    throw faijsError('E_DRAFTPRISM_BAD_DIRECTION', 'direction must be a non-zero [dx,dy,dz]', { hint: 'draftPrism 的 direction 必须是非零 [dx, dy, dz]：请传入有效的拉伸方向向量。' })
  }
  if (typeof angleRad !== 'number' || !Number.isFinite(angleRad)) {
    throw faijsError('E_DRAFTPRISM_BAD_ANGLE', 'angleRad must be a finite number (radians)', { hint: 'draftPrism 的 angleRad 必须为有限弧度值：请传入数字角度（弧度制，度用 DEGREE(x)）。' })
  }
  const bh = handleOf(base, 'draftPrism', 'base shape')
  const kernel = getBrepApi()
  const handle = getOcctKernel().draftPrism(
    bh as never, direction[0], direction[1], direction[2], toDegrees(angleRad),
  ) as unknown as BrepHandle
  // P2-3：拔模挤出体每个面都是本次语句新造的（输入是平面基底）→ gen:draftPrism:<i>。
  const origin = String(getCurrentStmt()?.id ?? 'draftPrism')
  const roleTable = roleTableForConstruct(kernel, handle, 'draftPrism', origin)
  return fromBrep(solidToShape(kernel, handle), { solid: handle, roleTable })
}

/**
 * 拔模棱柱：把平面基底（face 或 wire）沿方向挤出，并施加拔模角（上下截面渐变）。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name draftPrism
 * @note 平台 op：仅 occt 引擎（原生 draftPrism，形参即 angleDeg——原生吃**度**，faijs 收弧度，
 *       原生接口吃度，这里 toDegrees 传入）。角度为 0 时等价普通挤出。
 * @returns Shape 拔模挤出体。
 * @param base - 平面基底（face 或闭合 wire）。type:Shape required:true
 * @param direction - 挤出方向 [dx,dy,dz]（非零；长度即挤出距离）。type:Vec3 required:true
 * @param angleRad - 拔模角（弧度）。type:number required:true
 * @example
 * const s = cad.draftPrism(squareFace, [0, 0, 10], DEGREE(5))
 */
export const draftPrism = defineOp({
  name: 'draftPrism',
  paramDims: { direction: 'length', angleRad: 'angle' },
  brep(base: Shape, direction: Vec3, angleRad: number) {
    return draftPrismBrep(base, direction, angleRad)
  },
  engines: ['occt'],
  naming: {
    kind: 'unmodeled',
    reason: 'tapered prism face vocabulary not defined',
  } as Provenance,
})
