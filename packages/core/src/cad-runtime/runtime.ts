/**
 * CadRuntime — 执行核心（L2 编排层）
 *
 * Direct-only execution: the runtime runs only the direct path
 * (extractMetadata → DirectExecutor → computeLiveShapes).
 *
 * 职责：
 * - 执行 .faijs 源码文本，产出 ExecutionResult（纯计算，不碰 store/DOM）
 * - 管理 statementCache 作为实例成员
 * - `cad` 只支持 BREP，不支持 mesh；mesh 在独立的 `cad_mesh` 命名空间。
 *   拓扑只在 BREP 面存在（只有 BREP 形状支持拓扑）；mesh 完全不支持拓扑。
 *   下文旧注释中的 auto/brep/mesh 执行模式是旧双链时代遗留措辞，不是现行能力。
 *
 * 不做的事（留给 browser host）：
 * - undo 快照
 * - SceneMutator.createPart / commitGeometry
 * - scriptStore 写入
 * - group/assembly 重建
 * - window.dispatchEvent / toast
 */

import type { TerminalShape } from '../lang/types'
import type { Shape } from '../shape/types'
import { BREP_TESS, BREP_HANDLE_TESS, DISPLAY_CROSSWALK } from '../shape/types'
import type { BrepChainState } from '../brep/brep-chain'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { PbrAppearance } from '../api/appearance'
import { getActiveBrepEngine, hasBrepEngine, getActiveBrepEngineId, peekActiveBrepEngine } from '../brep/engine/registry'
import { createOcctNamespace, createSmlibNamespace } from '../api/engine-namespaces'
import { analyzeEngineCompatibility, type EngineCheckReport } from './engine-check'
import { ensureOcctDefaultEngine } from '../brep/engine/adapters/occt'
import { ParseError } from '../lang/parse-error'
import type { SecurityPolicy } from '../lang/security-scanner'
import type { HostPorts } from './ports'
import { FaijsError } from '../api/faijs-error'
import type { DisplayMeshMode, KernelHandle, MeshInfo, TopologyLayoutInfo, TopologyLayoutStatus } from './kernel-mesh-handles'
import { clearOpEffects, formatNoEffectWarning, isNoEffect, takeOpEffects, type OpEffect } from '../api/internal/op-effect'
import { dynamicCountWarning, planInstances, type PlanInstance } from '../lang/plan-instances'
import { checkSketchStatements } from '../lang/check-sketch'
import { clearUnbuiltSketchBuilders, takeUnbuiltSketchBuilders } from '../sketch/builder'
import type { ExecutionStats, ExecutionFallbackReason } from './execution-stats'
export type { ExecutionStats, ExecutionPath, ExecutionFallbackReason } from './execution-stats'
import type { SelectorRuntimeData } from '../topology/build-selector-runtime'
import type { SelectorRuntime } from '../topology/types'
import { buildSolidTopologyRuntime, buildCompoundTopologyRuntime } from '../brep/brep-topology'
import type { SolidTopologyResult } from '../brep/brep-topology'
import { solidToShape } from '../brep/brep-ops'
import type { ImportModel } from '../shape/import-model'
import { DisplayCrosswalk, resolveDisplayFaceHit, type DisplayFaceHit } from '../topology/display-crosswalk'
import { buildTopologyFromMesh } from '../brep/brep-topology'
import type { BrepMeshResult } from '../brep/engine/types'
import { asPartName, type PartName, type ReferenceId } from '../identity'
import { DirectExecutor, type Namespaces, type DirectExecOpts } from './direct-executor'
import type { ExecBackendChoice } from './exec-backend'
import { ModuleRegistry, ModuleRegistryError, isRelativeSpecifier } from './module-registry'
import type { ModuleRunResult } from './module-registry'
import { computeLiveShapes, lineConsumes, blockConsumes, type KeepView } from './live-shapes'
import { recordMeasuredLine } from './measure-ops'
import { describeViolation, ConsumeTracker, type ConsumeRuleMode, type ConsumeRuleOptions } from './consume-rule'
import { extractMetadata, type UiMetadata, type OpDimMap } from '../lang/metadata-extractor'
import { applyUnitWraps } from '../lang/unit-wrap'
import type { StatementSummary } from '../lang/statement-summary'
import {
  configureBackends, configureGlobalBackends, CONTRACT_VERSION,
  createExecutionContext, clearLastExecutionContext, withExecutionContext, getRuntimeState, type ExecutionContext,
  assertContractVersion, type LibNamespace,
  type AssemblyKinematicsPose,
  configureTessellation, getTessellation, type TessellationDensity,
  configureTessellationTiming, getTessellationTiming, setNativeLifetime, type TessellationTiming,
  takeAssetDigests,
  takeRuntimeNoticeBatch,
  type RuntimeNoticeEntry,
  getMeasureMode, getMeasureSpecs, clearMeasurementBuffer, takeMeasurements, pushMeasurement, clearMeasuredNames, recordMeasuredNames,
  type ShapeMeasurement,
  isHandleLikeDisplayMode,
} from '../runtime-state'
import { coarseLinearDeflectionFor } from '../brep/effective-deflection'
import { NativeLifetime, releaseKernelHandle, type NativeLifetimeMode } from '../brep/native-lifetime'
import { getHandleTessDescriptor, isHandleTessShape, materializeTessellation, type BrepHandleTessDescriptor } from '../brep/deferred-tess'
import { admitCompatLib } from './admit-compat-lib'
import {
  assertLibDecl,
  type LibDecl,
  type LibDescription,
  type LibFunctionView,
  type LibsUnderEngine,
} from './lib-decl'
import { hasDualOp, dualOpMetaOf } from '../define-op'
import { solidVolumeOf } from '../measurement/solid-volume'
import { startOpTrace, type OpTraceEvent } from '../op-trace'
import { hasMeshOp } from './mesh-op-bridge'
import { computeLibId } from './lib-id'
import { computeContentKey, stableFingerprint } from './content-key'
import { SCRIPT_UNIT_GLOBALS, SCRIPT_ANGLE_CONVERSIONS } from '../units'
export { computeContentKey } from './content-key'
export { stableFingerprint } from './content-key'
import { isCompoundLike, brepOf, getSlot, ensureSlot, type CompoundShape } from '../shape'
import { journalOfShape } from '../topology/journal/shape-journal'
import { topoKeyForOrdinal } from '../topology/journal/naming-events'
import {
  referenceIdToTopoKey,
  registerSelectorRuntimeDisplayRows,
  seedDisplayReferences,
  topoKeyToReferenceId,
} from '../topology/journal/view-bridge'
import type { ExportedTopoKey, TopoKey } from '../topology/journal/types'
import { exportTopoKey, importTopoKey } from '../topology/journal/role'
import { shapeByExportName } from '../topology/journal/origin'
import { evolutionOf } from '../topology/evolution-query'
import { getShapeKind, isVolumetric } from '../shape-kind'
import { getBrepApi } from '../brep/handle-bridge'
import type { AssemblyBehavior, AssemblyDecl } from '../extra/ops/compound'
import type { PartNaming } from '../topology/naming/types'
import type { PmiItem } from '../api/pmi/types'
import { pmiOf } from '../api/pmi/registry'
import { buildPartNaming, type PartNamingInput } from '../topology/naming/build-naming'
import { faceRowToHint } from '../topology/naming/geom-hint'
import { scanDeterminism, type DeterminismViolation, type DeterminismPolicy } from '../lang/determinism-scanner'


// ── 装配变换死代码已删除 ──
// v8: applyPrecomputedTransform / eulerDegToMatrix3 / propagateTransform 已删除。
// 装配 pass 委托 executeDoAssemble（唯一真源），约束只存 face 数据、由 api/assembly 实时求解。

// ── 类型定义 ──

/**
 * A single validation error produced by CadRuntime.check.
 */
export interface CheckError {
  /**
   * The stage that produced the error.
   *
   * `'keep'` is **legacy**: keep directives are no longer validated as a
   * separate stage — misplaced keep (inside an argument object, or a
   * namespace-qualified `cad.keep(a)`) is rejected during extraction as
   * `E_STATEMENT`, surfacing under `'parse'`. The member stays in the union
   * for type compatibility and is never emitted.
   */
  stage: 'parse' | 'symbol' | 'reference' | 'keep' | 'security' | 'dimension' | 'sketch'
  message: string
  line?: number
  stmtId?: string
  /** Parse diagnostic code (e.g. E_CONTROL_FLOW, passed through from parser ParseError.code). */
  code?: string
  /** SecurityScanner rule ID (only when stage='security'; e.g. SEC_IDENT / SEC_SYNTAX / ...). */
  ruleId?: string
  /** Structured diagnostic details (e.g. dimension conflict sides). */
  details?: Record<string, unknown>
  /** Copy-pasteable fix hint when available (e.g. banned loop rewrite examples). */
  hint?: string
}

/**
 * The aggregated result of a CadRuntime.check dry run.
 */
export interface CheckResult {
  ok: boolean
  errors: CheckError[]
  warnings: string[]
  /** Structured warning entries with codes (for display filters; warnings stays complete). */
  warningEntries?: Array<{ code?: string; message: string }>
  /**
   * P3：`check` 期从语句摘要数出的草图实例（对象式 `cad.createSketch` + 链式 builder）。
   * 只有能折叠出字面量数量时才给 `count`；变量来的数量标 `dynamic:true` 且不填 count。
   */
  instances?: PlanInstance[]
  /**
   * A6：`check` 期数出的草图图元摘要（`rect 60×40`、`circle r5 (hole)`），CLI 打成
   * `sketch: …`。参数含变量/表达式时打 `kind ?`（不猜数字）。
   */
  sketch?: string[]
  /** Structured context for AI self-correction. */
  script?: {
    statements: number
    callees: string[]
    /**
     * 每条调用连同其命名空间来源（F2-import / 默认命名空间 / 本机函数）。
     * `callees` 只有裸 op 名、丢了这个来源，导致调用方无法区分 `cad.authorPart`
     * （拼错）与 `sm.authorPart`（`@faicad/*` 库调用）——unknown-op 守卫据此判定：
     * 带 `packageName` 的第三方库 op 不在 cad 静态符号表里是正常的，跳过校验。
     */
    calls?: Array<{ callee: string; namespace?: string; packageName?: string; local?: boolean; receiver?: string; line?: number }>
  }
  /**
   * Static per-statement engine compatibility report (kernel tags from the
   * cad map + `occt`/`smlib` namespaces). `partial` means smlib may reject the
   * concrete arguments — actual execution decides.
   */
  engine?: EngineCheckReport
}

/**
 * 拓扑来源类型 — 静态判定，不混用。
 * 当前契约：拓扑只在 BREP 面存在，只有 `cad` 的 BREP 形状支持拓扑；mesh（`cad_mesh`）
 * 完全不支持拓扑，没有 face/edge/vertex 拓扑表、没有 TopoRef。
 * - `brep`：现行唯一支持的 BREP 真拓扑（stepRuntimes），由 BREP solid 构建
 * - `primitive`：旧双链时代遗留值（primitive 假拓扑），已废弃/待删除，不是 mesh 拓扑能力
 * - `mesh`：旧双链时代遗留值（mesh 假拓扑），已废弃/待删除；mesh 不支持拓扑
 */
export type TopologySource = 'brep' | 'primitive' | 'mesh'

/**
 * 单个 part 的拓扑数据 — 由 ExecutionResult 携带，宿主从结果消费。
 *
 * 宿主不应再直接 import faijs 的拓扑构建函数（buildSelectorRuntime 等），
 * 而是从 ExecutionResult.topology 中读取。
 */
export interface PartTopology {
  /** partName 即 faijs 变量名（PartName，品牌型） */
  partName: PartName
  /** 拓扑来源（静态判定） */
  source: TopologySource
  /** 序列化的拓扑数据（可跨 Worker 传输） */
  data: SelectorRuntimeData
  /**
   * 2026-10-23 内容指纹（可选，本 runtime 自建条目才有）：该变量显示 mesh 几何的
   * contentKey（statementCache 同源）。指纹一致 → 同一 mesh 构建的拓扑必不变 →
   * 同 runtime 重复执行同几何时整体复用缓存条目，跳过 buildTopologyFromMesh
   * （真机收尾 135.6s 的首刀优化）。宿主 setTopology 写入的条目无此字段。
   */
  contentKey?: string
}

/** Per-part status of the legacy `PartTopology` in handle display mode (not TopoJournal). */
export type TopologyStatusValue = 'not-built' | 'display-layout-only' | 'ready' | 'unsupported'

/**
 * The result of a CadRuntime execution, carrying geometry, chain state, and
 * host-consumable topology data.
 */
export interface ExecutionResult {
  /**
   * Statement output cache (PartName → Shape or compound; includes the dual
   * front/back outputs of a split). UI query entry point listing every shape
   * variable — unregistered compounds returned by third parties (structural
   * test isCompoundLike) enter as well.
   */
  outputs: Map<PartName, Shape | CompoundShape>
  /** BREP 链状态（含逐 part solid 句柄） */
  brepChain: BrepChainState
  /** 终端几何列表 */
  terminals: TerminalShape[]
  /** 信息/警告列表 */
  infos: string[]
  /**
   * 结构化的同批诊断（方案 2026-12-14 F7）：与 `infos` **逐条对应、同序、同长度**，
   * 但每条带 `code`（`W_*` / `E_*`）、`severity` 与可选 `op`/`lineNo`。
   *
   * 为什么追加而不是替换：`infos` 是既有宿主/CLI 的消费面（纯文本），换成对象数组会
   * 打断所有消费方；而"能不能断言零告警"这件事必须靠 code——纯文本里没有可断言的东西，
   * 于是"三类静默告警"在 CI 侧等于不存在。
   */
  infoEntries?: RuntimeNoticeEntry[]
  /**
   * 本次执行读入的数据资产内容哈希（`fai.data`）：`key → 'sha256:<hex>'`。
   *
   * 复现性契约要求资产随内容寻址（同脚本 + 不同资产 ≠ 等价结果）；脚本指纹只覆盖
   * 源码，所以资产这一半必须单独带出来。无 `fai.data` 调用时缺省。
   */
  assetDigests?: Record<string, string>
  /** Per-output face-evolution snapshots (same as calling cad.evolution(output)); only present when recorded. */
  evolution?: Map<PartName, import('../topology/evolution-query').ShapeEvolution>
  /**
   * Trace handle table (`hN` → runtime object), populated only when
   * `ExecuteOptions.captureTraceObjects` is true alongside `trace`. Lets hosts
   * resolve selector signals against intermediate shapes that are no longer
   * reachable from `outputs` (e.g. reassigned variables).
   */
  traceObjects?: ReadonlyMap<string, object>
  /** 失败信息（如果执行中途出错）；lineNo 为 DirectExecutor 路径新增（§4.2 E-add，宿主按现状读前三个字段不破裂）；code 为原始错误码（如有，如 E_TOPO_NOT_FOUND / E_ARGS_FORM）；expr/varName 为 C1 新增——出错表达式片段与变量名，使宿主/Agent 无需人工二分定位。 */
  failedAt?: { index: number; callee: string; message: string; lineNo?: number; code?: string; expr?: string; varName?: string; details?: Record<string, unknown>; hint?: string }
  /** 逐终端的 BREP 实体（仅持有 solid 的终端出现在此表）。key 为终端 PartName。 */
  brepSolids?: Map<PartName, { solid: BrepHandle; kernel: BrepEngineApi }>
  /**
   * 拓扑数据 — 每个 part 的拓扑运行时。
   * key 为 PartName。
   * E13：由 ExecutionResult 携带，宿主从结果消费。
   * 拓扑来源静态判定：BREP 成功时 source='brep'，否则根据 part 类型判定。
   */
  topology?: Map<PartName, PartTopology>
  /**
   * Present only in handle display mode: per-part status of `ExecutionResult.topology`
   * (`PartTopology` availability). JSON-serializable object keyed by part name.
   * - `'not-built'`: no explicit selector runtime injected and none built (handle mode never
   *   builds legacy `PartTopology` from JS mesh arrays).
   * - `'display-layout-only'`: only a native display topology layout is available.
   * - `'ready'`: an explicit PartTopology was injected by the host via `setTopology`.
   * - `'unsupported'`: the kernel handle port has no native display topology layout.
   * This is NOT the `TopoJournal` status.
   */
  topologyStatus?: Record<string, TopologyStatusValue>
  /**
   * 拓扑命名数据 — 每个 part 的命名行（§3.7 of
   *
   * 宿主拾取到 Reference（序号）后 O(1) 反查命名行 → captureTopoRef 造 TopoRef。
   * BREP/primitive 完整（faceNaming 有 origin+role），mesh 只给 hint（role=''）。
   * 与 topology 并列、选择器 manifest 不改动；命名数据不进 topology-store。
   */
  naming?: Map<PartName, PartNaming>
  /**
   * 装配/分组结构 — 每个 compound 变量（group/assembly 产物）的成员变量名列表。
   * key 为 compound 变量名（PartName），value 为成员变量名列表。
   */
  compounds?: Map<PartName, PartName[]>
  /**
   * compound 显示名（2026-10-22）：`g.setName('...')` 写入的结构壳 `meta.name`，
   * 与 `compounds` 同键。跨线程经 protocol 的 WireCompound.name 带出（weapp /
   * electron 消费端显示组名与普通零件同口径）。无 setName 时为 undefined。
   */
  compoundNames?: Map<PartName, string>
  /**
   * F3（2026-10-15）：`cad.assembly` 声明面 — 脚本里每个 assembly 语句的声明
   * （name / memberNames / constraints / joints / solver + compound 引用）。
   *
   * 此前的缺口：约束/关节声明只存在 compound 的 behavior 槽，而 `getSlot` 未公开
   * 导出 → 宿主持不到声明。本字段把声明面提到结果一级，宿主据此做**纯求解**
   * （禁烘焙：不调 asm.solve()/do_assemble()，位姿只以 transform 数据在宿主侧
   * 流动）。`group` 产物（无约束/关节）不进本字段；无 assembly 语句时为 undefined。
   */
  assemblies?: AssemblyDecl[]
  /** 被 touch 声明的原地修改 Shape 的持有变量名（装配变换后 collectResult 填充，去重） */
  changed?: PartName[]
  /**
   * 活跃但非几何的值（keep-syntax 设计 §5.2，UI 可选消费）。
   * DAG 叶子且非 shape/compound：第三方测量/查询函数返回的 number/普通对象等。
   * 不进 terminals（terminals 只含几何，零回归）。
   */
  activeValues?: Map<PartName, unknown>
  /**
   * P3：装配运动副 per-member 位姿（键 = 成员名；含恒等链根），仅在含 joints 的
   * assembly solve 语句执行后出现。宿主从本字段读取（动画/导出），不新增返回值
   * 消费语义（asm.solve() 保持 R0 语句形态，与 do_assemble 现状一致）。
   */
  kinematics?: Map<PartName, AssemblyKinematicsPose>
  /**
   * 文件声明单位（unit-system §10.6）：load 语句读出的「文件自己声明的单位」，
   * key 为 PartName。元数据（宿主写进 sourceUnit、导出目标判定），不参与几何
   * 运算——坐标已是基准值，按它再缩放 = 双重换算。
   */
  detectedUnits?: Map<PartName, string>
  /**
   * P4（2026-12-05）：本次执行的倒角/圆角生效量（每条语句一条）。
   *
   * 「选了边、其实什么也没倒」是**静默错误**（选择器写错 / 边集为空 / 同一条边重复倒），
   * 几何没变、`run` 却成功。本字段把实测的「请求边数 / 体积差 / 面数差」交出去：
   * CLI 打一行 `ops: chamfer 8 edges -12.35 mm³`，零效果的条目同时进 `infos`
   * 作为 `W_OP_NO_EFFECT`（只报警，不阻断）。无此类语句时字段缺省。
   */
  effects?: OpEffect[]

  /**
   * 多零件降级零件数（fileid-container-and-nesting §5.4）：本批次 load op 曾读入
   * 多零件文件（多 solid STEP / 多 object 3MF）并只取第一个零件时，记 part → 原文件
   * 零件数（≥2）。宿主据此弹「该文件包含 N 个零件，当前仅加载第一个」警告。
   */
  multiPartCounts?: Map<PartName, number>
  /**
   * 导入模型结构（方案 2026-10-06-step-3mf-multipart-import-plan.md §5.5）—
   * 每个执行了 `cad.load` 的 part 的 ImportModel（零件身份表 + 装配层级 +
   * Bambu 视图）。单/多零件均登记（单零件 parts 长度 1）。宿主据此批量建
   * part / 消费装配结构，不再自行解析文件。
   */
  importModels?: Map<PartName, ImportModel>
  /**
   * 各 part 的 PMI 标注集合（方案 2026-10-31-faijs-pmi-design.md §7）。
   * 宿主据此渲染 3D PMI 标签（尺寸线、FCF 框、基准符号等）。
   * key 为 PartName；value 为该 part 上全部 PMI 标注列表。
   */
  pmi?: ReadonlyArray<{ part: PartName; items: readonly PmiItem[] }>
  /**
   * 执行路径观测（2026-10-19）：本轮走的是全量 / 增量 / 零变更，以及退化原因。
   *
   * **必填**：宿主需要它来判断「这次 update 是真增量，还是静默退化成全量」；
   * 可选字段会让新增构造点漏填而无人察觉（见 execution-stats.ts 文件头）。
   */
  execution: ExecutionStats
  /**
   * 全量测量结果（方案 2026-12-13 §3.4）：当 `setMeasureMode('all')` 或
   * `executeScript({ measure: true })` 开启时出现，包含**所有产生过的 shape 变量**
   * 的测量快照（不论是否已被消费），按 `consumedAt` 字段区分「已消费/未消费」。
   * 默认 `off` 时此字段不出现（兼容现有消费者）。
   */
  measurements?: ShapeMeasurement[]
  /**
   * 变量 → 消费行号（2026-12-14 F6）：`ConsumeTracker` 的当前世代快照。
   *
   * 名册（`measureTerminals`）用它区分「别名变量」（`let alias = b`，从未被消费，
   * 该进名册）与「已消费的中间件」（`let i = cad.cut(b, c)`，默认不进名册，除非
   * 调用方显式要 `includeConsumed`）。只读、不参与值语义。
   */
  consumedAt?: ReadonlyMap<string, number>
}

/**
 * Options controlling a single CadRuntime execution. All inputs are code text
 * or plain values — the engine's internal IR is never part of this surface.
 */
export interface ExecuteOptions {
  /** The parameter table. */
  params?: Record<string, unknown>
  /** 语句前钩子（用于 undo 逐语句快照）；参数为语句 id（sN）与语句下标 */
  beforeStatement?: (stmtId: string, index: number) => void
  /**
   * 语句后钩子（2026-10-23 stream preview）：每**成功**执行一个单元触发一次，
   * 允许返回 Promise（宿主可让出做背压，等宿主收下快照再继续）。
   * 参数为语句 id（`'s'+行号`）与行号。
   *
   * 契约：**best-effort**——钩子抛错只记 console.error、不终止执行
   * （预览通道故障不得杀死真实执行；失败单元不触发本钩子）。
   */
  afterStatement?: (stmtId: string, lineNo: number) => void | Promise<void>
  /**
   * 增量执行起点（兼容旧签名）：从指定位置开始顺序执行，
   * 之前的语句不进执行循环（缺省 0 = 全量执行）。
   */
  startIndex?: number
  /**
   * 拓扑构建开关（Phase 2.6）：
   * - 'auto'（默认）：为"在 BREP 链上"的终端自动构建 BREP 真拓扑
   * - 'brep'：为所有在 BREP 链上的输出构建拓扑（含非终端）
   * - 'off'：不自动构建（只返回宿主 setTopology 注入的拓扑）
   */
  topology?: 'auto' | 'brep' | 'off'
  /**
   * 拓扑构建总预算（2026-10-23 手办类模型超时放弃）。单位 ms，0 / 缺省 = 不限时。
   *
   * 手办类脚本（纯 3D 打印件：大量非均匀 scale 椭球等）在 brepkit 引擎上首次
   * 拓扑构建可能极慢（真机皮卡丘 14 终端 135.6s，根因见 test/manifest-timing.test.ts：
   * 非均匀 transform 打乱曲面参数化 → 显示 mesh 三角数暴涨 → extractFaceGeometry
   * 纯 JS 逐三角形提取成为热点）。这类模型不需要选面/装配 overlay 等拓扑操作。
   * 预算超时 → **整体放弃拓扑**（已建条目清空、execution.topologyDropped=true），
   * 宿主据此提示「该模型仅支持 3D 打印/查看，不支持常规拓扑操作」。
   */
  topologyTimeoutMs?: number
  /**
   * 主模块 key（相对项目根的路径，如 `src/assembly.faijs`；多文件 §4.5）。
   * 宿主执行某个文件时传入——主模块的相对 import 以此为解析基准；不传则视为
   * 位于项目根（存量单文件行为不变：无 key 时 `./x.faijs` 相对根解析）。
   */
  entryKey?: string
  /**
   * 执行护栏（§6.3 / D8，v1 可选、默认关闭）：**整轮超时**（覆盖 execute/append/update
   * 全程，含全部函数体重放），超时抛 {@link ExecutionLimitError}（E_EXEC_LIMIT）。
   * 防 `while(true)` 死循环挂死 worker/UI；不传则无超时（现状行为不变）。
   */
  executionTimeoutMs?: number
  /**
   * Read-only op call trace (M1, op-trace.ts): receives one event per
   * outermost op call executed during this run (evaluated args, result
   * handle, statement line / outputs). Zero overhead when omitted. A sink
   * throw propagates as an execution failure — never write to console.
   */
  trace?: (ev: OpTraceEvent) => void
  /**
   * Keep the reverse trace-handle table on the result (`traceObjects`). Implies
   * nothing when `trace` is absent. Retains references to produced objects for
   * the duration of the execution only.
   */
  captureTraceObjects?: boolean
}

// 执行护栏超时错误（§6.3 / D8）定义在独立叶子文件 execution-limit-error.ts，
// DirectExecutor（direct 路径单元循环内检查）与本文件共用；此处 import + re-export
// 保持宿主 import 面不变（module 路径 runWithFailureHandling 的 Promise.race 使用）。
export { ExecutionLimitError } from './execution-limit-error'
export { RuntimeConcurrentError } from './runtime-concurrent-error'

/**
 * Active execution entries by runtime id (diagnostic only; P1-4 allows concurrent
 * multi-runtime execution — each runtime owns an isolated ExecutionContext).
 */
const activeEntries = new Map<number, string>()
/** runtime id 分配器（仅用于错误信息定位，不参与任何语义判定）。 */
let nextRuntimeId = 1

/**
 * Thrown by CadRuntime.append when a newly appended statement references a
 * variable that is not in the persistent context — its producer was never
 * executed (cross-file reference to an unloaded part, or ctx cleared by
 * dispose). The host should upgrade to a full `execute(code)`.
 */
export class AppendPrefixError extends Error {
  constructor(
    /** The source statement id (sN) whose reference is missing. */
    readonly statementId: string,
    /** The referenced variable missing from the persistent ctx. */
    readonly missingVar: string,
  ) {
    super(
      `[faijs] append: prefix missing — statement "${statementId}" references ` +
      `"${missingVar}" which is not in the persistent context; ` +
      `run execute(code) for a full execution`,
    )
    this.name = 'AppendPrefixError'
  }
}

// ── CadRuntime ──

/** Shape 形状守卫（positions/indices 结构） */
function isShapeLike(v: unknown): v is Shape {
  return !!v && typeof v === 'object' && 'positions' in v && 'indices' in v
}

/** SelectorRuntime → SelectorRuntimeData：剥离 Map 字段（跨 Worker 传输用）。 */
function runtimeToData(rt: SelectorRuntime): SelectorRuntimeData {
  const {
    referenceMap: _referenceMap,
    referenceByNormalizedSelector: _referenceByNormalizedSelector,
    referenceByDisplaySelector: _referenceByDisplaySelector,
    faceReferenceByRowIndex: _faceReferenceByRowIndex,
    edgeReferenceByRowIndex: _edgeReferenceByRowIndex,
    vertexReferenceByRowIndex: _vertexReferenceByRowIndex,
    occurrenceIdByRowIndex: _occurrenceIdByRowIndex,
    faceReferenceMap: _faceReferenceMap,
    edgeReferenceMap: _edgeReferenceMap,
    vertexReferenceMap: _vertexReferenceMap,
    ...data
  } = rt
  return data as SelectorRuntimeData
}

export type { DeterminismPolicy }

/**
 * CadRuntime 构造选项（第 4 参；缺省全部可选）。
 *
 * direct 是唯一执行路径。security 透传给 DirectExecutor 与 extractMetadata
 * （A1/A2/A3 缺省 'strict'）。determinism 在 execute/append 前 对源码做 B 档
 * taint 扫描（缺省 'error'，见 docs/reproducibility-contract.md §3）。
 */
export interface CadRuntimeOptions {
  /** 安全策略档位（缺省 'strict'；透传给 DirectExecutor 与 extractMetadata） */
  security?: SecurityPolicy
  /**
   * 执行后端（缺省 'vm'；静态选定，无运行时回退）。'interpreter' 为无
   * `new Function`/eval 的 AST 解释器后端，供禁 eval 环境（weapp / 严格 CSP）
   * 使用。
   */
  execBackend?: ExecBackendChoice
  /**
   * 确定性扫描档位（缺省 'error'）。执行前对 .faijs 源码及其 import 的项目模块
   * / @faicad/* 库源码做 B 档 taint 扫描，违规按档位处理。库源码经
   * `ports.libLoader.loadSource` 获取（宿主未提供则跳过库扫描）。
   */
  determinism?: DeterminismPolicy
  /**
   * 全局三角化密度（宿主可调，proposal 2026-10-07）。缺省 2π/64 rad /
   * 0.1 mm。对应 OpenSCAD $fa（angularDeflection，弧度）/ $fs
   * （linearDeflection，mm）。per-primitive `segments` 仍优先于全局配置。
   */
  tessellation?: TessellationDensity
  /**
   * BREP 显示 mesh 三角化时机（方案 2026-10-21-weapp-tessellation-defer-plan）。
   * - `'eager'`（缺省）：每个 BREP op 产出即三角化（历史行为）。
   * - `'defer'`：op 产出不三角化（空 mesh + 延迟描述符）；结果收尾时只对**终端**
   *   按需物化，中间产物永不物化。物化参数与 eager 路径一致 ⇒ 拓扑 mesh 与显示
   *   mesh 同源（红线不破）。链切换（mesh-only op 消费 BREP 输入）与
   *   `topoMode:'brep'` 场景在分派/收尾处自动物化（方案 §2.2 兜底）。
   */
  tessellationTiming?: TessellationTiming
  /**
   * 语言级消费规则档位（方案 2026-11-08 §9；缺省 `'warn'`）：
   * - `'off'`：不检查（行为与改前一致）；
   * - `'warn'`：把"消费后再引用"收进 `ExecutionResult.infos`，不阻断执行；
   * - `'error'`：违规即抛 `ParseError(E_USE_AFTER_CONSUME)`。
   * 规则本身：消费点=最后一次合法引用，之后引用即错误（`keep()` 是唯一豁免）。
   */
  consumeRule?: ConsumeRuleMode
  /**
   * BREP handle lifetime mode (default `'eager'`, the historical behaviour):
   * - `'eager'`: when a variable slot is overwritten or a cache entry is evicted, the runtime
   *   decides "no other referent" from the solidCache registry view and
   *   releases the old handle at once. Shapes that escaped into array elements, nested
   *   objects or closures are outside that view and get freed into dangling handles.
   * - `'gc'`: a native object's lifetime follows JS reachability — overwrite and cache
   *   eviction only update the name registries and release nothing; the handle is released
   *   once the last Shape wrapper is unreachable and has been collected by the GC.
   *   Environments without `FinalizationRegistry` degrade to "no release until explicit
   *   teardown".
   */
  nativeLifetime?: NativeLifetimeMode
  /**
   * Display mesh ownership mode (orthogonal to `tessellationTiming`):
   * - `'arrays'` (default): legacy per-op eager/deferred JS typed arrays.
   * - `'handle'`: display tessellation stays in kernel-owned buffers; JS holds only
   *   `Shape.mesh: KernelHandle` + `MeshInfo`. Requires `HostPorts.kernelHandles` with a
   *   valid display `meshTransport` and a port that owns the active BREP engine
   *   (`supportsBrepEngine`); otherwise construction throws `E_HANDLE_DISPLAY_UNAVAILABLE`.
   */
  displayMeshMode?: DisplayMeshMode
}

// ── LOD 精化（方案 2026-10-28-weapp-tessellation-lod-design）─────────────────

/** 单个 part 的精化请求。 */
export interface RetessellateEntry {
  /** 终端变量名（PartName，与 outputs/terminals 同源）。 */
  partName: PartName
  /**
   * 目标密度；字段缺省时回落全局 `getTessellation()` 的数值。
   *
   * **`linearMode` 不继承全局**（缺省恒 'absolute'）：精化目标由调用方显式给出
   * （weapp 传 L1 = {2π/32, 0.1mm}）。若继承，weapp 全局的 'bbox-relative'
   * 会把「精化」变成再算一次粗档。
   */
  density?: TessellationDensity
}

/**
 * 单个 part 的精化结果。
 *
 * 判别联合而非「可选几何 + 可选原因」：跳过态一眼可辨，不存在
 * 「有 positions 但没 triangleCount」这种半个结果的形状。
 */
export type RetessellatePartResult =
  | {
      /**
       * 精化后的几何。与 runtime 内该 part 的**显示 shape 共用同一引用**
       * （规则 1：拓扑 mesh === 显示 mesh），跨线 / transfer 前必须先拷贝。
       */
      positions: Float32Array
      indices: Uint32Array
      /**
       * 内核（OCCT）节点法线，与 `positions` 逐顶点对齐（长度 = positions.length）。
       * 显示法线的唯一来源就是这一份：宿主 / 端侧不许再按位置重算（12-12 定论）。
       */
      normals: Float32Array
      triangleCount: number
    }
  | {
      /**
       * 静态判定：该 part 没有可精化的 BREP 显示几何（mesh 源零件：stl/3mf 导入，
       * 显示网格即源网格）。这是**已知状态**（拓扑来源静态可知），不是失败。
       */
      notApplicable: 'no-solid'
    }
  | {
      /**
       * 幂等判定（2026-10-29 精化磨盘）：该 part 的显示 mesh 已是目标密度的产物
       * 且未被任何人换过（引用同一），再精化必然复现同一结果——跳过重三角化，
       * 缓存一概不动。宿主把它当「已精化」处理，不是失败。
       */
      skipped: 'same-density'
    }

