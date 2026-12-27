/**
 * @vitest-environment node
 *
 * R1.2 — shared strict `(inputIndex, kind, inOrdinal0)` decoder and no-silent-catch guard.
 *
 * Corrupt native `*Indexed` arrays (truncated headers, count overruns, negative or
 * non-integer indices, out-of-range positions, odd-length deleted pairs) must throw
 * `SubShapeDecodeError` (`E_TOPO_DECODE_FAILED`), never silently slice or skip.
 * `booleanWithRoleTable` must propagate that failure instead of swallowing it into
 * a face-only edge-less evolution.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import {
  decodeIndexedLists,
  decodeSubShapeEvolution,
  SubShapeDecodeError,
} from '../../src/brep/subshape-evolution'
import { booleanWithRoleTable } from '../../src/brep/face-evolution'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { BREP_HASH_BOUND, type BrepHandle, type BrepEvolutionData } from '../../src/brep/engine/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'

const LIMITS = {
  inputCounts: new Map([[0, 6], [1, 3]]),
  outputCounts: { face: 7, edge: 15, vertex: 10 },
}
const FACE_SPEC = { targetKind: 4 as const, sourceKind: 'face' as const }
type EDGE_SPEC = { sourceKind: 'edge' }
type EDGE_LIMITS = { inputCounts: Map<number, number>; outputCounts: typeof LIMITS.outputCounts }

beforeAll(async () => {
  await initOcctWasm()
  const api = await createOcctPrimitives()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: api },
  } as unknown as Backends)
}, 120_000)

describe('R1.2 shared strict indexed decoder', () => {
  it('decodes (inputIndex, inOrdinal0) buckets and filters targets by kind', () => {
    const decoded = decodeIndexedLists({
      // input 0 face 2 → result face 5 (kind=4) + wire 1 (kind=2, filtered out)
      modifiedIndexed: [0, 2, 2, 4, 5, 2, 1],
      generatedIndexed: [1, 0, 1, 6, 3],
      deletedIndexed: [0, 4, 1, 1],
    }, FACE_SPEC, LIMITS)
    expect(decoded.modified.get(0)?.get(2)).toEqual([{ kindNum: 4, kind: 'face', position: 5 }])
    expect(decoded.generated.get(1)?.get(0)).toEqual([]) // kind=6 filtered by targetKind=4
    expect(decoded.deleted.get(0)).toEqual(new Set([4]))
    expect(decoded.deleted.get(1)).toEqual(new Set([1]))
  })

  it('rejects truncated headers and count overruns with E_TOPO_DECODE_FAILED', () => {
    for (const bad of [
      [0, 0],          // truncated 2-number header
      [0, 0, 1],       // truncated 3-number header
      [0, 0, 1, 4],    // truncated target pair
      [0, 0, 3, 4, 5], // count=3 but only 1 target pair present
    ]) {
      expect(() => decodeIndexedLists({ modifiedIndexed: bad }, FACE_SPEC, LIMITS), JSON.stringify(bad))
        .toThrowError(SubShapeDecodeError)
    }
    try {
      decodeIndexedLists({ modifiedIndexed: [0, 0, 1] }, FACE_SPEC, LIMITS)
    } catch (e) {
      expect((e as SubShapeDecodeError).code).toBe('E_TOPO_DECODE_FAILED')
    }
  })

  it('rejects negative, non-integer, out-of-range source ordinals and target positions', () => {
    const cases: Array<{ lists: { modifiedIndexed?: number[]; deletedIndexed?: number[] }; spec: typeof FACE_SPEC | EDGE_SPEC; limits: typeof LIMITS | EDGE_LIMITS }> = [
      { lists: { modifiedIndexed: [-1, 0, 1, 4, 0] }, spec: FACE_SPEC, limits: LIMITS },
      { lists: { modifiedIndexed: [0, -1, 1, 4, 0] }, spec: FACE_SPEC, limits: LIMITS },
      { lists: { modifiedIndexed: [0, 0, 1.5, 4, 0] }, spec: FACE_SPEC, limits: LIMITS },
      { lists: { modifiedIndexed: [0, 6, 1, 4, 0] }, spec: FACE_SPEC, limits: LIMITS }, // ordinal == input count
      { lists: { modifiedIndexed: [2, 0, 1, 4, 0] }, spec: FACE_SPEC, limits: LIMITS }, // unknown inputIndex
      { lists: { modifiedIndexed: [0, 0, 1, 4, 7] }, spec: FACE_SPEC, limits: LIMITS }, // position == face count
      { lists: { modifiedIndexed: [0, 0, 1, 4.5, 0] }, spec: FACE_SPEC, limits: LIMITS }, // non-integer kindNum
      { lists: { deletedIndexed: [0, 0, 1] }, spec: FACE_SPEC, limits: LIMITS },        // odd length
      { lists: { deletedIndexed: [0, 6] }, spec: FACE_SPEC, limits: LIMITS },           // ordinal out of range
    ]
    for (const c of cases) {
      expect(() => decodeIndexedLists(c.lists, c.spec, c.limits), JSON.stringify(c.lists))
        .toThrowError(SubShapeDecodeError)
    }
  })

  it('decodeSubShapeEvolution propagates corrupt edge history instead of skipping it', () => {
    const api = getBrepApi()
    const raw = getOcctKernel()
    const box = raw.makeBox(10, 10, 10) as unknown as BrepHandle
    const edges = raw.getSubShapes(box as never, 'edge') as unknown as BrepHandle[]
    const evo = api.filletWithHistory(box, [edges[0]!], 1, Array.from(api.subShapeHashes(box, 'face', BREP_HASH_BOUND)), BREP_HASH_BOUND)
    const corrupt: BrepEvolutionData = {
      ...evo,
      edgeModifiedIndexed: [...(evo.edgeModifiedIndexed ?? []), 0, 0, 99, 6, 0],
    }
    expect(() => decodeSubShapeEvolution(api, corrupt, [{ shape: box, inputIndex: 0 }]))
      .toThrowError(SubShapeDecodeError)
    raw.release(evo.result as never)
    raw.release(box as never)
  })

  it('GOTCHA: booleanWithRoleTable no longer swallows corrupt edge history into face-only output', () => {
    const api = getBrepApi()
    const raw = getOcctKernel()
    const a = raw.makeBox(10, 10, 10) as unknown as BrepHandle
    const b = raw.translate(raw.makeCylinder(2, 20) as never, 5, 5, -5) as unknown as BrepHandle
    const hashes = [
      ...Array.from(api.subShapeHashes(a, 'face', BREP_HASH_BOUND)),
      ...Array.from(api.subShapeHashes(b, 'face', BREP_HASH_BOUND)),
    ]
    const realEvo = api.fuseWithHistory(a, b, hashes, BREP_HASH_BOUND)
    const corruptEvo: BrepEvolutionData = {
      ...realEvo,
      edgeGeneratedIndexed: [0, 0, 1, 4, 999], // target face position out of range
    }
    const poisonedApi: BrepEngineApi = { ...api, fuseWithHistory: () => corruptEvo }
    expect(() => booleanWithRoleTable(poisonedApi, 'fuse', a, b, new Map(), new Map(), 's1'))
      .toThrowError(SubShapeDecodeError)
    raw.release(realEvo.result as never)
    raw.release(b as never)
    raw.release(a as never)
  })
})
