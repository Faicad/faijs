/**
 * STEP comparison — thin re-export of the implementation now living in core.
 *
 * 2026-12-13: `compareStepFiles` / `printCompareReport` 及其类型实现迁入
 * `@faicad/faijs/node`（core `src/node-host/step-compare.ts`），本文件只做转发，
 * 保持 `@faicad/cq-compat-compare` 既有 import 路径零破坏。实现唯一来源在 core，
 * 禁止在此分叉或复制逻辑。
 */

export {
  compareStepFiles,
  printCompareReport,
} from '@faicad/faijs/node'
export type {
  CompareOptions,
  MetricResult,
  TopologyStats,
  StepCompareResult,
} from '@faicad/faijs/node'
