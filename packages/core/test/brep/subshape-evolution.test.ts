/**
 * @vitest-environment node
 *
 * M1: decoder tests on real occt-wasm history data (boolean/fillet/extrude/loft).
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { decodeSubShapeEvolution } from '../../src/brep/subshape-evolution'
import type { BrepEvolutionData, BrepHandle } from '../../src/brep/engine/types'
import { BREP_HASH_BOUND } from '../../src/brep/engine/types'

const BOUND = BREP_HASH_BOUND

beforeAll(async () => {
  await initOcctWasm()
  const api = await createOcctPrimitives()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: api },
  } as unknown as Backends)
}, 120000)

function faceHashes(shape: BrepHandle): number[] {
  return Array.from(getBrepApi().subShapeHashes(shape, 'face', BOUND))
}

describe('subshape evolution decoder (M1)', () => {
  it('boolean cut: indexed fields pass through adapter and decode faces + edges', () => {
    const raw = getOcctKernel()
    const api = getBrepApi()
    const a = raw.makeBox(20, 20, 20) as unknown as BrepHandle
    const cyl = raw.makeCylinder(4, 30) as unknown as BrepHandle
    const b = raw.translate(cyl as never, 10, 10, -5) as unknown as BrepHandle
    const hashes = [...faceHashes(a), ...faceHashes(b)]
    const evo = api.cutWithHistory(a, b, hashes, BOUND)
    expect(Array.isArray(evo.modifiedIndexed)).toBe(true)
    expect((evo.modifiedIndexed ?? []).length).toBeGreaterThan(0)
    expect(Array.isArray(evo.edgeModifiedIndexed ?? evo.edgeGeneratedIndexed ?? evo.edgeDeletedIndexed)).toBe(true)

    const decoded = decodeSubShapeEvolution(api, evo, [
      { shape: a, inputIndex: 0 },
      { shape: b, inputIndex: 1 },
    ])
    expect(decoded.hash.modified.size).toBeGreaterThan(0)
    expect(decoded.hash.deleted.size).toBeGreaterThan(0)
    const allEdgeItems =
      decoded.edges.generated.length +
      decoded.edges.modified.length +
      decoded.edges.deleted.length +
      decoded.edges.unchanged.length
    expect(allEdgeItems).toBeGreaterThan(0)

    // A tool (input 1) deleted/side face is attributed to input 1, not 0.
    const allSources = [
      ...decoded.edges.generated,
      ...decoded.edges.modified,
      ...decoded.edges.deleted,
    ].map((i) => i.input.inputIndex)
    expect(allSources).toContain(1)
  })

  it('fillet: source edge generates both transition face (kind face) and new edges (kind edge)', () => {
    const raw = getOcctKernel()
    const api = getBrepApi()
    const box = raw.makeBox(20, 20, 20) as unknown as BrepHandle
    const edges = raw.getSubShapes(box as never, 'edge') as unknown as BrepHandle[]
    const hashes = faceHashes(box)
    const evo = api.filletWithHistory(box, [edges[0]!], 3, hashes, BOUND)
    const decoded = decodeSubShapeEvolution(api, evo, [{ shape: box, inputIndex: 0 }])

    // Native fillet history reports the transition face under the source edge
    // (edgeGenerated kind=4) and trimmed replacement edges under adjacent input
    // edges (edgeModified kind=6).
    expect(decoded.edges.generated.length).toBeGreaterThan(0)
    const genTargets = decoded.edges.generated.flatMap((i) => i.targets)
    expect(genTargets.some((t) => t.kind === 'face')).toBe(true)
    const modTargets = decoded.edges.modified.flatMap((i) => i.targets)
    expect(modTargets.some((t) => t.kind === 'edge')).toBe(true)
    // Untouched input edges (none modified/generated) are reported as deleted or
    // unchanged by the decoder — never silently dropped as a fabricated record.
    expect(decoded.edges.deleted.length).toBeGreaterThan(0)
  })

  it('extrude: profile face maps to result face and caps are populated', () => {
    const raw = getOcctKernel()
    const api = getBrepApi()
    const box = raw.makeBox(10, 10, 10) as unknown as BrepHandle
    const faces = raw.getSubShapes(box as never, 'face') as unknown as BrepHandle[]
    const profile = faces[0]!
    const profileHash = api.hashCode(profile, BOUND)
    const evo = raw.extrudeWithHistory(profile as never, 0, 0, 10, [profileHash], BOUND) as unknown as BrepEvolutionData
    expect(Array.isArray(evo.modifiedIndexed)).toBe(true)
    const decoded = decodeSubShapeEvolution(api, evo, [{ shape: profile, inputIndex: 0 }])
    // The profile face survives verbatim (same hash in result); profile edges
    // generate the side-wall faces (kind=4).
    expect(faceHashes(evo.result)).toContain(profileHash)
    expect(decoded.edges.generated.length).toBeGreaterThan(0)
    expect(decoded.edges.generated.flatMap((i) => i.targets).some((t) => t.kind === 'face')).toBe(true)
    // Extrusion caps: firstShape is the profile face, lastShape is the end cap.
    expect(decoded.caps.first.length + decoded.caps.last.length).toBeGreaterThan(0)
  })

  it('loft: no face modified from wire profile but first/last cap positions exist', () => {
    const raw = getOcctKernel()
    const api = getBrepApi()
    const e1 = raw.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 5) as unknown as BrepHandle
    const w1 = raw.makeWire([e1 as never]) as unknown as BrepHandle
    const e2 = raw.makeCircleEdge({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: 1 }, 3) as unknown as BrepHandle
    const w2 = raw.makeWire([e2 as never]) as unknown as BrepHandle
    const evo = raw.loftWithHistory([w1 as never, w2 as never], true, false, [], BOUND) as unknown as BrepEvolutionData
    const decoded = decodeSubShapeEvolution(api, evo, [
      { shape: w1, inputIndex: 0 },
      { shape: w2, inputIndex: 1 },
    ])
    expect(decoded.hash.modified.size).toBe(0)
    expect(decoded.caps.first.length).toBeGreaterThan(0)
    expect(decoded.caps.last.length).toBeGreaterThan(0)
  })
})