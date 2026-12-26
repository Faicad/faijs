/**
 * api edge-ref — 边引用查询：把「边序号」解析为运行时持久拓扑引用 `TopoKey`（1 起）
 *
 * 序号语义：1 起 == FreeCAD 的 `EdgeN`（`getSubShapes(solid,'edge')` 与命名层
 * 1 基 ordinal 同源）。身份本身来自 Shape 的 `topoJournal`（origin + 结构化 Role），
 * 不依赖旧 roleTable 拼接邻面引用，也不携带几何 hint。
 */

import type { Shape } from '../shape/types'
import { getBrepApi } from '../brep/handle-bridge'
import { hasBrep, brepOf } from '../shape'
import type { BrepHandle } from '../brep/engine/types'
import { nameOf } from '../runtime-state'
import { captureEdgeHint, findOriginRole, TopoRefError, type EdgeTopoRef, type RoleQualifier } from '../topology/naming'
import { buildEdgeResolutionContext, recoverEdgeFaceRole } from './topo-resolve'
import type { TopoKey } from '../topology/journal/types'
import { journalOfShape } from '../topology/journal/shape-journal'
import { findByOrdinal } from '../topology/journal/overlay-journal'

/**
 * 查询几何体第 N 条边的持久拓扑引用（1 基序号转 0 基后查 `topoJournal`）。
 * 仅当该序号属于唯一 `alive` key 时返回 `TopoKey`；所属 key 为 `split` 时抛 `E_TOPO_AMBIGUOUS`，
 * 无 journal / `noTracking` 抛 `E_TOPO_NO_ROLE_TABLE`，其余找不到抛 `E_TOPO_NOT_FOUND`。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name edgeRef
 * @returns TopoKey 该边的运行时持久拓扑引用（kind/origin/结构化 role）。
 * @param of - 目标几何（BREP 实体所在的 Shape）。type:Shape required:true
 * @param edgeOrdinal - 边序号（1 起；等于 FreeCAD 的 `EdgeN`）。type:number required:true
 * @note 序号 1 起对应 FreeCAD `EdgeN`，内部转换为 0 基后查询拓扑账本；该序号所属 key 为 split 时不产出单值引用。
 */
export function edgeRef(of: Shape, edgeOrdinal: number): TopoKey {
  if (!Number.isInteger(edgeOrdinal) || edgeOrdinal < 1) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `edgeRef: edgeOrdinal must be an integer >= 1 (got ${edgeOrdinal})`)
  }
  const kernel = getBrepApi()
  if (!kernel || !hasBrep(of)) {
    throw new TopoRefError('E_TOPO_MESH_UNSUPPORTED', 'edge', 'edgeRef: topology references are BREP-only (mesh path unsupported)')
  }
  const solid = brepOf(of) as BrepHandle | undefined
  const edgeCount = solid !== undefined ? kernel.getSubShapes(solid, 'edge').length : 0
  if (edgeOrdinal > edgeCount) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `edgeRef: edge ordinal ${edgeOrdinal} out of range [1, ${edgeCount}]`)
  }
  const journal = journalOfShape(of)
  if (journal === undefined) {
    return legacyEdgeRef(of, edgeOrdinal, kernel) as unknown as TopoKey
  }
  if (journal.noTracking === true) {
    throw new TopoRefError(
      'E_TOPO_NO_ROLE_TABLE',
      'edge',
      'edgeRef: shape uses a no-tracking topology journal and has no persistent edge identity',
    )
  }
  const found = findByOrdinal(journal, 'edge', edgeOrdinal - 1)
  if (found === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `edgeRef: edge ordinal ${edgeOrdinal} has no unique tracked identity`)
  }
  if ('ambiguous' in found) {
    throw new TopoRefError(
      'E_TOPO_AMBIGUOUS',
      'edge',
      `edgeRef: edge ordinal ${edgeOrdinal} belongs to a split topology key and cannot produce a single persistent reference`,
    )
  }
  return { kind: 'edge', origin: found.origin, role: found.entity.role }
}

/** Legacy role-table fallback for untracked shapes (imported / pre-journal pipelines). */
function legacyEdgeRef(of: Shape, edgeOrdinal: number, kernel: NonNullable<ReturnType<typeof getBrepApi>>): EdgeTopoRef {
  const ctx = buildEdgeResolutionContext(kernel, of as object)
  if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', 'edgeRef: input has no BREP naming context')
  const edge = ctx.edges?.find((e) => e.ordinal === edgeOrdinal)
  if (!edge || edge.handle === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `edgeRef: edge ordinal ${edgeOrdinal} out of range [1, ${ctx.edges?.length ?? 0}]`)
  }
  const handle = edge.handle
  const faceOrdinals: number[] = []
  for (const f of ctx.faces) {
    if (f.handle === undefined) continue
    if (kernel.getSubShapes(f.handle, 'edge').some((eh) => kernel.isSame(eh, handle))) {
      faceOrdinals.push(f.ordinal)
    }
  }
  if (faceOrdinals.length < 2) {
    throw new TopoRefError(
      'E_SELECTOR_EMPTY',
      'edge',
      `edgeRef: edge ${edgeOrdinal} is a seam or degenerate edge (${faceOrdinals.length} adjacent face(s)) ` +
        '— a seam edge of a parametric surface cannot be filleted or chamfered. Use another edge ' +
        '(e.g. a selection string such as "|Z"), or skip it.',
    )
  }
  const table = ctx.roleTable
  if (!table) throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', 'edgeRef: input shape has no role table (nameless shape)')
  const ordinalToHash = ctx.faces.map((f) => f.hash ?? 0)
  const quals: RoleQualifier[] = []
  for (const fo of faceOrdinals.slice(0, 2)) {
    let found = findOriginRole(table, ordinalToHash, fo, ctx.faces[fo - 1]?.geomKey)
    if (!found) {
      const part = nameOf(of as object)
      if (part) found = recoverEdgeFaceRole(kernel, part, fo, ordinalToHash)
    }
    if (!found) throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `edgeRef: adjacent face ordinal ${fo} has no role lineage`)
    quals.push({ origin: found.origin, role: found.role })
  }
  const [qa, qb] = quals as [RoleQualifier, RoleQualifier]
  return { kind: 'edge', faces: [qa, qb], hint: captureEdgeHint(kernel, handle as BrepHandle) }
}