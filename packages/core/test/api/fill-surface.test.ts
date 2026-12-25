/**
 * @vitest-environment node
 *
 * cad.fillSurface — 通用 N 边自由曲面填充（OCCT BRepOffsetAPI_MakeFilling）。
 *
 * Covers:
 * 1. non-planar 4-edge saddle boundary (G0) → Face, area > 0, non-planar;
 * 2. wire input equivalence: same closed wire vs expanded Edge[] gives same area;
 * 3. support face G1: { edge, supportFace } defaults to G1 and meets the support
 *    plane tangentially (surface normal near the support edge ≈ ±Z);
 * 4. options pass-through (all numeric controls + anisotropy + interior points);
 * 5. negative paths: empty boundary, wrong shape kind, G1 without supportFace,
 *    supportFace + G0, non-face supportFace, bad options;
 * 6. platform identity: brepkit rejects before execution with E_BREP_UNSUPPORTED.
 *
 * Run: npx vitest run test/api/fill-surface.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { registerBrepkitBrepEngine } from '../../src/brep/engine/adapters/brepkit'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { getOcctKernel } from '../../src/occt-kernel/occtKernel'
import { brepOf } from '../../src/shape'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { fillSurface } from '../../src/api/surface-face'
import type { ShapeHandle } from 'occt-wasm'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

async function useOcct(): Promise<void> {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}

function exec(code: string): Promise<ExecutionResult> {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

const EDGES =
  'let e1 = cad.edge([0, 0, 0], [10, 0, 0])\n' +
  'let e2 = cad.edge([10, 0, 0], [10, 10, 6])\n' +
  'let e3 = cad.edge([10, 10, 6], [0, 10, 3])\n' +
  'let e4 = cad.edge([0, 10, 3], [0, 0, 0])\n'

/** 10×10 方形 profile 面（XY 平面，z=0）——支撑面 fixture。 */
const SUPPORT =
  'let support = cad.profile({ contours: [{"segments":[' +
  '{"kind":"line","x1":0,"y1":0,"x2":10,"y2":0},{"kind":"line","x1":10,"y1":0,"x2":10,"y2":10},' +
  '{"kind":"line","x1":10,"y1":10,"x2":0,"y2":10},{"kind":"line","x1":0,"y1":10,"x2":0,"y2":0}],"closed":true}] })\n'

function faceOf(result: ExecutionResult, part: string): Shape {
  expect(result.failedAt).toBeUndefined()
  const s = result.outputs.get(asPartName(part))
  if (!s) throw new Error(`no output for ${part}`)
  return s as Shape
}

describe('cad.fillSurface — geometry (occt, script face)', () => {
  it('non-planar 4-edge saddle boundary → Face with positive area and non-zero Z extent', async () => {
    await useOcct()
    const r = await exec(
      `${EDGES}let f = cad.fillSurface([e1, e2, e3, e4])\nlet a = cad.area(f)\nlet b = cad.bounds3D(f)\n`,
    )
    const face = faceOf(r, 'f')
    const area = Number(r.activeValues?.get('a' as never))
    expect(area).toBeGreaterThan(0)
    // 鞍形边界横跨 z=0..6：填充面必须真的离开初始平面
    const bounds = r.activeValues?.get('b' as never) as { zmax?: number; zmin?: number } | undefined
    const kernel = getBrepApi()
    const h = brepOf(face) as never
    expect(String(kernel.shapeType(h)).toLowerCase()).toBe('face')
    const bb = kernel.getBoundingBox(h)
    expect(bb.zmax - bb.zmin).toBeGreaterThan(1)
    void bounds
    expect(face).toBeDefined()
  })

  it('single Shape input is accepted (one boundary edge is not enough for a closed loop → kernel error, not a crash)', async () => {
    await useOcct()
    const r = await exec(`${EDGES}let f = cad.fillSurface(e1)\n`)
    // 单边不是闭合边界：内核如实失败（不静默造面、不崩栈）
    expect(r.failedAt).toBeDefined()
  })

  it('wire input equivalence: closed wire vs expanded Edge[] yields the same area', async () => {
    await useOcct()
    const edgesRun = await exec(`${EDGES}let f = cad.fillSurface([e1, e2, e3, e4])\nlet a = cad.area(f)\n`)
    expect(edgesRun.failedAt).toBeUndefined()
    const wireRun = await exec(
      `${EDGES}let w = cad.wireFromEdges([e1, e2, e3, e4], { closed: true })\nlet f = cad.fillSurface(w)\nlet a = cad.area(f)\n`,
    )
    expect(wireRun.failedAt).toBeUndefined()
    const aEdges = Number(edgesRun.activeValues?.get('a' as never))
    const aWire = Number(wireRun.activeValues?.get('a' as never))
    expect(aWire).toBeCloseTo(aEdges, 3)
  })

  it('support face G1: normal near the supported edge is tangent to the support plane (|nz| ≈ 1)', async () => {
    await useOcct()
    const r = await exec(
      `${SUPPORT}${EDGES}let f = cad.fillSurface([{ edge: e1, supportFace: support }, e2, e3, e4])\n`,
    )
    const face = faceOf(r, 'f')
    const kernel = getBrepApi()
    const h = brepOf(face) as never
    expect(String(kernel.shapeType(h)).toLowerCase()).toBe('face')
    // sample slightly inside the fill surface near the supported edge midpoint (5, 0, 0)
    const occt = getOcctKernel()
    const oh = h as unknown as ShapeHandle
    const near = occt.uvFromPoint(oh, { x: 5, y: 0.25, z: 0 })
    const n = occt.surfaceNormal(oh, near.u, near.v)
    const len = Math.hypot(n.x, n.y, n.z)
    expect(Math.abs(n.z) / len).toBeGreaterThan(0.9)
  })

  it('options pass-through: all numeric controls + anisotropy + interior points', async () => {
    await useOcct()
    const r = await exec(
      `${EDGES}let f = cad.fillSurface([e1, e2, e3, e4], { degree: 2, pointsOnCurve: 15, iterations: 5, ` +
      'tolerance2d: 1e-5, tolerance3d: 1e-4, toleranceAngular: 1e-2, toleranceCurvature: 0.1, ' +
      'maxDegree: 6, maxSegments: 8, anisotropy: true, points: [[5, 5, 2]] })\nlet a = cad.area(f)\n',
    )
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('a' as never))).toBeGreaterThan(0)
  })

  it('TS-level direct call covers every option parameter at the call site', async () => {
    await useOcct()
    const res = await exec(EDGES)
    expect(res.failedAt).toBeUndefined()
    const edges = ['e1', 'e2', 'e3', 'e4'].map((n) => res.outputs.get(asPartName(n)) as Shape)
    expect(edges.every((e) => e !== undefined)).toBe(true)
    const face = await fillSurface(edges, {
      degree: 2,
      pointsOnCurve: 15,
      iterations: 3,
      tolerance2d: 1e-5,
      tolerance3d: 1e-4,
      toleranceAngular: 1e-2,
      toleranceCurvature: 0.1,
      maxDegree: 6,
      maxSegments: 8,
      anisotropy: true,
      points: [[5, 5, 2]],
    })
    const h = brepOf(face) as never
    expect(String(getBrepApi().shapeType(h)).toLowerCase()).toBe('face')
  })
})

