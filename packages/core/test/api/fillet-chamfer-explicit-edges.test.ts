/**
 * @vitest-environment node
 *
 * F4 — fillet / chamfer accept explicit edge Shapes directly (single Shape or
 * Shape[]; mixed with selectors / EdgeTopoRef also allowed). Explicit edges are
 * validated as BREP edge shapes belonging to the target solid (E_*_BAD_EDGE_REF /
 * E_*_EDGE_NOT_ON_SOLID), deduplicated with kernel.isSame, and behave the same as
 * selector-based edge selection. For chamfer twoDistances on explicit edges the
 * width1/width2 assignment follows refFaceIndex (kernel's default reference face
 * gets width1), matching the EdgeTopoRef path.
 *
 * Run: npx vitest run test/api/fillet-chamfer-explicit-edges.test.ts --maxWorkers=1
 */

import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { box } from '../../src/api/primitives'
import { getEdges, getFaces } from '../../src/api/brep-topology'
import { fillet } from '../../src/api/fillet'
import { chamfer } from '../../src/api/chamfer'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120_000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function volumeOf(shape: Shape): number {
  return Math.abs(getBrepApi().getVolume(brepOf(shape) as BrepHandle))
}

function isValid(shape: Shape): boolean {
  return getOcctKernel().isValid(brepOf(shape) as never)
}

/** Filter the explicit edge Shapes of a box to the four vertical (Z-parallel) edges. */
function verticalEdgeShapes(s: Shape): Shape[] {
  const api = getBrepApi()
  const edges = getEdges(s) as unknown as Shape[]
  return edges.filter((e) => {
    const h = brepOf(e) as BrepHandle
    const vs = api.getSubShapes(h, 'vertex') as BrepHandle[]
    if (vs.length !== 2) return false
    const p0 = api.vertexPosition(vs[0])
    const p1 = api.vertexPosition(vs[1])
    return Math.abs(p0.x - p1.x) < 1e-6 && Math.abs(p0.y - p1.y) < 1e-6 && Math.abs(p0.z - p1.z) > 1e-6
  })
}

async function rejectionOf(p: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await p
  } catch (e) {
    return e as Error & { code?: string }
  }
  throw new Error('expected the call to reject, but it resolved')
}

describe('F4 — fillet explicit edge Shapes', () => {
  it('explicit Shape[] matches selector |Z parity', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeShapes(b)
    expect(verts).toHaveLength(4)
    const viaShape = (await fillet(b, { edges: verts, radius: 2 } as never)) as Shape
    const viaSelector = (await fillet(b, { edges: '|Z', radius: 2 } as never)) as Shape
    expect(isValid(viaShape)).toBe(true)
    expect(volumeOf(viaShape)).toBeCloseTo(volumeOf(viaSelector), 4)
    expect(volumeOf(viaShape)).toBeLessThan(volumeOf(b))
  }, 240_000)

  it('top-level single edge Shape is accepted', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const one = verticalEdgeShapes(b)[0]!
    const r = (await fillet(b, { edges: one, radius: 2 } as never)) as Shape
    expect(isValid(r)).toBe(true)
    expect(volumeOf(r)).toBeLessThan(volumeOf(b))
  }, 240_000)

  it('mixed explicit Shape + selector dedupes with kernel.isSame', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeShapes(b)
    const mixed = (await fillet(b, { edges: [verts[0]!, verts[0]!, '|Z'], radius: 2 } as never)) as Shape
    const viaSelector = (await fillet(b, { edges: '|Z', radius: 2 } as never)) as Shape
    expect(volumeOf(mixed)).toBeCloseTo(volumeOf(viaSelector), 4)
  }, 240_000)

  it('empty Shape[] → E_FILLET_NO_EDGES', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const err = await rejectionOf(Promise.resolve().then(() => fillet(b, { edges: [], radius: 2 } as never)))
    expect(err.code).toBe('E_FILLET_NO_EDGES')
  }, 60_000)

  it('non-edge (Face) Shape → E_FILLET_BAD_EDGE_REF', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const face = (getFaces(b) as unknown as Shape[])[0]!
    const err = await rejectionOf(Promise.resolve().then(() => fillet(b, { edges: face, radius: 2 } as never)))
    expect(err.code).toBe('E_FILLET_BAD_EDGE_REF')
  }, 60_000)

  it('edge from another solid → E_FILLET_EDGE_NOT_ON_SOLID', async () => {
    const a = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const b = (await box({ width: 20, depth: 20, height: 20, pnt: [100, 0, 0] })) as Shape
    const foreign = verticalEdgeShapes(b)[0]!
    const err = await rejectionOf(Promise.resolve().then(() => fillet(a, { edges: foreign, radius: 2 } as never)))
    expect(err.code).toBe('E_FILLET_EDGE_NOT_ON_SOLID')
  }, 60_000)
})

