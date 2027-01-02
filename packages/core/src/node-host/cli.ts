/**
 * faijs-cli — CLI 逻辑（可导入、可测试）。第三方调用入口：packages/core/scripts/faijs-cli.ts。
 * （仓库自用 doc/ci/开发脚本在根 scripts/ 与 packages/core/scripts/gen-*，见 scripts/README.md。）
 *
 *
 * 命令：
 *   check <file.faijs>                 — dryRun：parse + schema + 引用预检
 *   run <file.faijs> --out <file>      — 执行并导出 STL/STEP
 *   view <file.faijs> --out <x.svg>    — 执行并投影输出视图 SVG（三视图/等轴测）
 *   outline <file.faijs> --out <x.json> — 执行并输出可见轮廓折线 JSON（viewPolylines）
 *
 * 选项：
 *   --assets <dir>                      — 资产目录
 *   --fonts <dir>                       — 额外字体目录
 *   --part <name>                       — (view/outline) 指定投影的 shape 变量名；缺省按终端自动选择
 *   --view <front|back|top|bottom|left|right|iso|"x,y,z">
 *                                       — (view) 单视图方向（默认 front）
 *   --sheet <front,top,right,iso>       — (view) 多视图图纸（projectSheet；与 --view 互斥）
 *   --views <front,top,right>           — (outline) 要输出的观察方向语义名，逗号分隔（默认 front,top,right）
 *   --step <mm>                         — (outline) 弧长采样步长（默认 0.1）
 *   --system <first-angle|third-angle>  — (outline) 投影体系（默认 first-angle；只影响格位语义，不改坐标）
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, extname, dirname, join } from 'node:path'
import { createRuntime } from '../cad-runtime/runtime'
import type { CadRuntime } from '../cad-runtime/runtime'
import type { LibNamespace } from '../runtime-state'
import { setMeasureMode } from '../runtime-state'
import type { MeasureSpec, ShapeMeasurement } from '../runtime-state'
import type { HostPorts, LibLoader } from '../cad-runtime/ports'
import type { LibMeta } from '../cad-runtime/lib-decl'
import { createNodePorts } from './index'
import { measureTerminals, formatMeasurementRoster, measurementRosterNotes } from '../measurement/measure-roster'
import type { PartMeasurement } from '../measurement/measure-roster'
import type { OpEffect } from '../api/internal/op-effect'
import type { PlanInstance } from '../lang/plan-instances'
import type { StepTopologyDiffResult } from './topology-diff-files'
import { createFsProjectLoader, findProjectRoot, projectKeyOf } from './fs-project-loader'
import {
  readLibPackageJson as readLibPackageJsonShared,
  resolveLibPackageJsonPath,
} from './lib-package-json'
import { exportModelSync, runWithQuietOcct, type ExportEntry } from '../brep/export/export-model'
import { exportStepFromSolids, type StepExportEntry } from '../brep/export/step'
import { solidToShape } from '../brep/brep-ops'
import { registerOcctBrepEngine } from '../brep/engine/adapters/occt'
import type { Shape } from '../shape/types'
import type { CompoundShape } from '../shape'
import { ensureSlot } from '../shape'
import { brepOf } from '../shape'
import { getShapeKind, isVolumetric } from '../shape-kind'
import { inspectShapeHealth, type SolidSummary } from '../api/internal/shape-health'
import { getBrepApi } from '../brep/handle-bridge'
import type { BrepHandle, BrepSubShapeType } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { asPartName } from '../identity'
import { symbolTableNames } from '../lang/symbol-table'
import { HOF_WITH_CALLBACK } from '../lang/syntax-capabilities'
import { projectView, projectSheet } from '../api/view'
import { viewPolylines, DEFAULT_STEP_MM, DEFAULT_PROJECTION_SYSTEM, isOrthoView } from '../api/view/outline'
import { PROJECTION_PLANES } from '../api/view/projectionPlanes'
import type { OrthoView, ProjectionSystem } from '../api/view/outline'
import type { ViewSpec } from '../api/view/view-camera'

// ── P 四（4.4）：Node CLI 自动装载（D3-Node，§9.4）──
// 脚本 import 的第三方库按 specifier 动态解析，host 不再写死任何包清单：
// - scoped 包名（`@faicad/...`）直接动态 import；
// - 短名（如 `sheetmetal`）先归一为 scoped 全名再装载（避免误装同名陌生人包）。
// 包未安装 → 动态 import 抛 ERR_MODULE_NOT_FOUND，由 runtime 报明确装载失败信息。
/** scoped 包名前缀：CLI 允许动态装载的库范围。 */
const CLI_SCOPED_PREFIX = '@faicad/'
/** 已登记短名 → scoped 全名归一表（仅收录 `@faicad/` 范围内的库，防同名陌生人包）。 */
const CLI_SHORT_NAMES: Record<string, string> = {
  'sheetmetal': '@faicad/sheetmetal',
  'faijs-cadquery': '@faicad/faijs-cadquery',
  'faijs-gears': '@faicad/faijs-gears',
  'faijs-fasteners': '@faicad/faijs-fasteners',
}

/**
 * 库 package.json 中 faijs 消费的字段（D3-autoLift + §3.3 库级定位声明）。
 * `lib` 故意留 `unknown`：磁盘 JSON 不可信，校验在装配期 `assertLibDecl`。
 */
interface LibPackageJson {
  faijs?: { autoLift?: boolean; lib?: unknown }
  peerDependencies?: Record<string, string>
}

/**
 * 读库自身的 `package.json`（`faijs.autoLift` + `faijs.lib` + `peerDependencies`）。
 * 包未安装 / JSON 非法 → `undefined`（按未声明处理，回落 runtime 推断式 / 中立）。
 */
/**
 * 读库自身的 `package.json`（`faijs.autoLift` + `faijs.lib` + `peerDependencies`）。
 * 包未安装 / JSON 非法 → `undefined`（按未声明处理，回落 runtime 推断式 / 中立）。
 *
 * 解析与缓存归 `lib-package-json.ts`（唯一归属）：那里记着为什么不能用
 * `require.resolve(`${pkg}/package.json`)`（Node 的 exports 门禁会让它恒抛）。
 */
function readLibPackageJson(pkg: string): LibPackageJson | undefined {
  return readLibPackageJsonShared<LibPackageJson>(pkg)
}

/**
 * 读库 package.json 的 `faijs.autoLift` 字段（D3-autoLift 外置，§9.4）：
 * 逐库 autoLift 约定从 host 写死改为由各库自身 package.json 声明，loader 此处读取。
 * 未声明 → 返回 undefined（回落到 runtime 的推断式 `!hasDualOp(ns)`）；
 * 声明为布尔 → 直接采用（如 cq-compat 声明 false，因其函数以 faijs Shape 为受众，
 * 被 compat 边界整体提升会破坏内部借面逻辑）。
 */
function readLibAutoLift(pkg: string): boolean | undefined {
  const v = readLibPackageJson(pkg)?.faijs?.autoLift
  return typeof v === 'boolean' ? v : undefined
}

/**
 * 读库的**库级定位声明**（§3.3 第 1 项）：`faijs.lib` 原值 + `peerDependencies`。
 * 这是与 `autoLiftFor` 同源（同一份 package.json）的第二个事实，装配期由
 * `registerLib` → `assertLibDecl` 校验（含 platform 含 occt ⟹ 有 occt-wasm peer）。
 * 只有 scoped 库能进 CLI 白名单，所以非 scoped 一律视为无声明。
 */
function readLibMeta(pkg: string): LibMeta | undefined {
  const pj = readLibPackageJson(pkg)
  if (!pj) return undefined
  const meta: LibMeta = {}
  if (pj.faijs?.lib !== undefined) meta.lib = pj.faijs.lib
  // 读到 package.json 就给出 peer 事实：无 `peerDependencies` → `{}`（明确「没有」），
  // 而不是 `undefined`（「不知道」）——否则磁盘上的缺位会被单向校验放过。
  meta.peers = pj.peerDependencies ?? {}
  return meta
}

/** specifier → scoped 全名归一：scoped 名原样，已登记短名映射，其余原样交 import 解析。 */
function normalizeCliSpecifier(name: string): string {
  return CLI_SHORT_NAMES[name] ?? name
}

const cliPortsLibLoader: LibLoader = {
  loadLib: async (name) => {
    const pkg = normalizeCliSpecifier(name)
    if (!pkg.startsWith(CLI_SCOPED_PREFIX)) {
      throw new Error(`package "${name}" is not a scoped @faicad/ library`)
    }
    return (await import(pkg)) as LibNamespace
  },
  listLibs: () => [...Object.keys(CLI_SHORT_NAMES), '@faicad/'],
  loadSource: async (name) => {
    const pkg = normalizeCliSpecifier(name)
    if (!pkg.startsWith(CLI_SCOPED_PREFIX)) return undefined
    const pkgJsonPath = resolveLibPackageJsonPath(pkg)
    if (pkgJsonPath === undefined) return undefined
    try {
      const pkgDir = dirname(pkgJsonPath)
      // Probe order is part of the scan contract: the runtime determinism gate
      // scans library source with `strict: true`, which throws on TS syntax
      // ("libraries must ship compiled JS"). Handing it `src/index.ts` while a
      // compiled artifact exists therefore failed every repo whose package dir
      // contains the TS sources — the normal case for a workspace package or a
      // `file:` self-link (the package dir IS the repo root). Ship-first means
      // the scanner sees the artifact that actually runs; a TS-only library
      // (no dist, no JS) still falls through to `src/index.ts` and still trips
      // the strict throw, which is the contract's intent.
      for (const p of [join(pkgDir, 'dist', 'index.js'), join(pkgDir, 'src', 'index.js'), join(pkgDir, 'src', 'index.ts')]) {
        if (existsSync(p)) return readFileSync(p, 'utf-8')
      }
      return undefined
    } catch {
      return undefined
    }
  },
  // 默认不提升（与历史 CLI 行为一致）；各库用 package.json "faijs.autoLift" 逐库覆盖。
  options: {
    autoLift: false,
    autoLiftFor: (name) => {
      const pkg = normalizeCliSpecifier(name)
      return pkg.startsWith(CLI_SCOPED_PREFIX) ? readLibAutoLift(pkg) : undefined
    },
  },
  // 库级定位声明（§3.3 第 1 项）：与 autoLiftFor 同源读盘，装配期校验。
  libMetaFor: (name) => {
    const pkg = normalizeCliSpecifier(name)
    return pkg.startsWith(CLI_SCOPED_PREFIX) ? readLibMeta(pkg) : undefined
  },
}

/**
 * 注入 libLoader 到 node ports（CLI 宿主白名单装载）。Exported for executeScript (B6).
 * @param ports - Node host ports to augment with the CLI lib loader.
 * @returns The augmented ports (`libLoader` set to the CLI scoped-package loader).
 */
export function withCliLibLoader(ports: HostPorts): HostPorts {
  return { ...ports, libLoader: cliPortsLibLoader }
}

/**
 * 注入 projectLoader 到 node ports（多文件 §4.5）。
 *
 * 项目根缺省由 `findProjectRoot` 从入口文件向上找最近的 `package.json`；
 * 宿主可用 `--project-root` 覆盖。未提供根（不应发生）时不注入，单文件行为不变。
 */
function withCliProjectLoader(ports: HostPorts, root: string | undefined): HostPorts {
  if (!root) return ports
  return { ...ports, projectLoader: createFsProjectLoader(root) }
}

/**
 * 合入宿主额外端口（装配型 CLI 的注入口）。
 *
 * core 不认识任何下游包——网格面的 `csg` / `sdf` / `meshNamespace`、第三方库的
 * 端口都由宿主自己装配好后从这里塞进来。顺序固定：先本函数、再
 * `withCliLibLoader` / `withCliProjectLoader`，所以 CLI 自己的两个 loader 始终
 * 压住宿主传进来的同名字段（`libs` 的自装载通道不能被悄悄替换）。
 * @param ports - `createNodePorts()` 产出的基础端口。
 * @param extra - 宿主额外端口（缺省原样返回）。
 * @returns 合入后的端口。
 */
function withExtraPorts(ports: HostPorts, extra: Partial<HostPorts> | undefined): HostPorts {
  if (!extra) return ports
  return { ...ports, ...extra }
}

/** Options accepted by the `check` command. */
export interface CliCheckOptions {
  /** Asset directory used by the node ports. */
  assetsDir?: string
  /** Fonts directory used by the node ports. */
  fontsDir?: string
  /**
   * Warning codes hidden from display (comma-less list; 'all' hides every warning).
   * Retained for compatibility; cliCheck always returns the full diagnostics, and
   * CLI display layers apply this filter themselves.
   */
  quietWarnings?: string[]
  /**
   * Extra cad-namespace entries the host merges at run time (`cad.createSketch`
   * built into core).
   *
   * I-group (2026-10-03): the unknown-op guard compares the script's callees
   * against `symbolTableNames()`, which knows only the STATIC table. A host
   * that merges those libraries and passes them to {@link cliRun} therefore
   * got `unknown op: cad.createSketch is not in the cad namespace` from every check
   * of a perfectly runnable script — `rebased-sweep.ts` reported it for every
   * product in a corpus sweep. Check and run must see the same namespace, so
   * the caller states its merged entries here.
   */
  libs?: Record<string, unknown>
  /**
   * 宿主额外端口（装配型 CLI 用）。
   *
   * `check` 只做语法 + 引用预检，不跑几何，但**命名空间解析**发生在 `createRuntime`
   * 里：不把网格面端口传进来，一份可跑的网格脚本会在这里直接报
   * `SEC_FREE_IDENT: unknown identifier "cad_mesh"`（命名空间不存在，而不是 op 拼错）。
   * 传了才与 `run` 看到同一个命名空间。
   */
  ports?: Partial<HostPorts>
  /** Target BREP engine for static engine compatibility preflight (`--engine`). */
  engine?: string
  /** Treat `partial` / `unknown` engine findings as blocking (`--strict`). */
  strict?: boolean
}

