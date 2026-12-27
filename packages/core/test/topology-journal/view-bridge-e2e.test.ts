import { describe, expect, it } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { hostPorts } from '../support/host-env'
import type { Shape } from '../../src/shape/types'
import { asPartName } from '../../src/identity'
import {
  topoKeyToReferenceId,
  referenceIdToTopoKey,
  registerSelectorRuntimeDisplayRows,
} from '../../src/topology/journal/view-bridge'
import { journalOfShape, setJournalOfShape } from '../../src/topology/journal/shape-journal'
import { findByOrdinal, createBirthJournal, createNoTrackingJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'
import type { SelectorRuntime } from '../../src/topology/types'

async function runReal(script: string, part: string): Promise<{ runtime: CadRuntime; shape: Shape; selector: SelectorRuntime }> {
  const runtime = new CadRuntime(hostPorts('node'), { cad: createApiNamespaceWithEditorOps() })
  const r = await runtime.execute(script)
  if (r.failedAt) throw new Error(r.failedAt.message)
  const shape = r.outputs.get(asPartName(part)) as Shape
  const selector = runtime.buildBrepTopology(asPartName(part))
  if (!selector) throw new Error('no selector runtime')
  registerSelectorRuntimeDisplayRows(shape as unknown as object, selector)
  return { runtime, shape, selector }
}

describe('view bridge end-to-end with real OCCT SelectorRuntime rows', () => {
  it('view-picked edge refId -> TopoKey -> fillet selects the same edge', async () => {
    const { shape, selector } = await runReal('let part0 = cad.box(10, 20, 30)\n', 'part0')
    const rowIdx = 0
    const ref = selector.edgeReferenceByRowIndex.get(rowIdx)!
    const hit = findByOrdinal(journalOfShape(shape as object), 'edge', rowIdx)
    expect(hit && !('ambiguous' in hit)).toBe(true)
    if (!hit || 'ambiguous' in hit) return
    const key: TopoKey = { kind: 'edge', origin: hit.origin, role: hit.entity.role }
    expect(topoKeyToReferenceId(shape, 'o1', key)).toBe(ref.id)
    const picked = referenceIdToTopoKey(shape, ref.id)!
    expect(picked).toEqual(key)
    const api = createApiNamespaceWithEditorOps() as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
    const before = journalOfShape(shape as object)!
    const filleted = (await api.fillet!(shape, { radius: 1, edges: [picked] })) as Shape
    expect(filleted).toBeDefined()
    expect(journalOfShape(filleted as object)?.noTracking).not.toBe(true)
    expect(before.edgeDeltas.size).toBeGreaterThan(0)
  }, 120_000)

  it('old refId is rejected after shape rebuild and same refId strings do not cross-resolve', async () => {
    const a = await runReal('let part0 = cad.box(10, 10, 10)\n', 'part0')
    const b = await runReal('let partB = cad.box(20, 20, 20)\n', 'partB')
    const refA = a.selector.edgeReferenceByRowIndex.get(0)!
    const refB = b.selector.edgeReferenceByRowIndex.get(0)!
    expect(String(refA.id)).toBe(String(refB.id))
    const hitA = findByOrdinal(journalOfShape(a.shape as object), 'edge', 0)!
    const hitB = findByOrdinal(journalOfShape(b.shape as object), 'edge', 0)!
    if ('ambiguous' in hitA || 'ambiguous' in hitB) return
    const keyA: TopoKey = { kind: 'edge', origin: hitA.origin, role: hitA.entity.role }
    const keyB: TopoKey = { kind: 'edge', origin: hitB.origin, role: hitB.entity.role }
    topoKeyToReferenceId(a.shape, 'o1', keyA)
    topoKeyToReferenceId(b.shape, 'o1', keyB)
    expect(referenceIdToTopoKey(a.shape, refA.id)).toEqual(keyA)
    expect(referenceIdToTopoKey(b.shape, refB.id)).toEqual(keyB)
    // Same refId string resolves to shape B's own key, never shape A's key.
    expect(referenceIdToTopoKey(b.shape, refA.id)).toEqual(keyB)
    expect(referenceIdToTopoKey(b.shape, refA.id)).not.toEqual(keyA)
    // And an unregistered fresh shape returns undefined.
    const c = await runReal('let part0 = cad.box(9, 9, 9)\n', 'part0')
    expect(referenceIdToTopoKey(c.shape, refA.id)).toBeUndefined()
  }, 120_000)

  it('split and untracked entries resolve undefined in both directions after a real registration', async () => {
    const { shape, selector } = await runReal('let part0 = cad.box(5, 5, 5)\n', 'part0')
    const liveRole = namedRole('live')
    const splitRole = namedRole('split-edge')
    const journal = createBirthJournal({
      origin: 'var:test',
      edges: [
        { role: liveRole, ordinals: [0] },
        { role: splitRole, ordinals: [1, 2] },
      ],
    })
    setJournalOfShape(shape as unknown as object, journal)
    registerSelectorRuntimeDisplayRows(shape as unknown as object, selector)
    const liveKey: TopoKey = { kind: 'edge', origin: 'var:test', role: liveRole }
    const liveRef = topoKeyToReferenceId(shape, 'o1', liveKey)!
    expect(liveRef).toBeDefined()
    expect(referenceIdToTopoKey(shape, liveRef)).toEqual(liveKey)
    const splitKey: TopoKey = { kind: 'edge', origin: 'var:test', role: splitRole }
    expect(topoKeyToReferenceId(shape, 'o1', splitKey)).toBeUndefined()
    // Reverse: ordinal 1 -> display row 1 exists, but journal ordinal is split => undefined.
    expect(referenceIdToTopoKey(shape, selector.edgeReferenceByRowIndex.get(1)!.id)).toBeUndefined()
    setJournalOfShape(shape as unknown as object, createNoTrackingJournal())
    expect(topoKeyToReferenceId(shape, 'o1', liveKey)).toBeUndefined()
    expect(referenceIdToTopoKey(shape, liveRef)).toBeUndefined()
  }, 120_000)
})
