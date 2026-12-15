/**
 * runtime-state — 全局运行时状态锚点（零依赖层）
 *
 *
 * 本模块位于 L0+（零运行时依赖），是 L3 API 面（core/src/api）与
 * cad-runtime（L2）之间唯一的共享状态。**放在这一层是为了避免循环依赖**：
 * api/ 不能 import cad-runtime（cad-runtime/api-namespace.ts 已经 import 了 api/）。
 *
 * 承载三类状态：
 * 1. Backends —— 宿主注入的环境资源（内核 / 端口 / 模式 / 平台库命名空间）
 * 2. 当前执行语句 —— keep() 归属用（引擎在语句 fn 之前设置）
 * 3. Shape 身份表 —— 构造器登记（isShape 依据）与 Shape→PartName 反查
 *
 * ⚠️ 依赖方向红线：本文件不得 import 任何 src/ 下的模块（只可 import type）。
 */

import type { NativeLifetimeMode, NativeRef } from './brep/native-lifetime'
import type { PartName, StmtId } from './identity'
import type { ImportModel } from './mesh/import-model'
import type { Vec3 } from './shape/types'

/**
 * Lightweight execution anchor — carries only the fields consumed by
 * library functions via getCurrentStmt(): `id` (StmtId), `outputs` (PartName[]),
 * `callee`, and `hasAssignment`. The DirectExecutor creates these from
 * line-number + writes.
 */
export interface ExecutionAnchor {
  readonly id: string
  readonly outputs: PartName[]
  readonly callee?: string
  readonly hasAssignment?: boolean
}

// ── 后端配置（宿主注入的环境资源）──

/**
 * 执行模式（与 src/cad-runtime/ports.ts 的 ExecutionMode 保持一致）。
 *
 * 此处重复定义是为了保持本模块零依赖。一致性由 `cad-runtime/runtime.ts:460`
 * （`mode: this.mode`，`ExecutionMode` → 本类型的赋值）在编译期间接钉住：
 * 只给 `ExecutionMode` 加成员而不加到这里 → 该行 tsc 报错。
 * （2026-09-22 核实：无独立守卫测试。）
 */
export type RuntimeExecutionMode = 'auto' | 'brep' | 'mesh'

/**
 * 宿主环境（与 src/cad-runtime/ports.ts 的 `HostEnv` 保持一致）。
 *
 * 重复定义的理由与 `RuntimeExecutionMode` 相同：本模块零依赖。一致性由
 * `cad-runtime/runtime.ts` 的 `get hostEnv() { return portsOf().hostEnv }`
 * 在编译期间接钉住——只给一侧加成员而另一侧不加 → 该行 tsc 报错。
 *
 * 用途：导出命令（`cad.exportStl` / `cad.exportBrep`）只在 `'node'` 宿主开放，
 * 其余值（含未声明）执行即报 `E_HOST_UNSUPPORTED`。判据是端口装配期声明的事实，
 * 不做运行期环境探测。
 */
export type RuntimeHostEnv = 'node' | 'browser' | 'weapp'

/** 宿主注入的环境资源。字段类型用宽松结构，避免本模块依赖具体实现。 */
export interface Backends {
  /** 契约版本（装配期校验，不兼容即抛错） */
  readonly contractVersion: number
  /** 执行配置（可变对象，宿主可在运行期切换） */
  readonly config: {
    mode: RuntimeExecutionMode
    /** 当前 BREP 引擎 id（注册表首个注册者；未注册为 null）。静态判据（引擎身份）读。 */
    brepEngineId?: string | null
    /**
     * 宿主环境（端口装配期声明的事实；未声明 = undefined）。静态判据（导出命令的
     * 宿主门，`api/internal/l3-bridge.ts#assertHostFor`）读；与执行模式 / 引擎身份
     * 正交，不做运行期探测。
     */
    hostEnv?: RuntimeHostEnv
    /**
     * Script-face export policy (assembly-time declaration; default 'deny'
     * keeps the fail-closed behavior). 'noop' lets the export ops short-circuit
     * to a no-op on a non-node host — no payload read, no serialization, no
     * bytes; the statement passes with an undefined result. Read by
     * `api/internal/l3-bridge.ts#hostGate` alongside `hostEnv`.
     */
    scriptExportPolicy?: 'deny' | 'noop'
  }
  /**
   * 几何后端（**宿主装配槽**）。brep 引擎异步初始化 → 用 getter。
   *
   * ⚠️ **库代码与 op 代码一律不得直读 `kernel.brep`**：值是当前引擎的 `BrepEngineApi`
   * 实例（由 `brep-chain.ts` 从 `engine.primitives` 写入）——中立代码经 `getBrepApi()`
   * （`brep/handle-bridge.ts`，本文件是零依赖层，不能 import 它），平台代码经
   * `getOcctKernel()` / `getBrepKitKernel()`。直读该槽位会拿到 `unknown` 并需要一次
   * 断言，那正是「假装统一内核」事故的成因。
   *
   * 为什么本字段必须留在**公开类型**里（不能用 JSDoc 的内部标记 + stripInternal 隐藏）：
   * `Backends` 是宿主装配契约（公开的 `configureBackends` 的入参），宿主必须能给 `kernel`
   * 赋值——一旦隐藏，连 core 自己的 `test/support/host-env.ts` 都得靠 `as unknown as`
   * 才能调用公开 API。「库不得读」是**读侧**约束，由
   * `scripts/check-lib-layering.mjs` 的 `raw-kernel-slot` 规则（禁 `getBackends`）在 CI
   * 层强制——用类型隐藏来表达「禁止读」是错的工具（它同时禁掉了写）。
   */
  readonly kernel: {
    /** 当前引擎的 L1 契约面实例；库/op 代码请用 `getBrepApi()`（见本字段上方说明）。 */
    readonly brep: unknown | null
    readonly csg: unknown | undefined
    readonly sdf: unknown | undefined
    /**
     * 网格实体后端（网格语义路径的内核；`brep/mesh-solid.ts` 的 `MeshSolidBackend`）。
     *
     * **与 `brep` 独立**：mesh 零件既可以在「宿主用 OCCT 做 BREP、用 brepkit 做
     * mesh」的装配下产出，也可以在纯 mesh 模式下产出。未装配 → `undefined`，
     * 此时 `load` 的 mesh 路径保持"裸网格、无近似拓扑"的历史行为（这不是静默
     * 降级：没有网格内核是宿主的装配事实，与"规范化失败"是两回事）。
     *
     * 类型在本模块里写 `unknown`（零依赖红线），权威类型见 `MeshSolidBackend`。
     */
    readonly meshSolid?: unknown
  }
  /** 宿主端口（透传 HostPorts） */
  readonly fonts: unknown
  readonly texture: unknown
  readonly assets: unknown
  readonly events: unknown
  /** faijs 平台库命名空间（引擎不区分它与第三方库——都是库函数；由宿主注入，core 不默认装配） */
  readonly cad?: LibNamespace
}

