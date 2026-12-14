/**
 * pattern-spec — 草图阵列（`pattern`）的**键名契约**，一个事实一个家。
 *
 * 为什么单独成模块：运行时（`sketch/shapes.ts#planInstances`）要按这张表归一别名、
 * 拒绝未知键，静态面（`lang/metadata-extractor.ts`）要在**写代码时**报同样的错。
 * 两边各抄一份表迟早会漂移（一边加了键、另一边不知道），所以表放这里，两边都引它。
 *
 * 叶子模块：不 import 任何东西（`lang/` 层引它不能带出 `sketch/` 的依赖图）。
 *
 * 语义见 `docs/sketch-contract.md` 的 pattern 一节；别名规则见
 * `docs/plans/2026-12-14-common-sense-gaps.md` §5.4。
 *
 * @module
 */

/**
 * 模式标签的三个别名（G4）：`mode` / `kind` / `type` 指同一个槽。
 *
 * 三个词在人脑子里是同一个意思，脚本作者会随机选一个；只认 `mode` 会把
 * "字段名不一致"变成用户的错（`pattern: { kind: 'polar', count: 6 }` 曾报
 * "unknown pattern mode "undefined""）。运行时归一，静态面同样接受。
 */
export const PATTERN_TAG_KEYS = ['mode', 'kind', 'type'] as const

/** 每个模式的合法键（不含标签别名）；用于拒绝未知键并列出合法集合。 */
export const PATTERN_MODE_KEYS: Record<string, readonly string[]> = {
  linear: ['dir', 'count', 'spacing'],
  grid: ['x', 'y'],
  polar: ['center', 'count', 'step', 'rotate'],
}

/** 所有模式名（错误文案里列出来）。 */
export const PATTERN_MODES: readonly string[] = Object.keys(PATTERN_MODE_KEYS)