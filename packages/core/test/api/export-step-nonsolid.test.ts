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
import { fromBrep } from '../../src/shape'
import { exportStep, exportStepInfo } from '../../src/api/export-step'
import { box } from '../../src/api/primitives'
import { compound, mergeMeshes } from '../../src/api/compound-geom'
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

  it('GOTCHA: allowNonSolid:true also permits a handle-only empty compound', () => {
    // An empty compound still owns a BREP handle, so it counts as an exportable
    // member; with the flag set OCCT writes a geometry-less (0-topology) STEP
    // instead of throwing. Opt-in means caller responsibility — this documents
    // the boundary, it is not an endorsement.
    const text = exportStep(compound({ members: [] }), { allowNonSolid: true })!
    expect(text).toContain('END-ISO-10303-21')
    expect(text).not.toContain('ADVANCED_FACE')
    expect(text).not.toContain('TRIMMED_CURVE')
  })

  it('exportStepInfo shares the same path and reports the curve-set export', () => {
    const info = exportStepInfo(wireShape(), { allowNonSolid: true })!
    expect(info.members).toEqual(['<unnamed>'])
    expect(info.detectedSchema).toBe('AP214')
    expect(info.bytes).toBeGreaterThan(0)
    expect(info.text).toContain('GEOMETRIC_CURVE_SET')
    // GOTCHA: the wire splits into two XCAF curve-set members, and OCCT's
    // NEXT_ASSEMBLY_USAGE_OCCURRENCE counter advances on every export call —
    // so multi-member output is geometrically stable but NOT byte-identical
    // across two separate calls (single-solid exports are byte-stable).
    expect(info.text).not.toBe(exportStep(wireShape(), { allowNonSolid: true }))
  })

  it('solid export is unaffected when the option is passed', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s, { allowNonSolid: true })!
    expect(text).toContain('ISO-10303-21')
    expect(text).toContain('ADVANCED_FACE')
  })
})
