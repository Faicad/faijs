import { describe, expect, it, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName, asReferenceId } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { Shape } from '../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import {
  ROLE_KIND_MATRIX,
  namedRole,
  indexedRole,
  instanceRole,
  adjacentRole,
  xsectRole,
  incidentRole,
  filletFaceRole,
  filletRimRole,
  normalizeRole,
  normalizeTopoKey,
  exportTopoKey,
  importTopoKey,
} from '../../src/topology/journal/role'
import { normalizeExportedOriginName, assertRuntimeOriginShape } from '../../src/topology/journal/origin'
import type { JournalLastOp, Role, TopoJournal, TopoKey, TopoKeyKind } from '../../src/topology/journal/types'
import { createBirthJournal, listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { journalOfShape, setJournalOfShape } from '../../src/topology/journal/shape-journal'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import { registerSelectorRuntimeDisplayRows, topoKeyToReferenceId, referenceIdToTopoKey } from '../../src/topology/journal/view-bridge'
import { toRuntimeEdgeTopoKey } from '../../src/api/internal/resolve-edge-inputs'
import { faceRef } from '../../src/api/face-ref'
import { edgeRef } from '../../src/api/edge-ref'
import { resolveTopoRef } from '../../src/topology/naming/resolver'
import { buildShapeResolutionContext } from '../../src/api/topo-resolve'
import { captureTopoRef, buildPartNaming } from '../../src/topology/naming'
import { fakeOriginShape } from './_support/shape-origin'

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (err) {
    expect((err as { code?: string }).code).toBe(code)
    return
  }
  throw new Error(`expected error code ${code}`)
}

function keyForKind(kind: TopoKeyKind, origin: Shape, role: Role): TopoKey {
  return { kind, origin, role }
}

const originA = fakeOriginShape('top')
const nestedEdgeKey: TopoKey = keyForKind('edge', originA, namedRole('edge0'))
const nestedEdgeKeyB: TopoKey = keyForKind('edge', originA, namedRole('edge1'))
const nestedFaceKeyA: TopoKey = keyForKind('face', originA, namedRole('left'))
const nestedFaceKeyB: TopoKey = keyForKind('face', originA, namedRole('right'))

const ALL_ROLE_SAMPLES: Record<Role['type'], Role> = {
  named: namedRole('top'),
  indexed: indexedRole('wall', 2),
  instance: instanceRole(instanceRole(namedRole('top'), 0), 1),
  adjacent: adjacentRole([namedRole('left'), namedRole('right')]),
  xsect: xsectRole(nestedFaceKeyA, nestedFaceKeyB),
  incident: incidentRole([nestedEdgeKey, nestedEdgeKeyB]),
  'fillet-face': filletFaceRole(nestedEdgeKey),
  'fillet-rim': filletRimRole(nestedEdgeKey, 'a'),
}

