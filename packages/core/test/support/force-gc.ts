/**
 * test-support/force-gc — 不依赖 `--expose-gc` 的 GC 触发器（测试用）。
 *
 * 分配压力让 V8 尽快回收不可达对象，并在宏任务间让出事件循环——
 * `FinalizationRegistry` 的清理回调只在「目标被回收之后的后续任务」里执行，
 * 同步代码里等不到。返回谓词是否在预算内满足；超时返回 false（调用方断言）。
 *
 * Not part of the published package（`src/test-support/` 同款，不进 dist）。
 */

/**
 * 持续制造分配压力并让出事件循环，直到 `done()` 为真或预算耗尽。
 * @param done - 轮询谓词（通常 finalizer 置位的标志）。
 * @param budgetMs - 最长等待时间（毫秒）。
 * @returns `done()` 是否在预算内为真。
 */
export async function untilAfterGc(done: () => boolean, budgetMs = 20_000): Promise<boolean> {
  const t0 = Date.now()
  while (!done()) {
    if (Date.now() - t0 > budgetMs) return false
    for (let i = 0; i < 64; i++) {
      const junk = new Float64Array(1024 * 32)
      junk[0] = i
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 2))
  }
  return true
}

/**
 * 制造一段分配压力并让出事件循环（给 finalizer 一个执行窗口），不看结果。
 * @param ms - 持续时间（毫秒）。
 */
export async function churnFor(ms: number): Promise<void> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    for (let i = 0; i < 64; i++) {
      const junk = new Float64Array(1024 * 32)
      junk[0] = i
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 2))
  }
}
