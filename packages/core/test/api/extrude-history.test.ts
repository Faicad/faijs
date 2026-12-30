import { withFreshExportName } from '../topology-journal/_support/shape-origin'
/**
 * @vitest-environment node
 *
 * M3 extrude history: pure unidirectional fixed-length path carries exact face
 * and edge evolution while geometry matches the baseline kernel extrude.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { evolutionOf } from '../../src/topology/evolution-query'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
  const api = await createOcctPrimitives()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: api },
  } as unknown as Backends)
}, 120000)

function cad(): Record<string, (...args: unknown[]) => Promise<unknown>> {
  return createApiNamespaceWithEditorOps() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
}

async function squareProfile(api: Record<string, (...args: unknown[]) => Promise<unknown>>): Promise<Shape> {
  return (await api.profile({
    contours: [{
      segments: [
        { kind: 'line', x1: -5, y1: -5, x2: 5, y2: -5 },
        { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 },
        { kind: 'line', x1: 5, y1: 5, x2: -5, y2: 5 },
        { kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },
      ],
    }],
  })) as Shape
}

describe('extrude native history (M3)', () => {
  it('extrude output carries new lineage ShapeEvolution diagnostic structure (old lastOp snapshot backfill removed in Phase 2)', async () => {
    const { evolution } = await import('../../src/api/evolution')
    const api = cad()
    const profile = await squareProfile(api)
    const out = (await withFreshExportName(() => api.extrude(profile, { length: 7 }))) as Shape
    const evo = evolution(out)

    expect(evo.shape).toBe(out)
    expect(Array.isArray(evo.incoming)).toBe(true)
    for (const e of evo.incoming) {
      expect(e.to).toBe(out)
      expect(e.from).toBeDefined()
      expect(e.kindMaps.face.status === 'available' || e.kindMaps.face.status === 'unavailable').toBe(true)
    }
    expect(evo.generated !== undefined && 'face' in evo.generated && 'edge' in evo.generated && 'vertex' in evo.generated).toBe(true)
    expect(getBrepApi().getSubShapes(brepOf(out) as BrepHandle, 'face').length).toBe(6)
  })

  it('geometry matches baseline kernel.extrude (volume / bbox / faces / surface types)', async () => {
    const api = cad()
    const profile = await squareProfile(api)
    const out = (await api.extrude(profile, 7)) as Shape
    const kernel = getBrepApi()
    const baseline = getOcctKernel().extrude(brepOf(profile) as never, 0, 0, 7) as unknown as BrepHandle

    expect(kernel.getVolume(brepOf(out) as BrepHandle)).toBeCloseTo(kernel.getVolume(baseline), 6)
    expect(kernel.getVolume(brepOf(out) as BrepHandle)).toBeCloseTo(700, 4)
    const bbOut = kernel.getBoundingBox(brepOf(out) as BrepHandle)
    const bbBase = kernel.getBoundingBox(baseline)
    expect(bbOut.xmin).toBeCloseTo(bbBase.xmin, 6)
    expect(bbOut.xmax).toBeCloseTo(bbBase.xmax, 6)
    expect(bbOut.zmax).toBeCloseTo(bbBase.zmax, 6)
    const facesOut = kernel.getSubShapes(brepOf(out) as BrepHandle, 'face')
    const facesBase = kernel.getSubShapes(baseline, 'face')
    expect(facesOut.length).toBe(6)
    expect(facesOut.length).toBe(facesBase.length)
    expect(facesOut.map((f) => kernel.surfaceType(f)).sort()).toEqual(
      facesBase.map((f) => kernel.surfaceType(f)).sort(),
    )
  })

  it('unwired branch (both:true) degrades to roles coverage without fake exact', async () => {
    const api = cad()
    const profile = await squareProfile(api)
    const out = (await api.extrude(profile, { length: 8, both: true })) as Shape
    const evo = evolutionOf(out)
    expect(evo.coverage).not.toBe('exact')
    expect(['roles', 'none']).toContain(evo.coverage)
    expect(evo.generated).toEqual([])
  })
})