/**
 * 契约版本。破坏性变更 +1。加载第三方库时校验，不兼容即抛错。
 *
 * v3（P23，§5.2 / D11）：`defineOp` 的实现边界统一为 Result 语义——实现可返回
 * `Result`（边界 unwrap，`err` → 抛错）、可抛错（归一为带 op 名的错误），
 * 也可照旧返回裸产物（透传）；并新增 D11 `positional` 位置形态声明。
 * v2 → v3 是破坏性变更：按 v2 契约构建的库必须重新构建。
 */
export const CONTRACT_VERSION = 3

/** 库函数签名（引擎视角：任意参数的普通函数，信息均匀化，不按名字分支）。 */
export type LibFn = (...args: any[]) => unknown

/** 库命名空间：函数名 → 库函数（faijs 平台库与第三方库同构）。 */
export interface LibNamespace {
  [name: string]: LibFn
}

/**
 * 契约版本校验（P7 第三方库通道）：加载时校验，不兼容即抛错（不静默降级）。
 * 第三方库模块若带 contractVersion 字段（与 CONTRACT_VERSION 对齐），必须匹配。
 *
 * @param lib - the library module whose contractVersion field is validated.
 */
export function assertContractVersion(lib: { contractVersion?: unknown }): void {
  if (lib.contractVersion !== undefined && lib.contractVersion !== CONTRACT_VERSION) {
    throw new Error(
      `[faijs] library contract version mismatch: got ${String(lib.contractVersion)}, expected ${CONTRACT_VERSION}`,
    )
  }
}

/**
 * brep 强制模式下的不支持错误（mesh-only 函数 / 输入不在 BREP 链）。
 *
 * 由分派路径抛出，CadRuntime 捕获后转换为 ExecutionResult.failedAt
 * （与旧解释器"brep 模式立即返回 E_BREP_UNSUPPORTED，不静默回退 mesh"的语义一致）。
 * P2 起定义在本层（零依赖），L3 API 命名空间与引擎共享同一类（instanceof 判定）。
 */
export class BrepUnsupportedError extends Error {
  /** The statement that triggered the unsupported operation, when available. */
  readonly stmt?: ExecutionAnchor
  constructor(message: string, stmt?: ExecutionAnchor) {
    super(message)
    this.name = 'BrepUnsupportedError'
    this.stmt = stmt
  }
}

/**
 * Unsupported error for mesh-forced mode (brep-only functions, or auto-mode
 * brep-only functions with a broken input chain).
 *
 * Symmetric to BrepUnsupportedError: thrown statically by the dispatch path,
 * caught by CadRuntime and converted into ExecutionResult.failedAt. A brep-only
 * function being unavailable in mesh mode is expected behavior (mode ×
 * implementation-set mismatch), not a bug fallback — the static-dispatch red
 * line (no try-catch, no runtime fallback) is unchanged.
 */
export class MeshUnsupportedError extends Error {
  /** The statement that triggered the unsupported operation, when available. */
  readonly stmt?: ExecutionAnchor
  constructor(message: string, stmt?: ExecutionAnchor) {
    super(message)
    this.name = 'MeshUnsupportedError'
    this.stmt = stmt
  }
}

/**
 * 宿主环境不支持错误——导出命令只在 node 宿主开放。
 *
 * 与 BrepUnsupportedError / MeshUnsupportedError 并列的第三类「执行前静态拒绝」：
 * 由 API 侧的断言器（`api/internal/l3-bridge.ts#assertHostFor`）在实现体之前抛出，
 * 不经 dispatchPath、不做运行期回退。CadRuntime 捕获后转换为
 * ExecutionResult.failedAt，`failedAt.code` 取本类的 `code`。
 *
 * 定义在本层（零依赖）以便 L3 API 面与引擎共享同一类（instanceof 判定）。
 *
 * 判据是「脚本可由 AI 生成任意代码、属不受信输入」：导出把「往哪写、写几份、
 * 写什么」的决定权交给脚本文本，浏览器 / 小程序里这种动作必须由宿主入口触发
 * （用户点的按钮，或宿主自己调用的库面字节通道）。
 */
export class HostUnsupportedError extends Error {
  /** 语句锚点（引擎在语句执行前设置，与兄弟错误类同构）。 */
  readonly stmt?: ExecutionAnchor
  /** 稳定错误码（落进 ExecutionResult.failedAt.code，供宿主程序化区分错误种类）。 */
  readonly code = 'E_HOST_UNSUPPORTED'
  constructor(message: string, stmt?: ExecutionAnchor) {
    super(message)
    this.name = 'HostUnsupportedError'
    this.stmt = stmt
  }
}

// ── 状态容器 ──

/**
 * The global runtime state singleton: backend configuration, the currently
 * executing statement, and the Shape identity tables (constructor registry,
 * identity slots, and Shape → PartName reverse lookup).
 */
export interface FaijsRuntimeState {
  readonly stateVersion: number
  /** 后端配置（configureBackends 写入） */
  backends: Backends | undefined
  /** 当前执行语句锚点（引擎在语句 fn 之前设置） */
  currentStmt: ExecutionAnchor | undefined
  /** Shape 构造器登记（isShape 的唯一依据） */
  readonly created: WeakSet<object>
  /** Shape 身份槽 */
  readonly slots: WeakMap<object, ShapeSlot>
  /** Shape → PartName 反查（keep 与 dependentsOf 用） */
  readonly shapeToName: WeakMap<object, PartName>
  /** 同语句 lineage 去重标记（define-op 写入；语句边界 setCurrentStmt 重置）。 */
  registeredStmtId: StmtId | undefined
  /** 宿主配置的全局三角化密度（createRuntime 写入；未配置为 undefined）。 */
  tessellation: TessellationDensity | undefined
  /**
   * BREP 显示 mesh 三角化时机（createRuntime 写入；未配置 = 'eager'，历史行为）。
   * 'defer' 见 docs/plans/2026-10-21-weapp-tessellation-defer-plan.md。
   */
  tessellationTiming: 'eager' | 'defer' | undefined
  /**
   * 脚本链偏好（`cad.useMeshChain` 语句写入；引擎在每次全量执行起点重置为 null）。
   * 分派只在 `config.mode === 'auto'` 时读取——宿主显式 mode 是地板。
   */
  chainPref: ChainPreference | null | undefined
  /**
   * 运行时提示收集（api 层经 `reportRuntimeNotice` 上报，如布尔减共面自动规避；
   * 引擎在 execute/append 成功路径收尾经 `takeRuntimeNotices` 并入 ExecutionResult.infos，
   * 随 CLI 报告统一输出）。可选字段：跨 bundle 共享 state 时旧构建可能没有该字段。
   */
  runtimeNotices?: string[]
  /** 与 `runtimeNotices` 等长同序的结构化诊断（方案 2026-12-14 F7）。可选字段：旧构建没有。 */
  runtimeNoticeEntries?: RuntimeNoticeEntry[]
  /**
   * `reportRuntimeNoticeOnce` 的去重键集合（同一 key 一次执行只报一条提示）。
   * 可选字段：同 `runtimeNotices`，跨 bundle 共享 state 时旧构建可能没有。
   */
  runtimeNoticeKeys?: Set<string>
  /**
   * 测量模式（方案 2026-12-13 §3.4）：'off'（默认）不测量；'named' 只测主动测量的；
   * 'all' 全量测量每个产生的 shape。采集在语句收尾（DirectExecutor afterStatement）做。
   */
  measureMode?: MeasureMode
  /**
   * 测量项规格列表（配合 measureMode）；undefined = 全测（'all' 的默认）。
   */
  measureSpecs?: MeasureSpec[]
}

