/**
 * api import_brep — 平台 BREP 资产导入 op（H11 / 方案 §4.1）
 *
 *
 * 与编辑器 `cad.load`（`api/load.ts`）的区别见方案 §4.5：
 * - `cad.load` 是 ../3d_editor 的「文件导入 Feature」（key/path/url 三键分流、
 *   语句位置约定、partIndex 画布语义），且历史契约要求实体。
 * - `cad.import_brep` 是 faijs **平台**几何 op：单一 asset 引用（容器资产名，
 *   去扩展名），语义是「把冻结的 BREP 载体装成持 OCCT 句柄的 Shape」。
 *
 * 非实体（wire/face/shell）一等公民（C6）：不要求实体，始终 allowNonSolid。
 * 需要实体的操作（布尔、up-to 目标面）在使用点报错（V-C8）。
 *
 * BREP 专属：`.brp` 无 mesh 解析器；mesh / 无内核模式抛 E_BREP_UNSUPPORTED。
 */

import type { Shape } from '../shape/types'
import { getActiveExecutionContext, getBackends, getDisplayMeshMode, BrepUnsupportedError, getCurrentStmt, reportRuntimeNotice, withExecutionContext } from '../runtime-state'
import { OpError } from './internal/result-unwrap'
import { loadBrep, loadBrepBinary } from '../brep/brep-ops'
import { fromBrep } from '../shape'
import { getBrepApi } from '../brep/handle-bridge'
import { finishModelImport } from './internal/step-model-import'
import { setUntrackedJournal } from '../topology/journal/shape-journal'
import { handleImportResultToData, importModelViaHandlePort } from './internal/handle-import'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'

import type { BrepEngineApi } from '../brep/engine/primitives'

/**
 * 裸实现：契约层测试直调（不经 defineOp 的 dispatch 拦截）。
 *
 * @param params - op 参数对象；`asset` 为容器资产名（去扩展名）。
 * @returns 持 OCCT 句柄的几何（非实体亦可）。
 */
