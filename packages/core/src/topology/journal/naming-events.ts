/**
 * Helpers for durable topoKey fields on naming rows.
 */
import type { Shape } from '../../shape/types'
import type { TopoKey, TopoJournal } from './types'
import { listLiveEntries } from './overlay-journal'
import { TopoRefError } from '../naming/types'

/**
 * Returns the unique live topoKey covering a 0-based ordinal of one kind.
 * The key's top-level origin is anchored to the owning current Shape.
 * @param journal - shape journal.
 * @param kind - sub-shape kind.
 * @param ordinal - 0-based ordinal.
 * @param anchorShape - current owning Shape used as the key's top-level origin.
 * @returns key, or null when untracked / split / missing.
 */
export function topoKeyForOrdinal(
  journal: TopoJournal | undefined,
  kind: 'face' | 'edge' | 'vertex',
  ordinal: number,
  anchorShape: Shape,
): TopoKey | null {
  if (!journal || journal.noTracking) return null
  const hits = listLiveEntries(journal, kind).filter(({ entity }) => entity.ordinals.includes(ordinal))
  if (hits.length !== 1) return null
  const hit = hits[0]!
  if (hit.entity.state === 'split' || hit.entity.ordinals.length > 1) return null
  return { kind, origin: anchorShape, role: hit.entity.role }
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