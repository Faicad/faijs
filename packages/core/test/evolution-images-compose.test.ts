/**
 * @vitest-environment node
 *
 * M2: evolutionImages query helper, composeHashEvolution, and edge/caps
 * enrichment into ShapeEvolution.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { asStmtId } from '../src/identity'
import type { FaceTopoRef } from '../src/topology/naming/types'
import type {
  EdgeSubShapeEvolution,
  ShapeEvolution,
  SubShapeEvolutionItem,
  SubShapeTarget,
} from '../src/topology/evolution-query'
import { buildEvolutionSnapshot, evolutionImages } from '../src/topology/evolution-query'
import { composeHashEvolution, decodeSubShapeEvolution } from '../src/brep/subshape-evolution'
import { initOcctWasm, getOcctKernel } from '../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../src/occt-kernel/occt-primitives'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../src/runtime-state'
import { getBrepApi } from '../src/brep/handle-bridge'
import { fromBrep } from '../src/shape'
import { solidToShape } from '../src/brep/brep-ops'
import type { BrepHandle } from '../src/brep/engine/types'
import { BREP_HASH_BOUND } from '../src/brep/engine/types'

function faceRef(role: string): FaceTopoRef {
  return { kind: 'face', origin: asStmtId('s1'), role, hint: { kind: 'face' } }
}

function faceTarget(outputOrdinal: number, hash?: number): SubShapeTarget {
  return { kind: 'face', outputOrdinal, ...(hash !== undefined ? { hash } : {}) }
}

function edgeItem(
  relation: 'generated' | 'modified' | 'deleted' | 'unchanged',
  inputOrdinal: number,
  targets: SubShapeTarget[],
): SubShapeEvolutionItem {
  return {
    input: { inputIndex: 0, kind: 'edge', inputOrdinal },
    relation,
    targets,
  }
}

function makeSnapshot(edges?: EdgeSubShapeEvolution): ShapeEvolution {
  const f0 = faceRef('face:0')
  const f2 = faceRef('face:2')
  const records = [
    { relation: 'modified' as const, from: [faceRef('in:0')], to: [f0], inputIndex: 0, inputOrdinal: 0 },
    { relation: 'generated' as const, from: [], to: [faceRef('gen:1')] },
    { relation: 'unchanged' as const, from: [faceRef('in:2')], to: [f2], inputIndex: 0, inputOrdinal: 2 },
    { relation: 'deleted' as const, from: [faceRef('in:3')], to: [], inputIndex: 0, inputOrdinal: 3 },
  ]
  return {
    op: 'synthetic',
    coverage: 'exact',
    records,
    unattributed: [faceRef('gen:1')],
    generated: records.filter((r) => r.relation === 'generated'),
    modified: records.filter((r) => r.relation === 'modified'),
    deleted: records.filter((r) => r.relation === 'deleted'),
    unchanged: records.filter((r) => r.relation === 'unchanged'),
    ...(edges ? { edges } : {}),
  }
}

describe('evolutionImages (M2)', () => {
  it('face query returns modified + unchanged targets only (generated/deleted excluded)', () => {
    const snap = makeSnapshot()
    const refs = evolutionImages(snap, { kind: 'face', inputIndex: 0, ordinals: [0, 1, 2, 3] }) as FaceTopoRef[]
    expect(refs.map((r) => r.role)).toEqual(['face:0', 'face:2'])
    // Unqueried intermediate/'generated-only' ordinal contributes nothing.
    expect(evolutionImages(snap, { kind: 'face', ordinals: [1] })).toEqual([])
    // Deleted face contributes nothing.
    expect(evolutionImages(snap, { kind: 'face', ordinals: [3] })).toEqual([])
  })

  it('edge query returns modified + unchanged targets only, deduplicated', () => {
    const targetMod = faceTarget(3, 100)
    const targetSame = faceTarget(4, 200)
    const snap = makeSnapshot({
      generated: [edgeItem('generated', 0, [faceTarget(9, 900)])],
      modified: [edgeItem('modified', 1, [targetMod, targetMod])],
      deleted: [edgeItem('deleted', 2, [])],
      unchanged: [edgeItem('unchanged', 3, [targetSame])],
    })
    const result = evolutionImages(snap, { kind: 'edge', inputIndex: 0, ordinals: [0, 1, 2, 3] }) as SubShapeTarget[]
    expect(result).toEqual([targetMod, targetSame])
    expect(evolutionImages(snap, { kind: 'edge', ordinals: [0, 2] })).toEqual([])
  })
})

describe('composeHashEvolution (M2)', () => {
  it('1→1 chain', () => {
    const e1 = { modified: new Map([[1, [2]]]), deleted: new Set<number>() }
    const e2 = { modified: new Map([[2, [3]]]), deleted: new Set<number>() }
    const composed = composeHashEvolution(e1, e2, [2], [3])
    expect(Array.from(composed.modified)).toEqual([[1, [3]]])
    expect(composed.deleted.size).toBe(0)
  })

  it('1→N split then modified downstream (unmodified mid survives)', () => {
    const e1 = { modified: new Map([[1, [2, 3]]]), deleted: new Set<number>() }
    const e2 = { modified: new Map([[2, [4, 5]]]), deleted: new Set<number>() }
    const composed = composeHashEvolution(e1, e2, [2, 3, 4, 5], [4, 5, 3])
    expect(composed.modified.get(1)).toEqual([4, 5, 3])
  })

  it('mid deleted downstream → no modified successor and original input deleted', () => {
    const e1 = { modified: new Map([[1, [2]]]), deleted: new Set<number>() }
    const e2 = { modified: new Map<number, number[]>(), deleted: new Set<number>([2]) }
    const composed = composeHashEvolution(e1, e2, [2], [])
    expect(composed.modified.has(1)).toBe(false)
    expect(composed.deleted.has(1)).toBe(true)
  })

  it('deleted merges e1.deleted with e2.deleted limited to original inputs', () => {
    const e1 = { modified: new Map([[1, [2]]]), deleted: new Set<number>([8, 9]) }
    const e2 = { modified: new Map<number, number[]>(), deleted: new Set<number>([8, 2, 77]) }
    const composed = composeHashEvolution(e1, e2, [2], [])
    expect(composed.deleted.has(8)).toBe(true)
    expect(composed.deleted.has(9)).toBe(true)
    expect(composed.deleted.has(1)).toBe(true)
    expect(composed.deleted.has(77)).toBe(false)
  })
})

describe('edge/caps enrichment into ShapeEvolution (M2)', () => {
  beforeAll(async () => {
    await initOcctWasm()
    const api = await createOcctPrimitives()
    configureBackends({
      contractVersion: CONTRACT_VERSION,
      config: { brepEngineId: 'occt' },
      kernel: { brep: api },
    } as unknown as Backends)
  }, 120000)

  it('fillet decoded edges get face target refs/hash/positions; empty edge history omits edges', () => {
    const raw = getOcctKernel()
    const api = getBrepApi()
    const boxHandle = raw.makeBox(20, 20, 20) as unknown as BrepHandle
    const edges = raw.getSubShapes(boxHandle as never, 'edge') as unknown as BrepHandle[]
    const hashes = Array.from(api.subShapeHashes(boxHandle, 'face', BREP_HASH_BOUND))
    const evo = api.filletWithHistory(boxHandle, [edges[0]!], 3, hashes, BREP_HASH_BOUND)
    const decoded = decodeSubShapeEvolution(api, evo, [{ shape: boxHandle, inputIndex: 0 }])

    const boxShape = fromBrep(solidToShape(api, boxHandle), { solid: boxHandle })
    const outShape = fromBrep(solidToShape(api, evo.result), { solid: evo.result })
    const snapshot = buildEvolutionSnapshot('fillet', [boxShape], outShape, undefined, {
      hash: decoded.hash,
      edges: decoded.edges,
      caps: decoded.caps,
    })

    expect(snapshot.edges).toBeDefined()
    const faceTargets = [
      ...snapshot.edges!.generated,
      ...snapshot.edges!.modified,
    ].flatMap((i) => i.targets).filter((t) => t.kind === 'face')
    expect(faceTargets.length).toBeGreaterThan(0)
    const outHashes = Array.from(api.subShapeHashes(evo.result, 'face', BREP_HASH_BOUND))
    for (const t of faceTargets) {
      expect(t.ref).toBeDefined()
      expect(t.hash).toBe(outHashes[t.outputOrdinal])
    }

    const emptyEdges: EdgeSubShapeEvolution = { generated: [], modified: [], deleted: [], unchanged: [] }
    const noEdges = buildEvolutionSnapshot('fillet', [boxShape], outShape, undefined, {
      hash: decoded.hash,
      edges: emptyEdges,
      caps: { first: [], last: [] },
    })
    expect(noEdges.edges).toBeUndefined()
    expect(noEdges.caps).toBeUndefined()
    expect(noEdges.coverage).toBe('exact')
  })
})