/**
 * Node.js 入口 — 仅在 Node.js 环境中使用
 *
 * 这个文件单独导出 node-host 相关的模块，避免主入口 index.ts
 * 静态 import node-host 模块（在浏览器环境中会导致 404）。
 *
 * 消费者在 Node.js 环境中应从 @faicad/faijs/node 导入：
 *   import { createNodePorts } from '@faicad/faijs/node'
 */

// D1（2026-09-19）：/node 入口与 /.、/browser 同源暴露 createRuntime（自带 cad 注册）。
export * from './index'

export { createNodePorts } from './node-host'
export {
  createFsProjectLoader,
  findProjectRoot,
  projectKeyOf,
} from './node-host/fs-project-loader'
export type { ProjectLoader } from './cad-runtime/ports'
// 网格侧（manifold / InlineCsgBackend / InlineSdfBackend）不在 core 的 /node 入口：
// 它们在 `@faicad/faijs-mesh/node`（方案 2026-12-15-api-split-brep-mesh §6.6）。
export { NodeFontProvider } from './node-host/node-font-provider'
export { FsAssetResolver } from './node-host/fs-asset-resolver'
export { readFileArrayBuffer } from './io/bytes-node'
export { CliEventSink } from './node-host/cli-event-sink'
export { cliCheck, cliRun, cliMain, parseArgs } from './node-host/cli'
export type { CliCheckResult, CliRunResult, CliRunOptions } from './node-host/cli'
// B6 (2026-10-06): first-class "code string → outputs" execution API — host
// assembly (node ports + libLoader + OCCT BREP engine) is done internally.
export { executeScript } from './node-host/execute-script'
export type { ExecuteScriptOptions, ExecuteScriptResult } from './node-host/execute-script'
export { formatDiagnosticEntries } from './node-host/diagnostics-format'
export type { DiagnosticFormatOptions, FormattedDiagnostics } from './node-host/diagnostics-format'

// STEP 几何等价比对（从 @faicad/cq-compat-compare 迁入）
// 算法在 ./step/step-compare（buffer 级，环境无关）；此处额外给出 Node 路径适配与 CLI 打印。
export { compareStepBuffers, formatCompareReport, E_OCCT_NOT_INITIALIZED } from './node-host/step-compare'
export { compareStepFiles, printCompareReport } from './node-host/step-compare'
export type {
  CompareOptions, MetricResult, TopologyStats, StepCompareResult, StepSource,
  SolidPairDetail, FirstSolidDifference, ResidualStepSide, ResidualStepsReport,
  TopologyShapeMatchResult, TopologyStructureFingerprint,
} from './node-host/step-compare'

// 门禁薄封装（E1）：比较两个 STEP 并映射到退出码 0=MATCH / 1=DIFFERENT / 2=UNDETERMINED。
export { compareStepPair } from './node-host/step-compare-pair'
export type {
  CompareStepPairResult, StepCompareExitCode, StepCompareVerdict,
} from './node-host/step-compare-pair'

// L2 截面线框 diff（验收证据层）：算法在 ./step/section-wireframe-diff（buffer 级）。
export { diffStepSectionFiles, printSectionWireframeReport } from './node-host/step-section-diff'
export type {
  SectionPlaneSpec, SectionWireframeDiffOptions, StepSectionDiffResult,
} from './node-host/step-section-diff'

// L3 拓扑差异定位：算法在 ./step/topology-diff（buffer 级）；此处为 Node 路径适配。
export { locateStepTopologyDiffFiles, printTopologyDiffReport } from './node-host/topology-diff-files'
export type { TopologyLocateOptions, StepTopologyDiffResult } from './node-host/topology-diff-files'

// ── EntityRef 命名层（§3.7/§3.8：命名属于核心公共能力，随 browser/node 走）──
export * from './topology/naming'
