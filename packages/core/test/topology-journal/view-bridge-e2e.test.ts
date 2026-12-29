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
import { exportTopoKey, namedRole } from '../../src/topology/journal/role'
import type { TopoKey } from '../../src/topology/journal/types'
import { fakeOriginShape } from './_support/shape-origin'
import type { SelectorRuntime } from '../../src/topology/types'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { BrepHandle } from '../../src/brep/engine/types'
import { brepOf } from '../../src/shape'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'

async function runReal(
  script: string,
  part: string,
  registerRows = true,
): Promise<{ runtime: CadRuntime; shape: Shape; selector: SelectorRuntime }> {
  const runtime = new CadRuntime(hostPorts('node'), { cad: createApiNamespaceWithEditorOps() })
  const r = await runtime.execute(script)
  if (r.failedAt) throw new Error(r.failedAt.message)
  const shape = r.outputs.get(asPartName(part)) as Shape
  const selector = runtime.buildBrepTopology(asPartName(part))
  if (!selector) throw new Error('no selector runtime')
  if (registerRows) registerSelectorRuntimeDisplayRows(shape as unknown as object, selector)
  return { runtime, shape, selector }
}

function bboxCenter(handle: never): [number, number, number] {
  const b = getBrepApi()!.getBoundingBox(handle)
  return [(b.xmin + b.xmax) / 2, (b.ymin + b.ymax) / 2, (b.zmin + b.zmax) / 2]
}

function dist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

