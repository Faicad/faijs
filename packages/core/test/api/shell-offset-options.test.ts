/**
 * @vitest-environment node
 *
 * F2 — cad.shell / cad.offset option extensions:
 * - `shell.joinType: 'arc' | 'intersection'` (default `'arc'`; pass-through to
 *   occt-wasm `shell(WithHistory)` / `offset(WithHistory)` using JoinType enum values);
 * - `shell.outward` (default `false`): positive thickness always means wall thickness;
 *   `outward: true` grows walls outside the original surface for both open-face
 *   (`kernel.shell(..., -t)`) and fully-closed (`offset(+t)` cut `solid`) shells;
 * - `offset` accepts `joinType` in both object form (`{ distance, joinType }`) and
 *   positional + options form (`offset(shape, distance, { joinType })`).
 *
 * Run: npx vitest run test/api/shell-offset-options.test.ts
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
import { shell } from '../../src/api/shell'
import { closedShellWithRoleTable, shellOutwardWithRoleTable, shellWithRoleTable } from '../../src/brep/face-evolution'
import { offsetBrep } from '../../src/api/brep-operations/topologyFns'
import { toOcctJoinType } from '../../src/occt-kernel/join-type'
import type { BrepHandle } from '../../src/brep/engine/types'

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

function outputOf(result: ExecutionResult, part: string): Shape {
  expect(result.failedAt).toBeUndefined()
  const s = result.outputs.get(asPartName(part))
  if (!s) throw new Error(`no output for ${part}`)
  return s as Shape
}

function volumeOf(shape: Shape): number {
  return Math.abs(getBrepApi().getVolume(brepOf(shape) as never))
}

function isValid(shape: Shape): boolean {
  return getOcctKernel().isValid(brepOf(shape) as never)
}

function boxCode(size = 20, pnt = [0, 0, 0]): string {
  return `let p = cad.box(${size}, ${size}, ${size}, { pnt: [${pnt.join(', ')}] })\n`
}

/** L-shaped prism (20×20 footprint, arm width 8, height 20) — has a concave corner so joinType shows. */
function lPrismCode(): string {
  return (
    `const sq = cad.profile({ contours: [{ closed: true, segments: [\n` +
    `  { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 0 },\n` +
    `  { kind: 'line', x1: 20, y1: 0, x2: 20, y2: 8 },\n` +
    `  { kind: 'line', x1: 20, y1: 8, x2: 8, y2: 8 },\n` +
    `  { kind: 'line', x1: 8, y1: 8, x2: 8, y2: 20 },\n` +
    `  { kind: 'line', x1: 8, y1: 20, x2: 0, y2: 20 },\n` +
    `  { kind: 'line', x1: 0, y1: 20, x2: 0, y2: 0 },\n` +
    `] }] })\n` +
    `let p = cad.extrude(sq, 20)\n`
  )
}

describe('F2 — cad.shell joinType', () => {
  it('default shell is unchanged (arc) and explicit joinType arc matches it', async () => {
    await useOcct()
    const base = await exec(`${boxCode()}let def = cad.shell(p, { openFaces: ">Z", thickness: 2 })\n`)
    const def = outputOf(base, 'def')
    const arcRun = await exec(
      `${boxCode()}let arc = cad.shell(p, { openFaces: ">Z", thickness: 2, joinType: "arc" })\n`,
    )
    const arc = outputOf(arcRun, 'arc')
    expect(isValid(def)).toBe(true)
    expect(volumeOf(def)).toBeCloseTo(volumeOf(arc), 6)
    // 20³ box, open top, thickness 2: 8000 - 16·16·18 = 3392
    expect(volumeOf(def)).toBeCloseTo(3392, 3)
  })

  it('joinType intersection vs arc differ on a concave-corner solid (L prism), both valid', async () => {
    await useOcct()
    const arcRun = await exec(
      `${lPrismCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, joinType: "arc" })\n`,
    )
    const intRun = await exec(
      `${lPrismCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, joinType: "intersection" })\n`,
    )
    const arc = outputOf(arcRun, 's')
    const inter = outputOf(intRun, 's')
    expect(isValid(arc)).toBe(true)
    expect(isValid(inter)).toBe(true)
    expect(volumeOf(arc)).toBeGreaterThan(0)
    expect(volumeOf(inter)).toBeGreaterThan(0)
    // arc rounds the concave inner corner (adds material) → volume differs from sharp intersection
    expect(Math.abs(volumeOf(arc) - volumeOf(inter))).toBeGreaterThan(1)
  })

  it('closed shell (openFaces: []) accepts joinType on both modes', async () => {
    await useOcct()
    const arcRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: [], thickness: 2, joinType: "arc" })\n`,
    )
    const intRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: [], thickness: 2, joinType: "intersection" })\n`,
    )
    const arc = outputOf(arcRun, 's')
    const inter = outputOf(intRun, 's')
    expect(isValid(arc)).toBe(true)
    expect(isValid(inter)).toBe(true)
    // 20³ box, closed inward thickness 2: 8000 - 16³ = 3904
    expect(volumeOf(arc)).toBeCloseTo(3904, 3)
    expect(volumeOf(inter)).toBeCloseTo(3904, 3)
  })

  it('invalid joinType / outward values fail with explicit codes', async () => {
    await useOcct()
    for (const bad of ["'tangent'", "'round'", '1']) {
      const r = await exec(`${boxCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, joinType: ${bad} })\n`)
      expect(JSON.stringify(r.failedAt), `joinType=${bad}`).toMatch(/E_SHELL_BAD_JOIN_TYPE/)
    }
    const r = await exec(`${boxCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, outward: "yes" })\n`)
    expect(JSON.stringify(r.failedAt)).toMatch(/E_SHELL_BAD_OUTWARD/)
  })
})

