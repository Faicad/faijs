/**
 * api exportStep — STEP 导出（脚本面薄壳：宿主门 + 库面序列化器）
 *
 * §2.6 定式 1「薄壳 + 门禁，不重写格式逻辑」：本体只做三件事——宿主门
 * （`assertHostFor`）→ 把入参转成 `ExportEntry[]`
 * （`brep/export/export-model.ts#ExportEntry`）→ 调库面序列化器
 * `exportModelSync(entries, 'step', { unit })`。因此脚本面与库面**天然逐字节同源**
 * （矩阵 B12），单位声明与坐标刻度的成对不变式（§10.3 规则 3：OCCT 恒写
 * SI_UNIT(.MILLI.,.METRE.)，坐标预缩放后声明必须跟上）由库面统一保证，op 里不复刻。
 *
 * ## 规范名（历史不对称，不新增别名）
 * STEP 导入导出只有两个规范入口：`cad.import_step({ path, ... })`（snake_case）与
 * `cad.exportStep(shape, { path, ... })`（camelCase）。二者命名不对称是历史事实，
 * 保持兼容 101 件既有语料；不要尝试互改：导入用 `cad.import_step({ path })`，
 * 导出用 `cad.exportStep(shape, { path })`。
 *
 * **引擎通道**：库面（`export-model.ts` step 分支）统一走 occt XCAF 装配通道
 * （unit/fileMeta 生效）；其他引擎在执行前静态拒绝。
 *
 * **宿主门**：与其余导出命令同轴（§2.5），仅 `'node'` 宿主开放。理由：`.faijs`
 * 可由 AI 生成任意代码、属不受信输入，导出把「往哪写、写几份、
 * 写什么」的决定权交给脚本文本；浏览器 / 小程序里要导出模型必须由宿主入口发起。
 * 断言写在函数体第一行，所以脚本面 `cad.*` 与 TS 直连同一函数都被同一门禁覆盖。
 *
 * **层级入口**：入参是 `Shape` 或 `CompoundShape`（§2.1——`cad.assembly` / `cad.group`
 * 的产物），`cad.exportStep(compound)` 即脚本面的层级导出入口；成员拆解口径见
 * `api/internal/export-members.ts`（对齐 `node-host/cli.ts#writeAssemblyStep`）。
 *
 * **条目按格式分派**（定式 4）：step 吃 `solid`（保留精确 BREP 拓扑，缺则库面用
 * `mesh` 重建，`brep/export/step.ts:83`），所以活句柄存在就给 `solid`，没有才给
 * `mesh`——与 `cli.ts#writeOutput`（`:744-758`）同口径。空装配**显式报错**，不落
 * 空文件（对齐 `api/export-stl.ts` 的 `E_EXPORT_STL_EMPTY` 口径）。
 */

import type { Shape } from '../shape/types'
import type { CompoundShape } from '../shape'
import type { BrepHandle } from '../brep/engine/types'
import type { UnitName } from '../units'
import { brepOf } from '../shape'
import { exportModelSync, type ExportEntry } from '../brep/export/export-model'
import { getBrepApi } from '../brep/handle-bridge'
import { exportMembersOf, pmiOfShape, type ExportMember } from './internal/export-members'
import { hostGate } from './internal/l3-bridge'
import { reportRuntimeNotice } from '../runtime-state'
import { faijsError } from './faijs-error'

/** `cad.exportStep` 选项。 */
export interface ExportStepOptions {
  /**
   * 文件里声明的长度单位（缺省 `'mm'`）。语义与库面 `ExportOptions.unit` 一致：
   * 实现负责把坐标换算到该刻度，并与声明**成对**写出（`export-model.ts` §10.3）。
   */
  unit?: UnitName
  /**
   * STEP schema 版本。缺省随引擎默认（occt → AP214）。
   * - `'AP214'`：ISO 10303-214（默认，广泛兼容）。
   * - `'AP242'`：ISO 10303-242 Edition 2（含 semantic PMI 支持；downstream 需支持）。
   * 引擎不支持指定值时报错，不静默降级。
   */
  schema?: 'AP214' | 'AP242'
  /**
   * 是否静默 OCCT 导出日志（默认 `true`）：不把 `Statistics on Transfer (Write)` 等
   * 内核横幅打印到 stdout/stderr；显式 `false` 可恢复旧日志。只影响日志，不改变
   * STEP 文本、字节数与 unit/schema 行为。
   */
  quiet?: boolean
  /**
   * 启用 STEP 直写内核快路径（默认 `false`）。语义同库面 `ExportOptions.stepFastPath`：
   * 仅单个匿名、无色、无位姿变换、无 PMI/子节点/文件头元数据的毫米制精确实体生效，
   * 否则自动回退 XCAF 通道；开启后输出不保证与默认 XCAF 通道逐字节一致。
   */
  stepFastPath?: boolean
  /**
   * 允许导出没有 solid/shell/face 的非实体几何（例如仅含 edge/vertex 的线框）：
   * 默认 `false` 保持 0 面空壳显式抛 `E_EXPORT_STEP_NO_SOLID`；显式 `true` 时跳过该守卫，
   * 仍拒绝无任何导出成员的输入（`E_EXPORT_STEP_EMPTY`）。仅供确需导出线框/曲线的调用方使用。
   */
  allowNonSolid?: boolean
}

