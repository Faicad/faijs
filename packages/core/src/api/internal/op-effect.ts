/**
 * op-effect — 「这次修改操作到底改了多少」的程序侧记录（P4）。
 *
 * ── 为什么要有它 ────────────────────────────────────────────────────────────
 * `cad.chamfer(b, { edges: '|Z', width: 2 })` 选错边（选择器写错 / 边集为空 /
 * 同一条边重复倒）时**照样返回成功**：几何一点没变，只有肉眼看模型才发现。
 * 体积/面数本来就在链上（`kernel.getVolume` / `subShapeCount`），于是把
 * 「请求了几条边 → 体积少了多少、面多了几个」记下来，由引擎收尾判一次「零效果」
 * 并打印——**只报警，不阻断**（高层流水线据此发现静默错误，脚本面看不到这些 API）。
 *
 * ── 作用域 ─────────────────────────────────────────────────────────────────
 * 与 `runtime-state` 的 pending* 收集器同模式：op 只写、引擎在每次执行起点清空、
 * 收尾取走放进 `ExecutionResult.effects`。单 runtime 串行执行（引擎自带执行锁），
 * 故模块级数组足够；跨 bundle 不需要共享（只有引擎读它）。
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import { getRuntimeState } from '../../runtime-state'

/** 一次倒角/圆角的生效量（`stmtId` 取自 `getCurrentStmt()`）。 */
export interface OpEffect {
  /** 产生该效果的语句 id（`sN`）。 */
  stmtId: string
  /** 算子名。只有 chamfer / fillet 记录（其余 op 不猜「应该改多少」）。 */
  callee: 'chamfer' | 'fillet'
  /** 本次解析出的边数（`edges` / `edge` 归一后的数量）。 */
  requestedEdges: number
  /** 体积变化：前 − 后（正数 = 被削去，单位 mm³）。 */
  volumeDelta: number
  /** 面数变化：后 − 前。 */
  faceDelta: number
}

/** Per-execution effect log lives on the active execution context. */

/**
 * 量一次「前 → 后」：体积差（前 − 后）与面数差（后 − 前）。
 *
 * 只对实体有意义；内核查询抛错（输入/结果是面、线）时返回 undefined，
 * 调用方据此**不记录**——宁可不报，不可编一个 0 出来（0 会被判成「零效果」）。
 *
 * @param kernel - the active BREP engine.
 * @param before - the input solid handle.
 * @param after - the result solid handle.
 * @returns the measured deltas, or undefined when the kernel cannot measure them.
 */
export function measureOpEffect(
  kernel: BrepEngineApi,
  before: BrepHandle,
  after: BrepHandle,
): { volumeDelta: number; faceDelta: number } | undefined {
  try {
    const volumeDelta = kernel.getVolume(before) - kernel.getVolume(after)
    const faceDelta = kernel.subShapeCount(after, 'face') - kernel.subShapeCount(before, 'face')
    if (!Number.isFinite(volumeDelta) || !Number.isFinite(faceDelta)) return undefined
    return { volumeDelta, faceDelta }
  } catch {
    return undefined
  }
}

/**
 * 记录一次 op 生效量（`api/chamfer.ts` / `api/fillet.ts` 在算出结果后调用）。
 *
 * 只对 `requestedEdges > 0` 的记录有意义——0 条边说明本次根本没解析出边，
 * 那是参数的错（另有报错路径），不是「选了边但没变化」。
 *
 * @param e - the measured effect of one chamfer/fillet statement.
 */
export function recordOpEffect(e: OpEffect): void {
  ;(getRuntimeState().opEffects ??= []).push(e)
}

/**
 * 取走本次执行累计的生效量并清空（引擎收尾调用，消费一次）。
 *
 * @returns a snapshot of the recorded effects (may be empty).
 */
export function takeOpEffects(): OpEffect[] {
  const st = getRuntimeState()
  const out = [...((st.opEffects ?? []) as OpEffect[])]
  st.opEffects = []
  return out
}

/** 清空累计（引擎在每次执行起点调用，避免上一次执行的残留串进来）。 */
export function clearOpEffects(): void {
  getRuntimeState().opEffects = []
}

/**
 * 「零效果」判据（P4 §4.2-4）：请求了边，但体积与面数都一点没变。
 *
 * 容差用绝对 1e-9（浮点差视为 0）：只要几何真的动过，两者不会同时落在 1e-9 内。
 * 只凭 `faceDelta === 0` **不能**报警——smlib 的布尔/圆角可能共面合并，面数不变
 * 而体积确实变了。
 *
 * @param e - one recorded effect.
 * @returns true when the op requested edges but changed neither volume nor faces.
 */
export function isNoEffect(e: OpEffect): boolean {
  return e.requestedEdges > 0 && Math.abs(e.volumeDelta) < 1e-9 && e.faceDelta === 0
}

/**
 * 零效果警告文案（引擎在 `attachOpEffects` 里塞进 `ExecutionResult.infos`）。
 *
 * 前缀 `[W_OP_NO_EFFECT]` 是稳定判据（宿主/日志按它筛选），正文给人看：
 * 「选了 N 条边，几何一点没变」，并带语句 id 方便回到脚本定位。
 *
 * @param e - one recorded effect.
 * @returns the warning line (caller is responsible for {@link isNoEffect}).
 */
export function formatNoEffectWarning(e: OpEffect): string {
  return (
    `[W_OP_NO_EFFECT] ${e.callee} selected ${e.requestedEdges} edge(s) but geometry did not change ` +
    `(stmt ${e.stmtId})`
  )
}
