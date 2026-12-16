/**
 * 弧度实参的源码改写（2026-12-04）。
 *
 * 用户口径：**带 PI 的常量识别为弧度**。脚本面角度基准是度，`Math.PI / 2` 若原样发射
 * 会被读成 1.57°（差 57.3 倍）。静态判据在 `metadata-extractor` 的 `checkDim`（角度槽 +
 * 源码含 `Math.PI` 且无 `RADIAN`/`DEGREE`）里登记区间，这里只做文本改写：
 * 把区间包成 `(<源>) * RADIAN`。
 *
 * 为什么在文本层改、不改 AST：
 * - 行号不变（不插换行），报错与 `meta.lines` 仍对得上；
 * - vm 与 interp 两个后端同源（都吃改写后的文本）；
 * - `RADIAN` 是按名放行的安全全局/保留单位常量，两个后端都能解析。没有它，
 *   静态判据只能报「请自己乘 RADIAN」，把 57 倍的坑留给用户。
 */
import type { RadianWrapRange } from './metadata-extractor.js'

/**
 * 按区间把弧度实参包成 `(<源>) * RADIAN`。
 *
 * 区间坐标相对**入参 code**（`extractMetadata` 已扣掉封装头偏移）。倒序改写、同区间去重，
 * 保证前一处改写的长度变化不影响后一处的偏移。
 *
 * @param code - 原脚本文本。
 * @param wraps - 改写区间（缺省/空 → 原样返回）。
 * @returns 改写后的脚本文本（行号与语句数不变）。
 */
export function applyRadianWraps(code: string, wraps?: readonly RadianWrapRange[]): string {
  if (!wraps || wraps.length === 0) return code
  const seen = new Set<string>()
  const uniq: RadianWrapRange[] = []
  for (const w of wraps) {
    const key = `${w.start}:${w.end}:${w.unit ?? 'RADIAN'}`
    if (seen.has(key)) continue
    seen.add(key)
    uniq.push(w)
  }
  uniq.sort((a, b) => b.start - a.start)
  let out = code
  for (const w of uniq) {
    const src = out.slice(w.start, w.end)
    const unit = w.unit ?? 'RADIAN'
    out = `${out.slice(0, w.start)}(${src}) * ${unit}${out.slice(w.end)}`
  }
  return out
}
