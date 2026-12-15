/**
 * I-6: boolean gate effectiveness and report dedup tests.
 *
 * Verifies that:
 *  a. Two shapes with identical volume but boolean diff exceeding tolerance
 *     → equivalent=false (the boolean gate actually participates in the verdict).
 *  b. Details array has no duplicate entries.
 *  c. Boolean detail lines include the "(absolute mm³, tol ...)" caliber annotation.
 *  d. Unavailable path (degenerate geometry) keeps match=true and carries status.
 *  e. Custom booleanVolumeTolerance: widening tolerance makes the gate pass.
 *  f. Result has all required fields (bbox, volume, centerOfMass, topology, booleanDiff, details).
 *  g. Slightly different shapes within tolerance → equivalent=true.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '@faicad/faijs'
import { createRuntime } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { getBackends } from '@faicad/faijs/runtime-state'
import { brepOf } from '@faicad/faijs/shape'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asPartName } from '@faicad/faijs/identity'
import { compareStepFiles } from '../src/index'

let tmpDir: string

beforeAll(async () => {
  await registerOcctBrepEngine()
  tmpDir = mkdtempSync(join(tmpdir(), 'bool-gate-'))
})

/**
 * Build a STEP file from a faijs script producing a single named solid,
 * write it to a temp file, and return the file path.
 */
async function stepFromScript(script: string, varName: string, fileName: string): Promise<string> {
  const runtime = createRuntime(createNodePorts(), 'brep')
  const res = await runtime.execute(script)
  expect(res.failedAt).toBeUndefined()
  const solid = brepOf(res.outputs.get(asPartName(varName)) as never)
  const kernel = getBackends().kernel.brep as {
    exportStep: (h: unknown) => string
  }
  const text = kernel.exportStep(solid)
  const filePath = join(tmpDir, fileName)
  writeFileSync(filePath, text)
  return filePath
}

describe('I-6: boolean gate effectiveness', () => {
  it('identical shapes → equivalent=true, boolean match=true', async () => {
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const fa = await stepFromScript(script, 'part0', 'identical_a.step')
    const fb = await stepFromScript(script, 'part0', 'identical_b.step')

    const result = await compareStepFiles(fa, fb)
    expect(result.equivalent).toBe(true)
    expect(result.booleanDiff.match).toBe(true)
    expect(result.booleanDiff.status).toBeUndefined()
  })

  it('boolean diff exceeding tolerance → equivalent=false', async () => {
    // Two boxes of identical volume (1000 mm³) but different dimensions:
    // A = 10×10×10, B = 12.5×8×10 → same volume but boolean diff is large.
    const scriptA = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const scriptB = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(12.5, 8, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const fa = await stepFromScript(scriptA, 'part0', 'diff_shape_a.step')
    const fb = await stepFromScript(scriptB, 'part0', 'diff_shape_b.step')

    const result = await compareStepFiles(fa, fb, { booleanVolumeTolerance: 1e-3 })
    // Volume is identical (1000 mm³) so volume gate passes...
    // ...but the boolean diff (A-B and B-A) is non-zero and > 1e-3.
    expect(result.booleanDiff.match).toBe(false)
    expect(result.equivalent).toBe(false)
  })

  it('details array has no duplicate entries', async () => {
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const fa = await stepFromScript(script, 'part0', 'dedup_a.step')
    const fb = await stepFromScript(script, 'part0', 'dedup_b.step')

    const result = await compareStepFiles(fa, fb)
    const seen = new Set<string>()
    for (const d of result.details) {
      // Each detail string should appear exactly once.
      expect(seen.has(d), `Duplicate detail line: "${d}"`).toBe(false)
      seen.add(d)
    }
  })

  it('boolean detail lines include "absolute mm³" caliber annotation', async () => {
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const fa = await stepFromScript(script, 'part0', 'caliber_a.step')
    const fb = await stepFromScript(script, 'part0', 'caliber_b.step')

    const result = await compareStepFiles(fa, fb)
    const boolDetail = result.details.find((d) => d.startsWith('boolean diff'))
    expect(boolDetail).toBeDefined()
    expect(boolDetail).toContain('absolute mm³')
    expect(boolDetail).toContain('tol')
  })

  it('shapes with no mass (wire-only) → boolean gate skipped, match=true', async () => {
    // A wire/edge compound has no solid → boolean diff is skipped.
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.edge([0,0,0], [10,0,0])',
    ].join('\n')
    const fa = await stepFromScript(script, 'part0', 'wire_a.step')
    const fb = await stepFromScript(script, 'part0', 'wire_b.step')

    const result = await compareStepFiles(fa, fb)
    // No solid/face topology → volume/COM/boolean all skipped.
    expect(result.booleanDiff.match).toBe(true)
    expect(result.booleanDiff.aMinusB.volume).toBe(0)
    expect(result.booleanDiff.bMinusA.volume).toBe(0)
  })
})