// ── 函数 BREP 域（控制流放松方案 §5.6 / D13） ──
// 本机函数体内的瞬态 BREP 句柄：进入函数时开启登记域，op 输出句柄写入时经
// registerFunctionBrep 登记；函数返回后引擎取走域、释放除返回值可到达句柄外的全部
// （对齐「调用方负责句柄生命周期」brep-ops.ts 与 meshesToStep 的 finally 模式）。
// 全局计数与 DirectExecutor.userFunctionDepth 同步（单 runtime 场景，与 setCurrentStmt 同构）。

let functionBrepDepth = 0
const functionBrepDomain: unknown[] = []

/** 进入函数 BREP 域（DirectExecutor 执行 local 语句 fn 之前调用）。 */
export function enterFunctionBrep(): void {
  if (functionBrepDepth === 0) functionBrepDomain.length = 0
  functionBrepDepth++
}

/** 退出函数 BREP 域（fn 结束后调用）。 */
export function exitFunctionBrep(): void {
  functionBrepDepth = Math.max(0, functionBrepDepth - 1)
}

/**
 * 登记函数域内新产生的 BREP 句柄（hook 点在 op 输出 shape 槽位写入处——fromBrep）。
 * 非函数域（depth = 0）时 no-op（零开销，现状路径不变）。
 * @param solid - 新产生的 OCCT 句柄。
 */
export function registerFunctionBrep(solid: unknown): void {
  if (functionBrepDepth > 0) functionBrepDomain.push(solid)
}

/**
 * 取走当前函数域的句柄登记表并清空（引擎在 fn 结束后调用，随后释放非返回值句柄）。
 * @returns 当前函数域的句柄登记表快照。
 */
export function takeFunctionBrepDomain(): unknown[] {
  const domain = [...functionBrepDomain]
  functionBrepDomain.length = 0
  return domain
}

/** Shape 身份槽（OCCT 句柄 + 网格实体句柄 + 网格面句柄 + 面演化 + 拓扑命名 + 装配行为）。 */
export interface ShapeSlot {
  /** BREP 精度链句柄。与 `meshSolid` / `meshFace` **互斥**（同时存在 = 缺陷）。 */
  solid?: unknown
  /**
   * 网格实体句柄（近似链）。与 `solid` **互斥**——网格零件按定义没有精度链，
   * BREP 实体也不携带网格实体。互斥由 `backend-dispatch.assertShapeSlotExclusive`
   * 在分派前静态校验（不给运行时"选边站"的机会；方案 §3.2）。
   *
   * 它只表示"这个 Shape 是网格零件"这一事实，句柄的生命周期由
   * `brep/mesh-solid.ts` 的 `MeshSolidRegistry` 持有。
   */
  meshSolid?: unknown
  /**
   * 网格链**面**句柄（近似链的构造中几何，方案 2026-10-01 §4 Phase 3）。
   *
   * 与 `solid` / `meshSolid` 互斥：它是网格链上的一张面（`sketchOnFace` 在
   * 近似拓扑面上铺草图后的产物），既不是精度链实体，也不是网格零件本身。
   * 它存在的原因和 BREP 链上「面 Shape」完全对称——BREP 侧 `sketchOnFace` 返回
   * `fromBrep(face, { solid: face })`，面句柄同样占着 `solid` 槽；网格侧若把面句柄
   * 塞进 `solid`，`hasBrep` 会变真、分派会走精度链，在只有网格后端的宿主上必然报错。
   * 所以面句柄需要自己的一格，不能借位。
   */
  meshFace?: unknown
  faceEvolution?: Map<number, number[]>
  /**
   * 【缺省方向改造】平面法向提示（世界坐标单位向量）。由 `fromBrep` 在
   * profile / sketchOnPlane 等「按已知平面构面」的产物上登记；变换 op 共变传播。
   * `cad.extrude` 缺省方向的优先来源，缺省时回落内核 surfaceNormal。
   */
  planeNormal?: Vec3
  // 1.10 前置③：roleTable 槽字段已删除——权威落点在血缘图旁挂
  // （topology/naming/lineage.ts 的 recordOutput / tableOfPart），
  // 解析缓存 miss 由回走重算恢复（api/topo-resolve.ts）。
  /** mesh/primitive 面 hint 快照（§3.6 setTopology 注入时由 runtime 提炼写入，解析兜底用）。 */
  faceHints?: unknown
  behavior?: unknown
  /**
   * Liveness token of the BREP handle (GC-driven handle lifetime, `nativeLifetime: 'gc'`).
   * Not written in the `'eager'` mode. Written by `attachBrep` via {@link adoptNativeHandle}:
   * the slot is held by a Shape, so a reachable wrapper keeps the RefBox reachable and the
   * kernel must not release the `solid` handle.
   */
  nativeRef?: NativeRef
}

// ── Native handle lifetime (GC-driven) ──

/**
 * Structural projection of the handle liveness registry at the zero-dependency layer (the
 * implementation is `NativeLifetime` in `brep/native-lifetime.ts`; this module may only
 * import types, so it connects by structural matching).
 */
export interface NativeHandleAdopter {
  /** Mode of this registry. */
  readonly mode: NativeLifetimeMode
  /**
   * Looks up (or creates) the RefBox for a handle. Registers it in the `'gc'` mode when the
   * environment supports it, otherwise returns undefined.
   * @param handle - Kernel handle just written to the identity slot.
   * @param kernel - Kernel that produced the handle (L1 contract surface, structure unknown).
   * @returns The handle's RefBox, or undefined when not registered.
   */
  adopt(handle: unknown, kernel: unknown): NativeRef | undefined
}

/**
 * Handle liveness registry of the current cad-runtime instance (written by `createRuntime`
 * in the `'gc'` mode; null in the `'eager'` mode or before a runtime exists). Single-runtime
 * scope, same as `currentStmt`.
 */
let activeNativeLifetime: NativeHandleAdopter | null = null

/**
 * Effective handle lifetime mode.
 * @returns `'eager'` (the historical behaviour) when no registry is installed, otherwise the
 * installed registry's mode.
 */
