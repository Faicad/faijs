/**
 * faijs-extra load — 加载库函数（统一 load 函数）
 *
 * file 指定资产名（用户上传文件名，不含路径、含后缀），经宿主资产解析器按名解析；
 * 格式由 file 后缀白名单自判（不依赖宿主 format 参数），产物经 fromBrep() 构造器创建。
 *
 * cad 面只认 BREP 可承载的源（STEP/BREP/SVG/DXF）。STL / 3MF 这类三角网格源是
 * 网格面的资产面，走 `@faicad/faijs-mesh` 的 `cad_mesh.load`——那里有 weld/unify
 * 与近似拓扑的完整管线，cad.load 不代劳。
 *
 * @platform occt — 本文件 import `occt-kernel/occtKernel`（XCAF / `importBrepToMesh`
 * 平台面）。本 op 无 `kernel` 声明（运行时按引擎能力静态分派，见下方注释）。
 */

import type { Shape } from '../../shape/types'
import type { AssetSource } from '../../cad-runtime/kernel-mesh-handles'
import type { CompoundShape } from '../../shape'
import type { ImportModel, ImportAssemblyNode } from '../../shape/import-model'
import { detectStepUnit } from '../../brep/step/step-unit'
import { } from '../../brep/brep-chain'
import {
  loadBrepAssemblyNative, solidToShape, type LoadBrepAssemblyPart,
} from '../../brep/brep-ops'
import { importBrepToMesh } from '../../occt-kernel/occtKernel'
import { OCCT_BREP_ENGINE_ID } from '../../brep/engine/adapters/occt'
import type { BrepHandle } from '../../brep/engine/types'
import { OpError } from '../../api/internal/result-unwrap'
import {
  getActiveExecutionContext, getBackends, BrepUnsupportedError, getCurrentStmt,
  setPendingDetectedUnit, setPendingImportModel, withExecutionContext,
} from '../../runtime-state'
import { UNIT_DIM, type UnitName } from '../../units'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import {
  contentHashHex, finishModelImport, importStepAssemblyModel,
  type ModelImportData, type ModelImportResult,
} from '../../api/internal/step-model-import'

/**
 * 执行加载操作（统一 load 函数）
 *
 * 按 params.file（资产名）从宿主资产库解析 buffer。
 *
 * 静态分派：
 * - CAD 源 + kernel + 非 mesh 模式 → BREP 路径（loadBrep 异常 = 未预期错误，冒泡上报）
 * - 非 CAD 源 / 无 kernel / mesh 模式 → mesh 路径
 * - brep 模式且将走 mesh 路径 → 调用前抛 BrepUnsupportedError（不静默回退）
 */
/**
 * 加载几何资产。`file` 指定资产名（用户上传文件名，不含路径、含后缀），内容经宿主资产解析器按名解析，**引用而非拷贝**。
 * @group 创建
 * @inputs 0
 * @async true
 * @qual ok
 * @name load
 * @note 语言正常化后 loadFile/loadUrl/loadByKey 别名已删除（A4），统一为 `load` 一个函数。
 * @returns Shape 加载的几何，永远是 part 的第一条语句，后面可接特征链。单零件返回 Shape，多零件返回 CompoundShape。
 * @note STEP 在非 handle 的 OCCT 宿主上转发到与 `cad.import_step({ assembly: true })` 同一实现（XCAF 装配导入 + 共享解析缓存 + 成员身份/颜色/roleTable）；单零件返回单 Shape，多零件返回 CompoundShape。
 * @note handle 模式宿主（注入 `HostPorts.kernelHandles`）走静态分支 `assets.resolveModelSource` → `kernelHandles.importModel`，不转发 `import_step`；其 `parts+assembly+unit` 结果与 XCAF 通道收敛到同一统一契约与同一建壳器，叶子 name/color 落 `child.meta.name` / `child.appearance.color`。
 * @param params.file - 资产文件名（用户上传名，不含路径、含后缀，如 'vise.3mf'）；内容按名从宿主资产库取。type:string
 * @param params.unit - **不支持**：STEP/BREP 走 OCCT 链、单位由文件内部声明决定
 *   （读取时折算）；提供 unit 直接报错。网格源的单位折算属 `cad_mesh.load`。type:string
 * @note 格式由 `file` 后缀白名单自判：step/stp/stpz/brep/svg/dxf。宿主不再传 `format`。
 * @note 后缀白名单未命中 → 报错（不猜格式）。
 * @note 本 op 要求导入物含实体（历史契约）。非实体（wire/face/shell）的导入是平台 `cad.import_brep` 的一等能力，不由本 op 承担。
 * @note **保留（不废弃）**：`../3d_editor` 的「文件导入 Feature」，按宿主资产库文件名解析（用户上传名，不含路径），多零件返回 compound 并注册 `ExecutionResult.importModels` 供宿主批量建 part，语句位置/命名属画布语义。平台几何导入用 `cad.import_step({ path })` / `cad.import_brep({ asset })`（不注册 `importModels`）。**变更其 API 形态必须同步更新 `../3d_editor`**。
 * @example
 * const p = cad.load({ file: 'box.step' })
 * const p = cad.load({ file: 'model.step' })
 */
