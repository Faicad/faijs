/**
 * Pure runtime topology-key constructor.
 * `cad.topo` delegates here; the module belongs to topology/journal so
 * library consumers can import it without going through the api facade.
 */
import type { Shape } from '../../shape/types'
import type { Role, TopoKey, TopoKeyKind } from './types'
import { failTopo } from './types'
import { assertTopoKind, normalizeRole, roleIndexKey } from './role'
import { assertValidOriginKey } from './origin'
import { findByRole, listLiveEntries } from './overlay-journal'
import { journalOfShape } from './shape-journal'

function isShapeLike(value: unknown): value is Shape {
  return !!value && typeof value === 'object'
}

/**
 * Constructs a runtime durable topology key.
 * @param kind - sub-shape kind.
 * @param origin - shape object (resolved against its journal) or explicit originKey string.
 * @param role - structured Role object.
 * @returns canonical runtime TopoKey.
 */
export function topo(kind: TopoKeyKind, origin: Shape | string, role: Role): TopoKey {
  assertTopoKind(kind)
  if (typeof role === 'string') {
    failTopo(
      'E_TOPO_ROLE_INVALID',
      "role must be a structured Role object at runtime (e.g. { type: 'named', name: 'top' }); strings are only for exported JSON",
    )
  }
  const canonicalRole = normalizeRole(role, kind)
  if (typeof origin === 'string') {
    assertValidOriginKey(origin)
    return { kind, origin, role: canonicalRole }
  }
  if (!isShapeLike(origin)) {
    failTopo('E_TOPO_ORIGIN_INVALID', 'origin must be a Shape or an explicit originKey string')
  }
  const journal = journalOfShape(origin)
  if (!journal || journal.noTracking) {
    failTopo(
      'E_TOPO_NO_ROLE_TABLE',
      'topo: shape has no topology journal (no-tracking); anonymous shapes have no persistent identity — assign it to a variable or pass an explicit originKey',
    )
  }
  const matches = findByRole(journal, kind, canonicalRole)
  if (matches.length === 0) {
    const candidates = listLiveEntries(journal, kind).slice(0, 20)
    const summary = candidates.length > 0
      ? candidates.map((m) => `${m.origin} ${roleIndexKey(m.entity.role)}`).join('; ')
      : '<none>'
    failTopo('E_TOPO_NOT_FOUND', `topo: no ${kind} role ${roleIndexKey(canonicalRole)} in shape journal; available: ${summary}`)
  }
  if (matches.length > 1) {
    const origins = [...new Set(matches.map((m) => m.origin))].join(', ')
    failTopo(
      'E_TOPO_AMBIGUOUS',
      `topo: role ${roleIndexKey(canonicalRole)} exists under multiple origins: ${origins}`,
      'pass the concrete source shape (e.g. a or b) as the second argument, or use an explicit originKey string',
    )
  }
  const only = matches[0]!
  return { kind, origin: only.origin, role: only.entity.role }
}