/** Options accepted by the `run` command. */
export interface CliRunOptions {
  /** Asset directory used by the node ports. */
  assetsDir?: string
  /** Extra fonts directory used by the node ports. */
  fontsDir?: string
  /** Default font path used by the node ports. */
  defaultFontPath?: string
  /** Warning codes hidden from display ('all' hides every warning). */
  quietWarnings?: string[]
  /** Keep OCCT STEP export transfer banner on stdout/stderr (CLI default quiet). */
  verboseOcct?: boolean
  /** Expected solid count for `run` output validation. */
  expectSolids?: number | 'any'
  /**
   * Host-injected library namespaces, forwarded to `createRuntime`.
   *
   * `cad` is engine-built-in and RESERVED: `createRuntime` registers it (the
   * full platform ∪ sketch ∪ editor surface) as the default namespace and
   * rejects `libs.cad` with `E_CAD_RESERVED`. Hosts register only third-party
   * libraries here, under any other name.
   */
  libs?: Record<string, LibNamespace>
  /**
   * 宿主额外端口：网格包的 `csg` / `sdf` / `meshNamespace` 等在这里进来。
   *
   * 典型用法是把网格包的 `createNodeMeshPorts()` 整份传进来——core 不认识网格包，
   * 传了才有 `cad_mesh` 绑定（`createRuntime` 只在 `ports.meshNamespace` 存在时注册）。
   */
  ports?: Partial<HostPorts>
  /**
   * 项目根（多文件 §4.5）：相对 import 的解析基准，moduleKey = 相对它的路径。
   * 缺省由入口文件向上找最近的 package.json。
   */
  projectRoot?: string
  /**
   * 连带导出隐藏终端（默认 false）。keep / keepHidden 保留的源几何默认不产出
   * （隐藏的语义即"保留但不出现在产物里"）；置 true 恢复旧行为，把 hidden 终端
   * 也一并写盘（多为诊断用途）。
   */
  includeHidden?: boolean
  /**
   * 连带导出 2D-only 终端（默认 false）。默认策略：终端集合回答「谁该被看见」，
   * 导出层回答「什么能落成零件」——纯 2D（face/wire/edge/vertex 及无 solid 的
   * compound）不写盘，避免未消费草图从后门进产物。STEP 规范本身支持 2D 几何
   * （face → SHELL_BASED_SURFACE_MODEL，edge → GEOMETRIC_CURVE_SET），第三方
   * 显式传 true 时按规范形态写出（仅 STEP；STL/mesh 链路不支持，传了即报错）。
   */
  include2D?: boolean
  /**
   * 多终端导出时指定要写出的那一个（按终端名，即脚本变量名）。
   * 与 `view --part` 同义；不在可导出实体终端集合里时报 `E_PART_NOT_FOUND`。
   */
  part?: string
  /**
   * 多终端导出时恢复旧行为：逐件写 `<out>_<i>_<name>.<ext>`（默认只写最后一个终端）。
   * 与 `part` 同时给时 `part` 优先。
   */
  allParts?: boolean
  /** Opt-in runtime measurement snapshot (`--measure` / `--measure-all`). */
  measure?: { includeConsumed: boolean; spec?: MeasureSpec[] }
  /** Linear deflection in mm for STL export triangulation (`--linear-deflection`). */
  linearDeflection?: number
  /** Angular deflection in radians for STL export triangulation (`--angular-deflection`). */
  angularDeflection?: number
  /** Verbose CLI output (expands collapsed info lines like hidden 2D terminals). */
  verbose?: boolean
}

/** Result of the `check` (dry-run validation) command. */
export interface CliCheckResult {
  /** Whether the validation passed. */
  ok: boolean
  /** Validation errors found, one per stage. */
  errors: Array<{
    stage: string
    message: string
    line?: number
    stmtId?: string
    /** Parse diagnostic code when one is available. */
    code?: string
    /** Structured diagnostic details (e.g. dimension conflict sides). */
    details?: Record<string, unknown>
    /** Copy-pasteable fix hint when available. */
    hint?: string
  }>
  /** Non-fatal warnings reported during validation. */
  warnings: string[]
  /** Non-blocking simplification tips derived from the script shape. */
  hints?: string[]
  /** Static engine compatibility report (per-statement status + verdict). */
  engine?: import('../cad-runtime/engine-check').EngineCheckReport
  /** Structured entries aligned 1:1 with `warnings` (used by display-only quiet filtering). */
  warningEntries?: Array<{ code?: string; message: string }>
  /**
   * P3：`check` 期数出的草图实例（`{kind:'rect',count:1}` …）。CLI 打成
   * `plan: rect×1, circle×4`（`dynamic` 条目打 `circle×?`）。
   */
  instances?: PlanInstance[]
  /**
   * A6：`check` 期数出的草图图元摘要，CLI 打成 `sketch: rect 60×40, circle r5 (hole)`。
   * 参数含变量/表达式时条目打 `kind ?`。
   */
  sketch?: string[]
  /** Script-level summary when the script parsed successfully. */
  script?: {
    statements: number
    callees: string[]
    calls?: Array<{ callee: string; namespace?: string; packageName?: string; local?: boolean; receiver?: string; line?: number }>
  }
}

/** Result of the `run` (execute and export) command. */
export interface CliRunResult {
  /** Whether execution and export succeeded. */
  ok: boolean
  /** The written output file path. */
  outputFile?: string
  /** The written output format ('stl' | 'step'). */
  outputFormat?: string
  /** A human-readable error message when the command failed. */
  error?: string
  /** Informational messages collected during execution. */
  infos?: string[]
  /**
   * 逐终端测量（程序侧现算：尺寸 / 顶点数，BREP 终端另带面数、边数、是否实体、类型）。
   * 只要执行成功就产出，与导出成败无关——「执行完主动给测量」是本条口径。
   */
  measurements?: PartMeasurement[]
  /** 稳定格式的测量摘要（一行，`name 60×40×10/8v, …`；进 AI 上下文用）。 */
  roster?: string
  /** 名册备注（如 `BV=no` 且 `W=ok` 的可读说明），CLI 在 parts 行后逐行打印。 */
  rosterNotes?: string[]
  /**
   * 导出层的逐件说明（`Exported "part" -> a.stl` / `Ignored 2 terminal(s) …`）。
   * 与 `infos` 分开：这些是**结果**不是提示，CLI 打到 stdout（日志/流水线按行解析）。
   */
  exportLines?: string[]
  /**
   * P4：倒角/圆角的生效量（每条语句一条）。CLI 打一行
   * `ops: chamfer 8 edges -12.35 mm³`；零效果条目另在 `infos` 里以 `W_OP_NO_EFFECT` 出现。
   */
  effects?: OpEffect[]
  /** Filtered runtime measurement snapshot; present only when `opts.measure` was supplied. */
  measurementSnapshot?: ShapeMeasurement[]
}

/** Options accepted by the `view` command. */
export interface CliViewOptions {
  /** Asset directory used by the node ports. */
  assetsDir?: string
  /** Extra fonts directory used by the node ports. */
  fontsDir?: string
  /** Default font path used by the node ports. */
  defaultFontPath?: string
  /** Host-injected library namespaces (third-party libs only — `cad` is engine-built-in and reserved). */
  libs?: Record<string, LibNamespace>
  /** 宿主额外端口（网格包的 `csg` / `sdf` / `meshNamespace` 从这里进来）。 */
  ports?: Partial<HostPorts>
  /** Project root for relative .faijs imports. */
  projectRoot?: string
  /** Shape variable name to project; default resolves terminals like `run`. */
  part?: string
  /** Single view direction (default 'front'); mutually exclusive with sheet. */
  view?: ViewSpec
  /** Multi-view sheet list (projectSheet); mutually exclusive with view. */
  sheet?: ViewSpec[]
}

/** Result of the `view` (execute and project SVG) command. */
export interface CliViewResult {
  /** Whether execution and projection succeeded. */
  ok: boolean
  /** The written SVG file path(s). */
  outputFiles?: string[]
  /** A human-readable error message when the command failed. */
  error?: string
  /** Informational messages collected during execution. */
  infos?: string[]
}

/**
 * Execute the `check` command: dry-run validate a .faijs file.
 *
 * @param filePath - path to the .faijs file to validate
 * @param _opts - optional CLI check options (assets and fonts directories)
 * @returns the check result with any validation errors
 */
/**
 * 脚本语言里不存在、但作者很容易当 op 调用的**数组方法名**（I6 归因用）。
 * 这些名字不可能与任何 cad op 重名，故按名字直判是安全的。
 */
const ARRAY_METHOD_NAMES: ReadonlySet<string> = new Set([
  'push', 'pop', 'shift', 'unshift', 'splice', 'concat', 'join', 'reverse', 'sort',
  'indexOf', 'lastIndexOf', 'includes', 'flat', 'flatMap', 'forEach', 'reduce', 'find', 'findIndex',
].filter((n) => !HOF_WITH_CALLBACK.includes(n)))

/**
 * Non-blocking simplification tips: detect `const a = ...extrude(...)` followed
 * immediately by a centered `alignTo(a, { z: ['center', 0] })` and suggest
 * `extrude(sk, { length: ..., both: true })`.
 * @param code - script source text.
 * @returns tip strings (empty when no pattern matches).
 */
