/**
 * faijs-extra load — 加载库函数（统一 load 函数）
 *
 * file 指定资产名（用户上传文件名，不含路径、含后缀），经宿主资产解析器按名解析；
 * 格式由 file 后缀白名单自判（不依赖宿主 format 参数），isCadFormat 静态判定 brep/mesh，
 * 产物经 solid()/fromBrep() 构造器创建。
 *
 * @platform occt — 本文件 import `occt-kernel/occtKernel`（BREP 路径的 XCAF /
 * `importBrepToMesh` 平台面）。mesh 路径（STL/3MF）不依赖平台模块；本 op 无
 * `engines` 声明（不按 op 整体做引擎门，运行时按引擎能力静态分派，见下方注释）。
 */

import type { Shape } from '../../shape/types'
import type { CompoundShape } from '../../shape'
import type { ImportModel, ImportAssemblyNode } from '../../mesh/import-model'
import { importFile, detectStepUnit } from '../../mesh/io'
import { isCadFormat } from '../../brep/brep-chain'
import {
  loadBrepAssembly, loadBrepAssemblyNative, solidToShape, type LoadBrepAssemblyPart,
} from '../../brep/brep-ops'
import { weldToleranceFor } from '../../brep/mesh-solid'
import { importBrepToMesh } from '../../occt-kernel/occtKernel'
import { reconstructSolidFromMesh } from '../../occt-kernel/meshReconstruct'
import { parseStl } from '../../mesh/stl-loader'
import { OCCT_BREP_ENGINE_ID } from '../../brep/engine/adapters/occt'
import type { BrepHandle } from '../../brep/engine/types'
import { OpError } from '../../api/internal/result-unwrap'
import {
  getBackends, BrepUnsupportedError, getCurrentStmt,
  setPendingDetectedUnit, setPendingImportModel,
  setPendingMeshSolid, setPendingMeshTopology,
} from '../../runtime-state'
import { solid, compound, fromBrep, fromMeshSolid } from '../../shape'
import { UNIT_DIM, type UnitName } from '../../units'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import { runtimeLineage } from '../../topology/naming/lineage'
import { asStmtId, type PartName } from '../../identity'
import { HASH_UPPER_BOUND } from '../../brep/face-evolution'
// 只取**类型**：后端实现的运行时依赖（内核、拓扑构建器）留在 core，不进扩展库。
import type { MeshSolidBackend } from '../../brep/mesh-solid'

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
 * @returns Shape 加载的几何，永远是 part 的第一条语句，后面可接特征链。
 * @param params.file - 资产文件名（用户上传名，不含路径、含后缀，如 'vise.3mf'）；内容按名从宿主资产库取。type:string
 * @param params.unit - **强制设置模型的源单位**：仅对无内部单位声明的 mesh 格式
 *   （STL/3MF）有效——提供即覆盖/忽略模型内部记录的单位（3MF `<model unit>`），
 *   按指定单位折算坐标；只有调用方确实知道单位时才提供（用户手写脚本）。未提供
 *   时：STL faijs 启发式（guessStlUnit）、3MF 文件声明。**STEP/BREP 不支持**——
 *   走 OCCT 链、单位由文件内部声明决定（读取时折算），提供 unit 直接报错。type:string
 * @note 格式由 `file` 后缀白名单自判：stl/3mf → mesh 路径；step/stp/stpz/brep → BREP 路径。宿主不再传 `format`。
 * @note 后缀白名单未命中 → 报错（不猜格式）；3MF 后缀会做 zip 魔数 sanity（后缀与内容明显不符时报错）。
 * @note 本 op 要求导入物含实体（历史契约）。非实体（wire/face/shell）的导入是平台 `cad.import_brep` 的一等能力，不由本 op 承担。
 * @deprecated **`../3d_editor` 消费面**（原 `@deprecated` 措辞已于 2026-09-22 校正）：该 op 为编辑器应用的「文件导入 Feature」提供——`file` 读的是应用侧资产库（按用户上传文件名注册），产物语句位置与命名都是画布语义。不属 faijs 平台面，但**不是废弃项**——它服务真实负载。**变更其 API 形态必须同步更新 `../3d_editor`**。2026-10-06 起多零件文件不再单零件收敛——全量以 compound + `ExecutionResult.importModels` 返回；宿主按 `importModel.parts` 身份批量建 part。
 * @example
 * const p = cad.load({ file: 'box.stl' })
 * const p = cad.load({ file: 'box.3mf' })
 * const p = cad.load({ file: 'model.step' })
 */
