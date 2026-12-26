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

import { TopoRefError, type TopoErrorCode, type TopoRef } from './types'
import { resolveFaceTopo, type ResolutionContext } from './resolve-face'
import { resolveEdgeTopo } from './resolve-edge'
import { resolveVertexTopo } from './resolve-vertex'
import { resolveDerivedFaceTopo } from './resolve-derived'
import type { ExportedTopoKey, TopoKey as JournalTopoKey, TopoKeyKind } from '../journal/types'
import { importTopoKey, normalizeTopoKey } from '../journal/role'
import { lookupJournal } from '../journal/overlay-journal'
import { resolveTopoKey } from '../journal/resolve-topo-key'
import { journalOfShape } from '../journal/shape-journal'

export type { ResolutionContext }

/** 解析结果（实体 = 序号 + 可选活句柄）。 */
export type ResolvedTopoEntity = { handle?: unknown; ordinal: number }

/**
 * 解析一个 TopoRef 到当前快照的实体（序号 + 句柄）。
 *
 * 失败抛 TopoRefError（带错误码），由调用方纳入 args 校验——禁止静默降级。
 *
 * @param ref - the TopoRef to resolve.
 * @param ctx - the resolution context for the input shape the ref targets.
 * @returns the resolved entity (ordinal + optional live handle).
 */
export type TopoRefInput = TopoRef | JournalTopoKey | ExportedTopoKey

function isDurableKeyInput(ref: unknown): ref is JournalTopoKey | ExportedTopoKey {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return false
  const rec = ref as Record<string, unknown>
  if (rec.kind !== 'face' && rec.kind !== 'edge' && rec.kind !== 'vertex') return false
  if (typeof rec.origin !== 'string' || rec.origin.length === 0) return false
  if (rec.role !== null && typeof rec.role === 'object') return true
  // External exported flat key ({ kind, origin, role: string }) without legacy hint.
  return typeof rec.role === 'string' && !('hint' in rec)
}

function resolveDurableInput(ref: JournalTopoKey | ExportedTopoKey, ctx: ResolutionContext): ResolvedTopoEntity {
  const key = typeof (ref as { role?: unknown }).role === 'string'
    ? importTopoKey(ref as ExportedTopoKey)
    : normalizeTopoKey(ref)
  const kind = key.kind as TopoKeyKind
  const journal = ctx.journal ?? (ctx.shape ? journalOfShape(ctx.shape) : undefined)
  if (journal === undefined || journal.noTracking === true) {
    throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', kind, `durable topo key (${kind}) targets a shape with no topology journal (no-tracking)`)
  }
  const hit = lookupJournal(journal, kind, key.origin, key.role)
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
    const handle = resolveTopoKey(key, { shape: ctx.shape, journal, kernel: ctx.kernel })
    return { handle, ordinal }
  }
  const pool = kind === 'face' ? ctx.faces : kind === 'edge' ? (ctx.edges ?? []) : (ctx.vertices ?? [])
  const candidate = pool.find((c) => c.ordinal === ordinal)
  if (!candidate) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', kind, `durable topo key (${kind}) ordinal ${ordinal} is not present in the resolution context`)
  }
  return { handle: candidate.handle as unknown | undefined, ordinal }
}

/**
 * Resolves a durable `TopoKey` (or exported JSON `ExportedTopoKey`) to its live handle and 1-based ordinal.
 * @param ref - durable topology key to resolve.
 * @param ctx - resolution context carrying the target shape/journal and kernel.
 * @returns live handle (when available) and 1-based ordinal.
 */
export function resolveTopoRef(ref: TopoRefInput, ctx: ResolutionContext): ResolvedTopoEntity {
  if (isDurableKeyInput(ref)) return resolveDurableInput(ref, ctx)
  let resolution
  const rawKind = (ref as { kind?: unknown }).kind
  if (rawKind === 'face') {
    resolution = resolveFaceTopo(ref as unknown as Extract<TopoRef, { kind: 'face' }>, ctx)
  } else if (rawKind === 'edge') {
    resolution = resolveEdgeTopo(ref as unknown as Extract<TopoRef, { kind: 'edge' }>, ctx)
  } else if (rawKind === 'vertex') {
    resolution = resolveVertexTopo(ref as unknown as Extract<TopoRef, { kind: 'vertex' }>, ctx)
  } else if (rawKind === 'derived-face') {
    resolution = resolveDerivedFaceTopo(ref as unknown as Extract<TopoRef, { kind: 'derived-face' }>, ctx)
  } else {
    throw new TopoRefError(
      'E_TOPO_UNKNOWN_KIND',
      rawKind as TopoRef['kind'],
      `topo ref has unknown kind ${JSON.stringify(rawKind)}`,
    )
  }
  if (!resolution.ok) {
    throw buildTopoError(resolution.reason, ref.kind, resolution.candidatesOrdinal)
  }
  return { handle: resolution.entity.handle as unknown | undefined, ordinal: resolution.ordinal }
}

/**
 * 三态失败 → TopoRefError（§3.6 错误码）。
 *
 * @param reason - the failure reason.
 * @param kind - the TopoRef kind.
 * @param candidates - optional tied candidate ordinals (ambiguous).
 * @returns the TopoRefError with the proper error code.
 */
export function buildTopoError(
  reason: 'deleted' | 'ambiguous' | 'not-found' | 'no-hint',
  kind: TopoRef['kind'],
  candidates?: readonly number[],
): TopoRefError {
  return new TopoRefError(codeFor(reason), kind, `topo ref (${kind}) ${messageFor(reason)}`, candidates)
}

function codeFor(reason: 'deleted' | 'ambiguous' | 'not-found' | 'no-hint'): TopoErrorCode {
  if (reason === 'deleted') return 'E_TOPO_DELETED'
  if (reason === 'ambiguous') return 'E_TOPO_AMBIGUOUS'
  return 'E_TOPO_NOT_FOUND'
}

function messageFor(reason: 'deleted' | 'ambiguous' | 'not-found' | 'no-hint'): string {
  if (reason === 'deleted') return 'was deleted by an upstream edit'
  if (reason === 'ambiguous') return 'matched multiple candidates (ambiguous)'
  if (reason === 'no-hint') {
    return 'has no geometric hint (hint) and its role is not tracked on the current chain — ' +
      'a hint-less face ref cannot be located without a role layer (pass a hint, or use a role-tracked precision chain)'
  }
  return 'not found in the current shape'
}
