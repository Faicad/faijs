/**
 * resolver.ts — 统一 ResolutionContext + resolveTopoRef（§2.5/§3.6）
 *
 * 四类 TopoRef 的统一入口。解析上下文来自「输入 Shape 的命名槽」：
 * - BREP：roleTable（hash 键）+ 活句柄（kernel 现场几何）
 * - mesh/primitive：面 hint 快照（setTopology 注入时提炼写入 Shape 槽）
 *
 * M2 只接 face（§4.1 最高优先）；edge/vertex/derived 的解析在 M3 接入
 * （resolve-edge.ts / resolve-vertex.ts / resolve-derived.ts）。
 *
 * 任何一步定不了案 → 抛 TopoRefError（三态错误码），绝不静默拿序号硬取。
 */

import { TopoRefError, type TopoKey, type TopoKeyKind, type TopoRef } from './types'
import type { ResolutionContext } from './resolve-face'
import { normalizeTopoKey } from '../journal/role'
import { isRuntimeOrigin } from '../journal/origin'
import { lookupJournal } from '../journal/overlay-journal'
import { resolveTopoKey } from '../journal/resolve-topo-key'
import { journalOfShape } from '../journal/shape-journal'

export type { ResolutionContext }

/** 解析结果（实体 = 序号 + 可选活句柄）。 */
export type ResolvedTopoEntity = { handle?: unknown; ordinal: number }

/**
 * Resolves a runtime TopoKey to its live handle and 1-based ordinal.
 * Legacy hint/face-list refs are no longer accepted.
 *
 * @param ref - durable runtime TopoKey to resolve.
 * @param ctx - resolution context carrying the target shape/journal and kernel.
 * @returns live handle (when available) and 1-based ordinal.
 */
export function resolveTopoRef(ref: TopoRef, ctx: ResolutionContext): ResolvedTopoEntity {
  const rec = ref as unknown as Record<string, unknown>
  const kind = rec.kind
  if (kind !== 'face' && kind !== 'edge' && kind !== 'vertex') {
    throw new TopoRefError(
      'E_TOPO_UNKNOWN_KIND',
      kind as TopoKeyKind,
      `topo ref has unknown kind ${JSON.stringify(kind)}`,
    )
  }
  const role = rec.role
  if (role === null || typeof role !== 'object' || Array.isArray(role)) {
    throw new TopoRefError('E_TOPO_ROLE_INVALID', kind, 'topo key role must be a structured runtime Role object')
  }
  if (typeof rec.origin !== 'string' || !isRuntimeOrigin(rec.origin)) {
    throw new TopoRefError('E_TOPO_ORIGIN_INVALID', kind, `topo key origin ${JSON.stringify(rec.origin)} is not a runtime origin`)
  }
  const normalized = normalizeTopoKey(ref as TopoKey, kind)
  const journal = ctx.journal ?? (ctx.shape ? journalOfShape(ctx.shape) : undefined)
  if (journal === undefined || journal.noTracking === true) {
    throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', kind, `durable topo key (${kind}) targets a shape with no topology journal (no-tracking)`)
  }
  const hit = lookupJournal(journal, kind, normalized.origin, normalized.role)
  if (hit.status === 'missing') {
    throw new TopoRefError('E_TOPO_NOT_FOUND', kind, `durable topo key (${kind}) was not found in the current journal`)
  }
  if (hit.status === 'deleted') {
    throw new TopoRefError('E_TOPO_DELETED', kind, `durable topo key (${kind}) was deleted by an upstream edit`)
  }
  const entity = hit.entity
  if (entity.state === 'split' || entity.ordinals.length !== 1) {
    throw new TopoRefError(
      'E_TOPO_AMBIGUOUS',
      kind,
      `durable topo key (${kind}) has split into multiple sub-shapes and cannot yield a single entity`,
      entity.ordinals.map((o) => o + 1),
    )
  }
  const ordinal = entity.ordinals[0]! + 1
  if (ctx.kernel && ctx.shape) {
    const handle = resolveTopoKey(normalized, { shape: ctx.shape, journal, kernel: ctx.kernel })
    return { handle, ordinal }
  }
  const pool = kind === 'face' ? ctx.faces : kind === 'edge' ? (ctx.edges ?? []) : (ctx.vertices ?? [])
  const candidate = pool.find((c) => c.ordinal === ordinal)
  if (!candidate) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', kind, `durable topo key (${kind}) ordinal ${ordinal} is not present in the resolution context`)
  }
  return { handle: candidate.handle as unknown | undefined, ordinal }
}

