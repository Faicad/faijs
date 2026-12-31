/**
 * 布尔操作数实时身份去重（不构造参数 key、不做几何推断）。
 *
 * 仅在转换热路径（__FAIJS_SKIP_BOOL_JOURNAL）的多工具布尔入口按需调用：
 * 同一 Shape 对象，或两个 Shape 包装器共享同一个 brepOf handle 对象时，
 * 视为重复工具并只保留首次出现。独立构造但参数/几何相同的 Shape 不合并。
 *
 * 放在 src 根层，避免被 package.json 的 "./api/*" 通配 exports 暴露为公共子路径。
 */
import { brepOf } from './shape'
import type { Shape } from './shape/types'

/**
 * 对布尔工具操作数做实时对象身份去重。
 * @param operands - 布尔入口归一化后的全部操作数（首个为基体）。
 * @returns 保留基体与工具首次出现顺序的新数组；操作数不超过 2 时返回浅拷贝。
 */
export function dedupeIdenticalBooleanTools(operands: readonly Shape[]): Shape[] {
  if (operands.length <= 2) return operands.slice()
  const kept: Shape[] = [operands[0]!]
  const seenShapes = new WeakSet<object>()
  const seenHandles = new Set<unknown>()
  for (let i = 1; i < operands.length; i++) {
    const shape = operands[i]!
    if (seenShapes.has(shape)) continue
    seenShapes.add(shape)
    const handle = brepOf(shape)
    if (handle !== null && (typeof handle === 'object' || typeof handle === 'function')) {
      if (seenHandles.has(handle)) continue
      seenHandles.add(handle)
    }
    kept.push(shape)
  }
  return kept
}
