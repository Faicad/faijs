/**
 * @internal
 * View bridge — current-Shape `ReferenceId ↔ EntityRef` mapping.
 *
 * The bridge is bound to one immutable Shape snapshot. Display rows come from
 * the SelectorRuntime row tables registered for that snapshot; reverse lookup
 * uses per-kind `ReferenceId` → ordinal0 indexes built directly from those rows.
 * No journal/identity history is read or written.
 */

import type { ReferenceId } from '../identity'
import type { Shape } from '../shape/types'
import { isShape, hasBrep, brepOf } from '../shape'
import type { EntityKind, EntityRef } from './entity/types'
import { entityRefOf, isEntityRef, isEntityKind, subHandlesOf } from './entity/ref'

interface DisplayRow {
  readonly ordinal0: number
  readonly referenceId: ReferenceId
}

interface DisplayTable {
  readonly rows: Partial<Record<EntityKind, readonly DisplayRow[]>>
  readonly reverse: Partial<Record<EntityKind, ReadonlyMap<string, readonly number[]>>>
  readonly occurrences: Set<string>
  /** Optional hot-query cache (entity key → ReferenceId), bounded LRU. */
  readonly forwardCache: Map<string, ReferenceId>
}

const MAX_BRIDGE_ENTRIES = 4096
const KINDS: readonly EntityKind[] = ['face', 'edge', 'vertex']

/** Display-row lookup maps from a prepared SelectorRuntime, keyed by 0-based row ordinal. */
export interface SelectorRuntimeDisplayMaps {
  readonly faceReferenceByRowIndex: ReadonlyMap<number, { readonly id: ReferenceId | string }>
  readonly edgeReferenceByRowIndex: ReadonlyMap<number, { readonly id: ReferenceId | string }>
  readonly vertexReferenceByRowIndex: ReadonlyMap<number, { readonly id: ReferenceId | string }>
}

const displayTables = new WeakMap<object, DisplayTable>()

function buildReverse(rows: readonly DisplayRow[]): Map<string, number[]> {
  const reverse = new Map<string, number[]>()
  for (const row of rows) {
    const key = String(row.referenceId)
    const list = reverse.get(key)
    if (list) list.push(row.ordinal0)
    else reverse.set(key, [row.ordinal0])
  }
  return reverse
}

function buildRowTable(map: ReadonlyMap<number, { readonly id: ReferenceId | string }>): DisplayRow[] {
  const out: DisplayRow[] = []
  for (const [ordinal0, ref] of map) {
    if (Number.isInteger(ordinal0) && ordinal0 >= 0 && ref && ref.id !== undefined) {
      out.push({ ordinal0, referenceId: String(ref.id) as ReferenceId })
    }
  }
  out.sort((a, b) => a.ordinal0 - b.ordinal0)
  return out
}

/**
 * Register SelectorRuntime display rows for one immutable Shape snapshot.
 * @param shape - immutable Shape snapshot.
 * @param runtime - selector runtime carrying face/edge/vertex row-index maps.
 */
export function registerSelectorRuntimeDisplayRows(shape: object, runtime: SelectorRuntimeDisplayMaps): void {
  const face = buildRowTable(runtime.faceReferenceByRowIndex)
  const edge = buildRowTable(runtime.edgeReferenceByRowIndex)
  const vertex = buildRowTable(runtime.vertexReferenceByRowIndex)
  const rows = { face, edge, vertex }
  const reverse = {
    face: buildReverse(face),
    edge: buildReverse(edge),
    vertex: buildReverse(vertex),
  }
  displayTables.set(shape, {
    rows,
    reverse,
    occurrences: new Set(),
    forwardCache: new Map(),
  })
}

/**
 * Compat entry point: mark an occurrence label as valid for this Shape snapshot.
 * Reverse indexes are already built from the display row tables at registration.
 * @param shape - immutable Shape snapshot.
 * @param occurrenceId - occurrence label used by the display rows.
 */
export function seedDisplayReferences(shape: object, occurrenceId: string): void {
  const table = displayTables.get(shape)
  if (!table) return
  table.occurrences.add(String(occurrenceId))
}

function tableForShape(shape: unknown): DisplayTable | undefined {
  if (!isShape(shape) || !hasBrep(shape) || brepOf(shape) === undefined) return undefined
  return displayTables.get(shape as object)
}

function occurrenceMatches(table: DisplayTable, occurrenceId: string | undefined): boolean {
  if (occurrenceId === undefined) return true
  return table.occurrences.size === 0 || table.occurrences.has(String(occurrenceId))
}

function validOrdinal(shape: Shape, kind: EntityKind, ordinal0: number): boolean {
  if (!Number.isInteger(ordinal0) || ordinal0 < 0) return false
  try {
    return ordinal0 < subHandlesOf(shape, kind, 'display ordinal check').length
  } catch {
    return false
  }
}

/**
 * Resolve a display ReferenceId to the EntityRef on the exact registered Shape snapshot.
 * @param shape - current Shape snapshot.
 * @param refId - display ReferenceId.
 * @param occurrenceId - optional occurrence label; when provided must match a seeded occurrence.
 * @returns EntityRef, or undefined when stale/unknown/ambiguous.
 */
export function referenceIdToEntityRef(
  shape: object | undefined | null,
  refId: ReferenceId | string,
  occurrenceId?: string,
): EntityRef | undefined {
  const table = tableForShape(shape)
  if (!table || !occurrenceMatches(table, occurrenceId)) return undefined
  const refText = String(refId)
  const hits: Array<{ kind: EntityKind; ordinal0: number }> = []
  for (const kind of KINDS) {
    const ordinals = table.reverse[kind]?.get(refText)
    if (!ordinals) continue
    for (const ordinal0 of ordinals) {
      if (validOrdinal(shape as Shape, kind, ordinal0)) hits.push({ kind, ordinal0 })
    }
  }
  if (hits.length !== 1) return undefined
  const hit = hits[0]!
  return entityRefOf(shape as Shape, hit.kind, hit.ordinal0)
}

/**
 * Resolve an EntityRef on the exact Shape snapshot to its display ReferenceId.
 * @param shape - current Shape snapshot.
 * @param occurrenceId - occurrence label used by the display rows.
 * @param entity - EntityRef whose shape must equal `shape`.
 * @returns ReferenceId, or undefined when unregistered/stale/unmapped.
 */
export function entityRefToReferenceId(
  shape: object | undefined | null,
  occurrenceId: string,
  entity: unknown,
): ReferenceId | undefined {
  const table = tableForShape(shape)
  if (!table || !occurrenceMatches(table, occurrenceId)) return undefined
  if (!isEntityRef(entity) || entity.shape !== shape) return undefined
  if (!isEntityKind(entity.kind) || !validOrdinal(shape as Shape, entity.kind, entity.ordinal)) return undefined
  const cacheKey = `${entity.kind}:${entity.ordinal}:${String(occurrenceId)}`
  const cached = table.forwardCache.get(cacheKey)
  if (cached !== undefined) {
    table.forwardCache.delete(cacheKey)
    table.forwardCache.set(cacheKey, cached)
    return cached
  }
  const rows = table.rows[entity.kind]
  const row = rows?.find((r) => r.ordinal0 === entity.ordinal)
  if (!row) return undefined
  const refId = row.referenceId
  table.forwardCache.set(cacheKey, refId)
  while (table.forwardCache.size > MAX_BRIDGE_ENTRIES) {
    const oldest = table.forwardCache.keys().next()
    if (oldest.done === true) break
    table.forwardCache.delete(oldest.value)
  }
  return refId
}
