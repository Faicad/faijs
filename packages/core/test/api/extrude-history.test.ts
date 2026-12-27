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
  it('pure unidirectional extrude yields exact face/edge/caps evolution', async () => {
    const api = cad()
    const profile = await squareProfile(api)
    const out = (await api.extrude(profile, { length: 7, originKey: 'ext:part' })) as Shape
    const evo = evolutionOf(out)

    expect(evo.op).toBe('extrude')
    expect(evo.coverage).toBe('exact')
    expect(evo.caps).toBeDefined()
    expect(evo.caps!.first.length).toBeGreaterThan(0)
    expect(evo.caps!.last.length).toBeGreaterThan(0)
    // Profile face survives verbatim (hash in result): unchanged record for input 0.
    const unchangedProfile = evo.unchanged.find((r) => r.inputIndex === 0 && r.inputOrdinal === 0)
    expect(unchangedProfile).toBeDefined()
    // Profile edges generate the 4 side wall faces.
    expect(evo.edges).toBeDefined()
    expect(evo.edges!.generated.length).toBeGreaterThanOrEqual(4)
    const sideFaces = evo.edges!.generated.flatMap((i) => i.targets).filter((t) => t.kind === 'face')
    expect(sideFaces.length).toBeGreaterThanOrEqual(4)
    expect(sideFaces.every((t) => t.ref !== undefined)).toBe(true)
    // Result has 6 faces: 1 unchanged profile + 5 generated (4 walls + end cap).
    expect(evo.generated.length).toBe(5)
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