/**
 * Handle-mode refinement result (no JS coordinate arrays).
 *
 * Ownership: `mesh` is a **borrowed** view of the runtime-owned display handle
 * for that part (one logical reference held by `CadRuntime.displayMeshHandles`).
 * Callers that need an independent lifetime must call `port.retainMesh(mesh)`.
 */
/** One leaf occurrence of a compound output refined in handle mode (multi-part import). */
export interface RetessellatedHandleLeaf {
  leafIndex: number
  /** Leaf display name (child meta.name when present, else `<partName>:<leafIndex>`). */
  name: string
  color: [number, number, number] | null
  /**
   * Full appearance of the leaf (pure-data deep copy of `child.appearance`; `null` when the
   * child has no serializable appearance fields). Kept in sync with `color` (derived from
   * `appearance.color`) and present in every branch: fresh tessellation, same-density cache
   * hit, and no-solid.
   */
  appearance?: PbrAppearance | null
  /** Borrowed display mesh handle for this leaf; null when the leaf has no BREP solid. */
  mesh: KernelHandle | null
  meshInfo?: MeshInfo
  triangleCount: number
  skipped?: 'same-density'
  notApplicable?: 'no-solid'
  /** Handle-mode: display topology layout handle for this leaf's current mesh (never a TopoRef). */
  topology?: KernelHandle | null
  topologyLayoutStatus?: TopologyLayoutStatus
}

/** Deep-copy a JSON-safe appearance value; non-data values (functions/symbols) are dropped. */
function cloneAppearanceValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(cloneAppearanceValue)
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' || v === null) return v
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (val === undefined) continue
      const cloned = cloneAppearanceValue(val)
      if (cloned !== undefined) out[k] = cloned
    }
    return out
  }
  return undefined
}

/**
 * Build the plain-data appearance snapshot for a compound leaf from `child.appearance`.
 * Returns `null` when the child has no appearance or no data fields.
 */
function leafAppearanceOf(child: unknown): PbrAppearance | null {
  const raw = (child as { appearance?: unknown } | null | undefined)?.appearance
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === undefined) continue
    const cloned = cloneAppearanceValue(v)
    if (cloned !== undefined) out[k] = cloned
  }
  return Object.keys(out).length > 0 ? out as PbrAppearance : null
}

/**
 * Handle-mode refinement result (no JS coordinate arrays).
 *
 * Ownership: `mesh` is a **borrowed** view of the runtime-owned display handle
 * for that part (one logical reference held by `CadRuntime.displayMeshHandles`).
 * Callers that need an independent lifetime must call `port.retainMesh(mesh)`.
 * For compound outputs (`leaves` present) each leaf's `mesh` is likewise borrowed.
 */
export interface RetessellateHandlePartResult {
  partName: string
  mesh: KernelHandle | null
  meshInfo?: MeshInfo
  triangleCount: number
  skipped?: 'same-density'
  notApplicable?: 'no-solid'
  /**
   * Present when `partName` resolves to a compound output (no single solid): one entry
   * per child leaf, refined independently (multi-part `cad.load` handle mode).
   */
  leaves?: RetessellatedHandleLeaf[]
  /** Handle-mode: display topology layout handle for the part's current mesh (null when not built / N/A). */
  topology?: KernelHandle | null
  topologyLayoutStatus?: TopologyLayoutStatus
}

/** Shared density resolution for legacy retessellate and retessellateHandles. */
function resolveRetessellateDeflection(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  entryDensity: TessellationDensity | undefined,
  globalDensity: { linearDeflection: number; angularDeflection: number },
): ResolvedMeshDeflectionInternal {
  return entryDensity?.linearMode === 'bbox-relative'
    ? {
        linearDeflection: coarseLinearDeflectionFor(kernel, solid),
        angularDeflection: entryDensity?.angularDeflection ?? globalDensity.angularDeflection,
      }
    : {
        linearDeflection: entryDensity?.linearDeflection ?? globalDensity.linearDeflection,
        angularDeflection: entryDensity?.angularDeflection ?? globalDensity.angularDeflection,
      }
}

interface ResolvedMeshDeflectionInternal {
  linearDeflection: number
  angularDeflection: number
}

/** {@link RetessellatePartResult} 幂等跳过的判据记录（PartName 键，runtime 持有）。 */
export interface RefinedDensityRecord {
  /** 产出当前 mesh 的已解析角偏转（bbox-relative 不进这里——折算成绝对值）。 */
  angularDeflection: number
  /** 产出当前 mesh 的已解析线偏转（mm，绝对值）。 */
  linearDeflection: number
  /** 上次精化写进 meshShapeCache 的那份 mesh（引用同一性判据）。 */
  mesh: BrepMeshResult
}

/** 常见错误码 → 可执行提示（P1-2 hint 兜底表；未命中时给通用公式化提示）。 */
const FALLBACK_HINTS: Readonly<Record<string, string>> = {
  E_ARG_TYPE_MISMATCH: '检查实参类型与槽位声明：数值槽传有限数、形状槽传已建模的实体、角度槽传弧度（或 DEGREE(x)）。',
  E_TYPE_MISMATCH: '检查表达式类型是否与 op 参数槽匹配（数字/数组/对象/形状），不要传 undefined 或错误形状。',
  E_ARGS_POSITIONAL: '按 op 的位置参数顺序传参，或改传单个参数对象 `{ ... }`（两种写法二选一）。',
  E_ARGS_FORM: '实参形态不合法：用规范位置参数或完整参数对象，选项字段名要拼写正确。',
  E_VAR_REDECLARED: '同一作用域内变量名不能重复声明；换一个名字或先覆盖旧变量。',
  E_VAR_UNDEFINED: '变量尚未声明或拼写错误；先定义再引用（模块导入的变量要确认 export 列表包含它）。',
  E_INVALID_SHAPE_ID: '形状句柄已失效（常见原因：旧变量被覆盖释放、把越界数组元素当形状）；重新建模并直接引用当前变量。',
  E_CONSTRUCTION_FAILED: '内核无法按当前参数构造几何：检查尺寸/半径/倒角是否过大或自交，可先缩小参数再试。',
  E_KERNEL_ERROR: '内核操作失败：检查输入几何是否有效（isValid）、参数是否在可行范围内。',
  E_BOOLEAN_FAILED: '布尔运算失败：检查两操作数是否有重叠/共面退化，尝试 autoHeal 或微小错位。',
  E_BOOLEAN_INPUT_FAILED: '布尔输入无效：确认操作数是有效实体（非空壳/非纯面），并先用 isValid 校验。',
  E_BOOLEAN_TOOL_FAILED: '布尔工具体无效：确认 tool 是闭合实体且与 base 有明确相交关系。',
  E_CHAMFER_NO_EDGES: '至少选择一条边：传边选择器（如 ">Z"）或 cad.edges(shape)。',
  E_CHAMFER_NO_PER_EDGE: 'smlib 不支持逐边 chamfer；可改用整组边集合（full edge set）或在 OCCT 引擎运行。',
  E_CHAMFER_BAD_WIDTH: 'width/width1/width2 必须为正有限数，且小于相邻面最小尺寸的一半。',
  E_LOFT_CLOSED_SECTIONS: '闭合 loft 至少需要 3 个截面；两截面请去掉 closed。',
  E_LOFT_FAILED: 'loft 失败：检查各截面点数/绕向是否一致、是否位于不同平行平面。',
  E_LOFT_PLANAR_RULED_UNSUPPORTED: '纯平面直纹 loft 要求两截面顶点数一致且位于不同平行平面。',
  E_FILLET_NO_EDGES: '至少选择一条边：传边选择器或 cad.edges(shape)。',
  E_INVALID_FILLET_RADIUS: '圆角半径必须为正有限数，且不能超过相邻面的可行尺寸。',
  E_INVALID_THICKNESS: 'thickness 必须为正有限数且小于零件最小尺寸的一半。',
  E_NO_FACES: '至少给一个面（面选择器字符串，或 cad.faceRef(...) / cad.topo(...) 得到的拓扑引用）；闭口抽壳传全部外表面。',
  E_SHELL_FAILED: '抽壳失败：减小 thickness 或更换开口面，避免内壁自交。',
  E_INVALID_AXIS: 'axis 必须是非零有限向量，例如 [0, 0, 1]。',
  E_ROTATE_FAILED: '检查角度/轴是否为有限数，输入形状是否有效。',
  E_MIRROR_FAILED: '检查镜像平面 normal 为非零向量、at 为有限点。',
  E_OFFSET_FAILED: '偏移失败：减小距离，确认输入是有效实体。',
  E_VALIDATION_FAILED: '参数未通过校验：检查矩阵/配置是否符合文档约定。',
  E_TOPO_NOT_FOUND: '拓扑引用未命中：确认形状有命名角色表，且选择器/角色名在最近一次建模后仍有效。',
  E_TOPO_AMBIGUOUS: '选择器命中多个候选：改用更具体的角色名或拓扑引用。',
  E_TOPO_NO_ROLE_TABLE: '该形状没有可用的拓扑角色表（no-tracking）：将建模结果绑定到脚本顶层 Shape 变量，或避免未接入追踪的算子。',
  E_TOPO_DELETED: '该拓扑实体已被后续操作删除：重新从当前形状生成引用。',
  E_TOPO_UNKNOWN_KIND: '拓扑引用 kind 非法：只允许 face / edge / vertex。',
  E_TOPO_ORIGIN_LEGACY: '检测到旧行号 origin（如 s12）：faijs 不支持旧行号/字符串 origin，请将离线导出 JSON 迁移为变量名后经 importTopoKey 导入。',
  E_TOPO_ORIGIN_REBIND: '同名变量重绑仅允许以自身为写回目标（首位置实参）的派生几何操作，禁止绑定无关 Shape。',
  E_TOPO_ORIGIN_INVALID: '运行时 origin 必须是脚本 Shape 变量求值得到的 Shape 对象；禁止字符串、originKey、var:/stmt:/fcstd: 前缀或包装对象。',
  E_TOPO_ORIGIN_UNBOUND: '该 Shape 未注册导出变量名（匿名或 no-tracking）：只有绑定到脚本顶层变量的 Shape 才能导出拓扑引用。',
  E_TOPO_ORIGIN_AMBIGUOUS: '同一 Shape 注册了多个不同的导出变量名：拓扑身份不变量被破坏，请检查变量绑定。',
  E_TOPO_ORIGIN_UNRESOLVED: '导出 origin 变量名无法解析到对应的 Shape 对象：请确认该变量是当前脚本顶层的规范导出名并传入 importTopoKey 的 resolver。',
  E_TOPO_ROLE_INVALID: '拓扑角色结构非法：运行时 role 必须是 8 种结构化 Role 对象之一，且与目标 kind 匹配；外部 JSON 导入请先用 importTopoKey。',
  E_BREP_UNSUPPORTED: '该 op 需要特定内核：切换引擎，或改用当前引擎支持的等价 op。',
  E_UNITS_UNKNOWN: '单位不在支持表中：使用 setUnits 接受的长度单位（mm/cm/m/in 等）。',
  E_EXTRUDE_ZERO_HEIGHT: 'extrude 高度不能为 0：传非零高度（正/负决定方向）。',
  E_REVOLVE_BAD_ANGLE: 'revolve 角度需在 (0, 2π] 内（弧度；写 DEGREE(90) 表示 90°）。',
  E_OP_FAILED: '操作失败：检查实参与输入形状是否有效（isValid），必要时简化几何后重试。',
  E_PARSE_ERROR: '脚本语法错误：检查括号、引号、let/const 与调用写法。',
}

/**
 * 给没有显式 hint 的失败补一条可执行提示（P1-2 全覆盖兜底）。
 * @param code - 归一后的错误码（E_*）。
 * @param callee - 失败语句的 callee（用于通用提示定位）。
 * @returns 非空 hint 字符串。
 */
function fallbackHintForCode(code: string | undefined, callee: string): string {
  if (code !== undefined && FALLBACK_HINTS[code] !== undefined) return FALLBACK_HINTS[code]!
  const where = callee.length > 0 ? `cad.${callee}` : '当前语句'
  return `${where} 失败${code !== undefined ? `（${code}）` : ''}：检查参数类型/取值范围与输入形状是否有效；详见该 op 的参数说明。`
}

/**
 * CadRuntime is the execution core of the L2 orchestration layer.
 *
 * It executes a .faijs source text and produces an ExecutionResult
 * (pure computation that touches neither the scene store nor the DOM), manages
 * the statementCache as an instance member, and resolves shape references
 * internally. `cad` is BREP-only (mesh is the separate `cad_mesh` namespace);
 * topology exists only on BREP shapes. Hosts own undoing, scene mutation,
 * script-store writes, group/assembly rebuilding, and event dispatch.
 */
export class CadRuntime {
  /** The host-injected environment capabilities. */
  readonly ports: HostPorts
  /** direct 是唯一执行路径。保留属性以兼容外部读取。 */
  readonly executorMode = 'direct' as const

  /** 语句缓存（实例级，不再是模块单例）。key = 可命中的 PartName（stmt.id 即其首输出名） */
  private statementCache = new Map<PartName, {
    statementKey: string
    outputContentKey: string
    // P2：多零件 load 的输出是 CompoundShape（无 mesh）——整体缓存，
    // 宿主经 getCachedOutput 取回 compound 逐 part 渲染。
    output: Shape | CompoundShape
    /**
     * Handle display mode only: false when the entry holds an unmaterialized handle
     * descriptor shell (`shape.mesh` not yet resolved); the temp content key is a locator
     * only and never proves geometry reuse.
     */
    displayResolved?: boolean
  }>()

  /** 场景代码累积（三接口收敛：append 只传新行，faijs 累积全文使 id 按位置稳定 + DAG/keep 分析可见全场景）。 */
  private accumulatedCode: string | null = null

  /**
   * 2026-10-23 stream preview：**执行期活跃 meta**（collectLiveSnapshot 的输入）。
   * executeDirectText / appendDirectText / updateIncremental 在跑单元前写入；
   * 执行/update 被 withExecutionLock 串行化，钩子只在循环内读它，轮间残留无害。
   */
  private activeMeta: UiMetadata | null = null

  /**
   * 量纲声明的缓存（{@link buildOpDims} 的结果）。每条 extractMetadata 都要它
   * —— check() 与 execute/append/update 四条路径全都传，而构建要遍历整个 libs 表。
   * 失效点只有两处：构造（字段初始化）与 {@link registerLib}（libs 唯一写入点）。
   */
  private opDimsCache: OpDimMap | null = null

  // P0 增量闸门用：上次成功执行的指纹快照
  private lastParamsFingerprint: string | null = null
  private lastLibIdsFingerprint: string | null = null
  private lastHadKinematics = false

  /**
   * PartName → OCCT 实体句柄，跨 execute 存活，持有所有权（顶替释放/删除/dispose 的唯一操作对象）。
   * op 层通过 brepChain.solidCache 读写——该引用指向此持久 Map（见 ensureBrepChain）。
   */
  private solidCache = new Map<PartName, BrepHandle>()

  /**
   * 同密度精化的幂等记录（PartName 键，2026-10-29 精化磨盘修复）。
   *
   * 「meshShapeCache 里的 mesh 仍是上次精化写的那一份（引用同一）+ 目标密度
   * 相同」⇒ 重三角化必然复现同一结果，retessellateOne 直接跳过。失效不靠事件：
   * 显示 mesh 只要被重写（执行期 setSolidAndTess / defer 物化 / 更高密度精化），
   * meshShapeCache 里的引用必变，同一性判定自然失配，无需到处挂钩子。记录只持
   * mesh 引用（meshShapeCache 本就持有，零额外留存成本）。
   */
  private refinedDensityCache = new Map<PartName, RefinedDensityRecord>()

  /**
   * Handle-mode display mesh table: sole owner of one logical reference per part
   * for handles produced by `retessellateHandles`. Never written to BREP_TESS.
   */
  private displayMeshHandles = new Map<PartName, KernelHandle>()
  private handleRefineCache = new Map<PartName, {
    mesh: KernelHandle
    meshInfo: MeshInfo
    solid: BrepHandle
    linearDeflection: number
    angularDeflection: number
  }>()

  /** Display mesh ownership mode of this runtime instance (also mirrored into execCtx.state). */
  private readonly displayMeshMode: DisplayMeshMode

  /**
   * Handle-mode display topology layout handles (`kind:'topology'`), one logical reference per
   * display key. A layout binds strictly to one `(mesh.id, mesh.generation)`; when the mesh is
   * replaced the old layout is released BEFORE the old mesh.
   */
  private displayTopologyHandles = new Map<string, {
    topology: KernelHandle
    mesh: KernelHandle
    info: TopologyLayoutInfo
  }>()

  /** Monotonic display topology revision per display key (increments only on topology changes). */
  private displayTopologyRevisions = new Map<string, number>()

  /** Per-snapshot SelectorRuntime cache feeding production view-pick row registration. */
  private viewBridgeSelectors = new WeakMap<object, SelectorRuntime>()

  /** OCCT 内核引用（环境级单例，initOcctWasm() 幂等；mesh 模式为 null）。供顶替释放用。 */
  private kernel: BrepEngineApi | null = null

  /**
   * 网格实体句柄注册表（PartName → BrepHandle，方案 2026-10-01 §3.2）。
   *
   * **与 `solidCache` 并列且互不干扰**：网格零件永不进 BREP 链，BREP 实体也永不
   * 进本表。释放语义与 solidCache 对齐（覆盖不释放、delete/clear 释放）。
   */

  /**
   * 惰性初始化的 BREP 链：solidCache 引用实例持久 Map，kernel 取环境单例。
   * 首次需要时创建一次，跨 execute 复用（不再每次新建）。
   */
  private brepChain: BrepChainState | null = null

  /**
   * 实体缓存回灌出的 Shape（PartName 键，2026-12-03 BREP 缓存方案）。
   *
   * 命中态没有 `lastRun.outputs`——宿主重建显示/工程图输入时需要 Shape 本体，
   * 而 `solidCache` 只存句柄。这里是**回灌产物**的唯一索引：`hydrateBrep` 写入，
   * `dispose`/换工程释放时清空。执行路径不写它（执行产出的 Shape 在 ctx/statementCache）。
   */
  private hydratedShapes = new Map<PartName, Shape>()

  /**
   * 拓扑数据缓存：partName → PartTopology（实例级）
   * E13：宿主不再直接 import faijs 拓扑构建函数，而是从 ExecutionResult.topology 消费。
   * 拓扑构建由宿主在 execute 后调用 setTopology 注入（BREP 路径）或由加载时注入（mesh/primitive 路径）。
   */
  private topologyCache = new Map<PartName, PartTopology>()

  /**
   * 2026-10-23 命名指纹缓存（与 topologyCache 的 contentKey 同源）：拓扑
   * contentKey 不变 → buildPartNaming 结果不变 → 整体复用。dispose / update
   * 的 releasePartCaches 一并清。
   */
  private namingCache = new Map<PartName, { naming: PartNaming; contentKey?: string }>()

  /**
   * 2026-10-23 收尾归因：本轮 execute 内 buildBrepTopology 的构建统计
   * （fromMesh=复用显示 mesh / fromSolid=兜底 meshShape+manifest）。每次执行
   * 前重置（executeDirectText），collectDirectResult 收尾读入 collectTimings。
   */
  private __buildStats = { fromMesh: 0, fromSolid: 0 }

  /** 无 IR 执行器（DirectExecutor，T5 后唯一执行路径） */
  private readonly directExecutor: DirectExecutor

  /** Explicit per-runtime execution context (P1-4: currentStmt / pending* / backends isolated). */
  private readonly execCtx: ExecutionContext

  /** 实例 id（用于并发诊断定位）。 */
  private readonly runtimeId = nextRuntimeId++

  /** Run a synchronous body with this runtime's execution context active. */
  private runInCtx<T>(fn: () => T): T {
    return withExecutionContext(this.execCtx, fn)
  }

  /**
   * 同实例外部并发调用的 FIFO 串行队列尾指针与在队深度。
   * 同一实例的 execute/append/update/retessellate 共用持久 ctx / statementCache /
   * solidCache，绝不能让两个外部调用交错执行；排队串行化避免同实例并发串扰与竞态。
   */
  private execQueueTail: Promise<unknown> = Promise.resolve()
  private execQueueDepth = 0

  /** 安全策略档位（透传给 extractMetadata 与 DirectExecutor；缺省 'strict'） */
  private readonly securityPolicy: SecurityPolicy
  /** 确定性扫描档位（缺省 'error'；execute/append 前对源码做 B 档 taint 扫描）。 */
  private readonly determinismPolicy: DeterminismPolicy
  /** warn 档位下收集的确定性警告，合并进最终 ExecutionResult.infos。 */
  private determinismWarnings: string[] = []
  /** 语言级消费规则档位（§9；缺省 'warn'）。 */
  private readonly consumeRuleMode: ConsumeRuleMode
  /** warn 档位下收集的消费规则违规（每轮清空，合并进 ExecutionResult.infos）。 */
  private consumeWarnings: string[] = []
  /** BREP handle lifetime mode (default 'eager'; see {@link CadRuntimeOptions.nativeLifetime}). */
  private readonly nativeLifetime: NativeLifetime

  /**
   * Reserved binding names — only `'cad'`. Once the engine registers `cad`
   * (inside `createRuntime`), any subsequent `registerLib('cad', ...)` from
   * the host is rejected. The `_cadReserved` flag is set by `createRuntime`
   * immediately after the internal registration so the guard can distinguish
   * the engine's own first registration from a host's attempt to override.
   */
  private static readonly RESERVED_BINDINGS = new Set(['cad', 'cad_mesh', 'fai', 'occt', 'smlib'])
  /**
   * Reserved marker for the `cad` binding: set right after the engine's own
   * registration so the guard can tell it apart from a host override attempt.
   * @internal
   */
  _cadReserved = false
  /**
   * Reserved marker for the `cad_mesh` binding（方案 2026-12-15-api-split-brep-mesh
   * §6.5 规则 4）：与 `_cadReserved` 同款用途——区分引擎自身注册与宿主覆盖尝试。
   * @internal
   */
  _meshNsReserved = false
  /**
   * Reserved marker for the `fai` binding（方案 2026-12-15-script-facility-extension §4.3）：
   * 构造器与阵列原语是脚本面契约的一半，宿主覆盖它会让同一脚本在两家宿主上得到
   * 不同几何——与 `cad` 同级的保留名。
   * @internal
   */
  _faiReserved = false
  /**
   * Reserved marker for the engine-unique `occt` binding.
   * @internal
   */
  _occtNsReserved = false
  /**
   * Reserved marker for the engine-unique `smlib` binding.
   * @internal
   */
  _smlibNsReserved = false

  /** 宿主注册库（含 cad：由根门面 createRuntime 包装注入；注入编译产物 fn 的第二参 ns） */
  private readonly libs: Record<string, LibNamespace>
  /** 库内容身份表 (binding → content hash)，增量 key 用（B2，§7.3） */
  private readonly libIds = new Map<string, string>()
  /** import specifier → binding 映射（registerLib 的 packageName 声明；check ①.5 校验 specifier） */
  private readonly specifierToBinding = new Map<string, string>()
  /** 库级定位声明与来源（binding → { packageName, decl }），describeLib / libsUnder 读。 */
  private readonly libDecls = new Map<string, { packageName?: string; decl?: LibDecl }>()
  private readonly namespaces: Namespaces
  /** 默认命名空间绑定名（U10/R2）：根门面经 registerLib(binding, ns, {default: true}) 显式声明；
   *  缺省 'cad'（与 parser 缺省 defaultNs 一致）。namespace 字段缺省的语句归属该绑定。 */
  private defaultNsName = 'cad'

  /**
   * Register a library namespace. A version mismatch throws (no silent
   * degradation); afterwards compiled products may use the library via
   * `ns.<binding>.<callee>`. `cad` is registered the same way: the root facade
   * injects it through registerLib('cad', createApiNamespace(), { default: true }).
   * @param binding - the namespace binding name.
   * @param ns - the namespace object to register.
   * @param options - `{ default: true }` declares this binding as the default
   *   namespace (host-declared default binding name, U10/R2).
   */
  /**
   * Register a library namespace under a statement-level binding.
   *
   * Third-party libraries (no defineOp / no contractVersion) are admitted
   * through compatOp so bare functions cannot silently bypass the statement
   * boundary contract (B4, §4.3.3). The `autoLift` option controls this:
   *   - `true`  → bare functions are lifted via compatOp (brep-only, B4).
   *   - `false` → no lifting (the library's functions are used as-is; the
   *     built-in cad surface uses this since its ops already carry
   *     `DUAL_OP_META`).
   *   - omitted → inferred: `!hasDualOp(ns)`. Libraries that already declare
   *     dual-ops (cad) auto-lift `false`;
   *     all-bare-function libraries (sheetmetal, faijs-gears, faijs-fasteners) auto-lift `true`.
   *
   * The engine's built-in L3 surface is registered without `autoLift` by the
   * facade: inferred `false` (all ops carry `DUAL_OP_META`).
   * @param binding - the name scripts use to reach the namespace (e.g. 'cad').
   * @param ns - the library's export object.
   * @param options - registration hints. `packageName` declares the npm package
   *   backing this binding so `check()` can validate script import specifiers
   *   against registered libraries (specifier mismatch = hard check error).
   *   `lib` / `peers` carry the library-level `faijs.lib` declaration (定位属性)
   *   and its `peerDependencies`; they are validated at assembly time
   *   (`assertLibDecl`) and feed `fn.kernel ?? lib.platform` resolution.
   *   Kernel constraints are resolved at admission, i.e. only on the lifted path,
   *   so two unhonourable shapes are rejected: (a) any declaration while admitted
   *   WITHOUT lifting, (b) a non-empty `lib.platform` when the library also
   *   exports a dual-op without its own `kernel`.
   */
  registerLib(binding: string, ns: LibNamespace, options?: { default?: boolean; autoLift?: boolean; packageName?: string; lib?: unknown; peers?: Readonly<Record<string, string>> }): void {
    // Reserved binding guard (2026-10-13, extended 2026-12-15)：`cad`（实体面）与
    // `cad_mesh`（网格面）都是引擎内置保留名。引擎自身第一次注册时置对应 reserved
    // 标记；此后宿主的任何注册/覆盖尝试一律拒绝。
    const reserved =
      binding === 'cad' ? this._cadReserved
        : binding === 'cad_mesh' ? this._meshNsReserved
          : binding === 'fai' ? this._faiReserved
            : binding === 'occt' ? this._occtNsReserved
              : binding === 'smlib' ? this._smlibNsReserved
                : false
    if (CadRuntime.RESERVED_BINDINGS.has(binding) && reserved) {
      throw new Error(
        `E_CAD_RESERVED: "${binding}" is an engine-built-in reserved namespace. ` +
        'Hosts cannot register or override it. Use a different binding name ' +
        'for your custom library.',
      )
    }
    assertContractVersion(ns as unknown as { contractVersion?: number })
    // 库级定位声明：装配期校验（形态 / 引擎 id / 单向 peer 约束）后再解析函数级有效引擎。
    //
    // 来源两条：调用方显式传入（`lib` / `peers`），或按 `packageName` 走 loader 的既有
    // 读盘通道（`libMetaFor`，与自动装载同源同一次读盘）。显式传入优先——那是宿主覆盖
    // 声明的手段。少了这条回落，`registerLib(ns, { packageName })` 这条同样合法的装配
    // 路径会静默丢掉库自身 `package.json` 里的定位声明，`describeLib` 于是对调用方撒谎
    // ——「声明了却不生效」正是本批要消灭的那类 bug。
    const pkgName = options?.packageName
    const fromLoader =
      options?.lib === undefined && pkgName !== undefined
        ? this.ports.libLoader?.libMetaFor?.(pkgName)
        : undefined
    const decl = assertLibDecl(
      options?.lib ?? fromLoader?.lib,
      options?.peers ?? fromLoader?.peers,
      options?.packageName ?? binding,
    )
    // B4: admit bare (non-dual-op) library functions through compatOp when
    // autoLift is true (or inferred true — the library has no dual-op).
    // Hard ordering: assertLibConforms runs inside admitCompatLib BEFORE
    // wrapping — DUAL_OP_META hangs on the function object with
    // enumerable:false, and wrapping first would let bare functions silently
    // skip the strict validation pass (R8).
    // Naming (2026-09-23): library authors no longer declare face naming; every
    // bare function is admitted with the default unmodeled provenance (see
    // admit-compat-lib.ts).
    const lift = options?.autoLift ?? (!hasDualOp(ns as unknown as Record<string, unknown>) && !hasMeshOp(ns as unknown as Record<string, unknown>))
    // 引擎约束（库级 `faijs.lib.platform` 与函数级 `fn.kernel`）只在**提升通路**上落地：
    // admitCompatLib 包装裸函数并把解析后的有效内核写进 op 元数据，分派侧只读元数据。
    // 于是有两种「声明了却无法兑现」的形态，都在装配期当场拒绝——静默放行会让声明变成
    // 空话，而这正是本批要消灭的那类 bug。
    const nsEntries = Object.entries(ns as unknown as Record<string, unknown>)
    // legacy `fn.engines` 声明已彻底删除：装配期直接拒绝并指向 kernel。
    const legacyEngines = nsEntries
      .filter(([, v]) => {
        if (typeof v !== 'function' || dualOpMetaOf(v) !== undefined) return false
        return (v as { engines?: unknown }).engines !== undefined
      })
      .map(([name]) => name)
    if (legacyEngines.length > 0) {
      throw new Error(
        `[faijs] lib '${options?.packageName ?? binding}': function(s) ${legacyEngines.join(', ')} declare removed ` +
        "'engines' field; use fn.kernel = 'common' | 'occt' | 'smlib' instead",
      )
    }
    /**
     * **裸函数**上的 `fn.kernel`（`typeof v === 'function'` 且不带 `DUAL_OP_META`）。
     *
     * dual-op 的内核声明长在 op 自己的元数据里，由分派侧直接读——它**不经过**提升
     * 通路，所以与本开关无关，不能算进下面的「死声明」判定。把两者混在一起会误拒
     * 自带元数据的宿主命名空间：内置 `cad` 正是这种形态（平台 op 各有
     * `kernel`，而它以 `autoLift=false` 注册）。
     */
    const bareDeclared = nsEntries
      .filter(([, v]) => {
        if (typeof v !== 'function' || dualOpMetaOf(v) !== undefined) return false
        return (v as { kernel?: unknown }).kernel !== undefined
      })
      .map(([name]) => name)
    const libPlatform = decl?.platform ?? []
    if (!lift) {
      // 不提升 ⇒ 裸函数不是 op，没有元数据可挂 ⇒ 它的 `fn.kernel` 与库级 `platform`
      // 都是死声明（dual-op 不在此列，见上）。
      if (libPlatform.length > 0 || bareDeclared.length > 0) {
        const what = [
          ...(libPlatform.length > 0 ? [`faijs.lib.platform = [${libPlatform.join('/')}]`] : []),
          ...(bareDeclared.length > 0 ? [`fn.kernel on ${bareDeclared.join(', ')}`] : []),
        ].join(' and ')
        throw new Error(
          `[faijs] lib '${options?.packageName ?? binding}': ${what} declared, but the library is admitted ` +
            'WITHOUT lifting (autoLift=false) — the effective kernel is resolved at admission, which only ' +
            'exists on the lifted path. Register with autoLift: true (or declare faijs.autoLift: true), or drop ' +
            'the kernel declarations.',
        )
      }
    } else if (libPlatform.length > 0) {
      // 提升通路只包装裸函数：dual-op 自带元数据、注入不进去，所以它们必须自己声明 kernel。
      const uncovered = nsEntries
        .filter(([, v]) => {
          const meta = dualOpMetaOf(v)
          return meta !== undefined && meta.kernel === undefined
        })
        .map(([name]) => name)
      if (uncovered.length > 0) {
        throw new Error(
          `[faijs] lib '${options?.packageName ?? binding}': faijs.lib.platform = [${libPlatform.join('/')}] ` +
            `cannot cover dual-op function(s) ${uncovered.join(', ')} — a library-level platform is injected ` +
            'at admission, which only wraps bare functions; ops keep their own metadata. Declare `kernel` ' +
            'on those ops (or drop the library-level platform).',
        )
      }
    }
    const admitted = lift
      ? (admitCompatLib(ns as unknown as Record<string, unknown>, decl?.platform) as LibNamespace)
      : ns
    this.libs[binding] = admitted
    // libs 是量纲声明的唯一来源 ⇒ 注册新库后必须让缓存重建（否则新 op 的 paramDims 不可见）
    this.opDimsCache = null
    this.libDecls.set(binding, { packageName: options?.packageName, decl })
    this.libIds.set(binding, computeLibId(binding, ns as unknown as Record<string, unknown>))
    if (options?.packageName) {
      this.specifierToBinding.set(options.packageName, binding)
    }
    if (options?.default === true) {
      this.defaultNsName = binding
    }
    this.directExecutor.setNamespaces({ ...this.libs } as Namespaces)
  }

  /** The runtime's default namespace binding name (host-declared; 'cad' by default). */
  get defaultNs(): string {
    return this.defaultNsName
  }

