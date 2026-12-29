/**
 * @internal
 * Snapshot-token and occurrence guarded bridge between runtime topology keys and display ReferenceIds.
 *
 * Records hold a WeakRef to the owning Shape (never a strong reference) and a
 * bounded LRU map; both reads and writes refresh recency. Keying isolates
 * occurrenceId + snapshotToken so two snapshots sharing the same ReferenceId
 * string never overwrite or cross-resolve each other.
 */
import type { ReferenceId } from '../../identity'
import type { Shape } from '../../shape/types'
import type { TopoKey, Role, TopoKeyKind } from './types'
import { lookupJournalForAnchor, findByOrdinal, listLiveEntries } from './overlay-journal'
import { journalOfShape } from './shape-journal'
import { normalizeRole } from './role'

const snapshotTokens = new WeakMap<object, string>()
let snapshotCounter = 0
const MAX_BRIDGE_ENTRIES = 4096

interface BridgeRecord {
  readonly occurrenceId: string
  readonly snapshotToken: string
  readonly ownerShapeWeakRef: WeakRef<object>
  readonly kind: TopoKeyKind
  readonly ordinal0: number
  readonly key: TopoKey
  readonly refId: string
}

const records = new Map<string, BridgeRecord>()

function snapshotTokenOf(shape: object): string {
  let token = snapshotTokens.get(shape)
  if (token === undefined) {
    snapshotCounter += 1
    token = `snap-${snapshotCounter}`
    snapshotTokens.set(shape, token)
  }
  return token
}

function recordKey(occurrenceId: string, snapshotToken: string, refId: string): string {
  return `${occurrenceId}\u0000${snapshotToken}\u0000${refId}`
}

function touchRecord(key: string, rec: BridgeRecord): void {
  records.delete(key)
  records.set(key, rec)
}

function pruneDeadRecords(): void {
  for (const [key, rec] of records) {
    if (rec.ownerShapeWeakRef.deref() === undefined) records.delete(key)
  }
}

function trimRecords(): void {
  pruneDeadRecords()
  while (records.size > MAX_BRIDGE_ENTRIES) {
    const oldest = records.keys().next()
    if (oldest.done === true) break
    records.delete(oldest.value)
  }
}

interface DisplayRow {
  readonly ordinal0: number
  readonly referenceId: ReferenceId
}

const displayTables = new WeakMap<object, Partial<Record<TopoKeyKind, readonly DisplayRow[]>>>()

/** Minimal shape of the real SelectorRuntime row-index maps (0-based display row index). */
export interface SelectorRuntimeDisplayMaps {
  readonly faceReferenceByRowIndex: ReadonlyMap<number, { readonly id: ReferenceId | string }>
  readonly edgeReferenceByRowIndex: ReadonlyMap<number, { readonly id: ReferenceId | string }>
  readonly vertexReferenceByRowIndex: ReadonlyMap<number, { readonly id: ReferenceId | string }>
}

/**
 * Registers the faijs-owned topology-to-display rows for one immutable Shape snapshot.
 * @param shape - immutable Shape snapshot.
 * @param rows - display rows keyed by topology kind.
 */
export function registerShapeDisplayRows(
  shape: object,
  rows: Partial<Record<TopoKeyKind, readonly DisplayRow[]>>,
): void {
  displayTables.set(shape, rows)
}

/**
 * Binds display rows directly from faijs's SelectorRuntime row-index maps so
 * topology ordinals resolve to the exact ReferenceIds used by display picking.
 * @param shape - immutable Shape snapshot matching the runtime topology snapshot.
 * @param runtime - selector runtime holding face/edge/vertex row-index Reference maps.
 */
export function registerSelectorRuntimeDisplayRows(
  shape: object,
  runtime: SelectorRuntimeDisplayMaps,
): void {
  const extract = (map: ReadonlyMap<number, { readonly id: ReferenceId | string }>): DisplayRow[] => {
    const out: DisplayRow[] = []
    for (const [ordinal0, ref] of map) {
      if (Number.isInteger(ordinal0) && ordinal0 >= 0 && ref && ref.id !== undefined) {
        out.push({ ordinal0, referenceId: ref.id as ReferenceId })
      }
    }
    return out
  }
  displayTables.set(shape, {
    face: extract(runtime.faceReferenceByRowIndex),
    edge: extract(runtime.edgeReferenceByRowIndex),
    vertex: extract(runtime.vertexReferenceByRowIndex),
  })
}

function displayReferenceId(shape: object, kind: TopoKeyKind, ordinal0: number): ReferenceId | undefined {
  const table = displayTables.get(shape)?.[kind]
  if (table === undefined) return undefined
  const row = table.find((entry) => entry.ordinal0 === ordinal0)
  return row?.referenceId
}

