/**
 * topology/entity/types — 实体引用与选择器规格核心类型。
 *
 * `EntityRef` 绑定一份不可变的 Shape 快照（对象身份即快照身份），
 * `ordinal` 为该 Shape 0 基 `kernel.getSubShapes(brepOf(shape), kind)` 下标。
 * 运行期类型不序列化、不跨 worker 传递；跨 worker 纯数据用 `EntityLocatorDTO`。
 */

import type { Shape } from '../../shape/types'

/** 可选择/可引用的拓扑实体种类。 */
export type EntityKind = 'face' | 'edge' | 'vertex'

/** 运行时实体引用：绑定一份不可变 Shape 快照。 */
export interface EntityRef {
  /** 所属 Shape 快照（对象身份即快照身份）。 */
  readonly shape: Shape
  /** 实体种类。 */
  readonly kind: EntityKind
  /** 0 基子形状枚举下标。 */
  readonly ordinal: number
}

/** 跨 worker 纯 DTO（不是 EntityRef；禁止持久化）。 */
export interface EntityLocatorDTO {
  /** 零件键（宿主零件名）。 */
  readonly partKey: string
  /** 实体种类。 */
  readonly kind: EntityKind
  /** 0 基 ordinal。 */
  readonly ordinal: number
}

/** 可持久化的当前态选择器描述（JSON 安全）。 */
export interface SelectorSpec {
  /** 目标实体种类。 */
  readonly kind: EntityKind
  /** 选择器表达式字符串（`''` 表示该 kind 全部实体）。 */
  readonly selector: string
}