export async function load(params: Record<string, unknown>): Promise<Shape | CompoundShape> {
  const assets = getBackends().assets as {
    resolveByKey(key: string): Promise<{ bytes: ArrayBuffer }>
  } | undefined
  if (!assets) {
    throw new OpError('load', 'E_OP_FAILED', '[extra/load] assets is required for load op')
  }

  // P8：参数面收敛为 file（资产名，不含路径、含后缀）。key/path/url/format 三键已删除。
  const file = params.file
  if (typeof file !== 'string' || file === '') {
    throw new OpError('load', 'E_ARGS_FORM', '[extra/load] load op requires a non-empty file (asset file name, no path)')
  }
  if (file.includes('/') || file.includes('\\')) {
    throw new OpError('load', 'E_ARGS_FORM', `[extra/load] file must not contain path separators: ${JSON.stringify(file)}`)
  }

  // 格式自判：file 后缀白名单 → 归一化格式；未命中即报错（不猜格式）。
  const fmt = formatFromFile(file)
  if (!fmt) {
    throw new OpError('load', 'E_ARGS_FORM', `[extra/load] unsupported file extension in: ${JSON.stringify(file)} — use one of .step/.stp/.brep/.stl/.3mf/.svg/.dxf (the extension is the format; there is no format option)`)
  }

  const buffer = (await assets.resolveByKey(file)).bytes
  assertFileMagic(fmt, buffer, file)

  // 静态判定路径：mesh 模式 / 无 kernel / 非 CAD 源 → mesh 路径；否则 BREP 路径
  // STL 特例（2026-10-17）：brepkit/occt 的 L1 面都有 importStl——STL 可以在内核里
  // 直接构造成**真 BREP 实体**（带面-边邻接），而不是走 importIndexedMesh→weld 的
  // 网格路径。网格路径的产物在 brepkit 下无任何特征操作能力（边无邻接面、钻孔/分割
  // 无实现）；BREP 路径则圆角可选边、钻孔/分割走内核布尔，全链可用。**3MF 仍走 mesh
  // 路径**（内核无 import3mf，三角网格只能 importIndexedMesh）。
  const { config, kernel: kernels } = getBackends()
  const kernel = kernels.brep as BrepEngineApi | null
  const useBrep =
    config.mode !== 'mesh' && !!kernel &&
    (isCadFormat({ format: fmt }, true) || fmt === 'stl')

  // brep 模式且将走 mesh-only 路径 → 调用前抛错，不静默回退
  if (!useBrep && config.mode === 'brep') {
    throw new BrepUnsupportedError('E_BREP_UNSUPPORTED: load op has no BREP implementation for this source')
  }

  // mesh 路径：importFile 返回 { shape, parts, unit, importModel? } — unit 是文件
  // 源单位（必然有值；faijs 单一真源；元数据；坐标已是基准值）。opts.unit 强制
  // 设置源单位（mesh 格式：STL 直接折算；3MF 覆盖 `<model unit>` 声明）；未提供
  // 时 STL 走 guessStlUnit 猜测、3MF 走文件声明。P0（方案 §5.4）：多零件 mesh
  // （多 object 3MF）不再折叠——全量 parts 以 compound 返回 + importModel 登记；
  // 单零件保持现状（buildMeshPart）。
  if (!useBrep) {
    const opts = buildImportOpts(params.unit)
    const { shape, parts, unit, importModel } = await importFile(buffer, fmt, opts)
    registerDetectedUnit(unit)
    if (importModel) registerImportModel(importModel)
    if (parts.length > 1) {
      // 多零件：compound 全量返回（children 序 = parts.index = importModel.parts.index）。
      // 多零件的网格实体/近似拓扑登记属 P2（宿主按 compound.children 建 part 时处理）。
      return compound(parts)
    }
    return buildMeshPart(shape, file)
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
  // STL/3MF（mesh 路径，importFile）支持 opts.unit 强制折算（坐标可直接缩放）。
  const forcedUnit = buildImportOpts(params.unit)?.unit
  if (forcedUnit) {
    throw new OpError(
      'load',
      'E_ARGS_FORM',
      `[extra/load] ${JSON.stringify(file)}: unit 参数不支持 ${fmt}（STEP/BREP 走 OCCT 链，` +
      '单位由文件内部声明决定、读取时折算，OCCT 不支持强制设置单位）；' +
      '请去掉 unit 参数，unit 仅支持无内部单位声明的 mesh 格式（STL/3MF）。',
    )
  }
  const text = new TextDecoder().decode(new Uint8Array(buffer))
  const declared = detectStepUnit(text) ?? 'mm'
  const hash = await contentHash(buffer)
  // key 带引擎 id（见 loadCache 注释）：缓存值持有该内核的 BREP 句柄。
  const cacheKey = hash ? `${config.brepEngineId ?? '<none>'}:${hash}` : null
  // 装配读取通道（**静态**按引擎分派，无运行时回退）：
  // - XCAF（`STEPCAFControl_Reader`）是 occt 内核的装配读取器 → 装配树 + 零件名/颜色；
  // - 其余引擎（brepkit）没有 XCAF → 走 L1 契约面的原生通道
  //   `loadBrepAssemblyNative`（importStep/fromBREP + getSubShapes 枚举实体）。
  //   代价是零件身份只有 `imported:<i>`、无装配层级——引擎能力事实，非降级回退。
  const hasXcafChannel = config.brepEngineId === OCCT_BREP_ENGINE_ID
  /** 装配读取（无缓存）：XCAF 通道产装配层级，原生通道无层级（引擎能力事实）。 */
  const readBrepParts = async (): Promise<{
    parts: LoadBrepAssemblyPart[]
    assembly?: ImportAssemblyNode
  }> => {
    if (!hasXcafChannel) return loadBrepAssemblyNative(kernel!, buffer)
    const r = await loadBrepAssembly(kernel!, buffer)
    return { parts: r.parts, ...(r.assembly ? { assembly: r.assembly } : {}) }
  }
  let brepParts: LoadBrepAssemblyPart[]
  let assembly: ImportAssemblyNode | undefined
  if (fmt === 'stl') {
    // STL 原生 BREP 通道：kernel.importStl → 单实体（无装配层级；成员名 imported:0）。
    // 与 loadBrepAssemblyNative 同一 L1 契约面；STL 无内部单位声明 → 默认 mm
    // （detectStepUnit 对 STL 文本必然返回 null，registerDetectedUnit 落到 'mm'）。
    //
    // importStl 的实体**逐面独立、边不共享**——直接用它，edge naming 没有邻接面
    // （圆角选不了边）。缝合方式按内核分派（mesh 后端与 brep 引擎**同内核**才可用
    // 其私有 weld 原语，句柄域必须一致）：
    //   · brepkit（weapp）：importStl → weld（缝共享边）→ unify（合并共面）——与
    //     mesh 路径 normalizeMeshSolid 同一规范化管线；
    //   · occt（web）：网格 → OCCT 愈合管线 reconstructSolidFromMesh（importStl →
    //     fixShape → healSolid → unifySameDomain，见 occt-kernel/meshReconstruct.ts）——
    //     brepkit 的 weld 吃 brepkit 句柄，不能处理 occt 句柄。
    const meshBackend = getBackends().kernel.meshSolid as MeshSolidBackend | undefined
    const canWeld = meshBackend !== undefined && meshBackend.kernel === kernel
    let solid: BrepHandle
    if (canWeld) {
      const imported = kernel!.importStl(buffer)
      const faces = kernel!.getSubShapes(imported, 'face')
      solid = meshBackend!.ops.weld(faces, weldToleranceFor(kernel!, imported))
      meshBackend!.ops.unify(solid)
      kernel!.release(imported)
    } else if (config.brepEngineId === 'smlib') {
      // smlib：内核级 importStl 桥（SmApiImportStlEx，wasm 0.45.6+ 内置）。
      // 桥内做顶点焊接（容差由调用方传）→ 产物为水密 B-rep、带面-边邻接
      // （edge naming 可选边），无需再走 weld/unify——smlib 无 meshSolid
      // 后端（weapp 只支持 brep），且 reconstructSolidFromMesh（occt 愈合
      // 管线）对 STL 逐三角平面面的 heal 守卫会误判（2026-10-27 实测）。
      solid = kernel!.importStl(buffer)
    } else {
      const parsed = parseStl(buffer)
      solid = reconstructSolidFromMesh(kernel!, parsed.positions, parsed.indices)
    }
    brepParts = [{ index: 0, name: file, shape: solidToShape(kernel!, solid), solid, color: null }]
  } else if (fmt === 'brep' && hasXcafChannel) {
    // CASCADE BREP 文本（单 solid，无装配树）：XCAF（STEPCAFControl_Reader）
    // 读不了 BREP 语法——occt 下唯一读取实现是 kernel.fromBREP（importBrepToMesh）。
    // 非 occt 引擎走下方 `loadBrepAssemblyNative`（同一 kernel.fromBREP，走契约面）。
    // 产物与 STEP 单零件同构（fromBrep + solid 句柄，句柄归 brepChain 管理）。
    const imported = await importBrepToMesh(text)
    const handle = imported.shapeHandle as unknown as BrepHandle
    brepParts = [{ index: 0, name: file, shape: solidToShape(kernel!, handle), solid: handle, color: null }]
  } else if (cacheKey) {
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
  // BREP 路径的源单位：文件声明（文本探测，无声明 → 'mm'，与 OCCT 约定一致）。
  // unit 必然有值（faijs 单一真源），registerDetectedUnit 总是登记。
  registerDetectedUnit(declared)
  const importModel: ImportModel = {
    format: fmt === 'brep' ? 'brep' : 'step',
    unit: declared,
    parts: brepParts.map((p) => ({
      index: p.index,
      name: p.name,
      ...(p.color ? { color: p.color } : {}),
    })),
    ...(assembly ? { assembly } : {}),
  }
  registerImportModel(importModel)
  if (brepParts.length === 1) {
    const p = brepParts[0]
    return buildBrepPart(kernel, p, getCurrentStmt()?.outputs[0])
  }
  // 多零件：每个 child 带自己的 BREP solid（宿主经 brepOf(child) 读取）+
  // 逐成员 roleTable；终端合并表按同一 StmtId 落 statement 键 + part 键。
  const stmtId = String(getCurrentStmt()?.id ?? '')
  const mergedRoles = new Map<string, number[]>()
  const children = brepParts.map((p, idx) => {
    const memberRoles = buildImportedRoles(kernel, p.solid, idx)
    for (const [role, hashes] of memberRoles) mergedRoles.set(role, hashes)
    return fromBrep(p.shape, {
      solid: p.solid,
      roleTable: new Map([[stmtId, memberRoles]]),
    })
  })
  const out = compound(children)
  if (stmtId) {
    const part = getCurrentStmt()?.outputs[0]
    // load 是裸 async 函数（不经 defineOp 包装），part 键 roleTable 不会由
    // 包装层登记（import-step.ts GOTCHA 注释）——必须手动落 part 键，否则
    // 下游 edgeRef/chamfer 报 "input shape has no role table (nameless shape)"。
    runtimeLineage.recordOutput(asStmtId(stmtId), new Map([[stmtId, mergedRoles]]), undefined, part)
  }
  return out
}

/**
 * 单零件 BREP 链根：fromBrep + roleTable，statement 键与 part 键同时登记。
 *
 * 与 `import-step.ts:74-80` 同构（方案 2026-09-18 §5.1：链根建 roleTable——
 * 导入文件的面没有语义名，按枚举序命名 `imported:<i>`，同一文件重复导入
 * 枚举序稳定，role 名跨次导入保持一致）。与 import_step 的差异：load 是裸
 * async 函数（不经 defineOp），part 键 roleTable（outputTablesByPart）不会
 * 由包装层登记，必须在此手动 `runtimeLineage.recordOutput(..., part)` 落
 * part 键——否则 `buildNamingInput` 的 roleTableCache 为空、`edgeRef` 的
 * `tableOfPart` 为空，STEP 导入件所有边 faces===null（倒角/圆角被禁用）。
 */
function buildBrepPart(
  kernel: BrepEngineApi,
  p: LoadBrepAssemblyPart,
  part: PartName | undefined,
): Shape {
  const stmtId = String(getCurrentStmt()?.id ?? '')
  const roles = buildImportedRoles(kernel, p.solid)
  // recordOutput 的 roleTable 形参外层键是 string（宽松 map），不声明成
  // RoleTable（外层键 StmtId）——避免空 stmt 时 '' 键触发类型不符。
  const table = new Map<string, Map<string, number[]>>([[stmtId, roles]])
  const shape = fromBrep(p.shape, { solid: p.solid, roleTable: table })
  if (stmtId) {
    runtimeLineage.recordOutput(asStmtId(stmtId), table, p.solid, part)
  }
  return shape
}

/**
 * 导入面按枚举序命名（E3 / H12，与 import-step.ts 同构）。
 *
 * - 单零件：`imported:<i>`（i = 内核面枚举序，0 起）；
 * - 多零件 compound 成员：`imported:<memberIdx>:<i>`——同一 StmtId 下
 *   逐成员 role 键唯一（方案 2026-09-18 §7.5 的 origin 撞名红线 / 评审
 *   P0-2）：几何相同的成员（如装配中两个同型件）面 hash 会相同，若都用
 *   裸 `imported:<i>` 会在合并表的 `roleOfOrdinal` 里撞名。
 */
function buildImportedRoles(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  memberIdx?: number,
): Map<string, number[]> {
  const hashes = kernel.subShapeHashes(solid, 'face', HASH_UPPER_BOUND)
  const prefix = memberIdx === undefined ? '' : `${memberIdx}:`
  const roles = new Map<string, number[]>()
  for (let i = 0; i < hashes.length; i++) {
    roles.set(`imported:${prefix}${i}`, [hashes[i]!])
  }
  return roles
}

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
function buildMeshPart(shape: Shape, file: string): Shape {
  const backend = getBackends().kernel.meshSolid as MeshSolidBackend | undefined
  if (!backend) return solid(shape)

  const part = getCurrentStmt()?.outputs[0]
  let result: ReturnType<MeshSolidBackend['normalize']>
  try {
    result = backend.normalize({ positions: shape.positions, indices: shape.indices })
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new OpError(
      'load',
      'E_MESH_SOLID_UNWELDABLE',
      `E_MESH_SOLID_UNWELDABLE: [extra/load] ${JSON.stringify(file)} could not be normalized into a mesh solid` +
      `${part ? ` (part "${part}")` : ''}: ${reason}`,
      { cause: err },
    )
  }

  // 句柄 + 近似拓扑登记：load op 拿不到 CadRuntime 实例，故走 pending 通道
  // （与 detectedUnit / multiPartCount 同模式），引擎在语句执行后收编。
  if (part) {
    setPendingMeshSolid(part, result.solid)
    setPendingMeshTopology(part, backend.buildTopologyData(result))
  }
  return fromMeshSolid(
    { positions: result.mesh.positions, indices: result.mesh.indices },
    { meshSolid: result.solid },
  )
}

/**
 * 文件级解析缓存（P2，2026-10-06）：按文件内容 SHA-256 缓存解析产物。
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
 * 缓存持有解析产物（compound 的 BREP solid 句柄等），与 statementCache 同生命周期
 * （runtime 级；worker 重建时模块重载自然清空）。缓存只是优化：digest 计算失败时
 * 跳过缓存（功能等价，不静默降级语义）。
 */
const loadCache = new Map<string, { parts: LoadBrepAssemblyPart[]; assembly?: ImportAssemblyNode }>()

async function contentHash(buffer: ArrayBuffer): Promise<string | null> {
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer)
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return null // 无 WebCrypto（罕见环境）：跳过缓存，功能等价
  }
}

/**
 * 文件加载白名单（P8 §4.2/§4.3，与 3d_editor config/file-formats 的 CAD 模型扩展名对齐）：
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
    )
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
    throw new OpError('load', 'E_ARGS_FORM', `[extra/load] unknown or non-length unit: ${JSON.stringify(unitParam)} — use a length unit name such as "mm", "cm", "m", "inch"`)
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
