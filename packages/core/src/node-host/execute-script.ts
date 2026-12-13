/**
 * execute-script — 一等「代码字符串 → 产物」执行 API（计划 B6，2026-10-06）。
 *
 * 动机：
 * 发布 tarball 不含 `scripts/`，此前没有「给 `.fai.js` 源码字符串 → 直接拿到产物」的
 * 公开函数，每个下游各自内联 CLI 包装器，并各自重复踩 Host 装配的三个坑
 * （不 registerOcctBrepEngine → BREP engine API not available；configureBackends 漏
 * `config.brepEngineId` → 平台 op 静态被拒 `E_BREP_UNSUPPORTED`；把 defineOp 返回的
 * Promise<Shape> 当 Result 判）。
 * 本函数把装配知识固化在一处（与 cliRun 同一套装配）。
 *
 * 仅 Node.js：经 `@faicad/faijs/node` 导入，不要进浏览器构建（依赖 node-host）。
 */

// createRuntime (cad-runtime/runtime) auto-registers the built-in cad
// namespace as the default lib (D1, facade-refactor 2026-10-08).
import { createRuntime } from '../cad-runtime/runtime'
import type { ExecutionResult } from '../cad-runtime/runtime'
import type { ExecutionMode, LibLoader } from '../cad-runtime/ports'
import type { TerminalShape } from '../lang/types'
import type { LibNamespace } from '../runtime-state'
import type { ShapeMeasurement, MeasureSpec } from '../runtime-state'
import { setMeasureMode } from '../runtime-state'
import { registerOcctBrepEngine } from '../brep/engine/adapters/occt'
import { createNodePorts } from './index'
import { withCliLibLoader } from './cli'

/** executeScript 的选项。 */
export interface ExecuteScriptOptions {
  /** 执行模式（缺省 `auto`）。 */
  mode?: ExecutionMode
  /** 第三方库装载器（缺省：`@faicad/*` scoped 包动态 import，与 CLI 相同）。 */
  libLoader?: LibLoader
  /**
   * 额外登记的库命名空间（如 cad 面的 sketch 扩展）。key 为 specifier 短名。
   * `cad` 项以 default 命名空间登记（脚本可免 import 使用）。
   */
  libs?: Record<string, LibNamespace>
  /**
   * 全量测量开关（方案 2026-12-13 §3.4）：
   * - `true` 或 `{ spec?: MeasureSpec[]; includeConsumed?: boolean }` 开启 `all` 模式；
   * - `false` / undefined 不开启（默认，兼容现有行为）。
   * 测量结果在返回值的 `measurements` 字段中；`includeConsumed` 默认 true，
   * false 时只返回仍是终端的测量值。
   */
  measure?: boolean | { spec?: MeasureSpec[]; includeConsumed?: boolean }
  /**
   * 额外返回命名产物（activeValues + brepSolids kernel 句柄）。默认 false。
   *
   * 开启后返回值包含 `activeValues`（脚本变量名 → Shape/CompoundShape 映射）
   * 与 `brepSolids`（变量名 → { kernel, solid } 映射），免手写六行 runtime 装配。
   * 失败时（failedAt 非 undefined）仍返回产物——失败前的已执行语句的变量可用。
   */
  includeOutputs?: boolean
}

/** executeScript 的产物。 */
export interface ExecuteScriptResult {
  /** 终端形状（几何产物；失败时为空数组）。 */
  terminals: TerminalShape[]
  /** 确定性警告等诊断信息。 */
  diagnostics: string[]
  /** 失败时的语句定位（与 ExecutionResult.failedAt 一致）；成功为 undefined。 */
  failedAt?: { index: number; callee: string; message: string; lineNo?: number; code?: string }
  /**
   * 全量测量结果（仅当 `opts.measure` 开启时出现）：包含所有产生过的 shape 变量
   * 的测量快照（按 `consumedAt` 区分已消费/未消费）。
   */
  measurements?: ShapeMeasurement[]
  /**
   * 命名产物映射（仅当 `opts.includeOutputs=true` 时出现）：键 = 脚本变量名
   * （PartName），值 = Shape 或 CompoundShape。用于量测/直连 kernel 而无需
   * 手写 runtime 装配。
   */
  activeValues?: ReadonlyMap<string, unknown>
  /**
   * BREP 实体句柄映射（仅当 `opts.includeOutputs=true` 时出现）：键 = 脚本变量名，
   * 值 = { kernel: BrepEngineApi; solid: unknown }。用于直连 kernel.getVolume /
   * getCenterOfMass 等量测。
   */
  brepSolids?: ReadonlyMap<string, { kernel: unknown; solid: unknown }>
}

/**
 * 执行一段 `.fai.js` 源码字符串并返回产物。
 *
 * 内部完成完整 Host 装配（node ports + libLoader + OCCT BREP 引擎注册），
 * 调用方无需再自行装配——这正是 B4 三个装配坑的固化出口。
 *
 * @param code `.fai.js` 源码字符串
 * @param opts 可选：执行模式、库装载器、额外库命名空间
 * @returns 终端形状、诊断信息与失败定位（`Promise<ExecuteScriptResult>`）；
 *          执行失败以 `failedAt` 结构化返回，不抛异常。
 */
export async function executeScript(
  code: string,
  opts?: ExecuteScriptOptions,
): Promise<ExecuteScriptResult> {
  // registerOcctBrepEngine is idempotent and itself boots initOcctWasm (same as cliRun).
  await registerOcctBrepEngine()

  const ports = withCliLibLoader(createNodePorts())
  const runtime = createRuntime(ports, opts?.mode ?? 'auto', opts?.libs)

  // Measure mode (plan 2026-12-13 §3.4): set before execute so the runtime's
  // afterStatement hook can snapshot every produced shape.
  const measureOpt = opts?.measure
  if (measureOpt) {
    const spec = typeof measureOpt === 'object' ? measureOpt.spec : undefined
    setMeasureMode('all', spec)
  } else {
    setMeasureMode('off')
  }

  // `cad` needs no host wiring: createRuntime registers the built-in namespace
  // (default binding, packageName '@faicad/faijs') and reserves the name, so
  // scripts may `import * as cad from '@faicad/faijs'` out of the box.

  const execResult: ExecutionResult = await runtime.execute(code)

  // Filter measurements by includeConsumed if needed.
  let measurements = execResult.measurements
  if (measurements && typeof measureOpt === 'object' && measureOpt.includeConsumed === false) {
    measurements = measurements.filter((m) => m.consumedAt === undefined)
  }
  // Reset measure mode after execution to avoid leaking into subsequent calls.
  setMeasureMode('off')

  return {
    terminals: execResult.terminals ?? [],
    diagnostics: execResult.infos ?? [],
    failedAt: execResult.failedAt,
    ...(measurements && measurements.length > 0 ? { measurements } : {}),
    ...(opts?.includeOutputs ? {
      activeValues: execResult.outputs,
      brepSolids: execResult.brepSolids,
    } : {}),
  }
}
