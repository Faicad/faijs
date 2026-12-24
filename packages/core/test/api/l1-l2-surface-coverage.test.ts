/**
 * @vitest-environment node
 *
 * L1/L2 API 覆盖补强（质量改进 Phase 0C）：
 * 直接以真实调用覆盖此前仅靠「未使用 import / 类型提及」被误判为已覆盖的公开导出
 * （`structCompound`、`asset`、`BREPKIT_BREP_ENGINE_ID`）以及若干未覆盖的 options 参数
 * （helix `axis`/`origin`、sketchOnSurface `as`、punchHole `baseFeature`/`offset`/`scaleMode`、
 * nurbsCurve `periodic`、nurbsSurface `periodicU`/`periodicV`）。
 *
 * Run: npx vitest run test/api/l1-l2-surface-coverage.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { BREPKIT_BREP_ENGINE_ID } from '../../src/brep/engine/adapters/brepkit'
import { structCompound, asset } from '../../src/api/index'
import { configureBackends, getRuntimeState, type Backends } from '../../src/runtime-state'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { asPartName } from '../../src/identity'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function exec(code: string): Promise<ExecutionResult> {
  return new CadRuntime({ events: { emit: () => {} } } as HostPorts, {
    cad: createApiNamespaceWithEditorOps(),
  }).execute(code)
}

describe('L1 value exports coverage (real value usage, not unused imports)', () => {
  it('BREPKIT_BREP_ENGINE_ID names the brepkit engine adapter', () => {
    expect(BREPKIT_BREP_ENGINE_ID).toBe('brepkit')
  })

  it('structCompound builds a compound Shape from child shapes', () => {
    const c0 = structCompound([])
    expect(c0.kind).toBe('compound')
    const leaf = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) }
    const c1 = structCompound([leaf])
    expect(c1.kind).toBe('compound')
    expect((c1 as unknown as { children: unknown[] }).children).toHaveLength(1)
  })

  it('asset decodes resolved asset bytes to UTF-8 and errors when assets backend is absent', async () => {
    const saved = (getRuntimeState() as { backends?: Backends }).backends
    try {
      configureBackends({
        ...saved,
        assets: {
          resolveByKey: async (key: string) => ({ bytes: new TextEncoder().encode(`svg:${key}`).buffer as ArrayBuffer }),
        },
      } as unknown as Backends)
      await expect(asset('logo')).resolves.toBe('svg:logo')

      configureBackends({ ...saved, assets: undefined } as unknown as Backends)
      await expect(asset('logo')).rejects.toThrow(/assets not available/)
    } finally {
      if (saved) configureBackends(saved)
    }
  })
})

describe('L2 option-container parameter coverage via script calls', () => {
  const SQ_LOOP = `{ segments: [
  { kind: 'line', x1: 1, y1: 1, x2: 3, y2: 1 },
  { kind: 'line', x1: 3, y1: 1, x2: 3, y2: 3 },
  { kind: 'line', x1: 3, y1: 3, x2: 1, y2: 3 },
  { kind: 'line', x1: 1, y1: 3, x2: 1, y2: 1 },
] }`

  it('helix uses explicit axis and origin', async () => {
    const r = await exec(`let part1 = cad.helix({ radius: 3, pitch: 2, turns: 2, axis: [1, 0, 0], origin: [10, 0, 0] })\n`)
    expect(r.failedAt).toBeUndefined()
    expect(r.outputs.get(asPartName('part1'))).toBeDefined()
  })

  it('nurbsCurve accepts explicit periodic flag', async () => {
    const r = await exec(
      `let part1 = cad.nurbsCurve({ degree: 1, poles: [[0,0,0],[10,0,0]], knots: [0,1], multiplicities: [2,2], periodic: false })\n`,
    )
    expect(r.failedAt).toBeUndefined()
  })

  it('nurbsSurface accepts explicit periodicU and periodicV flags', async () => {
    const r = await exec(
      `let part1 = cad.nurbsSurface({ degreeU: 1, degreeV: 1, poles: [[[-5,-5,0],[5,-5,0]],[[-5,5,0],[5,5,0]]], knotsU: [0,1], knotsV: [0,1], multiplicitiesU: [2,2], multiplicitiesV: [2,2], periodicU: false, periodicV: false })\n`,
    )
    expect(r.failedAt).toBeUndefined()
  })

  it('sketchOnSurface honors as:"wire"', async () => {
    const r = await exec(
      `let b = cad.box(10, 10, 10)\nlet part1 = cad.sketchOnSurface({ contours: [${SQ_LOOP}], on: b, face: '>Z', as: 'wire' })\n`,
    )
    expect(r.failedAt).toBeUndefined()
    const out = r.outputs.get(asPartName('part1')) as { kind?: string } | undefined
    expect(out?.kind).not.toBe('solid')
  })

  it('punchHole honors baseFeature, offset and scaleMode options', async () => {
    const r = await exec(
      `let b = cad.box(10, 10, 10)\nlet part1 = cad.punchHole({ contours: [${SQ_LOOP}], on: b, face: '>Z', height: 5, baseFeature: b, offset: 0, scaleMode: 'bounds' })\n`,
    )
    expect(r.failedAt).toBeUndefined()
    expect(r.outputs.get(asPartName('part1'))).toBeDefined()
  })
})