describe('cad.fillSurface — negative paths', () => {
  it('empty boundary → E_FILLSURFACE_EMPTY_BOUNDARY', async () => {
    await useOcct()
    const r = await exec('let f = cad.fillSurface([])\n')
    expect(JSON.stringify(r.failedAt)).toMatch(/E_FILLSURFACE_EMPTY_BOUNDARY/)
  })

  it('boundary shape is a face (not edge/wire) → E_FILLSURFACE_BAD_BOUNDARY', async () => {
    await useOcct()
    const r = await exec(`${SUPPORT}let f = cad.fillSurface(support)\n`)
    expect(JSON.stringify(r.failedAt)).toMatch(/E_FILLSURFACE_BAD_BOUNDARY/)
  })

  it("G1/G2 without supportFace → E_FILLSURFACE_SUPPORT_REQUIRED", async () => {
    await useOcct()
    for (const c of ['G1', 'G2']) {
      const r = await exec(`${EDGES}let f = cad.fillSurface([{ edge: e1, continuity: '${c}' }, e2, e3, e4])\n`)
      expect(JSON.stringify(r.failedAt)).toMatch(/E_FILLSURFACE_SUPPORT_REQUIRED/)
    }
  })

  it("supportFace with continuity 'G0' → E_FILLSURFACE_BAD_CONTINUITY", async () => {
    await useOcct()
    const r = await exec(
      `${SUPPORT}${EDGES}let f = cad.fillSurface([{ edge: e1, supportFace: support, continuity: 'G0' }, e2, e3, e4])\n`,
    )
    expect(JSON.stringify(r.failedAt)).toMatch(/E_FILLSURFACE_BAD_CONTINUITY/)
  })

  it("invalid continuity value → E_FILLSURFACE_BAD_CONTINUITY", async () => {
    await useOcct()
    const r = await exec(`${EDGES}let f = cad.fillSurface([{ edge: e1, continuity: 'G9' }, e2, e3, e4])\n`)
    expect(JSON.stringify(r.failedAt)).toMatch(/E_FILLSURFACE_BAD_CONTINUITY/)
  })

  it('supportFace is an edge (not face) → E_FILLSURFACE_BAD_SUPPORT', async () => {
    await useOcct()
    const r = await exec(`${EDGES}let f = cad.fillSurface([{ edge: e1, supportFace: e2 }, e2, e3, e4])\n`)
    expect(JSON.stringify(r.failedAt)).toMatch(/E_FILLSURFACE_BAD_SUPPORT/)
  })

  it('bad options (unknown key / negative / non-integer / wrong anisotropy / bad points) → E_FILLSURFACE_BAD_OPTIONS', async () => {
    await useOcct()
    const badOptions = [
      '{ foo: 1 }',
      '{ degree: 0 }',
      '{ degree: 2.5 }',
      '{ tolerance3d: -1 }',
      '{ anisotropy: 1 }',
      '{ points: [[1, 2]] }',
      '{ points: [[1, 2, 3], ["a", 0, 0]] }',
    ]
    for (const opts of badOptions) {
      const r = await exec(`${EDGES}let f = cad.fillSurface([e1, e2, e3, e4], ${opts})\n`)
      expect(JSON.stringify(r.failedAt), `options=${opts}`).toMatch(/E_FILLSURFACE_BAD_OPTIONS/)
    }
  })

  it('platform identity: brepkit engine refuses before execution with E_BREP_UNSUPPORTED', async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    // cad.wire is engine-neutral → execution reaches fillSurface's engine gate.
    const r = await exec(
      'let w = cad.wire([[0,0,0],[10,0,0],[10,10,5],[0,10,0]], { closed: true })\nlet f = cad.fillSurface(w)\n',
    )
    expect(r.failedAt).toBeDefined()
    const msg = JSON.stringify(r.failedAt)
    expect(msg).toMatch(/E_BREP_UNSUPPORTED/)
    expect(msg).toMatch(/fillSurface/)
    expect(msg).toMatch(/current=brepkit/)
  })
})