describe('review closure: 8x3 Role/kind matrix, origin validation and Shape-keyed ledger', () => {
  it('pins the complete 8x3 compatibility matrix in code and rejects disallowed pairs', () => {
    expect(ROLE_KIND_MATRIX).toEqual({
      face: ['named', 'indexed', 'instance', 'fillet-face'],
      edge: ['named', 'indexed', 'instance', 'adjacent', 'xsect', 'fillet-rim'],
      vertex: ['named', 'indexed', 'instance', 'adjacent', 'incident'],
    })
    const types = Object.keys(ALL_ROLE_SAMPLES) as Role['type'][]
    expect(types).toHaveLength(8)
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      for (const type of types) {
        const role: Role = type === 'adjacent' && kind === 'vertex'
          ? adjacentRole([namedRole('left'), namedRole('right'), namedRole('front')])
          : ALL_ROLE_SAMPLES[type]
        if (ROLE_KIND_MATRIX[kind].includes(type)) {
          expect(normalizeRole(role, kind).type).toBe(type)
        } else {
          expectCode(() => normalizeRole(role, kind), 'E_TOPO_ROLE_INVALID')
        }
      }
    }
  })

  it('separates exported variable names from runtime Shape origins', () => {
    expect(normalizeExportedOriginName('myVar')).toBe('myVar')
    expect(normalizeExportedOriginName('_x2$ok')).toBe('_x2$ok')
    for (const bad of ['', 'stmt:x', 'var:x', '1bad:x', 'bad key:x', 'a\u0000:b', 'fcstd:Box001']) {
      expectCode(() => normalizeExportedOriginName(bad), 'E_TOPO_ORIGIN_INVALID')
    }
    expectCode(() => normalizeExportedOriginName('s12'), 'E_TOPO_ORIGIN_LEGACY')
    expect(() => assertRuntimeOriginShape(originA)).not.toThrow()
    for (const bad of ['var:myVar', 'fc:part-1', 'stmt:x', 's12', 'pad', '', { type: 'variable', name: 'x' }, null]) {
      expectCode(() => assertRuntimeOriginShape(bad), bad === 's12' ? 'E_TOPO_ORIGIN_LEGACY' : 'E_TOPO_ORIGIN_INVALID')
    }

    const encodedRole = JSON.stringify(namedRole('top'))
    for (const badOrigin of ['stmt:x', '1bad:x', 'var:1bad']) {
      expectCode(
        () => importTopoKey({ kind: 'face', origin: badOrigin, role: encodedRole }, () => undefined),
        'E_TOPO_ORIGIN_INVALID',
      )
    }
    expectCode(() => importTopoKey({ kind: 'face', origin: 's12', role: encodedRole }, () => undefined), 'E_TOPO_ORIGIN_LEGACY')
    expectCode(() => importTopoKey({ kind: 'face', origin: 'pad', role: encodedRole }, () => undefined), 'E_TOPO_ORIGIN_UNRESOLVED')
    // Nested TopoKey inside a derived Role must also pass runtime-origin validation.
    const badNestedRim = { type: 'fillet-rim', parent: { kind: 'edge', origin: 'stmt:bad', role: namedRole('e') }, side: 'a' }
    expectCode(() => normalizeRole(badNestedRim as unknown as Role, 'edge'), 'E_TOPO_ORIGIN_INVALID')
    const goodRim = filletRimRole({ kind: 'edge', origin: originA, role: namedRole('e') }, 'b')
    expect(normalizeTopoKey({ kind: 'edge', origin: originA, role: goodRim })).toEqual({
      kind: 'edge',
      origin: originA,
      role: goodRim,
    })
  })

  it('throws op-specific parameter error codes (not E_TOPO_UNKNOWN_KIND) when edge slot gets kind face', () => {
    const faceEntry = { kind: 'face', origin: originA, role: namedRole('top') }
    expectCode(() => toRuntimeEdgeTopoKey(faceEntry), 'E_FILLET_BAD_EDGE_REF')
    expectCode(() => toRuntimeEdgeTopoKey(faceEntry, 'fillet'), 'E_FILLET_BAD_EDGE_REF')
    expectCode(() => toRuntimeEdgeTopoKey(faceEntry, 'chamfer'), 'E_CHAMFER_BAD_EDGE_REF')
  })

  it('merges colliding role ordinals by union and marks multi-ordinal results split', () => {
    const topRole = namedRole('top')
    const j1 = createBirthJournal({
      origin: originA,
      faces: [{ role: topRole, ordinals: [1] }, { role: topRole, ordinals: [4] }],
      lastOp: { op: 'box' } satisfies JournalLastOp,
    })
    expect(j1.lastOp?.op).toBe('box')
    const hit = lookupJournal(j1, 'face', originA, topRole)
    expect(hit.status).toBe('found')
    if (hit.status !== 'found') return
    expect(hit.entity.ordinals).toEqual([1, 4])
    expect(hit.entity.state).toBe('split')
  })
})

