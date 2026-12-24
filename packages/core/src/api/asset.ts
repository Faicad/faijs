/**
 * api asset — `cad.asset(key)` 库函数（A7 消灭后 asset 走 CallRefIR）
 *
 *
 * 嵌套调用 `cad.asset('cfg')` 返回 UTF-8 字符串（SVG 等文本资产）。
 */

import { getBackends } from '../runtime-state'
import { faijsError } from './faijs-error'
import { assertString } from './assert'

/**
 * 查询资产 key 内容为 UTF-8 字符串（SVG 等文本资产）。嵌套调用，供 text/svg 类 op 作资产引用。
 * @group 查询
 * @inputs 0
 * @async true
 * @qual ok
 * @name asset
 * @returns Promise<string> 资产内容字符串（UTF-8 解码）。`cad.asset('cfg')` 返回 SVG 等文本资产，可作 svgExtrude 的 svg 参数。
 * @param key - 资产 key。type:string required:true
 * @example
 * const svg = cad.asset('logo_cfg')
 */
export async function asset(key: string): Promise<string> {
  assertString(key, 'key')
  const assets = getBackends().assets as { resolveByKey(key: string): Promise<{ bytes: ArrayBuffer }> } | undefined
  if (!assets) {
    throw faijsError('E_ASSET_UNAVAILABLE', `asset "${key}" cannot be resolved: assets not available`, {
      hint: 'configure host assets before calling cad.asset(key)',
    })
  }
  const result = await (assets.resolveByKey(key))
  return new TextDecoder('utf-8').decode(new Uint8Array(result.bytes))
}
