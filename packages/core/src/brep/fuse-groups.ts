/**
 * 分组分层归并（fuseAll 的内存有界版本）。
 *
 * 背景（缺陷报告 docs/bugs/2026-12-22-circular-pattern-fuseall-oom.md）：
 * 内核 `fuseAll(N)` 把全部 N 个输入一次下发同一个 BOP，内存/耗时随「N × 单件复杂度」
 * 超线性增长；真实零件（76 齿齿轮）在 wasm 线性内存耗尽后抛
 * `OUT_OF_MEMORY: fuseAll: ... could not grow`（宿主侧表现为 `Aborted(OOM)`，
 * JS 层 catch 不住）。N=56/64 能成功但已需 115~147s。
 *
 * 做法：每 `groupSize` 个相邻输入一组，组内仍是一次 `fuseAll`（保持单 BOP 的质量，
 * 不退化成 N−1 次二元链式——后者在复杂累积体上会退化到近切触求解，实测反而更慢）；
 * 组结果作为下一级输入重复该过程，直到只剩一组。任意一次 BOP 的参数个数 ≤ groupSize，
 * 峰值内存由 O(N) 降到 O(groupSize)。
 *
 * 所有权约定：**不释放调用方传入的 `shapes`**（与直接调用 `kernel.fuseAll(shapes)`
 * 的既有语义一致——是否释放由调用方按自己的所有权处理）；本函数创建的组结果句柄
 * 在下一轮/最终融合后立即释放。
 *
 * 该模块只依赖内核的两个方法（结构类型），对 occt / brepkit / smlib 通用。
 */

/** 缺省组大小：远低于实测「单发成功」的参数规模（64 份 10 面零件 OK、76 份 OOM）。 */
export const FUSE_GROUP_SIZE = 16

/** 分组归并所需的最小内核面：N 输入一次融合 + 句柄释放。 */
export interface GroupFuseKernel<H> {
  /** 把若干输入融合为一个结果（内核的 N 输入一次合并）。 */
  fuseAll(shapes: H[]): H
  /** 释放一个句柄（用于回收组内归并产生的中间结果）。 */
  release(shape: H): void
}

/**
 * 分组分层归并 `shapes`，返回单个融合结果。
 *
 * `shapes.length <= groupSize` 时行为等价于一次 `kernel.fuseAll(shapes)`。
 *
 * @param kernel - 提供 `fuseAll` / `release` 的内核（occt / brepkit / smlib 通用）。
 * @param shapes - 待归并的输入句柄；**所有权仍属调用方**，本函数不释放它们。
 * @param groupSize - 每组的输入上限，缺省 `FUSE_GROUP_SIZE`（16）。
 * @returns 全部输入归并后的单一结果句柄。
 */
export function fuseAllInGroups<H>(
  kernel: GroupFuseKernel<H>,
  shapes: H[],
  groupSize: number = FUSE_GROUP_SIZE,
): H {
  const group = Math.max(1, Math.floor(groupSize))
  let level = shapes
  /** `level` 中的句柄是否由本函数创建（只有这些可以安全释放）。 */
  let owned = false
  while (level.length > group) {
    const next: H[] = []
    for (let i = 0; i < level.length; i += group) {
      const slice = level.slice(i, i + group)
      next.push(kernel.fuseAll(slice))
      if (owned) {
        for (const h of slice) kernel.release(h)
      }
    }
    level = next
    owned = true
  }
  const fused = kernel.fuseAll(level)
  if (owned) {
    for (const h of level) kernel.release(h)
  }
  return fused
}
