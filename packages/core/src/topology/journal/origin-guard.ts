/**
 * R2.2 — runtime origin guard: derivation check and same-name non-derived
 * rebind rejection. Pure process-local metadata; no Shape import.
 */
import type { TopoJournal } from './types'
import { failTopo } from './types'
import { ancestryOf, birthIdOf } from './overlay-journal'

/**
 * Returns true when `next` derives from `previous` (its birth ancestry closure
 * contains the previous journal's birthId).
 * @param previous - earlier journal.
 * @param next - candidate derived journal.
 * @returns boolean
 */
export function isDerivedJournal(previous: TopoJournal | undefined, next: TopoJournal | undefined): boolean {
  const prevBirth = birthIdOf(previous)
  if (prevBirth === undefined || next === undefined) return false
  const ancestry = ancestryOf(next)
  return ancestry.has(prevBirth) || birthIdOf(next) === prevBirth
}

/**
 * Validates a same-name rebind of an existing top-level variable export name.
 * The new shape must derive from the previous shape, including chains that
 * start from a noTracking shape (for example a bare library part) or produce
 * a noTracking result (for example non-uniform scale). Unrelated lineages and
 * missing journals are rejected.
 * @param name - variable name whose origin would be reused.
 * @param previous - previous journal bound to `name`.
 * @param next - newly produced journal to bind to `name`.
 */
export function assertSameNameRebindIsDerived(
  name: string,
  previous: TopoJournal | undefined,
  next: TopoJournal | undefined,
): void {
  if (previous === undefined) return
  if (next === undefined || !isDerivedJournal(previous, next)) {
    failTopo(
      'E_TOPO_ORIGIN_REBIND',
      `variable ${JSON.stringify(name)} is rebound to a shape from an unrelated topology lineage`,
      'rebind only with a shape derived from the same variable',
    )
  }
}
