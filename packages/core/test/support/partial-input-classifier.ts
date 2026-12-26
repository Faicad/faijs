/**
 * partial-input-classifier — partial op（chamfer / loft）的输入子空间分类器（测试侧参考实现）。
 *
 * 方案 P2-2 / 4.3 第 2 条：`partial` op 不能「能跑就算支持」，必须按输入特征区分：
 * 对拍等价（parity）、已知几何差异（known-diff）、引擎明确拒绝（reject）、
 * 双方静默无效果（noop）与越界/畸形（empty-shape）。
 *
 * 本模块只依赖输入特征（脚本参数推导），不调用内核；`partial-classifier.test.ts`
 * 在覆盖语料上把预测与实际双引擎结果（OCCT/smlib 实跑）逐项对照，要求准确率 ≥95%。
 */

/** chamfer 的边集合形态：全部边 / 子集（面选边等）/ 非法选择（空选择）。 */
export type ChamferEdgeSpan = 'all' | 'subset' | 'invalid'

/** chamfer 的倒角类型（与 api/chamfer.ts 的 `type` 一致）。 */
export type ChamferType = 'equal' | 'distanceAngle' | 'twoDistances'

/**
 * 倒角宽度相对最小边长的档位：
 * - safe：width ≤ minDim/2（双引擎几何都可行）
 * - above-half：minDim/2 < width ≤ minDim（OCCT 拒绝、smlib 仍返回几何）
 * - above-min：width > minDim（双引擎都拒绝）
 */
export type ChamferWidthRegime = 'safe' | 'above-half' | 'above-min'

/** chamfer 输入子空间特征。 */
export interface ChamferFeatures {
  op: 'chamfer'
  edgeSpan: ChamferEdgeSpan
  type: ChamferType
  widthRegime: ChamferWidthRegime
}

/** loft 输入子空间特征。 */
export interface LoftFeatures {
  op: 'loft'
  sectionCount: number
  closed: boolean
  /** 各截面顶点数（环段数）是否一致。 */
  vertexCountsMatch: boolean
  /** 截面是否位于互不相同的平行平面（共面/重复 = false）。 */
  parallelDistinctPlanes: boolean
  /** 相邻截面绕向是否相反。 */
  reversedWinding?: boolean
}

export type PartialInputFeatures = ChamferFeatures | LoftFeatures

/**
 * 双引擎对同一输入的预期结果类别（= `partial-classifier.test.ts` 的观测类别）：
 * - parity：双引擎成功且体积/面积/质心/包围盒/面边数在容差内一致
 * - known-diff：双引擎成功但存在已登记的几何差异（partial 语义）
 * - noop：双引擎成功但几何与输入完全相同（静默无效果；已知缺陷类别，保留检测能力，当前应为 0 例）
 * - smlib-reject：OCCT 成功、smlib 明确拒绝（smlib 能力缺口）
 * - occt-reject：OCCT 拒绝、smlib 仍返回几何（smlib 预检缺口）
 * - both-reject：双引擎都拒绝（稳定错误或参数非法）
 * - empty-shape：OCCT 返回空壳无几何、smlib 拒绝
 */
export type PartialExpectedOutcome =
  | 'parity'
  | 'known-diff'
  | 'noop'
  | 'smlib-reject'
  | 'occt-reject'
  | 'both-reject'
  | 'empty-shape'

/**
 * 依据输入特征预测双引擎结果类别。
 *
 * 2026-12-25 P2-2 遗留缺陷修复后的口径：
 * - chamfer `twoDistances` / `distanceAngle`：OCCT 走 `chamferDistAngle`（selector / Selection /
 *   EdgeTopoRef 三种边形态都生效）；smlib 无 `chamferDistAngle` 内核入口 → 显式
 *   `E_CHAMFER_NO_PER_EDGE` 拒绝（宽度越界档位两引擎都拒绝）；
 * - loft 反向绕向：smlib 适配器对齐截面绕向 + 环起点后与 OCCT 同体积 → parity；
 * - loft 顶点数不一致：smlib 适配器显式校验拒绝 → 双引擎都拒绝（both-reject）；
 * - loft 闭合 ≥3 截面：smlib 适配器提供 `loftShell`/`sew`（开口蒙皮 + 单壳直通）→ parity。
 *
 * @param features - partial op 的输入特征。
 * @returns 预测的结果类别。
 */
export function classifyPartialInput(features: PartialInputFeatures): PartialExpectedOutcome {
  if (features.op === 'chamfer') {
    // 空/非法选择：参数校验层直接拒（两引擎同错）。
    if (features.edgeSpan === 'invalid') return 'both-reject'
    // twoDistances / distanceAngle：OCCT 成功；smlib 无 chamferDistAngle → E_CHAMFER_NO_PER_EDGE。
    if (features.type === 'twoDistances' || features.type === 'distanceAngle') {
      return features.widthRegime === 'safe' ? 'smlib-reject' : 'both-reject'
    }
    if (features.widthRegime === 'above-min') return 'both-reject'
    if (features.edgeSpan === 'subset') {
      // smlib 仅支持全边集合；子集在宽度可行时被 E_CHAMFER_NO_PER_EDGE 拒绝。
      return features.widthRegime === 'safe' ? 'smlib-reject' : 'both-reject'
    }
    // 全边集合 + equal：smlib 18 面缺角面（known-diff）；OCCT 在超过半边长时拒绝。
    return features.widthRegime === 'safe' ? 'known-diff' : 'occt-reject'
  }

  if (features.sectionCount < 2) return 'empty-shape'
  if (!features.vertexCountsMatch) return 'both-reject'
  if (features.closed) {
    return features.sectionCount < 3 ? 'both-reject' : 'parity'
  }
  if (!features.parallelDistinctPlanes) return 'both-reject'
  return 'parity'
}

/**
 * 由倒角宽度与最小边长推导宽度档位（脚本参数未提供最小边长时按 safe 处理）。
 * @param width - chamfer width。
 * @param minDim - box 最小边长（缺省时不做越界判定）。
 * @returns the width regime.
 */
export function chamferWidthRegime(width: number, minDim?: number): ChamferWidthRegime {
  if (minDim === undefined) return 'safe'
  if (width > minDim) return 'above-min'
  if (width > minDim / 2) return 'above-half'
  return 'safe'
}