export function getNativeLifetimeMode(): NativeLifetimeMode {
  return activeNativeLifetime?.mode ?? 'eager'
}

/**
 * Installs this instance's handle liveness registry at construction; pass null to uninstall
 * on dispose.
 * @param lifetime - Registry of this instance, or null (uninstall / `'eager'` mode).
 */
export function setNativeLifetime(lifetime: NativeHandleAdopter | null): void {
  activeNativeLifetime = lifetime
}

/**
 * Current instance's handle liveness registry (diagnostics / tests).
 * @returns The installed registry, or null in the `'eager'` mode / before a runtime exists.
 */
export function getNativeLifetime(): NativeHandleAdopter | null {
  return activeNativeLifetime
}

/**
 * Registers a BREP handle just attached to the identity slot with the liveness registry
 * (single call site: `attachBrep` in `shape.ts`). Several wrappers of one handle share one
 * RefBox.
 * @param handle - Kernel handle just written to `slot.solid`.
 * @returns The handle's RefBox; undefined (not registered) in `'eager'` mode, on an
 * unsupported environment, or when no kernel is available.
 */
export function adoptNativeHandle(handle: unknown): NativeRef | undefined {
  const lifetime = activeNativeLifetime
  if (!lifetime) return undefined
  return lifetime.adopt(handle, getRuntimeState().backends?.kernel.brep)
}

/**
 * 装配变换（引擎应用）：求解在库（solveTransforms），应用与下游失效在引擎（P6）。
 * index = 成员下标（compound.children 内）。
 */
export interface AssemblyTransform {
  index: number
  quaternion: [number, number, number, number]
  pivot: [number, number, number]
  translation: [number, number, number]
  rotationMatrix: number[]
}

/**
 * do_assemble 的待应用变换登记（P6：求解 ≠ 传播）。
 * 库只把求解结果写到这里；引擎在语句执行后取走并应用 + 失效下游。
 */
const pendingAssemblyKeys = new Set<object>()
const pendingAssemblyTransforms = new WeakMap<object, AssemblyTransform[]>()

/**
 * Register a compound's pending assembly transforms (called from the
 * do_assemble method body; accumulates across calls).
 *
 * @param c - the compound object that owns the transforms.
 * @param ts - the assembly transforms to append.
 */
export function setPendingAssemblyTransforms(c: object, ts: AssemblyTransform[]): void {
  if (ts.length === 0) return
  pendingAssemblyKeys.add(c)
  const existing = pendingAssemblyTransforms.get(c) ?? []
  pendingAssemblyTransforms.set(c, [...existing, ...ts])
}

/**
 * Take all pending assembly transforms and clear them (called by the engine's
 * afterStatement hook; consumed exactly once).
 *
 * @returns the list of compounds with their accumulated transforms.
 */
export function takePendingAssemblyTransforms(): Array<{ compound: object; transforms: AssemblyTransform[] }> {
  const out: Array<{ compound: object; transforms: AssemblyTransform[] }> = []
  for (const c of pendingAssemblyKeys) {
    const ts = pendingAssemblyTransforms.get(c)
    if (ts && ts.length > 0) out.push({ compound: c, transforms: ts })
    pendingAssemblyTransforms.delete(c)
  }
  pendingAssemblyKeys.clear()
  return out
}

// ── P3：运动副位姿登记（ExecutionResult.kinematics）──
// 与 pendingAssemblyTransforms 同模式：库只把 solveKinematics 的 per-member 位姿
// 写到这里，引擎在语句执行后取走并放入 ExecutionResult.kinematics（宿主动画/导出
// 从 ExecutionResult 读取，不新增返回值消费语义）。

/** 单个成员的位姿（position + faijs [x,y,z,w] rotation；与 api/assembly/joints 的 KinematicsPose 结构一致）。 */
export interface AssemblyKinematicsPose {
  position: [number, number, number]
  rotation: [number, number, number, number]
}

/** 位姿键：成员名 → AssemblyKinematicsPose（含恒等链根；键 = PartName）。 */
export type AssemblyKinematics = Record<string, AssemblyKinematicsPose>

const pendingKinematicsKeys = new Set<object>()
const pendingAssemblyKinematics = new WeakMap<object, AssemblyKinematics>()

/**
 * Register a compound's pending assembly kinematics (P3; called from the
 * do_assemble/solve method body; accumulates across calls).
 *
 * @param c - the compound object that owns the kinematics.
 * @param kin - per-member poses keyed by member name (all members, incl. identity).
 */
export function setPendingAssemblyKinematics(c: object, kin: AssemblyKinematics): void {
  pendingKinematicsKeys.add(c)
  pendingAssemblyKinematics.set(c, kin)
}

/**
 * Take all pending assembly kinematics and clear them (called by the engine after
 * an assembly statement; consumed exactly once).
 *
 * @returns the list of compounds with their per-member kinematics.
 */
export function takePendingAssemblyKinematics(): Array<{ compound: object; kinematics: AssemblyKinematics }> {
  const out: Array<{ compound: object; kinematics: AssemblyKinematics }> = []
  for (const c of pendingKinematicsKeys) {
    const kin = pendingAssemblyKinematics.get(c)
    if (kin) out.push({ compound: c, kinematics: kin })
    pendingAssemblyKinematics.delete(c)
  }
  pendingKinematicsKeys.clear()
  return out
}

const STATE_VERSION = 1
const KEY = '__FAICAD_FAIJS_RUNTIME__'

/**
 * 获取全局状态（单例）。
 *
 * 挂在 globalThis 上是为了让"两份 faijs 代码"（宿主 bundle 一份、第三方库
 * 打进一份）共享同一份状态——两份 WeakSet 会导致 Shape 身份不通（几何孤岛）。
 * 构建期去重（external）是主手段，这里是兜底。
 *
 * @returns the shared global runtime state singleton.
 */
export function getRuntimeState(): FaijsRuntimeState {
  const g = globalThis as unknown as Record<string, unknown>
  const existing = g[KEY] as FaijsRuntimeState | undefined
  if (existing) {
    if (existing.stateVersion !== STATE_VERSION) {
      throw new Error(
        `[faijs] runtime state version mismatch: loaded=${existing.stateVersion}, expected=${STATE_VERSION}`,
      )
    }
    return existing
  }
  const created: FaijsRuntimeState = {
    stateVersion: STATE_VERSION,
    backends: undefined,
    currentStmt: undefined,
    created: new WeakSet<object>(),
    slots: new WeakMap<object, ShapeSlot>(),
    shapeToName: new WeakMap<object, PartName>(),
    registeredStmtId: undefined,
    tessellation: undefined,
    tessellationTiming: undefined,
    chainPref: undefined,
    runtimeNotices: [],
  }
  g[KEY] = created
  return created
}

