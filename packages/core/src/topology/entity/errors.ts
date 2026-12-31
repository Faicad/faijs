/**
 * topology/entity/errors — 当前态拓扑/实体引用/演化体系的唯一错误码集合。
 *
 * 所有错误统一经 `faijsError`（`FaijsError`）抛出，实例带 `.code` 与 `hint`；
 * `E_VIEW_BRIDGE_RPC_INVALID` 只作为视图桥 RPC 返回对象的 `code` 字段字符串。
 */

import { faijsError, type FaijsError } from '../../api/faijs-error'

/** 本方案拓扑体系的全部结构化错误码。 */
export type TopoErrorCode =
  | 'E_SELECTION_EMPTY'
  | 'E_SELECTION_NOT_UNIQUE'
  | 'E_SELECTION_BAD_INPUT'
  | 'E_SELECTION_OUT_OF_RANGE'
  | 'E_SELECTOR_BAD_INPUT'
  | 'E_SELECTOR_BAD_KIND'
  | 'E_SELECTOR_KERNEL_REQUIRED'
  | 'E_ENTITY_KIND_MISMATCH'
  | 'E_ENTITY_FOREIGN_SHAPE'
  | 'E_ENTITY_AMBIGUOUS_PATH'
  | 'E_ENTITY_DELETED'
  | 'E_ENTITY_SPLIT'
  | 'E_EVOLUTION_UNAVAILABLE'
  | 'E_ENTITY_STALE'
  | 'E_TOPO_MESH_UNSUPPORTED'
  | 'E_TOPO_FACE_MESH_MISMATCH'
  | 'E_VIEW_BRIDGE_RPC_INVALID'

/**
 * 构造带 `.code` 与可选 `hint` 的拓扑错误（message 自动带 `CODE: ` 前缀）。
 *
 * @param code - TopoErrorCode 联合中的错误码。
 * @param detail - 错误描述（不含 code 前缀）。
 * @param hint - 可选恢复建议。
 * @returns 可直接抛出的 FaijsError。
 */
export function topoError(code: TopoErrorCode, detail: string, hint?: string): FaijsError {
  return faijsError(code, detail, hint !== undefined ? { hint } : undefined)
}

/**
 * 抛出带 `.code` 的拓扑错误。
 *
 * @param code - TopoErrorCode 联合中的错误码。
 * @param detail - 错误描述。
 * @param hint - 可选恢复建议。
 * @returns 永不返回（函数签名 never）。
 */
export function throwTopoError(code: TopoErrorCode, detail: string, hint?: string): never {
  throw topoError(code, detail, hint)
}