  /**
   * 库调用方查询面（2026-10-14 §3.3 第 3 项）：回答「这个库需要什么内核」。
   *
   * 返回该库的库级定位（`role` / `conformsTo` / `platform`）+ 逐函数的**有效**内核
   * 与产物名。`kernel` 是装配期已解析的值（`fn.kernel ?? lib.platform 推导 ?? 'common'`），
   * 所以「未写 `fn.kernel` 的函数回报继承来的库级平台」是自动成立的——同一份声明
   * 只有一个视图，不存在两处各自维护。
   *
   * @param binding - the statement-level binding name used at registration.
   * @returns the library description, or `undefined` when no such binding is registered.
   */
  describeLib(binding: string): LibDescription | undefined {
    const ns = this.libs[binding]
    if (!ns) return undefined
    const meta = this.libDecls.get(binding)
    const functions: LibFunctionView[] = []
    for (const [name, value] of Object.entries(ns)) {
      if (typeof value !== 'function') continue
      const opMeta = dualOpMetaOf(value)
      functions.push({
        name,
        kernel: opMeta?.kernel,
        partial: opMeta?.partial,
        outputs: opMeta?.outputs,
      })
    }
    return {
      binding,
      packageName: meta?.packageName,
      role: meta?.decl?.role ?? 'library',
      conformsTo: meta?.decl?.conformsTo,
      platform: meta?.decl?.platform ?? [],
      functions,
    }
  }

  /**
   * 库调用方查询面（2026-10-14 §3.3 第 3 项）：回答「给定引擎，这个库的哪些函数可以调用」。
   *
   * 判定与 `backend-dispatch.ts#decidePath` 的静态规则同源（`kernel` 未声明或 'common' =
 * 全引擎可调；'occt' 在 occt 与 legacy brepkit 上可调；'smlib' 只在 smlib 上可调；
 * brep_mock 豁免），因此拒绝项与实际执行前的拒绝**必然一致**。
   * 只在确实被拒时给出 `reason`，可调项不带噪音字段。
   *
   * @param engineId - the BREP engine id to test against (e.g. `'occt'` / `'brepkit'`).
   * @returns callable / statically-rejected split for the given engine.
   */
  libsUnder(engineId: string): LibsUnderEngine {
    const callable: LibsUnderEngine['callable'] = []
    const rejected: LibsUnderEngine['rejected'] = []
    for (const [binding, ns] of Object.entries(this.libs)) {
      for (const [name, value] of Object.entries(ns ?? {})) {
        if (typeof value !== 'function') continue
        const kernel = dualOpMetaOf(value)?.kernel
        const allowed =
          kernel === undefined ||
          kernel === 'common' ||
          engineId === 'brep_mock' ||
          kernel === engineId ||
          (kernel === 'occt' && engineId === 'brepkit')
        if (allowed) {
          callable.push({ binding, name })
        } else {
          rejected.push({
            binding,
            name,
            reason: `requires kernel ${kernel} (requested=${engineId})`,
          })
        }
      }
    }
    return { engineId, callable, rejected }
  }

  /**
   * P4/P6 (unit-system D8): 汇总已注册 op 的量纲声明（callee → { paramDims, retDim }），
   * 供 extractMetadata 的 dimension pass 消费。键 = 脚本面 callee 名（含命名空间内成员名，
   * 如 `cad.box`）。未声明量纲的 op / 非 op 函数跳过。lang/ 不依赖 op 注册表——由本运行时
   * 在此注入，符合 D8「校验器怎么拿到声明」分层。
   */
  private buildOpDims(): OpDimMap {
    if (this.opDimsCache) return this.opDimsCache
    const out: OpDimMap = {}
    for (const [binding, ns] of Object.entries(this.libs)) {
      if (!ns || typeof ns !== 'object') continue
      for (const [name, value] of Object.entries(ns)) {
        if (typeof value !== 'function') continue
        const meta = dualOpMetaOf(value)
        if (!meta || (!meta.paramDims && !meta.retDim && !meta.spec && !meta.argKeys && !meta.argKeySpec)) continue
        out[`${binding}.${name}`] = {
          paramDims: meta.paramDims,
          retDim: meta.retDim,
          ...(meta.slotMap ? { slotMap: meta.slotMap } : {}),
          ...(meta.argNames ? { argNames: meta.argNames } : {}),
          ...(meta.spec ? { spec: meta.spec } : {}),
          ...(meta.dimCheck ? { dimCheck: meta.dimCheck } : {}),
          ...(meta.argKeys ? { argKeys: meta.argKeys } : {}),
          ...(meta.argKeySpec ? { argKeySpec: meta.argKeySpec } : {}),
        }
      }
    }
    this.opDimsCache = out
    return out
  }

  /**
   * Public accessor for the op dimension declarations built by {@link buildOpDims}
   * (unit-system G4): hosts need the same callee → { paramDims, retDim, slotMap }
   * map the dimension pass consumes so they can serialize with correct unit
   * literals without keeping a second copy of the table.
   *
   * @returns the op dimension map (paramDims / retDim / slotMap per op name).
   */
  getOpDims(): OpDimMap {
    return this.buildOpDims()
  }

  constructor(
    ports: HostPorts,
    libs: Record<string, LibNamespace> = {},
    options: CadRuntimeOptions = {},
  ) {
    this.ports = ports
    this.libs = libs
    this.namespaces = { ...libs } as Namespaces
    this.securityPolicy = options.security ?? 'strict'
    this.determinismPolicy = options.determinism ?? 'error'
    this.consumeRuleMode = options.consumeRule ?? 'warn'
    this.nativeLifetime = new NativeLifetime(options.nativeLifetime ?? 'eager')
    this.execCtx = createExecutionContext()
    const displayMeshMode = options.displayMeshMode ?? 'arrays'
    if (displayMeshMode !== 'arrays' && displayMeshMode !== 'handle' && displayMeshMode !== 'none') {
      throw new FaijsError('E_HANDLE_DISPLAY_UNAVAILABLE',
        `[faijs] displayMeshMode must be "arrays", "handle" or "none", got ${JSON.stringify(options.displayMeshMode)}`,
        { hint: 'displayMeshMode 只接受 "arrays"（默认，legacy JS 数组）、"handle"（内核句柄显示模式）或 "none"（句柄 BREP 所有权且默认不物化显示网格）。' })
    }
    this.displayMeshMode = displayMeshMode
    // Mirrored into this runtime's isolated execution context only (no global setter).
    this.execCtx.state.displayMeshMode = displayMeshMode
    if (isHandleLikeDisplayMode(displayMeshMode)) this.assertHandleDisplayModeAvailable()
    this.execCtx.state.scriptGlobals = { ...SCRIPT_UNIT_GLOBALS, ...SCRIPT_ANGLE_CONVERSIONS }
    if (options.tessellation) {
      this.runInCtx(() => configureTessellation(options.tessellation!))
      configureTessellation(options.tessellation)
    }
    if (options.tessellationTiming) {
      this.runInCtx(() => configureTessellationTiming(options.tessellationTiming!))
      configureTessellationTiming(options.tessellationTiming)
    }

    // P6/D7: register script-side unit constants (MM, INCH, DEGREE, …) on globalThis.
    // Both the VM backend (new Function resolves free identifiers from the global scope)
    // and the interpreter backend (env.ts reads globalThis[name] for S4_SAFE_GLOBALS)
    // need these values. Idempotent — safe to call across multiple runtime instances.
    const g = globalThis as Record<string, unknown>
    // 2026-12-18: DEGREE/RADIAN 同时注册为可调用角度构造器（DEGREE(59)）与
    // 旧数值常量（59 * DEGREE 经 valueOf 得到 π/180），详见 units.ts#SCRIPT_UNIT_GLOBALS。
    for (const [name, value] of Object.entries(SCRIPT_UNIT_GLOBALS)) {
      if (!(name in g)) g[name] = value
    }
    // 2026-12-14: 显式角度换算函数（toDegrees / toRadians）。与单位常量同一注册点，
    // 两个后端取到的是同一个函数对象；脚本里不写 `x / RADIAN`（那条被算子规则 D 拒绝）。
    for (const [name, fn] of Object.entries(SCRIPT_ANGLE_CONVERSIONS)) {
      if (!(name in g)) g[name] = fn
    }

    this.directExecutor = new DirectExecutor({
      namespaces: this.namespaces,
      setSolid: (partName, solid, shape) => { this.setSolidAndTess(partName, solid, shape) },
      security: this.securityPolicy,
      executionContext: this.execCtx,
      ...(options.execBackend !== undefined ? { execBackend: options.execBackend } : {}),
    })

    // P2：装配全局 backends（api 层经 getBackends() 取资源）。
    this.claimBackends()
  }

  /**
   * Static capability gate for `displayMeshMode: 'handle'` (called at construction and again
   * before execution once the active BREP engine is known). Any failure throws
   * `E_HANDLE_DISPLAY_UNAVAILABLE`; there is no try/catch fallback to arrays.
   * @param kernel - resolved active BREP engine API (peeked from the registry when omitted).
   */
  private assertHandleDisplayModeAvailable(kernel?: BrepEngineApi | null): void {
    const mode = this.displayMeshMode
    const port = this.ports.kernelHandles
    if (!port) {
      throw new FaijsError('E_HANDLE_DISPLAY_UNAVAILABLE',
        `[faijs] displayMeshMode "${mode}" requires HostPorts.kernelHandles (a kernel mesh handle port)`,
        { hint: `宿主未注入 HostPorts.kernelHandles：displayMeshMode "${mode}" 必须由内核端口提供句柄能力；未升级宿主保持 displayMeshMode:"arrays"。` })
    }
    const transport = (port.capabilities as { meshTransport?: unknown } | undefined)?.meshTransport
    if (transport !== 'native-buffer' && transport !== 'wasm-memory-view' && transport !== 'chunk') {
      throw new FaijsError('E_HANDLE_DISPLAY_UNAVAILABLE',
        `[faijs] displayMeshMode "${mode}": kernelHandles.capabilities.meshTransport ${JSON.stringify(transport)} is not a supported display transport`,
        { hint: 'meshTransport 必须是 "native-buffer" / "wasm-memory-view" / "chunk" 之一，且与 adapter 实现一致。' })
    }
    const active = kernel === undefined ? (peekActiveBrepEngine()?.primitives ?? null) : kernel
    if (active === null) {
      throw new FaijsError('E_HANDLE_DISPLAY_UNAVAILABLE',
        `[faijs] displayMeshMode "${mode}": no active BREP engine is resolved yet (register the engine before createRuntime)`,
        { hint: `先在宿主装配阶段注册并解析当前 BREP 引擎（registerOcctBrepEngine 等），再以 displayMeshMode:"${mode}" 创建 runtime。` })
    }
    if (typeof port.supportsBrepEngine !== 'function' || !port.supportsBrepEngine(active)) {
      throw new FaijsError('E_HANDLE_DISPLAY_UNAVAILABLE',
        `[faijs] displayMeshMode "${mode}": HostPorts.kernelHandles does not wrap the active BREP engine (supportsBrepEngine returned false)`,
        { hint: 'kernelHandles 端口必须包装为当前 faijs BREP 引擎供算的同一个内核实例（shape 句柄域一致）。' })
    }
  }

  /**
   * 认领全局 backends 配置（P2 修复）：全局 backends 是单例，任何 runtime 创建都会
   * 覆盖它——后创建的实例（如预览用 mesh runtime）会把 mode/kernel getter 指向自己，
   * 先前 runtime 的后续 execute 会被静默劫持（dispatch 走错槽、缓存键漂移、
   * 顶替释放旧 BREP 句柄后拓扑重建撞上悬空句柄）。因此除构造外，每个执行入口
   * （execute，所有执行路径的汇聚点）都必须先重新认领本实例的配置。
   *
   * ⚠️ 并发交错执行多个 runtime **仍会互踩**——这条限制现在由全局执行态锁强制
   * （{@link withExecutionLock}）：第二个 runtime 在他人执行态时抛
   * {@link RuntimeConcurrentError}（E_RUNTIME_CONCURRENT），不再"尽力而为"。
   * 用户已裁决不允许并发（开发计划 §4.7 C1）。
   * ⚠️ getter 的 this 指向所在对象字面量，用箭头闭包捕获实例（避免 no-this-alias）。
   */
  private claimBackends(): void {
    const brepChainOf = (): BrepChainState | null => this.brepChain
    const portsOf = (): HostPorts => this.ports
    const backends = {
      contractVersion: CONTRACT_VERSION,
      config: {
        get brepEngineId() {
          return getActiveBrepEngineId()
        },
        get hostEnv() {
          return portsOf().hostEnv
        },
        get scriptExportPolicy() {
          return portsOf().scriptExportPolicy
        },
      },
      kernel: {
        get brep() {
          return brepChainOf()?.kernel ?? null
        },
        get csg() {
          return portsOf().csg
        },
        get sdf() {
          return portsOf().sdf
        },
      },
      fonts: this.ports.fonts,
      texture: this.ports.texture,
      assets: this.ports.assets,
      events: this.ports.events,
      handleCounter: this.ports.handleCounter,
      kernelHandles: this.ports.kernelHandles,
      discardHandles: (handles: ReadonlySet<unknown>) => this.discardFailedStatementHandles(handles),
      cad: this.namespaces.cad,
    }
    this.runInCtx(() => {
      configureBackends(backends)
      // Per-runtime handle liveness registry (isolated in the execution context).
      setNativeLifetime(this.nativeLifetime.active ? this.nativeLifetime : null)
    })
    // 兼容直调 api（无执行上下文）：全局兜底也装配同一份，确保 execute 之后在宿主侧
    // 调用 projectViewSvg / getBrepApi 等纯 api 函数仍能取到内核。
    configureGlobalBackends(backends)
  }

  /**
   * 确保持久 BREP 链存在（惰性初始化）。
   * 引擎从注册表取当前 BREP 引擎（宿主装配时注册）；无引擎 → kernel 为 null。
   * OCCT 是内置默认引擎：宿主未注册任何引擎时自动装配 OCCT——现有宿主无需改动即
   * 恢复默认 BREP 行为；换引擎仍是静态的（装配期注册其它引擎即可）。
   */
  private async ensureBrepChain(): Promise<BrepChainState> {
    if (this.brepChain) return this.brepChain
    await ensureOcctDefaultEngine()
    const engine = !hasBrepEngine() ? null : await getActiveBrepEngine()
    const kernel = engine?.primitives ?? null
    this.kernel = kernel
    // Static handle-display gate recheck once the active engine is resolved (engine switch or
    // first resolution). Never a runtime fallback to arrays.
    if (isHandleLikeDisplayMode(this.displayMeshMode)) this.assertHandleDisplayModeAvailable(kernel)
    // 'gc' mode: once a handle has been collected by the GC, withdraw the solidCache name
    // entries registered under that bare handle.
    this.nativeLifetime.bind((handle) => this.onNativeCollected(handle))
    this.brepChain = {
      solidCache: this.solidCache,
      kernel,
      meshShapeCache: new Map<PartName, BrepMeshResult>(),
    }
    return this.brepChain
  }

  // ── 公开入口：execute / append / update（输入一律是代码文本，IR 在引擎内部） ──

  /**
   * 取全局执行态锁并运行 `fn`（C1 + 同实例外部并发 FIFO 串行化）。
   * - 跨实例并发 → 抛 {@link RuntimeConcurrentError}（`E_RUNTIME_CONCURRENT`）。
   * - 同实例外部并发调用 → 进入本实例 FIFO 队列依次执行，不交错（共享持久 ctx /
   *   currentStmt / pending* 队列不再互相串扰）。排队期间锁由本实例连续持有，避免
   *   队首释放锁与下一任务取锁之间的微任务窗口被其它 runtime 插入。
   * - 内部增量路径（updateIncremental 等）走 executeDirectText/appendDirectText 直接调用，
   *   不重复进入本方法，故同实例 FIFO 不会与内部调用死锁。
   *
   * 空闲实例刻意**同步**取锁（在第一个 await 前设置 executingRuntimeId）：这样
   * `runtimeA.execute(...)` 尚未 await 时紧接着调 `runtimeB.execute(...)` 必然被拒绝，
   * 行为可确定、可测试。
   * @param entry - 入口名（execute / append / update / retessellate），仅用于错误信息。
   * @param fn - 实际执行体。
   * @returns fn 的结果；队列排空后释放全局锁。
   */
  /**
   * Per-instance FIFO serialization (P1-4): concurrent calls on the SAME runtime
   * are queued so the persistent ctx is never interleaved; different runtimes are
   * allowed to run concurrently because each owns an isolated ExecutionContext.
   * @param entry - 入口名（execute / append / update / retessellate），仅用于诊断。
   * @param fn - 实际执行体。
   * @returns fn 的结果；队列排空后释放本实例的活动标记。
   */
  private withExecutionLock<T>(entry: string, fn: () => Promise<T>): Promise<T> {
    const schedule = (startBody: () => Promise<T>): Promise<T> => {
      this.execQueueDepth++
      if (this.execQueueDepth === 1) activeEntries.set(this.runtimeId, entry)
      const releaseIfDrained = () => {
        this.execQueueDepth--
        if (this.execQueueDepth === 0) activeEntries.delete(this.runtimeId)
      }
      const p = startBody().then(
        (v) => { releaseIfDrained(); return v },
        (e) => { releaseIfDrained(); throw e },
      )
      this.execQueueTail = p.then(() => undefined, () => undefined)
      return p
    }

    if (this.execQueueDepth === 0) {
      return schedule(() => {
        try { return fn() } catch (e) { return Promise.reject(e) }
      })
    }

    // 同实例已有在队/在跑任务：排到队尾 FIFO 执行。
    const prevTail = this.execQueueTail
    return schedule(() => prevTail.then(() => fn()))
  }

  /** 当前活动执行入口（唯一活动时为其入口名；多个 runtime 并发时为 null）。 */
  static get executingEntry(): string | null {
    if (activeEntries.size !== 1) return null
    return [...activeEntries.values()][0] ?? null
  }

  /**
   * 轮末清扫（2026-10-27，方案 E）：GC-less 引擎（smlib）的登记表里，除
   * solidCache / 网格实体之外的句柄都是本轮不再被任何持有者引用的垃圾——op 内
   * 中间体、布尔副本、变换/挤出临时体（`release` 是 no-op，它们永不自行释放）。
   * 执行（全量 execute / 增量 append / update）结果收集完成后调用一次，泄漏不再
   * 跨轮累积。GC 型引擎（brepkit/occt）不实现 `releaseAllExcept` → 直接跳过。
   * keep 集合 = solidCache 全部句柄 + 网格实体句柄（唯一跨轮存续的句柄持有者；
   * statementCache/brepSolids/topology 引用的都是同一批句柄或 hash 数字）。
   */
  private sweepGcLessTransients(): void {
    const k = this.kernel
    if (!k?.releaseAllExcept) return
    // 'gc' mode: escapeHandleSet already includes every handle held by a wrapper — their
    // lifetime belongs to the GC, so they must not be swept as "not in a registry = garbage"
    // (Shapes that escaped into arrays / nested objects are exactly that kind).
    k.releaseAllExcept(this.escapeHandleSet())
  }

  /**
   * 当前跨语句存续的句柄集合（escapePtrs）= solidCache 全部句柄 + 网格实体句柄
   * （'gc' 档下再加上全部被 wrapper 持有的数值句柄）。
   * per-statement pop 时，帧内 track 过但不在此集合的 owned 句柄一律释放。
   */
  private escapeHandleSet(): Set<number> {
    const keep = new Set<number>()
    for (const h of this.solidCache.values()) keep.add(h as unknown as number)
    if (this.nativeLifetime.active) {
      for (const h of this.nativeLifetime.wrappedHandles()) keep.add(h)
    }
    return keep
  }

  /**
   * 构造 per-statement 作用域 hooks（F15）：beforeStatement push 空帧，afterStatement
   * pop 并释放本帧未逃逸的临时 owned。与调用方传入的 before/after hooks 组合（先调
   * scope hook，再调调用方 hook）。GC 型引擎不实现 __pushStatementScope → 本方法返回
   * 透传 hooks（no-op）。
   */
  private wireScopeHooks(opts: ExecuteOptions | undefined): {
    beforeStatement?: (stmtId: string, lineNo: number) => void
    afterStatement?: (stmtId: string, lineNo: number) => void | Promise<void>
  } {
    const k = this.kernel
    if (!k?.__pushStatementScope) {
      return { beforeStatement: opts?.beforeStatement, afterStatement: opts?.afterStatement }
    }
    const push = k.__pushStatementScope.bind(k)
    const pop = k.__popStatementScope!.bind(k)
    return {
      beforeStatement: (stmtId, lineNo) => {
        push(stmtId)
        opts?.beforeStatement?.(stmtId, lineNo)
      },
      afterStatement: (stmtId, lineNo) => {
        pop(this.escapeHandleSet())
        return opts?.afterStatement?.(stmtId, lineNo)
      },
    }
  }

  /**
   * 全量测量钩子（方案 2026-12-13 §3.4）：包装 scopeHooks 的 afterStatement，
   * 在每条成功语句执行后采集产出的 shape 测量快照。仅当 `measureMode !== 'off'` 时生效。
   *
   * 采集逻辑：读取 DirectExecutor 的 ctx 中该语句写入的变量，对 shape 变量调用
   * 内核测量 API（volume/COM/bbox/area/counts），结果 push 到 measurementBuffer。
   * 采集失败降级为缺项，不阻断执行（best-effort）。
   */
  private wireMeasuredHook(
    hooks: { beforeStatement?: (stmtId: string, lineNo: number) => void; afterStatement?: (stmtId: string, lineNo: number) => void | Promise<void> },
    meta: UiMetadata,
  ): { beforeStatement?: (stmtId: string, lineNo: number) => void; afterStatement?: (stmtId: string, lineNo: number) => void | Promise<void> } {
    const userAfter = hooks.afterStatement
    return {
      ...(hooks.beforeStatement ? { beforeStatement: hooks.beforeStatement } : {}),
      afterStatement: (stmtId: string, lineNo: number) => {
        const pending = userAfter?.(stmtId, lineNo)
        const line = meta.lines.find((l) => l.line === lineNo)
        if (line) recordMeasuredLine(line, meta.argSources)
        return pending
      },
    }
  }

  private wireMeasureHook(
    hooks: { beforeStatement?: (stmtId: string, lineNo: number) => void; afterStatement?: (stmtId: string, lineNo: number) => void | Promise<void> },
    meta: UiMetadata,
  ): { beforeStatement?: (stmtId: string, lineNo: number) => void; afterStatement?: (stmtId: string, lineNo: number) => void | Promise<void> } {
    if (this.runInCtx(() => getMeasureMode()) === 'off') return hooks
    const de = this.directExecutor
    const userAfter = hooks.afterStatement
    return {
      ...(hooks.beforeStatement ? { beforeStatement: hooks.beforeStatement } : {}),
      afterStatement: (stmtId: string, lineNo: number) => {
        // 先调原有钩子（scope pop + user hook），并保留其 Promise 供执行器背压 await。
        const pending = userAfter?.(stmtId, lineNo)
        // 采集测量快照：找到该语句的 writes，对 shape 变量做测量
        try {
          const stmt = meta.lines.find((l) => l.line === lineNo)
          const writes = stmt?.outputs ?? []
          for (const w of writes) {
            const v = de.getCtxVar(w)
            if (!v || typeof v !== 'object') continue
            // 只测 shape（有 positions/indices 结构）或 compound
            const isShape = 'positions' in (v as Record<string, unknown>) || 'indices' in (v as Record<string, unknown>)
            if (!isShape) continue
            const m = this.measureShape(w, lineNo, v as Shape)
            if (m) {
              pushMeasurement(m)
              recordMeasuredNames([w])
            }
          }
        } catch {
          // best-effort: 采集失败不阻断执行
        }
        return pending
      },
    }
  }

  /**
   * 对单个 shape 做测量快照（best-effort：拿不到的项留 undefined）。
   */
  private measureShape(name: string, producerLine: number, shape: Shape): ShapeMeasurement | undefined {
    // 只在有 mesh 数据时才测量
    const positions = shape.positions
    const indices = shape.indices
    if (!(positions instanceof Float32Array) || !(indices instanceof Uint32Array)) return undefined

    const specs = getMeasureSpecs()
    const wants = (key: 'volume' | 'centerOfMass' | 'bbox' | 'area' | 'counts'): boolean =>
      specs === undefined || specs.includes('all') || specs.includes(key)

    // 包围盒从 positions 直接算（仅在被请求时扫描）
    let bbox: { min: [number, number, number]; max: [number, number, number] } | undefined
    if (wants('bbox')) {
      let minX = Infinity, minY = Infinity, minZ = Infinity
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
      for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!
        if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z
        if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z
      }
      if (Number.isFinite(minX) && Number.isFinite(maxX)) {
        bbox = { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      }
    }

    // 尝试从 BREP 内核获取更精确的测量值
    let volume: number | undefined
    let centerOfMass: [number, number, number] | undefined
    let area: number | undefined
    let faces: number | undefined
    let edges: number | undefined
    let vertices: number | undefined
    let engine: 'occt' | 'manifold' | 'none' = 'manifold'

    try {
      const solid = brepOf(shape) as BrepHandle | undefined
      if (solid !== undefined && solid !== null) {
        engine = 'occt'
        const kernel = getBrepApi()
        if (wants('volume')) try { volume = solidVolumeOf(kernel, solid) } catch { /* best-effort */ }
        if (wants('centerOfMass')) try { const com = kernel.getCenterOfMass(solid); centerOfMass = [com.x, com.y, com.z] } catch { /* best-effort */ }
        if (wants('area')) try { area = kernel.getSurfaceArea(solid) } catch { /* best-effort */ }
        if (wants('counts')) {
          try {
            const sub = kernel.getSubShapes(solid, 'face')
            faces = sub.length
          } catch { /* best-effort */ }
          try {
            const sub = kernel.getSubShapes(solid, 'edge')
            edges = sub.length
          } catch { /* best-effort */ }
          try {
            const sub = kernel.getSubShapes(solid, 'vertex')
            vertices = sub.length
          } catch { /* best-effort */ }
        }
      }
    } catch { /* best-effort: 内核不可用时只给 mesh 层的 bbox */ }

    // 从 mesh 估算面数（每个三角形算一个面，简化版）
    if (wants('counts') && faces === undefined && indices) {
      faces = Math.floor(indices.length / 3)
    }

    return {
      name,
      producerLine,
      engine,
      values: {
        ...(volume !== undefined ? { volume } : {}),
        ...(centerOfMass !== undefined ? { centerOfMass } : {}),
        ...(bbox ? { bbox } : {}),
        ...(area !== undefined ? { area } : {}),
        ...(faces !== undefined ? { faces } : {}),
        ...(edges !== undefined ? { edges } : {}),
        ...(vertices !== undefined ? { vertices } : {}),
      },
    }
  }

  /**
   * 语言级消费规则入参（§9）：把 activeMeta 的语句摘要 + keep 视图交给
   * DirectExecutor，逐单元做 R-B 检查 / R-A 登记。
   *
   * `keep` 的 `functionBody` 读 DirectExecutor.keepByLine——函数体 `exec.keep`
   * 是执行期登记的，必须取当时的值（与 computeLiveTerminals 同一口径）。
   * @param meta - 本轮 activeMeta
   * @returns 规则入参；档位 'off' 或无执行器时 undefined（规则关闭）
   */
  private consumeRuleOpts(meta: UiMetadata): ConsumeRuleOptions | undefined {
    if (this.consumeRuleMode === 'off') return undefined
    const de = this.directExecutor
    if (!de) return undefined
    this.consumeWarnings = []
    return {
      mode: this.consumeRuleMode,
      lines: meta.lines,
      keep: {
        declared: () => meta.keep,
        functionBody: (lineNo) => de.getKeepByLine(lineNo),
      },
      onViolation: (v) => {
        this.consumeWarnings.push(describeViolation(v, 'warn'))
      },
      // R-C 释放（§9.5）：句柄/派生缓存的所有权在 runtime，ctx 键由执行器随后删。
      onConsumed: (names) => {
        this.releasePartCaches(names.map((n) => asPartName(n)))
      },
    }
  }

  /** 失败/异常路径：排空残留作用帧（避免帧内临时对象泄漏）。 */
  private drainScopeFrames(): void {
    const k = this.kernel
    if (!k?.__drainStatementScope) return
    k.__drainStatementScope(this.escapeHandleSet())
  }

  /**
   * Full execution from code text: parse → execute every statement.
   * @param code - the .faijs source text.
   * @param opts - optional execution options.
   * @returns promise resolving to the ExecutionResult.
   * @throws {RuntimeConcurrentError} when another CadRuntime is already executing (C1).
   */
  async execute(code: string, opts?: ExecuteOptions): Promise<ExecutionResult> {
    return this.withExecutionLock('execute', async () => {
      const stopTrace = this.runInCtx(() => {
        clearMeasuredNames()
        clearOpEffects()
        clearUnbuiltSketchBuilders()
        return opts?.trace ? startOpTrace(opts.trace, opts.captureTraceObjects === true) : undefined
      })
      try {
        const result = await this.executeDirectText(code, opts)
        this.runInCtx(() => this.attachOpEffects(result))
        this.runInCtx(() => this.attachSketchBuilderWarnings(result))
        this.sweepGcLessTransients()
        if (stopTrace?.objects) result.traceObjects = stopTrace.objects
        return result
      } finally {
        stopTrace?.()
        this.runInCtx(() => clearMeasuredNames())
      }
    })
  }

  /**
   * Append new statements (incremental execution): only execute the new code
   * text on the persistent ctx; prefix validation enforces that references
   * must already exist (AppendPrefixError otherwise).
   * @param code - the new .faijs source text to append.
   * @param opts - optional execution options.
   * @returns promise resolving to the ExecutionResult.
   * @throws {RuntimeConcurrentError} when another CadRuntime is already executing (C1).
   */
  async append(code: string, opts?: ExecuteOptions): Promise<ExecutionResult> {
    return this.withExecutionLock('append', async () => {
      const stopTrace = this.runInCtx(() => {
        clearMeasuredNames()
        clearOpEffects()
        clearUnbuiltSketchBuilders()
        return opts?.trace ? startOpTrace(opts.trace, opts.captureTraceObjects === true) : undefined
      })
      try {
        const result = await this.appendDirectText(code, opts)
        this.runInCtx(() => this.attachOpEffects(result))
        this.runInCtx(() => this.attachSketchBuilderWarnings(result))
        this.sweepGcLessTransients()
        if (stopTrace?.objects) result.traceObjects = stopTrace.objects
        return result
      } finally {
        stopTrace?.()
        this.runInCtx(() => clearMeasuredNames())
      }
    })
  }

  /**
   * P4：收尾把本次执行的倒角/圆角生效量放进结果；「选了边但几何没变」进 `infos`
   * 作 `W_OP_NO_EFFECT`（只报警，不阻断——`failedAt` 不动）。
   * @param result - the execution result to annotate in place.
   */
  /**
   * P2：收尾报「开了 builder 却没 build」——图元攒了一堆、几何一个也没产出，
   * 脚本却成功，是最容易静默失败的一种写法。只警告，不阻断。
   * @param result - the execution result to annotate in place.
   */
  private attachSketchBuilderWarnings(result: ExecutionResult): void {
    const n = this.runInCtx(() => takeUnbuiltSketchBuilders())
    if (n <= 0) return
    result.infos.push(
      `E_SKETCH_BUILDER_UNBUILT: ${n} sketch builder(s) were never built — call .build() ` +
        `(no geometry was produced from them)`,
    )
  }

  private attachOpEffects(result: ExecutionResult): void {
    const effects = this.runInCtx(() => takeOpEffects())
    if (effects.length === 0) return
    result.effects = effects
    for (const e of effects) {
      if (!isNoEffect(e)) continue
      result.infos.push(formatNoEffectWarning(e))
    }
  }

  /**
   * 确定性扫描门（B 档 taint）：执行前对源码做静态扫描，违规按 determinismPolicy 处理。
   *
   * 扫描范围：主文件 + @faicad/* 库源码（经 libLoader.loadSource，若宿主提供）。
   * 项目内相对 import 模块的扫描由 ModuleRegistry.load 内部完成（构造时传入 policy）。
   *
   * @returns ExecutionResult（违规 + policy='error' 时），null（通过或 warn/off）。
   *          warn 档位下警告收集到 this.determinismWarnings，由调用方合并进 infos。
   */
  private async runDeterminismGate(code: string, meta: UiMetadata): Promise<ExecutionResult | null> {
    if (this.determinismPolicy === 'off') return null
    this.determinismWarnings = []
    const hints = this.extractDeterminismHints(meta)
    const violations: DeterminismViolation[] = scanDeterminism(code, {
      defaultNs: this.defaultNsName,
      extraNamespaces: hints.namespaces,
      extraCallees: hints.callees,
    }).violations
    // 库源码扫描（@faicad/* 非引擎；经 libLoader.loadSource，宿主未提供则跳过）
    const loadSource = this.ports.libLoader?.loadSource
    if (loadSource) {
      for (const imp of meta.imports ?? []) {
        const spec = imp.packageName ?? imp.specifier ?? ''
        if (!spec.startsWith('@faicad/')) continue
        if (spec === '@faicad/faijs' || spec.startsWith('@faicad/faijs/')) continue
        let src: string | undefined
        try {
          src = await loadSource(spec)
        } catch {
          // 库源码不可读 → 跳过（不阻断执行；库违规由库作者负责）
        }
        if (src) {
          // scanLibrarySource strict：库源码含 TS 语法 → 显式抛错（不静默跳过）
          violations.push(...this.scanLibrarySource(src, hints).violations)
        }
      }
    }
    if (violations.length === 0) return null
    const formatted = violations.map((v) => `[determinism] line ${v.lineNo} [${v.source}]: ${v.message}`)
    if (this.determinismPolicy === 'warn') {
      this.determinismWarnings = formatted
      return null
    }
    // 'error'
    const first = violations[0]
    return {
      outputs: new Map(),
      brepChain: this.brepChain!,
      terminals: [],
      infos: [],
      failedAt: {
        index: -1,
        callee: 'determinism',
        message: formatted[0],
        lineNo: first.lineNo,
        code: 'E_DETERMINISM',
      },
      // 策略拦截先于任何单元执行：既非增量也非退化（不是闸门）。
      execution: { path: 'full', replayedUnits: 0, skippedUnits: 0 },
    }
  }

  /** 从 meta.imports 提取扫描提示：namespace import → extraNamespaces，named import → extraCallees。 */
  private extractDeterminismHints(meta: UiMetadata): { namespaces: string[]; callees: string[] } {
    const namespaces: string[] = []
    const callees: string[] = []
    for (const imp of meta.imports ?? []) {
      if (imp.kind === 'namespace' && imp.localName) namespaces.push(imp.localName)
      if (imp.kind === 'named') callees.push(...imp.bindings)
    }
    return { namespaces, callees }
  }