// ── 运行时提示收集（供 api 层上报确定性诊断，随 ExecutionResult.infos 输出） ──

/**
 * 一条结构化运行时诊断（方案 2026-12-14 F7）。
 *
 * `message` 与 `ExecutionResult.infos[i]` 是同一条文本；额外字段只做**可断言**：
 * `code` 让下游能写 `expect(entries).toEqual([])`（纯文本做不到），`op`/`lineNo`
 * 让"哪条语句放的这一炮"无需再人工二分。
 */
export interface RuntimeNoticeEntry {
  /** 机器可读码：`W_*`（提示）或 `E_*`（降级但继续执行的真错误）。 */
  code: string
  /** 严重度：`warn` = 需要人看一眼；`info` = 纯记录。 */
  severity: 'info' | 'warn'
  /** 与 `ExecutionResult.infos` 中对应项逐字相同。 */
  message: string
  /** 产炮的 op 名（如 `revolve` / `cut` / `boolean`）。 */
  op?: string
  /** 语句行号（脚本面 1-based；拿不到时缺省）。 */
  lineNo?: number
}

/**
 * 上报一条运行时提示（如布尔减「共面自动规避」）。引擎在 execute/append 成功路径
 * 收尾经 `takeRuntimeNotices` 并入 `ExecutionResult.infos`，由 CLI 报告统一打印。
 * 未进入执行收尾（宿主直调 api 而非 runtime.execute）时提示静默保留在 state 中，
 * 不抛错、不影响结果——提示永远不阻断执行。
 *
 * @param msg 提示文案（含 `[faijs]` 前缀与上下文，如语句 id）。
 * @param meta 可选的结构化字段（`code` 缺省按 `W_UNCLASSIFIED` 记）。
 */
export function reportRuntimeNotice(msg: string, meta?: Omit<RuntimeNoticeEntry, 'message' | 'severity'> & { severity?: 'info' | 'warn' }): void {
  const st = getRuntimeState()
  ;(st.runtimeNotices ??= []).push(msg)
  ;(st.runtimeNoticeEntries ??= []).push({
    code: meta?.code ?? 'W_UNCLASSIFIED',
    severity: meta?.severity ?? 'warn',
    message: msg,
    ...(meta?.op === undefined ? {} : { op: meta.op }),
    ...(meta?.lineNo === undefined ? {} : { lineNo: meta.lineNo }),
  })
}

/**
 * 上报一条运行时提示，但**同一 `key` 每次运行只报一次**。
 *
 * 用于“参数语义提醒”这类在同一脚本里会重复几十次的情况（阵列里的每个基元都会
 * 命中同一条规则）。去重键存在 runtime state 里，随一次执行结束一起丢弃，不跨
 * 执行泄漏。
 *
 * @param key 去重键（建议 `op + ':' + 规则名`）。
 * @param msg 提示文案（同 {@link reportRuntimeNotice}）。
 * @param meta 结构化字段（告警码 / op / 行号 / 严重度）；缺省按 `W_UNCLASSIFIED` 记录。
 */
export function reportRuntimeNoticeOnce(
  key: string,
  msg: string,
  meta?: Omit<RuntimeNoticeEntry, 'message' | 'severity'> & { severity?: 'info' | 'warn' },
): void {
  const st = getRuntimeState()
  const seen = (st.runtimeNoticeKeys ??= new Set<string>())
  if (seen.has(key)) return
  seen.add(key)
  reportRuntimeNotice(msg, meta)
}

/**
 * 取出并清空运行时提示（引擎收尾调用；未消费的提示留在 state 中不丢）。
 *
 * @returns 本次收集到的全部运行时提示（数组可为空）。
 */
export function takeRuntimeNotices(): string[] {
  return takeRuntimeNoticeBatch().messages
}

/**
 * 取出并清空运行时提示（**文本 + 结构化**同批取走，引擎收尾用）。
 *
 * 与 `takeRuntimeNotices` 是同一份缓存：两者都会清空，所以引擎只能调用其中之一。
 * 这里返回两路且**等长同序**（`entries[i].message === messages[i]`），下游可以按需只消费一路。
 *
 * @returns `messages`（纯文本，进 `infos`）与 `entries`（带 code，进 `infoEntries`）。
 */
export function takeRuntimeNoticeBatch(): { messages: string[]; entries: RuntimeNoticeEntry[] } {
  const st = getRuntimeState()
  const messages = st.runtimeNotices ?? []
  const entries = st.runtimeNoticeEntries ?? []
  st.runtimeNotices = []
  st.runtimeNoticeEntries = []
  // 去重键只在**一次执行内**有效：引擎在每次 execute 收尾取走提示，这里一并清空，
  // 否则第二次执行里同一规则会被上一次的 key 静默吞掉（实测踩过）。
  st.runtimeNoticeKeys = new Set<string>()
  // 兜底：若某条提示只进了 messages 没进 entries（旧代码路径 / 跨 bundle 混合），
  // 补一条 W_UNCLASSIFIED，保持两路等长——"等长"是这个 API 的契约。
  if (entries.length !== messages.length) {
    const patched: RuntimeNoticeEntry[] = messages.map((m, i) => entries[i] ?? {
      code: 'W_UNCLASSIFIED',
      severity: 'warn',
      message: m,
    })
    return { messages, entries: patched }
  }
  return { messages, entries }
}

// ── 全量测量开关（方案 2026-12-13 §3） ──

/**
 * 测量项规格：决定 `ShapeMeasurement.values` 中填充哪些可测量值。
 * - `'volume'` — 体积（solid）
 * - `'centerOfMass'` — 质心 [x, y, z]
 * - `'bbox'` — 包围盒 { min, max }
 * - `'area'` — 表面积
 * - `'counts'` — 面/边/顶点计数
 * - `'all'` — 全部（默认）
 */
export type MeasureSpec = 'volume' | 'centerOfMass' | 'bbox' | 'area' | 'counts' | 'all'

/**
 * 测量模式：
 * - `'off'`（默认）— 不测量，`ExecutionResult.measurements` 不出现。
 * - `'named'` — 只测脚本显式主动测量的（配合 `cad.measureVolume` 等）。
 * - `'all'` — 全部产生过的 shape（不论是否已被消费），按「已消费/未消费」分组。
 */
export type MeasureMode = 'off' | 'named' | 'all'

/**
 * 单个 shape 的测量结果快照。
 */
export interface ShapeMeasurement {
  /** 脚本变量名（PartName） */
  name: string
  /** 产生语句行号 */
  producerLine?: number
  /** 引擎来源 */
  engine: 'occt' | 'manifold' | 'none'
  /** 可测量值（按 MeasureSpec 填充；未测的项为 undefined） */
  values: Partial<{
    volume: number
    centerOfMass: [number, number, number]
    bbox: { min: [number, number, number]; max: [number, number, number] }
    area: number
    faces: number
    edges: number
    vertices: number
  }>
  /** 结束时合并：消费行；undefined = 未被消费（仍是终端） */
  consumedAt?: number
}

