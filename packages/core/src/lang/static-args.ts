/**
 * static-args — 把一条语句的实参折叠成字面量，**逐字段**标记「算不出来」的部分。
 *
 * 为什么不用「整条算不出来」的粗粒度：草图 builder 最典型的新写法是
 * `sk.circle(5, { at: r.corner(2), hole: true })` —— 半径和成孔语义都是字面量，
 * 只有 `at` 是引用。整条丢弃会让 `check` 把一个 `r5` 的孔说成 `circle ?`，
 * 还会让 `plan` 把它数成 `circle×?`，并连带触发一条「阵列个数动态」的假警告。
 *
 * 规则：
 * - 标量位置参数是引用 → `opaque`（个数与含义都可能变，不猜，整条放弃）；
 * - 对象位置参数 / 选项对象里某个字段是引用 → 摘掉该字段并登记进 `dynamicFields`；
 * - 数组里的引用（`at: [x, y]`、`pts: [...]`）→ 该字段整体算动态。
 */

import type { StatementSummary } from './statement-summary'
import type { HostArg } from './host-arg'
import { isHostRef } from './host-arg'

/** 静态折叠后的实参。 */
export interface StaticArgs {
  /** 实参序列（动态的字段已剔除）。 */
  args: unknown[]
  /** 被剔除的字段名（`at`、`sites`、`r`…），供调用方决定「缺这个字段」该不该报错。 */
  dynamicFields: string[]
  /** 位置参数含标量/数组引用：整条不可静态理解。 */
  opaque: boolean
}

/**
 * 判断一个值内部是否引用运行时量（深检数组与普通对象）。
 *
 * @param value - 待检查的实参值。
 * @returns true when a reference appears anywhere inside.
 */
function containsRef(value: unknown): boolean {
  if (isHostRef(value as HostArg)) return true
  if (Array.isArray(value)) return value.some((v) => containsRef(v))
  if (value !== null && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) => containsRef(v))
  }
  return false
}

/**
 * 折叠一条语句的实参。
 *
 * @param line - statement summary from metadata extraction.
 * @returns literal-ready arguments plus the fields that had to be dropped.
 */
export function staticArgsOf(line: StatementSummary): StaticArgs {
  const args: unknown[] = []
  const dynamicFields: string[] = []

  for (const p of line.positional) {
    if (isHostRef(p)) return { args: [], dynamicFields: [], opaque: true }
    if (p !== null && typeof p === 'object' && !Array.isArray(p)) {
      const opts: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(p as Record<string, HostArg>)) {
        if (containsRef(value)) {
          dynamicFields.push(key)
          continue
        }
        opts[key] = value
      }
      args.push(opts)
      continue
    }
    if (containsRef(p)) return { args: [], dynamicFields: [], opaque: true }
    args.push(p)
  }

  const optionKeys = Object.keys(line.args ?? {})
  if (optionKeys.length > 0) {
    const opts: Record<string, unknown> = {}
    for (const key of optionKeys) {
      const value = line.args[key]
      if (value === undefined || containsRef(value)) {
        dynamicFields.push(key)
        continue
      }
      opts[key] = value
    }
    args.push(opts)
  }

  return { args, dynamicFields, opaque: false }
}