  /** 扫描库源码（契约：输入必须是编译后的纯 JS；含 TS 语法/解析失败 → 显式报错，无剥离、无回退）。 */
  private scanLibrarySource(src: string, hints: { namespaces: string[]; callees: string[] }): { violations: DeterminismViolation[] } {
    return {
      violations: scanDeterminism(src, {
        defaultNs: this.defaultNsName,
        extraNamespaces: hints.namespaces,
        extraCallees: hints.callees,
        strict: true, // 库源码非法（含 TS 语法）→ 抛错，不静默跳过
      }).violations,
    }
  }

  /**
   * Direct-mode full execution: the code text runs on the DirectExecutor
   * and outputs/terminals are assembled from the persistent ctx +
   * extractMetadata + computeLiveShapes.
   */
  private async executeDirectText(
    code: string,
    opts?: ExecuteOptions,
    /** update 闸门退化时带上原因；普通 execute/append 不传。 */
    fallbackReason?: ExecutionFallbackReason,
  ): Promise<ExecutionResult> {
    const de = this.directExecutor
    // P2 修复：执行前重新认领全局 backends（本实例配置为准）。
    this.claimBackends()
    // 2026-10-23 收尾归因：每次执行重置构建统计（collectDirectResult 收尾读入
    // collectTimings.builtFromMesh/builtFromSolid）。
    this.__buildStats = { fromMesh: 0, fromSolid: 0 }
    this.accumulatedCode = code
    // 脚本链偏好（cad.useMeshChain）随全量执行从零声明。增量重放（updateIncremental
    // → replayFrom）与 append 不重置——前缀/累积代码是权威，其声明的偏好沿用；
    // update 把 useMeshChain 语句改掉/删掉时由 updateIncremental 的前缀扫描兜底。
    // 量纲门禁（2026-10-25 阶段 3）：`opDims` 也在这里传 —— execute 与 check 用同一套
    // 判据，两端（web 门禁 / 小程序执行）不再分叉。历史 NOTE（2026-10-21）记录的
    // 「接上后 703 测试失败」全部由 length 槽位的裸数字触发，而 2026-10-25 已把槽位级
    // 裸数字收窄为「length/mass/time 按基本单位读、只有 angle 必须带单位」⇒ 那批失败
    // 不再触发（收窄后实跑：新增失败仅来自测试脚本自己写的裸角度，无产品语料迁移）。
    const meta = extractMetadata(code, { defaultNs: this.defaultNsName, security: this.securityPolicy, namespaces: Object.keys(this.libs), opDims: this.buildOpDims() })
    // 2026-10-23 stream preview：执行期活跃 meta（collectLiveSnapshot 读取）。
    // 执行/update 被 withExecutionLock 串行化，钩子只在循环内读它，轮间残留无害。
    this.activeMeta = meta
    const determinismFailure = await this.runDeterminismGate(code, meta)
    if (determinismFailure) return determinismFailure
    const libLoadFailure = await this.autoLoadLibsFromImports(meta.imports)
    if (libLoadFailure) return libLoadFailure
    // 多文件（§4.5）：相对 import 依赖装载 → 绑定 seed；装载错误 → failedAt 短路。
    const moduleLoad = await this.loadDirectModuleImports(meta, opts?.entryKey)
    if (!('seed' in moduleLoad)) return moduleLoad
    await this.ensureBrepChain()
    const scopeHooks = this.wireScopeHooks(opts)
    const measuredHooks = this.wireMeasuredHook(scopeHooks, meta)
    const measureHooks = this.wireMeasureHook(measuredHooks, meta)
    const consumeRule = this.consumeRuleOpts(meta)
    // 2026-12-18：角度默认弧度；仅保留 setUnits 显式声明的 unitWraps 改写
    // （如 setUnits({angle:"degree"}) 时给裸数字包 `DEGREE(...)`，行号不变）。
    const execCode = applyUnitWraps(code, [...(meta.unitWraps ?? [])])
    // 测量模式：执行前清空收集区
    if (this.runInCtx(() => getMeasureMode()) !== 'off') this.runInCtx(() => clearMeasurementBuffer())
    const outcome = await de.execute(execCode, {
      imports: moduleLoad.seed,
      params: opts?.params,
      ...(opts?.startIndex !== undefined ? { startLine: opts.startIndex } : {}),
      ...(measureHooks.beforeStatement ? { beforeStatement: measureHooks.beforeStatement } : {}),
      ...(measureHooks.afterStatement ? { afterStatement: measureHooks.afterStatement } : {}),
      ...(opts?.executionTimeoutMs !== undefined ? { executionTimeoutMs: opts.executionTimeoutMs } : {}),
      ...(consumeRule ? { consumeRule } : {}),
    })
    // 失败路径排空残留作用帧（成功路径 afterStatement 已逐语句 pop）。
    if (outcome.failedAt) this.drainScopeFrames()
    if (outcome.failedAt) {
      return this.directFailedAtOrThrow(outcome.failedAt, meta, {
        path: 'full',
        ...(fallbackReason ? { reason: fallbackReason } : {}),
        replayedUnits: outcome.executedLines.length,
        skippedUnits: 0,
      })
    }
    const execution: ExecutionStats = {
      path: 'full',
      ...(fallbackReason ? { reason: fallbackReason } : {}),
      replayedUnits: outcome.executedLines.length,
      skippedUnits: 0,
    }
    const result = await this.collectDirectResult(meta, opts, execution)
    this.attachEvolutions(result)
    this.pushDimWarnings(result, meta)
    this.pushPlainInfos(result, this.determinismWarnings, 'W_DETERMINISM')
    this.pushPlainInfos(result, this.consumeWarnings, 'W_USE_AFTER_CONSUME')
    this.pushRuntimeNoticeBatch(result)
    this.recordFingerprints(opts)
    return result
  }

  /**
   * 把一批纯文本信息挂到结果，并补齐结构化条目（方案 2026-12-14 F7）。
   *
   * `infos` 与 `infoEntries` 必须**等长同序**：前者是既有宿主的消费面（纯文本），
   * 后者只做"可断言"（code）。两路分开 push 最容易错位，所以统一走这一个小口子。
   *
   * @param result 执行结果（就地追加）。
   * @param messages 纯文本信息。
   * @param code 这批信息的机器可读码。
   */
  private pushPlainInfos(result: ExecutionResult, messages: readonly string[], code: string): void {
    for (const m of messages) {
      result.infos.push(m)
      ;(result.infoEntries ??= []).push({ code, severity: 'warn', message: m })
    }
  }

  /** Attach each output's evolution snapshot (only shapes that carry one). */
  private attachEvolutions(result: ExecutionResult): void {
    for (const [name, shape] of result.outputs) {
      const evo = evolutionOf(shape as import('../shape/types').Shape)
      if (evo.op !== null || evo.coverage !== 'none' || evo.records.length > 0) (result.evolution ??= new Map()).set(name, evo)
    }
  }

  /** 取走 api 层上报的运行时提示（文本 + 结构化），两路同时并入结果。 */
  private pushRuntimeNoticeBatch(result: ExecutionResult): void {
    const digests = this.runInCtx(() => takeAssetDigests())
    if (digests.length > 0) {
      result.assetDigests = Object.fromEntries(digests)
    }
    const { messages, entries } = this.runInCtx(() => takeRuntimeNoticeBatch())
    if (messages.length === 0) return
    result.infos.push(...messages)
    const infoEntries = (result.infoEntries ??= [])
    for (const e of entries) infoEntries.push(e)
  }

  /**
   * 把量纲警告（裸数字缺单位等）挂到执行结果的信息通道（2026-12-04）。
   *
   * 为什么要进 `infos`：这类判据已从 error 降为 warning，若执行结果里看不到，
   * 宿主与 CLI 就等于「静默通过」——那和报错时的行为没区别，只是把信息丢了。
   */
  private pushDimWarnings(
    result: ExecutionResult,
    meta: { dimWarnings?: Array<{ message: string; code?: string }> },
  ): void {
    for (const w of meta.dimWarnings ?? []) {
      result.infos.push(w.message)
      // 静态量纲警告本身带 ParseError code（E_DIM_BARE_NUMBER /
      // E_DIM_MISMATCH …）——它一直是"降级但继续执行"，所以在结构化通道里按 E_ 码记，
      // 严重度按 warn（执行没被阻断）。
      ;(result.infoEntries ??= []).push({
        code: w.code ?? 'W_DIM',
        severity: 'warn',
        message: w.message,
      })
    }
  }

  /** E6：DirectExecutor 失败行 → 场景语句序数（meta.lines 下标）；不在 lines → undefined。 */  private directStmtOrdinal(meta: UiMetadata, lineNo: number | undefined): number | undefined {
    if (lineNo === undefined) return undefined
    const idx = meta.lines.findIndex((l) => l.line === lineNo)
    return idx < 0 ? undefined : idx
  }

  /**
   * Direct-mode failedAt handling (T5 direct-only path): all execution errors
   * from DirectExecutor's catch block are statement-level failures → keep in
   * failedAt (no re-throw). This includes OpError / BrepUnsupportedError /
   * MeshUnsupportedError (engine capability failures), TypeError (no_such_op),
   * and business parameter errors (e.g. E_ARGS_FORM, E_CHAMFER_NO_EDGES,
   * E_TOPO_NOT_FOUND). ParseError is re-thrown by DirectExecutor (not here).
   * The original error's `code` (e.g. E_TOPO_NOT_FOUND) is surfaced on
   * failedAt.code so hosts can programmatically distinguish error kinds.
   */
  private directFailedAtOrThrow(
    failedAt: { index: number; callee: string; message: string; lineNo?: number; error?: unknown; expr?: string; varName?: string; details?: Record<string, unknown>; hint?: string },
    meta: UiMetadata,
    execution: ExecutionStats,
  ): ExecutionResult {
    const index = this.directStmtOrdinal(meta, failedAt.lineNo) ?? failedAt.index
    const rawCode = failedAt.error instanceof Error ? (failedAt.error as { code?: unknown }).code : undefined
    // C1: prefer DirectExecutor-level enriched code (E_VAR_REDECLARED etc.)
    // over the raw error's .code — the enriched codes cover runtime patterns
    // that raw Error objects don't carry .code for.
    const enrichedCode = (failedAt as { code?: unknown }).code
    // P1-2: legacy bare `Error('E_XXX: ...')` thrown by query helpers carries the
    // contract code in its message only — extract it at the statement boundary so
    // every coded failure exposes `failedAt.code` (priority: enriched > .code > message).
    const codeFromMessage = failedAt.message.match(/\b(E_[A-Z0-9_]{2,})\b/)?.[1]
    const rawFinal = typeof enrichedCode === 'string'
      ? enrichedCode
      : (typeof rawCode === 'string' ? rawCode : codeFromMessage)
    // P1-2：内核/兼容层原生大写码（INVALID_SHAPE_ID、CONSTRUCTION_FAILED 等）在语句
    // 边界统一加 E_ 前缀；消息里 `: OLD_CODE:` 同步改名，保持 code 与文案一致。
    const code = typeof rawFinal === 'string' && !/^[EWI]_[A-Z0-9_]+$/.test(rawFinal) && /^[A-Z][A-Z0-9_]*$/.test(rawFinal)
      ? `E_${rawFinal}`
      : rawFinal
    const message = typeof rawFinal === 'string' && code !== undefined && code !== rawFinal
      ? failedAt.message.replace(`: ${rawFinal}: `, `: ${code}: `)
      : failedAt.message
    const rawHint = failedAt.error instanceof Error
      ? (failedAt.error as { hint?: unknown }).hint
      : undefined
    const hint: string = typeof failedAt.hint === 'string'
      ? failedAt.hint
      : (typeof rawHint === 'string' ? rawHint : fallbackHintForCode(code, failedAt.callee))
    // 2026-12-14：失败前产出的**非几何**值同样要交出去（`const step = cad.exportStep(p)`
    // 之后某条 op 挂掉：宿主仍然要那份 STEP 文本，否则只能重跑一次）。
    // 与成功路径的差别：不做消费/叶子分析（执行已中断，DAG 叶子没有意义），
    // 只保留「有生产语句」的键，避免把宿主注入的 ctx 预设当脚本产物带出。
    const scalars = this.directScalars(meta)
    return {
      outputs: this.directShapes(),
      brepChain: this.brepChain!,
      terminals: [],
      infos: [],
      failedAt: { index, callee: failedAt.callee, message, lineNo: failedAt.lineNo, code, ...(failedAt.expr ? { expr: failedAt.expr } : {}), ...(failedAt.varName ? { varName: failedAt.varName } : {}), ...(failedAt.details ? { details: failedAt.details } : {}), ...(hint !== undefined ? { hint } : {}) },
      execution,
      ...(scalars.size > 0 ? { activeValues: scalars } : {}),
    }
  }

  /**
   * Direct-mode 失败结果的非几何值部分：ctx 里「有生产语句」且不是 Shape/Compound 的值。
   *
   * 生产语句的判据与成功路径同源：`meta.lines[].outputs`（op 调用行的产物）+ blockOutputs
   * （块内重写的变量）。因此 `const width = 12` 这种**纯字面量声明**不会出现——它没有
   * 语句摘要行，成功路径同样不收（见 `collectDirectActiveValues` 的「无生产者」分支）。
   *
   * @param meta - 本次执行的 UI 元数据（用于定位生产语句）。
   * @returns 变量名 → 非几何值；无此类值时为空表。
   */
  private directScalars(meta: UiMetadata): Map<PartName, unknown> {
    const de = this.directExecutor
    if (!de) return new Map()
    const produced = new Set<string>()
    for (const line of meta.lines) {
      for (const out of line.outputs) produced.add(String(out))
    }
    for (const [name] of de.getBlockOutputs()) produced.add(name)
    const scalars = new Map<PartName, unknown>()
    for (const name of de.listCtxKeys()) {
      if (!produced.has(name)) continue
      const v = de.getCtxVar(name)
      if (v === undefined || isShapeLike(v) || isCompoundLike(v)) continue
      scalars.set(asPartName(name), v)
    }
    return scalars
  }

  /**
   * Direct-mode append: DirectExecutor 共享 ctx 只执行新单元
   * （行号即边界）；prefix 校验保留 AppendPrefixError 语义（引用不在持久 ctx → 抛错，
   * 宿主升级为全量 execute）。
   */
  private async appendDirectText(code: string, opts?: ExecuteOptions): Promise<ExecutionResult> {
    const de = this.directExecutor
    if (!de) throw new Error('[faijs] direct executor is unavailable in module mode')
    this.claimBackends()
    const fullCode = this.accumulatedCode === null ? code : `${this.accumulatedCode}\n${code}`
    this.accumulatedCode = fullCode
    // Append never reconciles：持久 ctx 中先前已执行语句必须原样保留；缺引用的新单元
    // 在 DirectExecutor 内会静默拿到 undefined —— 这里按 module 路径语义前置抛错。
    // 先做 prefix 校验（skipSecurity=true，预检不触发安全扫描），再做 A1 安全扫描。
    const missing = de.missingPrefixVar(code)
    if (missing) throw new AppendPrefixError(`s${missing.unitLine}`, missing.varName)
    // looseVars: true (same semantics as the deleted module append path): references to
    // 已执行产出/其它文件的变量作为外部 var 透传，由 missingPrefixVar 前置校验决定成败。
    // A1 安全扫描需把 ctx 已有键 + 已注册命名空间都作为 knownNames（避免 SEC_FREE_IDENT 误杀 append 场景）。
    const appendKnownNames = [...Object.keys(this.libs), ...de.listCtxKeys()]
    const meta = extractMetadata(fullCode, { defaultNs: this.defaultNsName, looseVars: true, security: this.securityPolicy, namespaces: appendKnownNames, nsNames: Object.keys(this.libs), opDims: this.buildOpDims() })
    this.activeMeta = meta
    const determinismFailure = await this.runDeterminismGate(fullCode, meta)
    if (determinismFailure) return determinismFailure
    const libLoadFailure = await this.autoLoadLibsFromImports(meta.imports)
    if (libLoadFailure) return libLoadFailure
    // 多文件（§4.5）：相对 import 依赖装载 → 绑定 seed（覆盖刷新 ctx 中旧 import 绑定）。
    const moduleLoad = await this.loadDirectModuleImports(meta, opts?.entryKey)
    if (!('seed' in moduleLoad)) return moduleLoad
    await this.ensureBrepChain()
    const appendScopeHooks = this.wireMeasuredHook(this.wireScopeHooks(opts), meta)
    const appendConsumeRule = this.consumeRuleOpts(meta)
    // 单位改写：meta 是对 fullCode 提取的，只取落在**新片段**里的区间并
    // 重新基准化——前缀语句上一轮已经按同样的规则发射过，不重复改写。
    const prefixLen = fullCode.length - code.length
    const allAppendWraps = [...(meta.unitWraps ?? [])]
    const appendWraps = allAppendWraps
      .filter((w) => w.start >= prefixLen)
      .map((w) => ({ ...w, start: w.start - prefixLen, end: w.end - prefixLen }))
    const appendCode = applyUnitWraps(code, appendWraps)
    const outcome = await de.append(appendCode, {
      imports: moduleLoad.seed,
      params: opts?.params,
      ...(appendScopeHooks.beforeStatement ? { beforeStatement: appendScopeHooks.beforeStatement } : {}),
      ...(appendScopeHooks.afterStatement ? { afterStatement: appendScopeHooks.afterStatement } : {}),
      ...(opts?.executionTimeoutMs !== undefined ? { executionTimeoutMs: opts.executionTimeoutMs } : {}),
      ...(appendConsumeRule ? { consumeRule: appendConsumeRule } : {}),
    })
    if (outcome.failedAt) this.drainScopeFrames()
    if (outcome.failedAt) {
      return this.directFailedAtOrThrow(outcome.failedAt, meta, {
        path: 'full',
        replayedUnits: outcome.executedLines.length,
        skippedUnits: 0,
      })
    }
    // append 语义是「共享 ctx，只跑新单元」；它不经过 update，故按 full 记账
    // （path 描述的是「是否复用了前缀 ctx 做差量重放」，append 的差分由调用方给定）。
    const result = await this.collectDirectResult(meta, opts, {
      path: 'full',
      replayedUnits: outcome.executedLines.length,
      skippedUnits: 0,
    })
    this.attachEvolutions(result)
    this.pushDimWarnings(result, meta)
    this.pushPlainInfos(result, this.determinismWarnings, 'W_DETERMINISM')
    this.pushPlainInfos(result, this.consumeWarnings, 'W_USE_AFTER_CONSUME')
    this.pushRuntimeNoticeBatch(result)
    this.recordFingerprints(opts)
    return result
  }

  /** Direct-mode 失败结果的 outputs 部分：持久 ctx 中已产出的 shape/compound。 */
  private directShapes(): Map<PartName, Shape | CompoundShape> {
    const de = this.directExecutor!
    const outputs = new Map<PartName, Shape | CompoundShape>()
    for (const name of de.listCtxKeys()) {
      const v = de.getCtxVar(name)
      if (isShapeLike(v) || isCompoundLike(v)) outputs.set(asPartName(name), v as Shape | CompoundShape)
    }
    return outputs
  }

  /**
   * 多文件装载（direct 模式，§4.5）：项目内相对 import 依赖经 ModuleRegistry 装载
   * （每依赖独立 ctx 执行 + 绑定校验），返回 seed（绑定名 → 值，供 DirectExecutor
   * opts.imports 预置）。装载错误 → failedAt 短路结果（不抛穿）。
   */
  private async loadDirectModuleImports(
    meta: UiMetadata,
    baseKey?: string,
  ): Promise<{ seed: Record<string, unknown> } | ExecutionResult> {
    const loader = this.ports.projectLoader
    if (!loader) return { seed: {} }
    if (!(meta.imports ?? []).some((imp) => isRelativeSpecifier(imp.specifier))) return { seed: {} }
    const registry = new ModuleRegistry(loader, (code, imports) => this.runDirectModule(code, imports), this.securityPolicy, this.determinismPolicy)
    try {
      const seed = await registry.resolveImports(meta.imports ?? [], baseKey)
      return { seed }
    } catch (err) {
      if (err instanceof ModuleRegistryError) {
        return {
          outputs: new Map(),
          brepChain: this.brepChain!,
          terminals: [],
          infos: [],
          failedAt: {
            index: -1,
            callee: err.callee ?? 'import',
            message: err.message,
            lineNo: err.lineNo,
          },
          // 依赖装载失败发生在主模块执行之前 → 一个单元都没跑。
          execution: { path: 'full', replayedUnits: 0, skippedUnits: 0 },
        }
      }
      throw err
    }
  }

  /** 依赖模块执行（direct）：独立 DirectExecutor + 独立 ctx；失败抛 ModuleRegistryError。 */
  private async runDirectModule(code: string, imports: Record<string, unknown>): Promise<ModuleRunResult> {
    // A3：子模块固定 strict 策略（不接受降档）
    // BREP kernel 必须在依赖执行前就绪——模块装载排在 ensureBrepChain 之前，
    // 否则子模块里的 BREP op 会以 "no OCCT kernel" 失败。
    await this.ensureBrepChain()
    // 钩子必须复用主 executor 的那套：子模块产出的 BREP solid 要登记进本实例的
    // solidCache，否则主模块的 brepSolids 查不到它们（装配体 STEP 导不出精确曲面）。
    const de = new DirectExecutor({
      namespaces: { ...this.libs } as Namespaces,
      setSolid: (partName, solid, shape) => { this.setSolidAndTess(partName, solid, shape) },
      executionContext: this.execCtx,
      security: 'strict',
    })
    // per-statement 作用域 hooks（与 execute/append/replayFrom 同口径）：
    // 子模块内 op 中间体在每条语句结束时释放，不等主模块轮末 sweep。
    const moduleScopeHooks = this.wireScopeHooks(undefined)
    const outcome = await de.execute(code, {
      imports,
      ...(moduleScopeHooks.beforeStatement ? { beforeStatement: moduleScopeHooks.beforeStatement } : {}),
      ...(moduleScopeHooks.afterStatement ? { afterStatement: moduleScopeHooks.afterStatement } : {}),
    })
    if (outcome.failedAt) {
      this.drainScopeFrames()
      throw new ModuleRegistryError(
        'MODULE_EXEC_FAILED',
        `dependency module failed at line ${outcome.failedAt.lineNo ?? '?'}: ${outcome.failedAt.message}`,
        { lineNo: outcome.failedAt.lineNo, callee: outcome.failedAt.callee },
      )
    }
    return de
  }

