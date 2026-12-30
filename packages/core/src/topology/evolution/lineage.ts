/**
 * topology/evolution/lineage — 以输出 Shape 为 key 的 WeakMap 派生记录表。
 *
 * 不建模块级 `Map<Shape, ...>` 强引用表；后代 Shape 不可达时 entry value 沿 `from`
 * 持有的祖先引用随之一起可被 GC 回收。lineage 不序列化、不跨执行/worker 传递。
 */

import type { Shape } from '../../shape/types'
import type { ShapeLineage } from './types'

const lineages = new WeakMap<object, ShapeLineage>()

/**
 * 记录一个输出 Shape 的 lineage（供 defineOp finalize 与内部测试调用）。
 * @param shape - 输出 Shape 对象（WeakMap 键）。
 * @param lineage - 该输出 Shape 的派生记录。
 * @returns 无返回值。
 */
export function recordLineage(shape: Shape, lineage: ShapeLineage): void {
  lineages.set(shape as object, lineage)
}

/**
 * 读取 Shape 自身 lineage；无记录返回 undefined。
 * @param shape - 查询的 Shape。
 * @returns ShapeLineage 或 undefined。
 */
export function lineageOfShape(shape: Shape): ShapeLineage | undefined {
  if (shape === null || typeof shape !== 'object') return undefined
  return lineages.get(shape as object)
}