describe('F2 — cad.shell outward', () => {
  it('outward open-face shell grows outside the original solid (bbox expands, still valid)', async () => {
    await useOcct()
    const inRun = await exec(`${boxCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2 })\n`)
    const outRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, outward: true })\n`,
    )
    const inShape = outputOf(inRun, 's')
    const outShape = outputOf(outRun, 's')
    expect(isValid(outShape)).toBe(true)
    expect(volumeOf(outShape)).toBeGreaterThan(volumeOf(inShape))
    const bb = getBrepApi().getBoundingBox(brepOf(outShape) as never)
    // original box is [-10, 10]³; outward 2 → x/y span 24; the removed top face keeps z max at +10
    expect(bb.xmax - bb.xmin).toBeCloseTo(24, 3)
    expect(bb.ymax - bb.ymin).toBeCloseTo(24, 3)
    expect(bb.zmax - bb.zmin).toBeCloseTo(22, 3)
  })

  it('outward open-face shell with joinType intersection differs from arc and stays valid', async () => {
    await useOcct()
    const arcRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, outward: true, joinType: "arc" })\n`,
    )
    const intRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, outward: true, joinType: "intersection" })\n`,
    )
    const arc = outputOf(arcRun, 's')
    const inter = outputOf(intRun, 's')
    expect(isValid(arc)).toBe(true)
    expect(isValid(inter)).toBe(true)
    expect(volumeOf(arc)).not.toBeCloseTo(volumeOf(inter), 3)
  })

  it('outward closed shell = offset(solid, +t) minus solid (12 faces, reference volume)', async () => {
    await useOcct()
    const base = await exec(boxCode())
    const p = outputOf(base, 'p')
    const solidHandle = brepOf(p) as BrepHandle
    const refArc = getOcctKernel().offset(
      solidHandle as never,
      2,
      1e-6,
      toOcctJoinType('arc'),
    ) as unknown as BrepHandle
    const refVolArc = getOcctKernel().getVolume(refArc as never)
    getOcctKernel().release(refArc as never)

    const outRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: [], thickness: 2, outward: true })\n`,
    )
    const out = outputOf(outRun, 's')
    expect(isValid(out)).toBe(true)
    expect(Math.abs(volumeOf(out) - (refVolArc - 8000))).toBeLessThan(1)
    // arc joins round the outer corners → more faces than the 12 of two sharp boxes
    expect(getBrepApi().getSubShapes(brepOf(out) as never, 'face').length).toBeGreaterThan(12)
  })

  it('outward closed shell honours joinType (intersection vs arc differ)', async () => {
    await useOcct()
    const arcRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: [], thickness: 2, outward: true, joinType: "arc" })\n`,
    )
    const intRun = await exec(
      `${boxCode()}let s = cad.shell(p, { openFaces: [], thickness: 2, outward: true, joinType: "intersection" })\n`,
    )
    const arc = outputOf(arcRun, 's')
    const inter = outputOf(intRun, 's')
    expect(isValid(arc)).toBe(true)
    expect(isValid(inter)).toBe(true)
    // intersection outward offset of a box is sharp 24³ → 13824 - 8000 = 5824, 12 faces
    expect(volumeOf(inter)).toBeCloseTo(5824, 3)
    expect(Math.abs(volumeOf(arc) - volumeOf(inter))).toBeGreaterThan(1)
    expect(getBrepApi().getSubShapes(brepOf(inter) as never, 'face').length).toBe(12)
  })
})

describe('F2 — cad.offset joinType', () => {
  it('joinType arc (default) vs intersection produce different valid offsets', async () => {
    await useOcct()
    const base = await exec(boxCode())
    const p = outputOf(base, 'p')
    const def = offsetBrep(p, 1)
    const arc = offsetBrep(p, 1, { joinType: 'arc' })
    const inter = offsetBrep(p, 1, { joinType: 'intersection' })
    const objInter = offsetBrep(p, { distance: 1, joinType: 'intersection' })
    for (const r of [def, arc, inter, objInter]) expect((r as { ok: boolean }).ok).toBe(true)
    const vol = (r: unknown) => {
      const h = (r as { ok: true; value: { solid: BrepHandle } }).value.solid
      const v = getOcctKernel().getVolume(h as never)
      const valid = getOcctKernel().isValid(h as never)
      getOcctKernel().release(h as never)
      return { v, valid }
    }
    const d = vol(def)
    const a = vol(arc)
    const i = vol(inter)
    const oi = vol(objInter)
    expect(d.valid && a.valid && i.valid && oi.valid).toBe(true)
    expect(a.v).toBeCloseTo(d.v, 6)
    expect(oi.v).toBeCloseTo(i.v, 6)
    expect(i.v).not.toBeCloseTo(a.v, 3)
  })

  it('script-level offset accepts options.joinType and rejects invalid values', async () => {
    await useOcct()
    const okRun = await exec(`${boxCode()}let q = cad.offset(p, 1, { joinType: "intersection" })\n`)
    expect(okRun.failedAt).toBeUndefined()
    expect(outputOf(okRun, 'q')).toBeDefined()
    const badRun = await exec(`${boxCode()}let q = cad.offset(p, 1, { joinType: "tangent" })\n`)
    expect(JSON.stringify(badRun.failedAt)).toMatch(/INVALID_JOIN_TYPE/)
  })
})

describe('F2 — TS-level direct calls (L1/L2 coverage)', () => {
  it('direct shell params cover joinType arc/intersection and outward true/false', async () => {
    await useOcct()
    const base = await exec(boxCode())
    const p = outputOf(base, 'p')
    const shapes = [
      await shell(p, { openFaces: '>Z', thickness: 2, joinType: 'arc', outward: false }),
      await shell(p, { openFaces: '>Z', thickness: 2, joinType: 'intersection', outward: false }),
      await shell(p, { openFaces: '>Z', thickness: 2, joinType: 'arc', outward: true }),
      await shell(p, { openFaces: '>Z', thickness: 2, joinType: 'intersection', outward: true }),
    ]
    for (const s of shapes) expect(isValid(s)).toBe(true)
  })

  it('shellWithRoleTable and closedShellWithRoleTable are directly callable with joinType/outward', async () => {
    await useOcct()
    const base = await exec(boxCode())
    const p = outputOf(base, 'p')
    const kernel = getBrepApi()
    const h = brepOf(p) as BrepHandle
    const kernelH = getOcctKernel()
    // top face: highest z
    let top = kernel.getSubShapes(h, 'face')[0]!
    let bestZ = kernel.surfaceCenterOfMass(top as never).z
    for (const f of kernel.getSubShapes(h, 'face')) {
      const z = kernel.surfaceCenterOfMass(f as never).z
      if (z > bestZ) {
        top = f
        bestZ = z
      }
    }
    const open = shellWithRoleTable(kernel, h, [top], 2, 1e-6, new Map(), 'sTest', 'intersection')
    expect(kernelH.isValid(open.result as never)).toBe(true)
    kernel.release(open.result)
    const closedIn = closedShellWithRoleTable(kernel, h, 2, 1e-6, new Map(), 'sTest', 'arc', false)
    expect(kernelH.isValid(closedIn.result as never)).toBe(true)
    kernel.release(closedIn.result)
    const closedOut = closedShellWithRoleTable(kernel, h, 2, 1e-6, new Map(), 'sTest', 'intersection', true)
    expect(kernelH.isValid(closedOut.result as never)).toBe(true)
    kernel.release(closedOut.result)
    const openOut = shellOutwardWithRoleTable(kernel, h, [top], 2, 1e-6, new Map(), 'sTest', 'arc')
    expect(kernelH.isValid(openOut.result as never)).toBe(true)
    kernel.release(openOut.result)
  })
})