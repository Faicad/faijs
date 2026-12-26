/**
 * api face-ref — 面引用查询：把「面序号」解析为运行时持久拓扑引用 `TopoKey`（1 起）
 *
 * 序号语义：1 起 == FreeCAD 的 `FaceN`（与命名层 1 基 ordinal 同源，内部转 0 基）。
 * 身份来自 Shape 的 `topoJournal`（origin + 结构化 Role），不返回几何 hint。
 */

import type { Shape } from '../shape/types'
import { getBrepApi } from '../brep/handle-bridge'
import { hasBrep, brepOf } from '../shape'
import type { BrepHandle } from '../brep/engine/types'
import { captureFaceHint, findOriginRole, TopoRefError, type FaceTopoRef } from '../topology/naming'
import { buildEdgeResolutionContext } from './topo-resolve'
import type { TopoKey } from '../topology/journal/types'
import { journalOfShape } from '../topology/journal/shape-journal'
import { findByOrdinal } from '../topology/journal/overlay-journal'

/**
 * 查询几何体第 N 张面的持久拓扑引用（1 基序号转 0 基后查 `topoJournal`）。
 * 仅当该序号属于唯一 `alive` key 时返回 `TopoKey`；所属 key 为 `split` 时抛 `E_TOPO_AMBIGUOUS`，
 * 无 journal / `noTracking` 抛 `E_TOPO_NO_ROLE_TABLE`，其余找不到抛 `E_TOPO_NOT_FOUND`。
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name faceRef
 * @returns TopoKey 该面的运行时持久拓扑引用（kind/origin/结构化 role）。
 * @param of - 目标几何（BREP 实体所在的 Shape）。type:Shape required:true
 * @param faceOrdinal - 面序号（1 起；等于 FreeCAD 的 `FaceN`）。type:number required:true
 * @note 序号 1 起对应 FreeCAD `FaceN`，内部转换为 0 基后查询拓扑账本；该序号所属 key 为 split 时不产出单值引用。
 */
export function faceRef(of: Shape, faceOrdinal: number): TopoKey {
  if (!Number.isInteger(faceOrdinal) || faceOrdinal < 1) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `faceRef: faceOrdinal must be an integer >= 1 (got ${faceOrdinal})`)
  }
  const kernel = getBrepApi()
  if (!kernel || !hasBrep(of)) {
    throw new TopoRefError('E_TOPO_MESH_UNSUPPORTED', 'face', 'faceRef: topology references are BREP-only (mesh path unsupported)')
  }
  const solid = brepOf(of) as BrepHandle | undefined
  const faceCount = solid !== undefined ? kernel.getSubShapes(solid, 'face').length : 0
  if (faceOrdinal > faceCount) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `faceRef: face ordinal ${faceOrdinal} out of range [1, ${faceCount}]`)
  }
  const journal = journalOfShape(of)
  if (journal === undefined || journal.noTracking === true) {
    return legacyFaceRef(of, faceOrdinal, kernel) as unknown as TopoKey
  }
  const found = findByOrdinal(journal, 'face', faceOrdinal - 1)
  if (found === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `faceRef: face ordinal ${faceOrdinal} has no unique tracked identity`)
  }
  if ('ambiguous' in found) {
    throw new TopoRefError(
      'E_TOPO_AMBIGUOUS',
      'face',
      `faceRef: face ordinal ${faceOrdinal} belongs to a split topology key and cannot produce a single persistent reference`,
    )
  }
  return { kind: 'face', origin: found.origin, role: found.entity.role }
}

/** Legacy role-table fallback for untracked shapes (imported / pre-journal pipelines). */
function legacyFaceRef(of: Shape, faceOrdinal: number, kernel: NonNullable<ReturnType<typeof getBrepApi>>): FaceTopoRef {
  const ctx = buildEdgeResolutionContext(kernel, of as object)
  if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'faceRef: input has no BREP naming context')
  const face = ctx.faces.find((f) => f.ordinal === faceOrdinal)
  if (!face || face.handle === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `faceRef: face ordinal ${faceOrdinal} out of range [1, ${ctx.faces.length}]`)
  }
  const table = ctx.roleTable
  if (!table) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'faceRef: input shape has no role table (nameless shape)')
  const found = findOriginRole(table, ctx.faces.map((f) => f.hash ?? 0), faceOrdinal)
  if (!found) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `faceRef: face ordinal ${faceOrdinal} has no role lineage`)
  return { kind: 'face', origin: found.origin, role: found.role, hint: captureFaceHint(kernel, face.handle) }
}