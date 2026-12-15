/**
 * I-2: volumeCenterOfMass public API and return-shape consistency.
 *
 * Verifies:
 *  - cad.volumeCenterOfMass(box) returns [x, y, z] array (not {x,y,z} object).
 *  - Result matches kernel.getCenterOfMass numerically.
 *  - Symmetric box → COM at geometric center.
 *  - Non-symmetric (cantilever) box → COM at expected half-widths.
 *  - measureVolumeProps returns {volume, centerOfMass:{x,y,z}} object form.
 *  - measureVolumeProps.centerOfMass matches volumeCenterOfMass numerically.
 *  - volumeCenterOfMass matches measureVolume (volume consistency).
 *  - Translated shape → COM shifts by the translation vector.
 *  - Non-uniform scaling: different dimension ratios shift COM proportionally.
 *  - Throws E_SHAPE_TYPE_NO_BREP on mesh-only shapes.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, getBackends, type Backends } from '../../../src/runtime-state'
import { box } from '../../../src/api/primitives'
import { translate } from '../../../src/api/transform'
import { volumeCenterOfMass, linearCenterOfMass } from '../../../src/api/measure-query'
import { measureVolumeProps, measureVolume } from '../../../src/api/generated/measurement'
import { brepOf } from '../../../src/shape'
import type { BrepHandle } from '../../../src/brep/engine/types'

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

describe('I-2: volumeCenterOfMass API', () => {
  it('returns [x, y, z] array (not {x,y,z} object)', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const com = volumeCenterOfMass(s)
    expect(Array.isArray(com)).toBe(true)
    expect(com).toHaveLength(3)
    expect(typeof com[0]).toBe('number')
    expect(typeof com[1]).toBe('number')
    expect(typeof com[2]).toBe('number')
  })

  it('symmetric box → COM at geometric center [5, 5, 5] (half-widths)', async () => {
    // box origin at corner; COM is at half-widths
    const s = await box({ width: 10, depth: 10, height: 10 })
    const com = volumeCenterOfMass(s)
    expect(com[0]).toBeCloseTo(5, 6)
    expect(com[1]).toBeCloseTo(5, 6)
    expect(com[2]).toBeCloseTo(5, 6)
  })

  it('translated box → COM translated accordingly', async () => {
    const s0 = await box({ width: 10, depth: 10, height: 10 })
    const s = await translate(s0, { offset: [5, 0, 0] })
    const com = volumeCenterOfMass(s)
    // original COM [5,5,5] + translate [5,0,0] = [10,5,5]
    expect(com[0]).toBeCloseTo(10, 6)
    expect(com[1]).toBeCloseTo(5, 6)
    expect(com[2]).toBeCloseTo(5, 6)
  })

  it('matches kernel.getCenterOfMass numerically', async () => {
    const s = await box({ width: 20, depth: 10, height: 5 })
    const com = volumeCenterOfMass(s)
    const kernel = getBackends().kernel.brep as {
      getCenterOfMass: (h: unknown) => { x: number; y: number; z: number }
    }
    const h0 = brepOf(s) as BrepHandle
    const raw = kernel.getCenterOfMass(h0)
    expect(com[0]).toBeCloseTo(raw.x, 6)
    expect(com[1]).toBeCloseTo(raw.y, 6)
    expect(com[2]).toBeCloseTo(raw.z, 6)
  })

  it('non-symmetric box → COM at expected half-widths', async () => {
    // A 20×4×2 box: COM should be at [10, 2, 1] (half of each dimension)
    const s = await box({ width: 20, depth: 4, height: 2 })
    const vcom = volumeCenterOfMass(s)
    expect(vcom[0]).toBeCloseTo(10, 6)
    expect(vcom[1]).toBeCloseTo(2, 6)
    expect(vcom[2]).toBeCloseTo(1, 6)
    expect(Array.isArray(vcom)).toBe(true)
  })

  it('throws on mesh-only shape (no BREP handle)', () => {
    // A plain object without brep handle should throw
    const fakeShape = { positions: new Float32Array([0, 0, 0]), indices: new Uint32Array([0]) }
    expect(() => volumeCenterOfMass(fakeShape as never)).toThrow(/E_SHAPE_TYPE_NO_BREP/)
  })

  it('throws with descriptive error mentioning volumeCenterOfMass', () => {
    const fakeShape = { positions: new Float32Array([0, 0, 0]), indices: new Uint32Array([0]) }
    try {
      volumeCenterOfMass(fakeShape as never)
    } catch (err) {
      expect((err as Error).message).toContain('volumeCenterOfMass')
      expect((err as Error).message).toContain('BREP')
    }
  })
})

describe('I-2: measureVolumeProps TS/library surface', () => {
  it('returns { volume, centerOfMass: {x,y,z} } object form', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const props = measureVolumeProps(s)
    expect(typeof props.volume).toBe('number')
    expect(props.volume).toBeCloseTo(1000, 2)
    expect(typeof props.centerOfMass).toBe('object')
    expect(props.centerOfMass).not.toBeInstanceOf(Array)
    expect(typeof props.centerOfMass.x).toBe('number')
    expect(typeof props.centerOfMass.y).toBe('number')
    expect(typeof props.centerOfMass.z).toBe('number')
  })

  it('measureVolumeProps.centerOfMass matches volumeCenterOfMass numerically', async () => {
    const s = await box({ width: 15, depth: 8, height: 3 })
    const props = measureVolumeProps(s)
    const vcom = volumeCenterOfMass(s)
    expect(props.centerOfMass.x).toBeCloseTo(vcom[0], 6)
    expect(props.centerOfMass.y).toBeCloseTo(vcom[1], 6)
    expect(props.centerOfMass.z).toBeCloseTo(vcom[2], 6)
  })

  it('measureVolumeProps.volume matches measureVolume', async () => {
    const s = await box({ width: 12, depth: 7, height: 4 })
    const props = measureVolumeProps(s)
    const vol = measureVolume(s)
    expect(props.volume).toBeCloseTo(vol, 6)
    expect(props.volume).toBeCloseTo(336, 1) // 12×7×4 = 336
  })
})

describe('I-2: COM consistency across different dimension ratios', () => {
  it('wide flat box: COM reflects non-uniform dimensions', async () => {
    // 100×10×2 → COM at [50, 5, 1]
    const s = await box({ width: 100, depth: 10, height: 2 })
    const com = volumeCenterOfMass(s)
    expect(com[0]).toBeCloseTo(50, 4)
    expect(com[1]).toBeCloseTo(5, 4)
    expect(com[2]).toBeCloseTo(1, 4)
  })

  it('tall thin box: COM reflects non-uniform dimensions', async () => {
    // 5×5×100 → COM at [2.5, 2.5, 50]
    const s = await box({ width: 5, depth: 5, height: 100 })
    const com = volumeCenterOfMass(s)
    expect(com[0]).toBeCloseTo(2.5, 4)
    expect(com[1]).toBeCloseTo(2.5, 4)
    expect(com[2]).toBeCloseTo(50, 4)
  })

  it('3D translation: COM shifts by full translation vector', async () => {
    const s0 = await box({ width: 10, depth: 10, height: 10 })
    const s = await translate(s0, { offset: [3, 7, 11] })
    const com = volumeCenterOfMass(s)
    // original COM [5,5,5] + translate [3,7,11] = [8,12,16]
    expect(com[0]).toBeCloseTo(8, 4)
    expect(com[1]).toBeCloseTo(12, 4)
    expect(com[2]).toBeCloseTo(16, 4)
  })
})