type StepEntrySource = 'solid' | 'mesh'

/** 一个成员 → step 条目 + 载荷来源（solid = 精确 BREP；mesh = 无句柄回退三角重建）。 */
function stepEntryOf(member: ExportMember): { entry?: ExportEntry; source: StepEntrySource } {
  const handle = brepOf(member.shape) as BrepHandle | undefined
  const positions = member.shape?.positions
  const indices = member.shape?.indices
  const hasMesh = !!positions && !!indices && positions.length > 0 && indices.length > 0
  // 句柄存在性 = `!== undefined`：0 是合法 solid 句柄（0 基内核），
  // 真值判断会把 0 误判成「无句柄」而退回 mesh 通道（丢精确拓扑）。
  const payload: ExportEntry | undefined = handle !== undefined
    ? { solid: handle }
    : hasMesh
      ? { mesh: { positions, indices } }
      : undefined
  if (!payload) return { source: handle !== undefined ? 'solid' : 'mesh' }
  // PMI：随成员带到 ExportEntry（STEP 侧语义实体的写入能力另见 step-pmi.ts 的能力探测）。
  const pmi = pmiOfShape(member.shape)
  return {
    source: handle !== undefined ? 'solid' : 'mesh',
    entry: {
      ...payload,
      ...(member.name === undefined ? {} : { name: member.name }),
      ...(member.color === undefined ? {} : { color: member.color }),
      ...(pmi === undefined ? {} : { pmi }),
    },
  }
}

/** 导出 STEP 的告警文本（结构化 warnings 与 runtime notice 共用）。 */
function meshFallbackWarning(members: string[]): string {
  return (
    `W_STEP_EXPORT_FROM_MESH: ${members.length} member(s) exported via mesh reconstruction ` +
    `(no live BREP handle): ${members.join(', ')} — exact analytic surfaces were lost; keep upstream BREP shapes alive for precise export`
  )
}

function emitExportWarnings(warnings: string[], meshMembers: string[]): void {
  if (meshMembers.length === 0) return
  reportRuntimeNotice(`[faijs] exportStep: ${meshFallbackWarning(meshMembers)}`, {
    code: 'W_STEP_EXPORT_FROM_MESH',
    severity: 'warn',
    op: 'exportStep',
    details: { members: meshMembers },
  })
  if (warnings.length === 0) warnings.push(meshFallbackWarning(meshMembers))
}

/** `cad.exportStepInfo` 返回值（与同参数 `exportStep` 文本逐字节一致）。 */
export interface ExportStepInfo {
  /** STEP text, byte-identical to `exportStep` for the same arguments. */
  text: string
  /** UTF-8 byte length of `text`. */
  bytes: number
  /** Exported member names in order (`'<unnamed>'` when a member has no name). */
  members: string[]
  /** Requested schema option, when supplied. */
  requestedSchema?: 'AP214' | 'AP242'
  /** Requested length unit (`'mm'` when not supplied). */
  requestedUnit: UnitName
  /** Schema detected from the FILE_SCHEMA header of the produced text. */
  detectedSchema: 'AP214' | 'AP242' | 'unknown'
  /** Structured warnings (currently always empty; reserved). */
  warnings: string[]
}

function utf8ByteLength(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      i += 1
    } else bytes += 3
  }
  return bytes
}

function detectStepSchema(text: string): 'AP214' | 'AP242' | 'unknown' {
  if (text.includes('AP242')) return 'AP242'
  if (text.includes('AUTOMOTIVE_DESIGN') || text.includes('AP214')) return 'AP214'
  return 'unknown'
}