  /**
   * Direct-mode result assembly：ctx → outputs / statementCache / terminals /
   * brepSolids / compounds（与 collectResult 的 mesh 面同构；输入换源为
   * DirectExecutor ctx + UiMetadata + computeLiveShapes，§4.2/§4.4）。
   */
  private async collectDirectResult(
    meta: UiMetadata,
    opts: ExecuteOptions | undefined,
    execution: ExecutionStats,
  ): Promise<ExecutionResult> {
    // 2026-10-23 收尾分段观测：真机 postLastFrame（最后一帧完成 → resolve）达
    // 135.6s，而 node 回环同段仅 212ms（OCCT vs brepkit）。收尾四段全部记录，
    // 一次真机跑全拆开（见 ExecutionStats.collectTimings）。
    const t0 = Date.now()
    const de = this.directExecutor!
    const outputs = new Map<PartName, Shape | CompoundShape>()
    const shapeVarNames = new Set<PartName>()
    const compounds = new Map<PartName, PartName[]>()
    const compoundNames = new Map<PartName, string>()
    // F3：cad.assembly 声明面（behavior.kind === 'assembly' 的 compound）
    const assemblies: AssemblyDecl[] = []
    for (const name of de.listCtxKeys()) {
      const v = de.getCtxVar(name)
      if (!isShapeLike(v) && !isCompoundLike(v)) continue
      outputs.set(asPartName(name), v as Shape | CompoundShape)
      shapeVarNames.add(asPartName(name))
      if (isCompoundLike(v)) {
        const behavior = getSlot(v)?.behavior as AssemblyBehavior | undefined
        compounds.set(asPartName(name), (behavior?.memberNames ?? []).map(asPartName))
        // 组显示名（2026-10-22）：结构壳 setName 写入 meta.name，随结果过线。
        const cname = (v as CompoundShape).meta?.name
        if (typeof cname === 'string' && cname.length > 0) compoundNames.set(asPartName(name), cname)
        // F3：只收 assembly 声明（group 无约束/关节，进声明面会让消费方对空约束集求解）
        if (behavior?.kind === 'assembly') {
          assemblies.push({
            ...(behavior.name !== undefined ? { name: behavior.name } : {}),
            memberNames: behavior.memberNames,
            constraints: behavior.constraints,
            joints: behavior.joints ?? [],
            ...(behavior.solver !== undefined ? { solver: behavior.solver } : {}),
            compound: v as CompoundShape,
          })
        }
      }
    }
    // T3-cond：DAG 叶子终端判定换 computeLiveShapes（§4.4）——输入换源：
    // 候选 = ctx 键；脚本级 keep 声明读 metadata.keep（`a.keep()` 语句，与行号无关）；
    // 函数体 exec.keep 登记读 DirectExecutor.keepByLine（行号键，与 KeepView 对齐）。
    // 2026-10-23：终端判定提取为 computeLiveTerminals（与 collectLiveSnapshot 共用，
    // 保证终态与中间帧同一套消费规则）。
    const terminals = this.computeLiveTerminals(meta, meta.lines, shapeVarNames)
    const tA = Date.now()
    // T2 侧：activeValues 复用同一 keepView（declared/functionBody 口径与终端判定一致）
    const keepView: KeepView = {
      declared: () => meta.keep,
      functionBody: (lineNo) => de.getKeepByLine(lineNo),
    }
    // 延迟三角化（方案 2026-10-21-weapp-tessellation-defer-plan §2）：'defer' 模式下
    // BREP op 产出为空 mesh + BREP_LAZY_TESS 描述符，**先**物化需要消费 mesh 的终端，
    // 再算 statementCache 内容 key（key 必须基于真实 mesh）与构建拓扑（拓扑 mesh 与
    // 显示 mesh 同源，红线不破）。可见终端必物化；隐藏终端在 topoMode 'off'（不显示
    // 不建拓扑）时跳过，按需经 getCachedOutput 物化。中间产物（非终端）永不物化。
    const topoMode = opts?.topology ?? 'auto'
    const isHandleMode = this.displayMeshMode === 'handle'
    const isNoneMode = this.displayMeshMode === 'none'
    const isHandleLikeMode = isHandleMode || isNoneMode
    if (isHandleMode) {
      // Handle display mode: materialize ONLY visible terminals (incl. compound visible
      // leaves) in-lock via the private unlocked helper (never a public locked method —
      // that would FIFO self-deadlock). Atomic: all-or-nothing rollback on failure.
      await this.materializeHandleTerminalsUnlocked(terminals, de)
    } else if (this.runInCtx(() => getTessellationTiming()) === 'defer') {
      this.materializeDeferredTessellations(terminals, shapeVarNames, topoMode)
    }
    // statementCache 同步（E8 getCachedOutput）：direct 无语句 key——用行级身份键填
    // content key，宿主继续从实例缓存读几何。必须位于物化之后（key 反映真实 mesh）。
    const handlePort = this.ports.kernelHandles
    for (const name of shapeVarNames) {
      const v = de.getCtxVar(String(name))
      if (isShapeLike(v)) {
        const shape = v as Shape
        if (isHandleMode) {
          const resolved = this.isHandleShapeDisplayResolved(shape)
          this.statementCache.set(name, {
            statementKey: `direct:${String(name)}`,
            outputContentKey: resolved && shape.mesh && handlePort
              ? handlePort.meshInfo(shape.mesh).contentKey
              : this.unresolvedDisplayKey(name, shape),
            output: shape,
            displayResolved: resolved,
          })
          continue
        }
        if (isNoneMode) {
          this.statementCache.set(name, {
            statementKey: `direct:${String(name)}`,
            outputContentKey: this.unresolvedDisplayKey(name, shape),
            output: shape,
            displayResolved: false,
          })
          continue
        }
        // 非实体导入（C6 线框/面/壳）不携带显示网格——positions/indices 为
        // undefined 是已知限制（load-nonsolid.test.ts），content key 退化为
        // 占位值而不是崩溃。
        const hasMesh = shape.positions instanceof Float32Array && shape.indices instanceof Uint32Array
        this.statementCache.set(name, {
          statementKey: `direct:${String(name)}`,
          outputContentKey: hasMesh
            ? computeContentKey(shape.positions, shape.indices)
            : `direct:nomesh:${String(name)}`,
          output: shape,
        })
      } else if (isCompoundLike(v)) {
        if (isNoneMode) {
          this.statementCache.set(name, {
            statementKey: `direct:${String(name)}`,
            outputContentKey: `direct:none-compound:${String(name)}`,
            output: v as CompoundShape,
            displayResolved: false,
          })
          continue
        }
        // P2（2026-10-06-step-3mf-multipart-import-plan.md §7）：多零件 load 的
        // 输出是 compound（无 positions/indices）——必须整体缓存，否则宿主经
        // `getCachedOutput` 指令取不到多零件几何（探针实测：返回 undefined →
        // "load produced no geometry"）。content key 退化为占位（compound 无
        // 单一网格可哈希）。
        this.statementCache.set(name, {
          statementKey: `direct:${String(name)}`,
          outputContentKey: `direct:compound:${String(name)}`,
          output: v as CompoundShape,
          ...(isHandleMode
            ? { displayResolved: this.isHandleCompoundDisplayResolved(v as CompoundShape) }
            : {}),
        })
      }
    }
    const brepSolids = this.directBrepSolids(terminals, compounds)
    const tB = Date.now()
    // T3：拓扑——宿主注入（mesh/primitive，setTopology 缓存）原样带出 + BREP 真拓扑
    // 自动构建（与 collectResult 的 topology='auto'/'brep' 面同构）。solidCache 已由
    // DirectExecutor 的 setSolid 钩子同步（逐单元执行后写入），此处 buildBrepTopology
    // 命中缓存构建拓扑。
    //
    // 2026-10-25 跨 execute 收敛：`topologyCache` 是**跨执行保留**的 memo，条目按
    // partName 键控，其中既有本轮零件、也有上一轮（旧代码 / 改名前的变量）零件的
    // 条目。无条件整体带出会让结果描述**上一轮的场景**：已不存在的零件仍出现在
    // `topology` 里（宿主按 partName 反查拾取数据会命中幽灵条目），而 `naming`
    // 由 topology 派生 → 同样带出幽灵零件（brep-direct-parity 的 naming 键集断言
    // 就是被上一轮的 `warmup` / `t` 撞红的）。收敛判据 = 本轮 ctx 里的 shape 变量
    // （`shapeVarNames`，与 outputs / terminals 同源）：只有它们才有资格出现在结果
    // 里，孤儿条目的缓存一并删除（否则跨轮只增不减）。
    //
    // 2026-12-30 再收敛（圆角消费 part0 的 e2e）：auto 模式下构建阶段只给存活终端
    // `terminals` 建拓扑（见下方 `for (const t of terminals)`），但带出阶段此前仍按
    // `shapeVarNames` 从 `topologyCache` 带出——被消费的中间变量（如
    // `let part1 = cad.fillet(part0, ...)` 里的 part0）还在 ctx 中，于是上一轮作为
    // 终端缓存的 part0 拓扑/naming 被幽灵带进本轮结果，宿主按 terminals 裁剪后
    // 找不到 part0 的 scopedId 并告警。现在 auto 模式只把存活终端的缓存带出到
    // result.topology / naming；**未带出的缓存条目仍保留在 topologyCache /
    // namingCache 中**（只要变量名还在 shapeVarNames 里），供一次 undo 回到旧脚本
    // 时直接复用（同几何指纹命中，无需重建）。`topology: 'brep'` 与 handle 显示模式
    // 的既有语义（覆盖全部 shape 变量 / 宿主注入条目）保持不变。
    const terminalNames = new Set<PartName>(terminals.map((t) => asPartName(String(t.id))))
    const carryOnlyTerminals = topoMode === 'auto' && !isHandleLikeMode
    const topology = new Map<PartName, PartTopology>()
    for (const [name, entry] of this.topologyCache) {
      if (!shapeVarNames.has(name)) {
        this.topologyCache.delete(name)
        this.namingCache.delete(name)
        continue
      }
      if (!carryOnlyTerminals || terminalNames.has(name)) topology.set(name, entry)
    }
    let topologyBuildError: unknown
    let topologyStatus: Record<string, TopologyStatusValue> | undefined
    if (isHandleLikeMode) {
      // Handle display modes: never build legacy PartTopology from JS mesh arrays,
      // regardless of topoMode ('auto' / 'brep' / 'off'). Only explicit host-injected
      // entries (setTopology) remain; every part gets an explicit status.
      const layoutPort = handlePort?.meshTopology
      const status: Record<string, TopologyStatusValue> = {}
      for (const name of shapeVarNames) {
        const explicit = this.topologyCache.get(name)
        if (explicit) {
          topology.set(name, explicit)
          status[String(name)] = 'ready'
          continue
        }
        this.topologyCache.delete(name)
        this.namingCache.delete(name)
        const layout = this.displayTopologyHandles.get(String(name))
        const v = de.getCtxVar(String(name))
        const currentMesh = v && isShapeLike(v) ? (v as Shape).mesh : undefined
        if (layout && currentMesh && layout.mesh.id === currentMesh.id && layout.mesh.generation === currentMesh.generation) {
          status[String(name)] = 'display-layout-only'
        } else {
          status[String(name)] = layoutPort ? 'not-built' : 'unsupported'
        }
      }
      topologyStatus = status
    } else if (topoMode !== 'off') {
      // 2026-10-23 拓扑构建总预算（手办类模型超时整体放弃；见 ExecuteOptions.topologyTimeoutMs）
      const topoT0 = Date.now()
      const topoBudgetMs = opts?.topologyTimeoutMs ?? 0
      const topoBudgetExceeded = (): boolean => topoBudgetMs > 0 && Date.now() - topoT0 > topoBudgetMs
      let dropped = false
      const buildFor = (partName: PartName): void => {
        // R6/R7 的连带事实（2026-12-14）：非体积终端（草图面 / 线框 / 边）在 R6 之后
        // **不再是"被消费掉的中间量"，而是活着的终端**，于是会走到这里来建拓扑。
        // 拓扑 = 面/边选择器清单，只对承载体积的零件有意义；对一根 wire 调
        // `getSubShapes(·,'face')` 在能力缺失的引擎上直接抛（smlib 实测），而面片的
        // "选择器"也没有任何东西可选。所以在这里按体积性挡一次。
        //
        // 判据用 `getShapeKind`（单一入口）：brepkit 把 wire 一律报 COMPOUND，
        // 用"句柄里数得出几个实体"会二次实现判据；compound 档放行（装配/多零件导入
        // 的成员本来就由 `buildCompoundBrepTopology` 处理）。
        const v0 = de.getCtxVar(String(partName))
        const kind0 = v0 && typeof v0 === 'object' ? getShapeKind(v0) : undefined
        if (kind0 !== undefined && kind0 !== 'compound' && !isVolumetric(v0)) return
        // 2026-10-23 内容指纹缓存（真机 postLastFrame=135.6s 归因后的首刀优化）：
        // statementCache 的 outputContentKey 是对该变量**显示 mesh 几何**的哈希
        // （computeContentKey(positions,indices)，上文 hash 段已算）。几何不变 →
        // 从同一份 mesh 构建的拓扑必不变——所以**本 runtime 自建**（带 contentKey）
        // 的缓存条目在指纹一致时可整体复用，跳过 buildTopologyFromMesh（真机
        // 14 终端 × ~9.7s/终端的 manifest 构建）。几何变（contentKey 不同）自然
        // 不命中 → 重建，无陈旧风险。宿主 setTopology 写入的条目无 contentKey，
        // 维持既有路径（不复用、不破坏）。
        const ck = this.statementCache.get(partName)?.outputContentKey
        const existing = topology.get(partName)
        if (existing && existing.contentKey !== undefined && ck !== undefined && existing.contentKey === ck) {
          // 指纹一致：直接复用缓存拓扑（含 faceHints 已在首建时挂到变量上；
          // 变量若跨 execute 重建，faceHints 槽见下方「自建后挂 hint」——此处
          // 命中分支仅发生在同一 runtime 重复执行同一几何，ctx 变量为新对象，
          // faceHints 需要重挂（数据同源，成本 O(faces) 与构建比可忽略）。
          const v = de.getCtxVar(String(partName))
          if (v && typeof v === 'object') {
            ensureSlot(v as Shape).faceHints = (existing.data.faces ?? []).map((f) => faceRowToHint(f))
          }
          return
        }
        const oldExisting = existing
        if (oldExisting) {
          // 同名零件换了几何（2026-10-25，端侧探针实测）：自建条目带 `contentKey`，
          // 与本轮 `ck` **不等**时说明这个 partName 现在是另一件几何（典型：参数
          // 编辑后整段重跑、或脚本里同名变量重新赋值）。此时若沿用上面的早退，结果
          // 里的 topology 描述的是**上一轮的几何**——探针里 `part0` 先被 drill 成
          // 带孔件（面表 528 三角形）再换回素 box（显示 12 三角形），面表与显示几何
          // 彻底对不上，端侧按落点归类必然错。
          // 指纹可判（两侧都有 contentKey）⇒ 走到这里就是"指纹不等"（相等的情形已在
          // 上面的命中分支 return），必须重建。指纹不可判（宿主 setTopology 注入的
          // 条目无 contentKey）⇒ 维持既有条目、原样带出。
          if (oldExisting.contentKey === undefined || ck === undefined) return
        }
        const v = de.getCtxVar(String(partName))
        // 多零件 load（compound）：成员各带 BREP solid（fromBrep(shape,{solid})，
        // 装配变换经 brepOf(child) 读回），但 compound 终端无单一 solidCache 键
        // ——buildBrepTopology 必 miss。按成员合并构建 occurrence-aware 拓扑，
        // 否则多 solid STEP 导入后该终端无拓扑 → 宿主面拾取/装配 overlay 缺失
        // （assembly-dropdown 多文件回归）。
        if (isCompoundLike(v)) {
          // 2026-10-23：**结构壳 group/assembly 不构建合并拓扑**。行为 kind 为
          // 'group'/'assembly' 的 compound 是编辑器结构壳（成员 keep 保留为独立
          // 终端、各自构建拓扑），组节点本身无显示几何、无拾取对象——给它构建
          // N 合一拓扑只会把拓扑挂到一个**没有几何版本**的终端上（wire 过滤
          // compound 输出），宿主端 putResultTopology 因此抛「已先写拓扑但几何
          // 版本号缺失」，且 N 合一构建在 14+ 成员时会显著拖慢执行。
          // 多零件 load 的 compound（无 behavior，成员是匿名几何、不独立成终端）
          // 保持构建合并拓扑（P2 契约，见 2026-10-06 多零件导入计划 §7）。
          const behavior = getSlot(v)?.behavior as { kind?: string } | undefined
          if (behavior?.kind === 'group' || behavior?.kind === 'assembly') return
          const rt = this.buildCompoundBrepTopology(v as CompoundShape)
          if (rt) topology.set(partName, { partName, source: 'brep', data: runtimeToData(rt) })
          return
        }
        const rt = this.buildBrepTopology(partName)
        if (rt) {
          const data = runtimeToData(rt)
          // 2026-10-23 指纹缓存写入：自建条目带 contentKey 存 topologyCache，
          // 同一 runtime 重复执行同几何时 buildFor 顶部命中即复用（省掉
          // buildTopologyFromMesh 的逐面 wasm 调用，真机 135.6s 收尾的首刀）。
          // 几何变 → contentKey 变 → 不命中 → 重建，无陈旧风险。
          const entry: PartTopology & { contentKey?: string } = { partName, source: 'brep', data, contentKey: ck }
          topology.set(partName, entry)
          this.topologyCache.set(partName, entry)
          // §3.6 行 hint 快照：与 `setTopology` 同构，但从「宿主调才写」改为
          // 「执行时自写」。原因：BREP 路径宿主不一定调 setTopology（实测
          // weapp worker / animation 都不调），槽里 faceHints 就是空的 → 解析侧
          // （buildShapeResolutionContext 的 BREP 分支）只能拿 kernel 现场，而
          // brepkit 的 uvBounds 对平面返回 ±1e6 哨兵、surfaceCenterOfMass 退化
          // 成参数原点求值 → 非居中模型上 center 全错 → 兜底打分全拒 →
          // `topo ref (face) not found in the current shape`。
          // 行数据与 handle 同一次 execute 产出，同帧不陈旧。
          if (v && typeof v === 'object') {
            ensureSlot(v).faceHints = (data.faces ?? []).map((f) => faceRowToHint(f))
          }
        }
      }
      const buildSafely = (partName: PartName): void => {
        try {
          buildFor(partName)
        } catch (err) {
          if (!topologyBuildError) topologyBuildError = err
        }
      }
      if (topoMode === 'brep') {
        for (const name of shapeVarNames) {
          const v = de.getCtxVar(String(name))
          if (isShapeLike(v) || isCompoundLike(v)) buildSafely(name)
          if (topoBudgetExceeded()) { dropped = true; break }
        }
      } else {
        for (const t of terminals) {
          buildSafely(t.id)
          if (topoBudgetExceeded()) { dropped = true; break }
        }
      }
      // 2026-10-23 超时放弃：预算耗尽 → 整体放弃拓扑（清空已建条目），
      // 宿主据此提示「仅 3D 打印/查看、不支持拓扑操作」。不写任何缓存（下次
      // 执行同几何仍重建——放弃语义要求结果里没有部分拓扑，宁缺毋滥）。
      if (dropped) {
        topology.clear()
        execution.topologyDropped = true
      }
    }
    const tC = Date.now()
    // T3：命名——与 topology 同 set（与 collectResult 的 naming 面同构）
    // 2026-10-23 指纹缓存：命名从拓扑 data 推导，拓扑 contentKey 不变则命名不变
    // （同 runtime 重跑同几何）→ 整体复用，跳过 buildNamingInput/buildPartNaming
    // （真机重跑收尾的最后一节：node ~600ms / 真机 ~6s）。
    const naming = new Map<PartName, PartNaming>()
    for (const [partName, partTopo] of topology) {
      const ck = partTopo.contentKey
      const cachedNaming = ck !== undefined ? this.namingCache.get(partName) : undefined
      if (cachedNaming && cachedNaming.contentKey === ck) {
        naming.set(partName, cachedNaming.naming)
        continue
      }
      const input = this.buildNamingInput(partName, partTopo)
      if (input) {
        const built = buildPartNaming(input)
        naming.set(partName, built)
        if (ck !== undefined) this.namingCache.set(partName, { naming: built, contentKey: ck })
      }
    }
    // T2：activeValues —— 镜像 collectActiveValues，输入换 meta.lines + lineConsumes/
    // blockConsumes。候选 = ctx 中非 shape/compound 键（第三方测量/查询函数返回的
    // number/普通对象）。DAG 叶子且非几何 → activeValues（不进 terminals，零回归）。
    const activeValues = this.collectDirectActiveValues(meta, keepView, shapeVarNames)
    // T2：changed —— DirectExecutor 逐单元写值前后比对（与 module 路径 exec.changed 同语义）。
    const deChanged = de.getChanged()
    // 2026-10-23 收尾分段：assemblies/hash/topo/naming 四段（真机 postLastFrame 归因）。
    // 2026-10-25 恒发（去掉 `if (Date.now() - t0 > 0)`）：毫秒级时钟让「有没有这个
    // 字段」取决于这一轮收尾快不快——结果**形状**随时钟抖动，于是断言 execution 精确
    // 形状的测试随机变红（update-incremental「执行路径观测」家族），而它恰恰是排查
    // 慢收尾时要看的诊断。诊断字段的存在性不许由墙钟决定：值可以是 0，键必须在。
    const tD = Date.now()
    execution.collectTimings = {
      assemblies: tA - t0,
      hash: tB - tA,
      topo: tC - tB,
      naming: tD - tC,
      total: tD - t0,
      // 构建统计：复用显示 mesh（buildTopologyFromMesh）vs 兜底重三角化
      // （buildSolidTopologyRuntime）的次数——topo 段 11.7s（node brepkit）的构成。
      builtFromMesh: this.__buildStats.fromMesh,
      builtFromSolid: this.__buildStats.fromSolid,
    }
    // 逐单元耗时：回答「整段执行里哪一行慢」。放在 collectTimings 之外（它是执行期
    // 数据，不是收尾数据），空数组不写键——执行路径观测字段的存在性不得由墙钟决定。
    const unitTimings = de.getUnitTimings()
    if (unitTimings.length > 0) execution.unitTimings = unitTimings
    // PMI 收集：按零件名从注册表聚合（含沿血缘继承的上游标注）。
    // 不读 `Shape.pmi` 字段——那只是本条语句写下的快照，几何 op 产出的新 Shape
    // 上没有它，读字段会漏掉全部继承来的标注。
    const pmiEntries: { part: PartName; items: readonly PmiItem[] }[] = []
    for (const [partName, shape] of outputs) {
      const pmi = this.runInCtx(() => pmiOf(shape))
      if (pmi !== undefined && pmi.items.length > 0) {
        pmiEntries.push({ part: partName, items: pmi.items })
      }
    }
    // 测量快照合并（方案 2026-12-13 §3.4）：从 measurementBuffer 取出执行期采集的
    // 快照，从 ConsumeTracker 回填 consumedAt 行号。仅当 measureMode !== 'off' 时有数据。
    const rawMeasurements = this.runInCtx(() => takeMeasurements())
    const measurements = rawMeasurements.length > 0
      ? rawMeasurements.map((m) => {
          const consumedAt = de.getConsumedLine(m.name)
          return consumedAt !== undefined ? { ...m, consumedAt } : m
        })
      : undefined
    // 消费账本快照（2026-12-14 F6）：名册靠它区分「别名变量」与「已消费中间件」。
    // 只在真有消费记录时写键（空表不占位），与其它可选字段同一纪律。
    const consumedAt = de.getConsumedSnapshot()
    return {
      outputs,
      brepChain: this.brepChain!,
      terminals,
      infos: [],
      brepSolids: brepSolids.size > 0 ? brepSolids : undefined,
      topology: topology.size > 0 ? topology : undefined,
      ...(topologyStatus !== undefined ? { topologyStatus } : {}),
      naming: naming.size > 0 ? naming : undefined,
      compounds: compounds.size > 0 ? compounds : undefined,
      compoundNames: compoundNames.size > 0 ? compoundNames : undefined,
      assemblies: assemblies.length > 0 ? assemblies : undefined,
      kinematics: de.kinematicsSnapshot.size > 0 ? de.kinematicsSnapshot : undefined,
      detectedUnits: de.detectedUnitsSnapshot.size > 0 ? de.detectedUnitsSnapshot : undefined,
      multiPartCounts: de.multiPartCountSnapshot.size > 0 ? de.multiPartCountSnapshot : undefined,
      importModels: de.importModelsSnapshot.size > 0 ? de.importModelsSnapshot : undefined,
      pmi: pmiEntries.length > 0 ? pmiEntries : undefined,
      changed: deChanged ? deChanged.map(asPartName) : undefined,
      activeValues: activeValues.size > 0 ? activeValues : undefined,
      measurements,
      ...(consumedAt.size > 0 ? { consumedAt } : {}),
      ...(topologyBuildError !== undefined
        ? {
            failedAt: {
              index: 0,
              callee: 'topology',
              message: topologyBuildError instanceof Error ? topologyBuildError.message : String(topologyBuildError),
              code: topologyBuildError && typeof topologyBuildError === 'object' && 'code' in topologyBuildError
                ? String((topologyBuildError as { code?: unknown }).code)
                : undefined,
            },
          }
        : {}),
      execution,
    }
  }

  /**
   * DAG 叶子终端判定（computeLiveShapes 封装）：collectDirectResult 与
   * collectLiveSnapshot 共用同一套输入（lines / blocks / keep / shapeVarNames /
   * blockOutputs / inplaceWrites / explicitTerminals），保证终态与中间帧的
   * 消费规则逐字一致。
   */
  private computeLiveTerminals(
    meta: UiMetadata,
    lines: StatementSummary[],
    shapeVarNames: Set<PartName>,
  ): TerminalShape[] {
    const de = this.directExecutor!
    const keepView: KeepView = {
      declared: () => meta.keep,
      functionBody: (lineNo) => de.getKeepByLine(lineNo),
    }
    let terminals = computeLiveShapes({
      lines,
      blocks: meta.blocks,
      keep: keepView,
      shapeVarNames,
      ...(de.getBlockOutputs().size > 0 ? { blockOutputs: de.getBlockOutputs() } : {}),
      // P25 §3.7.4：修改类裸调用原地写回的 producer 精确化（行号 → 写回变量名）
      ...(de.getInplaceWrites().size > 0 ? { inplaceWrites: de.getInplaceWrites() } : {}),
      explicitTerminals: meta.terminalShapes,
      // R6/R7：体积判定与 ConsumeTracker 共用同一个函数（DirectExecutor.volumetricOf），
      // 避免"同一份静态信息两个答案"（F3）。
      volumetricOf: (n) => de.volumetricOf(n),
    })
    // 显式 return 优先（与 collectResult 同）：非显式分支按值判定补 compound kind。
    if (!meta.terminalShapes || meta.terminalShapes.length === 0) {
      terminals = terminals.map((t) => {
        const v = de.getCtxVar(String(t.id))
        return isCompoundLike(v) ? { ...t, kind: 'compound' } : t
      })
    }
    return terminals
  }

  /**
   * 2026-10-23 stream preview：**执行期活跃终端快照**（与 ExecutionResult.terminals
   * 同构，`{id, hidden}`；compound 终端附 kind='compound'）。纯读取、无副作用——
   * 不物化 defer 网格、不建拓扑、不动 statementCache。
   *
   * `uptoLine` 缺省 = 全量（worker 收尾补推终态帧）；执行中传行号 → 只统计
   * "到该行已执行"的语句（未执行语句不参与消费判定，给出中间帧的 live 视图）。
   * 仅应在执行期内（afterStatement 钩子 / 指令 resolve 后）调用；无活跃 meta 时
   * 返回空数组。
   *
   * @param uptoLine 只统计 <= 该行的已执行语句；缺省为全量
   * @returns 执行期活体终端（与 ExecutionResult.terminals 同构，compound 附 kind）
   */
  collectLiveSnapshot(uptoLine?: number): TerminalShape[] {
    const meta = this.activeMeta
    const de = this.directExecutor
    if (!meta || !de) return []
    const lines =
      uptoLine === undefined ? meta.lines : meta.lines.filter((l) => l.line <= uptoLine)
    const shapeVarNames = new Set<PartName>()
    for (const name of de.listCtxKeys()) {
      const v = de.getCtxVar(name)
      if (!isShapeLike(v) && !isCompoundLike(v)) continue
      shapeVarNames.add(asPartName(name))
    }
    return this.computeLiveTerminals(meta, lines, shapeVarNames)
  }

  /**
   * 2026-10-23 stream preview：**本轮已变更的 PartName 集**（DirectExecutor.changedSet：
   * 逐单元写值前后比对累计，轮前 clearRoundState 清一次——**轮内累计、非单帧增量**）。
   *
   * worker 用它做"只推变化"差分：帧载荷 = `changed ∩ 当前 terminals − 已推集合`，
   * 不推被 carry-over 的终端（其几何本轮未变）。执行外 / 无变更时为空数组。
   *
   * @returns 本轮已变更的 PartName 集（轮内累计）
   */
  getCurrentChanged(): PartName[] {
    const de = this.directExecutor
    if (!de) return []
    const changed = de.getChanged()
    return changed ? changed.map(asPartName) : []
  }

