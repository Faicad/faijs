/**
 * topology/evolution — 演化与保留公开子路径入口。
 */

export type { EvolutionEdge, KindEvolutionMap, ShapeLineage, ShapeEvolution } from './types'
export { lineageOfShape } from './lineage'
export { evolutionOf } from './resolve'
export { EVOLUTION_CAPABILITY, hasEvolutionSupport } from './capability'