function exportStepInternal(
  shape: Shape | CompoundShape,
  options: ExportStepOptions | undefined,
): { text: string; members: string[]; requestedUnit: UnitName; requestedSchema?: 'AP214' | 'AP242'; warnings: string[]; meshMembers: string[] } {
  const entries: ExportEntry[] = []
  const members: string[] = []
  const meshMembers: string[] = []
  for (const member of exportMembersOf(shape)) {
    const { entry, source } = stepEntryOf(member)
    if (!entry) continue
    entries.push(entry)
    const label = member.name ?? '<unnamed>'
    members.push(label)
    if (source === 'mesh') meshMembers.push(label)
  }
  const warnings: string[] = []
  if (entries.length === 0) {
    throw faijsError('E_EXPORT_STEP_EMPTY', 'exportStep input has no exportable member (empty assembly or payload-less members)', { hint: 'exportStep 输入没有可导出的实体：确认装配非空且成员含有效 BREP 实体。' })
  }
  // 空壳守卫：句柄存在但内部没有任何 solid/shell/face（例如 `cad.cut(a, a)` 的空结果）
  // 时，OCCT 会写出一个 0 面合法外壳 STEP 而不报错——下游导入才会炸。这里显式拒绝。
  let topologyCount = 0
  const allowNonSolid = options?.allowNonSolid === true
  let wireCount = 0
  let edgeCount = 0
  let vertexCount = 0
  const solidEntryCounts: Array<{ solid: number; shell: number; face: number }> = []
  for (const entry of entries) {
    if (entry.solid === undefined) continue // mesh 重建条目（非空载荷由 stepEntryOf 保证）
    const api = getBrepApi()
    const count = {
      solid: api.subShapeCount(entry.solid, 'solid'),
      shell: api.subShapeCount(entry.solid, 'shell'),
      face: api.subShapeCount(entry.solid, 'face'),
    }
    solidEntryCounts.push(count)
    topologyCount += count.solid + count.shell + count.face
    if (allowNonSolid) {
      wireCount += api.subShapeCount(entry.solid, 'wire')
      edgeCount += api.subShapeCount(entry.solid, 'edge')
      vertexCount += api.subShapeCount(entry.solid, 'vertex')
    }
  }
  const hasMeshEntry = entries.some((e) => e.solid === undefined)
  if (topologyCount === 0 && !hasMeshEntry) {
    const total = solidEntryCounts.reduce(
      (acc, c) => ({ solid: acc.solid + c.solid, shell: acc.shell + c.shell, face: acc.face + c.face }),
      { solid: 0, shell: 0, face: 0 },
    )
    if (!allowNonSolid) {
      throw faijsError(
        'E_EXPORT_STEP_NO_SOLID',
        `exportStep input has no exportable topology (solidCount=${total.solid}, shellCount=${total.shell}, faceCount=${total.face})`,
        {
          hint: 'exportStep 输入是空几何（没有 solid/shell/face，例如 cad.cut(a, a) 的空结果）。检查上游布尔/选择结果，确认至少含一个实体或面再导出。',
          details: { solidCount: total.solid, shellCount: total.shell, faceCount: total.face, shapeType: 'compound/empty', members },
        },
      )
    }
    if (total.solid + total.shell + total.face + wireCount + edgeCount + vertexCount === 0) {
      throw faijsError(
        'E_EXPORT_STEP_NO_SOLID',
        `exportStep input has no exportable topology (solidCount=${total.solid}, shellCount=${total.shell}, faceCount=${total.face}, wireCount=${wireCount}, edgeCount=${edgeCount}, vertexCount=${vertexCount})`,
        {
          hint: 'exportStep 输入不含任何可导出拓扑（没有 solid/shell/face，也没有 wire/edge/vertex）；allowNonSolid 只能放行纯线框，不能导出真空几何。',
          details: { solidCount: total.solid, shellCount: total.shell, faceCount: total.face, wireCount, edgeCount, vertexCount, shapeType: 'compound/empty', members },
        },
      )
    }
  }
  const buffer = exportModelSync(entries, 'step', {
    ...(options?.unit === undefined ? {} : { unit: options.unit }),
    ...(options?.schema === undefined ? {} : { schema: options.schema }),
    quiet: options?.quiet ?? true,
    ...(options?.stepFastPath === true ? { stepFastPath: true } : {}),
    ...(allowNonSolid ? { allowNonSolid: true } : {}),
  })
  const text = new TextDecoder().decode(new Uint8Array(buffer))
  if (text.length === 0) {
    throw faijsError('E_EXPORT_STEP_EMPTY', 'occt produced no STEP text', { hint: 'exportStep 输入没有可导出的实体：确认装配非空且成员含有效 BREP 实体。' })
  }
  return {
    text,
    members,
    warnings,
    meshMembers,
    requestedUnit: options?.unit ?? 'mm',
    ...(options?.schema !== undefined ? { requestedSchema: options.schema } : {}),
  }
}

