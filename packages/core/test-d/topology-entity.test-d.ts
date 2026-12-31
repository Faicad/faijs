/**
 * Public type-contract checks for the current-state EntityRef / SelectorSpec
 * topology model and removed legacy exports (positive + @ts-expect-error negative).
 */
import { expectTypeOf } from 'vitest'
import type {
  EntityKind,
  EntityRef,
  EntityLocatorDTO,
  SelectorSpec,
  TopoErrorCode,
  EvolutionEdge,
  KindEvolutionMap,
  ShapeLineage,
  ShapeEvolution,
} from '@faicad/faijs'
import { entityRefOf, isEntityRef, sameEntityRef } from '@faicad/faijs/topology/entity'
import type { EntityRef as SubpathEntityRef, SelectorSpec as SubpathSelectorSpec } from '@faicad/faijs/topology/entity'
import { lineageOfShape, evolutionOf } from '@faicad/faijs/topology/evolution'

expectTypeOf<EntityKind>().toEqualTypeOf<'face' | 'edge' | 'vertex'>()
expectTypeOf<EntityRef>().toHaveProperty('shape')
expectTypeOf<EntityRef>().toHaveProperty('kind')
expectTypeOf<EntityRef>().toHaveProperty('ordinal')
expectTypeOf<EntityRef['ordinal']>().toEqualTypeOf<number>()
expectTypeOf<SelectorSpec>().toMatchTypeOf<{ kind: EntityKind; selector: string }>()
expectTypeOf<SubpathEntityRef>().toEqualTypeOf<EntityRef>()
expectTypeOf<SubpathSelectorSpec>().toEqualTypeOf<SelectorSpec>()
expectTypeOf<EntityLocatorDTO>().toHaveProperty('partKey')
expectTypeOf<EntityLocatorDTO>().toHaveProperty('kind')
expectTypeOf<TopoErrorCode>().toMatchTypeOf<string>()
expectTypeOf<EvolutionEdge>().toHaveProperty('from')
expectTypeOf<EvolutionEdge>().toHaveProperty('kindMaps')
expectTypeOf<KindEvolutionMap>().toMatchTypeOf<{ status: string }>()
expectTypeOf<ShapeLineage>().toHaveProperty('generated')
expectTypeOf<ShapeEvolution>().toHaveProperty('shape')
expectTypeOf<ShapeEvolution>().toHaveProperty('generated')
expectTypeOf(entityRefOf).returns.toEqualTypeOf<EntityRef>()
expectTypeOf(isEntityRef).returns.toEqualTypeOf<boolean>()
expectTypeOf(sameEntityRef).returns.toEqualTypeOf<boolean>()
expectTypeOf(lineageOfShape).returns.toEqualTypeOf<ShapeLineage | undefined>()
expectTypeOf(evolutionOf).returns.toEqualTypeOf<ShapeEvolution>()

// Removed legacy topology surface must not type-check.
// @ts-expect-error legacy topology/journal subpath has been removed
import type * as LegacyJournal from '@faicad/faijs/topology/journal'

// @ts-expect-error TopoKey is no longer exported from the root barrel
export type LegacyTopoKey = import('@faicad/faijs').TopoKey

// @ts-expect-error Role is no longer exported from the root barrel
export type LegacyRole = import('@faicad/faijs').Role

// @ts-expect-error ExportedTopoKey is no longer exported from the root barrel
export type LegacyExportedKey = import('@faicad/faijs').ExportedTopoKey

// @ts-expect-error cad.topo has been removed from public script API types
export type LegacyTopoCall = import('@faicad/faijs').cad.topo

void (0 as unknown as LegacyJournal | LegacyTopoKey | LegacyRole | LegacyExportedKey | LegacyTopoCall)
