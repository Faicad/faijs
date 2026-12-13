/**
 * step-compare-pair — 门禁薄封装：给 CI / 脚本一个"一步到位"的 STEP 等价判定。
 *
 * 为什么存在：`compareStepFiles` 返回结构化结果，但门禁要的只是退出码——
 *   0 = MATCH（几何等价）
 *   1 = DIFFERENT（成功比较，但不等价）
 *   2 = UNDETERMINED（文件缺失 / 解析失败 / 内核不可用，根本没能比出结论）
 * 前两者是"比较跑完了"，第三类不是：把 2 混成 1 会让 CI 把"环境坏了"当成
 * "几何回归"，排错方向完全错误（v1 就踩过：内核没初始化时报 DIFFERENT）。
 *
 * 本模块不改任何比较语义，只做路径级异常分类 + 退出码映射；需要细节时仍走
 * `compareStepFiles` 读完整结果。
 */

import { compareStepFiles } from './step-compare-files'
import type { CompareOptions, StepCompareResult } from '../step/step-compare'

/** 门禁退出码协议：0=MATCH / 1=DIFFERENT / 2=UNDETERMINED。 */
export type StepCompareExitCode = 0 | 1 | 2

/** 门禁判定词：与 `StepCompareExitCode` 一一对应。 */
export type StepCompareVerdict = 'MATCH' | 'DIFFERENT' | 'UNDETERMINED'

/** `compareStepPair` 的返回：退出码 + 判定词 +（0/1 时的）完整比较结果。 */
export interface CompareStepPairResult {
  exitCode: StepCompareExitCode
  verdict: StepCompareVerdict
  /** exitCode 为 0/1 时的完整比较结果；2 时为 undefined。 */
  result?: StepCompareResult
  /** exitCode 为 2 时的原因（文件缺失 / 解析失败 / 内核未初始化等）。 */
  reason?: string
  /**
   * 官方审计通道透传（如布尔门退化 `degenerate-tangent`）：调用方应打进自己的
   * 日志——被跳过的门不等于全绿。仅 exitCode 0/1 时可能有值。
   */
  auditChannels?: string[]
}

/**
 * 比较两个 STEP 文件并映射到门禁退出码。
 *
 * @param referencePath - 参考件路径（等价于比较里的 A 侧）。
 * @param candidatePath - 被测件路径（B 侧）。
 * @param options - 与 `compareStepFiles` 相同（容差 / strictTopology / poseMode）。
 * @returns 退出码协议判定；异常一律 `2 / UNDETERMINED`（环境坏了不伪装成几何回归）。
 */
export async function compareStepPair(
  referencePath: string,
  candidatePath: string,
  options: CompareOptions = {},
): Promise<CompareStepPairResult> {
  let result: StepCompareResult
  try {
    result = await compareStepFiles(referencePath, candidatePath, options)
  } catch (err) {
    // 未能得出结论：文件不存在、STEP 解析失败、OCCT 内核未初始化……一律 2。
    const reason = err instanceof Error ? err.message : String(err)
    return { exitCode: 2, verdict: 'UNDETERMINED', reason }
  }
  if (result.equivalent) {
    return { exitCode: 0, verdict: 'MATCH', result, ...(result.auditChannels ? { auditChannels: result.auditChannels } : {}) }
  }
  return { exitCode: 1, verdict: 'DIFFERENT', result, ...(result.auditChannels ? { auditChannels: result.auditChannels } : {}) }
}