/** 当前执行轮次的测量快照收集区（执行前清空，收尾时读出）。 */
let measurementBuffer: ShapeMeasurement[] = []

/**
 * 设置测量模式。
 * @param mode - 测量模式（'off' | 'named' | 'all'）。
 * @param specs - 测量项规格列表（仅 'all'/'named' 时生效；undefined = 全测）。
 */
export function setMeasureMode(mode: MeasureMode, specs?: MeasureSpec[]): void {
  const st = getRuntimeState()
  st.measureMode = mode
  st.measureSpecs = specs
}

/**
 * 获取当前测量模式。
 * @returns 当前模式（未设置为 'off'）。
 */
export function getMeasureMode(): MeasureMode {
  return getRuntimeState().measureMode ?? 'off'
}

/**
 * 获取当前测量项规格列表。
 * @returns 规格列表（未设置为 undefined = 全测）。
 */
export function getMeasureSpecs(): MeasureSpec[] | undefined {
  return getRuntimeState().measureSpecs
}

/**
 * 执行开始前清空测量缓冲区（由 runtime.execute 调用）。
 */
export function clearMeasurementBuffer(): void {
  measurementBuffer = []
}

/**
 * 记录一条测量快照（由 DirectExecutor afterStatement 钩子调用）。
 * @param m - 测量结果。
 */
export function pushMeasurement(m: ShapeMeasurement): void {
  measurementBuffer.push(m)
}

/**
 * 取出并清空测量缓冲区（由 runtime 收尾调用）。
 * @returns 本次执行收集到的全部测量快照。
 */
export function takeMeasurements(): ShapeMeasurement[] {
  const out = measurementBuffer
  measurementBuffer = []
  return out
}

// ── 三角化密度（宿主可调，proposal 2026-10-07） ──

/**
 * Host-tunable tessellation density for BREP triangulation defaults.
 * Maps to OpenSCAD $fa (angularDeflection, radians) / $fs (linearDeflection, mm).
 */
export interface TessellationDensity {
  /** Angular deflection in radians (OpenSCAD $fa converted to rad). Default 2π/64. */
  angularDeflection?: number
  /** Linear deflection in mm (OpenSCAD $fs). Default 0.1. */
  linearDeflection?: number
  /**
   * linearDeflection 的**来源模式**（缺省 'absolute' = 现状）。
   *
   * - `'absolute'`：`linearDeflection` 是绝对毫米值（矢高），对所有 solid 一视同仁。
   * - `'bbox-relative'`：linear 按**每个 solid 自己的包围盒对角线**比例动态取，
   *   落在 [0.5mm, 20mm] 区间内（常量见 `brep/effective-deflection.ts` 的
   *   `COARSE_*`）。固定 1mm 在几十毫米级零件上合适，到 1 米级就会被切成上百段；
   *   按对角线取则让"清晰度随零件大小走"，大零件不再因 linear 过细。
   *
   * 模式只决定 **linear 从哪来**；angular 始终由 `angularDeflection` 给
   * （见 `resolveTessellationFor`）。
   */
  linearMode?: 'absolute' | 'bbox-relative'
}

const DEFAULT_TESSELLATION_ANGULAR = (2 * Math.PI) / 64
// Inlined 0.1 mm default — this file must not import src modules (zero-dep layer);
// mirrors DEFAULT_LINEAR_DEFLECTION (tolerance.ts).
const DEFAULT_TESSELLATION_LINEAR_MM = 0.1

/**
 * Read the host-configured tessellation density (missing fields fall back to
 * the built-in defaults: 2π/64 rad angular, 0.1 mm linear). Pure read — no
 * throw when unset (unlike getBackends, density is an optional tuning knob).
 * @returns the effective density with both fields filled (never undefined).
 */
export function getTessellation(): Required<TessellationDensity> {
  const t = getRuntimeState().tessellation
  return {
    angularDeflection: t?.angularDeflection ?? DEFAULT_TESSELLATION_ANGULAR,
    linearDeflection: t?.linearDeflection ?? DEFAULT_TESSELLATION_LINEAR_MM,
    linearMode: t?.linearMode ?? 'absolute',
  }
}

/**
 * Host/runtime sets the global tessellation density at construction time.
 * Values must be positive; a mis-set knob is a host bug and must surface here.
 * @param tessellation - the density to set; undefined fields keep the built-in default.
 */
export function configureTessellation(tessellation: TessellationDensity): void {
  if (tessellation.angularDeflection !== undefined && !(tessellation.angularDeflection > 0)) {
    throw new Error('[faijs] tessellation.angularDeflection must be > 0')
  }
  if (tessellation.linearDeflection !== undefined && !(tessellation.linearDeflection > 0)) {
    throw new Error('[faijs] tessellation.linearDeflection must be > 0')
  }
  getRuntimeState().tessellation = { ...tessellation }
}

// ── 三角化时机（延迟三角化，方案 2026-10-21-weapp-tessellation-defer-plan） ──

/** BREP 显示 mesh 三角化时机。 */
export type TessellationTiming = 'eager' | 'defer'

/**
 * 读当前三角化时机（缺省 'eager' = 每个 BREP op 产出即三角化，历史行为）。
 * 纯读——未配置时返回默认值（与 getTessellation 同款旋钮语义）。
 * @returns 当前生效的 `TessellationTiming`（未配置时为 'eager'）。
 */
export function getTessellationTiming(): TessellationTiming {
  return getRuntimeState().tessellationTiming ?? 'eager'
}

/**
 * 宿主/runtime 在构造期设置三角化时机。
 *
 * - `'eager'`：现状——每个 BREP op 产出即 `kernel.meshShape`。
 * - `'defer'`：op 产出**不**三角化（空 mesh + `BREP_LAZY_TESS` 描述符），由 runtime
 *   在结果收尾时对**终端**物化（可见终端必物化；隐藏终端按拓扑开关），中间产物永不
 *   物化。物化参数与创建时相同 → 拓扑 mesh 与显示 mesh 同源（架构红线不破）。
 *
 * @param timing - 目标时机；非法值抛错（宿主配置错误必须当面暴露，不静默回退）。
 */
export function configureTessellationTiming(timing: TessellationTiming): void {
  if (timing !== 'eager' && timing !== 'defer') {
    throw new Error('[faijs] tessellationTiming must be "eager" or "defer"')
  }
  getRuntimeState().tessellationTiming = timing
}

// ── 脚本级链偏好（cad.useMeshChain，2026-10-22 weapp mesh 链） ──

