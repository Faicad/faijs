/**
 * api evolution — 面演化公共查询（`cad.evolution(shape)`）
 *
 * 返回生成该形状时的面级演化快照（JSON 安全、无会话 hash）。
 */

import type { Shape } from '../shape/types'
import { evolutionOf, evolutionImages, type ShapeEvolution } from '../topology/evolution-query'

export { evolutionImages }
export type { EvolutionImagesQuery } from '../topology/evolution-query'

export type {
  CapsEvolution,
  EdgeSubShapeEvolution,
  EvolutionRecord,
  EvolutionRef,
  ShapeEvolution,
  SpineGeneratedFaces,
  SubShapeEvolutionItem,
  SubShapeKind,
  SubShapeSource,
  SubShapeTarget,
} from '../topology/evolution-query'

/**
 * 查询形状的面演化记录（纯数据，可 JSON 序列化）。
 * @param shape - 本执行内由 op 产出的 Shape。
 * @returns ShapeEvolution 报告；无记录时 coverage 为 'none'。
 */
export function evolution(shape: Shape): ShapeEvolution {
  return evolutionOf(shape)
}