describe('F4 — chamfer explicit edge Shapes', () => {
  it('equal: explicit Shape[] matches selector |Z parity', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeShapes(b)
    const viaShape = (await chamfer(b, { edges: verts, type: 'equal', width: 2 } as never)) as Shape
    const viaSelector = (await chamfer(b, { edges: '|Z', type: 'equal', width: 2 } as never)) as Shape
    expect(isValid(viaShape)).toBe(true)
    expect(volumeOf(viaShape)).toBeCloseTo(volumeOf(viaSelector), 4)
    expect(volumeOf(viaShape)).toBeLessThan(volumeOf(b))
  }, 240_000)

  it('distanceAngle: explicit edge Shape matches direct kernel chamferDistAngle', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const edgeShape = verticalEdgeShapes(b)[0]!
    const edgeHandle = brepOf(edgeShape) as BrepHandle
    const width = 2
    const angle = Math.PI / 4
    const viaShape = (await chamfer(b, { edges: edgeShape, type: 'distanceAngle', width, angle } as never)) as Shape
    expect(isValid(viaShape)).toBe(true)
    expect(volumeOf(viaShape)).toBeLessThan(volumeOf(b))
    const api = getBrepApi()
    const direct = api.chamferDistAngle(brepOf(b) as BrepHandle, [edgeHandle], width, angle)
    expect(volumeOf(viaShape)).toBeCloseTo(Math.abs(api.getVolume(direct)), 4)
  }, 240_000)

  it('twoDistances: single explicit edge matches native chamferAsymmetric (width1 on refFaceIndex face)', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const edgeShape = verticalEdgeShapes(b)[0]!
    const edgeHandle = brepOf(edgeShape) as BrepHandle
    const api = getBrepApi()
    const faceHandles = api.getSubShapes(brepOf(b) as BrepHandle, 'face') as BrepHandle[]
    let refIdx = -1
    for (let fi = 0; fi < faceHandles.length; fi++) {
      if ((api.getSubShapes(faceHandles[fi], 'edge') as BrepHandle[]).some((e) => api.isSame(e, edgeHandle))) {
        refIdx = fi
        break
      }
    }
    expect(refIdx).toBeGreaterThanOrEqual(0)
    const width1 = 2
    const width2 = 4
    const result = (await chamfer(b, { edges: edgeShape, type: 'twoDistances', width1, width2 } as never)) as Shape
    expect(isValid(result)).toBe(true)
    expect(volumeOf(result)).toBeLessThan(volumeOf(b))
    // Geometry parity with OCCT native asymmetric chamfer on the same reference face.
    const native = getOcctKernel().chamferAsymmetric(
      brepOf(b) as never,
      edgeHandle as never,
      width1,
      width2,
      faceHandles[refIdx]! as never,
    ) as unknown as BrepHandle
    expect(volumeOf(result)).toBeCloseTo(Math.abs(api.getVolume(native)), 4)
  }, 240_000)

  it('mixed explicit Shape + selector works for equal', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeShapes(b)
    const mixed = (await chamfer(b, { edges: [verts[0]!, verts[0]!, '|Z'], type: 'equal', width: 2 } as never)) as Shape
    const viaSelector = (await chamfer(b, { edges: '|Z', type: 'equal', width: 2 } as never)) as Shape
    expect(volumeOf(mixed)).toBeCloseTo(volumeOf(viaSelector), 4)
  }, 240_000)

  it('empty Shape[] → E_CHAMFER_NO_EDGES', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const err = await rejectionOf(Promise.resolve().then(() => chamfer(b, { edges: [], type: 'equal', width: 2 } as never)))
    expect(err.code).toBe('E_CHAMFER_NO_EDGES')
  }, 60_000)

  it('non-edge (Face) Shape → E_CHAMFER_BAD_EDGE_REF', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const face = (getFaces(b) as unknown as Shape[])[0]!
    const err = await rejectionOf(Promise.resolve().then(() => chamfer(b, { edges: face, type: 'equal', width: 2 } as never)))
    expect(err.code).toBe('E_CHAMFER_BAD_EDGE_REF')
  }, 60_000)

  it('edge from another solid → E_CHAMFER_EDGE_NOT_ON_SOLID', async () => {
    const a = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const b = (await box({ width: 20, depth: 20, height: 20, pnt: [100, 0, 0] })) as Shape
    const foreign = verticalEdgeShapes(b)[0]!
    const err = await rejectionOf(Promise.resolve().then(() => chamfer(a, { edges: foreign, type: 'equal', width: 2 } as never)))
    expect(err.code).toBe('E_CHAMFER_EDGE_NOT_ON_SOLID')
  }, 60_000)
})