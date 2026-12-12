/**
 * test-support/force-gc — 不依赖 `--expose-gc` 的 GC 触发器（测试用）。
 *
 * `FinalizationRegistry` 的清理回调只在「目标被回收之后的后续任务」里执行，同步代码里
 * 等不到；而 JavaScript 层唯一能催回收的手段是分配压力。实测有两档压力，缺一不可：
 *
 * - 年轻代压力（大量短命小对象）：刚建出来的 wrapper 与它们同龄，一次 scavenge 即回收，
 *   隔离跑时常 < 1s。
 * - 老生代压力（周期性撑大并丢弃大对象图）：全套测试并行跑时 wrapper 会被提升到老生代，
 *   只做 scavenge 碰不到它；必须让老生代增长到 V8 愿意做 mark-compact，finalizer 才执行。
 *
 * 预算默认给得宽（30s）是刻意的：用例要断言的是「最终会释放」，不是「多快释放」——
 * 把预算卡紧只会得到与机器负载相关的 flake。
 *
 * Not part of the published package（`src/test-support/` 同款，不进 dist）。
 */

/** 年轻代压力：大块外部内存（迫使 V8 记账）+ 大量同龄短命小对象。 */
function youngChurn(): void {
  for (let i = 0; i < 16; i++) {
    const junk = new Float64Array(1024 * 32)
    junk[0] = i
  }
  // 累加结果参与一个永不成立的分支，避免整段被优化掉。
  let sink = 0
  for (let i = 0; i < 20_000; i++) {
    const young = { v: i }
    sink += young.v
  }
  if (sink < 0) throw new Error('unreachable')
}

/**
 * 老生代压力：分配一个足以进入老生代的对象图并长期持有，再整体丢弃。
 * 持有期间 V8 必须把它们标记为存活（mark-compact 的一部分）；丢弃后下一轮再撑一次，
 * 老生代增长会逼出一次全量回收——此时老生代里已不可达的 wrapper 才被回收。
 * @param objects - 本轮持有的对象数（逐轮递增以持续施压）。
 */
async function oldSpaceChurn(objects: number): Promise<void> {
  const hoard: { v: number; s: string }[] = new Array(objects)
  for (let i = 0; i < objects; i++) hoard[i] = { v: i, s: `h${i}` }
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  hoard.length = 0
}

/**
 * 持续制造分配压力并让出事件循环，直到 `done()` 为真或预算耗尽。
 * @param done - 轮询谓词（通常 finalizer 置位的标志）。
 * @param budgetMs - 最长等待时间（毫秒）。
 * @returns `done()` 是否在预算内为真。
 */
export async function untilAfterGc(done: () => boolean, budgetMs = 30_000): Promise<boolean> {
  const t0 = Date.now()
  let round = 0
  while (!done()) {
    if (Date.now() - t0 > budgetMs) return false
    youngChurn()
    // 每两轮补一次老生代压力，规模递增但封顶（并行 worker 很多时不能无限吃内存）。
    if (round % 2 === 1) await oldSpaceChurn(120_000 + Math.min(round, 8) * 30_000)
    round++
    await new Promise<void>((resolve) => setTimeout(resolve, 1))
  }
  return true
}

/**
 * 制造一段分配压力并让出事件循环（给 finalizer 一个执行窗口），不看结果。
 * @param ms - 持续时间（毫秒）。
 */
export async function churnFor(ms: number): Promise<void> {
  const t0 = Date.now()
  let round = 0
  while (Date.now() - t0 < ms) {
    youngChurn()
    if (round % 2 === 1) await oldSpaceChurn(120_000)
    round++
    await new Promise<void>((resolve) => setTimeout(resolve, 1))
  }
}