  /** 块起始行 → lines 中第一个 >= 该行的下标（与 live-shapes.blockIdxOf 同逻辑）。 */
  private static blockIdxOfLine(lines: UiMetadata['lines'], blockLine: number): number {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].line >= blockLine) return i
    }
    return lines.length
  }

  /**
   * T2：Direct-mode activeValues 收集——镜像 collectActiveValues（module 路径），
   * 输入换 meta.lines + lineConsumes/blockConsumes。
   *
   * 判定与 computeLiveShapes 同构：变量 v 的最后写者行（lines 下标 + blockOutputs）
   * 之后没有语句/块消费 v → DAG 叶子。叶子且非 shape/compound → activeValues。
   * 几何叶子走 terminals（跳过，零回归）。
   */
  private collectDirectActiveValues(
    meta: UiMetadata,
    keepView: KeepView,
    shapeVarNames: Set<PartName>,
  ): Map<PartName, unknown> {
    const de = this.directExecutor!
    const active = new Map<PartName, unknown>()
    // lastProducer：lines 中最后写者下标（与 computeLiveShapes 同逻辑）
    const lastProducer = new Map<string, number>()
    for (let i = 0; i < meta.lines.length; i++) {
      const line = meta.lines[i]
      if (!line.hasAssignment) continue
      for (const out of line.outputs) lastProducer.set(String(out), i)
    }
    // 候选 = ctx 中非 shape/compound 键
    for (const name of de.listCtxKeys()) {
      const v = de.getCtxVar(name)
      if (v === undefined || isShapeLike(v) || isCompoundLike(v)) continue
      // producerIdx：lines 中最后写者下标，或 blockOutputs 的块行号锚点
      const lineIdx = lastProducer.get(name)
      const blockLine = de.getBlockOutputs().get(name)
      let producerIdx: number | undefined
      let producerLine: number
      if (lineIdx !== undefined && blockLine !== undefined) {
        // 取较大者：块在 lines 之后时块是最后写者
        const blockIdx = CadRuntime.blockIdxOfLine(meta.lines, blockLine)
        producerIdx = blockIdx > lineIdx ? blockIdx : lineIdx
        producerLine = blockIdx > lineIdx ? blockLine : (meta.lines[lineIdx]?.line ?? 0)
      } else if (lineIdx !== undefined) {
        producerIdx = lineIdx
        producerLine = meta.lines[lineIdx]?.line ?? 0
      } else if (blockLine !== undefined) {
        producerIdx = CadRuntime.blockIdxOfLine(meta.lines, blockLine)
        producerLine = blockLine
      } else {
        // 无生产者（宿主注入 / 跨文件引用）→ 不进 activeValues（与 module 路径一致）
        continue
      }
      if (producerIdx === undefined) continue
      // 消费判定：producer 之后的 lines + blocks
      let consumed = false
      for (let i = producerIdx + 1; i < meta.lines.length; i++) {
        if (lineConsumes(meta.lines[i], asPartName(name), keepView, shapeVarNames)) {
          consumed = true
          break
        }
      }
      if (!consumed && meta.blocks.length > 0) {
        if (blockConsumes(meta.blocks, name, producerLine)) consumed = true
      }
      if (!consumed) active.set(asPartName(name), v)
    }
    return active
  }

  /** Direct-mode 逐终端 BREP solid 提取（终端 + 装配成员；无 kernel → 空）。 */
  private directBrepSolids(
    terminals: TerminalShape[],
    compounds: Map<PartName, PartName[]>,
  ): Map<PartName, { solid: BrepHandle; kernel: BrepEngineApi }> {
    const brepSolids = new Map<PartName, { solid: BrepHandle; kernel: BrepEngineApi }>()
    if (!this.kernel) return brepSolids
    for (const t of terminals) {
      const s = this.solidCache.get(t.id)
      if (s !== undefined && this.kernel) brepSolids.set(t.id, { solid: s, kernel: this.kernel })
    }
    for (const members of compounds.values()) {
      for (const m of members) {
        if (brepSolids.has(m)) continue
        const s = this.solidCache.get(m)
        if (s !== undefined && this.kernel) brepSolids.set(m, { solid: s, kernel: this.kernel })
      }
    }
    return brepSolids
  }

  /**
   * P 四（4.2）：execute 阶段自动装载未注册的库。
   *
   * import 表（UiMetadata.imports）驱动的自动装载。
   */
  private async autoLoadLibsFromImports(
    imports: ReadonlyArray<{ kind?: string; localName?: string; packageName?: string; specifier?: string }>,
  ): Promise<ExecutionResult | undefined> {
    const loader = this.ports.libLoader
    for (const imp of imports) {
      if (imp.kind !== 'namespace') continue // named/default import 不作语句级绑定，不在此装载
      // 相对 specifier 属多文件通道（§4.5），不是库——留给 ModuleRegistry 处理，
      // 否则会被当作裸包名送进 libLoader 而报"不在白名单"。
      if (isRelativeSpecifier(imp.specifier ?? '')) continue
      if (!imp.localName) continue
      if (this.libs[imp.localName]) continue  // 已注册（宿主注入或此前自动装载）→ 不覆盖
      if (!loader) {
        return {
          outputs: new Map(),
          brepChain: this.brepChain!,
          terminals: [],
          infos: [],
          failedAt: {
            index: -1,
            callee: imp.localName,
            message:
              `E_IMPORT: import specifier "${imp.specifier}" is not registered — ` +
              `use a registered namespace (e.g. one of: ${Object.keys(this.libs).join(', ')}) ` +
              'or registerLib() / libLoader before execute',
          },
          execution: { path: 'full', replayedUnits: 0, skippedUnits: 0 },
        }
      }
      let ns: LibNamespace
      try {
        ns = await loader.loadLib(imp.packageName ?? imp.specifier ?? '')
      } catch (err) {
        return {
          outputs: new Map(),
          brepChain: this.brepChain!,
          terminals: [],
          infos: [],
          failedAt: {
            index: -1,
            callee: imp.localName,
            message: `import specifier "${imp.specifier}" cannot be auto-loaded: ${err instanceof Error ? err.message : String(err)}`,
          },
          // 库装载先于执行 → 一个单元都没跑。
          execution: { path: 'full', replayedUnits: 0, skippedUnits: 0 },
        }
      }
      const resolved = imp.packageName ?? imp.specifier ?? ''
      // 库级定位声明（§3.3 第 1 项）：来源是库自身 package.json 的 `faijs.lib` +
      // `peerDependencies`，与下面逐函数的实现事实是**两个不同维度**（`autoLiftFor`
      // 与 `libMetaFor` 同源同一次读盘）。此处只搬运原始值，校验与解析在
      // registerLib → assertLibDecl / admitCompatLib 里做，装配期一次完成。
      const libMeta = loader.libMetaFor?.(resolved)
      this.registerLib(imp.localName, ns, {
        autoLift: loader.options?.autoLiftFor?.(resolved) ?? loader.options?.autoLift ?? (!hasDualOp(ns as unknown as Record<string, unknown>) && !hasMeshOp(ns as unknown as Record<string, unknown>)),
        packageName: imp.packageName,
        lib: libMeta?.lib,
        peers: libMeta?.peers,
      })
    }
    return undefined
  }


  /**
   * 构建一个 part 的命名输入（§3.7）。
   *
   * - BREP：从形状自身的 TopoJournal 生成 { topoKey, hint } 行；
   * - mesh：只填 hint（topoKey 为 null）。
   */
  private buildNamingInput(partName: PartName, partTopo: PartTopology): PartNamingInput | undefined {
    const faces = (partTopo.data.faces ?? []) as Array<{
      surfaceType?: string; normal?: readonly number[] | null; center?: readonly number[] | null; area?: number
    }>
    const edges = (partTopo.data.edges ?? []) as Array<{
      length?: number; center?: readonly number[] | null
    }>
    const edgeFaceOrdinals = this.edgeFaceOrdinalsOf(partTopo.data)

    if (partTopo.source === 'brep') {
      const shape = this.directExecutor.getCtxVar(partName) as Shape | undefined
      const journal = journalOfShape(shape as object | undefined)
      return {
        source: 'brep',
        partName,
        faces,
        edges,
        edgeFaceOrdinals,
        ...(journal !== undefined ? { journal } : {}),
        ...(shape !== undefined ? { shape } : {}),
      }
    }
    return { source: partTopo.source, partName, faces, edges, edgeFaceOrdinals }
  }

  /**
   * 从 SelectorRuntimeData 的 edgeFaceRows 提取每条边的两邻面序号（1 起；§3.7）。
   * mesh 无邻接 → undefined（edgeNaming.faces=null，只能 hint 兜底，§5.3）。
   */
  private edgeFaceOrdinalsOf(data: SelectorRuntimeData): ReadonlyArray<readonly [number, number] | null> | undefined {
    const edgeFaceRows = data.proxy?.edgeFaceRows
    const edges = (data.edges ?? []) as Array<{ faceStart?: number; faceCount?: number }>
    if (!Array.isArray(edgeFaceRows) && !(edgeFaceRows instanceof Uint32Array)) return undefined
    const rows = edgeFaceRows as ArrayLike<number>
    const out: Array<readonly [number, number] | null> = []
    for (const edge of edges) {
      const start = edge.faceStart ?? 0
      const count = edge.faceCount ?? 0
      if (count < 2) {
        out.push(null)
        continue
      }
      const a = rows[start]
      const b = rows[start + 1]
      if (a === undefined || b === undefined) {
        out.push(null)
        continue
      }
      out.push([a + 1, b + 1])
    }
    return out
  }

  // ── 语义入口：update / append（增量执行） ──

  /**
   * Update from the two code texts (before/after an edit): the diff is derived
   * from the passed codes themselves — the engine's persistent ctx is only an
   * execution cache, never the diff authority. Changed statements (paired by
   * positional id, S-2) plus their downstream closure are recomputed in
   * topological order; when nothing changed, the result is assembled from the
   * persistent ctx with zero execution.
   * @param oldCode - the .faijs source text before the edit.
   * @param newCode - the .faijs source text after the edit.
   * @param opts - optional execution options.
   * @returns promise resolving to the ExecutionResult.
   * @throws {RuntimeConcurrentError} when another CadRuntime is already executing (C1).
   */
  async update(oldCode: string, newCode: string, opts?: ExecuteOptions): Promise<ExecutionResult> {
    return this.withExecutionLock('update', async () => {
      const stopTrace = this.runInCtx(() => {
        clearMeasuredNames()
        return opts?.trace ? startOpTrace(opts.trace, opts.captureTraceObjects === true) : undefined
      })
      try {
        const result = await this.updateIncremental(oldCode, newCode, opts)
        this.sweepGcLessTransients()
        if (stopTrace?.objects) result.traceObjects = stopTrace.objects
        return result
      } finally {
        stopTrace?.()
        this.runInCtx(() => clearMeasuredNames())
      }
    })
  }

  // ── 公开：缓存访问 ──

  /**
   * 2026-10-23 stream preview：**执行期活体几何**——从 DirectExecutor ctx 取当前
   * shape（afterStatement 钩子触发时刻的真实对象），defer 模式下先物化再返回
   * （positions/indices 可直接序列化推帧）。
   *
   * 与 getCachedOutput 的分工：getCachedOutput 读 statementCache——它只在 execute
   * **收尾**（collectDirectResult）填充，执行期为空/旧条目；getLiveOutput 直读
   * 执行期 ctx，是流式预览帧的唯一数据源。
   *
   * 幂等：物化后删除 LAZY_TESS，重复调用 no-op；物化结果写 meshShapeCache
   * （与收尾物化同源——拓扑 mesh 与显示 mesh 逐字节一致，红线不破）。
   *
   * @param partName - 变量名（与 collectLiveSnapshot 终端的 id 同键）。
   * @returns 物化后的 shape；无该变量 / 非 shape（含 compound）时 undefined。
   */
  getLiveOutput(partName: PartName): Shape | undefined {
    const de = this.directExecutor
    if (!de) return undefined
    const v = de.getCtxVar(String(partName))
    if (!isShapeLike(v)) return undefined
    const shape = v as Shape
    if (this.displayMeshMode === 'none') return shape
    if (this.displayMeshMode === 'handle') {
      if (isHandleTessShape(shape)) {
        throw new FaijsError('E_DISPLAY_MESH_NOT_RESOLVED',
          `[faijs] getLiveOutput("${String(partName)}"): display mesh handle is not resolved yet in handle display mode`,
          { hint: `先 await runtime.ensureDisplayMesh("${String(partName)}") 物化显示网格句柄，再读取 Shape.mesh；同步 getter 不触发三角化。` })
      }
      return shape
    }
    if (materializeTessellation(shape)) {
      this.brepChain?.meshShapeCache?.set(partName, shape[BREP_TESS] as BrepMeshResult)
    }
    return shape
  }

  /**
   * 批量精化（LOD L0 → L1，方案 2026-10-28）：对**已存在**的 BREP solid 重新
   * 三角化到目标密度，**不重跑脚本**。
   *
   * 可行性根基：worker 内 runtime 的 `solidCache`（PartName → BrepHandle）跨指令
   * 持久，solid 就是三角化的输入——因此精化只是「对老 solid 再调一次 meshShape」。
   *
   * 三条纪律：
   * 1. **换的是同一份显示几何**：新网格写回该 part 的 Shape（含 BREP_TESS 槽），
   *    并按新几何刷新内容指纹、作废从 L0 网格推出的拓扑/命名缓存。
   *    → 精化后 `buildBrepTopology` 命中的是精化后的 mesh（红线：拓扑 === 显示）。
   * 2. **跳过不 throw**：两种跳过都不是失败，均不影响批内其它 part——静态判定
   *    （无 BREP solid 的 mesh 源 part → notApplicable）与幂等判定（显示 mesh 已是
   *    目标密度产物且未被换过 → skipped:'same-density'，2026-10-29）。
   * 3. **几何引用共用**（规则 1）：返回的 positions/indices 就是 runtime 内显示
   *    shape 的那一份，跨线程 / transfer 前必须拷贝（与 `toWireGeometry` 同纪律）。
   *
   * @param entries - 待精化的 part（同一批共用一个目标密度，逐条给也行）。
   * @returns PartName 字符串 → 结果（成功 = 新几何；跳过 = notApplicable / skipped）。
   * @deprecated Handle-mode hosts (native-buffer) should use `retessellateHandles` instead so meshes stay as kernel handles without array materialization. Retained for legacy hosts and mesh-mode execution.
   */
  async retessellate(entries: RetessellateEntry[]): Promise<Record<string, RetessellatePartResult>> {
    if (this.displayMeshMode !== 'arrays') {
      throw new FaijsError('E_DISPLAY_MESH_MODE',
        `[faijs] retessellate() is arrays-mode only: this runtime runs in displayMeshMode "${this.displayMeshMode}"`,
        { hint: 'handle/none 模式请使用 retessellateHandles()（换精度）或 ensureDisplayMesh()（按需物化），不要回退到 JS 数组三角化。' })
    }
    // 整批先行校验：非法密度是宿主 bug，必须在动任何状态之前炸——
    // 否则会留下「前 3 个已精化、第 4 个报错」的半截场景。
    for (const entry of entries) {
      const d = entry.density
      if (d?.angularDeflection !== undefined && !(d.angularDeflection > 0)) {
        throw new Error('[faijs] retessellate: density.angularDeflection must be > 0')
      }
      if (d?.linearDeflection !== undefined && !(d.linearDeflection > 0)) {
        throw new Error('[faijs] retessellate: density.linearDeflection must be > 0')
      }
    }
    return this.withExecutionLock('retessellate', async () => {
      const out: Record<string, RetessellatePartResult> = {}
      for (const entry of entries) {
        out[String(entry.partName)] = this.retessellateOne(entry)
      }
      return out
    })
  }

  /** 单个 part 的重三角化（{@link retessellate} 的批内单元；调用前密度已校验）。 */
  private retessellateOne(entry: RetessellateEntry): RetessellatePartResult {
    const brepChain = this.brepChain
    const kernel = brepChain?.kernel
    const solid = this.solidCache.get(entry.partName)
    const v = this.directExecutor.getCtxVar(String(entry.partName))
    const shape = v && isShapeLike(v) ? (v as Shape) : undefined
    // 「无 BREP solid」与「该 part 没有 BREP 显示几何」是同一个可跳过的事实：
    // 都没有可精化的对象。mesh 源零件（stl/3mf 导入）走的就是这条分支——
    // 它的显示网格就是源网格，**静态可知**，不需要试探也不需要回退。
    if (!brepChain || !kernel || solid === undefined || !shape) {
      return { notApplicable: 'no-solid' }
    }
    const density = resolveRetessellateDeflection(
      kernel, solid, entry.density, this.runInCtx(() => getTessellation()),
    )
    // 同密度幂等跳过（2026-10-29 精化磨盘）：宿主超时后重开一轮 / 批内重复条目会
    // 对已精化过的 part 再发精化——显示 mesh 未被任何人换过（引用同一）且目标密度
    // 相同 ⇒ 再算一次必然复现同一结果。弱机上省的是整段重三角化（真机数十秒级）；
    // mesh 被重写（新执行 / 更高密度精化 / 部件缓存释放）时引用必变或记录被删，
    // 判定自然失配 → 照常重算。
    const record = this.refinedDensityCache.get(entry.partName)
    if (
      record &&
      brepChain.meshShapeCache?.get(entry.partName) === record.mesh &&
      record.angularDeflection === density.angularDeflection &&
      record.linearDeflection === density.linearDeflection
    ) {
      return { skipped: 'same-density' }
    }
    const mesh = kernel.meshShape(solid, density)
    // 新引用：几何变了 → 流式帧/内容指纹的引用判据自然失效（旧引用不再被任何人持有时可回收）。
    const positions = new Float32Array(mesh.positions)
    const indices = new Uint32Array(mesh.indices)
    const tess: BrepMeshResult = {
      positions,
      indices,
      normals: new Float32Array(mesh.normals),
      vertexCount: mesh.vertexCount,
      triangleCount: mesh.triangleCount,
      ...(mesh.faceGroups ? { faceGroups: new Int32Array(mesh.faceGroups) } : {}),
      ...(mesh.faceCount !== undefined ? { faceCount: mesh.faceCount } : {}),
    }
    // 显示 mesh 与拓扑取用的 BREP_TESS 槽共用同一份引用（规则 1 的字面落实）。
    shape.positions = positions
    shape.indices = indices
    // Shape 上的 `normals` 恒等于显示 mesh 的那一份（诊断/导出都读它）。
    shape.normals = tess.normals
    Reflect.set(shape, BREP_TESS, tess)
    // 面区间随新网格重算（只动本来就挂了 faceRanges 的 part——基本体的面集白名单
    // 由 primitiveBrep 决定，精化不扩大它）。
    if (shape.faceRanges && tess.faceGroups) {
      const fg = tess.faceGroups
      const ranges: NonNullable<Shape['faceRanges']> = []
      for (let f = 0; f * 3 + 2 < fg.length; f++) {
        ranges.push({ start: fg[f * 3]! / 3, count: fg[f * 3 + 1]! / 3 })
      }
      shape.faceRanges = ranges
    }
    brepChain.meshShapeCache?.set(entry.partName, tess)
    // 幂等记录跟着这份 mesh 走（下次同密度精化的跳过判据）。
    this.refinedDensityCache.set(entry.partName, {
      angularDeflection: density.angularDeflection,
      linearDeflection: density.linearDeflection,
      mesh: tess,
    })
    // 内容指纹必须跟着几何走：几何换了而指纹不变 → 下一轮拓扑缓存按旧指纹命中，
    // 带出的是 L0 面表（与"同名换几何沿用旧面表"同型的陈旧 bug）。
    const cached = this.statementCache.get(entry.partName)
    if (cached) {
      this.statementCache.set(entry.partName, {
        statementKey: cached.statementKey,
        outputContentKey: computeContentKey(positions, indices),
        output: cached.output,
      })
    }
    // 拓扑 / 命名缓存按 partName 作废：它们是从 L0 网格推出来的，留着就是让
    // 「拓扑 mesh === 显示 mesh」破掉。下次需要时按精化后的同一份网格重建。
    this.topologyCache.delete(entry.partName)
    this.namingCache.delete(entry.partName)
    return { positions, indices, normals: tess.normals, triangleCount: mesh.triangleCount }
  }

  /**
   * Public read-only view of the runtime's display mesh mode ('arrays' | 'handle').
   *
   * @returns The display mesh mode captured at runtime creation.
   */
  getDisplayMeshMode(): DisplayMeshMode {
    return this.displayMeshMode
  }

  /**
   * Whether the injected `ports.kernelHandles` port wraps the active BREP engine's kernel
   * (same handle domain). Hosts use this together with `getDisplayMeshMode() === 'handle'`
   * to decide whether handle-mode display finalization is allowed.
   *
   * @returns True when the port accepts the active BREP engine's kernel handle domain.
   */
  kernelHandlesMatchActiveEngine(): boolean {
    const port = this.ports.kernelHandles
    if (!port || typeof port.supportsBrepEngine !== 'function') return false
    const active = peekActiveBrepEngine()?.primitives ?? null
    if (active === null) return false
    return port.supportsBrepEngine(active) === true
  }

  /**
   * Read-only BREP world bounding box `[xmin, ymin, zmin, xmax, ymax, zmax]` for a
   * cached solid part. Used by L1 handle-mode density calculation without meshing.
   * @param partName - Part name in the current execution context.
   * @returns Six bounding-box bounds in world coordinates, or null if not a cached solid.
   */
  partBrepBBox(partName: string): [number, number, number, number, number, number] | null {
    const kernel = this.brepChain?.kernel
    const solid = this.solidCache.get(asPartName(String(partName)))
    if (!kernel || solid === undefined) return null
    const bb = kernel.getBoundingBox(solid, false)
    const out: [number, number, number, number, number, number] = [
      Number(bb.xmin), Number(bb.ymin), Number(bb.zmin),
      Number(bb.xmax), Number(bb.ymax), Number(bb.zmax),
    ]
    return out.every((n) => Number.isFinite(n)) ? out : null
  }

  /**
   * Handle-mode refinement: tessellates into kernel-owned mesh buffers and binds
   * `shape.mesh` without writing `shape.positions` / `BREP_TESS` JS arrays.
   *
   * The runtime holds exactly one logical mesh reference per part in
   * `displayMeshHandles`, releases the previous handle only after the new mesh
   * handle has been obtained (safe for mesh dedup), and releases remaining
   * handles on part eviction (`releasePartCaches`) and `dispose()`.
   * @param entries - Part names and optional target tessellation densities.
   * @returns Per-part mesh handles, metadata and skip/notApplicable status keyed by part name.
   */
  async retessellateHandles(
    entries: Array<{ partName: string; density?: TessellationDensity }>,
  ): Promise<Record<string, RetessellateHandlePartResult>> {
    const port = this.ports.kernelHandles
    if (!port) {
      throw new Error('[faijs] retessellateHandles requires HostPorts.kernelHandles')
    }
    // Validate the whole batch before touching any state (same rule as retessellate).
    for (const entry of entries) {
      const d = entry.density
      if (d?.angularDeflection !== undefined && !(d.angularDeflection > 0)) {
        throw new Error('[faijs] retessellateHandles: density.angularDeflection must be > 0')
      }
      if (d?.linearDeflection !== undefined && !(d.linearDeflection > 0)) {
        throw new Error('[faijs] retessellateHandles: density.linearDeflection must be > 0')
      }
    }
    return this.withExecutionLock('retessellateHandles', () => this.retessellateHandlesUnlocked(entries))
  }

  /** Unlocked body of {@link retessellateHandles} — callers already hold the execution lock. */
  private async retessellateHandlesUnlocked(
    entries: Array<{ partName: string; density?: TessellationDensity }>,
  ): Promise<Record<string, RetessellateHandlePartResult>> {
    const port = this.ports.kernelHandles!
    {
      const out: Record<string, RetessellateHandlePartResult> = {}
      for (const entry of entries) {
        const partName = asPartName(String(entry.partName))
        const kernel = this.brepChain?.kernel
        const solid = this.solidCache.get(partName)
        const v = this.directExecutor.getCtxVar(String(partName))
        const shape = v && isShapeLike(v) ? (v as Shape) : undefined
        if (kernel && solid === undefined && v && isCompoundLike(v)) {
          out[String(partName)] = await this.retessellateCompoundLeaves(partName, v as CompoundShape, entry.density)
          continue
        }
        if (!kernel || solid === undefined || !shape) {
          out[String(partName)] = {
            partName: String(partName),
            mesh: null,
            triangleCount: 0,
            notApplicable: 'no-solid',
            ...this.topologyHandleFields(String(partName)),
          }
          continue
        }
        const density = resolveRetessellateDeflection(
          kernel, solid, entry.density, this.runInCtx(() => getTessellation()),
        )
        const record = this.handleRefineCache.get(partName)
        if (
          record &&
          this.displayMeshHandles.get(partName) === record.mesh &&
          record.solid === solid &&
          record.angularDeflection === density.angularDeflection &&
          record.linearDeflection === density.linearDeflection
        ) {
          shape.mesh = record.mesh
          if (shape[BREP_HANDLE_TESS] !== undefined) delete shape[BREP_HANDLE_TESS]
          out[String(partName)] = {
            partName: String(partName),
            mesh: record.mesh,
            meshInfo: record.meshInfo,
            triangleCount: record.meshInfo.triangleCount,
            skipped: 'same-density',
            ...this.topologyHandleFields(String(partName)),
          }
          continue
        }
        // Shape handle comes from the port's own handle domain (real generation, never fabricated).
        const shapeHandle = port.shapeHandleOf(solid)
        if (!shapeHandle || shapeHandle.kind !== 'shape' || shapeHandle.backend !== port.backend) {
          throw new FaijsError('E_HANDLE_SHAPE_MISMATCH',
            `[faijs] retessellateHandles("${String(partName)}"): port.shapeHandleOf returned ${shapeHandle ? `${shapeHandle.backend}/${shapeHandle.kind}` : 'nothing'} (expected ${port.backend}/shape)`,
            { hint: 'shape 句柄必须来自端口包装的同一内核句柄域（真实 generation）。' })
        }
        const nextMesh = await port.meshShapeHandle(shapeHandle, density)
        const meshInfo = port.meshInfo(nextMesh)
        // Release the old layout before releasing the old mesh it references.
        this.releaseDisplayTopologyFor(String(partName))
        this.bumpTopologyRevision(String(partName))
        const prev = this.displayMeshHandles.get(partName)
        this.displayMeshHandles.set(partName, nextMesh)
        shape.mesh = nextMesh
        if (shape[BREP_HANDLE_TESS] !== undefined) delete shape[BREP_HANDLE_TESS]
        if (shape.faceRanges) {
          shape.faceRanges = port.meshFaceRanges(nextMesh).map((r) => ({ start: r.start, count: r.count }))
        }
        this.handleRefineCache.set(partName, {
          mesh: nextMesh,
          meshInfo,
          solid,
          linearDeflection: density.linearDeflection,
          angularDeflection: density.angularDeflection,
        })
        if (prev && prev !== nextMesh) port.releaseMesh(prev)
        const cached = this.statementCache.get(partName)
        if (cached) {
          this.statementCache.set(partName, {
            statementKey: cached.statementKey,
            outputContentKey: meshInfo.contentKey,
            output: cached.output,
            displayResolved: true,
          })
        }
        this.topologyCache.delete(partName)
        this.namingCache.delete(partName)
        out[String(partName)] = {
          partName: String(partName),
          mesh: nextMesh,
          meshInfo,
          triangleCount: meshInfo.triangleCount,
          ...this.topologyHandleFields(String(partName)),
        }
      }
      return out
    }
  }

  /**
   * Handle-mode refinement for a compound output (multi-part `cad.load`): each child leaf
   * carries its own BREP solid but the compound itself has no solidCache entry. Leaves are
   * refined with the first child's bounding-box-relative density resolved per leaf, and
   * held in `displayMeshHandles` under synthetic keys `<partName>#<leafIndex>` so the
   * regular release path (`releaseDisplayMeshHandle(<partName>)` / `dispose()`) frees them.
   */
  private async retessellateCompoundLeaves(
    partName: PartName,
    compound: CompoundShape,
    entryDensity: TessellationDensity | undefined,
  ): Promise<RetessellateHandlePartResult> {
    const port = this.ports.kernelHandles!
    const kernel = this.brepChain?.kernel
    const leaves: RetessellatedHandleLeaf[] = []
    const children = compound.children ?? []
    for (let idx = 0; idx < children.length; idx++) {
      const child = children[idx]!
      const leafSolid = brepOf(child) as BrepHandle | undefined
      const meta = (child as { meta?: { name?: unknown } }).meta
      const name = typeof meta?.name === 'string' && meta.name ? meta.name : `${String(partName)}:${idx}`
      const appearance = leafAppearanceOf(child)
      const colorRaw = appearance?.color
      const color = Array.isArray(colorRaw) && colorRaw.length >= 3 && colorRaw.every((c) => typeof c === 'number')
        ? [Number(colorRaw[0]), Number(colorRaw[1]), Number(colorRaw[2])] as [number, number, number]
        : null
      if (!kernel || leafSolid === undefined) {
        leaves.push({ leafIndex: idx, name, color, appearance, mesh: null, triangleCount: 0, notApplicable: 'no-solid', topology: null, topologyLayoutStatus: this.topologyLayoutStatusForPort() })
        continue
      }
      const leafKey = `${String(partName)}#${idx}` as PartName
      const density = resolveRetessellateDeflection(
        kernel, leafSolid, entryDensity, this.runInCtx(() => getTessellation()),
      )
      const record = this.handleRefineCache.get(leafKey)
      if (
        record &&
        this.displayMeshHandles.get(leafKey) === record.mesh &&
        record.solid === leafSolid &&
        record.angularDeflection === density.angularDeflection &&
        record.linearDeflection === density.linearDeflection
      ) {
        ;(child as Shape).mesh = record.mesh
        if ((child as Shape)[BREP_HANDLE_TESS] !== undefined) delete (child as Shape)[BREP_HANDLE_TESS]
        leaves.push({
          leafIndex: idx, name, color, appearance, mesh: record.mesh, meshInfo: record.meshInfo,
          triangleCount: record.meshInfo.triangleCount, skipped: 'same-density',
          ...this.topologyHandleFields(String(leafKey)),
        })
        continue
      }
      const shapeHandle = port.shapeHandleOf(leafSolid)
      if (!shapeHandle || shapeHandle.kind !== 'shape' || shapeHandle.backend !== port.backend) {
        throw new FaijsError('E_HANDLE_SHAPE_MISMATCH',
          `[faijs] retessellateHandles("${String(partName)}"): port.shapeHandleOf(leaf ${idx}) returned ${shapeHandle ? `${shapeHandle.backend}/${shapeHandle.kind}` : 'nothing'} (expected ${port.backend}/shape)`,
          { hint: 'shape 句柄必须来自端口包装的同一内核句柄域（真实 generation）。' })
      }
      const nextMesh = await port.meshShapeHandle(shapeHandle, density)
      const meshInfo = port.meshInfo(nextMesh)
      this.releaseDisplayTopologyFor(String(leafKey))
      this.bumpTopologyRevision(String(leafKey))
      const prev = this.displayMeshHandles.get(leafKey)
      this.displayMeshHandles.set(leafKey, nextMesh)
      ;(child as Shape).mesh = nextMesh
      if ((child as Shape)[BREP_HANDLE_TESS] !== undefined) delete (child as Shape)[BREP_HANDLE_TESS]
      this.handleRefineCache.set(leafKey, {
        mesh: nextMesh,
        meshInfo,
        solid: leafSolid,
        linearDeflection: density.linearDeflection,
        angularDeflection: density.angularDeflection,
      })
      if (prev && prev !== nextMesh) port.releaseMesh(prev)
      leaves.push({
        leafIndex: idx, name, color, appearance, mesh: nextMesh, meshInfo, triangleCount: meshInfo.triangleCount,
        ...this.topologyHandleFields(String(leafKey)),
      })
    }
    const triangleCount = leaves.reduce((sum, leaf) => sum + (leaf.triangleCount || 0), 0)
    // Keep the compound's statement-cache entry in sync with the refined leaf meshes
    // (content key = ordered leaf content keys; displayResolved reflects every leaf).
    const cached = this.statementCache.get(partName)
    if (cached) {
      const keyParts = leaves.map((l) => (l.mesh ? port.meshInfo(l.mesh).contentKey : `unresolved:${l.leafIndex}`))
      this.statementCache.set(partName, {
        statementKey: cached.statementKey,
        outputContentKey: `direct:compound:${String(partName)}:${keyParts.join('|')}`,
        output: cached.output,
        displayResolved: this.isHandleCompoundDisplayResolved(compound),
      })
    }
    return { partName: String(partName), mesh: null, triangleCount, leaves, topology: null, topologyLayoutStatus: this.topologyLayoutStatusForPort() }
  }

  // ── Handle display mode: private unlocked materialization (caller already holds the lock) ──

  /** Whether a handle-mode shape's display mesh is resolved (`shape.mesh` present). */
  private isHandleShapeDisplayResolved(shape: Shape): boolean {
    return shape.mesh !== undefined
  }

  /** Unified resolved predicate: no pending handle descriptor, or its mesh was materialized. */
  private isHandleShapeResolved(shape: Shape): boolean {
    return !isHandleTessShape(shape) || shape.mesh !== undefined
  }

  /** Whether every handle-descriptor leaf of a compound has its display mesh resolved. */
  private isHandleCompoundDisplayResolved(compound: CompoundShape): boolean {
    const children = compound.children ?? []
    if (children.length === 0) return false
    return children.every((ch) => !isShapeLike(ch) || this.isHandleShapeResolved(ch as Shape))
  }

  /** Temporary locator key for an unmaterialized handle entry (never proves geometry reuse). */
  private unresolvedDisplayKey(partName: PartName, shape: Shape): string {
    const desc = getHandleTessDescriptor(shape)
    const eng = getActiveBrepEngineId() ?? '<none>'
    if (desc) {
      return `direct:unresolved:${eng}:${String(desc.solid)}:${desc.linearDeflection}:${desc.angularDeflection}`
    }
    return `direct:unresolved:${String(partName)}`
  }

  /** Stable display key for a compound leaf: `<partName>#<leafIndex>`. */
  private displayKeyForLeaf(partName: PartName | string, leafIndex: number): PartName {
    return `${String(partName)}#${leafIndex}` as PartName
  }

  /** Layout status when no live layout exists for a part. */
  private topologyLayoutStatusForPort(): TopologyLayoutStatus {
    return this.ports.kernelHandles?.meshTopology ? 'not-built' : 'not-supported'
  }

  /** Increment the display topology revision for a display key. */
  private bumpTopologyRevision(displayKey: string): number {
    const next = (this.displayTopologyRevisions.get(displayKey) ?? 0) + 1
    this.displayTopologyRevisions.set(displayKey, next)
    return next
  }

  /** Topology handle fields for a display key (borrowed handle or explicit status). */
  private topologyHandleFields(displayKey: string): { topology: KernelHandle | null; topologyLayoutStatus: TopologyLayoutStatus } {
    const entry = this.displayTopologyHandles.get(displayKey)
    if (entry) return { topology: entry.topology, topologyLayoutStatus: 'ready' }
    return { topology: null, topologyLayoutStatus: this.topologyLayoutStatusForPort() }
  }

  /** Release the display topology layout bound to a display key (always before its mesh). */
  private releaseDisplayTopologyFor(displayKey: string): void {
    const entry = this.displayTopologyHandles.get(displayKey)
    if (entry) {
      this.ports.kernelHandles?.meshTopology?.release(entry.topology)
      this.displayTopologyHandles.delete(displayKey)
    }
  }

  /** Update a statementCache entry's content key / resolved flag if it still points at `shape`. */
  private refreshHandleStatementCache(key: PartName, shape: Shape, contentKey: string, displayResolved: boolean): void {
    const cached = this.statementCache.get(key)
    if (!cached || cached.output !== shape) return
    this.statementCache.set(key, {
      statementKey: cached.statementKey,
      outputContentKey: contentKey,
      output: cached.output,
      displayResolved,
    })
  }

  /**
   * Phase 1 of handle materialization (no state mutation): await kernel mesh handles for every
   * pending descriptor shape. On any failure all newly created handles are released and the
   * error is rethrown — nothing in shapes/tables has been touched yet.
   */
  private async prepareHandleMeshesUnlocked(
    targets: Array<{ key: PartName; shape: Shape }>,
  ): Promise<Array<{ key: PartName; shape: Shape; mesh: KernelHandle; meshInfo: MeshInfo; descriptor: BrepHandleTessDescriptor; faceRanges?: Shape['faceRanges'] }>> {
    const port = this.ports.kernelHandles
    if (!port) {
      throw new FaijsError('E_HANDLE_DISPLAY_UNAVAILABLE',
        '[faijs] handle display mode requires HostPorts.kernelHandles',
        { hint: '宿主未注入 HostPorts.kernelHandles；句柄显示模式必须由内核端口提供显示网格句柄。' })
    }
    const prepared: Array<{ key: PartName; shape: Shape; mesh: KernelHandle; meshInfo: MeshInfo; descriptor: BrepHandleTessDescriptor; faceRanges?: Shape['faceRanges'] }> = []
    try {
      for (const t of targets) {
        const desc = getHandleTessDescriptor(t.shape)
        if (!desc) continue
        const slotSolid = brepOf(t.shape) as BrepHandle | undefined
        if (slotSolid === undefined || slotSolid !== desc.solid) {
          throw new FaijsError('E_HANDLE_SHAPE_MISMATCH',
            `[faijs] handle materialization for "${String(t.key)}": BREP slot handle does not match the tessellation descriptor solid`,
            { hint: '产物必须经 fromBrep/setBrep 写入 BREP 槽且与描述符 solid 一致后才能物化。' })
        }
        const shapeHandle = port.shapeHandleOf(desc.solid)
        if (!shapeHandle || shapeHandle.kind !== 'shape' || shapeHandle.backend !== port.backend) {
          throw new FaijsError('E_HANDLE_SHAPE_MISMATCH',
            `[faijs] handle materialization for "${String(t.key)}": port.shapeHandleOf returned ${shapeHandle ? `${shapeHandle.backend}/${shapeHandle.kind}` : 'nothing'} (expected ${port.backend}/shape)`,
            { hint: 'shape 句柄必须来自端口包装的同一内核句柄域（真实 generation，禁止手写 generation:0）。' })
        }
        const mesh = await port.meshShapeHandle(shapeHandle, {
          linearDeflection: desc.linearDeflection,
          angularDeflection: desc.angularDeflection,
        })
        const meshInfo = port.meshInfo(mesh)
        let faceRanges: Shape['faceRanges']
        if (desc.primitiveOp) {
          faceRanges = port.meshFaceRanges(mesh).map((r) => ({ start: r.start, count: r.count }))
        }
        prepared.push({ key: t.key, shape: t.shape, mesh, meshInfo, descriptor: desc, ...(faceRanges ? { faceRanges } : {}) })
      }
    } catch (e) {
      for (const p of prepared) {
        try { port.releaseMesh(p.mesh) } catch { /* rollback best-effort */ }
      }
      throw e
    }
    return prepared
  }

  /** Phase 2 of handle materialization (sync, all-or-nothing): commit prepared handles. */
  private commitHandleMeshesUnlocked(
    prepared: Array<{ key: PartName; shape: Shape; mesh: KernelHandle; meshInfo: MeshInfo; descriptor: BrepHandleTessDescriptor; faceRanges?: Shape['faceRanges'] }>,
  ): void {
    const port = this.ports.kernelHandles
    if (!port) return
    for (const p of prepared) {
      const prev = this.displayMeshHandles.get(p.key)
      // A layout bound to the replaced mesh must be released BEFORE that mesh.
      this.releaseDisplayTopologyFor(String(p.key))
      this.bumpTopologyRevision(String(p.key))
      this.displayMeshHandles.set(p.key, p.mesh)
      p.shape.mesh = p.mesh
      if (p.shape[BREP_HANDLE_TESS] !== undefined) delete p.shape[BREP_HANDLE_TESS]
      if (p.faceRanges) p.shape.faceRanges = p.faceRanges
      this.handleRefineCache.set(p.key, {
        mesh: p.mesh,
        meshInfo: p.meshInfo,
        solid: p.descriptor.solid,
        linearDeflection: p.descriptor.linearDeflection,
        angularDeflection: p.descriptor.angularDeflection,
      })
      this.refreshHandleStatementCache(p.key, p.shape, p.meshInfo.contentKey, true)
      if (prev && prev !== p.mesh) {
        try { port.releaseMesh(prev) } catch { /* previous handle already released */ }
      }
    }
  }

  /**
   * Materialize handle display meshes for the given target shapes (in-lock, unlocked helper).
   * @param targets - display key + descriptor shape pairs.
   */
  private async materializeHandleTargetsUnlocked(targets: Array<{ key: PartName; shape: Shape }>): Promise<void> {
    if (targets.length === 0) return
    const prepared = await this.prepareHandleMeshesUnlocked(targets)
    if (prepared.length > 0) this.commitHandleMeshesUnlocked(prepared)
  }

  /**
   * Collect visible terminal target shapes in handle mode: plain shape terminals plus
   * compound/assembly visible leaves. Hidden terminals and non-terminal intermediates are
   * never tessellated here (on demand via `ensureDisplayMesh`).
   */
  private async materializeHandleTerminalsUnlocked(terminals: TerminalShape[], de: DirectExecutor): Promise<void> {
    const targets: Array<{ key: PartName; shape: Shape }> = []
    for (const t of terminals) {
      if (t.hidden) continue
      const v = de.getCtxVar(String(t.id))
      if (isShapeLike(v)) {
        if (isHandleTessShape(v as Shape)) targets.push({ key: t.id, shape: v as Shape })
      } else if (isCompoundLike(v)) {
        const children = (v as CompoundShape).children ?? []
        for (let i = 0; i < children.length; i++) {
          const child = children[i]
          if (child && typeof child === 'object' && isShapeLike(child) && isHandleTessShape(child as Shape)) {
            targets.push({ key: this.displayKeyForLeaf(t.id, i), shape: child as Shape })
          }
        }
      }
    }
    await this.materializeHandleTargetsUnlocked(targets)
  }

  /** Release a part's display mesh handle (and its layout first) plus synthetic leaf keys. */
  private releaseDisplayMeshHandle(partName: PartName): void {
    const key = String(partName)
    // Layout first (it holds +1 ref on the source mesh), then the mesh handles.
    this.releaseDisplayTopologyFor(key)
    const h = this.displayMeshHandles.get(partName)
    if (h) {
      this.ports.kernelHandles?.releaseMesh(h)
      this.displayMeshHandles.delete(partName)
    }
    this.handleRefineCache.delete(partName)
    // Compound leaf handles live under synthetic keys `<partName>#<leafIndex>`.
    const prefix = `${key}#`
    for (const topoKey of Array.from(this.displayTopologyHandles.keys())) {
      if (topoKey.startsWith(prefix)) this.releaseDisplayTopologyFor(topoKey)
    }
    for (const leafKey of Array.from(this.displayMeshHandles.keys())) {
      if (!String(leafKey).startsWith(prefix)) continue
      const leafMesh = this.displayMeshHandles.get(leafKey)
      if (leafMesh) this.ports.kernelHandles?.releaseMesh(leafMesh)
      this.displayMeshHandles.delete(leafKey)
      this.handleRefineCache.delete(leafKey)
    }
    this.displayTopologyRevisions.delete(key)
    for (const revKey of Array.from(this.displayTopologyRevisions.keys())) {
      if (revKey.startsWith(prefix)) this.displayTopologyRevisions.delete(revKey)
    }
  }

  /**
   * Get the output geometry from the statement cache (keyed by PartName).
   * @param partName - the part name to look up.
   * @returns the cached shape, or undefined.
   */
  getCachedOutput(partName: PartName): Shape | CompoundShape | undefined {
    const entry = this.statementCache.get(partName)
    const out = entry?.output
    if (this.displayMeshMode === 'handle') {
      // Synchronous read only: resolved entries return as-is; unresolved handle shells throw
      // (never materialize here, never return an all-zero shell as complete geometry).
      if (out && isShapeLike(out) && !this.isHandleShapeResolved(out as Shape)) {
        throw new FaijsError('E_DISPLAY_MESH_NOT_RESOLVED',
          `[faijs] getCachedOutput("${String(partName)}"): display mesh handle is not resolved yet in handle display mode`,
          { hint: `先 await runtime.ensureDisplayMesh("${String(partName)}") 物化显示网格句柄，再读取 Shape.mesh；同步 getter 不触发三角化。` })
      }
      if (out && isCompoundLike(out)) {
        const children = (out as CompoundShape).children ?? []
        if (children.some((ch) => isShapeLike(ch) && !this.isHandleShapeResolved(ch as Shape))) {
          throw new FaijsError('E_DISPLAY_MESH_NOT_RESOLVED',
            `[faijs] getCachedOutput("${String(partName)}"): compound leaf display mesh handles are not resolved yet in handle display mode`,
            { hint: `先 await runtime.ensureDisplayMesh("${String(partName)}") 物化各叶子显示网格句柄，再读取各叶子 Shape.mesh。` })
        }
      }
      return out
    }
    if (this.displayMeshMode === 'none') {
      // None mode: synchronous read returns the handle shell as-is; never materializes.
      return out
    }
    // 'defer' 模式：宿主迟取的懒 shape（隐藏终端 / 导入件）在此物化（幂等）。
    // 物化后同步 meshShapeCache，使后续 buildBrepTopology 命中同一份 mesh。
    if (out && typeof out === 'object' && 'positions' in out && isShapeLike(out)) {
      const shape = out as Shape
      if (materializeTessellation(shape)) {
        this.brepChain?.meshShapeCache?.set(partName, shape[BREP_TESS] as BrepMeshResult)
        // content key 现在基于真实 mesh，回写 statementCache（与 collectDirectResult 同口径）
        if (entry && shape.positions instanceof Float32Array && shape.indices instanceof Uint32Array) {
          this.statementCache.set(partName, {
            statementKey: entry.statementKey,
            outputContentKey: computeContentKey(shape.positions, shape.indices),
            output: shape,
          })
        }
      }
    }
    return out
  }

  /**
   * Handle display mode: on-demand materialization of a part's display mesh handle
   * (hidden terminals / non-terminal intermediates that were not materialized at collect time).
   * Entries resolved here join the runtime-owned `displayMeshHandles` lifecycle; changing
   * density later goes through `retessellateHandles` (new handle first, then release old).
   * In `'arrays'` mode this simply returns the cached/live output.
   *
   * @param partName - part name (or `<partName>#<leafIndex>` for compound leaves).
   * @returns the shape/compound with `Shape.mesh` resolved, or undefined when unknown.
   */
  async ensureDisplayMesh(partName: PartName | string): Promise<Shape | CompoundShape | undefined> {
    const key = asPartName(String(partName))
    return this.withExecutionLock('ensureDisplayMesh', async () => {
      this.claimBackends()
      await this.ensureBrepChain()
      const de = this.directExecutor
      const entry = this.statementCache.get(key)
      const fromCtx = de.getCtxVar(String(key))
      const out = (entry?.output ?? fromCtx) as Shape | CompoundShape | undefined
      if (!out) return undefined
      if (!isHandleLikeDisplayMode(this.displayMeshMode)) return out
      if (isShapeLike(out)) {
        const shape = out as Shape
        if (isHandleTessShape(shape)) {
          await this.materializeHandleTargetsUnlocked([{ key, shape }])
        }
        const port = this.ports.kernelHandles
        if (entry && entry.output === shape) {
          const resolved = this.isHandleShapeDisplayResolved(shape)
          this.statementCache.set(key, {
            statementKey: entry.statementKey,
            outputContentKey: resolved && shape.mesh && port
              ? port.meshInfo(shape.mesh).contentKey
              : this.unresolvedDisplayKey(key, shape),
            output: shape,
            displayResolved: resolved,
          })
        }
        return shape
      }
      if (isCompoundLike(out)) {
        const compound = out as CompoundShape
        const children = compound.children ?? []
        const targets: Array<{ key: PartName; shape: Shape }> = []
        for (let i = 0; i < children.length; i++) {
          const child = children[i]
          if (child && typeof child === 'object' && isShapeLike(child) && isHandleTessShape(child as Shape)) {
            targets.push({ key: this.displayKeyForLeaf(key, i), shape: child as Shape })
          }
        }
        if (targets.length > 0) await this.materializeHandleTargetsUnlocked(targets)
        if (entry && entry.output === compound) {
          this.statementCache.set(key, {
            statementKey: entry.statementKey,
            outputContentKey: entry.outputContentKey,
            output: entry.output,
            displayResolved: this.isHandleCompoundDisplayResolved(compound),
          })
        }
        return compound
      }
      return out
    })
  }

  /**
   * Handle display mode: build (or return the existing) native display topology layout for a
   * part's current display mesh. The layout handle is bound to `(mesh.id, mesh.generation)`
   * and is a display picking/layout buffer — NOT a `TopoRef` / `TopoJournal` identity.
   * May run off the UI thread in the host port implementation; never called at execute-collect time.
   *
   * @param partName - part name (or `<partName>#<leafIndex>` for a compound leaf).
   * @returns mesh handle, layout handle, status and monotonic topology revision.
   * @throws E_DISPLAY_TOPOLOGY_UNSUPPORTED when the port has no `meshTopology` capability
   *         (or the runtime is not in handle mode); E_DISPLAY_TOPOLOGY_STALE when the part's
   *         mesh was replaced while the layout was being built.
   */
  async ensureDisplayTopology(partName: string): Promise<{
    mesh: KernelHandle
    topology: KernelHandle
    topologyLayoutStatus: 'ready'
    topologyRevision: number
  }> {
    const key = String(partName)
    return this.withExecutionLock('ensureDisplayTopology', async () => {
      this.claimBackends()
      await this.ensureBrepChain()
      const port = this.ports.kernelHandles
      if (!port) {
        throw new FaijsError('E_HANDLE_DISPLAY_UNAVAILABLE',
          '[faijs] ensureDisplayTopology requires HostPorts.kernelHandles',
          { hint: '宿主未注入 HostPorts.kernelHandles：无法构建显示拓扑布局。' })
      }
      const layoutPort = port.meshTopology
      if (!layoutPort) {
        throw new FaijsError('E_DISPLAY_TOPOLOGY_UNSUPPORTED',
          `[faijs] ensureDisplayTopology("${key}"): the kernel handle port has no native display topology layout capability (meshTopology)`,
          { hint: '当前后端未提供 meshTopology 端口组（wasm 尚无 native topology registry）：按不支持处理，不复制 mesh 数组到 JS。' })
      }
      if (!isHandleLikeDisplayMode(this.displayMeshMode)) {
        throw new FaijsError('E_DISPLAY_TOPOLOGY_UNSUPPORTED',
          '[faijs] ensureDisplayTopology requires a handle display mode ("handle" or "none")',
          { hint: '仅句柄显示模式提供原生显示拓扑布局。' })
      }
      const shape = this.lookupDisplayShape(key)
      if (!shape) {
        throw new FaijsError('E_DISPLAY_TOPOLOGY_NOT_FOUND',
          `[faijs] ensureDisplayTopology("${key}"): no shape found for this part`,
          { hint: '确认零件名存在于当前执行上下文的 shape 终端（compound 叶子用 `<part>#<leafIndex>`）。' })
      }
      if (isHandleTessShape(shape)) {
        await this.materializeHandleTargetsUnlocked([{ key: asPartName(key), shape }])
      }
      const mesh = shape.mesh
      if (!mesh) {
        throw new FaijsError('E_DISPLAY_MESH_NOT_RESOLVED',
          `[faijs] ensureDisplayTopology("${key}"): display mesh handle is not resolved`,
          { hint: '先确保该零件有可见显示网格（ensureDisplayMesh），再构建显示拓扑布局。' })
      }
      const existing = this.displayTopologyHandles.get(key)
      if (existing && existing.mesh.id === mesh.id && existing.mesh.generation === mesh.generation) {
        return {
          mesh,
          topology: existing.topology,
          topologyLayoutStatus: 'ready' as const,
          topologyRevision: this.displayTopologyRevisions.get(key) ?? 0,
        }
      }
      const meshInfo = port.meshInfo(mesh)
      const [xmin, ymin, zmin, xmax, ymax, zmax] = meshInfo.bbox
      const diag = Math.sqrt((xmax - xmin) ** 2 + (ymax - ymin) ** 2 + (zmax - zmin) ** 2)
      // Unified polyline deflection aligned with topologyExt.ts: max(bboxDiag*0.001, 0.01).
      const deflection = Math.max(diag * 0.001, 0.01)
      const topology = await layoutPort.buildForMesh(mesh, { deflection, source: 'faijs:display-topology' })
      // Stale check: if the part's mesh was replaced while building, drop this layout at once.
      const currentShape = this.lookupDisplayShape(key)
      const currentMesh = currentShape?.mesh
      if (!currentMesh || currentMesh.id !== mesh.id || currentMesh.generation !== mesh.generation) {
        try { layoutPort.release(topology) } catch { /* stale cleanup best-effort */ }
        throw new FaijsError('E_DISPLAY_TOPOLOGY_STALE',
          `[faijs] ensureDisplayTopology("${key}"): mesh was replaced while the topology layout was being built; the layout handle was released`,
          { hint: '该布局已过期并释放；请针对最新显示网格重新调用 ensureDisplayTopology。' })
      }
      const info = layoutPort.info(topology)
      const prev = this.displayTopologyHandles.get(key)
      this.displayTopologyHandles.set(key, { topology, mesh, info })
      if (prev) layoutPort.release(prev.topology)
      const revision = this.bumpTopologyRevision(key)
      return { mesh, topology, topologyLayoutStatus: 'ready' as const, topologyRevision: revision }
    })
  }

  /** Look up a live shape for a display key from the executor ctx / statement cache. */
  private lookupDisplayShape(key: string): Shape | undefined {
    const de = this.directExecutor
    const leafMatch = /^(.*)#(\d+)$/.exec(key)
    if (leafMatch) {
      const base = leafMatch[1]!
      const leafIndex = Number(leafMatch[2])
      const parent = de.getCtxVar(base) ?? this.statementCache.get(asPartName(base))?.output
      if (parent && isCompoundLike(parent)) {
        const children = (parent as CompoundShape).children ?? []
        const child = children[leafIndex]
        return child && isShapeLike(child) ? (child as Shape) : undefined
      }
      return undefined
    }
    const v = de.getCtxVar(key)
    if (v && isShapeLike(v)) return v as Shape
    if (v && isCompoundLike(v)) {
      const children = (v as CompoundShape).children ?? []
      if (children.length === 1) return children[0] as Shape | undefined
    }
    const cached = this.statementCache.get(asPartName(key))?.output
    if (cached && isShapeLike(cached)) return cached as Shape
    return undefined
  }

  /**
   * Handle display mode: current pointer to a part's native display topology layout without
   * triggering any asynchronous build (descriptor consumers read this synchronously).
   *
   * @param displayKey - part name or compound leaf display key `<partName>#<leafIndex>`.
   * @returns layout handle (null when not built), status and monotonic topology revision.
   */
  getDisplayTopologyHandle(displayKey: string): {
    topology: KernelHandle | null
    topologyLayoutStatus: TopologyLayoutStatus
    topologyRevision: number
  } {
    const entry = this.displayTopologyHandles.get(displayKey)
    const revision = this.displayTopologyRevisions.get(displayKey) ?? 0
    if (entry) return { topology: entry.topology, topologyLayoutStatus: 'ready', topologyRevision: revision }
    return {
      topology: null,
      topologyLayoutStatus: this.ports.kernelHandles?.meshTopology ? 'not-built' : 'not-supported',
      topologyRevision: revision,
    }
  }

  /**
   * Handle display mode: derived display crosswalk (face group → BREP face) for a shape's
   * current mesh. Built lazily on first call and cached on the shape bound to
   * `(mesh.id, mesh.generation)`; rebuilt when the mesh is replaced.
   *
   * @param shape - display shape (resolve mode only).
   * @returns crosswalk, or undefined outside handle mode / without a resolved mesh+solid.
   */
  getDisplayCrosswalk(shape: Shape): DisplayCrosswalk | undefined {
    if (!isHandleLikeDisplayMode(this.displayMeshMode)) return undefined
    const mesh = shape.mesh
    const solid = brepOf(shape) as BrepHandle | undefined
    const port = this.ports.kernelHandles
    if (!mesh || solid === undefined || !port || !this.kernel) return undefined
    const existing = shape[DISPLAY_CROSSWALK] as DisplayCrosswalk | undefined
    if (existing && existing.meshKey.id === mesh.id && existing.meshKey.generation === mesh.generation && existing.solid === solid) {
      return existing
    }
    const cw = DisplayCrosswalk.build(port, this.kernel, solid, mesh)
    shape[DISPLAY_CROSSWALK] = cw
    return cw
  }

  /**
   * Production pickup preparation: binds the current Shape snapshot's real
   * `SelectorRuntime` display row tables (`faceReferenceByRowIndex`,
   * `edgeReferenceByRowIndex`, `vertexReferenceByRowIndex`) into the internal
   * view bridge. Called only on the worker/runtime side that owns Shape + journal.
   * @param partName - part name or compound leaf display key.
   * @returns the snapshot shape and selector runtime, or undefined when unavailable.
   */
  private prepareViewBridge(partName: string): { shape: Shape; selector: SelectorRuntime } | undefined {
    const shape = this.lookupDisplayShape(partName)
    if (!shape) return undefined
    let selector = this.viewBridgeSelectors.get(shape as object)
    if (selector === undefined) {
      const built = this.buildBrepTopology(asPartName(partName))
      if (!built) return undefined
      selector = built
      this.viewBridgeSelectors.set(shape as object, selector)
      registerSelectorRuntimeDisplayRows(shape as object, selector)
    }
    return { shape, selector }
  }

  /**
   * Resolves a renderer-picked display `ReferenceId` (from faijs SelectorRuntime
   * row tables) back to the runtime durable `TopoKey`. Runs on the worker side
   * holding the Shape/journal; stale snapshots, split/untracked elements, and
   * unknown refs return undefined.
   * @param partName - part name or compound leaf display key.
   * @param refId - display ReferenceId emitted for the current snapshot.
   * @param occurrenceId - optional occurrence label for multi-occurrence shapes.
   * @returns runtime TopoKey, or undefined.
   */
  resolvePickedReference(
    partName: PartName | string,
    refId: ReferenceId | string,
    occurrenceId?: string,
  ): TopoKey | undefined {
    const prepared = this.prepareViewBridge(String(partName))
    if (!prepared) return undefined
    const occ = occurrenceId ?? String(prepared.selector.singleOccurrenceId ?? 'o1')
    seedDisplayReferences(prepared.shape as object, occ)
    return referenceIdToTopoKey(prepared.shape as object, refId, occurrenceId)
  }

  /**
   * Resolves a runtime `TopoKey` to the display `ReferenceId` owned by the current
   * Shape snapshot's SelectorRuntime row tables. Returns undefined when the key is
   * not live/uniquely-mapped or the part has no display rows.
   * @param partName - part name or compound leaf display key.
   * @param occurrenceId - occurrence label used by the display rows.
   * @param key - runtime TopoKey.
   * @returns display ReferenceId, or undefined.
   */
  resolvePickToReference(
    partName: PartName | string,
    occurrenceId: string,
    key: TopoKey,
  ): ReferenceId | undefined {
    const prepared = this.prepareViewBridge(String(partName))
    if (!prepared) return undefined
    return topoKeyToReferenceId(prepared.shape as object, occurrenceId, key)
  }

  /**
   * Production handle-display pickup: maps a renderer face-group hit through
   * `DisplayCrosswalk` (`resolveDisplayFaceHit` → `faceIndex1`) to the BREP face
   * ordinal and then to the durable runtime `TopoKey` using the same journal
   * ordinal that SelectorRuntime's face row table indexes.
   * @param partName - part name or compound leaf display key.
   * @param hit - renderer face hit (`{ mesh: { id, generation }, faceGroupIndex }`).
   * @param occurrenceId - optional occurrence label for multi-occurrence shapes.
   * @returns runtime face TopoKey, or undefined for stale/untracked/unmapped hits.
   */
  resolvePickedFaceHit(
    partName: PartName | string,
    hit: DisplayFaceHit,
    occurrenceId?: string,
  ): TopoKey | undefined {
    const prepared = this.prepareViewBridge(String(partName))
    if (!prepared) return undefined
    if (!this.getDisplayCrosswalk(prepared.shape)) return undefined
    const resolved = resolveDisplayFaceHit(prepared.shape, hit)
    if (!resolved) return undefined
    const ordinal0 = resolved.faceIndex1 - 1
    if (!prepared.selector.faceReferenceByRowIndex.has(ordinal0)) return undefined
    const key = topoKeyForOrdinal(journalOfShape(prepared.shape as object), 'face', ordinal0, prepared.shape as Shape)
    if (!key) return undefined
    const occ = occurrenceId ?? String(prepared.selector.singleOccurrenceId ?? 'o1')
    seedDisplayReferences(prepared.shape as object, occ)
    return topoKeyToReferenceId(prepared.shape as object, occ, key) === undefined ? undefined : key
  }

  /**
   * Pure-data cross-worker RPC endpoint for the topology view bridge. The main
   * thread sends only plain `{ partKey, refId, occurrenceId }` or `ExportedTopoKey`
   * DTOs (never Shape/BrepHandle/journal/runtime TopoKey); this worker-side method
   * runs against the held Shape snapshot and returns only plain cloneable data.
   * @param request - RPC request object.
   * @returns `{ ok: true, result }` with an ExportedTopoKey/ReferenceId or null, or a coded error.
   */
  handleViewBridgeRpc(
    request:
      | { readonly op: 'referenceIdToTopoKey'; readonly partKey: string; readonly refId: string; readonly occurrenceId?: string }
      | { readonly op: 'topoKeyToReferenceId'; readonly partKey: string; readonly occurrenceId: string; readonly key: ExportedTopoKey },
  ): {
    readonly ok: true
    readonly result: ExportedTopoKey | ReferenceId | null
  } | {
    readonly ok: false
    readonly code: string
    readonly message: string
  } {
    if (!request || typeof request !== 'object' || typeof (request as { op?: unknown }).op !== 'string') {
      return { ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message: 'view bridge RPC request must be an object with op' }
    }
    if (request.op === 'referenceIdToTopoKey') {
      if (typeof request.partKey !== 'string' || typeof request.refId !== 'string') {
        return { ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message: 'referenceIdToTopoKey requires string partKey and refId' }
      }
      if (request.occurrenceId !== undefined && typeof request.occurrenceId !== 'string') {
        return { ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message: 'referenceIdToTopoKey occurrenceId must be a string when provided' }
      }
      const key = this.resolvePickedReference(request.partKey, request.refId, request.occurrenceId)
      return { ok: true, result: key === undefined ? null : exportTopoKey(key) }
    }
    if (request.op === 'topoKeyToReferenceId') {
      if (typeof request.partKey !== 'string' || typeof request.occurrenceId !== 'string') {
        return { ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message: 'topoKeyToReferenceId requires string partKey and occurrenceId' }
      }
      if (
        !request.key || typeof request.key !== 'object' ||
        typeof request.key.kind !== 'string' || typeof request.key.origin !== 'string' || typeof request.key.role !== 'string'
      ) {
        return { ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message: 'topoKeyToReferenceId requires an ExportedTopoKey DTO' }
      }
      const key = importTopoKey(request.key, (name) => {
        const shape = shapeByExportName(name)
        return shape === undefined ? undefined : shape as import('../shape/types').Shape
      })
      return { ok: true, result: this.resolvePickToReference(request.partKey, request.occurrenceId, key) ?? null }
    }
    return { ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID', message: `unknown view bridge RPC op: ${String((request as { op?: unknown }).op)}` }
  }

  /**
   * Status of the legacy `PartTopology` for a part in handle display mode (not TopoJournal).
   * @param partName - part name.
   * @returns status value; `'unsupported'` when the port has no display layout capability.
   */
  getTopologyStatus(partName: string): TopologyStatusValue {
    if (this.topologyCache.has(asPartName(partName))) return 'ready'
    const layout = this.displayTopologyHandles.get(String(partName))
    const shape = this.lookupDisplayShape(String(partName))
    if (layout && shape?.mesh && layout.mesh.id === shape.mesh.id && layout.mesh.generation === shape.mesh.generation) {
      return 'display-layout-only'
    }
    return this.ports.kernelHandles?.meshTopology ? 'not-built' : 'unsupported'
  }

  /**
   * Get a statement cache's full entry (statementKey / outputContentKey / output;
   * used by tests and host diagnostics).
   * @param partName - the part name to look up.
   * @returns the cached entry, or undefined.
   */
  getStatementCacheEntry(
    partName: PartName,
  ): { statementKey: string; outputContentKey: string; output: Shape | CompoundShape; displayResolved?: boolean } | undefined {
    return this.statementCache.get(partName)
  }

  /**
   * Write an entry into the statement cache (keyed by PartName).
   * @param partName - the part name to store under.
   * @param _stmt - unused (T5: direct path has no StatementIR).
   * @param output - the shape output.
   * @param outputContentKey - the output's content key.
   */
  writeToStatementCache(
    partName: PartName,
    _stmt: unknown,
    output: Shape | CompoundShape,
    outputContentKey: string,
  ): void {
    this.statementCache.set(partName, {
      statementKey: `direct:${String(partName)}`,
      outputContentKey,
      output,
    })
  }

  /** 清除语句缓存（含 statementCache + DirectExecutor ctx 变量） */
  clearStatementCache(): void {
    this.statementCache.clear()
    this.directExecutor.reset()
  }

  // ── 公开：拓扑数据缓存 ──

  /**
   * Write an entry into the topology data cache.
   *
   * Topology is BREP-only: only BREP shapes produced by `cad` support topology;
   * `cad_mesh` shapes have no topology support at all. The `'primitive'` and
   * `'mesh'` sources are deprecated legacy values from the retired dual-chain
   * era and are not a supported mesh-topology surface — do not add new producers.
   * The topology returned by execute()'s ExecutionResult includes these cached entries.
   * @param partName - the part name to store under.
   * @param source - the topology source (currently `brep`; `primitive`/`mesh` are deprecated legacy values).
   * @param data - the serialized topology data.
   */
  setTopology(partName: PartName, source: TopologySource, data: SelectorRuntimeData): void {
    this.topologyCache.set(partName, { partName, source, data })
    // §3.6：mesh/primitive 面 hint 快照——从拓扑行提炼写入对应 Shape 槽，
    // op 解析 TopoRef 时经输入 Shape 的命名槽走 geometric-fallback。
    const v = this.directExecutor.getCtxVar(partName)
    if (v && typeof v === 'object') {
      const hints = (data.faces ?? []).map((f) => faceRowToHint(f))
      ensureSlot(v).faceHints = hints
    }
  }



  /**
   * Get the topology data for a part.
   * @param partName - the part name to look up.
   * @returns the part topology, or undefined.
   */
  getTopology(partName: PartName): PartTopology | undefined {
    return this.topologyCache.get(partName)
  }

  /**
   * Delete the topology data for a part.
   * @param partName - the part name to delete.
   */
  deleteTopology(partName: PartName): void {
    this.topologyCache.delete(partName)
  }

    /** Persistent handle counts for bounded leak probes.
   * @returns solid persistent handle count.
   */
  persistentHandleCounts(): { solid: number } {
    return { solid: this.solidCache.size }
  }

  // ── 公开：实体缓存（BREP 序列化 / 回灌 / 回灌后出 mesh） ──

  /**
   * 导出当前全部 BREP 实体，供宿主落盘缓存（2026-12-03 三端 BREP 缓存方案）。
   *
   * 只导 `solidCache` 里的实体（网格零件永不进 BREP 链，天然缺席）；按 PartName
   * 排序，保证同一场景两次导出的段序一致、便于比对。引擎未实现序列化面
   * （brepkit/smlib）→ `ok:false`，调用方退回「执行 + 网格载荷」老路。
   *
   * **体积口径**：OCCT BinTools 会把形状自带的三角化一起写进去——「皮卡丘」
   * 67 件、30 万三角合计约 11.9 MB，gzip 后 5.3 MB。要拿几百 KB 级的纯 BREP
   * 需要导出时去三角化（occt-wasm 目前无该接口，见方案 §10 M6）。
   *
   * @returns 每件 `{ name, brep }`（brep 为未压缩字节）与导出失败的零件名；
   *   引擎/内核不可用时 `ok:false`。
   */
  async exportBrepCache(): Promise<
    | { ok: true; parts: Array<{ name: PartName; brep: Uint8Array }>; skipped: PartName[] }
    | { ok: false; error: string }
  > {
    const chain = await this.ensureBrepChain()
    const kernel = chain.kernel
    if (!kernel) return { ok: false, error: 'E_BREP_ENGINE_UNAVAILABLE' }
    if (!kernel.toBREPBinary) return { ok: false, error: 'E_BREP_SERIALIZE_UNSUPPORTED' }

    const names = [...chain.solidCache.keys()].sort((a, b) => String(a).localeCompare(String(b)))
    const parts: Array<{ name: PartName; brep: Uint8Array }> = []
    const skipped: PartName[] = []
    for (const name of names) {
      const handle = chain.solidCache.get(name)
      if (handle === undefined) continue
      try {
        const brep = kernel.toBREPBinary(handle)
        if (!brep || brep.length === 0) skipped.push(name)
        else parts.push({ name, brep })
      } catch {
        // 单件导不出（退化几何/内核拒绝）不拖垮整条缓存：记名跳过，其余照导。
        skipped.push(name)
      }
    }
    return { ok: true, parts, skipped }
  }

  /**
   * 回灌一批 BREP 实体（缓存命中态），并顺带产出显示网格。
   *
   * 语义要点：
   * 1. **全成或全不成**：任何一件反序列化/三角化失败 → 释放本次已建句柄、清掉
   *    对应 `solidCache`/`meshShapeCache`/`hydratedShapes` 条目，返回 `ok:false`；
   *    宿主据此丢弃缓存改走执行。绝不留「半实体」状态（否则显示与拓扑各说各话）。
   * 2. 显示网格由 `solidToShape`（同一份显示口径 + 同一份 BREP_TESS 槽）产出，
   *    `setSolidAndTess` 把它写进 `meshShapeCache`——`buildBrepTopology` 命中的
   *    是用户看到的那份 mesh（规则 1），不是再算一遍。
   * 3. 同时写 ctx 变量与 `hydratedShapes`：缓存命中后继续 append/update（在已有
   *    模型上加特征）时，op 按 PartName 取变量能拿到回灌实体。
   *
   * @param parts - `exportBrepCache()` 的产物（同一 faijs/occt 版本）。
   * @returns `ok` 与失败清单；失败时 `hydrated` 为 0（已回滚）。
   */
  async hydrateBrep(
    parts: Array<{ name: PartName; brep: Uint8Array }>,
  ): Promise<{ ok: boolean; hydrated: number; failed: Array<{ name: PartName; error: string }> }> {
    const chain = await this.ensureBrepChain()
    const kernel = chain.kernel
    if (!kernel) return { ok: false, hydrated: 0, failed: [{ name: asPartName(''), error: 'E_BREP_ENGINE_UNAVAILABLE' }] }
    if (!kernel.fromBREPBinary) {
      return { ok: false, hydrated: 0, failed: [{ name: asPartName(''), error: 'E_BREP_DESERIALIZE_UNSUPPORTED' }] }
    }

    const created: Array<{ name: PartName; handle: BrepHandle }> = []
    const failed: Array<{ name: PartName; error: string }> = []
    for (const part of parts) {
      try {
        const handle = kernel.fromBREPBinary(part.brep)
        const shape = solidToShape(kernel, handle)
        // 'defer' 档下 solidToShape 只挂描述符：此处显式物化一次，保证回灌即能显示
        // （materializeOne 幂等：eager 产物无描述符，直接 no-op）。
        this.materializeOne(shape, part.name)
        this.setSolidAndTess(part.name, handle, shape)
        this.hydratedShapes.set(part.name, shape)
        this.directExecutor.setCtxVar(String(part.name), shape)
        created.push({ name: part.name, handle })
      } catch (err) {
        failed.push({ name: part.name, error: err instanceof Error ? err.message : String(err) })
      }
    }

    if (failed.length > 0) {
      for (const { name, handle } of created) {
        if (this.solidCache.get(name) === handle) this.solidCache.delete(name)
        this.brepChain?.meshShapeCache?.delete(name)
        this.hydratedShapes.delete(name)
        this.directExecutor.setCtxVar(String(name), undefined)
        this.disposeSolidHandle(handle)
      }
      return { ok: false, hydrated: 0, failed }
    }
    return { ok: true, hydrated: created.length, failed: [] }
  }

  /**
   * 单件显示网格（回灌态按需取；已缓存的直接命中 `meshShapeCache`）。
   *
   * 口径与执行路径一致（`solidToShape` → 全局三角化档；'defer' 档下物化）。
   * 只读 `solidCache`，不读 ctx——宿主重建显示时按 PartName 逐件取即可。
   *
   * @param partName - 终端变量名（solidCache 的键）。
   * @returns 显示网格（`positions/indices/faceGroups` 等）或 null（无实体/无内核）。
   */
  tessellatePart(partName: PartName): BrepMeshResult | null {
    const chain = this.brepChain
    const kernel = chain?.kernel
    if (!chain || !kernel) return null
    const solid = chain.solidCache.get(partName)
    if (solid === undefined) return null

    const cached = chain.meshShapeCache?.get(partName)
    if (cached) return cached
    const shape = solidToShape(kernel, solid)
    this.materializeOne(shape, partName)
    const mesh = (shape[BREP_TESS] as BrepMeshResult | undefined) ?? chain.meshShapeCache?.get(partName) ?? null
    if (mesh && !chain.meshShapeCache?.get(partName)) chain.meshShapeCache?.set(partName, mesh)
    return mesh
  }

  /**
   * 回灌产物的 Shape（PartName 键）；执行路径产出的 Shape 不在此表。
   *
   * 宿主用它把「缓存命中态」的实体接进工程图/导出的输入面（这些入口要 Shape，
   * 而命中态没有 `lastRun.outputs`）。
   *
   * @param partName - 终端变量名。
   * @returns 回灌 Shape，或 null。
   */
  getHydratedShape(partName: PartName): Shape | null {
    return this.hydratedShapes.get(partName) ?? null
  }

  /** 回灌产物的全部零件名（排序，诊断/宿主遍历用）。
   * @returns sorted PartNames hydrated from cache.
   */
  hydratedPartNames(): PartName[] {
    return [...this.hydratedShapes.keys()].sort((a, b) => String(a).localeCompare(String(b)))
  }

  /**
   * T3 身份槽同步：写 `solidCache`，并把 shape 自带的**显示 mesh 三角化结果**写入
   * `brepChain.meshShapeCache`（规则 1「一份 mesh」——拓扑只由用户看到的那份 mesh 生成）。
   *
   * shape 的 BREP_TESS 槽缺失（变换类 op、导入存活对象、非 BREP 产物）时**清掉旧键**：
   * 此时旧 mesh 已不对应当前 solid，留着会让 buildBrepTopology 拿"新 solid + 旧 mesh"
   * 错配面行区间；清掉后它回退到兜底三角化（正确但多一次计算）。
   *
   * @param partName 终端变量名（solidCache/meshShapeCache 的键）。
   * @param solid    该 part 当前的 BREP 句柄。
   * @param shape    承载该 solid 的 Shape（可能缺 BREP_TESS 槽）。
   */
  private setSolidAndTess(partName: PartName, solid: BrepHandle, shape?: Shape): void {
    // 覆盖旧值：旧句柄不再被 solidCache 持有（重赋值场景）→ 受控真释放，避免累积。
    // 顺序（2026-10-29 update-after-retessellate 探针）：先覆盖再释放——
    // disposeSolidHandle 的共享守卫按「剩余引用」判定；先释放会把本条目自身算作
    // 引用者而永远跳过（泄漏）。先覆盖后，prev 若仍被其它条目引用（smlib 变换类
    // op 原地写回：eye=eyeMoved、ball=scaled=body 同句柄）则由守卫跳过，最后一个
    // 引用者负责释放；prev 无引用者时照常释放。
    const prev = this.solidCache.get(partName)
    this.solidCache.set(partName, solid)
    if (!this.nativeLifetime.active) {
      if (prev !== undefined && prev !== solid && !this.isSolidHandleReferenced(prev)) {
        this.disposeSolidHandle(prev)
      }
    }
    // 'gc' mode: overwriting releases nothing — the old handle's lifetime follows JS
    // reachability (released by a NativeLifetime finalizer once the last wrapper has been
    // collected; see onNativeCollected). The old Shape in the rehydration index no longer
    // backs this name's entity: left in place it would pin the old handle in memory forever.
    else if (this.hydratedShapes.get(partName) !== shape) {
      this.hydratedShapes.delete(partName)
    }
    const cache = this.brepChain?.meshShapeCache
    if (!cache) return
    const tess = shape?.[BREP_TESS] as BrepMeshResult | undefined
    if (tess) cache.set(partName, tess)
    else cache.delete(partName)
  }

  /**
   * 延迟三角化物化（'defer' 模式，方案 2026-10-21-weapp-tessellation-defer-plan §2）。
   *
   * 在 collectDirectResult 的 statementCache 同步与拓扑构建**之前**调用：对需要消费
   * mesh 的 shape 用**创建时记录的参数**物化（materializeTessellation），并把物化结果
   * 写进 meshShapeCache（PartName 键）——buildBrepTopology 因此命中**显示 mesh 同一份
   * 三角化**（架构红线：拓扑 mesh === 显示 mesh，不做"同参数再算一次"）。
   *
   * 物化集合：
   * - `topoMode:'brep'`（对全部 shape 建拓扑，含中间产物）→ 全部 shape 物化（杜绝
   *   buildSolidTopologyRuntime 兜底三角化：其参数硬编码 2π/32，与显示参数不同源）。
   * - `topoMode:'auto'/'off'` → 只物化**终端**：可见终端必物化（显示 + 拓扑）；
   *   隐藏终端在 'auto' 下物化（拓扑为全部终端构建），在 'off' 下跳过（不显示不建
   *   拓扑，mesh 留空，宿主按需经 getCachedOutput 物化）。
   * - 中间产物（非终端）永不物化——这是 'defer' 的主要收益（face.faijs 全量执行
   *   三角化次数 ~30 → 13）。
   *
   * 幂等：已物化 shape 的 BREP_LAZY_TESS 已删除，materializeTessellation 直接 no-op；
   * 增量 update 中未变化终端复用上一轮物化结果，本轮零新增三角化。
   *
   * @param terminals    本轮的终端列表（含 hidden 标记）。
   * @param shapeVarNames 全部 shape 变量名（topoMode 'brep' 时全量物化）。
   * @param topoMode     拓扑开关（决定隐藏终端是否物化）。
   */
  private materializeDeferredTessellations(
    terminals: TerminalShape[],
    shapeVarNames: Set<PartName>,
    topoMode: 'auto' | 'brep' | 'off',
  ): void {
    const de = this.directExecutor!
    if (topoMode === 'brep') {
      for (const name of shapeVarNames) {
        const v = de.getCtxVar(String(name))
        if (isShapeLike(v)) this.materializeOne(v as Shape, name)
      }
      return
    }
    const hiddenIds = new Set<PartName>(terminals.filter((t) => t.hidden).map((t) => t.id))
    const terminalIds = new Set<PartName>(terminals.map((t) => t.id))
    for (const name of shapeVarNames) {
      if (!terminalIds.has(name)) continue
      if (topoMode === 'off' && hiddenIds.has(name)) continue
      const v = de.getCtxVar(String(name))
      if (isShapeLike(v)) this.materializeOne(v as Shape, name)
    }
  }

  /** 物化单个 shape 并同步 meshShapeCache（PartName 键）；无延迟描述符时 no-op。 */
  private materializeOne(shape: Shape, partName: PartName): void {
    const brepTess = materializeTessellation(shape)
    if (brepTess) this.brepChain?.meshShapeCache?.set(partName, brepTess)
  }

  /**
   * 从 BREP solid 构建拓扑数据（接口分离 P0）。
   *
   * 宿主不再直接 import faijs 内部构建函数（buildSolidTopologyRuntime），
   * 而是通过此方法从 runtime 获取 BREP 拓扑。
   *
   * 按 PartName 直接查持久 solidCache + brepChain.meshShapeCache（均为 PartName key），
   * 不再需要 scopedId 投影。单一真源：solidCache（PartName → BrepHandle）。
   *
   * @param partName 终端变量名（PartName，在 brepChain.solidCache 中查找）
   * @returns SelectorRuntime，或 null（无可用 BREP solid）
   */
  buildBrepTopology(partName: PartName): SelectorRuntime | null {
    const brepChain = this.brepChain
    if (!brepChain?.kernel) return null

    // partName 即该变量的首输出变量名，按 PartName 查持久 solidCache
    const solid = brepChain.solidCache.get(partName)
    if (solid === undefined) return null

    // 规则 1：优先从 brepChain.meshShapeCache 复用执行链产出的三角化结果
    // （与显示 mesh 完全同一份 mesh，不二次 meshShape）
    const cachedMesh = brepChain.meshShapeCache?.get(partName)
    if (cachedMesh && brepChain.kernel) {
      // 2026-10-23 收尾归因：统计从显示 mesh 复用 vs 兜底重三角化的构建次数，
      // 经 collectTimings.builtFromMesh/builtFromSolid 带出（node brepkit 回环
      // topo=11.7s 需拆开——变换类中间变量若 meshShapeCache 空，每变量都要
      // 兜底 meshShape + manifest，正是真机 135.6s 收尾的头号嫌疑）。
      this.__buildStats.fromMesh++
      return buildTopologyFromMesh(brepChain.kernel, solid, cachedMesh)
    }

    // 无缓存（非执行链路径，如 STEP 导入后直接构建拓扑）→ 执行完整构建（含 meshShape 三角化）
    this.__buildStats.fromSolid++
    const result: SolidTopologyResult = buildSolidTopologyRuntime(brepChain.kernel, solid)
    return result.runtime
  }

  /**
   * 多零件 compound 终端的合并 BREP 拓扑（见 buildCompoundTopologyRuntime）。
   *
   * 读 compound 的**当前** children（装配变换已把新 solid 写回 child 槽位，
   * brepOf(child) 返回最新句柄——比 buildBrepTopology 读持久 solidCache 更不
   * 会陈旧），按声明序合并为单个 occurrence-aware runtime。
   */
  private buildCompoundBrepTopology(v: CompoundShape): SelectorRuntime | null {
    if (!this.brepChain?.kernel) return null
    const children = (v.children ?? []) as Shape[]
    if (children.length === 0) return null
    return buildCompoundTopologyRuntime(this.brepChain.kernel, children) ?? null
  }

  // ── 公开：dryRun 校验 ──

  /**
   * dryRun：acorn 语法门禁 + 元数据提取（T5 后唯一路径）。
   *
   * extractMetadata 全量解析（语法 + 引用），不查符号表。未知 callee 放行，
   * 试执行见 execute 的 failedAt。
   *
   * @param code .faijs 文本
   * @param options - optional preflight target: `engine` selects the BREP engine
   *   the engine-compatibility report is computed against (defaults to the
   *   active engine, falling back to `occt`).
   * @returns CheckResult（含 `engine` 预检报告）
   */
  check(code: string, options?: { engine?: string }): CheckResult {
    try {
      const meta = extractMetadata(code, { defaultNs: this.defaultNsName, security: this.securityPolicy, namespaces: Object.keys(this.libs), opDims: this.buildOpDims() })
      // ParseError.message 已带 `[parser] line N: ` 前缀，这里不再重复加行号。
      const dimWarnings = (meta.dimWarnings ?? []).map((w) => w.message)
      const warningEntries: Array<{ code?: string; message: string }> = (meta.dimWarnings ?? []).map((w) => ({
        ...(w.code !== undefined ? { code: w.code } : {}),
        message: w.message,
      }))
      // P3：实例计数（纯折叠语句摘要，不新解析、不求值）。
      const instances = planInstances(meta.lines)
      const warnings = [...dimWarnings]
      // 链式语句是默认建模惯用法：执行面照常放行，不发任何链式警告。语句位链
      // 元数据零登记；需要逐步特征节点的 UI 宿主自行调用 `expandChains(code)` 展开。
      // WP6 7.1(3): static consume-rule precheck (non-blocking). Heuristic: outputs of
      // known 2D/query/export callees are non-volumetric; every other assigned output
      // is treated as a 3D solid so common reuse patterns (solid fed to two ops)
      // surface in `check` with producer/consume/use line numbers.
      if (this.consumeRuleMode !== 'off') {
        const NON_VOLUME_CALLEES = new Set([
          'profile', 'sketch', 'outerWire', 'section', 'sectionByPlane', 'slice',
          'volume', 'area', 'bbox', 'boundingBox', 'measure', 'distance',
          'isClosed', 'isValid', 'getFaces', 'getEdges', 'getMeta', 'getVertices',
          'getVolume', 'getArea', 'getBoundingBox', 'exportStep', 'exportStl',
          'export3mf', 'exportPng', 'toStep', 'toStl', 'plane', 'setUnits',
          'keep', 'keepHidden', 'hide',
        ])
        const staticKeepView: KeepView = {
          declared: () => meta.keep,
          functionBody: () => undefined,
        }
        const shapeVars = new Set<ReturnType<typeof asPartName>>()
        for (const l of meta.lines) {
          if (!l.hasAssignment || l.outputs.length === 0) continue
          if (NON_VOLUME_CALLEES.has(l.callee)) continue
          for (const o of l.outputs) shapeVars.add(asPartName(String(o)))
        }
        const volumetricOf = (name: string): boolean => shapeVars.has(asPartName(name))
        const tracker = new ConsumeTracker()
        for (const l of meta.lines) {
          if (l.line === undefined) continue
          const reads = new Set<ReturnType<typeof asPartName>>((l.refs ?? []).map((r) => asPartName(r)))
          if (reads.size > 0) {
            for (const v of tracker.preCheck(reads, l.line)) {
              const msg = describeViolation(v, 'warn')
              warnings.push(msg)
              warningEntries.push({ code: 'W_USE_AFTER_CONSUME', message: msg })
            }
          }
          for (const o of l.outputs) tracker.commitWrite(asPartName(String(o)), l.line)
          const outputs = new Set(l.outputs.map((o) => String(o)))
          for (const r of l.refs ?? []) {
            if (outputs.has(r)) continue
            if (!shapeVars.has(asPartName(r))) continue
            if (lineConsumes(l, asPartName(r), staticKeepView, shapeVars, volumetricOf)) {
              tracker.markConsumed(asPartName(r), l.line)
            }
          }
        }
      }
      for (const inst of instances) {
        if (inst.dynamic !== true) continue
        const line = meta.lines.find((l) => l.id === inst.shapeId)?.line ?? 0
        const msg = dynamicCountWarning(line)
        warnings.push(msg)
        warningEntries.push({ code: 'W_DYNAMIC_COUNT', message: msg })
      }
      // A6：草图字段级 + 展开级校验（纯函数，不求解、不加载 wasm）。错在 check 期就红，
      // 而不是等执行期报「缺字段」——那条消息从不点出作者写了什么。
      const sketchCheck = checkSketchStatements(meta.lines)
      const sketchErrors: CheckError[] = sketchCheck.issues.map((issue) => ({
        stage: 'sketch',
        message: issue.message,
        ...(issue.line !== undefined ? { line: issue.line } : {}),
        ...(issue.stmtId !== undefined ? { stmtId: issue.stmtId } : {}),
      }))
      const scriptCalls = meta.lines.map((l) => ({
        callee: l.callee,
        ...(l.namespace !== undefined ? { namespace: l.namespace } : {}),
        ...(l.packageName !== undefined ? { packageName: l.packageName } : {}),
        ...(l.local !== undefined ? { local: l.local } : {}),
        ...(l.receiver !== undefined ? { receiver: l.receiver } : {}),
        ...(l.line !== undefined ? { line: l.line } : {}),
      }))
      // WP7 8.1: meta.lines only carries each top-level statement's main callee.
      // Add every nested `cad.<op>(...)` call found in source order so check's
      // callees summary and the unknown-op guard see profile/extrude inside
      // alignTo(extrude(profile(...))).
      const allScriptCalls: typeof scriptCalls = []
      const seenTop = new Set<string>()
      const cadCallRe = /\bcad\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g
      const lineStarts: number[] = [1]
      for (let i = 0; i < code.length; i++) if (code[i] === '\n') lineStarts.push(i + 1)
      const lineOfOffset = (offset: number): number => {
        let lo = 0
        let hi = lineStarts.length - 1
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1
          if ((lineStarts[mid] ?? 1) <= offset) lo = mid
          else hi = mid - 1
        }
        return lo + 1
      }
      let cadMatch: RegExpExecArray | null
      while ((cadMatch = cadCallRe.exec(code)) !== null) {
        const name = cadMatch[1]!
        if (seenTop.has(name)) continue
        seenTop.add(name)
        allScriptCalls.push({ callee: name, line: lineOfOffset(cadMatch.index) })
      }
      for (const sc of scriptCalls) {
        const key = `${sc.namespace ?? 'cad'}:${sc.callee}:${sc.receiver ?? ''}`
        if (sc.receiver === undefined && seenTop.has(sc.callee)) continue
        if (allScriptCalls.some((c) => `${c.namespace ?? 'cad'}:${c.callee}:${c.receiver ?? ''}` === key)) continue
        allScriptCalls.push(sc)
      }
      const engineCalls = meta.lines.map((l, i) => ({
        ...scriptCalls[i]!,
        ...(l.line !== undefined ? { line: l.line } : {}),
      }))
      const targetEngine = options?.engine ?? getActiveBrepEngineId() ?? 'occt'
      const engineReport = analyzeEngineCompatibility(engineCalls, targetEngine)
      return {
        ok: sketchErrors.length === 0,
        errors: sketchErrors,
        warnings,
        ...(warningEntries.length === warnings.length ? { warningEntries } : {}),
        ...(instances.length > 0 ? { instances } : {}),
        ...(sketchCheck.shapes.length > 0 ? { sketch: sketchCheck.shapes } : {}),
        engine: engineReport,
        script: {
          statements: meta.lines.length,
          callees: meta.lines.map((l) => l.callee),
          calls: allScriptCalls,
        },
      }
    } catch (err) {
      if (err instanceof ParseError) {
        const stage = err.code === 'E_SECURITY' ? 'security'
          : err.code === 'E_DIM_BARE_NUMBER' || err.code === 'E_DIM_MISMATCH' || err.code === 'E_DIM_UNKNOWN_UNIT' || err.code === 'E_DIM_DIVIDE_BY_UNIT' ? 'dimension'
          : 'parse'
        return {
          ok: false,
          errors: [{ stage, message: err.message, line: err.line, ...(err.code ? { code: err.code } : {}), ...(err.ruleId ? { ruleId: err.ruleId } : {}), ...(err.details ? { details: err.details } : {}), ...(err.hint ? { hint: err.hint } : {}) }],
          warnings: [],
        }
      }
      return {
        ok: false,
        errors: [{ stage: 'parse', message: err instanceof Error ? err.message : String(err) }],
        warnings: [],
      }
    }
  }

  // ── P0 增量：releasePartCaches / updateIncremental ──

  /**
   * 派生缓存失效（P0-4）：重放前对 `replayKeys`（经 `asPartName()` 转换）逐一清理
   * 所有派生缓存，确保重放后几何/拓扑/mesh 不命中旧值。
   *
   * 清理清单（§4.4）：
   * - `solidCache`：先删键，再按剩余引用释放（共享句柄守卫，见 disposeSolidHandle）；
   * - `brepChain.meshShapeCache`：删键（跨轮保留，不清会返回旧 solid 的三角化）；
   * - `topologyCache` / `statementCache`：删键（collectDirectResult 按新几何重新填充）。
   */
  /**
   * 受控真释放一个 solid 句柄：优先 `disposeHandle`（GC-less 引擎如 smlib 真删内核
   * 对象），否则回退 `release`（GC 型引擎的引用语义）。调用点仅限 runtime 明确不再
   * 持有该句柄的时刻（覆盖旧值 / 缓存失效 / dispose）。
   *
   * 共享句柄守卫（2026-10-29 update-after-retessellate 探针实证）：smlib 变换类 op
   * 原地写回（translate/scale 返回同一句柄），多个 solidCache 条目可指向同一句柄。
   * 释放必须按「最后一个引用者」进行——仍有条目引用时跳过真删。否则链条是：释放
   * 共享句柄 → 未参与释放的条目悬垂 → 后续重放在已释放内存上执行（node 下 ghost
   * 调用侥幸通过、真机读悬垂堆产生 NaN 顶点）；重放失败降级全量后，「陈旧 prev
   * （setSolidAndTess）× 分配器地址复用」会真删复用该地址的**活体**，收尾拓扑重建
   * getSubShapes 报 SM_ERR=1001 / wasm `memory access out of bounds`。
   * 调用方须先从 solidCache 删除/覆盖本条目再调用（守卫按剩余引用判定）。
   */
  private disposeSolidHandle(handle: BrepHandle): void {
    if (this.isSolidHandleReferenced(handle)) return
    this.releaseNativeHandle(handle)
  }

  /** 失败语句清理：释放该语句新建且未被 solidCache 持有的临时句柄（eager 档）。 */
  private discardFailedStatementHandles(handles: ReadonlySet<unknown>): void {
    if (this.nativeLifetime.active || !this.kernel) return
    const kept = new Set<unknown>(this.solidCache.values())
    for (const handle of handles) {
      if (kept.has(handle)) continue
      try {
        this.releaseNativeHandle(handle as BrepHandle)
      } catch {
        /* 清理为 best-effort：不覆盖原始失败信息 */
      }
    }
  }

  /**
   * Releases one handle with the kernel. In 'gc' mode this must go through the handle liveness
   * registry: mark the handle's RefBox as released and unregister its finalizer before
   * releasing the kernel object — otherwise a late finalizer after the next GC would release
   * a handle number that the allocator may already have reused. In 'eager' mode the kernel is
   * called directly (the historical behaviour).
   * @param handle - Kernel handle to release.
   */
  private releaseNativeHandle(handle: BrepHandle): void {
    const kernel = this.kernel
    if (!kernel) return
    this.runInCtx(() => getRuntimeState().backends?.handleCounter?.onRelease?.(handle, 'explicit'))
    if (this.nativeLifetime.active) this.nativeLifetime.release(handle, kernel)
    else releaseKernelHandle(kernel, handle)
  }

  /**
   * 'gc' mode: bookkeeping after a wrapped handle has been collected by the GC. With every
   * Shape wrapper unreachable, the name entries registered under that bare handle no longer
   * have an entity behind them; withdraw their derived caches too (otherwise solidCache keeps
   * a dangling / reusable handle number that exportBrepCache or topology rebuild would read
   * as a wrong or already released object).
   * @param handle - The collected handle.
   */
  private onNativeCollected(handle: BrepHandle): void {
    this.runInCtx(() => getRuntimeState().backends?.handleCounter?.onRelease?.(handle, 'collected'))
    const same = (h: unknown): boolean => h === handle || h === (handle as unknown as number)
    for (const [name, h] of this.solidCache) {
      if (same(h)) this.releasePartCaches([name])
    }
  }

  /** 句柄是否仍被 solidCache 的条目引用（原地变换共享判定）。 */
  private isSolidHandleReferenced(handle: BrepHandle): boolean {
    for (const h of this.solidCache.values()) {
      if (h === handle) return true
    }
    return false
  }

  private releasePartCaches(partNames: PartName[]): void {
    for (const name of partNames) {
      // solidCache: delete key first, then dispose——共享守卫按剩余引用判定
      // （原地变换链 eye/eyeMoved 同句柄：删本键后仍被兄弟条目引用则跳过真删，
      // 该 solid 仍是后者的活体持有物；最后一个引用者负责释放）。
      const handle = this.solidCache.get(name)
      if (handle !== undefined) {
        this.solidCache.delete(name)
        // 'gc' mode: cache eviction only withdraws the name entry and releases nothing — the
        // entity may still be referenced by a Shape inside an array element / nested object
        // (invisible to the registry view); its lifetime follows JS reachability.
        if (!this.nativeLifetime.active && !this.isSolidHandleReferenced(handle)) {
          this.disposeSolidHandle(handle)
        }
      }
      // 'gc' mode: withdraw the old Shape in the rehydration index as well (otherwise it pins
      // the evicted old handle in memory forever).
      if (this.nativeLifetime.active) this.hydratedShapes.delete(name)
      // brepChain.meshShapeCache
      this.brepChain?.meshShapeCache?.delete(name)
      // 同密度精化的幂等记录（引用判据已随 mesh 删除失配，这里删是卫生动作）
      this.refinedDensityCache.delete(name)
      this.releaseDisplayMeshHandle(name)
      // topologyCache / statementCache
      this.topologyCache.delete(name)
      this.statementCache.delete(name)
      this.namingCache.delete(name)
    }
  }

  /**
   * 前缀重放式 update 增量执行（P0-5）。
   *
   * 流程：
   * 1. 保守闸门 G0–G8 判定——任一命中则退化为全量 `executeDirectText`；
   * 2. 公共前缀扫描定位首个变更行 → 物理行；
   * 3. `unitRanges(newCode)` 映射物理行 → 单元起始行 `startLine`；
   * 4. `releasePartCaches(replayKeys)` 失效派生缓存；
   * 5. `directExecutor.replayFrom(newCode, startLine, opts)` 重放后缀区间；
   * 6. `outcome.failedAt` → 降级全量（§4.7）；
   * 7. `collectDirectResult` 组装结果。
   *
   * @param oldCode - 变更前文本（不信任，G3 校验与内部 accumulatedCode 一致）。
   * @param newCode - 变更后文本。
   * @param opts - 执行选项。
   * @returns ExecutionResult。
   */
  private async updateIncremental(
    oldCode: string,
    newCode: string,
    opts?: ExecuteOptions,
  ): Promise<ExecutionResult> {
    const de = this.directExecutor
    this.claimBackends()

    // ── 保守闸门 G0–G8 ──

    // G1: 本实例从未执行过
    if (this.accumulatedCode === null) {
      return this.executeDirectText(newCode, opts, 'first-run')
    }

    // G3: 宿主传入的 oldCode 与内部基准不一致
    if (oldCode.trim() !== this.accumulatedCode.trim()) {
      return this.executeDirectText(newCode, opts, 'old-code-mismatch')
    }

    // 切分行数组（两侧均按 \r?\n 切分）
    const oldLines = this.accumulatedCode.split(/\r?\n/)
    const newLines = newCode.split(/\r?\n/)

    // G2: 存在删除（new 比旧短）
    if (newLines.length < oldLines.length) {
      return this.executeDirectText(newCode, opts, 'lines-decreased')
    }

    // G0: 非标准解析基线
    const { ranges, lineOffset } = de.unitRanges(newCode)
    if (lineOffset !== 0) {
      return this.executeDirectText(newCode, opts, 'non-standard-baseline')
    }

    // G6: params 变化
    const paramsFp = stableFingerprint(opts?.params ?? null)
    if (paramsFp !== this.lastParamsFingerprint) {
      return this.executeDirectText(newCode, opts, 'params-changed')
    }

    // G7: 注册库集合变化
    const libIdsEntries = [...this.libIds.entries()].sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
    )
    const libIdsFp = stableFingerprint(libIdsEntries)
    if (libIdsFp !== this.lastLibIdsFingerprint) {
      return this.executeDirectText(newCode, opts, 'libs-changed')
    }

    // G5: 上一轮产生了装配运动学位姿
    if (this.lastHadKinematics) {
      return this.executeDirectText(newCode, opts, 'kinematics')
    }

    // G4: 含相对 import 的多文件场景
    const meta = extractMetadata(newCode, { defaultNs: this.defaultNsName, security: this.securityPolicy, namespaces: Object.keys(this.libs), opDims: this.buildOpDims() })
    // 2026-10-23 stream preview：执行期活跃 meta（collectLiveSnapshot 读取）。
    this.activeMeta = meta
    if ((meta.imports ?? []).some((imp) => isRelativeSpecifier(imp.specifier))) {
      return this.executeDirectText(newCode, opts, 'relative-imports')
    }

    // ── 公共前缀扫描 ──
    // 逐行 trim 比较；空行/纯空白行等价
    let firstDiff = -1
    const maxLen = Math.max(oldLines.length, newLines.length)
    for (let i = 0; i < maxLen; i++) {
      const a = oldLines[i] ?? ''
      const b = newLines[i] ?? ''
      if (a.trim() !== b.trim()) {
        firstDiff = i
        break
      }
    }

    // 零变更路径（§4.6）
    if (firstDiff === -1) {
      return this.zeroChangePath(newCode, meta, opts)
    }

    // ── 映射物理行 → 单元起始行 ──
    const physicalLine = firstDiff + 1
    const adjusted = physicalLine - lineOffset
    let startLine: number | undefined
    // 找包含该行的单元（物理行落在块单元内部 → 块起始行）
    for (const r of ranges) {
      if (r.lineNo <= adjusted && adjusted <= r.endLine) {
        startLine = r.lineNo
        break
      }
    }
    if (startLine === undefined) {
      // 找首个 lineNo > physical 的单元（纯追加场景）
      for (const r of ranges) {
        if (r.lineNo > adjusted) {
          startLine = r.lineNo
          break
        }
      }
    }
    // 映射结果为空（改动只落在末尾注释/空行，其后无任何单元）
    if (startLine === undefined) {
      return this.zeroChangePath(newCode, meta, opts)
    }

    // ── 计算 replayKeys（与 DirectExecutor.replayFrom 同逻辑，用于 releasePartCaches） ──
    const allUnitsParsed = de.unitRangesWithWrites(newCode)
    // ── 前缀污染检测：旧代码的后缀写过、新代码前缀仍要用的键 ─────────────────────
    // 前缀之所以能"保留不跑"，前提是它在**新代码下的值**等于旧前缀跑出来的值。这条
    // 前提会被一种常见写法打破：旧代码在 startLine 之后**改写了一个前缀变量**——
    //   A: [1: `let part0 = cad.box(…)`, 2: `cad.translate(part0, …)`]   ← 裸调用原地写回
    //   B: [1: `let part0 = cad.box(…)`, 2: `let part1 = …`, 3: `let part2 = union(…)`]
    // 第 1 行是新代码的前缀（跳过），可 ctx 里的 part0 已经被 A 的第 2 行平移过 ——
    // 重放出来就是一个**被平移两次 / 平移了但新代码不该平移**的几何（对拍实测错位）。
    // 显式重赋值链（`part0 = cad.translate(part0, …)`）同样中招，不是裸调用独有的。
    //
    // 修法不是"看到污染就全量"，而是把起点回退到**被污染键的 producer 行**：那里重新
    // 算出干净值，其后的行全部重放，增量收益仍然保留（回退量 = 改动点到 producer 的距离）。
    // 找不到 producer（理论上不可能：键写在旧后缀里、又被新前缀写 ⇒ 新前缀有 producer）
    // 时退回全量——报错好于算错。
    const newPrefixWrites = new Set<string>()
    for (const u of allUnitsParsed) {
      if (u.lineNo < startLine) for (const w of u.writes) newPrefixWrites.add(w)
    }
    // 旧的单元表必须按旧文本解析。注意副作用：解析会重建变换期地图（inplaceWrites /
    // fnParams），而这一步之后 replayFrom 还会用新文本再解析一次，所以最终生效的是
    // 新代码那一份 —— 顺序不能反过来。
    const oldUnitsParsed = de.unitRangesWithWrites(this.accumulatedCode)
    const oldSuffixWrites = new Set<string>()
    for (const u of oldUnitsParsed) {
      if (u.lineNo >= startLine) for (const w of u.writes) oldSuffixWrites.add(w)
    }
    const polluted = [...oldSuffixWrites].filter((w) => newPrefixWrites.has(w))
    if (polluted.length > 0) {
      const producerLines: number[] = []
      for (const u of allUnitsParsed) {
        if (u.lineNo >= startLine) continue
        if (u.writes.some((w) => polluted.includes(w))) producerLines.push(u.lineNo)
      }
      if (producerLines.length === 0) {
        return this.executeDirectText(newCode, opts, 'prefix-polluted')
      }
      startLine = Math.min(startLine, ...producerLines)
    }
    const replayUnits = allUnitsParsed.filter((u) => u.lineNo >= startLine)
    const suffixWrites = new Set<string>()
    for (const u of replayUnits) for (const w of u.writes) suffixWrites.add(w)
    const prefixWrites = new Set<string>()
    for (const u of allUnitsParsed) {
      if (u.lineNo < startLine!) for (const w of u.writes) prefixWrites.add(w)
    }
    const replayKeys: string[] = []
    for (const w of suffixWrites) {
      if (!prefixWrites.has(w)) replayKeys.push(w)
    }

    // ── ctx 收敛：新代码不再产出的键必须消失（2026-10-19 切工程缺陷）──────────
    // 重放只跑 `[startLine, ∞)`，**没有任何一步删除旧代码写过、新代码不写的 ctx 键**。
    // 持久 ctx 因此跨工程存活着上一个工程的产出，`collectDirectResult` 扫
    // `listCtxKeys()` 会把它们当 outputs/terminals 带出去：
    //   · 宿主侧表现 1：切换工程后旧工程的零件还留在画面上（旧模型的 mesh 被当终端渲染）；
    //   · 宿主侧表现 2：这些"新代码里没有 producer 行"的变量会污染 live-shapes 的
    //     消费关系，严重时新工程的终端被判定成"已被消费" → 一条终端都不剩（空画面）。
    // 判据用「上一轮代码的写键 − 新代码的写键」，不是 ctx 键全集：params / import
    // seed 由宿主预置、不属任何 code 的 writes，混进来会被误删。
    const newWrites = new Set<string>()
    for (const unit of allUnitsParsed) for (const w of unit.writes) newWrites.add(w)
    const staleKeys = [...de.currentWrittenKeys].filter((key) => !newWrites.has(key))
    if (staleKeys.length > 0) {
      // 先释放派生缓存（solid / topology / statement）再删 ctx：句柄所有权在
      // releasePartCaches，只删 ctx 键会把内核资源留在缓存里。
      this.releasePartCaches(staleKeys.map((key) => asPartName(key)))
      de.deleteCtxVars(staleKeys)
    }

    // ── 派生缓存失效 ──
    this.releasePartCaches(replayKeys.map((k) => asPartName(k)))

    // ── 脚本链偏好：前缀声明核对（cad.useMeshChain） ──
    // 增量重放跳过前缀（其效果由上次执行保留）。useMeshChain 语句本身被改掉/删掉时，
    // 新代码前缀不再声明该偏好 → 清除，否则重放会沿用陈旧的链（新代码已不要求它）。
    // ── 重放 ──
    // G4 already checked: no relative imports → moduleLoad.seed = {}
    const libLoadFailure = await this.autoLoadLibsFromImports(meta.imports)
    if (libLoadFailure) return libLoadFailure

    const replayScopeHooks = this.wireMeasuredHook(this.wireScopeHooks(opts), meta)
    const replayConsumeRule = this.consumeRuleOpts(meta)
    const execOpts: DirectExecOpts = {
      params: opts?.params,
      ...(replayScopeHooks.beforeStatement ? { beforeStatement: replayScopeHooks.beforeStatement } : {}),
      ...(replayScopeHooks.afterStatement ? { afterStatement: replayScopeHooks.afterStatement } : {}),
      ...(opts?.executionTimeoutMs !== undefined ? { executionTimeoutMs: opts.executionTimeoutMs } : {}),
      ...(replayConsumeRule ? { consumeRule: replayConsumeRule } : {}),
    }

    // ExecutionLimitError / ParseError / security scan errors propagate
    // (not degraded — only failedAt triggers degradation below)
    const outcome = await de.replayFrom(newCode, startLine, execOpts)

    // ── 失败降级（§4.7）──
    if (outcome.failedAt) {
      this.drainScopeFrames()
      de.reset()
      return this.executeDirectText(newCode, opts, 'replay-failed')
    }

    // ── 组装结果 ──
    this.accumulatedCode = newCode
    // skippedUnits 用「全文单元数 − 实际重放数」：块单元的行号可能重复（同一块内
    // 多条语句），所以按 units 长度算，不按行号差算。
    const result = await this.collectDirectResult(meta, opts, {
      path: 'incremental',
      startLine,
      replayedUnits: outcome.executedLines.length,
      skippedUnits: Math.max(0, allUnitsParsed.length - outcome.executedLines.length),
    })
    // Record fingerprints after successful execution
    this.pushDimWarnings(result, meta)
    if (this.consumeWarnings.length > 0) result.infos.push(...this.consumeWarnings)
    this.recordFingerprints(opts)
    return result
  }

  /**
   * 零变更路径（§4.6）：不执行任何语句，但需重新 collectDirectResult。
   */
  private async zeroChangePath(
    newCode: string,
    meta: UiMetadata,
    opts?: ExecuteOptions,
  ): Promise<ExecutionResult> {
    const de = this.directExecutor
    this.claimBackends()
    this.accumulatedCode = newCode
    const libLoadFailure = await this.autoLoadLibsFromImports(meta.imports)
    if (libLoadFailure) return libLoadFailure
    await this.ensureBrepChain()
    de.clearRoundState()
    // 零变更：一个单元都没执行，全部单元都是复用。
    const totalUnits = de.unitRanges(newCode).ranges.length
    return this.collectDirectResult(meta, opts, {
      path: 'noop',
      reason: 'zero-change',
      replayedUnits: 0,
      skippedUnits: totalUnits,
    })
  }

  /**
   * 记录指纹快照（每次成功执行结束时调用）。
   */
  private recordFingerprints(opts?: ExecuteOptions): void {
    this.lastParamsFingerprint = stableFingerprint(opts?.params ?? null)
    const libIdsEntries = [...this.libIds.entries()].sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
    )
    this.lastLibIdsFingerprint = stableFingerprint(libIdsEntries)
    this.lastHadKinematics = this.directExecutor.kinematicsSnapshot.size > 0
  }

  // ── 公开：释放 ──

  /**
   * Dispose the runtime, releasing all acquired OCCT handles and clearing every
   * cache. The instance is unusable afterwards.
   */
  dispose(): void {
    // 所有权在持久 solidCache：释放全部 OCCT handle（§9 决策 2）。
    // 顺序（2026-10-29）：先清引用表再释放——disposeSolidHandle 的共享守卫按「剩余
    // 引用」判定，边迭代边释放会被共享句柄的兄弟条目全部拦截（teardown 全泄漏）。
    // 共享句柄经 Set 去重只释放一次；kernel 侧 disposeHandle 幂等兜底重复释放。
    const handles = new Set<BrepHandle>(this.solidCache.values())
    this.solidCache.clear()
    if (this.nativeLifetime.active) {
      // 'gc' mode: also release handles held only by escaped references (array elements /
      // nested objects) that are in no name registry; then close the registry — no finalizer
      // touches a kernel afterwards (when the host disposes the old project's runtime and
      // creates a new one, handle numbers may already be reused by live objects of it).
      for (const handle of this.nativeLifetime.liveHandles()) handles.add(handle)
      for (const handle of handles) this.releaseNativeHandle(handle)
      this.nativeLifetime.close()
      this.runInCtx(() => setNativeLifetime(null))
    } else {
      for (const handle of handles) {
        this.disposeSolidHandle(handle)
      }
    }
    this.statementCache.clear()
    this.topologyCache.clear()
    this.namingCache.clear()
    this.refinedDensityCache.clear()
    // Layout handles hold a reference on their source mesh: release layouts BEFORE meshes.
    for (const entry of this.displayTopologyHandles.values()) {
      this.ports.kernelHandles?.meshTopology?.release(entry.topology)
    }
    this.displayTopologyHandles.clear()
    this.displayTopologyRevisions.clear()
    for (const h of this.displayMeshHandles.values()) {
      this.ports.kernelHandles?.releaseMesh(h)
    }
    this.displayMeshHandles.clear()
    this.handleRefineCache.clear()
    this.hydratedShapes.clear()
    this.brepChain = null
    this.kernel = null
    this.directExecutor.reset()
    clearLastExecutionContext(this.execCtx)
  }
}

