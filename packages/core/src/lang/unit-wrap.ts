/**
 * 源单位实参改写（2026-12-30 长度调用语法版）。
 *
 * 仅用于脚本显式 `cad.setUnits(...)` 声明了非基本默认单位的维度：例如
 * `cad.setUnits({ angle: 'degree' })` 时把裸数字参数包成
 * `DEGREE(<源>)`，`cad.setUnits({ length: 'inch' })` 时包成 `INCH(<源>)`。
 * 长度与角度单位都是可调用构造器；默认单位不做数值猜测，也不改写 `Math.PI` 等表达式。
 *
 * 在文本层改写而不改 AST：
 * - 行号不变（不插换行），报错与 `meta.lines` 仍对得上；
 * - vm 与 interp 两个后端同源（都吃改写后的文本）。
 */
import type { UnitWrapRange } from './metadata-extractor.js'

/** 可调用单位构造器（改写输出 `UNIT(src)`）；其余（若未来扩展）保留乘法兼容写法。 */
const CALLABLE_WRAP_UNITS: ReadonlySet<string> = new Set([
  'MM', 'CM', 'METER', 'MICRON', 'INCH', 'FOOT', 'YARD',
  'DEGREE', 'RADIAN',
])

/**
 * 按区间把源实参包成 `<UNIT>(<源>)`（不可调用单位回退为 `(<源>) * <UNIT>`）。
 *
 * 区间坐标相对**入参 code**（`extractMetadata` 已扣掉封装头偏移）。倒序改写、同区间去重，
 * 保证前一处改写的长度变化不影响后一处的偏移。
 *
 * @param code - 原脚本文本。
 * @param wraps - 改写区间（缺省/空 → 原样返回）。
 * @returns 改写后的脚本文本（行号与语句数不变）。
 */
export function applyUnitWraps(code: string, wraps?: readonly UnitWrapRange[]): string {
  if (!wraps || wraps.length === 0) return code
  const seen = new Set<string>()
  const uniq: UnitWrapRange[] = []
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
    const wrapped = CALLABLE_WRAP_UNITS.has(unit)
      ? `${unit}(${src})`
      : `(${src}) * ${unit}`
    out = `${out.slice(0, w.start)}${wrapped}${out.slice(w.end)}`
  }
  return out
}