/**
 * topology-journal.test-d.ts — compile-time contract checks for structured
 * topology keys, roles and the JSON boundary types.
 */
import { expectTypeOf } from 'vitest'
import type { Role, TopoKey, TopoRef, ExportedTopoKey, TopoJournal } from '@faicad/faijs/topology/journal'
import { topo, normalizeRole, encodeRole, importTopoKey } from '@faicad/faijs/topology/journal'
import type { Shape } from '@faicad/faijs'

// TopoRef is an alias of TopoKey.
expectTypeOf<TopoRef>().toEqualTypeOf<TopoKey>()

// Runtime roles are structured objects, not strings.
expectTypeOf<TopoKey['role']>().toEqualTypeOf<Role>()
expectTypeOf<Role['type']>().toEqualTypeOf<
  'named' | 'indexed' | 'instance' | 'adjacent' | 'xsect' | 'incident' | 'fillet-face' | 'fillet-rim'
>()
expectTypeOf<ExportedTopoKey['role']>().toEqualTypeOf<string>()

// @ts-expect-error runtime TopoKey.role cannot be a string
const badKey: TopoKey = { kind: 'face', origin: 'var:a', role: 'top' }
void badKey

const shape = {} as Shape
const good = topo('face', shape, { type: 'named', name: 'top' })
expectTypeOf(good).toEqualTypeOf<TopoKey>()
topo('face', 'stock:v1', { type: 'named', name: 'top' })
// @ts-expect-error kind must be face | edge | vertex
topo('solid', shape, { type: 'named', name: 'top' })
// @ts-expect-error origin must be Shape or originKey string
topo('face', 123, { type: 'named', name: 'top' })

expectTypeOf(normalizeRole({ type: 'named', name: 'top' })).toEqualTypeOf<Role>()
expectTypeOf(encodeRole({ type: 'named', name: 'top' })).toEqualTypeOf<string>()
expectTypeOf(importTopoKey({ kind: 'face', origin: 'stock:v1', role: '{}' })).toEqualTypeOf<TopoKey>()
const journal = {} as TopoJournal
expectTypeOf(journal.faceDeltas).toMatchTypeOf<ReadonlyMap<string, { role: Role; ordinals: readonly number[]; state: 'alive' | 'split' }>>()

// P3 durable TopoKey surface: edgeRef/faceRef return runtime TopoKey, not legacy refs.
import { edgeRef, faceRef, resolveTopoRef, type TopoRef, type PartNaming } from '@faicad/faijs'
import type { JournalLastOp } from '@faicad/faijs/topology/journal'
expectTypeOf<ReturnType<typeof edgeRef>>().toEqualTypeOf<TopoKey>()
expectTypeOf<ReturnType<typeof faceRef>>().toEqualTypeOf<TopoKey>()
expectTypeOf<TopoKey>().toEqualTypeOf<TopoRef>()
const keyForResolve = {} as TopoKey
const anyShapeCtx = {} as Parameters<typeof resolveTopoRef>[1]
void resolveTopoRef(keyForResolve, anyShapeCtx)
// @ts-expect-error exported JSON keys must be imported via importTopoKey before resolveTopoRef
void resolveTopoRef({ kind: 'face', origin: 'stock:v1', role: '{}' }, anyShapeCtx)
const lastOp: JournalLastOp = { op: 'fillet' }
void lastOp
expectTypeOf(journal.lastOp).toEqualTypeOf<JournalLastOp | undefined>()
const partNaming = {} as PartNaming
expectTypeOf(partNaming.vertexNaming).toMatchTypeOf<readonly { topoKey: TopoKey | null }[]>()
// @ts-expect-error vertexNaming is required on PartNaming
const badPartNaming: PartNaming = { source: 'brep', partName: partNaming.partName, faceNaming: [], edgeNaming: [] }
void badPartNaming
