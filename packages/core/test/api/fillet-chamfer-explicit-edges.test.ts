/**
 * @vitest-environment node
 *
 * F4 — fillet / chamfer BREP 拓扑槽 `edges` 的 `EntityInput` 契约（拓扑重构方案 §2.5）：
 * 接受 EntityRef / Selection / 选择器字符串 / 'all' 及递归数组，按 owner ordinal 去重升序；
 * 不再接受独立几何 Edge/Face `Shape`（E_SELECTION_BAD_INPUT）、数字序号（E_SELECTION_BAD_INPUT）；
 * 空数组/空 Selection → E_SELECTION_EMPTY；kind 不符 EntityRef → E_ENTITY_KIND_MISMATCH；
 * 无关 Shape 上的 EntityRef（无 lineage 路径）→ E_ENTITY_FOREIGN_SHAPE。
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
import type { EntityRef } from '../../src/topology/entity/types'
import { subHandlesOf } from '../../src/topology/entity/ref'
import { box } from '../../src/api/primitives'
import { getFaces } from '../../src/api/brep-topology'
import { edges as cadEdges } from '../../src/api/selection-shape'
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

/** box 的 4 条竖直棱对应的 EntityRef（经选择器 `'|Z'` 求得）。 */
function verticalEdgeRefs(s: Shape): readonly EntityRef[] {
  const refs = cadEdges(s, '|Z').items({ kernel: 'occt' })
  expect(refs.length).toBe(4)
  return refs
}

async function rejectionOf(p: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await p
  } catch (e) {
    return e as Error & { code?: string }
  }
  throw new Error('expected the call to reject, but it resolved')
}

describe('F4 — fillet EntityInput edges', () => {
  it('EntityRef[] matches selector |Z parity', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeRefs(b)
    const viaRefs = (await fillet(b, { edges: verts, radius: 2 } as never)) as Shape
    const viaSelector = (await fillet(b, { edges: '|Z', radius: 2 } as never)) as Shape
    expect(isValid(viaRefs)).toBe(true)
    expect(volumeOf(viaRefs)).toBeCloseTo(volumeOf(viaSelector), 4)
    expect(volumeOf(viaRefs)).toBeLessThan(volumeOf(b))
  }, 240_000)

  it('top-level single EntityRef is accepted', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const one = verticalEdgeRefs(b)[0]!
    const r = (await fillet(b, { edges: one, radius: 2 } as never)) as Shape
    expect(isValid(r)).toBe(true)
    expect(volumeOf(r)).toBeLessThan(volumeOf(b))
  }, 240_000)

  it('mixed EntityRef + selector dedupes by ordinal', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeRefs(b)
    const mixed = (await fillet(b, { edges: [verts[0]!, verts[0]!, '|Z'], radius: 2 } as never)) as Shape
    const viaSelector = (await fillet(b, { edges: '|Z', radius: 2 } as never)) as Shape
    expect(volumeOf(mixed)).toBeCloseTo(volumeOf(viaSelector), 4)
  }, 240_000)

  it('empty edges array → E_SELECTION_EMPTY', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const err = await rejectionOf(Promise.resolve().then(() => fillet(b, { edges: [], radius: 2 } as never)))
    expect(err.code).toBe('E_SELECTION_EMPTY')
  }, 60_000)

  it('standalone Edge/Face Shape → E_SELECTION_BAD_INPUT', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const face = (getFaces(b) as unknown as Shape[])[0]!
    const faceErr = await rejectionOf(Promise.resolve().then(() => fillet(b, { edges: face, radius: 2 } as never)))
    expect(faceErr.code).toBe('E_SELECTION_BAD_INPUT')
  }, 60_000)

  it('face EntityRef (kind mismatch) → E_ENTITY_KIND_MISMATCH', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const faceRef = { shape: b, kind: 'face' as const, ordinal: 0 }
    const err = await rejectionOf(Promise.resolve().then(() => fillet(b, { edges: faceRef, radius: 2 } as never)))
    expect(err.code).toBe('E_ENTITY_KIND_MISMATCH')
  }, 60_000)

  it('numeric ordinal → E_SELECTION_BAD_INPUT', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const err = await rejectionOf(Promise.resolve().then(() => fillet(b, { edges: 1, radius: 2 } as never)))
    expect(err.code).toBe('E_SELECTION_BAD_INPUT')
  }, 60_000)

  it('EntityRef from an unrelated Shape snapshot → E_ENTITY_FOREIGN_SHAPE', async () => {
    const a = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const other = (await box({ width: 20, depth: 20, height: 20, pnt: [100, 0, 0] })) as Shape
    const foreign = verticalEdgeRefs(other)[0]!
    const err = await rejectionOf(Promise.resolve().then(() => fillet(a, { edges: foreign, radius: 2 } as never)))
    expect(err.code).toBe('E_ENTITY_FOREIGN_SHAPE')
  }, 60_000)
})

