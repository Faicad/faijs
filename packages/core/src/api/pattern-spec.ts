/**
 * solid-pattern-spec — `cad.pattern(shape, rule, options?)` 的键名契约。
 *
 * 与草图阵列（`sketch/pattern-spec.ts`）分开：三维实体的 polar 用 axis/center，
 * 不支持 rotate；另有 sites 模式。运行时（api/pattern-object.ts）与静态面
 * （经 op 元数据注入 metadata-extractor）共用这一张表。
 *
 * 叶子模块：不 import 任何东西，避免把 api/ 依赖图带进 define-op / lang。
 *
 * @module
 */

export const SOLID_PATTERN_TAG_KEYS = ['mode', 'kind', 'type'] as const

/** 每个模式的合法键（不含标签别名）。 */
export const SOLID_PATTERN_MODE_KEYS: Record<string, readonly string[]> = {
  linear: ['dir', 'count', 'spacing'],
  polar: ['axis', 'center', 'count', 'step'],
  grid: ['x', 'y'],
  // 兼容别名：运行时把 rectangular 当 grid 处理。
  rectangular: ['x', 'y'],
  sites: ['sites'],
}

/** 错误文案里列出的规范模式名。 */
export const SOLID_PATTERN_MODES: readonly string[] = ['linear', 'polar', 'grid', 'sites']