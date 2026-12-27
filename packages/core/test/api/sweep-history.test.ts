/**
 * @vitest-environment node
 *
 * M3 sweep history: geometry equivalence of native sweep history entries
 * against kernel.sweep, and the wired single-ring/single-strategy subset.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { BREP_HASH_BOUND, type BrepEvolutionData, type BrepHandle } from '../../src/brep/engine/types'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { evolutionOf } from '../../src/topology/evolution-query'
import { toProfileRingsView } from '../../src/api/internal/profile-wire'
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

function squareProfile(api: Record<string, (...args: unknown[]) => Promise<unknown>>, half: number): Promise<Shape> {
  return api.profile({
    contours: [{
      segments: [
        { kind: 'line', x1: -half, y1: -half, x2: half, y2: -half },
        { kind: 'line', x1: half, y1: -half, x2: half, y2: half },
        { kind: 'line', x1: half, y1: half, x2: -half, y2: half },
        { kind: 'line', x1: -half, y1: half, x2: -half, y2: -half },
      ],
    }],
  }) as Promise<Shape>
}

describe('sweep native history (M3)', () => {
  it('pipeWithHistory / sweepWithHistory geometry matches kernel.sweep on a straight spine', async () => {
    const api = cad()
    const profile = await squareProfile(api, 4)
    const spine = (await api.wire([[0, 0, 0], [0, 0, 30]])) as Shape
    const kernel = getBrepApi()
    const raw = getOcctKernel()
    const rings = toProfileRingsView(profile)
    const profileWire = rings[0]!.wrapped
    const spineHandle = brepOf(spine) as BrepHandle
    try {
      const base = kernel.sweep(profileWire, spineHandle)
      const pipe = raw.pipeWithHistory(profileWire as never, spineHandle as never, [], BREP_HASH_BOUND) as unknown as BrepEvolutionData
      const sweepDefault = raw.sweepWithHistory(profileWire as never, spineHandle as never, [], BREP_HASH_BOUND) as unknown as BrepEvolutionData
      const sweepRound = raw.sweepWithHistory(profileWire as never, spineHandle as never, [], BREP_HASH_BOUND, { transitionMode: 2 }) as unknown as BrepEvolutionData
      const baseVol = kernel.getVolume(base)
      expect(baseVol).toBeCloseTo(8 * 8 * 30, 3)
      // GOTCHA: pipeWithHistory does not match sweepPipeShell on this profile/spine
// (1280 vs 1920) — wire only sweepWithHistory, never pipeWithHistory.
      expect(kernel.getVolume(pipe.result)).not.toBeCloseTo(baseVol, 2)
      for (const [name, evo] of [['default', sweepDefault], ['round', sweepRound]] as const) {
        expect(kernel.getVolume(evo.result), name).toBeCloseTo(baseVol, 4)
        const bbBase = kernel.getBoundingBox(base)
        const bb = kernel.getBoundingBox(evo.result)
        expect(bb.zmax, name).toBeCloseTo(bbBase.zmax, 4)
        expect(kernel.getSubShapes(evo.result, 'face').length, name).toBe(kernel.getSubShapes(base, 'face').length)
      }
    } finally {
      for (const r of rings) {
        if (!r.borrowed) kernel.release(r.wrapped)
      }
    }
  })

  it('single-strategy single-ring occt sweep exposes spineFaces + edge-generated sides + caps', async () => {
    const api = cad()
    const profile = await squareProfile(api, 4)
    const spine = (await api.wire([[0, 0, 0], [0, 0, 30]])) as Shape
    const out = (await api.sweep(profile, spine, { originKey: 'sweep:part' })) as Shape
    const kernel = getBrepApi()
    expect(kernel.getVolume(brepOf(out) as BrepHandle)).toBeCloseTo(8 * 8 * 30, 3)

    const evo = evolutionOf(out)
    expect(evo.op).toBe('sweep')
    expect(evo.spineFaces).toBeDefined()
    expect(evo.spineFaces!.length).toBeGreaterThan(0)
    const resultFaces = kernel.getSubShapes(brepOf(out) as BrepHandle, 'face').length
    for (const sf of evo.spineFaces!) {
      expect(sf.facePositions.length).toBeGreaterThan(0)
      expect(sf.facePositions.every((p) => p >= 0 && p < resultFaces)).toBe(true)
    }
    expect(evo.edges).toBeDefined()
    expect(evo.edges!.generated.length).toBeGreaterThan(0)
    const faceTargets = evo.edges!.generated.flatMap((i) => i.targets).filter((t) => t.kind === 'face')
    expect(faceTargets.length).toBeGreaterThan(0)
    expect(faceTargets.every((t) => t.ref !== undefined)).toBe(true)
    expect(evo.caps).toBeDefined()
    expect(evo.caps!.first.length + evo.caps!.last.length).toBeGreaterThan(0)
  })
})