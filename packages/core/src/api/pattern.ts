/**
 * api pattern — linearPattern（手写覆盖生成投影，Phase 3: L3 `replica[k]` 角色表）
 *
 * 生成投影是 brep-only compatOp，不带角色表；本文件手写 defineOp，BREP 路径
 * 用质心聚类把结果面按份数 k 分组、回投影到输入面角色，产出 `replica[k]/<inner>`。
 *
 * 机制（无内核历史，纯几何推理）：pattern 的每份副本都是输入的精确平移，副本面
 * 几何相同但质心不同。结果面沿 pattern 方向投影得到份数坐标 t，四舍五入到 spacing
 * 倍数即得 k；再按「面内坐标」（centroid − t·dir）匹配输入面对应面，回投其 inner role。
 */

import type { Shape, Vec3 } from '../shape/types'
import { solidToShape } from '../brep/brep-ops'
import { getCurrentStmt, keepHidden } from '../runtime-state'
import { getBrepApi } from '../brep/handle-bridge'
import { fuseAllInGroups } from '../brep/fuse-groups'
import { fromBrep, brepOf } from '../shape'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import type { BrepHandle } from '../brep/engine/types'
import { buildReplicaRoleTable, type ReplicaTransform } from './internal/replica-role-table'
import { attachJournal, attachNoTracking } from './internal/topo-tracking'
import { buildPatternJournalFromSlots } from './internal/native-journal'
import { resolveOpOrigin } from '../topology/journal/origin-context'
import { assertSlotIsNotOptionsObject } from './assert'
import { FaijsError, faijsError } from './faijs-error'

/** `linearPattern` 的位置参数契约（F4 守卫与错误提示共用）。 */
const LINEAR_SIGNATURE = 'linearPattern(shape, direction, count, spacing)'
const LINEAR_EXAMPLE = 'cad.linearPattern(part0, [1, 0, 0], 3, 20)'
const LINEAR_KEYS = ['shape', 'input', 'direction', 'count', 'spacing'] as const

/**
 * 位置参数形态 + count 值域守卫（方案 2026-12-14 F4/F9）。
 *
 * 与 `circularPattern` 同一条口径：选项对象写进第 2 槽（direction）时报
 * `E_ARGS_POSITIONAL` 并给规范签名；count 不是正整数时报 `E_PATTERN_INVALID_COUNT`。
 */
function assertLinearArgs(direction: unknown, count: unknown): void {
  assertSlotIsNotOptionsObject(
    'linearPattern', 'direction', 2, direction, LINEAR_KEYS, LINEAR_SIGNATURE, LINEAR_EXAMPLE,
  )
  if (!Number.isInteger(count) || (count as number) < 1) {
    throw faijsError(
      'E_PATTERN_INVALID_COUNT',
      `[api/linearPattern] count must be a positive integer, got ${String(count)}`,
      { hint: `规范签名：${LINEAR_SIGNATURE}；正确写法：${LINEAR_EXAMPLE}`, docsRef: '#linearpattern' },
    )
  }
}

/** 归一化向量（零向量 → [0,0,1] 兜底）。 */
function norm(v: Vec3): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2])
  if (len < 1e-9) return [0, 0, 1]
  return [v[0] / len, v[1] / len, v[2] / len]
}

/** BREP 路径：沿 direction 复制 count 份，质心聚类回投输入面角色。 */
function linearPatternBrep(input: Shape, direction: Vec3, count: number, spacing: number): Shape {
  const kernel = getBrepApi()
  const inputSolid = brepOf(input) as BrepHandle | undefined
  if (inputSolid === undefined) throw new FaijsError("E_PATTERN_NO_BREP", '[api/pattern] input is not BREP', { hint: 'pattern 需要 BREP 输入形状；不要对纯网格 shape 调用 pattern。' })

  // Phase 1.6：origin = 本次语句 StmtId。
  const outStmt = String(getCurrentStmt()?.id ?? '')

  // 取 count 份副本。Phase 2：BrepEngineApi.linearPattern 契约统一返回 BrepHandle[]
  // （两内核原生都返回 compound，由适配器拆成数组）——不再有「单句柄 fused」形态。
  const dir = norm(direction)
  const raw = kernel.linearPattern(inputSolid, { x: dir[0], y: dir[1], z: dir[2] }, spacing, count)

  // 分组分层归并（与 circularPattern 同因同源：大 count 一次 fuseAll 会耗尽 wasm
  // 内存，见 docs/bugs/2026-12-22-circular-pattern-fuseall-oom.md）。
  let resultSolid: BrepHandle
  let journal
  try {
    resultSolid = fuseAllInGroups(kernel, raw)
    journal = buildPatternJournalFromSlots({
      kernel,
      input,
      inputSolid,
      slots: raw,
      outputSolid: resultSolid,
      origin: resolveOpOrigin(undefined, undefined),
      opKind: 'linearPattern',
    })
  } finally {
    for (const c of raw) kernel.release(c)
  }

  // 第 k 份副本是输入沿 dir 平移 k*spacing：质心反投回输入坐标系（T_k⁻¹）。
  const replicas: ReplicaTransform[] = []
  for (let k = 0; k < count; k++) {
    const off = k * spacing
    replicas.push({
      label: `replica[${k}]`,
      inverse: (c) => ({ x: c.x - off * dir[0], y: c.y - off * dir[1], z: c.z - off * dir[2] }),
    })
  }
  const roleTable = buildReplicaRoleTable(kernel, input, resultSolid, replicas, outStmt)

  const out = fromBrep(solidToShape(kernel, resultSolid), { solid: resultSolid, roleTable })
  // R3.3: exact slot mapping from kernel per-slot handles; ambiguous or
  // unavailable slot hashes degrade to explicit noTracking.
  if (journal && journal.noTracking !== true) attachJournal(out, journal)
  else attachNoTracking(out)
  return out
}

/**
 * 网格实体路径：沿 direction 阵列并把副本融成一个网格零件。
 *
 * 与 BREP 路径同一条内核契约（`linearPattern` 返回含原位置在内的 count 个句柄，
 * 再 `fuseAll` 成一体），差别只在**没有 quality 面角色可回投**——近似拓扑没有 role
 * 层，故不产 `replica[k]/<inner>` 命名（如实缺席，不伪造恒等映射）。
 *
 * @param input - the mesh-solid input.
 * @param direction - the pattern direction.
 * @param count - total number of copies (including the original).
 * @param spacing - the spacing between copies.
 * @returns the fused mesh solid as a new mesh part.
 */
/**
 * 线性阵列：沿 direction 复制 count 份（含原位置）。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name linearPattern
 * @note 输入走质心聚类回投，结果面按份数 k 回投影到输入面角色，产出
 *       `replica[k]/<inner>` 面命名。只收 BREP 实体；非 BREP 输入被拒绝。
 * @returns Shape 所有副本 fused 后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param direction - 阵列方向。type:[x,y,z] required:true
 * @param count - 副本总数（含原位置）。type:number required:true
 * @param spacing - 副本间距。type:number required:true
 * @example
 * const p = cad.linearPattern(part0, [1, 0, 0], 3, 20)
 */
export const linearPattern = defineOp({
  brep(input: Shape, direction: Vec3, count: number, spacing: number) {
    assertLinearArgs(direction, count)
    // copy-like keep semantics: replicate ops preserve their source shape.
    keepHidden(input)
    return linearPatternBrep(input, direction, count, spacing)
  },
  naming: { kind: 'replicate', k: 0 } as Provenance,

  paramDims: { count: 'plain', spacing: 'length' },
})
