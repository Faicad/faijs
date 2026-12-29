/**
 * Pure runtime topology-key constructor.
 * `cad.topo` delegates here; the module belongs to topology/journal so
 * library consumers can import it without going through the api facade.
 */
import type { Shape } from '../../shape/types'
import type { Role, TopoKey, TopoKeyKind } from './types'
import { failTopo } from './types'
import { assertTopoKind, normalizeRole, roleIndexKey } from './role'
import { assertRuntimeOriginShape } from './origin-validation'
import { shapeVariableNameOf } from './origin'
import { findByRole, listLiveEntries } from './overlay-journal'
import { journalOfShape } from './shape-journal'

function originLabel(origin: FeatureOriginValue): string {
  return shapeVariableNameOf(origin) ?? '<anonymous>'
}

type FeatureOriginValue = Shape

/**
 * Constructs a runtime durable topology key.
 * The returned key's top-level `origin` is anchored to the queried Shape (the
 * current Shape), not to the internal journal bucket origin.
 * @param kind - sub-shape kind.
 * @param origin - Shape object evaluated from a script Shape variable (never a string).
 * @param role - structured Role object.
 * @returns canonical runtime TopoKey whose top-level origin is the queried Shape object.
 */
export function topo(kind: TopoKeyKind, origin: Shape, role: Role): TopoKey {
  assertTopoKind(kind)
  assertRuntimeOriginShape(origin)
  if (typeof role === 'string') {
    failTopo(
      'E_TOPO_ROLE_INVALID',
      "role must be a structured Role object at runtime (e.g. { type: 'named', name: 'top' }); strings are only for exported JSON",
    )
  }
  const canonicalRole = normalizeRole(role, kind)
  const journal = journalOfShape(origin)
  if (!journal || journal.noTracking) {
    failTopo(
      'E_TOPO_NO_ROLE_TABLE',
      'topo: shape has no topology journal (no-tracking); anonymous shapes have no persistent identity — assign the op result to a script Shape variable',
    )
  }
  const matches = findByRole(journal, kind, canonicalRole)
  if (matches.length === 0) {
    const candidates = listLiveEntries(journal, kind).slice(0, 20)
    const summary = candidates.length > 0
      ? candidates.map((m) => `${originLabel(m.origin)} ${roleIndexKey(m.entity.role)}`).join('; ')
      : '<none>'
    failTopo('E_TOPO_NOT_FOUND', `topo: no ${kind} role ${roleIndexKey(canonicalRole)} in shape journal; available: ${summary}`)
  }
  if (matches.length > 1) {
    const origins = [...new Set(matches.map((m) => originLabel(m.origin)))].join(', ')
    failTopo(
      'E_TOPO_AMBIGUOUS',
      `topo: role ${roleIndexKey(canonicalRole)} exists under multiple origins: ${origins}`,
      'pass the concrete source Shape (e.g. a or b) as the second argument',
    )
  }
  const only = matches[0]!
  return { kind, origin, role: only.entity.role }
}
