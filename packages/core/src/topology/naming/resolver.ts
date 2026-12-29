/**
 * resolver.ts — durable TopoKey resolution entry (single resolver)
 *
 * Resolution context comes from a live Shape's naming slot: live sub-shape
 * handles (1-based ordinals matching getSubShapes enumeration), an optional
 * topology journal, and the owning Shape.
 *
 * Durable keys resolve strictly through the topology journal. Legacy hint /
 * role-table scoring resolution (resolve-face / resolve-edge / resolve-vertex /
 * resolve-derived / score) has been removed (Q5=B hard cut).
 *
 * Any failed step throws TopoRefError with a precise error code — never a
 * silent ordinal pick.
 */

import { TopoRefError, type TopoKey, type TopoKeyKind, type TopoRef } from './types'
import type { ResolutionContext } from './resolution-context'
import { normalizeTopoKey } from '../journal/role'
import { assertRuntimeOriginShape } from '../journal/origin-validation'
import { lookupJournalForAnchor } from '../journal/overlay-journal'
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
  try {
    assertRuntimeOriginShape(rec.origin)
  } catch {
    throw new TopoRefError('E_TOPO_ORIGIN_INVALID', kind, 'topo key origin must be a script Shape object')
  }
  const normalized = normalizeTopoKey(ref as TopoKey, kind)
  const journal = ctx.journal ?? (ctx.shape ? journalOfShape(ctx.shape) : undefined)
  if (journal === undefined || journal.noTracking === true) {
    throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', kind, `durable topo key (${kind}) targets a shape with no topology journal (no-tracking)`)
  }
  const hit = lookupJournalForAnchor(journal, kind, normalized.role)
  if (hit.status === 'missing') {
    throw new TopoRefError('E_TOPO_NOT_FOUND', kind, `durable topo key (${kind}) was not found in the current journal`)
  }
  if (hit.status === 'deleted') {
    throw new TopoRefError('E_TOPO_DELETED', kind, `durable topo key (${kind}) was deleted by an upstream edit`)
  }
  if (hit.status === 'ambiguous') {
    throw new TopoRefError(
      'E_TOPO_AMBIGUOUS',
      kind,
      `durable topo key (${kind}) matched multiple candidates`,
      [...new Set(hit.candidates.flatMap((c) => c.entity.ordinals))].sort((a, b) => a - b).map((o) => o + 1),
    )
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

