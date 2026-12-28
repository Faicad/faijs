/**
 * build-naming.ts — ExecutionResult.naming 生成（§3.7）
 *
 * 从「part 的源行 + topoJournal」生成命名行，供宿主 O(1) 反查。
 * 数组下标 ↔ 0 基 ordinal；命名行只携带 { topoKey, hint }。
 *
 * Phase 1.6/1.7 换型（§4.1/§4.2）：
 * - RoleTable 外层键与 naming 行的 origin 一律是 **StmtId**（不再 PartName）。
 * - role 是 RoleName 的线格式串（无 'box:' 前缀）。
 * - **无身份面显式 `role: null`**——`''` 静默兜底已删（G6）；mesh 来源只填 hint。
 */

import type { StmtId, PartName } from '../../identity'
import type { RoleTable, FaceNaming, EdgeNaming, PartNaming, VertexHint } from './types'
import { geomKeysOf, hashesOf, type RoleValue } from './types'
import { faceRowToHint, edgeRowToHint } from './geom-hint'

/** 序号 → role 反查（旧 RoleTable 兼容读口）。 */
function roleOfOrdinal(
  roles: ReadonlyMap<string, RoleValue>,
  ordinalToHash: readonly number[],
  ordinal: number,
): string | undefined {
  const hash = ordinalToHash[ordinal - 1]
  if (hash === undefined) return undefined
  for (const [role, value] of roles) {
    if (hashesOf(value).includes(hash)) return role
  }
  return undefined
}
import type { TopoJournal } from '../journal/types'
import { topoKeyForOrdinal } from '../journal/naming-events'

/** 面的源行数据（FaceRow 子集，够生成 hint + 反查）。axis 为宿主注入的轴快照（装配轴约束用）。 */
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

/** 生成 PartNaming 的输入。 */
export interface NamingVertexRow {
  readonly position?: readonly number[] | null
}

/** Input topology rows and optional tracking journal for building a PartNaming snapshot. */
export interface PartNamingInput {
  readonly source: 'brep' | 'primitive' | 'mesh'
  /** 该 part 变量名（仅 UI 显示兜底用；身份一律走 roleTable 的 StmtId）。 */
  readonly partName: PartName
  /** 面命名源行（序号 1 起 ↔ 数组下标 0 起）。 */
  readonly faces: readonly NamingFaceRow[]
  /** 边命名源行（序号 1 起 ↔ 数组下标 0 起）。 */
  readonly edges: readonly NamingEdgeRow[]
  /** 点命名源行（可选；数组下标 ↔ 0 基 ordinal）。 */
  readonly vertices?: readonly NamingVertexRow[]
  /** BREP：RoleTable（可能多 origin，键=StmtId）；mesh/primitive 缺省。 */
  readonly roleTable?: RoleTable
  /** BREP：subShapeHashes(shape,'face')，序号 → hash 对照（roleOfOrdinal 用）。 */
  readonly ordinalToHash?: readonly number[]
  /** 每条边的两邻面序号（1 起；来自 manifest faceEdgeRows/edgeFaceRows）。mesh 无邻接 → undefined。 */
  readonly edgeFaceOrdinals?: ReadonlyArray<readonly [number, number] | null>
  /** 结构化拓扑账本（提供时命名行附带 topoKey）。 */
  readonly journal?: TopoJournal
}

/**
 * 逐 origin 反查一个面的 {origin, role}（布尔合流后 RoleTable 含多个 origin）。
 *
 * 两段式（S3）：先按 hash 全表扫（occt 同轮加速）；hash 未命中且调用方给了
 * `geomKey` 时，按几何键再扫一遍（smlib 的 hash 跨 op 必变，几何键才是可用身份）。
 * naming 构建（`buildPartNaming`）不传 `geomKey`——它跑在刚建表的同一快门内，
 * hash 恒有效；几何键只服务选择器路径（`ctx.faces[i].geomKey`）。
 *
 * @param table - the RoleTable (may have several origins after a boolean merge; keys are StmtId strings).
 * @param ordinalToHash - ordinal → hash array (subShapeHashes).
 * @param ordinal - the face ordinal (1-based).
 * @param geomKey - the face's geom key (optional; enables the second pass).
 * @returns the owning origin (StmtId) and role, or undefined when no origin tracks it.
 */
export function findOriginRole(
  table: RoleTable,
  ordinalToHash: readonly number[],
  ordinal: number,
  geomKey?: string,
): { origin: StmtId; role: string } | undefined {
  for (const [origin, roles] of table) {
    const role = roleOfOrdinal(roles, ordinalToHash, ordinal)
    if (role !== undefined) return { origin: origin as StmtId, role }
  }
  if (geomKey !== undefined) {
    for (const [origin, roles] of table) {
      for (const [role, value] of roles) {
        if (geomKeysOf(value).includes(geomKey)) return { origin: origin as StmtId, role }
      }
    }
  }
  return undefined
}

/**
 * 生成一个 part 的命名数据（§3.7 ExecutionResult.naming 元素）。
 *
 * Phase 1.8（D6）：mesh 伪拓扑已删——primitive/mesh 来源**不再派生 role**
 * （拓扑身份是 BREP 专有能力，§3）；primitive 分支与 mesh 一致只填 hint。
 * G6：无身份面显式 `role: null`（`''` 兜底已删）。
 *
 * @param input - the part naming input.
 * @returns the PartNaming rows.
 */
export function buildPartNaming(input: PartNamingInput): PartNaming {
  const { source } = input
  const faceNaming: FaceNaming[] = input.faces.map((row, i) => ({
    topoKey: topoKeyForOrdinal(input.journal, 'face', i),
    hint: faceRowToHint(row),
  }))
  const edgeNaming: EdgeNaming[] = input.edges.map((row, i) => ({
    topoKey: topoKeyForOrdinal(input.journal, 'edge', i),
    hint: edgeRowToHint(row),
  }))
  const vertexNaming = (input.vertices ?? []).map((row, i) => {
    const hint: VertexHint = {
      kind: 'vertex',
      ...(row.position && row.position.length >= 3
        ? { position: [row.position[0]!, row.position[1]!, row.position[2]!] }
        : {}),
    }
    return { topoKey: topoKeyForOrdinal(input.journal, 'vertex', i), hint }
  })
  return { source, faceNaming, edgeNaming, vertexNaming }
}
