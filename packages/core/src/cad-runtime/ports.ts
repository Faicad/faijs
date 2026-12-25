/**
 * Ports 接口定义 — Host 注入的环境能力
 *
 *
 * L2 CadRuntime 通过这些接口获取所有环境能力（CSG 计算、SDF 求值、字体、纹理、资产、事件）。
 * 不直接 import 任何 ?worker、window、document、zustand store——这些由 Host 实现。
 *
 * 两个宿主各自实现：
 * - browser host: WorkerCsgBackend / WorkerSdfBackend / BrowserFontProvider / ...
 * - node host (P3): InlineCsgBackend / InlineSdfBackend / NodeFontProvider / ...
 */

import type { PartName } from '../identity'
import type { LibNamespace } from '../runtime-state'
import type { LibMeta } from './lib-decl'
import type { AssetSource, KernelMeshHandlePort } from './kernel-mesh-handles'

// ── 共享类型 ──

/** 网格数据（与 csg.ts ManifoldMeshData 同构） */
export interface MeshData {
  positions: Float32Array
  indices: Uint32Array
}

/** 平面参数 */
export interface PlaneParams {
  normal: [number, number, number]
  offset: number
}

// Joinery param types live in `csg-port-types` (core) and are re-exported by the mesh
// implementation (`boolean/geo-convert`) so both sides share one structural identity.
export type {
  DovetailGrooveParams,
  DowelSplitParams,
  StraightTenonSplitParams,
} from './csg-port-types'
import type {
  DovetailGrooveParams,
  DowelSplitParams,
  StraightTenonSplitParams,
} from './csg-port-types'

/** 分割结果 */
export interface SplitResult {
  front: MeshData
  back: MeshData
  wedge: MeshData | null
}

// ── CsgBackend ──

/**
 * CSG 后端接口 — mesh 路径的布尔/分割操作。
 *
 * browser 实现：WorkerCsgBackend（经 csg-worker postMessage）
 * node 实现 (P3)：InlineCsgBackend（主线程直跑 manifold-3d）
 */
export interface CsgBackend {
  boolean(op: 'union' | 'subtract' | 'intersect', meshes: MeshData[]): Promise<MeshData>
  splitPlane(mesh: MeshData, plane: PlaneParams): Promise<{ front: MeshData; back: MeshData }>
  splitDovetail(
    mesh: MeshData,
    params: {
      planeNormal: [number, number, number]
      planeDistance: number
      planeCenter: [number, number, number]
      widthDir: [number, number, number]
      bboxWidthOnWidthDir: number
      groove: DovetailGrooveParams
    },
  ): Promise<SplitResult>
  splitDowel(
    mesh: MeshData,
    params: {
      planeNormal: [number, number, number]
      planeDistance: number
      planeCenter: [number, number, number]
      widthDir: [number, number, number]
      dowel: DowelSplitParams
      selectedSections?: number[] | null
    },
  ): Promise<SplitResult>
  splitStraightTenon(
    mesh: MeshData,
    params: {
      planeNormal: [number, number, number]
      planeDistance: number
      planeCenter: [number, number, number]
      widthDir: [number, number, number]
      tenon: StraightTenonSplitParams
      selectedSections?: number[] | null
    },
  ): Promise<SplitResult>
}

// ── SdfBackend ──

/**
 * SDF 后端接口 — SDF 求值。
 *
 * browser 实现：WorkerSdfBackend（经 sdf-worker postMessage）
 * node 实现 (P3)：InlineSdfBackend（主线程直跑）
 */
export interface SdfBackend {
  runSdf(
    code: string,
    params: Record<string, number>,
    bounds: [number, number, number, number, number, number],
    edgeLength: number,
    level?: number,
    tolerance?: number,
  ): Promise<MeshData>
}

// ── FontProvider ──

/**
 * 字体提供者接口。
 *
 * browser 实现：BrowserFontProvider（?url + fetch + fontRegistry DI）
 * node 实现 (P3)：NodeFontProvider（fs 字体加载）
 */
export interface FontProvider {
  /** 加载字体字节（按 key/path），返回 ArrayBuffer */
  loadFont(key: string): Promise<ArrayBuffer>
  /** 列出可用字体 key（node 端为资产目录，browser 端为注册表） */
  listFonts(): string[]
}

// ── TextureSampler ──

/**
 * 纹理采样接口 — knurl 纹理。
 *
 * browser 实现：CanvasTextureSampler（Image + canvas）
 * node 实现 (P3)：纯数据解码
 */
export interface TextureSampler {
  /** 采样纹理在 (u, v) 处的值 [0,1] */
  sample(u: number, v: number): number
  /** 纹理尺寸 */
  readonly width: number
  readonly height: number
}

// ── AssetResolver ──

/**
 * 资产解析接口 — load* 操作的字节来源。
 *
 * browser 实现：FaicadAssetResolver（faicad 会话缓存）
 * node 实现 (P3)：FsAssetResolver（--assets 目录/manifest）
 */