/**
 * Resolves a live, non-split runtime topology key to the display ReferenceId
 * owned by the given Shape snapshot (requires registered display rows).
 * @param shape - immutable Shape snapshot.
 * @param occurrenceId - occurrence label used by the display rows.
 * @param key - runtime topology key.
 * @returns the display ReferenceId, or undefined when unavailable.
 */
export function topoKeyToReferenceId(
  shape: object | undefined | null,
  occurrenceId: string,
  key: TopoKey,
): ReferenceId | undefined {
  if (shape === undefined || shape === null) return undefined
  const journal = journalOfShape(shape)
  if (journal === undefined || journal.noTracking === true) return undefined
  let normalizedRole: Role
  try {
    normalizedRole = normalizeRole(key.role, key.kind)
  } catch {
    return undefined
  }
  const entry = lookupJournalForAnchor(journal, key.kind, normalizedRole)
  if (entry.status !== 'found') return undefined
  if (entry.entity.state !== 'alive' || entry.entity.ordinals.length !== 1) return undefined
  const ordinal0 = entry.entity.ordinals[0]!
  const refId = displayReferenceId(shape, key.kind, ordinal0)
  if (refId === undefined) return undefined
  const token = snapshotTokenOf(shape)
  const rec: BridgeRecord = {
    occurrenceId,
    snapshotToken: token,
    ownerShapeWeakRef: new WeakRef(shape),
    kind: key.kind,
    ordinal0,
    key: { kind: key.kind, origin: shape as unknown as Shape, role: normalizedRole },
    refId: String(refId),
  }
  const k = recordKey(occurrenceId, token, rec.refId)
  const existing = records.get(k)
  if (existing !== undefined) records.delete(k)
  records.set(k, rec)
  trimRecords()
  return refId
}

/**
 * Resolves a display ReferenceId back to the runtime TopologyKey, but only when
 * the ReferenceId was issued for the exact same Shape snapshot object (and,
 * when provided, the same occurrenceId).
 * @param shape - immutable Shape snapshot to validate against.
 * @param refId - display ReferenceId.
 * @param occurrenceId - optional occurrence label to disambiguate multi-occurrence shapes.
 * @returns the runtime topology key, or undefined when stale/ambiguous/untracked.
 */
export function referenceIdToTopoKey(
  shape: object | undefined | null,
  refId: ReferenceId | string,
  occurrenceId?: string,
): TopoKey | undefined {
  if (shape === undefined || shape === null) return undefined
  const token = snapshotTokenOf(shape)
  const refText = String(refId)
  const matches: Array<{ mapKey: string; rec: BridgeRecord }> = []
  for (const [mapKey, rec] of records) {
    if (rec.refId !== refText) continue
    if (rec.ownerShapeWeakRef.deref() !== shape) continue
    if (rec.snapshotToken !== token) continue
    if (occurrenceId !== undefined && rec.occurrenceId !== occurrenceId) continue
    matches.push({ mapKey, rec })
  }
  if (matches.length !== 1) return undefined
  const match = matches[0]!
  const journal = journalOfShape(shape)
  if (journal === undefined || journal.noTracking === true) return undefined
  const ordinalHit = findByOrdinal(journal, match.rec.kind, match.rec.ordinal0)
  if (ordinalHit === undefined || 'ambiguous' in ordinalHit) return undefined
  const keyHit = lookupJournalForAnchor(journal, match.rec.kind, match.rec.key.role)
  if (keyHit.status !== 'found' || keyHit.entity.state !== 'alive' || keyHit.entity.ordinals.length !== 1) return undefined
  if (keyHit.entity.ordinals[0] !== match.rec.ordinal0) return undefined
  touchRecord(match.mapKey, match.rec)
  return match.rec.key
}

/**
 * Issues bridge records for every live, uniquely-ordinal topology key on one
 * Shape snapshot that has registered display rows so production runtime pickup
 * can reverse-resolve a renderer ReferenceId without host-side key enumeration.
 * @internal
 * @param shape - immutable Shape snapshot.
 * @param occurrenceId - occurrence label used by the display rows.
 */
export function seedDisplayReferences(shape: object, occurrenceId: string): void {
  const journal = journalOfShape(shape)
  if (journal === undefined || journal.noTracking === true) return
  for (const kind of ['face', 'edge', 'vertex'] as const) {
    for (const { entity } of listLiveEntries(journal, kind)) {
      if (entity.state !== 'alive' || entity.ordinals.length !== 1) continue
      topoKeyToReferenceId(shape, occurrenceId, { kind, origin: shape as unknown as Shape, role: entity.role })
    }
  }
}
