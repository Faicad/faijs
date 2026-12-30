/**
 * api evolution — 派生 lineage 公共诊断（`cad.evolution(shape)`）
 *
 * 返回只读的 `ShapeEvolution`（`shape`/`op`/`incoming`/`generated`）；携带运行期 Shape
 * 引用（`shape` 与 `incoming` 元素的 `from`/`to`），不做 JSON 序列化。
 */

import type { Shape } from '../shape/types'
import type { ShapeEvolution } from '../topology/evolution/types'
import { evolutionOf } from '../topology/evolution/resolve'

export type { ShapeEvolution } from '../topology/evolution/types'

/**
 * 查询 Shape 的 lineage 诊断（与库内 `evolutionOf` 同语义）。
 * 非 BREP 抛 E_TOPO_MESH_UNSUPPORTED；无 lineage 记录返回 `op:null, incoming:[], generated` 全 null。
 * @param shape - 要诊断的 BREP Shape。
 * @returns 只读 ShapeEvolution 结构。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name evolution
 * @example
 * const info = cad.evolution(part)
 */
export function evolution(shape: Shape): ShapeEvolution {
  return evolutionOf(shape)
}
