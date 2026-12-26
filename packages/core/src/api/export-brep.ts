/**
 * api exportBrep — BREP 文本导出（平台：occt 专属，普通函数形态）
 *
 * @platform occt — 实现直调 occt 原生 `toBREP(shape)`（occt-wasm 有，L1 契约
 * `brep/engine/primitives.ts` **只有 `fromBREP` 导入侧、没有导出成员**）。
 *
 * 为什么不是 `defineOp`：本 op 返回**纯文本**（非 Shape）。`defineOp` 的 brep 包装
 * （`define-op.ts#wrapBrepOne`）把返回值一律收养为 Shape——字符串会落到
 * `fromHandle` 并抛 `E_BAD_HANDLE: ... got string`（实测）。数据型 op 走普通函数是
 * 本仓既有口径（先例：`api/view/view-projection.ts#projectView` 返回 SVG 字符串）。
 *
 * 引擎身份**不能**靠 dispatchPath 门控（普通函数不走那条路）⇒ 按
 * `api/internal/l3-bridge.ts#assertEngineFor` 的既定做法：函数体第一行断言当前
 * 引擎，触碰内核之前报出与 D11-4 同构的 `E_BREP_UNSUPPORTED`，不补桩、不回退。
 * （与 dispatchPath 的差异：`assertEngineFor` **不含** D11-3 的 `brep_mock` 豁免——
 *  mock 句柄不是 occt 句柄，放行只会拿到错形状，故这里如实拦截。）
 *
 * 宿主门在引擎门之前（`assertHostFor('exportBrep', ['node'])`）：导出命令只在 node
 * 宿主开放，browser / weapp / 未声明宿主先报 `E_HOST_UNSUPPORTED`。理由见
 * `cad-runtime/ports.ts#HostEnv`。
 *
 * §9.5 降级路径（记录在案）：brepkit 的 wasm 面**自带 `toBREP`**
 * （`api/surface/brepkit-wasm-surface.json` 的 `methods` 含 `toBREP`），只是尚未接进
 * L1 契约。一旦契约新增导出成员且两侧适配器同时落地，本函数删掉 `assertEngineFor`
 * 并改走 `getBrepApi()`，该方法即从 C2 转入 C1。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { brepOf } from '../shape'
import { getOcctKernel } from '../occt-kernel/occtKernel'
import { assertEngineFor, hostGate } from './internal/l3-bridge'
import { faijsError } from './faijs-error'

/** `cad.exportBrep` 选项。 */
export interface ExportBrepOptions {
  /** `true` → 返回二进制 BREP（OCCT BinTools，`Uint8Array`）；缺省/`false` → 返回文本 BREP（`string`）。 */
  binary?: boolean
}

/** 校验 `options`：只接受 `{ binary?: boolean }`，未知键与非法类型显式报错。 */
function parseExportBrepOptions(options: unknown): { binary: boolean } {
  if (options === undefined || options === null) return { binary: false }
  if (typeof options !== 'object' || Array.isArray(options)) {
    throw faijsError('E_EXPORT_BREP_BAD_OPTIONS', 'exportBrep: options must be an object like { binary?: boolean }', { hint: 'exportBrep 的 options 必须是对象，例如 { binary: true }。' })
  }
  const rec = options as Record<string, unknown>
  for (const k of Object.keys(rec)) {
    if (k !== 'binary') {
      throw faijsError('E_EXPORT_BREP_BAD_OPTIONS', `exportBrep: unknown option "${k}" (allowed: binary)`, { hint: 'exportBrep 只支持 binary 选项，去掉其他字段。' })
    }
  }
  if (rec.binary !== undefined && typeof rec.binary !== 'boolean') {
    throw faijsError('E_EXPORT_BREP_BAD_OPTIONS', 'exportBrep: options.binary must be a boolean', { hint: 'exportBrep 的 options.binary 必须是布尔值。' })
  }
  return { binary: rec.binary === true }
}

/** BREP 路径：先宿主门 → 引擎门 → 校验选项 → 借出 brep 句柄 → occt 原生文本/二进制导出。 */
function exportBrepNative(shape: Shape, options?: ExportBrepOptions): string | Uint8Array | undefined {
  // Fixed gate order: host gate before engine gate, and before `brepOf(shape)` —
  // on a non-node host the BREP slot is never read and no kernel is touched.
  if (hostGate('exportBrep', ['node']) === 'skip') return undefined
  assertEngineFor('exportBrep', ['occt'])
  const { binary } = parseExportBrepOptions(options)
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) {
    throw faijsError('E_EXPORT_BREP_NO_BREP', 'exportBrep input has no BREP handle (mesh-only shape)', { hint: 'exportBrep 需要 BREP 实体输入。' })
  }
  if (binary) {
    const data = getOcctKernel().toBREPBinary(handle as never) as Uint8Array
    if (!(data instanceof Uint8Array) || data.byteLength === 0) {
      throw faijsError('E_EXPORT_BREP_EMPTY', 'occt toBREPBinary produced no bytes', { hint: 'OCCT 没有产出 BREP 字节：确认输入为有效 BREP 实体且内核初始化正常。' })
    }
    return data
  }
  const text = getOcctKernel().toBREP(handle as never)
  if (typeof text !== 'string' || text.length === 0) {
    throw faijsError('E_EXPORT_BREP_EMPTY', 'occt toBREP produced no text', { hint: 'exportBrep 输入为空：传入有效实体形状。' })
  }
  return text
}

/**
 * 导出 BREP 文本或二进制数据（与 `import_brep` 成对的导出侧）。
 * @group 导出
 * @inputs 1
 * @async false
 * @qual ok
 * @name exportBrep
 * @note 平台 op：仅 occt 引擎（原生 toBREP / toBREPBinary，L1 契约无对应导出成员）。非 occt 引擎
 *       执行前报 E_BREP_UNSUPPORTED；brep_mock 不拦截（引擎身份判定读
 *       `config.brepEngineId`）。缺省返回**纯文本** BREP（`string`），`{ binary: true }`
 *       返回二进制 BREP（`Uint8Array`）；两种形态都能经 `import_brep` 无损回读
 *       （精确 BREP，非 mesh 回填）。
 *       **宿主门**：仅 `'node'` 宿主可执行，且宿主门先于引擎门——browser / weapp /
 *       未声明宿主报 E_HOST_UNSUPPORTED（不读 BREP 槽、不触碰内核）。
 *       With `scriptExportPolicy: 'noop'` on the host (pure render hosts) this op
 *       short-circuits to a no-op: returns undefined, produces no bytes.
 * @returns string | Uint8Array OCCT BREP text (default) or binary bytes (`binary: true`); undefined on a 'noop' host.
 * @param shape - 目标几何（必须带 BREP 槽；mesh-only 输入报 E_EXPORT_BREP_NO_BREP）。type:Shape required:true
 * @param options - 导出选项（可选）。type:ExportBrepOptions required:false
 * @param options.binary - `true` 导出二进制 BREP（`Uint8Array`），缺省/false 导出文本 BREP（`string`）。type:boolean required:false
 * @example
 * const text = cad.exportBrep(part0)
 * @example
 * const bytes = cad.exportBrep(part0, { binary: true })
 */
export function exportBrep(shape: Shape, options?: ExportBrepOptions): string | Uint8Array | undefined {
  return exportBrepNative(shape, options)
}
