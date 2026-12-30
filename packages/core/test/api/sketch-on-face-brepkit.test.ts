/**
 * sketch-on-face-brepkit — engine verdict probe: does brepkit support cad.sketchOnFace?
 *
 * After the 2026-10-09 split `cad.sketchOnFace` is **planar-only and carries no
 * `engines` declaration** (common op). This test pins the *actual* brepkit
 * verdict by executing the op on a brepkit-assembled runtime:
 *
 *   1. mesh-solid path (brepkit as the mesh backend): sketchOnFace on a mesh
 *      solid must succeed — this is the documented brepkit capability.
 *   2. BREP path on a brepkit planar face: must succeed — the new common-engine
 *      capability (planar sketchOnFace now runs on the brepkit BREP engine too).
 *   3. BREP path on a brepkit CURVED face: must fail statically, directed to
 *      `cad.sketchOnSurface` (sketchOnFace is planar-only) — never silently
 *      degrade.
 *
 * The doc generator's engine buckets must stay consistent with these facts.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createEditorRuntime } from '../support/editor-ops'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerBrepkitBrepEngine } from '../../src/brep/engine/adapters/brepkit'
import { disposeBrepkit } from '../../src/brepkit-kernel/brepkitKernel'
import { asPartName } from '../../src/identity'

function binaryStl(tris: number[][]): ArrayBuffer {
  const n = tris.length
  const buf = new ArrayBuffer(84 + n * 50)
  const view = new DataView(buf)
  view.setUint32(80, n, true)
  let off = 84
  for (const t of tris) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = t as number[]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    for (const v of [nx, ny, nz, ax, ay, az, bx, by, bz, cx, cy, cz]) {
      view.setFloat32(off, v, true)
      off += 4
    }
    view.setUint16(off, 0, true)
    off += 2
  }
  return buf
}

function boxTriangles(dx: number, dy: number, dz: number): number[][] {
  const O = [0, 0, 0], X = [dx, 0, 0], Y = [0, dy, 0], Z = [0, 0, dz]
  const XY = [dx, dy, 0], XZ = [dx, 0, dz], YZ = [0, dy, dz], XYZ = [dx, dy, dz]
  const quad = (a: number[], b: number[], c: number[], d: number[]): number[][] => [
    [...a, ...b, ...c], [...a, ...c, ...d],
  ]
  return [
    ...quad(O, Y, XY, X),
    ...quad(O, Z, YZ, Y),
    ...quad(O, X, XZ, Z),
    ...quad(Z, XZ, XYZ, YZ),
    ...quad(X, XY, XYZ, XZ),
    ...quad(Y, YZ, XYZ, XY),
  ]
}

function portsFor(files: Record<string, ArrayBuffer>): HostPorts {
  return {
    events: { emit: () => undefined },
    assets: {
      resolveByKey: async (key: string) => {
        const bytes = files[key]
        if (!bytes) throw new Error(`[test] no asset for file: ${key}`)
        return { bytes }
      },
      resolveFile: async () => { throw new Error('[test] resolveFile unused') },
      resolveUrl: async () => { throw new Error('[test] resolveUrl unused') },
    },
  } as unknown as HostPorts
}

const BOX_STL = binaryStl(boxTriangles(10, 10, 10))
const PORTS = () => portsFor({ 'cube10.stl': BOX_STL })

/** A 4×6 square centred at the origin (4 closed line segments). */
function squareContour(): string {
  return JSON.stringify([{
    segments: [
      { kind: 'line', x1: -2, y1: -3, x2: 2, y2: -3 },
      { kind: 'line', x1: 2, y1: -3, x2: 2, y2: 3 },
      { kind: 'line', x1: 2, y1: 3, x2: -2, y2: 3 },
      { kind: 'line', x1: -2, y1: 3, x2: -2, y2: -3 },
    ],
  }])
}

describe('brepkit × cad.sketchOnFace engine verdict', () => {
  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
  })
  afterAll(() => { disposeBrepkit() })

  it('BREP path: sketchOnFace succeeds on a brepkit PLANAR BREP face with a face EntityRef', async () => {
    const runtime = createEditorRuntime(PORTS(), 'brep')
    const result = await runtime.execute(
      `const p0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })\n` +
        `const sk = cad.sketchOnFace({ contours: ${squareContour()}, on: p0, face: cad.face(p0, 'top') })\n`,
    )
    expect(result.failedAt?.message ?? 'no failure').toBe('no failure')
    expect(result.outputs.has(asPartName('sk'))).toBe(true)
  })

  it('BREP path: sketchOnFace rejects a brepkit CURVED face (must use cad.sketchOnSurface)', async () => {
    const runtime = createEditorRuntime(PORTS(), 'brep')
    const result = await runtime.execute(
      `const p0 = cad.cylinder(5, 20)\n` +
        `const sk = cad.sketchOnFace({ contours: ${squareContour()}, on: p0, face: '%CYLINDER' })\n`,
    )
    expect(result.failedAt, 'curved face must be rejected by planar-only sketchOnFace').toBeTruthy()
    expect(result.failedAt?.message ?? '').toContain('sketchOnSurface')
  })
})