describe('F4 — chamfer EntityInput edges', () => {
  it('equal: EntityRef[] matches selector |Z parity', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeRefs(b)
    const viaRefs = (await chamfer(b, { edges: verts, type: 'equal', width: 2 } as never)) as Shape
    const viaSelector = (await chamfer(b, { edges: '|Z', type: 'equal', width: 2 } as never)) as Shape
    expect(isValid(viaRefs)).toBe(true)
    expect(volumeOf(viaRefs)).toBeCloseTo(volumeOf(viaSelector), 4)
    expect(volumeOf(viaRefs)).toBeLessThan(volumeOf(b))
  }, 240_000)

  it('distanceAngle: single EntityRef matches direct kernel chamferDistAngle', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const ref = verticalEdgeRefs(b)[0]!
    const edgeHandle = subHandlesOf(b, 'edge', 'test')[ref.ordinal]!
    const width = 2
    const angle = Math.PI / 4
    const viaRef = (await chamfer(b, { edges: ref, type: 'distanceAngle', width, angle } as never)) as Shape
    expect(isValid(viaRef)).toBe(true)
    expect(volumeOf(viaRef)).toBeLessThan(volumeOf(b))
    const api = getBrepApi()
    const direct = api.chamferDistAngle(brepOf(b) as BrepHandle, [edgeHandle], width, angle)
    expect(volumeOf(viaRef)).toBeCloseTo(Math.abs(api.getVolume(direct)), 4)
  }, 240_000)

  it('twoDistances: single EntityRef matches native chamferAsymmetric (width1 on refFaceIndex face)', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const ref = verticalEdgeRefs(b)[0]!
    const edgeHandle = subHandlesOf(b, 'edge', 'test')[ref.ordinal]!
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
    const result = (await chamfer(b, { edges: ref, type: 'twoDistances', width1, width2 } as never)) as Shape
    expect(isValid(result)).toBe(true)
    expect(volumeOf(result)).toBeLessThan(volumeOf(b))
    const native = getOcctKernel().chamferAsymmetric(
      brepOf(b) as never,
      edgeHandle as never,
      width1,
      width2,
      faceHandles[refIdx]! as never,
    ) as unknown as BrepHandle
    expect(volumeOf(result)).toBeCloseTo(Math.abs(api.getVolume(native)), 4)
  }, 240_000)

  it('mixed EntityRef + selector works for equal', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const verts = verticalEdgeRefs(b)
    const mixed = (await chamfer(b, { edges: [verts[0]!, verts[0]!, '|Z'], type: 'equal', width: 2 } as never)) as Shape
    const viaSelector = (await chamfer(b, { edges: '|Z', type: 'equal', width: 2 } as never)) as Shape
    expect(volumeOf(mixed)).toBeCloseTo(volumeOf(viaSelector), 4)
  }, 240_000)

  it('empty edges array → E_SELECTION_EMPTY', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const err = await rejectionOf(Promise.resolve().then(() => chamfer(b, { edges: [], type: 'equal', width: 2 } as never)))
    expect(err.code).toBe('E_SELECTION_EMPTY')
  }, 60_000)

  it('standalone Face Shape → E_SELECTION_BAD_INPUT; face EntityRef → E_ENTITY_KIND_MISMATCH', async () => {
    const b = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const face = (getFaces(b) as unknown as Shape[])[0]!
    const err1 = await rejectionOf(Promise.resolve().then(() => chamfer(b, { edges: face, type: 'equal', width: 2 } as never)))
    expect(err1.code).toBe('E_SELECTION_BAD_INPUT')
    const faceRef = { shape: b, kind: 'face' as const, ordinal: 0 }
    const err2 = await rejectionOf(Promise.resolve().then(() => chamfer(b, { edges: faceRef, type: 'equal', width: 2 } as never)))
    expect(err2.code).toBe('E_ENTITY_KIND_MISMATCH')
  }, 60_000)

  it('EntityRef from an unrelated Shape snapshot → E_ENTITY_FOREIGN_SHAPE', async () => {
    const a = (await box({ width: 20, depth: 20, height: 20 })) as Shape
    const other = (await box({ width: 20, depth: 20, height: 20, pnt: [100, 0, 0] })) as Shape
    const foreign = verticalEdgeRefs(other)[0]!
    const err = await rejectionOf(Promise.resolve().then(() => chamfer(a, { edges: foreign, type: 'equal', width: 2 } as never)))
    expect(err.code).toBe('E_ENTITY_FOREIGN_SHAPE')
  }, 60_000)
})
