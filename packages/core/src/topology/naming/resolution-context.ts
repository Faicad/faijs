/**
 * resolution-context.ts — live resolution context types shared by the durable
 * TopoKey resolver (`resolver.ts`) and the API glue (`api/topo-resolve.ts`).
 *
 * Durable resolution is journal based: a context carries live sub-shape
 * handles (with 1-based ordinals matching `getSubShapes` enumeration order),
 * the optional topology journal, and the owning Shape. Legacy hint/role-table
 * scoring resolution has been removed (Q5=B hard cut).
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import type { TopoJournal } from '../journal/types'
import type { Shape } from '../../shape/types'

/** 单个面候选：枚举序号 + 会话内 hash + 活句柄 / 行快照。 */
export interface FaceCandidateEntry {
  /** 面枚举序号（1 起，TopExp::MapShapes 序；与 FaceRow.id 的 `o1.fN` 同序）。 */
  ordinal: number
  /** 会话内 hash（BREP：subShapeHashes）。 */
  hash?: number
  /** 几何键（`geom-key.ts`；跨内核 / 跨轮的稳定身份）。 */
  geomKey?: string
  /** BREP 现场句柄。 */
  handle?: BrepHandle
  /** 面行快照（可选；供 `faceRowToHint` 等纯数据派生使用）。 */
  row?: Readonly<{
    surfaceType?: string
    normal?: readonly number[]
    center?: readonly number[]
    area?: number
    axis?: { origin?: readonly number[] | null; direction?: readonly number[] | null }
  }>
}

/** 边候选：序号 + hash + 几何键 + 活句柄 + 几何 hint。 */
export interface EdgeCandidateEntry {
  /** 边枚举序号（1 起）。 */
  ordinal: number
  /** 会话内 hash。 */
  hash?: number
  /** 几何键（`geom-key.ts`）。 */
  geomKey?: string
  /** BREP 现场句柄。 */
  handle?: BrepHandle
  /** 边几何 hint（length/midpoint）。 */
  hint?: {
    length?: number
    midpoint?: readonly number[]
  }
}

/** 顶点候选：序号 + hash + 活句柄 + 坐标。 */
export interface VertexCandidateEntry {
  /** 顶点枚举序号（1 起）。 */
  ordinal: number
  /** 会话内 hash。 */
  hash?: number
  /** BREP 现场句柄。 */
  handle?: BrepHandle
  /** 顶点坐标。 */
  position?: readonly number[]
}

/** 解析上下文：候选表 + 拓扑账本 + 所属 Shape + 现场内核。 */
export interface ResolutionContext {
  /** OCCT 内核（mesh 路径可为 null）。 */
  readonly kernel: BrepEngineApi | null
  /** 当前快照的全部面候选（按枚举序，ordinal 1 起）。 */
  readonly faces: readonly FaceCandidateEntry[]
  /** 边候选表（ordinal 1 起 ↔ 数组下标 0 起）。 */
  readonly edges?: readonly EdgeCandidateEntry[]
  /** 顶点候选表（ordinal 1 起 ↔ 数组下标 0 起）。 */
  readonly vertices?: readonly VertexCandidateEntry[]
  /** face ordinal(1 起) → 邻接 face ordinal 列表。 */
  readonly faceAdjacency?: ReadonlyArray<readonly number[]>
  /** face ordinal(1 起) → 邻接 edge ordinal 列表。 */
  readonly faceEdgeAdjacency?: ReadonlyArray<readonly number[]>
  /** edge ordinal(1 起) → 邻接 face ordinal 列表。 */
  readonly edgeFaceAdjacency?: ReadonlyArray<readonly number[]>
  /** face ordinal(1 起) → 邻接 vertex ordinal 列表。 */
  readonly faceVertexAdjacency?: ReadonlyArray<readonly number[]>
  /** Structured topology journal for resolving durable TopoKey inputs. */
  readonly journal?: TopoJournal
  /** Shape object backing this context, used to resolve journal ordinals to live handles. */
  readonly shape?: Shape
}