describe('P3 faceRef/edgeRef, resolveTopoRef and naming rows (OCCT)', () => {
  beforeAll(async () => {
    await initOcctWasm()
  }, 120_000)

  async function boxShape(): Promise<Shape> {
    const rt = new CadRuntime(
      { events: { emit: () => {} } } as HostPorts,
      { cad: createApiNamespaceWithEditorOps() },
    )
    const r = await rt.execute('let part0 = cad.box(10, 20, 30, { pnt: [0, 0, 0] })\n')
    if (r.failedAt) throw new Error(r.failedAt.message)
    const s = r.outputs.get(asPartName('part0')) as Shape | undefined
    if (!s) throw new Error('no part0')
    return s
  }

  it('faceRef/edgeRef round-trip and naming rows / view bridge consume durable keys', async () => {
    const shape = await boxShape()
    const journal = journalOfShape(shape)!
    const kernel = getBrepApi()
    const fk = faceRef(shape, 1)
    const ek = edgeRef(shape, 1)
    expect(typeof fk.role).toBe('object')
    expect(typeof ek.role).toBe('object')
    expect(fk.origin).toBe(shape)
    expect(ek.origin).toBe(shape)
    expect(resolveTopoKey(fk, { shape, journal, kernel })).toBeDefined()
    expect(resolveTopoKey(fk, { shape, journal, kernel, expandSplit: true })).toHaveLength(1)

    const ctx = buildShapeResolutionContext(kernel, shape)!
    expect(resolveTopoRef(fk, ctx).ordinal).toBe(1)
    const exported = exportTopoKey(ek)
    expect(exported.origin).toBe('part0')
    const resolver = (name: string) => (name === 'part0' ? shape : undefined)
    expect(resolveTopoRef(importTopoKey(exported, resolver), ctx).ordinal).toBe(1)
    expectCode(
      () => resolveTopoKey({ kind: 'face', origin: fk.origin, role: 'top' } as unknown as TopoKey, { shape, journal, kernel }),
      'E_TOPO_ROLE_INVALID',
    )

    // Naming rows carry topoKey (including structuredClone) and vertexNaming.
    const naming = buildPartNaming({
      source: 'brep',
      partName: 'part0' as never,
      faces: Array.from({ length: 6 }, () => ({})),
      edges: Array.from({ length: 12 }, () => ({})),
      vertices: Array.from({ length: 8 }, (_, i) => ({ position: [i, i, i] })),
      journal,
    })
    expect(naming.vertexNaming).toHaveLength(8)
    // Cross-boundary transport uses ExportedTopoKey DTOs; runtime Shape-origin keys
    // are re-imported at the receiving end with an explicit resolver.
    const exportRows = <T extends { topoKey: TopoKey | null }>(rows: readonly T[]) =>
      rows.map((r) => ({ ...r, topoKey: r.topoKey ? exportTopoKey(r.topoKey) : null }))
    const exportedNaming = {
      ...naming,
      faceNaming: exportRows(naming.faceNaming),
      edgeNaming: exportRows(naming.edgeNaming),
      vertexNaming: exportRows(naming.vertexNaming),
    }
    const cloned = structuredClone(exportedNaming)
    if (cloned.faceNaming[0]!.topoKey) {
      const importedRow = {
        hint: cloned.faceNaming[0]!.hint,
        topoKey: importTopoKey(cloned.faceNaming[0]!.topoKey, resolver),
      }
      expect(typeof importedRow.topoKey.role).toBe('object')
      expect(captureTopoRef(importedRow)).toEqual(naming.faceNaming[0]!.topoKey)
    }
    const untrackedRow = { ...cloned.faceNaming[0]!, topoKey: null }
    expectCode(() => captureTopoRef(untrackedRow), 'E_TOPO_NOT_FOUND')

    // View bridge binds real display ReferenceIds from SelectorRuntime maps across edge & vertex channels.
    const liveEdge = listLiveEntries(journal, 'edge').find((e) => e.entity.state === 'alive' && e.entity.ordinals.length === 1)!
    const ekSample: TopoKey = keyForKind('edge', liveEdge.origin, liveEdge.entity.role)
    const edgeOrd0 = liveEdge.entity.ordinals[0]!
    const liveVertex = listLiveEntries(journal, 'vertex').find((e) => e.entity.state === 'alive' && e.entity.ordinals.length === 1)
    const eRefId = asReferenceId('topology|edge|occ.custom-id-99')
    const vRefId = asReferenceId('topology|vertex|occ.custom-id-77')
    const vMap = new Map<number, { id: ReturnType<typeof asReferenceId> }>()
    let vkSample: TopoKey | undefined
    if (liveVertex) {
      vkSample = keyForKind('vertex', liveVertex.origin, liveVertex.entity.role)
      vMap.set(liveVertex.entity.ordinals[0]!, { id: vRefId })
    }
    registerSelectorRuntimeDisplayRows(shape, {
      faceReferenceByRowIndex: new Map(),
      edgeReferenceByRowIndex: new Map([[edgeOrd0, { id: eRefId }]]),
      vertexReferenceByRowIndex: vMap,
    })
    expect(topoKeyToReferenceId(shape, 'occ', ekSample)).toBe(eRefId)
    expect(referenceIdToTopoKey(shape, eRefId)).toEqual(ekSample)
    if (vkSample) {
      expect(topoKeyToReferenceId(shape, 'occ', vkSample)).toBe(vRefId)
      expect(referenceIdToTopoKey(shape, vRefId)).toEqual(vkSample)
    }
  }, 120_000)

  it('faceRef throws E_TOPO_AMBIGUOUS for ordinals belonging to a split journal entry', async () => {
    const shape = await boxShape()
    const originalJournal = journalOfShape(shape)!
    const splitJournal: TopoJournal = {
      ...originalJournal,
      parent: undefined,
      faceDeltas: new Map([
        [shape, new Map([['split-bucket', { role: namedRole('top'), ordinals: [0, 1], state: 'split' }]])],
      ]),
      edgeDeltas: new Map(),
      vertexDeltas: new Map(),
      removed: new Map(),
      noTracking: false,
    }
    setJournalOfShape(shape, splitJournal)
    try {
      expectCode(() => faceRef(shape, 1), 'E_TOPO_AMBIGUOUS')
      expectCode(() => faceRef(shape, 2), 'E_TOPO_AMBIGUOUS')
      expectCode(() => faceRef(shape, 6), 'E_TOPO_NOT_FOUND')
    } finally {
      setJournalOfShape(shape, originalJournal)
    }
  }, 120_000)
})