/**
 * 导出 STEP 文本（与 `cad.import_step` 成对的导出侧）。
 * @group 导出
 * @inputs 1
 * @async false
 * @qual ok
 * @name exportStep
 * @note 薄壳 op：条目构造后一律交库面 `exportModelSync(entries,'step',{unit})` 序列化，
 *       故同一入参下脚本面文本与库面**逐字节一致**（同一真源，不另起写出通道）。
 *       返回**纯文本**（ISO-10303-21），由宿主写入 `.step` / `.stp` 文件——内核不 import
 *       fs。`unit` 只声明单位，坐标换算与声明由库面成对完成（缺省 mm）。
 *       入参可为单件 Shape 或装配 compound（`cad.assembly` / `cad.group` 产物），
 *       compound 逐成员导出并带上成员名与 `memberColors`；空装配显式报
 *       E_EXPORT_STEP_EMPTY，不落空文件。
 *       `allowNonSolid: true` 放行不含 solid/shell/face 的非实体（线框）导出——走
 *       OCCT 几何曲线集通道（GEOMETRIC_CURVE_SET），回环是几何回环而非拓扑回环；
 *       缺省 false 时 0 面输入报 E_EXPORT_STEP_NO_SOLID。
 *       **宿主门**：仅 `'node'`（browser / weapp / 未声明报 E_HOST_UNSUPPORTED）。
 *       With `scriptExportPolicy: 'noop'` on the host (pure render hosts) this op
 *       short-circuits to a no-op: returns undefined, produces no bytes.
 *       引擎通道无门禁：库面按当前引擎分派——smlib → 内核原生通道（unit/fileMeta
 *       不生效），occt → XCAF 装配通道。
 *       **坐标系**：导出坐标系 = 建模坐标系，不自动归一。若导入时用了 `normalize: true`，
 *       导出的几何已平移到原点附近；要还原原始坐标系，用 `shape.meta.metadata['faijs:originalPlacement']`
 *       中的偏移量做反向 `cad.translate`。
 * @returns string STEP（ISO-10303-21）文本。
 * @param shape - 目标几何（单件 Shape 或装配 compound）。type:Shape|CompoundShape required:true
 * @param options.unit - 文件里声明的长度单位，缺省 mm（坐标随之换算）。type:UnitName
 * @param options.schema - STEP schema 版本（`'AP214'` | `'AP242'`），缺省 AP214。
 * @param options.allowNonSolid - 允许没有 solid/shell/face 的非实体（如线框）导出，缺省 false。type:boolean
 * @example
 * const text = cad.exportStep(part0)
 * const asm = cad.exportStep(asm1, { unit: 'inch' })
 */
export function exportStep(shape: Shape | CompoundShape, options?: ExportStepOptions): string | undefined {
  // Fixed gate order: host gate before touching any handle. No engine gate:
  // the channel dispatches per engine on the lib face — smlib -> native kernel
  // channel, occt -> XCAF assembly.
  if (hostGate('exportStep', ['node']) === 'skip') return undefined
  const r = exportStepInternal(shape, options)
  emitExportWarnings(r.warnings, r.meshMembers)
  return r.text
}

/**
 * 导出 STEP 并返回完整导出元信息（文本、字节数、成员名、schema 判定）。
 * @group 导出
 * @inputs 1
 * @async false
 * @qual ok
 * @name exportStepInfo
 * @note 与 `cad.exportStep` 共用同一次序列化，`text` 逐字节一致；宿主门禁
 *       `'skip'` 时返回 `undefined`。仅 `'node'` 宿主开放。
 * @returns 导出元信息对象；宿主 skip 时返回 undefined。
 * @param shape - 目标几何（单件 Shape 或装配 compound）。type:Shape|CompoundShape required:true
 * @param options - 导出选项（同 `exportStep`：unit / schema / quiet / allowNonSolid）。type:object required:false
 * @param options.unit - 文件里声明的长度单位，缺省 mm。type:UnitName required:false
 * @param options.schema - STEP schema 版本（`'AP214'` | `'AP242'`）。type:string required:false
 * @param options.quiet - 是否静默 OCCT 传输横幅，缺省 true。type:boolean required:false
 * @param options.allowNonSolid - 允许没有 solid/shell/face 的非实体（如线框）导出，缺省 false。type:boolean
 * @example
 * const { text, bytes } = cad.exportStepInfo(part0)
 */
export function exportStepInfo(shape: Shape | CompoundShape, options?: ExportStepOptions): ExportStepInfo | undefined {
  if (hostGate('exportStep', ['node']) === 'skip') return undefined
  const r = exportStepInternal(shape, options)
  emitExportWarnings(r.warnings, r.meshMembers)
  return {
    text: r.text,
    bytes: utf8ByteLength(r.text),
    members: r.members,
    ...(r.requestedSchema !== undefined ? { requestedSchema: r.requestedSchema } : {}),
    requestedUnit: r.requestedUnit,
    detectedSchema: detectStepSchema(r.text),
    warnings: r.warnings,
  }
}
