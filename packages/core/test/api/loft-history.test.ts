import { withFreshExportName } from '../topology-journal/_support/shape-origin'
/**
 * @vitest-environment node
 *
 * M3 loft history: pure solid open loft exposes edge-level generated side faces
 * and caps while face coverage stays 'roles'; geometry matches kernel.loft.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { evolutionOf } from '../../src/topology/evolution-query'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { toProfileWireView } from '../../src/api/internal/profile-wire'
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

describe('loft native history (M3)', () => {
  it('R0 stop-loss: loft attaches explicit noTracking (no ordinal-role fabrication)', async () => {
    const api = cad()
    const bottom = await squareProfile(api, 5)
    const top = (await api.translate(await squareProfile(api, 3), [0, 0, 10])) as Shape
    const out = (await withFreshExportName(() => api.loft([bottom, top], { ruled: false }))) as Shape
    expect(journalOfShape(out)?.noTracking).toBe(true)
    const evo = evolutionOf(out)
    expect(evo.op).toBeNull()
    expect(evo.coverage).toBe('none')
    expect(evo.records).toEqual([])
    await expect(async () => api.faceRef(out, 1)).rejects.toThrow(/no-tracking/)
  })

  it('geometry matches baseline kernel.loft (volume / bbox / face count)', async () => {
    const api = cad()
    const bottom = await squareProfile(api, 5)
    const top = (await api.translate(await squareProfile(api, 3), [0, 0, 10])) as Shape
    const out = (await api.loft([bottom, top], { ruled: false })) as Shape
    const kernel = getBrepApi()
    const v1 = toProfileWireView(bottom)
    const v2 = toProfileWireView(top)
    let base: BrepHandle
    try {
      base = kernel.loft([v1.wrapped, v2.wrapped], false, undefined)
    } finally {
      if (!v1.borrowed) kernel.release(v1.wrapped)
      if (!v2.borrowed) kernel.release(v2.wrapped)
    }
    const outHandle = brepOf(out) as BrepHandle
    expect(kernel.getVolume(outHandle)).toBeCloseTo(kernel.getVolume(base), 6)
    expect(kernel.getVolume(outHandle)).toBeCloseTo((10 / 3) * (100 + 36 + 60), 4)
    const bbOut = kernel.getBoundingBox(outHandle)
    const bbBase = kernel.getBoundingBox(base)
    expect(bbOut.zmin).toBeCloseTo(bbBase.zmin, 6)
    expect(bbOut.zmax).toBeCloseTo(bbBase.zmax, 6)
    expect(kernel.getSubShapes(outHandle, 'face').length).toBe(kernel.getSubShapes(base, 'face').length)
  })
})