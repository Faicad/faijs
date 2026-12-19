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
import type { LibLoader } from '../cad-runtime/ports'
import type { TerminalShape } from '../lang/types'
import type { Shape } from '../shape/types'
import type { CompoundShape } from '../shape'
import type { LibNamespace } from '../runtime-state'
import type { ShapeMeasurement, MeasureSpec, RuntimeNoticeEntry } from '../runtime-state'
import { setMeasureMode } from '../runtime-state'
import type { OpTraceEvent } from '../op-trace'
import { registerOcctBrepEngine } from '../brep/engine/adapters/occt'
import { createNodePorts } from './index'
import { withCliLibLoader } from './cli'

/** executeScript 的选项。 */
export interface ExecuteScriptOptions {
  /** 执行模式（缺省 `auto`）。 */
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
   * 额外返回命名产物（outputs / activeValues / brepSolids）。默认 false。
   *
   * 开启后返回值包含 `outputs`（变量名 → Shape/CompoundShape，只含几何）、
   * `activeValues`（变量名 → 任意值，几何 ∪ 非几何：STEP 文本、measure 结果等）
   * 与 `brepSolids`（变量名 → { kernel, solid }），免手写六行 runtime 装配。
   * 失败时（failedAt 非 undefined）仍返回产物——失败前的已执行语句的变量可用。
   */
  includeOutputs?: boolean
  /**
   * Read-only op call trace (M1, `op-trace.ts`): one event per outermost op
   * call (op name, callee, line, evaluated args with geometry handle refs,
   * result handle, output names). Forwarded to `CadRuntime.execute`.
   */
  trace?: (ev: OpTraceEvent) => void
  /**
   * Keep a `hN → runtime object` table on the result (`traceObjects`) while
   * tracing. Used by export/port hosts that need the live shape behind a trace
   * handle (e.g. selector resolution on reassigned variables).
   */
  captureTraceObjects?: boolean
}

/** executeScript 的产物。 */
export interface ExecuteScriptResult {
  /** 终端形状（几何产物；失败时为空数组）。 */
  terminals: TerminalShape[]
  /** 确定性警告等诊断信息。 */
  diagnostics: string[]
  /**
   * 结构化的同批诊断（方案 2026-12-14 F7）：与 `diagnostics` **等长同序**，每条带
   * `code`（`W_*` / `E_DIM_*` 等）、`severity`、可选 `op`/`lineNo`。
   *
   * 有了它，调用方才能写"零告警"护栏（`entries.length === 0` 或按 code 过滤）——
   * 纯文本的 `diagnostics` 里没有可断言的东西，三类静默告警在 CI 侧等于不存在。
   */
  diagnosticEntries: RuntimeNoticeEntry[]
  /** 失败时的语句定位（与 ExecutionResult.failedAt 一致）；成功为 undefined。 */
  failedAt?: { index: number; callee: string; message: string; lineNo?: number; code?: string; expr?: string; varName?: string; details?: Record<string, unknown>; hint?: string }
  /**
   * 全量测量结果（仅当 `opts.measure` 开启时出现）：包含所有产生过的 shape 变量
   * 的测量快照（按 `consumedAt` 区分已消费/未消费）。
   */
  measurements?: ShapeMeasurement[]
  /**
   * 几何产物映射（仅当 `opts.includeOutputs=true` 时出现）：键 = 脚本变量名
   * （PartName），值 = Shape 或 CompoundShape。
   *
   * 这是 `ExecutionResult.outputs` 的直连透出，**只含几何**。需要「遍历所有
   * 几何变量」时用本字段；`activeValues` 是几何 ∪ 非几何的并集，不保证每个值
   * 都是 Shape。
   */
  outputs?: ReadonlyMap<string, Shape | CompoundShape>
  /**
   * 活跃值映射（仅当 `opts.includeOutputs=true` 时出现）：键 = 脚本变量名
   * （PartName），值 = 该变量的当前值 —— **几何与非几何都在**（`Shape` /
   * `CompoundShape` / `string` / `number` / 普通对象）。
   *
   * 2026-12-14 修正：此前本字段转发的是 `ExecutionResult.outputs`（只有几何），
   * 于是 `const step = cad.exportStep(part)` 的 STEP 文本虽然已经在 runtime 的
   * `activeValues` 里，却拿不到（只能绕道 `exportModelSync` 再导一次）。现在
   * 与 `ExecutionResult.activeValues` 合并透出；同名时几何优先（同一变量不可能
   * 既是 Shape 又是别的）。
   *
   * 只关心几何的调用方请用 `outputs`，否则 `get(name)` 的结果需要窄化。
   */
  activeValues?: ReadonlyMap<string, unknown>
  /**
   * BREP 实体句柄映射（仅当 `opts.includeOutputs=true` 时出现）：键 = 脚本变量名，
   * 值 = { kernel: BrepEngineApi; solid: unknown }。用于直连 kernel.getVolume /
   * getCenterOfMass 等量测。
   */
  brepSolids?: ReadonlyMap<string, { kernel: unknown; solid: unknown }>
  /**
   * 变量 → 消费行号（2026-12-14 F6，仅当 `opts.includeOutputs=true` 时出现）：
   * `ExecutionResult.consumedAt` 的直连透出，供 `measureTerminals` 区分
   * 「别名变量」与「已消费的中间件」。
   */
  consumedAt?: ReadonlyMap<string, number>
  /** Trace handle table (`hN` → runtime object); only when `captureTraceObjects` was requested. */
  traceObjects?: ReadonlyMap<string, object>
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
  const runtime = createRuntime(ports, opts?.libs)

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

  const execResult: ExecutionResult = await runtime.execute(
    code,
    opts?.trace
      ? { trace: opts.trace, ...(opts.captureTraceObjects ? { captureTraceObjects: true } : {}) }
      : undefined,
  )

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
    diagnosticEntries: execResult.infoEntries ?? [],
    failedAt: execResult.failedAt,
    ...(measurements && measurements.length > 0 ? { measurements } : {}),
    ...(execResult.traceObjects ? { traceObjects: execResult.traceObjects } : {}),
    ...(opts?.includeOutputs ? {
      outputs: execResult.outputs,
      activeValues: mergeActiveValues(execResult.outputs, execResult.activeValues),
      brepSolids: execResult.brepSolids,
      ...(execResult.consumedAt ? { consumedAt: execResult.consumedAt } : {}),
    } : {}),
  }
}

/**
 * 合并「几何产物」与「非几何活跃值」为一张表。
 *
 * runtime 分两张表装值：`outputs`（Shape/CompoundShape）与 `activeValues`
 * （number/string/普通对象）。对外一个 `activeValues` 才符合它的名字，同名时
 * 以几何为准（同一变量不可能同时属于两边；真撞名说明 runtime 的登记有 bug，
 * 这里不掩盖，几何优先）。
 *
 * @param geometry - `ExecutionResult.outputs`，几何变量表。
 * @param scalars - `ExecutionResult.activeValues`，非几何叶子表（可缺省）。
 * @returns 只读并集：几何 + 非几何。
 */
function mergeActiveValues(
  geometry: ReadonlyMap<string, Shape | CompoundShape>,
  scalars: ReadonlyMap<string, unknown> | undefined,
): ReadonlyMap<string, unknown> {
  const merged = new Map<string, unknown>()
  for (const [name, value] of geometry) merged.set(name, value)
  if (scalars) {
    for (const [name, value] of scalars) {
      if (!merged.has(name)) merged.set(name, value)
    }
  }
  return merged
}
