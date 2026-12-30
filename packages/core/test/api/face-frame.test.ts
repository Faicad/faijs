/**
 * P0-3/P0-4 faceFrame / planeFrame pure-data frame tests.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { faceFrame, planeFrame } from '../../src/api/plane-frame'
import { face as selectFaceEntity } from '../../src/api/entity'
import { asPartName } from '../../src/identity'
import type { Shape } from '../../src/shape/types'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)

afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)

async function boxShape(): Promise<Shape> {
  const r = await new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(
    'let part0 = cad.box(10, 20, 30, { pnt: [0, 0, 0] })',
  )
  expect(r.failedAt).toBeUndefined()
  return r.outputs.get(asPartName('part0')) as Shape
}

function close(actual: number[], expected: number[]): void {
  expect(actual.length).toBe(3)
  for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 9)
}

describe('planeFrame', () => {
  it('XZ offset 5 → normal -Y, origin (0,-5,0), xAxis +X, yAxis +Z', () => {
    const f = planeFrame({ plane: 'XZ', offset: 5 })
    close(f.origin, [0, -5, 0])
    close(f.normal, [0, -1, 0])
    close(f.xAxis, [1, 0, 0])
    close(f.yAxis, [0, 0, 1])
  })
  it('ZX offset 5 → normal +Y, origin (0,5,0), xAxis +Z, yAxis +X', () => {
    const f = planeFrame({ plane: 'ZX', offset: 5 })
    close(f.origin, [0, 5, 0])
    close(f.normal, [0, 1, 0])
    close(f.xAxis, [0, 0, 1])
    close(f.yAxis, [1, 0, 0])
  })
  it('named string and explicit {origin,normal,xAxis} forms resolve', () => {
    close(planeFrame('XY').normal, [0, 0, 1])
    const f = planeFrame({ origin: [1, 2, 3], normal: [0, 1, 0], xAxis: [1, 0, 0] })
    close(f.origin, [1, 2, 3])
    close(f.normal, [0, 1, 0])
    close(f.xAxis, [1, 0, 0])
    close(f.yAxis, [0, 0, -1])
  })
  it('unknown plane name reports E_PLANE_UNKNOWN', () => {
    expect(() => planeFrame({ plane: 'WAT' })).toThrow(/E_PLANE_UNKNOWN/)
  })
})

describe('faceFrame', () => {
  it('top face (>Z): origin face center, right-handed axes', async () => {
    const part = await boxShape()
    const f = faceFrame({ on: part, face: '>Z' })
    close(f.origin, [5, 10, 30])
    close(f.normal, [0, 0, 1])
    close(f.xAxis, [1, 0, 0])
    close(f.yAxis, [0, 1, 0])
  })
  it('flip reverses normal and recomputes yAxis right-handed', async () => {
    const part = await boxShape()
    const f = faceFrame({ on: part, face: '>Z', flip: true })
    close(f.normal, [0, 0, -1])
    close(f.xAxis, [1, 0, 0])
    close(f.yAxis, [0, -1, 0])
  })
  it('explicit xAxis is projected onto the face plane', async () => {
    const part = await boxShape()
    const f = faceFrame({ on: part, face: '>Z', xAxis: [1, 1, 0] })
    const d = 1 / Math.sqrt(2)
    close(f.xAxis, [d, d, 0])
    close(f.yAxis, [-d, d, 0])
  })
  it('xAxis parallel to normal throws E_FACE_FRAME_XAXIS_PARALLEL', async () => {
    const part = await boxShape()
    expect(() => faceFrame({ on: part, face: '>Z', xAxis: [0, 0, 1] })).toThrow(/E_FACE_FRAME_XAXIS_PARALLEL/)
  })
  it('accepts face EntityRef and selector string; rejects 1-based ordinal', async () => {
    const part = await boxShape()
    const topRef = selectFaceEntity(part, 'top')
    const byRef = faceFrame({ on: part, face: topRef })
    expect(Math.abs(byRef.normal[2]!)).toBeCloseTo(1, 6)
    expect(() => faceFrame({ on: part, face: 6 as never })).toThrow(/E_SELECTION_BAD_INPUT/)
    const f = faceFrame({ on: part, face: '>X' })
    close(f.normal, [1, 0, 0])
  })
})