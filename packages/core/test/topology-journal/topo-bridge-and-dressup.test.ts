import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { journalOfShape, setJournalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, lookupJournal, createBirthJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'
import {
  topoKeyToReferenceId,
  referenceIdToTopoKey,
  registerSelectorRuntimeDisplayRows,
} from '../../src/topology/journal/view-bridge'
import { asReferenceId } from '../../src/identity'
import { fakeOriginShape } from './_support/shape-origin'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r
}

describe('topology journal view bridge', () => {
  it('round-trips a live key and rejects stale snapshots', async () => {
    const r = await run(`
const base = cad.box(10, 20, 30)
const key = cad.topo('face', base, { type: 'named', name: 'top' })
const rebuilt = cad.translate(base, [1, 0, 0])
`)
    const base = r.outputs!.get('base') as Shape
    const rebuilt = r.outputs!.get('rebuilt') as Shape
    const key = r.activeValues!.get('key') as TopoKey
    // Without registered display rows the bridge must not fabricate ReferenceIds.
    expect(topoKeyToReferenceId(base, 'o1', key)).toBeUndefined()
    const baseJournal = journalOfShape(base)!
    const topHit = lookupJournal(baseJournal, key.kind, key.origin, key.role)
    expect(topHit.status).toBe('found')
    if (topHit.status !== 'found') return
    const topOrdinal0 = topHit.entity.ordinals[0]!
    const customRowId = asReferenceId('topology|face|o1.f7')
    registerSelectorRuntimeDisplayRows(base, {
      faceReferenceByRowIndex: new Map([[topOrdinal0, { id: customRowId }]]),
      edgeReferenceByRowIndex: new Map(),
      vertexReferenceByRowIndex: new Map(),
    })
    const refId = topoKeyToReferenceId(base, 'o1', key)
    expect(refId).toBe(customRowId)
    expect(referenceIdToTopoKey(base, refId!)).toEqual(key)
    expect(referenceIdToTopoKey(rebuilt, refId!)).toBeUndefined()
  }, 120_000)

  it('returns undefined for split entries in both directions', () => {
    const shape = {}
    const splitRole = namedRole('e1')
    const splitOrigin = fakeOriginShape('top')
    const journal = createBirthJournal({
      origin: splitOrigin,
      edges: [{ role: splitRole, ordinals: [0, 1] }],
    })
    setJournalOfShape(shape, journal)
    registerSelectorRuntimeDisplayRows(shape, {
      faceReferenceByRowIndex: new Map(),
      edgeReferenceByRowIndex: new Map([[0, { id: asReferenceId('topology|edge|o1.e0') }], [1, { id: asReferenceId('topology|edge|o1.e1') }]]),
      vertexReferenceByRowIndex: new Map(),
    })
    const key: TopoKey = { kind: 'edge', origin: splitOrigin, role: splitRole }
    expect(topoKeyToReferenceId(shape, 'o1', key)).toBeUndefined()
    expect(referenceIdToTopoKey(shape, asReferenceId('topology|edge|o1.e0'))).toBeUndefined()
  })

  it('evicts the oldest bridge record when capacity is exceeded', () => {
    const shape = {}
    const count = 4100
    const capacityOrigin = fakeOriginShape('top')
    const faces = Array.from({ length: count }, (_, i) => ({ role: namedRole(`f${i}`), ordinal: i }))
    setJournalOfShape(shape, createBirthJournal({ origin: capacityOrigin, faces }))
    const rows = new Map<number, { id: ReturnType<typeof asReferenceId> }>()
    for (let i = 0; i < count; i++) rows.set(i, { id: asReferenceId(`topology|face|o1.f${i}`) })
    registerSelectorRuntimeDisplayRows(shape, {
      faceReferenceByRowIndex: rows,
      edgeReferenceByRowIndex: new Map(),
      vertexReferenceByRowIndex: new Map(),
    })
    const keyOf = (i: number): TopoKey => ({ kind: 'face', origin: shape as unknown as Shape, role: namedRole(`f${i}`) })
    const firstRef = topoKeyToReferenceId(shape, 'o1', keyOf(0))!
    expect(firstRef).toBeDefined()
    for (let i = 1; i < 4100; i++) expect(topoKeyToReferenceId(shape, 'o1', keyOf(i))).toBeDefined()
    const lastRef = topoKeyToReferenceId(shape, 'o1', keyOf(4099))!
    expect(referenceIdToTopoKey(shape, lastRef)).toEqual(keyOf(4099))
    expect(referenceIdToTopoKey(shape, firstRef)).toBeUndefined()
  })

  it('refreshes LRU order on read (old key read once survives while second-oldest is evicted)', () => {
    const shape = {}
    const capacity = 4096
    const origin = fakeOriginShape('top')
    const faces = Array.from({ length: capacity + 1 }, (_, i) => ({ role: namedRole(`f${i}`), ordinal: i }))
    setJournalOfShape(shape, createBirthJournal({ origin, faces }))
    const rows = new Map<number, { id: ReturnType<typeof asReferenceId> }>()
    for (let i = 0; i <= capacity; i++) rows.set(i, { id: asReferenceId(`topology|face|o1.f${i}`) })
    registerSelectorRuntimeDisplayRows(shape, {
      faceReferenceByRowIndex: rows,
      edgeReferenceByRowIndex: new Map(),
      vertexReferenceByRowIndex: new Map(),
    })
    const keyOf = (i: number): TopoKey => ({ kind: 'face', origin: shape as unknown as Shape, role: namedRole(`f${i}`) })
    for (let i = 0; i < capacity; i++) expect(topoKeyToReferenceId(shape, 'o1', keyOf(i))).toBeDefined()
    const firstRef = topoKeyToReferenceId(shape, 'o1', keyOf(0))!
    // Read key 0 again: refresh its recency so key 1 is now the LRU victim.
    expect(referenceIdToTopoKey(shape, firstRef)).toEqual(keyOf(0))
    expect(topoKeyToReferenceId(shape, 'o1', keyOf(capacity))).toBeDefined()
    expect(referenceIdToTopoKey(shape, firstRef)).toEqual(keyOf(0))
    expect(referenceIdToTopoKey(shape, asReferenceId(`topology|face|o1.f1`))).toBeUndefined()
  })

  it('returns undefined for untracked shapes and missing keys', async () => {
    const r = await run(`
const imported = cad.translate(cad.box(2, 2, 2), [0, 0, 0])
const base = cad.box(2, 2, 2)
const key = cad.topo('face', base, { type: 'named', name: 'top' })
`)
    const imported = r.outputs!.get('imported') as Shape
    const base = r.outputs!.get('base') as Shape
    const key = r.activeValues!.get('key') as TopoKey
    expect(journalOfShape(imported)?.noTracking).toBe(true)
    expect(topoKeyToReferenceId(imported, 'o1', key)).toBeUndefined()
    expect(topoKeyToReferenceId(base, 'o1', { kind: 'face', origin: base, role: namedRole('missing') })).toBeUndefined()
  }, 120_000)
})

describe('fillet rim role derivation', () => {
  it('creates fillet-rim edge roles for a single filleted edge', async () => {
    const r = await run(`
const base = cad.box(10, 10, 10)
const edge = cad.topo('edge', base, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'top' }, { type: 'named', name: 'front' }],
})
const rounded = cad.fillet(base, { radius: 1, edges: [edge] })
`)
    const rounded = r.outputs!.get('rounded') as Shape
    const journal = journalOfShape(rounded)!
    const edgeRoles = listLiveEntries(journal, 'edge').map((e) => e.entity.role)
    expect(edgeRoles.some((role) => role.type === 'fillet-rim')).toBe(true)
  }, 120_000)
})