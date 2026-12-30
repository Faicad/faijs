/**
 * topology/evolution/capability — `(op, engineId, kind)` 演化能力声明表。
 *
 * 口径：OCCT 逐 `(op, kind)` 实测填写；带输入边的 `vertex` 恒为 false（原生无顶点通道）；
 * `brepkit`/`smlib` 带输入演化保守标 false（不用 hash 集合差近似）。
 * 0 输入构造/导入 op 的 `generated` 全量枚举不依赖本表。
 */

import type { EntityKind } from '../entity/types'

/** 单个 op 在指定引擎上的 kind → 是否支持映射。 */
function entry(occtFaceEdge: boolean): Record<EntityKind, boolean> {
  return { face: occtFaceEdge, edge: occtFaceEdge, vertex: false }
}

/** 构造一组引擎对该 op 的声明（occt 部分 true，brepkit/smlib 全 false）。 */
function opCaps(occtFaceEdge: boolean): Readonly<Record<string, Readonly<Record<EntityKind, boolean>>>> {
  return {
    occt: entry(occtFaceEdge),
    brepkit: entry(false),
    smlib: entry(false),
  }
}

/** op → engineId → kind → 是否具备可用演化通道。 */
export const EVOLUTION_CAPABILITY: Readonly<Record<string, Readonly<Record<string, Readonly<Record<EntityKind, boolean>>>>>> = {
  fillet: opCaps(true),
  chamfer: opCaps(true),
  union: opCaps(true),
  subtract: opCaps(true),
  intersect: opCaps(true),
  shell: opCaps(true),
  translate: opCaps(true),
  rotate: opCaps(true),
  scale: opCaps(true),
  mirror: opCaps(true),
}

/**
 * 查询指定 `(op, engineId, kind)` 是否声明支持带输入演化；未列出的组合一律 false。
 * @param op - 操作名称。
 * @param engineId - BREP 引擎 id（如 'occt'、'brepkit'）。
 * @param kind - 实体种类。
 * @returns 该组合是否声明支持演化映射。
 */
export function hasEvolutionSupport(op: string, engineId: string, kind: EntityKind): boolean {
  return EVOLUTION_CAPABILITY[op]?.[engineId]?.[kind] ?? false
}