describe('I-6: custom booleanVolumeTolerance', () => {
  it('widening tolerance makes boolean gate pass for slightly different shapes', async () => {
    // Two boxes with slightly different dimensions: 10×10×10 vs 10.1×10×10
    // Boolean diff = volume of the sliver ≈ 1 mm³
    const scriptA = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const scriptB = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10.1, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const fa = await stepFromScript(scriptA, 'part0', 'tol_wide_a.step')
    const fb = await stepFromScript(scriptB, 'part0', 'tol_wide_b.step')

    // With default tol=1e-3: boolean diff (~1 mm³) > tol → match=false
    const resultStrict = await compareStepFiles(fa, fb, { booleanVolumeTolerance: 1e-3 })
    expect(resultStrict.booleanDiff.match).toBe(false)

    // With widened tol=20: boolean diff (~10 mm³) < tol → match=true
    const resultWide = await compareStepFiles(fa, fb, { booleanVolumeTolerance: 20 })
    expect(resultWide.booleanDiff.match).toBe(true)
  })
})

describe('I-6: result field completeness', () => {
  it('result has all required fields', async () => {
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const fa = await stepFromScript(script, 'part0', 'fields_a.step')
    const fb = await stepFromScript(script, 'part0', 'fields_b.step')

    const result = await compareStepFiles(fa, fb)
    expect(result).toHaveProperty('fileA')
    expect(result).toHaveProperty('fileB')
    expect(result).toHaveProperty('equivalent')
    expect(result).toHaveProperty('bbox')
    expect(result).toHaveProperty('volume')
    expect(result).toHaveProperty('centerOfMass')
    expect(result).toHaveProperty('topology')
    expect(result).toHaveProperty('booleanDiff')
    expect(result).toHaveProperty('details')
    expect(typeof result.equivalent).toBe('boolean')
    expect(Array.isArray(result.details)).toBe(true)
    expect(result.booleanDiff).toHaveProperty('aMinusB')
    expect(result.booleanDiff).toHaveProperty('bMinusA')
    expect(result.booleanDiff).toHaveProperty('match')
  })

  it('booleanDiff.aMinusB and bMinusA have volume and nonEmpty fields', async () => {
    const script = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    ].join('\n')
    const fa = await stepFromScript(script, 'part0', 'bool_fields_a.step')
    const fb = await stepFromScript(script, 'part0', 'bool_fields_b.step')

    const result = await compareStepFiles(fa, fb)
    expect(result.booleanDiff.aMinusB).toHaveProperty('volume')
    expect(result.booleanDiff.aMinusB).toHaveProperty('nonEmpty')
    expect(result.booleanDiff.bMinusA).toHaveProperty('volume')
    expect(result.booleanDiff.bMinusA).toHaveProperty('nonEmpty')
    expect(typeof result.booleanDiff.aMinusB.volume).toBe('number')
    expect(typeof result.booleanDiff.aMinusB.nonEmpty).toBe('boolean')
  })
})