function checkSimplificationHints(code: string): string[] {
  const lines = code.split(/\r?\n/)
  const hints: string[] = []
  const extrudeRe = /\b(?:const|let)\s+(\w+)\s*=\s*[^=\n]*\bextrude\s*\(/
  for (let i = 0; i < lines.length; i++) {
    const em = extrudeRe.exec(lines[i] ?? '')
    if (!em) continue
    const varName = em[1]!
    // find next non-empty line (the immediately following statement)
    let j = i + 1
    while (j < lines.length && (lines[j] ?? '').trim() === '') j++
    if (j >= lines.length) continue
    const next = lines[j] ?? ''
    const alignRe = new RegExp(
      `\\b(?:const|let)\\s+\\w+\\s*=\\s*[^=\\n]*\\balignTo\\s*\\(\\s*${varName}\\s*,\\s*\\{[^}]*\\bz\\s*:\\s*\\[\\s*['"]center['"]\\s*,\\s*0\\s*\\]`,
    )
    if (!alignRe.test(next)) continue
    // Avoid duplicate tips for repeated patterns
    if (!hints.some((h) => h.includes('both: true'))) {
      hints.push(
        'Tip: extrude(sk, { length: ..., both: true }) centers the extrusion without alignTo; ' +
        'for XZ +Y extrusion use plane \'ZX\' or mode: \'backward\'.',
      )
    }
  }
  return hints
}

/**
 * Run parse + schema + reference preflight (`runtime.check`) on a `.faijs`
 * file and map the result into a CLI-check record.
 * @param filePath - Path to the `.faijs` script to validate.
 * @param _opts - Optional CLI options (assets/fonts directories, injected libs, extra ports).
 * @returns Check result with mapped errors and unknown-op guard info.
 */
export function cliCheck(filePath: string, _opts?: CliCheckOptions): CliCheckResult {
  const code = readFileSync(filePath, 'utf-8')
  const ports = withCliLibLoader(withExtraPorts(createNodePorts({
    assetsDir: _opts?.assetsDir,
    fontsDir: _opts?.fontsDir,
  }), _opts?.ports))
  // libs 必须真的注册进 check 用的运行时：`extractMetadata` 的 security pass 只认
  // **已注册**的命名空间，否则 `gears.spurGear(...)` 会被判 `SEC_FREE_IDENT`
  // ——那等于「run 能跑、check 说不是合法脚本」。以前这里只把 libs 的键名塞进
  // unknown-op 的 known 集，命名空间本身没注册，症状一样。
  const runtime = createRuntime(ports, _opts?.libs as Record<string, LibNamespace> | undefined)
  const result = runtime.check(code, _opts?.engine !== undefined ? { engine: _opts.engine } : undefined)
  const errors: CliCheckResult['errors'] = result.errors.map((e) => ({
    stage: e.stage,
    message: e.message,
    line: e.line,
    stmtId: e.stmtId,
    ...(e.code !== undefined ? { code: e.code } : {}),
    ...(e.details !== undefined ? { details: e.details } : {}),
    ...(e.hint !== undefined ? { hint: e.hint } : {}),
  }))
  // D11 (2026-09-28): unknown-op guard. check() is syntax+reference only — an
  // op the cad namespace doesn't have used to pass `check` clean and die at
  // runtime (e.g. `cad.createSketch is not a function` when a host forgets to merge
  // the sketch library). Compare the script's callees against the
  // symbol-table union view (platform + registered library entries) and fail
  // the check on any unknown callee.
  if (result.ok && result.script) {
    const known = new Set(symbolTableNames())
    // Ops the host merges at run time are not in the static table; accept the
    // names it declares as known so check agrees with the run that follows.
    for (const ns of Object.values(_opts?.libs ?? {})) {
      if (ns && typeof ns === 'object') {
        for (const key of Object.keys(ns as Record<string, unknown>)) known.add(key)
      }
    }
    // 网格面不在这张表里也不在这份放行的意义内：`cad_mesh.<op>(…)` 的 callee 带
    // `packageName`，下面 `checked` 的过滤条件（`packageName === undefined`）本就把它
    // 排除在 unknown-op 判定外。网格脚本能不能过 check，取决于 `ports.meshNamespace`
    // 有没有真的注册进去——没有就是 `SEC_FREE_IDENT: unknown identifier "cad_mesh"`，
    // 那是命名空间级的事实，不是 op 名级的事实。
    // unknown-op 守卫只查**默认命名空间（cad）**里的 op 名是否拼错。
    // 第三方库调用（`import * as sm from '@faicad/sheetmetal'` → `sm.authorPart`）
    // 带 packageName，其 op 不在 cad 静态符号表里是正常的：core 不 import 外层库、
    // 也没有库的符号表，库 op 的存在性由 `faijs run` 真跑兜底（拼错会在执行期报
    // `sm.xxx is not a function`）。未 import 的野命名空间在 extractMetadata 的
    // security pass 已被拦下（SEC_FREE_IDENT），走不到这里。
    // 本机函数调用（local:true）的 callee 是脚本内定义的函数，同样不查 cad 表。
    // 成员方法调用（receiver 非空，如 part.addGeneralNote）挂在 Shape/对象实例上，
    // 不在 cad 静态符号表里：存在性由 `faijs run` 真跑兜底，check 不查。
    // 例外：数组方法名（pts.push 等）虽也是 receiver 调用，但 I6 的诊断依赖它进入
    // 下面的 ARRAY_METHOD_NAMES 分支，故保留进 checked。
    // 兼容回退：老调用方/直接构造的 CheckResult 没有 calls 时，退回裸 callees（旧行为）。
    const calls: Array<{ callee: string; namespace?: string; packageName?: string; local?: boolean; receiver?: string; line?: number }> =
      result.script.calls ?? result.script.callees.map((callee) => ({ callee }))
    const checked = calls.filter((c) =>
      c.packageName === undefined && c.local !== true
      && c.namespace !== 'occt' && c.namespace !== 'smlib'
      && (c.receiver === undefined || ARRAY_METHOD_NAMES.has(c.callee)))
    const unknown = [...new Set(checked.map((c) => c.callee))].filter((n) => !known.has(n))
    for (const name of unknown) {
      // I6（2026-11-14）：把「对数组调方法」与「op 名写错/库未合并」分开归因。
      // 脚本层的 `pts.push(p)` 被提取成 callee `push`，落在 cad 命名空间查找失败，
      // 于是报 "unknown op: cad.push" —— 这条消息把作者引向"是不是 op 拼错了"，
      // 而真实原因是**脚本语言不支持数组方法调用**（case8 RUN-LOG §3.9 第 10 条
      // 就是被这条消息耽误的）。数组方法名不可能与任何 cad op 重名，故按名字直判安全。
      const callLine = calls.find((c) => c.callee === name && c.receiver !== undefined)?.line
      const mutating = name === 'push' || name === 'pop' || name === 'shift' || name === 'unshift'
        || name === 'splice' || name === 'reverse' || name === 'sort'
      const arrayMsg = mutating
        ? `script does not support array method calls (in-place mutation .${name}()): build the list as ONE array literal ` +
          `(e.g. \`let pts = [[0,0,0], [10,0,0], ...]\`) or derive it with a pure-expression \`.map((p) => ({...}))\``
        : name === 'map'
          ? `script does not support chained array method calls (.map() inside another expression, line ${callLine ?? '?'}): ` +
            `split it into its own assignment statement (e.g. \`const a = pts.map((p) => ({...}))\`) before using it`
          : name === 'concat'
            ? `script does not support array method calls (.concat()): write one array literal with spread ` +
              `(e.g. \`const all = [...a, ...b]\`), or split chained calls into separate assignment statements`
            : `script does not support array method calls (.${name}() at line ${callLine ?? '?'}): split it into its own ` +
              `assignment statement or build the whole list as ONE array literal; pure-expression \`.map((p) => ({...}))\` is supported`
      errors.push({
        stage: 'symbol',
        message: ARRAY_METHOD_NAMES.has(name)
          ? arrayMsg
          : `unknown op: cad.${name} is not in the cad namespace (host library not merged or op name misspelled)`,
        ...(callLine !== undefined ? { line: callLine } : {}),
        stmtId: undefined,
      })
    }
  }
  // Chained statements are the default modeling idiom: no chain warning is
  // produced, so the runtime warnings pass through unchanged.
  const warnings = [...result.warnings]
  if (result.engine) {
    for (const st of result.engine.statements) {
      if (st.status === 'partial' || st.status === 'unknown') {
        warnings.push(`engine(${result.engine.engine}): ${st.status} ${st.callee}${st.reason ? ` — ${st.reason}` : ''}`)
      }
    }
    const blocking = result.engine.verdict === 'blocked' || (_opts?.strict === true && result.engine.verdict !== 'ok')
    if (blocking) {
      const bad = result.engine.statements.filter(
        (st) => st.status === 'unsupported' || (_opts?.strict === true && st.status !== 'ok'),
      )
      for (const st of bad) {
        errors.push({
          stage: 'engine',
          message: `engine preflight (${result.engine.engine}): ${st.status} ${st.callee}${st.reason ? ` — ${st.reason}` : ''}`,
          ...(st.line !== undefined ? { line: st.line } : {}),
        })
      }
    }
  }
  const hints = checkSimplificationHints(code)
  return {
    ok: result.ok && errors.length === 0,
    errors,
    warnings,
    ...(hints.length > 0 ? { hints } : {}),
    ...(result.engine !== undefined ? { engine: result.engine } : {}),
    ...(result.warningEntries !== undefined
      ? { warningEntries: result.warningEntries.map((e) => ({ ...(e.code !== undefined ? { code: e.code } : {}), message: e.message })) }
      : {}),
    ...(result.instances !== undefined ? { instances: result.instances } : {}),
    ...(result.sketch !== undefined ? { sketch: result.sketch } : {}),
    script: result.script,
  }
}

/**
 * Parse `--quiet-warnings` value (`E_DIM_BARE_NUMBER,W_...` / `all`).
 * @param raw - raw option value.
 * @returns list of warning codes (empty when absent).
 */
export function parseQuietWarnings(raw: string | undefined): string[] {
  if (!raw) return []
  return raw.split(',').map((s) => s.trim()).filter(Boolean)
}

/** True when a warning code/entry is hidden by quietWarnings. */
function isQuietWarning(code: string | undefined, quiet: readonly string[] | undefined): boolean {
  if (!quiet || quiet.length === 0) return false
  if (quiet.includes('all')) return true
  return code !== undefined && quiet.includes(code)
}

/** Filter display-only info/warning strings by quiet warning codes (entries untouched). */
function filterInfoStrings(
  infos: string[] | undefined,
  entries: ReadonlyArray<{ code: string; severity?: string; message: string }> | undefined,
  quiet: readonly string[] | undefined,
): string[] | undefined {
  if (!infos || infos.length === 0 || !quiet || quiet.length === 0) return infos
  const hidden = new Set<string>()
  for (const e of entries ?? []) {
    const isInfo = e.severity === 'info' || e.code.startsWith('I_')
    const hit = quiet.includes('all')
      ? e.severity === 'warn' || (e.severity === undefined && !isInfo)
      : quiet.includes(e.code)
    if (hit) hidden.add(e.message)
  }
  return infos.filter((m) => !hidden.has(m))
}

/**
 * 出错行的上下文块：固定三行源码，出错行居中，每行前置行号。
 *
 * 为什么是「居中」而不是「只打一行」：作者看报错时最需要的是**邻行**——上一行
 * 定义了什么、下一行有没有继续用同一个错名字。只给一行时，判断"这是本行拼错还是
 * 上游变量不对"要自己翻文件。
 *
 * 边界：出错行在文件首行/末行时无法居中（只有两行可给），此时块从首行或末行起算，
 * 三行仍填满；文件不足三行时按实际行数输出。行号右对齐，列宽按块内最大行号算，
 * 三个行号才能对齐。
 *
 * @param code - 脚本原文。
 * @param lineNo - 出错行号（1 基）。
 * @returns 三行文本（含行号与居中标记），每行已带两空格缩进。
 */
function formatSourceContext(code: string, lineNo: number): string {
  const lines = code.split(/\r?\n/)
  const total = lines.length
  if (total === 0 || lineNo < 1) return ''
  // 居中：起算行 = lineNo-1，夹在 [1, total-2] 里；文件不足三行时退回 1。
  const start = Math.max(1, Math.min(lineNo - 1, Math.max(1, total - 2)))
  const end = Math.min(total, start + 2)
  const width = String(end).length
  const out: string[] = []
  for (let n = start; n <= end; n++) {
    const marker = n === lineNo ? '>' : ' '
    out.push(`  ${marker} ${String(n).padStart(width, ' ')} | ${lines[n - 1] ?? ''}`)
  }
  return out.join('\n')
}

/**
 * 执行失败的统一文案：`line N`（1 基，与编辑器/Timeline 的 `s<lineNo>` 一致）+ 出错语句的
 * 三行上下文（出错行居中、带行号）。
 *
 * `lineNo` 由 DirectExecutor 按语句单元的行号填进 `failedAt`（`direct-executor.ts` 的 catch），
 * runtime 层原样透传；只有「语句还没开始跑」的失败（依赖装载 `index: -1`）才没有行号，
 * 那种情况退回 `statement N`。
 *
 * @param code - 脚本原文
 * @param failedAt - `ExecutionResult.failedAt`
 * @returns 首行定位 + 原因，其后是源码上下文块（有行号时）
 */
function describeFailure(
  code: string,
  failedAt: { index: number; callee: string; message: string; lineNo?: number; hint?: string },
): string {
  const { index, callee, message, lineNo, hint } = failedAt
  const head = lineNo !== undefined
    ? `line ${lineNo} (statement ${index + 1}, callee: ${callee})`
    : `statement ${index + 1} (callee: ${callee})`
  const hintTail = hint ? `\n${hint}` : ''
  if (lineNo === undefined) return `${head}: ${message}${hintTail}`
  const context = formatSourceContext(code, lineNo)
  return context ? `${head}: ${message}${hintTail}\n${context}` : `${head}: ${message}${hintTail}`
}

const MEASURE_SPEC_VALUES: readonly MeasureSpec[] = ['volume', 'centerOfMass', 'bbox', 'area', 'counts', 'all']

function parseMeasureSpecCsv(raw: string): { spec?: MeasureSpec[]; error?: string } {
  const tokens = raw.split(',').map((s) => s.trim())
  if (tokens.length === 0 || tokens.some((t) => t.length === 0)) {
    return { error: `--measure-spec: invalid spec "${raw}" (allowed: ${MEASURE_SPEC_VALUES.join(',')})` }
  }
  const specs: MeasureSpec[] = []
  for (const t of tokens) {
    if (!(MEASURE_SPEC_VALUES as readonly string[]).includes(t)) {
      return { error: `--measure-spec: invalid spec "${t}" (allowed: ${MEASURE_SPEC_VALUES.join(',')})` }
    }
    if (!specs.includes(t as MeasureSpec)) specs.push(t as MeasureSpec)
  }
  if (specs.includes('all') && specs.length > 1) {
    return { error: '--measure-spec: "all" cannot be combined with other specs' }
  }
  return { spec: specs }
}

function formatSnapshotVec(v: readonly number[]): string {
  return v.map((n) => n.toFixed(6)).join(',')
}

function formatMeasurementSnapshotLine(m: ShapeMeasurement): string {
  const v = m.values
  const volume = v.volume === undefined ? '-' : v.volume.toFixed(6)
  const area = v.area === undefined ? '-' : v.area.toFixed(6)
  const bbox = v.bbox === undefined
    ? '-'
    : `${formatSnapshotVec(v.bbox.min)}..${formatSnapshotVec(v.bbox.max)}`
  const com = v.centerOfMass === undefined ? '-' : formatSnapshotVec(v.centerOfMass)
  return `name=${m.name} volume=${volume} area=${area} bbox=${bbox} com=${com}`
}

/**
 * Execute the `run` command: execute a .faijs file and export STL/STEP.
 *
 * @param filePath - path to the .faijs file to execute
 * @param outPath - output file path for the exported result (extension determines format)
 * @param opts - optional run options (assets/fonts directories, injected libs)
 * @returns the run result describing success or failure
 */
export async function cliRun(
  filePath: string,
  outPath: string,
  opts?: CliRunOptions,
): Promise<CliRunResult> {
  const code = readFileSync(filePath, 'utf-8')
  // 多文件（§4.5）：项目根缺省向上找 package.json；入口自身也有 key（相对根的路径），
  // 否则入口在子目录时它的 `./parts/x.faijs` 会以根为基准解析而错位。
  const projectRoot = opts?.projectRoot ? resolve(opts.projectRoot) : findProjectRoot(filePath)
  const entryKey = projectKeyOf(projectRoot, filePath)

  // Initialize OCCT and bind the brep engine registry (D10) so that
  // cq-compat parts (which project ops through compatFn) run end-to-end under
  // the CLI. registerOcctBrepEngine is idempotent and itself boots initOcctWasm.
  await registerOcctBrepEngine()

  // Create runtime with node ports
  const ports = withCliProjectLoader(
    withCliLibLoader(withExtraPorts(createNodePorts({
      assetsDir: opts?.assetsDir,
      fontsDir: opts?.fontsDir,
      defaultFontPath: opts?.defaultFontPath,
    }), opts?.ports)),
    projectRoot,
  )
  const tessellation = (opts?.linearDeflection !== undefined || opts?.angularDeflection !== undefined)
    ? {
        ...(opts?.linearDeflection !== undefined ? { linearDeflection: opts.linearDeflection } : {}),
        ...(opts?.angularDeflection !== undefined ? { angularDeflection: opts.angularDeflection } : {}),
      }
    : undefined
  const runtime = createRuntime(ports, opts?.libs, tessellation ? { tessellation } : undefined)

  // Execute（T5 后：direct 路径，源码文本直通执行）
  let execResult: Awaited<ReturnType<typeof runtime.execute>>
  if (opts?.measure) setMeasureMode('all', opts.measure.spec)
  try {
    execResult = await runtime.execute(code, { entryKey })
  } finally {
    if (opts?.measure) setMeasureMode('off')
  }
  const measurementSnapshot = opts?.measure
    ? (execResult.measurements ?? []).filter((m) => opts.measure!.includeConsumed || m.consumedAt === undefined)
    : undefined
  const displayInfos = (list: string[] | undefined): string[] | undefined =>
    filterInfoStrings(list, (execResult as { infoEntries?: Array<{ code: string; severity?: string; message: string }> }).infoEntries, opts?.quietWarnings)

  if (execResult.failedAt) {
    return {
      ok: false,
      error: describeFailure(code, execResult.failedAt),
      infos: displayInfos(execResult.infos),
      ...(measurementSnapshot !== undefined ? { measurementSnapshot } : {}),
    }
  }

  // Determine output format from extension（目录形式 `out\` 无扩展名，缺省 STL——逐件写 `<dir>/<name>.stl`）
  const inferredExt = extname(outPath).toLowerCase().slice(1)
  const ext = inferredExt !== '' ? inferredExt : isDirPath(outPath) ? 'stl' : ''
  const terminals = execResult.terminals ?? []

  // 测量摘要（F5）：执行成功即现算，不依赖导出成败、不依赖脚本自己打印。
  // 候选 = 几何变量全集（F6：别名 `let alias = b` 也算一个件），已消费的中间件默认
  // 不进；隐藏判定用 terminal 上现成的 hidden 标记换算成名字集合。
  const measurements = measureTerminals({
    terminals,
    outputs: execResult.outputs as ReadonlyMap<string, { positions?: Float32Array }>,
    brepSolids: execResult.brepSolids,
    hiddenNames: new Set(terminals.filter((t) => t.hidden === true).map((t) => String(t.id))),
    ...(execResult.consumedAt ? { consumedAt: execResult.consumedAt as ReadonlyMap<string, number> } : {}),
  })
  const roster = formatMeasurementRoster(measurements)
  const rosterNotes = measurementRosterNotes(measurements)

  // P0-2: --expect-solids <n|any> — validate final output shapes before export;
  // on mismatch return a structured failure naming every solid's bbox / volume.
  if (opts?.expectSolids !== undefined && opts.expectSolids !== 'any') {
    const expected = opts.expectSolids
    const targets = terminals.filter((t) => t.hidden !== true)
    const list = targets.length > 0 ? targets : terminals
    const fmtSolid = (s: SolidSummary, i: number): string => {
      const vol = s.volume_mm3 == null ? 'n/a' : `${s.volume_mm3.toFixed(6)}mm3`
      const bb = s.box
      const boxText = bb
        ? `bbox=min(${bb.min.map((n) => n.toFixed(4)).join(',')})..max(${bb.max.map((n) => n.toFixed(4)).join(',')})`
        : 'bbox=n/a'
      return `solid[${i}] volume=${vol} ${boxText}`
    }
    for (const t of list) {
      const shape = execResult.outputs.get(t.id) as Shape | undefined
      const entry = execResult.brepSolids?.get(t.id)
      const handle = (shape ? brepOf(shape) : entry?.solid) as BrepHandle | undefined
      const kernel = entry?.kernel ?? getBrepApi()
      if (handle === undefined) {
        return { ok: false, error: `E_EXPECT_SOLIDS_MISMATCH: terminal "${String(t.meta?.name ?? t.id)}" has no BREP solid (expected ${expected})` }
      }
      const health = inspectShapeHealth(kernel, handle)
      if (health.solid_count !== expected) {
        const details = health.solids.length > 0
          ? health.solids.map(fmtSolid).join('; ')
          : 'no solids'
        return {
          ok: false,
          error:
            `E_EXPECT_SOLIDS_MISMATCH: expected ${expected} solid(s), got ${health.solid_count} ` +
            `for terminal "${String(t.meta?.name ?? t.id)}" — ${details}`,
        }
      }
    }
  }

  // E1 (H12): export-side failures must surface as a structured result, not an
  // exception — the census and batch driver treat a throw as a process crash,
  // while `{ ok: false, error }` keeps it a per-file, classifiable failure.
  try {
    const exported = await exportExecutionResult(outPath, ext, execResult, terminals, opts?.includeHidden ?? false, opts?.include2D ?? false, {
      part: opts?.part,
      allParts: opts?.allParts,
      quiet: opts?.verboseOcct !== true,
      ...(opts?.verbose === true ? { verbose: true } : {}),
    })
    // 运行时提示（如布尔减共面自动规避）随报告输出：并入成功路径的 infos，
    // 否则 execute 期收集的提示（execResult.infos）在成功导出时丢失。
    if (execResult.infos && execResult.infos.length > 0) {
      return {
        ...exported,
        measurements,
        roster,
        ...(rosterNotes.length > 0 ? { rosterNotes } : {}),
        effects: execResult.effects,
        infos: [...(displayInfos(execResult.infos) ?? []), ...(exported.infos ?? [])],
        ...(measurementSnapshot !== undefined ? { measurementSnapshot } : {}),
      }
    }
    return {
      ...exported,
      measurements,
      roster,
      ...(rosterNotes.length > 0 ? { rosterNotes } : {}),
      effects: execResult.effects,
      ...(measurementSnapshot !== undefined ? { measurementSnapshot } : {}),
    }
  } catch (e) {
    return {
      ok: false,
      error: `Export failed: ${String((e as Error)?.message ?? e)}`,
      measurements,
      roster,
      ...(rosterNotes.length > 0 ? { rosterNotes } : {}),
      infos: displayInfos(execResult.infos),
      ...(measurementSnapshot !== undefined ? { measurementSnapshot } : {}),
    }
  }
}

/**
 * 选出「可导出」的终端：默认剔除 hidden。
 *
 * 隐藏终端 = 「保留但不产出」（`keep` / `keepHidden` 语义，R5）。导出层必须默认跳过，
 * 否则布尔运算保留的源几何会对每个 hidden 终端各写一个 `out.step_<i>_<name>` 产物，
 * 让一个逻辑形状看起来像 N 个（FCStd port 的 `solids 1vsN` 失配即由此而来）。
 * 需要旧行为（连同隐藏源一起写出，多用于诊断）时显式传 `includeHidden=true`。
 *
 * @param terminals - 存活终端集合（含 `hidden` 标记）
 * @param includeHidden - 是否连同隐藏终端一起导出，缺省 false
 * @returns `exportable`（可导出终端）与 `hiddenCount`（被剔除的隐藏终端数）
 */
export function selectExportableTerminals<T extends { hidden?: boolean }>(
  terminals: readonly T[],
  includeHidden = false,
): { exportable: T[]; hiddenCount: number } {
  const hiddenCount = terminals.reduce((n, t) => (t.hidden ? n + 1 : n), 0)
  const exportable = includeHidden ? [...terminals] : terminals.filter((t) => !t.hidden)
  return { exportable, hiddenCount }
}

/** 判据取 shapeType/getSubShapes 的最小接口面（用真 kernel 时即 BrepEngineApi 的这两个方法）。 */
export interface ShapeTypeProbe {
  shapeType(shape: BrepHandle): string
  getSubShapes(shape: BrepHandle, type: BrepSubShapeType): BrepHandle[]
}

/**
 * 终端 BREP 句柄是否「可落成零件」——即含至少一个三维实体。
 *
 * **为什么需要它**：终端集合（`live-shapes.ts`）只回答「谁该被看见」，未消费的 2D 草图
 * 同样是顶层未消费变量 ⇒ 也是终端 ⇒ 会走到导出层落一个 `.step`。而 2D 面片（实测厚度
 * 2e-07、solids=0）一旦落盘，`fcstd-port` 的 `parity-judge.py merge_parts` 会把它的 area
 * 加进真实件（5.04e+06 vs 5.50e+06 ⇒ ~91% 误差），parity 必 FAIL。所以「谁该被看见」与
 * 「什么能落成零件」是两件事：本判据只管后者，不去动终端集合。
 *
 * **判决表**（实测标定，2026-10-06）：
 * | shapeType | 判决 | 依据 |
 * |---|---|---|
 * | `SOLID` / `COMPSOLID` | 导出 | 真零件 |
 * | `COMPOUND` | 含 ≥1 solid → 导出；否则跳过 | 装配体是 compound；`getSubShapes` 递归取子实体 |
 * | `SHELL` | 含 ≥1 solid → 导出；否则跳过 | 旧栈基线 9/9 真实件皆 solid/compound；实测 8 个游离草图中 5 个顶层恰是 SHELL |
 * | `FACE`/`WIRE`/`EDGE`/`VERTEX` | 跳过 | 无实体的 2D 片面 / 1D 线框 |
 * | 其它（`SHAPE` 枚举兜底、空串） | 导出 | 保守，零回归 |
 * | 无句柄（纯 mesh 终端） | 导出 | mesh 零件导出 STEP 是既有能力，不借本批收紧 |
 *
 * **`SHELL` 的裁决**：方案 §3 初稿把 shell 判为「导出（保留现状）」，理由是"面模型是合法
 * 产物的先例存在"。但 2026-10-06 的 E-1 探针推翻了该前提：
 * ① 旧栈 parity 基线（A 组 9 个真实件）顶层全为 `SOLID`/`COMPOUND`、`solids ≥ 1`，无一面模型；
 * ② 新栈多出的 8 个游离草图中 **5 个顶层就是 `SHELL`** ⇒ 按初稿判决**根本拦不住**，方案失效；
 * ③ `cli.ts` 改动前 0 处 shell 逻辑，不存在需要兼容的既有行为。
 * ⇒ 改判为 **`SHELL` 且无子实体 → 跳过**。若日后语料真出现「合法的 2D 面模型产物」需求，
 * 应由脚本侧或显式开关承接，而不是让导出层无法区分草图与零件（登记于相邻缺陷 D-2）。
 *
 * 实现上不分层递归：内核 `getSubShapes`（OCCT `TopExp_Explorer` 语义）对任意嵌套深度的
 * compound **一次即可取到全部子实体**（E-1 探针：顶层 COMPOUND 的草图也能数出 solids=0）。
 * 探针抛错 → **保守放行**（宁可多导一个，不可误删真零件）。
 *
 * @param shape - 终端 BREP 句柄（无句柄传 undefined）
 * @param probe - shapeType/getSubShapes 提供者（生产用 `brepSolids` 条目的 kernel；测试可注入假 kernel）
 * @returns 该句柄是否含至少一个实体（可落成零件）
 */
export function isExportableSolid(shape: BrepHandle | undefined, probe: ShapeTypeProbe | undefined): boolean {
  // 无 BREP 句柄（纯 mesh 终端）→ 导出（既有能力，零回归）。
  if (shape === undefined || !probe) return true
  let type: string
  try {
    type = probe.shapeType(shape).toUpperCase()
  } catch {
    // 探针抛错（异常句柄）→ 保守放行。
    return true
  }
  switch (type) {
    case 'SOLID':
    case 'COMPSOLID':
      return true
    case 'COMPOUND':
    case 'SHELL':
      // 无实体的 compound / shell = 2D 面片（游离草图）。`getSubShapes('solid')` 递归取子实体。
      try {
        return probe.getSubShapes(shape, 'solid').length > 0
      } catch {
        return true
      }
    case 'FACE':
    case 'WIRE':
    case 'EDGE':
    case 'VERTEX':
      return false
    default:
      // 枚举兜底（'SHAPE' / 空串 / 未知方言）→ 保守导出。
      return true
  }
}

/** 导出层返回的切片（`cliRun` 会再并入测量名册与 infos）。 */
interface ExportOutcome {
  ok: boolean
  error?: string
  outputFile?: string
  outputFormat?: string
  infos?: string[]
  exportLines?: string[]
}

/** 导出层收口选项（P6：多终端时「写谁、忽略谁」必须说出来，不许静默改名）。 */
interface ExportSelectOptions {
  /** 只写这个终端（终端名 = 脚本变量名）；不在可导出集合里 → `E_PART_NOT_FOUND`。 */
  part?: string
  /** 恢复旧行为：逐件写 `<out>_<i>_<name>.<ext>`。 */
  allParts?: boolean
  /** OCCT 导出静默（缺省 true；--verbose-occt 传 false）。 */
  quiet?: boolean
  /** 展开被折叠的信息行（--verbose）。 */
  verbose?: boolean
}

/** `outPath` 是否目录形式（以 `/` 或 `\` 结尾）。 */
function isDirPath(p: string): boolean {
  return p.endsWith('/') || p.endsWith('\\')
}

/**
 * P4：生效量 → 一行 `ops: chamfer 8 edges -12.35 mm³, fillet 4 edges -3.10 mm³`。
 *
 * 体积差记的是「前 − 后」（正数 = 被削去），打印时还原成**体积变化**（削去即负号），
 * 与读者直觉一致；保留两位（与名册 `V=` 同精度）。
 * @param effects - recorded chamfer/fillet effects.
 * @returns the single-line summary, or undefined when there is nothing to print.
 */
function formatOpEffects(effects: readonly OpEffect[] | undefined): string | undefined {
  if (!effects || effects.length === 0) return undefined
  return effects
    .map((e) => {
      const sign = e.volumeDelta >= 0 ? '-' : '+'
      return `${e.callee} ${e.requestedEdges} edges ${sign}${Math.abs(e.volumeDelta).toFixed(2)} mm³`
    })
    .join(', ')
}

/** 终端名：优先 `meta.name`（脚本变量名），否则用终端 id。 */
function terminalName(t: { id: unknown; meta?: { name?: string } }): string {
  return String(t.meta?.name ?? t.id)
}

/** Export an executed result to `outPath` (shared body of cliRun's export path). */
async function exportExecutionResult(
  outPath: string,
  ext: string,
  execResult: Awaited<ReturnType<CadRuntime['execute']>>,
  terminals: NonNullable<Awaited<ReturnType<CadRuntime['execute']>>['terminals']>,
  includeHidden = false,
  include2D = false,
  select: ExportSelectOptions = {},
): Promise<ExportOutcome> {
  // ① 可见性过滤：默认剔除 hidden。两个开关的语义**不对称**（2026-12-14 裁决）：
  // - `--include-hidden`：取回显式声明隐藏的终端（诊断用），**不**顺带放行 2D；
  // - `--include-2d`：放行 2D 终端——它同时隐含"连隐式隐藏的 2D 也算"，因为
  //   R7 起未消费的草图是 hidden 的，若不放行就没有任何 2D 可导（旧行为里
  //   `--include-2d` 就是整层放行）。
  const releaseHidden = includeHidden || include2D
  const { exportable, hiddenCount } = selectExportableTerminals(terminals, releaseHidden)
  // 装配导出（writeAssemblyStep 的兜底路径）同样不得带出隐藏终端；放行时传 undefined。
  const hiddenTerminals = releaseHidden
    ? undefined
    : new Set(terminals.filter((t) => t.hidden).map((t) => String(t.id)))
  // 有终端但全部隐藏 → 明确报错（不静默回退到「最后一个 output」，那等于把隐藏源漏出去）。
  if (!releaseHidden && exportable.length === 0 && hiddenCount > 0) {
    return {
      ok: false,
      error: `All ${hiddenCount} live terminal(s) are hidden — nothing to export (pass includeHidden to export them)`,
    }
  }

  // ── 二维终端过滤（G0-D）──：终端集合回答「谁该被看见」，导出层回答「什么能落成零件」。
  // 未消费的 2D 产物同样是顶层未消费变量 ⇒ 也是终端，但落成 `.step` 会污染 parity 的 area。
  // 判据 = `isVolumetric`（拓扑档位，与 R6/R7 同源），不再用"句柄里数得出几个 solid"的
  // 独立实现——同一份事实两个判据正是 R6 之前 2D 判不干净的原因。
  // 过滤后**不得**回退到「最后一个 output」，否则等于把刚剔除的草图从后门写回去。
  // include2D=true 时整层放行：STEP 规范支持 2D 几何，第三方显式要求即按规范形态
  // 写出（仅 STEP；STL 是三角网格格式，无法表达边/面集合，见下方守卫）。
  const skipped2d: string[] = []
  let solidExportable = exportable
  if (!include2D) {
    solidExportable = []
    for (const t of exportable) {
      const shape = execResult.outputs.get(t.id) as Shape | undefined
      const entry = execResult.brepSolids?.get(t.id)
      // 值缺失时回退到句柄探针（保守放行），不让判定缺口吞掉真零件。
      // `compound` 例外：它是**容器**（group / assembly），成员由 writeAssemblyStep 逐个
      // 展开、隐藏成员在那一层被剔除，这里不能因为"空组没有体积"就把整个装配丢掉。
      const portable =
        shape !== undefined
          ? isVolumetric(shape) || getShapeKind(shape) === 'compound'
          : isExportableSolid(entry?.solid, entry?.kernel)
      if (portable) {
        solidExportable.push(t)
      } else {
        skipped2d.push(String(t.meta?.name ?? t.id))
      }
    }
    if (solidExportable.length === 0 && exportable.length > 0) {
      return {
        ok: false,
        error:
          `All ${exportable.length} live terminal(s) are 2D (no solid) — nothing to export as a 3D part` +
          (skipped2d.length > 0 ? ` (skipped: ${skipped2d.join(', ')})` : '') +
          (ext === 'step' || ext === 'stpz'
            ? ' — pass include2D / --include-2d to export 2D-only results as STEP'
            : ''),
      }
    }
  }
  const solidInfos = skipped2d.length > 0 ? [`Skipped ${skipped2d.length} 2D terminal(s): ${skipped2d.join(', ')}`] : []
  // R7 诊断：被实体吸收的中间几何（隐式隐藏）逐条列出——"草图没导出"必须能自证原因，
  // 不能只表现为少了一个文件。显式声明（keepHidden/hide）不在这里报（那是作者的意图）。
  const implicitHiddenNames = terminals
    .filter((t) => t.hidden === true && t.hiddenSource === 'implicit')
    .map((t) => String(t.meta?.name ?? t.id))
  if (implicitHiddenNames.length > 0) {
    if (select.verbose === true) {
      solidInfos.push(
        `Hidden ${implicitHiddenNames.length} intermediate 2D terminal(s) absorbed by a solid: ${implicitHiddenNames.join(', ')}` +
          ' (pass --include-2d to export them with the solids)',
      )
    } else {
      solidInfos.push(
        `info: ${implicitHiddenNames.length} intermediate 2D profile absorbed by a solid ` +
          '(pass --verbose to list them or --include-2d to export them)',
      )
    }
  }

  // ── 3MF 单文件装配导出 ──：3MF 是多对象容器，与 STL（逐终端分文件）不同，
  // 整车所有可导出终端写入**同一个** .3mf，保留零件名与颜色。每个终端 mesh 已是
  // 世界坐标（变换烘焙进 positions，见 verify.mts），故整车在正确位置上装配。
  // 隐藏/2D 终端已在上方面过滤，不会混入。
  if (ext === '3mf') {
    const entries: ExportEntry[] = []
    for (const terminal of solidExportable) {
      const shape = execResult.outputs.get(terminal.id) as Shape | undefined
      let mesh: { positions: Float32Array; indices: Uint32Array } | null = null
      if (shape && 'positions' in shape && 'indices' in shape) {
        mesh = { positions: shape.positions, indices: shape.indices }
      } else {
        const solidEntry = execResult.brepSolids?.get(terminal.id)
        if (solidEntry) mesh = solidToShape(solidEntry.kernel, solidEntry.solid)
      }
      if (!mesh) continue
      const entry: ExportEntry = { mesh, name: String(terminal.meta?.name ?? terminal.id) }
      if (shape?.appearance?.color) entry.color = shape.appearance.color
      entries.push(entry)
    }
    if (entries.length === 0) {
      return { ok: false, error: 'No mesh-bearing terminals to export as a single 3MF' }
    }
    const buffer = exportModelSync(entries, '3mf', { unit: 'mm' })
    writeFileSync(outPath, Buffer.from(buffer))
    const infos = [`Exported ${entries.length} part(s) into a single 3MF: ${outPath}`, ...solidInfos]
    return { ok: true, outputFile: outPath, outputFormat: '3mf', infos }
  }

  // include2D 只对 STEP（BREP 链）有意义：STL 是三角网格格式，边/面集合没有网格
  // 表达，显式报错而非静默丢弃（与方案 §3.1 一致）。
  if (include2D && ext !== 'step' && ext !== 'stpz') {
    const has2d = exportable.some((t) => {
      const entry = execResult.brepSolids?.get(t.id)
      return !isExportableSolid(entry?.solid, entry?.kernel)
    })
    if (has2d) {
      return {
        ok: false,
        error: `include2D requires a STEP output (.step); ".${ext}" cannot represent 2D-only geometry (use a .step output)`,
      }
    }
  }

  if (solidExportable.length === 0) {
    // No terminals — use last output
    const outputNames = [...execResult.outputs.keys()]
    if (outputNames.length === 0) {
      return { ok: false, error: 'No statements to export' }
    }
    const lastPartName = outputNames[outputNames.length - 1]
    const shape = execResult.outputs.get(asPartName(lastPartName))
    if (!shape) {
      return { ok: false, error: `No output for part "${lastPartName}"` }
    }
    const solidEntry = execResult.brepSolids?.get(asPartName(lastPartName))
    const r = writeOutput(outPath, ext, shape, solidEntry ? { solid: solidEntry.solid, kernel: solidEntry.kernel } : undefined, select.quiet ?? true)
    return solidInfos.length > 0 ? { ...r, infos: [...(r.infos ?? []), ...solidInfos] } : r
  }

  // Single terminal
  if (solidExportable.length === 1) {
    const terminal = solidExportable[0]
    const shape = execResult.outputs.get(terminal.id)
    if (!shape) {
      return { ok: false, error: `No output for terminal "${terminal.id}"` }
    }
    // Assembly (compound with behavior) → expand members with colors
    if (!('positions' in shape) || !('indices' in shape)) {
      const asmResult = writeAssemblyStep(outPath, ext, shape as CompoundShape, execResult, hiddenTerminals, select.quiet ?? true)
      if (asmResult) {
        return solidInfos.length > 0 ? { ...asmResult, infos: [...(asmResult.infos ?? []), ...solidInfos] } : asmResult
      }
    }
    const solidEntry = execResult.brepSolids?.get(terminal.id)
    const r = writeOutput(outPath, ext, shape, solidEntry ? { solid: solidEntry.solid, kernel: solidEntry.kernel } : undefined, select.quiet ?? true)
    return solidInfos.length > 0 ? { ...r, infos: [...(r.infos ?? []), ...solidInfos] } : r
  }

  // ── 多终端导出（P6）──：行为矩阵见 docs/plans/2026-12-05-remaining-improvements-design.md §P6.2。
  // 旧行为把每件写成 `<out>_<i>_<name>.<ext>` 且**一句话不说**，读 `out` 的人拿到「文件不存在」。
  // 现在：目录形式逐件写；给了 --part 只写它；--all-parts 才恢复旧命名；默认只写最后一个终端，
  // 并明确打印「写了谁、忽略了谁」。
  if (solidExportable.length > 1) {
    const names = solidExportable.map((t) => terminalName(t))

    /** 写一个终端到指定路径（compound/assembly 先试装配导出，其余走 writeOutput）。 */
    const writeTerminal = (
      path: string,
      terminal: (typeof solidExportable)[number],
    ): ExportOutcome => {
      const shape = execResult.outputs.get(terminal.id)
      if (!shape) return { ok: false, error: `No output for terminal "${String(terminal.id)}"` }
      if (!('positions' in shape) || !('indices' in shape)) {
        const asmResult = writeAssemblyStep(path, ext, shape as CompoundShape, execResult, hiddenTerminals, select.quiet ?? true)
        if (asmResult) return asmResult
      }
      const solidEntry = execResult.brepSolids?.get(terminal.id)
      return writeOutput(path, ext, shape, solidEntry ? { solid: solidEntry.solid, kernel: solidEntry.kernel } : undefined, select.quiet ?? true)
    }
    const withSolidInfos = (r: ExportOutcome): ExportOutcome =>
      solidInfos.length > 0 ? { ...r, infos: [...(r.infos ?? []), ...solidInfos] } : r

    // ① 目录形式：每个终端 → `<dir>/<name>.<ext>`，重名按出现顺序加 `-2`、`-3`。
    if (isDirPath(outPath)) {
      const dir = outPath.replace(/[\\/]+$/, '')
      const used = new Map<string, number>()
      const lines: string[] = []
      for (const terminal of solidExportable) {
        const base = terminalName(terminal)
        const seen = used.get(base) ?? 0
        used.set(base, seen + 1)
        const fileName = seen === 0 ? base : `${base}-${seen + 1}`
        const path = join(dir, `${fileName}.${ext}`)
        const r = writeTerminal(path, terminal)
        if (!r.ok) return withSolidInfos(r)
        lines.push(`Exported "${base}" -> ${path}`)
      }
      return withSolidInfos({
        ok: true,
        outputFormat: ext,
        exportLines: [`Exported ${solidExportable.length} part(s) to ${dir}`, ...lines],
      })
    }

    // ② 指定 --part：只写它；不在可导出集合里 → E_PART_NOT_FOUND（列出可用名字）。
    if (select.part !== undefined) {
      const idx = names.indexOf(select.part)
      if (idx < 0) {
        return withSolidInfos({
          ok: false,
          error:
            `E_PART_NOT_FOUND: part "${select.part}" is not an exportable solid terminal ` +
            `(available: ${names.join(', ')})`,
        })
      }
      const r = writeTerminal(outPath, solidExportable[idx]!)
      if (!r.ok) return withSolidInfos(r)
      return withSolidInfos({
        ...r,
        outputFile: outPath,
        exportLines: [`Exported "${select.part}" -> ${outPath}`],
      })
    }

    // ③ --all-parts：旧行为（逐件 `<out>_<i>_<name>.<ext>`），但逐件打印。
    if (select.allParts) {
      const lines: string[] = []
      for (let i = 0; i < solidExportable.length; i++) {
        const terminal = solidExportable[i]!
        const name = terminalName(terminal)
        const sep = isDirPath(outPath) ? '' : '_'
        const path = `${outPath}${sep}${i}_${name}.${ext}`
        const r = writeTerminal(path, terminal)
        if (!r.ok) return withSolidInfos(r)
        lines.push(`Exported "${name}" -> ${path}`)
      }
      return withSolidInfos({ ok: true, outputFormat: ext, exportLines: lines })
    }

    // ④ 默认：只写最后一个终端，并说明忽略了哪些（不静默改名）。
    const last = solidExportable[solidExportable.length - 1]!
    const lastName = terminalName(last)
    const ignored = names.filter((_, i) => i !== solidExportable.length - 1)
    const r = writeTerminal(outPath, last)
    if (!r.ok) return withSolidInfos(r)
    return withSolidInfos({
      ...r,
      outputFile: outPath,
      exportLines: [
        `Exported "${lastName}" -> ${outPath}`,
        `Ignored ${ignored.length} terminal(s): ${ignored.join(', ')} ` +
          `(pass --part <name> or --all-parts)`,
      ],
    })
  }

  return { ok: true, outputFormat: ext, ...(solidInfos.length > 0 ? { infos: solidInfos } : {}) }
}

/**
 * 解析 `--view` 参数：三数字逗号串 → 方向对象（"1,-1,1" → { dir: [1,-1,1] }），
 * 否则按视图名字符串处理（未知名由 viewCamera 抛错）。
 */
function parseViewArg(v: string): ViewSpec {
  const parts = v.split(',').map((s) => s.trim())
  if (parts.length === 3) {
    const nums = parts.map(Number)
    if (nums.every((n) => Number.isFinite(n))) return { dir: nums as [number, number, number] }
  }
  // 视图名字符串（'front'|'iso'|…）：类型上 CLI 接受任意名称，未知名由 viewCamera 抛错。
  return v as ViewSpec
}

/**
 * 选出待投影的 shape 列表（`--part` 指定，或按终端自动选择，与 `run` 一致）：
 * 只保留带 mesh 的 shape（compound/assembly 无 mesh，无法投影，跳过）。
 * 隐藏终端（keep/keepHidden 保留的源几何）默认不投影——与 `run` 同口径。
 */
function selectViewShapes(
  execResult: {
    outputs: Map<unknown, Shape | CompoundShape>
    terminals?: Array<{ id: unknown; hidden?: boolean; meta?: { name?: string } }>
  },
  part?: string,
): Array<{ name: string; shape: Shape }> {
  const outputs = execResult.outputs
  const viewable = (s: Shape | CompoundShape | undefined): s is Shape =>
    !!s && 'positions' in s && 'indices' in s

  if (part) {
    const shape = outputs.get(asPartName(part)) ?? outputs.get(part)
    if (viewable(shape)) return [{ name: part, shape }]
    return []
  }

  // 隐藏终端默认不投影。全部终端皆隐藏 → 空集（**不**回退到「所有 outputs」，
  // 否则会把全部中间量也画出来，与 run 的「全隐藏即无可导出」语义相悖）。
  const allTerminals = execResult.terminals ?? []
  const { exportable: terminals } = selectExportableTerminals(allTerminals)
  const ids: unknown[] = allTerminals.length > 0 ? terminals.map((t) => t.id) : [...outputs.keys()]
  const out: Array<{ name: string; shape: Shape }> = []
  for (const id of ids) {
    const shape = outputs.get(id) ?? outputs.get(asPartName(String(id)))
    if (viewable(shape)) {
      const metaName = terminals.find((t) => t.id === id)?.meta?.name
      out.push({ name: metaName ?? String(id), shape })
    }
  }
  return out
}

/**
 * Execute the `view` command: execute a .faijs file and write view SVG(s).
 *
 * 投影在宿主侧进行：脚本只需建模（shape 变量或终端），CLI 调 projectView（--view，
 * 缺省 front）或 projectSheet（--sheet）把 SVG 字符串写盘。view 需要 BREP 路径——
 * 无 brep 槽的 shape，projectView 抛 E_BREP_ONLY_INPUT。
 *
 * @param filePath - path to the .faijs file to execute
 * @param outPath - output SVG path (multiple shapes get `<out>_<i>_<name>.svg` suffixes)
 * @param opts - optional view options (part, view/sheet, assets/fonts dirs, libs)
 * @returns the view result describing success or failure
 */
export async function cliView(
  filePath: string,
  outPath: string,
  opts?: CliViewOptions,
): Promise<CliViewResult> {
  const code = readFileSync(filePath, 'utf-8')
  const projectRoot = opts?.projectRoot ? resolve(opts.projectRoot) : findProjectRoot(filePath)
  const entryKey = projectKeyOf(projectRoot, filePath)

  // Initialize OCCT（投影 HLR 依赖 brep 内核）。registerOcctBrepEngine is
  // idempotent and itself boots initOcctWasm, and also binds the
  // brep engine registry (D10) — same boot path as cliRun above.
  await registerOcctBrepEngine()

  const ports = withCliProjectLoader(
    withCliLibLoader(withExtraPorts(createNodePorts({
      assetsDir: opts?.assetsDir,
      fontsDir: opts?.fontsDir,
      defaultFontPath: opts?.defaultFontPath,
    }), opts?.ports)),
    projectRoot,
  )
  const runtime = createRuntime(ports, opts?.libs)

  const execResult = await runtime.execute(code, { entryKey })

  if (execResult.failedAt) {
    return {
      ok: false,
      error: describeFailure(code, execResult.failedAt),
      infos: execResult.infos,
    }
  }

  const shapes = selectViewShapes(execResult, opts?.part)
  if (shapes.length === 0) {
    return {
      ok: false,
      error: opts?.part
        ? `No output for part "${opts.part}"`
        : 'No viewable (mesh-bearing) shapes to project',
      infos: execResult.infos,
    }
  }

  const outFiles: string[] = []
  const single = shapes.length === 1
  for (let i = 0; i < shapes.length; i++) {
    const { name, shape } = shapes[i]
    const target = single
      ? outPath
      : `${outPath}${outPath.endsWith('/') || outPath.endsWith('\\') ? '' : '_'}${i}_${name}.svg`
    try {
      const svg = opts?.sheet
        ? projectSheet(shape, opts.sheet)
        : projectView(shape, opts?.view ?? 'front')
      writeFileSync(target, svg, 'utf-8')
      outFiles.push(target)
    } catch (e) {
      return {
        ok: false,
        error: `Projection failed for "${name}": ${(e as Error).message}`,
        infos: execResult.infos,
      }
    }
  }
  return { ok: true, outputFiles: outFiles, infos: execResult.infos }
}

/**
 * Options accepted by the `outline` command.
 *
 * 输出的是「模型侧折线」数据（`viewPolylines`），不是图：消费方（工程图侧的轮廓×墨迹比对）
 * 自己负责与图纸对齐、度量与判定。
 */
interface CliOutlineOptions {
  /** Asset directory used by the node ports. */
  assetsDir?: string
  /** Extra fonts directory used by the node ports. */
  fontsDir?: string
  /** Default font path used by the node ports. */
  defaultFontPath?: string
  /** Host-injected library namespaces (third-party libs only). */
  libs?: Record<string, LibNamespace>
  /** 宿主额外端口（网格包的 `csg` / `sdf` / `meshNamespace` 从这里进来）。 */
  ports?: Partial<HostPorts>
  /** Project root for relative .faijs imports. */
  projectRoot?: string
  /** Shape variable name to project; default resolves terminals like `run`. */
  part?: string
  /** 观察方向语义名列表（默认 front,top,right）。 */
  views?: OrthoView[]
  /** 弧长采样步长（mm，默认 0.1）。 */
  step?: number
  /** 投影体系（默认第一角）。 */
  system?: ProjectionSystem
}

/** Result of the `outline` command. */
interface CliOutlineResult {
  /** Whether execution and projection succeeded. */
  ok: boolean
  /** The written JSON file path(s). */
  outputFiles?: string[]
  /** A human-readable error message when the command failed. */
  error?: string
  /** Informational messages collected during execution. */
  infos?: string[]
}

/** 默认输出视图：与 `projectSheet` 的三视图同集合（观察方向语义）。 */
const DEFAULT_OUTLINE_VIEWS: OrthoView[] = ['front', 'top', 'right']

/** 六位小数：0.1 mm 网格下 6 位已是 nm 级，足够且显著缩小 JSON。 */
function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

/**
 * 组装 outline JSON（一份 = 一个 shape 的若干视图）。
 *
 * 契约：
 * `docVersion` / `kind` / `source` / `part` / `views[]`；每个视图给足坐标域信息
 * （`faijsView` 是实际投影名、`uAxis`/`vAxis` 是投影平面基、`bboxMm` 是采样点包围盒）。
 */
function outlinePayload(
  filePath: string,
  partName: string,
  views: Awaited<ReturnType<typeof viewPolylines>>[],
): unknown {
  return {
    docVersion: 1,
    kind: 'view-outline',
    source: { script: filePath, kernel: 'occt' },
    part: partName,
    views: views.map((r) => {
      if (!r.ok) throw new Error(r.error.message)
      const v = r.value
      return {
        view: v.view,
        faijsView: v.faijsView,
        system: v.system,
        observer: PROJECTION_PLANES[v.faijsView].dir,
        uAxis: v.uAxis,
        vAxis: v.vAxis,
        stepMm: v.stepMm,
        bboxMm: v.bboxMm === null ? null : v.bboxMm.map(round6),
        counts: v.counts,
        polylines: v.polylines.map((line) => line.map((p) => [round6(p[0]), round6(p[1])])),
      }
    }),
  }
}

/**
 * Execute the `outline` command: execute a .faijs file and write outline JSON(s).
 *
 * @param filePath - path to the .faijs file to execute
 * @param outPath - output JSON path (multiple shapes get `<out>_<i>_<name>.json` suffixes)
 * @param opts - optional outline options (part, views, step, system, asset dirs)
 * @returns the outline result describing success or failure
 */
async function cliOutline(filePath: string, outPath: string, opts?: CliOutlineOptions): Promise<CliOutlineResult> {
  const code = readFileSync(filePath, 'utf-8')
  const projectRoot = opts?.projectRoot ? resolve(opts.projectRoot) : findProjectRoot(filePath)
  const entryKey = projectKeyOf(projectRoot, filePath)

  // 与 cliView 同一条内核启动路径（outline 走 HLR，依赖 brep 内核）。
  await registerOcctBrepEngine()

  const ports = withCliProjectLoader(
    withCliLibLoader(withExtraPorts(createNodePorts({
      assetsDir: opts?.assetsDir,
      fontsDir: opts?.fontsDir,
      defaultFontPath: opts?.defaultFontPath,
    }), opts?.ports)),
    projectRoot,
  )
  const runtime = createRuntime(ports, opts?.libs)

  const execResult = await runtime.execute(code, { entryKey })
  if (execResult.failedAt) {
    return {
      ok: false,
      error: describeFailure(code, execResult.failedAt),
      infos: execResult.infos,
    }
  }

  const views = opts?.views ?? DEFAULT_OUTLINE_VIEWS
  if (views.length === 0) return { ok: false, error: 'outline: at least one view is required', infos: execResult.infos }
  for (const v of views) {
    if (!isOrthoView(v)) return { ok: false, error: `outline: '${String(v)}' is not a basic view`, infos: execResult.infos }
  }
  const step = opts?.step ?? DEFAULT_STEP_MM
  const system = opts?.system ?? DEFAULT_PROJECTION_SYSTEM

  const shapes = selectViewShapes(execResult, opts?.part)
  if (shapes.length === 0) {
    return {
      ok: false,
      error: opts?.part ? `No output for part "${opts.part}"` : 'No viewable (mesh-bearing) shapes to project',
      infos: execResult.infos,
    }
  }

  const outFiles: string[] = []
  const single = shapes.length === 1
  for (let i = 0; i < shapes.length; i++) {
    const { name, shape } = shapes[i]
    const target = single
      ? outPath
      : `${outPath}${outPath.endsWith('/') || outPath.endsWith('\\') ? '' : '_'}${i}_${name}.json`
    const results = views.map((view) => viewPolylines(shape, view, { system, step }))
    const failed = results.find((r) => !r.ok)
    if (failed && !failed.ok) {
      return { ok: false, error: `Outline failed for "${name}": ${failed.error.message}`, infos: execResult.infos }
    }
    writeFileSync(target, JSON.stringify(outlinePayload(filePath, name, results), null, 1), 'utf-8')
    outFiles.push(target)
  }
  return { ok: true, outputFiles: outFiles, infos: execResult.infos }
}

/**
 * 写出输出文件。
 *
 * 按零件类型分别处理导出：
 * - STL：取网格载荷（BREP 零件先经内核三角化），无重建。
 * - STEP：有 BREP solid → 精确 STEP（ADVANCED_FACE）；无 BREP solid → 该零件的
 *   三角网格经重建管线导出（exportModelSync 内的 mesh 条目通路）。
 *
 * keep-syntax §5.1：outputs 现含 compound（group/assembly 产物，无 mesh）；
 * compound 无法导出，给出明确错误（此前"不在 outputs 中"是静默失败）。
 */
function writeOutput(
  outPath: string,
  ext: string,
  shape: Shape | CompoundShape,
  brepSolid?: { solid: BrepHandle; kernel: BrepEngineApi },
  quiet = true,
): CliRunResult {
  if (!('positions' in shape) || !('indices' in shape)) {
    return {
      ok: false,
      error: `Output "${outPath}" is a compound (group/assembly) with no exportable mesh; export a member shape instead`,
    }
  }
  // 统一导出入口（R11）：坐标换算与单位声明由 exportModel 同源产出。
  // CLI 无单位选项 → 缺省 mm（与既有行为一致）。
  const fmt = ext === 'stp' ? 'step' : ext
  if (fmt !== 'stl' && fmt !== 'step' && fmt !== '3mf') {
    return { ok: false, error: `Unsupported output format: .${ext} (supported: .stl, .step, .3mf)` }
  }
  // STL 只吃 mesh（export-model §10.6：solid 条目由调用方先三角化）。  // 形状可能是 BREP solid → 导出 STL 前必须先用内核三角化，否则「no mesh entries」。
  // STEP 则直接走 solid 条目保留 ADVANCED_FACE 拓扑。
  let entry: { solid?: BrepHandle; mesh?: { positions: Float32Array; indices: Uint32Array } }
  if (brepSolid) {
    if (fmt === 'stl') {
      const tri = solidToShape(brepSolid.kernel, brepSolid.solid)
      entry = { mesh: { positions: tri.positions, indices: tri.indices } }
    } else {
      entry = { solid: brepSolid.solid }
    }
  } else {
    entry = { mesh: { positions: shape.positions, indices: shape.indices } }
  }
  const buffer = exportModelSync([entry], fmt, { quiet })
  writeFileSync(outPath, Buffer.from(buffer))
  return { ok: true, outputFile: outPath, outputFormat: fmt }
}

/**
 * Export an assembly (compound with AssemblyBehavior) as a multi-entity STEP
 * file, preserving member names and colors (from behavior.memberColors).
 *
 * Returns null if the compound has no assembly behavior (falls through to
 * regular writeOutput), or a CliRunResult on success/failure.
 */
function writeAssemblyStep(
  outPath: string,
  ext: string,
  compound: CompoundShape,
  execResult: {
    outputs: Map<unknown, Shape | CompoundShape>
    brepSolids?: Map<unknown, { solid: BrepHandle; kernel: BrepEngineApi }>
  },
  hiddenTerminals?: ReadonlySet<string>,
  quiet = true,
): CliRunResult | null {
  if (ext !== 'step' && ext !== 'stp') return null
  const slot = ensureSlot(compound)
  const behavior = slot.behavior as
    | { memberNames?: string[]; memberColors?: Record<string, [number, number, number]> }
    | undefined

  // Find a kernel and collect all exportable solids
  let kernel: BrepEngineApi | null = null
  const entries: StepExportEntry[] = []

  // Preferred path: use behavior.memberNames to match colors.
  // Member name lookup tries (1) the explicit member name, then (2) the kept
  // script-variable name of the compound's i-th child — cq-compat's
  // buildAssembly passes CadQuery-style part names ("axk") while the shapes
  // are registered under their .faijs variable names ("shape_axk").
  if (behavior?.memberNames && behavior.memberNames.length > 0) {
    // Member Shape list (same order as memberNames) — when a member name
    // misses in brepSolids (e.g. cq libs register short names like 'axk' while
    // the statement variable is 'shape_axk'), resolve the member shape by index
    // and extract its BREP solid, keeping the member name and color.
    const children = (compound as { children?: Shape[] }).children ?? []
    for (let i = 0; i < behavior.memberNames.length; i++) {
      const memberName = behavior.memberNames[i]
      // Preferred: read the member's LIVE identity slot (brepOf) — assembly
      // transforms are baked into slot.solid by the executor's
      // applyPendingAssemblyTransforms AFTER this statement, so the brepSolids
      // snapshot (registered at member creation) may hold the PRE-transform
      // handle. GOTCHA: don't reorder — brepSolids entries are stale for
      // transformed members.
      const child = children[i]
      const liveSolid = child ? (brepOf(child) as BrepHandle | undefined) : undefined
      // 句柄 0 也是合法句柄（smlib 0 基）——存在性判断必须写 `!== undefined`。
      if (liveSolid !== undefined) {
        if (!kernel) kernel = execResult.brepSolids?.values().next().value?.kernel ?? null
        if (kernel) {
          entries.push({
            solid: liveSolid,
            name: memberName,
            color: behavior.memberColors?.[memberName],
          })
          continue
        }
      }
      const solidEntry = execResult.brepSolids?.get(asPartName(memberName))
      if (solidEntry) {
        if (!kernel) kernel = solidEntry.kernel
        entries.push({
          solid: solidEntry.solid,
          name: memberName,
          color: behavior.memberColors?.[memberName],
        })
      }
    }
  }

  // Fallback: export all brepSolids (covers compounds where memberNames wasn't propagated)
  if (entries.length === 0 && execResult.brepSolids) {
    for (const [key, solidEntry] of execResult.brepSolids) {
      // 隐藏终端（keep/keepHidden 保留的源几何）不得借这条兜底路径落盘——
      // 与主导出路径同一判据（includeHidden 时 hiddenTerminals 传 undefined，不过滤）。
      if (hiddenTerminals?.has(String(key))) continue
      // 同一 3D 判据：兜底路径直接遍历全体 brepSolids，2D 草图句柄同样会进这里（G0-D I-4）。
      if (!isExportableSolid(solidEntry.solid, solidEntry.kernel)) continue
      if (!kernel) kernel = solidEntry.kernel
      entries.push({
        solid: solidEntry.solid,
        name: typeof key === 'string' ? key : `part_${entries.length}`,
      })
    }
  }

  if (!kernel || entries.length === 0) {
    return null // Let writeOutput handle the error
  }

  const buffer = runWithQuietOcct(quiet, () => exportStepFromSolids(kernel, entries))
  writeFileSync(outPath, Buffer.from(buffer))
  return { ok: true, outputFile: outPath, outputFormat: 'step' }
}

/**
 * Parse command-line arguments.
 *
 * @param argv - the raw process argument list (index 0 = node, 1 = script)
 * @returns the parsed command, file, and option values (command is null when unusable)
 */
export function parseArgs(argv: string[]): {
  command: 'check' | 'run' | 'view' | 'outline' | 'compare' | null
  file?: string
  file2?: string
  out?: string
  assetsDir?: string
  fontsDir?: string
  projectRoot?: string
  view?: string
  sheet?: string
  part?: string
  views?: string
  step?: string
  system?: string
  includeHidden?: boolean
  include2D?: boolean
  allParts?: boolean
  /** Whether `--measure` was present (run). */
  measureFlag?: boolean
  /** Whether `--measure-all` was present (run). */
  measureAllFlag?: boolean
  /** Last `--measure-spec <csv>` value (run), unvalidated here. */
  measureSpecRaw?: string
  /** True when the last `--measure-spec` occurrence had no value. */
  measureSpecMissing?: boolean
  strictTopology?: boolean
  /** "--bbox-precision <precise|loose>" raw value (validated in cliMain). */
  bboxPrecisionRaw?: string
  /** "--topology-shape-match <off|report|gate>" raw value (validated in cliMain). */
  topologyShapeMatchRaw?: string
  jsonOut?: string
  /** canonical-pose 位姿对齐模式（compare）；缺省 bitwise。 */
  poseMode?: 'bitwise' | 'canonical-pose'
  /** "--free-axis x,y,z" 原始文本，校验在 cliMain。 */
  freeAxisText?: string
  /** "--pivot x,y,z" 原始文本，校验在 cliMain。 */
  pivotText?: string
  /** 对比不一致时追加 L3 拓扑差异定位报告（compare，opt-in）。 */
  locateTopology?: boolean
  /** 关闭布尔差退化时的微扰动重算（compare，FA-1）。 */
  booleanPerturbation?: boolean
  compoundBoolean?: boolean
  /** --quiet-warnings <codes[,codes]|all>: hide warning groups from display only. */
  quietWarnings?: string[]
  /** --verbose-occt / --no-quiet: keep OCCT step export transfer banner. */
  verboseOcct?: boolean
  /** --expect-solids <n|any>: expected solid count for run export. */
  expectSolids?: number | 'any'
  /** --engine <id>: target engine for check preflight. */
  engine?: string
  /** --strict: treat partial/unknown engine findings as errors. */
  strict?: boolean
  /** --linear-deflection <mm>: STL export linear deflection (validated in cliMain). */
  linearDeflectionRaw?: string
  /** --angular-deflection <rad>: STL export angular deflection (validated in cliMain). */
  angularDeflectionRaw?: string
  /** --verbose: expand collapsed informational lines in run output. */
  verbose?: boolean
} {
  const args = argv.slice(2) // skip node + script
  if (args.length === 0) return { command: null }

  const command = args[0] as 'check' | 'run' | 'view' | 'outline' | 'compare' | null
  if (command !== 'check' && command !== 'run' && command !== 'view' && command !== 'outline' && command !== 'compare') return { command: null }

  let file: string | undefined
  let file2: string | undefined
  let out: string | undefined
  let assetsDir: string | undefined
  let fontsDir: string | undefined
  let projectRoot: string | undefined
  let view: string | undefined
  let sheet: string | undefined
  let part: string | undefined
  let views: string | undefined
  let step: string | undefined
  let system: string | undefined
  let includeHidden: boolean | undefined
  let include2D: boolean | undefined
  let allParts: boolean | undefined
  let measureFlag: boolean | undefined
  let measureAllFlag: boolean | undefined
  let measureSpecRaw: string | undefined
  let measureSpecMissing: boolean | undefined
  let strictTopology: boolean | undefined
  let bboxPrecisionRaw: string | undefined
  let topologyShapeMatchRaw: string | undefined
  let jsonOut: string | undefined
  let poseMode: 'bitwise' | 'canonical-pose' | undefined
  let freeAxisText: string | undefined
  let pivotText: string | undefined
  let locateTopology: boolean | undefined
  let booleanPerturbation: boolean | undefined
  let compoundBoolean: boolean | undefined
  let quietWarnings: string[] | undefined
  let verboseOcct: boolean | undefined
  let expectSolids: number | 'any' | undefined
  let engine: string | undefined
  let strict: boolean | undefined
  let linearDeflectionRaw: string | undefined
  let angularDeflectionRaw: string | undefined
  let verbose: boolean | undefined

  for (let i = 1; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--out' || arg === '-o') {
      out = args[++i]
    } else if (arg === '--json') {
      jsonOut = args[++i]
    } else if (arg === '--strict-topology') {
      strictTopology = true
    } else if (arg === '--bbox-precision') {
      bboxPrecisionRaw = args[++i]
    } else if (arg === '--topology-shape-match') {
      topologyShapeMatchRaw = args[++i]
    } else if (arg === '--compound-boolean') {
      compoundBoolean = true
    } else if (arg === '--pose-mode') {
      const m = args[++i]
      if (m === 'bitwise' || m === 'canonical-pose') poseMode = m
    } else if (arg === '--free-axis') {
      freeAxisText = args[++i]
    } else if (arg === '--pivot') {
      pivotText = args[++i]
    } else if (arg === '--locate-topology') {
      locateTopology = true
    } else if (arg === '--no-boolean-perturbation') {
      booleanPerturbation = false
    } else if (arg === '--quiet-warnings') {
      const raw = args[++i]
      quietWarnings = parseQuietWarnings(raw)
    } else if (arg === '--verbose-occt' || arg === '--no-quiet') {
      verboseOcct = true
    } else if (arg === '--expect-solids') {
      const raw = args[++i]
      if (raw === 'any') expectSolids = 'any'
      else {
        const n = Number(raw)
        if (Number.isInteger(n) && n >= 0) expectSolids = n
      }
    } else if (arg === '--engine') {
      engine = args[++i]
    } else if (arg === '--strict') {
      strict = true
    } else if (arg === '--linear-deflection') {
      linearDeflectionRaw = args[++i]
    } else if (arg === '--angular-deflection') {
      angularDeflectionRaw = args[++i]
    } else if (arg === '--verbose') {
      verbose = true
    } else if (arg === '--assets') {
      assetsDir = args[++i]
    } else if (arg === '--fonts') {
      fontsDir = args[++i]
    } else if (arg === '--project-root') {
      projectRoot = args[++i]
    } else if (arg === '--view') {
      view = args[++i]
    } else if (arg === '--sheet') {
      sheet = args[++i]
    } else if (arg === '--part') {
      part = args[++i]
    } else if (arg === '--views') {
      views = args[++i]
    } else if (arg === '--step') {
      step = args[++i]
    } else if (arg === '--system') {
      system = args[++i]
    } else if (arg === '--include-hidden') {
      includeHidden = true
    } else if (arg === '--include-2d') {
      include2D = true
    } else if (arg === '--all-parts') {
      allParts = true
    } else if (arg === '--measure') {
      measureFlag = true
    } else if (arg === '--measure-all') {
      measureAllFlag = true
    } else if (arg === '--measure-spec') {
      const v = args[++i]
      if (v === undefined || v.startsWith('--')) {
        measureSpecRaw = undefined
        measureSpecMissing = true
      } else {
        measureSpecRaw = v
        measureSpecMissing = false
      }
    } else if (!arg.startsWith('-')) {
      // compare 命令吃两个位置参数（参考件 / 被测件）；其它命令只吃第一个。
      if (!file) file = arg
      else if (command === 'compare' && !file2) file2 = arg
    }
  }

  return {
    command, file, file2, out, assetsDir, fontsDir, projectRoot, view, sheet, part, views, step, system,
    includeHidden, include2D, allParts, measureFlag, measureAllFlag, measureSpecRaw, measureSpecMissing,
    strictTopology, bboxPrecisionRaw, topologyShapeMatchRaw, jsonOut, poseMode, freeAxisText, pivotText, locateTopology, booleanPerturbation, compoundBoolean,
    quietWarnings, verboseOcct, expectSolids, engine, strict,
    linearDeflectionRaw, angularDeflectionRaw, verbose,
  }
}

