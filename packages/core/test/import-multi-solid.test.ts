/**
 * @vitest-environment node
 *
 * D1 regression: multi-solid STEP / BREP import must keep every solid (compound),
 * not silently truncate to the first one. `loadBrep` default stays take-first
 * for legacy callers (GOTCHA below).
 *
 * Run: npx vitest run test/import-multi-solid.test.ts --maxWorkers=1
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { HostPorts } from '../src/cad-runtime/ports'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../src/runtime-state'
import { getActiveBrepEngine } from '../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from './support/engine-registry-reset'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'
import { getBrepApi } from '../src/brep/handle-bridge'
import { createEditorRuntime } from './support/editor-ops'
import { loadBrep } from '../src/brep/brep-ops'
import { asPartName } from '../src/identity'

let stepBuffer: ArrayBuffer
let brepBuffer: ArrayBuffer
let kernel: ReturnType<typeof getBrepApi>

function makePorts(buffer: ArrayBuffer): HostPorts {
  return {
    events: { emit: () => undefined },
    hostEnv: 'node',
    assets: {
      resolveByKey: async () => ({ bytes: buffer }),
      resolveFile: async () => buffer,
      resolveUrl: async () => ({ bytes: buffer }),
    },
  } as unknown as HostPorts
}

beforeAll(async () => {
  __resetEngineRegistriesForTests()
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
  kernel = getBrepApi()
  const a = kernel.makeBox(10, 10, 10)
  const b0 = kernel.makeBox(10, 10, 10)
  const b = kernel.translate(b0, 30, 0, 0)
  kernel.release(b0)
  const comp = kernel.makeCompound([a, b])
  kernel.release(a)
  kernel.release(b)
  const stepText = kernel.exportStep(comp)
  stepBuffer = new TextEncoder().encode(stepText).buffer
  const brepText = kernel.toBREP!(comp)
  brepBuffer = new TextEncoder().encode(brepText).buffer
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

describe('D1: import_step / import_brep keep all solids', () => {
  it('import_step: two disjoint boxes → volume 2000, 2 solids, 12 faces, info diagnostic', async () => {
    const runtime = createEditorRuntime(makePorts(stepBuffer), 'brep')
    const result = await runtime.execute(
      `let imp = cad.import_step({ path: 'multi.step' })\nlet v = cad.volume(imp)\nlet r = imp`,
    )
    expect(result.failedAt).toBeUndefined()
    const entry = result.brepSolids!.get(asPartName('imp'))!
    expect(entry).toBeDefined()
    expect(kernel.getSubShapes(entry.solid, 'solid').length).toBe(2)
    expect(kernel.getSubShapes(entry.solid, 'face').length).toBe(12)
    expect(Number(result.activeValues?.get(asPartName('v')))).toBeCloseTo(2000, 1)
    const diag = result.infoEntries?.find((e) => e.code === 'W_IMPORT_MULTI_SOLID')
    expect(diag).toBeDefined()
    expect(diag!.severity).toBe('info')
    expect(diag!.details).toMatchObject({ solidCount: 2 })
  }, 120000)

  it('import_brep: BREP text with two disjoint boxes → volume 2000, 2 solids, 12 faces', async () => {
    const runtime = createEditorRuntime(makePorts(brepBuffer), 'brep')
    const result = await runtime.execute(
      `let imp = cad.import_brep({ asset: 'multi' })\nlet v = cad.volume(imp)\nlet r = imp`,
    )
    expect(result.failedAt).toBeUndefined()
    const entry = result.brepSolids!.get(asPartName('imp'))!
    expect(kernel.getSubShapes(entry.solid, 'solid').length).toBe(2)
    expect(kernel.getSubShapes(entry.solid, 'face').length).toBe(12)
    expect(Number(result.activeValues?.get(asPartName('v')))).toBeCloseTo(2000, 1)
    const diag = result.infoEntries?.find((e) => e.code === 'W_IMPORT_MULTI_SOLID')
    expect(diag?.op).toBe('import_brep')
    expect(diag!.severity).toBe('info')
  }, 120000)

  it('subtract on an imported compound cuts one solid and keeps the other', async () => {
    const runtime = createEditorRuntime(makePorts(stepBuffer), 'brep')
    const result = await runtime.execute(
      [
        `let imp = cad.import_step({ path: 'multi.step' })`,
        `let tool = cad.box(10, 10, 5, { pnt: [0, 0, 0] })`,
        `let cut = cad.subtract(imp, tool)`,
        `let v = cad.volume(cut)`,
      ].join('\n'),
    )
    expect(result.failedAt).toBeUndefined()
    const entry = result.brepSolids!.get(asPartName('cut'))!
    expect(kernel.getSubShapes(entry.solid, 'solid').length).toBe(2)
    expect(Number(result.activeValues?.get(asPartName('v')))).toBeCloseTo(1500, 1)
  }, 120000)

  it('GOTCHA: loadBrep default (no multiSolid) still takes first solid only', () => {
    // Legacy contract: cad.load and other callers rely on single-part take-first.
    const first = loadBrep(kernel, stepBuffer, { allowNonSolid: true })
    expect(first.multiSolidCount).toBe(2)
    expect(kernel.getSubShapes(first.solid, 'solid').length).toBe(1)
    expect(kernel.getVolume(first.solid)).toBeCloseTo(1000, 1)
    const all = loadBrep(kernel, stepBuffer, { allowNonSolid: true, multiSolid: 'all' })
    expect(all.multiSolidCount).toBe(2)
    expect(kernel.getSubShapes(all.solid, 'solid').length).toBe(2)
    expect(kernel.getSubShapes(all.solid, 'face').length).toBe(12)
  })
})