describe('view bridge end-to-end with real OCCT SelectorRuntime rows', () => {
  it('production runtime resolves view-picked edge refId -> TopoKey and fillet selects that edge', async () => {
    const { runtime, shape, selector } = await runReal('let part0 = cad.box(10, 20, 30)\n', 'part0', false)
    const rowIdx = 0
    const ref = selector.edgeReferenceByRowIndex.get(rowIdx)!
    const hit = findByOrdinal(journalOfShape(shape as object), 'edge', rowIdx)
    expect(hit && !('ambiguous' in hit)).toBe(true)
    if (!hit || 'ambiguous' in hit) return
    const key: TopoKey = { kind: 'edge', origin: hit.origin, role: hit.entity.role }
    // Production runtime path: registers SelectorRuntime rows internally.
    expect(runtime.resolvePickToReference('part0', 'o1', key)).toBe(ref.id)
    const picked = runtime.resolvePickedReference('part0', ref.id, 'o1')!
    expect(picked).toEqual(key)
    const api = createApiNamespaceWithEditorOps() as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
    const before = journalOfShape(shape as object)!
    const filleted = (await api.fillet!(shape, { radius: 1, edges: [picked] })) as Shape
    expect(filleted).toBeDefined()
    expect(journalOfShape(filleted as object)?.noTracking).not.toBe(true)
    expect(before.edgeDeltas.size).toBeGreaterThan(0)
    // Geometry check: the fillet produces a cylindrical face centered at the picked edge,
    // far from every neighboring box edge.
    const kernel = getBrepApi()!
    const inputSolid = brepOf(shape) as BrepHandle
    const pickedHandle = resolveTopoKey(picked, {
      shape,
      kernel,
      journal: journalOfShape(shape as object),
    })
    const pickedCenter = bboxCenter(pickedHandle as never)
    const outSolid = brepOf(filleted) as BrepHandle
    const faces = kernel.getSubShapes(outSolid, 'face')
    const cylinders = faces.filter((f) => /cylind/i.test(kernel.surfaceType(f as never)))
    expect(cylinders.length).toBe(1)
    const cylCenter = bboxCenter(cylinders[0] as never)
    expect(dist(cylCenter, pickedCenter)).toBeLessThan(2)
    const otherEdgeCenters = kernel.getSubShapes(inputSolid, 'edge')
      .filter((e) => !kernel.isSame(e as never, pickedHandle as never))
      .map((e) => bboxCenter(e as never))
    for (const c of otherEdgeCenters) expect(dist(c, cylCenter)).toBeGreaterThan(2)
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
    // Re-executing the same runtime rebuilds the Shape snapshot: the bridge
    // rejects the old refId against the new (unregistered) shape object.
    const oldHandle = resolveTopoKey(keyA, {
      shape: a.shape,
      kernel: getBrepApi()!,
      journal: journalOfShape(a.shape as object),
    })
    const oldBox = getBrepApi()!.getBoundingBox(oldHandle as never)
    const oldSpan = [oldBox.xmax - oldBox.xmin, oldBox.ymax - oldBox.ymin, oldBox.zmax - oldBox.zmin].sort((x, y) => x - y)
    const r2 = await a.runtime.execute('let part0 = cad.box(11, 11, 11)\n')
    expect(r2.failedAt).toBeUndefined()
    const rebuilt = r2.outputs.get(asPartName('part0')) as Shape
    expect(rebuilt).not.toBe(a.shape)
    expect(referenceIdToTopoKey(rebuilt, refA.id)).toBeUndefined()
    // A fresh production pick on the rebuilt snapshot resolves through the new
    // shape's own journal/bridge, never reusing the previous snapshot's records.
    const newKey = a.runtime.resolvePickedReference('part0', refA.id, 'o1')
    expect(newKey).toBeDefined()
    const newHandle = resolveTopoKey(newKey!, {
      shape: rebuilt,
      kernel: getBrepApi()!,
      journal: journalOfShape(rebuilt as object),
    })
    const newBox = getBrepApi()!.getBoundingBox(newHandle as never)
    const newSpan = [newBox.xmax - newBox.xmin, newBox.ymax - newBox.ymin, newBox.zmax - newBox.zmin].sort((x, y) => x - y)
    expect(newSpan).not.toEqual(oldSpan)
  }, 120_120)

  it('handleViewBridgeRpc accepts only plain-data requests and returns structured results', async () => {
    const { runtime, shape, selector } = await runReal('let part0 = cad.box(12, 8, 6)\n', 'part0')
    const ref = selector.edgeReferenceByRowIndex.get(2)!
    const picked = runtime.resolvePickedReference('part0', ref.id, 'o1')!
    expect(picked).toBeDefined()
    const expectedHandle = resolveTopoKey(picked, {
      shape,
      kernel: getBrepApi()!,
      journal: journalOfShape(shape as object),
    })
    const listed = getBrepApi()!.getSubShapes(brepOf(shape) as BrepHandle, 'edge')
    expect(listed.some((h) => getBrepApi()!.isSame(h, expectedHandle as never))).toBe(true)
    // Main-thread-facing requests/results are plain cloneable ExportedTopoKey DTOs.
    const exportedPicked = exportTopoKey(picked)
    const reqKey = {
      op: 'topoKeyToReferenceId' as const,
      partKey: 'part0',
      occurrenceId: 'o1',
      key: exportedPicked,
    }
    expect(JSON.parse(JSON.stringify(reqKey))).toEqual(reqKey)
    const toRef = runtime.handleViewBridgeRpc(reqKey)
    expect(toRef.ok).toBe(true)
    if (!toRef.ok) return
    expect(toRef.result).toBe(ref.id)
    const toKey = runtime.handleViewBridgeRpc({
      op: 'referenceIdToTopoKey',
      partKey: 'part0',
      refId: String(toRef.result),
      occurrenceId: 'o1',
    })
    expect(toKey.ok).toBe(true)
    if (!toKey.ok) return
    expect(toKey.result).toEqual(exportedPicked)
    // Missing/invalid requests never throw across the RPC boundary.
    const bad = runtime.handleViewBridgeRpc({ op: 'nope' } as never)
    expect(bad).toMatchObject({ ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID' })
    const badRef = runtime.handleViewBridgeRpc({ op: 'referenceIdToTopoKey', partKey: 1, refId: 'x' } as never)
    expect(badRef).toMatchObject({ ok: false, code: 'E_VIEW_BRIDGE_RPC_INVALID' })
    expect(runtime.handleViewBridgeRpc({ op: 'referenceIdToTopoKey', partKey: 'part0', refId: 'topology|edge|missing' }))
      .toEqual({ ok: true, result: null })
  }, 120_000)

  it('split and untracked entries resolve undefined in both directions after a real registration', async () => {
    const { shape, selector } = await runReal('let part0 = cad.box(5, 5, 5)\n', 'part0')
    const liveRole = namedRole('live')
    const splitRole = namedRole('split-edge')
    const testOrigin = fakeOriginShape('top')
    const journal = createBirthJournal({
      origin: testOrigin,
      edges: [
        { role: liveRole, ordinals: [0] },
        { role: splitRole, ordinals: [1, 2] },
      ],
    })
    setJournalOfShape(shape as unknown as object, journal)
    registerSelectorRuntimeDisplayRows(shape as unknown as object, selector)
    const liveKey: TopoKey = { kind: 'edge', origin: testOrigin, role: liveRole }
    const liveRef = topoKeyToReferenceId(shape, 'o1', liveKey)!
    expect(liveRef).toBeDefined()
    // The reverse result anchors its top-level origin to the queried current Shape.
    expect(referenceIdToTopoKey(shape, liveRef)).toEqual({ kind: 'edge', origin: shape, role: liveRole })
    const splitKey: TopoKey = { kind: 'edge', origin: testOrigin, role: splitRole }
    expect(topoKeyToReferenceId(shape, 'o1', splitKey)).toBeUndefined()
    // Reverse: ordinal 1 -> display row 1 exists, but journal ordinal is split => undefined.
    expect(referenceIdToTopoKey(shape, selector.edgeReferenceByRowIndex.get(1)!.id)).toBeUndefined()
    setJournalOfShape(shape as unknown as object, createNoTrackingJournal())
    expect(topoKeyToReferenceId(shape, 'o1', liveKey)).toBeUndefined()
    expect(referenceIdToTopoKey(shape, liveRef)).toBeUndefined()
  }, 120_000)
})