export async function importBrepImpl(params: Record<string, unknown>): Promise<Shape> {
  // P1-4：await 后的续体回到进入本 op 时的执行上下文（getBackends / getCurrentStmt /
  // fromBrep / reportRuntimeNotice 必须落在发起本次导入的 runtime）。
  const entryCtx = getActiveExecutionContext()
  const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())

  const hasAsset = params.asset !== undefined
  const hasText = params.text !== undefined
  const hasData = params.data !== undefined
  const kindCount = Number(hasAsset) + Number(hasText) + Number(hasData)
  if (kindCount === 0) {
    throw new OpError('import_brep', 'E_ARGS', '[api/import_brep] one of asset / text / data is required', {
      hint: 'import_brep 需要提供 asset、text 或 data 三者之一（互斥）。',
    })
  }
  if (kindCount > 1) {
    throw new OpError('import_brep', 'E_ARGS', '[api/import_brep] asset / text / data are mutually exclusive', {
      hint: 'import_brep 的 asset、text、data 三种来源只能选一个。',
    })
  }

  // Validate the argument for the selected source kind before touching backends.
  let assetName: string | undefined
  let text: string | undefined
  let data: Uint8Array | undefined
  if (hasAsset) {
    if (typeof params.asset !== 'string' || params.asset.length === 0) {
      throw new OpError('import_brep', 'E_ARGS', '[api/import_brep] asset name (string) is required', {
        hint: 'import_brep.asset 必须是非空的容器资产名字符串（去扩展名）。',
      })
    }
    assetName = params.asset
  } else if (hasText) {
    if (typeof params.text !== 'string' || params.text.length === 0) {
      throw new OpError('import_brep', 'E_ARGS', '[api/import_brep] text (non-empty string) is required', {
        hint: 'import_brep.text 必须是非空的 BREP/STEP 文本字符串。',
      })
    }
    text = params.text
  } else {
    if (!(params.data instanceof Uint8Array)) {
      throw new OpError('import_brep', 'E_ARGS', '[api/import_brep] data (Uint8Array) is required', {
        hint: 'import_brep.data 必须是 Uint8Array 二进制 BREP 数据。',
      })
    }
    data = params.data
  }

  // Handle display mode: route through the same kernelHandles.importModel port (asset only;
  // inline text/data has no host model source → explicit unsupported error, no fallback).
  const handlePort = inEntryCtx(() => getBackends().kernelHandles)
  if (handlePort) {
    if (assetName === undefined) {
      throw new OpError('import_brep', 'E_IMPORT_FORMAT_UNSUPPORTED',
        '[api/import_brep] handle display mode only supports asset-backed import; inline text/data has no host model source',
        { hint: 'handle 模式请传 { asset }（走宿主 resolveModelSource + kernelHandles.importModel）；内联 text/data 仅 arrays 模式支持。' })
    }
    const assetsH = inEntryCtx(() => getBackends().assets)
    const mode = inEntryCtx(() => getDisplayMeshMode())
    const imported = await importModelViaHandlePort(handlePort, assetsH as Parameters<typeof importModelViaHandlePort>[1], assetName, 'import_brep', { allowedFormats: ['brep'] })
    return inEntryCtx(() => {
      const kernel = getBrepApi()
      return finishModelImport(kernel, handleImportResultToData(kernel, imported, { mode })).shape as Shape
    })
  }

  // Only the container-asset source needs the host assets backend; inline text /
  // binary data go straight to the kernel.
  let buffer: ArrayBuffer | undefined
  if (assetName !== undefined) {
    const assets = inEntryCtx(() => getBackends().assets as {
      resolveByKey?(key: string): Promise<{ bytes: ArrayBuffer }>
    } | undefined)
    if (!assets || !assets.resolveByKey) {
      throw new OpError('import_brep', 'E_OP_FAILED', '[api/import_brep] assets backend is required', {
        hint: '当前宿主没有提供资产解析器（assets.resolveByKey），无法按 asset 名导入；改用内联 text/data，或在宿主注入资产后端。',
      })
    }
    // Await the host resolver outside the context, then restore the entry context
    // for every backend/kernel call in the continuation.
    buffer = (await assets.resolveByKey(assetName)).bytes
  }

  return inEntryCtx(() => {
    const { kernel: kernels } = getBackends()
    const kernel = kernels.brep as BrepEngineApi | null
    if (!kernel) {
      throw new BrepUnsupportedError(
        'E_BREP_UNSUPPORTED: import_brep requires an OCCT kernel (.brp assets have no mesh parser)',
        undefined,
        'import_brep 的二进制 .brp 资产需要 OCCT 内核：确认已加载 OCCT BREP 引擎，或改用 STEP 导入/网格加载。',
      )
    }

    // C6：非实体一等公民——始终允许导入 wire/face/shell（allowNonSolid=true）。
    let loaded: ReturnType<typeof loadBrep>
    if (buffer !== undefined) {
      loaded = loadBrep(kernel, buffer, { allowNonSolid: true, multiSolid: 'all' })
    } else if (text !== undefined) {
      loaded = loadBrep(kernel, new TextEncoder().encode(text).buffer as ArrayBuffer, {
        allowNonSolid: true,
        multiSolid: 'all',
      })
    } else {
      loaded = loadBrepBinary(kernel, data!, { allowNonSolid: true, multiSolid: 'all' })
    }
    const { solid: solidHandle, shape, multiSolidCount } = loaded
    if (multiSolidCount !== undefined && multiSolidCount > 1) {
      reportRuntimeNotice(
        `[faijs] import_brep: imported ${multiSolidCount} solids as one compound (no longer truncated to the first solid)`,
        { code: 'W_IMPORT_MULTI_SOLID', severity: 'info', op: 'import_brep', details: { solidCount: multiSolidCount } },
      )
    }
    // E3（H12）：链根建 roleTable（与 primitives.ts 同源机制）——冻结资产是
    // 无名形状，没有这张表下游 edgeRef/faceRef 无法解析（nameless-shape 缺陷）。
    // Phase 1.6：origin 用导入语句的 StmtId——同一资产导入两次是两条语句，
    // 各自产出的面天然分属不同 origin（旧实现用资产名，两次导入撞 origin）。
    // 3.8: imported:<i> — imported faces have no semantic names (arbitrary geometry),
    // named by enumeration order in the imported file (stable across re-import of same file).
    const stmtId = String(getCurrentStmt()?.id ?? '')
    const hashes = kernel.subShapeHashes(solidHandle, 'face', 2147483647)
    const roles = new Map<string, number[]>()
    for (let i = 0; i < hashes.length; i++) {
      roles.set(`imported:${i}`, [hashes[i]!])
    }
    const out = fromBrep(shape, {
      solid: solidHandle,
      roleTable: new Map([[stmtId, roles]]),
    })
    setUntrackedJournal(out)
    return out
  })
}