/**
 * 脚本声明的执行链偏好：'mesh' 强制 mesh 路径，'brep' 强制 BREP 路径，
 * null = 无偏好（auto 规则）。
 *
 * 语义（三个落点）：
 * - 分派（`cad-runtime/backend-dispatch.ts` decidePath）：只在 `config.mode === 'auto'`
 *   时生效——宿主显式 mode='brep'/'mesh' 是地板，脚本偏好不覆盖宿主配置；
 * - 重置：每次全量执行（DirectExecutor.runCode 起点）重置为 null，脚本从零声明；
 *   update 增量重放**保留**（重放起点前的语句是权威——它们的偏好沿用上次执行结果）；
 *   更新把 useMeshChain 语句本身改掉/删掉时，由 runtime.updateIncremental 的前缀
 *   扫描兜底（新代码前缀不再声明该偏好 → 清除）。
 * - 链互斥红线不变：偏好只是"选路径"，混链输入仍由 assertMeshSolidInputs 静态报错，
 *   绝不会把一侧输入悄悄归约到另一侧。
 */
export type ChainPreference = 'brep' | 'mesh'

/**
 * 设置脚本链偏好（`cad.useMeshChain` 语句体调用；传 null 清除 = 回到 auto 规则）。
 * @param pref - 'brep' | 'mesh'，或 null（无偏好）。
 */
export function setChainPreference(pref: ChainPreference | null): void {
  getRuntimeState().chainPref = pref
}

/**
 * 读取当前脚本链偏好（未声明 = null）。
 * @returns the active script chain preference, or null.
 */
export function getChainPreference(): ChainPreference | null {
  return getRuntimeState().chainPref ?? null
}

// ── 后端配置读写 ──

/**
 * 宿主在启动时调用一次，注入环境资源。
 *
 * @param backends - the host-injected environment resources.
 */
export function configureBackends(backends: Backends): void {
  getRuntimeState().backends = backends
}

/**
 * 读取后端配置。库函数通过它获取内核与宿主端口。
 *
 * 未配置时抛错——不要返回默认值兜底（配置是宿主的责任，缺失必须暴露）。
 *
 * @returns the configured backend resources.
 */
export function getBackends(): Backends {
  const b = getRuntimeState().backends
  if (!b) {
    throw new Error('[faijs] backends not configured: call configureBackends() before executing')
  }
  return b
}

/**
 * 当前**配置**的活动 BREP 引擎 id（宿主经 `configureBackends({ config: { brepEngineId } })`
 * 声明）。库级引擎门禁用——它读的是宿主声明的活动引擎，而非注册表默认（注册表默认
 * 是装配期第一个注册者，二者可能不同；见 `brep/engine/registry.ts` 的 `getActiveBrepEngineId`）。
 *
 * 这是库代码在不触碰裸槽位（`getBackends().kernel.brep` 被分层门禁禁止）的前提下，
 * 唯一能拿到的「当前活动引擎」信息。未配置返回 `null`。
 *
 * @returns 活动引擎 id，或 `null`（未配置）。
 */
export function getConfiguredBrepEngineId(): string | null {
  return getBackends().config.brepEngineId ?? null
}

// ── 当前执行语句（引擎内部状态）──

/**
 * 引擎在语句 fn 之前调用（替换现状的 exec.currentStmt = source）。
 *
 * @param stmt - the statement currently being executed.
 */
export function setCurrentStmt(stmt: ExecutionAnchor | undefined): void {
  const s = getRuntimeState()
  // 语句边界：锚点变化（含语句结束置 undefined）时解除同语句 lineage 去重标记，
  // 使下一条语句（或同 id 复跑）重新获得注册资格；同一条语句内 TS 库函数
  // （如 cq-compat Workplane op）连续调用多个 defineOp 时共享锚点，标记保持
  // 生效，嵌套调用正确跳过注册（见 define-op 的 isOuter 判定）。
  if (s.currentStmt?.id !== stmt?.id) s.registeredStmtId = undefined
  s.currentStmt = stmt
}

/**
 * 读取当前执行语句。库函数不应调用它（F1）。
 *
 * @returns the currently executing statement, or undefined if none.
 */
export function getCurrentStmt(): ExecutionAnchor | undefined {
  return getRuntimeState().currentStmt
}

// ── Shape 身份表 ──

/**
 * Shape → 变量名反查（keep 与 dependentsOf 依赖）。
 *
 * @param shape - the shape to look up.
 * @returns the part name registered for the shape, or undefined.
 */
export function nameOf(shape: object): PartName | undefined {
  return getRuntimeState().shapeToName.get(shape)
}

/**
 * 登记 Shape → 变量名映射。
 *
 * @param shape - the shape to register.
 * @param name - the part name to associate with the shape.
 */
export function setName(shape: object, name: PartName): void {
  getRuntimeState().shapeToName.set(shape, name)
}

// ── keep 声明（库函数体调用）──

/**
 * 登记回调类型。由 DirectExecutor 在装配时注入（保持 runtime-state 零依赖）。
 *
 * 声明拆成两个正交位（2026-12-14）：`kept` = 豁免消费，`hidden` = 默认不显示。
 * 库函数体只能声明 `keep`（kept && !hidden）与 `keepHidden`（kept && hidden）；
 * `kept:false + hidden:true` 是脚本级 `a.hide()` 的形态（不豁免消费）。
 */
export type KeepSink = (stmtId: string, names: PartName[], decl: { kept: boolean; hidden: boolean }) => void

let keepSink: KeepSink | undefined

/**
 * 引擎装配 keep 的落地目标（DirectExecutor.registerKeep）。
 *
 * @param sink - the keep callback registered by the engine, or undefined to clear.
 */
export function setKeepSink(sink: KeepSink | undefined): void {
  keepSink = sink
}

/**
 * 函数体 keep 声明：声明保留这些 Shape 对应的变量（可见）。
 *
 * 库作者在库函数体内调用：
 * ```ts
 * import { keep } from '@faicad/faijs'
 * export function group(params) {
 *   keep(...params.members)
 *   return compound(params.members)
 * }
 * ```
 *
 * 归属到"当前正在执行的语句"（引擎在 fn 之前 setCurrentStmt）。
 * 未登记在 shapeToName 的对象（库内部的自定义对象）被忽略——这是刻意的静默。
 *
 * 脚本侧替代姿势见 docs/api-contract.md §6.6「终端生命周期与量测时序」：
 * 量测中间件的三种姿势（消费前量测 / keep 包装 / executeScript includeOutputs）。
 *
 * @param shapes - the shapes whose corresponding variables should be kept.
 */
export function keep(...shapes: unknown[]): void {
  registerKeep(shapes, { kept: true, hidden: false })
}

/**
 * 函数体 keep 声明：保留但 canvas 不渲染（布尔系函数的源）。
 *
 * @param shapes - the shapes whose corresponding variables should be kept hidden.
 */
export function keepHidden(...shapes: unknown[]): void {
  registerKeep(shapes, { kept: true, hidden: true })
}

