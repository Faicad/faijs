/**
 * faijs-extra load — 加载库函数（统一 load 函数）
 *
 * file 指定资产名（用户上传文件名，不含路径、含后缀），经宿主资产解析器按名解析；
 * 格式由 file 后缀白名单自判（不依赖宿主 format 参数），产物经 fromBrep() 构造器创建。
 *
 * cad 面只认 BREP 可承载的源（STEP/BREP/WIRE 轮廓）。SVG/DXF 按纯 2D 轮廓层读入为
 * XY 平面轮廓面（单岛 face / 多岛 face compound），后续用 `cad.extrude` 或
 * `cad.profile` 统一的拉伸管线；STL / 3MF 这类三角网格源是网格面的资产面，走
 * `@faicad/faijs-mesh` 的 `cad_mesh.load`；mesh 完全不支持拓扑，只有 BREP 面支持拓扑
 * ——`cad_mesh.load` 不构建任何拓扑。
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
  loadBrepAssemblyNative, solidToShapeWithMode, type LoadBrepAssemblyPart,
} from '../../brep/brep-ops'
import { getOcctKernelForEngine } from '../../occt-kernel/occtKernel'
import { OCCT_BREP_ENGINE_ID } from '../../brep/engine/adapters/occt'
import { getActiveBrepEngineId } from '../../brep/engine/registry'
import type { BrepHandle } from '../../brep/engine/types'
import { OpError } from '../../api/internal/result-unwrap'
import { FaijsError } from '../../api/faijs-error'
import { buildProfileShapeWithKernel } from '../../api/profile'
import { readDXF } from '../../dxf/read'
import { dxfDocumentToContours } from '../../dxf/contours'
import { extractSvgContours } from '../../geometry2d/svg-to-curves'
import { loopsToBlueprints } from '../../geometry2d/contours'
import {
  getActiveExecutionContext, getBackends, getDisplayMeshMode, isHandleLikeDisplayMode, BrepUnsupportedError, getCurrentStmt,
  setPendingDetectedUnit, setPendingImportModel, withExecutionContext,
} from '../../runtime-state'
import { UNIT_DIM, type UnitName } from '../../units'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import {
  contentHashHex, finishModelImport, importStepAssemblyModel,
  type ModelImportData, type ModelImportResult,
} from '../../api/internal/step-model-import'
import { handleImportResultToData, importModelViaHandlePort } from '../../api/internal/handle-import'

/**
 * 执行加载操作（统一 load 函数）
 *
 * 按 params.file（资产名）从宿主资产库解析 buffer。
 *
 * 静态分派（现行契约：`cad` 只支持 BREP，不支持 mesh，不存在 mesh 模式）：
 * - STEP/BREP 等 BREP 可承载源 → BREP 路径（loadBrep 异常 = 未预期错误，冒泡上报）
 * - SVG/DXF 矢量二维源 → 纯 2D 轮廓层 → `cad.profile` 同一构面管线，返回 XY 平面轮廓面
 * - STL/3MF 网格源 → 直接报错并指向 `cad_mesh.load`；mesh 不支持拓扑，只有 BREP 支持拓扑
 * - 无 BREP kernel → 调用前抛 BrepUnsupportedError（不静默回退）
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
 *   （读取时折算）；SVG/DXF 保留图纸/路径坐标，不做单位换算。提供 unit 直接报错。网格源的单位折算属 `cad_mesh.load`。type:string
 * @note 格式由 `file` 后缀白名单自判：step/stp/stpz/brep/svg/dxf。宿主不再传 `format`。
 * @note 后缀白名单未命中 → 报错（不猜格式）。
 * @note SVG/DXF 返回 XY 平面上的轮廓面（不自动拉伸、不缩放、不居中）：单岛为 face，多岛为 face 的 compound；继续 `cad.extrude(profile, { length })` 即进入与 `cad.profile` 相同的面化/拉伸/孔洞管线。handle 显示模式宿主暂未提供 SVG/DXF 宿主解析端口，静态报 `E_IMPORT_FORMAT_UNSUPPORTED`（不静默退回 JS 三角化）。
 * @note 本 op 支持实体和非实体几何叶（wire/face/shell/edge/vertex 等）；OCCT 下 nativeFile 与字节 XCAF 两条路径均保留非实体叶，仅完全不含任何几何叶的文件报 `E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY`。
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
    throw new OpError('load', 'E_ARGS_FORM', `[extra/load] unsupported file extension in: ${JSON.stringify(file)} — use one of .step/.stp/.stpz/.brep/.svg/.dxf/.stl/.3mf (the extension is the format; there is no format option)`, { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }

  const { config, kernel: kernels } = getBackends()
  const kernel = kernels.brep as BrepEngineApi | null
  if (fmt === 'stl' || fmt === '3mf') {
    throw new OpError(
      'load',
      'E_ARGS_FORM',
      `[extra/load] ${JSON.stringify(file)}: 三角网格源走网格面——把 cad.load(...) 改成 ` +
      "cad_mesh.load('scan.stl', { unit: 'mm' })；cad.load 只收 STEP/BREP 模型源与 SVG/DXF 二维轮廓（轮廓面后续用 cad.extrude 拉伸）。",
    { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
  if (!kernel) {
    throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: load op needs a BREP kernel to import this source',
      undefined,
      '当前 load 源需要 BREP 内核才能导入：先初始化并注册 BREP 引擎，或改用可读的网格格式加载。',
    )
  }

  if (fmt === 'svg' || fmt === 'dxf') {
    const vectorUnit = buildImportOpts(params.unit)?.unit
    if (vectorUnit) {
      throw new OpError(
        'load',
        'E_ARGS_FORM',
        `[extra/load] ${JSON.stringify(file)}: unit 参数不支持 ${fmt}（SVG/DXF 保留图纸/路径坐标，不做单位换算；拉伸长度用 cad.extrude 的 mm 长度）`,
        { hint: '移除 unit 参数；SVG/DXF 轮廓按文件坐标读入，需要归一尺寸时在轮廓/拉伸参数里缩放。' },
      )
    }
    if (isHandleLikeDisplayMode(getDisplayMeshMode())) {
      throw new OpError(
        'load',
        'E_IMPORT_FORMAT_UNSUPPORTED',
        `[extra/load] ${JSON.stringify(file)}: handle 显示模式暂不支持 SVG/DXF 矢量轮廓导入（宿主未声明专用轮廓解析端口）`,
        { hint: 'handle 模式下请改用 cad.dxfExtrude / cad.svgExtrude，或切到 arrays/none 显示模式后用 cad.load 读取轮廓面再 cad.extrude。' },
      )
    }
    const buffer = (await assets.resolveByKey(file)).bytes
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer))
    return inEntryCtx(() => {
      let blueprints: ReturnType<typeof loopsToBlueprints>
      try {
        if (fmt === 'dxf') {
          const extraction = dxfDocumentToContours(readDXF(text))
          blueprints = loopsToBlueprints(extraction.loops)
        } else {
          blueprints = loopsToBlueprints(extractSvgContours(text).loops)
        }
      } catch (e) {
        if (e instanceof FaijsError) throw e
        const msg = e instanceof Error ? e.message : String(e)
        throw new OpError('load', 'E_LOAD_VECTOR_IMPORT_FAILED', `[extra/load] ${JSON.stringify(file)}: ${msg}`, {
          hint: 'SVG/DXF 读取失败：确认文件是支持的文本格式且包含闭合轮廓路径。',
        })
      }
      if (blueprints.length === 0) {
        throw new OpError('load', 'E_LOAD_VECTOR_NO_CONTOURS', `[extra/load] ${JSON.stringify(file)}: no closed contours found`, {
          hint: 'SVG/DXF 没有闭合轮廓：确认路径/实体闭合，再重试 cad.load。',
        })
      }
      return buildProfileShapeWithKernel({ contours: blueprints, plane: 'XY' }, kernel)
    })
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
        ...(p.kind ? { kind: p.kind } : {}),
        ...(p.solidCount !== undefined ? { solidCount: p.solidCount } : {}),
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

  const mode = getDisplayMeshMode()
  const kernelHandles = getBackends().kernelHandles
  const activeEngineId = getActiveBrepEngineId() ?? config.brepEngineId ?? null
  const isOcct = activeEngineId === OCCT_BREP_ENGINE_ID
  /** Static capability predicate: native XCAF port that can ingest this source kind. */
  const hasNativeXcafPort = (source: AssetSource): boolean => {
    if (!kernelHandles) return false
    const caps = kernelHandles.capabilities
    if (caps.supportsModelSourceImport !== true) return false
    if (caps.xcafAssemblyImport !== true) return false
    if (!kernelHandles.supportedModelFormats.includes('step') && !kernelHandles.supportedModelFormats.includes('stp')) return false
    if (!kernelHandles.supportsBrepEngine(kernel!)) return false
    const kinds = caps.importModelSourceKinds
    if (!kinds || !kinds.includes(source.kind)) return false
    return true
  }

  if (fmt === 'step') {
    // Resolve the source kind statically when the host supports it.
    let source: AssetSource | null = null
    if (typeof assets.resolveModelSource === 'function') {
      source = await assets.resolveModelSource(file)
    }
    if (source?.kind === 'nativeFile') {
      if (!isOcct) {
        throw new OpError('load', 'E_LOAD_SOURCE_UNSUPPORTED',
          `[extra/load] nativeFile source ${JSON.stringify(file)} requires the native OCCT XCAF channel; active engine is ${JSON.stringify(activeEngineId)}`,
          { hint: '本机内核不能读宿主本地路径：保持源为 assetBytes，或切到原生 OCCT 内核。' })
      }
      if (!hasNativeXcafPort(source)) {
        throw new OpError('load', 'E_LOAD_XCAF_CHANNEL_UNAVAILABLE',
          `[extra/load] native OCCT cannot read nativeFile source ${JSON.stringify(file)}: no port with xcafAssemblyImport + importModelSourceKinds["nativeFile"] wrapping the active kernel`,
          { hint: '宿主 kernelHandles 端口需声明 xcafAssemblyImport:true 与 importModelSourceKinds 含 "nativeFile"；不要退到无字节的扁平 importStep。' })
      }
      const imported = await importModelViaHandlePort(kernelHandles!, assets, file, 'load')
      return inEntryCtx(() => finishLoad(handleImportResultToData(kernel!, imported, { mode })))
    }
    // assetBytes (or hosts without resolveModelSource): OCCT → shared XCAF on the active kernel;
    // non-OCCT (smlib) → its own single-solid L1 importStep channel.
    const assetKey = source?.kind === 'assetBytes' ? source.assetKey : file
    const buffer = (await assets.resolveByKey(assetKey)).bytes
    if (isOcct) {
      assertStepNotZipped(buffer, file)
      const model = await inEntryCtx(() => importStepAssemblyModel(kernel!, buffer, { mode }))
      return inEntryCtx(() => registerLoadedModel(model, model.unit))
    }
    const text = new TextDecoder().decode(new Uint8Array(buffer))
    const declared = detectStepUnit(text) ?? 'mm'
    const read = loadBrepAssemblyNative(kernel!, buffer, { mode })
    return inEntryCtx(() => finishLoad({
      parts: read.parts.map((p) => ({ index: p.index, name: p.name, color: p.color, solid: p.solid, mesh: p.shape })),
      unit: declared,
    }))
  }

  // Non-STEP (BREP): handle port only when the runtime really runs in handle mode and the
  // port wraps the active kernel + declares the format; otherwise the byte path below.
  if (
    fmt === 'brep' && isHandleLikeDisplayMode(mode) && kernelHandles &&
    kernelHandles.capabilities.supportsModelSourceImport === true &&
    kernelHandles.supportedModelFormats.includes('brep') &&
    kernelHandles.supportsBrepEngine(kernel)
  ) {
    const imported = await importModelViaHandlePort(kernelHandles, assets, file, 'load', { allowedFormats: ['brep'] })
    return inEntryCtx(() => finishLoad(handleImportResultToData(kernel!, imported, { mode })))
  }

  const buffer = (await assets.resolveByKey(file)).bytes
  assertFileMagic(fmt, buffer, file)
  const hasXcafChannel = activeEngineId === OCCT_BREP_ENGINE_ID
  const text = new TextDecoder().decode(new Uint8Array(buffer))
  const declared = detectStepUnit(text) ?? 'mm'
  if (fmt === 'brep' && hasXcafChannel) {
    // CASCADE BREP 文本：直接走底层 fromBREP 拿 BREP 句柄，再按当前显示模式
    // 建壳（'none'/'handle' 不触发任何 JS 三角化）。禁止 importBrepToMesh
    // （其内部无条件 meshShape，会破坏零网格承诺）。
    const rawKernel = getOcctKernelForEngine(kernel!)
    if (!rawKernel) {
      throw new BrepUnsupportedError(
        'E_BREP_UNSUPPORTED: active OCCT BrepEngineApi is not bound to its raw kernel instance',
        undefined,
        'BREP 字节导入需要与当前 OCCT 引擎绑定的原始内核实例（fromBREP）。',
      )
    }
    const h = rawKernel.fromBREP(text) as unknown as BrepHandle
    return inEntryCtx(() => finishLoad({
      parts: [{
        index: 0,
        name: file,
        color: null,
        solid: h,
        mesh: solidToShapeWithMode(kernel!, h, undefined, undefined, mode),
      }],
      unit: declared,
    }))
  }
  // Native multi-part/entity channel（无 XCAF 的引擎，现行只有 smlib）与 occt 下的其他源。
  // 装配读取（无缓存）：原生通道 `loadBrepAssemblyNative` 无装配层级（引擎能力事实）。
  const hash = await contentHashHex(buffer)
  // key 带引擎 id（见 loadCache 注释）：缓存值持有该内核的 BREP 句柄。
  const cacheKey = hash ? `${activeEngineId ?? '<none>'}:${hash}` : null
  const readBrepParts = async (): Promise<{ parts: LoadBrepAssemblyPart[]; assembly?: ImportAssemblyNode }> =>
    loadBrepAssemblyNative(kernel!, buffer, { mode })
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
 * 历史说明：旧版双链时代曾在此构造 mesh 路径产物（网格实体 + 近似拓扑）；
 * 该路径已退役。现行契约：`cad` 只支持 BREP，mesh 在独立的 `cad_mesh` 命名空间，
 * 且 mesh 完全不支持拓扑，只有 BREP 面支持拓扑（mesh 的 `faceRanges` 只是显示分组）。
 */
/** 文件加载白名单（P8 §4.2/§4.3，与 3d_editor config/file-formats 的 CAD 模型扩展名对齐）：
 * 白名单保留 stl/3mf 仅用于给出「改走 cad_mesh.load」的明确报错；BREP 路径支持 step/stp/stpz/brep；
 * svg/dxf 是纯 2D 轮廓源，读成 XY 平面轮廓面（cad.profile 同一构面管线），不自动拉伸。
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
  svg: 'svg',
  dxf: 'dxf',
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
/** A .stpz / gzip-zip STEP container must be decompressed by the host before import. */
function assertStepNotZipped(buffer: ArrayBuffer, file: string): void {
  if (buffer.byteLength < 4) return
  const b = new Uint8Array(buffer, 0, 4)
  const isZip = b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07)
  if (isZip) {
    throw new OpError(
      'load',
      'E_LOAD_STPZ_NOT_DECOMPRESSED',
      `[extra/load] file ${JSON.stringify(file)} is a ZIP/.stpz container, not STEP text — faijs never unzips implicitly`,
      { hint: '宿主需先把 .stpz 解压为 .step 并以 STEP 字节（format:"step"）交给导入通道。' })
  }
}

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
