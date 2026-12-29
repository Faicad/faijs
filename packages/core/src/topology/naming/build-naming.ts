/**
 * build-naming.ts — ExecutionResult.naming 生成（§3.7）
 *
 * 从「part 的源行 + topoJournal」生成命名行，供宿主 O(1) 反查。
 * 数组下标 ↔ 0 基 ordinal；命名行只携带 { topoKey, hint }。
 * 拓扑身份只在 BREP 面的 TopoJournal 中；mesh/primitive 来源只填 hint。
 */

import type { PartName } from '../../identity'
import type { Shape } from '../../shape/types'
import type { FaceNaming, EdgeNaming, PartNaming, VertexHint } from './types'
import { faceRowToHint, edgeRowToHint } from './geom-hint'
import type { TopoJournal } from '../journal/types'
import { topoKeyForOrdinal } from '../journal/naming-events'

/** 面的源行数据（FaceRow 子集，够生成 hint）。axis 为宿主注入的轴快照（装配轴约束用）。 */
export interface NamingFaceRow {
  readonly surfaceType?: string
  readonly normal?: readonly number[] | null
  readonly center?: readonly number[] | null
  readonly area?: number
  readonly axis?: { readonly origin?: readonly number[] | null; readonly direction?: readonly number[] | null } | null
}

/** 边的源行数据（EdgeRow 子集）。axis 为直边/圆边的轴快照（装配轴约束用）。 */
export interface NamingEdgeRow {
  readonly length?: number
  readonly center?: readonly number[] | null
  readonly axis?: { readonly origin?: readonly number[] | null; readonly direction?: readonly number[] | null } | null
}

/** 点的源行数据（VertexRow 子集）。 */
export interface NamingVertexRow {
  readonly position?: readonly number[] | null
}

/** Input topology rows and optional tracking journal for building a PartNaming snapshot. */
export interface PartNamingInput {
  readonly source: 'brep' | 'primitive' | 'mesh'
  /** 该 part 变量名（仅 UI 显示兜底用；拓扑身份来自 journal 的 origin）。 */
  readonly partName: PartName
  /** 面命名源行（数组下标 ↔ 0 基 ordinal）。 */
  readonly faces: readonly NamingFaceRow[]
  /** 边命名源行（数组下标 ↔ 0 基 ordinal）。 */
  readonly edges: readonly NamingEdgeRow[]
  /** 点命名源行（数组下标 ↔ 0 基 ordinal）。 */
  readonly vertices?: readonly NamingVertexRow[]
  /** 每条边的两邻面序号（1 起；来自 manifest faceEdgeRows/edgeFaceRows）。mesh 无邻接 → undefined。 */
  readonly edgeFaceOrdinals?: ReadonlyArray<readonly [number, number] | null>
  /** 结构化拓扑账本（提供时命名行附带 topoKey）。 */
  readonly journal?: TopoJournal
  /** 当前 owning Shape（topoKey 顶层 origin 的锚定对象；缺省时命名行 topoKey 为 null）。 */
  readonly shape?: Shape
}

/**
 * 生成一个 part 的命名数据（§3.7 ExecutionResult.naming 元素）。
 *
 * mesh/primitive 来源不派生拓扑身份（拓扑身份是 BREP 专有能力，§3），只填 hint。
 *
 * @param input - the part naming input.
 * @returns the PartNaming rows.
 */
export function buildPartNaming(input: PartNamingInput): PartNaming {
  const { source } = input
  const keyFor = (kind: 'face' | 'edge' | 'vertex', ordinal: number) =>
    input.shape === undefined ? null : topoKeyForOrdinal(input.journal, kind, ordinal, input.shape)
  const faceNaming: FaceNaming[] = input.faces.map((row, i) => ({
    topoKey: keyFor('face', i),
    hint: faceRowToHint(row),
  }))
  const edgeNaming: EdgeNaming[] = input.edges.map((row, i) => ({
    topoKey: keyFor('edge', i),
    hint: edgeRowToHint(row),
  }))
  const vertexNaming = (input.vertices ?? []).map((row, i) => {
    const hint: VertexHint = {
      kind: 'vertex',
      ...(row.position && row.position.length >= 3
        ? { position: [row.position[0]!, row.position[1]!, row.position[2]!] }
        : {}),
    }
    return { topoKey: keyFor('vertex', i), hint }
  })
  return { source, faceNaming, edgeNaming, vertexNaming }
}
