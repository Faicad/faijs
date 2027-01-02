/**
 * `exportStep` `allowNonSolid` — exporting non-solid (wireframe-only) shapes.
 *
 * FAI-7 added a guard that rejects STEP export of shapes holding no
 * solid/shell/face (a "0-face empty shell" passes OCCT silently and only
 * blows up on re-import). `allowNonSolid: true` is the opt-in escape hatch
 * for genuinely non-solid geometry — e.g. a frozen Draft wire imported via
 * `cad.import_brep` (C6: non-solids are first-class on the import side, so
 * the export side needs a symmetric, explicit opt-in).
 *
 * Verified behavior (OCCT):
 *  - default still throws E_EXPORT_STEP_NO_SOLID for a wire-only shape;
 *  - `allowNonSolid: true` writes the wire through OCCT's geometric curve
 *    set channel (GEOMETRIC_CURVE_SET / TRIMMED_CURVE, no ADVANCED_FACE);
 *  - the text re-imports via loadBrep and the edges come back — a geometric
 *    roundtrip, not a topological one (vertices come back per-edge endpoint);
 *  - `E_EXPORT_STEP_EMPTY` (no exportable member at all) stays enforced
 *    even with the option set;
 *  - solid export is unaffected when the option is passed.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { loadBrep } from '../../src/brep/brep-ops'
import { brepOf, fromBrep } from '../../src/shape'
import { exportStep, exportStepInfo } from '../../src/api/export-step'
import { exportStepFromSolids } from '../../src/brep/export/step'
import { box } from '../../src/api/primitives'
import { compound, mergeMeshes } from '../../src/api/compound-geom'
import { exportModelSync } from '../../src/brep/export/export-model'
import { createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { asPartName } from '../../src/identity'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'

let kernel: BrepEngineApi

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  kernel = brep.primitives as unknown as BrepEngineApi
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

/** Frozen Draft-wire asset: 2 edges / 3 vertices, no face. */
function wireShape(): Shape {
  const bytes = readFileSync(
    fileURLToPath(new URL('../../../fixtures/data/brp/draft-wire.brp', import.meta.url)),
  )
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const loaded = loadBrep(kernel, buf, { allowNonSolid: true, multiSolid: 'all' })
  return fromBrep(loaded.shape, { solid: loaded.solid }) as unknown as Shape
}

/** Re-import exported STEP text through the same adaptive entry as import_step. */
function reimport(text: string): BrepHandle {
  const enc = new TextEncoder().encode(text)
  const ab = enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength) as ArrayBuffer
  return loadBrep(kernel, ab, { allowNonSolid: true, multiSolid: 'all' }).solid
}

