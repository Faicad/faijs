/**
 * @vitest-environment node
 *
 * F1 — cad.twistExtrude extensions (no new parameter slots):
 * - negative angleRad = left-handed twist (mirror handedness of positive angle);
 * - planar Face input with holes: outer ring swept, each inner ring swept and cut;
 * - non-wire/non-face input rejected with TWIST_BAD_PROFILE;
 * - zero angle / zero extrusion vector errors preserved.
 *
 * Run: npx vitest run test/brep-operations/twist-extrude-extensions.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm, getOcctKernel } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

function exec(code: string): Promise<ExecutionResult> {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

function outputOf(result: ExecutionResult, part: string): Shape {
  expect(result.failedAt).toBeUndefined()
  const s = result.outputs.get(asPartName(part))
  if (!s) throw new Error(`no output for ${part}`)
  return s as Shape
}

const RECT_WIRE = 'let w = cad.wire([[-5,-2,0],[5,-2,0],[5,2,0],[-5,2,0]], { closed: true })\n'

function rectSegments(x0: number, y0: number, x1: number, y1: number): string {
  return (
    `[{ kind: 'line', x1: ${x0}, y1: ${y0}, x2: ${x1}, y2: ${y0} },` +
    ` { kind: 'line', x1: ${x1}, y1: ${y0}, x2: ${x1}, y2: ${y1} },` +
    ` { kind: 'line', x1: ${x1}, y1: ${y1}, x2: ${x0}, y2: ${y1} },` +
    ` { kind: 'line', x1: ${x0}, y1: ${y1}, x2: ${x0}, y2: ${y0} }]`
  )
}

/** 20×20 outer square with an 8×8 centered hole (area 400 - 64 = 336). */
const FACE_WITH_HOLE =
  `let f = cad.profile({ contours: [\n` +
  `  { closed: true, segments: ${rectSegments(-10, -10, 10, 10)} },\n` +
  `  { closed: true, segments: ${rectSegments(-4, -4, 4, 4)} },\n` +
  `] })\n`

