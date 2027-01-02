/**
 * @vitest-environment node
 *
 * K-02: subShapeExtents / subShapeVertices.
 * Run: npx vitest run test/api/subshape-extents.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { solidToShape } from '../../src/brep/brep-ops'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { fromBrep } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'
import {
  subShapeExtents, subShapeVertices, rotationMatrix12ForDir, normalizeExtentsDir,
} from '../../src/api/subshape-extents'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

let box: Shape
let vertex: Shape
let squareWire: Shape
let rotatedBox: Shape

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  const backends = {
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
  configureBackends(backends)

  const api = getBrepApi()
  box = adopt(api.makeBox(10, 10, 10))
  vertex = adopt(api.makeVertex(1, 2, 3))
  squareWire = adopt(api.makeWire(rectEdges(api, 10)))
  rotatedBox = adopt(api.rotate(api.makeBox(10, 10, 10), { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }, Math.PI / 4))
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function adopt(h: BrepHandle): Shape {
  return fromBrep(solidToShape(getBrepApi(), h), { solid: h })
}

function rectEdges(api: ReturnType<typeof getBrepApi>, side: number): BrepHandle[] {
  const c: Array<[number, number]> = [[0, 0], [side, 0], [side, side], [0, side]]
  return c.map((p, i) => {
    const q = c[(i + 1) % c.length]
    return api.makeLineEdge({ x: p[0], y: p[1], z: 0 }, { x: q[0], y: q[1], z: 0 })
  })
}

describe('K-02 subShapeExtents / subShapeVertices', () => {
  it('box along Z: default kinds include solid/shell/face/edge/vertex and exclude wire', () => {
    const r = subShapeExtents(box, { dir: [0, 0, 1] })
    expect(r.schemaVersion).toBe(1)
    expect(r.units).toBe('mm')
    expect(r.dir).toEqual([0, 0, 1])
    expect(r.items.filter((i) => i.kind === 'solid')).toHaveLength(1)
    expect(r.items.filter((i) => i.kind === 'shell')).toHaveLength(1)
    expect(r.items.filter((i) => i.kind === 'face')).toHaveLength(6)
    expect(r.items.filter((i) => i.kind === 'edge')).toHaveLength(12)
    expect(r.items.filter((i) => i.kind === 'vertex')).toHaveLength(8)
    expect(r.items.some((i) => i.kind === 'wire')).toBe(false)
    expect(r.whole).not.toBeNull()
    expect(r.whole!.min).toBeCloseTo(0, 9)
    expect(r.whole!.max).toBeCloseTo(10, 9)
    expect(r.whole!.width).toBeCloseTo(10, 9)
    expect(r.whole!.conservative).toBe(false)
    for (const item of r.items) {
      expect(item.conservative).toBe(false)
      if (item.kind === 'vertex') {
        expect(item.source).toBe('vertex')
        expect(item.bboxMin).toBeUndefined()
        expect(item.bboxMax).toBeUndefined()
      } else {
        expect(item.source).toBe('bbox')
        expect(item.bboxMin).toBe(item.min)
        expect(item.bboxMax).toBe(item.max)
      }
    }
  })

  it('box along [1,1,1]: whole span is 10*sqrt(3)', () => {
    const r = subShapeExtents(box, { dir: [1, 1, 1] })
    expect(r.dir[0]).toBeCloseTo(1 / Math.sqrt(3), 12)
    expect(r.whole!.min).toBeCloseTo(0, 9)
    expect(r.whole!.max).toBeCloseTo(10 * Math.sqrt(3), 9)
    expect(r.whole!.width).toBeCloseTo(10 * Math.sqrt(3), 9)
  })

  it('GOTCHA: rotated box extents use rotated exact bbox, not the unrotated AABB projection', () => {
    // 10x10 square rotated 45 deg about Z: X extent is [-7.071..., 7.071...]
    // while projecting the unrotated AABB would give [0, 10].
    const r = subShapeExtents(rotatedBox, { dir: [1, 0, 0], kinds: ['solid'] })
    const half = 10 / Math.sqrt(2)
    expect(r.whole!.min).toBeCloseTo(-half, 6)
    expect(r.whole!.max).toBeCloseTo(half, 6)
    expect(r.whole!.width).toBeGreaterThan(14)
  })

  it('rotation matrix rows are orthonormal and row 0 equals the normalized direction', () => {
    const d = normalizeExtentsDir([0.3, 0.7, 0.65])
    const m = rotationMatrix12ForDir(d)
    expect(m).toHaveLength(12)
    for (const row of [m.slice(0, 4), m.slice(4, 8), m.slice(8, 12)]) {
      expect(row[3]).toBe(0)
    }
    expect([m[0], m[1], m[2]]).toEqual(d)
    const rows = [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11)]
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const dot = rows[i]![0] * rows[j]![0] + rows[i]![1] * rows[j]![1] + rows[i]![2] * rows[j]![2]
        expect(dot).toBeCloseTo(i === j ? 1 : 0, 12)
      }
    }
  })

  it('kinds and ordinals filter items and empty selection gives whole=null', () => {
    const r = subShapeExtents(box, { dir: [0, 0, 1], kinds: ['face', 'vertex'], ordinals: [0, 3, 99] })
    expect(r.items.map((i) => `${i.kind}:${i.index}`)).toEqual(['face:0', 'face:3', 'vertex:0', 'vertex:3'])
    const empty = subShapeExtents(vertex, { dir: [0, 0, 1], kinds: ['wire'] })
    expect(empty.items).toEqual([])
    expect(empty.whole).toBeNull()
  })

  it('wire kind is accepted and returns a bbox source item', () => {
    const r = subShapeExtents(squareWire, { dir: [1, 0, 0], kinds: ['wire'] })
    expect(r.items).toHaveLength(1)
    expect(r.items[0]).toMatchObject({ kind: 'wire', index: 0, source: 'bbox', conservative: false })
    expect(r.items[0]!.min).toBeCloseTo(0, 9)
    expect(r.items[0]!.max).toBeCloseTo(10, 9)
  })

  it('vertex shape uses exact vertex projection with source=vertex', () => {
    const r = subShapeExtents(vertex, { dir: [1, 2, 2] })
    expect(r.items).toHaveLength(1)
    expect(r.items[0]).toMatchObject({ kind: 'vertex', index: 0, source: 'vertex', conservative: false })
    expect(r.items[0]!.min).toBeCloseTo((1 + 4 + 6) / 3, 12)
    expect(r.items[0]!.max).toBeCloseTo((1 + 4 + 6) / 3, 12)
  })

  it('validates dir / kinds / ordinals with stable error codes', () => {
    expect(() => subShapeExtents(box, { dir: [0, 0, 0] })).toThrow(/E_SUBSHAPE_EXTENTS_BAD_DIR/)
    expect(() => subShapeExtents(box, { dir: [0, Number.NaN, 1] })).toThrow(/E_SUBSHAPE_EXTENTS_BAD_DIR/)
    expect(() => subShapeExtents(box, { dir: [1, 0] as never })).toThrow(/E_SUBSHAPE_EXTENTS_BAD_DIR/)
    expect(() => subShapeExtents(box, { dir: [0, 0, 1], kinds: ['bogus' as never] })).toThrow(/E_SUBSHAPE_EXTENTS_BAD_KIND/)
    expect(() => subShapeExtents(box, { dir: [0, 0, 1], ordinals: [-1] })).toThrow(/E_SUBSHAPE_EXTENTS_BAD_ORDINAL/)
    expect(() => subShapeExtents(box, { dir: [0, 0, 1], ordinals: [1.5] })).toThrow(/E_SUBSHAPE_EXTENTS_BAD_ORDINAL/)
  })

  it('subShapeVertices returns deduplicated [x,y,z] tuples in vertex order', () => {
    const pts = subShapeVertices(box)
    expect(pts).toHaveLength(8)
    expect(pts.every((p) => p.length === 3 && p.every(Number.isFinite))).toBe(true)
    expect(new Set(pts.map((p) => p.join(','))).size).toBe(8)
    expect(subShapeVertices(vertex)).toEqual([[1, 2, 3]])
    expect(subShapeVertices(squareWire)).toHaveLength(4)
  })

  it('calling subShapeExtents / subShapeVertices leaves kernel shapeCount unchanged', () => {
    const raw = getOcctKernel()
    const before = raw.shapeCount
    subShapeExtents(box, { dir: [0.3, 0.7, 0.65], kinds: ['solid', 'shell', 'face', 'edge', 'vertex'] })
    subShapeVertices(box)
    expect(raw.shapeCount).toBe(before)
  })

  it('is mounted on the cad namespace and returns plain data', () => {
    const cad = createApiNamespaceWithEditorOps()
    const r = (cad as unknown as { subShapeExtents: typeof subShapeExtents }).subShapeExtents(box, { dir: [0, 0, 1], kinds: ['face'], ordinals: [0] })
    expect(r.items).toHaveLength(1)
    expect(r.items[0]!.kind).toBe('face')
    expect((cad as unknown as { subShapeVertices: typeof subShapeVertices }).subShapeVertices(box)).toHaveLength(8)
  })
})