/**
 * 平台 BREP 导入：从容器资产、文本或二进制字节装成持 OCCT 句柄的 Shape。
 *
 * 三种来源**三选一**（互斥）：
 * - `{ asset }`：资产名（去扩展名，沿用 `FsAssetResolver` 的 `key = basename(file)` 规则），
 *   由宿主资产解析器按 key 解析（与 `cad.load` 同套解析器）；
 * - `{ text }`：内联文本 BREP（`cad.exportBrep` 缺省产物或 STEP 文本）；
 * - `{ data }`：内联二进制 BREP（`cad.exportBrep(shape, { binary: true })` 产物）。
 *
 * `text` / `data` 不经过宿主资产解析器：可直接接 `cad.exportBrep` 的返回值做往返。
 *
 * @group 创建
 * @inputs 0
 * @async true
 * @qual ok
 * @name import_brep
 * @param params.asset - 容器资产名（去扩展名）。与 `text` / `data` 互斥。type:string required:false
 * @param params.text - 内联文本 BREP（`cad.exportBrep` 缺省产物）。与 `asset` / `data` 互斥。type:string required:false
 * @param params.data - 内联二进制 BREP（`cad.exportBrep(shape, { binary: true })` 产物）。与 `asset` / `text` 互斥。type:Uint8Array required:false
 * @returns Promise<Shape> 持 OCCT 句柄的几何（非实体亦可）。
 * @example
 * const a = cad.import_brep({ asset: 'Array001.Shape' })
 * @example
 * const b = cad.import_brep({ text: cad.exportBrep(part0) })
 * @example
 * const c = cad.import_brep({ data: cad.exportBrep(part0, { binary: true }) })
 * @note 非实体一等（C6）：wire/face/shell 一律可导入，本 op 不设 `allowNonSolid` 一类开关。需要实体的 op（布尔、up-to 目标面）在**使用点**报错，而不是在导入点拒绝。
 * @note 这是**平台**资产导入 op。编辑器 `cad.load` 是 `../3d_editor` 的「文件导入 Feature」（key/path/url 三键分流 + 画布语句位置语义），平台侧不要复用它（C7）。
 * @note GOTCHA（2026-09-30）：必须经 defineOp 包装进入 cad 命名空间，不能是裸 async 函数。part 键 roleTable（outputTablesByPart）只在 define-op.ts 包装层的 brep 分支登记（shape.ts attachBrep 只落语句键表，因为 fromBrep 时刻 shape 还没被 executor 命名）。裸函数产物没有 part 键表 → 下游 place 的 inputRoleTable（tableOfPart）拿到 undefined → place 产物 roleTable 断流 → edgeRef 报 "input shape has no role table (nameless shape)"（fcstd 语料 43 例，如 ISO4032_Hex_Nut_M10 的 chamfer(Pocket001__place)）。
 */
export const import_brep = defineOp({
  name: 'import_brep',
  brep: importBrepImpl,
  kernel: 'occt',
  // `imported:0` 是 <i> 采样值（同 extrude 的 `wall:0`）：实际产出 imported:0..n-1，
  // 与上面 roleTable 的 `imported:${i}` 逐字对齐。不能写成 semantic 'imported'——
  // 它是结构 kind，出现在串首会被 parseRoleName 读成结构而非语义名（见 role-name.ts RESERVED_KEYWORDS）。
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'imported', index: 0 }] } } as Provenance,

  paramDims: {},
})
