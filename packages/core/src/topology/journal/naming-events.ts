/**
 * Helpers for durable topoKey fields on naming rows.
 */
import type { TopoKey, TopoJournal } from './types'
import { listLiveEntries } from './overlay-journal'
import { TopoRefError } from '../naming/types'

/**
 * Returns the unique live topoKey covering a 0-based ordinal of one kind.
 * @param journal - shape journal.
 * @param kind - sub-shape kind.
 * @param ordinal - 0-based ordinal.
 * @returns key, or null when untracked / split / missing.
 */
export function topoKeyForOrdinal(
  journal: TopoJournal | undefined,
  kind: 'face' | 'edge' | 'vertex',
  ordinal: number,
): TopoKey | null {
  if (!journal || journal.noTracking) return null
  const hits = listLiveEntries(journal, kind).filter(({ entity }) => entity.ordinals.includes(ordinal))
  if (hits.length !== 1) return null
  const hit = hits[0]!
  if (hit.entity.state === 'split' || hit.entity.ordinals.length > 1) return null
  return { kind, origin: hit.origin, role: hit.entity.role }
}

/**
 * Captures a durable TopoKey from a naming row.
 * @param row - naming row carrying topoKey.
 * @param kind - expected kind.
 * @returns the topoKey.
 */
export function captureTopoKeyFromNamingRow(
  row: { readonly topoKey?: TopoKey | null },
  kind?: 'face' | 'edge' | 'vertex',
): TopoKey {
  const key = row.topoKey
  if (!key) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', kind ?? 'face', 'naming row has no durable topology key (untracked or split)')
  }
  return key
}