/** 解析 "x,y,z" 三维向量文本；缺分量/非有限数返回 null（由调用方报错）。 */
function parseVec3(text: string | undefined): { x: number; y: number; z: number } | null {
  if (!text) return null
  const parts = text.split(',').map((s) => s.trim())
  if (parts.length !== 3) return null
  const [x, y, z] = parts.map(Number)
  if (![x, y, z].every((v) => Number.isFinite(v))) return null
  return { x, y, z }
}

/**
 * CLI main entry point (called by scripts/faijs-cli.ts, and by装配型 CLI 包).
 *
 * @param argv - the raw process argument list
 * @param libs - host-injected library namespaces, forwarded to `cliRun`; `cad` is engine-built-in and reserved, so callers pass third-party libraries only
 * @param ports - host-injected extra ports (e.g. the mesh package's `createNodeMeshPorts()`); `cad_mesh` only exists when `ports.meshNamespace` is provided
 * @returns the process exit code (0 on success, non-zero on failure)
 */
export async function cliMain(
  argv: string[],
  libs?: Record<string, LibNamespace>,
  ports?: Partial<HostPorts>,
): Promise<number> {
  const {
    command, file, file2, out, assetsDir, fontsDir, projectRoot, view, sheet, part, views, step, system,
    includeHidden, include2D, allParts, measureFlag, measureAllFlag, measureSpecRaw, measureSpecMissing,
    strictTopology, bboxPrecisionRaw, topologyShapeMatchRaw, jsonOut, poseMode, freeAxisText, pivotText, locateTopology, booleanPerturbation, compoundBoolean,
    quietWarnings, verboseOcct, expectSolids, engine, strict,
    linearDeflectionRaw, angularDeflectionRaw, verbose,
  } = parseArgs(argv)

  if (!command) {
    process.stderr.write('Usage: faijs-cli <check|run|view|outline|compare> <file> [options]\n')
    process.stderr.write('  check <file>              DryRun validation\n')
    process.stderr.write('  run <file> --out <file>   Execute and export STL/STEP\n')
    process.stderr.write('  view <file> --out <svg>   Execute and project view SVG (三视图/等轴测)\n')
    process.stderr.write('  outline <file> --out <json> Execute and write visible outline polylines (viewPolylines)\n')
    process.stderr.write('  compare <a.step> <b.step> Compare STEP geometry equivalence\n')
    process.stderr.write('  --strict-topology         (compare) require face/edge/vertex/solid counts to match\n')
    process.stderr.write('  --bbox-precision <precise|loose>  (compare) bounding-box precision mode (default precise)\n')
    process.stderr.write('  --topology-shape-match <off|report|gate>  (compare) topology structure fingerprint check (default off)\n')
    process.stderr.write('  --engine <id>             (check) target engine for static preflight (occt/smlib)\n')
    process.stderr.write('  --strict                  (check) block on partial/unknown engine findings\n')
    process.stderr.write('  --pose-mode <bitwise|canonical-pose>  (compare) align pose before comparing (default bitwise)\n')
    process.stderr.write('  --free-axis <x,y,z>       (compare, canonical-pose) rotation axis left free\n')
    process.stderr.write('  --pivot <x,y,z>           (compare, canonical-pose) pivot point for the free axis\n')
    process.stderr.write('  --locate-topology         (compare) on DIFFERENT, also print L3 unpaired edge/vertex locations\n')
    process.stderr.write('  --no-boolean-perturbation (compare) disable axial perturbation retry when boolean cuts degenerate\n')
    process.stderr.write('  --json <path>             (compare) write full comparison result as JSON\n')
    process.stderr.write('  --assets <dir>            Asset directory\n')
    process.stderr.write('  --fonts <dir>             Extra fonts directory\n')
    process.stderr.write('  --project-root <dir>      Project root for relative .faijs imports\n')
    process.stderr.write('  --include-hidden          (run) also export hidden terminals (keep/keepHidden sources; default off)\n')
    process.stderr.write('  --include-2d              (run) also export 2D-only terminals as STEP (edge/face sets; default off)\n')
    process.stderr.write('  --linear-deflection <mm>  (run) STL export linear deflection in mm\n')
    process.stderr.write('  --angular-deflection <rad> (run) STL export angular deflection in radians\n')
    process.stderr.write('  --verbose                 (run) expand collapsed informational lines\n')
    process.stderr.write('  --part <name>             (run/view/outline) export/project this terminal only (default: run writes last solid)\n')
    process.stderr.write('  --all-parts               (run) write every terminal as <out>_<i>_<name>.<ext> (old behavior)\n')
    process.stderr.write('  --measure                 (run) include unconsumed measurement snapshot\n')
    process.stderr.write('  --measure-all             (run) include all measurements (including consumed intermediates)\n')
    process.stderr.write('  --measure-spec <csv>      (run) measurement specs: volume,centerOfMass,bbox,area,counts,all\n')
    process.stderr.write('  --view <dir>              (view) single view: front|back|top|bottom|left|right|iso|"x,y,z" (default front)\n')
    process.stderr.write('  --sheet <a,b,c>           (view) multi-view sheet: front,top,right,iso (mutually exclusive with --view)\n')
    process.stderr.write('  --views <a,b,c>           (outline) observer views: front,top,right (default front,top,right)\n')
    process.stderr.write('  --step <mm>               (outline) arc-length sampling step (default 0.1)\n')
    process.stderr.write('  --system <first-angle|third-angle>  (outline) projection system (default first-angle)\n')
    return 1
  }

  if (!file) {
    process.stderr.write(`Error: missing file argument for "${command}"\n`)
    return 1
  }
  if (command === 'compare' && !file2) {
    process.stderr.write('Error: compare requires two STEP files (reference and result)\n')
    return 1
  }

  const filePath = resolve(file)

  if (command === 'check') {
    const result = cliCheck(filePath, {
      assetsDir,
      fontsDir,
      libs,
      ...(ports ? { ports } : {}),
      ...(engine !== undefined ? { engine } : {}),
      ...(strict === true ? { strict: true } : {}),
    })
    // `--json <path>`：把 CheckResult（含 `engine` 预检段）整体落盘，供 CI / AI 工具
    // 直接消费结构化判定（方案 §5.3：`check --engine smlib --json` 与文本输出同结构）。
    if (jsonOut) {
      writeFileSync(resolve(jsonOut), JSON.stringify(result, null, 2))
      process.stdout.write(`✓ wrote ${jsonOut} (check json)\n`)
    }
    if (result.engine) {
      process.stdout.write(`  engine(${result.engine.engine}): ${result.engine.verdict}\n`)
      for (const st of result.engine.statements) {
        if (st.status !== 'ok') {
          process.stdout.write(
            `    - ${st.status} ${st.callee}${st.line !== undefined ? ` (line ${st.line})` : ''}${st.reason ? `: ${st.reason}` : ''}\n`,
          )
        }
      }
    }
    if (result.ok) {
      process.stdout.write(`✓ ${filePath}: OK\n`)
      if (result.script) {
        process.stdout.write(`  statements: ${result.script.statements}\n`)
        const displayedCallees = [
          ...new Set(
            (result.script.calls ?? result.script.callees.map((callee) => ({ callee })))
              .map((c) => c.callee),
          ),
        ]
        process.stdout.write(`  callees: ${displayedCallees.join(', ')}\n`)
      }
      // P3：实例计数行（statement 顺序；dynamic 条目打 `×?`）。只追加，不改既有行。
      if (result.instances && result.instances.length > 0) {
        const plan = result.instances
          .map((i) => `${i.kind}×${i.dynamic === true ? '?' : String(i.count ?? 0)}`)
          .join(', ')
        process.stdout.write(`  plan: ${plan}\n`)
      }
      // A6：草图摘要行（`rect 60×40, circle r5 (hole)`）——check 期就能对账"画了什么"。
      if (result.sketch && result.sketch.length > 0) {
        process.stdout.write(`  sketch: ${result.sketch.join(', ')}\n`)
      }
      // 警告不再静默（2026-12-04）：裸数字（缺单位）等只警告不阻断的判据，必须能被
      // 看见——`✓ OK` 却不打印警告，等于把「裸数字全部警告」这条口径白改了。
      if (result.hints && result.hints.length > 0) {
        for (const h of result.hints) process.stdout.write(`  ${h}\n`)
      }
      const displayWarnings = result.warnings.filter((_w, i) =>
        !isQuietWarning(result.warningEntries?.[i]?.code, quietWarnings))
      if (displayWarnings.length > 0) {
        process.stdout.write(`  ${displayWarnings.length} warning(s):\n`)
        for (const w of displayWarnings) process.stdout.write(`    ! ${w}\n`)
      }
      return 0
    } else {
      process.stderr.write(`✗ ${filePath}: ${result.errors.length} error(s)\n`)
      for (const err of result.errors) {
        // ParseError.message already carries `[parser] line N: `; do not stack
        // `[parse]` in front of it or append a second `(line N)` at the end.
        const parserPrefix = err.line !== undefined ? `[parser] line ${err.line}: ` : undefined
        const hasParserPrefix = parserPrefix !== undefined && err.message.startsWith(parserPrefix)
        const stagePrefix = hasParserPrefix ? '' : `[${err.stage}] `
        const lineAlreadyShown = err.line !== undefined
          && (hasParserPrefix || err.message.includes(` (line ${err.line})`))
        const loc = err.line
          ? (lineAlreadyShown ? '' : ` (line ${err.line})`)
          : err.stmtId ? ` (stmt: ${err.stmtId})` : ''
        process.stderr.write(`  ${stagePrefix}${err.message}${loc}\n`)
        if (err.hint) {
          for (const hintLine of err.hint.split('\n')) process.stderr.write(`    hint: ${hintLine}\n`)
        }
      }
      return 1
    }
  }

  if (command === 'run') {
    if (measureFlag && measureAllFlag) {
      process.stderr.write('Error: --measure and --measure-all are mutually exclusive\n')
      return 2
    }
    if (measureSpecMissing) {
      process.stderr.write('Error: --measure-spec requires a value\n')
      return 2
    }
    if (measureSpecRaw !== undefined && !measureFlag && !measureAllFlag) {
      process.stderr.write('Error: --measure-spec requires --measure or --measure-all\n')
      return 2
    }
    let linearDeflection: number | undefined
    let angularDeflection: number | undefined
    if (linearDeflectionRaw !== undefined) {
      const v = Number(linearDeflectionRaw)
      if (!Number.isFinite(v) || v <= 0) {
        process.stderr.write('Error: --linear-deflection requires a positive finite number (mm)\n')
        return 2
      }
      linearDeflection = v
    }
    if (angularDeflectionRaw !== undefined) {
      const v = Number(angularDeflectionRaw)
      if (!Number.isFinite(v) || v <= 0) {
        process.stderr.write('Error: --angular-deflection requires a positive finite number (rad)\n')
        return 2
      }
      angularDeflection = v
    }
    let measureOpt: { includeConsumed: boolean; spec?: MeasureSpec[] } | undefined
    if (measureFlag || measureAllFlag) {
      if (measureSpecRaw !== undefined) {
        const parsed = parseMeasureSpecCsv(measureSpecRaw)
        if (parsed.error) {
          process.stderr.write(`Error: ${parsed.error}\n`)
          return 2
        }
        measureOpt = { includeConsumed: measureAllFlag === true, spec: parsed.spec }
      } else {
        measureOpt = { includeConsumed: measureAllFlag === true }
      }
    }
    if (!out) {
      process.stderr.write('Error: --out is required for "run" command\n')
      return 1
    }

    // 目录形式（`--out out\`）要保留尾分隔符：`resolve` 会吃掉它，而「目录导出」靠它判定。
    const trailingSep = /[\\/]$/.exec(out)?.[0]
    const outPath = trailingSep ? resolve(out) + trailingSep : resolve(out)
    let result: Awaited<ReturnType<typeof cliRun>>
    try {
      result = await cliRun(filePath, outPath, {
        assetsDir, fontsDir, projectRoot, libs, ports, includeHidden, include2D, part, allParts,
        ...(measureOpt ? { measure: measureOpt } : {}),
        ...(quietWarnings ? { quietWarnings } : {}),
        ...(verboseOcct ? { verboseOcct } : {}),
        ...(expectSolids !== undefined ? { expectSolids } : {}),
        ...(linearDeflection !== undefined ? { linearDeflection } : {}),
        ...(angularDeflection !== undefined ? { angularDeflection } : {}),
        ...(verbose ? { verbose } : {}),
      })
    } catch (err) {
      const e = err as { message?: string; hint?: string }
      process.stderr.write(`✗ ${filePath}: ${String(e?.message ?? err)}\n`)
      if (e?.hint) {
        for (const hintLine of e.hint.split('\n')) process.stderr.write(`  hint: ${hintLine}\n`)
      }
      return 1
    }

    if (result.ok) {
      process.stdout.write(`✓ ${filePath} → ${outPath} (${result.outputFormat})\n`)
      // 导出层逐件说明（P6）：写了谁、忽略了谁，打到 stdout 供日志/流水线解析。
      for (const line of result.exportLines ?? []) process.stdout.write(`  ${line}\n`)
      // 测量摘要（F5）：执行完主动给，不再由 AI 猜尺寸/拓扑。
      if (result.roster) process.stdout.write(`  parts: ${result.roster}\n`)
      for (const note of result.rosterNotes ?? []) process.stdout.write(`  ${note}\n`)
      if (result.measurementSnapshot && result.measurementSnapshot.length > 0) {
        process.stdout.write('  measurement snapshot:\n')
        for (const m of result.measurementSnapshot) {
          process.stdout.write(`  ${formatMeasurementSnapshotLine(m)}\n`)
        }
      }
      // P4：倒角/圆角「实际改了多少」——名册之后追加一行，零效果另有 W_OP_NO_EFFECT 警告。
      const ops = formatOpEffects(result.effects)
      if (ops) process.stdout.write(`  ops: ${ops}\n`)
      if (result.infos && result.infos.length > 0) {
        for (const info of result.infos) {
          process.stderr.write(info.startsWith('[consume-rule:warn]')
            ? `  [warning] ${info}\n`
            : `  ℹ ${info}\n`)
        }
      }
      return 0
    } else {
      process.stderr.write(`✗ ${filePath}: ${result.error}\n`)
      if (result.roster) process.stderr.write(`  parts: ${result.roster}\n`)
      for (const note of result.rosterNotes ?? []) process.stderr.write(`  ${note}\n`)
      if (result.infos && result.infos.length > 0) {
        for (const info of result.infos) {
          process.stderr.write(info.startsWith('[consume-rule:warn]')
            ? `  [warning] ${info}\n`
            : `  ℹ ${info}\n`)
        }
      }
      return 1
    }
  }

  if (command === 'view') {
    if (!out) {
      process.stderr.write('Error: --out is required for "view" command\n')
      return 1
    }
    if (view && sheet) {
      process.stderr.write('Error: --view and --sheet are mutually exclusive\n')
      return 1
    }

    const outPath = resolve(out)
    const viewSpec = view ? parseViewArg(view) : undefined
    const sheetSpec = sheet
      ? (sheet
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean) as ViewSpec[])
      : undefined
    const result = await cliView(filePath, outPath, {
      assetsDir,
      fontsDir,
      projectRoot,
      libs,
      ports,
      part,
      view: viewSpec,
      sheet: sheetSpec,
    })

    if (result.ok) {
      for (const f of result.outputFiles ?? []) {
        process.stdout.write(`✓ ${filePath} → ${f} (svg)\n`)
      }
      if (result.infos && result.infos.length > 0) {
        for (const info of result.infos) {
          process.stderr.write(`  ℹ ${info}\n`)
        }
      }
      return 0
    } else {
      process.stderr.write(`✗ ${filePath}: ${result.error}\n`)
      if (result.infos && result.infos.length > 0) {
        for (const info of result.infos) {
          process.stderr.write(`  ℹ ${info}\n`)
        }
      }
      return 1
    }
  }

  if (command === 'outline') {
    if (!out) {
      process.stderr.write('Error: --out is required for "outline" command\n')
      return 1
    }
    const outPath = resolve(out)
    const viewList = views
      ? (views.split(',').map((s) => s.trim()).filter(Boolean) as OrthoView[])
      : undefined
    const stepNumber = step === undefined ? undefined : Number(step)
    if (stepNumber !== undefined && (!Number.isFinite(stepNumber) || stepNumber <= 0)) {
      process.stderr.write(`Error: --step must be a finite number > 0 (got "${String(step)}")\n`)
      return 1
    }
    const systemSpec = system === 'first-angle' || system === 'third-angle' ? system : undefined
    if (system !== undefined && systemSpec === undefined) {
      process.stderr.write(`Error: --system must be first-angle or third-angle (got "${String(system)}")\n`)
      return 1
    }
    const result = await cliOutline(filePath, outPath, {
      assetsDir,
      fontsDir,
      projectRoot,
      libs,
      ports,
      part,
      views: viewList,
      step: stepNumber,
      system: systemSpec,
    })
    if (result.ok) {
      for (const f of result.outputFiles ?? []) {
        process.stdout.write(`✓ ${filePath} → ${f} (outline json)\n`)
      }
      if (result.infos && result.infos.length > 0) {
        for (const info of result.infos) process.stderr.write(`  ℹ ${info}\n`)
      }
      return 0
    }
    process.stderr.write(`✗ ${filePath}: ${result.error}\n`)
    if (result.infos && result.infos.length > 0) {
      for (const info of result.infos) process.stderr.write(`  ℹ ${info}\n`)
    }
    return 1
  }

  if (command === 'compare') {
    if (bboxPrecisionRaw !== undefined && bboxPrecisionRaw !== 'precise' && bboxPrecisionRaw !== 'loose') {
      process.stderr.write(`Error: --bbox-precision expects "precise" or "loose", got "${bboxPrecisionRaw}"\n`)
      return 1
    }
    if (topologyShapeMatchRaw !== undefined && topologyShapeMatchRaw !== 'off' && topologyShapeMatchRaw !== 'report' && topologyShapeMatchRaw !== 'gate') {
      process.stderr.write(`Error: --topology-shape-match expects "off", "report" or "gate", got "${topologyShapeMatchRaw}"\n`)
      return 1
    }
    const bboxPrecision = bboxPrecisionRaw as 'precise' | 'loose' | undefined
    const topologyShapeMatch = topologyShapeMatchRaw as 'off' | 'report' | 'gate' | undefined
    // canonical-pose 选项：向量文本先校验再传，避免把坏参数带进内核。
    const freeAxis = parseVec3(freeAxisText)
    if (freeAxisText && !freeAxis) {
      process.stderr.write(`Error: --free-axis expects "x,y,z" with finite numbers, got "${freeAxisText}"\n`)
      return 1
    }
    const pivot = parseVec3(pivotText)
    if (pivotText && !pivot) {
      process.stderr.write(`Error: --pivot expects "x,y,z" with finite numbers, got "${pivotText}"\n`)
      return 1
    }
    // 内核要求 canonical-pose 必须给出自由轴（或自由平移）；这里提前拦，省一次导入+内核往返。
    if (poseMode === 'canonical-pose' && !freeAxis) {
      process.stderr.write('Error: --pose-mode canonical-pose requires --free-axis <x,y,z>\n')
      return 1
    }

    const { compareStepFiles, printCompareReport } = await import('./step-compare')
    try {
      const result = await compareStepFiles(filePath, resolve(file2!), {
        strictTopology: strictTopology ?? false,
        ...(poseMode ? { poseMode } : {}),
        ...(freeAxis ? { canonicalFreeAxis: freeAxis } : {}),
        ...(pivot ? { canonicalPivot: pivot } : {}),
        ...(booleanPerturbation === false ? { booleanPerturbation: false } : {}),
        ...(compoundBoolean ? { booleanMode: 'whole' as const } : {}),
        ...(bboxPrecision !== undefined ? { bboxPrecision } : {}),
        ...(topologyShapeMatch !== undefined ? { topologyShapeMatch } : {}),
      })
      printCompareReport(result)
      // L3 差异定位（opt-in）：只解释"多出来的元素在哪"，不改变退出码语义。
      // --json 时把完整未配对数组并入同一份输出（E4-2：人读摘要、机器读数组）。
      let located: StepTopologyDiffResult | undefined
      if (!result.equivalent && locateTopology) {
        try {
          const { locateStepTopologyDiffFiles, printTopologyDiffReport } = await import('./topology-diff-files')
          located = await locateStepTopologyDiffFiles(filePath, resolve(file2!))
          printTopologyDiffReport(located)
        } catch (err) {
          process.stderr.write(`⚠ topology locate failed: ${err instanceof Error ? err.message : String(err)}\n`)
        }
      }
      if (jsonOut) {
        writeFileSync(
          resolve(jsonOut),
          JSON.stringify(located ? { ...result, topologyDiff: located } : result, null, 2),
        )
        process.stdout.write(`✓ wrote ${jsonOut} (compare json${located ? ' + topology diff' : ''})\n`)
      }
      return result.equivalent ? 0 : 1
    } catch (err) {
      process.stderr.write(`✗ compare failed: ${err instanceof Error ? err.message : String(err)}\n`)
      return 1
    }
  }

  return 1
}