export interface AssetResolver {
  /** loadByKey 的 headless 等价物 */
  resolveByKey(key: string): Promise<{ bytes: ArrayBuffer; format?: string }>
  /** 本地文件路径（browser 下抛错） */
  resolveFile(path: string): Promise<ArrayBuffer>
  /** 网络 URL（两环境通用） */
  resolveUrl(url: string): Promise<ArrayBuffer>
  /**
   * Handle-mode asset source resolution (no JS byte copy). Used by `cad.load`
   * only when `HostPorts.kernelHandles` is provided; `path` never enters scripts.
   */
  resolveModelSource?(key: string): Promise<AssetSource>
}

// ── EventSink ──

/**
 * 事件通知接口 — BREP 丢失等事件。
 *
 * browser 实现：BrowserEventSink（window.dispatchEvent → toast）
 * node 实现 (P3)：CliEventSink（写入 stderr + 收集到 events 数组）
 */
export interface EventSink {
  emit(event: 'part-brep-lost', detail: { partName: PartName; callee: string; reason: string }): void
}

// ── LibLoader ──

/**
 * 库加载器接口 — 按 packageName 自动装载未注册的第三方库。
 *
 * 宿主实现：
 * - node CLI（createNodePorts）：白名单 + Node 原生 `import(name)`（monorepo
 *   workspace symlink 直接把裸包解析到包源码）。
 * - browser / demo：静态 `LIB_MODULES` 映射表（value 必须是静态字面量
 *   specifier，Vite/Rollup 才能静态分析打包；禁止变量传参的 import(name)）。
 * - vitest：复用浏览器映射表写法 + `await import('@faicad/…')`（alias 落位活源码）。
 */
export interface LibLoader {
  /** 按 packageName 加载库模块，返回其导出命名空间对象（与 registerLib 的 ns 同形）。 */
  loadLib(packageName: string): Promise<LibNamespace>
  /** 列出当前可加载的 packageName（check 阶段同步校验 import specifier 用）。 */
  listLibs(): string[]
  /** 自动装载的注册选项；缺省由推断式决定（有 dual-op 的库不提升，全裸函数库自动提升，与手动注入一致）。 */
  options?: {
    autoLift?: boolean
    /**
     * 按 packageName 的逐库 `autoLift` 覆盖（优先于 `options.autoLift`）。
     * 返回 `undefined` 时回落到全局选项 / 推断式。用于别名库：如 cq-compat 在
     * 浏览器 host 被全局 autoLift 提升后，compat 边界会改变实参形态，破坏其
     * 内部「以 Shape 受众」的借面逻辑（原 CLI 即按 autoLift=false 运行）。
     * 逐库关掉提升恢复 CLI 等价行为。
     */
    autoLiftFor?: (packageName: string) => boolean | undefined
  }
  /**
   * 按 packageName 取库自身的**装配元数据**（`package.json` 的 `faijs.lib` 定位声明
   * + `peerDependencies`）。逐库自动装载时由 runtime 读一次，喂给
   * `registerLib({ lib, peers })` 的装配期校验（§3.3 第 1 项）。
   *
   * 与 `options.autoLiftFor` 同源（都出自库的 `package.json`），但**必须同步**——
   * `autoLoadLibsFromImports` 在装载后立即调用，没有 await 的余地。
   *
   * 缺省 / 返回 `undefined` = 该来源不提供库声明事实 → 按中立处理（今日行为）。
   */
  libMetaFor?(packageName: string): LibMeta | undefined
  /**
   * 可选源码扫描钩子（§6.2 ②）：宿主返回库源码时走同一 SecurityScanner（A4，固定 strict）；
   * 不提供或返回 undefined 则跳过。不改 loadLib 返回值——返回 LibNamespace，
   * 往里挂 source 会被 admitCompatLib 当成导出值并污染命名空间。
   * @param packageName - the npm package name.
   * @returns the library source text if available, otherwise undefined.
   */
  loadSource?(packageName: string): Promise<string | undefined>
}

// ── ProjectLoader ──

/**
 * 项目文件加载器（多文件，§4.5）——按 moduleKey 读取/枚举项目内 .faijs 模块源码。
 *
 * moduleKey 约定：host 决定字符串形态（项目根相对路径等）；引擎只做最小归一
 * （POSIX 斜杠、去掉 `./`/`../`/前导 `/` 前缀），随后按 `listModules()` 精确匹配。
 *
 * host 实现：
 * - 3d_editor / browser：项目文件表 + session 内缓存；
 * - node / vitest：内存映射表或 fs 读取（fixture 目录）。
 */
export interface ProjectLoader {
  /** 列出当前可加载的 moduleKey（装载前预检 / 错误提示用）。 */
  listModules(): string[]
  /** 按 moduleKey 读取模块源码（.faijs 文本）。 */
  readSource(moduleKey: string): Promise<string>
  /** 模块内容指纹（增量缓存用；不提供则每次全量重读重执行）。 */
  fingerprint?(moduleKey: string): Promise<string>
}

// ── 宿主环境 ──

