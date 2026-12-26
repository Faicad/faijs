/**
 * @internal
 * Snapshot-token guarded bridge between runtime topology keys and display ReferenceIds.
 */
import type { ReferenceId } from '../../identity'
import type { TopoKey, TopoKeyKind } from './types'
import { lookupJournal, findByOrdinal } from './overlay-journal'
import { journalOfShape } from './shape-journal'
import { normalizeRole } from './role'
import type { Role } from './types'

const snapshotTokens = new WeakMap<object, string>()
let snapshotCounter = 0
const MAX_BRIDGE_ENTRIES = 4096

interface BridgeRecord {
  readonly snapshotToken: string
  readonly ownerShape: object
  readonly kind: TopoKeyKind
  readonly ordinal0: number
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

function trimRecords(): void {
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
  void occurrenceId
  const journal = journalOfShape(shape)
  if (journal === undefined || journal.noTracking === true) return undefined
  const normalizedRole = normalizeRole(key.role, key.kind)
  const entry = lookupJournal(journal, key.kind, key.origin, normalizedRole)
  if (entry.status !== 'found') return undefined
  if (entry.entity.state !== 'alive' || entry.entity.ordinals.length !== 1) return undefined
  const ordinal0 = entry.entity.ordinals[0]!
  const refId = displayReferenceId(shape, key.kind, ordinal0)
  if (refId === undefined) return undefined
  const token = snapshotTokenOf(shape)
  records.set(refId, { snapshotToken: token, ownerShape: shape, kind: key.kind, ordinal0 })
  trimRecords()
  return refId
}

/**
 * Resolves a display ReferenceId back to the runtime TopologyKey, but only when
 * the ReferenceId was issued for the exact same Shape snapshot object.
 * @param shape - immutable Shape snapshot to validate against.
 * @param refId - display ReferenceId.
 * @returns the runtime topology key, or undefined when stale/ambiguous/untracked.
 */
export function referenceIdToTopoKey(
  shape: object | undefined | null,
  refId: ReferenceId | string,
): TopoKey | undefined {
  if (shape === undefined || shape === null) return undefined
  const record = records.get(String(refId))
  if (record === undefined) return undefined
  if (record.ownerShape !== shape) return undefined
  if (record.snapshotToken !== snapshotTokenOf(shape)) return undefined
  const journal = journalOfShape(shape)
  if (journal === undefined || journal.noTracking === true) return undefined
  const match = findByOrdinal(journal, record.kind, record.ordinal0)
  if (match === undefined || 'ambiguous' in match) return undefined
  return {
    kind: record.kind,
    origin: match.origin,
    role: match.entity.role as Role,
  }
}