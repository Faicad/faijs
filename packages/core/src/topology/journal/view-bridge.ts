/**
 * @internal
 * Snapshot-token guarded bridge between runtime topology keys and display ReferenceIds.
 */
import { asReferenceId, type ReferenceId } from '../../identity'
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

function selectorLetter(kind: TopoKeyKind): string {
  if (kind === 'face') return 'f'
  if (kind === 'edge') return 'e'
  return 'v'
}

function makeReferenceId(kind: TopoKeyKind, ordinal0: number): ReferenceId {
  return asReferenceId(`topology|${kind}|${selectorLetter(kind)}${ordinal0 + 1}`)
}

interface DisplayRow {
  readonly ordinal0: number
  readonly referenceId: ReferenceId
}

const displayTables = new WeakMap<object, Partial<Record<TopoKeyKind, readonly DisplayRow[]>>>()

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

function displayReferenceId(shape: object, occurrenceId: string, kind: TopoKeyKind, ordinal0: number): ReferenceId | undefined {
  const table = displayTables.get(shape)?.[kind]
  if (table !== undefined) {
    const row = table.find((entry) => entry.ordinal0 === ordinal0)
    return row?.referenceId
  }
  const id = makeReferenceId(kind, ordinal0)
  void occurrenceId
  return id
}

/**
 * Resolves a live, non-split runtime topology key to the display ReferenceId
 * owned by the given Shape snapshot.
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
  const normalizedRole = normalizeRole(key.role, key.kind)
  const entry = lookupJournal(journal, key.kind, key.origin, normalizedRole)
  if (entry.status !== 'found') return undefined
  if (entry.entity.state !== 'alive' || entry.entity.ordinals.length !== 1) return undefined
  const ordinal0 = entry.entity.ordinals[0]!
  const refId = displayReferenceId(shape, occurrenceId, key.kind, ordinal0)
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