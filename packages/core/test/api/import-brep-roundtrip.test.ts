/**
 * @vitest-environment node
 *
 * F6: `cad.exportBrep` binary option + `cad.import_brep` inline text / data sources.
 *
 * Covers:
 * 1. `exportBrep(shape)` default still returns BREP text (string);
 * 2. `exportBrep(shape, { binary: true })` returns binary BREP (`Uint8Array`);
 * 3. options contract: unknown keys / non-boolean `binary` / non-object → E_EXPORT_BREP_BAD_OPTIONS;
 * 4. script round-trip: `cad.exportBrep(part0)` → `cad.import_brep({ text })` and
 *    `cad.exportBrep(part0, { binary: true })` → `cad.import_brep({ data })` → same volume/faces;
 * 5. `import_brep({ text | data })` needs no assets backend (library-level direct call).
 *
 * Run: npx vitest run test/api/import-brep-roundtrip.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import { loadBrepBinary } from '../../src/brep/brep-ops'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { exportBrep } from '../../src/api/export-brep'
import { importBrepImpl } from '../../src/api/import-brep'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { configureHost, hostPorts } from '../support/host-env'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
  configureHost('node')
})

async function useOcct(): Promise<void> {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}

function makeRuntime(): CadRuntime {
  return new CadRuntime(hostPorts('node'), { cad: createApiNamespaceWithEditorOps() })
}

function exec(code: string): Promise<ExecutionResult> {
  return makeRuntime().execute(code)
}

const BOX = 'let part0 = cad.box(10, 20, 30, { pnt: [0, 0, 0] })\n'

describe('cad.exportBrep / cad.import_brep — text & binary round-trip (script face)', () => {
  it('text round-trip: exportBrep → import_brep({ text }) keeps volume and face count', async () => {
    await useOcct()
    const tRun = await exec(`${BOX}let t = cad.exportBrep(part0)\n`)
    expect(tRun.failedAt).toBeUndefined()
    expect(typeof tRun.activeValues?.get('t' as never)).toBe('string')
    const r = await exec(
      `${BOX}let t = cad.exportBrep(part0)\nlet p1 = cad.import_brep({ text: t })\nlet v1 = cad.volume(p1)\nlet f1 = cad.faceCount(p1)\n`,
    )
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('v1' as never))).toBeCloseTo(6000, 1)
    expect(Number(r.activeValues?.get('f1' as never))).toBe(6)
  })

  it('binary round-trip: exportBrep({ binary: true }) → import_brep({ data }) keeps volume and face count', async () => {
    await useOcct()
    const bRun = await exec(`${BOX}let b = cad.exportBrep(part0, { binary: true })\n`)
    expect(bRun.failedAt).toBeUndefined()
    const bytes = bRun.activeValues?.get('b' as never)
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect((bytes as Uint8Array).byteLength).toBeGreaterThan(0)
    const r = await exec(
      `${BOX}let b = cad.exportBrep(part0, { binary: true })\nlet p2 = cad.import_brep({ data: b })\nlet v2 = cad.volume(p2)\nlet f2 = cad.faceCount(p2)\n`,
    )
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('v2' as never))).toBeCloseTo(6000, 1)
    expect(Number(r.activeValues?.get('f2' as never))).toBe(6)
  })
})

describe('exportBrep options contract (library level)', () => {
  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const brep = await getActiveBrepEngine()
    configureBackends({
      contractVersion: CONTRACT_VERSION,
      config: { brepEngineId: 'occt', hostEnv: 'node' },
      kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
      fonts: undefined,
      texture: undefined,
      assets: undefined,
      events: { emit: () => undefined },
    } as unknown as Backends)
  }, 120000)

  async function boxShape(): Promise<Shape> {
    const result = await makeRuntime().execute(BOX)
    return result.outputs.get(asPartName('part0')) as Shape
  }

  it('default returns string, { binary: false } also returns string, { binary: true } returns Uint8Array', async () => {
    const box = await boxShape()
    expect(typeof exportBrep(box)).toBe('string')
    expect(typeof exportBrep(box, { binary: false })).toBe('string')
    expect(exportBrep(box, { binary: true })).toBeInstanceOf(Uint8Array)
  })

  it('unknown option / non-boolean binary / non-object options → E_EXPORT_BREP_BAD_OPTIONS', async () => {
    const box = await boxShape()
    expect(() => exportBrep(box, { foo: 1 } as never)).toThrow(/E_EXPORT_BREP_BAD_OPTIONS/)
    expect(() => exportBrep(box, { binary: 'yes' } as never)).toThrow(/E_EXPORT_BREP_BAD_OPTIONS/)
    expect(() => exportBrep(box, 42 as never)).toThrow(/E_EXPORT_BREP_BAD_OPTIONS/)
    expect(() => exportBrep(box, [] as never)).toThrow(/E_EXPORT_BREP_BAD_OPTIONS/)
  })

  it('import_brep({ text }) and import_brep({ data }) work without an assets backend', async () => {
    const box = await boxShape()
    const text = exportBrep(box) as string
    const data = exportBrep(box, { binary: true }) as Uint8Array
    const kernel = getBrepApi()
    const fromText = await importBrepImpl({ text })
    const fromData = await importBrepImpl({ data })
    expect(Math.abs(kernel.getVolume(brepOf(fromText) as never))).toBeCloseTo(6000, 1)
    expect(Math.abs(kernel.getVolume(brepOf(fromData) as never))).toBeCloseTo(6000, 1)
  })

  it('loadBrepBinary (L1 helper) unwraps the single solid and keeps the volume', async () => {
    const box = await boxShape()
    const data = exportBrep(box, { binary: true }) as Uint8Array
    const kernel = getBrepApi()
    const loaded = loadBrepBinary(kernel, data, { allowNonSolid: true, multiSolid: 'all' })
    expect(Math.abs(kernel.getVolume(loaded.solid))).toBeCloseTo(6000, 1)
    expect(loaded.multiSolidCount).toBeUndefined()
  })
})