// ── 工厂函数 ──

import { createApiNamespace } from '../api/api-namespace'
import { createFaiNamespace } from '../api/fai'

/**
 * Create a CadRuntime with the built-in `cad` namespace auto-registered as the
 * default library.
 *
 * This is the single public `createRuntime` entry point. Hosts get "engine +
 * standard library" in one call. The `cad` binding name is **reserved** —
 * passing `libs.cad` throws (cad is engine-built-in and cannot be overridden).
 * Hosts may still register third-party libraries under any other name.
 *
 * @param ports - the host-injected environment capabilities.
 * @param libs - the host-injected library namespaces. Must NOT contain `cad`.
 * @param options - optional runtime options (e.g. `execBackend`, `tessellation`).
 * @returns a new CadRuntime with `cad` registered as the default namespace.
 * @throws if `libs.cad` is present (cad is a reserved binding name).
 */
export function createRuntime(ports: HostPorts, libs?: Record<string, LibNamespace>, options?: CadRuntimeOptions): CadRuntime {
  if (libs && 'cad' in libs) {
    throw new Error(
      'E_CAD_RESERVED: "cad" is an engine-built-in reserved namespace. ' +
      'Hosts cannot override or replace it. Use a different name for your ' +
      'custom library, or omit libs.cad to use the built-in cad namespace.',
    )
  }
  if (libs && 'cad_mesh' in libs) {
    throw new Error(
      'E_CAD_RESERVED: "cad_mesh" is an engine-built-in reserved namespace. ' +
      'Inject a custom mesh surface through ports.meshNamespace instead.',
    )
  }
  for (const name of ['occt', 'smlib'] as const) {
    if (libs && name in libs) {
      throw new Error(
        `E_CAD_RESERVED: "${name}" is an engine-built-in reserved namespace and cannot be overridden.`,
      )
    }
  }
  // Host libs MUST go through registerLib (not the constructor's direct assignment) so
  // admitCompatLib lifts bare functions — otherwise a library like @faicad/faijs-gears
  // whose factories return Promise<Result<BrepHandle>> flows the raw Result to the script
  // face: `let wheel = gears.spurGear(...)` stores a Result object (not a Shape), and the
  // next `cad.union(base, wheel)` strips it as a plain options object → E_BOOLEAN_NO_ARGS.
  // The constructor stores whatever it is given verbatim into this.libs/this.namespaces
  // (legacy from the monorepo refactor); only registerLib runs the compatOp admission.
  // Pass an empty libs bag to the constructor and register host libs after the built-ins.
  const rt = new CadRuntime(ports, undefined, options)
  rt.registerLib('cad', createApiNamespace(), {
    default: true,
    packageName: '@faicad/faijs',
  })
  // Mark `cad` as reserved — any subsequent `registerLib('cad', ...)` from the
  // host will be rejected by the guard at the top of registerLib.
  rt._cadReserved = true
  // `fai`：几何构造器 / 阵列原语 / 数据表（方案 2026-12-15-script-facility-extension §4）。
  // autoLift: false —— 这些是纯函数（规则求值、段环构造），不进 op 分派/血缘图；
  // 注册成 lib 绑定是为了让静态面（metadata-extractor 的 namespaces /
  // security-scanner 的命名空间保护）与执行面（`__ns.fai.foo(...)`）看到同一个绑定。
  rt.registerLib('fai', createFaiNamespace(), {
    packageName: '@faicad/faijs',
    autoLift: false,
  })
  rt._faiReserved = true
  // 引擎独占命名空间：occt / smlib 只暴露对应引擎独有的原生方法（静态生成），
  // 共同能力留在 cad。绑定名与 cad 同级保留，宿主不可覆盖。
  rt.registerLib('occt', createOcctNamespace() as unknown as LibNamespace, {
    packageName: '@faicad/faijs',
    autoLift: false,
  })
  rt._occtNsReserved = true
  rt.registerLib('smlib', createSmlibNamespace() as unknown as LibNamespace, {
    packageName: '@faicad/faijs',
    autoLift: false,
  })
  rt._smlibNsReserved = true
  // 网格面命名空间（方案 2026-12-15-api-split-brep-mesh §6.5）：网格 op 的实现住在
  // `@faicad/faijs-mesh`，core 不 import 它——宿主经 `ports.meshNamespace` 注入才存在
  // 保留绑定 `cad_mesh`；不注入则该绑定不存在（纯 BREP 运行时，方案 §6.1 不变量 1）。
  const meshNs = ports.meshNamespace as unknown as LibNamespace | undefined
  if (meshNs) {
    rt.registerLib('cad_mesh', meshNs, { packageName: '@faicad/faijs-mesh', autoLift: false })
    rt._meshNsReserved = true
  }
  // Register host-injected libraries through registerLib so admitCompatLib lifts bare
  // functions (autoLift inferred = !hasDualOp && !hasMeshOp). packageName is not known
  // here (hosts hand over already-loaded namespaces); assertLibDecl(undefined) → neutral,
  // and library kernels (e.g. gears' gearKernel) still gate the active engine at runtime.
  if (libs) {
    for (const [binding, ns] of Object.entries(libs)) {
      rt.registerLib(binding, ns)
    }
  }
  return rt
}

/**
 * Create a bare CadRuntime without auto-registering the built-in `cad` namespace.
 *
 * For hosts that want a pure engine (e.g. only using the parser / runtime
 * framework with a custom op set). `CadRuntime` itself can also be constructed
 * directly via `new CadRuntime(...)` — this function is the named factory
 * counterpart to avoid creating another same-name variant.
 *
 * @param ports - the host-injected environment capabilities.
 * @param libs - the host-injected library namespaces (no cad auto-registration).
 * @param options - optional runtime options.
 * @returns a new CadRuntime without cad registered.
 */
export function createBareRuntime(ports: HostPorts, libs?: Record<string, LibNamespace>, options?: CadRuntimeOptions): CadRuntime {
  if (libs && 'cad' in libs) {
    throw new Error(
      'E_CAD_RESERVED: "cad" is an engine-built-in reserved namespace. ' +
      'Hosts cannot register or override it. Use a different name for your ' +
      'custom library, or use createRuntime() to get the built-in cad namespace.',
    )
  }
  return new CadRuntime(ports, libs, options)
}
