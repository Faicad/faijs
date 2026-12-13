/**
 * I-7: BREP/STEP read-only introspection API — shapeInfo and faceDetails.
 *
 * Verifies:
 *  - shapeInfo returns correct counts (faces/edges/vertices/solids).
 *  - shapeInfo surfaceTypes distribution is correct for a box (6 planes).
 *  - shapeInfo surfaceTypes for a cylinder (1 cylinder + 2 planes).
 *  - shapeInfo surfaceTypes for a sphere (1 sphere).
 *  - shapeInfo surfaceTypes for a cone (1 cone + 1 plane).
 *  - faceDetails returns per-face details with surfaceType and area.
 *  - faceDetails for cylinder includes cylinder surface type.
 *  - Both are read-only (no shape change after call).
 *  - Both throw E_SHAPE_TYPE_NO_BREP on mesh-only shapes.
 *  - faceDetails returns sequential indices.
 *  - shapeInfo returns correct watertight flag.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../../src/runtime-state'
import { box, sphere, cylinder, cone } from '../../../src/api/primitives'
import { shapeInfo, faceDetails } from '../../../src/api/measure-query'
import { measureVolume } from '../../../src/api/generated/measurement'
import { brepOf } from '../../../src/shape'

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode: 'auto', brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

describe('I-7: shapeInfo introspection', () => {
  it('box → 6 faces, 12 edges, 8 vertices, 1 solid, all planes', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const info = shapeInfo(s)
    expect(info.faces).toBe(6)
    expect(info.edges).toBe(12)
    expect(info.vertices).toBe(8)
    expect(info.solids).toBe(1)
    expect(info.watertight).toBe(true)
    expect(info.surfaceTypes.plane).toBe(6)
    expect(info.surfaceTypes.cylinder).toBeUndefined()
  })

  it('cylinder → 3 faces (1 cylinder + 2 planes), 1 solid', async () => {
    const s = await cylinder({ radius: 5, height: 10 })
    const info = shapeInfo(s)
    expect(info.solids).toBe(1)
    expect(info.faces).toBe(3) // cylindrical surface + top + bottom
    expect(info.surfaceTypes.cylinder).toBe(1)
    expect(info.surfaceTypes.plane).toBe(2)
  })

  it('throws on mesh-only shape', () => {
    const fakeShape = { positions: new Float32Array([0, 0, 0]), indices: new Uint32Array([0]) }
    expect(() => shapeInfo(fakeShape as never)).toThrow(/E_SHAPE_TYPE_NO_BREP/)
  })

  it('sphere → 1 face, 1 sphere surface type', async () => {
    const s = await sphere({ radius: 5 })
    const info = shapeInfo(s)
    expect(info.solids).toBe(1)
    expect(info.faces).toBe(1) // a sphere has a single face
    expect(info.surfaceTypes.sphere).toBe(1)
    expect(info.surfaceTypes.plane).toBeUndefined()
  })

  it('cone → cone surface + plane', async () => {
    const s = await cone({ radiusBottom: 5, radiusTop: 0, height: 10 })
    const info = shapeInfo(s)
    expect(info.solids).toBe(1)
    expect(info.faces).toBeGreaterThanOrEqual(2) // conical surface + bottom plane
    expect(info.surfaceTypes.cone).toBeGreaterThanOrEqual(1)
    expect(info.surfaceTypes.plane).toBeGreaterThanOrEqual(1)
  })

  it('watertight is true for solid shapes', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const info = shapeInfo(s)
    expect(info.watertight).toBe(true)
  })

  it('surfaceTypes only contains observed types (no false keys)', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const info = shapeInfo(s)
    // Box only has planes
    expect(info.surfaceTypes.plane).toBe(6)
    expect(info.surfaceTypes.cylinder).toBeUndefined()
    expect(info.surfaceTypes.sphere).toBeUndefined()
    expect(info.surfaceTypes.cone).toBeUndefined()
    expect(info.surfaceTypes.torus).toBeUndefined()
  })

  it('is read-only: volume unchanged after call', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const volBefore = measureVolume(s)
    shapeInfo(s)
    const volAfter = measureVolume(s)
    expect(volAfter).toBeCloseTo(volBefore, 6)
  })
})

describe('I-7: faceDetails introspection', () => {
  it('box → 6 faces, all plane, each with area', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const details = faceDetails(s)
    expect(details).toHaveLength(6)
    for (const d of details) {
      expect(d.surfaceType).toBe('plane')
      expect(typeof d.area).toBe('number')
      expect(d.area).toBeGreaterThan(0)
    }
    // Total area should be ~600 (6 × 10×10)
    const totalArea = details.reduce((sum, d) => sum + d.area, 0)
    expect(totalArea).toBeCloseTo(600, 1)
  })

  it('cylinder → 3 faces with cylinder + plane types', async () => {
    const s = await cylinder({ radius: 5, height: 10 })
    const details = faceDetails(s)
    expect(details).toHaveLength(3)
    const types = details.map((d) => d.surfaceType)
    expect(types).toContain('cylinder')
    expect(types.filter((t) => t === 'plane')).toHaveLength(2)
  })

  it('face indices are sequential (0, 1, 2, ...)', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const details = faceDetails(s)
    for (let i = 0; i < details.length; i++) {
      expect(details[i]!.index).toBe(i)
    }
  })

  it('is read-only: volume unchanged after call', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const volBefore = measureVolume(s)
    faceDetails(s)
    const volAfter = measureVolume(s)
    expect(volAfter).toBeCloseTo(volBefore, 6)
  })

  it('throws on mesh-only shape with E_SHAPE_TYPE_NO_BREP', () => {
    const fakeShape = { positions: new Float32Array([0, 0, 0]), indices: new Uint32Array([0]) }
    expect(() => faceDetails(fakeShape as never)).toThrow(/E_SHAPE_TYPE_NO_BREP/)
  })

  it('cylinder faceDetails includes cylinder surface type', async () => {
    const s = await cylinder({ radius: 5, height: 10 })
    const details = faceDetails(s)
    const cylFace = details.find((d) => d.surfaceType === 'cylinder')
    expect(cylFace).toBeDefined()
    expect(cylFace!.area).toBeGreaterThan(0)
    // Lateral area of cylinder = 2πrh = 2π × 5 × 10 ≈ 314.159
    expect(cylFace!.area).toBeCloseTo(2 * Math.PI * 5 * 10, 1)
  })

  it('sphere faceDetails has single face with large area', async () => {
    const s = await sphere({ radius: 5 })
    const details = faceDetails(s)
    expect(details).toHaveLength(1)
    expect(details[0]!.surfaceType).toBe('sphere')
    // Surface area = 4πr² = 4π × 25 ≈ 314.159
    expect(details[0]!.area).toBeCloseTo(4 * Math.PI * 25, 1)
  })
})
