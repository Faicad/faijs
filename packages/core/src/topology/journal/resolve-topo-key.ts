/**
 * Exact durable TopoKey resolution (no geometric scoring, no hint fallback).
 */
import type { BrepHandle, BrepSubShapeType } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { Shape } from '../../shape/types'
import type { TopoJournal, TopoKey, TopoKeyKind } from './types'
import { failTopo } from './types'
import { brepOf } from '../../shape'
import { assertTopoKind, normalizeTopoKey } from './role'
import { assertRuntimeOriginShape } from './origin-validation'
import { lookupJournalForAnchor } from './overlay-journal'
import { TopoRefError } from '../naming/types'

/** Context required to resolve a durable topology key against a shape. */
export interface ResolveTopoContext {
  readonly shape: Shape
  readonly journal?: TopoJournal
  readonly kernel: BrepEngineApi
}

function subShapeType(kind: TopoKeyKind): BrepSubShapeType {
  return kind
}

function resolveMany(ref: TopoKey, ctx: ResolveTopoContext, expandSplit: boolean): BrepHandle[] {
  const raw = ref as unknown as Record<string, unknown>
  if (!raw || typeof raw !== 'object') failTopo('E_TOPO_ROLE_INVALID', 'TopoKey must be an object')
  assertTopoKind(raw.kind)
  assertRuntimeOriginShape(raw.origin)
  if (typeof raw.role === 'string') {
    failTopo('E_TOPO_ROLE_INVALID', 'runtime TopoKey.role must be a structured Role object; convert external JSON strings with importTopoKey')
  }
  const key = normalizeTopoKey(raw, raw.kind as TopoKeyKind)
  const kind = key.kind
  const journal = ctx.journal
  if (journal === undefined || journal.noTracking === true) {
    throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', kind, `topo ref (${kind}) is not tracked (no-tracking)`, undefined)
  }
  const hit = lookupJournalForAnchor(journal, kind, key.role)
  if (hit.status === 'missing') {
    throw new TopoRefError('E_TOPO_NOT_FOUND', kind, `topo ref (${kind}) not found in the current shape`, undefined)
  }
  if (hit.status === 'deleted') {
    throw new TopoRefError('E_TOPO_DELETED', kind, `topo ref (${kind}) was deleted by an upstream edit`, undefined)
  }
  if (hit.status === 'ambiguous') {
    const ordinals = [...new Set(hit.candidates.flatMap((c) => c.entity.ordinals))].sort((a, b) => a - b)
    throw new TopoRefError(
      'E_TOPO_AMBIGUOUS',
      kind,
      `topo ref (${kind}) matched multiple candidates (ambiguous)`,
      ordinals.map((o) => o + 1),
    )
  }
  const entity = hit.entity
  const isSplit = entity.state === 'split' || entity.ordinals.length > 1
  if (isSplit && !expandSplit) {
    throw new TopoRefError(
      'E_TOPO_AMBIGUOUS',
      kind,
      `topo ref (${kind}) matched multiple candidates (ambiguous)`,
      entity.ordinals.map((o) => o + 1),
    )
  }
  const current = brepOf(ctx.shape) as BrepHandle | undefined
  if (current === undefined || current === null) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', kind, `topo ref (${kind}) cannot resolve without a BREP handle`, undefined)
  }
  const handles = ctx.kernel.getSubShapes(current, subShapeType(kind))
  const out: BrepHandle[] = []
  for (const ordinal of entity.ordinals) {
    if (!Number.isInteger(ordinal) || ordinal < 0 || ordinal >= handles.length) {
      throw new TopoRefError(
        'E_TOPO_NOT_FOUND',
        kind,
        `topo ref (${kind}) ordinal ${ordinal} is out of bounds (subshape count ${handles.length})`,
        undefined,
      )
    }
    const candidate = handles[ordinal]!
    const belongs = handles.some((h) => ctx.kernel.isSame(h, candidate))
    if (!belongs) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', kind, `topo ref (${kind}) ordinal ${ordinal} does not belong to the current shape`, undefined)
    }
    if (!out.some((h) => ctx.kernel.isSame(h, candidate))) out.push(candidate)
  }
  return out
}

/**
 * Resolves a durable key to a live BREP handle (exact journal lookup).
 * @param ref - runtime TopoKey.
 * @param ctx - shape, journal and kernel context.
 * @returns the matching handle.
 */
export function resolveTopoKey(ref: TopoKey, ctx: ResolveTopoContext & { readonly expandSplit?: false }): BrepHandle
/**
 * Resolves a durable key, expanding split entries into all matching handles.
 * @param ref - runtime TopoKey.
 * @param ctx - shape, journal and kernel context.
 * @returns all matching handles.
 */
export function resolveTopoKey(ref: TopoKey, ctx: ResolveTopoContext & { readonly expandSplit: true }): BrepHandle[]
export function resolveTopoKey(ref: TopoKey, ctx: ResolveTopoContext): BrepHandle | BrepHandle[] {
  const expand = (ctx as { expandSplit?: boolean }).expandSplit === true
  const handles = resolveMany(ref, ctx, expand)
  return expand ? handles : handles[0]!
}