describe('F1 — twistExtrude negative angle and face input', () => {
  it('positive angle regression: wire + DEGREE(90) → solid with height 25', async () => {
    const r = await exec(`${RECT_WIRE}let s = cad.twistExtrude(w, DEGREE(90), [0,0,0], [0,0,25])\n`)
    const s = outputOf(r, 's')
    const bb = getBrepApi().getBoundingBox(brepOf(s) as never)
    expect(bb.zmax).toBeCloseTo(25, 2)
    expect(getOcctKernel().isValid(brepOf(s) as never)).toBe(true)
  })

  it('negative angle (left-handed) produces valid solid, same volume/bbox family, different geometry', async () => {
    const posRun = await exec(`${RECT_WIRE}let s = cad.twistExtrude(w, DEGREE(90), [0,0,0], [0,0,25])\n`)
    const negRun = await exec(`${RECT_WIRE}let s = cad.twistExtrude(w, DEGREE(-90), [0,0,0], [0,0,25])\n`)
    const pos = outputOf(posRun, 's')
    const neg = outputOf(negRun, 's')
    const kernel = getOcctKernel()
    expect(kernel.isValid(brepOf(pos) as never)).toBe(true)
    expect(kernel.isValid(brepOf(neg) as never)).toBe(true)
    const vp = kernel.getVolume(brepOf(pos) as never)
    const vn = kernel.getVolume(brepOf(neg) as never)
    expect(vp).toBeGreaterThan(0)
    expect(vn).toBeCloseTo(vp, 1)
    // Handedness: an asymmetric triangular section sweeps opposite quadrants.
    const TRI = 'let t = cad.wire([[0,0,0],[10,0,0],[0,4,0]], { closed: true })\n'
    const triPos = outputOf(await exec(`${TRI}let s = cad.twistExtrude(t, DEGREE(90), [0,0,0], [0,0,20])\n`), 's')
    const triNeg = outputOf(await exec(`${TRI}let s = cad.twistExtrude(t, DEGREE(-90), [0,0,0], [0,0,20])\n`), 's')
    const bp = getBrepApi().getBoundingBox(brepOf(triPos) as never)
    const bn = getBrepApi().getBoundingBox(brepOf(triNeg) as never)
    expect(Math.abs((bp.ymax - bp.ymin) - (bn.ymax - bn.ymin)) + Math.abs((bp.xmin) - (bn.xmin))).toBeGreaterThan(0.1)
  })

  it('offset rotation axis (center) is honoured for negative twist', async () => {
    const r = await exec(
      `let w = cad.wire([[10,-2,0],[20,-2,0],[20,2,0],[10,2,0]], { closed: true })\n` +
      `let s = cad.twistExtrude(w, DEGREE(-90), [15,0,0], [0,0,25])\n`,
    )
    const s = outputOf(r, 's')
    expect(getOcctKernel().isValid(brepOf(s) as never)).toBe(true)
    const bb = getBrepApi().getBoundingBox(brepOf(s) as never)
    expect(bb.zmax).toBeCloseTo(25, 2)
  })

  it('face with hole: volume ≈ (A_outer - A_hole) * height, valid single solid, hole passes through the axis', async () => {
    const r = await exec(
      `${FACE_WITH_HOLE}let a = cad.area(f)\n` +
      `let s = cad.twistExtrude(f, DEGREE(90), [0,0,0], [0,0,25])\n` +
      `let insideCenter = cad.containsPoint(s, [0, 0, 12.5])\n` +
      `let insideWall = cad.containsPoint(s, [8, 0, 0])\n`,
    )
    const s = outputOf(r, 's')
    const kernel = getOcctKernel()
    expect(kernel.isValid(brepOf(s) as never)).toBe(true)
    expect(String(getBrepApi().shapeType(brepOf(s) as never)).toLowerCase()).toBe('solid')
    const area = Number(r.activeValues?.get('a' as never))
    expect(area).toBeCloseTo(336, 3)
    const vol = Math.abs(kernel.getVolume(brepOf(s) as never))
    expect(vol).toBeCloseTo(336 * 25, 0)
    expect(r.activeValues?.get('insideCenter' as never)).toBe(false)
    expect(r.activeValues?.get('insideWall' as never)).toBe(true)
  })

  it('negative twist works on a face with hole too', async () => {
    const r = await exec(`${FACE_WITH_HOLE}let s = cad.twistExtrude(f, DEGREE(-90), [0,0,0], [0,0,25])\n`)
    const s = outputOf(r, 's')
    expect(getOcctKernel().isValid(brepOf(s) as never)).toBe(true)
    expect(Math.abs(getOcctKernel().getVolume(brepOf(s) as never))).toBeCloseTo(336 * 25, 0)
  })

  it('error branches: non-wire/non-face profile, zero angle, zero extrusion vector', async () => {
    const solidRun = await exec(
      `let b = cad.box(10, 10, 10)\nlet s = cad.twistExtrude(b, DEGREE(90), [0,0,0], [0,0,25])\n`,
    )
    expect(JSON.stringify(solidRun.failedAt)).toMatch(/TWIST_BAD_PROFILE/)

    const zeroAngle = await exec(`${RECT_WIRE}let s = cad.twistExtrude(w, 0, [0,0,0], [0,0,25])\n`)
    expect(JSON.stringify(zeroAngle.failedAt)).toMatch(/ZERO_TWIST_ANGLE/)

    const zeroNormal = await exec(`${RECT_WIRE}let s = cad.twistExtrude(w, DEGREE(90), [0,0,0], [0,0,0])\n`)
    expect(JSON.stringify(zeroNormal.failedAt)).toMatch(/ZERO_LENGTH_EXTRUSION/)
  })
})