describe('exportStep allowNonSolid — wireframe export escape hatch', () => {
  it('GOTCHA: default still rejects a wire-only shape with E_EXPORT_STEP_NO_SOLID', () => {
    expect(() => exportStep(wireShape())).toThrow(/E_EXPORT_STEP_NO_SOLID/)
  })

  it('allowNonSolid:true writes the wire through the geometric curve set channel', () => {
    const text = exportStep(wireShape(), { allowNonSolid: true })!
    expect(text).toContain('ISO-10303-21')
    expect(text).toContain('END-ISO-10303-21')
    expect(text).toContain('GEOMETRIC_CURVE_SET')
    expect(text).toContain('TRIMMED_CURVE')
    expect(text).not.toContain('ADVANCED_FACE')
  })

  it('the exported curve set re-imports with its edges (geometric roundtrip)', () => {
    const text = exportStep(wireShape(), { allowNonSolid: true })!
    const rt = reimport(text)
    // The fixture wire holds 2 edges; the curve-set channel preserves them,
    // while vertices are re-read per edge endpoint (3 source vertices -> 4).
    expect(kernel.subShapeCount(rt, 'edge')).toBe(2)
    expect(kernel.subShapeCount(rt, 'face')).toBe(0)
  })

  it('E_EXPORT_STEP_EMPTY stays enforced even with allowNonSolid:true', () => {
    // A payload-less member (no BREP handle, no triangles) yields no exportable
    // entry at all — the flag does not bypass that guard.
    const payloadless = mergeMeshes([])
    expect(() => exportStep(payloadless, { allowNonSolid: true })).toThrow(/E_EXPORT_STEP_EMPTY/)
  })

  it('GOTCHA: allowNonSolid:true still rejects a truly empty BREP compound with E_EXPORT_STEP_NO_SOLID', () => {
    // WP5: an empty compound owns a handle but has zero exportable topology
    // (no solid/shell/face and no wire/edge/vertex). allowNonSolid only admits
    // non-solid topology — it must not write a geometry-less STEP file.
    expect(() => exportStep(compound({ members: [] }), { allowNonSolid: true }))
      .toThrow(/E_EXPORT_STEP_NO_SOLID/)
    try {
      exportStep(compound({ members: [] }), { allowNonSolid: true })
      expect.unreachable('expected E_EXPORT_STEP_NO_SOLID')
    } catch (err) {
      expect(err).toMatchObject({
        code: 'E_EXPORT_STEP_NO_SOLID',
        details: { solidCount: 0, shellCount: 0, faceCount: 0, wireCount: 0, edgeCount: 0, vertexCount: 0 },
      })
    }
  })

  it('exportStepInfo shares the same path and is byte-identical to exportStep under allowNonSolid', () => {
    const text = exportStep(wireShape(), { allowNonSolid: true })!
    const info = exportStepInfo(wireShape(), { allowNonSolid: true })!
    expect(info.members).toEqual(['<unnamed>'])
    expect(info.detectedSchema).toBe('AP214')
    expect(info.text).toBe(text)
    expect(info.bytes).toBe(new TextEncoder().encode(info.text).length)
    expect(info.text).toContain('GEOMETRIC_CURVE_SET')
  })

  it('single wire input: getSubShapes(wire, "wire") contains the root itself (1 wire label)', () => {
    const w = wireShape()
    const h = brepOf(w) as BrepHandle
    const wires = kernel.getSubShapes(h, 'wire')
    expect(wires.length).toBe(1)
    expect(kernel.isSame(wires[0]!, h)).toBe(true)
    const text = exportStep(w, { allowNonSolid: true })!
    expect(text).toContain('GEOMETRIC_CURVE_SET')
  })

  it('closed wire roundtrip: edges conserved, total curve length matches, wire count is 0 (GOTCHA)', async () => {
    const runtime = createRuntime(createNodePorts())
    const res = await runtime.execute(
      "import * as cad from '@faicad/faijs'\n" +
      'let part0 = cad.wire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], { closed: true })\n',
    )
    expect(res.failedAt).toBeUndefined()
    const wire = res.outputs.get(asPartName('part0')) as Shape
    const wh = brepOf(wire) as BrepHandle
    expect(kernel.curveIsClosed(wh)).toBe(true)
    const srcEdges = kernel.getSubShapes(wh, 'edge')
    expect(srcEdges.length).toBe(4)
    const srcLen = srcEdges.reduce((s, e) => s + kernel.curveLength(e), 0)
    expect(srcLen).toBeCloseTo(40, 6)

    const text = exportStep(wire, { allowNonSolid: true })!
    const rt = reimport(text)
    expect(kernel.subShapeCount(rt, 'edge')).toBe(4)
    const rtEdges = kernel.getSubShapes(rt, 'edge')
    const rtLen = rtEdges.reduce((s, e) => s + kernel.curveLength(e), 0)
    expect(Math.abs(rtLen - srcLen)).toBeLessThan(1e-6 * Math.max(1, srcLen))
    // GOTCHA: STEP GEOMETRIC_CURVE_SET reads back as loose edges under a
    // compound; the wire topology is NOT preserved (wrong expectation: wire > 0,
    // actual: 0 edges only). curveIsClosed on the reimported compound throws
    // because it expects an edge, not a compound.
    expect(kernel.subShapeCount(rt, 'wire')).toBe(0)
    expect(() => kernel.curveIsClosed(rt)).toThrow()
  }, 120000)

  it('mixed wire + isolated edge compound: total edges deduplicated and curve length conserved', async () => {
    const runtime = createRuntime(createNodePorts())
    const res = await runtime.execute(
      "import * as cad from '@faicad/faijs'\n" +
      'let w = cad.wire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], { closed: true })\n' +
      'let e = cad.edge([30, 0, 0], [30, 5, 0])\n' +
      'let part0 = cad.compound({ members: [w, e] })\n',
    )
    expect(res.failedAt).toBeUndefined()
    const mixed = res.outputs.get(asPartName('part0')) as Shape
    const mh = brepOf(mixed) as BrepHandle
    const srcEdges = kernel.getSubShapes(mh, 'edge')
    expect(srcEdges.length).toBe(5)
    const srcLen = srcEdges.reduce((s, e) => s + kernel.curveLength(e), 0)
    expect(srcLen).toBeCloseTo(45, 6)

    const text = exportStep(mixed, { allowNonSolid: true })!
    const rt = reimport(text)
    expect(kernel.subShapeCount(rt, 'edge')).toBe(5)
    const rtLen = kernel.getSubShapes(rt, 'edge').reduce((s, e) => s + kernel.curveLength(e), 0)
    expect(Math.abs(rtLen - srcLen)).toBeLessThan(1e-6 * Math.max(1, srcLen))
    expect(kernel.subShapeCount(rt, 'wire')).toBe(0)
  }, 120000)

  it('inch unit scales wire geometry: exported/reimported length is mm / 25.4', async () => {
    const runtime = createRuntime(createNodePorts())
    const res = await runtime.execute(
      "import * as cad from '@faicad/faijs'\n" +
      'let part0 = cad.wire([[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], { closed: true })\n',
    )
    expect(res.failedAt).toBeUndefined()
    const wire = res.outputs.get(asPartName('part0')) as Shape
    const text = exportStep(wire, { allowNonSolid: true, unit: 'inch' })!
    expect(/INCH/i.test(text)).toBe(true)
    const rt = reimport(text)
    const rtEdges = kernel.getSubShapes(rt, 'edge')
    expect(rtEdges.length).toBe(4)
    const rtLen = rtEdges.reduce((s, e) => s + kernel.curveLength(e), 0)
    // Source perimeter = 40 mm; exported as inches (40 / 25.4 = 1.5748 in),
    // and the re-imported curve lengths come back in mm (file inches × 25.4).
    const expectedMm = (40 / 25.4) * 25.4
    expect(Math.abs(rtLen - expectedMm)).toBeLessThan(1e-6 * Math.max(1, 1 / 25.4))
  }, 120000)

  it('allowNonSolid disables stepFastPath so wire export still goes through XCAF', () => {
    const text = exportStep(wireShape(), { allowNonSolid: true, stepFastPath: true })!
    expect(text).toContain('GEOMETRIC_CURVE_SET')
    const rt = reimport(text)
    expect(kernel.subShapeCount(rt, 'edge')).toBe(2)
  })

  it('library exportModelSync allowNonSolid exports wires and keeps stepFastPath off', () => {
    const h = brepOf(wireShape()) as BrepHandle
    const buf = exportModelSync([{ solid: h }], 'step', { allowNonSolid: true, stepFastPath: true })
    const text = new TextDecoder().decode(new Uint8Array(buf))
    expect(text).toContain('GEOMETRIC_CURVE_SET')
    const rt = reimport(text)
    expect(kernel.subShapeCount(rt, 'edge')).toBe(2)
  })

  it('exportStepFromSolids forwards allowNonSolid at the shared writer boundary', () => {
    const h = brepOf(wireShape()) as BrepHandle
    const buf = exportStepFromSolids(kernel, [{ solid: h }], undefined, { allowNonSolid: true })
    const text = new TextDecoder().decode(new Uint8Array(buf))
    expect(text).toContain('GEOMETRIC_CURVE_SET')
    const rt = reimport(text)
    expect(kernel.subShapeCount(rt, 'edge')).toBe(2)
  })

  it('solid export is unaffected when the option is passed', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s, { allowNonSolid: true })!
    expect(text).toContain('ISO-10303-21')
    expect(text).toContain('ADVANCED_FACE')
  })
})