export async function load(params: Record<string, unknown>): Promise<Shape | CompoundShape> {
  // P1-4：load 是裸 async op，await 后的续体没有 ALS 级上下文；先捕获进入时的
  // 执行上下文，await 后回到它执行 finishLoad（getCurrentStmt/pending 元数据/
  // runtimeLineage 才能落在发起本次加载的 runtime，而非最近一次进入的 runtime）。
  const entryCtx = getActiveExecutionContext()
  const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())
  const assets = getBackends().assets as {
    resolveByKey(key: string): Promise<{ bytes: ArrayBuffer }>
    resolveModelSource?(key: string): Promise<AssetSource>
  } | undefined
  if (!assets) {
    throw new OpError('load', 'E_OP_FAILED', '[extra/load] assets is required for load op', { hint: '操作未成功：先确认输入几何有效（cad.isValid）且参数在可行范围内；必要时拆分步骤或简化几何。' })
  }

  // P8：参数面收敛为 file（资产名，不含路径、含后缀）。key/path/url/format 三键已删除。
  const file = params.file
  if (typeof file !== 'string' || file === '') {
    throw new OpError('load', 'E_ARGS_FORM', '[extra/load] load op requires a non-empty file (asset file name, no path)', { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
  if (file.includes('/') || file.includes('\\')) {
    throw new OpError('load', 'E_ARGS_FORM', `[extra/load] file must not contain path separators: ${JSON.stringify(file)}`, { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }

  // 格式自判：file 后缀白名单 → 归一化格式；未命中即报错（不猜格式）。
  const fmt = formatFromFile(file)
  if (!fmt) {
    throw new OpError('load', 'E_ARGS_FORM', `[extra/load] unsupported file extension in: ${JSON.stringify(file)} — use one of .step/.stp/.brep/.stl/.3mf/.svg/.dxf (the extension is the format; there is no format option)`, { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }

  const { config, kernel: kernels } = getBackends()
  const kernel = kernels.brep as BrepEngineApi | null
  if (fmt === 'stl' || fmt === '3mf') {
    throw new OpError(
      'load',
      'E_ARGS_FORM',
      `[extra/load] ${JSON.stringify(file)}: 三角网格源走网格面——把 cad.load(...) 改成 ` +
      "cad_mesh.load('scan.stl', { unit: 'mm' })；cad.load 只收 STEP/BREP/SVG/DXF 这四类 BREP 可承载的源。",
    { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
  if (!kernel) {
    throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: load op needs a BREP kernel to import this source',
      undefined,
      '当前 load 源需要 BREP 内核才能导入：先初始化并注册 BREP 引擎，或改用可读的网格格式加载。',
    )
  }

  // BREP 路径（直接执行，不包 try-catch！异常 = 未预期错误，冒泡上报）
  // P2：brepChain（meshShapeCache）归引擎侧，loadBrepAssembly 不传。
  // P0（方案 §5.3）：多 solid 文件经 XCAF 装配树全量导入——多零件返回 compound
  // （children 序 = parts.index），单零件返回单一 Shape（行为与现状一致）。
  // **不再接收/使用 partIndex**（取件点唯一，宿主不再拆）。
  // 单位（unit-system §5.2）：STEP/.brep 走 OCCT 链——OCCT 读取时按文件内部
  // 单位声明折算（XCAF / fromBREP 均如此），**不支持用户强制设置单位**。因此
  // BREP 路径**拒绝 params.unit**：用户显式提供 unit → 明确报错（不缩放、不
  // workaround——缩放+重三角化会改变几何精度语义，且与文件声明矛盾）。
  const forcedUnit = buildImportOpts(params.unit)?.unit
  if (forcedUnit) {
    throw new OpError(
      'load',
      'E_ARGS_FORM',
      `[extra/load] ${JSON.stringify(file)}: unit 参数不支持 ${fmt}（STEP/BREP 走 OCCT 链，` +
      '单位由文件内部声明决定、读取时折算，OCCT 不支持强制设置单位）；' +
      '请去掉 unit 参数（cad.load 没有可折算单位的网格源）。',
    { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
  const registerLoadedModel = (result: ModelImportResult, unit: UnitName): Shape | CompoundShape => {
    registerDetectedUnit(unit)
    const importModel: ImportModel = {
      format: fmt === 'brep' ? 'brep' : 'step',
      unit,
      parts: result.parts.map((p) => ({
        index: p.index,
        name: p.name,
        ...(p.color ? { color: p.color } : {}),
      })),
      ...(result.assembly ? { assembly: result.assembly } : {}),
    }
    registerImportModel(importModel)
    return result.shape
  }
  /** Build the script-visible shape from a unified model-import part list (shared shell builder). */
  const finishLoad = (data: ModelImportData): Shape | CompoundShape => {
    const result = finishModelImport(kernel!, data)
    return registerLoadedModel(result, data.unit)
  }

  // Handle-mode model source import (static port presence check, never a runtime fallback):
  // no resolveByKey byte copy, no TextDecoder, no JS unit/hash scan, no cross-runtime loadCache
  // holding arena shape handles. Shape handles belong to runtime solidCache via fromBrep.
  const kernelHandles = getBackends().kernelHandles
  if (kernelHandles) {
    if (kernelHandles.capabilities.supportsModelSourceImport !== true) {
      throw new OpError('load', 'E_OP_FAILED', '[extra/load] HostPorts.kernelHandles is provided with supportsModelSourceImport=false; handle-mode cad.load requires model source import support', { hint: '操作未成功：先确认输入几何有效（cad.isValid）且参数在可行范围内；必要时拆分步骤或简化几何。' })
    }
    if (typeof assets.resolveModelSource !== 'function') {
      throw new OpError('load', 'E_OP_FAILED', '[extra/load] HostPorts.kernelHandles requires assets.resolveModelSource; host asset port is not upgraded for handle-mode import', { hint: '操作未成功：先确认输入几何有效（cad.isValid）且参数在可行范围内；必要时拆分步骤或简化几何。' })
    }
    const resolved = await assets.resolveModelSource(file)
    const result = await kernelHandles.importModel(resolved)
    if (!result.parts || result.parts.length === 0) {
      throw new OpError('load', 'E_LOAD_BREP_ASSEMBLY_NO_SOLID', '[extra/load] imported model contains no solid leaf parts', { hint: '导入的装配文件不含实体零件：确认 STEP 中包含可用 solid。' })
    }
    const handleParts: ModelImportData['parts'] = result.parts.map((p, idx) => {
      const shape: Shape = { positions: HANDLE_EMPTY_POSITIONS, indices: HANDLE_EMPTY_INDICES }
      return {
        index: idx,
        name: p.name || `imported:${idx}`,
        color: p.color ?? null,
        mesh: shape,
        solid: p.shape.id as BrepHandle,
      }
    })
    return inEntryCtx(() => finishLoad({
      parts: handleParts,
      ...(result.assembly ? { assembly: result.assembly } : {}),
      unit: (result.unit || 'mm') as UnitName,
    }))
  }

  // Legacy byte path: STEP on OCCT hosts forwards to the same implementation as
  // `cad.import_step({ assembly: true })` (XCAF scan + shared cache + shell builder).
  const buffer = (await assets.resolveByKey(file)).bytes
  assertFileMagic(fmt, buffer, file)
  const hasXcafChannel = config.brepEngineId === OCCT_BREP_ENGINE_ID
  if (fmt === 'step' && hasXcafChannel) {
    const model = await inEntryCtx(() => importStepAssemblyModel(kernel!, buffer))
    return inEntryCtx(() => registerLoadedModel(model, model.unit))
  }
  const text = new TextDecoder().decode(new Uint8Array(buffer))
  const declared = detectStepUnit(text) ?? 'mm'
  if (fmt === 'brep' && hasXcafChannel) {
    // CASCADE BREP 文本（单 solid，无装配树）：XCAF（STEPCAFControl_Reader）
    // 读不了 BREP 语法——occt 下唯一读取实现是 kernel.fromBREP（importBrepToMesh）。
    // 非 occt 引擎走下方 `loadBrepAssemblyNative`（同一 kernel.fromBREP，走契约面）。
    // 产物与 STEP 单零件同构（fromBrep + solid 句柄，句柄归 brepChain 管理）。
    const imported = await (importBrepToMesh(text))
    const handle = imported.shapeHandle as unknown as BrepHandle
    return inEntryCtx(() => finishLoad({
      parts: [{ index: 0, name: file, color: null, solid: handle, mesh: solidToShape(kernel!, handle) }],
      unit: declared,
    }))
  }
  // Native multi-part/entity channel（无 XCAF 的引擎，如 brepkit）与 occt 下的其他源。
  // 装配读取（无缓存）：原生通道 `loadBrepAssemblyNative` 无装配层级（引擎能力事实）。
  const hash = await contentHashHex(buffer)
  // key 带引擎 id（见 loadCache 注释）：缓存值持有该内核的 BREP 句柄。
  const cacheKey = hash ? `${config.brepEngineId ?? '<none>'}:${hash}` : null
  const readBrepParts = async (): Promise<{ parts: LoadBrepAssemblyPart[]; assembly?: ImportAssemblyNode }> =>
    loadBrepAssemblyNative(kernel!, buffer)
  let brepParts: LoadBrepAssemblyPart[]
  let assembly: ImportAssemblyNode | undefined
  if (cacheKey) {
    const cached = loadCache.get(cacheKey)
    if (cached) {
      brepParts = cached.parts
      assembly = cached.assembly
    } else {
      const r = await readBrepParts()
      brepParts = r.parts
      assembly = r.assembly
      loadCache.set(cacheKey, { parts: brepParts, assembly })
    }
  } else {
    const r = await readBrepParts()
    brepParts = r.parts
    assembly = r.assembly
  }
  return inEntryCtx(() => finishLoad({
    parts: brepParts.map((p) => ({ index: p.index, name: p.name, color: p.color, solid: p.solid, mesh: p.shape })),
    ...(assembly ? { assembly } : {}),
    unit: declared,
  }))
}

const HANDLE_EMPTY_POSITIONS = new Float32Array(0)
const HANDLE_EMPTY_INDICES = new Uint32Array(0)

/**
 * 文件级解析缓存（P2，2026-10-06）：按文件内容 SHA-256 缓存**原生通道**解析产物
 * （无 XCAF 的引擎与 CASCADE BREP 等非 STEP-XCAF 路径；STEP 的 XCAF 缓存已迁到
 * `api/internal/step-model-import.ts`，与 `cad.import_step({ assembly: true })` 共用）。
 *
 * 背景：execute 全量重放时同一文件会被反复解析（e2e 重放序列 3 次 execute × 2 条
 * load 语句 = 6 次 XCAF 解析）。occt-wasm 在 Web Worker 环境下每次 XCAF 解析都会
 * 累积 OCCT 资源，约第 6 次解析后 BOP（common/cut）整体挂死（node 环境不复现，
 * 内存充足）。缓存命中后同一文件全量重放只解析一次，既根治 worker BOP 挂死，
 * 也消除重复解析/三角化的成本。
 *
 * 缓存 key = **引擎 id + 内容 SHA-256**（不按文件名——同名文件内容可不同，内容指纹
 * 才可靠）。带上引擎 id 是因为缓存值持有**该内核的** BREP 句柄：换引擎（或换内核
 * 版本）后旧句柄对新内核无效，仅按内容指纹做 key 会把 A 引擎的句柄交给 B 引擎。
 * 缓存只是优化：digest 计算失败时跳过缓存（功能等价，不静默降级语义）。
 */
const loadCache = new Map<string, { parts: LoadBrepAssemblyPart[]; assembly?: ImportAssemblyNode }>()

/**
 * mesh 路径产物构造：装了网格后端则产出**网格实体 + 近似拓扑**，否则退回裸网格。
 *
 * 两条分支的边界（方案 2026-10-01 §3.3）：
 * - **未装配网格后端**（`kernel.meshSolid` 缺失）→ `solid(shape)`。这是宿主的装配
 *   事实（如小程序构建不装 brepkit），不是静默降级：该 part 本来就没有网格内核可用。
 * - **装配了但规范化失败**（开放/非流形/自交网格）→ **抛错**，绝不退化成"无拓扑的
 *   裸网格"——那会让所有下游 mesh op 失去选择能力，属于"报错好于掩盖"。
 *
 * 显示 mesh 用**网格实体的三角化**而不是原始 STL 顶点数组：规则 1（拓扑 faceRuns
 * 所索引的三角形必须就是用户看到的三角形）。用原始 STL 数组 + 实体重新三角化会让
 * 两者三角形数/序错位，faceRuns 直接失效。
 *
 * @param shape - the parsed mesh payload (base-unit coordinates).
 * @param file - the source file name (error messages).
 * @returns the constructed shape (mesh solid when a backend is assembled).
 */
/** 文件加载白名单（P8 §4.2/§4.3，与 3d_editor config/file-formats 的 CAD 模型扩展名对齐）：
 * mesh 路径 stl/3mf；BREP 路径 step/stp/stpz/brep。
 * iges/igs 刻意不在白名单——occt-wasm 未链接 TKDEIGES（brep-chain CAD_FORMATS 注释），
 * 走 BREP 路径必然失败；报「不支持的扩展名」比报内核错误更清晰。宿主 iges 现状路径保留。
 * 返回归一化格式：stp/stpz → 'step'，其余原样；白名单未命中返回 undefined。
 */
const LOAD_EXTENSION_WHITELIST: Record<string, string> = {
  stl: 'stl',
  '3mf': '3mf',
  step: 'step',
  stp: 'step',
  stpz: 'step',
  brep: 'brep',
}

function formatFromFile(file: string): string | undefined {
  const ext = file.split('.').pop()?.toLowerCase() ?? ''
  return LOAD_EXTENSION_WHITELIST[ext]
}

/**
 * 魔数 sanity（P8 §4.3）：后缀定格式后用文件头校验，后缀与内容明显不符时报错。
 * 仅 3MF 做显式魔数（zip 头 PK\x03\x04 / PK\x05\x06，可靠且歧义小）；
 * STL（文本/二进制歧义）、STEP/IGES/BREP（文本格式）不做魔数，由各解析器内部消歧/报错——
 * 遵循「解析外部数据必须宽容」红线：只有可靠判据才拒绝，不误伤正常文件。
 */
function assertFileMagic(fmt: string, buffer: ArrayBuffer, file: string): void {
  if (fmt !== '3mf') return
  const bytes = new Uint8Array(buffer.slice(0, 4))
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)
  if (!isZip) {
    throw new OpError(
      'load',
      'E_ARGS_FORM',
      `[extra/load] file ${JSON.stringify(file)} has .3mf extension but content is not a 3MF archive — ` +
        'check that the file really is a 3MF (a zip container starting with "PK") and rename it if the extension is wrong',
    { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
}

/**
 * params.unit（UnitName 字符串，固化在脚本行里）→ importFile 的 opts.unit。
 * 契约（unit-system §5.2）：提供即**强制设置模型的源单位**——只对无内部单位
 * 声明、坐标可直接折算的 mesh 格式（STL/3MF）有效；STEP/BREP 走 OCCT 链
 * （单位由文件内部声明决定），unit 参数由 load op 在 BREP 路径**明确报错**，
 * 不在此处拦截（保持 importFile 对 mesh 格式的单一职责）。非法/非长度单位
 * 直接报错。
 */
function buildImportOpts(unitParam: unknown): { unit: UnitName } | undefined {
  if (typeof unitParam !== 'string' || unitParam === '') return undefined
  if (UNIT_DIM[unitParam as UnitName] !== 'length') {
    throw new OpError('load', 'E_ARGS_FORM', `[extra/load] unknown or non-length unit: ${JSON.stringify(unitParam)} — use a length unit name such as "mm", "cm", "m", "inch"`, { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
  return { unit: unitParam as UnitName }
}

/** Register the file's source unit for the current statement's output part. */
function registerDetectedUnit(unit: UnitName): void {
  const stmt = getCurrentStmt()
  const part = stmt?.outputs[0]
  if (part) setPendingDetectedUnit(part, unit)
}

/**
 * Register the current statement's output part's import model (P0，方案
 * 2026-10-06-step-3mf-multipart-import-plan.md §5.5): the structure data
 * (parts identity table + STEP assembly + Bambu views) of a `cad.load`.
 * 单/多零件均登记（单零件 parts 长度 1）。引擎在语句执行后收编进
 * ExecutionResult.importModels，宿主据此批量建 part，不再自行解析文件。
 */
function registerImportModel(model: ImportModel): void {
  const stmt = getCurrentStmt()
  const part = stmt?.outputs[0]
  if (part) setPendingImportModel(part, model)
}
