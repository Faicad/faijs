/**
 * Join-type mapping for occt-wasm wrapper methods.
 *
 * faijs exposes the two join types OCCT's 3D offsets implement as
 * `'arc' | 'intersection'`. The occt-wasm JS wrappers take the {@link JoinType}
 * enum values (`Arc = 0`, `Intersection = 2`), which are NOT the raw OCCT
 * `BRepOffset_Join` codes (`Intersection = 1` raw). Always pass the enum value.
 */
import type { JoinType } from 'occt-wasm'

/** Join type name shared by `cad.shell` and `cad.offset` options. */
export type OcctJoinName = 'arc' | 'intersection'

/**
 * Map a faijs join-type name to the occt-wasm `JoinType` enum value expected by
 * the wrapper methods (`shell`, `offset`, `shellWithHistory`, `offsetWithHistory`).
 *
 * @param join - the faijs join-type name.
 * @returns the occt-wasm `JoinType` enum member value.
 */
export function toOcctJoinType(join: OcctJoinName): JoinType.Arc | JoinType.Intersection {
  return (join === 'intersection' ? 2 : 0) as JoinType.Arc | JoinType.Intersection
}