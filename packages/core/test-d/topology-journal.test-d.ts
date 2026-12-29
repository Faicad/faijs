/**
 * topology-journal.test-d.ts — compile-time contract checks for structured
 * topology keys, roles and the JSON boundary types.
 */
import { expectTypeOf } from 'vitest'
import type { Role, TopoKey, TopoRef, ExportedTopoKey, TopoJournal, FeatureOrigin } from '@faicad/faijs/topology/journal'
import {
  topo, normalizeRole, encodeRole, decodeRole, exportTopoKey, importTopoKey,
} from '@faicad/faijs/topology/journal'
import type { Shape } from '@faicad/faijs'

// TopoRef is an alias of TopoKey.
expectTypeOf<TopoRef>().toEqualTypeOf<TopoKey>()

// Runtime origin is the Shape object itself; only ExportedTopoKey.origin is a string.
expectTypeOf<FeatureOrigin>().toEqualTypeOf<Shape>()
expectTypeOf<TopoKey['origin']>().toEqualTypeOf<Shape>()
expectTypeOf<ExportedTopoKey['origin']>().toEqualTypeOf<string>()
expectTypeOf<TopoKey['role']>().toEqualTypeOf<Role>()
expectTypeOf<Role['type']>().toEqualTypeOf<
  'named' | 'indexed' | 'instance' | 'adjacent' | 'xsect' | 'incident' | 'fillet-face' | 'fillet-rim'
>()
expectTypeOf<ExportedTopoKey['role']>().toEqualTypeOf<string>()

const shape = {} as Shape
// @ts-expect-error runtime TopoKey.origin cannot be a string
const badKey: TopoKey = { kind: 'face', origin: 'var:a', role: { type: 'named', name: 'top' } }
void badKey

const good = topo('face', shape, { type: 'named', name: 'top' })
expectTypeOf(good).toEqualTypeOf<TopoKey>()
// @ts-expect-error origin must be a Shape object, never a string or originKey
topo('face', 'stock:v1', { type: 'named', name: 'top' })
// @ts-expect-error kind must be face | edge | vertex
topo('solid', shape, { type: 'named', name: 'top' })
// @ts-expect-error origin must be a Shape object
topo('face', 123, { type: 'named', name: 'top' })

expectTypeOf(normalizeRole({ type: 'named', name: 'top' })).toEqualTypeOf<Role>()
expectTypeOf(encodeRole({ type: 'named', name: 'top' }, () => 'part0')).toEqualTypeOf<string>()
// @ts-expect-error encodeRole requires a Shape -> export-name converter
encodeRole({ type: 'named', name: 'top' })
expectTypeOf(decodeRole('{"type":"named","name":"top"}', () => undefined)).toEqualTypeOf<Role>()
expectTypeOf(exportTopoKey(good)).toEqualTypeOf<ExportedTopoKey>()
const resolver = (name: string): Shape | undefined => (name === 'part0' ? shape : undefined)
expectTypeOf(importTopoKey({ kind: 'face', origin: 'part0', role: '{}' }, resolver)).toEqualTypeOf<TopoKey>()
// @ts-expect-error importTopoKey requires a Shape resolver
importTopoKey({ kind: 'face', origin: 'part0', role: '{}' })
const journal = {} as TopoJournal
expectTypeOf(journal.faceDeltas).toMatchTypeOf<ReadonlyMap<Shape, ReadonlyMap<string, { role: Role; ordinals: readonly number[]; state: 'alive' | 'split' }>>>()

// P3 durable TopoKey surface: edgeRef/faceRef return runtime TopoKey, not legacy refs.
import { edgeRef, faceRef, resolveTopoRef, type PartNaming } from '@faicad/faijs'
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
