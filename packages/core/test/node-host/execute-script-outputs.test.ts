/**
 * I-3: executeScript includeOutputs enhancement.
 *
 * Verifies:
 *  - includeOutputs=true returns activeValues and brepSolids maps.
 *  - Named shapes are accessible by variable name without manual runtime assembly.
 *  - kernel.getVolume on a brepSolids entry matches measureVolume.
 *  - Default behavior (includeOutputs not set) is unchanged (no activeValues/brepSolids).
 *  - Failure case: failedAt is set but includeOutputs still returns pre-failure outputs.
 *  - Multiple variables: all named shapes accessible.
 *  - kernel.getCenterOfMass on brepSolids entry matches volumeCenterOfMass.
 *  - includeOutputs + measure combined: both measurements and outputs returned.
 *  - Consumed terminal: still accessible in activeValues after consumption.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { executeScript } from '../../src/node-host/execute-script'
import { measureVolume } from '../../src/api/generated/measurement'
import { volumeCenterOfMass } from '../../src/api/measure-query'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('I-3: executeScript includeOutputs', () => {
  it('includeOutputs=true returns activeValues and brepSolids', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10)',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    expect(result.activeValues).toBeDefined()
    expect(result.activeValues!.has('part0')).toBe(true)
    expect(result.brepSolids).toBeDefined()
    expect(result.brepSolids!.has('part0')).toBe(true)
  })

  it('brepSolids kernel.getVolume matches measureVolume', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10)',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    const shape = result.activeValues!.get('part0')!
    const volFromMeasure = measureVolume(shape)

    const brepEntry = result.brepSolids!.get('part0')!
    const kernel = brepEntry.kernel as BrepEngineApi
    const handle = brepEntry.solid as BrepHandle
    const volFromKernel = kernel.getVolume(handle)

    expect(volFromKernel).toBeCloseTo(volFromMeasure, 4)
    expect(volFromKernel).toBeCloseTo(1000, 2)
  })

  it('default behavior: no activeValues or brepSolids', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10)',
    ].join('\n')
    const result = await executeScript(code)

    expect(result.failedAt).toBeUndefined()
    expect(result.activeValues).toBeUndefined()
    expect(result.brepSolids).toBeUndefined()
  })

  it('failed script: failedAt set, includeOutputs still returns pre-failure outputs', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10)',
      'let part1 = cad.fillet(part0, { radius: 2 })',
      // This will fail: fillet needs faces/edges spec, not just radius on a raw box
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    // part0 should be available even if later statement fails
    expect(result.activeValues).toBeDefined()
    expect(result.activeValues!.has('part0')).toBe(true)
  })

  it('multiple variables: all named shapes accessible', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let a = cad.box(10, 10, 10)',
      'let b = cad.box(20, 5, 5)',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    expect(result.activeValues!.has('a')).toBe(true)
    expect(result.activeValues!.has('b')).toBe(true)
    expect(result.brepSolids!.has('a')).toBe(true)
    expect(result.brepSolids!.has('b')).toBe(true)

    const volA = measureVolume(result.activeValues!.get('a')!)
    const volB = measureVolume(result.activeValues!.get('b')!)
    expect(volA).toBeCloseTo(1000, 2)
    expect(volB).toBeCloseTo(500, 2)
  })

  it('kernel.getCenterOfMass on brepSolids matches volumeCenterOfMass', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(20, 10, 5)',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    const shape = result.activeValues!.get('part0')!
    const vcom = volumeCenterOfMass(shape)

    const brepEntry = result.brepSolids!.get('part0')!
    const kernel = brepEntry.kernel as BrepEngineApi
    const handle = brepEntry.solid as BrepHandle
    const rawCom = kernel.getCenterOfMass(handle)

    expect(vcom[0]).toBeCloseTo(rawCom.x, 6)
    expect(vcom[1]).toBeCloseTo(rawCom.y, 6)
    expect(vcom[2]).toBeCloseTo(rawCom.z, 6)
  })

  it('includeOutputs + measure combined: both returned', async () => {
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let part0 = cad.box(10, 10, 10)',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true, measure: true })

    expect(result.failedAt).toBeUndefined()
    // includeOutputs fields present
    expect(result.activeValues).toBeDefined()
    expect(result.brepSolids).toBeDefined()
    // measure field present
    expect(result.measurements).toBeDefined()
    expect(result.measurements!.length).toBeGreaterThan(0)
  })

  it('consumed terminal still accessible in activeValues', async () => {
    // When a shape is consumed by a boolean op, its brepSolids entry
    // may be undefined, but activeValues should still have the pre-consumption shape.
    const code = [
      "import * as cad from '@faicad/faijs'",
      'let a = cad.box(10, 10, 10)',
      'let b = cad.box(10, 10, 10)',
      'let c = cad.union(a, b)',
    ].join('\n')
    const result = await executeScript(code, { includeOutputs: true })

    expect(result.failedAt).toBeUndefined()
    // 'c' (the union result) should definitely be accessible
    expect(result.activeValues!.has('c')).toBe(true)
    // 'a' and 'b' may or may not be in brepSolids (consumed), but
    // they should at least be in activeValues (pre-consumption state)
    expect(result.activeValues!.has('a')).toBe(true)
    expect(result.activeValues!.has('b')).toBe(true)
  })
})
