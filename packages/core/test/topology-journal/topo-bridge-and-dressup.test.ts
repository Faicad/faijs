import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'
import {
  topoKeyToReferenceId,
  referenceIdToTopoKey,
  registerSelectorRuntimeDisplayRows,
} from '../../src/topology/journal/view-bridge'
import { asReferenceId } from '../../src/identity'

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
    expect(topoKeyToReferenceId(base, 'o1', { kind: 'face', origin: 'var:base', role: namedRole('missing') })).toBeUndefined()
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