/**
 * 宿主环境——脚本面导出命令的可用性判据。
 *
 * - `'node'`：Node.js 进程（CLI、进程内嵌）。落盘发生在用户自己的机器上，
 *   不构成跨域外泄，因此开放；
 * - `'browser'`：web 页面 / web worker。页面内脚本发起下载正是 CSP、
 *   用户手势要求与 drive-by download 防护所针对的模式；
 * - `'weapp'`：小程序 worker。落盘同样属于宿主能力的范畴。
 *
 * 只有 `'node'` 宿主开放脚本面导出命令（`cad.exportStl` / `cad.exportBrep`），
 * 其余值（含未声明）执行即报 `E_HOST_UNSUPPORTED`。理由：`.faijs` 是可由 AI
 * 生成任意代码的文本、属不受信输入（`lang/security-scanner.ts` 的静态门禁自认
 * 不是沙箱），而导出把「往哪写、写几份、写什么」的决定权交给脚本文本。浏览器 /
 * 小程序里要导出模型，必须由宿主提供的入口触发——用户点的按钮，或宿主自己调用的
 * 库面字节通道（`exportModel(Sync)` / `exportStepFromSolids*` 等）。
 *
 * 宿主在端口装配期声明一次；运行期不探测环境（`typeof process` 那类判断只留在
 * 内核装载器里选 wasm 装载通道）。未声明按非 node 处理（fail-closed，不兜底）。
 */
export type HostEnv = 'node' | 'browser' | 'weapp'

// ── HandleCounterPort ──

/**
 * 句柄生命周期计数端口（P1-6）：宿主/测试注入的确定性计数观察口。
 *
 * 运行时在每个 Shape wrapper 认领 BREP 句柄时回调 `onAllocate`，在显式释放或
 * GC finalizer 回收时回调 `onRelease`。测试据此统计 liveHandles，不依赖 GC 时序。
 */
export interface HandleCounterPort {
  /** 新 Shape wrapper 认领一个 BREP 句柄。 */
  onAllocate?(handle: unknown): void
  /** 一个句柄被显式释放（含 dispose）或被 GC finalizer 回收。 */
  onRelease?(handle: unknown, reason: 'explicit' | 'collected'): void
}

// ── HostPorts 汇总 ──

/**
 * Host 在 createRuntime 时注入的全部环境能力。
 *
 * 所有字段可选——node 测试环境可只提供 occt kernel（不注入 csg/sdf），
 * BREP-path ops 不依赖这些 Port。
 */
export interface HostPorts {
  csg?: CsgBackend
  sdf?: SdfBackend
  fonts?: FontProvider
  texture?: TextureSampler
  assets?: AssetResolver
  events: EventSink  // events 必填——断链通知是基础能力
  /** 可选句柄计数注入端口（P1-6 确定性资源测试；缺省不产生任何计数开销）。 */
  handleCounter?: HandleCounterPort
  /**
   * 宿主环境（装配期声明一次；未声明 → 脚本面导出命令一律拒绝）。
   *
   * 保持可选而不设为必填：`HostPorts` 是公开类型，设必填会把与本次能力无关的
   * 机械改动压到仓内近百处只给 `events` 的装配点上；读取端 fail-closed（漏声明 =
   * 非 node）效果等价于必填。见 {@link HostEnv}。
   */
  hostEnv?: HostEnv
  /**
   * Script-face export policy (declared once at assembly time; default 'deny'
   * keeps the fail-closed behavior unchanged).
   *
   * `'noop'`: on a non-node host, the script-face export commands
   * (`cad.exportStep` / `cad.exportStl` / `cad.exportBrep` / `cad.export3mf`)
   * short-circuit to a no-op — no payload read, no serialization, no bytes;
   * the statement passes with an `undefined` result. Intended for pure render
   * hosts (e.g. the viewer): they have no filesystem channel, and real-world
   * scripts routinely end in an export statement — aborting the whole load
   * would lose an otherwise renderable model. Same assembly-time-declaration
   * criteria as `hostEnv` (see `api/internal/l3-bridge.ts#hostGate`); no
   * runtime probing.
   */
  scriptExportPolicy?: 'deny' | 'noop'
  /** 库加载器（execute 自动装载未注册库；check 用它做 specifier 预检）。可选——无则仅手工 registerLib。 */
  libLoader?: LibLoader
  /** 项目文件加载器（相对 specifier 的多文件模块，§4.5）。可选——不提供则单文件行为不变。 */
  projectLoader?: ProjectLoader
  /**
   * 网格面命名空间（方案 2026-12-15-api-split-brep-mesh §6.5）。提供即注册为保留绑定
   * `cad_mesh`；不提供则该绑定根本不存在（core 不内置网格实现，也不 import 网格包）。
   *
   * 装配方是宿主：`@faicad/faijs-mesh` 由宿主注入本字段（例如 `createMeshNamespace()`），
   * core 只按 `hasMeshOp` 认出它是网格面并把 `autoLift` 关掉。
   */
  meshNamespace?: LibNamespace
  /**
   * Handle-mode mesh/kernel port. When provided, `cad.load` uses model-source
   * handle import (requires `assets.resolveModelSource`) and
   * `CadRuntime.retessellateHandles` is available; legacy `meshShape` stays intact.
   */
  kernelHandles?: KernelMeshHandlePort
}

// ── 执行模式 ──
