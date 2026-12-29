import { withFreshExportName } from '../topology-journal/_support/shape-origin'
/**
 * @vitest-environment node
 *
 * F11: boolean evolution coverage — 2-input union, N-input union, `cad.boolean`
 * array operands (glue path) and evolutionImages face attribution. All edge
 * targets must reference real output edges; no fabricated relations.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { evolutionImages, evolutionOf } from '../../src/topology/evolution-query'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

const HASH_BOUND = 2147483647

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  const kernel = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt', mode: 'brep' },
    kernel: { brep: kernel, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

type CadNs = Record<string, (...args: unknown[]) => Promise<unknown>>
const cad = () => createApiNamespaceWithEditorOps() as unknown as CadNs

function edgeHashes(shape: Shape): number[] {
  return Array.from(
    getBrepApi().subShapeHashes(brepOf(shape) as BrepHandle, 'edge', HASH_BOUND),
  )
}

function faceCount(shape: Shape): number {
  const h = brepOf(shape) as BrepHandle
  const faces = getBrepApi().getSubShapes(h, 'face')
  for (const f of faces) {
    try {
      getBrepApi().release(f)
    } catch {
      /* ignore */
    }
  }
  return faces.length
}

function assertEdgeTargetsValid(out: Shape, edges: NonNullable<ReturnType<typeof evolutionOf>['edges']>): void {
  const outHashes = edgeHashes(out)
  const items = [...edges.modified, ...edges.generated, ...edges.unchanged]
  for (const item of items) {
    for (const target of item.targets) {
      if (target.kind !== 'edge') continue
      expect(target.outputOrdinal).toBeGreaterThanOrEqual(0)
      expect(target.outputOrdinal).toBeLessThan(outHashes.length)
      if (target.hash !== undefined) expect(outHashes).toContain(target.hash)
    }
  }
}

describe('F11 boolean evolution coverage', () => {
  it('two-input union has exact coverage and non-empty edge evolution with valid targets', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(10, 10, 10))) as Shape
    const b = (await withFreshExportName(() => api.box(4, 4, 4, { pnt: [6, 3, 3] }))) as Shape
    const out = (await api.union(a, b)) as Shape
    const evo = evolutionOf(out)
    expect(evo.coverage).toBe('exact')
    expect(evo.edges).toBeDefined()
    expect(evo.edges!.modified.length + evo.edges!.unchanged.length + evo.edges!.generated.length).toBeGreaterThan(0)
    assertEdgeTargetsValid(out, evo.edges!)
    // Edge attribution must reference both inputs (kernel indices 0 and 1).
    const inputIndices = new Set(
      [...evo.edges!.modified, ...evo.edges!.unchanged].map((item) => item.input.inputIndex),
    )
    expect(inputIndices.has(0)).toBe(true)
    expect(inputIndices.has(1)).toBe(true)
  })

  it('multi-input union attributes inputIndex 2 and carries edge evolution', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(10, 10, 10))) as Shape
    const b = (await withFreshExportName(() => api.box(4, 4, 4, { pnt: [12, 0, 0] }))) as Shape
    const c = (await withFreshExportName(() => api.box(4, 4, 4, { pnt: [0, 12, 0] }))) as Shape
    const out = (await api.union(a, b, c)) as Shape
    const evo = evolutionOf(out)
    expect(evo.coverage).toBe('exact')
    expect(evo.edges).toBeDefined()
    assertEdgeTargetsValid(out, evo.edges!)
    const indices = new Set(evo.records.map((r) => r.inputIndex).filter((i): i is number => i !== undefined))
    expect(indices.has(2)).toBe(true)
  })

  it('cad.boolean array operands with explicit options expose evolution for both inputs', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(1, 1, 1))) as Shape
    const b = (await withFreshExportName(() => api.box(0.5, 0.5, 0.5, { pnt: [0.6, 0.5, 0.9] }))) as Shape
    const out = (await api.boolean([a], [b], 'unite', { fuzzyValue: 1e-6 })) as Shape
    const evo = evolutionOf(out)
    expect(evo.coverage).toBe('exact')
    expect(evo.edges).toBeDefined()
    assertEdgeTargetsValid(out, evo.edges!)
    const indices = new Set(evo.records.map((r) => r.inputIndex).filter((i): i is number => i !== undefined))
    expect(indices.has(0)).toBe(true)
    expect(indices.has(1)).toBe(true)
  })

  it('imprint-style union yields face images for every face of both operands', async () => {
    const api = cad()
    const a = (await withFreshExportName(() => api.box(1, 1, 1))) as Shape
    const b = (await withFreshExportName(() => api.box(0.5, 0.5, 0.5, { pnt: [0.6, 0.5, 0.9] }))) as Shape
    const out = (await api.union(a, b)) as Shape
    const evo = evolutionOf(out)
    expect(evo.coverage).toBe('exact')
    const aImages = evolutionImages(evo, {
      inputIndex: 0,
      kind: 'face',
      ordinals: Array.from({ length: faceCount(a) }, (_, i) => i),
    })
    const bImages = evolutionImages(evo, {
      inputIndex: 1,
      kind: 'face',
      ordinals: Array.from({ length: faceCount(b) }, (_, i) => i),
    })
    expect(aImages.length).toBeGreaterThanOrEqual(faceCount(a))
    expect(bImages.length).toBeGreaterThanOrEqual(faceCount(b))
    for (const ref of [...aImages, ...bImages]) {
      expect(ref.kind).toBe('face')
    }
  })
})