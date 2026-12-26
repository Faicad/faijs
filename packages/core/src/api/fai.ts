/**
 * api fai — 脚本面的 `fai.*` 命名空间：几何构造器、阵列原语与数据表。
 *
 * 为什么是命名空间而不是裸全局：`pt` / `circle` / `data` / `repeated` 这类短名，
 * 用户几乎必然会定义同名变量或函数；裸名注册（即使是"不覆盖已存在"）也会产生
 * 「这次调用到底进了谁的实现」的静默歧义。`fai.` 前缀从**语法上**消除该歧义，而
 * `toDegrees` / `toRadians` 那批裸名是已交付的事实标准，维持现状不动。
 *
 * 静态面：`createRuntime` 把本命名空间注册为 **lib 绑定** `fai`，于是
 * - `metadata-extractor` 的 `namespaces` 含 `fai` → `<ns>.<fn>(...)` 在实参里合法
 *   （`call-ref`，与 `cad.asset()` 同通道）；
 * - `security-scanner` 的命名空间保护覆盖 `fai`；
 * - `cad.foo(...)` 同一条调用链把 `fai.foo(...)` 编成 `await __ns.fai.foo(...)`，
 *   纯函数返回的普通对象经 await 原样透出。
 *
 * 实现本体在 `geometry2d/profile-construct.ts`（纯数据几何，零内核依赖）与
 * `lang/locations.ts`（规则求值）；`fai.data` 是本层唯一碰宿主的函数（读资产）。
 *
 * @module
 */

import { getActiveExecutionContext, getBackends, recordAssetDigest, withExecutionContext } from '../runtime-state'
import type { LibNamespace } from '../runtime-state'
import {
  arcSeg,
  circle,
  locations,
  polar,
  polygonRing,
  pt,
  repeated,
  slotRing,
} from '../geometry2d/profile-construct'
import { FaijsError } from './faijs-error'

/** 资产解析端口（与 `cad.asset` 同一端口，缺省时同一条报错口径）。 */
interface AssetPort {
  resolveByKey(key: string): Promise<{ bytes: ArrayBuffer }>
}

/** 十六进制化。 */
function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * 计算内容哈希（`sha256:<hex>`）。
 *
 * 用 `globalThis.crypto.subtle` 而不是 `node:crypto`：core 要同时跑在 Node 与浏览器，
 * 引 node 内置会把浏览器包打坏。取不到 WebCrypto 时返回 `undefined`（哈希是元数据，
 * 缺了也不许阻断几何生成）。
 *
 * @param bytes - 资产字节。
 * @returns `sha256:<hex>`，环境无 WebCrypto 时 `undefined`。
 */
async function sha256Tag(bytes: ArrayBuffer): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return undefined
  try {
    const digest = await subtle.digest('SHA-256', bytes)
    return `sha256:${toHex(digest)}`
  } catch {
    return undefined
  }
}

/**
 * 读入 JSON 数据资产并解析（`fai.data`）：截面表、参数表这类「本质是数据」的输入。
 *
 * 为什么不返回预构造的截面：那会把资产格式与几何类型绑死（换一种截面表达就得改
 * 资产）。这里只做「key → 裸 JSON」，怎么解释由脚本决定：
 *
 * ```js
 * const secs = fai.data('disc_blade0')          // [{x, y}, …]
 * cad.loft(secs.map((p, i) => profileAt(p, i)))
 * ```
 *
 * 可复现性：读入的内容哈希（`sha256:<hex>`）登记进运行元数据
 * （`ExecutionResult.assetDigests`）。脚本指纹只覆盖源码，资产这一半必须单独留证，
 * 否则"同脚本换了资产"会被判成等价结果。
 *
 * @param key - 资产 key（`--assets` 注入的名字）。
 * @returns 解析后的 JSON 值（数组或对象）。
 * @throws assets 端口缺失 / key 不存在 / JSON 非法时抛错（不静默降级为空数组）。
 */
export async function data(key: string): Promise<unknown> {
  // P1-4：data 是裸 async lib 函数；await 后的资产哈希登记与解码续体必须回到
  // 进入本次调用时的执行上下文（recordAssetDigest 写的是发起方 runtime 的 state）。
  const entryCtx = getActiveExecutionContext()
  const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())
  const assets = getBackends().assets as AssetPort | undefined
  if (!assets) {
    throw new FaijsError("E_FAI_DATA_UNRESOLVED", `[api/fai] data "${key}" cannot be resolved: assets not available`, { hint: '宿主没有配置资产解析器：注入 assets.resolveByKey，或改用内联数据。' })
  }
  const result = await assets.resolveByKey(key)
  const tag = await sha256Tag(result.bytes)
  return inEntryCtx(() => {
    if (tag !== undefined) recordAssetDigest(key, tag)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(result.bytes))
    } catch {
      throw new FaijsError("E_FAI_DATA_NOT_UTF8", `[api/fai] data "${key}" is not valid UTF-8 — fai.data reads JSON text assets only`, { hint: 'fai.data 只读取 UTF-8 文本资产：把二进制资产改为文本/JSON，或改用二进制读取接口。' })
    }
    try {
      return JSON.parse(text) as unknown
    } catch (err) {
      throw new FaijsError("E_FAI_DATA_BAD_JSON", `[api/fai] data "${key}" is not valid JSON: ${(err as Error).message}`, { hint: '资产不是合法 JSON：检查文件内容的引号、逗号与转义。', cause: err })
    }
  })
}

/**
 * 组装 `fai.*` 命名空间（每次 `createRuntime` 一份，函数对象无状态）。
 *
 * @returns 绑定到脚本全局 `fai` 的命名空间对象。
 */
export function createFaiNamespace(): LibNamespace {
  return {
    pt,
    polar,
    arcSeg,
    circle,
    slotRing,
    polygonRing,
    locations,
    repeated,
    data,
  } as unknown as LibNamespace
}