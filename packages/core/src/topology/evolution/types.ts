/**
 * topology/evolution/types — 保留/演化层数据模型（ShapeLineage / EvolutionEdge / ShapeEvolution）。
 */

import type { Shape } from '../../shape/types'
import type { EntityKind } from '../entity/types'

/** 按输入局部 ordinal 的演化映射。 */
export type KindEvolutionMap =
  | { readonly status: 'available'; readonly byInput: ReadonlyMap<number, readonly number[]> }
  | { readonly status: 'unavailable' }

/** 一条输入 Shape → 输出 Shape 的派生边。 */
export interface EvolutionEdge {
  /** 输入 Shape 快照对象。 */
  readonly from: Shape
  /** 本条边对应的输出 Shape 快照对象。 */
  readonly to: Shape
  /** 产出该步的 op 名称。 */
  readonly op: string
  /** 该输入在内核 tracked input 表中的序号。 */
  readonly inputIndex: number
  /** 各实体种类的输入 ordinal → 输出 ordinal 映射。 */
  readonly kindMaps: Readonly<Record<EntityKind, KindEvolutionMap>>
}

/** 挂在输出 Shape 上的派生记录（不序列化，随 WeakMap entry 回收）。 */
export interface ShapeLineage {
  /** 产出本 Shape 的 op 名称；外部直接构造的 Shape 为 null。 */
  readonly op: string | null
  /** 本 Shape 由哪些输入 Shape 经该步 op 派生而来。 */
  readonly incoming: readonly EvolutionEdge[]
  /** 各 kind 的新生 ordinal 集合（null = 不可知）。 */
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}

/** `cad.evolution(shape)` 返回的只读诊断结构。 */
export interface ShapeEvolution {
  /** 被诊断的 Shape。 */
  readonly shape: Shape
  /** 产出该 Shape 的 op 名称（无 lineage 记录为 null）。 */
  readonly op: string | null
  /** 入边列表（无记录时 []）。 */
  readonly incoming: readonly EvolutionEdge[]
  /** 新生集合（无记录或不可知为 null）。 */
  readonly generated: Readonly<Record<EntityKind, readonly number[] | null>>
}