function registerKeep(shapes: unknown[], decl: { kept: boolean; hidden: boolean }): void {
  const stmt = getRuntimeState().currentStmt
  if (!stmt || !keepSink) return
  const names: PartName[] = []
  for (const s of shapes) {
    if (s === null || typeof s !== 'object') continue
    const n = nameOf(s)
    if (n !== undefined) names.push(n)
  }
  if (names.length === 0) return
  keepSink(String(stmt.id), names, decl)
}

// ── 文件单位登记（unit-system §10.6：load op 的 detectedUnit 回传）──
// 与 pendingAssemblyTransforms 同模式：load op 把读出的文件声明单位写到这里，
// 引擎在语句执行后取走并按 part 名放进 ExecutionResult.detectedUnits（宿主写进
// LoadedFileModel.sourceUnit，不新增返回值消费语义）。

/** Per-part declared file units (key = PartName; null-never — absent key = unknown). */
export type DetectedUnits = Map<PartName, string>

const pendingDetectedUnits = new Map<PartName, string>()

/**
 * Register a part's declared file unit (called from the load op body; the unit
 * is metadata only — coordinates are already base-unit, never re-scaled).
 *
 * @param partName - the variable name the loaded shape will be bound to.
 * @param unit - the file's own declared unit (faijs UnitName).
 */
export function setPendingDetectedUnit(partName: PartName, unit: string): void {
  pendingDetectedUnits.set(partName, unit)
}

/**
 * Take all pending detected units and clear them (engine, after each statement;
 * consumed exactly once).
 *
 * @returns a fresh Map of part name → declared unit, copied from the pending
 *   store and cleared so it is consumed exactly once.
 */
export function takePendingDetectedUnits(): DetectedUnits {
  const out = new Map(pendingDetectedUnits)
  pendingDetectedUnits.clear()
  return out
}

// ── 多零件降级登记（fileid-container-and-nesting §5.4：cad.load 只支持单零件）──
// 与 pendingDetectedUnits 同模式：`cad.load` op 读到多零件文件（多 solid STEP /
// 多 object 3MF）时降级取第一个零件，并把"原文件零件数"登记到这里；引擎在语句
// 执行后取走并按 part 名放进 ExecutionResult.multiPartCounts（宿主据此弹警告
// 「该文件包含 N 个零件，当前仅加载第一个」，§5.4:166）。

/** Per-part declared multi-part degradation (key = PartName; absent = 单零件/无多零件文件). */
export type MultiPartCounts = Map<PartName, number>

const pendingMultiPartCounts = new Map<PartName, number>()

/**
 * Register a part that was downgraded from a multi-part file (called from the
 * load op body; the shape returned is only the first-part geometry).
 *
 * @param partName - the variable name the loaded (single) shape is bound to.
 * @param partCount - the total number of parts the source file declared (>= 2).
 */
export function setPendingMultiPartCount(partName: PartName, partCount: number): void {
  pendingMultiPartCounts.set(partName, partCount)
}

/**
 * Take all pending multi-part counts and clear them (engine, after each
 * statement; consumed exactly once).
 *
 * @returns a fresh Map of part name → part count, copied from the pending store.
 */
export function takePendingMultiPartCounts(): MultiPartCounts {
  const out = new Map(pendingMultiPartCounts)
  pendingMultiPartCounts.clear()
  return out
}

// ── 导入模型结构登记（方案 2026-10-06-step-3mf-multipart-import-plan.md §5.5）──
// 与 pendingDetectedUnits 同模式：`cad.load` op 在解析文件后把 ImportModel（零件
// 身份表 + 装配层级 + Bambu 视图）登记到这里；引擎在语句执行后取走并按 part 名
// 放进 ExecutionResult.importModels（宿主据此批量建 part / 消费装配结构）。单/多
// 零件均登记（单零件 parts 长度 1），宿主有统一消费入口，不必分叉。

const pendingImportModels = new Map<PartName, ImportModel>()

/**
 * Register a part's import model (called from the load op body; the geometry
 * lives in the returned Shape / CompoundShape.children, this is structure only).
 *
 * @param partName - the variable name the loaded shape will be bound to.
 * @param model - the import model (parts + optional assembly / bambu views).
 */
export function setPendingImportModel(partName: PartName, model: ImportModel): void {
  pendingImportModels.set(partName, model)
}

/**
 * Take all pending import models and clear them (engine, after each statement;
 * consumed exactly once).
 *
 * @returns a fresh Map of part name → import model, copied from the pending store.
 */
export function takePendingImportModels(): Map<PartName, ImportModel> {
  const out = new Map(pendingImportModels)
  pendingImportModels.clear()
  return out
}

// ── 网格实体登记（方案 2026-10-01 §3.3：load 的 mesh 路径产出网格实体 + 近似拓扑）──
// 与 pendingDetectedUnits 同模式：load op（在 core/src/extra）不能直接持有
// CadRuntime 实例，故把"规范化得到的句柄"与"近似拓扑数据"登记到这里，引擎在语句
// 执行后取走：句柄进 MeshSolidRegistry + 写 Shape 槽，拓扑进 topologyCache。
//
// 两步分开登记（而不是塞进一个结构）是为了让**拓扑可缺失**：句柄是 mesh 零件的
// 身份，拓扑是它的可用性；将来若出现"只有句柄、拓扑延后构建"的路径，不需要改协议。

const pendingMeshSolids = new Map<PartName, unknown>()
const pendingMeshTopologies = new Map<PartName, unknown>()

/**
 * 登记某 part 的网格实体句柄（load op 调用；由引擎在语句执行后收编）。
 *
 * @param partName - the variable name the loaded mesh shape will be bound to.
 * @param solid - the normalized mesh solid handle (opaque outside the mesh backend).
 */
export function setPendingMeshSolid(partName: PartName, solid: unknown): void {
  pendingMeshSolids.set(partName, solid)
}

/**
 * 取走全部待收编的网格实体句柄并清空（引擎在语句执行后调用，消费一次）。
 *
 * @returns a fresh Map of part name → mesh solid handle.
 */
export function takePendingMeshSolids(): Map<PartName, unknown> {
  const out = new Map(pendingMeshSolids)
  pendingMeshSolids.clear()
  return out
}

/**
 * 登记某 part 的近似拓扑数据（load op 调用；`SelectorRuntimeData`，本层只按
 * `unknown` 透传——零依赖红线）。
 *
 * @param partName - the variable name the loaded mesh shape will be bound to.
 * @param data - the serializable selector runtime data built from the mesh solid.
 */
export function setPendingMeshTopology(partName: PartName, data: unknown): void {
  pendingMeshTopologies.set(partName, data)
}

/**
 * 取走全部待收编的近似拓扑数据并清空（引擎在语句执行后调用，消费一次）。
 *
 * @returns a fresh Map of part name → selector runtime data.
 */
export function takePendingMeshTopologies(): Map<PartName, unknown> {
  const out = new Map(pendingMeshTopologies)
  pendingMeshTopologies.clear()
  return out
}
