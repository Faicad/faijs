/**
 * generated/sketching.ts — 生成文件，勿手改。
 * 由 packages/core/scripts/gen-l3-surface.ts 依据 api/surface/arg-spec.ts 生成（E5/P14 分片）。
 * sketching 模块：1 个投影符号；另有 52 个 skip 登记。
 * A6（2026-10-06）口径指认：本文件是 brepjs 投影面的**增量**清单；脚本面全集的
 * 权威来源是 generated/script-face.ts + gen-symbol-table 产物
 * lang/symbol-table.generated.ts（cad 脚本面 95 op）。两个清单回答不同问题，
 * 互不为超集——禁止用本文件的名字反推脚本面能力。
 */
import { defineOp } from '../../define-op'
import { withResultRoles } from '../internal/result-roles'
import { makeBaseBoxBrep as __own_makeBaseBoxBrep } from '../brep-operations/primitiveFns'

/**
 * makeBaseBox — core 自有实现（生成文件，禁手改；来源 api/surface/arg-spec.ts）。
 * (xLength: number, yLength: number, zLength: number) -> Shape3D
 * 桥接：defineOp({ brep: withResultRoles('makeBaseBox', __own_makeBaseBoxBrep, 'construct') })——core 直连 occt 引擎，
 * 参数归一在自有实现内部完成（api/brep-operations/）。
 */
export const makeBaseBox = defineOp({
  brep: withResultRoles('makeBaseBox', __own_makeBaseBoxBrep, 'construct'),
  name: 'makeBaseBox', naming: {"kind":"construct","newFaces":{"via":"explicit","vocab":[{"kind":"semantic","name":"top"},{"kind":"semantic","name":"bottom"},{"kind":"semantic","name":"front"},{"kind":"semantic","name":"back"},{"kind":"semantic","name":"left"},{"kind":"semantic","name":"right"}]}}, argNames: ["xLength","yLength","zLength"], paramDims: {},
})
